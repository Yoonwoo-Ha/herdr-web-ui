/** A window comes back to its place by itself at most this often: longer than a round of five windows, each back after 1 to 3 s. */
export const COME_BACK_MS = 120_000;

/**
 * This window's place at the PC. A PC keeps four sessions for one device, every window of a browser is the same device, and a
 * fifth takes the place of the oldest. Were that one to come back at once, and the next one after it, they would push each other
 * out for ever. So a window in the background waits until it is shown. A window on screen comes back by itself once, as it
 * may find the place of one in the background; pushed out again, every place is taken by a window on screen, and it waits
 * for a press.
 * A window whose session the PC dropped while it held it for a resume is not told why (4011, as after a restart of the PC): it
 * comes back in the background too, or its alerts would stay silent after each restart.
 */
export class PcPlace {
  private cameBackAt = -Infinity;
  private until: "shown" | "press" | undefined;
  /** on its way back to a place, until its session is up */
  private returning = false;

  get waitsFor(): "shown" | "press" | undefined { return this.until; }

  /** Another window took the place. Whether this one may come back by itself. */
  lost(hidden: boolean, now: number): boolean {
    if (!hidden && now - this.cameBackAt >= COME_BACK_MS) {
      this.cameBackAt = now;
      this.returning = true;
      return true;
    }
    this.until = hidden ? "shown" : "press";
    return false;
  }

  /** The window is in the background: with no place, or on its way back to one, it waits until it is shown. Whether it does. */
  hid(): boolean {
    if (!this.returning && this.until === undefined) return false;
    this.returning = false;
    this.until = "shown";
    return true;
  }

  /** Its session is up. */
  up(): void {
    this.returning = false;
    this.until = undefined;
  }

  /** The person asked for this window: it takes a place, and may come back once. */
  asked(): void {
    this.cameBackAt = -Infinity;
    this.returning = true;
    this.until = undefined;
  }
}
