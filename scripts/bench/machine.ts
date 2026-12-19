import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { cpus, homedir, hostname, loadavg, platform, release, totalmem } from "node:os";
import { join, resolve } from "node:path";

export const repo = resolve(import.meta.dir, "../..");

/** Where the herdr-core the live dimensions start their host on is looked for: named for the run, on PATH, or a box's own copy. It may not exist. */
export const coreBin = (): string =>
  process.env["OVIS_HC_BIN"] || process.env["OVIS_TEST_HC_BIN"] || Bun.which("hc") || Bun.which("herdr-core") || join(homedir(), "ovis-remote", "bin", "herdr-core");

export interface Commit {
  readonly sha: string;
  readonly subject: string;
  /** the newest commit of origin/main the measured tree holds, when the checkout can name it */
  readonly base: string | null;
}

export interface Machine {
  readonly host: string;
  readonly os: string;
  readonly cpu: string;
  readonly cpus: number;
  readonly memoryGb: number;
  readonly bun: string;
}

export interface LoadRecord {
  /** what `busy` counts: tasks running at that moment (Linux), or the 1-minute load where that cannot be read */
  readonly measure: "running-tasks" | "load1";
  /** the most of it a dimension may start under, and the run end under; null when the run was given no limit */
  readonly limit: number | null;
  /** one reading before each dimension and one after the last, taken while nothing of the run's own is alive */
  readonly busy: readonly number[];
  readonly highest: number;
  readonly rejected: boolean;
  /** the 1-minute load average before and after, for the record: it also holds the run's own work */
  readonly load1: { readonly before: number; readonly after: number };
}

function git(args: readonly string[], tree = repo): string | null {
  try {
    return execFileSync("git", ["-C", tree, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** A paired noise estimate needs two clean copies of the same revision. A path can change between runs. */
export function cleanRevision(tree: string): string | null {
  return git(["status", "--porcelain", "--untracked-files=normal"], tree) === "" ? git(["rev-parse", "HEAD"], tree) : null;
}

/**
 * The commit a result is for. A remote run measures a copy that may hold no git history, so the caller can name the
 * commit it sent (OVIS_BENCH_COMMIT, OVIS_BENCH_SUBJECT, OVIS_BENCH_BASE); the checkout answers otherwise.
 */
export function readCommit(env: Record<string, string | undefined> = process.env): Commit {
  return {
    sha: env["OVIS_BENCH_COMMIT"] || git(["rev-parse", "HEAD"]) || "unknown",
    subject: env["OVIS_BENCH_SUBJECT"] || git(["show", "-s", "--format=%s", "HEAD"]) || "",
    base: env["OVIS_BENCH_BASE"] || git(["merge-base", "HEAD", "origin/main"]),
  };
}

export function readMachine(): Machine {
  const processors = cpus();
  return {
    host: hostname(),
    os: `${platform()} ${release()}`,
    cpu: processors[0]?.model ?? "unknown",
    cpus: processors.length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    bun: Bun.version,
  };
}

export const load1 = (): number => Math.round((loadavg()[0] ?? 0) * 100) / 100;

const BUSY_SAMPLES = 9;
const BUSY_GAP_MS = 100;

/** The tasks running right now, this reader included, from a /proc/loadavg line (`0.52 0.41 0.40 3/1201 9876`); null when it has none. */
export function runningTasks(procLoadavg: string): number | null {
  const running = /^\S+ \S+ \S+ (\d+)\/\d+/.exec(procLoadavg)?.[1];
  return running === undefined ? null : Number(running);
}

/**
 * How busy the machine is with work that is not this run's: the middle of a second's readings of the tasks running
 * at that moment. The 1-minute load average will not do for it, because it still holds the dimension that just ended,
 * so a limit on it either rejects every run on a small machine or is too loose to mean quiet. Asked only between
 * dimensions, when none of the run's own processes are alive. Where /proc cannot be read, the 1-minute load stands in.
 */
export async function busyNow(): Promise<{ measure: LoadRecord["measure"]; busy: number }> {
  const readings: number[] = [];
  for (let sample = 0; sample < BUSY_SAMPLES; sample++) {
    const running = runningNow();
    if (running === null) return { measure: "load1", busy: load1() };
    readings.push(running);
    if (sample < BUSY_SAMPLES - 1) await Bun.sleep(BUSY_GAP_MS);
  }
  return { measure: "running-tasks", busy: readings.sort((a, b) => a - b)[Math.floor(readings.length / 2)]! };
}

/** One reading of the tasks running right now, or null where /proc cannot be read. */
export function runningNow(): number | null {
  try { return runningTasks(readFileSync("/proc/loadavg", "utf8")); } catch { return null; }
}

/**
 * Whether the two sides of a pair were measured on the same machine, as far as its load says: their readings of running
 * tasks lie within half of the larger one, or within three tasks on a machine that is nearly idle. Readings that could
 * not be taken cannot certify a steady pair.
 */
export function steadyPair(base: number | null, candidate: number | null): boolean {
  if (base === null || candidate === null) return false;
  return Math.abs(base - candidate) <= Math.max(3, 0.5 * Math.max(base, candidate));
}

/** Whether a reading spoils a measurement taken under `limit`; a run with no limit is never spoiled by one. */
export function overLoaded(reading: number, limit: number | null): boolean {
  return limit !== null && reading > limit;
}

export function loadRecord(measure: LoadRecord["measure"], limit: number | null, busy: readonly number[], averages: LoadRecord["load1"]): LoadRecord {
  const highest = Math.max(...busy);
  return { measure, limit, busy, highest, rejected: overLoaded(highest, limit), load1: averages };
}

/**
 * The CPU time the host process's threads have run so far, in ms, or null where it cannot be read. From each thread's
 * schedstat, which counts nanoseconds: /proc/<pid>/stat counts 10 ms ticks, too coarse for a flood that costs the host
 * well under 100 ms.
 */
export function hostCpuMs(pid: number): number | null {
  let threads: string[];
  try { threads = readdirSync(`/proc/${pid}/task`); } catch { return null; }
  let nanoseconds = 0, read = 0;
  for (const thread of threads) {
    let ran: number;
    // a thread that ended since the listing has no file any more, and its time is not the flood's
    try { ran = Number(readFileSync(`/proc/${pid}/task/${thread}/schedstat`, "latin1").split(" ")[0]); } catch { continue; }
    if (!Number.isFinite(ran)) continue;
    nanoseconds += ran;
    read++;
  }
  return read === 0 ? null : nanoseconds / 1e6;
}
