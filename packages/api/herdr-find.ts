import * as z from "zod/mini";
import type { Find, Found, Lined, Lines } from "../wire/old-lines.ts";

const Scrolled = z.object({ pane: z.object({ scroll: z.object({ offset_from_bottom: z.number(), max_offset_from_bottom: z.number(), viewport_rows: z.number() }) }) });
const Selection = z.object({ text: z.string() });

interface Cell { row: number; col: number }
interface Place { line: number; index: number }
const before = (one: Place, other: Place): boolean => one.line < other.line || (one.line === other.line && one.index < other.index);

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** The cell of the letter at `index` in a line that begins at 0, 0 and is broken where the row is full. `to`: where that letter ends in the line. */
function cellOf(line: string, index: number, columns: number): Cell & { to: number } {
  let row = 0, col = 0, to = 0;
  for (const { segment, index: at } of letters.segment(line)) {
    const width = Bun.stringWidth(segment);
    if (col + width > columns) { row++; col = 0; }
    to = at + segment.length;
    if (to > index) break;
    col += width;
  }
  return { row, col, to };
}
const rowsOf = (line: string, columns: number): number => line.length * 2 <= columns ? 1 : cellOf(line, line.length - 1, columns).row + 1;

/** How far down a pane shows its lines, once it has gone `by` so many, and what stands in some of them. */
export async function lines(ask: (method: string, params: object) => Promise<unknown>, pane_id: string, { by, read }: Lines): Promise<Lined> {
  const showsAt = async (method: string, more = {}) => Scrolled.parse(await ask(method, { pane_id, ...more })).pane.scroll;
  // before the text: what somebody scrolls after they have marked it is not part of that
  let now = await showsAt("pane.get");
  const text = read && Selection.parse(await ask("pane.selection.read", { pane_id, anchor: read.start, cursor: read.end })).text;
  // from where it is by now: herdr counts from the newest line, and a program that prints has pushed all others up
  if (by) now = await showsAt("pane.scroll", { offset_from_bottom: Math.max(0, Math.min(now.max_offset_from_bottom, now.offset_from_bottom - by)) });
  return { behind: now.offset_from_bottom, above: now.max_offset_from_bottom, ...text !== undefined && { text } };
}

/**
 * Finds a text in all lines herdr has of a pane, and has it show them there. herdr has a search of its own, which keeps it
 * from everything else for 70 ms in 4,000 lines and gives up when the program prints meanwhile. All those lines it hands out in 2 ms.
 */
export async function find(ask: (method: string, params: object) => Promise<unknown>, pane_id: string, { text, to, from, columns }: Find): Promise<Found> {
  const view = (answer: unknown) => {
    const { offset_from_bottom: behind, max_offset_from_bottom: above, viewport_rows: rows } = Scrolled.parse(answer).pane.scroll;
    return { behind, above, rows, top: above - behind };
  };
  const look = async () => view(await ask("pane.get", { pane_id })), scroll = async (up: number) => view(await ask("pane.scroll", { pane_id, offset_from_bottom: up }));
  const textOf = async (anchor: Cell, cursor: Cell): Promise<string> => Selection.parse(await ask("pane.selection.read", { pane_id, anchor, cursor })).text;
  if (text === null) return { total: 0, at: null, behind: (await scroll(0)).behind };
  const wanted = new RegExp(RegExp.escape(text), /\p{Lu}/u.test(text) ? "gu" : "giu");

  const began = await look();
  // once more where the program printed over the place meanwhile
  for (let tries = 3; tries > 0; tries--) {
    const now = await look(), last = now.above + now.rows - 1;
    /** The lines from a row on. One that was broken into several rows is one. */
    const linesFrom = async (row: number): Promise<string[]> => row > last ? [] : (await textOf({ row, col: 0 }, { row: last, col: columns - 1 })).split("\n");
    const lines = await linesFrom(0);
    /** Where a row begins: its line may have begun above it. */
    const placeOf = async (row: number): Promise<Place> => {
      const rest = await linesFrom(row), line = lines.length - rest.length;
      return { line, index: (lines[line] ?? "").length - (rest[0] ?? "").length };
    };
    const start: Place = from ?? (to === "up" ? now.behind ? await placeOf(now.top + now.rows) : { line: lines.length, index: 0 } : await placeOf(now.top).then(({ line, index }) => ({ line, index: index - 1 })));

    // the next one from there; else the first one from the other end
    let total = 0, next: (Place & { length: number; number: number }) | undefined, first: typeof next, newest: typeof next;
    for (const [line, words] of lines.entries()) for (const { index, 0: { length } } of words.matchAll(wanted)) {
      newest = { line, index, length, number: ++total };
      first ??= newest;
      if (to === "up" ? before(newest, start) : !next && before(start, newest)) next = newest;
    }
    const place = next ?? (to === "up" ? newest : first);
    if (!place) return { total: 0, at: null, behind: now.behind };

    // the row its line begins in: by the letters of those above, and herdr tells how far that is off
    const words = lines[place.line]!;
    let row = lines.slice(0, place.line).reduce((rows, line) => rows + rowsOf(line, columns), 0), stands = false;
    for (let tries = 8; tries > 0 && !stands; tries--) {
      // both at once: the last rows may be printed only now, and count then
      const [all, rest] = await Promise.all([linesFrom(0), linesFrom(Math.max(0, row))]), off = rest.length - (all.length - place.line);
      if (off) row += off;
      else if (rest[0] === words) stands = true;
      else if (words.endsWith(rest[0] ?? "")) row--; // within the line, which takes several
      else break;
    }
    if (!stands) continue;
    const [head, { to: after, ...end }] = [place.index, place.index + place.length - 1].map((index) => { const { row: down, col, to } = cellOf(words, index, columns); return { row: row + down, col, to }; }) as [Cell, Cell & { to: number }];
    // in the middle, unless it shows already below what may lie over the first rows
    // and of one that takes more rows than there are, the first
    const rows = Math.min(end.row - head.row + 1, now.rows), shows = ({ top, rows: all }: typeof now, over = 0): boolean => head.row >= top + over && head.row + rows <= top + all;
    let there = await look(), fits = shows(there, 3);
    // herdr counts from the last row, which goes on while the program prints
    for (let tries = 5; tries > 0 && !fits; tries--) {
      there = await scroll(Math.max(0, there.above - Math.max(0, head.row - ((there.rows - rows) >> 1))));
      fits = shows(there);
    }
    // the line up to there: something else by now, or in a terminal that somebody has made wider or narrower
    if (!fits || (await textOf({ row, col: 0 }, end)).trimEnd() !== words.slice(0, after).trimEnd()) continue;
    const shown = ({ row, col }: Cell): Cell => ({ row: row - there.top, col });
    return { total, at: { number: place.number, line: place.line, index: place.index, start: shown(head), end: shown(end) }, behind: there.behind };
  }
  // nobody asked for the place it stopped at: back to the lines that showed
  const now = await look(), back = began.behind && began.behind + now.above - began.above;
  if (now.behind !== back) await scroll(back);
  throw new Error("The program prints over what was found");
}
