import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateValue } from "./workflow-expression.ts";

const script = fileURLToPath(new URL("./ci-runner-route.sh", import.meta.url));
const heartbeat = fileURLToPath(new URL("./self-hosted-runner/heartbeat.sh", import.meta.url));
const repo = "ovis-sh/ovis";
const github = "ubuntu-24.04";
const ours = ["self-hosted", "ovis-linux"];
const oursBrowser = ["self-hosted", "self-hosted-ovis-dedicated"];
/** What the route prints: the browser job follows the others to GitHub, and to our permanent runners. */
const printed = (labels: unknown): string => `linux=${JSON.stringify(labels)}\nlinux_browser=${JSON.stringify(labels === github ? github : oursBrowser)}\n`;

const created: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ci-runner-route-"));
  created.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

const bin = tempDir();
writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$2" >> "$FAKE_GH/calls"
case "$2" in
  */jobs*) id=\${2#*/runs/}; f=jobs-\${id%%/*} ;;
  *status=in_progress*) f=in_progress ;;
  *status=queued*) f=queued ;;
  *) f=newest ;;
esac
if [ -f "$FAKE_GH/refuse-$f" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
if [ -f "$FAKE_GH/down-$f" ]; then echo "gh: Service Unavailable (HTTP 503)" >&2; exit 1; fi
if [ -f "$FAKE_GH/stall-$f" ]; then n=0; while [ $((n += 1)) -le 150 ]; do echo >> "$FAKE_GH/alive"; /bin/sleep 0.1; done; exit 1; fi
if [ -f "$FAKE_GH/fail-$f" ]; then rm "$FAKE_GH/fail-$f"; echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi
cat "$FAKE_GH/$f.json"
`);
chmodSync(join(bin, "gh"), 0o755);
// the pauses between tries are noted, not waited for
writeFileSync(join(bin, "sleep"), '#!/bin/sh\necho "$1" >> "$FAKE_GH/slept"\n');
chmodSync(join(bin, "sleep"), 0o755);

type Job = { name: string; status: string; labels: string[]; created_at: string | null; started_at: string | null };
const ago = (seconds: number): string => new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d+Z$/, "Z");
const jobs = (count: number, status: string, labels: string[] = [github], since = 60): Job[] =>
  Array.from({ length: count }, () => ({ name: "Fast checks (1/3)", status, labels, created_at: ago(since), started_at: ago(since) }));
const running = (count: number, labels?: string[], since?: number) => jobs(count, "in_progress", labels, since);
const waiting = (count: number, labels?: string[], since?: number) => jobs(count, "queued", labels, since);
const detecting = (labels = ours, name = "Detect changes"): Job[] => [{ ...running(1, labels)[0]!, name }];

type List = "in_progress" | "queued" | "newest";
function actions(runs: Record<number, Job[]>, lists: List[] = ["in_progress"], updatedAgo = 30): string {
  const dir = tempDir();
  for (const list of ["in_progress", "queued", "newest"] as const) {
    const listed = lists.includes(list) ? Object.keys(runs) : [];
    writeFileSync(join(dir, `${list}.json`), JSON.stringify({ workflow_runs: listed.map((id) => ({ id: Number(id), status: "in_progress", updated_at: ago(updatedAgo) })) }));
  }
  for (const [id, list] of Object.entries(runs)) writeFileSync(join(dir, `jobs-${id}.json`), JSON.stringify({ jobs: list }));
  return dir;
}

/** The jobs of one run, and a limit that two runs fit under with two jobs to spare. */
const RUN = Number(/^run_jobs=(\d+)$/m.exec(readFileSync(script, "utf8"))![1]), SPARE = 2;
const pull = { EVENT_NAME: "pull_request", HEAD_REPO: repo, HOSTED_LIMIT: String(2 * RUN + SPARE), GITHUB_RUN_ID: "500" };
/** What heartbeat.sh wrote when it saw one of our runners online that long ago. */
const seen = (secondsAgo: number): string => String(Math.floor(Date.now() / 1000) - secondsAgo);
function route(env: Record<string, string>, path = script) {
  const { GITHUB_RUN_ID: _, ...inherited } = process.env;
  const result = spawnSync("bash", [path], { encoding: "utf8", timeout: 20_000, env: { ...inherited, PATH: `${bin}:${process.env["PATH"]}`, REPOSITORY: repo, RUNNERS_SEEN: seen(100), ...env } });
  expect(result.error).toBeUndefined();
  return result;
}
function linux(env: Record<string, string>): unknown {
  const { status, stdout, stderr } = route(env);
  expect(status, stderr).toBe(0);
  const labels: unknown = JSON.parse(/^linux=(.+)$/m.exec(stdout)![1]!);
  expect(stdout).toBe(printed(labels === github ? github : ours));
  return labels;
}

describe.skipIf(process.platform === "win32")("CI runner route", () => {
  it("takes GitHub's machines while this run's jobs fit under the limit, and ours over it", () => {
    for (const event of [pull, { ...pull, EVENT_NAME: "push", HEAD_REPO: "" }]) {
      expect(linux({ ...event, FAKE_GH: actions({}) })).toBe(github);
      expect(linux({ ...event, FAKE_GH: actions({ 1: running(RUN + SPARE - 5), 2: waiting(5) }) })).toBe(github);
      expect(linux({ ...event, FAKE_GH: actions({ 1: running(RUN + SPARE - 5), 2: waiting(6) }) })).toEqual(ours);
    }
  });

  it("counts GitHub's Windows and macOS machines, and no job that holds none of them", () => {
    const held = [...running(RUN + SPARE - 4), ...running(2, ["windows-latest"]), ...waiting(3, ["macos-15"])];
    const free = [...running(12, ours), ...waiting(3, ours), ...running(4, [github], 7 * 3600), ...waiting(4, [github], 90_000), ...jobs(4, "completed"), ...jobs(4, "waiting"), ...running(4, [])];
    expect(linux({ ...pull, FAKE_GH: actions({ 1: [...held, ...free] }) })).toEqual(ours);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: [...held.slice(1), ...free] }) })).toBe(github);
    // a run nothing has updated for a day in the queue and six hours of work is a stale record, and this run's own Detect changes ends before its jobs start
    expect(linux({ ...pull, FAKE_GH: actions({ 1: held }, ["in_progress"], 31 * 3600) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: held.slice(1), 500: detecting([github]) }) })).toBe(github);
  });

  it("counts a hosted job until GitHub's own six hours, in a run last updated before it began to wait", () => {
    const full = (minutes: number, updatedAgo = 30) => actions({ 1: [...running(RUN + SPARE), ...running(1, ["macos-15"], minutes * 60)] }, ["in_progress"], updatedAgo);
    expect(linux({ ...pull, FAKE_GH: full(75) })).toEqual(ours);
    expect(linux({ ...pull, FAKE_GH: full(355) })).toEqual(ours);
    expect(linux({ ...pull, FAKE_GH: full(7 * 60) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: full(75, 29 * 3600) })).toEqual(ours);
  });

  it("counts the jobs an older run is about to queue, so runs that start together do not all fit", () => {
    expect(linux({ ...pull, FAKE_GH: actions({ 499: detecting(), 500: detecting() }) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: actions({ 498: detecting(), 499: detecting(ours, "validate / Detect changes"), 500: detecting() }) })).toEqual(ours);
    // a newer run counts this one, not the other way round
    expect(linux({ ...pull, FAKE_GH: actions({ 500: detecting(), 501: detecting(), 502: detecting(), 503: detecting() }) })).toBe(github);
  });

  it("reserves a whole run for one whose jobs are not made yet, so three runs in their first seconds do not all fit", () => {
    const together = () => actions({ 498: [], 499: [], 500: [] });
    expect(linux({ ...pull, GITHUB_RUN_ID: "498", FAKE_GH: together() })).toBe(github);
    expect(linux({ ...pull, GITHUB_RUN_ID: "499", FAKE_GH: together() })).toBe(github);
    expect(linux({ ...pull, GITHUB_RUN_ID: "500", FAKE_GH: together() })).toEqual(ours);
  });

  it("reserves a whole run for one whose Detect changes just ended, or whose answer is cut, older or not", () => {
    const ended = detecting().map((job) => ({ ...job, status: "completed" }));
    expect(linux({ ...pull, FAKE_GH: actions({ 499: ended }) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: actions({ 499: ended, 501: ended }) })).toEqual(ours);
    expect(linux({ ...pull, FAKE_GH: actions({ 499: [...ended, ...running(1, ours)], 501: [...ended, ...running(1, ours)] }) })).toBe(github);
    const cut = (listed: Job[], total_count: number) => {
      const state = actions({ 1: running(3), 501: [] });
      writeFileSync(join(state, "jobs-501.json"), JSON.stringify({ total_count, jobs: listed }));
      return state;
    };
    expect(linux({ ...pull, FAKE_GH: cut(running(3), 3) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: cut(running(3), 23) })).toEqual(ours);
    expect(linux({ ...pull, FAKE_GH: cut([], 23) })).toEqual(ours);
  });

  it("stays at GitHub over the limit once eight jobs wait for our runners too", () => {
    expect(linux({ ...pull, FAKE_GH: actions({ 1: running(50), 2: waiting(8, ["ovis-linux", "self-hosted"]) }) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: running(50), 2: [...waiting(6, ours), ...waiting(2, oursBrowser)] }) })).toBe(github);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: running(50), 2: [...waiting(7, ours), ...waiting(9, ["self-hosted", "another-label"])] }) })).toEqual(ours);
  });

  it("reads a run once however many of GitHub's lists name it, and one that only the newest runs show", () => {
    const FAKE_GH = actions({ 1: running(RUN + SPARE) }, ["in_progress", "queued", "newest"]);
    expect(linux({ ...pull, FAKE_GH })).toBe(github);
    expect(jobReads(FAKE_GH)).toHaveLength(1);
    expect(linux({ ...pull, FAKE_GH: actions({ 1: running(RUN + SPARE + 1) }, ["newest"]) })).toEqual(ours);
  });

  it("obeys CI_HOSTED_LIMIT: 0 is always ours and 999 always GitHub, and refuses anything but a number", () => {
    const full = actions({ 1: running(60), 2: waiting(20, ours) });
    expect(linux({ ...pull, HOSTED_LIMIT: "0", FAKE_GH: full })).toEqual(ours);
    expect(linux({ ...pull, HOSTED_LIMIT: "0", FAKE_GH: tempDir() })).toEqual(ours);
    expect(linux({ ...pull, HOSTED_LIMIT: "999", FAKE_GH: actions({ 1: running(60) }) })).toBe(github);
    expect(linux({ ...pull, HOSTED_LIMIT: "999", FAKE_GH: tempDir() })).toBe(github);
    for (const HOSTED_LIMIT of ["", "-1", "4 8", "1000", "ten"]) {
      const result = route({ ...pull, HOSTED_LIMIT, FAKE_GH: full });
      expect([result.status, result.stdout]).toEqual([1, ""]);
      expect(result.stderr).toContain("::error::CI_HOSTED_LIMIT must be a number");
    }
  });

  it("never sends a fork's pull request or a hosted_only run to our runners", () => {
    const busy = actions({ 1: running(60) });
    for (const HOSTED_LIMIT of ["0", "48", ""]) {
      for (const EVENT_NAME of ["pull_request", "pull_request_target"]) {
        for (const HEAD_REPO of ["someone/ovis", ""]) expect(linux({ ...pull, EVENT_NAME, HEAD_REPO, HOSTED_LIMIT, FAKE_GH: busy })).toBe(github);
      }
      expect(linux({ ...pull, HOSTED_ONLY: "true", HOSTED_LIMIT, FAKE_GH: busy })).toBe(github);
    }
  });

  it("keeps a merge queue run on GitHub's machines: its event does not say whether a fork's pull request is in the group", () => {
    const queued = { ...pull, EVENT_NAME: "merge_group", HEAD_REPO: "" };
    const down = actions({ 1: running(1) });
    writeFileSync(join(down, "down-jobs-1"), "");
    for (const FAKE_GH of [actions({ 1: running(60) }), down]) expect(linux({ ...queued, FAKE_GH })).toBe(github);
    expect(linux({ ...queued, HOSTED_LIMIT: "0", FAKE_GH: tempDir() })).toBe(github);
  });

  it("sends no run to our runners unless one was seen online in the last five minutes, whatever the limit or an unknown count says", () => {
    const down = actions({ 1: running(1) });
    writeFileSync(join(down, "down-jobs-1"), "");
    const cases = [{ FAKE_GH: actions({ 1: running(60) }) }, { FAKE_GH: down }, { HOSTED_LIMIT: "0", FAKE_GH: tempDir() }];
    for (const env of cases) {
      for (const secondsAgo of [0, 270]) expect([secondsAgo, linux({ ...pull, ...env, RUNNERS_SEEN: seen(secondsAgo) })]).toEqual([secondsAgo, ours]);
      // too old, and any time still to come, which would stay fresh for longer than it should
      for (const secondsAgo of [330, -30, -3600]) expect([secondsAgo, linux({ ...pull, ...env, RUNNERS_SEEN: seen(secondsAgo) })]).toEqual([secondsAgo, github]);
      // never written, or not a time
      for (const RUNNERS_SEEN of ["", "yes", "-5", `${seen(0)}000`]) expect([RUNNERS_SEEN, linux({ ...pull, ...env, RUNNERS_SEEN })]).toEqual([RUNNERS_SEEN, github]);
    }
    const idle = tempDir();
    expect(route({ ...pull, RUNNERS_SEEN: "", FAKE_GH: idle }).stderr).toContain("none of our runners was seen online");
    expect(existsSync(join(idle, "calls"))).toBe(false);
  });

  it("has a heartbeat that says so only while a runner with the label it asks for is online", () => {
    const beat = (runners: { status: string; labels: string[] }[] | null) => {
      const dir = tempDir();
      if (runners) writeFileSync(join(dir, "runners.json"), JSON.stringify({ runners: runners.map(({ status, labels }, id) => ({ name: `r${id}`, status, labels: labels.map((name) => ({ name })) })) }));
      writeFileSync(join(dir, "gh"), `#!/bin/sh\nif [ "$1" = api ]; then for last; do :; done; jq -r "$last" "${dir}/runners.json"; else echo "$*" > "${dir}/set"; fi\n`, { mode: 0o755 });
      const { status } = spawnSync("bash", [heartbeat], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env["PATH"]}` } });
      return [status === 0, existsSync(join(dir, "set")) ? readFileSync(join(dir, "set"), "utf8") : null];
    };
    const other = { status: "online", labels: ["self-hosted", "another-label"] };
    const both = [...ours, "self-hosted-ovis-dedicated"];
    expect(beat([other, { status: "online", labels: both }])).toEqual([true, expect.stringMatching(/^variable set CI_RUNNERS_SEEN --repo ovis-sh\/ovis --body \d{10}\n$/)]);
    expect(beat([other, { status: "offline", labels: both }])).toEqual([true, null]);
    // a spot host alone would leave the browser job waiting
    expect(beat([{ status: "online", labels: ours }])).toEqual([true, null]);
    expect(beat([])).toEqual([true, null]);
    expect(beat(null)).toEqual([false, null]);
  });

  it("asks three times with a pause between, and takes our runners when the count stays unknown", () => {
    const slept = (state: string) => readFileSync(join(state, "slept"), "utf8");
    for (const f of ["in_progress", "newest", "jobs-1"]) {
      const again = actions({ 1: running(1), 2: running(1) });
      writeFileSync(join(again, `fail-${f}`), "");
      expect([f, linux({ ...pull, FAKE_GH: again }), slept(again)]).toEqual([f, github, "2\n"]);
      for (const how of ["down", "refuse"]) {
        const unread = actions({ 1: running(1), 2: running(1) });
        writeFileSync(join(unread, `${how}-${f}`), "");
        const result = route({ ...pull, FAKE_GH: unread });
        expect([how, f, result.status, result.stdout]).toEqual([how, f, 0, printed(ours)]);
        expect(result.stderr).toContain("::warning::how many hosted jobs run is unknown");
        if (how === "down") expect(slept(unread)).toBe("2\n4\n");
      }
    }
    // an answer without a body is no count either
    const empty = actions({ 1: running(1) });
    writeFileSync(join(empty, "jobs-1.json"), "");
    expect(linux({ ...pull, FAKE_GH: empty })).toEqual(ours);
  });

  const live = (count: number) => actions(Object.fromEntries(Array.from({ length: count }, (_, index) => [index + 1, running(1)])));
  const jobReads = (state: string) => readFileSync(join(state, "calls"), "utf8").split("\n").filter((call) => call.includes("/jobs"));

  it("answers at one deadline for the whole count when GitHub stalls, and leaves no read behind", () => {
    const source = readFileSync(script, "utf8");
    expect(source).toContain("\ndeadline=40\n");
    const short = join(tempDir(), "route.sh");
    writeFileSync(short, source.replace("\ndeadline=40\n", "\ndeadline=2\n"));
    for (const [runs, stalled] of [[60, Array.from({ length: 60 }, (_, index) => `jobs-${index + 1}`)], [1, ["newest"]]] as const) {
      const FAKE_GH = live(runs);
      for (const f of stalled) writeFileSync(join(FAKE_GH, `stall-${f}`), "");
      const began = performance.now();
      const result = route({ ...pull, FAKE_GH }, short);
      // one stalled read alone ends after 15 s
      expect(performance.now() - began).toBeLessThan(10_000);
      expect([result.status, result.stdout]).toEqual([0, printed(ours)]);
      expect(result.stderr).toContain("::warning::how many hosted jobs run is unknown");
      const alive = () => statSync(join(FAKE_GH, "alive")).size;
      const answered = alive();
      Bun.sleepSync(500);
      expect(alive()).toBe(answered);
    }
  }, 30_000);

  it("stops at the first runs whose jobs cannot be read, and reads none when more runs are live than GitHub has places", () => {
    const down = live(60);
    for (let id = 1; id <= 60; id += 1) writeFileSync(join(down, `down-jobs-${id}`), "");
    expect(linux({ ...pull, FAKE_GH: down })).toEqual(ours);
    // eight runs at a time, three tries each
    expect(jobReads(down).length).toBeLessThanOrEqual(24);
    for (const [runs, reads] of [[60, 60], [61, 0], [300, 0]] as const) {
      const FAKE_GH = live(runs);
      expect([runs, linux({ ...pull, FAKE_GH }), jobReads(FAKE_GH).length]).toEqual([runs, ours, reads]);
    }
  }, 30_000);

  it("counts a run as ci.yml's jobs after Detect changes, without the two that end it", () => {
    type CiJob = { strategy?: { matrix?: { shard?: unknown } } };
    const ci = Bun.YAML.parse(readFileSync(fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url)), "utf8")) as { jobs: Record<string, CiJob> };
    const count = Object.entries(ci.jobs).filter(([id]) => !["changes", "integration-browser", "verdict"].includes(id))
      .reduce((sum, [, job]) => {
        const parts = evaluateValue(job.strategy?.matrix?.shard, { needs: { changes: { outputs: {} } } });
        return sum + (Array.isArray(parts) ? parts.length : 1);
      }, 0);
    expect(readFileSync(script, "utf8")).toContain(`\nrun_jobs=${count}\n`);
  });
});
