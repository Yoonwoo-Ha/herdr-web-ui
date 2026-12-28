/**
 * Whatever needs herdr runs on a herdr of its own. Its config, its plugin state and the web UI's
 * state live in a directory made for this run (XDG_CONFIG_HOME, XDG_STATE_HOME,
 * OVIS_STATE_DIR), under a session name made for this run. Nothing reads the user's herdr
 * config, so no plugin installed there starts with the test servers, and two runs on one PC
 * share no socket and no file.
 *
 * `fast` takes no slot, but it claims its checkout all the same: it rewrites the generated types file
 * while it checks it and builds into dist/, so it and any other mode refuse each other in one checkout.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { dlopen, FFIType } from "bun:ffi";
import { chmodSync, closeSync, constants, createWriteStream, existsSync, ftruncateSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, statfsSync, writeFileSync, writeSync } from "node:fs";
import { connect, createServer } from "node:net";
import { availableParallelism } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { finished } from "node:stream/promises";
import { herdrCliVersion, MIN_HERDR_VERSION, supportedHerdrVersion } from "../apps/host/herdr/version.ts";
import { actionlintArchive, actionlintSupported, cacheActionlint } from "./actionlint-asset.ts";
import { procStat, processStart } from "./check/process-start.ts";
export { processStart };
import { refuseCheckHere, refuseStaleInstall } from "./install-stamp.ts";
import { sanitizeCommand } from "./check-command.ts";
import { admissionPortOf, MAX_LOCK_PORT, MAX_RUNS_LIMIT, QUEUE_TICKETS, slotPort, ticketDesk, ticketPorts } from "./check/slot-ports.ts";
export { MAX_LOCK_PORT, MAX_RUNS_LIMIT, QUEUE_TICKETS, slotPort, ticketDesk, ticketPorts };
import { describeGroup, END_GRACE_MS, endGroup, KILL_GRACE_MS, OUTPUT_DRAIN_GRACE_MS, type GroupOutcome, type GroupSeams } from "./check/process-groups.ts";
export { describeGroup, endGroup, type GroupOutcome, type GroupSeams };
import { isolate, isolateParent, SOCKET_PATH_MAX, stopSessions, teardown, TEMP_FREE_FILES_MIN, tempFolders, tempShortage, type Isolation, type Teardown } from "./check/isolation.ts";
export { isolate, isolateParent, SOCKET_PATH_MAX, stopSessions, teardown, TEMP_FREE_FILES_MIN, tempFolders, tempShortage, type Isolation, type Teardown };
import {
  artifactIdentity,
  artifactUnchangedAfterBuild,
  createRunId,
  initialReport,
  persistReport,
  reportExitCode,
  reportPaths,
  revisionDetails,
  sourceIdentity,
  verificationResult,
  type CheckReport,
  type CheckStep,
  type SourceIdentity,
} from "./check-report.ts";

export const MODES = ["fast", "integration", "browser", "full", "concurrent", "run"] as const;
export type Mode = (typeof MODES)[number];
const LANES = { integration: "bun run test:integration", browser: "bash scripts/ci-browser.sh" } as const;
type Lane = keyof typeof LANES;

const USAGE = "Usage: bun run check fast | integration | browser | integration browser | full | concurrent | run [--build] <command…>";

export function plan(args: readonly string[]): { fast: boolean; lanes: Lane[]; command: string[] | null; build: boolean; concurrent: boolean } {
  const [first, ...rest] = args;
  if (first === "run") {
    const build = rest[0] === "--build";
    const command = rest.slice(build ? 1 : 0);
    if (command[0] === "--") command.shift();
    if (command.length === 0) throw new Error(USAGE);
    return { fast: false, lanes: [], command, build, concurrent: false };
  }
  if (args.length === 0 || args.some((arg) => arg === "run" || !(MODES as readonly string[]).includes(arg))) throw new Error(USAGE);
  const concurrent = args.includes("concurrent");
  const full = args.includes("full");
  const lanes = (Object.keys(LANES) as Lane[]).filter((lane) => full || concurrent || args.includes(lane));
  return { fast: (full || args.includes("fast")) && !concurrent, lanes, command: null, build: false, concurrent };
}

/**
 * What fast mode adds to `verify:tla --fast`: on a pull request, and for a change to next/ alone (UNIT_SHARD=next) in
 * the merge queue too, the commit it is compared with (ci.yml's RATCHET_BASE), so only the models that read a changed
 * file run. One without a commit to compare with fails there: it could leave out a slow model that it needs. Nothing
 * for any other change in the merge queue, or anywhere else.
 */
export function tlaSinceArgs(env: Readonly<Record<string, string | undefined>>): string[] {
  return env["GITHUB_EVENT_NAME"] === "pull_request" || env["UNIT_SHARD"] === "next" ? ["--since", env["RATCHET_BASE"] ?? ""] : [];
}

/**
 * The environment of a command or lane that runs once this run has built dist/: its browser scripts serve that build
 * (scripts/built-client.ts) through OVIS_TEST_CLIENT_DIR, which they alone read, so none builds its own. OVIS_ASSETS,
 * where a server is told its install is, stays what it was: a command may start an install of its own.
 */
export function withBuiltClient(env: Record<string, string | undefined>, cwd: string): Record<string, string | undefined> {
  return { ...env, OVIS_TEST_CLIENT_DIR: env["OVIS_TEST_CLIENT_DIR"] ?? join(cwd, "dist") };
}

export function needsLock(todo: ReturnType<typeof plan>): boolean {
  return todo.lanes.length > 0 || todo.command !== null || todo.concurrent;
}

export const DEFAULT_LOCK_PORT = 41737;
export function lockPort(env: Record<string, string | undefined>): number {
  const asked = env["CHECK_LOCK_PORT"];
  if (asked === undefined || asked === "") return DEFAULT_LOCK_PORT;
  const port = /^\d+$/.test(asked) ? Number(asked) : Number.NaN;
  if (!(port >= 1024 && port <= MAX_LOCK_PORT)) throw new Error(`CHECK_LOCK_PORT must be a whole number from 1024 to ${MAX_LOCK_PORT}, not "${asked}"`);
  return port;
}

/**
 * How many herdr-backed runs may share this PC: CHECK_MAX_RUNS (1 to 12), else one per eight cores,
 * at least one and at most two. On a 32-core PC two side by side stayed green; with three,
 * machine-conflict-regression.ts lost Chromium screenshots, and with four integration tests
 * that wait on live processes failed (measured for the PR that added slots).
 */
export function maxRuns(env: Record<string, string | undefined>, cores = availableParallelism()): number {
  const asked = env["CHECK_MAX_RUNS"];
  if (asked === undefined || asked === "") return Math.max(1, Math.min(2, Math.floor(cores / 8)));
  const count = /^\d+$/.test(asked) ? Number(asked) : Number.NaN;
  if (!(count >= 1 && count <= MAX_RUNS_LIMIT)) throw new Error(`CHECK_MAX_RUNS must be a whole number from 1 to ${MAX_RUNS_LIMIT}, not "${asked}"`);
  return count;
}

/**
 * What a CI host says it can take, each over the workflow's own value: a self-hosted runner's launcher
 * puts these in its containers' environment (scripts/self-hosted-runner/run.sh --env-file), which the
 * workflow's expressions cannot read. Every runner of a host shares its slots, so the host, not a job,
 * knows how many fit. Unset or empty leaves the workflow's value; the named variable's own check
 * still applies.
 */
export const HOST_LIMITS = {
  CHECK_HOST_MAX_RUNS: "CHECK_MAX_RUNS",
  CHECK_HOST_TEST_SHARDS: "HERDR_TEST_SHARDS",
  CHECK_HOST_BROWSER_WORKERS: "BROWSER_WORKERS",
  CHECK_HOST_UNIT_WORKERS: "UNIT_TEST_WORKERS",
} as const;
export function applyHostLimits(env: Record<string, string | undefined>): void {
  for (const [host, name] of Object.entries(HOST_LIMITS)) {
    const value = host === "CHECK_HOST_MAX_RUNS" && env["CHECK_SLOTS_DIR"] ? env["CHECK_SLOTS_MAX_RUNS"] : env[host];
    if (value) env[name] = value;
  }
}

/**
 * What a run calls its checkout to the runs that share its slots. A self-hosted CI runner shares its
 * slots with the other runner containers of its PC (scripts/self-hosted-runner/run.sh), and every
 * one of them checks out to the same path, so there the runner's name (RUNNER_NAME, set by the
 * Actions runner) is part of it: two runners are two checkouts.
 */
export function checkoutIdentity(checkout: string, env: Record<string, string | undefined> = process.env): string {
  const runner = env["RUNNER_NAME"];
  return runner ? `${runner}:${checkout}` : checkout;
}

/** The most CHECK_WAIT_SECONDS may ask for: two hours, past any CI job's timeout. */
export const MAX_WAIT_SECONDS = 7200;

export function waitSeconds(env: Record<string, string | undefined>): number {
  const asked = env["CHECK_WAIT_SECONDS"];
  if (asked === undefined || asked === "") return 0;
  const seconds = /^\d+$/.test(asked) ? Number(asked) : Number.NaN;
  if (!(seconds >= 0 && seconds <= MAX_WAIT_SECONDS)) throw new Error(`CHECK_WAIT_SECONDS must be a whole number from 0 to ${MAX_WAIT_SECONDS}, not "${asked}"`);
  return seconds;
}

export const CI_NODE_MAJOR = 22;
export function warnNodeVersionMismatch(version: string | null, warn: (message: string) => void, ciMajor = CI_NODE_MAJOR): void {
  const major = version?.match(/^v(\d+)\./)?.[1];
  if (major !== undefined && Number(major) !== ciMajor) {
    warn(`check: warning: local Node ${version} differs from CI Node ${ciMajor}`);
  }
}

export type Holder = { heldBy: number; checkout?: string };

/**
 * Where the PC's slots are when its runs share no loopback: CHECK_SLOTS_DIR, a directory with one
 * lock file for each port a run would listen on, named after it (41737 and the ones after it). The
 * launcher of a self-hosted CI runner gives every runner container a network of its own, so that no
 * job reaches a server another job's tests keep on their loopback, and mounts this directory in all
 * of them (scripts/self-hosted-runner/run.sh). A run holds a file with flock(2), which the kernel
 * alone arbitrates and lets go of however the holder ends, as it does a listening port, and writes in
 * it what a port's holder answers. The launcher makes the files: a run creates none, and one it
 * cannot open fails the run, which never falls back to ports that would count only its own
 * container. A run that names a lock range of its own (CHECK_LOCK_PORT) keeps its ports: that range
 * was never the PC's.
 */
export function slotsDir(env: Record<string, string | undefined>): string | undefined {
  const dir = env["CHECK_SLOTS_DIR"];
  return dir && !env["CHECK_LOCK_PORT"] ? dir : undefined;
}

const LOCK_SH = 1, LOCK_EX = 2, LOCK_NB = 4;
/** O_CLOEXEC on Linux, which node:fs does not name and Bun does not add: a program the run starts never holds a lock file open. */
const O_CLOEXEC = 0o2000000;
let flock: ((fd: number, operation: number) => number) | undefined;
/** flock(2) on `fd` without waiting, from the C library: whether the lock was granted. Where that library cannot be loaded, this throws. */
function tryFlock(fd: number, operation: number): boolean {
  flock ??= dlopen("libc.so.6", { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols.flock as (fd: number, operation: number) => number;
  return flock(fd, operation | LOCK_NB) === 0;
}

const noRoom = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOSPC";

/**
 * The files share one small volume, any job may write in them, and what a job wrote stays when the
 * job is gone. So a run that finds no room for its answer empties every file no run holds
 * (emptyUnheld) and writes once more: what a job left behind keeps no run out, only what a job
 * that still holds a file wrote.
 */
export function holdFile(
  dir: string, port: number, answer: string,
  write: (fd: number, text: string) => void = (fd, text) => { writeSync(fd, text, 0); },
): { release: () => void } | null {
  const fd = openSync(join(dir, String(port)), constants.O_RDWR | O_CLOEXEC);
  let held = false;
  try {
    if (tryFlock(fd, LOCK_EX)) {
      ftruncateSync(fd, 0);
      try {
        write(fd, answer);
      } catch (error) {
        if (!noRoom(error)) throw error;
        emptyUnheld(dir);
        try {
          write(fd, answer);
        } catch (again) {
          if (!noRoom(again)) throw again;
          throw new Error(`no room in ${dir} for the lock file ${port}, also after emptying every file no run holds: a job that runs now fills them (${(again as Error).message})`);
        }
      }
      held = true;
    }
  } finally {
    if (!held) closeSync(fd);
  }
  return held ? { release: () => { if (held) { held = false; closeSync(fd); } } } : null;
}

/**
 * Empties every lock file of `dir` that no run holds. What is written there is no holder's (fileSaid
 * never reads it), and it takes room from the runs that are here. Under a shared lock, as fileSaid
 * asks: granted, no run holds the file, and none takes it before the lock is given back. A run that
 * asks who holds the file meanwhile is granted its own shared lock, so it never reads what is being
 * emptied as a holder's. A file that cannot be opened is left as it is.
 */
function emptyUnheld(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (!/^\d+$/.test(name)) continue;
    let fd: number;
    try { fd = openSync(join(dir, name), constants.O_RDWR | O_CLOEXEC); } catch { continue; }
    try {
      if (tryFlock(fd, LOCK_SH)) ftruncateSync(fd, 0);
    } finally {
      closeSync(fd);
    }
  }
}

/**
 * What the holder of `port`'s lock file wrote in it; null when no run holds it, whatever a run that
 * is gone left written there. A shared lock is granted unless a run holds the file: granted, it is
 * given back at once.
 */
function fileSaid(dir: string, port: number): string | null {
  const fd = openSync(join(dir, String(port)), constants.O_RDONLY | O_CLOEXEC);
  try {
    if (tryFlock(fd, LOCK_SH)) return null;
    const text = Buffer.alloc(4_096);
    return text.toString("utf8", 0, readSync(fd, text, 0, text.length, 0));
  } finally {
    closeSync(fd);
  }
}

function holderOf(said: string): Holder {
  const match = /^(\d+)(?:\n([^]+))?$/.exec(said);
  return !match ? { heldBy: Number.NaN } : match[2] ? { heldBy: Number(match[1]), checkout: match[2] } : { heldBy: Number(match[1]) };
}

function ask(port: number, dir?: string): Promise<Holder | null> {
  if (dir !== undefined) {
    const said = fileSaid(dir, port);
    return Promise.resolve(said === null ? null : holderOf(said));
  }
  return new Promise((resolve) => {
    let said = "";
    let refused = false;
    const client = connect(port, "127.0.0.1");
    client.setTimeout(2_000, () => client.destroy());
    client.on("data", (chunk) => { said += chunk.toString(); });
    client.on("error", (error: NodeJS.ErrnoException) => { refused = error.code === "ECONNREFUSED"; });
    client.on("close", () => {
      if (refused) { resolve(null); return; }
      resolve(holderOf(said));
    });
  });
}

/**
 * One slot. The lock is a listening loopback port: taking it is one step, and it is free again the
 * moment its run is gone, however it ended, so there is no lock left behind to take over. Whoever
 * holds it answers a connection with its pid and checkout. Resolves with the release, or with who
 * holds it (NaN when something else listens there). With `dir` the lock is the port's file there
 * (slotsDir), held and asked the same way.
 */
export function lock(port = DEFAULT_LOCK_PORT, pid = process.pid, checkout?: string, dir?: string): Promise<{ release: () => void } | Holder> {
  const answer = checkout === undefined ? String(pid) : `${pid}\n${checkout}`;
  if (dir !== undefined) return lockFile(dir, port, answer);
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => { socket.on("error", () => undefined); socket.end(answer); });
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRINUSE") { reject(error); return; }
      void ask(port).then((holder) => resolve(holder ?? { heldBy: Number.NaN }));
    });
    server.listen(port, "127.0.0.1", () => {
      // the lock must not keep the run alive once its work is done
      server.unref();
      resolve({ release: () => { server.close(); } });
    });
  });
}

async function lockFile(dir: string, port: number, answer: string): Promise<{ release: () => void } | Holder> {
  return holdFile(dir, port, answer) ?? await ask(port, dir) ?? { heldBy: Number.NaN };
}

export type SlotHolder = Holder & { port: number; queuedAt?: number };
type MarkerOwner = { pid: number; checkout: string; start?: string };

export type Ticket = { at: number; port: number };

const TICKET_LOOKUP_MS = 1_500;
export const DESK_WAIT_MS = 2 * TICKET_LOOKUP_MS;

/**
 * Who waits on a ticket port: null when nothing listens there, or when what listens is no ticket. A
 * ticket answers with one short message and closes; a listener that says anything else is dropped at
 * once, and none is waited on past TICKET_LOOKUP_MS, however it keeps talking.
 */
function askTicket(port: number, dir?: string): Promise<(SlotHolder & { queuedAt: number }) | null> {
  if (dir !== undefined) {
    const said = fileSaid(dir, port);
    return Promise.resolve(said === null ? null : ticketOf(port, said) ?? { port, heldBy: Number.NaN, queuedAt: Number.NEGATIVE_INFINITY });
  }
  return new Promise((resolve) => {
    let said = "";
    const client = connect(port, "127.0.0.1");
    const deadline = setTimeout(() => client.destroy(), TICKET_LOOKUP_MS);
    client.on("data", (chunk) => {
      said += chunk.toString();
      if (!"ticket\n".startsWith(said.slice(0, 7)) || said.length > 4_096) client.destroy();
    });
    client.on("error", () => undefined);
    client.on("close", () => {
      clearTimeout(deadline);
      resolve(ticketOf(port, said));
    });
  });
}

function ticketOf(port: number, said: string): (SlotHolder & { queuedAt: number }) | null {
  const match = /^ticket\n(\d+)\n(\d+)\n([^]+)$/.exec(said);
  return match ? { port, queuedAt: Number(match[1]), heldBy: Number(match[2]), checkout: match[3]! } : null;
}

export async function takeTicket(
  { base, slots, scan = MAX_RUNS_LIMIT, at, pid = process.pid, checkout, deskWaitMs = DESK_WAIT_MS, dir }: { base: number; slots: number; scan?: number; at: number; pid?: number; checkout: string; deskWaitMs?: number; dir?: string },
): Promise<{ ticket: Ticket; release: () => void } | null> {
  // One run at a time looks at the places taken and takes its own: two that looked at once could
  // each miss the other, and the later one rank ahead on a clock stepped back between them.
  // Bound directly: whoever holds it is never asked who it is, so nothing on that port can keep
  // this run talking.
  const bindDesk = (): Promise<{ release: () => void } | null> => dir !== undefined ? Promise.resolve(holdFile(dir, ticketDesk(base, slots, scan), "")) : new Promise((resolve, reject) => {
    const server = createServer((socket) => { socket.destroy(); });
    server.once("error", (error: NodeJS.ErrnoException) => { if (error.code === "EADDRINUSE") resolve(null); else reject(error); });
    server.listen(ticketDesk(base, slots, scan), "127.0.0.1", () => { server.unref(); resolve({ release: () => { server.close(); } }); });
  });
  // A run at the desk holds it for one look at the tickets: wait for it, not for a whole round, in
  // which a run that came later could take its place first and so rank ahead of this one. Runs that
  // reach a free desk within one retry of each other (10 ms) may still swap places: their order is
  // that of the desk, not of when they first found the PC busy.
  // on the monotonic clock: a wall clock stepped back would stretch the wait by the step
  const deadline = performance.now() + deskWaitMs;
  let desk = await bindDesk();
  while (desk === null && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    desk = await bindDesk();
  }
  if (desk === null) return null;
  try {
    const waiting = await Promise.all(ticketPorts(base, slots, scan).map((port) => askTicket(port, dir)));
    for (const run of waiting) if (run !== null && run.queuedAt >= at) at = run.queuedAt + 1;
    for (const port of ticketPorts(base, slots, scan)) {
      const answer = `ticket\n${at}\n${pid}\n${checkout}`;
      const taken = dir !== undefined ? holdFile(dir, port, answer) : await new Promise<{ release: () => void } | null>((resolve, reject) => {
        const server = createServer((socket) => { socket.on("error", () => undefined); socket.end(answer); });
        server.once("error", (error: NodeJS.ErrnoException) => { if (error.code === "EADDRINUSE") resolve(null); else reject(error); });
        server.listen(port, "127.0.0.1", () => { server.unref(); resolve({ release: () => { server.close(); } }); });
      });
      if (taken) return { ticket: { at, port }, release: taken.release };
    }
    return null;
  } finally {
    desk.release();
  }
}

const ahead = (a: Ticket, b: Ticket): boolean => a.at < b.at || (a.at === b.at && a.port < b.port);

async function queuedAhead(base: number, slots: number, scan: number, ticket: Ticket | undefined, dir: string | undefined): Promise<SlotHolder[]> {
  const mine = ticket ?? { at: Number.POSITIVE_INFINITY, port: Number.POSITIVE_INFINITY };
  const waiting = await Promise.all(ticketPorts(base, slots, scan).filter((port) => port !== ticket?.port).map((port) => askTicket(port, dir)));
  return waiting
    .filter((run): run is SlotHolder & { queuedAt: number } => run !== null && ahead({ at: run.queuedAt, port: run.port }, mine))
    .sort((a, b) => a.queuedAt - b.queuedAt || a.port - b.port);
}

/** Whether a pid names a live process. Any error but ESRCH (a pid this run may not signal) is thrown. */
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

/**
 * Whether a claim's run still runs: its pid is alive and has not exited (a zombie on Linux), and, when
 * the claim recorded when it started and that can be read now, it is the same process, not a later one
 * given the same pid.
 */
function ownerAlive(owner: MarkerOwner): boolean {
  // a run that has exited and waits for its parent to reap it holds nothing, whatever its claim says
  if (process.platform === "linux" && /^[ZX]$/.test(procStat(owner.pid)?.state ?? "")) return false;
  if (typeof owner.start === "string") {
    const now = processStart(owner.pid);
    if (now !== null) return now === owner.start;
  }
  return pidAlive(owner.pid);
}

/**
 * Where a claim's marker is. A report is written by renaming over its name (check-report.ts), which
 * replaces a symlink there whatever it points to: its lock is the name in its real directory, never
 * the target. Null when the claim's directory does not exist yet (nothing can hold it).
 */
function claimTarget(path: string, report: boolean): { canonical: string; marker: string } | null {
  const absolute = resolve(path);
  if (!existsSync(dirname(absolute))) return null;
  const isDir = !report && existsSync(absolute) && statSync(absolute).isDirectory();
  const canonical = isDir ? realpathSync(absolute) : join(realpathSync(dirname(absolute)), basename(absolute));
  return { canonical, marker: isDir ? join(canonical, ".check-lock") : `${canonical}.check-lock` };
}

function liveMarkerOwner(marker: string): MarkerOwner | null {
  let owner: MarkerOwner;
  try { owner = JSON.parse(readFileSync(marker, "utf8")) as MarkerOwner; } catch { return null; }
  return owner !== null && typeof owner === "object" && Number.isSafeInteger(owner.pid) && owner.pid > 0 && ownerAlive(owner) ? owner : null;
}

/**
 * The lock a run holds on Linux while it takes over a dead run's claim at `marker`: an abstract socket
 * named after the marker. The kernel lets go of it however its holder ends, as it does the slots'
 * loopback ports, so a run killed while taking over leaves nothing behind; like them it is shared by
 * the processes of one network namespace. Its holder answers a connection with `owner` (its claim)
 * once its event loop turns, which a run taking over (synchronous work) mostly does only after it has
 * let go: then the asker hears nothing and tries again. Resolves with the release, with the run that
 * holds it, or with "again" when no claim came back within the wait.
 */
export function takeoverLock(marker: string, owner: string): Promise<{ release: () => void } | { holder: MarkerOwner } | "again"> {
  const name = `\0ovis-check-takeover-${createHash("sha256").update(marker).digest("hex").slice(0, 40)}`;
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => { socket.on("error", () => undefined); socket.end(owner); });
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRINUSE") { reject(error); return; }
      let said = "";
      const client = connect(name);
      client.setTimeout(2_000, () => client.destroy());
      client.on("data", (chunk) => { said += chunk.toString(); });
      client.on("error", () => undefined);
      client.on("close", () => {
        let holder: MarkerOwner | null = null;
        try { holder = JSON.parse(said) as MarkerOwner; } catch {}
        resolve(holder !== null && typeof holder === "object" && Number.isSafeInteger(holder.pid) && holder.pid > 0 ? { holder } : "again");
      });
    });
    server.listen(name, () => {
      server.unref();
      resolve({ release: () => { server.close(); } });
    });
  });
}

/**
 * Claims `marker` for this run, or names the live run that holds it. A marker a dead run left, or one
 * an older check cut short, is taken over only by the run holding the takeover lock, which reads the
 * marker again under it: runs on other CHECK_LOCK_PORT bases are not serialized by this run's
 * admission port. That lock is takeoverLock on Linux; elsewhere (`fileTakeover`) the file
 * `<marker>.reclaim`, which a run killed while holding it leaves behind and the next run clears. A
 * marker that is gone is created again. Files are written beside and linked into place, so a reader
 * never sees one half written, and each names its run's pid, its start (processStart) and a nonce.
 */
async function claimMarker(marker: string, pid: number, checkout: string, alive: (owner: MarkerOwner) => boolean, fileTakeover: boolean): Promise<MarkerOwner | null> {
  const start = processStart(pid);
  // beside the claim under a short name of its own: one named after the claim would not fit beside a
  // long report name, under the 255-byte limit on a name
  const workingFile = (path: string, nonce: string, kind: string): string => join(dirname(path), `.check-${pid}-${nonce}.${kind}`);
  const create = (path: string): string | null => {
    const nonce = randomBytes(8).toString("hex");
    // a name of its own, made new: a draft a killed run left may still be the claim's file under
    // another name, and writing through it would rewrite that claim
    const draft = workingFile(path, nonce, "draft");
    const text = JSON.stringify({ pid, checkout, ...(start === null ? {} : { start }), nonce });
    try {
      writeFileSync(draft, text, { mode: 0o600, flag: "wx" });
      linkSync(draft, path);
      return text;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
      throw error;
    } finally { rmSync(draft, { force: true }); }
  };
  // who a file names: gone, a live run, or a dead run (a write cut short counts as dead). A file that
  // cannot be read may be a live holder's, so that error is not swallowed
  const state = (path: string): { gone: true } | { owner: MarkerOwner } | { dead: true; text: string } => {
    let text: string;
    try { text = readFileSync(path, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { gone: true };
      throw error;
    }
    let owner: MarkerOwner;
    try { owner = JSON.parse(text) as MarkerOwner; } catch { return { dead: true, text }; }
    if (owner === null || typeof owner !== "object" || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw new Error(`invalid check lock owner: ${path}`);
    return alive(owner) ? { owner } : { dead: true, text };
  };
  const retire = (path: string, text: string): void => {
    const aside = workingFile(path, randomBytes(8).toString("hex"), "retired");
    try { renameSync(path, aside); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    try {
      if (readFileSync(aside, "utf8") === text) return;
      try { linkSync(aside, path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    } finally { rmSync(aside, { force: true }); }
  };
  const reclaim = `${marker}.reclaim`;
  const reclaimFile = (): { release: () => void } | { holder: MarkerOwner } | "again" => {
    const held = create(reclaim);
    if (held === null) {
      const reclaimer = state(reclaim);
      if ("owner" in reclaimer) return { holder: reclaimer.owner };
      if ("dead" in reclaimer) retire(reclaim, reclaimer.text);
      return "again";
    }
    return {
      release: () => {
        // only this run's own: removing by name could take a claim another run has made since
        let now: string | null = null;
        try { now = readFileSync(reclaim, "utf8"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        if (now === held) rmSync(reclaim, { force: true });
      },
    };
  };
  // other runs claiming and releasing at the same moment can make one attempt come back empty-handed
  for (let attempt = 0; attempt < 5; attempt++) {
    if (create(marker) !== null) return null;
    const found = state(marker);
    if ("owner" in found) return found.owner;
    if ("gone" in found) continue;
    const lock = fileTakeover ? reclaimFile() : await takeoverLock(marker, JSON.stringify({ pid, checkout }));
    if (lock === "again") continue;
    if ("holder" in lock) return lock.holder;
    try {
      const again = state(marker);
      if ("owner" in again) return again.owner;
      if ("gone" in again) continue;
      retire(marker, again.text);
      if (create(marker) !== null) return null;
      const winner = state(marker);
      if ("owner" in winner) return winner.owner;
    } finally {
      lock.release();
    }
  }
  throw new Error(`could not claim ${marker}`);
}

export async function acquire(
  { slots, checkout, base = DEFAULT_LOCK_PORT, pid = process.pid, scan = MAX_RUNS_LIMIT, resources = [], reports = [], checkoutLock, ticket, retry = false, fileTakeover = process.platform !== "linux", dir }: { slots: number; checkout: string; base?: number; pid?: number; scan?: number; resources?: readonly string[]; reports?: readonly string[]; checkoutLock?: string; ticket?: Ticket; retry?: boolean; fileTakeover?: boolean; dir?: string },
): Promise<{ release: () => void; port: number | null } | { refused: "busy" | "same-checkout" | "resource"; holders: SlotHolder[]; resource?: string }> {
  const admissionPort = admissionPortOf(base, slots, scan);
  const claims = [...resources.map((path) => ({ path, report: false, checkout: false })), ...reports.map((path) => ({ path, report: true, checkout: false }))];
  if (checkoutLock) claims.push({ path: checkoutLock, report: true, checkout: true });
  // A waiting run (`retry`, with a ticket or without one when every ticket was held) with an older
  // run ahead of it does not take the admission port at all: holding it only to find the queue would
  // keep the head of the queue out of it, round after round. Its checkout and resources come first
  // all the same, read without claiming them: a second run in its checkout, or a held resource, is
  // told so at once, not after a turn in the queue. A run's first try claims them below.
  if (slots > 0 && (retry || ticket !== undefined)) {
    for (const { path, report, checkout: checkoutClaim } of claims) {
      const target = claimTarget(path, report);
      const owner = target && liveMarkerOwner(target.marker);
      if (!target || !owner) continue;
      if (checkoutClaim) return { refused: "same-checkout", holders: [{ port: admissionPort, heldBy: owner.pid, checkout: owner.checkout }] };
      return { refused: "resource", resource: target.canonical, holders: [{ port: admissionPort, heldBy: owner.pid, checkout: owner.checkout }] };
    }
    const queued = await queuedAhead(base, slots, scan, ticket, dir);
    if (queued.length > 0) return { refused: "busy", holders: queued };
  }
  const admission = slots > 0 ? await lock(admissionPort, pid, checkout, dir) : null;
  if (admission && !("release" in admission)) return { refused: "busy", holders: [{ ...admission, port: admissionPort }] };
  let taken: { release: () => void; port: number } | null = null;
  const markers: string[] = [];
  let admitted = false;
  const release = (): void => {
    taken?.release();
    for (const marker of markers.splice(0)) rmSync(marker);
  };
  try {
    for (const { path, report, checkout: checkoutClaim } of claims) {
      mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
      const { canonical, marker } = claimTarget(path, report)!;
      if (markers.includes(marker)) continue;
      const owner = await claimMarker(marker, pid, checkout, ownerAlive, fileTakeover);
      if (owner) {
        if (checkoutClaim) return { refused: "same-checkout", holders: [{ port: admissionPort, heldBy: owner.pid, checkout: owner.checkout }] };
        return { refused: "resource", resource: canonical, holders: [{ port: admissionPort, heldBy: owner.pid, checkout: owner.checkout }] };
      }
      markers.push(marker);
    }
    if (slots > 0) {
      const queued = await queuedAhead(base, slots, scan, ticket, dir);
      if (queued.length > 0) return { refused: "busy", holders: queued };
    }
    for (let index = 0; index < slots; index++) {
      const port = slotPort(base, index);
      const result = await lock(port, pid, checkout, dir);
      if ("release" in result) { taken = { release: result.release, port }; break; }
    }
    const holders: SlotHolder[] = [];
    for (let index = 0; slots > 0 && index < Math.max(slots, scan); index++) {
      const port = slotPort(base, index);
      if (port === taken?.port) continue;
      const holder = await ask(port, dir);
      if (holder) holders.push({ ...holder, port });
    }
    const same = holders.filter((holder) => holder.checkout === checkout);
    if (same.length > 0) return { refused: "same-checkout", holders: same };
    const alone = holders.filter((holder) => !Number.isNaN(holder.heldBy) && holder.checkout === undefined);
    if (alone.length > 0) return { refused: "busy", holders: alone };
    if (slots > 0 && (!taken || holders.length >= slots)) return { refused: "busy", holders };
    admitted = true;
    return { release, port: taken?.port ?? null };
  } finally {
    if (!admitted) release();
    admission?.release();
  }
}

export async function acquireWaiting(
  options: Parameters<typeof acquire>[0],
  // fixed wait: the pause between rounds of a wait bounded by waitMs; other runs hold the slots, so there is no event to wait on
  { waitMs, pollMs = 2_000, onWait, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: {
    waitMs: number; pollMs?: number; onWait?: (holders: SlotHolder[]) => void; now?: () => number; sleep?: (ms: number) => Promise<unknown>;
  },
): ReturnType<typeof acquire> {
  const deadline = now() + waitMs;
  let held = await acquire(options);
  let queued: { ticket: Ticket; release: () => void } | null = null;
  let queuedAt: number | null = null;
  try {
    while ("refused" in held && held.refused === "busy" && now() < deadline) {
      if (queuedAt === null) { queuedAt = now(); onWait?.(held.holders); }
      queued ??= await takeTicket({ base: options.base ?? DEFAULT_LOCK_PORT, slots: options.slots, ...(options.scan === undefined ? {} : { scan: options.scan }), at: queuedAt, ...(options.pid === undefined ? {} : { pid: options.pid }), checkout: options.checkout, ...(options.dir === undefined ? {} : { dir: options.dir }), deskWaitMs: Math.min(DESK_WAIT_MS, Math.max(0, deadline - now())) });
      if (now() >= deadline) break;
      await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
      held = await acquire(queued ? { ...options, retry: true, ticket: queued.ticket } : { ...options, retry: true });
    }
    return held;
  } finally {
    queued?.release();
  }
}

/**
 * What another run wrote, made one line of text that says nothing to the CI log: any job may write in
 * the slots' shared files, and a line break there would let it start a line of a workflow command in
 * another job's log. Control characters are written as escapes.
 */
const printable = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`);

export function describeHolders(holders: readonly SlotHolder[]): string {
  return holders.map((holder) => {
    if (Number.isNaN(holder.heldBy)) return holder.queuedAt === undefined ? `port ${holder.port}: something that is no check run` : `port ${holder.port}: a run taking its place in line`;
    const since = holder.queuedAt === undefined ? null : new Date(holder.queuedAt);
    const waiting = since === null ? "" : Number.isNaN(since.getTime()) ? ", waiting since a time it cannot say" : `, waiting since ${since.toISOString()}`;
    return `port ${holder.port}: pid ${holder.heldBy}${holder.checkout ? ` in ${printable(holder.checkout)}` : ""}${waiting}`;
  }).join("; ");
}

export async function main(groupSeams: GroupSeams & {
  probeSession?: (socket: string) => Promise<void>;
  scheduleDrainTimeout?: (expire: () => void, ms: number) => () => void;
} = {}): Promise<void> {
  refuseCheckHere(process.cwd());
  applyHostLimits(process.env);
  let todo: ReturnType<typeof plan>;
  const args = process.argv.slice(2);
  try { todo = plan(args); } catch (error) { console.error((error as Error).message); process.exit(2); }
  const needsHerdr = needsLock(todo);
  for (const temp of tempFolders(process.env, needsHerdr)) {
    const shortage = tempShortage(temp, (() => { try { return statfsSync(temp); } catch { return null; } })());
    if (shortage) { console.error(`check: ${shortage}`); process.exit(2); }
  }
  const cwd = process.cwd();
  const runId = createRunId();
  const paths = reportPaths(cwd, process.env, runId);
  const resources: string[] = [];
  if (process.env["CHECK_DIR"]) {
    const dir = resolve(cwd, process.env["CHECK_DIR"]!);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    resources.push(dir);
  }
  const reports = process.env["CHECK_REPORT"] || process.env["CHECK_DIR"] ? [paths.reportPath] : [];
  const stops: (() => void | Promise<void>)[] = [];
  let isolated: Isolation | null = null;
  const teardownFailures: string[] = [];
  let retained: string | null = null;
  const groupFailed = (outcome: GroupOutcome): void => {
    const message = describeGroup(outcome);
    teardownFailures.push(message);
    console.error(`check: ${message}`);
  };
  let cleaning: Promise<void> | null = null;
  const cleanup = (): Promise<void> => cleaning ??= (async () => {
    const result = await teardown(stops, isolated, teardownFailures);
    for (const failure of result.failures) console.error(`check: teardown failed: ${failure}`);
    teardownFailures.push(...result.failures);
    if (result.retained) {
      retained = result.retained;
      console.error(`check: teardown failed; kept ${result.retained} for diagnosis`);
    }
  })();
  try {
    let slots: number;
    let wait: number;
    try {
      slots = needsHerdr ? maxRuns(process.env) : 0;
      wait = waitSeconds(process.env);
    } catch (error) { console.error(`check: ${(error as Error).message}`); process.exit(2); }
    const waitStarted = Date.now();
    let waited = false;
    let base: number;
    try { base = lockPort(process.env); } catch (error) { console.error(`check: ${(error as Error).message}`); process.exit(2); }
    const checkout = checkoutIdentity(realpathSync(cwd));
    const checkoutLock = join(realpathSync(cwd), "node_modules", ".cache", "check", "checkout.lock");
    mkdirSync(dirname(checkoutLock), { recursive: true, mode: 0o700 });
    const dir = slotsDir(process.env);
    const held = await acquireWaiting({ slots, checkout, base, resources, reports, checkoutLock, ...(dir === undefined ? {} : { dir }) }, {
      waitMs: wait * 1000,
      onWait: (holders) => {
        waited = true;
        const queued = holders.some((holder) => holder.queuedAt !== undefined);
        console.error(`check: ${queued ? `runs that came first are waiting for a slot (${describeHolders(holders)}); waiting in line` : `the ${slots}-run limit is reached (${describeHolders(holders)}); waiting`} up to ${wait}s for a slot`);
      },
    });
    if (waited && !("refused" in held)) console.error(`check: took a slot after ${Math.round((Date.now() - waitStarted) / 1000)}s`);
    if ("refused" in held) {
      const message = held.refused === "same-checkout"
        ? `another \`bun run check\` is running in this checkout, and the two would share dist/ and the generated types (${describeHolders(held.holders)}); wait for it to end or use another worktree`
        : held.refused === "resource"
          ? `check resource ${held.resource} is already held (${describeHolders(held.holders)}); use a different CHECK_DIR / CHECK_REPORT or wait for the holder`
          : held.holders.some((holder) => holder.queuedAt !== undefined)
            ? wait > 0
              ? `runs that came first were still waiting for a slot after ${wait}s (${describeHolders(held.holders)}); try again later, or wait longer with CHECK_WAIT_SECONDS`
              : `runs that came first are waiting for a slot (${describeHolders(held.holders)}); wait your turn with CHECK_WAIT_SECONDS`
            : `herdr-backed check admission is busy or the ${slots}-run limit is reached (${describeHolders(held.holders)}); wait for one to end, or set CHECK_MAX_RUNS (1 to ${MAX_RUNS_LIMIT})`;
      console.error(`check: ${message}`);
      process.exit(1);
    }
    process.once("exit", held.release); refuseStaleInstall(cwd);
  } catch (error) {
    console.error(`check: could not acquire the check lock: ${(error as Error).message}`);
    process.exit(1);
  }
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const logDirectory = paths.logDirectory;
  mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(logDirectory, 0o700);
  const sourceExcludes = [paths.reportPath, `${paths.reportPath}.check-lock`, logDirectory];
  if (process.env["CHECK_DIR"]) {
    const checkDirectory = resolve(cwd, process.env["CHECK_DIR"]!);
    const relativeCheckDirectory = relative(cwd, checkDirectory);
    if (relativeCheckDirectory && relativeCheckDirectory !== ".." && !relativeCheckDirectory.startsWith(`..${sep}`) && !isAbsolute(relativeCheckDirectory)) {
      sourceExcludes.push(checkDirectory);
    }
  }
  const bun = process.execPath;
  // the part of the fast run this is (k/n, one of CI's Fast checks), for the unit files and the models alike; "next", the
  // one part of a change to next/ alone, has every step, and only the unit files choose by it (scripts/ci-tests.ts)
  const shard = todo.fast ? process.env["UNIT_SHARD"]?.trim() : undefined;
  const part = shard === "next" ? undefined : shard;
  const tlaCommand = [bun, "run", "verify:tla", "--fast", ...tlaSinceArgs(process.env), ...(part ? ["--part", part] : [])];
  const specs: { name: string; command: string[] | null }[] = [];
  if (todo.fast || todo.concurrent) {
    specs.push({ name: "workflow syntax", command: null });
    specs.push({ name: "generated types are fresh", command: [bun, "run", "generate:types", "--check"] });
    specs.push({ name: "typecheck", command: [bun, "run", "typecheck"] });
    specs.push({ name: "lint", command: [bun, "run", "lint"] });
    specs.push({ name: "tla verification", command: tlaCommand });
    specs.push({ name: "build", command: [bun, "run", "build"] });
    specs.push({ name: "unit tests", command: [bun, "run", "test:unit"] });
  }
  if (todo.lanes.length > 0) {
    if (!todo.fast && !todo.concurrent) specs.push({ name: "build", command: [bun, "run", "build"] });
    specs.push({ name: "lanes", command: [bun, "scripts/ci-lanes.ts", ...todo.lanes.map((lane) => `${lane}=${LANES[lane]}`)] });
  }
  if (todo.command) {
    if (todo.build) specs.push({ name: "build", command: [bun, "run", "build"] });
    specs.push({ name: "run", command: todo.command });
  }
  const safeFileName = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "step";
  const reportSteps: CheckStep[] = [];
  const makeStep = (name: string, command: string[] | null): CheckStep => {
    const index = reportSteps.length + 1;
    const prefix = `${String(index).padStart(2, "0")}-${safeFileName(name)}`;
    return {
      name,
      command: command ? sanitizeCommand(command) : null,
      cwd,
      status: "not-run",
      exitCode: null,
      signal: null,
      durationMs: null,
      startedAt: null,
      endedAt: null,
      stdout: join(logDirectory, `${prefix}.stdout.log`),
      stderr: join(logDirectory, `${prefix}.stderr.log`),
      reason: null,
    };
  };
  for (const { name, command } of specs) reportSteps.push(makeStep(name, command));
  const allowedMode = todo.command
    ? ["run", ...(todo.build ? ["--build"] : [])]
    : [...args];
  const unavailableSource = (): SourceIdentity => ({
    head: null,
    branch: null,
    trackedDiffSha256: null,
    untrackedFiles: [],
    untrackedFileCount: null,
    untrackedContentSha256: null,
    untrackedFilesTruncated: null,
    fingerprint: null,
    reason: "source identity has not been captured",
  });
  let sourceStart = unavailableSource();
  const report: CheckReport = initialReport({
    runId,
    mode: allowedMode,
    startedAt,
    source: sourceStart,
    baseBranch: null,
    baseSha: null,
    env: process.env,
    steps: reportSteps,
    logPaths: reportSteps.flatMap((step) => [step.stdout, step.stderr]),
  });
  let reportPersistFailed = false;
  const saveReport = (): void => {
    try { persistReport(paths.reportPath, report, logDirectory); }
    catch (error) {
      reportPersistFailed = true;
      console.error(`check: could not persist report ${paths.reportPath}: ${(error as Error).message}`);
    }
  };
  try { persistReport(paths.reportPath, report, logDirectory); }
  catch (error) {
    console.error(`check: could not create report ${paths.reportPath}: ${(error as Error).message}`);
    await cleanup();
    process.exit(1);
  }
  console.log(`check: report ${paths.reportPath}`);
  const nodeVersion = spawnSync("node", ["--version"], { encoding: "utf8", env: process.env, timeout: 5_000 });
  const nodeVersionLine = nodeVersion.stdout?.trim().split(/\r?\n/, 1)[0] ?? "";
  report.toolchain.nodeVersion = nodeVersion.status === 0 && /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(nodeVersionLine) ? nodeVersionLine : null;
  warnNodeVersionMismatch(report.toolchain.nodeVersion, (warning) => console.warn(warning));
  try { sourceStart = sourceIdentity(cwd, sourceExcludes); }
  catch (error) {
    const reason = String((error as Error).message || error).replace(/[\r\n\t]+/g, " ").trim().slice(0, 512) || "source identity could not be captured";
    sourceStart = { ...unavailableSource(), reason };
  }
  report.source.start = sourceStart;
  report.revision = revisionDetails(cwd, process.env, sourceStart);
  if ((process.env["GITHUB_EVENT_NAME"] === "pull_request" || process.env["GITHUB_EVENT_NAME"] === "pull_request_target") && report.revision.headSha === null) {
    report.errors.push("GitHub pull request event did not provide a valid head SHA and branch");
  }
  if (sourceStart.fingerprint === null) {
    report.errors.push(`source identity unavailable at start: ${sourceStart.reason ?? "unknown reason"}`);
  }
  report.browserArtifact.identity = artifactIdentity(join(cwd, "dist"));
  report.browserArtifact.provenance = report.browserArtifact.identity ? "pre-existing-unknown" : "unavailable";
  saveReport();

  // Every step's process group, from its start until it is proved empty. A step's processes can
  // outlive it (a command that exits while something it started runs on, with or without the
  // output pipes): what is left is ended when the step ends, and again before the teardown.
  const owned = new Set<number>();
  const endingGroups = new Map<number, Promise<GroupOutcome>>();
  const endTracked = (group: number, signal: NodeJS.Signals): Promise<GroupOutcome> => {
    const pending = endingGroups.get(group);
    if (pending) return pending;
    const result = endGroup(group, signal, groupSeams).then((outcome) => {
      owned.delete(group);
      endingGroups.delete(group);
      if (outcome.result !== "gone") groupFailed(outcome);
      return outcome;
    });
    endingGroups.set(group, result);
    return result;
  };
  const endOwned = async (group: number): Promise<boolean> => {
    if (!owned.has(group)) return false;
    let left = false;
    // Windows has no process groups to signal
    if (process.platform !== "win32") {
      try { (groupSeams.kill ?? process.kill)(-group, 0); left = true; }
      catch (error) { left = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
      if (left) {
        const outcome = await endTracked(group, "SIGTERM");
        if (outcome.result === "gone") console.error(`check: ended processes left running in step process group ${group}`);
      }
    }
    owned.delete(group);
    return left;
  };
  // typecheck runs beside build and the unit tests, so more than one step can be running
  const activeSteps = new Map<CheckStep, { startedAtMs: number; finished: Promise<void> }>();
  let ending = false;
  let interruptedBy: NodeJS.Signals | null = null;
  let concurrentUnitFinished: Promise<number> | null = null;
  const finalize = (status: CheckReport["status"], exitCode: number): void => {
    for (const failure of teardownFailures) if (!report.errors.includes(`teardown: ${failure}`)) report.errors.push(`teardown: ${failure}`);
    if (retained && !report.evidence.retained.includes(retained)) report.evidence.retained.push(retained);
    const endedAtMs = Date.now();
    let sourceEnd = unavailableSource();
    try { sourceEnd = sourceIdentity(cwd, sourceExcludes); }
    catch (error) {
      const reason = String((error as Error).message || error).replace(/[\r\n\t]+/g, " ").trim().slice(0, 512) || "source identity could not be captured";
      sourceEnd = { ...unavailableSource(), reason };
    }
    if (sourceEnd.fingerprint === null) {
      report.errors.push(`source identity unavailable at end: ${sourceEnd.reason ?? "unknown reason"}`);
    }
    report.status = status;
    report.exitCode = exitCode;
    report.endedAt = new Date(endedAtMs).toISOString();
    report.durationMs = endedAtMs - startedAtMs;
    report.currentStep = null;
    report.source.end = sourceEnd;
    report.source.unchanged = sourceStart.fingerprint !== null
      ? sourceEnd.fingerprint === null ? false : sourceStart.fingerprint === sourceEnd.fingerprint
      : null;
    report.browserArtifact.finalIdentity = artifactIdentity(join(cwd, "dist"));
    if (report.browserArtifact.buildAttempted && report.browserArtifact.buildThisRun) {
      report.browserArtifact.unchangedAfterBuild = artifactUnchangedAfterBuild(report.browserArtifact.identity, report.browserArtifact.finalIdentity);
      report.browserArtifact.provenance = report.browserArtifact.unchangedAfterBuild === true
        ? "built-this-run"
        : report.browserArtifact.unchangedAfterBuild === false
          ? "modified-after-build"
          : "unavailable";
    } else if (!report.browserArtifact.buildAttempted) {
      report.browserArtifact.provenance = report.browserArtifact.identity && report.browserArtifact.identity === report.browserArtifact.finalIdentity
        ? "pre-existing-unknown"
        : report.browserArtifact.identity || report.browserArtifact.finalIdentity
          ? "unknown"
          : "unavailable";
    } else {
      report.browserArtifact.identity = null;
      report.browserArtifact.provenance = "unavailable";
    }
    report.verification = verificationResult(report.source.unchanged, status, report.browserArtifact.unchangedAfterBuild, report.browserArtifact.buildAttempted && report.browserArtifact.buildThisRun);
    if (report.source.unchanged === null) {
      const reason = sourceStart.fingerprint === null ? sourceStart.reason : sourceEnd.reason;
      if (reason) report.verification.reason = `source identity unavailable: ${reason}`;
    }
    if ((report.browserArtifact.identity || report.browserArtifact.finalIdentity) && !report.evidence.artifacts.includes(resolve(cwd, "dist"))) {
      report.evidence.artifacts.push(resolve(cwd, "dist"));
    }
    saveReport();
  };

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      if (ending) return;
      ending = true;
      interruptedBy = signal;
      report.status = "interrupted";
      report.exitCode = signal === "SIGINT" ? 130 : 143;
      for (const [step, { startedAtMs }] of activeSteps) {
        step.status = "interrupted";
        step.exitCode = null;
        step.signal = signal;
        step.endedAt = new Date().toISOString();
        step.durationMs = Date.now() - startedAtMs;
        step.reason = `interrupted by ${signal}`;
      }
      saveReport();
      void (async () => {
        try {
          const outcomes = await Promise.all([...owned].map((group) => endTracked(group, signal)));
          const stuck = outcomes.filter((outcome) => outcome.result !== "gone");
          // A step whose group ended settles at once. One that could not be stopped may never
          // settle: its failure is recorded, and the run ends without it, keeping its state.
          if (stuck.length === 0) {
            // Even a gone group can leave output held outside it. Never wait indefinitely for
            // step/log completion after interruption; keep evidence if draining cannot finish.
            let cancelTimeout: (() => void) | undefined;
            try {
              await Promise.race([
                Promise.all([...[...activeSteps.values()].map(({ finished }) => finished), concurrentUnitFinished]),
                new Promise<never>((_, reject) => {
                  const expire = () => reject(new Error("interrupted step output did not finish draining"));
                  if (groupSeams.scheduleDrainTimeout) {
                    cancelTimeout = groupSeams.scheduleDrainTimeout(expire, OUTPUT_DRAIN_GRACE_MS + END_GRACE_MS + KILL_GRACE_MS);
                  } else {
                    const timer = setTimeout(expire, OUTPUT_DRAIN_GRACE_MS + END_GRACE_MS + KILL_GRACE_MS);
                    cancelTimeout = () => clearTimeout(timer);
                  }
                }),
              ]);
            } finally {
              cancelTimeout?.();
            }
          }
        } catch (error) {
          const failure = `could not end the interrupted steps: ${(error as Error).message}`;
          teardownFailures.push(failure);
          console.error(`check: ${failure}`);
        } finally {
          await cleanup();
          finalize("interrupted", signal === "SIGINT" ? 130 : 143);
          process.exit(signal === "SIGINT" ? 130 : 143);
        }
      })();
    });
  }

  const getStep = (label: string, command: string[] | null = null): CheckStep => {
    let step = report.steps.find((candidate) => candidate.name === label && candidate.status === "not-run" && candidate.startedAt === null);
    if (!step) {
      step = makeStep(label, command);
      report.steps.push(step);
      report.evidence.logs.push(step.stdout, step.stderr);
    } else if (command) step.command = sanitizeCommand(command);
    return step;
  };
  const recordIssue = (label: string, message: string, status: "failure" | "skipped"): void => {
    const step = getStep(label);
    step.status = status;
    step.reason = message;
    step.startedAt = new Date().toISOString();
    step.endedAt = step.startedAt;
    step.durationMs = 0;
    step.exitCode = status === "failure" ? 1 : null;
    step.signal = null;
    mkdirSync(logDirectory, { recursive: true });
    writeFileSync(step.stdout, "", { mode: 0o600 });
    writeFileSync(step.stderr, status === "failure" ? `${message}\n` : "", { mode: 0o600 });
    if (status === "failure") {
      report.errors.push(message);
      console.error(`check: ${message}`);
    } else console.log(`\n=== ${label}: skipped (${message})`);
    saveReport();
  };

  const run = (label: string, command: string[], env: Record<string, string | undefined>, commandCwd = cwd): Promise<number> => {
    const step = getStep(label, command);
    step.cwd = resolve(commandCwd);
    const startedAtMs = Date.now();
    let resolveStepFinished!: () => void;
    activeSteps.set(step, { startedAtMs, finished: new Promise<void>((resolve) => { resolveStepFinished = resolve; }) });
    step.startedAt = new Date(startedAtMs).toISOString();
    step.reason = null;
    report.currentStep = label;
    saveReport();
    console.log(`\n=== ${label}: ${sanitizeCommand(command).join(" ")}`);
    return new Promise((done) => {
      let settled = false;
      let drainTimer: NodeJS.Timeout | null = null;
      let outputIncomplete = false;
      let leftRunning = false;
      const stdout = createWriteStream(step.stdout, { flags: "w", mode: 0o600 });
      const stderr = createWriteStream(step.stderr, { flags: "w", mode: 0o600 });
      let logsFailed = false;
      stdout.on("error", (error) => { logsFailed = true; console.error(`check: stdout log failed: ${error.message}`); });
      stderr.on("error", (error) => { logsFailed = true; console.error(`check: stderr log failed: ${error.message}`); });
      const finish = (code: number | null, signal: NodeJS.Signals | null, launchError?: Error): void => {
        if (settled) return;
        settled = true;
        if (drainTimer) clearTimeout(drainTimer);
        if (launchError) {
          console.error(`check: ${command[0]}: ${launchError.message}`);
          stderr.write(`${launchError.message}\n`);
        }
        stdout.end();
        stderr.end();
        void Promise.all([finished(stdout).catch(() => undefined), finished(stderr).catch(() => undefined)]).then(() => {
          const endedAtMs = Date.now();
          step.endedAt = new Date(endedAtMs).toISOString();
          step.durationMs = endedAtMs - startedAtMs;
          step.exitCode = ending ? null : code;
          step.signal = ending ? interruptedBy ?? signal : signal;
          step.status = ending ? "interrupted" : step.exitCode === 0 && !logsFailed ? "success" : "failure";
          if (ending) step.reason = `interrupted by ${interruptedBy ?? signal ?? "signal"}`;
          else if (signal) step.reason = `process terminated by ${signal}`;
          else if (logsFailed) step.reason = "could not persist command output logs";
          else if (outputIncomplete) step.reason = "output may be incomplete: a process left running still held the output";
          else if (leftRunning) step.reason = "ended processes the command left running";
          activeSteps.delete(step);
          report.currentStep = [...activeSteps.keys()].at(-1)?.name ?? null;
          if (step.status === "failure" && signal) report.errors.push(`${label} terminated by ${signal}`);
          else if (step.status === "failure" && !logsFailed) report.errors.push(`${label} exited with code ${step.exitCode}`);
          if (logsFailed) report.errors.push(`${label} output logs could not be persisted`);
          saveReport();
          resolveStepFinished();
          if (!ending) done(logsFailed && code === 0 ? 1 : step.exitCode ?? 1);
        });
      };
      try {
        const started = spawn(command[0]!, command.slice(1), { stdio: ["inherit", "pipe", "pipe"], env, cwd: commandCwd, detached: true });
        if (started.pid !== undefined) owned.add(started.pid);
        const stdoutStream = started.stdout;
        const stderrStream = started.stderr;
        let stdoutClosed = !stdoutStream;
        let stderrClosed = !stderrStream;
        let exited = false;
        let terminatingGroup = false;
        let exitCode: number | null = null;
        let exitSignal: NodeJS.Signals | null = null;
        const endLeftovers = (): void => {
          if (terminatingGroup) return;
          terminatingGroup = true;
          void (async () => {
            try {
              if (started.pid !== undefined && await endOwned(started.pid)) leftRunning = true;
            } catch (error) {
              teardownFailures.push(`could not end ${label}'s process group: ${(error as Error).message}`);
            } finally {
              finish(exitCode, exitSignal);
            }
          })();
        };
        const maybeFinishAfterExit = (): void => {
          if (!exited || settled || terminatingGroup) return;
          if (stdoutClosed && stderrClosed) {
            endLeftovers();
            return;
          }
          if (drainTimer) return;
          drainTimer = setTimeout(() => {
            drainTimer = null;
            if (settled || terminatingGroup) return;
            outputIncomplete = true;
            stdoutStream?.destroy();
            stderrStream?.destroy();
            endLeftovers();
          }, OUTPUT_DRAIN_GRACE_MS);
        };
        stdoutStream?.on("data", (chunk: Buffer) => { process.stdout.write(chunk); stdout.write(chunk); });
        stderrStream?.on("data", (chunk: Buffer) => { process.stderr.write(chunk); stderr.write(chunk); });
        stdoutStream?.on("end", () => { stdoutClosed = true; maybeFinishAfterExit(); });
        stdoutStream?.on("close", () => { stdoutClosed = true; maybeFinishAfterExit(); });
        stderrStream?.on("end", () => { stderrClosed = true; maybeFinishAfterExit(); });
        stderrStream?.on("close", () => { stderrClosed = true; maybeFinishAfterExit(); });
        started.once("error", (error) => finish(127, null, error));
        started.once("exit", (code, signal) => {
          exited = true;
          exitCode = code;
          exitSignal = signal;
          maybeFinishAfterExit();
        });
      } catch (error) {
        finish(127, null, error as Error);
      }
    });
  };

  const skip = (label: string, reason: string): void => recordIssue(label, reason, "skipped");
  const build = async (env: Record<string, string | undefined>): Promise<number> => {
    report.browserArtifact.buildAttempted = true;
    report.browserArtifact.identity = null;
    report.browserArtifact.provenance = "unavailable";
    saveReport();
    const code = await run("build", [bun, "run", "build"], env);
    if (code === 0) {
      report.browserArtifact.buildThisRun = true;
      report.browserArtifact.identity = artifactIdentity(join(cwd, "dist"));
      report.browserArtifact.finalIdentity = report.browserArtifact.identity;
      report.browserArtifact.provenance = report.browserArtifact.identity ? "built-this-run" : "unavailable";
      saveReport();
    }
    return code;
  };

  const checkHerdr = (): string => {
    const herdr = process.env["OVIS_HERDR_BIN"] || "herdr";
    if (!Bun.which(herdr)) throw new Error("this needs herdr on PATH (or OVIS_HERDR_BIN)");
    const probe = spawnSync(herdr, ["--version"], { encoding: "utf8", env: process.env, timeout: 5_000 });
    const version = probe.status === 0 ? herdrCliVersion(probe.stdout ?? "") : undefined;
    report.toolchain.herdrVersion = version ? `herdr ${version}` : null;
    saveReport();
    if (!supportedHerdrVersion(version)) throw new Error(`This check needs herdr ${MIN_HERDR_VERSION} or newer. Found ${version ?? "no readable version"}. Update herdr or set OVIS_HERDR_BIN.`);
    return herdr;
  };

  // tests make commits in repositories of their own: an identity for a PC (or a runner) that has none
  const identity = spawnSync("git", ["config", "user.email"], { encoding: "utf8", env: process.env }).stdout?.trim()
    ? {}
    : { GIT_AUTHOR_NAME: "check", GIT_AUTHOR_EMAIL: "check@example.invalid", GIT_COMMITTER_NAME: "check", GIT_COMMITTER_EMAIL: "check@example.invalid" };
  const plain: Record<string, string | undefined> = { ...process.env, ...identity };
  delete plain["GITHUB_TOKEN"];

  let code = 0;
  try {
    // Only the first Fast checks shard runs the steps that are not in parts; each runs its part of the models and unit files.
    if (part && /^([2-9]|[1-9]\d+)\/\d+$/.test(part)) {
      for (const label of ["workflow syntax", "generated types are fresh", "typecheck", "lint", "build"]) {
        skip(label, `UNIT_SHARD ${part}: the first part runs it`);
      }
      const tla = run("tla verification", tlaCommand, plain);
      code = await run("unit tests", [bun, "run", "test:unit"], plain);
      const tlaCode = await tla;
      if (code === 0) code = tlaCode;
    } else if (todo.fast || todo.concurrent) {
      if (todo.fast && process.env["GITHUB_EVENT_NAME"] === "pull_request") {
        try { console.log((await import("./ratchets/net-lines.ts")).lineReport(process.env["RATCHET_BASE"], cwd)); }
        catch { console.warn("Net lines unavailable for this pull request."); }
      }
      code = await actionlint(run, plain, (reason) => skip("workflow syntax", reason), (message) => recordIssue("workflow syntax", message, "failure"));
      for (const [label, command] of [
        ["generated types are fresh", [bun, "run", "generate:types", "--check"]],
      ] as const) {
        if (code !== 0 || ending) break;
        code = await run(label, [...command], plain);
      }
      if (code === 0 && !ending) {
        // typecheck, lint, and tla verification do not write to dist/, so all three run concurrently
        // beside build and the unit tests; any error still fails the run once they end
        const typecheck = run("typecheck", [bun, "run", "typecheck"], { ...plain, OVIS_PC_ROW_RULE: "1" });
        const lint = run("lint", [bun, "run", "lint"], plain);
        const tla = run("tla verification", tlaCommand, plain);
        code = await build(plain);
        // the "next" part holds scripts/typecheck.test.ts, which outgrew a runner's memory beside these two
        // (scripts/ci-test-timings.ts); they end about when the build does
        if (shard === "next") await Promise.all([typecheck, lint]);
        if (todo.fast && code === 0 && !ending) code = await run("unit tests", [bun, "run", "test:unit"], plain);
        const [typecheckCode, lintCode, tlaCode] = await Promise.all([typecheck, lint, tla]);
        if (code === 0) code = typecheckCode !== 0 ? typecheckCode : lintCode !== 0 ? lintCode : tlaCode;
      }
    }
    if (todo.concurrent && code === 0 && !ending) {
      const herdr = checkHerdr();
      const isolation = isolate(process.env);
      isolated = isolation;
      const env: Record<string, string | undefined> = { ...isolation.env, ...identity };
      const shards = env["HERDR_TEST_SHARDS"]!;
      const shardCount = /^\d+$/.test(shards) ? Number(shards) : Number.NaN;
      report.toolchain.herdrTestShards = Number.isSafeInteger(shardCount) ? shardCount : null;
      saveReport();
      stops.push(() => stopSessions(isolation.sessions, (session) => spawnSync(herdr, ["--session", session, "server", "stop"], { env, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 10_000 }), groupSeams.probeSession));
      console.log(`\ncheck: herdr session ${env["HERDR_TEST_SESSION"]}, config and state in ${isolation.dir}`);
      console.log("check: running unit tests, integration and browser in parallel");

      const unitStep = getStep("unit tests", [bun, "run", "test:unit"]);
      unitStep.cwd = resolve(cwd);
      const unitStartedAtMs = Date.now();
      unitStep.startedAt = new Date(unitStartedAtMs).toISOString();
      saveReport();
      console.log(`\n=== unit tests: ${sanitizeCommand([bun, "run", "test:unit"]).join(" ")}`);
      const unitStdout = createWriteStream(unitStep.stdout, { flags: "w", mode: 0o600 });
      const unitStderr = createWriteStream(unitStep.stderr, { flags: "w", mode: 0o600 });
      let unitLogsFailed = false;
      unitStdout.on("error", (error) => { unitLogsFailed = true; console.error(`check: unit stdout log failed: ${error.message}`); });
      unitStderr.on("error", (error) => { unitLogsFailed = true; console.error(`check: unit stderr log failed: ${error.message}`); });
      const unit = spawn(bun, ["run", "test:unit"], { stdio: ["inherit", "pipe", "pipe"], env: plain, cwd, detached: true });
      if (unit.pid !== undefined) owned.add(unit.pid);
      unit.stdout?.on("data", (chunk: Buffer) => { process.stdout.write(chunk); unitStdout.write(chunk); });
      unit.stderr?.on("data", (chunk: Buffer) => { process.stderr.write(chunk); unitStderr.write(chunk); });
      concurrentUnitFinished = (async () => {
        const [exitCode, exitSignal] = await new Promise<[number | null, NodeJS.Signals | null]>((done) => {
          unit.once("error", (error) => { unitStderr.write(`${error.message}\n`); done([127, null]); });
          unit.once("close", (closeCode, closeSignal) => done([closeCode, closeSignal]));
        });
        try {
          if (unit.pid !== undefined && await endOwned(unit.pid)) unitStep.reason = "ended processes the unit tests left running";
        } catch (error) {
          teardownFailures.push(`could not end the unit tests' process group: ${(error as Error).message}`);
        }
        unitStdout.end();
        unitStderr.end();
        await Promise.all([finished(unitStdout).catch(() => undefined), finished(unitStderr).catch(() => undefined)]);
        const endedAtMs = Date.now();
        unitStep.endedAt = new Date(endedAtMs).toISOString();
        unitStep.durationMs = endedAtMs - unitStartedAtMs;
        unitStep.exitCode = ending ? null : exitCode;
        unitStep.signal = ending ? interruptedBy ?? exitSignal : exitSignal;
        unitStep.status = ending ? "interrupted" : exitCode === 0 && !unitLogsFailed ? "success" : "failure";
        if (ending) unitStep.reason = `interrupted by ${interruptedBy ?? exitSignal ?? "signal"}`;
        else if (exitSignal) unitStep.reason = `process terminated by ${exitSignal}`;
        else if (unitLogsFailed) unitStep.reason = "could not persist command output logs";
        if (unitStep.status === "failure") {
          report.errors.push(exitSignal ? `unit tests terminated by ${exitSignal}` : unitLogsFailed ? "unit tests output logs could not be persisted" : `unit tests exited with code ${exitCode}`);
        }
        saveReport();
        return unitStep.status === "success" ? 0 : exitCode || 1;
      })();

      const lanesCode = await run("lanes", [bun, "scripts/ci-lanes.ts", ...todo.lanes.map((lane) => `${lane}=${LANES[lane]}`)], withBuiltClient(env, cwd));
      const unitCode = await concurrentUnitFinished;
      code = unitCode !== 0 ? unitCode : lanesCode;
    }
    if (code === 0 && needsHerdr && !ending && !todo.concurrent) {
      const herdr = checkHerdr();
      const isolation = isolate(process.env);
      isolated = isolation;
      const env: Record<string, string | undefined> = { ...isolation.env, ...identity };
      const shards = env["HERDR_TEST_SHARDS"]!;
      const shardCount = /^\d+$/.test(shards) ? Number(shards) : Number.NaN;
      report.toolchain.herdrTestShards = Number.isSafeInteger(shardCount) ? shardCount : null;
      saveReport();
      // every session in the run's own config directory is the run's: the browser scripts leave theirs running
      stops.push(() => stopSessions(isolation.sessions, (session) => spawnSync(herdr, ["--session", session, "server", "stop"], { env, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 10_000 }), groupSeams.probeSession));
      console.log(`\ncheck: herdr session ${env["HERDR_TEST_SESSION"]}, config and state in ${isolation.dir}`);
      if (todo.command) {
        if (todo.build) code = await build(env);
        if (code === 0 && !ending) code = await run("run", todo.command, todo.build ? withBuiltClient(env, cwd) : env);
      }
      else {
        // the browser scripts serve dist/, and the fast steps have built it already
        if (!todo.fast) code = await build(env);
        if (code === 0) code = await run("lanes", [bun, "scripts/ci-lanes.ts", ...todo.lanes.map((lane) => `${lane}=${LANES[lane]}`)], withBuiltClient(env, cwd));
      }
    }
  } catch (error) {
    const message = (error as Error).message;
    console.error(`check: ${message}`);
    report.errors.push(message);
    code = 1;
  } finally {
    if (!ending) {
      for (const group of [...owned]) {
        try { await endOwned(group); }
        catch (error) { teardownFailures.push(`could not end step process group ${group}: ${(error as Error).message}`); }
      }
      await cleanup();
    }
  }
  if (ending) return;
  if (code === 0 && teardownFailures.length > 0) code = 1;
  finalize(code === 0 ? "success" : "failure", code);
  const artifactVerificationRequired = report.browserArtifact.buildAttempted && report.browserArtifact.buildThisRun;
  const finalCode = reportExitCode(code, reportPersistFailed, report.source.unchanged, report.browserArtifact.unchangedAfterBuild, artifactVerificationRequired);
  if (finalCode !== code || reportPersistFailed || report.source.unchanged === false || report.browserArtifact.unchangedAfterBuild === false) {
    code = finalCode;
    report.status = "failure";
    report.exitCode = code;
    if (report.source.unchanged === false && !report.errors.includes("source changed during the check; verification was invalidated")) {
      report.errors.push("source changed during the check; verification was invalidated");
    }
    if (report.browserArtifact.unchangedAfterBuild === false && !report.errors.includes("dist changed after the check build; browser artifact verification was invalidated")) {
      report.errors.push("dist changed after the check build; browser artifact verification was invalidated");
    }
    if (artifactVerificationRequired && report.browserArtifact.unchangedAfterBuild === null) {
      report.errors.push("built dist identity unavailable; cannot verify the built artifact");
    }
    if (reportPersistFailed) {
      if (report.source.unchanged !== false) {
        report.verification = verificationResult(report.source.unchanged, "failure", report.browserArtifact.unchangedAfterBuild, artifactVerificationRequired);
      }
      if (!report.errors.includes("report persistence failed during the check")) report.errors.push("report persistence failed during the check");
    }
    saveReport();
  }
  if (report.steps.length > 1) {
    console.log("");
    for (const step of report.steps) {
      const result = step.status === "success" ? "ok    " : step.status === "skipped" ? "SKIP  " : step.status === "not-run" ? "--    " : "FAILED";
      console.log(`${result} ${step.name}${step.durationMs === null ? "" : ` (${(step.durationMs / 1000).toFixed(1)}s)`}`);
    }
  }
  // why a failed run failed: a step's exit code or signal, which its FAILED line does not show, and
  // what no step line shows at all (a source or dist that changed mid-run, a report that could not
  // be saved, ...), which would otherwise end the run with every step ok (#1921); a run that passed
  // says nothing more
  const reasons = code === 0 ? [] : report.errors;
  for (const reason of reasons) console.error(`check: ${reason}`);
  if (reasons.length > 0) console.error(`check: report ${paths.reportPath}`);
  process.exit(code);
}

/**
 * Workflow syntax, with the release CI pins. It is fetched once into node_modules/.cache; a
 * platform the pin does not cover leaves the check to CI, and says so.
 */
async function actionlint(
  run: (label: string, command: string[], env: Record<string, string | undefined>, cwd?: string) => Promise<number>,
  env: Record<string, string | undefined>,
  skip: (reason: string) => void,
  fail: (message: string) => void,
): Promise<number> {
  if (!actionlintSupported) {
    skip("actionlint is pinned for Linux x64; CI checks workflow syntax on other platforms");
    return 0;
  }
  try {
    await cacheActionlint();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const dir = mkdtempSync(join(dirname(actionlintArchive), "run-"));
  try {
    try {
      const extracted = await new Bun.Archive(Bun.file(actionlintArchive)).extract(dir, { glob: "actionlint" });
      if (extracted === 0) throw new Error(`actionlint archive ${actionlintArchive} contained no actionlint binary`);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
      return 1;
    }
    return await run("workflow syntax", [join(dir, "actionlint"), "-shellcheck="], env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// last: main() uses every constant above
if (import.meta.main) await main();
