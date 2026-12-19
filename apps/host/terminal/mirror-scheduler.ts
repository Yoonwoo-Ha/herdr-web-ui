/**
 * Shared bounded backpressure lane for mirror `pane.read` calls (#5616).
 * Kept free of Node/Bun runtime imports so formal TLA-ts models can verify the real scheduler directly.
 */

/** Maximum concurrent mirror `pane.read` RPCs across all sessions so mirroring cannot starve HTTP/WebSocket handlers (#5616). */
export const MIRROR_MAX_CONCURRENT = 4;

export interface MirrorSchedulerOptions {
  /** Maximum concurrent in-flight mirror reads across all sessions (clamped >= 1). */
  maxConcurrent?: number;
  /** Yield a macrotask turn before dispatching queued reads so HTTP and WebSocket I/O are never starved. */
  yieldBetweenDispatches?: boolean;
  /** Optional deferred-drain scheduler hook (defaults to `setTimeout(..., 0)`). */
  schedule?: (run: () => void) => () => void;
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

const defaultSchedule = (run: () => void): (() => void) => {
  const timer = setTimeout(run, 0);
  timer.unref?.();
  return () => clearTimeout(timer);
};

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
  private readonly scheduleFn: (run: () => void) => () => void;
  private running = 0;
  private readonly activeKeys = new Set<string>();
  private readonly urgentQueue: SchedulerEntry[] = [];
  private readonly normalQueue: SchedulerEntry[] = [];
  private cancelDrain: (() => void) | undefined;

  constructor(options: MirrorSchedulerOptions = {}) {
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? MIRROR_MAX_CONCURRENT));
    this.yieldBetweenDispatches = options.yieldBetweenDispatches ?? true;
    this.scheduleFn = options.schedule ?? defaultSchedule;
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
      && this.cancelDrain === undefined;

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
    if (this.queued === 0 && this.cancelDrain !== undefined) {
      this.cancelDrain();
      this.cancelDrain = undefined;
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
    if (this.cancelDrain !== undefined) return;
    this.cancelDrain = this.scheduleFn(() => {
      this.cancelDrain = undefined;
      this.drain();
    });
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
