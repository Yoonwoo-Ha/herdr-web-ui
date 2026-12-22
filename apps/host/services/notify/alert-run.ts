/**
 * One alert on its way out: the wait before it goes, the wait while a window of the app is in use, and the further tries
 * for a device whose push service did not take it. What it says, and to whom, is read anew for each try by `send` (push.ts).
 */

export interface AlertClock {
  now(): number;
  /** Runs `run` in `ms`; what it returns calls that off. */
  after(ms: number, run: () => void): () => void;
}

export const ALERT_CLOCK: AlertClock = {
  now: () => performance.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => { clearTimeout(timer); };
  },
};

/** How long after its first failure an alert is still tried again, whatever its push service asks for: later it would be old news. */
export const RETRY_AFTER_MAX_MS = 60 * 60_000;

/** `held`: a window came into use before anything was sent. Else the devices a later try may reach, and the wait each one's push service asks for. */
export type AlertTry<T> = "held" | readonly { readonly to: T; readonly after: number }[];

export interface AlertTryNow {
  /** the first try: what is told once whatever becomes of the pushes (the chat webhook) goes with it */
  readonly first: boolean;
  /** it was held for as long as an alert is: it goes out though a window is in use */
  readonly overtime: boolean;
  /** called off since it began */
  readonly stopped: () => boolean;
}

export interface AlertRunOptions<T> {
  clock: AlertClock;
  retries: readonly number[];
  /** The clock's time until which a window in use holds it. Absent: a window in use drops it. */
  heldUntil?: number | undefined;
  inUse: () => boolean;
  /** Whether it may still be told at all: not muted, not of a session that was replaced. */
  standing: () => boolean;
  /** What it tells of, as it is now. Once a first try went out, the alert is over as soon as this is another. */
  about: () => unknown;
  send: (to: readonly T[], now: AlertTryNow) => Promise<AlertTry<T>>;
  /** A further try is under way, until this settles. */
  track: (work: Promise<void>) => void;
  /** Nothing of it is left to do. */
  over: () => void;
}

interface Wait {
  readonly late: boolean;
  readonly cancel: () => void;
}

export class AlertRun<T> {
  private readonly waits = new Set<Wait>();
  private open = 0;
  private cancelled = false;
  /** how often a roster said that what it tells of is over (`dropLate`) */
  private refuted = 0;
  private tried: { readonly about: unknown } | null = null;
  private giveUpAt: number | null = null;

  constructor(private readonly options: AlertRunOptions<T>) {}

  /** Tells `to`, after `delay` or at once. Resolves when that was tried, held or not, or called off: not for the tries after a failed one. */
  start(to: readonly T[], delay?: number): Promise<void> {
    return this.part(delay === undefined ? this.attempt(to, 0, false) : this.wait(delay, false, () => this.attempt(to, 0, false)));
  }

  /** Called off: nothing waits any longer. A try under way still ends (`stopped` tells it whether it may speak), and no other follows. */
  cancel(): void {
    this.cancelled = true;
    for (const wait of [...this.waits]) wait.cancel();
  }

  /** A roster says that what it tells of is over: what waits beyond its first due time is dropped, the first wait goes on. */
  dropLate(): void {
    this.refuted += 1;
    for (const wait of [...this.waits]) if (wait.late) wait.cancel();
  }

  private async part(work: Promise<void>): Promise<void> {
    this.open += 1;
    try {
      await work;
    } catch (error) {
      console.error(`web push failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.open -= 1;
    if (this.open === 0) this.options.over();
  }

  private wait(ms: number, late: boolean, then: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = this.options.clock.after(ms, () => {
        this.waits.delete(entry);
        then().then(resolve, reject);
      });
      const entry: Wait = { late, cancel: () => { stop(); this.waits.delete(entry); resolve(); } };
      this.waits.add(entry);
    });
  }

  private async attempt(to: readonly T[], tries: number, overtime: boolean): Promise<void> {
    const { standing, about, inUse, send } = this.options;
    if (!standing() || (this.tried !== null && about() !== this.tried.about)) return;
    if (!overtime && inUse()) return this.hold(to, tries);
    this.tried ??= { about: about() };
    const refuted = this.refuted;
    const left = await send(to, {
      first: tries === 0, overtime,
      stopped: () => !standing() || ((overtime || tries > 0) && this.refuted !== refuted),
    });
    if (left === "held") return this.hold(to, tries);
    if (this.refuted !== refuted) return;
    for (const { to: one, after } of left) this.again(one, after, tries);
  }

  private async hold(to: readonly T[], tries: number): Promise<void> {
    const { heldUntil, clock } = this.options;
    if (heldUntil === undefined || this.cancelled || this.refuted > 0 || !this.options.standing()) return;
    await this.wait(Math.max(0, Math.ceil(heldUntil - clock.now())), true, () => this.attempt(to, tries, true));
  }

  /** Each device on its own: one push service that asks for ten minutes does not keep another's phone waiting. */
  private again(to: T, after: number, tries: number): void {
    const { retries, heldUntil, clock, track } = this.options;
    const least = retries[tries];
    this.giveUpAt ??= clock.now() + RETRY_AFTER_MAX_MS;
    if (this.cancelled || least === undefined) return;
    const wait = Math.max(least, after);
    if (clock.now() + wait > this.giveUpAt) return;
    void this.part(this.wait(wait, true, () => {
      const work = this.attempt([to], tries + 1, heldUntil !== undefined && clock.now() >= heldUntil);
      track(work);
      return work;
    }));
  }
}
