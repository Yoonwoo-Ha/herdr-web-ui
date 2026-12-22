/**
 * Development system metrics for ci.yml and the merge queue, read from GitHub and printed as markdown with the same
 * numbers as JSON (stable key order) in a folded block below it:
 *   bun scripts/devsys-metrics.ts [--daily | --weekly] [--days N] [--repo owner/name] [--max-runs 300] [--max-calls 800] [--issue <title>]
 * --daily is the throughput section over one day: merges per hour and the busiest hour, opened vs merged pull requests,
 * the time from the merge queue run's success to the merge, and dequeues by reason. --weekly is the CI section over
 * seven days: how the last full search of the formal models ended, merge queue and pull request run times, browser
 * matrices, per-job p50/p90, queue waits, failures by job and Fast checks on self-hosted vs hosted runners. With neither, both sections over seven days; --days (at most MAX_DAYS)
 * overrides the window, a half-open [since, until) aligned to the second.
 * It only reads: REST GETs and GraphQL queries through `gh api`, one page per call, and stops with an error once
 * --max-calls calls are spent. A read the server caps (a search past 1000 results, a day of runs past 1000, more than 100
 * queue removals of one pull request) is never taken for the whole: the section names it under `incomplete`.
 * --issue <title> then replaces the body of the one open issue of that exact title the workflow's token opened
 * (issueAction, as for the CI flakes issue), or creates it with the label LABEL; without it nothing is written.
 * .github/workflows/metrics.yml runs it once a day.
 *
 * Every computation below is a pure function over fixture-shaped data; buildReport alone does the I/O.
 */
import { parseArgs } from "node:util";
import { gh } from "./ci-flakes.ts";
import { ISSUE_AUTHOR, issueAction, type ListedIssue } from "./ci-flakes-issue.ts";
import { matrixJobs } from "./release-ci-reuse.ts";

export interface Run {
  readonly id: number;
  readonly run_attempt: number;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at: string;
  readonly run_started_at: string;
  readonly updated_at: string;
  readonly head_sha: string;
}

export interface Job {
  readonly name: string;
  readonly run_attempt: number;
  readonly steps?: readonly { readonly name: string; readonly conclusion: string | null }[];
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly runner_name: string | null;
  readonly labels: readonly string[];
}

/** A pull request as the GraphQL search gives it, with its queue removals since the window began. */
export interface PullRequest {
  readonly number: number;
  readonly mergedAt: string | null;
  readonly mergeCommit: { readonly oid: string } | null;
  readonly dequeues: readonly { readonly createdAt: string; readonly reason: string | null }[];
}

export type RunnerKind = "hosted" | "self-hosted" | "unknown";
export const RUNNER_KINDS: readonly RunnerKind[] = ["hosted", "self-hosted", "unknown"];

export interface Window { readonly since: Date; readonly until: Date }

export interface Stats { readonly n: number; readonly p50_min: number | null; readonly p90_min: number | null }

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const WAIT_LIMIT_MIN = 10;
export const FAST_JOB = "Fast checks";
export const LABEL = "devsys-metrics";
export const MAX_DAYS = 31;
export const MAX_RUNS = 1000;
export const MAX_CALLS = 5000;
const FAILED = new Set(["failure", "timed_out"]);

/** Nearest-rank percentile: the value at rank ceil(p/100 * n) in ascending order; null for no values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1] ?? null;
}

export const minutesBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / MINUTE;

/** Inside [since, until). */
export function inWindow(iso: string, w: Window): boolean {
  const t = Date.parse(iso);
  return t >= w.since.getTime() && t < w.until.getTime();
}

/** `days` back from `now` cut to the whole second, so every API timestamp (whole seconds) falls on one side of each end. */
export function windowOf(days: number, now: Date): Window {
  const until = Math.floor(now.getTime() / 1000) * 1000;
  return { since: new Date(until - days * DAY), until: new Date(until) };
}

/** The half-open window as an inclusive `a..b` API range: its last second is until - 1 s. */
export const apiRange = (w: Window): string => `${iso(w.since)}..${iso(new Date(w.until.getTime() - 1000))}`;

/** The window cut into days from its start, the last one shorter. */
export function dayShards(w: Window): Window[] {
  const shards: Window[] = [];
  for (let start = w.since.getTime(); start < w.until.getTime(); start += DAY) {
    shards.push({ since: new Date(start), until: new Date(Math.min(start + DAY, w.until.getTime())) });
  }
  return shards;
}

/** One `incomplete` entry when a read got fewer items than the server says there are. */
export const gap = (what: string, read: number, total: number): string[] => (read < total ? [`${what}: read ${read} of ${total}`] : []);

/** A finite number of API calls; spending past it throws before the call is made. */
export class Budget {
  used = 0;
  constructor(readonly limit: number) {}
  spend(what: string): void {
    if (this.used >= this.limit) throw new Error(`API call budget of ${this.limit} spent before ${what}: narrow --days or --max-runs, or raise --max-calls (at most ${MAX_CALLS})`);
    this.used++;
  }
}

export function round(n: number | null, digits = 1): number | null {
  if (n === null) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function stats(minutes: readonly number[]): Stats {
  return { n: minutes.length, p50_min: round(percentile(minutes, 50)), p90_min: round(percentile(minutes, 90)) };
}

export function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
}

/** Successful runs of one event, from run_started_at to updated_at. */
export function runDurationStats(runs: readonly Run[], event: string): Stats {
  return stats(runs.filter((r) => r.event === event && r.status === "completed" && r.conclusion === "success")
    .map((r) => minutesBetween(r.run_started_at, r.updated_at)));
}

/** A label "self-hosted" wins; else GitHub's runner name or a hosted image label; else unknown (a job never assigned one). */
export function classifyRunner(job: Pick<Job, "runner_name" | "labels">): RunnerKind {
  if (job.labels.includes("self-hosted")) return "self-hosted";
  if (job.runner_name?.startsWith("GitHub Actions")) return "hosted";
  if (job.labels.some((label) => /^(ubuntu|windows|macos)-/.test(label))) return "hosted";
  return "unknown";
}

/** started_at - created_at; null for a skipped job and one that never started. */
export function jobWaitMinutes(job: Job): number | null {
  if (!job.started_at || job.conclusion === "skipped") return null;
  return minutesBetween(job.created_at, job.started_at);
}

/** Minutes a successful job ran; null for any other. */
export function jobRunMinutes(job: Job): number | null {
  if (job.conclusion !== "success" || !job.started_at || !job.completed_at) return null;
  return minutesBetween(job.started_at, job.completed_at);
}

const grouped = <K extends string>(jobs: readonly Job[], key: (job: Job) => K, value: (job: Job) => number | null): Map<K, number[]> => {
  const out = new Map<K, number[]>();
  for (const job of jobs) {
    const v = value(job);
    if (v === null) continue;
    const k = key(job);
    out.set(k, [...out.get(k) ?? [], v]);
  }
  return out;
};

export type WaitStats = Stats & { readonly over_limit: number; readonly max_wait_min: number | null };

/** Queue waits by runner kind; over_limit counts a wait longer than limitMin, so exactly limitMin is not over. */
export function waitStats(jobs: readonly Job[], limitMin = WAIT_LIMIT_MIN): Record<RunnerKind, WaitStats> {
  const waits = grouped(jobs, classifyRunner, jobWaitMinutes);
  const out = {} as Record<RunnerKind, WaitStats>;
  for (const kind of RUNNER_KINDS) {
    const values = waits.get(kind) ?? [];
    out[kind] = { ...stats(values), over_limit: values.filter((w) => w > limitMin).length, max_wait_min: round(values.length ? Math.max(...values) : null) };
  }
  return out;
}

/** p50/p90 run time of successful jobs, by job name. */
export function jobDurations(jobs: readonly Job[]): Record<string, Stats> {
  return Object.fromEntries([...grouped(jobs, (job) => job.name, jobRunMinutes)].map(([name, values]) => [name, stats(values)]));
}

/** Failed or timed-out jobs by job name: until a classifier exists, the cause is the job name. */
export function failuresByJob(jobs: readonly Job[]): Record<string, number> {
  return countBy(jobs.filter((job) => job.conclusion !== null && FAILED.has(job.conclusion)), (job) => job.name);
}

export function fastChecksByRunner(jobs: readonly Job[]): Record<RunnerKind, Stats> {
  // one job, or one part of it ("Fast checks (1/3)") since the unit files are split
  const times = grouped(jobs.filter((job) => job.name === FAST_JOB || job.name.startsWith(`${FAST_JOB} (`)), classifyRunner, jobRunMinutes);
  return Object.fromEntries(RUNNER_KINDS.map((kind) => [kind, stats(times.get(kind) ?? [])])) as Record<RunnerKind, Stats>;
}

interface JobRead { readonly run: Run; readonly items: readonly Job[]; readonly total: number }

const ranBrowserScripts = (job: Job) =>
  job.steps?.some((step) => step.name === "Browser regression (parallel)" && step.conclusion === "success");

function browserMatrix({ run, items, total }: JobRead) {
  if (run.status !== "completed" || run.run_attempt !== 1 || items.length !== total || items.some((j) => j.run_attempt !== 1)) return;
  const jobs = items.filter((j) => j.name.startsWith("Browser regression (other scripts"));
  const names = new Set(jobs.map((j) => j.name));
  if (!jobs.length || !matrixJobs(jobs.length).every((name) => names.has(name))) return;
  const runners = countBy(jobs, classifyRunner);
  if (runners.unknown) return;

  let first = Infinity, last = -Infinity, runner = 0, lastWait = 0;
  for (const job of jobs) {
    if (job.status !== "completed" || job.conclusion !== "success" || !job.started_at || !job.completed_at) return;
    if (!ranBrowserScripts(job)) return;
    const created = Date.parse(job.created_at), started = Date.parse(job.started_at), completed = Date.parse(job.completed_at);
    if (!(created <= started && started <= completed)) return;
    runner += completed - started;
    first = Math.min(first, created);
    if (completed > last || (completed === last && started - created > lastWait)) {
      last = completed;
      lastWait = started - created;
    }
  }
  return {
    event: run.event, shards: jobs.length, hosted_shards: runners.hosted ?? 0,
    runner: runner / MINUTE, wall: (last - first) / MINUTE, lastWait: lastWait / MINUTE,
  };
}

export function browserMatrixStats(reads: readonly JobRead[]) {
  const matrices = reads.map(browserMatrix).filter((m) => m !== undefined);
  const groups = new Map<string, typeof matrices>();
  for (const m of matrices) {
    const key = `${m.event}/${m.shards}/${m.hosted_shards}`;
    const group = groups.get(key);
    if (group) group.push(m);
    else groups.set(key, [m]);
  }
  return [...groups.values()].map((group) => ({
    event: group[0]!.event, shards: group[0]!.shards, hosted_shards: group[0]!.hosted_shards,
    runner: stats(group.map((m) => m.runner)),
    wall: stats(group.map((m) => m.wall)),
    last_job_wait: stats(group.map((m) => m.lastWait)),
  })).sort((a, b) => a.event.localeCompare(b.event) || a.shards - b.shards || a.hosted_shards - b.hosted_shards);
}

/** Every k-th item so the sample covers the whole list, not just its start. */
export function sampleEvenly<T>(items: readonly T[], max: number): { sample: T[]; truncated: boolean } {
  if (items.length <= max) return { sample: [...items], truncated: false };
  const step = items.length / max;
  return { sample: Array.from({ length: max }, (_, i) => items[Math.floor(i * step)]!), truncated: true };
}

/** Merges inside the window: per hour over the window's hours, and the UTC clock hour with the most (the earliest on a tie). */
export function mergeStats(mergedAt: readonly string[], w: Window) {
  const inside = mergedAt.filter((t) => inWindow(t, w));
  const hours = (w.until.getTime() - w.since.getTime()) / (60 * MINUTE);
  let busiestHour: string | null = null;
  let busiestCount = 0;
  for (const [hour, n] of Object.entries(countBy(inside, (t) => new Date(t).toISOString().slice(0, 13))).sort()) {
    if (n > busiestCount) {
      busiestCount = n;
      busiestHour = `${hour}:00Z`;
    }
  }
  return { merged: inside.length, mean_per_hour: round(inside.length / hours, 2), busiest_hour: busiestHour, busiest_hour_count: busiestCount };
}

/**
 * Minutes from the merge queue run's success to the merge, per pull request merged in the window. The run is a
 * successful merge_group run of the merge commit (the queue merges the commit it tested) that ended before the merge;
 * the latest such one counts. A merge without one (no queue, or its run unreadable) counts as unreadable.
 */
export function greenToMerged(prs: readonly PullRequest[], runsBySha: ReadonlyMap<string, readonly Run[]>, w: Window) {
  const minutes: number[] = [];
  let unreadable = 0;
  for (const pr of prs) {
    if (!pr.mergedAt || !inWindow(pr.mergedAt, w)) continue;
    const merged = Date.parse(pr.mergedAt);
    const green = (pr.mergeCommit ? runsBySha.get(pr.mergeCommit.oid) ?? [] : [])
      .filter((r) => r.event === "merge_group" && r.conclusion === "success" && Date.parse(r.updated_at) <= merged)
      .map((r) => Date.parse(r.updated_at)).sort((a, b) => a - b).at(-1);
    if (green === undefined) unreadable++;
    else minutes.push((merged - green) / MINUTE);
  }
  return { ...stats(minutes), unreadable };
}

/**
 * RemovedFromMergeQueueEvent reasons of the removals made inside the window, whatever the pull request's state now.
 * GitHub records one with the reason "merged" when a pull request leaves the queue by merging: that is no dequeue.
 */
export function dequeueReasons(prs: readonly PullRequest[], w: Window): Record<string, number> {
  const removals = prs.flatMap((pr) => pr.dequeues).filter((event) => inWindow(event.createdAt, w) && event.reason?.toLowerCase() !== "merged");
  return countBy(removals, (event) => event.reason?.toLowerCase() || "unknown");
}

export function stableStringify(value: unknown): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

export interface Options {
  readonly repo: string;
  readonly days: number;
  readonly daily: boolean;
  readonly weekly: boolean;
  readonly maxRuns: number;
  readonly maxCalls: number;
  readonly issue: string | null;
}

const whole = (flag: string, text: string, max: number): number => {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${flag} must be a whole number from 1 to ${max}, not ${JSON.stringify(text)}`);
  return n;
};

export function options(argv: readonly string[]): Options {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      daily: { type: "boolean", default: false },
      weekly: { type: "boolean", default: false },
      days: { type: "string" },
      repo: { type: "string", default: "ovis-sh/ovis" },
      "max-runs": { type: "string", default: "300" },
      "max-calls": { type: "string", default: "800" },
      issue: { type: "string" },
    },
  });
  if (values.daily && values.weekly) throw new Error("--daily and --weekly are separate reports: pick one");
  if (values.issue !== undefined && values.issue.trim() === "") throw new Error("--issue needs a title");
  const both = !values.daily && !values.weekly;
  return {
    repo: values.repo,
    days: whole("--days", values.days ?? (values.daily ? "1" : "7"), MAX_DAYS),
    daily: values.daily || both,
    weekly: values.weekly || both,
    maxRuns: whole("--max-runs", values["max-runs"], MAX_RUNS),
    maxCalls: whole("--max-calls", values["max-calls"], MAX_CALLS),
    issue: values.issue ?? null,
  };
}

export interface Throughput {
  readonly merges: ReturnType<typeof mergeStats>;
  readonly opened: number;
  readonly green_to_merged: ReturnType<typeof greenToMerged>;
  readonly dequeues: Record<string, number>;
  readonly prs_read: number;
  readonly incomplete: readonly string[];
}

/** The weekly search of the formal models at their larger bounds: no pull request waits for it, so this report names it. */
export const FULL_MODELS_WORKFLOW = "formal-full.yml";
export type FullModelsRun = Pick<Run, "created_at" | "conclusion"> & { readonly html_url: string };

export interface CiSection {
  /** its last finished run on main */
  readonly full_models: FullModelsRun | null;
  readonly merge_queue_run: Stats;
  readonly pull_request_run: Stats;
  readonly browser_other: ReturnType<typeof browserMatrixStats>;
  readonly jobs: Record<string, Stats>;
  readonly waits: Record<RunnerKind, WaitStats>;
  readonly failures: Record<string, number>;
  readonly fast_checks: Record<RunnerKind, Stats>;
  readonly runs_in_window: number;
  readonly sampled_runs: number;
  readonly truncated: boolean;
  readonly jobs_read: number;
  readonly incomplete: readonly string[];
}

export interface Report {
  readonly repo: string;
  readonly generated_at: string;
  readonly window: { readonly since: string; readonly until: string; readonly days: number };
  readonly api_calls: number;
  readonly api_budget: number;
  readonly throughput: Throughput | null;
  readonly ci: CiSection | null;
}

const iso = (d: Date): string => `${d.toISOString().slice(0, 19)}Z`;
const fmt = (v: unknown): string => (v === null || v === undefined ? "n/a" : String(v));
const pair = (s: Stats): string => `${fmt(s.p50_min)} / ${fmt(s.p90_min)}`;
const statText = (s: Stats): string => `p50 ${fmt(s.p50_min)} / p90 ${fmt(s.p90_min)} min, n=${s.n}`;
const cell = (text: string): string => text.replaceAll("|", "\\|");
const listed = (counts: Record<string, number>): string =>
  Object.entries(counts).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
const incompleteLines = (incomplete: readonly string[]): string[] =>
  incomplete.length === 0 ? [] : ["**Incomplete: a capped read, so the numbers it feeds undercount.**", "", ...incomplete.map((entry) => `- ${entry}`), ""];

/** Plain only for a pass inside the window: a failure, and a search that stopped running, stand out. */
export function fullModelsLine(run: FullModelsRun | null, since: string): string {
  const what = `The formal models at their larger bounds (${FULL_MODELS_WORKFLOW})`;
  if (run === null) return `**${what} have never finished a run on main.**`;
  const last = `${run.created_at}, ${run.html_url}`;
  if (run.conclusion !== "success") return `**${what} are red: ${fmt(run.conclusion)}, ${last}. Main has an order of events that breaks a rule, or the search no longer fits its time.**`;
  if (Date.parse(run.created_at) < Date.parse(since)) return `**${what} have not run since ${last}, which passed.**`;
  return `${what} passed: ${last}.`;
}

export function renderMarkdown(r: Report): string {
  const days = `${r.window.days} ${r.window.days === 1 ? "day" : "days"}`;
  const lines = [`Window: ${r.window.since} (inclusive) to ${r.window.until} (exclusive), ${days}. API calls: ${r.api_calls} of ${r.api_budget}. Written by \`bun scripts/devsys-metrics.ts\`.`, ""];
  if (r.throughput) {
    const t = r.throughput;
    lines.push(
      "## Throughput", "",
      ...incompleteLines(t.incomplete),
      "| Measure | Value |", "| --- | --- |",
      `| Merges into main | ${t.merges.merged} merged, ${fmt(t.merges.mean_per_hour)}/h mean, busiest hour ${t.merges.busiest_hour_count} (${fmt(t.merges.busiest_hour)}) |`,
      `| Opened vs merged | ${t.opened} opened, ${t.merges.merged} merged |`,
      `| Merge queue green to merged | ${statText(t.green_to_merged)}; ${t.green_to_merged.unreadable} merges without a readable queue run |`,
      `| Dequeues in the window | ${Object.values(t.dequeues).reduce((a, b) => a + b, 0)} (${listed(t.dequeues)}), read from ${t.prs_read} pull requests open or closed since the window began |`,
      "",
    );
  }
  if (r.ci) {
    const c = r.ci;
    lines.push(
      "## CI", "",
      fullModelsLine(c.full_models, r.window.since), "",
      ...incompleteLines(c.incomplete),
      `Jobs (latest attempt) of ${c.sampled_runs} of ${c.runs_in_window} completed merge_group and pull_request runs of ci.yml${c.truncated ? ", spread evenly over the window" : ""}: ${c.jobs_read} jobs.`, "",
      "| Measure | Value |", "| --- | --- |",
      `| Merge queue run time (success) | ${statText(c.merge_queue_run)} |`,
      `| Pull request run time (success) | ${statText(c.pull_request_run)} |`,
      ...RUNNER_KINDS.map((kind) => `| ${FAST_JOB} on ${kind} runners (success) | ${statText(c.fast_checks[kind])} |`),
      "",
      "### Browser regression (other scripts), complete successful first attempts", "",
      "Minutes per matrix, p50 / p90. Runner time sums all shards. Wall time spans the first job creation to the last completion. Queue wait is for the last shard to finish.", "",
      "| Event | Shards | GitHub-hosted shards | Runs | Runner time | Wall time | Queue wait |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      ...c.browser_other.map((m) => `| ${m.event} | ${m.shards} | ${m.hosted_shards} | ${m.runner.n} | ${pair(m.runner)} | ${pair(m.wall)} | ${pair(m.last_job_wait)} |`),
      "",
      `### Queue wait (started_at - created_at), over ${WAIT_LIMIT_MIN} min counted`, "",
      "| Runner | Jobs | Over limit | p50 min | p90 min | Max min |", "| --- | ---: | ---: | ---: | ---: | ---: |",
      ...RUNNER_KINDS.map((kind) => {
        const w = c.waits[kind];
        return `| ${kind} | ${w.n} | ${w.over_limit} | ${fmt(w.p50_min)} | ${fmt(w.p90_min)} | ${fmt(w.max_wait_min)} |`;
      }),
      "",
      "### Job run time (success), slowest p90 first", "",
      "| Job | n | p50 min | p90 min |", "| --- | ---: | ---: | ---: |",
      ...Object.entries(c.jobs).sort(([a, x], [b, y]) => (y.p90_min ?? 0) - (x.p90_min ?? 0) || a.localeCompare(b))
        .map(([name, s]) => `| ${cell(name)} | ${s.n} | ${fmt(s.p50_min)} | ${fmt(s.p90_min)} |`),
      "",
      "### Failures by job (the cause is the job name until a classifier exists)", "",
      ...Object.keys(c.failures).length === 0 ? ["none"] : ["| Job | Failures |", "| --- | ---: |",
        ...Object.entries(c.failures).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([name, n]) => `| ${cell(name)} | ${n} |`)],
      "",
    );
  }
  lines.push("<details><summary>JSON</summary>", "", "```json", stableStringify(r).trimEnd(), "```", "", "</details>");
  return lines.join("\n");
}

type Get = <T>(args: string[]) => Promise<T>;

/**
 * One read with up to `tries` attempts, a server error (HTTP 5xx) tried again, each attempt charged to the budget before
 * it is made: a retry the budget has no room for throws instead of going out.
 */
export async function attempts(budget: Budget, what: string, call: () => Promise<string>, tries = 3): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    budget.spend(what);
    try {
      return await call();
    } catch (error) {
      if (attempt >= tries || !(error instanceof Error && /HTTP 5\d\d\b/.test(error.message))) throw error;
    }
  }
}

const client = (budget: Budget): Get => async <T>(args: string[]): Promise<T> =>
  JSON.parse(await attempts(budget, args.find((arg) => !arg.startsWith("-")) ?? "a call", () => gh(["api", ...args], { attempts: 1 }))) as T;

/** Every page of a REST list, one counted call each, and the total the first page reports (else what was read). */
async function restPages<B, T>(get: Get, path: string, pick: (body: B) => { items: readonly T[]; total?: number }): Promise<{ items: T[]; total: number }> {
  const items: T[] = [];
  let total: number | undefined;
  for (let page = 1; ; page++) {
    const body = pick(await get<B>([`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`]));
    total ??= body.total;
    items.push(...body.items);
    if (body.items.length < 100) break;
  }
  return { items, total: total ?? items.length };
}

/** ci.yml runs of one event created in the window, a day per query (a filtered runs query returns at most 1000), and each day's shortfall. */
async function fetchRuns(get: Get, repo: string, event: string, w: Window): Promise<{ runs: Run[]; incomplete: string[] }> {
  const runs: Run[] = [];
  const incomplete: string[] = [];
  for (const shard of dayShards(w)) {
    const read = await restPages(get, `repos/${repo}/actions/workflows/ci.yml/runs?event=${event}&created=${encodeURIComponent(apiRange(shard))}`,
      (body: { total_count: number; workflow_runs: Run[] }) => ({ items: body.workflow_runs, total: body.total_count }));
    runs.push(...read.items);
    incomplete.push(...gap(`${event} runs created ${apiRange(shard)}`, read.items.length, read.total));
  }
  return { runs: runs.filter((r) => inWindow(r.created_at, w)), incomplete };
}

async function pooled<T, R>(items: readonly T[], visit: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await visit(items[i]!);
  }));
  return out;
}

const SEARCH = `query($q: String!, $after: String, $since: DateTime!) {
  search(query: $q, type: ISSUE, first: 100, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { number mergedAt mergeCommit { oid }
      timelineItems(itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT], since: $since, first: 100) {
        pageInfo { hasNextPage } nodes { ... on RemovedFromMergeQueueEvent { createdAt reason } } } } }
  }
}`;

export interface SearchNode {
  readonly number: number;
  readonly mergedAt: string | null;
  readonly mergeCommit: { readonly oid: string } | null;
  readonly timelineItems: { readonly pageInfo: { readonly hasNextPage: boolean }; readonly nodes: PullRequest["dequeues"] };
}

interface SearchPage {
  data: { search: { issueCount: number; pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: SearchNode[] } };
}

/**
 * Search nodes as pull requests, and how many have removals past the first page. The page flag is the signal: the
 * connection's totalCount counts the pull request's whole timeline, whatever itemTypes and since ask for.
 */
export function searchNodes(nodes: readonly SearchNode[]): { prs: PullRequest[]; cutTimelines: number } {
  return {
    prs: nodes.map((n) => ({ number: n.number, mergedAt: n.mergedAt, mergeCommit: n.mergeCommit, dequeues: n.timelineItems.nodes })),
    cutTimelines: nodes.filter((n) => n.timelineItems.pageInfo.hasNextPage).length,
  };
}

/** Pull requests a search finds (at most 1000, GitHub's cap), with their queue removals since `since`, and what fell short. */
async function search(get: Get, q: string, since: Date, pages = 10): Promise<{ total: number; prs: PullRequest[]; cutTimelines: number }> {
  const prs: PullRequest[] = [];
  let after: string | null = null;
  let total = 0;
  let cutTimelines = 0;
  for (let page = 0; page < pages; page++) {
    const res: SearchPage = await get<SearchPage>(["graphql", "-f", `query=${SEARCH}`, "-f", `q=${q}`, "-f", `since=${iso(since)}`, ...after ? ["-f", `after=${after}`] : []]);
    total = res.data.search.issueCount;
    const read = searchNodes(res.data.search.nodes);
    prs.push(...read.prs);
    cutTimelines += read.cutTimelines;
    if (!res.data.search.pageInfo.hasNextPage) break;
    after = res.data.search.pageInfo.endCursor;
  }
  return { total, prs, cutTimelines };
}

async function throughput(get: Get, repo: string, w: Window): Promise<Throughput> {
  // a removal inside the window is on a pull request open then: one still open, or closed since the window began
  const closed = await search(get, `repo:${repo} is:pr base:main closed:>=${iso(w.since)}`, w.since);
  const open = await search(get, `repo:${repo} is:pr base:main is:open`, w.since);
  const opened = (await search(get, `repo:${repo} is:pr base:main created:${apiRange(w)}`, w.since, 1)).total;
  const merged = closed.prs.filter((pr) => pr.mergedAt !== null && inWindow(pr.mergedAt, w));
  // a queue run that passed shortly before the window still makes a merge inside it green
  const queue = await fetchRuns(get, repo, "merge_group", { since: new Date(w.since.getTime() - DAY), until: w.until });
  const runsBySha = new Map<string, Run[]>();
  for (const r of queue.runs) runsBySha.set(r.head_sha, [...runsBySha.get(r.head_sha) ?? [], r]);
  const cut = closed.cutTimelines + open.cutTimelines;
  return {
    merges: mergeStats(merged.map((pr) => pr.mergedAt!), w),
    opened,
    green_to_merged: greenToMerged(merged, runsBySha, w),
    dequeues: dequeueReasons([...closed.prs, ...open.prs], w),
    prs_read: closed.prs.length + open.prs.length,
    incomplete: [
      ...gap("merges, opened vs merged, green to merged, dequeues: pull requests closed since the window began", closed.prs.length, closed.total),
      ...gap("dequeues: open pull requests", open.prs.length, open.total),
      ...cut > 0 ? [`dequeues: ${cut} pull requests have more than 100 queue removals since the window began, only 100 read`] : [],
      ...queue.incomplete.map((entry) => `green to merged: ${entry}`),
    ],
  };
}

async function ciSection(get: Get, repo: string, w: Window, maxRuns: number): Promise<CiSection> {
  const queue = await fetchRuns(get, repo, "merge_group", w);
  const prRuns = await fetchRuns(get, repo, "pull_request", w);
  const completed = [...queue.runs, ...prRuns.runs].filter((r) => r.status === "completed").sort((a, b) => a.created_at.localeCompare(b.created_at));
  const { sample, truncated } = sampleEvenly(completed, maxRuns);
  const full = await get<{ workflow_runs: FullModelsRun[] }>([`repos/${repo}/actions/workflows/${FULL_MODELS_WORKFLOW}/runs?branch=main&status=completed&per_page=1`]);
  const lastFull = full.workflow_runs[0];
  const reads = await pooled(sample, async (run) => ({
    run,
    ...await restPages(get, `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest`,
      (body: { total_count: number; jobs: Job[] }) => ({ items: body.jobs, total: body.total_count })),
  }));
  const jobs = reads.flatMap((read) => read.items);
  const shortRuns = reads.filter((read) => read.items.length < read.total).length;
  return {
    full_models: lastFull ? { created_at: lastFull.created_at, conclusion: lastFull.conclusion, html_url: lastFull.html_url } : null,
    merge_queue_run: runDurationStats(queue.runs, "merge_group"),
    pull_request_run: runDurationStats(prRuns.runs, "pull_request"),
    browser_other: browserMatrixStats(reads),
    jobs: jobDurations(jobs),
    waits: waitStats(jobs),
    failures: failuresByJob(jobs),
    fast_checks: fastChecksByRunner(jobs),
    runs_in_window: completed.length,
    sampled_runs: sample.length,
    truncated,
    jobs_read: jobs.length,
    incomplete: [
      ...[...queue.incomplete, ...prRuns.incomplete].map((entry) => `run times and the job sample: ${entry}`),
      ...gap("browser matrices, job times, waits, failures, Fast checks: sampled runs whose job list was read whole", reads.length - shortRuns, reads.length),
    ],
  };
}

export async function buildReport(opts: Options, now: Date, budget: Budget): Promise<Report> {
  const get = client(budget);
  const w = windowOf(opts.days, now);
  const t = opts.daily ? await throughput(get, opts.repo, w) : null;
  const ci = opts.weekly ? await ciSection(get, opts.repo, w, opts.maxRuns) : null;
  return { repo: opts.repo, generated_at: iso(now), window: { since: iso(w.since), until: iso(w.until), days: opts.days }, api_calls: budget.used, api_budget: budget.limit, throughput: t, ci };
}

/**
 * Replaces the body of the issue titled `title` that the workflow's token opened, or creates it with LABEL. Only that
 * account's open issues are listed, every page of them: a list cut short by the budget throws, so it never reads as
 * "no such issue" and makes a second one.
 */
async function writeIssue(budget: Budget, repo: string, title: string, body: string): Promise<string> {
  const open = await restPages(client(budget), `repos/${repo}/issues?state=open&creator=${encodeURIComponent(ISSUE_AUTHOR)}`, (items: ListedIssue[]) => ({ items }));
  const action = issueAction(open.items, title);
  budget.spend("writing the issue");
  // a write is not repeated on a server error: it may have been done
  switch (action.kind) {
    case "create": {
      const created: { html_url: string } = JSON.parse(await gh(["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-"], { attempts: 1, input: JSON.stringify({ title, body, labels: [LABEL] }) }));
      return `Created ${created.html_url}`;
    }
    case "update":
      await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${action.number}`, "--input", "-", "--silent"], { attempts: 1, input: JSON.stringify({ body }) });
      return `Updated https://github.com/${repo}/issues/${action.number}`;
    default: return action satisfies never;
  }
}

async function main(): Promise<void> {
  const opts = options(Bun.argv.slice(2));
  const budget = new Budget(opts.maxCalls);
  const markdown = renderMarkdown(await buildReport(opts, new Date(), budget));
  if (opts.issue === null) console.log(markdown);
  else console.log(await writeIssue(budget, opts.repo, opts.issue, `# ${opts.issue}\n\n${markdown}`));
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
