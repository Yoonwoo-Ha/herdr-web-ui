import type { GhosttyTerminal } from "./ghostty/terminal.ts";

/**
 * How tall a terminal row is drawn. xterm makes a row as tall as the Latin font's line, and
 * Hangul fills the height of its line where Latin's lowercase does not: in Menlo's 15px line at
 * 13px a syllable leaves 2.5px to the next row, and Korean lines read crowded. So the row is made
 * as tall as a syllable's ink and a gap of HANGUL_GAP_EM below it, and no taller: a Latin font
 * whose line is already that tall (JetBrains Mono, Noto Sans Mono) keeps its rows as they are.
 */

/** The ink of the terminal's Hangul, Ovis Hangul Mono (Pretendard Variable's Hangul ink ≈ 0.94em, fits generously in 1.2x rows and clears 1.0x): baseline row budget kept at 0.913em. */
export const HANGUL_INK_EM = 0.913;
/** The gap left between two Korean rows: 4.6px at 13px, Menlo's 16.5px row on a 2x screen. */
const HANGUL_GAP_EM = 0.35;
/** xterm counts a row in whole device pixels: a factor a hair above the quotient keeps its floor on the wanted pixel. */
const ROUNDING = 0.001;

/**
 * xterm's lineHeight for a font whose line (as xterm measures it) is `charHeight` px at
 * `fontSize`, on a screen of `ratio` device pixels per CSS pixel: the smallest that makes a row
 * as tall as Hangul's ink and its gap (to the nearest device pixel), and 1 when the font's line
 * already is. When `scale > 1`, scales that baseline row height to whole CSS pixels (e.g. 19px =
 * 38 device px at 2x) so odd row counts keep exact integer CSS row height in cellDimensions without
 * 0.5px DOM/WebGL2 drift on 2x/3x screens.
 */
export function terminalLineHeight(charHeight: number, fontSize: number, ratio: number, scale = 1): number {
  const factor = Number.isFinite(scale) && scale > 1 ? scale : 1;
  if (!(charHeight > 0) || !(fontSize > 0) || !(ratio > 0)) return factor;
  // xterm's own rounding (DomRenderer): the line up to whole device pixels, the row down; the row
  // wanted is the nearest whole device pixel, so a 1x screen gives no more than a 2x one
  const line = Math.ceil(charHeight * ratio);
  const hangul = Math.round((HANGUL_INK_EM + HANGUL_GAP_EM) * fontSize * ratio);
  if (factor === 1) return hangul <= line ? 1 : (hangul + ROUNDING) / line;
  const baseCss = Math.max(line, hangul) / ratio;
  const cssWanted = Math.max(Math.ceil(baseCss), Math.round(baseCss * factor));
  const wanted = Math.max(line, Math.round(cssWanted * ratio));
  return wanted <= line ? 1 : (wanted + ROUNDING) / line;
}

let measure: CanvasRenderingContext2D | null | undefined;
let measureDoc: Document | undefined;
const termScales = new WeakMap<GhosttyTerminal, number>();

/**
 * Sets the terminal's lineHeight for its current font, measured as xterm measures it (a canvas's
 * font bounding box of "W"). Called after every change of the font's family, size or line-height
 * scale; callers that omit `scale` reuse the last scale applied to that terminal. Returns whether
 * `term.options.lineHeight` changed.
 */
export function fitLineHeight(term: GhosttyTerminal, scale?: number): boolean {
  const effectiveScale = scale !== undefined
    ? (Number.isFinite(scale) && scale > 1 ? scale : 1)
    : (termScales.get(term) ?? 1);
  if (scale !== undefined) termScales.set(term, effectiveScale);
  const { fontFamily, fontSize } = term.options;
  if (fontSize === undefined || typeof document === "undefined") return false;
  if (measureDoc !== document) {
    measureDoc = document;
    measure = document.createElement("canvas").getContext("2d");
  }
  if (!measure) {
    if (term.options.lineHeight === effectiveScale) return false;
    term.options.lineHeight = effectiveScale;
    return true;
  }
  measure.font = `${fontSize}px ${fontFamily}`;
  const metrics = measure.measureText("W");
  const rawHeight = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
  // Use the same base as measureChar() even at 1× so increasing the scale never shrinks a row.
  const charHeight = Math.ceil(rawHeight);
  const lineHeight = terminalLineHeight(charHeight, fontSize, window.devicePixelRatio || 1, effectiveScale);
  if (term.options.lineHeight === lineHeight) return false;
  term.options.lineHeight = lineHeight;
  return true;
}
