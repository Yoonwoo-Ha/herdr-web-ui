import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Agent, Asked } from "./agent.ts";
import { AGENTS } from "./index.ts";
import { recordings } from "./recordings.ts";

const bare = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");
/** What stands before the words of an answer: the sides of its box, the pointer, its number and its tick. */
const HEAD = /^[^\p{L}\p{N}]*(?:\d+[.)]? +)?(?:[^\p{L}\p{N}]* )?/u, SIGNS = /[❯›>▸→●▶⟩┃\uf054]/u;
/** With these agents what has no room of an answer goes on at the left edge, blanks of its own and all: with the others under its words. */
const EDGE: ReadonlySet<string> = new Set(["agy", "omo"]);

/** The sign of one row, or of a row that the pointer is not at, by its column. */
type Signs = readonly { column: number; is: string; not: string }[];
/** A recorded dialog of one answer: the rows that its answers begin on, and what is another one in the row at the pointer. `quotes`: under its answers stand words of the agent's, or a part of a command. */
interface Recorded { agent: Agent; lines: string[]; labels: string[]; rows: number[]; signs: Signs; at: number; quotes: boolean }
/** By what the recording says that its answers are, from the last one up, and not by what a reader makes of the screen. */
function rowsOf(lines: readonly string[], labels: readonly string[]): number[] | null {
  const rows: number[] = [], own = lines.map((line) => bare(line.replace(HEAD, "")));
  for (const label of labels.toReversed()) {
    const words = bare(label.replace(/…$/, "")), end = rows[0] ?? lines.length, last = (is: (line: string) => boolean): number => own.findLastIndex((line, at) => at < end && line !== "" && is(line));
    const whole = last((line) => line === words), at = whole >= 0 ? whole : last((line) => line.startsWith(words) || (words.startsWith(line) && line.length >= Math.min(3, words.length)));
    if (at < 0) return null;
    rows.unshift(at);
  }
  return rows;
}
/** Which row the pointer is at, and by which signs that is seen; none where it is at none of them, or only a colour tells. */
function pointerIn(heads: readonly string[]): { at: number; signs: Signs } | null {
  const at = heads.findIndex((head, row) => head.split("").some((sign, column) => SIGNS.test(sign) && heads.every((other, one) => one === row || other[column] === " " || other[column] === "○"))), others = heads.filter((_, row) => row !== at);
  if (at < 0) return null;
  return { at, signs: heads[at]!.split("").flatMap((is, column) => { const not = others[0]![column]; return not !== undefined && not !== is && !/\d/.test(is) && others.every((head) => head[column] === not) ? [{ column, is, not }] : []; }) };
}
const dialogs = new Map(recordings().flatMap(({ agent, file, result }): [string, Recorded][] => {
  if (!/\.(?:txt|ansi)$/.test(file) || !agent.press) return [];
  const { question } = JSON.parse(readFileSync(result, "utf8")) as { question: Asked | null }, lines = Bun.stripANSI(readFileSync(file, "utf8")).trimEnd().split("\n");
  if (!question || question.many || question.options.length < 2) return [];
  const labels = question.options.map(({ label }) => label), rows = rowsOf(lines, labels), pointer = rows && pointerIn(rows.map((at) => HEAD.exec(lines[at]!)![0]));
  // without its colours some of it cannot be read
  return pointer && agent.question?.(lines.join("\n")) ? [[`${agent.id}: ${basename(file)}`, { agent, lines, labels, rows, ...pointer, quotes: question.prose === true || labels.some((label) => /['`]/.test(label)) }]] : [];
}));

/** What somebody may have written there: a list, what looks like an answer, or like the pointer. `of`: one of the dialog's own answers. */
interface Line { indent: number; sign: string; number: number | null; words: string; of: number | null }
/** Lines over the answers, or under one of them. */
interface Noise { line: Line; under: number | null }
function drawn({ agent, lines, labels, rows, signs, quotes }: Recorded, at: number, noise: readonly Noise[] = []): string {
  const isEdge = EDGE.has(agent.id), text = ({ sign, number, words, of }: Line): string => `${sign}${number === null ? "" : `${number}. `}${of === null ? words : labels[of % labels.length]}`;
  const side = /[│|]\s*$/.exec(lines[rows[0]!]!)?.[0], width = Bun.stringWidth(lines[rows[0]!]!), left = /^ *[│|]? */.exec(lines[rows[0]!]!)![0];
  const framed = (row: string): string => side === undefined ? row : `${row}${" ".repeat(Math.max(0, width - side.length - Bun.stringWidth(row)))}${side}`;
  // what stands under an answer is set in as its words are
  const inset = (row: number): string => { const head = HEAD.exec(lines[row]!)![0]; return left + " ".repeat(head.length - left.length); };
  const under = (row: number): string[] => noise.flatMap(({ line, under }) => quotes && under !== null && rows[under % rows.length] === row ? [framed(`${isEdge ? left : inset(row)}${" ".repeat(line.indent)}${text(line)}`)] : []);
  const over = noise.flatMap(({ line, under }) => under === null ? [framed(`${left}${" ".repeat(line.indent)}${text(line)}`)] : []);
  // its words may take more rows than one
  const ends = rows.map((row, i) => { const words = bare(labels[i]!.replace(/…$/, "")); let end = row + 1; while (end < (rows[i + 1] ?? lines.length) && bare(lines.slice(row, end).join("").replace(HEAD, "")).length < words.length) end++; return end; });
  return lines.flatMap((line, i) => {
    const row = rows.indexOf(i), own = row < 0 ? [] : signs, last = ends.indexOf(i + 1);
    return [...i === rows[0]! - 2 ? over : [], own.reduce((line, { column, is, not }) => `${line.slice(0, column)}${row === at ? is : not}${line.slice(column + 1)}`, line), ...last < 0 ? [] : under(rows[last]!)];
  }).join("\n");
}

/** Which row the keys for an answer take, a look before each: null where none is handed in. */
function takes(dialog: Recorded, id: string, draw: (at: number) => string): number | null {
  let { at } = dialog;
  for (let presses = 0; presses < 3 * dialog.rows.length; presses++) {
    const press = dialog.agent.press!(draw(at), { options: [id], text: null });
    if (!press || !("key" in press)) return null;
    const { key, last } = press, number = /^\d$/.test(key) ? dialog.rows.findIndex((row) => new RegExp(`^[^\\p{L}\\p{N}]*${key}\\b`, "u").test(dialog.lines[row]!)) : -1;
    if (last) return number >= 0 ? number : at;
    if (!/^(?:up|down|left|right)$/.test(key)) return null;
    at = Math.max(0, Math.min(dialog.rows.length - 1, at + (/^(?:down|right)$/.test(key) ? 1 : -1)));
  }
  return null;
}
/** Which of its answers these words are: the longest one that they begin with, or that begins like them where the card has it cut. */
function meant(shown: string, labels: readonly string[]): number {
  const words = bare(shown), like = labels.map((label) => { const own = bare(label.replace(/…$/, "")); return words === own ? Infinity : words.startsWith(own) ? own.length : own.startsWith(words) ? words.length : -1; });
  return like.indexOf(Math.max(...like));
}

const word = fc.string({ unit: fc.constantFrom("a", "e", "R", "7", "한", "글", "."), minLength: 1, maxLength: 9 });
const line = fc.record({
  indent: fc.nat({ max: 6 }), sign: fc.constantFrom("", "", "", "> ", "❯ ", "› ", "● ", "→ ", "▶ ", "- ", "[ ] "), number: fc.option(fc.integer({ min: 1, max: 12 }), { freq: 4 }),
  words: fc.array(word, { minLength: 1, maxLength: 5 }).map((words) => words.join(" ")), of: fc.option(fc.nat({ max: 5 }), { freq: 2 }),
});

test("whatever stands over its answers and under them, the keys for an answer end on the row whose words the card shows for it, whichever agent asks (#517, #8932)", () => {
  const noise = fc.array(fc.record({ line, under: fc.option(fc.nat({ max: 5 }), { freq: 3 }) }), { maxLength: 3 });
  // of OpenCode only the colours tell which button the keys are on, and a number takes its other answers
  expect([dialogs.size > 150, AGENTS.filter((agent) => agent.press && ![...dialogs.values()].some((one) => one.agent === agent)).map(({ id }) => id)]).toEqual([true, ["opencode"]]);
  fc.assert(fc.property(fc.constantFrom(...dialogs.keys()), noise, fc.nat({ max: 5 }), (name, noise, start) => {
    const one = dialogs.get(name)!, dialog = { ...one, at: start % one.rows.length }, { agent, labels } = dialog, draw = (at: number): string => drawn(dialog, at, noise);
    const asked = agent.question!(draw(dialog.at)) || null;
    for (const { id, label } of asked?.options ?? []) {
      const taken = takes(dialog, id, draw), isSame = asked!.options.length === labels.length;
      if (taken !== null) expect([id, label, labels[taken]]).toEqual([id, label, labels[meant(label, labels)]]);
      // one that has its keys without these lines has them with them too
      else if (isSame) expect([id, label, takes(dialog, id, (at) => drawn(dialog, at))]).toEqual([id, label, null]);
    }
  }), { numRuns: 1_500, examples: [["agy: 1.6.3-command-lines-60.ansi", [{ line: { indent: 3, sign: "", number: 2, words: "Eggs", of: null }, under: 1 }], 0]] });
});
