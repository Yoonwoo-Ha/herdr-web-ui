// `bun scripts/bench/run.ts [--only <dimension>[,<dimension>]] [--base <tree>] [--runs 30] [--out <folder>] [--max-load <n>]`
// measures how close this tree is to the Ovis scripts/bench/definition.ts describes. It writes result.json and
// summary.md into the folder and prints both. How fast the screens are is measured by next-client.ts. Exit 0: every asked dimension ran to its end.
// Exit 1: one failed. Exit 4: the machine was busier than `--max-load` allows, so the numbers are no measurement.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { definitionOf, DIMENSIONS, type Dimension, type DimensionRecord, type DimensionResult } from "./definition.ts";
import { dimensionEnv, parseDimension, type DimensionOptions } from "./dimension.ts";
import { busyNow, cleanRevision, load1, loadRecord, overLoaded, readCommit, readMachine, repo } from "./machine.ts";
import { summaryMarkdown, type BenchResult } from "./report.ts";

/** Each dimension's scripts, run one after another as processes of their own: one that fails or changes its environment touches no other. */
const SCRIPTS: Readonly<Partial<Record<Dimension, readonly string[]>>> = {
  correctness: ["correctness.ts", "approvals.ts"],
  chat: ["chat.ts"],
};
/** Speed and calm were measured on the screens of 0.5.19, and their scripts went with those. What the screens of now take is measured by next-client.ts. */
const MEASURED = DIMENSIONS.filter((dimension) => SCRIPTS[dimension] !== undefined);
const SCRIPT_LIMIT_MS = 45 * 60_000;

export const EXIT = { ok: 0, failed: 1, loaded: 4 } as const;

export function parseOnly(only: string | undefined): Dimension[] {
  if (only === undefined) return MEASURED;
  const asked = only.split(",").map((name) => name.trim()).filter(Boolean);
  const unknown = asked.filter((name) => !MEASURED.some((dimension) => dimension === name));
  if (unknown.length > 0 || asked.length === 0) throw new Error(`--only takes ${MEASURED.join(", ")}; not ${only}`);
  return MEASURED.filter((dimension) => asked.includes(dimension));
}

/** The run's exit code: a loaded machine outranks a failed dimension, since nothing measured there counts. */
export function exitCode(result: Pick<BenchResult, "load" | "dimensions">): number {
  if (result.load.rejected) return EXIT.loaded;
  return Object.values(result.dimensions).some((record) => record.status === "error") ? EXIT.failed : EXIT.ok;
}

async function runScript(script: string, options: DimensionOptions): Promise<DimensionResult> {
  const child = Bun.spawn([process.execPath, join(repo, "scripts", "bench", script)], {
    cwd: repo, env: { ...process.env, ...dimensionEnv(options) }, stdin: "ignore", stdout: "pipe", stderr: "inherit",
    timeout: SCRIPT_LIMIT_MS, killSignal: "SIGKILL",
  });
  const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  const result = code === 0 ? parseDimension(stdout) : null;
  if (result === null) throw new Error(`${script} exited ${code}${stdout.trim() ? `: ${stdout.trim().split("\n").slice(-12).join("\n")}` : ""}`);
  return result;
}

/**
 * A dimension's scripts as one record: what they measured is kept, and the dimension fails when a scenario stopped or
 * when a script reports a metric the definition does not hold, since a number nobody defined cannot be read.
 */
export function recordOf(parts: readonly DimensionResult[], seconds: number): DimensionRecord {
  const reported = parts.flatMap((part) => [...Object.keys(part.metrics), ...part.unmeasured.map(({ id }) => id)]);
  const undefinedIds = [...new Set(reported)].filter((id) => definitionOf(id) === undefined);
  const failed = [...parts.flatMap((part) => part.failed ?? []), ...undefinedIds.map((id) => ({ id, reason: "no such metric in scripts/bench/definition.ts" }))];
  return {
    status: failed.length > 0 ? "error" : "ok", seconds,
    ...(failed.length > 0 ? { error: failed.map(({ id, reason }) => `${id}: ${reason}`).join("; "), failed } : {}),
    metrics: Object.assign({}, ...parts.map((part) => part.metrics)) as DimensionResult["metrics"],
    unmeasured: parts.flatMap((part) => part.unmeasured),
    ...(parts.some((part) => part.paired !== undefined) ? { paired: Object.assign({}, ...parts.map((part) => part.paired)) as NonNullable<DimensionResult["paired"]> } : {}),
    details: parts.map((part) => part.details),
  };
}

async function runDimension(dimension: Dimension, options: DimensionOptions): Promise<DimensionRecord> {
  const started = performance.now();
  const seconds = (): number => Math.round((performance.now() - started) / 100) / 10;
  const parts: DimensionResult[] = [];
  try {
    for (const script of SCRIPTS[dimension] ?? []) parts.push(await runScript(script, options));
  } catch (error) {
    // a script that failed costs the dimension its "ok", not the measurements the earlier scripts finished
    parts.push({ metrics: {}, unmeasured: [], failed: [{ id: dimension, reason: error instanceof Error ? error.message : String(error) }] });
  }
  return recordOf(parts, seconds());
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: {
    only: { type: "string" }, runs: { type: "string", default: "30" }, out: { type: "string" },
    "max-load": { type: "string" }, "shots-baseline": { type: "string" }, base: { type: "string" },
  } });
  const only = parseOnly(values.only);
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs takes a positive whole number, not ${values.runs}`);
  // no limit unless one is asked for: a shared machine is never quiet, and a paired run does not need it to be
  const limit = values["max-load"] === undefined ? null : Number(values["max-load"]);
  if (limit !== null && (!Number.isFinite(limit) || limit < 0)) throw new Error(`--max-load takes a number that is not negative, not ${values["max-load"]}`);
  const out = values.out ?? join(tmpdir(), `ovis-bench-${Date.now()}`);
  mkdirSync(out, { recursive: true });
  const options: DimensionOptions = { runs, out, shotsBaseline: values["shots-baseline"] ?? null, base: values.base === undefined ? null : resolve(values.base) };
  const startedAt = new Date().toISOString();
  const commit = readCommit();
  const sameRevision = options.base !== null && cleanRevision(repo) === commit.sha && cleanRevision(options.base) === commit.sha;
  const averageBefore = load1();
  const first = await busyNow();
  const readings = [first.busy];
  const dimensions = Object.fromEntries(DIMENSIONS.map((dimension) => [dimension, { status: "skipped" }])) as Record<Dimension, DimensionRecord>;
  for (const dimension of only) {
    if (overLoaded(readings.at(-1)!, limit)) {
      dimensions[dimension] = { status: "rejected", error: `the machine is busy: ${readings.at(-1)} (${first.measure}) is over the limit ${limit}` };
      continue;
    }
    console.error(`[bench] ${dimension}: starting at ${first.measure} ${readings.at(-1)}, 1-minute load ${load1()}`);
    dimensions[dimension] = await runDimension(dimension, options);
    readings.push((await busyNow()).busy);
    console.error(`[bench] ${dimension}: ${dimensions[dimension].status} in ${dimensions[dimension].seconds}s, ${first.measure} ${readings.at(-1)}`);
  }
  const result: BenchResult = {
    schema: 1, startedAt, finishedAt: new Date().toISOString(), commit, machine: readMachine(), sameRevision,
    load: loadRecord(first.measure, limit, readings, { before: averageBefore, after: load1() }), options: { only, runs: options.runs, base: options.base }, dimensions,
  };
  const summary = summaryMarkdown(result);
  writeFileSync(join(out, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(out, "summary.md"), summary);
  console.log(`<<<OVIS_BENCH_RESULT\n${JSON.stringify(result)}\nOVIS_BENCH_RESULT>>>`);
  console.log(summary);
  console.error(`[bench] wrote ${join(out, "result.json")} and summary.md`);
  return exitCode(result);
}

if (import.meta.main) process.exitCode = await main();
