/** A rectangle placed on an atlas page, in pixels. */
export interface Slot { readonly page: number; readonly x: number; readonly y: number; readonly w: number; readonly h: number }

/**
 * Packs rectangles into pages in shelves: rows as tall as their tallest piece, filled left to right. Glyphs of one
 * font are nearly the same height, so shelves waste little. A page starts at `height` (defaulting to `size` for square
 * pages) and may grow taller in place via `grow()`, preserving all existing slot coordinates; past `maxPages` the
 * packer is full and says so (the atlas then starts over).
 */
export class ShelfPacker {
  private readonly shelves: { page: number; y: number; h: number; x: number }[] = [];
  private pageTops: number[] = [];
  private _height: number;

  constructor(readonly size: number, readonly maxPages: number, private readonly gap = 1, height = size) {
    this._height = height;
  }

  get height(): number { return this._height; }

  get pages(): number { return this.pageTops.length; }

  /** grows page height in place so new shelves can be opened below existing ones without moving placed slots */
  grow(nextHeight: number): void {
    if (nextHeight > this._height) this._height = nextHeight;
  }

  /** a slot for a `w` by `h` piece, or null when it fits nowhere and no page is left */
  place(w: number, h: number): Slot | null {
    const width = w + this.gap, height = h + this.gap;
    if (width > this.size || height > this._height) return null;
    for (const shelf of this.shelves) {
      if (shelf.h >= height && shelf.h <= height * 1.5 && shelf.x + width <= this.size) {
        const slot = { page: shelf.page, x: shelf.x, y: shelf.y, w, h };
        shelf.x += width;
        return slot;
      }
    }
    for (let page = 0; page <= this.pageTops.length; page++) {
      if (page === this.pageTops.length) {
        if (page >= this.maxPages) return null;
        this.pageTops.push(0);
      }
      const top = this.pageTops[page]!;
      if (top + height > this._height) continue;
      this.pageTops[page] = top + height;
      this.shelves.push({ page, y: top, h: height, x: width });
      return { page, x: 0, y: top, w, h };
    }
    return null;
  }

  clear(height?: number): void {
    this.shelves.length = 0;
    this.pageTops = [];
    if (height !== undefined) this._height = height;
  }
}
