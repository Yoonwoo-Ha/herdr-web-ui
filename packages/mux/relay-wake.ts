/**
 * Detects OS sleep/wake transitions by comparing wall-clock time (`Date.now`) against a monotonic
 * clock (`performance.now` / `MuxClock`) on a periodic tick.
 *
 * Two platform behaviors are handled:
 * - Monotonic clock pauses during sleep (macOS, Linux CLOCK_MONOTONIC): wall time jumps ahead of
 *   monotonic time by more than `jumpMs`.
 * - Monotonic clock keeps advancing while timers freeze (Windows, Linux CLOCK_BOOTTIME): a
 *   `checkMs` timer fires more than `checkMs + jumpMs` later on the monotonic clock.
 *
 * Backwards wall-clock adjustments (e.g. NTP stepping back) are ignored.
 */
import type { MuxClock } from "./relay-mux-engine.ts";

export const WAKE_CHECK_MS = 5_000;
export const WAKE_JUMP_MS = 10_000;

export interface WakeDetectorOptions {
  readonly clock: MuxClock;
  readonly wallNow?: () => number;
  readonly checkMs?: number;
  readonly jumpMs?: number;
  /**
   * While true, a late timer alone is not a sleep: a hidden browser tab's chained timers may run only once a minute
   * (Chrome's intensive wake-up throttling), which would read as a wake every minute. A wall-clock jump still is one.
   */
  readonly timersThrottled?: () => boolean;
  readonly onWake: () => void;
  /** Every tick, after onWake when it found a sleep: a wait on time that is not this detector's can read its clock again here. */
  readonly onTick?: () => void;
}

export interface WakeDetector {
  /** Runs the sleep/wake check immediately, invoking `onWake` if a jump occurred. */
  check(): boolean;
  stop(): void;
}

/**
 * Time as long as it really took: between any two readings, the more of what `base` and `wallNow` moved by. A sleep the
 * monotonic clock did not count is counted at the next reading, however short it was, and a wall clock set back counts
 * for nothing. Its timers are `base`'s: a decision a timer starts reads `now()` where it is made.
 */
export function elapsedClock(base: MuxClock, wallNow: () => number): MuxClock {
  let lastBase = base.now();
  let lastWall = wallNow();
  let ahead = 0;
  return {
    now() {
      const at = base.now();
      const wall = wallNow();
      ahead += Math.max(0, (wall - lastWall) - (at - lastBase));
      lastBase = at;
      lastWall = wall;
      return at + ahead;
    },
    setTimeout: (callback, ms) => base.setTimeout(callback, ms),
  };
}

export function startWakeDetector(options: WakeDetectorOptions): WakeDetector {
  const { clock, onWake } = options;
  const wallNow = options.wallNow ?? Date.now;
  const checkMs = options.checkMs ?? WAKE_CHECK_MS;
  const jumpMs = options.jumpMs ?? WAKE_JUMP_MS;
  let lastMono = clock.now();
  let lastWall = wallNow();
  let stopped = false;
  let cancel: (() => void) | undefined;

  const arm = (): void => {
    if (stopped) return;
    cancel = clock.setTimeout(tick, checkMs);
  };

  const compare = (): boolean => {
    const mono = clock.now();
    const wall = wallNow();
    const monoDelta = mono - lastMono;
    const wallDelta = wall - lastWall;
    lastMono = mono;
    lastWall = wall;
    const wallAhead = wallDelta > 0 && (wallDelta - monoDelta) > jumpMs;
    const timerOverslept = monoDelta > checkMs + jumpMs && options.timersThrottled?.() !== true;
    return wallAhead || timerOverslept;
  };

  const tick = (): void => {
    cancel = undefined;
    if (stopped) return;
    const woke = compare();
    arm();
    if (woke) onWake();
    options.onTick?.();
  };

  arm();
  return {
    check() {
      if (stopped) return false;
      const woke = compare();
      if (woke) onWake();
      return woke;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancel?.();
      cancel = undefined;
    },
  };
}
