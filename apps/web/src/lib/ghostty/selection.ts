/*
 * xterm's selection reads (the selected text, the word under a double click, the lines a triple click takes),
 * answered from libghostty's ScreenRows. The rules are xterm's
 * own, adapted from xterm.js 6 SelectionService and Buffer (MIT, Copyright (c) 2017 The xterm.js authors), so a
 * selection takes the same cells and copies the same text as before.
 */
import type { ScreenLine, ScreenRows } from "../terminalScreen.ts";

type Point = readonly [x: number, y: number];
const NON_BREAKING_SPACE = /\u00a0/g;

const chars = (line: ScreenLine, x: number): string => line.getCell(x)?.getChars() ?? "";
const width = (line: ScreenLine, x: number): number => line.getCell(x)?.getWidth() ?? 1;

function wrapSeparator(line: ScreenLine, x: number, separators: string): boolean {
  const glyph = chars(line, width(line, x) === 0 ? x - 1 : x);
  return glyph === " " || separators.includes(glyph);
}

/** the selected text, as xterm's selectionText: wrapped rows joined, each line's unprinted end left out */
export function selectionText(rows: ScreenRows, start: Point, end: Point, column: boolean, newline: string): string {
  const text = (y: number, from = 0, to?: number): string => rows.getLine(y)?.translateToString(true, from, to) ?? "";
  const result: string[] = [];
  if (column) {
    if (start[0] === end[0]) return "";
    const from = Math.min(start[0], end[0]), to = Math.max(start[0], end[0]);
    for (let y = start[1]; y <= end[1]; y++) result.push(text(y, from, to));
  } else {
    result.push(text(start[1], start[0], start[1] === end[1] ? end[0] : undefined));
    for (let y = start[1] + 1; y <= end[1]; y++) {
      const line = y === end[1] ? text(y, 0, end[0]) : text(y);
      if (rows.getLine(y)?.isWrapped) result[result.length - 1] += line;
      else result.push(line);
    }
  }
  return result.map((line) => line.replace(NON_BREAKING_SPACE, " ")).join(newline);
}

/**
 * the rows a triple click takes: the line under it with every row it wraps over, including history above the view
 */
export function wrappedRange(rows: ScreenRows, y: number): { first: number; last: number } {
  let first = y, last = y;
  while (rows.getLine(first - 1) !== undefined && rows.getLine(first)?.isWrapped) first--;
  while (last + 1 < rows.length && rows.getLine(last + 1)?.isWrapped) last++;
  return { first, last };
}

/** the string index of column `x` in the row's text, as xterm's _convertViewportColToCharacterIndex */
function charIndexOf(line: ScreenLine, x: number): number {
  let index = x;
  for (let i = 0; i <= x; i++) {
    const length = chars(line, i).length;
    if (width(line, i) === 0) index--;
    else if (length > 1 && x !== i) index += length - 1;
  }
  return index;
}

type Word = { start: number; length: number };

/**
 * the word under `point` (start column, may be negative when it began on a row above, and its length in columns): xterm's
 * run between separators. Where `cell`, the clicked cell (`point` is the nearest cell edge, which may round past it), is
 * Chinese or Japanese, the run at that cell is cut to the word the browser's word segmentation finds there, unless the run
 * is a path or a link.
 */
export function wordAt(rows: ScreenRows, cols: number, separators: string, point: Point, allowWhitespace: boolean,
  cell: Point = point): Word | undefined {
  const column = unspacedColumn(rows, cell);
  if (column === undefined || typeof Intl.Segmenter !== "function") return runAt(rows, cols, separators, point, allowWhitespace);
  const run = runAt(rows, cols, separators, cell, allowWhitespace);
  return run && cjkWord(rows, cols, [column, cell[1]], run);
}

/** scripts written without spaces between words; Korean is left out: it puts spaces between words */
const UNSPACED = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u;
const PATH = /[/\\]/;
let words: Intl.Segmenter | undefined;

/** the column of the glyph at `point` when it is Chinese or Japanese: judged by its base character, not a mark on it */
function unspacedColumn(rows: ScreenRows, [x, y]: Point): number | undefined {
  const line = rows.getLine(y);
  if (!line) return undefined;
  const column = width(line, x) === 0 ? x - 1 : x;
  const base = chars(line, column).codePointAt(0);
  return base !== undefined && UNSPACED.test(String.fromCodePoint(base)) ? column : undefined;
}

/** the word in `run` (not Safari 14 or Firefox before 125: they have no Intl.Segmenter) at the glyph at `point` */
function cjkWord(rows: ScreenRows, cols: number, [column, y]: Point, run: Word): Word {
  // the run's text, and the cells each of its UTF-16 units was read from, as offsets from the clicked row's start
  let text = "", clicked = 0;
  const starts: number[] = [], ends: number[] = [];
  for (let offset = run.start; offset < run.start + run.length; offset++) {
    const row = rows.getLine(y + Math.floor(offset / cols)), col = ((offset % cols) + cols) % cols;
    if (!row || width(row, col) === 0) continue;
    if (offset === column) clicked = text.length;
    const glyph = chars(row, col);
    text += glyph;
    for (let i = 0; i < glyph.length; i++) { starts.push(offset); ends.push(offset + width(row, col)); }
  }
  if (PATH.test(text)) return run;
  words ??= new Intl.Segmenter(undefined, { granularity: "word" });
  const found = words.segment(text).containing(clicked);
  const start = found && starts[found.index], end = found && ends[found.index + found.segment.length - 1];
  return start === undefined || end === undefined ? run : { start, length: end - start };
}

/** whether row `y` ends in the blank cell a wide glyph leaves when it does not fit and wraps onto the next row */
function padded(rows: ScreenRows, cols: number, y: number): boolean {
  const line = rows.getLine(y), below = rows.getLine(y + 1);
  return line !== undefined && chars(line, cols - 1) === "" && below?.isWrapped === true && width(below, 0) === 2;
}

/** the run of cells between separators under `point`, as xterm's _getWordAt, also over the blank a wrapped wide glyph leaves */
function runAt(rows: ScreenRows, cols: number, separators: string, point: Point, allowWhitespace: boolean,
  followAbove = true, followBelow = true): Word | undefined {
  const [x, y] = point;
  if (x >= cols) return undefined;
  const line = rows.getLine(y);
  if (!line) return undefined;
  const text = line.translateToString(false);
  const separator = (col: number): boolean => width(line, col) !== 0 && separators.includes(chars(line, col));
  let startIndex = charIndexOf(line, x);
  let endIndex = startIndex;
  const charOffset = x - startIndex;
  let leftWide = 0, rightWide = 0, leftLong = 0, rightLong = 0;
  if (text.charAt(startIndex) === " ") {
    while (startIndex > 0 && text.charAt(startIndex - 1) === " ") startIndex--;
    while (endIndex < text.length && text.charAt(endIndex + 1) === " ") endIndex++;
  } else {
    let startCol = x, endCol = x;
    if (width(line, startCol) === 0) { leftWide++; startCol--; }
    if (width(line, endCol) === 2) { rightWide++; endCol++; }
    const first = chars(line, endCol).length;
    if (first > 1) { rightLong += first - 1; endIndex += first - 1; }
    while (startCol > 0 && startIndex > 0 && !separator(startCol - 1)) {
      const length = chars(line, startCol - 1).length;
      if (width(line, startCol - 1) === 0) { leftWide++; startCol--; } else if (length > 1) { leftLong += length - 1; startIndex -= length - 1; }
      startIndex--;
      startCol--;
    }
    while (endCol < line.length && endIndex + 1 < text.length && !separator(endCol + 1)) {
      const length = chars(line, endCol + 1).length;
      if (width(line, endCol + 1) === 2) { rightWide++; endCol++; } else if (length > 1) { rightLong += length - 1; endIndex += length - 1; }
      endIndex++;
      endCol++;
    }
  }
  endIndex++;
  let start = startIndex + charOffset - leftWide + leftLong;
  let length = Math.min(cols, endIndex - startIndex + leftWide + rightWide - leftLong - rightLong);
  if (!allowWhitespace && text.slice(startIndex, endIndex).trim() === "") return undefined;
  if (followAbove && start === 0 && !wrapSeparator(line, 0, separators)) {
    const above = rows.getLine(y - 1);
    const last = padded(rows, cols, y - 1) ? cols - 2 : cols - 1;
    if (above && line.isWrapped && !wrapSeparator(above, last, separators)) {
      const word = runAt(rows, cols, separators, [last, y - 1], false, true, false);
      if (word) {
        const offset = cols - word.start;
        start -= offset;
        length += offset;
      }
    }
  }
  const pad = padded(rows, cols, y) ? 1 : 0;
  if (followBelow && start + length + pad === cols && !wrapSeparator(line, cols - 1 - pad, separators)) {
    const below = rows.getLine(y + 1);
    if (below?.isWrapped && !wrapSeparator(below, 0, separators)) {
      const word = runAt(rows, cols, separators, [0, y + 1], false, false, true);
      if (word) length += pad + word.length;
    }
  }
  return { start, length };
}
