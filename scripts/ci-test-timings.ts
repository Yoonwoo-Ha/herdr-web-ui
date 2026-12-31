/**
 * The unit and integration files' seconds, by which scripts/ci-tests.ts starts the longest first.
 * `--runs` reads them through `gh` from the check logs of the newest green pushes to main and
 * changes nothing there: the runs' check-fast-* and integration-logs-* artifacts go to a temporary
 * folder that is removed again. Log files named on the command line are read as one run each.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";

const repo = join(import.meta.dir, "..");
const TABLE = "scripts/ci-test-timings.json";
const BUILD_AND_RELEASE_GUARDS_WORKER_SECONDS = 150;
/**
 * The unit files that type-check the whole checkout themselves (several full typecheck builds), which
 * run in a part other than Fast checks' first: that part runs `bun run typecheck` and `bun run lint`
 * beside its unit files, and both with this file outgrew a 12 GiB runner, whose kernel then killed a type
 * checker (run 50141694393).
 */
const WHOLE_CHECKOUT_TYPE_CHECKS: ReadonlySet<string> = new Set(["scripts/typecheck.test.ts"]);
// check-fast-<shard>-<run>-<attempt> and integration-logs-<shard>-<run>-<attempt>, and <name>-<run>-<attempt> of the runs before the shards
export const CHECK_ARTIFACT = /^((?:check-fast|integration-logs)(?:-\d+)?-\d+)-(\d+)$/;

function mostFirst(files: string[], seconds: (file: string) => number): string[] {
  return files.map((file, index) => ({ file, index, seconds: seconds(file) }))
    .sort((a, b) => (a.seconds === b.seconds ? 0 : b.seconds - a.seconds) || a.index - b.index)
    .map(({ file }) => file);
}

export function longestFirst(files: string[], timings: Record<string, number>): string[] {
  return mostFirst(files, (file) => Number.isFinite(timings[file]) ? timings[file]! : Infinity);
}

export function timingEstimate(timings: Record<string, number>): (file: string) => number {
  const known = Object.values(timings).filter((seconds) => Number.isFinite(seconds)).sort((a, b) => a - b);
  const middle = Math.floor(known.length / 2);
  const typical = known.length === 0 ? 0 : known.length % 2 === 1 ? known[middle]! : (known[middle - 1]! + known[middle]!) / 2;
  return (file) => Number.isFinite(timings[file]) ? timings[file]! : typical;
}

/**
 * Longest first by `timings`, each file goes to the shard with the least estimated time so far
 * (at least a second a file, so an empty table still deals them out in turn), so the shards end
 * near the same time. A file `notFirst` names goes to a shard other than the first, where there is one.
 */
export function shardFiles(
  files: string[], timings: Record<string, number>, shard: string | undefined,
  { setting, firstShardSeconds = 0, notFirst = () => false }: { setting: string; firstShardSeconds?: number; notFirst?: (file: string) => boolean },
): string[] {
  if (shard === undefined || shard.trim() === "") return files;
  const match = shard.trim().match(/^(\d+)\/(\d+)$/);
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || !(total >= 1 && index >= 1 && index <= total)) throw new Error(`${setting} must be "k/n" with 1 <= k <= n, not "${shard}"`);
  const estimate = timingEstimate(timings);
  const loads = new Array<number>(total).fill(0);
  const minimumSecondsPerShard = Math.floor(files.length / total);
  loads[0] = Math.min(firstShardSeconds, minimumSecondsPerShard);
  const mine = new Set<string>();
  for (const file of mostFirst(files, estimate)) {
    const from = total > 1 && notFirst(file) ? 1 : 0;
    const target = loads.indexOf(Math.min(...loads.slice(from)), from);
    loads[target]! += Math.max(estimate(file), 1);
    if (target === index - 1) mine.add(file);
  }
  return files.filter((file) => mine.has(file));
}

export function refreshRequest(argv: string[]): { runs: number; summaries: string[] } {
  const { values, positionals } = parseArgs({ args: argv, options: { runs: { type: "string" } }, allowPositionals: true });
  if (values.runs === undefined) return { runs: 0, summaries: positionals };
  const runs = Number(values.runs);
  if (!(Number.isInteger(runs) && runs >= 1)) throw new Error(`--runs must be a whole number of runs, 1 or more, not "${values.runs}"`);
  return { runs, summaries: positionals };
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function refreshTimings(listed: readonly string[], existing: Readonly<Record<string, number>>, summaries: readonly Readonly<Record<string, number>>[]): Record<string, number> {
  const rows = listed.flatMap((file, index) => {
    const seen = summaries.flatMap((summary) => Number.isFinite(summary[file]) ? [summary[file]!] : []);
    const seconds = seen.length > 0 ? Math.round(median(seen)) : existing[file];
    return seconds !== undefined && Number.isFinite(seconds) ? [{ file, index, seconds }] : [];
  });
  return Object.fromEntries(rows.sort((a, b) => b.seconds - a.seconds || a.index - b.index).map(({ file, seconds }) => [file, seconds]));
}

export async function gh(args: string[]): Promise<string> {
  const child = Bun.spawn(["gh", ...args], { cwd: repo, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(stderr.trim() || stdout.trim() || `gh ${args[0]} ${args[1]} exited ${code}`);
  return stdout;
}

/**
 * Of a run's artifact names, the logs of each job's last attempt. A run that was run again keeps the artifacts of every
 * attempt, and an earlier attempt would count the run twice. `kind` captures the job's name and run, then the attempt.
 */
export function lastAttemptArtifacts(names: readonly string[], kind: RegExp): string[] {
  const last = new Map<string, { name: string; attempt: number }>();
  for (const name of names) {
    const match = kind.exec(name);
    if (!match) continue;
    const attempt = Number(match[2]);
    if (attempt > (last.get(match[1]!)?.attempt ?? 0)) last.set(match[1]!, { name, attempt });
  }
  return [...last.values()].map(({ name }) => name).sort();
}

export function testFiles(cwd = repo): string[] {
  const roots = ["scripts", "apps/browser-extension", "apps/telemetry", "apps/push-relay", "apps/relay", "apps/host", "apps/cli", "apps/desktop", "packages", "apps/web"];
  return roots.flatMap((root) => [...new Bun.Glob(`${root}/**/*.test.{ts,tsx}`).scanSync({ cwd })]).map((file) => file.replaceAll(sep, "/")).sort();
}

/** The suite's files; `shard` ("k/n", CI's INTEGRATION_SHARD or UNIT_SHARD) keeps the run's k-th part by `timings`. */
export function suiteTestFiles(files: string[], suite: "unit" | "integration", options: { timings: Record<string, number>; shard?: string | undefined }): string[] {
  // The legacy updater suite mixes Git-only cases with real bridge restart/rollback cases.
  const needsHerdr = (file: string) => file.endsWith(".contract.test.ts") || file === "apps/host/services/updates/updater.test.ts" || file.startsWith("apps/host/herdr/") || file.startsWith("apps/host/pty/");
  const selected = files.filter((file) => needsHerdr(file) === (suite === "integration"));
  return shardFiles(selected, options.timings, options.shard, suite === "integration"
    ? { setting: "INTEGRATION_SHARD" }
    : { setting: "UNIT_SHARD", firstShardSeconds: BUILD_AND_RELEASE_GUARDS_WORKER_SECONDS, notFirst: (file) => WHOLE_CHECKOUT_TYPE_CHECKS.has(file) });
}

/**
 * Longest first by `timings`. A file without an entry (a new one) starts first, and among such
 * files, or files of the same seconds, the larger file first, as all of them did before the table.
 */
export function testQueue(files: readonly string[], timings: Readonly<Record<string, number>>, size: (file: string) => number): string[] {
  const bySize = [...files].sort((a, b) => size(b) - size(a));
  return longestFirst(bySize, { ...timings });
}

export function readTestTimings(): Record<string, number> {
  try {
    const table: unknown = JSON.parse(readFileSync(join(repo, TABLE), "utf8"));
    if (table === null || typeof table !== "object" || Array.isArray(table)) throw new Error("not an object of file seconds");
    return table as Record<string, number>;
  } catch (error) {
    console.log(`No test timings (${(error as Error).message}): the largest files start first`);
    return {};
  }
}

export function fileSeconds(log: string): Record<string, number> {
  const seconds: Record<string, number> = {};
  for (const match of log.matchAll(/^(?:\[\w+\] )?--- (\S+\.test\.tsx?) \([^,()]+, (\d+(?:\.\d+)?)s, exit 0\)$/gm)) {
    seconds[match[1]!] = Number(match[2]);
  }
  return seconds;
}

/**
 * Downloads the check logs of the newest `runs` green pushes to main into `dir`; returns one folder
 * per run. A run without them is passed over (one that changed only docs ran no tests, and an old
 * run's artifacts have expired); a read or download that fails ends the refresh.
 */
async function downloadRuns(runs: number, dir: string): Promise<string[]> {
  const found: { databaseId: number }[] = JSON.parse(await gh([
    "run", "list", "--workflow", "ci.yml", "--branch", "main", "--event", "push", "--status", "success", "--limit", String(runs), "--json", "databaseId",
  ]));
  const folders: string[] = [];
  for (const { databaseId } of found) {
    const kept = await gh(["api", "--paginate", `repos/{owner}/{repo}/actions/runs/${databaseId}/artifacts?per_page=100`, "--jq", ".artifacts[] | select(.expired | not) | .name"]);
    const names = lastAttemptArtifacts(kept.split("\n").filter(Boolean), CHECK_ARTIFACT);
    if (names.length === 0) { console.log(`run ${databaseId}: no check logs kept`); continue; }
    const folder = join(dir, String(databaseId));
    await gh(["run", "download", String(databaseId), ...names.flatMap((name) => ["--name", name]), "--dir", folder]);
    folders.push(folder);
  }
  return folders;
}

const runSeconds = (folder: string): Record<string, number> =>
  Object.assign({}, ...[...new Bun.Glob("**/*.stdout.log").scanSync({ cwd: folder, absolute: true, dot: true })].sort().map((log) => fileSeconds(readFileSync(log, "utf8"))));

async function main(): Promise<void> {
  const request = refreshRequest(process.argv.slice(2));
  const path = join(repo, TABLE);
  let existing: Record<string, number> = {};
  try { existing = JSON.parse(readFileSync(path, "utf8")) as Record<string, number>; } catch {}
  const listed = testFiles();
  const dir = request.runs > 0 ? mkdtempSync(join(tmpdir(), "ci-test-timings-")) : null;
  try {
    const runs = [
      ...request.summaries.map((log) => fileSeconds(readFileSync(log, "utf8"))),
      ...(dir ? (await downloadRuns(request.runs, dir)).map(runSeconds) : []),
    ];
    if (request.runs > 0 && runs.every((run) => Object.keys(run).length === 0)) throw new Error(`No file seconds in the check logs of the newest ${request.runs} green runs of ci.yml on main`);
    const table = refreshTimings(listed, existing, runs);
    writeFileSync(path, JSON.stringify(table, null, 2) + "\n");
    const changed = listed.filter((file) => table[file] !== existing[file]);
    const untimed = listed.filter((file) => !(file in table));
    console.log(`${TABLE}: ${runs.length} runs read, ${changed.length} entries changed; ${Object.keys(table).length} of the ${listed.length} test files have one`);
    if (untimed.length > 0) console.log(`In no run as a pass, and without an entry, so they keep starting first: ${untimed.join(", ")}`);
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
