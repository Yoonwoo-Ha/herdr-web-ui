/** how long a cursor that stays hidden, or a synchronized update that stays open, is waited on before it is checked again */
export const SETTLE_FALLBACK_MS = 400;

/** what the gate reads of its terminal */
export interface SettleSource {
  /** a synchronized update (CSI ?2026h) is open */
  readonly synchronizedOutput: boolean;
  /** the program shows its cursor (CSI ?25h) */
  readonly cursorShown: boolean;
}

/**
 * Whether the cursor a view follows is where the program means it to be. A TUI that redraws hides the cursor and
 * opens a synchronized update, erases, homes it at row 1, repaints and only then parks it on its input row, so a write
 * parsed in the middle shows the cursor at the top. A view that follows it then pans away from the input row.
 *
 * The view never follows inside an open synchronized update: it checks again after SETTLE_FALLBACK_MS (the terminal
 * itself ends an update left open). Outside one, a hidden cursor is waited on for SETTLE_FALLBACK_MS from the first write
 * that hid it; a program that keeps its cursor hidden (it draws its own) is then followed between its redraws, until
 * it shows the cursor again.
 */
export class SettledCursor {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hiddenSince: number | null = null;
  private hiddenAccepted = false;

  constructor(private readonly source: SettleSource, private readonly retry: () => void, private readonly now: () => number = Date.now) {}

  /** update hidden-cursor tracking from the terminal's current state without arming a retry timer */
  observe(): void {
    this.track(this.now());
  }

  /** whether the cursor may be followed now; when not, `retry` is called once the wait is over */
  ready(): boolean {
    const now = this.now();
    this.track(now);
    if (!this.source.synchronizedOutput && (this.source.cursorShown || this.hiddenAccepted)) {
      this.clear();
      return true;
    }
    const delay = !this.source.synchronizedOutput && this.hiddenSince !== null
      ? Math.max(1, SETTLE_FALLBACK_MS - (now - this.hiddenSince))
      : SETTLE_FALLBACK_MS;
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.retry();
    }, delay);
    return false;
  }

  private track(now: number): void {
    if (this.source.cursorShown) {
      this.hiddenSince = null;
      this.hiddenAccepted = false;
    } else if (!this.hiddenAccepted) {
      this.hiddenSince ??= now;
      if (now - this.hiddenSince >= SETTLE_FALLBACK_MS) this.hiddenAccepted = true;
    }
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  dispose(): void { this.clear(); }
}
