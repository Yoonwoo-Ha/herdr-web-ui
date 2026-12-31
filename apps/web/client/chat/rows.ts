import type { Entry } from "../../../../packages/wire/v1.ts";
import { labelsIn } from "../labels.ts";
import { attachedIn, NAMED } from "./attached.ts";
import { isOpen, isTrouble, openedIn, type Sent } from "../outbox.ts";
import { kindOf } from "./did.ts";
import type { ChatView } from "./reader.ts";

export type Failed = Extract<Entry, { type: "note" }>;
/** What stands in the chat, from top to bottom: an entry, a stretch of work folded to one line, what can be done with an answer, or something sent from here. `of`: the turn it belongs to, by the entry that one began with; "" where that is not here. */
export type Row =
  | { kind: "entry"; id: string; of: string; entry: Exclude<Entry, { type: "tool" | "thinking" }>; /** For how long the agent had been at it by then, since somebody last said something; null where nobody can tell. */ after: number | null; /** A word from outside, by another session or a task, with which a turn begins. */ begins?: boolean; /** Said while the agent worked: its turn goes on. */ during?: boolean; /** Requests that failed and were tried again: this one, which is the first of them, and those right after it. */ tries?: readonly Failed[] }
  | WorkRow
  | { kind: "foot"; id: string; of: string; text: string; at: number | null }
  | SentRow
  | { kind: "queued"; id: string; entry: Extract<Entry, { type: "user" }> }
  | UnreadRow;
/** `took`: how long it was from what stands before it until what stands after it; null while it goes on, and where nobody can tell. `turn`, with the last of a turn that took much longer: how long all of that did. */
export type WorkRow = { kind: "work"; id: string; of: string; entries: Extract<Entry, { type: "tool" | "thinking" }>[]; took: number | null; turn?: number };
/** `waits`: at the last of the messages that wait for the agent. `unread`: it is one of those that by its record it has not read. `behind`: it goes only after another one that is on its way. */
type SentRow = { kind: "sent"; id: string; sent: Sent; unread?: true; waits?: Waits; behind?: true; /** Its PC holds it until the new conversation is there that was asked for before it. */ held?: true; /** A command of which only the terminal has an answer. */ silent?: boolean };
/** How many they are, and since when. */
interface Waits { n: number; since: number }
/** Below those that are `unread`, what is said of all of them. `now`: they can be read at once. */
export type UnreadRow = { kind: "unread"; id: "unread"; now: boolean } & Waits;

/**
 * The rows of a conversation, with the answers given from this device at their time and its messages at the end until the
 * record has them. `resting`: the last turn is over too. `begun`: its beginning is here; without it nothing sums up what the
 * oldest turn said and how long it took. Without `thinking` nothing is told of what the model thought.
 * `above`: by its request, above which entry one stands (`aboveOf`). Where that is not here it stays at the end.
 * `waits`: from which of the messages that went they wait for the agent, as it is at the one before or at something else; null
 * where none does. A command is carried out at once, or nobody can tell. Where its record tells what waits, that is the `queue`,
 * with what was not sent from here; `has` tells which of it was (`found`), `back` of what waits no more though nobody read it,
 * and `now` whether it can be read at once, null while nobody knows what became of it.
 */
export function rowsOf(entries: readonly Entry[], sent: readonly Sent[], { resting, thinking, begun = true, waits = null, above, clears, queue = [], has, back, now = null }: { resting: boolean; thinking: boolean; begun?: boolean; waits?: number | null; above?: ReadonlyMap<string, string> | undefined; clears?: true | undefined; queue?: readonly string[] | undefined; has?: Places | null; back?: ReadonlySet<string>; now?: boolean | null }): Row[] {
  const answers = sent.filter(({ what }) => what.kind === "answer").sort((a, b) => askedAt(a) - askedAt(b));
  const rows: Row[] = [];
  let own = sent.filter(({ what }) => what.kind === "message").map(row);
  // what came since somebody last said something, and whether that, and the beginning of the turn it belongs to, is here
  let part: Entry[] = [], whole = begun, since: number | null = null, timed = begun;
  // the last stretch of work of this turn; whether it goes on: since when, for how long a person was asked in it, and when something was told beside it
  let work: WorkRow | undefined, open: { since: number | null; asked: number; beside?: number | null } | null = null;
  // for how long a person was asked in this turn, and when what stands before the next stretch was told, undefined where that is not here
  let asked = 0, from: number | null | undefined = begun ? null : undefined;
  const askedFor = asking();
  // the turn that this belongs to; and since when the agent is at what somebody last said, or later by as long as a person was asked since
  let of = "", spoken: number | null = null;
  const close = (at: number | null | undefined): void => {
    if (work && open?.since && at && at < Infinity && at - open.asked > open.since) work.took = at - open.asked - open.since;
    open = null;
  };
  const told = (): void => {
    const said = part.flatMap((entry) => entry.type === "text" && !entry.update ? [entry] : []), last = said.at(-1);
    // what its program noted since stands below that
    if (whole && last) rows.splice(rows.findLastIndex((row) => row.kind === "entry" ? !isAside(row.entry) : row.kind !== "sent" || row.sent.what.kind !== "message") + 1, 0, { kind: "foot", id: `foot:${part[0]!.id}`, of, text: said.map(({ text }) => text).join("\n\n"), at: last.at });
  };
  const over = (): void => {
    // of a call it is told when it began, and of the last one nothing when it was over; but with a question its work was
    const last = part.findLast(isDone) ?? part.at(-1), end = last?.type === "tool" && !isAsk(last) ? null : last?.at, start = since ?? part[0]?.at, took = timed && start && end ? end - asked - start : 0;
    close(end);
    if (work && took - (work.took ?? 0) >= 5_000 && took * .9 > (work.took ?? 0)) work.turn = took;
    told();
    timed = true;
    work = undefined;
    asked = 0;
  };
  for (const [entry, how] of heard(entries, begun)) {
    // what a yes allowed runs from then on, and nobody knows for how long the person was asked for it
    for (; answers[0] && entry.at !== null && askedAt(answers[0]) < entry.at; from = null) { close(isProse(answers[0]) ? askedAt(answers[0]) : null); rows.push(row(answers.shift()!)); }
    if (how === "during") told(); else if (how) { over(); since = entry.at; from = null; of = entry.id; }
    const waited = askedFor(entry, how);
    asked += waited;
    if (spoken) spoken += waited;
    const after = spoken && how !== "begins" && entry.at && entry.at < Infinity ? entry.at - spoken : null;
    if (how) spoken = entry.at;
    if (open) open.asked += waited;
    if (how) { part = []; whole = true; }
    if (above?.size) {
      const isBelow = ({ id }: SentRow): boolean => above.get(id) === entry.id;
      rows.push(...own.filter(isBelow));
      own = own.filter((one) => !isBelow(one));
    }
    if (!how || how === "woken") part.push(entry);
    const last = rows.at(-1);
    if (entry.type !== "tool" && entry.type !== "thinking") {
      // what is told beside the work may come long after it, and with what changed no time is told
      if (!open || !(entry.type === "files" || isAside(entry))) close(entry.at); else if (entry.type !== "files") open.beside ??= entry.at;
      from = entry.at;
      // with a key of the terminal, and the line across the chat says it
      if (entry.type === "note" && entry.of === "output" && /^Compacted \([^()\n]+\)$/.test(entry.text)) continue;
      rows.push({ kind: "entry", id: entry.id, of, entry, after, begins: how === "begins" && !isPersons(entry), during: how === "during" });
      // its record has the command that made the conversation shorter only after that
      if (last?.kind === "entry" && last.entry.type === "note" && last.entry.of === "summary" && entry.type === "user" && /^\/compact(?!\S)/.test(entry.text) && (entry.at ?? Infinity) < (last.entry.at ?? 0)) rows.push(...rows.splice(-2, 1).map((summary) => ({ ...summary, of }) as Row));
    } else if (entry.type === "thinking" && !thinking) continue;
    else if (last?.kind === "work") last.entries.push(entry);
    else {
      close(open?.beside);
      rows.push(work = { kind: "work", id: entry.id, of, entries: [entry], took: null });
      open = { since: from === null ? entry.at : from ?? null, asked: 0 };
    }
  }
  rows.push(...answers.map(row));
  if (resting) over();
  const news = queue.length > 0 ? queued(own, queue, has, now) : own;
  const count = (all: SentRow[], since: (sent: Sent) => number): void => { const last = all.at(-1); if (last) last.waits = { n: all.length, since: since(all[0]!.sent) }; };
  const here = own.filter(({ sent }) => isOpen(sent)), first = here.find(({ sent }) => sent.turn) ?? here[0];
  for (const one of here) if (one !== first) one.behind = true;
  // while its files are on their way, or no try of it can have come there, its words are still here
  if (clears) for (const one of here) if (one.sent.turn && (one.sent.state === "sending" || one.sent.unsure) && (one.sent.went || one.sent.what.kind !== "message" || one.sent.what.files.length === 0)) one.held = true;
  if (waits !== null && queue.length === 0) count(own.filter(({ sent }) => sent.state === "delivered" && !sent.opened && !isUnwritten(sent) && !back?.has(sent.request)).slice(waits), ({ settled }) => settled!);
  return [...retried(rows), ...news];
}

/**
 * The rows, where a stretch of work of which earlier steps have come in since keeps the id that it had: on the screen it stays
 * the same one, as high as it was and with what is open in it. `names` has the ids so far, by the step that each began with.
 */
export const steady = (rows: readonly Row[], names: Map<string, string>): Row[] => rows.map((row) => {
  if (row.kind !== "work") return row;
  const had = row.entries.find(({ id }) => names.has(id)), name = had && names.get(had.id), id = row.entries.find((step) => step.id === name)?.id ?? row.id;
  names.set(row.id, id);
  return { ...row, id };
});

/** What was sent from here, those marked that wait in the agent's own queue, with what waits there from elsewhere in its place among them. */
function queued(own: SentRow[], queue: readonly string[], has: Places | null | undefined, now: boolean | null): Row[] {
  const rows: Row[] = [], times = new Map<string, number>();
  let done = 0, since: number | undefined;
  for (const [i, text] of queue.entries()) {
    const at = own.findIndex(({ id }) => has?.get(id) === i), one = own[at];
    if (one) {
      const { sent } = one;
      since ??= sent.settled ?? sent.made;
      // whatever its own request came to, it is there
      Object.assign(one, { unread: true, ...sent.state !== "delivered" && { sent: { ...sent, state: "delivered", settled: sent.made } } });
      if (at >= done) { rows.push(...own.slice(done, at + 1)); done = at + 1; }
    } else {
      since ??= 0;
      const name = `queued:${text.slice(0, 80)}`, nth = times.get(name) ?? 0, id = `${name}:${nth}`;
      times.set(name, nth + 1);
      rows.push({ kind: "queued", id, entry: { type: "user", id, at: null, text, files: [] } });
    }
  }
  if (now !== null) rows.splice(rows.findLastIndex((row) => row.kind === "queued" || (row.kind === "sent" && row.unread)) + 1, 0, { kind: "unread", id: "unread", n: queue.length, since: since!, now });
  return [...rows, ...own.slice(done)];
}

/** What may stand between a request that failed and what the agent did next, without being that. */
const isBetween = (row: Row | undefined): boolean => row?.kind === "entry" && (row.entry.type === "files" || (row.entry.type === "note" && !row.entry.failed && !row.entry.limit && row.entry.of !== "stop"));
/** The rows with one for all requests in a row that failed and were tried again; an answer that was cut off is none of them. The last one says what went wrong as long as nothing came after it. */
function retried(rows: readonly Row[]): Row[] {
  const failedIn = (row: Row | undefined): Failed | null => row?.kind === "entry" && row.entry.type === "note" && row.entry.failed && !row.entry.limit && row.entry.of !== "cut" ? row.entry : null;
  const all: Row[] = [];
  let run: { id: string; tries: Failed[] } | null = null;
  rows.forEach((row, i) => {
    const failed = failedIn(row);
    if (!failed && run && isBetween(row)) { all.push(row); return; }
    const next = failed && rows.slice(i + 1).find((next) => !isBetween(next));
    if (!failed || !next || !(failedIn(next) || next?.kind === "work" || (next?.kind === "entry" && next.entry.type === "text"))) { run = null; all.push(row); return; }
    if (run) { run.tries.push(failed); return; }
    all.push({ ...row as Extract<Row, { kind: "entry" }>, ...run = { id: row.id, tries: [failed] } });
  });
  return all;
}

/**
 * What an entry is to the turns: a word of a person, or of a session or a task that woke the agent, with which one `begins`; a
 * person's `during` one, which goes on; or the first that an agent did or said that was `woken` by something of which its record
 * tells nothing here, as the end of a command. The others belong to the turn that is there.
 */
type How = "begins" | "during" | "woken" | null;

/** The entries, each with what it is to the turns. `begun`: nothing comes before the first of them. */
function* heard(entries: readonly Entry[], begun: boolean): Generator<[Entry, How]> {
  // the last the agent did since somebody last said something, whether that is here, and whether it was said while the agent worked
  let did: Entry | null = null, whole = begun, goes = false;
  for (const entry of entries) {
    const own = isPersons(entry), rested: boolean = did ? isOver(did) : !goes;
    const how: How = own ? rested || (did && isCut(did, entry)) ? "begins" : "during"
      : entry.type === "note" && (entry.of === "session" || entry.of === "task") ? rested && (did || whole) ? "begins" : null
      : did?.type === "text" && did.ends && isDone(entry) && entry.type !== "note" ? "woken" : null;
    if (how) { whole = true; goes = how === "during"; }
    if (isDone(entry)) did = entry; else if (how) did = null;
    yield [entry, how];
  }
}

/**
 * When the last turn of these entries began, or later by as long as a person was asked in it; null where that is not here.
 * `since`: when the agent set to work by its status, which is a little before the first that is seen of it.
 */
export function begunAt(entries: readonly Entry[], begun: boolean, since?: number): { at: number | null } | null {
  let from: { at: number | null } | null = null, last: Entry | undefined;
  const askedFor = asking(since);
  for (const [entry, how] of heard(entries, begun)) {
    const waited = askedFor(entry, how);
    if (how === "woken" && last?.at && entry.at && since && since > last.at && since < entry.at) from = { at: since }; else if (how && how !== "during") from = { at: entry.at };
    else if (from?.at) from.at += waited;
    last = entry;
  }
  // it has the answer, and has done nothing with it yet
  if (from?.at) from.at += askedFor(null, null);
  return from;
}

/**
 * Tells of one entry after the other for how long a person was asked before it: that was their time, and not the agent's.
 * What it called beside the question began in the same moment. The agent set to work again at `since` by its status, which is
 * nearer to the answer than the first that is seen of it.
 */
function asking(since?: number): (entry: Entry | null, how: How) => number {
  let from: number | null = null;
  return (entry, how) => {
    if (how && how !== "during") from = null;
    const at = entry ? entry.at : since, until = from && since && since > from && at && since < at ? since : at, waited = from && until && until < Infinity ? Math.max(0, until - from) : 0;
    if (waited > 0) from = null;
    if (entry && isAsk(entry)) from ??= entry.at;
    return waited;
  };
}
export const isAsk = (entry: Entry): boolean => entry.type === "tool" && kindOf(entry.name) === "ask";

/** The last of them that tells how the agent stands: not what its program notes beside it, nor what changed, which is told after its last words. */
export const lastTold = (entries: readonly Entry[]): Entry | undefined => entries.findLast((entry) => entry.type !== "files" && !isAside(entry));
/** Whether nothing is to be done after it: an answer, a stop, an error, or what a command of the person's own printed. */
export const isEnd = (last: Entry | undefined): boolean => last !== undefined && (last.type === "note" && last.of === "output" || (isDone(last) && isOver(last)));

/**
 * Whether the record says that the turn is over: somebody stopped it, or its program wrote that it is. An answer alone does
 * not, as an agent may go on by itself after it. Nor is it over where a message waits that it takes up at once.
 */
export function hasEnded(view: ChatView | null, sent: readonly Sent[]): boolean {
  if (view?.from !== "record" || view.writing || view.waits || view.queue) return false;
  const carried = printedBy(sent, view);
  const last = lastTold(view.entries);
  if (!view.runs?.over && !(last?.type === "note" && last.of === "stop")) return false;
  const has = found(sent, view);
  return !sent.some(({ request, what, state, entry, opened, shown }) => what.kind === "message" && state === "delivered" && !opened && !shown && entry === undefined && !has.has(request) && !carried.get(request));
}

/** What its program notes beside a turn, as what was done while nobody looked. */
export const isAside = (entry: Entry): boolean => entry.type === "note" && !entry.failed && (entry.of === undefined || entry.of === "summary" || entry.of === "recap");
/** Whether the agent did or said it, or was kept from it. */
const isDone = (entry: Entry): boolean => entry.type === "tool" || entry.type === "thinking" || entry.type === "text" || (entry.type === "note" && (entry.of === "stop" || entry.failed === true));
/** Whether an agent whose last deed this is had nothing more to do: it answered, was stopped, or failed. */
const isOver = (last: Entry): boolean => (last.type === "text" && !last.update) || last.type === "note";

/** After so long without a word the agent was not at it any more: its program was closed, and somebody took the conversation up again. */
const SILENT_MS = 30 * 60_000;
/** Whether its work had been cut off after `last`, though nothing says so, when somebody said this. */
const isCut = (last: Entry, { at }: Entry): boolean => (last.type === "tool" && last.ok === null) || (at !== null && last.at !== null && at - last.at > SILENT_MS);

/** Whether a person said it, or ran it. */
export const isPersons = (entry: Entry): boolean => entry.type === "user" || (entry.type === "note" && entry.of === "output");

/** Whether the agent asked it itself, which its record tells, and not its program before a call. */
const isProse = ({ what }: Sent): boolean => what.kind === "answer" && what.question.prose === true;
/** By the PC's clock, as the entries are: a phone's own may be minutes off. */
const askedAt = ({ what, made }: Sent): number => what.kind === "answer" ? what.question.asked : made;

type Message = Extract<Sent["what"], { kind: "message" }>;
const row = (sent: Sent): SentRow => ({ kind: "sent", id: sent.request, sent });

/**
 * Claude's record has a blank after the `!` of a command for the shell, and Antigravity's none of the icons that a font brings along, as those
 * of a prompt. Nobody's has a control character: a terminal is given none (`typable`).
 */
const words = (text: string): string => text.replace(/[^\P{Cc}\t\n\r]|\p{Co}/gu, "").replace(/\s+/g, " ").trim().replace(/^! ?/, "! ");

/** What stands in a chat for an agent of which no record is found: it is no conversation yet. */
const SCREEN = "terminal";
type Of = Pick<ChatView, "conversation" | "entries" | "queue" | "gone" | "ahead">;
/** By its request, what a message sent from here is now: the entry it is, or which one of those that wait in the agent's own queue. */
export type Places = ReadonlyMap<string, string | number>;

/** Whether it was written in another conversation. There it stands, and its ids may be the same as here. */
const isElsewhere = ({ conversation }: Message, view: Of): boolean => conversation !== null && view.conversation !== null && conversation !== view.conversation;

/** Where the entries begin that came after it was written; null where that place is not here, and undefined where nothing tells it, as before the chat was there. */
function placeOf({ after }: Message, { entries, gone }: Of): number | null | undefined {
  if (after === null || after === SCREEN) return undefined;
  const at = entries.findIndex(({ id }) => id === after);
  if (at >= 0) return at + 1;
  if (!gone?.has(after)) return null;
  const before = gone.get(after);
  return before === null ? 0 : entries.findIndex(({ id }) => id === before) + 1 || null;
}

/**
 * Whether it was written in this conversation before any record had a word of that. One without a name may be the next one by now, as
 * after a `/clear`: there only a page can tell that has looked on since the message went. What an agent was started with is no such one.
 */
const isFirst = ({ what, settled = 0 }: Sent, { conversation, since = Infinity }: ChatView): boolean => what.kind === "message" && !what.begun
  && (what.after === null || what.after === SCREEN) && (what.conversation === null ? settled > since : what.conversation === conversation);

/**
 * What came after it was written; nothing where that place is not here. Between that place and this message somebody else may have said
 * the same, which was not read here yet: that is older by the clock of the PC. This device's own may be set once meanwhile, shortly
 * before the message or after it: by the one that is further ahead of the PC's nothing is taken for older that may be the message.
 */
function sinceIn({ made }: Sent, what: Message, view: Of): readonly Entry[] {
  const place = placeOf(what, view), since = made - (what.ahead === undefined || view.ahead === undefined ? CLOCKS_MS : Math.max(what.ahead, view.ahead) + SECOND_MS);
  return place === null ? [] : view.entries.slice(place).filter(({ at }) => (at ?? Infinity) > since);
}

/** What `Sent.entry` calls an entry. */
const nameIn = ({ conversation }: Of) => ({ id }: Entry): string => `${conversation} ${id}`;

/** Whether this entry is the message, by its words. Files follow them as paths, or as whatever the agent makes of them. */
function isSaid(entry: Entry, { text, files }: Message): boolean {
  if (entry.type !== "user") return false;
  // labels alone say nothing of which message it is
  const pictures = files.filter(({ file }) => isPicture(file)).length, mine = pictures > 0 && NAMED.test(text) ? "" : words(text), said = words(entry.text);
  // where the record has paths they tell it from another one with the same words
  if (files.some(({ path }) => path !== undefined) && attachedIn(entry.text, () => false).files.length > 0 && !files.some(({ path }) => path !== undefined && said.includes(words(path)))) return false;
  // a label that somebody only wrote is none of a message with a picture
  return files.length === 0 ? said === mine && !(NAMED.test(text) && entry.pictures) : mine ? said.startsWith(mine) : (pictures > 0 && entry.pictures === pictures) || files.some(({ name, path }) => said.includes(words(path ?? name)));
}

/** How it is known again on a terminal, where its program draws the rest in its own way: by its letters, or by its signs where it has none. */
const lettersOf = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, ""), signsOf = (text: string): string => text.replace(/[\s\p{Cf}\p{Mn}]+/gu, "");
const wordsOf = (text: string): string => ` ${text.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** A message of SURE letters is there by no chance, and is known by its first BEGINS ones. One line of no more than SHORT signs no program draws as a mark for something pasted. */
const SURE = 10, BEGINS = 40, SHORT = 150;
/** What stands beside a row of what was said: its time, a panel, or the end of a frame. */
const BESIDE = /(?:\s{2,}|[│┃]|\s\d?\d:\d\d).*$|\|\s*$/;
/** What was found of a message, and where: it is asked for many times as long as a chat is drawn. */
const looked = new WeakMap<Message, readonly [there: ChatView["entries"], is: boolean | undefined]>();
/**
 * Whether the terminal's text, which stands for the record, shows a message. All programs have it on rows of its own, however they frame and break it, or
 * only a mark for a paste that is as long. undefined where nobody can tell: it has no letters, or its beginning may be there in something else.
 */
function seenIn(what: Message, { entries }: ChatView): boolean | undefined {
  const had = looked.get(what);
  if (had?.[0] === entries) return had[1];
  const { text, files } = what, there = entries.map((entry) => "text" in entry ? entry.text : "").join("\n"), hasLetters = lettersOf(text) !== "";
  // not all draw the line that begins or ends code
  const of = (line: string): string => /^\s*```/.test(line) ? "" : hasLetters ? lettersOf(line) : signsOf(line), own = text.split("\n").map(of).filter(Boolean);
  const mine = own.join(""), isKnown = hasLetters && mine.length >= SURE, enough = Math.min(mine.length, BEGINS);
  // as a row is first: a message may have itself what looks as if it stood beside it
  const isThere = own.length > 0 && [/$/, BESIDE].some((beside) => {
    const rows = there.split("\n").map((row) => of(row.replace(/^[\s│┃|>❯›●]+/, "").replace(beside, ""))).filter(Boolean);
    return rows.some((_, at) => {
      if (own.every((line, i) => rows[at + i] === line)) return true;
      // a few letters fill no row: under each other they are of several messages
      let got = "";
      for (let next = at; isKnown && got.length < enough && next < rows.length; next++) got += rows[next]!;
      return isKnown && got.length >= enough && mine.startsWith(got);
    });
  });
  const lines = text.trimEnd().split("\n").length + files.length, isLong = lines > 1 || text.length > SHORT;
  const isMarked = isLong && [...there.matchAll(/\[paste[^\]]*?(\d+) (line|char)/gi)].some(([, many, sort]) => (sort === "char" ? [text.length] : [lines, lines - 1]).includes(Number(many)));
  const mayBe = !hasLetters || (isLong && /\[(?:paste|image)/i.test(there)) || (isKnown && lettersOf(there).includes(mine.slice(0, SURE))) || wordsOf(there).includes(wordsOf(text.trim().split("\n")[0]!));
  const is = isThere || isMarked || (mayBe ? undefined : false);
  looked.set(what, [entries, is]);
  return is;
}
const isShown = (what: Message, view: ChatView): boolean => view.from !== "record" && seenIn(what, view) === true;

/** Whether this one that waits in the agent's queue is the message: Claude has one for the shell there without its sign, and pictures by their number. */
function isQueued(said: string, { text, files }: Message): boolean {
  const mine = words(text), pictures = files.filter(({ file }) => isPicture(file)).length, named = labelsIn(said).length - labelsIn(text).length;
  return files.length === 0 ? words(said) === mine || words(`!${said}`) === mine
    : words(said).startsWith(mine) && ((pictures > 0 && named === pictures) || files.some(({ name, path }) => said.includes(path ?? name)));
}

/**
 * By its request, the entry that each message of `sent` is, or its place among those that wait in the agent's queue, of those
 * of which that was not known yet. No entry is two of them, nor is one that waits. One whose place is here goes before one that
 * may be anywhere, and one that was delivered, or is on its way, before one of which nobody knows whether it arrived. Of one
 * whose place is not here no entry is said to be it: the same words may be another's. What waits now is all here.
 */
export function found(sent: readonly Sent[], view: Of): Map<string, string | number> {
  const all = new Map<string, string | number>(), taken = new Set<string | number | undefined>(sent.map(({ entry }) => entry)), nameOf = nameIn(view);
  const open = sent.flatMap((item) => {
    const { what, state, unsure, entry } = item;
    // what never left is not there, though somebody may have written the same elsewhere, nor one whose files are still on their way
    if (what.kind !== "message" || entry !== undefined || isElsewhere(what, view) || item.noEnter || state === "refused" || ((state === "waiting" || state === "expired") && !unsure) || (state === "sending" && what.files.some(({ path }) => path === undefined))) return [];
    const place = placeOf(what, view);
    return [{ item, what, rank: place === null ? 4 : place === undefined ? 3 : state === "delivered" ? 0 : state === "unclear" || state === "missing" ? 2 : 1 }];
  });
  for (const { item, what } of open.sort((a, b) => a.rank - b.rank || (a.rank === 3 ? b.item.made - a.item.made : 0))) {
    const entry = sinceIn(item, what, view).find((entry) => isSaid(entry, what) && !taken.has(nameOf(entry))), place = entry ? nameOf(entry) : view.queue?.findIndex((text, i) => isQueued(text, what) && !taken.has(i)) ?? -1;
    if (place === -1) continue;
    taken.add(place);
    all.set(item.request, place);
  }
  return all;
}

/** What agents take without a word of it in their record: a command, but not a path, code for Python, a block of context, and "." or "c", that let Oh My Pi go on. */
const UNWRITTEN = /^\s*(?:\/[^\s/]*(?:\s|$)|[!<]|\$\$?\s|[.c]\s*$)/;
export const isUnwritten = ({ what }: Sent): boolean => what.kind === "message" && UNWRITTEN.test(what.text);

/** Whether it may call a command or a skill, so that the names of the agent's own are asked for (called.ts). */
export const mayCall = (text: string): boolean => /(?:^|[^\w/.:~$@#\\-])[/$]\S/.test(text);

/** By what they are here, the words of the messages from here. */
const ownIn = (sent: readonly Sent[], has: Places): Map<string | number | undefined, string> => new Map(sent.flatMap(({ request, what, entry = has.get(request) }) => what.kind === "message" ? [[entry, words(what.text)] as const] : []));

/** Whether somebody has said something in the conversation of an agent that was started at that time. One that began long before or after is another one. */
const isBegun = (entries: readonly Entry[], started: number): boolean => { const first = entries.find(({ type }) => type === "user"); return first !== undefined && (first.at === null || Math.abs(first.at - started) < CLOCKS_MS); };
/**
 * Whether nobody has seen yet that a new agent heard what it was started with: it may ask something first, or have ended. And of the first message of a
 * conversation, as long as no record has a word of that: it is in its place, also once the terminal has shown it and an empty record of the same name is there again.
 */
function isUnheard(item: Sent, view: ChatView): boolean {
  const { what, shown } = item, { from, why, entries } = view;
  if (what.kind !== "message" || (isUnwritten(item) && (from === "record" || !what.begun))) return false;
  if (!what.begun && !(isFirst(item, view) && (from === "record" ? entries.length === 0 : why === "none" && !shown))) return false;
  if (from === "record") return !entries.some(({ type }) => type === "user");
  // where no record will ever tell, a sign of it is enough
  return why === "none" ? !isShown(what, view) : seenIn(what, view) === false;
}

/**
 * Whether the agent took a message and its record goes on without it: from where that was written, all that somebody said
 * is another message from here. Where that place is not here, or this one may have been joined to another, nobody can tell.
 * Where no record is found that is so of the first message of a conversation, for a page that has looked on since and a terminal
 * that surely does not show it. What that has shown once is not missing before a record goes on without it.
 */
export function isMissing(item: Sent, view: ChatView, sent: readonly Sent[], has: Places): boolean {
  const { request, what, state, entry, settled } = item;
  if (what.kind !== "message" || state !== "delivered" || entry !== undefined || has.has(request) || UNWRITTEN.test(what.text)) return false;
  if (view.from !== "record") return !what.begun && isUnheard(item, view) && settled! > (view.since ?? Infinity) && seenIn(what, view) === false;
  if (item.shown && view.entries.length === 0) return false;
  const first = isFirst(item, view);
  if (what.begun ? view.before !== null || !isBegun(view.entries, settled!) : !first && what.conversation !== view.conversation) return false;
  const place = what.begun ? 0 : first ? isWhole(view) ? 0 : null : placeOf(what, view) ?? null, mine = what.files.some(({ file }) => isPicture(file)) && NAMED.test(what.text) ? "" : words(what.text), nameOf = nameIn(view), others = ownIn(sent, has);
  const holds = (said: string): boolean => mine ? ` ${said} `.includes(` ${mine} `) : what.files.some(({ name, path }) => said.includes(words(path ?? name)));
  return place !== null && view.entries.slice(place).every((said) => {
    const other = others.get(nameOf(said));
    return said.type !== "user" || (what.begun ? !holds(words(said.text)) : other !== undefined && (words(said.text) === other || !holds(words(said.text))));
  });
}

/** Whether the conversation is here from its first word on: not where the device kept only its end, nor what is left of one that was made shorter. */
const isWhole = ({ entries: [top], before, after }: ChatView): boolean => before === null && (top === undefined || (after !== null && !(top.type === "note" && top.of === "summary")));

/** The beginning of what a person wrote in it, without the files that went along. */
export function wroteIn(row: Row): string {
  const text = row.kind === "sent" && row.sent.what.kind === "message" ? row.sent.what.text : row.kind === "entry" && "text" in row.entry ? attachedIn(row.entry.text.slice(0, 2_000), () => false).words : "";
  return text.slice(0, 400).replace(/\s+/g, " ").trim().slice(0, 120);
}

/** Whether that is told of it: not while anything waits in the agent's own queue, as this may be it. */
export const neverCame = (item: Sent, view: ChatView, sent: readonly Sent[], has: Places): boolean => !view.waits && isMissing(item, view, sent, has);
/** The same message, said in the conversation of the record that goes on without it: what the terminal shows while that is out of reach says nothing of it any more. */
export const saidIn = (item: Sent, { conversation, entries }: ChatView): Sent =>
  item.what.kind === "message" && item.what.conversation === null && entries.length > 0 ? { ...item, what: { ...item.what, conversation } } : item;

/** Whether it stands further up than what is here, or in another conversation: nothing here tells what became of it. */
const isEarlier = (item: Sent, what: Message, view: ChatView): boolean => view.from === "record" && view.entries.length > 0
  && (isElsewhere(what, view) || placeOf(what, view) === null || (placeOf(what, view) === undefined && madeAt(item, view) < sinceOf(view.entries)));

/** Whether one that waited in the agent's own queue does so no more, though its record does not have it: somebody took it back at the terminal, or the program ended. Not one that a long chat may have further up, nor a command, which the record has late or never. */
export const isBack = (item: Sent, view: ChatView, has: Places): boolean => item.what.kind === "message" && item.state === "delivered" && item.entry === undefined && !has.has(item.request)
  && view.from === "record" && !isUnwritten(item) && !isElsewhere(item.what, view) && !isEarlier(item, item.what, view);

const linesOf = (text: string): string => `\n${text.split("\n").map(words).filter(Boolean).join("\n")}\n`;
/** Whether all its lines stand in something that was said since, or that waits, as of one that somebody took back and sent anew with more. What was sent from here as it stands there is none of that, and files are more than their words. */
export function isJoined(item: Sent, view: ChatView, sent: readonly Sent[], has: Places): boolean {
  const { what } = item;
  if (what.kind !== "message" || what.files.length > 0) return false;
  const mine = linesOf(what.text), others = ownIn(sent, has), nameOf = nameIn(view), holds = (text: string, at: string | number): boolean => others.get(at) !== words(text) && linesOf(text).includes(mine);
  return sinceIn(item, what, view).some((entry) => entry.type === "user" && holds(entry.text, nameOf(entry))) || view.queue?.some(holds) === true;
}

/**
 * Of commands that were carried out and that the record does not have, by their requests: the entry that is what one
 * printed, which says itself nothing of who asked; null where the record has nothing at all since.
 */
export function printedBy(sent: readonly Sent[], view: ChatView, has: Places = found(sent, view)): Map<string, string | null> {
  const all = new Map<string, string | null>(), taken = new Set<string>();
  const commands = view.from !== "record" ? [] : sent.flatMap(({ request, what, state, entry, opened, settled, made }) =>
    what.kind === "message" && state === "delivered" && !opened && entry === undefined && !has.has(request) && /^\s*\/[^\s/]*(?:\s|$)/.test(what.text) && !isElsewhere(what, view) ? [{ request, what, settled, made }] : []);
  for (const [i, { request, what, settled }] of commands.entries()) {
    // the first thing said has no place to count from: then the times tell
    const place = placeOf(what, view), near = ({ at }: Entry): boolean => at === null || Math.abs(at - settled!) < CLOCKS_MS;
    if (place === null) continue;
    const since = (place === undefined ? view.entries.filter(near) : view.entries.slice(place)).filter((one) => !isAside(one) && !taken.has(one.id)), next = since.find(isPersons);
    // where fewer printed something than were sent, what came only after the next one was sent is not of this one
    const later = commands[i + 1], rest = commands.length - i, printed = since.filter((one) => isPersons(one) && one.type === "note").length;
    if (later && later.what.after === what.after && printed > 0 && printed < rest && next?.type === "note" && next.at !== null && next.at >= later.made) { if (!TOLD_ELSEWHERE.test(what.text)) all.set(request, null); }
    else if (next?.type === "note" && near(next)) { taken.add(next.id); all.set(request, next.id); } else if (since.length === 0 && !TOLD_ELSEWHERE.test(what.text)) all.set(request, null);
  }
  return all;
}

/** Of these the chat shows by itself what came of them, or there is nothing left that could. */
const TOLD_ELSEWHERE = /^\s*\/(?:compact|compress|clear|new)\b/i;
/** So long it is said of a command that its answer is in the terminal. */
const SILENT_FOR_MS = 10 * 60_000;
/**
 * What was delivered and is over, though the record never had it, as `/model`: the agent has rested since with nothing in its
 * queue, or has no record; not one that `isMissing`, or may stand further up, or opened a view that may be there still, or whose output is here. A command also
 * where the agent came to something that was sent after it. And what was missing, once it `isJoined` to something else.
 */
export function spent(sent: readonly Sent[], view: ChatView, resting: boolean, now = Date.now()): Set<string> {
  const has = found(sent, view), opened = openedIn(sent, now), carried = printedBy(sent, view, has), last = sent.findLastIndex(({ request, entry }) => entry !== undefined || typeof has.get(request) === "string");
  const isOver = (item: Sent, at: number): boolean => item.what.kind === "message" && item.entry === undefined && !has.has(item.request)
    && !carried.get(item.request) && !(carried.has(item.request) && now - item.settled! < SILENT_FOR_MS) && (item.state === "missing" ? isJoined(item, view, sent, has) : item.state === "delivered"
    && (((resting || view.from !== "record") && !view.waits && now - item.settled! > GONE_MS && item !== opened && !isAbove(item, view, now) && !isMissing(item, view, sent, has) && !isUnheard(item, view)) || (at < last && isUnwritten(item))));
  return new Set(sent.filter(isOver).map(({ request }) => request));
}

/** Whether a message that is `spent` is over for good though no record stands there: one may still come, with this one or without it. */
export const isOverThere = (item: Sent, view: ChatView): boolean => item.what.kind !== "message" || (item.what.conversation === null && (view.why !== "none" || isUnwritten(item)));
/**
 * Whether it is over as far as the terminal tells, which stands for the record: it was `spent`, or is in sight there, but not right after it went, as that
 * may be the line in which it was written. So is one that was called missing before that. Not one of a conversation whose record is only out of reach.
 */
export function isDoneThere(item: Sent, view: ChatView, done: ReadonlySet<string>, now = Date.now()): boolean {
  const { request, what, state, shown, settled = Infinity } = item;
  return what.kind === "message" && !shown && view.from !== "record" && (what.conversation === null || isFirst(item, view))
    && (state === "missing" ? isShown(what, view) : state === "delivered" && (done.has(request) || (now - settled > SLOW_MS && isShown(what, view))));
}

/** So long after it was delivered nothing is said of the reply to a message, as most are told as working by then, and so long at most one is awaited. */
const SLOW_MS = 2_000, AWAITED_MS = 60_000;
/**
 * From when and until when a chat says that the reply is awaited to a message from here, with which the record ends, while its agent is
 * told to rest: of Hermes nothing tells for some seconds that it works. null where nobody can tell that one will come: a command may have
 * none, and an agent that was at work after it had the message, last at `worked`, may have been stopped.
 */
export function awaited(sent: readonly Sent[], view: ChatView, has: Places, worked = 0): { from: number; until: number } | null {
  const last = view.from === "record" && !view.writing ? lastTold(view.entries) : undefined;
  if (last?.type !== "user") return null;
  const name = nameIn(view)(last), item = sent.find(({ request, entry = has.get(request) }) => entry === name);
  if (!item || isUnwritten(item)) return null;
  const since = item.settled ?? item.made;
  return worked >= since ? null : { from: since + SLOW_MS, until: since + AWAITED_MS };
}

/** The command that makes a conversation shorter. */
const SHORTENS = /^\s*\/(?:compact|compress)(?!\S)/i;
/**
 * By its request, above which entry a message stands. One that went wrong: above the first that was sent from here after that. Who
 * sent it had seen what went wrong, at the end; what was said elsewhere moves it nowhere, as nobody may have seen it here. And a
 * command that made the conversation shorter, of which many a record has no word: above the line that says so, unless that is of before.
 */
export function aboveOf(sent: readonly Sent[], view: Of, has: Places): Map<string, string> {
  const of = `${view.conversation} `, said = sent.flatMap(({ request, made, entry = has.get(request) }) => typeof entry === "string" && entry.startsWith(of) ? [{ made, id: entry.slice(of.length) }] : []);
  const nextOf = (one: Sent): { id: string } | undefined => {
    const { what, state } = one, place = what.kind === "message" && state === "delivered" && SHORTENS.test(what.text) && !isElsewhere(what, view) && placeOf(what, view);
    return isTrouble(one) ? said.find(({ made }) => made > one.settled!) : typeof place === "number" ? view.entries.slice(place).find((entry) => entry.type === "note" && entry.of === "summary" && (entry.at ?? Infinity) > one.made) : undefined;
  };
  return new Map(sent.flatMap((one) => { const next = has.has(one.request) ? undefined : nextOf(one); return next ? [[one.request, next.id]] : []; }));
}

const sinceOf = (entries: readonly Entry[]): number => entries.find(({ at }) => at !== null)?.at ?? Infinity;
/** When it was written by the clock of its PC, as entries are. */
const madeAt = ({ made }: Sent, { ahead = 0 }: Of): number => made - ahead;
/** The clocks of two devices differ by less, where nobody has told by how much; and many a record has whole seconds. */
const CLOCKS_MS = 10 * 60_000, SECOND_MS = 1_000;
/** So many entries are read by themselves from where somebody last went, for the place where they left, or for what was sent further up. */
export const MANY = 400;
/** Whether it went just now, and what it comes after, as its PC told, is not here yet. That of one that was written before all that is here stands further up. */
const isAhead = (item: Sent, what: Message, view: Of, now: number): boolean => placeOf(what, view) === null && !isElsewhere(what, view) && sinceOf(view.entries) <= madeAt(item, view) && now - item.settled! < GONE_MS;
/** Whether it was written further up in this conversation than what is here, so that only older entries tell what became of it. */
export const isAbove = (item: Sent, view: ChatView, now = Date.now()): boolean => item.what.kind === "message" && item.entry === undefined && (item.state === "delivered" || item.state === "unclear" || item.state === "missing")
  && !isUnwritten(item) && view.entries.length < MANY && view.from === "record" && view.before !== null && !isElsewhere(item.what, view) && (placeOf(item.what, view) === null || isFirst(item, view)) && !isAhead(item, item.what, view, now) && sinceOf(view.entries) > item.made - CLOCKS_MS;

/**
 * What of a pane's sent things the chat still shows: all that is open or went wrong, the answers since its oldest entry
 * here, as those before it are of another conversation or stand further up, and messages until the record has them. One
 * that was delivered is not shown while its place is not here, unless it `isAhead` or `isMissing`, nor once it is `spent` or
 * the terminal has shown it, and `/clear` as soon as nothing is left of the conversation it was said in, with all that was said
 * there before it.
 * A key that went into a dialog, or that brought one back into view, only where that went wrong: the dialog showed itself what came of it.
 */
export const shown = (sent: readonly Sent[], view: ChatView | null, resting: boolean, now = Date.now()): Sent[] => {
  const entries = view?.entries ?? [], since = sinceOf(entries), has = view && found(sent, view), done = view && spent(sent, view, resting, now), carried = view && printedBy(sent, view, has!);
  const cleared = entries.length > 0 ? -1 : sent.findLastIndex(({ state, what }) => state === "delivered" && what.kind === "message" && what.after !== null && what.after !== SCREEN);
  return sent.filter((item, i) => {
    const { what, state } = item;
    if (what.kind === "answer") return what.question.screen || what.question.away ? isTrouble(item) : state !== "delivered" || askedAt(item) >= since;
    const place = item.entry ?? has?.get(item.request);
    if (place !== undefined) return typeof place === "number";
    // it stands above what it printed
    if (carried?.get(item.request)) return true;
    if (state === "missing" && view) return !isShown(what, view);
    if (state === "delivered" && view && isMissing(item, view, sent, has!)) return true;
    return state !== "delivered" || !((view !== null && ((isEarlier(item, what, view) && !isAhead(item, what, view, now)) || (item.shown && (what.begun || !isUnheard(item, view)) && now - item.made > GONE_MS))) || done?.has(item.request) || (i <= cleared && (resting || (view !== null && isElsewhere(what, view)))));
  });
};
/** So long after it was delivered, and in a rest of the agent, the record has a message or never will. */
export const GONE_MS = 20_000;

/** A file of this device that the chat shows as a picture. */
export const isPicture = ({ type }: Blob): boolean => type.startsWith("image/");
