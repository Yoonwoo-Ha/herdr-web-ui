import type { Screen, Written } from "../agent.ts";
import { type Cell, cells } from "../screen.ts";

/**
 * The answer Claude Code draws while it writes it. Nothing but its screen has that: the record gets a part of an answer
 * once it is complete. The screen shows whole lines of it, as it understood the Markdown and without most of its signs.
 */

const isDot = (text: string | undefined): boolean => text === "●" || /* on a Mac */ text === "⏺";
/** The colour of the dot before its own words: of its dark and light themes, and of the two with a terminal's 16 colours. The dot of a tool or of thinking has another. */
const WORDS = new Set(["38;2;255;255;255", "38;2;0;0;0", "38;5;15", "38;5;0"]);
/** What wakes Claude and has not ended, as what a watch has seen: Claude Code draws it with the dot of Claude's own words. An answer that begins so comes from the record. */
const NEWS = /^[●⏺] (?:Monitor event: |(?:Goal|Worker) check-in: |Agent "[^]*" was resumed by |Claude Code (?:cannot follow|has stopped checking on) a background )/;
/** What Claude Code shows of an earlier answer in place of all of it, with this in grey behind it. */
const SUMMARY = /·\u00a0summary$/;
/** What is no word of its own is grey: a tool that has run, thinking, a hint. In code a comment is so too, but in one of the 16 colours, which only the themes of these use for all else. */
const GREY = /^38;2;(\d+);\1;\1$/, GREY16 = /^38;5;[78]$/;
const RULE = /^─{8,}$/;
/** It works: so says the line under its input, or, while something stands in that, the one over it. */
const HINT = /\besc to interrupt\b/;
export const WORKS = /^[·✢✳✶✻✽*] \S.*…(?: \(.*\))?$/;
/** What Claude draws over its last line for somebody who has scrolled up: an earlier part of the conversation is there. */
const SCROLLED = /(?:^|\s{2,})(?:Jump to bottom · \S+ to scroll|\d+ new messages? \(\S+\) ↓)$/;

interface Row { text: string; cells: Cell[] }
/** The lines of the answer that are there: `whole` from the first one with its dot on; `over`, something stands under them that comes only after an answer; `answered`, a message that was sent does. */
interface Glimpse { rows: Row[]; /** The two preceding nonempty lines, to distinguish repeated prompts. */ above: string; whole: boolean; over: boolean; answered: boolean; columns: number; sixteen: boolean }

/** Reads one screen after the other, as an answer that is longer than the screen leaves it at the top. */
export function writes(): (screen: Screen) => Written | null {
  /** `old`: it was over when it was first seen, and nobody knows since when. `sent`: a message stood under it, so what comes next is another one. */
  let part = 0, rows: Row[] = [], above: string | undefined, top = 0, columns = 0, over = false, old = true, looked = false, lost = false, sent = false;
  return (screen) => {
    const now = glimpse(screen);
    if (!now) return null;
    // the same words again under another line are another answer
    if (over && !sent && now.whole && now.columns === columns && now.above === above && isWithTool(rows, now.rows)) Object.assign(now, { rows, over });
    if (now.rows.length > 0 && now.whole) {
      // one that is over stays as it is: what only begins like it is another one
      const stays = part > 0 && (!sent || now.answered) && (over ? now.columns !== columns || alike(rows, now.rows) : now.rows[0]!.text.startsWith(rows[0]!.text) || rows[0]!.text.startsWith(now.rows[0]!.text));
      if (!stays) [part, old, over] = [part + 1, now.over && !looked, false];
      [rows, above, top, columns, lost] = [now.rows, now.above, 0, now.columns, false];
    } else if (now.rows.length > 0 && part > 0 && !over && !lost) {
      const from = now.columns === columns ? joint(rows, now.rows, top) : null;
      // what came between two looks is nowhere, and in another width the lines are others: no more is told of this part
      if (from === null) lost = true; else [rows, top] = [[...rows.slice(0, from), ...now.rows], from];
    }
    if (now.answered || now.rows.length > 0) sent = now.answered;
    [over, looked] = [over || now.over || now.rows.length === 0, true];
    return part > 0 && now.rows.length > 0 && !old && !now.answered ? { part, text: markdown(rows, columns, now.sixteen), ...over ? { over } : {} } : null;
  };
}
/** Whether one more block stands under an answer that was over: a tool's line, which has no colour while its dot blinks. */
const isWithTool = (rows: readonly Row[], now: readonly Row[]): boolean => now.length > rows.length + 1 && alike(rows, now.slice(0, rows.length)) && !now[rows.length]!.text && now.slice(rows.length + 1).every(({ text }) => text);
const alike = (some: readonly Row[], others: readonly Row[]): boolean => some.length === others.length && some.every(({ text }, at) => text === others[at]!.text);

function glimpse(screen: Screen): Glimpse | null {
  const drawn: Row[] = screen.split("\n").map((line) => { const row = cells(line.replace("\r", "")); return { cells: row, text: textOf(row) }; });
  const under = drawn.findLastIndex(({ text }) => RULE.test(text)), over = drawn.findLastIndex(({ text }, at) => at < under && (RULE.test(text) || /^─{2,} .+─$/.test(text)));
  if (over < 0 || !drawn[over + 1]!.text.startsWith("❯") || !(drawn.slice(under + 1).some(({ text }) => HINT.test(text)) || drawn.slice(0, over).some(({ text }) => WORKS.test(text)))) return null;
  if (SCROLLED.test(drawn.slice(0, over).findLast(({ text }) => text)?.text ?? "")) return null;

  const columns = drawn[under]!.text.length, sixteen = drawn[under]!.cells[0]!.color.startsWith("38;5;"), grey = sixteen ? GREY16 : GREY;
  // what stands beside the rule is another view
  const all = drawn.slice(0, over).map((row) => { const own = upToColumn(row.cells, columns); return own === row.cells ? row : { cells: own, text: textOf(own) }; });
  const dot = all.findLastIndex(({ cells: [mark] }) => isDot(mark?.char) && WORDS.has(mark!.color)), start = Math.max(dot, 0);
  // a tool's line may stand in the same columns: its margin is coloured, for a dot that blinks, or all of it is grey
  const own = ({ cells: row, text }: Row, at: number): boolean => at === dot || !text
    || (row.slice(0, 2).every(({ char, color, back }) => char === " " && !color && !back) && row.some(({ char, color }) => char.trim() && !grey.test(color)));
  const end = all.findIndex((row, at) => at >= start && !own(row, at)), next = all.slice(end < 0 ? all.length : end).find(({ text }) => text);
  // Even on the first blink, a grey output rail immediately below a plain block identifies the tool title.
  // Preserve any preceding paragraphs of the answer, including their blank separators.
  const output = next?.text.startsWith("  ⎿") && grey.test(next.cells[2]!.color) && end > start && all[end - 1]!.text;
  const gap = output ? all.findLastIndex(({ text }, at) => at > start && at < end && !text) : -1;
  const stop = gap >= 0 ? gap : end < 0 ? all.length : end;
  const rows = all.slice(start, all.slice(0, stop).findLastIndex(({ text }) => text) + 1);
  return {
    // the dot is there before the first word is
    rows: isDot(rows[0]?.text) || NEWS.test(rows[0]?.text ?? "") || rows.some(({ text, cells: row }) => SUMMARY.test(text) && grey.test(row.findLast(({ char }) => char === "·")!.color)) ? [] : rows, whole: dot >= 0, columns, sixteen,
    above: all.slice(0, start).filter(({ text }) => text).slice(-2).map(({ text }) => text).join("\n"),
    over: next !== undefined && !WORKS.test(next.text) && !(isMessage(next) && waits(next)),
    answered: end >= 0 && all.slice(end).some((row) => isMessage(row) && !waits(row)),
  };
}

const isMessage = ({ cells: [mark] }: Row): boolean => mark?.char === "❯" && mark.back !== "";
/** One that waits for the end of the turn is as grey as its sign. */
const waits = ({ cells: [mark, ...rest] }: Row): boolean => rest.every(({ char, color }) => !char.trim() || color === mark!.color);

function upToColumn(row: Cell[], columns: number): Cell[] {
  let width = 0;
  const end = row.findIndex(({ char }) => (width += Bun.stringWidth(char)) > columns);
  return end < 0 ? row : row.slice(0, end);
}

/** The bottom of a table, which is drawn anew under each of its lines; and a line as it stays when a column gets wider. */
const BOTTOM = /^ *└[─┴]+┘$/;
const steady = (text: string): string => /^ *[┌├└][─┬┼┴]+[┐┤┘]$/.test(text) ? text.trimStart()[0]! : /^ *│.*│$/.test(text) ? text.replace(/ +/g, " ") : text;

/**
 * Where in `rows` those that are seen `now` begin, not before `top`, where the last ones did: all agree to the end but the
 * last one, which grows or was a table's bottom. null where that may be in two places.
 */
function joint(rows: readonly Row[], now: readonly Row[], top: number): number | null {
  const last = rows.length - 1, is = now.map(({ text }) => steady(text)), was = rows.map(({ text }) => steady(text));
  const places = rows.flatMap((_, from) => {
    if (from < top || from + is.length < was.length) return [];
    const agree = was.slice(from, last).every((text, at) => text === is[at]) && (was[last] === is[last - from] || BOTTOM.test(rows[last]!.text) || now[last - from]!.text.startsWith(rows[last]!.text));
    return agree && was.slice(from).filter((text, at) => text === is[at] && /[\p{L}\p{N}]/u.test(text)).length > 1 ? [from] : [];
  });
  return places.length === 1 ? places[0]! : null;
}

/** So many columns stand before all of an answer. */
const MARGIN = 2;
/** A list in a list counts with letters. */
const ITEM = /^ *(?:[-•]|\d+\.|(?<=  )[a-z]{1,4}\.) /;
/** The two of the 16 colours that the themes of these have for `code`; all have them for some words of a program. */
const MARK = new Set(["38;5;12", "38;5;4"]);
const isTable = (text: string): boolean => /^ *┌[─┬]+┐$/.test(text), isQuote = (text: string): boolean => /^ *▎/.test(text);

/** The Markdown that Claude drew these lines from, as far as they tell it. */
function markdown(drawn: readonly Row[], columns: number, sixteen: boolean): string {
  // the sign of an item comes before its words, and alone it would make a heading of the line above
  return blocks(drawn.slice(0, drawn.findLastIndex(({ text }) => !/^\s*(?:[^\p{L}\p{N}└]*|\d+\.|(?<= {4})[a-z]{1,4}\.)$/u.test(text)) + 1)
    .map(({ cells: row }) => row.slice(MARGIN).map((cell) => sixteen && MARK.has(cell.color) ? { ...cell, color: "38;2;" } : cell)), columns - MARGIN).join("\n").trimEnd();
}

function blocks(rows: readonly Cell[][], columns: number): string[] {
  const out: string[] = [], texts = rows.map(textOf);
  /** To the first line from `at` on that is not so any more. */
  const until = (at: number, so: (text: string, at: number) => boolean): number => { const end = texts.findIndex((text, i) => i >= at && !so(text, i)); return end < 0 ? rows.length : end; };
  for (let at = 0, end; at < rows.length; at = end) {
    const text = texts[at]!;
    if (!text) { out.push(""); end = at + 1; continue; }
    if (isTable(text)) {
      end = until(at, (row) => !/^ *└/.test(row)) + 1;
      out.push(...table(rows.slice(at + 1, end - 1)));
      continue;
    }
    if (isQuote(text)) {
      end = until(at, isQuote);
      const from = text.indexOf("▎") + 2;
      out.push(...blocks(rows.slice(at, end).map((row) => row.slice(from).map((cell) => ({ ...cell, italic: false }))), columns - from).map((line) => `> ${line}`));
      continue;
    }
    end = until(at, (row) => row !== "" && !isTable(row) && !isQuote(row));
    if (isProgram(rows.slice(at, end))) {
      // an empty line in it does not end it
      for (let next = end + 1; next < rows.length && texts[next]; next = end + 1) {
        const more = until(next, Boolean);
        if (!isProgram(rows.slice(next, more))) break;
        end = more;
      }
      out.push(...fence(rows.slice(at, end), columns));
    } else if (isMarked(rows[at]!)) {
      end = until(at, (row, i) => i < end! && isMarked(rows[i]!));
      while (end + 1 < rows.length && !texts[end] && isMarked(rows[end + 1]!)) end = until(end + 1, (row, i) => row !== "" && isMarked(rows[i]!));
      out.push(...fence(rows.slice(at, end), columns));
    } else {
      end = until(at, (row, i) => i < end! && (i === at || !isMarked(rows[i]!)));
      const said = lines(rows.slice(at, end), columns);
      // a line in bold may still go on, and is no heading then
      if (end < rows.length || !/^##? /.test(said[0]!)) out.push(...said);
    }
  }
  return out;
}

/** A program in a language it knows has colours of the 16. */
const isProgram = (rows: readonly Cell[][]): boolean => rows.some((row) => row.some(({ color }) => color.startsWith("38;5;")));
/** All of a line is `code`: it is what stood in a fence without a language. */
const isMarked = (row: readonly Cell[]): boolean => row.some(({ char }) => char.trim()) && row.every(({ char, color }) => !char.trim() || color.startsWith("38;2;"));

function fence(rows: readonly Cell[][], columns: number): string[] {
  const text = joinedAt(rows, columns, (_, next) => next[0]?.char !== " ").map(textOf), sign = ticks(text.join("\n"), 2);
  return [sign, ...text, sign];
}

function lines(rows: readonly Cell[][], columns: number): string[] {
  const whole = joinedAt(rows, columns, (first, next) => indent(next) === (ITEM.exec(textOf(first))?.[0].length ?? indent(first)));
  const [first] = whole, alone = whole.length === 1 && first!.every(({ char, bold }) => !char.trim() || bold);
  if (alone && !/[.:!?。]$/.test(textOf(first!))) return [`${first!.some(({ italic }) => italic) ? "#" : "##"} ${inline(first!.map((cell) => ({ ...cell, bold: false, italic: false }))).trim()}`];
  return whole.map((line) => {
    const sign = ITEM.exec(textOf(line))?.[0];
    // an inner list counts with letters
    if (sign) return sign.replace(/[a-z]+\./, "1.") + inline(line.slice(sign.length));
    return " ".repeat(indent(line)) + inline(line.slice(indent(line))).replace(/^(?=[#>+])/, "\\");
  });
}

/** Lines as they were before they were wrapped: one goes on where the first word of the next had no room, if its `first` row `may`. */
function joinedAt(rows: readonly Cell[][], columns: number, may: (first: Cell[], next: Cell[]) => boolean): Cell[][] {
  const whole: Cell[][] = [];
  let last = "", first: Cell[] = [];
  for (const row of rows) {
    const text = textOf(row), word = text.trimStart().split(" ")[0]!, width = Bun.stringWidth(last), line = whole.at(-1);
    if (line && width + 1 + Bun.stringWidth(word) > columns && may(first, row)) {
      // a word that is longer than a line is broken where that is full: no space stood there
      const broken = width >= columns - 1 && !/^https?:/.test(word) && Bun.stringWidth(last.split(" ").at(-1)! + word) > columns - indent(row);
      line.length = line.findLastIndex(({ char }) => char.trim()) + 1;
      line.push(...broken ? [] : [{ ...row[0]!, char: " " }], ...row.slice(indent(row)));
    } else whole.push([...first = row]);
    last = text;
  }
  return whole;
}

function table(rows: readonly Cell[][]): string[] {
  const lines: string[][][] = [[]];
  for (const row of rows) if (/^ *├/.test(textOf(row))) lines.push([]); else lines.at(-1)!.push(columnsOf(row));
  const [head, ...body] = lines.map((parts) => `| ${parts[0]?.map((_, at) => parts.map((part) => part[at]).filter(Boolean).join(" ")).join(" | ")} |`);
  return [head!, head!.replace(/(?:\\.|[^|])+/g, " --- "), ...body];
}
function columnsOf(row: readonly Cell[]): string[] {
  const edges = row.flatMap(({ char }, at) => char === "│" ? [at] : []);
  return edges.slice(1).map((edge, at) => inline(row.slice(edges[at]! + 1, edge)).trim().replaceAll("|", "\\|"));
}

/** The words of a line, with the signs for what is bold, slanted or `code`. */
function inline(line: readonly Cell[]): string {
  const runs: { sign: string; code: boolean; words: string }[] = [];
  for (const { char, bold, italic, color } of line) {
    const run = { sign: `${bold ? "**" : ""}${italic ? "*" : ""}`, code: color !== "", words: char }, last = runs.at(-1);
    if (last && last.sign === run.sign && last.code === run.code) last.words += char; else runs.push(run);
  }
  return runs.map(({ sign, code, words }) => {
    const [, before, own, after] = /^(\s*)(.*?)(\s*)$/su.exec(words)!;
    const tick = ticks(own!, 0), room = /^`|`$/.test(own!) ? " " : "";
    return own ? `${before}${sign}${code ? `${tick}${room}${own}${room}${tick}` : escaped(own)}${sign}${after}` : words;
  }).join("").trimEnd();
}
/** More of them than stand together anywhere in `code`, and than `least`. */
const ticks = (code: string, least: number): string => "`".repeat(Math.max(least, ...(code.match(/`+/g) ?? []).map(({ length }) => length)) + 1);
/** Signs that Claude shows as they are, which would mean something here; an address has none. */
const escaped = (words: string): string => words.replace(/https?:\/\/\S+|[*_`]|\\(?=[!-/:-@[-`{-~])/g, (sign) => sign.length > 1 ? sign : `\\${sign}`);

const indent = (row: readonly Cell[]): number => Math.max(0, row.findIndex(({ char }) => char !== " "));
const textOf = (row: readonly Cell[]): string => row.map(({ char }) => char).join("").trimEnd();
