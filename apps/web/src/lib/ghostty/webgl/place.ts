import type { GlHost, PaneAt } from "./host.ts";

const ATTRIBUTES = ["style", "class", "hidden", "data-folded"];

/**
 * Where a pane's text layer lies on the backdrop, in device pixels, and the part of it that shows: the layer cut to the
 * terminal's own box (it scrolls a grid wider than the pane), the pane frame and the backdrop. Reading a box forces a
 * layout, so it is read again only after something may have moved it: the layer or the terminal resized, the pane
 * frame was placed or hidden (the grid writes each frame's box and its `is-hidden` class), the terminal was folded, or
 * something inside the frame scrolled. Each of those tells the backdrop, which composes every pane again (host.ts).
 */
export class PanePlace {
  private at: PaneAt | null = null;
  private stale = true;
  private readonly sizes: ResizeObserver | null;
  private readonly changes: MutationObserver | null;
  private readonly frame: Element | null;
  private readonly terminal: Element | null;
  private readonly moved: () => void;
  private readonly scrolled: (event: Event) => void;

  constructor(private readonly layer: HTMLElement, private readonly host: GlHost) {
    this.moved = () => { this.stale = true; host.layoutChanged(); };
    // only a scroll of something that holds the layer moves it (not the chat's transcript beside it)
    this.scrolled = (event) => { if (event.target instanceof Node && event.target.contains(layer)) this.moved(); };
    this.frame = layer.closest(".pane-frame");
    this.terminal = layer.closest(".pane-terminal");
    this.sizes = typeof ResizeObserver === "function" ? new ResizeObserver(this.moved) : null;
    this.sizes?.observe(layer);
    if (this.terminal) this.sizes?.observe(this.terminal);
    this.changes = typeof MutationObserver === "function" ? new MutationObserver(this.moved) : null;
    // the terminal's stack too: a peek over the chat (its class) lays the chat's surfaces over the backdrop (rows.ts)
    for (const element of [this.frame, this.terminal, layer.closest(".terminal-stack")]) {
      if (element) this.changes?.observe(element, { attributes: true, attributeFilter: ATTRIBUTES });
    }
    // a scroll does not bubble: caught on its way down, whichever element inside the frame scrolled
    (this.frame ?? this.terminal)?.addEventListener("scroll", this.scrolled, { capture: true, passive: true });
  }

  /** where the layer is now, or null while it shows nothing (hidden, folded, content-visibility skipped, outside the backdrop) */
  read(dpr: number): PaneAt | null {
    if (!this.stale) return this.at;
    this.stale = false;
    if (typeof document !== "undefined" && document.hidden) return (this.at = null);
    const shown = typeof this.layer.checkVisibility === "function"
      ? this.layer.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })
      : this.layer.isConnected;
    if (!shown) return (this.at = null);
    const backdrop = this.host.backdropBox(), box = this.layer.getBoundingClientRect();
    let left = box.left, top = box.top, right = box.right, bottom = box.bottom;
    for (const clip of [this.terminal, this.frame]) {
      if (!clip) continue;
      // its scrollport: inside the borders, and short of a scrollbar's track, as the DOM rows are clipped
      const edge = clip.getBoundingClientRect();
      const x = edge.left + clip.clientLeft, y = edge.top + clip.clientTop;
      left = Math.max(left, x); top = Math.max(top, y);
      right = Math.min(right, x + clip.clientWidth); bottom = Math.min(bottom, y + clip.clientHeight);
    }
    const { width, height } = this.host.size;
    const px = (value: number, origin: number): number => Math.round((value - origin) * dpr);
    const x0 = Math.max(0, px(left, backdrop.left)), y0 = Math.max(0, px(top, backdrop.top));
    const x1 = Math.min(width, px(right, backdrop.left)), y1 = Math.min(height, px(bottom, backdrop.top));
    if (x1 <= x0 || y1 <= y0) return (this.at = null);
    return (this.at = { x: px(box.left, backdrop.left), y: px(box.top, backdrop.top), clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
  }

  /** read again at the next draw: the backdrop composes every pane afresh */
  invalidate(): void { this.stale = true; }

  dispose(): void {
    this.sizes?.disconnect();
    this.changes?.disconnect();
    (this.frame ?? this.terminal)?.removeEventListener("scroll", this.scrolled, { capture: true });
  }
}
