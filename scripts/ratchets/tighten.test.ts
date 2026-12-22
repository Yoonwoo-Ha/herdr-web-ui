import { describe, expect, it } from "bun:test";
import { withTempDir } from "../../packages/protocol/fs-test-helpers.ts";
import { spawnSync } from "node:child_process";
import { readFileSync, symlinkSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { repo } from "../source-scan.ts";
import { AGENT_FOLDERS, CYCLES, LINT_CORRECTNESS, LONG_FILES, SUPPRESSIONS, VIOLATIONS } from "./measure.ts";
import { LintSetupError } from "./lint.ts";
import { type Records, callerPaths, contains, heldMeasures, lowered, measuredEntries, parseOptions, recordText, regained, runCli, tighten, tightenCounts, tightenCycles, tightenLongFiles } from "./tighten.ts";

describe("tightening long files", () => {
  const record = { limit: 1500, roles: ["host"], files: { "a.ts": 2000, "b.ts": 1800, "c.ts": 1700, "gone.ts": 1600, "strict.ts": 1200 } };

  it("lowers an entry with headroom and takes out one the limit now holds lower or whose file is gone", () => {
    expect(tightenLongFiles(record, new Map([["a.ts", 1700], ["b.ts", 1800], ["c.ts", 1500], ["strict.ts", 1300]])).files)
      .toEqual({ "a.ts": 1870, "b.ts": 1800, "strict.ts": 1200 });
  });

  it("keeps an entry at or under the limit, which the limit would loosen, and lowers it to its file", () => {
    expect(tightenLongFiles(record, new Map([["strict.ts", 1100]])).files["strict.ts"]).toBe(1100);
  });

  it("never raises an entry, and never lists a file the record does not", () => {
    expect(tightenLongFiles(record, new Map([["a.ts", 2100], ["b.ts", 1800], ["c.ts", 1700], ["gone.ts", 1600], ["strict.ts", 1400], ["new.ts", 3000]])).files)
      .toEqual({ "a.ts": 2000, "b.ts": 1800, "c.ts": 1700, "gone.ts": 1600, "strict.ts": 1200 });
  });
});

describe("tightening counts", () => {
  it("lowers each count to what its file makes and takes out a file that makes none", () => {
    expect(tightenCounts({ "a.ts": 3, "b.ts": 2, "c.ts": 1 }, { "a.ts": 1, "b.ts": 2 })).toEqual({ "a.ts": 1, "b.ts": 2 });
  });

  it("never raises a count, and never adds a file, whatever the files make", () => {
    const record = { "a.ts": 2, "b.ts": 1 };
    for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) for (let c = 0; c <= 2; c++) {
      const tight = tightenCounts(record, { "a.ts": a, "b.ts": b, "c.ts": c });
      expect(Object.keys(tight).every((file) => file in record && tight[file]! <= record[file as keyof typeof record] && tight[file]! > 0)).toBe(true);
    }
  });
});

describe("tightening cycles", () => {
  const record = [["a.ts", "b.ts", "c.ts"], ["d.ts", "e.ts"]];

  it("writes a cut cycle as what is left of it and drops one that is gone", () => {
    expect(tightenCycles(record, [["a.ts", "c.ts"]])).toEqual([["a.ts", "c.ts"]]);
    expect(tightenCycles(record, [["d.ts", "e.ts"], ["a.ts", "b.ts"]])).toEqual([["a.ts", "b.ts"], ["d.ts", "e.ts"]]);
  });

  it("never adds a cycle or a file the record does not hold, whatever cycles the code has", () => {
    const files = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"];
    const groups = Array.from({ length: 2 ** files.length }, (_, mask) => files.filter((_, at) => mask & (1 << at))).filter((group) => group.length > 1);
    for (const group of groups) {
      for (const cycle of tightenCycles(record, [group])) expect(record.some((known) => cycle.every((file) => known.includes(file)))).toBe(true);
    }
    expect(tightenCycles(record, [["a.ts", "b.ts", "c.ts", "f.ts"], ["e.ts", "f.ts"]])).toEqual([]);
  });
});

const defaults = { bytes: { limit: 65536, files: {} } };
const emptySizes = { bytes: new Map<string, number>() };

describe("the tighten report", () => {
  const records: Records = { longFiles: { ...defaults, limit: 1500, roles: ["host"], files: { "a.ts": 2000 } }, violations: { "v.ts": 2 }, agentFolders: {}, suppressions: { "s.ts": 3 }, lintCorrectness: {}, cycles: [["c.ts", "d.ts", "e.ts", "f.ts"]] };
  const holder = `${CYCLES} c.ts d.ts e.ts f.ts`;

  it("measures each recorded entry, and a recorded cycle by the cycles it holds", () => {
    expect(measuredEntries(records, { ...emptySizes, lengths: new Map([["a.ts", 1900], ["new.ts", 9000]]), violations: { "v.ts": 1, "w.ts": 4 }, agentFolders: {}, suppressions: { "s.ts": 2, "t.ts": 5 }, lintCorrectness: {}, cycles: [["d.ts", "c.ts"], ["x.ts", "y.ts"]] }))
      .toEqual({ counts: { [`${LONG_FILES} a.ts`]: 1900, [`${VIOLATIONS} v.ts`]: 1, [`${SUPPRESSIONS} s.ts`]: 2 }, cycles: { [holder]: [["c.ts", "d.ts"]] } });
  });

  it("names an entry that measures more than at the previous run, and no entry that is new or went down", () => {
    expect(regained({ counts: { "a": 1900, "b": 3, "c": 2 }, cycles: {} }, { counts: { "a": 1950, "b": 1, "c": 2, "d": 7 }, cycles: {} })).toEqual(["a: 1900 -> 1950"]);
  });

  it("names a recorded cycle whose cycles rejoined, though they hold as many files as before", () => {
    const before = { counts: {}, cycles: { [holder]: [["c.ts", "d.ts"], ["e.ts", "f.ts"]] } };
    expect(regained(before, { counts: {}, cycles: { [holder]: [["c.ts", "d.ts", "e.ts", "f.ts"]] } })).toEqual([`${holder}: [c.ts, d.ts] [e.ts, f.ts] -> [c.ts, d.ts, e.ts, f.ts]`]);
    expect(regained(before, { counts: {}, cycles: { [holder]: [["c.ts", "d.ts"]] } })).toEqual([]);
  });

  it("lists each lowered or removed entry with its old and new value", () => {
    expect(lowered(VIOLATIONS, { "v.ts": 2, "w.ts": 1, "x.ts": 3 }, { "v.ts": 1, "x.ts": 3 })).toEqual([`${VIOLATIONS} v.ts: 2 -> 1`, `${VIOLATIONS} w.ts: 1 -> removed`]);
  });

  it("gives the records, the body and the measures, the regained slack only against a previous run", () => {
    const now = { ...emptySizes, lengths: new Map([["a.ts", 1700]]), violations: { "v.ts": 2 }, agentFolders: {}, suppressions: { "s.ts": 1 }, lintCorrectness: {}, cycles: [["c.ts", "d.ts"]] };
    const result = tighten(records, now, { counts: { [`${VIOLATIONS} v.ts`]: 1 }, cycles: {} });
    expect(result.records).toEqual({ longFiles: { ...defaults, limit: 1500, roles: ["host"], files: { "a.ts": 1870 } }, violations: { "v.ts": 2 }, agentFolders: {}, suppressions: { "s.ts": 1 }, lintCorrectness: {}, cycles: [["c.ts", "d.ts"]] });
    expect(result.body.split("\n").filter((line) => line.startsWith("- "))).toEqual([`- ${LONG_FILES} a.ts: 2000 -> 1870`, `- ${SUPPRESSIONS} s.ts: 3 -> 1`, `- ${holder}: c.ts d.ts`, `- ${VIOLATIONS} v.ts: 1 -> 2`]);
    expect(tighten(records, now).body).not.toContain("Regained");
  });
});

describe("holding entries that open pull requests or an older main still need", () => {
  const records: Records = {
    longFiles: { ...defaults, limit: 1500, roles: ["host"], files: { "conversation.ts": 3934, "a.ts": 2000 } },
    violations: { "v.ts": 2 }, agentFolders: { "f.ts": 3 }, suppressions: {}, lintCorrectness: {}, cycles: [["c.ts", "d.ts", "e.ts", "f.ts"], ["x.ts", "y.ts"]],
  };
  const now = { ...emptySizes, lengths: new Map([["conversation.ts", 3500], ["a.ts", 1700]]), violations: { "v.ts": 1 }, agentFolders: { "f.ts": 1 }, suppressions: {}, lintCorrectness: {}, cycles: [["c.ts", "d.ts"]] };

  it("leaves the entry of a file a queued pull request grows under its old ceiling, so the merge group still passes", () => {
    const tight = tighten(records, now, undefined, { keep: new Set(["conversation.ts"]) });
    expect(tight.records.longFiles.files).toEqual({ "conversation.ts": 3934, "a.ts": 1870 });
    const queued = 3928;
    expect(queued <= tight.records.longFiles.files["conversation.ts"]!).toBe(true);
    expect(queued <= tighten(records, now).records.longFiles.files["conversation.ts"]!).toBe(false);
    expect(tight.body).toContain("## Held this round (an open pull request changes the file)\n\n- conversation.ts");
    expect(tight.measured.counts[`${LONG_FILES} conversation.ts`]).toBe(3500);
  });

  it("keeps a held file's count and the whole recorded cycle holding it, and lowers the rest", () => {
    const tight = tighten(records, now, undefined, { keep: new Set(["v.ts", "e.ts"]) });
    expect(tight.records.violations).toEqual({ "v.ts": 2 });
    expect(tight.records.agentFolders).toEqual({ "f.ts": 1 });
    expect(tight.records.cycles).toEqual([["c.ts", "d.ts", "e.ts", "f.ts"]]);
  });

  it("uses the larger of the floor and the current measure before adding headroom, without raising the ceiling", () => {
    const floor = { counts: { [`${LONG_FILES} conversation.ts`]: 3550, [`${LONG_FILES} a.ts`]: 4000, [`${VIOLATIONS} v.ts`]: 2, [`${AGENT_FOLDERS} f.ts`]: 0 }, cycles: { [`${CYCLES} x.ts y.ts`]: [["x.ts", "y.ts"]] } };
    const tight = tighten(records, now, undefined, { floor });
    expect(tight.records.longFiles.files).toEqual({ "conversation.ts": 3905, "a.ts": 2000 });
    expect(tight.records.violations).toEqual({ "v.ts": 2 });
    expect(tight.records.agentFolders).toEqual({ "f.ts": 1 });
    expect(tight.records.cycles).toEqual([["c.ts", "d.ts"], ["x.ts", "y.ts"]]);
  });

  it("joins a floor cycle and a cycle now that share a file into one, within the recorded group", () => {
    const floor = { counts: {}, cycles: { [`${CYCLES} c.ts d.ts e.ts f.ts`]: [["d.ts", "e.ts"]] } };
    expect(heldMeasures(records, now, new Set(), floor).cycles).toEqual([["c.ts", "d.ts", "e.ts"]]);
    expect(tighten(records, now, undefined, { floor }).records.cycles).toEqual([["c.ts", "d.ts", "e.ts"]]);
  });

  it("leaves out an earlier cycle that no group the record holds now holds, so it joins no live cycles of a group since split", () => {
    const split: Records = { longFiles: { ...defaults, limit: 1500, roles: ["host"], files: {} }, violations: {}, agentFolders: {}, suppressions: {}, lintCorrectness: {}, cycles: [["a.ts", "b.ts"], ["c.ts", "d.ts"]] };
    const floor = { counts: {}, cycles: { [`${CYCLES} a.ts b.ts c.ts d.ts`]: [["b.ts", "c.ts"]] } };
    const live = { ...emptySizes, lengths: new Map<string, number>(), violations: {}, agentFolders: {}, suppressions: {}, lintCorrectness: {}, cycles: [["a.ts", "b.ts"], ["c.ts", "d.ts"]] };
    expect(tighten(split, live, undefined, { floor }).records.cycles).toEqual([["a.ts", "b.ts"], ["c.ts", "d.ts"]]);
  });

  it("retains headroom above measured lines and bytes, but never above the old ceiling", () => {
    const entries = { ...records, longFiles: {
      ...records.longFiles,
      bytes: { ...defaults.bytes, files: { "a.ts": 90000, "b.test.ts": 180000 } },
    } };
    const found = { ...now, lengths: new Map([["a.ts", 1601], ["conversation.ts", 3900]]),
      bytes: new Map([["a.ts", 70001], ["b.test.ts", 140000]]) };
    const result = tighten(entries, found);
    expect(result.records.longFiles.files).toEqual({ "a.ts": 1762, "conversation.ts": 3934 });
    expect(result.records.longFiles.bytes.files).toEqual({ "a.ts": 77002, "b.test.ts": 140000 });
    expect(result.measured.counts[`${LONG_FILES} bytes a.ts`]).toBe(70001);
    expect(tighten(result.records, found).records).toEqual(result.records);
    found.lengths.set("a.ts", 1500);
    found.bytes.set("a.ts", 65536);
    expect(tighten(entries, found).records.longFiles.files["a.ts"]).toBeUndefined();
    expect(tighten(entries, found).records.longFiles.bytes.files["a.ts"]).toBeUndefined();
  });

  it("holds and floors suppressions.json as the other count records", () => {
    const withSuppressions: Records = { ...records, suppressions: { "s.ts": 4, "t.ts": 2 } };
    const found = { ...now, suppressions: { "s.ts": 1, "t.ts": 1 } };
    expect(tighten(withSuppressions, found).records.suppressions).toEqual({ "s.ts": 1, "t.ts": 1 });
    expect(tighten(withSuppressions, found, undefined, { keep: new Set(["s.ts"]) }).records.suppressions).toEqual({ "s.ts": 4, "t.ts": 1 });
    expect(tighten(withSuppressions, found, undefined, { floor: { counts: { [`${SUPPRESSIONS} t.ts`]: 2 }, cycles: {} } }).records.suppressions).toEqual({ "s.ts": 1, "t.ts": 2 });
  });

  it("lowers lint-correctness.json to each file's lint count, takes out a file with none, holds and floors it, and adds no file", () => {
    const withLint: Records = { ...records, lintCorrectness: { "l.ts": 3, "m.ts": 2, "n.ts": 1 } };
    const found = { ...now, lintCorrectness: { "l.ts": 2, "m.ts": 2, "new.ts": 4 } };
    expect(tighten(withLint, found).records.lintCorrectness).toEqual({ "l.ts": 2, "m.ts": 2 });
    expect(tighten(withLint, found).body).toContain(`- ${LINT_CORRECTNESS} l.ts: 3 -> 2`);
    expect(tighten(withLint, found, undefined, { keep: new Set(["l.ts"]) }).records.lintCorrectness).toEqual({ "l.ts": 3, "m.ts": 2 });
    expect(tighten(withLint, found, undefined, { floor: { counts: { [`${LINT_CORRECTNESS} n.ts`]: 1 }, cycles: {} } }).records.lintCorrectness).toEqual({ "l.ts": 2, "m.ts": 2, "n.ts": 1 });
  });

  it("never raises an entry or adds one, whatever is held and whatever the floor says", () => {
    for (const keep of [[], ["conversation.ts"], ["v.ts", "x.ts", "new.ts"]]) for (const scale of [0, 1, 2]) {
      const floor = { counts: { [`${LONG_FILES} conversation.ts`]: 3930 * scale, [`${VIOLATIONS} v.ts`]: 3 * scale, [`${VIOLATIONS} w.ts`]: 5 }, cycles: { [`${CYCLES} x.ts y.ts`]: scale ? [["x.ts", "y.ts"]] : [] } };
      const tight = tighten(records, now, undefined, { keep: new Set(keep), floor }).records;
      for (const [file, entry] of Object.entries(tight.longFiles.files)) expect(entry <= records.longFiles.files[file]!).toBe(true);
      for (const [file, count] of Object.entries(tight.violations)) expect(count <= (records.violations[file] ?? 0)).toBe(true);
      for (const cycle of tight.cycles) expect(records.cycles.some((known) => cycle.every((file) => known.includes(file)))).toBe(true);
    }
  });
});

describe("the tighten command line", () => {
  const inRepo = (path: string) => path.startsWith("/repo/");

  it("takes --measured, --since, --keep and --floor, and refuses an unknown option, a missing file, or measures written inside the repository", () => {
    expect(parseOptions(["--measured", "/tmp/now.json", "--since", "/tmp/last.json"], inRepo)).toEqual({ measured: "/tmp/now.json", since: "/tmp/last.json" });
    expect(parseOptions(["--keep", "/tmp/keep.txt", "--floor", "/tmp/base.json"], inRepo)).toEqual({ keep: "/tmp/keep.txt", floor: "/tmp/base.json" });
    expect(() => parseOptions(["--keep"], inRepo)).toThrow("--keep needs a file");
    expect(() => parseOptions(["--measure", "/tmp/now.json"], inRepo)).toThrow("unknown option --measure");
    expect(() => parseOptions(["--since"], inRepo)).toThrow("--since needs a file");
    expect(() => parseOptions(["--measured", "/repo/scripts/turn-waits.json"], inRepo)).toThrow("is inside the repository");
  });

  it("writes a record as the records are written, long-files.json's roles on one line", () => {
    expect(recordText({ limit: 1500, roles: ["web", "host"], files: { "a.ts": 2000 } })).toBe('{\n  "limit": 1500,\n  "roles": ["web", "host"],\n  "files": {\n    "a.ts": 2000\n  }\n}\n');
    expect(recordText([["a.ts", "b.ts"]])).toBe('[\n  [\n    "a.ts",\n    "b.ts"\n  ]\n]\n');
  });

  /** A repository of four records in memory, measured as `now` says, and the writes the command line makes. */
  const memory = (now: { lengths: Map<string, number>; violations: Record<string, number>; lintCorrectness?: Record<string, number> }, extra: Record<string, string> = {}) => {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ scripts: { lint: "bun scripts/ratchets/lint.ts --type-aware src" } }),
      ".oxlintrc.json": JSON.stringify({ ignorePatterns: ["src/vendor/**"] }),
      [LONG_FILES]: recordText({ ...defaults, limit: 1500, roles: ["host"], files: { "a.ts": 2000 } }),
      [VIOLATIONS]: recordText({ "v.ts": 2 }),
      [AGENT_FOLDERS]: recordText({}),
      [SUPPRESSIONS]: recordText({}),
      [LINT_CORRECTNESS]: recordText({}),
      [CYCLES]: recordText([]),
      ...extra,
    };
    const writes: string[] = [];
    const io = {
      read: (path: string) => { if (!(path in files)) throw new Error(`no file ${path}`); return files[path]!; },
      write: (path: string, text: string) => { writes.push(path); files[path] = text; },
      measure: () => ({ ...emptySizes, lintCorrectness: {}, ...now, agentFolders: {}, suppressions: {}, cycles: [] }),
      inRepo: (path: string) => path in files && !path.startsWith("/out/"),
    };
    return { files, writes, io };
  };

  it("reads --since before it writes --measured, so one file can carry the measures from run to run", () => {
    const previous = JSON.stringify({ counts: { [`${VIOLATIONS} v.ts`]: 1 }, cycles: {} });
    const { files, writes, io } = memory({ lengths: new Map([["a.ts", 1700]]), violations: { "v.ts": 2 } }, { "/out/m.json": previous });
    const body = runCli(["--since", "/out/m.json", "--measured", "/out/m.json"], io);
    expect(body).toContain(`- ${VIOLATIONS} v.ts: 1 -> 2`);
    expect(writes).toEqual([LONG_FILES, "/out/m.json"]);
    expect(JSON.parse(files["/out/m.json"]!).counts[`${VIOLATIONS} v.ts`]).toBe(2);
  });

  it("writes nothing when an option is refused or --since cannot be read", () => {
    const { writes, io } = memory({ lengths: new Map([["a.ts", 1700]]), violations: {} });
    expect(() => runCli(["--measured", VIOLATIONS], io)).toThrow("is inside the repository");
    expect(() => runCli(["--since", "/out/missing.json", "--measured", "/out/m.json"], io)).toThrow("no file /out/missing.json");
    expect(writes).toEqual([]);
  });

  it("reads --keep and --floor, holds a kept file's entry and lowers no entry under the floor", () => {
    const floor = JSON.stringify({ counts: { [`${LONG_FILES} a.ts`]: 1750 }, cycles: {} });
    const { files, io } = memory({ lengths: new Map([["a.ts", 1700]]), violations: { "v.ts": 1 } }, { "/out/keep.txt": "v.ts\n\n  other.ts\n", "/out/base.json": floor });
    const body = runCli(["--keep", "/out/keep.txt", "--floor", "/out/base.json"], io);
    expect(JSON.parse(files[LONG_FILES]!).files).toEqual({ "a.ts": 1925 });
    expect(JSON.parse(files[VIOLATIONS]!)).toEqual({ "v.ts": 2 });
    expect(body).toContain("- v.ts");
    expect(() => runCli(["--floor", "/out/keep.txt"], io)).toThrow();
  });

  it("writes no record, nor --measured, when the measure cannot be taken (an oxlint run that did not finish)", () => {
    const { writes, io } = memory({ lengths: new Map([["a.ts", 1700]]), violations: {} });
    const failing = { ...io, measure: () => { throw new LintSetupError("oxlint did not finish its run (signal SIGKILL)"); } };
    expect(() => runCli(["--measured", "/out/m.json"], failing)).toThrow("did not finish");
    expect(writes).toEqual([]);
  });

  it("refuses a lint-correctness.json count that is no number before it measures or writes", () => {
    const { writes, io } = memory({ lengths: new Map([["a.ts", 1700]]), violations: {} }, { [LINT_CORRECTNESS]: '{"l.ts": "9"}' });
    expect(() => runCli([], io)).toThrow("is no count");
    expect(writes).toEqual([]);
  });

  it("refuses a lint-correctness.json entry the lint run does not read, held or not, and keeps a held code file's entry", () => {
    for (const file of ["docs/a.md", "src/vendor/x.ts", "other/a.ts"]) {
      const { writes, io } = memory({ lengths: new Map([["a.ts", 1700]]), violations: {} }, { [LINT_CORRECTNESS]: JSON.stringify({ [file]: 1 }), "/out/keep.txt": `${file}\n` });
      expect(() => runCli(["--keep", "/out/keep.txt"], io)).toThrow("no code file the lint run reads");
      expect(writes).toEqual([]);
    }
    const { files, io } = memory({ lengths: new Map([["a.ts", 2000]]), violations: { "v.ts": 2 }, lintCorrectness: { "src/a.ts": 1, "src/b.ts": 1 } }, { [LINT_CORRECTNESS]: recordText({ "src/a.ts": 3, "src/b.ts": 2 }), "/out/keep.txt": "src/a.ts\n" });
    runCli(["--keep", "/out/keep.txt"], io);
    expect(JSON.parse(files[LINT_CORRECTNESS]!)).toEqual({ "src/a.ts": 3, "src/b.ts": 1 });
  });

  it("writes only the records that changed", () => {
    const { writes, io } = memory({ lengths: new Map([["a.ts", 2000]]), violations: { "v.ts": 2 } });
    expect(runCli([], io)).toContain("No entries need lowering.");
    expect(writes).toEqual([]);
  });

  it("refuses, run from outside the repository, measures written over a record by its path or a symlink, and leaves the record as it was", () => withTempDir("ovis-tighten-", (outside) => {
    const record = join(repo, "scripts", "turn-waits.json");
    const before = readFileSync(record, "utf8");
    symlinkSync(record, join(outside, "link.json"));
    for (const measured of [record, "link.json"]) {
      const run = spawnSync(process.execPath, [join(repo, "scripts", "ratchets", "tighten.ts"), "--measured", measured], { cwd: outside, encoding: "utf8" });
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("is inside the repository");
    }
    expect(readFileSync(record, "utf8")).toBe(before);
  }));

  it("resolves the files the caller names against the caller's folder, and nothing else", () => {
    const cwd = join(sep, "home", "me", "elsewhere");
    expect(callerPaths(["--measured", "m.json", "--since", "../last.json"], cwd)).toEqual(["--measured", resolve(cwd, "m.json"), "--since", resolve(cwd, "..", "last.json")]);
    expect(callerPaths(["--keep", "k.txt", "--floor", "b.json"], cwd)).toEqual(["--keep", resolve(cwd, "k.txt"), "--floor", resolve(cwd, "b.json")]);
    expect(callerPaths(["--since", "--measured", "m.json"], cwd)).toEqual(["--since", "--measured", resolve(cwd, "m.json")]);
  });

  it("tells a path under the repository from one beside it, by the platform's separators", () => {
    const root = join(sep, "repo");
    expect(contains(root, join(root, "scripts", "turn-waits.json"))).toBe(true);
    expect(contains(root, root)).toBe(true);
    expect(contains(root, join(root, "..foo", "x.json"))).toBe(true);
    expect(contains(root, join(sep, "repo-other", "x.json"))).toBe(false);
    expect(contains(root, join(sep, "tmp", "m.json"))).toBe(false);
  });
});
