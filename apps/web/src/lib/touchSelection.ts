import { unwrapAgentRows } from "./agentCopy.ts";
import { trimCopiedText } from "./trimCopiedText.ts";
import { wordAt } from "./ghostty/selection.ts";
import type { ScreenRows } from "./terminalScreen.ts";

export interface TouchCell {
  row: number;
  col: number;
}

export interface TouchSelectionRange {
  start: TouchCell;
  end: TouchCell;
}

export interface TouchHandlePoint {
  x: number;
  y: number;
  height: number;
}

export interface TouchSelectionHandles {
  start: TouchHandlePoint;
  end: TouchHandlePoint;
}

export interface RectBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

const DEFAULT_NATIVE_SELECT_LINES = 600;

export function compareTouchCells(a: TouchCell, b: TouchCell): number {
  return a.row !== b.row ? a.row - b.row : a.col - b.col;
}

export function normalizeTouchRange(a: TouchCell, b: TouchCell): TouchSelectionRange {
  return compareTouchCells(a, b) <= 0 ? { start: a, end: b } : { start: b, end: a };
}

export function touchWord(rows: ScreenRows, cols: number, separators: string, point: TouchCell): TouchSelectionRange {
  const glyph = rows.getLine(point.row)?.getCell(point.col)?.getChars();
  const word = glyph && !separators.includes(glyph) && !/^[\s\p{P}]$/u.test(glyph)
    ? wordAt(rows, cols, separators, [point.col, point.row], false) : undefined;
  if (!word) return { start: point, end: point };
  const first = point.row * cols + word.start;
  const last = first + word.length - 1;
  const start = { row: Math.floor(first / cols), col: first % cols };
  const end = { row: Math.floor(last / cols), col: last % cols };
  if (end.col > 0 && rows.getLine(end.row)?.getCell(end.col)?.getWidth() === 0) end.col--;
  return { start, end };
}

export function extendTouchRange(anchor: TouchSelectionRange | TouchCell, point: TouchCell): TouchSelectionRange {
  if ("row" in anchor) return normalizeTouchRange(anchor, point);
  if (compareTouchCells(point, anchor.start) < 0) return { start: point, end: anchor.end };
  if (compareTouchCells(point, anchor.end) > 0) return { start: anchor.start, end: point };
  return anchor;
}

/** Cell count from `range.start` through `range.end` (inclusive of a wide glyph's second column). */
export function touchSelectionLength(range: TouchSelectionRange, cols: number, endCellWidth: number): number {
  const width = endCellWidth === 2 ? 2 : 1;
  return Math.max(width, (range.end.row - range.start.row) * cols + range.end.col - range.start.col + width);
}

/**
 * Places the start (bottom-left) and end (bottom-right) selection handles relative to `container`
 * from the rendered `.xterm-selection div` boxes.
 */
export function computeHandleRects(
  rects: ReadonlyArray<RectBox>,
  container: { left: number; top: number },
): TouchSelectionHandles | null {
  const visible = rects.filter((rect) => rect.width > 0.5 && rect.height > 0.5);
  if (visible.length === 0) return null;
  visible.sort((a, b) => (Math.abs(a.top - b.top) > 1 ? a.top - b.top : a.left - b.left));
  const first = visible[0]!;
  const last = visible[visible.length - 1]!;
  return {
    start: { x: first.left - container.left, y: first.bottom - container.top, height: first.height },
    end: { x: last.right - container.left, y: last.bottom - container.top, height: last.height },
  };
}

/**
 * Pixel delta to scroll while dragging a touch selection or handle near the top or bottom edge
 * of the terminal viewport. Negative scrolls upward into history; positive scrolls downward.
 */
export function edgeScrollDelta(
  clientY: number,
  bounds: { top: number; bottom: number },
  cellHeight: number,
): number {
  const band = Math.max(24, cellHeight * 1.5);
  const maxStep = Math.max(12, cellHeight * 1.5);
  if (clientY < bounds.top + band) {
    const ratio = Math.min(1, Math.max(0.15, (bounds.top + band - clientY) / band));
    return -Math.round(maxStep * ratio);
  }
  if (clientY > bounds.bottom - band) {
    const ratio = Math.min(1, Math.max(0.15, (clientY - (bounds.bottom - band)) / band));
    return Math.round(maxStep * ratio);
  }
  return 0;
}

/**
 * Extracts a frozen, browser-selectable plain-text snapshot from the terminal's current buffer
 * (scrollback + visible rows), preserving wrapped lines and unwrapping agent prose where cached.
 */
export function extractNativeSelectText(
  screen: Pick<ScreenRows, "length" | "getLine">,
  cols: number,
  options: { agent?: boolean; assistantTexts?: readonly string[]; maxLines?: number; endRow?: number } = {},
): string {
  const total = Math.min(screen.length, (options.endRow ?? screen.length - 1) + 1);
  if (total <= 0) return "";
  const maxLines = options.maxLines ?? DEFAULT_NATIVE_SELECT_LINES;
  const start = Math.max(0, total - maxLines);
  let lastNonEmpty = start - 1;
  const rows: Array<{ text: string; wrapped: boolean }> = [];
  for (let row = start; row < total; row += 1) {
    const line = screen.getLine(row);
    const wrapped = row > start && line?.isWrapped === true;
    // keep trailing spaces on rows that continue onto the next wrapped row so words stay separated
    const nextWrapped = row + 1 < total && screen.getLine(row + 1)?.isWrapped === true;
    const text = line ? line.translateToString(!nextWrapped) : "";
    rows.push({ text, wrapped });
    if (text.length > 0) lastNonEmpty = row;
  }
  if (lastNonEmpty < start) return "";
  const used = rows.slice(0, lastNonEmpty - start + 1);
  const lines: string[] = [];
  for (const row of used) {
    if (row.wrapped && lines.length > 0) lines[lines.length - 1] += row.text;
    else lines.push(row.text);
  }
  const joined = lines.join("\n");
  return trimCopiedText(options.agent ? unwrapAgentRows(joined, cols, 0, options.assistantTexts ?? []) : joined);
}
