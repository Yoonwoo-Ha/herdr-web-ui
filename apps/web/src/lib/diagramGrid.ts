/**
 * A plain code block an agent drew with box-drawing or block characters, read as a terminal draws
 * it: one cell per character and two for a wide one (Hangul, CJK, most emoji). The agent lined the
 * picture up on that grid, so the page has to keep it, where the chat's code font gives a Hangul
 * syllable or a symbol it lacks a width of its own.
 */

/** Box drawing (U+2500-257F) and block elements (U+2580-259F). */
const DRAWING = /[─-▟]/u;
/** Past this a block is output, not a picture, and stays one text. */
export const DIAGRAM_MAX_CHARS = 20_000;
export const DIAGRAM_MAX_LINES = 400;

export function isDiagram(code: string): boolean {
  if (code.length > DIAGRAM_MAX_CHARS || !DRAWING.test(code)) return false;
  let lines = 1;
  for (let at = code.indexOf("\n"); at !== -1; at = code.indexOf("\n", at + 1)) if (++lines > DIAGRAM_MAX_LINES) return false;
  return true;
}

/** A tall picture of boxes up to this many lines is shown whole: cut at the fold, its arrows lead nowhere. */
const WHOLE_MAX_LINES = 60;
/** A box's top edge: a line joined to it from above (┴, ▼) or a title may stand in it, another box may not. */
const BOX_TOP = /[┌╭╔][─━═][^┌┐└┘╭╮╰╯╔╗╚╝]*[┐╮╗]/u;

export function showsWhole(code: string): boolean {
  return isDiagram(code) && BOX_TOP.test(code) && code.split("\n").length <= WHOLE_MAX_LINES;
}

const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55],
  [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f],
  [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x3fffd],
];

/** Combining marks, joiners and variation selectors: no cell of their own. */
const zeroWidth = (code: number): boolean =>
  (code >= 0x300 && code <= 0x36f) || (code >= 0x200b && code <= 0x200f) || (code >= 0x20d0 && code <= 0x20ff) || code === 0x3099 || code === 0x309a
  || (code >= 0xfe00 && code <= 0xfe0f);

/** East Asian Wide and Fullwidth, as a terminal counts them: two cells. */
export function wideChar(code: number): boolean {
  if (code < 0x1100) return false;
  for (const [from, to] of WIDE) {
    if (code < from) return false;
    if (code <= to) return true;
  }
  return false;
}

/**
 * - `text`: drawn by the code font one cell wide each (ASCII, box drawing, block elements).
 * - `cells`: characters held to `cols` cells, whatever width the font that draws them gives them.
 * - `bar`: a bar of a bar chart, `cols` cells long, `fill` cells of it filled and the rest its track.
 */
export type GridPiece =
  | { kind: "text"; text: string }
  | { kind: "cells"; text: string; cols: number }
  | { kind: "bar"; text: string; cols: number; fill: number };

const FULL = "█";
/** ▉ (U+2589) to ▏ (U+258F): the left 7/8 to 1/8 of a cell. */
const leftEighths = (char: string): number => {
  const code = char.codePointAt(0)!;
  return code >= 0x2589 && code <= 0x258f ? 0x2590 - code : 0;
};
const TRACK = "░";
const BAR = /█+[▉-▏]?░*|[▉-▏]░*|░+/gu;
/** Half blocks, the darker shades, eighths from below and quadrants: pixel art, a QR code or a column chart, never a bar of a bar chart. */
const PIXELS = /[▀-▇▐▒-▟]/u;
const BOX = /[─-╿]/u;
const WORD = /[\p{L}\p{N}]/u;

/**
 * Whether the █ in a block are a bar chart's bars: one bar a line at most, each beside a label or
 * a value, none joined to a box line (a figlet logo's ██╗), and no pixel-art blocks anywhere.
 * Anything else keeps its blocks as the font draws them, a whole cell high, so a picture holds.
 */
export function isBarChart(lines: readonly string[]): boolean {
  if (lines.some((line) => PIXELS.test(line))) return false;
  let bars = 0;
  for (const line of lines) {
    const runs = [...line.matchAll(BAR)];
    if (runs.length === 0) continue;
    if (runs.length > 1) return false;
    const run = runs[0]!;
    const before = line.slice(0, run.index), after = line.slice(run.index + run[0].length);
    if (BOX.test(before.slice(-1)) || BOX.test(after.slice(0, 1))) return false;
    if (!WORD.test(before) && !WORD.test(after)) return false;
    if (run[0].includes(FULL) || leftEighths(run[0][0]!) > 0) bars++;
  }
  return bars > 0;
}

function barPiece(run: string): GridPiece {
  const chars = Array.from(run);
  let eighths = 0;
  for (const char of chars) eighths += char === FULL ? 8 : char === TRACK ? 0 : leftEighths(char);
  return { kind: "bar", text: run, cols: chars.length, fill: eighths / 8 };
}

/** One line of a diagram as its pieces; `bars` when the block is a bar chart (isBarChart). */
export function gridLine(line: string, bars: boolean): GridPiece[] {
  const pieces: GridPiece[] = [];
  const chars = Array.from(line);
  let text = "";
  const flush = (): void => {
    if (text) pieces.push({ kind: "text", text });
    text = "";
  };
  for (let index = 0; index < chars.length;) {
    const char = chars[index]!;
    const code = char.codePointAt(0)!;
    if (bars && (char === FULL || char === TRACK || leftEighths(char) > 0)) {
      BAR.lastIndex = 0;
      const rest = chars.slice(index).join("");
      const run = BAR.exec(rest)!;
      if (run.index === 0) {
        flush();
        pieces.push(barPiece(run[0]));
        index += Array.from(run[0]).length;
        continue;
      }
    }
    if (code < 0x80 || (code >= 0x2500 && code <= 0x259f)) {
      text += char;
      index++;
      continue;
    }
    // a run of the same width stays together: a word keeps its own letter spacing, in the cells it takes
    flush();
    const wide = !zeroWidth(code) && wideChar(code);
    let run = "";
    let count = 0;
    while (index < chars.length) {
      const next = chars[index]!.codePointAt(0)!;
      const joins = zeroWidth(next);
      // one space between wide words stays in the run, so its slack gathers after the phrase, not inside it
      const gap = wide && next === 0x20 && index + 1 < chars.length && wideChar(chars[index + 1]!.codePointAt(0)!);
      if (!joins && !gap && (next < 0x80 || (next >= 0x2500 && next <= 0x259f) || wideChar(next) !== wide)) break;
      run += chars[index]!;
      if (!joins) count += gap ? 1 : wide ? 2 : 1;
      index++;
    }
    pieces.push({ kind: "cells", text: run, cols: count });
  }
  flush();
  return pieces;
}

/** Spaces before a box's edge, from `at` in the line, and the cells they take so that the edge stands in its column. */
export interface EdgeGap { at: number; spaces: number; cols: number }

/** Past this a box is left as it is drawn: 60 lines of 160 columns, more than any picture a person reads whole. */
export const EDGE_GAPS_MAX_CHARS = 10_000;
const EDGE = /[│║┃]/u;
const TOP = /^( *)([┌╭╔][─━═][^┌┐└┘╭╮╰╯╔╗╚╝]*[┐╮╗]) *$/u;
const BOTTOM = /^( *)([└╰╚][─━═][^┌┐└┘╭╮╰╯╔╗╚╝]*[┘╯╝]) *$/u;
/** A rule across the box: the columns under it are its own. */
const RULE = /^( *)([├╠┣][─━═┬┴┼╦╩╬]+[┤╣┫]) *$/u;
const ROW = /^ *[│║┃].*[│║┃] *$/u;

const lineCells = (line: string): number => gridLine(line, false).reduce((sum, piece) => sum + (piece.kind === "text" ? piece.text.length : piece.cols), 0);

/** The columns of an edge that a row under it has an edge in: both its ends, and each ┬ or ┼ between. */
function columnsUnder(indent: string, edge: string): number[] {
  const columns = [indent.length];
  let column = indent.length;
  for (const char of Array.from(edge)) {
    if (/[┬┼╦╬]/u.test(char)) columns.push(column);
    column += lineCells(char);
  }
  return [...columns, column - 1];
}

/**
 * An agent often pads a box's Hangul row as if a syllable took less than two cells, so the row's │ stands past the
 * box's corner, in a terminal too. The box itself says where it belongs: under its top's corner, and under each ┬ when
 * the row has an edge for every one. Only spaces before an edge change width, at least one stays, and a row with no
 * room, or a box whose top and bottom differ, is left as drawn. By line index.
 */
export function edgeGaps(lines: readonly string[]): ReadonlyMap<number, readonly EdgeGap[]> {
  const found = new Map<number, readonly EdgeGap[]>();
  if (lines.reduce((sum, line) => sum + line.length + 1, -1) > EDGE_GAPS_MAX_CHARS) return found;
  for (let top = 0; top < lines.length; top++) {
    const [, indent, edge] = TOP.exec(lines[top]!) ?? [];
    if (indent === undefined || edge === undefined) continue;
    let bottom = top + 1;
    while (bottom < lines.length && !BOTTOM.test(lines[bottom]!) && !TOP.test(lines[bottom]!)) bottom++;
    const width = lineCells(edge);
    const spans = (match: RegExpExecArray | null): match is RegExpExecArray => match !== null && match[1] === indent && lineCells(match[2]!) === width;
    if (!spans(BOTTOM.exec(lines[bottom] ?? ""))) continue;
    let columns = columnsUnder(indent, edge);
    for (let row = top + 1; row < bottom; row++) {
      const rule = RULE.exec(lines[row]!);
      if (spans(rule)) columns = columnsUnder(indent, rule[2]!);
      const gaps = ROW.test(lines[row]!) ? rowGaps(lines[row]!, columns) : [];
      if (gaps.length > 0) found.set(row, gaps);
    }
    top = bottom;
  }
  return found;
}

/** Read once from its start: an agent can write a row of thousands of edges, and it is read again as each word arrives. */
function rowGaps(line: string, columns: readonly number[]): EdgeGap[] {
  const edges: { at: number; column: number; spaces: number }[] = [];
  let at = 0, column = 0, spaces = 0;
  for (const char of line) {
    if (EDGE.test(char)) edges.push({ at, column, spaces });
    spaces = char === " " ? spaces + 1 : 0;
    column += lineCells(char);
    at += char.length;
  }
  if (edges[0]?.column !== columns[0]) return [];
  // with another number of edges than columns (a box in the box), only the last one's column is known
  const known = edges.length === columns.length ? edges.map((edge, index) => [edge, columns[index]!] as const) : [[edges.at(-1)!, columns.at(-1)!] as const];
  const gaps: EdgeGap[] = [];
  let moved = 0;
  for (const [edge, wanted] of known) {
    const off = edge.column + moved - wanted;
    if (off === 0) continue;
    if (edge.spaces === 0 || edge.spaces - off < 1) return [];
    gaps.push({ at: edge.at - edge.spaces, spaces: edge.spaces, cols: edge.spaces - off });
    moved -= off;
  }
  return gaps;
}
