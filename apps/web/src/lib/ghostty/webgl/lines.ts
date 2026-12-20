import { STYLE_STRIKE, STYLE_UNDERLINE_MASK } from "../vt.ts";

/** lines one cell may draw in the WebGL2 layer's line pass; its GPU slot holds this many per column */
export const LINES_PER_CELL = 2;

export type CellLine = "underline" | "strike" | "predicted";
const NONE: readonly CellLine[] = Object.freeze([]);

/**
 * The lines a cell draws over its text: its underline and its strike, as the DOM rows' text-decoration does. A guessed
 * cell (typing drawn ahead of its echo) draws the faint underline of PaneTerminal.css's .ghostty-predicted in place of its
 * own underline, so it never needs more lines than its slot holds.
 */
export function cellLines(flags: number, predicted: boolean): readonly CellLine[] {
  // most cells draw no line: they share one empty list, nothing is allocated for them
  if (!predicted && (flags & (STYLE_UNDERLINE_MASK | STYLE_STRIKE)) === 0) return NONE;
  const lines: CellLine[] = [];
  if (predicted) lines.push("predicted");
  else if (flags & STYLE_UNDERLINE_MASK) lines.push("underline");
  if (flags & STYLE_STRIKE) lines.push("strike");
  return lines;
}

/**
 * Device-pixel vertical position and thickness for a cell decoration line inside a row of `height` device pixels.
 * Underlines sit below descenders and Hangul 받침 (`baseline + max(2, round(2 * dpr))`), clamped within the cell bottom,
 * with crisp 1-device-px thickness.
 */
export function lineGeometry(kind: CellLine, height: number, baseline: number, dpr: number): { readonly y: number; readonly thickness: number } {
  if (kind === "strike") {
    const thickness = Math.max(1, Math.round(dpr));
    return { y: Math.min(Math.max(0, height - thickness), Math.round(height / 2)), thickness };
  }
  const thickness = kind === "underline" ? 1 : Math.max(1, Math.round(dpr));
  const offset = Math.max(2, Math.round(2 * dpr));
  return { y: Math.min(Math.max(0, height - thickness), baseline + offset), thickness };
}
