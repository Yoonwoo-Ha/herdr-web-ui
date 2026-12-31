import type { ScreenCell, ScreenRows } from "../terminalScreen.ts";
import type { ILink, ILinkProvider } from "./types.ts";

/*
 * herdr-core paints a screen anew, for whoever comes to it, without the OSC 8 targets in it (herdrdev/herdr-core#460):
 * of `[the page](https://a.example)` only the coloured words `the page` are left. Where they lead stands in what the
 * agent said. Words are such a link only where they are set apart from their row as one, and what is beside them there
 * is beside them in the message too: the same words elsewhere are no link, and neither is code in another colour.
 */

const LINK = /\[((?:[^[\]\\\n]|\\.){1,300})\]\((https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)(?:[ \t]+"[^"\n]*")?\)/gi;
/** Rows that the words of one link are looked for in, above and below. */
const MOST_ROWS = 3;
/** Letters beside a link that are compared. */
const BESIDE = 12;

/** Without blanks, which a break of the line changes, and the signs of Markdown. */
const words = (text: string): string => text.replace(/[\s*_`~\\]/g, "");
const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, "");

interface Said { uri: string; before: string; after: string }
const read = new WeakMap<readonly string[], Map<string, Said[]>>();
/** The links in what was said, by their words. */
function linksIn(said: readonly string[]): Map<string, Said[]> {
  let links = read.get(said);
  if (links) return links;
  read.set(said, links = new Map());
  for (const line of said.flatMap((text) => text.split("\n"))) {
    if (!line.includes("](")) continue;
    // other links in the line show their words alone
    const shown = (part: string): string => letters(part.replace(LINK, "$1"));
    for (const { 0: { length }, 1: label, 2: uri, index } of line.matchAll(LINK)) {
      // a picture
      if (line[index - 1] === "!") continue;
      const key = words(label!), one = { uri: uri!, before: shown(line.slice(0, index)), after: shown(line.slice(index + length)) };
      if (key) links.set(key, [...links.get(key) ?? [], one]);
    }
  }
  return links;
}

interface Run { y: number; start: number; end: number; look: string; text: string; before: string; after: string }

/** By what a link is set apart: its colour, or a line under it. "" with neither, and where its target is there. */
function lookOf(cell: ScreenCell): string {
  const line = cell.isUnderline() !== 0;
  return cell.isFgDefault() && !line ? "" : `${cell.isFgRGB()} ${cell.getFgColor()} ${line}`;
}
function runsOf(rows: ScreenRows, y: number): Run[] {
  const line = rows.getLine(y), runs: Run[] = [];
  if (!line) return runs;
  let start = 0, look = "";
  const cell = rows.getNullCell();
  for (let x = 0; x <= line.length; x++) {
    const now = x < line.length ? line.getCell(x, cell) : undefined;
    // the second half of a wide letter
    if (now?.getWidth() === 0) continue;
    const next = now && !line.hyperlink?.(x) ? lookOf(now) : "";
    if (next === look) continue;
    const text = look && line.translateToString(false, start, x);
    if (text.trim()) runs.push({ y, start, end: x, look, text, before: line.translateToString(false, 0, start), after: line.translateToString(true, x) });
    start = x;
    look = next;
  }
  return runs;
}

/** How many of the letters beside the words on the screen are there in the message too; null where those are others. */
function beside(row: string, said: string, end: boolean): number | null {
  for (let count = Math.min(BESIDE, row.length); count > 0; count--) {
    if (said.includes(end ? row.slice(-count) : row.slice(0, count))) return count > 1 || row.length === 1 ? count : null;
  }
  return row ? null : 0;
}

/** Where the words of these runs lead; null where nothing was said of it, or it may be one of several. */
function targetOf(runs: readonly Run[], links: Map<string, Said[]>): string | null {
  const found = links.get(words(runs.map(({ text }) => text).join(""))), before = letters(runs[0]!.before), after = letters(runs.at(-1)!.after);
  let best = -1, uri: string | null = null;
  for (const one of found ?? []) {
    const left = beside(before, one.before, true), right = beside(after, one.after, false);
    if (left === null || right === null || left + right < best) continue;
    uri = left + right === best && uri !== one.uri ? null : one.uri;
    best = left + right;
  }
  return uri;
}

/** The links of row `y` (1-based) by their words, and whether other words there look like one. */
export function labelLinksAt(rows: ScreenRows, y: number, said: readonly string[], activate: (event: MouseEvent, uri: string) => void): { links: ILink[]; unknown: boolean } {
  const links: ILink[] = [], known = linksIn(said);
  let unknown = false;
  for (const run of runsOf(rows, y - 1)) {
    // an agent breaks its lines itself, so no row says that it goes on
    const above: Run[] = [], below: Run[] = [];
    for (let first = run; above.length < MOST_ROWS && !first.before.trim();) {
      const last = runsOf(rows, first.y - 1).at(-1);
      if (!last || last.look !== run.look || last.after.trim()) break;
      above.unshift(first = last);
    }
    for (let last = run; below.length < MOST_ROWS && !last.after.trim();) {
      const [first] = runsOf(rows, last.y + 1);
      if (!first || first.look !== run.look || first.before.trim()) break;
      below.push(last = first);
    }
    let uri: string | null = null;
    for (let up = 0; up <= above.length && uri === null; up++) {
      for (let down = 0; down <= below.length && uri === null; down++) uri = targetOf([...above.slice(above.length - up), run, ...below.slice(0, down)], known);
    }
    if (uri === null) { unknown = true; continue; }
    const target = uri;
    links.push({ range: { start: { x: run.start + 1, y }, end: { x: run.end, y } }, text: target, activate: (event) => activate(event, target) });
  }
  return { links, unknown };
}

/** `ask`: words may be a link that nobody has told of yet. */
export function labelLinkProvider(rows: () => ScreenRows, said: () => readonly string[], ask: () => void, activate: (event: MouseEvent, uri: string) => void): ILinkProvider {
  return { provideLinks: (y, callback) => {
    const { links, unknown } = labelLinksAt(rows(), y, said(), activate);
    callback(links);
    if (unknown) ask();
  } };
}
