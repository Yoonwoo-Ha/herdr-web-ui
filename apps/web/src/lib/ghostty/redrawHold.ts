/** minimum quiet window a synchronized update may hold the screen before it is shown anyway (xterm's limit) */
export const SYNC_HOLD_MS = 1000;
/** hard ceiling on an activity-extended synchronized update so an endlessly streaming unclosed block still paints */
export const SYNC_HOLD_CAP_MS = 20_000;
/** RTT threshold above which multi-chunk synchronized redraws may legitimately span more than SYNC_HOLD_MS */
export const SLOW_LINK_RTT_MS = 200;

/** Whether the measured RTT indicates a slow link that should refresh the DEC 2026 quiet window on incoming bytes. */
export function isSlowLinkRtt(srttMs: number | undefined): boolean {
  return srttMs !== undefined && Number.isFinite(srttMs) && srttMs >= SLOW_LINK_RTT_MS;
}

/** RTT-aware quiet window for DEC 2026 synchronized output: at least SYNC_HOLD_MS, extended on slow links. */
export function syncQuietWindowMs(srttMs: number | undefined): number {
  if (!isSlowLinkRtt(srttMs)) return SYNC_HOLD_MS;
  return Math.min(SYNC_HOLD_CAP_MS, Math.max(SYNC_HOLD_MS, Math.round(1.5 * srttMs! + 50)));
}
/**
 * how long the program's redraw after a resize this terminal sent may hold the screen, from its first output (resizeSent):
 * agy 1.5.25 erases its screen, then redraws about 150 ms later
 */
const REDRAW_HOLD_MS = 200;
/** output quiet this long ends a redraw's hold: one 60 Hz frame */
const REDRAW_QUIET_MS = 17;

/** what a redraw's hold reads of its terminal, and asks of it */
export interface RedrawHoldHost {
  /** the rows with text the screen has now */
  filledRows(): number;
  syncOutput(): boolean;
  /** a frame for the terminal's output, drawn in the next animation frame */
  drawSoon(): void;
}

/**
 * This terminal asked the program for a new size (the mount sent a resize): what the program writes next is its redraw,
 * which may come in parts. agy closes a synchronized update that erased its screen, clears it, and redraws ~150 ms
 * later, so a viewer would see a nearly empty frame. For a second, each burst of output opens a hold, as a synchronized
 * update holds, until output has been quiet for a frame on a screen not erased, at most REDRAW_HOLD_MS: herdr's own
 * repaint of the old screen comes first and goes quiet before the program erases. A resize another viewer sent holds
 * nothing here. Output that keeps coming up to the cap is a stream, not a redraw, and a key typed or a scroll wants its
 * frame now (a mouse report the program reads does not): either ends the hold and the second, so a streaming agent is
 * never held more than once per resize.
 */
export class RedrawHold {
  /** until when each burst of output opens a redraw's hold, after a resize this terminal sent (arm) */
  private armed = 0;
  /** when an open redraw's hold ends anyway, or 0 with none open */
  private ends = 0;
  /** the rows with text the screen had when the resize was sent */
  private rows = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: RedrawHoldHost) {}

  /** whether a hold is open: it keeps the last frame whatever asks for one */
  get open(): boolean { return this.ends !== 0; }

  /** a resize this terminal sent */
  arm(): void {
    this.armed = performance.now() + SYNC_HOLD_MS;
    this.rows = this.host.filledRows();
  }

  /** whether a redraw's hold keeps the output just parsed from being drawn; output keeps it open */
  holding(): boolean {
    const now = performance.now();
    if (this.ends === 0) {
      if (now > this.armed) return false;
      this.ends = now + REDRAW_HOLD_MS;
    }
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (now >= this.ends) {
      // reopened by the next burst, the cap's frame would be swallowed by draw()'s gate for the rest of the second
      this.ends = 0;
      this.armed = 0;
      return false;
    }
    this.timer = setTimeout(() => this.quiet(), REDRAW_QUIET_MS);
    return true;
  }

  /** quiet for a frame: the redraw is drawn, unless the screen is erased (under a quarter of its rows) before the cap */
  private quiet(): void {
    const left = this.ends - performance.now();
    this.timer = left > 0 && this.host.filledRows() * 4 < this.rows ? setTimeout(() => this.quiet(), left) : null;
    if (this.timer !== null) return;
    if (left <= 0) this.armed = 0;
    this.ends = 0;
    if (!this.host.syncOutput()) this.host.drawSoon();
  }

  /** the user typed or scrolled: an open redraw's hold is drawn now, and the rest of its second opens none */
  end(): void {
    this.armed = 0;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.ends === 0) return;
    this.ends = 0;
    if (!this.host.syncOutput()) this.host.drawSoon();
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
  }
}
