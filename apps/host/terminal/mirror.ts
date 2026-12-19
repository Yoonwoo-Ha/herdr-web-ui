/**
 * A terminal for a herdr that cannot `terminal attach` (Windows, herdrdev/herdr#4821).
 * Only such a pane is drawn from `pane.read`: an attached terminal's stream is the truth and is never rebuilt from reads.
 * There is no byte stream to forward, so the pane's visible screen is read a few times a
 * second (`pane.read`, ansi) and each changed screen goes out in the same `pty-data` frames a
 * real attach sends: the rows that changed, each drawn in its place, and the whole screen at
 * the start, after a resize, every few seconds and once the screen goes quiet. A working agent changes a spinner and a
 * timer on almost every read (measured with gjc on a 119x40 pane: 12 screens a second, 2.8
 * rows changed in each), so whole screens were 135 KB a second to every viewer, over SSH from
 * a remote PC and on to a phone; the changed rows are 9 KB a second (#261). Output that scrolls
 * changes every row, and then the whole screen is the shorter of the two and goes out instead. It stands where a PtySession stands, so
 * the attach lifecycle, the replay for late joiners and the output window are the same; it has no
 * `resize`, as its grid is the pane's own (below).
 *
 * What a repaint cannot give: herdr's read carries no cursor position (the cursor is
 * hidden), output between two reads is not seen, and the grid is the pane's own, never
 * the browser's. It is a stopgap that ends when herdr reports attach.
 */
import { HerdrError } from "../herdr/client.ts";
import type { Writer } from "./input-ledger.ts";

export const MIRROR_ACTIVE_MS = 80;
export const MIRROR_IDLE_MS = 400;
export const MIRROR_ECHO_MS = 15;
export const MIRROR_WHOLE_MS = 10_000;
export const MIRROR_QUIET_MS = 1000;
/** how often the pane's size is asked for: herdr announces no layout change this server listens to */
export const MIRROR_SIZE_MS = 2000;
/** Maximum concurrent mirror `pane.read` RPCs across all sessions so mirroring cannot starve HTTP/WebSocket handlers (#5616). */
export const MIRROR_MAX_CONCURRENT = 4;
/** Mirror RPC duration above which adaptive backoff kicks in to relieve runtime congestion. */
export const MIRROR_SLOW_MS = 200;
/** Upper bound on adaptive backoff between mirror polls under congestion or transient failures. */
export const MIRROR_MAX_BACKOFF_MS = 4_000;
const MIRROR_FAILURES = 10;

export interface MirrorSchedulerOptions {
  /** Maximum concurrent in-flight mirror reads across all sessions (clamped >= 1). */
  maxConcurrent?: number;
  /** Yield a macrotask turn before dispatching queued reads so HTTP and WebSocket I/O are never starved. */
  yieldBetweenDispatches?: boolean;
}

export type MirrorReadOutcome<T> = { cancelled: true } | { cancelled: false; value: T };

export interface MirrorReadHandle<T> {
  readonly promise: Promise<MirrorReadOutcome<T>>;
  /** Cancels the read whether queued or in-flight; an already running work callback settles silently. */
  cancel(): void;
  /** Cancels only if still queued (not yet started). Returns true when cancelled before running. */
  cancelQueued(): boolean;
  /** Promotes a still-queued (not yet started) entry to urgent priority. Returns true if still queued. */
  promote(): boolean;
}

interface SchedulerEntry {
  readonly key: string | undefined;
  urgent: boolean;
  started: boolean;
  cancelled: boolean;
  readonly run: () => Promise<unknown>;
  readonly resolve: (outcome: MirrorReadOutcome<unknown>) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * Shared bounded backpressure lane for mirror `pane.read` calls (#5616).
 *
 * Caps in-flight concurrency across all MirrorSessions, guarantees per-pane single-flight
 * (coalescing duplicate queued entries for the same pane key), prioritizes interactive pokes
 * and resumes, and yields a macrotask between queued dispatches so HTTP/WebSocket traffic
 * never starves behind a backlog of mirrored panes.
 */
export class MirrorReadScheduler {
  private readonly maxConcurrent: number;
  private readonly yieldBetweenDispatches: boolean;
  private running = 0;
  private readonly activeKeys = new Set<string>();
  private readonly urgentQueue: SchedulerEntry[] = [];
  private readonly normalQueue: SchedulerEntry[] = [];
  private drainTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: MirrorSchedulerOptions = {}) {
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? MIRROR_MAX_CONCURRENT));
    this.yieldBetweenDispatches = options.yieldBetweenDispatches ?? true;
  }

  get inFlight(): number { return this.running; }
  get queued(): number { return this.urgentQueue.length + this.normalQueue.length; }
  get capacity(): number { return this.maxConcurrent; }

  enqueue<T>(work: () => Promise<T>, options: { key?: string | undefined; urgent?: boolean | undefined } = {}): MirrorReadHandle<T> {
    const { promise, resolve, reject } = Promise.withResolvers<MirrorReadOutcome<T>>();
    const key = options.key;
    let urgent = options.urgent === true;

    if (key !== undefined) {
      // Coalesce any existing queued entry for the same pane key so a slow pane never stacks reads.
      const existing = this.removeQueuedByKey(key);
      if (existing) {
        urgent = urgent || existing.urgent;
        existing.cancelled = true;
        existing.resolve({ cancelled: true });
      }
    }

    const entry: SchedulerEntry = {
      key,
      urgent,
      started: false,
      cancelled: false,
      run: work,
      resolve: resolve as (outcome: MirrorReadOutcome<unknown>) => void,
      reject,
    };

    const canStartImmediately = this.running < this.maxConcurrent
      && (key === undefined || !this.activeKeys.has(key))
      && this.queued === 0
      && this.drainTimer === undefined;

    if (canStartImmediately) {
      this.start(entry);
    } else {
      (urgent ? this.urgentQueue : this.normalQueue).push(entry);
      if (this.running < this.maxConcurrent) this.scheduleDrain();
    }

    const cancelQueued = (): boolean => {
      if (entry.started || entry.cancelled) return false;
      entry.cancelled = true;
      this.removeFromQueues(entry);
      entry.resolve({ cancelled: true });
      return true;
    };

    const promote = (): boolean => {
      if (entry.started || entry.cancelled) return false;
      if (!entry.urgent) {
        const index = this.normalQueue.indexOf(entry);
        if (index !== -1) {
          this.normalQueue.splice(index, 1);
          entry.urgent = true;
          this.urgentQueue.push(entry);
        }
      }
      return true;
    };

    return {
      promise,
      cancelQueued,
      promote,
      cancel: () => {
        if (cancelQueued()) return;
        entry.cancelled = true;
      },
    };
  }

  private removeQueuedByKey(key: string): SchedulerEntry | undefined {
    for (const queue of [this.urgentQueue, this.normalQueue]) {
      const index = queue.findIndex((candidate) => candidate.key === key);
      if (index !== -1) return queue.splice(index, 1)[0];
    }
    return undefined;
  }

  private removeFromQueues(entry: SchedulerEntry): void {
    const queue = entry.urgent ? this.urgentQueue : this.normalQueue;
    const index = queue.indexOf(entry);
    if (index !== -1) queue.splice(index, 1);
    if (this.queued === 0 && this.drainTimer !== undefined) {
      clearTimeout(this.drainTimer);
      this.drainTimer = undefined;
    }
  }

  private nextEligible(): SchedulerEntry | undefined {
    for (const queue of [this.urgentQueue, this.normalQueue]) {
      const index = queue.findIndex((candidate) => !candidate.cancelled && (candidate.key === undefined || !this.activeKeys.has(candidate.key)));
      if (index !== -1) return queue.splice(index, 1)[0];
    }
    return undefined;
  }

  private scheduleDrain(): void {
    if (this.queued === 0 || this.running >= this.maxConcurrent) return;
    if (!this.yieldBetweenDispatches) {
      this.drain();
      return;
    }
    if (this.drainTimer !== undefined) return;
    this.drainTimer = setTimeout(() => {
      this.drainTimer = undefined;
      this.drain();
    }, 0);
    this.drainTimer.unref?.();
  }

  private drain(): void {
    while (this.running < this.maxConcurrent) {
      const next = this.nextEligible();
      if (!next) break;
      this.start(next);
    }
  }

  private finish(entry: SchedulerEntry): void {
    this.running--;
    if (entry.key !== undefined) this.activeKeys.delete(entry.key);
    if (this.queued > 0) this.scheduleDrain();
  }

  private start(entry: SchedulerEntry): void {
    entry.started = true;
    this.running++;
    if (entry.key !== undefined) this.activeKeys.add(entry.key);
    Promise.resolve()
      .then(() => entry.run())
      .then(
        (value) => {
          this.finish(entry);
          entry.resolve(entry.cancelled ? { cancelled: true } : { cancelled: false, value });
        },
        (error: unknown) => {
          this.finish(entry);
          if (entry.cancelled) entry.resolve({ cancelled: true });
          else entry.reject(error);
        },
      );
  }
}

export const defaultMirrorScheduler = new MirrorReadScheduler();

export interface MirrorOptions {
  /** Optional pane identifier used for per-pane single-flight scheduling. */
  paneId?: string;
  /** Shared concurrency/backpressure scheduler; defaults to `defaultMirrorScheduler`. */
  scheduler?: MirrorReadScheduler;
  /** Start paused until `resume()` is called (avoids polling before any viewer attaches). */
  startPaused?: boolean;
  /** Live check for whether any viewer currently needs mirrored screen frames. */
  hasViewers?: () => boolean;
  read: () => Promise<string>;
  /** A passive reader sharing a live control stream must not end the attachment on a missed read. */
  retryRead?: () => boolean;
  /** types a viewer's bytes into the pane, recorded for `writer` (input-ledger.ts) */
  write: (data: string, writer: Writer) => Promise<unknown>;
  /** the input ledger's number for the pane, taken right before each read: a frame of that screen goes on with it */
  mark: () => number;
  onData: (data: string, read: number) => void;
  onExit: (code: number | null) => void;
  cols: number;
  rows: number;
  size?: () => Promise<{ cols: number; rows: number } | null>;
  onResize?: (cols: number, rows: number) => void;
  activeMs?: number;
  idleMs?: number;
  sizeMs?: number;
  echoMs?: number;
  wholeMs?: number;
  quietMs?: number;
  slowMs?: number;
  maxBackoffMs?: number;
}

/**
 * One screen as bytes for xterm: home, clear, the rows; the last row has no newline, which
 * would scroll. Line wrap is off while they are drawn, so a row of the read is a row of the
 * screen whatever xterm makes of its width: a row it counts wider than the grid loses its end
 * instead of pushing every row below it down, and the rows drawn one by one later
 * (mirrorRows) land where these did. A read can hold more rows than the grid (seen on a
 * headless herdr after a split: the layout said 20 rows, the read gave 40); the last
 * `gridRows` are the screen.
 */
export function mirrorFrame(screen: string, gridRows = Number.POSITIVE_INFINITY): string {
  return `\x1b[?25l\x1b[0m\x1b[H\x1b[2J\x1b[?7l${rowsOf(screen).slice(-gridRows).join("\r\n")}\x1b[0m\x1b[?7h`;
}

const rowsOf = (screen: string): string[] => screen.replace(/(?:\r?\n)+$/, "").split(/\r?\n/);
/**
 * The rows of `after` that differ from `before`, each cleared and drawn in its place, as a
 * whole frame would have drawn them. herdr's read starts every row from plain text (a row's
 * colours end with it), so a row stands alone.
 *
 * The last row is drawn again each time, last: the (hidden) cursor then ends where a whole
 * frame leaves it. The client pans a grid larger than its screen to the cursor, and one left
 * on a spinner's row at the top took a phone away from the prompt at the bottom.
 */
export function mirrorRows(before: string, after: string, gridRows: number): string {
  const was = rowsOf(before).slice(-gridRows);
  const now = rowsOf(after).slice(-gridRows);
  const last = now.length - 1;
  let frame = "\x1b[?25l\x1b[?7l";
  for (let row = 0; row < Math.max(was.length, now.length); row++) {
    if (row === last || was[row] === now[row]) continue;
    frame += `\x1b[${row + 1};1H\x1b[0m\x1b[2K${now[row] ?? ""}`;
  }
  return `${frame}\x1b[${last + 1};1H\x1b[0m\x1b[2K${now[last]}\x1b[0m\x1b[?7h`;
}

type MirrorReadStep =
  | { skipped: true; unwatched?: true }
  | { skipped: false; read: string; mark: number; rpcMs: number };

export class MirrorSession {
  readonly exited: Promise<void>;
  private readonly scheduler: MirrorReadScheduler;
  private finish!: () => void;
  private closed = false;
  private paused = false;
  private screen: string | null = null;
  private sent: string | null = null;
  /** the ledger's number before the read of `screen`, and of `sent` */
  private screenRead = 0;
  private sentRead = 0;
  private failures = 0;
  private delay: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pendingRead: MirrorReadHandle<MirrorReadStep> | null = null;
  private cols: number;
  private rows: number;
  private sizedAt = Date.now();
  private wholeAt = 0;
  private reading = false;
  private poked = false;
  private echoing = false;
  private urgentNext = false;
  private patched = false;
  private changedAt = 0;
  private suspended = false;
  private announceSize = false;
  private generation = 0;

  constructor(private readonly options: MirrorOptions) {
    this.exited = new Promise((resolve) => { this.finish = resolve; });
    this.scheduler = options.scheduler ?? defaultMirrorScheduler;
    this.delay = options.activeMs ?? MIRROR_ACTIVE_MS;
    this.cols = options.cols;
    this.rows = options.rows;
    this.paused = options.startPaused === true || (options.hasViewers !== undefined && !options.hasViewers());
    if (!this.paused) void this.tick();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private scheduleTick(delayMs: number): void {
    this.clearTimer();
    if (this.closed || this.suspended || this.paused) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick();
    }, delayMs);
  }

  /**
   * One pass: read, send what changed, work out the next delay. Every step after the read
   * is in the guard too — a throw from `flush()` (a screen that does not parse) or from the
   * reschedule must not stop the loop with no pty-exit, which on Windows is the only
   * terminal the pane has.
   */
  private async tick(): Promise<void> {
    try {
      await this.readOnce();
    } catch (error) {
      if (this.closed || this.suspended) return;
      console.error(`pane mirror stopped: ${error instanceof Error ? error.message : String(error)}`);
      this.closed = true;
      this.clearTimer();
      this.pendingRead?.cancel();
      this.pendingRead = null;
      this.finish();
      this.options.onExit(null);
    }
  }

  private async readOnce(): Promise<void> {
    this.echoing = false;
    if (this.closed || this.suspended || this.paused || this.reading) return;
    if (this.options.hasViewers && !this.options.hasViewers()) {
      this.paused = true;
      this.clearTimer();
      return;
    }
    const generation = this.generation;
    const active = this.options.activeMs ?? MIRROR_ACTIVE_MS;
    const idle = this.options.idleMs ?? MIRROR_IDLE_MS;
    const slowMs = this.options.slowMs ?? MIRROR_SLOW_MS;
    const maxBackoffMs = this.options.maxBackoffMs ?? MIRROR_MAX_BACKOFF_MS;
    const urgent = this.urgentNext;
    this.urgentNext = false;
    this.reading = true;

    const handle = this.scheduler.enqueue<MirrorReadStep>(async () => {
      if (this.closed || this.suspended || this.paused || generation !== this.generation) {
        return { skipped: true };
      }
      if (this.options.hasViewers && !this.options.hasViewers()) {
        return { skipped: true, unwatched: true };
      }
      const started = Date.now();
      if (this.options.size && Date.now() - this.sizedAt >= (this.options.sizeMs ?? MIRROR_SIZE_MS)) {
        this.sizedAt = Date.now();
        const size = await this.options.size().catch(() => null);
        if (this.closed || generation !== this.generation) return { skipped: true };
        if (size && (this.announceSize || size.cols !== this.cols || size.rows !== this.rows)) {
          this.announceSize = false;
          this.cols = size.cols;
          this.rows = size.rows;
          try { this.options.onResize?.(size.cols, size.rows); } catch (error) { console.error(`pane mirror resize: ${error instanceof Error ? error.message : String(error)}`); }
          this.sent = null;
          this.screen = null;
        }
      }
      if (this.closed || this.suspended || this.paused || generation !== this.generation) {
        return { skipped: true };
      }
      if (this.options.hasViewers && !this.options.hasViewers()) {
        return { skipped: true, unwatched: true };
      }
      const mark = this.options.mark();
      const read = await this.options.read();
      return { skipped: false, read, mark, rpcMs: Math.max(0, Date.now() - started) };
    }, { key: this.options.paneId, urgent });
    this.pendingRead = handle;

    let rpcMs = 0;
    try {
      const outcome = await handle.promise;
      if (this.pendingRead === handle) this.pendingRead = null;
      if (this.closed || generation !== this.generation) return;
      if (outcome.cancelled) {
        this.reading = false;
        return;
      }
      if (outcome.value.skipped) {
        this.reading = false;
        if (outcome.value.unwatched && this.options.hasViewers && !this.options.hasViewers()) {
          this.paused = true;
          this.clearTimer();
          return;
        }
        if (!this.closed && !this.suspended && !this.paused && (!this.options.hasViewers || this.options.hasViewers())) {
          this.poked = false;
          this.urgentNext = true;
          this.delay = active;
          this.scheduleTick(0);
        }
        return;
      }
      this.screen = outcome.value.read;
      this.screenRead = outcome.value.mark;
      this.failures = 0;
      rpcMs = outcome.value.rpcMs;
    } catch (error) {
      if (this.pendingRead === handle) this.pendingRead = null;
      if (this.closed || generation !== this.generation) return;
      this.reading = false;
      const gone = error instanceof HerdrError && error.code !== "connect_failed" && error.code !== "timeout";
      const failures = ++this.failures;
      if (!this.options.retryRead?.() && (gone || failures >= MIRROR_FAILURES)) {
        this.closed = true;
        this.clearTimer();
        this.finish();
        this.options.onExit(null);
        return;
      }
      if (this.suspended || this.paused) return;
      const backoff = Math.min(maxBackoffMs, Math.max(idle, idle * 2 ** Math.min(failures - 1, 4)));
      this.scheduleTick(backoff);
      return;
    }
    this.reading = false;
    if (this.closed || this.suspended || this.paused) return;
    const changed = this.flush();
    if (this.closed || this.suspended || this.paused) return;
    const baseDelay = changed ? active : Math.min(idle, Math.ceil(this.delay * 1.5));
    const slowFloor = rpcMs >= slowMs ? Math.min(maxBackoffMs, Math.ceil(rpcMs * 1.5)) : 0;
    const queueFloor = this.scheduler.queued > 0 ? Math.min(maxBackoffMs, active * Math.min(8, this.scheduler.queued)) : 0;
    this.delay = Math.max(baseDelay, slowFloor, queueFloor);
    if (changed) this.changedAt = Date.now();
    else if (this.screen === this.sent && Date.now() - this.changedAt >= (this.options.quietMs ?? MIRROR_QUIET_MS)) this.settle();
    if (this.closed || this.suspended || this.paused) return;
    if (this.poked) {
      this.poked = false;
      this.delay = active;
      this.echoing = true;
      this.urgentNext = true;
      const echo = this.options.echoMs ?? MIRROR_ECHO_MS;
      this.scheduleTick(slowFloor > 0 ? Math.min(maxBackoffMs, Math.max(echo, Math.ceil(rpcMs * 0.5))) : echo);
      return;
    }
    this.scheduleTick(this.delay);
  }

  private flush(): boolean {
    if (this.paused || this.screen === null || this.screen === this.sent) return false;
    const all = mirrorFrame(this.screen, this.rows);
    const due = this.sent === null || Date.now() - this.wholeAt >= (this.options.wholeMs ?? MIRROR_WHOLE_MS);
    const rows = due ? null : mirrorRows(this.sent!, this.screen, this.rows);
    const whole = rows === null || Buffer.byteLength(rows) >= Buffer.byteLength(all);
    const frame = whole ? all : rows;
    if (whole) this.wholeAt = Date.now();
    this.patched = !whole;
    this.sent = this.screen;
    this.sentRead = this.screenRead;
    this.options.onData(frame, this.sentRead);
    return true;
  }

  /**
   * A client writes
   * into its own terminal too (an error it was sent), and rows drawn after that sit on a
   * shifted screen: whatever it holds is whole again when the changes stop, not only at the
   * next ten-second mark of a screen that keeps changing.
   */
  private settle(): void {
    if (!this.patched || this.paused || this.sent === null) return;
    this.patched = false;
    this.wholeAt = Date.now();
    this.options.onData(mirrorFrame(this.sent, this.rows), this.sentRead);
  }

  poke(): void {
    if (this.closed || this.suspended || this.paused) return;
    this.urgentNext = true;
    if (this.reading) {
      if (!this.pendingRead?.promote()) this.poked = true;
      return;
    }
    if (this.echoing) return;
    this.echoing = true;
    this.delay = this.options.activeMs ?? MIRROR_ACTIVE_MS;
    this.scheduleTick(this.options.echoMs ?? MIRROR_ECHO_MS);
  }

  /** While a native controller owns the screen, neither read the pane nor resume an old read into its successor. */
  suspendScreen(suspended: boolean): void {
    if (this.closed || this.suspended === suspended) return;
    this.suspended = suspended;
    this.generation++;
    this.clearTimer();
    this.pendingRead?.cancel();
    this.pendingRead = null;
    this.reading = this.poked = this.echoing = this.patched = false;
    this.sent = this.screen = null;
    if (!suspended) {
      this.announceSize = true;
      this.sizedAt = 0;
      if (!this.paused) {
        this.urgentNext = true;
        void this.tick();
      }
    }
  }

  /** The screen last sent, whole, for a client joining now: a stream tail could cut a large one in two. */
  get current(): string | null {
    return this.sent === null ? null : mirrorFrame(this.sent, this.rows);
  }

  write(data: string, writer: Writer): void {
    if (this.closed) return;
    void this.options.write(data, writer).then(() => this.poke(), () => undefined);
  }

  pause(): void {
    if (this.paused || this.closed) return;
    this.paused = true;
    this.clearTimer();
    this.echoing = false;
    if (this.pendingRead?.cancelQueued()) {
      this.pendingRead = null;
      this.reading = false;
      this.generation++;
    }
  }

  resume(): void {
    if (!this.paused || this.closed) return;
    if (this.options.hasViewers && !this.options.hasViewers()) return;
    this.paused = false;
    const sent = this.flush();
    if (this.closed || this.suspended || this.paused) return;
    if (!this.reading && this.timer === undefined) {
      this.delay = this.options.activeMs ?? MIRROR_ACTIVE_MS;
      this.urgentNext = true;
      void this.tick();
    } else if (this.reading && !sent) {
      this.poked = true;
    }
  }

  kill(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    this.pendingRead?.cancel();
    this.pendingRead = null;
    this.finish();
  }
}
