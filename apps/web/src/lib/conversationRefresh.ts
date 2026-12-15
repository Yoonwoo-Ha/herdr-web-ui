const BACKSTOP_MS = 10_000;

/** Pushes start newest-page reads at least 1s apart while idle so a bridge's transcript reads
 * stay bounded when an agent is not actively streaming. */
export const INVALIDATION_MS = 1000;

/** When live deltas are absent, file-backed progress can still arrive quickly on push. */
export const LIVE_INVALIDATION_MS = 250;

const POLL_MS = 2000;

export class ConversationRefresh {
  private read: ((signal: AbortSignal) => Promise<void>) | null = null;
  private scope: AbortController | null = null;
  private pending = false;
  private invalidated = false;
  private running = false;
  private current: AbortController | null = null;
  private timer: number | undefined;
  private newestAt = -Infinity;
  private deltaAt = -Infinity;
  private pushes = false;
  private waiting = false;
  private live = false;
  /** the next read's delay the newest read asked for (soon), once */
  private soonMs: number | null = null;
  /** when the read that asked it ended, and the delay: kept until the next read, so a reschedule keeps it */
  private soonDue: { from: number; ms: number } | null = null;
  private readonly pages: (() => Promise<void>)[] = [];
  private readonly waiters: (() => void)[] = [];

  setRead(read: (signal: AbortSignal) => Promise<void>): void {
    this.scope?.abort();
    this.scope = new AbortController();
    this.clearTimer();
    this.pending = false;
    this.invalidated = false;
    this.newestAt = -Infinity;
    this.deltaAt = -Infinity;
    this.soonMs = null;
    this.soonDue = null;
    this.read = read;
    for (const done of this.waiters.splice(0)) done();
  }

  setPushes(available: boolean): void {
    if (this.pushes === available) return;
    this.pushes = available;
    if (this.read !== null && !this.running && !this.invalidated && this.timer !== undefined) {
      this.clearTimer();
      this.timer = window.setTimeout(() => this.refresh(), this.nextDelay());
    }
  }

  setWaiting(waiting: boolean): void {
    if (this.waiting === waiting) return;
    this.waiting = waiting;
    if (this.read === null || this.running || this.invalidated) return;
    this.clearTimer();
    if (!waiting) this.timer = window.setTimeout(() => this.refresh(), this.nextDelay());
  }

  setLive(live: boolean): void {
    if (this.live === live) return;
    this.live = live;
    if (!live || this.read === null || this.running || !this.invalidated || this.timer === undefined) return;
    // An invalidation timer may still be waiting on the slower idle cadence: reschedule promptly
    // under LIVE_INVALIDATION_MS (or drain immediately if that shorter interval has already elapsed).
    this.clearTimer();
    void this.drain();
  }

  noteDelta(): void {
    this.deltaAt = performance.now();
  }

  /**
   * Called from a read: the next read comes `ms` after it ends, once, instead of at the backstop (the server asked for a
   * retry soon). A push invalidation keeps its own cadence and takes its place; the read after it, asking nothing, goes
   * back to the backstop. Pushes coming or going, or a wait ending (setWaiting), keep it; a wait holds it as it holds
   * the backstop.
   */
  soon(ms: number): void {
    this.soonMs = ms;
  }

  get reading(): boolean {
    return this.running;
  }

  refresh(): void {
    if (this.read === null) return;
    this.clearTimer();
    this.pending = true;
    this.invalidated = false;
    void this.drain();
  }

  refreshed(): Promise<void> {
    if (this.read === null) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.waiters.push(resolve);
    this.refresh();
    return promise;
  }

  /**
   * The connection came back. A newest read sent before it may wait on a connection that died
   * silently until its deadline, holding every push behind it: it is given up and the pane read now.
   */
  restart(): void {
    if (this.read === null) return;
    this.current?.abort(new DOMException("The read was replaced after a reconnect.", "AbortError"));
    this.refresh();
  }

  invalidate(): void {
    if (this.read === null || this.invalidated) return;
    this.invalidated = true;
    this.clearTimer();
    void this.drain();
  }

  page<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const signal = this.scope?.signal;
    this.pages.push(async () => {
      try {
        if (signal === undefined || signal.aborted) throw signal?.reason ?? new DOMException("The read was cancelled.", "AbortError");
        resolve(await read(signal));
      }
      catch (cause) { reject(cause); }
    });
    this.clearTimer();
    void this.drain();
    return promise;
  }

  stop(): void {
    this.read = null;
    this.pending = false;
    this.invalidated = false;
    this.soonMs = null;
    this.soonDue = null;
    this.clearTimer();
    this.scope?.abort();
    this.scope = null;
    for (const done of this.waiters.splice(0)) done();
  }

  private backstop(): number {
    return this.pushes ? BACKSTOP_MS : POLL_MS;
  }

  /**
   * The wait for the next read with no invalidation: what is left of a soon read the newest read asked for, else the
   * backstop. While live pushes stream a soon read waits two of their beats at least, so a push still coming reads first.
   */
  private nextDelay(): number {
    if (this.soonDue === null) return this.backstop();
    const ms = this.pushes && this.live ? Math.max(this.soonDue.ms, 2 * LIVE_INVALIDATION_MS) : this.soonDue.ms;
    return Math.max(0, this.soonDue.from + ms - performance.now());
  }

  private invalidationDelay(): number {
    return this.live && performance.now() >= this.deltaAt + INVALIDATION_MS ? LIVE_INVALIDATION_MS : INVALIDATION_MS;
  }

  private clearTimer(): void {
    window.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (true) {
        const page = this.pages.shift();
        if (page !== undefined) {
          void page();
          continue;
        }
        if (this.read === null || (!this.pending && !this.invalidated)) break;
        if (!this.pending && performance.now() < this.newestAt + this.invalidationDelay()) break;
        this.pending = false;
        this.invalidated = false;
        this.newestAt = performance.now();
        const scope = this.scope!.signal;
        const current = new AbortController();
        const end = (): void => current.abort(scope.reason);
        scope.addEventListener("abort", end, { once: true });
        this.current = current;
        const waiters = this.waiters.splice(0);
        this.soonMs = null;
        this.soonDue = null;
        try { await this.read(current.signal); }
        finally {
          scope.removeEventListener("abort", end);
          if (this.current === current) this.current = null;
          if (current.signal.aborted && !scope.aborted) this.waiters.unshift(...waiters);
          else for (const done of waiters) done();
        }
      }
    } finally {
      this.running = false;
      if (this.soonMs !== null) this.soonDue = { from: performance.now(), ms: this.soonMs };
      this.soonMs = null;
      if (this.read !== null) {
        this.timer = this.invalidated
          ? window.setTimeout(() => {
            this.timer = undefined;
            void this.drain();
          }, Math.max(0, this.newestAt + this.invalidationDelay() - performance.now()))
          : this.waiting ? undefined : window.setTimeout(() => this.refresh(), this.nextDelay());
      }
    }
  }
}
