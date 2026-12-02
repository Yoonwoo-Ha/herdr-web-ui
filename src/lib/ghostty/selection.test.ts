import { expect, test } from "bun:test";
import { viewRows, type ScreenRows } from "../terminalScreen.ts";
import { selectionText, wordAt, wrappedRange } from "./selection.ts";

import { testTerminal } from "./testTerminal.test-support.ts";

const SEPARATORS = " ()[]{}',\"`";
async function readSelection<T>(cols: number, rows: number, stream: string, read: (rows: ScreenRows) => T): Promise<T> {
  const term = await testTerminal({ cols, rows, scrollback: 50 });
  try { term.write(stream); return read(viewRows(term)); }
  finally { term.dispose(); }
}

const SCREEN = "$ ls (src/lib) 한글단어 x\r\n👨‍👩‍👧 emoji-word, \"quoted\"\r\n" + "averyveryverylongwordthatwraps".repeat(2) + " tail\r\n  \tindented   line   \r\n";

test("a double click counts wide cells and follows a wrapped word", async () => {
  const points: [number, number][] = [[14, 0], [1, 1], [1, 3], [3, 4], [0, 6]];
  const read = (rows: ScreenRows) => points.map((point) => wordAt(rows, 20, SEPARATORS, point, false));
  // 단 does not fit after 한글 (columns 15-18): it wraps, leaving column 19 blank, and the word runs on over that blank
  expect(await readSelection(20, 8, SCREEN, read)).toEqual([undefined, { start: -5, length: 9 }, { start: -4, length: 6 }, { start: 0, length: 60 }, { start: -40, length: 60 }]);
});

test("a word is cut at xterm's separators and follows a wrap onto the next row", async () => {
  const ghostty = await readSelection(20, 4, `ab (word) cd\r\n${"x".repeat(30)}\r\n`, (rows) => ({
    inParens: wordAt(rows, 20, SEPARATORS, [5, 0], false),
    wrapped: wordAt(rows, 20, SEPARATORS, [3, 1], false),
    blank: wordAt(rows, 20, SEPARATORS, [15, 0], false),
    lines: wrappedRange(rows, 2),
  }));
  // "word" is columns 4-7 of row 0; the 30 x's fill row 1 and wrap 10 columns onto row 2
  expect(ghostty).toEqual({ inParens: { start: 4, length: 4 }, wrapped: { start: 0, length: 30 }, blank: undefined, lines: { first: 1, last: 2 } });
});

test("a double click on Chinese or Japanese takes one word of the run, as the browser segments it; Korean, Latin and paths keep the run", async () => {
  const stream = "中文分词测试很好用\r\n日本語のテキスト\r\n한글단어 파일을\r\nsrc/文件.ts cat\r\n" + "x".repeat(18) + "测试成功\r\nViê\u0323t-Nam\r\n";
  const words = await readSelection(20, 8, stream, (rows) => ({
    chinese: wordAt(rows, 20, SEPARATORS, [4, 0], false),
    secondHalf: wordAt(rows, 20, SEPARATORS, [5, 0], false),
    // a press on the right of 文's second column: the nearest edge is 分's, the cell pressed is 文's
    roundedPast: wordAt(rows, 20, SEPARATORS, [4, 0], false, [3, 0]),
    katakana: wordAt(rows, 20, SEPARATORS, [8, 1], false),
    particle: wordAt(rows, 20, SEPARATORS, [6, 1], false),
    korean: wordAt(rows, 20, SEPARATORS, [2, 2], false),
    path: wordAt(rows, 20, SEPARATORS, [0, 3], false),
    inPath: wordAt(rows, 20, SEPARATORS, [4, 3], false),
    wrapped: wordAt(rows, 20, SEPARATORS, [0, 5], false),
    // U+0323 has Han among its script extensions: the Latin letter it sits on decides
    markedLatin: wordAt(rows, 20, SEPARATORS, [2, 6], false),
  }));
  // 分词 is columns 4-7 and 中文 0-3; テキスト 8-15 and の 6-7; 한글단어 0-7; the path 0-10; 测试 wraps from columns 18-19 of
  // row 4; Việt-Nam 0-7
  expect(words).toEqual({
    chinese: { start: 4, length: 4 }, secondHalf: { start: 4, length: 4 }, roundedPast: { start: 0, length: 4 },
    katakana: { start: 8, length: 8 }, particle: { start: 6, length: 2 }, korean: { start: 0, length: 8 },
    path: { start: 0, length: 11 }, inPath: { start: 0, length: 11 }, wrapped: { start: -2, length: 4 },
    markedLatin: { start: 0, length: 8 },
  });
});

test("a double click follows a word over the blank cell a wide glyph leaves at the end of a row it wraps from", async () => {
  const words = await readSelection(5, 6, "テキスト\r\nab中文分词\r\n", (rows) => ({
    top: wordAt(rows, 5, SEPARATORS, [0, 0], false),
    bottom: wordAt(rows, 5, SEPARATORS, [2, 1], false),
    split: wordAt(rows, 5, SEPARATORS, [0, 3], false),
  }));
  // テキ and スト fill columns 0-3 of rows 0 and 1, column 4 of row 0 is the blank; 中 is columns 2-3 of row 2, 文 0-1 of row 3
  expect(words).toEqual({ top: { start: 0, length: 9 }, bottom: { start: -5, length: 9 }, split: { start: -3, length: 5 } });
});

test("a triple click and a copy join soft wraps but retain hard breaks", async () => {
  const read = (rows: ScreenRows) => ({
    ranges: [0, 1, 2, 3, 4, 5, 6].map((y) => wrappedRange(rows, y)),
    text: selectionText(rows, [3, 0], [5, 6], false, "\n"),
    oneRow: selectionText(rows, [2, 1], [12, 1], false, "\n"),
    column: selectionText(rows, [2, 0], [9, 6], true, "\n"),
    empty: selectionText(rows, [4, 0], [4, 3], true, "\n"),
  });
  const expected = {
    ranges: ([[0, 1], [0, 1], [2, 3], [2, 3], [4, 7], [4, 7], [4, 7]] as const).map(([first, last]) => ({ first, last })),
    text: "s (src/lib) 한글단어 x\n👨‍👩‍👧 emoji-word, \"quoted\"\naveryveryverylongwordthatwrapsaveryveryverylo",
    oneRow: "어 x", column: "ls (src\n어 x\n emoji-\n\"\neryvery\nhatwrap\nylongwo", empty: "",
  };
  expect(await readSelection(20, 8, SCREEN, read)).toEqual(expected);
});

test("a wide glyph's second column is taken as xterm takes it: in a double click, a copy that starts there and a column copy", async () => {
  // the wrapped word's wide glyph is a fullwidth Latin letter: on a Han one the double click takes just that word
  const ghostty = await readSelection(4, 4, "界 cat\r\naＷBC\r\n0123\r\na界B\r\n0123", (rows) => ({
    rightHalf: wordAt(rows, 4, SEPARATORS, [1, 0], false),
    wrapped: wordAt(rows, 4, SEPARATORS, [2, 2], false),
    fromSecondHalf: selectionText(rows, [1, 0], [5, 0], false, "\n"),
    column: selectionText(rows, [2, 4], [4, 6], true, "\n"),
  }));
  // xterm.js 6: the word is the glyph; the word runs on over the wrap; a copy from the second column starts with a space
  expect(ghostty).toEqual({ rightHalf: { start: 0, length: 2 }, wrapped: { start: 0, length: 5 }, fromSecondHalf: "  c", column: "23\n B\n23" });
});

test("selection reads the visible cells before and after scrolling", async () => {
  const term = await testTerminal({ cols: 80, rows: 3, scrollback: 50 });
  try {
    const lines = [1, 2, 3, 4, 5, 6].map((n) => String(n).repeat(100));
    term.write(lines.join("\r\n"));
    term.resize(120, 3);
    const shown = () => {
      const rows = viewRows(term);
      return Array.from({ length: 3 }, (_, y) => rows.getLine(rows.viewportY + y)?.translateToString(true));
    };
    expect(shown()).toEqual(lines.slice(-3));
    term.scrollFromBottom(50);
    expect(shown()).toEqual(lines.slice(0, 3));
  } finally { term.dispose(); }
});

test("a triple click includes the start of a wrapped line above the view", async () => {
  const term = await testTerminal({ cols: 10, rows: 2, scrollback: 50 });
  try {
    term.write("abcdefghijklmnopqrstuvwxyz123\r\n$ ");
    const rows = viewRows(term);
    const { first, last } = wrappedRange(rows, rows.viewportY);
    expect({ first, last }).toEqual({ first: 0, last: 2 });
    expect(selectionText(rows, [0, first], [10, last], false, "\n")).toBe("abcdefghijklmnopqrstuvwxyz123");
  } finally { term.dispose(); }
});
