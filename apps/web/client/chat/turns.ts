import type { Entry } from "../../../../packages/wire/v1.ts";
import { isTrouble, type Sent } from "../outbox.ts";
import { kindOf } from "./did.ts";
import { isAsk, isAside, isPersons, type Row, type WorkRow } from "./rows.ts";

type Tool = Extract<Entry, { type: "tool" }>;

/** The one line in the place of what an agent did and said on its `way`, all but its last words. `took`: how long all of that was, null where nobody can tell. */
export interface TurnRow { kind: "turn"; id: string; way: readonly Row[]; took: number | null; open: boolean }
/** A row as it stands in the chat. `within`: the line of the turn that it belongs to, which is open. `out`: what was asked in one that is closed. */
export interface Line { row: Row | TurnRow; within?: string; out?: true }

/** Whether it is this row, by the id of any entry in it: a stretch of work that goes on further up since has another id then. */
export const isIn = (row: Row | TurnRow, id: string): boolean => row.kind === "work" ? row.entries.some((entry) => entry.id === id) : row.kind === "turn" ? row.id === id || row.way.some((one) => isIn(one, id)) : row.id === id || (row.kind === "entry" && row.tries?.some((one) => one.id === id) === true);
/** The ids of all that a line stands for. */
export const idsOf = ({ way }: Pick<TurnRow, "way">): string[] => way.flatMap((row) => row.kind === "work" ? row.entries.map(({ id }) => id) : row.kind === "entry" && row.tries ? row.tries.map(({ id }) => id) : row.id);

/** The calls of tools in it, but for questions: those stay in sight. */
export const toolsOf = (way: readonly Row[]): Tool[] => way.flatMap((row) => row.kind === "work" ? row.entries.filter((entry): entry is Tool => entry.type === "tool" && !isAsk(entry)) : []);
/** Whether this answers what the agent asked by a call of its own, and is no yes to another call. */
const isOwn = (sent: Sent): boolean => sent.what.kind === "answer" && !isTrouble(sent) && (sent.what.question.prose === true || sent.what.question.plan === true);
/** What it asked somebody there, each in a row of its own. Where that was answered from here the `next` row tells it. */
function asksOf(row: Row, next: Row | undefined): Row[] {
  const asks = row.kind === "work" ? row.entries.filter(isAsk) : [];
  if (next?.kind === "sent" && isOwn(next.sent)) asks.pop();
  return asks.map((ask) => ({ kind: "work", id: ask.id, of: (row as WorkRow).of, entries: [ask], took: null }));
}

/** What is no part of the record: what was sent from here, and what waits in the agent's own queue. */
export const isBeside = (row: Row): row is Exclude<Row, { of: string }> => !("of" in row);
/** Whether somebody's word stands there, or one from outside with which a turn begins: the agent answers that by itself. */
const isWord = (row: Row): boolean => isBeside(row) ? row.kind !== "sent" || row.sent.what.kind === "message" : row.kind === "entry" && (row.begins === true || isPersons(row.entry));
/** Words of the agent. A file that it handed to the person, a picture that it drew, or a question that it goes on without is none: that is for them, and stays in sight. */
const textIn = (row: Row): Extract<Entry, { type: "text" }> | null => row.kind === "entry" && row.entry.type === "text" && !row.entry.hands && !row.entry.asks && !row.entry.pictures ? row.entry : null;
/** What its program told on the way, where the agent did or said more after it: also a request that failed and that it got over. Not where somebody stopped it or its answer was cut off, nor a usage limit. */
const isPassed = (row: Row): boolean => row.kind === "entry" && row.entry.type === "note" && !row.entry.limit && row.entry.of !== "stop" && row.entry.of !== "cut";

/** Somebody stopped it there, or its answer was cut off: they may want to see how far it got. */
const isCut = (row: Row): boolean => row.kind === "entry" && row.entry.type === "note" && (row.entry.of === "stop" || row.entry.of === "cut");

/**
 * The rows, with what was done and said beside the last words of each turn as one line before those. `isOpen` says by the id
 * of an entry whether somebody has opened what it is in, `isWhole` whether that is not folded at all.
 */
export function fold(rows: readonly Row[], isOpen: (entry: string) => boolean, isWhole: (entry: string) => boolean): Line[] {
  const lines: Line[] = [];
  let part: Row[] = [], of: string | undefined;
  const over = (next?: Row): void => { lines.push(...folded(part, next, isOpen, isWhole)); part = []; };
  for (const row of rows) {
    const next = isBeside(row) ? of : row.of;
    if (isWord(row) || next !== of) over(row);
    of = next;
    if (isWord(row)) lines.push({ row }); else part.push(row);
  }
  over();
  return lines;
}

/** How long words are to whoever reads them: Hangul, kana and Chinese say as much with half the signs. */
const lengthOf = (text: string): number => text.replace(/[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu, "  ").length;
/** A heading, a table, code, or a list of two or more. */
const isOrdered = (text: string): boolean => /^ {0,3}(?:#{1,6}\s+\S|```|~~~|\S.*\n {0,3}(?:=+|-+)\s*$|\|?\s*:?-+:?\s*\|[\s:|-]*$)/m.test(text) || (text.match(/^\s*(?:[-*+]|\d+[.)])\s+\S/gm)?.length ?? 0) > 1;
/** Last words are a mere end up to this, and words before them an answer from `ANSWERS` on, or from `ORDERED` on where they are in order. */
const ENDS = 260, ANSWERS = 400, ORDERED = 180;
/** So many steps at most lie between an answer and the end of it, as a note that is kept. A list of what is to be done is none. */
const AFTER = 1;

/** The answer that an agent gave before a last step and a few words on that: the place of it, -1 where its last words, those that are `said`, are the answer. */
function answerBefore(part: readonly Row[], texts: readonly (Extract<Entry, { type: "text" }> | null)[], said: readonly boolean[]): number {
  const first = said.indexOf(true), end = texts.filter((_, i) => said[i]).map((one) => one!.text.trim()).join("\n").trim();
  if (first < 0 || lengthOf(end) > ENDS || isOrdered(end)) return -1;
  for (let at = first - 1, steps = 0; at >= 0; at--) {
    const row = part[at]!, text = texts[at];
    // some agents ask in words
    if (row.kind === "entry" && row.entry.type === "text" && row.entry.asks) return -1;
    if (row.kind === "work") {
      steps += toolsOf([row]).filter(({ name }) => kindOf(name) !== "plan").length;
      if (steps > AFTER || row.entries.some(isAsk)) return -1;
    } else if (text && !text.update) {
      const words = text.text.trim(), length = lengthOf(words);
      if (length >= (isOrdered(words) ? ORDERED : ANSWERS) && length >= lengthOf(end) * 1.5) return at;
    }
  }
  return -1;
}

/** What an agent did and said at one word of somebody, until the `next`. */
function folded(part: readonly Row[], next: Row | undefined, isOpen: (entry: string) => boolean, isWhole: (entry: string) => boolean): Line[] {
  const texts = part.map(textIn), last = texts.findLastIndex(Boolean), step = part.findLastIndex((row) => toolsOf([row]).length > 0), end = part.findLastIndex((row, i) => row.kind === "work" || texts[i]);
  // its last words may be several texts: all that it did not say on the way to another step
  const said = texts.map((text, i) => text !== null && (i === last || (i > step && !text.update)));
  // nor is an answer hidden behind a few words on what was done after it
  const answer = last > step ? answerBefore(part, texts, said) : -1;
  if (answer >= 0) said[answer] = true;
  const way = part.filter((row, i) => row.kind === "work" || (texts[i] && !said[i]) || (i < end && isPassed(row))), from = part.indexOf(way[0]!), to = part.indexOf(way.at(-1)!), tools = toolsOf(way).length;
  // a single step stands there itself
  if (last < 0 || from > last || tools === 0 || (tools === 1 && way.length === 1)) return part.map((row) => ({ row }));
  const ids = idsOf({ way });
  if (ids.some(isWhole)) return part.map((row) => ({ row }));
  // it was at it until somebody said more, or until the last that is told; of a call nobody knows when it was over
  const until = next?.kind === "entry" && next.during ? next : part.findLast((row) => row.kind === "work" || (row.kind === "entry" && row.entry.type !== "files" && !isAside(row.entry)));
  const id = `turn:${ids.at(-1)!}`, open = ids.some(isOpen), turn: TurnRow = { kind: "turn", id, way, took: until?.kind === "entry" ? until.after : null, open }, on = new Set(way), text = texts.filter((_, i) => said[i]).map((one) => one!.text).join("\n\n");
  return part.flatMap((row, i): Line[] => {
    // what is copied is what one sees
    const own: Line[] = open ? [i >= from && i <= to ? { row, within: id } : { row }] : on.has(row) ? asksOf(row, part[i + 1]).map((row) => ({ row, out: true })) : [{ row: row.kind === "foot" ? { ...row, text } : row }];
    return i === from ? [{ row: turn }, ...own] : own;
  });
}

/** The turn that a row stands in. */
const turnOf = (row: Row | undefined): string | undefined => row === undefined || isBeside(row) ? undefined : row.of;
/** The first row of the turn that this one stands in; -1 where it is in none. */
export const beginOf = (rows: readonly Row[], at: number): number => { const turn = turnOf(rows[at]); return turn === undefined ? -1 : rows.findIndex((row) => turnOf(row) === turn); };
/** The last entry in a row. */
const lastIn = (row: Row | undefined): string | undefined => row?.kind === "work" ? row.entries.at(-1)!.id : row?.id;

/** What somebody saw at work, as of the last time that it was told. */
export interface Watched {
  /** From the turn on that this entry is in nothing is folded; null where all is. `mid`: only from this entry on, as its turn had been over before that. */
  from: string | null; mid: boolean;
  /** The first that was here of the last turn, and the last message from here. */
  begin: string | undefined; sent: string | undefined;
  /** The last that the agent did, said or was told; what that was when it rested, and when somebody looked on. */
  last: string | undefined; rest: string | undefined; seen: string | undefined;
  /** The PC said that the agent works, and no last words have come since. `ended`: the last of its words and steps that was here as the PC said that it does not. */
  worked: boolean; ended: string | undefined;
}
/** `isAtWork` as the PC says, and `rests`: that it is not. `isIdle`: its PC itself says so, and not only the record, by which an agent rests that has just begun again. `follows`: they are at the end of the chat. `looks`: somebody has looked on since the last time. */
export interface Seen { isAtWork: boolean; rests: boolean; isIdle: boolean; follows: boolean; looks: boolean }

/**
 * A turn that somebody sees at work stays as it is until the agent rests and its last words are there: then it is folded for
 * whoever follows the end of the chat. For whoever reads further up as it ends nothing moves, and it stays until somebody says
 * the next thing. Where the agent goes on by itself the one before stays too: they may be reading that. What was over before they look is folded, and stays so. `at` finds the row that an entry is in.
 */
export function watched(rows: readonly Row[], before: Watched | null, { isAtWork, rests, isIdle, follows, looks }: Seen, at: (entry: string) => number): Watched {
  // another record stands there now
  const had = before && before.from !== null && at(before.from) < 0 ? null : before;
  const tail = rows.findLast((row) => row.kind !== "unread" && !(row.kind === "sent" && row.sent.waits)), first = beginOf(rows, rows.findLastIndex((row) => !isBeside(row))), word = rows[first];
  const last = lastIn(rows.findLast((row) => row.kind === "work" || (row.kind === "entry" && (row.entry.type === "text" || isWord(row)))));
  const sent = tail?.kind === "sent" && tail.sent.what.kind === "message" && !isTrouble(tail.sent) ? tail.id : had?.sent, isSaid = had !== null && sent !== had.sent;
  // a turn whose beginning comes in from further up is the same one
  const was = had?.begin === undefined ? -1 : at(had.begin), isNext = isSaid || (was >= 0 && beginOf(rows, was) !== first);
  let from = !had || (!looks && follows && last !== had.seen) ? null : had.from, mid = had?.mid === true;
  if (from !== null && follows && isNext) {
    // one that waits for the end of what the agent is at folds only what was before that
    if (isSaid && isAtWork) { if (at(from) < first) { from = word!.id; mid = false; } }
    else if (isSaid || (word?.kind === "entry" && isPersons(word.entry))) from = null; else {
      const before = beginOf(rows, rows.findLastIndex((row, i) => i < first && !isBeside(row)));
      if (before >= 0 && at(from) < before) { from = rows[before]!.id; mid = false; }
    }
  }
  // what comes in while they look is at work, though the PC may say so only later. Before anything came what it is at is not here yet
  const goesOn = last !== had?.last && looks && had !== null && (had.last === undefined || at(had.last) >= 0);
  if (from === null && (goesOn || (isAtWork && last !== had?.rest))) {
    // it had been over, and goes on without a word of anybody
    const over = had?.rest === undefined ? -1 : at(had.rest), on = first < 0 || over < first ? -1 : rows.findIndex((row, i) => !isBeside(row) && (i > over || (i === over && lastIn(row) !== had!.rest)));
    mid = on >= 0;
    from = (rows[on] ?? word)?.id ?? null;
  }
  // its last words are there: not what it said on the way, nor what stands there before a PC has told that it works
  const worked = isAtWork || had?.worked === true, end = rows.findLast((row) => row.kind === "work" || (row.kind === "entry" && (textIn(row) !== null || isWord(row) || isCut(row)))), words = end && textIn(end), told = lastIn(end);
  const isOver = isIdle && words != null && !words.update && (worked || words.ends === true);
  // only as it ends: whoever was further up then, and comes back to the end, finds it as they left it
  if (isOver && follows && had !== null && told !== had.ended) { from = null; mid = false; }
  return { from, mid, begin: word?.id, sent, last, rest: rests ? last : had?.rest, seen: looks ? last : had?.seen, worked: worked && !isOver, ended: isIdle ? told : had?.ended };
}
/** The first of the rows from which on nothing is folded. */
export const wholeFrom = (rows: readonly Row[], { from, mid }: Watched, at: (entry: string) => number): number => from === null ? rows.length : Math.max(0, mid ? at(from) : beginOf(rows, at(from)));
