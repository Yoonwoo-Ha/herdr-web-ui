import type { GhosttyRun } from "./vt.ts";
import { prefersReducedMotion } from "../drawerMotion.ts";
import { requestShownFrame } from "../shownFrame.ts";

// Bound both the search and the number of old rows the renderer retains across a burst.
export const MAX_WHEEL_ROWS = 8;
const REPLY_MS = 240;
const GLIDE_MS = 105;

interface Shift { top: number; end: number; rows: number }
export interface WheelFrame {
  /** Only [top, end) moves. Positive offsets put the new rows below their final positions. */
  top: number;
  end: number;
  offset: number;
  /** Rows leaving the top (positive offset) or bottom, in screen order. */
  leaving: GhosttyRun[][];
}

/** Find a contiguous block of transcript rows that moved together in the direction of a wheel report. */
export function wheelShift(before: readonly string[], after: readonly string[], direction: number): Shift | null {
  if (!direction || before.length !== after.length) return null;
  let best: Shift | null = null;
  let score = 2;
  for (let distance = 1; distance <= MAX_WHEEL_ROWS && distance < before.length; distance++) {
    const rows = Math.sign(direction) * distance;
    let first = -1, last = -1, matches = 0;
    const limit = before.length - Math.max(0, rows);
    for (let y = Math.max(0, -rows); y <= limit; y++) {
      const line = after[y];
      if (y === limit || line !== before[y + rows]) {
        if (matches > score) {
          score = matches;
          best = { top: first + Math.min(0, rows), end: last + 1 + Math.max(0, rows), rows };
        }
        first = -1;
        matches = 0;
        continue;
      }
      // Both ends of a match must have changed. Blank lines may travel but cannot establish a shift.
      if (line === before[y] || line === after[y + rows]) continue;
      if (first < 0) first = y;
      last = y;
      if (line) matches++;
    }
  }
  return best;
}

/** Keep a burst on the same trajectory. Reversing a partial glide first brings its departing rows back. */
export function wheelFrame(shift: Shift, old: (GhosttyRun[] | undefined)[], height: number, prior: WheelFrame | null): WheelFrame | null {
  const { top, end, rows } = shift;
  const sameBand = prior?.top === top && prior.end === end;
  const carry = sameBand ? prior.offset : 0;
  const previous = sameBand ? prior.leaving : [];
  const reversing = carry * rows < 0;
  const remaining = carry + rows * height;
  if (Math.abs(remaining) < 0.5) return null;
  let leaving: GhosttyRun[][];
  if (remaining * rows < 0) {
    leaving = rows > 0 ? previous.slice(rows) : previous.slice(0, rows);
  } else {
    const start = rows > 0 ? top : end + rows;
    const edge = Array.from({ length: Math.abs(rows) }, (_, i) => old[start + i] ?? []);
    if (reversing) leaving = edge;
    else leaving = rows > 0 ? [...previous, ...edge].slice(-MAX_WHEEL_ROWS) : [...edge, ...previous].slice(0, MAX_WHEEL_ROWS);
  }
  // Move part of the way on the first painted frame, then ease out over the remaining distance.
  const offset = Math.sign(remaining) * Math.min(leaving.length * height, Math.abs(remaining) * 0.8);
  return { top, end, offset, leaving };
}

/** Ease only displacements the application actually drew. The VT, its cursor and input stay on the live grid. */
export class WheelMotion {
  private direction = 0;
  private until = 0;
  private started = 0;
  private current: WheelFrame | null = null;
  private cancel: (() => void) | null = null;

  constructor(private readonly show: (frame: WheelFrame | null) => void) {}

  wheel(delta: number): void {
    if (!delta || prefersReducedMotion()) { this.stop(); return; }
    this.direction = Math.sign(delta);
    this.until = performance.now() + REPLY_MS;
  }

  get watching(): boolean { return this.direction !== 0 && performance.now() <= this.until; }

  private offsetAt(now: number): number {
    return (this.current?.offset ?? 0) * Math.max(0, 1 - (now - this.started) / GLIDE_MS) ** 3;
  }

  /** Called before the new rows are committed, while the outgoing edge is still available. */
  update(before: string[], after: string[], old: (GhosttyRun[] | undefined)[], height: number): WheelFrame | null {
    const now = performance.now();
    const shift = wheelShift(before, after, this.direction);
    const prior = this.current;
    if (!shift) {
      // A spinner outside the moving band can change between two scrolls.
      if (prior && before.slice(prior.top, prior.end).some((line, i) => line !== after[prior.top + i])) {
        this.clear();
      }
      return this.frame(now);
    }
    this.current = wheelFrame(shift, old, height, this.frame(now));
    this.started = now;
    if (this.current) this.schedule();
    else this.clear();
    return this.current;
  }

  private frame(now: number): WheelFrame | null {
    if (!this.current) return null;
    const offset = this.offsetAt(now);
    if (Math.abs(offset) < 0.5) { this.clear(); return null; }
    return { ...this.current, offset };
  }

  private schedule(): void {
    this.cancel ??= requestShownFrame(() => {
      this.cancel = null;
      this.show(this.frame(performance.now()));
      if (this.current) this.schedule();
    });
  }

  private clear(): void {
    this.cancel?.();
    this.cancel = null;
    this.current = null;
  }

  stop(): void {
    this.direction = 0;
    if (!this.current) return;
    this.clear();
    this.show(null);
  }
}
