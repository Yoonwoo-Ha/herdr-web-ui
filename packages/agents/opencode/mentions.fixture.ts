/**
 * OpenCode 2 at its line for messages: what a paste and a key do there, and how it draws that and the list behind an `@`.
 * ../../api/talk.skills.property.test.ts holds this against its recordings. What none of those tells is as its own source has
 * it (packages/tui/src/component/prompt), which says the same from 2.0.0 to 2.7.0.
 */

/** What its list offers: a skill, a subagent or a reference by its name, or a file by its path. It is there only after so many looks at the list. */
export interface Row { name: string; kind?: "skill" | "agent" | "reference"; about?: string; after?: number }
/** The size of the terminal, the version whose looks it has, and what a row of the line may end behind, which no recording tells for a name. */
export interface View { columns: number; rows: number; look: keyof typeof LOOKS; breaks?: keyof typeof BREAKS }
/** What stands in the line in one piece: a skill and the like that it has taken by a row of its list, or the sign of a long paste or a picture. */
interface Part { text: string; as?: "skill" | "agent" | "reference" | "file" | "paste" | "picture"; of?: string }
/** `pictures`: the paths of those that there are; `slow`: so many looks each paste takes; `mute`: its list never comes. */
interface Ways { pictures?: readonly string[]; slow?: number; mute?: boolean }

/** The colours of its two designs. Of the later one no recording has what it takes from the list: by its source that is bold too. */
const LOOKS = {
  "2.0.32": { around: "10;10;10", ground: "30;30;30", side: "92;156;245", rail: "72;72;72", text: "238;238;238", grey: "128;128;128", chosen: { rail: "72;72;72", ground: "250;178;131", text: "10;10;10" }, taken: "157;124;216", folded: "245;167;66" },
  "2.4.3": { around: "8;8;8", ground: "32;32;32", side: "118;153;254", rail: "72;72;72", text: "255;255;255", grey: "128;128;128", chosen: { rail: "118;153;254", ground: "35;52;75", text: "255;255;255" }, taken: "147;162;183", folded: "245;167;66" },
};
const BLANK = "255;255;255";

export interface Ink { char: string; wide: number; color: string; back: string; bold: boolean }
const signs = new Intl.Segmenter(), signsOf = (text: string): string[] => /^[ -~]*$/.test(text) ? text.split("") : Array.from(signs.segment(text), ({ segment }) => segment);
const inked = (text: string, color: string, back: string, bold = false): Ink[] => signsOf(text).map((char) => ({ char, wide: Bun.stringWidth(char), color, back, bold }));
/** As many of these as have room in so many columns, and blanks for the rest. */
function filled(row: readonly Ink[], columns: number, back: string): Ink[] {
  let left = columns, at = 0;
  while (at < row.length && row[at]!.wide <= left) left -= row[at++]!.wide;
  return [...row.slice(0, at), ...inked(" ".repeat(left), BLANK, back)];
}
const shown = (row: readonly Ink[]): string => row.map(({ char, color, back, bold }, at) => {
  const before = row[at - 1], isSame = before?.color === color && before.back === back && before.bold === bold;
  return isSame ? char : `\x1b[0;${bold ? "1;" : ""}38;2;${color};48;2;${back}m${char}`;
}).join("");

/** A name that has no room is cut in its midst. */
const cut = (name: string, room: number): string => name.length <= room ? name : `${name.slice(0, Math.ceil((room - 1) / 2))}…${name.slice(-Math.floor((room - 1) / 2))}`;
/** A row of its list, so wide with the lines at its sides. */
export function rowOf(width: number, look: View["look"], { words, about = "", label = "" }: { words: string; about?: string; label?: string }, isChosen: boolean): Ink[] {
  const { around, chosen, ...plain } = LOOKS[look], { rail, ground, text } = isChosen ? chosen : plain, grey = isChosen ? text : plain.grey, room = width - 4, end = label && label.length + 2;
  const what = about.replace(/\s+/g, " ").trim(), row = filled([...inked(cut(words, room - Number(end)), text, ground), ...inked(what && ` ${what}`, grey, ground)], room - Number(end), ground);
  return [...inked("┃", rail, around), ...inked(" ", BLANK, ground), ...row, ...label ? [...inked("  ", BLANK, ground), ...inked(label, grey, ground)] : [], ...inked(" ", BLANK, ground), ...inked("┃", plain.rail, around)];
}

const BREAKS = { blanks: /\n|[^\S\n]+|\S+/g, signs: /\n|[^\S\n]+|[^\s./-]*[./-]|[^\s./-]+/g, letters: null };
/** These in rows of so many columns: a word stays whole where one has room for it. */
function wrapped(all: readonly Ink[], room: number, breaks: keyof typeof BREAKS): Ink[][] {
  const rows: Ink[][] = [[]];
  let at = 0, left = room;
  const next = (): void => { rows.push([]); left = room; };
  const letters = all.map(({ char }) => char), ends = BREAKS[breaks];
  for (const word of ends ? letters.join("").match(ends) ?? [] : letters) {
    const from = at;
    for (let length = 0; length < word.length; at++) length += letters[at]!.length;
    if (word === "\n") { next(); continue; }
    const inks = all.slice(from, at), wide = inks.reduce((sum, ink) => sum + ink.wide, 0);
    if (word.trim() && wide > left && wide <= room) next();
    for (const ink of inks) { if (ink.wide > left) next(); rows.at(-1)!.push(ink); left -= ink.wide; }
  }
  return rows;
}

/** Whether a name has these letters in this order. */
function fits(name: string, letters: string): boolean {
  let at = -1;
  for (const letter of letters) if ((at = name.indexOf(letter, at + 1)) < 0) return false;
  return true;
}

export class OpenCode {
  #parts: Part[] = [];
  #list: { from: number; at: number; looks: number } | null = null;
  /** The pastes that it has not taken in yet, one after the other. `before`: what stood in the line when the turn of that one came. */
  readonly #waits: { text: string; left: number; before?: string }[] = [];
  /** What it was given with Enter, with all that the sign of a long paste stands for, and what of that it has from its list. */
  readonly sent: { text: string; skills: string[]; others: string[] }[] = [];
  /** `rows` in any order, as its own depends on what is written there. */
  constructor(private readonly view: View, private readonly rows: readonly Row[], private readonly ways: Ways = {}) {}

  get words(): string { return this.#parts.map(({ text }) => text).join(""); }
  /** The letters behind the `@` whose list is open. */
  get lists(): string | null { return this.#list && this.words.slice(this.#list.from + 1); }
  /** Whether a paste is still on its way in. */
  get waits(): boolean { return this.#waits.length > 0; }
  /** Whether it has taken that skill, which stays a word a second time. */
  has(skill: string): boolean { return this.#parts.some(({ as, of }) => as === "skill" && of === skill); }

  /** It looks on the disk first whether that is the path of a picture. One goes nowhere where the line is another one by then. */
  paste(text: string): void { this.#waits.push({ text, left: this.ways.slow ?? 0 }); this.#takesIn(); }
  /** What somebody types there is in at once. */
  type(text: string): void { this.#parts.push({ text }); this.#changed(); }
  #takesIn(): void {
    for (let next = this.#waits[0]; next; next = this.#waits[0]) {
      next.before ??= this.words;
      if (next.left > 0) return;
      this.#waits.shift();
      if (this.words === next.before) this.#puts(next.text);
    }
  }
  /** One of more than two rows or 150 letters is folded, without the blanks around it and with one behind it. */
  #puts(text: string): void {
    const { pictures = [] } = this.ways, own = text.trim(), rows = own.split("\n").length, paths = pictures.includes(own) ? [own] : own.split(/\s+/), before = this.#parts.filter(({ as }) => as === "picture");
    if (paths.every((path) => pictures.includes(path))) for (const [at] of paths.entries()) this.#parts.push({ text: `[Image ${before.length + at + 1}]`, as: "picture" }, { text: " " });
    else this.#parts.push(...rows > 2 || own.length > 150 ? [{ text: `[Pasted ~${rows} lines]`, as: "paste" as const, of: own }, { text: " " }] : [{ text }]);
    this.#changed();
  }
  key(key: string): void {
    const rows = this.#offers();
    if (!this.#list) { if (key === "enter") this.#send(); return; }
    if (key === "escape") this.#list = null;
    else if (key === "down" || key === "up") this.#list.at = rows.length === 0 ? 0 : (this.#list.at + (key === "down" ? 1 : -1) + rows.length) % rows.length;
    else if (key === "tab" || key === "enter") this.#take(rows[this.#list.at]);
  }

  /** Takes out what went in first, or puts this before it. Whoever does that is no longer at the end, and the list is gone. */
  begin(sign?: string): void {
    if (sign === undefined) this.#parts.shift(); else this.#parts.unshift({ text: sign });
    this.#list = null;
  }

  /** Its list opens behind an `@` that begins a word, and closes with the blank behind that. */
  #changed(): void {
    const words = this.words, at = words.lastIndexOf("@");
    if (this.#list) this.#list = /\s/.test(words.slice(this.#list.from)) ? null : { ...this.#list, at: 0 };
    else if (!this.ways.mute && at >= 0 && !/\S$/.test(words.slice(0, at)) && !/\s/.test(words.slice(at))) this.#list = { from: at, at: 0, looks: 0 };
  }
  /** Ten at most, the files last, and what comes late under what is there. One reference of that very name leaves nothing else there. */
  #offers(): Row[] {
    if (!this.#list) return [];
    const { from, looks } = this.#list, letters = this.words.slice(from + 1), last = ({ kind, after = 0 }: Row): number => (kind ? 0 : 1_000) + after;
    const here = this.rows.filter(({ after = 0 }) => after < looks).sort((a, b) => last(a) - last(b)), only = here.find(({ kind, name }) => kind === "reference" && name === letters);
    return only ? [only] : here.filter(({ name }) => fits(name.toLowerCase(), letters.toLowerCase())).slice(0, 10);
  }
  #take(row: Row | undefined): void {
    if (!row) return;
    const { from } = this.#list!, { name, kind = "file" } = row;
    this.#list = null;
    if (kind === "skill" && this.has(name)) return;
    let left = from;
    const kept = this.#parts.flatMap((part) => { const text = part.text.slice(0, Math.max(0, left)); left -= part.text.length; return text ? [{ ...part, text }] : []; });
    this.#parts = [...kept, { text: `@${name}`, as: kind, of: name }, { text: " " }];
  }
  #send(): void {
    const isSign = ({ as }: Part): boolean => as === "paste" || as === "picture", taken = this.#parts.filter((part) => part.as && !isSign(part));
    this.sent.push({ text: this.#parts.map(({ of, as, text }) => as === "paste" ? of : text).join(""), skills: taken.flatMap(({ as, of }) => as === "skill" ? [of!] : []), others: taken.flatMap(({ as, of }) => as === "skill" ? [] : [of!]) });
    this.#parts = [];
  }

  /** The rows of the list, if it is open, and those of the line under it, the last ones in sight. */
  box(): { list: Ink[][]; line: Ink[][] } {
    const { columns, rows, look, breaks = "blanks" } = this.view, { ground, side, text, grey, taken, folded, around } = LOOKS[look], isNarrow = columns < 44, width = columns - (isNarrow ? 2 : 4), pad = " ".repeat(isNarrow ? 1 : 2), room = width - 1 - 2 * pad.length;
    // for what has no width a terminal has no place, nor does each one join the signs around it
    const written = this.#parts.flatMap(({ text: words, as }) => as === "paste" || as === "picture" ? inked(words, around, folded, true) : inked(words.replaceAll("\t", "  ").replace(/\p{Cf}/gu, ""), as ? taken : text, ground, as !== undefined));
    const line = wrapped(written, room, breaks).slice(-Math.max(6, Math.floor(rows / 3)));
    const offers = this.#offers(), high = Math.min(10, Math.max(1, offers.length), Math.max(1, rows - line.length - 6)), { at: chosen = 0 } = this.#list ?? {}, first = Math.max(0, chosen - high + 1);
    return {
      list: !this.#list ? [] : offers.length === 0 ? [rowOf(width, look, { words: "Searching…" }, false).map((ink) => ink.char === "┃" ? ink : { ...ink, color: grey })]
        : offers.slice(first, first + high).map(({ name, kind, about }, at) => rowOf(width, look, kind ? { words: `@${name}`, ...about && { about }, label: kind } : { words: name }, first + at === chosen)),
      line: line.map((row) => [...inked("┃", side, around), ...inked(pad, BLANK, ground), ...filled(row, room, ground), ...inked(pad, BLANK, ground)]),
    };
  }
  /** All rows of the terminal. Nothing but a look at it lets time pass. */
  screen(): string {
    if (this.#waits[0]) this.#waits[0].left--;
    this.#takesIn();
    if (this.#list) this.#list.looks++;
    const { columns, rows, look } = this.view, { ground, side, around, grey, text } = LOOKS[look], isNarrow = columns < 44, margin = " ".repeat(isNarrow ? 1 : 2), width = columns - 2 * margin.length, { list, line } = this.box();
    const ink = (words: string, color = BLANK, back = around): string => `\x1b[0;38;2;${color};48;2;${back}m${words}`, beside = (row: string): string => `${ink(margin)}${row}${ink(margin)}\x1b[0m`, plain = (words = ""): string => beside(ink(words.padEnd(width), text));
    const empty = ink("┃", side) + ink(" ".repeat(width - 1), BLANK, ground), who = `${ink("┃", side)}${ink(margin, BLANK, ground)}${isNarrow ? "" : ink("Build", side, ground) + ink(" · ", grey, ground)}${ink("Stub model".padEnd(width - 1 - margin.length - (isNarrow ? 0 : 8)), text, ground)}`;
    const under = [empty, ...line.map(shown), empty, who, ink("╹", side) + ink("▀".repeat(width - 1), ground)].map(beside), over = Math.max(0, rows - under.length - 2 - list.length);
    return [...Array.from({ length: over }, (_, at) => plain(at % 3 === 1 ? "What was said before" : "")), ...list.map(shown).map(beside), ...under, plain("~/shop  ctrl+p commands"), plain()].join("\n");
  }
}
