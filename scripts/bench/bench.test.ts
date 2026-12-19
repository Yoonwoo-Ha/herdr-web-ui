import { describe, expect, it } from "bun:test";
import type { HerdrPane, SlashCommand } from "../../packages/protocol/protocol.ts";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definitionOf, DIMENSIONS, METRICS, metricIds, meetsTarget, type Dimension, type DimensionRecord, type Pair } from "./definition.ts";
import recorded from "./baseline.json";
import { endingOf } from "./chat.ts";
import { parseDimension, printDimension, sameFolder } from "./dimension.ts";
import { loadRecord, overLoaded, runningTasks, steadyPair } from "./machine.ts";
import { baselineOf, pairedNoise, stable, summaryMarkdown, type BenchResult } from "./report.ts";
import { EXIT, exitCode, parseOnly, recordOf } from "./run.ts";
import { median, percentile, single, spread, summarize } from "./stats.ts";

const skipped = (): Record<Dimension, DimensionRecord> =>
  Object.fromEntries(DIMENSIONS.map((dimension) => [dimension, { status: "skipped" }])) as Record<Dimension, DimensionRecord>;

function result(dimensions: Partial<Record<Dimension, DimensionRecord>>, highest = 1): BenchResult {
  return {
    schema: 1, startedAt: "2026-12-14T00:00:00.000Z", finishedAt: "2026-12-14T00:10:00.000Z",
    commit: { sha: "a".repeat(40), subject: "test", base: null },
    machine: { host: "box", os: "linux", cpu: "cpu", cpus: 10, memoryGb: 16, bun: "1.4.4" },
    load: loadRecord("running-tasks", 6, [1, highest], { before: 0.5, after: 3 }), options: { only: [...DIMENSIONS], runs: 30, base: null },
    dimensions: { ...skipped(), ...dimensions },
  };
}

describe("chat completeness", () => {
  const pane = (agent: string) => ({ pane_id: "bench", terminal_id: "bench", agent }) as HerdrPane;
  const row = (picker?: SlashCommand["picker"]): SlashCommand => ({
    name: "model", description: "", source: "builtin", forms: [{ match: "other", interaction: "unknown" }], ...(picker && { picker }),
  });

  it("counts a command whose argument Chat picks in the pane's model switch as ending in Chat, sent bare", () => {
    expect([endingOf("agy", row(), [row()], pane("agy"), true), endingOf("agy", row("model"), [row("model")], pane("agy"), true)]).toEqual(["terminal", "dialog"]);
  });

  it("leaves that command in the terminal where the host types no commands and the switch is a typed one, not where it is asked as data", () => {
    const ending = (agent: "agy" | "codex") => endingOf(agent, row("model"), [row("model")], pane(agent), false);
    expect([ending("agy"), ending("codex")]).toEqual(["terminal", "dialog"]);
  });
});

describe("the definition", () => {
  it("gives every metric a unit, a direction, a target, a procedure and a reason", () => {
    for (const metric of METRICS) {
      expect(metric.procedure.length, metric.id).toBeGreaterThan(40);
      expect(metric.why.length, metric.id).toBeGreaterThan(20);
      expect(DIMENSIONS, metric.id).toContain(metric.dimension);
    }
  });

  it("expands each id's lists and finds the definition of a concrete id", () => {
    const ids = metricIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("speed.new_tab_22.webgl2");
    expect(ids).toContain("calm.accent_share.chat-phone.dark");
    expect(definitionOf("correctness.wrong_sends.agy")?.target).toEqual({ kind: "exact", value: 0 });
    expect(definitionOf("speed.new_tab_22.canvas")).toBeUndefined();
  });

  it("judges a value against an absolute target and leaves a baseline target unjudged", () => {
    expect(meetsTarget({ kind: "exact", value: 0 }, single(0))).toBe(true);
    expect(meetsTarget({ kind: "exact", value: 0 }, single(1))).toBe(false);
    expect(meetsTarget({ kind: "most", value: 100 }, single(100.01))).toBe(false);
    expect(meetsTarget({ kind: "least", value: 100 }, single(100))).toBe(true);
    expect(meetsTarget({ kind: "baseline", tolerancePercent: 10 }, single(5))).toBeNull();
  });
});

describe("the statistics", () => {
  it("takes the middle sample, the nearest-rank 95th and the deviation around the median", () => {
    const samples = Array.from({ length: 20 }, (_, index) => index + 1);
    expect(median(samples)).toBe(10.5);
    expect(percentile(samples, 95)).toBe(19);
    expect(summarize([5, 1, 9])).toEqual({ n: 3, median: 5, p95: 9, min: 1, max: 9, mad: 4 });
    expect(() => median([])).toThrow();
  });

  it("measures the spread of runs as a share of their middle, and of a zero count as its range", () => {
    expect(spread([100, 104, 96])).toEqual({ percent: 8, absolute: 8 });
    expect(spread([0, 0, 2])).toEqual({ percent: null, absolute: 2 });
  });
});

describe("the load rule", () => {
  it("reads the tasks running now from the kernel's line, and none from a line without them", () => {
    expect(runningTasks("19.02 20.39 19.60 12/3561 3647\n")).toBe(12);
    expect(runningTasks("0.52 0.41 0.40\n")).toBeNull();
  });

  it("rejects a run whose highest reading passed the limit it was given, and none that was given no limit", () => {
    expect(overLoaded(6, 6)).toBe(false);
    expect(overLoaded(600, null)).toBe(false);
    expect(loadRecord("running-tasks", null, [1, 600], { before: 0.5, after: 3 }).rejected).toBe(false);
    expect(loadRecord("running-tasks", 6, [1, 7, 2], { before: 0.5, after: 3 })).toMatchObject({ highest: 7, rejected: true, busy: [1, 7, 2] });
    expect(loadRecord("running-tasks", 6, [1, 2], { before: 0.5, after: 30 }).rejected).toBe(false);
  });

  it("ends a loaded run with its own exit code, whatever the dimensions say", () => {
    expect(exitCode(result({ chat: { status: "ok", metrics: {}, unmeasured: [] } }, 9))).toBe(EXIT.loaded);
    expect(exitCode(result({ chat: { status: "error", error: "x" } }, 9))).toBe(EXIT.loaded);
  });
});

describe("a run's result", () => {
  it("fails the run when a dimension failed, and passes one whose others were only skipped", () => {
    expect(exitCode(result({ chat: { status: "ok", metrics: {}, unmeasured: [] } }))).toBe(EXIT.ok);
    expect(exitCode(result({ chat: { status: "ok", metrics: {}, unmeasured: [] }, speed: { status: "error", error: "no browser" } }))).toBe(EXIT.failed);
  });

  it("fails a dimension one of whose scenarios stopped, and keeps what the others measured", () => {
    const record = recordOf([
      { metrics: { "correctness.wrong_approvals.pi": single(0) }, unmeasured: [] },
      { metrics: {}, unmeasured: [], failed: [{ id: "correctness.wrong_sends.pi", reason: "the scenario stopped" }] },
    ], 1);
    expect(record).toMatchObject({ status: "error", error: "correctness.wrong_sends.pi: the scenario stopped" });
    expect(record.metrics?.["correctness.wrong_approvals.pi"]?.median).toBe(0);
    expect(exitCode(result({ correctness: record }))).toBe(EXIT.failed);
    expect(recordOf([{ metrics: {}, unmeasured: [{ id: "correctness.wrong_approvals.agy", reason: "no stand-in" }] }], 1).status).toBe("ok");
    expect(recordOf([{ metrics: { "correctness.wrong_approvals.pi": single(0) }, unmeasured: [] }], 1).status).toBe("ok");
  });

  it("fails a dimension that reports a metric the definition does not hold", () => {
    const record = recordOf([{ metrics: { "speed.typing_echo.dom": single(20), "speed.typing_echo.canvas": single(20) }, unmeasured: [] }], 1);
    expect(record).toMatchObject({ status: "error", error: "speed.typing_echo.canvas: no such metric in scripts/bench/definition.ts" });
  });

  it("never lists a failed, skipped or unmeasured metric as meeting its target", () => {
    const page = summaryMarkdown(result({
      correctness: { status: "ok", metrics: { "correctness.wrong_sends.claude": single(2) }, unmeasured: [{ id: "correctness.wrong_approvals.agy", reason: "no adapter" }] },
      speed: { status: "error", error: "no browser" },
    }));
    expect(page).toContain("| correctness.wrong_sends.claude | 2 count | 2 count | 1 | 0 count | misses |");
    expect(page).toContain("Not measured: correctness.wrong_approvals.agy: no adapter");
    expect(page).toContain("## Speed: error");
    expect(page).toContain("## Chat completeness: skipped");
    expect(page).not.toContain("| speed.");
  });

  it("shows the numbers of a failed dimension and of a rejected run, and judges none of them", () => {
    const measured = { metrics: { "correctness.wrong_approvals.pi": single(0) }, unmeasured: [] };
    const failed = summaryMarkdown(result({ correctness: recordOf([measured, { metrics: {}, unmeasured: [], failed: [{ id: "correctness", reason: "a script stopped" }] }], 1) }));
    expect(failed).toContain("| correctness.wrong_approvals.pi | 0 count | 0 count | 1 | 0 count | not counted |");
    const loaded = summaryMarkdown(result({ correctness: { status: "ok", ...measured } }, 9));
    expect(loaded).toContain("| correctness.wrong_approvals.pi | 0 count | 0 count | 1 | 0 count | not counted |");
    expect(`${failed}${loaded}`).not.toContain("| meets |");
  });

  it("says in its first lines that a loaded run is no measurement", () => {
    expect(summaryMarkdown(result({}, 9))).toContain("REJECTED");
    expect(summaryMarkdown(result({}))).not.toContain("REJECTED");
  });

  it("takes --only as a list of dimensions and refuses a name that is none", () => {
    expect(parseOnly(undefined)).toEqual([...DIMENSIONS]);
    expect(parseOnly("speed, chat")).toEqual(["chat", "speed"]);
    expect(() => parseOnly("fast")).toThrow();
  });

  it("reads a dimension's result from between its markers, and none from a script that printed none", () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (text: string) => { lines.push(text); };
    try { printDimension({ metrics: { "chat.terminal_required.pi": single(1) }, unmeasured: [] }); } finally { console.log = log; }
    expect(parseDimension(`building...\n${lines.join("\n")}\n`)?.metrics["chat.terminal_required.pi"]?.median).toBe(1);
    expect(parseDimension("building...\nError: no browser\n")).toBeNull();
  });

  it("knows a folder by another name, so a screenshot baseline cannot be the run's own folder through a link", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-bench-test-"));
    try {
      const shots = join(root, "out", "shots");
      mkdirSync(shots, { recursive: true });
      symlinkSync(shots, join(root, "earlier"));
      expect(sameFolder(join(root, "earlier"), shots)).toBe(true);
      expect(sameFolder(join(root, "out", "..", "out", "shots"), shots)).toBe(true);
      expect(sameFolder(join(root, "out"), shots)).toBe(false);
      expect(sameFolder(join(root, "not-made-yet"), shots)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a pair", () => {
  const pair = (base: number, candidate: number, busy: [number | null, number | null] = [5, 5]): Pair => ({
    base: single(base), candidate: single(candidate), busy: { base: busy[0], candidate: busy[1] },
    difference: candidate - base, percent: base === 0 ? null : (100 * (candidate - base)) / base, steady: steadyPair(busy[0], busy[1]),
  });

  it("is steady while the machine's load stayed alike between its sides, and not when it changed a lot", () => {
    expect(steadyPair(12, 16)).toBe(true);
    expect(steadyPair(12, 30)).toBe(false);
    expect(steadyPair(1, 4)).toBe(true);
    expect(steadyPair(1, 5)).toBe(false);
    expect(steadyPair(null, 40)).toBe(false);
  });

  it("counts only steady pairs, and names the worst of them", () => {
    expect(pairedNoise([pair(100, 103), pair(100, 96), pair(100, 180, [5, 40])])).toEqual({ pairs: 2, unsteady: 1, medianPercent: -0.5, worstPercent: 4, worstDifference: 4 });
    expect(pairedNoise([pair(0, 0)])).toEqual({ pairs: 1, unsteady: 0, medianPercent: null, worstPercent: null, worstDifference: 0 });
  });

  it("decides the gate where pairs were measured, whatever the runs' own medians did under load", () => {
    const entry = { median: 150, p95: 170, spreadPercent: 60, spreadAbsolute: 90 };
    expect(stable(entry, "ms")).toBe(false);
    expect(stable({ ...entry, paired: pairedNoise([pair(100, 103), pair(200, 196)]) }, "ms")).toBe(true);
    expect(stable({ ...entry, paired: pairedNoise([pair(100, 115)]) }, "ms")).toBe(false);
    expect(stable({ ...entry, spreadPercent: 2, paired: pairedNoise([pair(100, 101, [5, 40])]) }, "ms")).toBe(false);
  });

  it("does not hide a change from zero or certify a lone pair", () => {
    const entry = { spreadPercent: 0, spreadAbsolute: 0 };
    const gate = (...pairs: Pair[]) => stable({ ...entry, paired: pairedNoise(pairs) }, "ms");
    expect(gate(pair(100, 100))).toBe(false);
    expect(gate(pair(0, 0), pair(100, 101))).toBe(true);
    expect(gate(pair(0, 4), pair(100, 101))).toBe(false);
    expect(gate(pair(100, 100), pair(100, 101, [null, null]))).toBe(false);
  });

  it("is shown beside its metric, and one whose load changed is said not to count", () => {
    const page = summaryMarkdown(result({ speed: { status: "ok", metrics: { "speed.typing_echo.dom": single(41) }, unmeasured: [], paired: { "speed.typing_echo.dom": pair(40, 41, [5, 40]) } } }));
    expect(page).toContain("| speed.typing_echo.dom | 40 ms | 41 ms | +1 ms (+2.5%) | 5, 40 | load changed, not counted |");
  });
});

describe("a baseline", () => {
  const run = (echo: number, wrong: number) => result({
    speed: { status: "ok", metrics: { "speed.typing_echo.dom": summarize([echo, echo + 1, echo + 2]) }, unmeasured: [] },
    correctness: { status: "ok", metrics: { "correctness.wrong_sends.codex": single(wrong) }, unmeasured: [] },
  });

  it("keeps the middle of the runs and calls a metric stable only while the runs agree", () => {
    const baseline = baselineOf([run(40, 0), run(41, 0), run(42, 0)], "2026-12-14");
    expect(baseline.metrics["speed.typing_echo.dom"]).toEqual({ median: 42, p95: 43, gate: "stable", spreadPercent: 4.76, spreadAbsolute: 2 });
    expect(baseline.metrics["correctness.wrong_sends.codex"]?.gate).toBe("stable");
    const moved = baselineOf([run(40, 0), run(60, 1)], "2026-12-14");
    expect(moved.metrics["speed.typing_echo.dom"]?.gate).toBe("noisy");
    expect(moved.metrics["correctness.wrong_sends.codex"]?.gate).toBe("noisy");
  });

  it("lets a count move by nothing, and any other value by no more than rounding or the limit", () => {
    expect(stable({ spreadPercent: 5.13, spreadAbsolute: 1 }, "count")).toBe(false);
    expect(stable({ spreadPercent: 0, spreadAbsolute: 0 }, "count")).toBe(true);
    expect(stable({ spreadPercent: 200, spreadAbsolute: 0.01 }, "percent")).toBe(true);
    expect(stable({ spreadPercent: null, spreadAbsolute: 1 }, "percent")).toBe(false);
    expect(stable({ spreadPercent: 5.13, spreadAbsolute: 1 }, "ms")).toBe(true);
  });

  it("takes no run that was rejected for load", () => {
    expect(() => baselineOf([run(40, 0), result({}, 9)], "2026-12-14")).toThrow(/rejected for load/);
  });

  it("takes runs of one commit on one machine only", () => {
    const elsewhere = { ...run(41, 0), machine: { ...run(41, 0).machine, host: "another-box" } };
    const later = { ...run(41, 0), commit: { ...run(41, 0).commit, sha: "f".repeat(40) } };
    expect(() => baselineOf([run(40, 0), elsewhere], "2026-12-14")).toThrow(/more than one commit or machine/);
    expect(() => baselineOf([run(40, 0), later], "2026-12-14")).toThrow(/more than one commit or machine/);
  });

  it("refuses a lone run, a failed dimension with partial numbers and changes in coverage", () => {
    const a = run(40, 0);
    const compare = (speed: DimensionRecord) => baselineOf([a, { ...a, dimensions: { ...a.dimensions, speed } }], "2026-12-14");
    expect(() => baselineOf([a], "2026-12-14")).toThrow(/two runs/);
    expect(() => compare({ ...a.dimensions.speed, status: "error" })).toThrow(/incomplete/);
    expect(() => compare({ status: "ok", metrics: {} })).toThrow(/coverage/);
    expect(() => compare({ status: "ok", metrics: { "speed.typing_echo.dom": single(40) } })).toThrow(/sample count/);
  });

  it("keeps different runtimes, sample plans and A/B comparisons out of a noise baseline", () => {
    const a = run(40, 0);
    const baseline = (b: BenchResult) => baselineOf([a, b], "2026-12-14");
    expect(() => baseline({ ...a, machine: { ...a.machine, bun: "1.5.0" } })).toThrow(/machine/);
    expect(() => baseline({ ...a, machine: { ...a.machine, os: "darwin" } })).toThrow(/machine/);
    expect(() => baseline({ ...a, options: { ...a.options, runs: 10 } })).toThrow(/settings/);
    const paired = { ...a, options: { ...a.options, base: "/other" } };
    expect(() => baselineOf([paired, paired], "2026-12-14")).toThrow(/same revision/);
  });

  it("accepts two verified repeats and refuses missing pairs and invalid timings", () => {
    const a = run(40, 0);
    const id = "speed.typing_echo.dom";
    const measured = a.dimensions.speed.metrics![id]!;
    const pair: Pair = { base: measured, candidate: measured, difference: 0, percent: 0, steady: true, busy: { base: 1, candidate: 1 } };
    const paired = (speed: DimensionRecord) => ({ ...a, options: { ...a.options, base: "/copy" }, sameRevision: true, dimensions: { ...a.dimensions, speed } });
    const repeat = paired({ ...a.dimensions.speed, paired: { [id]: pair } });
    expect(baselineOf([repeat, repeat], "2026-12-14").metrics[id]?.gate).toBe("stable");
    expect(() => baselineOf([repeat, paired(a.dimensions.speed)], "2026-12-14")).toThrow(/incomplete pairs/);
    const invalid = paired({ ...repeat.dimensions.speed, metrics: { [id]: { ...measured, median: NaN } } });
    expect(() => baselineOf([repeat, invalid], "2026-12-14")).toThrow(/invalid summary/);
  });

  it("is recorded from at least five runs, for metrics the definition holds, each with its gate mark", () => {
    expect(recorded.runs).toBeGreaterThanOrEqual(5);
    expect(Object.keys(recorded.metrics).filter((id) => definitionOf(id) === undefined)).toEqual([]);
    expect(Object.entries(recorded.metrics).filter(([, entry]) => entry.gate !== "stable" && entry.gate !== "noisy").map(([id]) => id)).toEqual([]);
  });
});
