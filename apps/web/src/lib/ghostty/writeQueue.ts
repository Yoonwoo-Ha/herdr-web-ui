import { isSlowLinkRtt, SYNC_HOLD_CAP_MS, syncQuietWindowMs } from "./redrawHold.ts";

/** how long one task parses output before it lets the page draw and take input (xterm's write buffer budget) */
const WRITE_BUDGET_MS = 12;
/** if the hold timer fired this much past its deadline (behind a main-thread stall), yield 1 task for incoming close bytes */
const LATE_TIMER_MS = 50;

interface Pending { readonly data: string | Uint8Array; readonly callback: (() => void) | undefined }

/** what the queue reads of its terminal, and parses a write with */
export interface WriteQueueHost {
  /** writes are parsed now: the terminal is not disposed and its engine is in (or it failed) */
  parsing(): boolean;
  syncOutput(): boolean;
  /** smoothed round-trip time in milliseconds, when known, to extend DEC 2026 quiet windows on slow links */
  srttMs?(): number | undefined;
  /** the program's synchronized update is shown anyway: the engine lets go of its hold */
  releaseHold(): void;
  parse(data: string | Uint8Array, callback: (() => void) | undefined): void;
}

/**
 * Output is parsed in a task of its own, after the event that wrote it, as xterm's write buffer parses it: a listener
 * the same message reaches after the mount's (a browser script's) sees it before its frame is parsed and told, and a
 * long run of frames yields to the page every WRITE_BUDGET_MS. A synchronized update (DEC 2026) waits for an RTT-aware
 * quiet window (`max(1000 ms, 1.5 * srtt + 50 ms)`) refreshed as redraw chunks keep arriving, capped at SYNC_HOLD_CAP_MS
 * so an abandoned or endlessly streaming block still paints.
 */
export class WriteQueue {
  private readonly entries: (Pending | undefined)[] = [];
  private head = 0;
  draining: ReturnType<typeof setTimeout> | null = null;
  private inDrain = false;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdCapAt: number | null = null;
  private holdTouched = false;

  constructor(private readonly host: WriteQueueHost) {}

  push(data: string | Uint8Array, callback: (() => void) | undefined): void { this.entries.push({ data, callback }); }

  /** a drain in a task of its own, unless one waits or runs already, or nothing is queued */
  drainSoon(): void {
    if (this.draining === null && !this.inDrain && this.head < this.entries.length) this.draining = setTimeout(() => this.drainWrites());
  }

  /** `entries`: at most this many writes; `whileHeld`: stop once the timed-out update closed (a new one arms a new timer) */
  drainWrites({ budget = WRITE_BUDGET_MS, entries = Number.POSITIVE_INFINITY, whileHeld = false } = {}): void {
    this.draining = null;
    this.inDrain = true;
    const start = performance.now();
    let taken = 0;
    try {
      while (this.host.parsing() && this.head < this.entries.length && taken < entries && (!whileHeld || (this.holdTimer === null && this.host.syncOutput()))) {
        if (performance.now() - start > budget) {
          this.draining = setTimeout(() => this.drainWrites());
          return;
        }
        taken++;
        const entry = this.entries[this.head]!;
        this.entries[this.head++] = undefined;
        const { data, callback } = entry;
        if (this.head >= this.entries.length) {
          this.entries.length = 0;
          this.head = 0;
        } else if (this.head > 64 && this.head * 2 >= this.entries.length) {
          this.entries.splice(0, this.head);
          this.head = 0;
        }
        this.holdTouched = false;
        this.host.parse(data, callback);
        // On slow links (srtt >= SLOW_LINK_RTT_MS), additional redraw bytes arriving while a synchronized block stays
        // open refresh the quiet window up to the cap; on fast/local links keep the strict 1s deadline from open.
        if (!whileHeld && !this.holdTouched && this.holdTimer !== null && this.host.syncOutput() && isSlowLinkRtt(this.host.srttMs?.())) {
          this.armHoldTimer();
        }
      }
    } finally {
      this.inDrain = false;
      if (this.host.parsing() && this.head < this.entries.length && this.draining === null) {
        this.draining = setTimeout(() => this.drainWrites());
      }
    }
  }

  /** the program opened (`held`) or closed a synchronized update */
  hold(held: boolean): void {
    this.holdTouched = true;
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    if (!held) {
      this.holdCapAt = null;
      return;
    }
    this.holdCapAt = performance.now() + SYNC_HOLD_CAP_MS;
    this.armHoldTimer();
  }

  private armHoldTimer(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    const now = performance.now();
    const quiet = syncQuietWindowMs(this.host.srttMs?.());
    const remainingCap = this.holdCapAt === null ? quiet : Math.max(0, this.holdCapAt - now);
    const delay = Math.min(quiet, remainingCap);
    const deadline = now + delay;
    this.holdTimer = setTimeout(() => {
      // After a main-thread stall give an incoming close one task to reach the queue.
      if (performance.now() - deadline > LATE_TIMER_MS) this.holdTimer = setTimeout(() => this.onHoldTimeout(), 0);
      else this.onHoldTimeout();
    }, delay);
  }

  private onHoldTimeout(): void {
    this.holdTimer = null;
    this.holdCapAt = null;
    // what reached the terminal before the timeout may close the block: those writes, and no later ones, are parsed
    // first while the block is open, so a frame that arrived whole is drawn whole (bytes a picture's conversion still
    // holds back are not waited for)
    const queued = this.entries.length - this.head;
    try {
      if (queued > 0 && this.host.parsing() && !this.inDrain) {
        if (this.draining !== null) clearTimeout(this.draining);
        this.drainWrites({ budget: Number.POSITIVE_INFINITY, entries: queued, whileHeld: true });
      }
    } finally {
      // unless closed by what was queued, or a new block opened in it has a timeout of its own
      if (this.holdTimer === null && this.host.syncOutput()) this.host.releaseHold();
    }
  }

  dispose(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    this.holdCapAt = null;
    this.entries.length = 0;
    this.head = 0;
    if (this.draining !== null) clearTimeout(this.draining);
    this.draining = null;
  }
}
