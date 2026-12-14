import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { DimensionResult } from "./definition.ts";

const START = "<<<OVIS_BENCH_DIMENSION";
const END = "OVIS_BENCH_DIMENSION>>>";

/** What run.ts hands each dimension's script, through the environment a child inherits. */
export interface DimensionOptions {
  readonly runs: number;
  readonly out: string;
  readonly shotsBaseline: string | null;
  /** a checkout to measure alongside this one, with its dependencies installed; null measures this tree alone */
  readonly base: string | null;
}

/** Every option is set, an absent one to the empty string: a value left in the caller's environment must not reach a script the result says ran without it. */
export function dimensionEnv(options: DimensionOptions): Record<string, string> {
  return {
    OVIS_BENCH_RUNS: String(options.runs),
    OVIS_BENCH_OUT: options.out,
    OVIS_BENCH_SHOTS_BASELINE: options.shotsBaseline ?? "",
    OVIS_BENCH_BASE_TREE: options.base ?? "",
  };
}

export function dimensionOptions(env: Record<string, string | undefined> = process.env): DimensionOptions {
  const runs = Number(env["OVIS_BENCH_RUNS"] ?? 30);
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`OVIS_BENCH_RUNS must be a positive whole number, not ${env["OVIS_BENCH_RUNS"]}`);
  const out = env["OVIS_BENCH_OUT"];
  if (!out) throw new Error("OVIS_BENCH_OUT names no folder: start a dimension through scripts/bench/run.ts, or set it");
  return { runs, out, shotsBaseline: env["OVIS_BENCH_SHOTS_BASELINE"] || null, base: env["OVIS_BENCH_BASE_TREE"] || null };
}

/** Whether two paths name one folder, by whatever links they reach it. A path that does not exist yet names only itself. */
export function sameFolder(one: string, other: string): boolean {
  const real = (path: string): string => existsSync(path) ? realpathSync(path) : resolve(path);
  return real(one) === real(other);
}

/** A dimension's script ends by printing its result between two markers, so that its own logging cannot be taken for it. */
export function printDimension(result: DimensionResult): void {
  console.log(`${START}\n${JSON.stringify(result)}\n${END}`);
}

/** The result a dimension's script printed, or null when it printed none (it failed before its end). */
export function parseDimension(stdout: string): DimensionResult | null {
  const from = stdout.lastIndexOf(START);
  const to = stdout.lastIndexOf(END);
  if (from < 0 || to < from) return null;
  return JSON.parse(stdout.slice(from + START.length, to)) as DimensionResult;
}
