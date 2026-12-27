import type { ScreenRows } from "../terminalScreen.ts";
import { ghosttyRows } from "./screenRows.ts";
import { GhosttyVt } from "./vt.ts";

/** `text`: the letters of a screen and where its cursor is. `letters`: how many stand on the main screen, without blanks, under so many `empty` rows. */
export interface Painted { text: string; letters: number; empty: number }

/** What shows a full-screen program in place of the main screen. */
const OVER = "\x1b[?1049h";
const rowOf = (screen: ScreenRows, y: number): string => screen.getLine(y)?.translateToString().trimEnd() ?? "";
const lettersIn = (row: string): number => row.replaceAll(/\s/g, "").length;

export function screenText(screen: ScreenRows, rows: number): string {
  return JSON.stringify([Array.from({ length: rows }, (_, row) => rowOf(screen, screen.baseY + row)), screen.cursorX, screen.cursorY]);
}

/** Whether it shows that already. Under a full-screen program stands the main screen, which that text says nothing of. */
export const shows = (vt: GhosttyVt, { text }: Painted): boolean => !vt.alternate() && screenText(ghosttyRows(vt), vt.rows) === text;

/** What an empty terminal of that size shows once `paint` was written to it: the main screen, and a full-screen program's over it. */
export async function readPaint(paint: Uint8Array, cols: number, rows: number): Promise<Painted> {
  const vt = await GhosttyVt.create(cols, rows), all = new TextDecoder().decode(paint), over = all.lastIndexOf(OVER), main = over < 0 ? all.length : over;
  try {
    vt.write(all.slice(0, main));
    const screen = ghosttyRows(vt), each = Array.from({ length: rows }, (_, row) => lettersIn(rowOf(screen, screen.baseY + row))), first = each.findIndex((many) => many > 0);
    vt.write(all.slice(main));
    return { text: screenText(ghosttyRows(vt), rows), letters: each.reduce((sum, many) => sum + many, 0), empty: first < 0 ? rows : first };
  } finally { vt.dispose(); }
}

/**
 * What somebody reads: the letters from the first row that shows on, under so many `empty` rows. `above` and `rest`: how many
 * letters are before them, and from them to the end. `head`: those that all of it begins with.
 */
export interface Place { letters: string; empty: number; above: number; rest: number; head: string }

const lettersOf = (screen: ScreenRows): string[] => Array.from({ length: screen.length }, (_, row) => rowOf(screen, row).replaceAll(/\s/g, ""));
/** Fewer letters than `LEAST` tell no place, and more than `MOST` tell it no better. */
const LEAST = 30, MOST = 50_000, HEAD = 400;

/** null for who follows the newest line. */
export function placeIn(screen: ScreenRows): Place | null {
  if (screen.viewportY >= screen.baseY) return null;
  const rows = lettersOf(screen), all = rows.join(""), above = rows.slice(0, screen.viewportY).join("").length;
  const empty = rows.slice(screen.viewportY).findIndex(Boolean);
  return { letters: all.slice(above, above + MOST), empty: Math.max(0, empty), above, rest: all.length - above, head: all.slice(0, HEAD) };
}

/** For each place in `all`, with how many of its first letters `text` stands there (the Z-function of both in a row). */
function matches(text: string, all: string): Uint32Array {
  const both = `${text}\0${all}`, long = new Uint32Array(both.length);
  for (let i = 1, left = 0, right = 0; i < both.length; i++) {
    let many = i < right ? Math.min(right - i, long[i - left]!) : 0;
    while (i + many < both.length && both.charCodeAt(many) === both.charCodeAt(i + many)) many++;
    long[i] = many;
    if (i + many > right) [left, right] = [i, i + many];
  }
  return long.subarray(text.length + 1);
}

/**
 * The row where that stands now, though its lines are broken in other places; null where it is gone. It is where the text goes on
 * as it did for the longest: what is close to the end may have been drawn anew since. Of places that are alike it is the one as
 * far from the beginning, or from the end where the oldest lines are gone.
 */
export function rowOfPlace(screen: ScreenRows, { letters, empty, above, rest, head }: Place): number | null {
  const rows = lettersOf(screen), all = rows.join(""), long = matches(letters, all);
  // with fewer letters than before the oldest lines are gone, however it begins
  const wanted = all.length >= above + rest && all.startsWith(head) ? above : all.length - rest;
  let best = -1, most = Math.max(1, Math.min(LEAST, letters.length));
  long.forEach((many, at) => {
    if (many < most || (many === most && best >= 0 && Math.abs(at - wanted) >= Math.abs(best - wanted))) return;
    [best, most] = [at, many];
  });
  if (best < 0) return null;
  let end = 0, row = rows.findIndex((row) => (end += row.length) > best);
  for (let left = empty; left > 0 && rows[row - 1] === ""; left--) row--;
  return row;
}

/**
 * Makes room for a paint of the main screen: what it shows is taken away from the end of what stands here, and all before
 * that is above the screen. Both hold the same text, broken in other places, so its letters tell where that is.
 */
export function clearTail(vt: GhosttyVt, { letters, empty }: Painted, resize: (rows: number) => void): void {
  const { rows } = vt;
  vt.write(`\x18\x1b[?1049l\x1b[!p\x1b[${rows};1H`);
  let screen = ghosttyRows(vt), row = screen.length, left = letters;
  while (row > 0 && left > 0) left -= lettersIn(rowOf(screen, --row));
  for (let rest = left < 0 ? 0 : empty; rest > 0 && row > 0 && lettersIn(rowOf(screen, row - 1)) === 0; rest--) row--;
  // the letters of this row that are not in the paint
  let column = 0;
  const line = screen.getLine(row);
  for (let own = -left; line && own > 0;) {
    const cell = line.getCell(column);
    own -= lettersIn(cell?.getChars() ?? "");
    column += cell?.getWidth() || 1;
  }
  // a taller screen takes rows back that are above it
  if (row < screen.baseY) {
    resize(rows + screen.baseY - row);
    screen = ghosttyRows(vt);
  }
  const at = row - screen.baseY, above = column > 0 ? at + 1 : at;
  if (column > 0) vt.write(`\x1b[${at + 1};${column + 1}H\x1b[K`);
  vt.write(`\x1b[${vt.rows};1H${"\n".repeat(Math.max(0, above))}\x1b[H\x1b[2J`);
  if (vt.rows !== rows) resize(rows);
}
