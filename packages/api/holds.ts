import type { Agent } from "../agents/agent.ts";
import { cells } from "../agents/screen.ts";
import type { Look } from "./questions.ts";

/** What it says, wrapped or not: without blanks, the lines of boxes, and what a terminal draws in its own way. */
export const squeezed = (text: string): string => Bun.stripANSI(text).normalize("NFC").replace(/[^\p{L}\p{N}!-~]+/gu, "");
/** Its words without what parts them: a line wraps them as it likes. */
export const bare = (text: string): string => text.normalize("NFC").replace(/\s+/g, "");
/** Words as they were written, where a tab may stand as `^I`, on one row or two. */
const plain = (text: string): string => text.normalize("NFC").replace(/\^\s*I/g, " ");
/** Its letters and digits alone, which every program draws as they are. */
export const letters = (text: string): string => plain(text).replace(/[^\p{L}\p{N}]+/gu, "");
/** The same with its signs, for words of few letters: as far as a keyboard has them, but without those that a program may change in a path. Gemini puts an "@" before one, and a "\" before a blank in it. */
const signed = (text: string): string => squeezed(plain(text)).replace(/[@'"`\\]/g, "");

/** What tells such words again: their letters, or all their signs where they have none. */
const telling = (words: string): ((text: string) => string) => letters(words) ? letters : bare;

/** What stands in a line for a long paste, `[paste #1 +30 lines]`. */
const FOLDED = /^\[paste[^[\]]*\](?:\s*#\d+)?$/i;
/** What stands there for a picture that was taken in, `[Image #1]`. */
const PICTURE = /\[(?:image|svg|pdf|video|audio|file)\b[^[\]]*\]/gi;
/** No program folds one row of fewer signs. */
const FOLDS = 100;
/** By so many rows of their end, or so many letters, words are known where a line has no room for the others. */
const ENDS = 3, MANY = 40;
/** With fewer letters than this their signs tell words too: `a != b` is not `a = b`. */
const FEW = 6;

/** Whether that sign is one for these words. Each program has so many blanks for a tab, and counts a sign of two units as one or two. */
function counts(sign: string, words: string): boolean {
  // "~3 lines" are those between the empty ones around them
  const [, many = "", what] = /(\d+) ?(line|char)/i.exec(sign) ?? [], text = sign.includes("~") ? words.trim() : words, rows = text.split("\n").length;
  if (!what) return rows === 1 && text.length > FOLDS;
  if (/line/i.test(what)) return Number(many) === rows;
  return (text.includes("\t") ? [1, 2, 3, 4, 8] : [0]).flatMap((blanks) => { const all = text.replaceAll("\t", " ".repeat(blanks)); return [all.length, Array.from(all).length, all.normalize("NFC").length]; }).includes(Number(many));
}

/** Whether a line that reads so is the sign for one of these texts; undefined where it is that of no paste. A narrow pane breaks a sign at a blank, or within a word. */
function folds(line: string, ...texts: readonly string[]): boolean | undefined {
  const signs = [" ", ""].map((blank) => line.replace(/\s*\n\s*/g, blank)).filter((sign) => FOLDED.test(sign));
  return signs.length > 0 ? signs.some((sign) => texts.some((text) => counts(sign, text))) : undefined;
}

/** What makes something else of a message that it stands before: a command for the shell, for the agent or for Python, a note, or work for Devin's cloud. No other sign does, and nobody has seen how each program draws all of them. */
const turnsIn = (text: string): string => text.replace(/[^!&/$#]+/g, "");
/** Whether as many of those stand before the first letter in sight as these words have there, and not one more. The rows over it may be out of sight. */
function begins(line: string, words: string): boolean {
  const here = turnsIn(/^[^\p{L}\p{N}]*/u.exec(plain(line))![0]);
  let hidden = letters(words).length - letters(line).length;
  for (const [, signs = "", part = ""] of plain(words).matchAll(/([^\p{L}\p{N}]*)([\p{L}\p{N}]+|$)/gu)) {
    if (hidden < part.length || part === "") return (hidden > 0 ? "" : turnsIn(signs)).endsWith(here);
    hidden -= part.length;
  }
  return false;
}
/** Whether what stands there is all of these words. */
const isAll = (typed: string, words: string): boolean => letters(typed) === letters(words) && (letters(words).length < FEW ? signed(typed) === signed(words) : begins(typed, words));

/** A path that somebody wrote, and how the name of a picture ends. */
const PATH = /^\s*\S*[\\/]/, NAMED = /\.(?:png|jpe?g|gif|webp|bmp|heic|svg|pdf)["'`]?\s*$/i;
/** In the place of a path that was taken out. No control character is ever typed. */
const GONE = "\0";
/** Whether a sign stands there for each path that does not, and the rest as it was: a program takes a picture out of a paste, and folds what is left where that is long. */
function pictured(typed: string, words: string, paths: readonly string[]): boolean {
  const here = letters(typed), signs = (text: string): number => text.match(PICTURE)?.length ?? 0, others = typed.replace(PICTURE, " ").trim(), isFolded = folds(others) !== undefined;
  // besides the files that go along it may take one that somebody wrote, with blanks where that has a row to itself. What a folded
  // text has nobody sees: only a picture counts there. Part by part, as a pattern for all of them takes seconds for a picture as text
  return signs(typed) > 0 && [/\n/, /\s+/, null].some((parts) => {
    const own = parts === null ? [] : words.split(parts).filter((part) => PATH.test(part) && (!isFolded || NAMED.test(part)));
    let rest = words, taken = 0;
    for (const path of [...paths, ...own]) if (!here.includes(letters(path)) && rest.includes(path)) { rest = rest.replace(path, GONE); taken++; }
    // a sign that somebody wrote themselves is one of their words
    if (taken === 0 || signs(typed) !== taken + (isFolded ? 0 : signs(words))) return false;
    if (!isFolded) return isAll(others, rest.replace(PICTURE, " "));
    // no recording tells whether a row that had nothing but the path goes with it
    const whole = rest.split("\n").filter((row) => !row.includes(GONE) || row.replaceAll(GONE, "").trim()).join("\n");
    return folds(others, rest.replaceAll(GONE, ""), whole.replaceAll(GONE, "")) === true;
  });
}

/**
 * Whether the line of an agent that reads so holds these words and nothing else. Their letters tell it: where a row ends, and
 * what is drawn for most other signs, is each program's own. `paths`: those of the files that go along, as the words have them.
 * `isWhole`: no row of it is out of sight, and so their end alone is not enough.
 */
export function holds(line: string, words: string, paths: readonly string[] = [], isWhole = false): boolean {
  const typed = line.trim(), of = telling(typed);
  if (typed === "") return false;
  return isAll(typed, words) || (folds(typed, words) ?? (pictured(typed, words, paths) || !isWhole && of(words).endsWith(of(typed)) && begins(typed, words) && (typed.split("\n").length >= ENDS || letters(typed).length >= MANY)));
}

/** The signs behind the last letter; looked for from where some begin only, as a long row of them would take seconds. */
const closing = (text: string): string => bare(/(?<![^\p{L}\p{N}])[^\p{L}\p{N}]*$/u.exec(plain(text))![0]);
/** Whether these signs stand behind the last letter, and no other ones that a keyboard has; without a letter in sight some of them may be out of sight too. */
function endsIn(typed: string, words: string): boolean {
  const all = signed(closing(words)), here = signed(closing(typed));
  return letters(typed) ? here === all : all.endsWith(here);
}
/** The line of an agent that takes a skill from a list has room for so many rows at least, the empty ones around its words among them: with fewer all of it is in sight. */
const ROOM = 8;
/** Whether its end alone is in sight, and as much of that as anywhere else: empty rows do not tell what stands over them. */
const isEnd = (line: string): boolean => line.split("\n").length >= ROOM && (line.trimStart().split("\n").length > ENDS || letters(line).length >= MANY);
/** What `holds` tells, of words that went in one after the other, as these pastes. */
export function holdsAll(line: string, pastes: readonly string[]): boolean {
  // where the last one has no letter only its signs tell that nobody else typed one there
  const typed = line.trim(), signs = typed.match(/\[[^[\]]+\]/g) ?? [], isCut = isEnd(line), isIn = letters(pastes.at(-1) ?? "") !== "" || endsIn(typed, pastes.join(" "));
  // from the end, as the last ones are those in sight. `behind`: what stands there of the pastes behind these, as it is drawn. Behind the sign of the last one nothing may stand
  const ends = (seen: string, here: string, left: readonly string[], behind: string): boolean => left.length === 0 ? isAll(seen, behind)
    : [...new Map([...isIn || behind ? [left.at(-1)!] : [], ...signs.filter((sign) => (behind || typed.endsWith(sign)) && folds(sign, left.at(-1)!))].map((one) => [letters(one), one]))].some(([own, one]) => (here.endsWith(own) && ends(seen, here.slice(0, here.length - own.length), left.slice(0, -1), `${one} ${behind}`)) || (isCut && own.endsWith(here) && begins(seen, `${one} ${behind}`)));
  // the first row in sight may begin within a sign
  return [typed, ...isCut ? [typed.replace(/^[^[\]]*\]/, "")] : []].some((seen) => ends(seen, letters(seen), pastes, ""));
}

/** The letters of these rows, each with how it looks: "" for the terminal's own look. */
const drawnIn = (rows: readonly string[], of: (text: string) => string): { sign: string; look: string }[] => rows.flatMap(cells).flatMap(({ char, dim, italic, inverse, color }) =>
  of(char).split("").map((sign) => ({ sign, look: dim || italic || inverse || color ? `${dim} ${italic} ${inverse} ${color}` : "" })));

/** Whether it holds them with something behind that looks otherwise: the program proposes how the last word may go on, or left a letter of its own, and nobody typed that. */
export function proposes(screen: string, line: string, words: string): boolean {
  const of = telling(words), here = of(line), drawn = drawnIn(screen.split(/\r?\n/), of), at = drawn.map(({ sign }) => sign).join("").lastIndexOf(here), looks = drawn.slice(at, at + here.length).map(({ look }) => look), own = looks.at(-1);
  if (at < 0 || !own || looks.every((look) => look === own)) return false;
  const typed = Array.from(line.trimEnd());
  for (let left = looks.length - 1 - looks.findLastIndex((look) => look !== own); left > 0 && typed.length > 0;) left -= of(typed.pop()!).length;
  const rest = typed.join(""), more = line.trimEnd().slice(rest.length);
  // the rest of a word has nothing but letters, and goes on right behind it or in the next row. A name, a link, and what stands behind a blank or the sign of a paste somebody typed
  return /^[\p{L}\p{M}'’-]+(?:\n\s*[\p{L}\p{M}'’-]+)*$/u.test(more) && !/(?:\S[^\S\n]+|\s[!-/:-@[-`{-~]+|\][^\p{L}\p{N}]*)$/u.test(rest) && holds(rest, words);
}

const rulesIn = (rows: readonly string[]): number[] => rows.flatMap((row, at) => /^─{8,}/.test(Bun.stripANSI(row)) ? [at] : []);
/** Whether the rule over its line is in sight: then no row of the line has left the terminal. */
export const isRuled = (screen: string): boolean => rulesIn(screen.split(/\r?\n/)).length > 1;

/**
 * Whether these words fill the terminal, or the part over its lowest rule, and leave nothing by which its line is known. What
 * a program asks or lists there has more than one look, and nobody's words do.
 */
export function fills(screen: string, words: string): boolean {
  const rows = screen.split(/\r?\n/), rules = rulesIn(rows), those = rows.slice((rules.at(-2) ?? -1) + 1, rules.at(-1)).filter((row) => Bun.stripANSI(row).trim());
  const text = Bun.stripANSI(those.join("\n")), of = telling(text), drawn = drawnIn(those, of), here = drawn.map(({ sign }) => sign).join("");
  return here !== "" && of(words).endsWith(here) && begins(text, words) && new Set(drawn.map(({ look }) => look)).size === 1 && (those.length >= ENDS || here.length >= MANY);
}

/** Whether the program tells that no row of its line is out of sight there. */
export const isAllInSight = (agent: Agent | null | undefined, screen: string): boolean => !agent?.mayHide && (agent?.written?.(screen) ?? null) !== null;

/**
 * Whether these words stand in the line alone, by the rows that its terminal has stored: where they fill the screen, the first rows of the line have
 * left it at the top, and somebody may have typed there right before. undefined where the stored rows do not tell: a program may run on the
 * alternate screen, never have written the rows that have no room, or be drawing.
 */
export function standAlone(agent: Agent | null | undefined, stored: string, words: string, paths: readonly string[]): boolean | undefined {
  const typed = agent?.typed?.(stored) ?? "", of = telling(words);
  return holds(typed, words, paths) || (of(typed).endsWith(of(words)) ? false : undefined);
}

/** What somebody sent. */
export interface Said { request: string; text: string; /** As somebody wrote it, where it went in otherwise. */ written?: string }
/** What stands in a line, row by row, and how wide its terminal is. */
export interface Held { text: string; columns: number }
/** So much of a row a program leaves empty at most where the next word had room without that: its sign, the edge, the cursor. */
const EDGE = 8;
/** What the line holds, to know it again. The rules around it tell the width best: beside them may stand a panel. */
export function heldIn({ agent, screen }: Look): Held {
  const plain = Bun.stripANSI(screen), widths = (rows: Iterable<string>): number => Math.max(0, ...Array.from(rows, (row) => Bun.stringWidth(row)));
  return { text: (agent?.written?.(screen) ?? "").normalize("NFC").replace(/[^\S\n]+$/gm, ""), columns: widths(plain.match(/─{8,}/g) ?? []) || widths(plain.split(/\r?\n/)) };
}
/** Its letters, and what stands before each: blanks, or so many breaks. For one break what the program may have made it of: a blank, as the next word had no room, or nothing, in a word that is longer than a row. */
const lettersIn = ({ text, columns }: Held) => Array.from(text.matchAll(/(\s*)(\S)/gu), ({ 1: blanks = "", 2: letter, index }) => {
  const breaks = blanks.split("\n").length - 1;
  if (breaks !== 1) return { letter, breaks, blanks };
  const room = columns - EDGE, row = text.slice(text.lastIndexOf("\n", index - 1) + 1, index), next = Bun.stringWidth(/\S+/.exec(text.slice(index))![0]);
  return { letter, breaks, blanks, ofBlank: Bun.stringWidth(row) + next > room, ofWord: Bun.stringWidth(row) > room && Bun.stringWidth(/\S*$/.exec(row)![0]) + next > room };
});
/** Whether both are the same words with the same blanks. Another width may wrap them otherwise. */
export function sameLine(one: Held, other: Held): boolean {
  if (one.columns === other.columns) return one.text === other.text;
  const [here, there] = [lettersIn(one), lettersIn(other)];
  return here.length === there.length && here.every((a, at) => {
    const b = there[at]!, [wrapped, plain] = a.breaks ? [a, b] : [b, a];
    return a.letter === b.letter && (a.breaks === b.breaks ? a.blanks === b.blanks : !plain.breaks && ((plain.blanks ? plain.blanks === " " && wrapped.ofBlank : wrapped.ofWord) ?? false));
  });
}
/** The last ones of `said`, where the line holds them and nothing else for certain. A long paste may stand there by the number of its line breaks or signs; a picture, or a paste without a number, may be anybody's. */
export function madeOf(line: string, said: readonly Said[]): Said[] | null {
  let rest = bare(line), from = said.length;
  while (rest && from > 0) {
    const { text } = said[--from]!, words = bare(text), folded = /\[paste[^[\]]*?(\d+)(lines|chars)\]$/i.exec(rest);
    if (words && rest.endsWith(words)) rest = rest.slice(0, -words.length);
    else if (folded && Number(folded[1]) === (folded[2] === "chars" ? text.length : text.split("\n").length - 1)) rest = rest.slice(0, folded.index);
    else return null;
  }
  return rest || from === said.length ? null : said.slice(from);
}
const head = (words: string): string => squeezed(words).slice(0, 40);
export const tail = (words: string): string => squeezed(words).slice(-40);
/** Its letters and digits alone, without the line that begins or ends code. */
const lettersOf = (text: string): string => letters(Bun.stripANSI(text).replace(/^[^\p{L}\p{N}\n]*```[^`\n]*$/gmu, ""));
/** With fewer letters than this, a counter or a part of another word may be the same. */
const FEW_LETTERS = 6;
/**
 * How often the screen shows how a message begins, how it ends, and what agents write in place of a long paste or a picture.
 * `taken`: also as Claude, Codex and Pi draw one that they have: what is bold, code, a link or a list without the signs for it.
 */
export function shown(screen: string, words: string, taken = false): number[] {
  const all = squeezed(screen), mine = taken ? lettersOf(words) : "", letters = mine.length < FEW_LETTERS ? null : lettersOf(screen);
  return [head(words), tail(words), /\[(?:paste|image)/i].map((part) => all.split(part).length)
    .concat(letters === null ? [] : [mine.slice(0, 40), mine.slice(-40)].map((part) => letters.split(part).length));
}
export const more = (now: readonly number[], before: readonly number[]): boolean => now.some((times, at) => times > before[at]!);
