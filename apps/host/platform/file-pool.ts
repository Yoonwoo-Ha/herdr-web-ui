import { closeSync } from "node:fs";

import { threadEntry } from "./entries.ts";
import { closeWindowsHandle } from "./held-open.ts";

/** The names shared with the worker; request and result shapes belong to the producers. */
export type FileOpName =
  | "info" | "named" | "within" | "describe" | "walk" | "documents" | "agy-catalog" | "grok-history" | "record-tail"
  | "agy-pending" | "hermes-pending" | "claude-tasks" | "commands" | "render" | "films" | "open" | "text-read"
  | "stat-verified" | "open-verified" | "read-win-handle" | "windows-file-users" | "windows-locked-files";

export type FileOperation<Name extends FileOpName, Fields extends object, Result> = {
  readonly request: { readonly op: Name } & Readonly<Fields>;
  readonly result: Result;
};

/**
 * Each operation by its name, as its producer declares it: the producer registers it beside its declaration with
 * `declare module "<path>/platform/file-pool.ts" { interface FileOperations { "<name>": <Operation> } }`. A caller names
 * the operation in its task, and `fileTask` takes the request and result from here, never from the caller.
 */
export interface FileOperations {}
type RequestOf<Name extends keyof FileOperations> = FileOperations[Name] extends { readonly request: infer Request } ? Request : never;
type ResultOf<Name extends keyof FileOperations> = FileOperations[Name] extends { readonly result: infer Result } ? Result : never;

type PoolTask = { readonly op: FileOpName; readonly opened?: Int32Array<SharedArrayBuffer>; readonly openedWin?: BigInt64Array<SharedArrayBuffer> };

/**
 * The threads the file routes read the filesystem on (#790): a file's type and size, a folder's
 * names, a page rendered with its own files put into it, a file opened to stream. Each of those
 * calls is synchronous and may wait on the disk for as long as the disk takes (a network share
 * that stalls, a page of tens of megabytes), so each runs on one of a few worker threads
 * (`file-worker.ts`), never on the thread that answers every other request and terminal.
 *
 * At most `workers` threads, each with one task at a time, and at most `waiting` tasks waiting
 * for one; past that a task is refused at once (`FileBusyError`, which the routes answer with 503).
 * A task not answered within its deadline (waiting included) is refused the same way, but the
 * thread it ran on stays taken until the call it is in returns: a thread cannot be stopped inside
 * a system call, and only a thread that answered is known to be free. What that late answer
 * opened is closed, never handed out.
 */

export const FILE_TASK_DEADLINE_MS = 3_000;
/**
 * A task of many calls rather than one: a page rendered with its own files (work for the processor
 * too), a folder walked for a name (up to its 5,000 entries, each a call to a disk that may be
 * slow), a Claude task list scanned from its agent session's history, or an Agy catalog copied (up
 * to 256 MiB). It may take longer.
 */
export const FILE_LONG_TASK_DEADLINE_MS = 15_000;
/**
 * An agent's commands scanned (`commands`, #2254): every skill and command folder it reads, which on
 * a slow mount took 10-27 s, and may take minutes on a slower one. Each request waits for it only
 * `COMMANDS_WAIT_MS` (`commands.ts`), and a request asking again waits for the same scan, so it is
 * given this long, waiting for a thread included, before nobody may still be waiting for it.
 */
export const FILE_SCAN_DEADLINE_MS = 5 * 60_000;

export class FileBusyError extends Error {
  readonly code = "file_busy";
}

interface PoolOptions {
  workers: number;
  waiting: number;
  deadlineMs: number;
  longDeadlineMs: number;
  scanDeadlineMs: number;
  scans: number;
  taskScans: number;
  worker: URL;
  /** Tests may supply the worker handler directly, with its more specific request type. */
  inline: { run(task: PoolTask): unknown }["run"] | null;
}

const DEFAULTS: PoolOptions = {
  workers: 4,
  waiting: 64,
  deadlineMs: FILE_TASK_DEADLINE_MS,
  longDeadlineMs: FILE_LONG_TASK_DEADLINE_MS,
  scanDeadlineMs: FILE_SCAN_DEADLINE_MS,
  scans: 2,
  taskScans: 1,
  worker: threadEntry("file-worker.ts"),
  inline: null,
};
let options = DEFAULTS;

interface Pending { task: PoolTask; done: (result: unknown) => void; fail: (error: Error) => void; timer: ReturnType<typeof setTimeout>; settled: boolean; unlisten?: () => void; onRun?: () => void }
/** Bun's Worker, which the DOM's type does not describe: `unref` lets the process end with the thread idle. */
type BunWorker = Worker & { ref(): void; unref(): void };
interface Thread { worker: BunWorker; pending: Pending | null; orphaned: PoolTask | null; closed: Promise<void> }

const threads = new Set<Thread>();
const idle: Thread[] = [];
const queue: Pending[] = [];

export function setFilePoolOptions(next: Partial<PoolOptions> = {}): void {
  options = { ...DEFAULTS, ...next };
  endThreads("the file threads were replaced");
}

/**
 * Every thread ended, a busy one too, and every task under way or waiting failed now. A thread
 * inside a system call (a read on a stalled disk) ends only once that call returns: what it opened
 * is closed when it has ended (its `close`), never under a read still in flight.
 */
function endThreads(reason: string): void {
  idle.length = 0;
  for (const thread of [...threads]) {
    threads.delete(thread);
    orphan(thread, new Error(reason));
    ending.add(thread.closed);
    void thread.closed.then(() => ending.delete(thread.closed));
    void thread.worker.terminate();
  }
  for (const pending of queue.splice(0)) settle(pending, new Error(reason));
}

const ending = new Set<Promise<void>>();

export async function fileThreadsClosed(): Promise<void> {
  await Promise.all([...ending]);
}

function orphan(thread: Thread, error: Error): void {
  if (thread.pending === null) return;
  settle(thread.pending, error);
  thread.orphaned = thread.pending.task;
  thread.pending = null;
}

let holders = 0;

export function holdFilePool(): () => void {
  holders += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
    if (holders === 0) endThreads("the server stopped");
  };
}

export function filePoolSize(): { threads: number; idle: number; waiting: number } {
  return { threads: threads.size, idle: idle.length, waiting: queue.length };
}

/**
 * `task` run on a file thread; rejects with `FileBusyError` when none is free in time, or at once
 * when `signal` aborts (the request went away). Either way a task already on a thread keeps it
 * until its call returns, and what that late answer opened is closed then, never under it.
 * `onRun`: called once the task is handed to a thread (it no longer waits for one).
 */
export function fileTask<Name extends keyof FileOperations>(
  task: { readonly op: Name } & RequestOf<Name>, signal?: AbortSignal, onRun?: () => void,
): Promise<ResultOf<Name>> {
  // A thread answers only the task it took. The worker checks that each handler returns its operation's result.
  return runTask(task, signal, onRun) as Promise<ResultOf<Name>>;
}

function runTask(task: PoolTask, signal?: AbortSignal, onRun?: () => void): Promise<unknown> {
  const inline = options.inline;
  if (inline !== null) return Promise.resolve().then(() => inline(task));
  if (signal?.aborted) return Promise.reject(new FileBusyError("the request was cancelled"));
  // the thread names the descriptor it opens here at once, so one never answered (a thread that
  // failed or was ended mid-task) can still be closed (`abandon`)
  if (task.op === "open" || task.op === "open-verified") task = { ...task, opened: openedCell(), openedWin: openedWinCell() };
  else if (task.op === "describe") task = { ...task, opened: openedCell() };
  return new Promise((done, fail) => {
    const isLongOpen = task.op === "open-verified" && "render" in task && (task as { render?: boolean }).render === true;
    const deadline = task.op === "commands" ? options.scanDeadlineMs : isLongOpen || task.op === "render" || task.op === "walk" || task.op === "documents" || task.op === "claude-tasks" || task.op === "agy-catalog" || task.op === "grok-history" || task.op === "agy-pending" || task.op === "hermes-pending" || task.op === "text-read" || task.op === "windows-file-users" || task.op === "windows-locked-files" ? options.longDeadlineMs : options.deadlineMs;
    const pending: Pending = { task, done, fail, settled: false, timer: setTimeout(() => expire(pending, "the file system did not answer in time"), deadline), ...(onRun ? { onRun } : {}) };
    if (signal !== undefined) {
      const cancel = () => expire(pending, "the request was cancelled");
      signal.addEventListener("abort", cancel, { once: true });
      pending.unlisten = () => signal.removeEventListener("abort", cancel);
    }
    const thread = mayRun(task) ? idle.pop() ?? (threads.size < options.workers ? start() : null) : null;
    if (thread !== null) run(thread, pending);
    else if (queue.length < options.waiting) queue.push(pending);
    else settle(pending, new FileBusyError("every file thread is busy"));
  });
}

const BACKGROUND_OPS: ReadonlySet<FileOpName> = new Set(["commands", "claude-tasks", "documents", "windows-file-users", "windows-locked-files"]);
/** Looks for a lock's holder at once: a Restart Manager query takes up to seconds on a busy PC, and one for every pane would hold every thread. */
const LOCK_THREADS = 2;

function mayRun(task: PoolTask): boolean {
  if (!BACKGROUND_OPS.has(task.op)) return true;
  let background = 0;
  let documents = 0;
  let locks = 0;
  let scanning = 0;
  let taskScanning = 0;
  for (const thread of threads) {
    const op = thread.pending?.task.op;
    if (op === undefined || !BACKGROUND_OPS.has(op)) continue;
    background += 1;
    if (op === "documents") documents += 1;
    else if (op === "windows-file-users" || op === "windows-locked-files") locks += 1;
    else if (op === "commands" || op === "claude-tasks") {
      scanning += 1;
      if (op === "claude-tasks") taskScanning += 1;
    }
  }
  // Reserve at least one thread for interactive file routes (`info`, `open`, `named`, etc.) whenever the pool
  // has multiple threads, so simultaneous background scans, listings and transcript reads cannot starve them.
  if (options.workers >= 2 && background >= options.workers - 1) return false;
  if (task.op === "documents") return documents === 0;
  if (task.op === "windows-file-users" || task.op === "windows-locked-files") return locks < LOCK_THREADS;
  return scanning < options.scans && (task.op !== "claude-tasks" || taskScanning < options.taskScans);
}

function nextWaiting(): Pending | undefined {
  const at = queue.findIndex((pending) => mayRun(pending.task));
  return at < 0 ? undefined : queue.splice(at, 1)[0];
}

function settle(pending: Pending, outcome: unknown): void {
  if (pending.settled) return;
  pending.settled = true;
  clearTimeout(pending.timer);
  pending.unlisten?.();
  if (outcome instanceof Error) pending.fail(outcome);
  else pending.done(outcome);
}

function expire(pending: Pending, reason: string): void {
  const at = queue.indexOf(pending);
  if (at >= 0) queue.splice(at, 1);
  settle(pending, new FileBusyError(reason));
}

function start(): Thread {
  const worker = new Worker(options.worker) as BunWorker;
  worker.unref();
  let gone = () => {};
  const thread: Thread = { worker, pending: null, orphaned: null, closed: new Promise<void>((done) => { gone = done; }) };
  threads.add(thread);
  worker.addEventListener("message", (event: MessageEvent<{ result?: unknown; error?: string }>) => {
    const pending = thread.pending;
    thread.pending = null;
    if (pending !== null) {
      if (pending.settled) discard(pending.task, event.data.result);
      else settle(pending, event.data.error !== undefined ? new Error(event.data.error) : event.data.result ?? null);
    }
    next(thread);
  });
  const end = (error: Error) => {
    if (!threads.delete(thread)) return;
    const at = idle.indexOf(thread);
    if (at >= 0) idle.splice(at, 1);
    orphan(thread, error);
    const waiting = nextWaiting();
    if (waiting !== undefined) run(start(), waiting);
  };
  worker.addEventListener("error", (event) => { end(new Error(`a file thread failed: ${event.message}`)); void worker.terminate(); });
  // gone: no call of its can still use what it opened (Bun reports it only after a blocked system call returns)
  worker.addEventListener("close", () => {
    end(new Error("a file thread ended"));
    if (thread.orphaned !== null) abandon(thread.orphaned);
    thread.orphaned = null;
    gone();
  });
  return thread;
}

function run(thread: Thread, pending: Pending): void {
  thread.pending = pending;
  thread.worker.ref();
  thread.worker.postMessage(pending.task);
  pending.onRun?.();
}

function next(thread: Thread): void {
  if (!threads.has(thread)) return;
  const waiting = nextWaiting();
  if (waiting !== undefined) {
    run(thread, waiting);
    return;
  }
  thread.worker.unref();
  idle.push(thread);
}

function closeOpenedResult(value: unknown): void {
  if (value == null || typeof value !== "object") return;
  if ("fd" in value && typeof value.fd === "number") {
    try { closeSync(value.fd); } catch { }
  }
  if ("winHandle" in value && typeof value.winHandle === "bigint") {
    try { closeWindowsHandle(value.winHandle); } catch { }
  }
}

function discard(task: PoolTask, result: unknown): void {
  if (task.op === "open") {
    closeOpenedResult(result);
    return;
  }
  if (task.op === "open-verified" && result != null && typeof result === "object" && "ok" in result) {
    closeOpenedResult((result as { ok?: unknown }).ok);
  }
}

function openedCell(): Int32Array<SharedArrayBuffer> {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  cell[0] = -1;
  return cell;
}

function openedWinCell(): BigInt64Array<SharedArrayBuffer> {
  const cell = new BigInt64Array(new SharedArrayBuffer(8));
  cell[0] = 0n;
  return cell;
}

function abandon(task: PoolTask): void {
  if (task.op !== "open" && task.op !== "open-verified" && task.op !== "describe") return;
  if (task.opened !== undefined) {
    const fd = Atomics.exchange(task.opened, 0, -1);
    if (fd >= 0) {
      try { closeSync(fd); } catch { }
    }
  }
  if ((task.op === "open" || task.op === "open-verified") && task.openedWin !== undefined) {
    const handle = Atomics.exchange(task.openedWin, 0, 0n);
    if (handle !== 0n) {
      try { closeWindowsHandle(handle); } catch { }
    }
  }
}
