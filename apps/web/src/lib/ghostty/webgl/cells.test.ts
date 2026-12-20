import { expect, test } from "bun:test";
import { backgroundPieces, coveredFrom, glyphSelection, overhangGlyph, selectionSpans, shownCells, wideGlyph } from "./cells.ts";

test("a wide glyph drawn at its fitted size is centred in its two cells on a whole pixel and reads its slot texel for pixel", () => {
  // 20.1px of fitted ink in a 21px slot, centred in 28px: from 3.95, so from pixel 4, all 21 texels of the slot read
  expect(wideGlyph(20.1, 21, 28, 28)).toEqual({ left: 4, width: 21, sourceLeft: 0 });
  expect(wideGlyph(16.08, 17, 20, 20)).toEqual({ left: 2, width: 17, sourceLeft: 0 });
  // a slot wider than the ink (the font's advance over two cells) is clipped to the cells, never stretched into them
  expect(wideGlyph(15, 30, 28, 28)).toEqual({ left: 7, width: 21, sourceLeft: 0 });
});

test("a wide glyph wider than its two cells stays centred, as the DOM row centres it, and is cropped to them on both sides", () => {
  expect(wideGlyph(34, 34, 28, 28)).toEqual({ left: 0, width: 28, sourceLeft: 3 });
  // a fractional overhang starts on a whole texel of the slot
  expect(wideGlyph(33.4, 34, 28, 28)).toEqual({ left: 0, width: 28, sourceLeft: 3 });
});

test("a wide glyph on the last column is laid out over its two cells and clipped to the one shown", () => {
  expect(wideGlyph(20, 20, 28, 14)).toEqual({ left: 4, width: 10, sourceLeft: 0 });
  expect(wideGlyph(34, 34, 28, 14)).toEqual({ left: 0, width: 14, sourceLeft: 3 });
});

test("a leaning italic letter is drawn with its whole slot, past its cell into the next, and clipped to the grid alone", () => {
  // a 16px cell at 32: the slot holds 2px of ink left of the origin and 4px past the advance
  expect(overhangGlyph(32, 2, 22, 1280)).toEqual({ at: 30, width: 22, sourceLeft: 0 });
  // on the first column the ink left of the grid is left out, from the texel the grid starts at
  expect(overhangGlyph(0, 2, 22, 1280)).toEqual({ at: 0, width: 20, sourceLeft: 2 });
  // on the last column the ink past the grid's edge is left out
  expect(overhangGlyph(1264, 0, 20, 1280)).toEqual({ at: 1264, width: 16, sourceLeft: 0 });
});

test("a later piece's own background covers an italic letter's lean, its own piece's and an unpainted column do not", () => {
  const cell = { wide: false };
  // run 0: an italic d at column 0, no background; run 1: a red space at column 1; run 2: a wide cell at 3, no background
  const runs = [{ x: 0, cells: [cell] }, { x: 1, cells: [cell, cell] }, { x: 3, cells: [{ wide: true }] }];
  const cover = new Int32Array(6);
  backgroundPieces(runs, 6, null, (run) => run === 1, cover);
  expect([...cover]).toEqual([-1, 2, 2, -1, -1, -1]);
  // the d (piece 0) leans into column 1, which run 1 paints: cut there
  expect(coveredFrom(cover, 0, 1, 2)).toBe(1);
  // an italic letter of run 1 at column 1 leans into its own run's column 2: drawn
  expect(coveredFrom(cover, 2, 2, 3)).toBe(-1);
  // a lean into a column no piece paints: drawn
  expect(coveredFrom(cover, 4, 3, 5)).toBe(-1);
});

test("the selection cuts a run in two pieces, and a selected piece paints no background where its paint leaves it out", () => {
  const cell = { wide: false };
  const cover = new Int32Array(4);
  backgroundPieces([{ x: 0, cells: [cell, cell, cell, cell] }], 4, [2, 4], (_run, inside) => !inside, cover);
  expect([...cover]).toEqual([0, 0, -1, -1]);
  backgroundPieces([{ x: 0, cells: [cell, cell, cell, cell] }], 4, [2, 4], () => true, cover);
  // the selected piece is a box of its own, after the first: it covers the first piece's lean
  expect([...cover]).toEqual([0, 0, 1, 1]);
  expect(coveredFrom(cover, 0, 1, 3)).toBe(2);
});

test("a cell inside the grid shows all its columns", () => {
  expect(shownCells(0, 1, 80)).toBe(1);
  expect(shownCells(78, 2, 80)).toBe(2);
});

test("a wide cell that starts on the last column shows the half that fits, as the DOM rows clip it", () => {
  expect(shownCells(79, 2, 80)).toBe(1);
});

test("a grid row's selected cells give up their backgrounds over the selection, as the DOM rows paint them", () => {
  expect(selectionSpans(3, [2, 9])).toEqual({ rect: [2, 9], cells: [2, 9] });
  expect(selectionSpans(0, null)).toEqual({ rect: null, cells: null });
});

test("the row over the first shows its strip of the selection under cells painted unselected, as the DOM edge row is", () => {
  expect(selectionSpans(-1, [0, 5])).toEqual({ rect: [0, 5], cells: null });
});

test("the glyph's background follows the selection rectangle even on the edge row and across an italic lean", () => {
  const { rect } = selectionSpans(-1, [16, 32]);
  expect(glyphSelection(8, 16, rect)).toBe("none");
  expect(glyphSelection(8, 18, rect)).toBe("partial");
  expect(glyphSelection(16, 32, rect)).toBe("full");
  expect(glyphSelection(24, 34, rect)).toBe("partial");
  expect(glyphSelection(32, 40, rect)).toBe("none");
});

test("a cell past the grid's last column shows nothing", () => {
  expect(shownCells(80, 1, 80)).toBe(0);
  expect(shownCells(81, 2, 80)).toBe(0);
});
