/**
 * Box-drawing, block and Powerline separator characters: the renderer keeps their colour as written,
 * since each is part of a drawing whose colour meets the next one's (src/lib/ghostty/renderer.ts).
 */

/** Powerline's separators, U+E0B0-E0B7: filled and outlined arrows, filled and outlined half circles. */
const POWERLINE_FIRST = 0xe0b0;
const POWERLINE_LAST = 0xe0b7;
/** U+2571-2573, the diagonals, are the box-drawing block's only characters that are not lines on the cell's grid. */
const DIAGONAL_FIRST = 0x2571;
const DIAGONAL_LAST = 0x2573;

export function isBoxGlyph(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (code >= POWERLINE_FIRST && code <= POWERLINE_LAST) return true;
  if (code >= 0x2580 && code <= 0x259f) return true;
  return code >= 0x2500 && code <= 0x257f && (code < DIAGONAL_FIRST || code > DIAGONAL_LAST);
}
