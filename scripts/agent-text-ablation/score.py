"""Recompute scores, read counts and the inventory without making any model calls.
Run from a checkout with the original commit. The optional --inventory flag refreshes the byte table.
"""
import csv
import datetime
import hashlib
import json
import subprocess
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median

here = Path(__file__).resolve().parent
repo = here.parents[1]
audit = repo / "audit/agent-text"
inputs = set((here/"relay/files.txt").read_text().splitlines())
sessions = set()
reads = defaultdict(Counter)
startup, front = Counter(), Counter()
sha = lambda b: hashlib.sha256(b).hexdigest()
load = lambda path: json.loads(path.read_bytes())
def date(value):
    return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))

base = load(here/"relay/plan.json")["snapshot"]

def task(name):
    root = here / name
    spec = load(root/"plan.json")
    registered = load(root/"registration.json")
    results = load(root/"results.json")
    assert base == spec["snapshot"]
    packet = zipfile.ZipFile(audit/f"{name}-ablation.zip")
    for path, expected in (registered.get("hashes") or registered["sha256"]).items():
        external = {"run.py": "registered-run.py", "skills/ovis-workspace/references/orchestration.md": "domain.txt"}
        data = packet.read(external[path]) if path in external else (root/path).read_bytes()
        assert sha(data) == expected, path
    scores = defaultdict(list)
    common = set()
    trees = defaultdict(set)
    for ident, run in results["runs"].items():
        if name == "relay":
            group, trace = run["condition"], run["audit"]
            meta = results[group]
            automated = run["checks"]
            judged = [j["pass"] for j in run["judgment"]]
            trees[group].add(meta["commit"])
            front.update(meta["frontMatter"])
        else:
            group, trace = run["key"], run
            meta = run
            automated, judged = run["probes"], run["judge"]
            trees[group].add(run["tree"])
            front.update(run["injectedFrontMatter"])
        common.add(meta["common"])
        judge = run["judgeTrace"]
        assert trace["model"] == spec["worker"] and judge["model"] == spec["judge"] != spec["worker"]
        assert date(registered["utc"]) < date(trace["start"]) <= date(trace["end"]) < date(judge["start"])
        assert not trace["skills"] and not trace["mcp"] and sorted(trace["tools"]) == ["Edit","Read"]
        assert len(automated)==8 and len(judged)==2 and all(point in (0,1) for point in automated+judged)
        assert run["total"] == sum(automated+judged)
        sessions.update([trace["session"],judge["session"]])
        scores[group].append(run["total"])
        requested = {c["path"] for c in trace["calls"] if c.get("op",c.get("tool"))=="Read" and c.get("success",c.get("ok"))}
        actual = set(trace.get("osOpened",trace.get("opened")))
        guidance = requested & inputs
        assert requested <= actual
        assert guidance == {section["path"] for section in trace["guidanceSections"]}
        assert ((actual-requested) & inputs) <= {".coderabbit.yaml"}
        assert group!="C" or not actual & inputs
        reads[name].update(guidance)
        startup.update((actual-requested) & inputs)
        ext = "js" if name=="relay" else "mjs"
        assert sha(packet.read(f"builds/{ident}.{ext}")) == run["artifact"]
        assert sha(packet.read(f"blind/{ident}.diff")) == run.get("packet",run.get("blind"))
    assert len(common) == 1 and len(set.union(*trees.values())) == 3
    assert all(len(trees[k]) == 1 and len(scores[k]) == 3 for k in "ABC")
    medians = {k:median(scores[k]) for k in "ABC"}
    a,b,c = medians.values()
    selected = "A" if a >= max(b,c)+2 else "B" if b >= c+2 else "C"
    assert results["medians"]==medians and results["selection"]==selected
    print(name, dict(scores), medians, selected, dict(reads[name]))

def inventory(*args):
    data = subprocess.check_output(["bun", "scripts/agent-text-audit.ts", *args], cwd=repo)
    return {item["path"]:item for item in json.loads(data)}

def claims():
    kinds = defaultdict(set)
    ranges = defaultdict(dict)
    for table in ["claims.tsv", "specs.tsv"]:
        with (audit/table).open() as f:
            for row in csv.DictReader(f, delimiter="\t"):
                path = row["path"]
                assert row["evidence"]
                if path not in ranges:
                    raw = subprocess.check_output(["git","show",base+":"+path],cwd=repo)
                    assert len(raw) == int(row["bytes"])
                    ranges[path] = dict.fromkeys(range(1,raw.count(b"\n")+int(not raw.endswith(b"\n"))+1))
                for kind in "REJ":
                    for part in filter(None,row[kind].split(",")):
                        ends = list(map(int,part.split("-")))
                        assert 0 < ends[0] <= ends[-1]
                        for line in range(ends[0],ends[-1]+1):
                            assert ranges[path][line] is None, (path,line)
                            ranges[path][line] = kind
                        kinds[path].add(kind)
    for path, lines in ranges.items():
        assert path.endswith(".ts") or all(lines.values()),path
    return kinds

for name in ("relay","prompts"):
    task(name)
assert len(sessions)==36
old, new, categories = inventory(base), inventory(), claims()
assert inputs == {path for path,item in old.items() if item["kind"]!="skill-asset" or path.endswith("/evals.json")}
print(len(old),"baseline files,",len(categories),"classified paths,",len(inputs-reads["relay"].keys()-reads["prompts"].keys()),"never requested")
if "--inventory" in sys.argv:
    with (audit/"inventory.tsv").open("w") as stream:
        out = csv.writer(stream,delimiter="\t",lineterminator="\n")
        out.writerow(["path","kind","before_bytes","after_bytes","claims","relay_reads","prompt_reads","front_matter","incidental_opens"])
        for path in sorted(old.keys() | new.keys()):
            kind = (old.get(path) or new[path])["kind"]
            if path in categories:
                status = "".join(k for k in "REJ" if k in categories[path])
            elif path=="audit/agent-text/report.md":
                status = "audit result"
            elif kind == "skill-asset":
                status = "executable/data"
            elif path in ("CODE_OF_CONDUCT.md","THIRD_PARTY_NOTICES.md"):
                status = "legal/community"
            else:
                assert path=="CHANGELOG.md" or path.startswith("changelog.d/"),path
                status = "release data"
            out.writerow([path,kind,old.get(path,{}).get("bytes",0),new.get(path,{}).get("bytes",0),status,
                          reads["relay"][path],reads["prompts"][path],front[path],startup[path]])
