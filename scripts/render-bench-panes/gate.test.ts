import { describe, expect, test } from "bun:test";
import { baselineNote, confirmed, creep, exitCode, judgeRow, ROUNDS, ROWS, runnerDrift, type Baseline, type Row, type RowKind, type Side } from "./gate.ts";

const side = (busyPct: number, { writesPct = 99, framesPct = 99, drainMs = 100, failures = 0, rounds = ROUNDS } = {}): Side => ({
  samples: Array.from({ length: rounds }, () => ({ rendererKind: "dom", busyPct, writesPct, framesPct, drainMs })), failures,
});
const row = (scene: string): Row => ROWS.find((each) => each.scene === scene)!;
const judge = (scene: string, base: Side, candidate: Side) => judgeRow(row(scene), { scene, base, candidate });

describe("a row", () => {
  test.each([
    ["15", 50, 54.5, "pass"],
    ["15", 50, 55.5, "regression"],
    ["15", 30, 33.5, "pass"],
    ["1", 14, 15.6, "regression"],
    ["1", 14, 15.3, "pass"],
    ["50/6", 52, 50, "pass"],
    ["50/6", 52, 58, "regression"],
  ] as const)("%s panes: %d%% -> %d%% busy is a %s", (scene, base, candidate, kind) => {
    expect(judge(scene, side(base), side(candidate)).kind).toBe(kind);
  });

  test("is not compared where the base did not get its work done", () => {
    expect(judge("15", side(50, { writesPct: 90 }), side(80)).kind).toBe("inconclusive");
    expect(judge("15", side(50, { framesPct: 96 }), side(80)).kind).toBe("inconclusive");
  });

  test("a candidate that falls behind where the base kept up is slower, even at a lower busy share", () => {
    expect(judge("15", side(50), side(40, { writesPct: 80 })).kind).toBe("regression");
    expect(judge("15", side(50), side(40, { framesPct: 90 })).kind).toBe("regression");
  });

  test("a candidate that draws its last output much later is slower, even when a longer window lowers its busy share", () => {
    expect(judge("15", side(50, { drainMs: 300 }), side(30, { drainMs: 5000 })).kind).toBe("regression");
    expect(judge("15", side(50, { drainMs: 300 }), side(50, { drainMs: 450 })).kind).toBe("pass");
    expect(judge("15", side(50, { drainMs: 100 }), side(50, { drainMs: 290 })).kind).toBe("pass");
  });

  test("the stress row is reported, never gated, also when a page run failed", () => {
    expect(judge("50", side(83, { writesPct: 56 }), side(99)).kind).toBe("reported");
    expect(judge("50", side(83), side(83, { failures: 1, rounds: 4 })).kind).toBe("reported");
    expect(judge("50", side(83, { failures: 1, rounds: 4 }), side(83)).kind).toBe("reported");
  });

  test("a candidate page that fails while the base's does not is a failure, not inconclusive", () => {
    expect(judge("1", side(14), side(14, { failures: 1, rounds: 4 })).kind).toBe("failure");
    expect(judge("1", side(14, { failures: 1, rounds: 4 }), side(14, { failures: 1, rounds: 4 })).kind).toBe("inconclusive");
  });

  test("missing rounds make a row inconclusive", () => {
    expect(judge("15", side(50), side(60, { rounds: 4 })).kind).toBe("inconclusive");
  });

  test("the median decides, not one slow round", () => {
    const candidate: Side = { samples: [50, 51, 49, 90, 50].map((busyPct) => ({ rendererKind: "dom", busyPct, writesPct: 99, framesPct: 99, drainMs: 100 })), failures: 0 };
    expect(judge("15", side(50), candidate).kind).toBe("pass");
  });
});

describe("the confirm pass", () => {
  const tripped = () => judge("15", side(50), side(60));
  const failed = () => judge("1", side(14), side(14, { failures: 1, rounds: 4 }));
  test("a trip seen once and not again passes", () => {
    expect(confirmed(tripped(), judge("15", side(50), side(51))).kind).toBe("pass");
  });
  test("a trip seen twice is a regression, and a failure seen twice is a failure", () => {
    expect(confirmed(tripped(), judge("15", side(50), side(59))).kind).toBe("regression");
    expect(confirmed(failed(), failed()).kind).toBe("failure");
  });
  test("a candidate failure seen once and not again passes", () => {
    expect(confirmed(failed(), judge("1", side(14), side(14))).kind).toBe("pass");
  });
  test("a confirm pass that says nothing, or says something else, stays inconclusive", () => {
    expect(confirmed(tripped(), judge("15", side(50, { writesPct: 90 }), side(60))).kind).toBe("inconclusive");
    expect(confirmed(tripped(), failed()).kind).toBe("inconclusive");
    expect(confirmed(tripped(), undefined).kind).toBe("inconclusive");
  });
});

describe("the exit", () => {
  const rows = (...kinds: RowKind[]) => kinds.map((kind, i) => ({ scene: String(i), kind, base: null, candidate: null, reason: "" }));
  test("0 passes, 3 is a regression, 1 a failure, and 4 an inconclusive run on main only", () => {
    expect(exitCode(rows("pass", "reported"), false)).toBe(0);
    expect(exitCode(rows("pass", "regression"), false)).toBe(3);
    expect(exitCode(rows("regression", "failure"), false)).toBe(1);
    expect(exitCode(rows("pass", "inconclusive"), false)).toBe(0);
    expect(exitCode(rows("pass", "inconclusive"), true)).toBe(4);
  });
});

describe("the baseline guards", () => {
  const baseline: Baseline = { protocol: 2, fingerprint: { cpu: "Intel(R) Xeon(R) Processor", cpus: 4, chromeMajor: 157 }, busyPct: { "1": 13.7, "15": 58.4, "50/6": 52.6 } };
  const same = baseline.fingerprint;
  const other = { ...same, chromeMajor: 158 };
  const recorded = { "1": 13.7, "15": 58.4, "50/6": 52.6 };

  test("a base side far from the record on the same runner class is drift; another class is not judged, and says so", () => {
    expect(runnerDrift(baseline, same, { "1": 14, "15": 58, "50/6": 53 })).toEqual([]);
    expect(runnerDrift(baseline, same, { "1": 14, "15": 70, "50/6": 53 })).toHaveLength(1);
    expect(runnerDrift(baseline, other, { "1": 30, "15": 90, "50/6": 90 })).toEqual([]);
    expect(baselineNote(baseline, other)).toContain("not this runner");
    expect(baselineNote(baseline, same)).toContain("applies to this runner");
  });

  test("a record made with another measuring window applies nowhere", () => {
    const old: Baseline = { ...baseline, protocol: 1 };
    expect(runnerDrift(old, same, { "1": 30, "15": 90, "50/6": 90 })).toEqual([]);
    expect(creep(old, same, recorded, { "1": 30, "15": 90, "50/6": 90 })).toEqual([]);
    expect(baselineNote(old, same)).toContain("another measuring window");
  });

  test("main more than 10% over the record is creep, only where its base still measures as recorded", () => {
    expect(creep(baseline, same, recorded, { "1": 14.5, "15": 63, "50/6": 55 })).toEqual([]);
    expect(creep(baseline, same, recorded, { "1": 14.5, "15": 65, "50/6": 55 })).toEqual(["15: main measures 65.0% busy, recorded 58.4%"]);
    // the runner moved: base and main both higher is drift, not creep
    expect(creep(baseline, same, { ...recorded, "15": 68 }, { "1": 14.5, "15": 68, "50/6": 55 })).toEqual([]);
    // inside the drift tolerance but not the control's: base and main both at 63% is the runner, not creep
    expect(creep(baseline, same, { ...recorded, "15": 63 }, { "1": 14.5, "15": 65, "50/6": 55 })).toEqual([]);
    expect(creep(baseline, other, recorded, { "1": 30, "15": 90, "50/6": 90 })).toEqual([]);
  });
});
