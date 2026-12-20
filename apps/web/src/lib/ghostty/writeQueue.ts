import { SYNC_HOLD_MS } from "./redrawHold.ts";

/** how long one task parses output before it lets the page draw and take input (xterm's write buffer budget) */
const WRITE_BUDGET_MS = 12;
/** hard cap on how long an active DEC 2026 synchronized update may hold the screen */
const SYNC_HOLD_MAX_MS = 12_000;
/** if the hold timer fired this much past its deadline (behind a main-thread stall), yield 1 task for incoming close bytes */
const LATE_TIMER_MS = 50;

interface Pending { readonly data: string | Uint8Array; readonly callback: (() => void) | undefined }

/** what the queue reads of its terminal, and parses a write with */
export interface WriteQueueHost {
  /** writes are parsed now: the terminal is not disposed and its engine is in (or it failed) */
  parsing(): boolean;
  syncOutput(): boolean;
  /** the program's synchronized update is shown anyway: the engine lets go of its hold */
  releaseHold(): void;
  parse(data: string | Uint8Array, callback: (() => void) | undefined): void;
}

/**
 * Output is parsed in a task of its own, after the event that wrote it, as xterm's write buffer parses it: a listener
 * the same message reaches after the mount's (a browser script's) sees it before its frame is parsed and told, and a
 * long run of frames yields to the page every WRITE_BUDGET_MS. A synchronized update (DEC 2026) left quiet past
 * SYNC_HOLD_MS is ended so the screen does not stay frozen; while bytes keep arriving into an open update, the hold
 * extends up to SYNC_HOLD_MAX_MS, and a timer delayed >50 ms behind a main-thread stall re-defers once by one task.
 */
export class WriteQueue {
  private readonly entries: (Pending | undefined)[] = [];
  private head = 0;
  draining: ReturnType<typeof setTimeout> | null = null;
  private inDrain = false;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdDeadline = 0;
  private holdExpectedAt = 0;
  private holdDeferred = false;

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
    let sawHoldBytes = false;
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
        const hadHold = !whileHeld && this.holdTimer !== null;
        try {
          this.host.parse(data, callback);
        } finally {
          if (hadHold && this.holdTimer !== null) sawHoldBytes = true;
        }
      }
    } finally {
      this.inDrain = false;
      if (sawHoldBytes && this.holdTimer !== null && this.host.syncOutput()) this.extendHold();
      if (this.host.parsing() && this.head < this.entries.length && this.draining === null) {
        this.draining = setTimeout(() => this.drainWrites());
      }
    }
  }

  /** the program opened (`held`) or closed a synchronized update */
  hold(held: boolean): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    this.holdDeadline = 0;
    this.holdExpectedAt = 0;
    this.holdDeferred = false;
    if (!held) return;
    const now = performance.now();
    this.holdDeadline = now + SYNC_HOLD_MAX_MS;
    this.armHoldTimer(SYNC_HOLD_MS, now + SYNC_HOLD_MS);
  }

  private extendHold(): void {
    const now = performance.now();
    const nextFire = Math.min(now + SYNC_HOLD_MS, this.holdDeadline);
    if (nextFire <= this.holdExpectedAt) return;
    this.holdDeferred = false;
    this.armHoldTimer(Math.max(0, nextFire - now), nextFire);
  }

  private armHoldTimer(delayMs: number, expectedAt: number): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdExpectedAt = expectedAt;
    this.holdTimer = setTimeout(() => this.onHoldTimeout(), delayMs);
  }

  private onHoldTimeout(): void {
    this.holdTimer = null;
    const now = performance.now();
    // If the timer fired late behind a main-thread stall, yield one task so incoming close bytes can queue before release.
    if (!this.holdDeferred && now - this.holdExpectedAt > LATE_TIMER_MS) {
      this.holdDeferred = true;
      this.holdExpectedAt = now;
      this.holdTimer = setTimeout(() => this.onHoldTimeout(), 0);
      return;
    }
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
    this.entries.length = 0;
    this.head = 0;
    if (this.draining !== null) clearTimeout(this.draining);
    this.draining = null;
  }
}
