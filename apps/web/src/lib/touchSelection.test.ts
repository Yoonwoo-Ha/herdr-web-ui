import { describe, expect, it } from "bun:test";
import {
  computeHandleRects,
  edgeScrollDelta,
  extendTouchRange,
  extractNativeSelectText,
  normalizeTouchRange,
  touchSelectionLength,
  touchWord,
} from "./touchSelection.ts";
import { viewRows, type ScreenLine } from "./terminalScreen.ts";
import { testTerminal } from "./ghostty/testTerminal.test-support.ts";

function fakeLine(text: string, isWrapped = false): ScreenLine {
  return {
    isWrapped,
    length: text.length,
    getCell: () => undefined,
    translateToString: (trimRight = true) => (trimRight ? text.replace(/\s+$/, "") : text),
  };
}

describe("touchSelection", () => {
  it("orders forward and backward cell ranges and computes inclusive lengths", () => {
    const forward = normalizeTouchRange({ row: 2, col: 3 }, { row: 2, col: 8 });
    expect(forward).toEqual({ start: { row: 2, col: 3 }, end: { row: 2, col: 8 } });
    expect(touchSelectionLength(forward, 80, 1)).toBe(6);

    const reversed = normalizeTouchRange({ row: 5, col: 10 }, { row: 3, col: 4 });
    expect(reversed).toEqual({ start: { row: 3, col: 4 }, end: { row: 5, col: 10 } });
    expect(touchSelectionLength(reversed, 80, 2)).toBe(2 * 80 + 6 + 2);
  });

  it("starts on a word across a soft wrap, counting the wide last glyph once", async () => {
    const term = await testTerminal({ cols: 10, rows: 5 });
    try {
      term.write("test 한글단어 tail");
      const screen = viewRows(term);
      const range = touchWord(screen, 10, " ", { row: 1, col: 0 });
      expect(range).toEqual({ start: { row: 0, col: 5 }, end: { row: 1, col: 2 } });
      expect(touchSelectionLength(range, 10, 2)).toBe(9);
      expect(touchWord(screen, 10, " ", { row: 0, col: 7 })).toEqual(range);
    } finally { term.dispose(); }
  });

  it("stops at a word separator on either side of a soft wrap", async () => {
    const term = await testTerminal({ cols: 8, rows: 8 });
    try {
      term.write("abc foo(bar\r\nabcd foo(bar\r\nsrc/file.ts\r\nab한글（bar");
      const screen = viewRows(term);
      const word = (row: number, col: number) => touchWord(screen, 8, " ()（", { row, col });
      expect(word(1, 1)).toEqual({ start: { row: 1, col: 0 }, end: { row: 1, col: 2 } });
      expect(word(2, 6)).toEqual({ start: { row: 2, col: 5 }, end: { row: 2, col: 7 } });
      expect(word(5, 1)).toEqual({ start: { row: 4, col: 0 }, end: { row: 5, col: 2 } });
      expect(word(7, 1)).toEqual({ start: { row: 7, col: 0 }, end: { row: 7, col: 2 } });
    } finally { term.dispose(); }
  });

  it("extends the whole word in either direction, with single-cell whitespace and punctuation anchors", async () => {
    const term = await testTerminal();
    try {
      term.write("one (two), three");
      const read = (col: number) => touchWord(viewRows(term), term.cols, " (),", { row: 0, col });
      const word = read(6);
      expect(word).toEqual({ start: { row: 0, col: 5 }, end: { row: 0, col: 7 } });
      expect(extendTouchRange(word, { row: 0, col: 5 })).toEqual(word);
      expect(extendTouchRange(word, { row: 0, col: 1 })).toEqual({ start: { row: 0, col: 1 }, end: word.end });
      expect(extendTouchRange(word, { row: 1, col: 4 })).toEqual({ start: word.start, end: { row: 1, col: 4 } });
      for (const col of [3, 4, 9, 20]) expect(read(col)).toEqual({ start: { row: 0, col }, end: { row: 0, col } });
    } finally { term.dispose(); }
  });

  it("places start and end handles from selection overlay boxes relative to the surface", () => {
    const handles = computeHandleRects([
      { left: 10, right: 90, top: 60, bottom: 78, width: 80, height: 18 },
      { left: 120, right: 200, top: 24, bottom: 42, width: 80, height: 18 },
      { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
    ], { left: 10, top: 20 });
    expect(handles).toEqual({
      start: { x: 110, y: 22, height: 18 },
      end: { x: 80, y: 58, height: 18 },
    });
    expect(computeHandleRects([], { left: 0, top: 0 })).toBeNull();
  });

  it("computes edge auto-scroll deltas only near top and bottom edges", () => {
    const bounds = { top: 100, bottom: 500 };
    expect(edgeScrollDelta(300, bounds, 18)).toBe(0);
    expect(edgeScrollDelta(105, bounds, 18)).toBeLessThan(0);
    expect(edgeScrollDelta(495, bounds, 18)).toBeGreaterThan(0);
  });

  it("extracts wrapped terminal rows cleanly for native browser selection", () => {
    const lines = [
      fakeLine("$ echo hello   "),
      fakeLine("hello ", false),
      fakeLine("world   ", true),
      fakeLine("   ", false),
    ];
    const screen = { length: lines.length, getLine: (y: number) => lines[y] };
    expect(extractNativeSelectText(screen, 80)).toBe("$ echo hello\nhello world");
  });

  it("opens the bounded selection sheet at the chosen rows in older history", () => {
    const screen = { length: 1000, getLine: (y: number) => fakeLine(`row ${y}`) };
    expect(extractNativeSelectText(screen, 80, { endRow: 100, maxLines: 3 }))
      .toBe("row 98\nrow 99\nrow 100");
  });
});
