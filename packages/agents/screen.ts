/** What the agents' folders share for reading a screen. */
import type { Agent, Asked, Screen } from "./agent.ts";

/** The screen's lines without colours and without the spaces at their ends. */
export const linesOf = (screen: Screen): string[] => Bun.stripANSI(screen).split(/\r?\n/).map((line) => line.trimEnd());

/** `Agent.turn` of one that says in a line like `works` that it works, with `(1m 5s · …)` at its end, and in one like `stopped` that it was stopped. */
export const turnOn = (works: RegExp, stopped: RegExp, open?: (screen: Screen) => boolean): NonNullable<Agent["turn"]> => (screen) => {
  const lines = linesOf(screen), [, hours = 0, minutes = 0, seconds] = /.*\([^()]*?(?:(\d+)h )?(?:(\d+)m )?(\d+)s\b[^()]*\)(?!…)/.exec(lines.findLast((line) => works.test(line)) ?? "") ?? [];
  return { seconds: seconds === undefined ? null : (Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds), stops: lines.filter((line) => stopped.test(line)).length, ...open && { open: open(screen) } };
};

/**
 * `Agent.steady` of one that says in a line like `works` that it works, behind a sign that turns and with `(1m 5s · ↓ 9 tokens)`
 * at its end: without the sign, the time and the number of tokens. All else of the line stays, as its words may be about
 * anything: "✻ Reviewing PR #12…".
 */
export const steadyOn = (works: RegExp): NonNullable<Agent["steady"]> => (screen) => {
  const lines = linesOf(screen), at = lines.findLastIndex((line) => works.test(line)), line = lines[at];
  return line === undefined ? screen : lines.with(at, line.replace(/^\S+/, "").replace(/\([^()]*\)$/, (end) => end.replace(/(?:\d+h )?(?:\d+m )?\d+s\b|\d[\d.]*k?(?= tokens\b)/g, ""))).join("\n");
};

/** Whether a line like `words` stands on it, as `Agent.compacts` of one that says so in a line of its own. */
export const says = (words: RegExp) => (screen: Screen): boolean => linesOf(screen).some((line) => words.test(line));

/**
 * What stands under the last `head` a program has put up, where nobody has said anything there; null where somebody has.
 * `prompt` is how a line begins on which somebody did, or that came of it. The program's own line begins so too.
 */
export function unsaidUnder(terminal: string, head: RegExp, prompt: RegExp): string | null {
  const lines = linesOf(terminal), at = lines.findLastIndex((line) => head.test(line)), since = lines.slice(at);
  return at >= 0 && since.filter((line) => prompt.test(line)).length <= 1 ? since.join("\n") : null;
}

const characters = (text: string): string[] => Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment);

/** `line` as far as column `columns`: a Hangul syllable takes two. */
export function upTo(line: string, columns: number): string {
  if (Bun.stringWidth(line) <= columns) return line;
  let width = 0, kept = "";
  for (const char of characters(line)) {
    width += Bun.stringWidth(char);
    if (width > columns) break;
    kept += char;
  }
  return kept.trimEnd();
}

/** `line` up to column `columns`, and the rest. */
export function parted(line: string, columns: number): [string, string] {
  let width = 0, at = 0;
  for (const char of characters(line)) {
    if (width >= columns) break;
    width += Bun.stringWidth(char);
    at += char.length;
  }
  return [line.slice(0, at), line.slice(at)];
}

/**
 * Lines a terminal wrapped, as one. It wraps at a space, but breaks a word that is longer than `columns` where the line is
 * full: no space stood there.
 */
export function joined(lines: readonly string[], columns = Infinity): string {
  let text = "", full = false;
  for (const line of lines.map((line) => line.trim()).filter(Boolean)) {
    const broken = full && Bun.stringWidth(text.split(" ").at(-1)! + line.split(" ")[0]!) > columns;
    text += text && !broken ? ` ${line}` : line;
    full = Bun.stringWidth(line) >= columns;
  }
  return text;
}

/** The point of a list, a heading or the row of a table, and what opens and closes code. */
const POINT = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+(?=\S)/, HEADING = /^\s*#{1,6} /, TABLE = /^\s*\|/, FENCE = /^\s*```/;
/** What the points of one list have in common. */
const mark = (line: string): string | undefined => POINT.exec(line)?.[0].replace(/\d+/, "1").trim();
/**
 * The same for paragraphs an agent wrote as Markdown: each line of code is one still, as is each point of a list, a heading
 * and the row of a table. A line wrapped before a dash or a number looks like such a point, but there the line above it had
 * no room for more, and is none itself.
 */
export function asProse(paragraphs: readonly (readonly string[])[], columns: number): string {
  const lines = paragraphs.flatMap((part) => [...part, ""]), edge = Math.min(...lines.filter((line) => line.trim()).map((line) => line.search(/\S/)));
  const parts: string[][] = [];
  let code = false, last = "";
  for (const line of lines.map((line) => line.slice(edge))) {
    const room = Bun.stringWidth(last) + 1 + Bun.stringWidth(line.trim().split(" ")[0]!) < columns;
    const begins = room ? POINT.test(line) || TABLE.test(line) || HEADING.test(line) || HEADING.test(last) : mark(line) !== undefined && mark(line) === mark(parts.at(-1)?.[0] ?? "");
    if (parts.length > 0 && !code && last && line && !FENCE.test(last) && !FENCE.test(line) && !begins) parts.at(-1)!.push(line);
    else parts.push([line]);
    if (FENCE.test(line)) code = !code;
    last = line;
  }
  return parts.map((part) => /^\s*/.exec(part[0]!)![0] + joined(part, columns)).join("\n").trimEnd();
}

/** Lines a terminal wrapped at `columns`, as they were before: a line goes on where the next one's first word had no room. */
export function unwrapped(lines: readonly string[], columns: number): string[] {
  const whole: string[] = [];
  let last = "";
  for (const line of lines.map((line) => line.trim())) {
    const width = Bun.stringWidth(last), word = line.split(" ")[0]!;
    if (whole.length > 0 && width + 1 + Bun.stringWidth(word) > columns) whole.push(whole.pop()! + joined([last, line], columns).slice(last.length));
    else whole.push(line);
    last = line;
  }
  return whole;
}

/** What of `text` follows these lines of it, wrapped anywhere: within a line every space counts. null where they are not its beginning. */
function restOf(lines: readonly string[], text: string): string | null {
  let rest = text.replace(/\s+/g, " ").trim();
  for (const line of lines) {
    const words = line.replace(/\s+/g, " ").trim();
    if (!rest.startsWith(words)) return null;
    rest = rest.slice(words.length).trimStart();
  }
  return rest;
}

/** Whether these lines are `text`. */
export const showsText = (lines: readonly string[], text: string): boolean => restOf(lines, text) === "";
/** Whether they are what is left of `text` while it is taken out from its end. */
export const beginsText = (lines: readonly string[], text: string): boolean => lines.some((line) => line.trim()) && restOf(lines, text) !== null;

/** Lines parted where one is empty. */
export function paragraphs(lines: readonly string[]): string[][] {
  const parts: string[][] = [[]];
  for (const line of lines) if (line.trim()) parts.at(-1)!.push(line); else if (parts.at(-1)!.length > 0) parts.push([]);
  return parts.filter((part) => part.length > 0);
}

/** An answer of a list: its words behind the number, the lines under them, the column all of them begin in, and the line of the block that it stands `at`: the one with the pointer is the one that the keys are on. */
export interface Row { label: string; more: string[]; indent: number; at: number }

/** Rows under each other, `1.` first, their pointer blanked; a line under one is its own when it is indented as its words are. */
export function numbered(block: readonly string[]): Row[] | null {
  const rows: Row[] = [];
  let indent = 0;
  for (const [at, line] of block.entries()) {
    const [, before, number, words] = /^( *(\d+)\. +)(\S.*)$/.exec(line) ?? [];
    if (words && Number(number) === rows.length + 1 && (rows.length === 0 || before!.length === indent)) {
      indent = before!.length;
      rows.push({ label: words, more: [], indent, at });
    } else if (rows.length > 0 && line.slice(0, indent).trim() === "") rows.at(-1)!.more.push(line.slice(indent));
    else return null;
  }
  return rows;
}

/** Lines without the indent they share. */
export function dedented(lines: readonly string[]): string {
  const indent = Math.min(...lines.map((line) => line.search(/\S/)));
  return lines.map((line) => line.slice(indent)).join("\n");
}

/** `color`, and `back` behind it, as the terminal was told them; empty for its own. */
export interface Cell { char: string; bold: boolean; dim: boolean; italic: boolean; inverse: boolean; color: string; back: string }

/** How many tabs stand in a row, how many before the one that is shown, and its name, which only its colours tell, or else that it is bold; null where none is. */
export function tabsIn(row: readonly Cell[]): { before: number; all: number; name: string } | null {
  const own = row.findIndex(({ inverse, back }) => inverse || back !== row[0]!.back), shown = own < 0 ? row.findIndex(({ bold }) => bold) : own;
  const names = (cells: readonly Cell[]): string[] => cells.map(({ char }) => char).join("").split(/ {2,}/).flatMap((name) => name.trim() || []), before = names(row.slice(0, shown)).length, all = names(row);
  return shown < 0 ? null : { before, all: all.length, name: all[before] ?? "" };
}

/** Which of `all` questions the one at `at` is, from 1 on. One alone has no place, nor has what stands behind the last. */
export const placed = (at: number, all: number): { place?: string } => all > 1 && at > 0 && at <= all ? { place: `${at}/${all}` } : {};

/** A dialog that nobody can read: the person is told that there is one, and answers it key by key. */
export const UNREADABLE: Asked = { text: "", about: null, options: [], many: false, write: false };

/** Behind what stands under an answer, where that may go on: nobody can read here all that it allows. */
export const MORE = " It may allow more than you see here. Answer it in the terminal.";
/**
 * Its answers with what stands under each now. One with words that its program shows at the pointer alone has an id of its own while they stand there: only who has seen them can give it,
 * and nobody from a card that has not all of them.
 */
export const answersOf = ({ options, under = {}, ours = [] }: Asked): Asked["options"] => options.map((option) => {
  const detail = under[option.id];
  return detail === undefined ? option : { ...option, detail, ...!ours.some((own) => own === detail) && { id: `${option.id} ${Bun.hash(detail).toString(36)}` }, ...detail.endsWith(MORE) && { away: true } };
});

/** The look at all answers before several of them go. */
export const SENDS = { text: "Submit these answers?", sends: true, many: false, write: false } as const;

/** A line's characters with the styles that tell a program's own words from typed ones. */
export function cells(line: string): Cell[] {
  let bold = false, dim = false, italic = false, inverse = false, color = "", back = "";
  return line.split("\x1b[").flatMap((part, index) => {
    const end = index === 0 ? 0 : part.indexOf("m") + 1;
    const codes = end === 0 ? [] : part.slice(0, end - 1).split(/[;:]/).map(Number);
    for (let at = 0; at < codes.length; at++) {
      const code = codes[at]!;
      if (code === 0) {
        bold = dim = italic = inverse = false;
        color = back = "";
      }
      else if (code === 1) bold = true;
      else if (code === 2) dim = true;
      else if (code === 22) bold = dim = false;
      else if (code === 3 || code === 23) italic = code === 3;
      else if (code === 7 || code === 27) inverse = code === 7;
      else if (code === 38 || code === 48 || code === 58) {
        const end = at + (codes[at + 1] === 5 ? 2 : 4);
        if (code === 38) color = codes.slice(at, end + 1).join(";");
        else if (code === 48) back = codes.slice(at, end + 1).join(";");
        at = end;
      }
      else if ((code >= 30 && code <= 39) || (code >= 90 && code <= 97)) color = code === 39 ? "" : String(code);
      else if ((code >= 40 && code <= 49) || (code >= 100 && code <= 107)) back = code === 49 ? "" : String(code);
    }
    return characters(part.slice(end)).map((char) => ({ char, bold, dim, italic, inverse, color, back }));
  });
}

/** No list has less room than this for a name. */
const CUT = 16;
/**
 * Whether a list means the command `name` where it shows this, or one that goes on from it and is not `isWhole`. A name without room is cut, at its end or in its
 * midst, and by some without a sign: as no search by letters finds a shorter one than was asked for, a long beginning is that one too.
 */
export function isNamed(shown: string, name: string, isWhole: boolean): boolean {
  const [head = "", tail] = shown.normalize("NFC").split("…");
  return [name, name.toLowerCase()].map((one) => one.normalize("NFC")).some((one) => tail === undefined ? one === head || (!isWhole && head.startsWith(one)) || (head.length >= CUT && one.startsWith(head)) : (!isWhole && head.startsWith(one)) || (head !== "" && one.startsWith(head) && one.endsWith(tail)));
}

/** The colours under the last rule across the screen, where a program that takes messages between two of them says what its keys do. `part`: what of a line is the program's, where something may stand beside that. */
export function colorsUnder(screen: Screen, part: (line: string) => readonly Cell[] = cells): ReadonlySet<string> {
  const lines = screen.split(/\r?\n/), end = lines.findLastIndex((line) => /^─{8,}/.test(Bun.stripANSI(line)));
  return new Set(lines.slice(end + 1).flatMap((line) => part(line)).flatMap(({ char, color }) => char.trim() && color ? [color] : []));
}
