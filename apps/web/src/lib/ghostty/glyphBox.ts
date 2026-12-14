import { glyphFit, iconScale, oversizedIcon } from "../terminalGlyphs.ts";
import type { GhosttyRun } from "./vt.ts";

/** Nerd Font icons and the like, which a font means to fill one cell (terminalGlyphs.ts oversizedIcon) */
const PRIVATE_USE = /[\ue000-\uf8ff\u{f0000}-\u{ffffd}\u{100000}-\u{10fffd}]/u;
/** Fast code-unit check before running the PUA regex: BMP PUA starts at U+E000 and supplementary PUA uses surrogate pairs (>= 0xD800). */
export const mayBePrivateUse = (glyph: string): boolean => {
  const c = glyph.charCodeAt(0);
  if (c >= 0xd800) return PRIVATE_USE.test(glyph);
  return glyph.length > 1 && PRIVATE_USE.test(glyph);
};
/** a glyph that may come from a face other than the grid's own (a fallback font's ⎿), whose advance is then not one cell */
export const mayMisfit = (glyph: string): boolean => glyph.charCodeAt(0) >= 0x80;
/**
 * How far a narrow glyph's advance may stray from its cell before the glyph is boxed to the cell. The grid's own glyphs
 * stray by its rounding alone (a fraction of a pixel spread over the row's columns); anything more, repeated along a run,
 * carries the rest of the run off the grid.
 */
const MISFIT_PX = 0.1;
/** Powerline's separators run from the top of the row to the bottom: made smaller, a prompt's coloured segments would not join, so they are only narrowed */
const POWERLINE = /^[\ue0b0-\ue0d7]$/u;

type GlyphBox = { kind: "powerline"; scaleX: number } | { kind: "icon"; fontSize: number } | { kind: "wide"; scale: number; stretch: number } | { kind: "cell" };

/** Pre-computed glyph layout box (independent of inherited colour CSS, so fittedCell never runs twice per cell). */
export function glyphBox({ text: glyph, wide }: GhosttyRun["cells"][number], width: number, size: number, cellW: number): GlyphBox | null {
  if (!wide) {
    if (!oversizedIcon(glyph, width, cellW)) return mayMisfit(glyph) && width > 0 && Math.abs(width - cellW) > MISFIT_PX ? { kind: "cell" } : null;
    if (POWERLINE.test(glyph)) return { kind: "powerline", scaleX: cellW / width };
    return { kind: "icon", fontSize: size * iconScale([width], cellW) };
  }
  const fit = glyphFit(2 * cellW - width, width, cellW);
  return fit ? { kind: "wide", scale: fit.scale, stretch: fit.stretch } : { kind: "wide", scale: 1, stretch: 1 };
}
