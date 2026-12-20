/**
 * The columns a cell of `cells` columns starting at column `x` shows in a grid `cols` wide: all of them inside the grid,
 * the half that fits for a wide cell on the last column (the DOM rows clip it there), none past the edge.
 */
export function shownCells(x: number, cells: number, cols: number): number {
  return Math.max(0, Math.min(cells, cols - x));
}

/**
 * Where a wide glyph's ink goes, in device pixels from its cell's left edge: laid out as the DOM rows lay it out
 * (glyphBox's fit), its fractional advance at its fitted size (`drawn`) centred in its two cells (`full` wide), then
 * clipped to the part of them the grid shows (`shown`, less on the last column). The atlas slot (`slot` wide) holds the
 * glyph at that size, so the box starts on a whole pixel and `sourceLeft` is the whole pixel of the slot it starts at:
 * the box reads `width` texels of the slot, one for each pixel, and none is stretched.
 */
export function wideGlyph(drawn: number, slot: number, full: number, shown: number): { left: number; width: number; sourceLeft: number } {
  const start = Math.round((full - drawn) / 2);
  const left = Math.max(0, start), right = Math.min(shown, start + slot);
  return { left, width: Math.max(0, right - left), sourceLeft: left - start };
}

/**
 * Where a glyph kept with its overhang goes, in device pixels of the row: its whole slot (`slot` wide, starting
 * `inkLeft` left of the glyph's origin at `origin`), so an italic letter's ink leans into the next cell as the DOM rows
 * draw it, clipped to the grid (`grid` wide) alone. `sourceLeft` is the texel of the slot the box starts at.
 */
export function overhangGlyph(origin: number, inkLeft: number, slot: number, grid: number): { at: number; width: number; sourceLeft: number } {
  const start = origin - inkLeft;
  const at = Math.max(0, start), end = Math.min(grid, start + slot);
  return { at, width: Math.max(0, end - at), sourceLeft: at - start };
}

/**
 * Which piece of a row paints each column's background, into `into` (-1 where none does), as the DOM rows paint them:
 * a run is one piece, cut in two where the selection starts or ends (piece `run * 2 + 1` inside it), and each piece is a
 * box that paints its background and then its text, in the row's order. `paints` tells whether a piece of run `run`,
 * inside the selection or not, has a background of its own.
 */
export function backgroundPieces(runs: readonly { readonly x: number; readonly cells: readonly { readonly wide: boolean }[] }[], cols: number, selected: readonly [number, number] | null, paints: (run: number, inside: boolean) => boolean, into: Int32Array): void {
  into.fill(-1, 0, cols);
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    let x = run.x, known: boolean | undefined, painted = false;
    for (const cell of run.cells) {
      if (x >= cols) break;
      const cells = cell.wide ? 2 : 1;
      const inside = selected !== null && x >= selected[0] && x < selected[1];
      if (inside !== known) {
        known = inside;
        painted = paints(i, inside);
      }
      if (painted) into.fill(i * 2 + (inside ? 1 : 0), x, Math.min(cols, x + cells));
      x += cells;
    }
  }
}

/**
 * The first column from `from` up to `until` whose background a piece other than `piece` paints (backgroundPieces),
 * or -1: a later piece's background covers the ink an earlier piece's italic letter leans into it, as the DOM rows draw
 * the later box over the earlier one; a column of the glyph's own piece, or one no piece paints, shows the lean.
 */
export function coveredFrom(cover: Int32Array, piece: number, from: number, until: number): number {
  for (let k = from; k < until; k++) {
    const by = cover[k]!;
    if (by >= 0 && by !== piece) return k;
  }
  return -1;
}

type Span = readonly [number, number] | null;

/** Selection behind the actual glyph in device pixels, including italic overhang and the partial top row. */
export function glyphSelection(left: number, right: number, rect: Span): "none" | "full" | "partial" {
  if (!rect || right <= rect[0] || left >= rect[1] || rect[1] <= rect[0]) return "none";
  return left >= rect[0] && right <= rect[1] ? "full" : "partial";
}

/**
 * The selection a row draws, as the DOM draws it: the selection's rectangle under the row (`rect`, layers.ts
 * paintSelection), and the cells painted selected over it (`cells`, which give up their backgrounds and get readable
 * ink). The row over the first (`y` -1) shows its strip of the rectangle under cells painted unselected, as the DOM edge
 * row is built (domRows.ts).
 */
export function selectionSpans(y: number, selected: Span): { rect: Span; cells: Span } {
  return { rect: selected, cells: y < 0 ? null : selected };
}
