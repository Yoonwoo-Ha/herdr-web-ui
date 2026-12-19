// `bun scripts/bench/report.ts <result.json>...` prints how far repeated runs of scripts/bench/run.ts landed from each
// other, and, for runs that measured a base tree alongside, how far the two trees lay apart within each pair;
// `--baseline <file>` also writes the middle values as the baseline later runs are held to.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { definitionOf, DIMENSIONS, meetsTarget, targetText, type Dimension, type DimensionRecord, type MetricDefinition, type Pair } from "./definition.ts";
import type { Commit, LoadRecord, Machine } from "./machine.ts";
import { median, round, spread, type Summary } from "./stats.ts";

export interface BenchResult {
  readonly schema: 1;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly commit: Commit;
  /** Verified before sampling, for --base runs only. Older reports carry no such evidence. */
  readonly sameRevision?: boolean;
  readonly machine: Machine;
  readonly load: LoadRecord;
  readonly options: { readonly only: readonly Dimension[]; readonly runs: number; readonly base: string | null };
  readonly dimensions: Readonly<Record<Dimension, DimensionRecord>>;
}

export interface Baseline {
  readonly schema: 1;
  readonly commit: Commit;
  readonly machine: Machine;
  readonly runs: number;
  readonly recorded: string;
  /** per metric: the middle of the runs' medians, how far the runs' medians lay apart, and what the pairs showed */
  readonly metrics: Readonly<Record<string, BaselineMetric>>;
}

export interface BaselineMetric {
  readonly median: number;
  readonly p95: number;
  readonly spreadPercent: number | null;
  readonly spreadAbsolute: number;
  /** whether the recorded noise leaves the metric steady enough for a CI gate (`stable` below) */
  readonly gate: "stable" | "noisy";
  /**
   * From runs that measured a base tree alongside: the steady pairs' differences (candidate minus base). Where both
   * trees hold the same product code, the worst of them is the largest observed difference under those conditions.
   */
  readonly paired?: { readonly pairs: number; readonly unsteady: number; readonly medianPercent: number | null; readonly worstPercent: number | null; readonly worstDifference: number };
}

/** Repeated runs agree closely enough for a gate when their medians lie within this much of each other. */
export const STABLE_SPREAD_PERCENT = 10;
/** A range this small is rounding, not movement: results keep two decimals. */
export const NEGLIGIBLE_SPREAD = 0.05;

const TITLES: Readonly<Record<Dimension, string>> = { correctness: "Correctness", chat: "Chat completeness", speed: "Speed", calm: "UI calm" };

/** `counted`: the dimension ran to its end on a run that was not rejected. A number from any other run is shown, never judged. */
function verdict(id: string, summary: Summary, counted: boolean): string {
  if (!counted) return "not counted";
  const definition = definitionOf(id);
  if (definition === undefined) return "undefined metric";
  const met = meetsTarget(definition.target, summary);
  return met === null ? "baseline only" : met ? "meets" : "misses";
}

/** One run as a short Markdown page. A dimension that did not run to its end is named as such, never listed as passing. */
export function summaryMarkdown(result: BenchResult): string {
  const { commit, machine, load } = result;
  const lines = [
    `# Ovis benchmark: ${commit.sha.slice(0, 10)}`, "",
    `${commit.subject}`, "",
    `Machine: ${machine.host}, ${machine.cpu}, ${machine.cpus} CPUs, ${machine.memoryGb} GB, ${machine.os}, Bun ${machine.bun}.`,
    `Other work on the machine (${load.measure}, read between dimensions): ${load.busy.join(", ")}; highest ${load.highest}, limit ${load.limit ?? "none"}. 1-minute load ${load.load1.before} before, ${load.load1.after} after.`,
    ...(load.rejected ? ["", "**REJECTED: the machine was too busy. These numbers are not a measurement.**"] : []),
  ];
  for (const dimension of DIMENSIONS) {
    const record = result.dimensions[dimension];
    lines.push("", `## ${TITLES[dimension]}: ${record.status}`);
    if (record.status === "error" || record.status === "rejected") lines.push("", `${record.status === "error" ? "Failed" : "Rejected"}: ${record.error ?? "no reason given"}`);
    const metrics = Object.entries(record.metrics ?? {});
    if (metrics.length > 0) {
      lines.push("", "| Metric | Median | p95 | n | Target | Now |", "| --- | ---: | ---: | ---: | --- | --- |");
      for (const [id, summary] of metrics) {
        const definition = definitionOf(id);
        const unit = definition?.unit ?? "";
        lines.push(`| ${id} | ${summary.median} ${unit} | ${summary.p95} ${unit} | ${summary.n} | ${definition ? targetText(definition.target, unit) : "?"} | ${verdict(id, summary, record.status === "ok" && !load.rejected)} |`);
      }
    }
    const pairs = Object.entries(record.paired ?? {});
    if (pairs.length > 0) {
      lines.push("", `Against the base tree ${result.options.base ?? ""}, the two measured in turns (difference: this tree minus the base):`, "",
        "| Metric | Base | This tree | Difference | Running tasks (base, this) | Pair |", "| --- | ---: | ---: | ---: | --- | --- |");
      for (const [id, pair] of pairs) {
        const unit = definitionOf(id)?.unit ?? "";
        const status = record.status !== "ok" || load.rejected ? "not counted"
          : pair.busy.base === null || pair.busy.candidate === null ? "load unknown, not counted"
          : pair.steady ? "steady" : "load changed, not counted";
        lines.push(`| ${id} | ${pair.base.median} ${unit} | ${pair.candidate.median} ${unit} | ${signed(pair.difference)} ${unit}${pair.percent === null ? "" : ` (${signed(pair.percent)}%)`} | ${pair.busy.base ?? "?"}, ${pair.busy.candidate ?? "?"} | ${status} |`);
      }
    }
    for (const { id, reason } of record.unmeasured ?? []) lines.push("", `Not measured: ${id}: ${reason}`);
  }
  return `${lines.join("\n")}\n`;
}

const signed = (value: number): string => `${value > 0 ? "+" : ""}${value}`;

function pairsOf(results: readonly BenchResult[]): Map<string, Pair[]> {
  const byMetric = new Map<string, Pair[]>();
  for (const result of results) {
    for (const dimension of DIMENSIONS) {
      for (const [id, pair] of Object.entries(result.dimensions[dimension].paired ?? {})) byMetric.set(id, [...byMetric.get(id) ?? [], pair]);
    }
  }
  return byMetric;
}

/** What a metric's pairs showed: only steady pairs count, and the others are counted as left out. */
export function pairedNoise(pairs: readonly Pair[]): NonNullable<BaselineMetric["paired"]> {
  const steady = pairs.filter((pair) => pair.steady && pair.busy.base !== null && pair.busy.candidate !== null);
  const percents = steady.flatMap((pair) => pair.percent === null ? [] : [pair.percent]);
  const changedFromZero = steady.some((pair) => pair.percent === null && pair.difference !== 0);
  return {
    pairs: steady.length, unsteady: pairs.length - steady.length,
    medianPercent: percents.length === 0 ? null : round(median(percents)),
    worstPercent: changedFromZero || percents.length === 0 ? null : round(Math.max(...percents.map(Math.abs))),
    worstDifference: steady.length === 0 ? 0 : round(Math.max(...steady.map((pair) => Math.abs(pair.difference)))),
  };
}

function mediansOf(results: readonly BenchResult[]): Map<string, Summary[]> {
  const byMetric = new Map<string, Summary[]>();
  for (const result of results) {
    for (const dimension of DIMENSIONS) {
      for (const [id, summary] of Object.entries(result.dimensions[dimension].metrics ?? {})) {
        byMetric.set(id, [...byMetric.get(id) ?? [], summary]);
      }
    }
  }
  return byMetric;
}

/** Refuse partial runs and changes in coverage instead of silently dropping inconvenient metrics. */
export function baselineOf(results: readonly BenchResult[], recorded: string): Baseline {
  const first = results[0];
  if (first === undefined || results.length < 2) throw new Error("a baseline needs at least two runs");
  const rejected = results.filter((result) => result.load.rejected);
  if (rejected.length > 0) throw new Error(`${rejected.length} of the runs were rejected for load: a baseline takes none of them`);
  const same = (other: BenchResult): boolean => other.commit.sha === first.commit.sha && first.commit.sha !== "unknown" &&
    other.machine.host === first.machine.host && other.machine.cpu === first.machine.cpu && other.machine.cpus === first.machine.cpus &&
    other.machine.os === first.machine.os && other.machine.memoryGb === first.machine.memoryGb && other.machine.bun === first.machine.bun;
  if (!results.every(same)) throw new Error("the runs are of more than one commit or machine: a baseline is one commit measured on one machine");
  for (const result of results) {
    if (result.options.runs !== first.options.runs || result.load.limit !== first.load.limit || result.load.measure !== first.load.measure ||
        (result.options.base === null) !== (first.options.base === null)) throw new Error("incompatible benchmark settings");
    if (result.options.base !== null && result.dimensions.speed.status === "ok" && !result.sameRevision) throw new Error("paired noise needs clean checkouts of the same revision");
    for (const dimension of DIMENSIONS) {
      const record = result.dimensions[dimension];
      if (record.status === "error" || record.status === "rejected" || record.status !== first.dimensions[dimension].status) {
        throw new Error(`incomplete benchmark dimension: ${dimension} (${record.status})`);
      }
    }
  }
  const metrics: Record<string, BaselineMetric> = {};
  const pairs = pairsOf(results);
  for (const [id, summaries] of mediansOf(results)) {
    if (summaries.length !== results.length || summaries.some((summary) => summary.n !== summaries[0]!.n)) {
      throw new Error(`inconsistent coverage or sample count for ${id}`);
    }
    if (summaries.some((s) => !Number.isSafeInteger(s.n) || s.n < 1 || ![s.median, s.p95, s.min, s.max, s.mad].every(Number.isFinite) ||
        s.min < 0 || s.mad < 0 || s.min > s.median || s.median > s.p95 || s.p95 > s.max)) {
      throw new Error(`invalid summary for ${id}`);
    }
    const { percent, absolute } = spread(summaries.map((summary) => summary.median));
    const paired = pairs.get(id);
    if (paired && first.options.base === null) throw new Error(`unexpected pairs for ${id}`);
    if (id.startsWith("speed.") && first.options.base !== null &&
        (paired?.length !== results.length || paired.some((pair) => pair.base.n !== pair.candidate.n))) {
      throw new Error(`incomplete pairs for ${id}`);
    }
    const noise = { spreadPercent: percent, spreadAbsolute: absolute, ...(paired === undefined ? {} : { paired: pairedNoise(paired) }) };
    metrics[id] = { median: round(median(summaries.map((summary) => summary.median))), p95: round(median(summaries.map((summary) => summary.p95))), gate: stable(noise, definitionOf(id)?.unit) ? "stable" : "noisy", ...noise };
  }
  if (Object.keys(metrics).length === 0) throw new Error("no measured metrics for a baseline");
  return { schema: 1, commit: first.commit, machine: first.machine, runs: results.length, recorded, metrics };
}

/**
 * Whether a baseline's metric is steady enough for a gate. Where pairs were measured, they decide: every steady pair of
 * two trees with the same product code must lie within the limit, and at least two must qualify. Elsewhere the runs' own
 * medians decide: a count must not move at all; any other value may move within the limit, or by no more than rounding.
 */
export function stable(entry: Pick<BaselineMetric, "spreadPercent" | "spreadAbsolute" | "paired">, unit: MetricDefinition["unit"] | undefined): boolean {
  if (entry.paired !== undefined) {
    if (entry.paired.pairs < 2) return false;
    if (unit === "count") return entry.paired.worstDifference === 0 && entry.spreadAbsolute === 0;
    return entry.paired.worstPercent === null ? entry.paired.worstDifference === 0 : entry.paired.worstPercent <= STABLE_SPREAD_PERCENT;
  }
  if (unit === "count") return entry.spreadAbsolute === 0;
  return entry.spreadAbsolute <= NEGLIGIBLE_SPREAD || (entry.spreadPercent !== null && entry.spreadPercent <= STABLE_SPREAD_PERCENT);
}

export function noiseMarkdown(baseline: Baseline): string {
  const lines = [
    `# Run-to-run noise over ${baseline.runs} runs`, "",
    `Commit ${baseline.commit.sha.slice(0, 10)} on ${baseline.machine.host} (${baseline.machine.cpus} CPUs). Spread is the range of the runs' medians as a share of their middle value. Paired shows the median and largest absolute difference between run medians for steady pairs. Shared load can still affect the two sides differently.`, "",
    "| Metric | Median | p95 | Spread across runs | Paired: middle, worst | Pairs counted, left out | Gate |", "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const [id, entry] of Object.entries(baseline.metrics)) {
    const unit = definitionOf(id)?.unit ?? "";
    const range = entry.spreadPercent === null ? `${entry.spreadAbsolute} ${unit}` : `${entry.spreadPercent}%`;
    const paired = entry.paired === undefined ? "" : entry.paired.worstPercent === null ? `${entry.paired.worstDifference} ${unit}` : `${signed(entry.paired.medianPercent ?? 0)}%, ${entry.paired.worstPercent}%`;
    const counted = entry.paired === undefined ? "" : `${entry.paired.pairs}, ${entry.paired.unsteady}`;
    lines.push(`| ${id} | ${entry.median} ${unit} | ${entry.p95} ${unit} | ${range} | ${paired} | ${counted} | ${entry.gate} |`);
  }
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ options: { baseline: { type: "string" } }, allowPositionals: true });
  if (positionals.length === 0) throw new Error("Usage: bun scripts/bench/report.ts <result.json>... [--baseline <file>]");
  const results = positionals.map((file) => JSON.parse(readFileSync(file, "utf8")) as BenchResult);
  if (new Set(results.map((result) => result.startedAt)).size !== results.length) throw new Error("duplicate run start time in baseline inputs");
  const baseline = baselineOf(results, new Date().toISOString().slice(0, 10));
  console.log(noiseMarkdown(baseline));
  if (values.baseline) writeFileSync(values.baseline, `${JSON.stringify(baseline, null, 2)}\n`);
}
