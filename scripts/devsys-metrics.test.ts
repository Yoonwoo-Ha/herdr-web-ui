import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  apiRange, attempts, browserMatrixStats, Budget, classifyRunner, dayShards, dequeueReasons, failuresByJob, fastChecksByRunner, FULL_MODELS_WORKFLOW, fullModelsLine, gap, greenToMerged, inWindow, jobDurations,
  mergeStats, options, percentile, renderMarkdown, runDurationStats, sampleEvenly, searchNodes, stableStringify, waitStats, windowOf,
  type Job, type PullRequest, type Report, type Run, type Window,
} from "./devsys-metrics.ts";

const w: Window = { since: new Date("2026-12-01T00:00:00Z"), until: new Date("2026-12-08T00:00:00Z") };
const at = (minutes: number): string => new Date(Date.parse("2026-12-02T10:00:00Z") + minutes * 60_000).toISOString();
const SELF = { runner_name: "vm-pen-cc-01", labels: ["self-hosted", "ovis-vm"] };
const HOSTED = { runner_name: "GitHub Actions 3", labels: ["ubuntu-24.04"] };

function run(p: Partial<Run>): Run {
  return { id: 1, run_attempt: 1, event: "merge_group", status: "completed", conclusion: "success", created_at: at(0), run_started_at: at(0), updated_at: at(20), head_sha: "a", ...p };
}

function job(p: Partial<Job>): Job {
  return { name: "Fast checks", run_attempt: 1, status: "completed", conclusion: "success", created_at: at(0), started_at: at(1), completed_at: at(11), ...SELF, ...p };
}

function shard(part: string, p: Partial<Job> = {}): Job {
  return job({ name: `Browser regression (other scripts ${part})`, steps: [{ name: "Browser regression (parallel)", conclusion: "success" }], ...p });
}

function pr(p: Partial<PullRequest>): PullRequest {
  return { number: 1, mergedAt: at(30), mergeCommit: { oid: "m1" }, dequeues: [], ...p };
}

describe("percentile", () => {
  test("is nearest rank: ceil(p/100 * n), never interpolated", () => {
    const v = [7, 3, 10, 1, 5, 2, 9, 4, 8, 6];
    expect([percentile(v, 50), percentile(v, 90), percentile(v, 100)]).toEqual([5, 9, 10]);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4, 5, 6], 90)).toBe(6);
    expect(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 90)).toBe(18);
    expect(percentile([42], 90)).toBe(42);
  });
  test("of nothing is null, which renders as n/a", () => {
    expect(percentile([], 50)).toBeNull();
    expect(runDurationStats([], "merge_group")).toEqual({ n: 0, p50_min: null, p90_min: null });
  });
});

test("the window holds its start and not its end", () => {
  expect(inWindow("2026-12-01T00:00:00Z", w)).toBe(true);
  expect(inWindow("2026-11-30T23:59:59Z", w)).toBe(false);
  expect(inWindow("2026-12-08T00:00:00Z", w)).toBe(false);
  expect(windowOf(1, w.until)).toEqual({ since: new Date("2026-12-07T00:00:00Z"), until: w.until });
});

test("the window is cut to the whole second, and an API range ends one second before its end", () => {
  const cut = windowOf(1, new Date("2026-12-10T06:17:00.400Z"));
  expect(cut).toEqual({ since: new Date("2026-12-09T06:17:00Z"), until: new Date("2026-12-10T06:17:00Z") });
  expect(inWindow("2026-12-10T06:17:00Z", cut)).toBe(false);
  expect(apiRange(cut)).toBe("2026-12-09T06:17:00Z..2026-12-10T06:16:59Z");
});

test("day shards cover the window from its start without overlap, the last one shorter", () => {
  const shards = dayShards({ since: new Date("2026-12-01T06:00:00Z"), until: new Date("2026-12-03T18:00:00Z") });
  expect(shards.map(apiRange)).toEqual([
    "2026-12-01T06:00:00Z..2026-12-02T05:59:59Z",
    "2026-12-02T06:00:00Z..2026-12-03T05:59:59Z",
    "2026-12-03T06:00:00Z..2026-12-03T17:59:59Z",
  ]);
  expect(dayShards(w)).toHaveLength(7);
});

test("a read shorter than the server's total is named, a whole one is not", () => {
  expect(gap("closed pull requests", 1000, 1067)).toEqual(["closed pull requests: read 1000 of 1067"]);
  expect(gap("closed pull requests", 1067, 1067)).toEqual([]);
  expect(gap("runs", 0, 0)).toEqual([]);
});

test("a pull request counts as cut only when its removals have a next page", () => {
  const node = (hasNextPage: boolean) => ({ number: 1, mergedAt: null, mergeCommit: null, timelineItems: { pageInfo: { hasNextPage }, nodes: [{ createdAt: at(1), reason: "manual" }] } });
  const read = searchNodes([node(false), node(true), node(false)]);
  expect(read.cutTimelines).toBe(1);
  expect(read.prs).toHaveLength(3);
  expect(read.prs[0]).toEqual({ number: 1, mergedAt: null, mergeCommit: null, dequeues: [{ createdAt: at(1), reason: "manual" }] });
});

test("the call budget allows exactly its limit and then throws before the next call", () => {
  const budget = new Budget(2);
  budget.spend("a");
  budget.spend("b");
  expect(budget.used).toBe(2);
  expect(() => budget.spend("the third call")).toThrow("API call budget of 2 spent before the third call");
  expect(budget.used).toBe(2);
});

test("run times count only successful completed runs of the event, run_started_at to updated_at", () => {
  const runs = [
    ...[10, 20, 30, 40].map((m) => run({ run_started_at: at(5), updated_at: at(5 + m) })),
    run({ conclusion: "failure", updated_at: at(300) }),
    run({ status: "in_progress", conclusion: null, updated_at: at(300) }),
    run({ event: "pull_request", updated_at: at(300) }),
  ];
  expect(runDurationStats(runs, "merge_group")).toEqual({ n: 4, p50_min: 20, p90_min: 40 });
  expect(runDurationStats(runs, "pull_request")).toEqual({ n: 1, p50_min: 300, p90_min: 300 });
});

describe("runner kinds", () => {
  test("hosted by GitHub's runner name or a hosted image label", () => {
    expect(classifyRunner({ runner_name: "GitHub Actions 12", labels: [] })).toBe("hosted");
    expect(classifyRunner({ runner_name: null, labels: ["windows-2022"] })).toBe("hosted");
    expect(classifyRunner({ runner_name: "x", labels: ["macos-15"] })).toBe("hosted");
  });
  test("the self-hosted label wins over an image label and a GitHub-looking name", () => {
    expect(classifyRunner({ runner_name: "r", labels: ["self-hosted", "ubuntu-24.04"] })).toBe("self-hosted");
    expect(classifyRunner({ runner_name: "GitHub Actions 1", labels: ["self-hosted"] })).toBe("self-hosted");
  });
  test("no runner and no labels is unknown", () => {
    expect(classifyRunner({ runner_name: null, labels: [] })).toBe("unknown");
    expect(classifyRunner({ runner_name: "vm-x", labels: ["ovis-vm"] })).toBe("unknown");
  });
});

describe("queue waits", () => {
  test("split by runner kind, a wait of exactly 10 minutes is not over, skipped and unstarted jobs are ignored", () => {
    const jobs = [
      job({ ...HOSTED, started_at: at(10) }),
      job({ ...HOSTED, started_at: at(10.5) }),
      job({ ...HOSTED, started_at: at(34.5) }),
      job({ started_at: at(15) }),
      job({ started_at: at(2) }),
      job({ ...HOSTED, started_at: null, status: "queued", conclusion: null }),
      job({ ...HOSTED, conclusion: "skipped", started_at: at(60) }),
      job({ runner_name: null, labels: [], started_at: at(1) }),
    ];
    const s = waitStats(jobs);
    expect(s.hosted).toEqual({ n: 3, p50_min: 10.5, p90_min: 34.5, over_limit: 2, max_wait_min: 34.5 });
    expect(s["self-hosted"]).toEqual({ n: 2, p50_min: 2, p90_min: 15, over_limit: 1, max_wait_min: 15 });
    expect(s.unknown).toEqual({ n: 1, p50_min: 1, p90_min: 1, over_limit: 0, max_wait_min: 1 });
  });
  test("no jobs gives n/a everywhere", () => {
    expect(waitStats([]).hosted).toEqual({ n: 0, p50_min: null, p90_min: null, over_limit: 0, max_wait_min: null });
  });
});

test("job run times by name count successful jobs only", () => {
  const jobs = [
    job({ name: "Lint", started_at: at(0), completed_at: at(4) }),
    job({ name: "Lint", started_at: at(0), completed_at: at(6) }),
    job({ name: "Lint", conclusion: "failure", started_at: at(0), completed_at: at(90) }),
    job({ name: "Lint", conclusion: "skipped", started_at: at(0), completed_at: at(90) }),
    job({ name: "Docs", conclusion: "skipped", started_at: null, completed_at: null }),
  ];
  expect(jobDurations(jobs)).toEqual({ Lint: { n: 2, p50_min: 4, p90_min: 6 } });
});

test("failures by job name count failure and timed_out, not cancelled or skipped", () => {
  const jobs = [
    job({ name: "Integration tests (1/4)", conclusion: "failure" }),
    job({ name: "Integration tests (1/4)", conclusion: "timed_out" }),
    job({ name: "Fast checks", conclusion: "failure" }),
    job({ name: "Fast checks", conclusion: "cancelled" }),
    job({ name: "Fast checks", conclusion: "skipped" }),
    job({ name: "Fast checks" }),
  ];
  expect(failuresByJob(jobs)).toEqual({ "Integration tests (1/4)": 2, "Fast checks": 1 });
});

test("Fast checks time is split by runner kind, from successful Fast checks jobs only", () => {
  const jobs = [
    job({ completed_at: at(9) }),
    job({ completed_at: at(13) }),
    job({ ...HOSTED, completed_at: at(21) }),
    job({ ...HOSTED, conclusion: "failure", completed_at: at(50) }),
    job({ name: "Lint", ...HOSTED, completed_at: at(50) }),
  ];
  expect(fastChecksByRunner(jobs)).toEqual({
    hosted: { n: 1, p50_min: 20, p90_min: 20 },
    "self-hosted": { n: 2, p50_min: 8, p90_min: 12 },
    unknown: { n: 0, p50_min: null, p90_min: null },
  });
});

describe("browser matrices", () => {
  const two = [shard("1/2"), shard("2/2")];
  const staggered = [
    shard("1/2", { created_at: at(5), started_at: at(8), completed_at: at(15) }),
    shard("2/2", { created_at: at(2), started_at: at(10), completed_at: at(12) }),
    job({ name: "Browser regression (ui-regression)", completed_at: at(40) }),
  ];
  test("each run contributes one sum, elapsed time and last finisher's wait per event and shard count", () => {
    const groups = browserMatrixStats([
      { run: run({ event: "pull_request" }), items: two, total: 2 },
      { run: run({ id: 2 }), items: staggered, total: 3 },
      { run: run({ id: 3 }), items: [shard("3/3"), shard("1/3"), shard("2/3")], total: 3 },
      { run: run({ id: 4 }), items: two, total: 2 },
    ]);
    expect(groups.map((g) => [g.event, g.shards, g.runner.n, g.runner.p50_min])).toEqual([
      ["merge_group", 2, 2, 9], ["merge_group", 3, 1, 30], ["pull_request", 2, 1, 20],
    ]);
    expect(groups[0]).toMatchObject({
      runner: { n: 2, p50_min: 9, p90_min: 20 },
      wall: { n: 2, p50_min: 11, p90_min: 13 },
      last_job_wait: { n: 2, p50_min: 1, p90_min: 3 },
    });
  });
  test("splits nine shards by the number GitHub hosted and omits unknown runner mixes", () => {
    const nine = (hosted: number) => Array.from({ length: 9 }, (_, i) => shard(`${i + 1}/9`, i < hosted ? HOSTED : SELF));
    const groups = browserMatrixStats([
      { run: run({}), items: nine(4), total: 9 },
      { run: run({ id: 2 }), items: nine(0), total: 9 },
      { run: run({ id: 3 }), items: [...nine(0).slice(0, 8), shard("9/9", { runner_name: null, labels: [] })], total: 9 },
    ]);
    expect(groups.map((g) => [g.shards, g.hosted_shards, g.runner.n])).toEqual([[9, 0, 1], [9, 4, 1]]);
  });
  test("a missing, repeated, mismatched, skipped or failed shard drops the whole matrix", () => {
    for (const items of [
      [], [shard("1/2")], [shard("1/2"), shard("1/2")], [shard("1/2"), shard("2/3")],
      [shard("1/2"), shard("2/2", { conclusion: "failure" })],
      [shard("1/2"), shard("2/2", { steps: [{ name: "Browser regression (parallel)", conclusion: "skipped" }] })],
      [shard("1/2"), shard("2/2", { completed_at: null })],
      [shard("1/2"), shard("2/2", { created_at: at(4) })],
    ]) expect(browserMatrixStats([{ run: run({}), items, total: items.length }])).toEqual([]);
  });
  test("skips reruns, mixed attempts and short reads even with a complete set of names", () => {
    expect(browserMatrixStats([
      { run: run({ run_attempt: 2 }), items: two, total: 2 },
      { run: run({ id: 2 }), items: [shard("1/2"), shard("2/2", { run_attempt: 2 })], total: 2 },
      { run: run({ id: 3 }), items: two, total: 3 },
    ])).toEqual([]);
  });
});

test("even sampling spreads over the list and flags truncation", () => {
  const items = Array.from({ length: 10 }, (_, i) => i);
  expect(sampleEvenly(items, 5)).toEqual({ sample: [0, 2, 4, 6, 8], truncated: true });
  expect(sampleEvenly(items, 10)).toEqual({ sample: items, truncated: false });
});

test("merges per hour, the busiest UTC hour (the earliest on a tie), inside the window only", () => {
  const merged = ["2026-12-02T10:05:00Z", "2026-12-02T10:40:00Z", "2026-12-03T08:00:00Z", "2026-12-03T08:30:00Z", "2026-11-20T10:00:00Z", "2026-12-08T00:00:00Z"];
  expect(mergeStats(merged, w)).toEqual({ merged: 4, mean_per_hour: 0.02, busiest_hour: "2026-12-02T10:00Z", busiest_hour_count: 2 });
  expect(mergeStats([], w)).toEqual({ merged: 0, mean_per_hour: 0, busiest_hour: null, busiest_hour_count: 0 });
});

describe("green to merged", () => {
  test("from the latest successful merge_group run of the merge commit that ended before the merge", () => {
    const runs = new Map([
      ["m1", [run({ updated_at: at(10) }), run({ updated_at: at(20) }), run({ updated_at: at(25), conclusion: "failure" }), run({ updated_at: at(40) }), run({ event: "push", updated_at: at(28) })]],
      ["m2", [run({ updated_at: at(0) })]],
    ]);
    const prs = [pr({}), pr({ number: 2, mergeCommit: { oid: "m2" }, mergedAt: at(4) })];
    expect(greenToMerged(prs, runs, w)).toEqual({ n: 2, p50_min: 4, p90_min: 10, unreadable: 0 });
  });
  test("a merge without a readable queue run is unreadable; an unmerged or out-of-window one is left out", () => {
    const prs = [
      pr({ mergeCommit: null }),
      pr({ mergeCommit: { oid: "none" } }),
      pr({ mergedAt: null }),
      pr({ mergedAt: "2026-11-30T10:00:00Z" }),
    ];
    expect(greenToMerged(prs, new Map(), w)).toEqual({ n: 0, p50_min: null, p90_min: null, unreadable: 2 });
  });
});

test("dequeues are counted by reason, a missing reason as unknown, and leaving the queue by merging is none", () => {
  const prs = [
    pr({ dequeues: [{ createdAt: at(1), reason: "failed_checks" }, { createdAt: at(2), reason: "FAILED_CHECKS" }, { createdAt: at(3), reason: "merged" }] }),
    pr({ mergedAt: null, dequeues: [{ createdAt: at(3), reason: "merge_conflict" }, { createdAt: at(4), reason: null }] }),
  ];
  expect(dequeueReasons(prs, w)).toEqual({ failed_checks: 2, merge_conflict: 1, unknown: 1 });
  expect(dequeueReasons([], w)).toEqual({});
});

test("dequeues count removals made inside the window, by when they were made, not by the pull request's state", () => {
  const prs = [
    // merged in the window, removed the day before it began: not counted
    pr({ mergedAt: at(30), dequeues: [{ createdAt: "2026-11-30T23:59:59Z", reason: "failed_checks" }] }),
    // still open, removed in the window: counted
    pr({ mergedAt: null, dequeues: [{ createdAt: at(5), reason: "merge_conflict" }] }),
    // removed at the window's end, which is outside it
    pr({ mergedAt: null, dequeues: [{ createdAt: "2026-12-08T00:00:00Z", reason: "manual" }] }),
  ];
  expect(dequeueReasons(prs, w)).toEqual({ merge_conflict: 1 });
});

describe("retried reads", () => {
  const failingThen = (outcomes: readonly (string | Error)[]) => {
    const made: number[] = [];
    const call = (): Promise<string> => {
      const outcome = outcomes[made.length] ?? "ok";
      made.push(made.length + 1);
      return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome);
    };
    return { call, made };
  };
  test("a retry after a server error is charged, and one past the budget throws instead of going out", async () => {
    const budget = new Budget(2);
    expect(await attempts(budget, "page 1", failingThen(["one"]).call)).toBe("one");
    const last = failingThen([new Error("HTTP 503: Service Unavailable"), "two"]);
    await expect(attempts(budget, "page 2", last.call)).rejects.toThrow("API call budget of 2 spent before page 2");
    expect(last.made).toEqual([1]);
    expect(budget.used).toBe(2);
  });
  test("each attempt is one call, and an error that is no server error is not tried again", async () => {
    const budget = new Budget(10);
    expect(await attempts(budget, "p", failingThen([new Error("HTTP 502"), new Error("HTTP 500"), "three"]).call)).toBe("three");
    expect(budget.used).toBe(3);
    const notFound = failingThen([new Error("HTTP 404: Not Found"), "x"]);
    await expect(attempts(budget, "p", notFound.call)).rejects.toThrow("HTTP 404");
    expect(notFound.made).toEqual([1]);
    expect(budget.used).toBe(4);
  });
});

describe("options", () => {
  test("--daily is one day of throughput, --weekly seven days of CI, neither both over seven days", () => {
    expect(options(["--daily"])).toMatchObject({ days: 1, daily: true, weekly: false, issue: null });
    expect(options(["--weekly", "--issue", "Weekly CI report"])).toMatchObject({ days: 7, daily: false, weekly: true, issue: "Weekly CI report" });
    expect(options([])).toMatchObject({ days: 7, daily: true, weekly: true, repo: "ovis-sh/ovis", maxRuns: 300, maxCalls: 800 });
    expect(options(["--daily", "--days", "3"]).days).toBe(3);
    expect(options(["--days", "31", "--max-runs", "1000", "--max-calls", "5000"])).toMatchObject({ days: 31, maxRuns: 1000, maxCalls: 5000 });
  });
  test("refuses both modes, an empty title, and a count that is not a whole number within its bound", () => {
    expect(() => options(["--daily", "--weekly"])).toThrow("pick one");
    expect(() => options(["--issue", " "])).toThrow("needs a title");
    for (const [flag, value] of [["--days", "0"], ["--days", "32"], ["--days", "1.5"], ["--days", "x"], ["--max-runs", "1001"], ["--max-runs", "0"], ["--max-calls", "5001"], ["--max-calls", "-1"]] as const) {
      expect(() => options([`${flag}=${value}`])).toThrow(`${flag} must be a whole number from 1 to`);
    }
  });
});

test("stable JSON sorts keys at every level", () => {
  expect(stableStringify({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } })).toBe('{\n  "a": {\n    "c": null,\n    "d": [\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n');
});

describe("markdown", () => {
  const empty = { n: 0, p50_min: null, p90_min: null };
  const report: Report = {
    repo: "o/r", generated_at: "2026-12-08T00:00:00Z", window: { since: "2026-12-07T00:00:00Z", until: "2026-12-08T00:00:00Z", days: 1 }, api_calls: 3, api_budget: 800,
    throughput: { merges: mergeStats([], w), opened: 2, green_to_merged: { ...empty, unreadable: 0 }, dequeues: {}, prs_read: 0, incomplete: [] },
    ci: null,
  };
  test("renders a missing value as n/a and only the sections asked for, with the JSON below", () => {
    const md = renderMarkdown(report);
    expect(md).toContain("| Merge queue green to merged | p50 n/a / p90 n/a min, n=0;");
    expect(md).toContain("## Throughput");
    expect(md).not.toContain("## CI");
    expect(md).not.toContain("Incomplete");
    expect(md.slice(md.indexOf("```json") + 8, md.lastIndexOf("```"))).toBe(stableStringify(report));
  });
  test("marks a section with a capped read as incomplete, in the markdown and in the JSON", () => {
    const capped: Report = { ...report, throughput: { ...report.throughput!, incomplete: gap("closed pull requests", 1000, 1067) } };
    const md = renderMarkdown(capped);
    const head = md.slice(md.indexOf("## Throughput"), md.indexOf("| Measure |"));
    expect(head).toContain("**Incomplete: a capped read, so the numbers it feeds undercount.**");
    expect(head).toContain("- closed pull requests: read 1000 of 1067");
    expect(JSON.parse(md.slice(md.indexOf("```json") + 8, md.lastIndexOf("```"))).throughput.incomplete).toEqual(["closed pull requests: read 1000 of 1067"]);
  });
  test("includes browser matrix timings, escapes job names and lists failures most first", () => {
    const md = renderMarkdown({ ...report, throughput: null, ci: {
      full_models: { created_at: "2026-12-07T03:17:00Z", conclusion: "failure", html_url: "https://example.test/9" },
      merge_queue_run: empty, pull_request_run: empty, jobs: { "a|b": { n: 1, p50_min: 1, p90_min: 1 } }, waits: waitStats([]),
      browser_other: browserMatrixStats([{ run: run({}), items: [shard("1/2", HOSTED), shard("2/2")], total: 2 }]),
      failures: { Lint: 1, "Fast checks": 3 }, fast_checks: fastChecksByRunner([]), runs_in_window: 0, sampled_runs: 0, truncated: false, jobs_read: 0, incomplete: [],
    } });
    expect(md).toContain("## CI\n\n**The formal models at their larger bounds (formal-full.yml) are red: failure, 2026-12-07T03:17:00Z, https://example.test/9.");
    expect(md).toContain("| merge_group | 2 | 1 | 1 | 20 / 20 | 11 / 11 | 1 / 1 |");
    expect(md).toContain("| a\\|b | 1 | 1 | 1 |");
    expect(md.indexOf("| Fast checks | 3 |")).toBeLessThan(md.indexOf("| Lint | 1 |"));
    expect(md.indexOf("| Lint | 1 |")).toBeGreaterThan(-1);
  });
  test("names the formal models' last full search, in bold unless it passed in the window", () => {
    expect(existsSync(join(import.meta.dir, "../.github/workflows", FULL_MODELS_WORKFLOW))).toBe(true);
    const since = "2026-12-07T06:17:00Z";
    const ended = (created_at: string, conclusion: string | null): string => fullModelsLine({ created_at, conclusion, html_url: "https://example.test/9" }, since);
    expect(ended("2026-12-13T03:17:00Z", "success")).toBe("The formal models at their larger bounds (formal-full.yml) passed: 2026-12-13T03:17:00Z, https://example.test/9.");
    for (const conclusion of ["failure", "timed_out", "cancelled", null]) expect(ended("2026-12-13T03:17:00Z", conclusion)).toStartWith("**The formal models at their larger bounds (formal-full.yml) are red: ");
    expect(ended("2026-12-06T03:17:00Z", "success")).toStartWith("**The formal models at their larger bounds (formal-full.yml) have not run since 2026-12-06T03:17:00Z");
    expect(fullModelsLine(null, since)).toStartWith("**The formal models at their larger bounds (formal-full.yml) have never finished");
  });
});
