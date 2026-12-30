import type { Entry, Pane, Writing as Event } from "../wire/v1.ts";
import { Writing as Written } from "../wire/v1.ts";
import { Stream } from "../wire/stream.ts";
import type { Agent, Records, Screen, Written as Words } from "../agents/agent.ts";
import { agentOf } from "../agents/index.ts";
import type { Chats } from "./chats.ts";
import type { List } from "./list.ts";
import type { Runtime } from "./runtime.ts";

/** What is told of a pane: the words, their conversation, and its newest entry; and whether that is made shorter now. */
export type Told = Pick<Event, "conversation" | "after" | "text" | "compacts">;
const NOTHING: Told = { conversation: null, after: null, text: "" };

/** Where it is told, on this PC or on another one. */
export interface Source {
  /** Calls `changed` whenever the pane has something else, until the function it answers is called. */
  follow(pane: string, changed: () => void): () => void;
  now(pane: string): Told;
}

/** From one look at a screen to the next: nobody reads faster, and a phone is not woken more often. */
const LOOK_MS = 150;
/** So long after a message, or after it was at work, an agent is looked at though nothing says that it works. */
const GRACE_MS = 5_000;
/** So long words are still told that are written no more: the record gets them only when they are complete. */
const HOLD_MS = 3_000;
/** No record agreed with the terminal: it is asked again after this. The list reads no more often either because a record has more. */
const AGAIN_MS = 500;
/** And of an agent that tells its words itself, whether it is in another conversation than the one it was in. */
const OTHER_MS = 2_000;
/** So long it is looked on for somebody who left, and may be back at once: a long answer cannot be read from its middle. */
const LINGER_MS = 10_000;

interface Watched { changed: Set<() => void>; told: Told; until: number; left: number; /** Looks now, and not only at the next time. */ wake: () => void }
/** What is known of the agent in a pane, from one look to the next. */
interface Turn {
  agent: Agent;
  /** Reads its words from the screen, where it does not tell them itself; that ends with `stop`. */
  read: ((screen: Screen) => Words | null) | undefined;
  stop: (() => void) | undefined;
  screen: Screen;
  /** What it asks, as text. */
  asks: string;
  words: Words | null;
  /** It makes its conversation shorter. */
  compacts: boolean;
  /** Its record, when it is looked for again, and for which part it was. */
  chat: Pick<Telling, "conversation" | "records" | "record"> | null;
  next: number;
  sought: number | undefined;
  /** How the record was when the list was last told of it, and when that was. */
  mark: string;
  news: number;
  telling: Telling | null;
}
/** The part of an answer that is told, and its record. */
interface Telling {
  /** null once it was gone from the screen: what comes next may be of another conversation. */
  part: number | null;
  conversation: string; records: Records; record: string;
  /** When it was last written. */
  at: number;
  mark: string;
  cursor: string | null;
  /** The texts that the record had of this turn when the part began, and its newest entry of any kind. */
  old: Extract<Entry, { type: "text" }>[];
  last: string | null;
  /** The record has another one now. */
  landed: boolean;
}

/** What the agents write in the chats that somebody looks at, and only while somebody does. */
export class Writing implements Source {
  #watched = new Map<string, Watched>();

  /** `agentIn`: the agent that is called `id` in this pane. */
  constructor(private readonly runtime: Runtime, private readonly chats: Chats, private readonly list: List, private readonly agentIn: (pane: string, id: string) => Agent | undefined = (_pane, id) => agentOf(id)) {}

  follow(pane: string, changed: () => void): () => void {
    const watched = this.#watched.get(pane) ?? { changed: new Set(), told: NOTHING, until: 0, left: 0, wake: () => {} };
    watched.changed.add(changed);
    if (this.#watched.get(pane) !== watched) {
      this.#watched.set(pane, watched);
      void this.#watch(pane, watched);
    }
    return () => {
      watched.changed.delete(changed);
      watched.left = Date.now();
    };
  }

  now(pane: string): Told { return this.#watched.get(pane)?.told ?? NOTHING; }

  /** Something was typed into it: it may begin to work before the runtime says so. */
  expect(pane: string): void {
    const watched = this.#watched.get(pane);
    if (watched) watched.until = Date.now() + GRACE_MS;
  }

  async #watch(pane: string, watched: Watched): Promise<void> {
    // the list is read only while somebody listens to it
    const listening = this.list.listen(() => {});
    let turn: Turn | undefined, was: Pane["status"] | undefined, seen = Date.now();
    for (; watched.changed.size > 0 || Date.now() < watched.left + LINGER_MS; await Promise.race([Bun.sleep(LOOK_MS), new Promise<void>((resolve) => { watched.wake = resolve; })])) {
      const { agent: runs, status, background } = this.list.pane(pane) ?? {}, agent = (runs && this.agentIn(pane, runs.id)) ?? undefined;
      // herdr says for seconds of an agent at work that it does not know what that does, and of some it never does
      if ((status === "working" && !background) || (status !== was && (status === "unknown" || status === "blocked"))) this.expect(pane);
      was = status;
      // one that tells its words itself is listened to all the while, so that the first of them is not missed
      const works = Date.now() <= watched.until, wanted = works || agent?.tells !== undefined;
      if (turn && (turn.agent !== agent || !wanted)) { turn.stop?.(); turn = undefined; }
      if (agent && wanted) turn ??= { agent, read: agent.tells ? undefined : agent.writes?.(), stop: agent.tells?.(null, () => {}), screen: "", asks: "null", words: null, compacts: false, chat: null, next: 0, sought: undefined, mark: "", news: 0, telling: null };
      // a pane that ends just now, or a record that is written anew: the next look tells. After a while nobody knows what it writes
      const told = turn && (works || !turn.next) ? await this.#look(pane, turn, watched).catch(() => Date.now() - seen > HOLD_MS ? { ...watched.told, text: "" } : null) : { ...watched.told, text: "" };
      if (told) seen = Date.now();
      const compacts = works && turn?.compacts ? true : undefined;
      if (!told || (told.text === watched.told.text && (!told.text || told.conversation === watched.told.conversation) && compacts === watched.told.compacts)) continue;
      watched.told = { ...told, compacts };
      for (const changed of watched.changed) changed();
    }
    this.#watched.delete(pane);
    turn?.stop?.();
    (await listening)();
  }

  async #look(pane: string, turn: Turn, watched: Watched): Promise<Told> {
    const { agent } = turn, screen = await this.runtime.screen(pane), now = Date.now();
    if (screen !== turn.screen) {
      if (this.list.pane(pane)?.status === "unknown") this.expect(pane);
      const asks = JSON.stringify(agent.question?.(screen) || null);
      // the list looks once a second, and only where the runtime says that somebody has to answer
      if (asks !== turn.asks) {
        this.list.expect(pane);
        void this.list.news();
      }
      Object.assign(turn, { screen, asks, compacts: agent.compacts?.(screen) === true, ...turn.read && { words: turn.read(screen) } });
    }
    if (now >= turn.next) await this.#hear(pane, turn, watched);
    const { words } = turn;
    if (!words) turn.sought = undefined;
    if (!words && turn.telling) turn.telling.part = null;
    const fresh = words !== null && words.part !== turn.telling?.part;
    // words that it tells itself are of the conversation it was asked for
    let sure = agent.tells !== undefined;
    if (!agent.tells && (!turn.chat || fresh) && ((fresh && words.part !== turn.sought) || now >= turn.next)) {
      const { chat } = await this.chats.find(pane);
      Object.assign(turn, { chat, next: now + AGAIN_MS, sought: words?.part });
      // what stays in its conversation though nothing on the screen is of that may show the words of a helper
      sure = chat?.agrees ?? false;
    }
    if (fresh && turn.chat && sure) turn.telling = { ...turn.chat, part: words.part, at: now, mark: "", cursor: null, old: [], last: null, landed: false };
    const mark = await turn.chat?.records.mark(turn.chat.record) ?? "";
    // whoever looks is told at once that the record has more, and not at the list's next reading
    if (mark !== turn.mark && now - turn.news >= AGAIN_MS) {
      Object.assign(turn, { mark, news: now });
      void this.list.news();
    }
    const { telling } = turn, before = this.now(pane);
    if (!telling) return { ...before, text: "" };
    const own = turn.words?.part === telling.part ? turn.words : null;
    if (own && !own.over) telling.at = now;
    await this.#record(telling, turn.read !== undefined);
    const over = telling.landed || now - telling.at > HOLD_MS || (own && telling.old.some(({ text }) => same(text, own.text)));
    // the terminal is compared with the end of what was said, which is in the record from here on
    if (over) this.chats.writes.delete(telling.record);
    return { conversation: telling.conversation, after: telling.last, text: over ? "" : (own && agent.tells && !own.over ? settled(own.text) : own?.text) ?? before.text };
  }

  /** Listens to an agent that tells its words itself in the conversation that its pane is in, which it may leave at any time. */
  async #hear(pane: string, turn: Turn, watched: Watched): Promise<void> {
    const { agent } = turn;
    if (!agent.tells) return;
    const { chat } = await this.chats.find(pane);
    turn.next = Date.now() + (chat?.sure ? OTHER_MS : AGAIN_MS);
    if (!chat?.sure || chat.record === turn.chat?.record) return;
    turn.stop?.();
    Object.assign(turn, { chat, words: null, telling: null });
    const { writes } = this.chats, stop = agent.tells(chat.record, (said) => {
      const first = !turn.words;
      turn.words = said?.text.trim() ? said : null;
      if (!turn.words) return void writes.delete(chat.record);
      writes.set(chat.record, turn.words.text);
      this.expect(pane);
      if (first) watched.wake();
    });
    turn.stop = () => { stop(); writes.delete(chat.record); };
  }

  /** Reads what is new in the record. */
  async #record(telling: Telling, fromScreen: boolean): Promise<void> {
    const { records, record, cursor, old } = telling, mark = await records.mark(record);
    if (mark === telling.mark) return;
    const { entries, after } = (cursor === null ? null : await records.read(record, { after: cursor })) ?? (await records.read(record))!;
    // those before a message are of an earlier turn
    const texts = entries.slice(entries.findLastIndex(({ type }) => type === "user") + 1).filter((entry) => entry.type === "text");
    if (cursor === null) telling.old = texts;
    // the texts come in their order: another one is this part, however it was read from the screen
    else if (texts.some(({ id }) => !old.some((known) => known.id === id))) telling.landed = true;
    // A running tool follows the saved reply. Its changing status can look
    // like more lines of that reply on screen. Retire this part until the
    // screen reader sees a new one. Native streams have their own boundaries.
    const last = entries.at(-1);
    if (fromScreen && last?.type === "tool" && last.ok === null) telling.landed = true;
    Object.assign(telling, { mark, cursor: after, last: last?.id ?? telling.last });
  }
}

const letters = (text: string): string => text.normalize("NFC").replace(/^ *(?:```|~~~).*$/gm, "").replace(/[^\p{L}\p{N}]+/gu, "");
/** Whether a text of the record is the one with these words: a screen shows an address or a number otherwise. */
export function same(text: string, words: string): boolean {
  const all = letters(text), some = letters(words), parts = words.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return all === some || (some.length > all.length * 0.8 && all.length > some.length * 0.8 && parts.filter((part) => all.includes(part)).length > parts.length * 0.9);
}

/**
 * Markdown of which only the beginning is there, without the signs at its end that nothing closes or follows yet: they
 * would stand in the text until something does, and a table would be lines until its second one is there.
 */
export function settled(text: string): string {
  if ((text.match(/^ *(?:```|~~~)/gm)?.length ?? 0) % 2 > 0) return text;
  const from = text.lastIndexOf("\n\n") + 1;
  const end = text.slice(from).replace(/^\n?\|[^\n]*(?:\n[^\n]*)?$/, "").replace(/(^|\n)[ \t]*(?:[-*+=>#|`~]+|\d+[.)]?)[ \t]*$/, "$1").replace(/!?\[([^\]\n]*)(?:\](?:\([^)\n]*)?)?$/, "$1").replace(/[\uD800-\uDBFF]$/, "");
  const open: { at: number; sign: string }[] = [];
  // `code` that is closed and what is escaped are no signs
  for (const { 0: sign, 1: code, index: at } of end.matchAll(/(`+)(?!`)[^]*?(?<!`)\1(?!`)|\\.|`+|\*+/g)) {
    if (code || sign.startsWith("\\")) continue;
    if (sign.startsWith("`")) { open.push({ at, sign }); break; }
    const before = end[at - 1] ?? " ", next = end.slice(at + sign.length);
    let left = sign.length;
    // `***` closes `**` and `*`
    while (/\S/.test(before) && open.length > 0 && open.at(-1)!.sign.length <= left) left -= open.pop()!.sign.length;
    if (left < sign.length) continue;
    // 3*4 and *.log are no beginnings; at the very end it may be the half of a `**`
    if (next ? !/\w/.test(before) && /^[\p{L}\p{N}\p{Extended_Pictographic}"'“‘「([`]/u.test(next) : open.length > 0 || !/\w/.test(before)) open.push({ at, sign });
  }
  return text.slice(0, from) + open.reduceRight((all, { at, sign }) => all.slice(0, at) + all.slice(at + sign.length), end);
}

/** The same of another PC, which tells it once for all who look here. */
export class FarWriting implements Source {
  #followed = new Map<string, { changed: Set<() => void>; told: Told; stream: Stream; gone: Timer | undefined }>();

  constructor(private readonly ask: (path: string, signal: AbortSignal) => Promise<Response>) {}

  follow(pane: string, changed: () => void): () => void {
    const tell = (told: Told): void => {
      clearTimeout(followed.gone);
      followed.gone = undefined;
      followed.told = told;
      for (const one of followed.changed) one();
    };
    const followed = this.#followed.get(pane) ?? { changed: new Set(), told: NOTHING, gone: undefined, stream: new Stream((signal) => this.ask(`/v1/panes/${encodeURIComponent(pane)}/writing`, signal), {
      event: (said) => { const event = Written.safeParse(said).data; if (event) tell(heard(followed.told, event)); },
      end: (answer) => {
        // one with an older Ovis: whoever looks next asks again
        if (answer?.status === 404) { followed.stream.close(); if (this.#followed.get(pane) === followed) this.#followed.delete(pane); }
        // it mostly goes on at once; of a PC that is off nobody knows what it writes
        followed.gone ??= setTimeout(() => tell(NOTHING), HOLD_MS);
      },
    }) };
    followed.changed.add(changed);
    this.#followed.set(pane, followed);
    return () => {
      if (!followed.changed.delete(changed) || followed.changed.size > 0) return;
      followed.stream.close();
      clearTimeout(followed.gone);
      if (this.#followed.get(pane) === followed) this.#followed.delete(pane);
    };
  }

  now(pane: string): Told { return this.#followed.get(pane)?.told ?? NOTHING; }
}

const heard = (before: Told, { conversation, after, compacts, keep, text }: Event): Told => ({ conversation, after, compacts, text: before.text.slice(0, keep) + text });

/** Tells one reader what it does not have yet, whenever that is asked for. */
export function telling(source: Source, pane: string, pc?: string): () => Event {
  let told = "";
  return () => {
    const { text, ...where } = source.now(pane);
    let keep = 0;
    while (keep < text.length && text[keep] === told[keep]) keep++;
    told = text;
    return { type: "writing", ...pc === undefined ? {} : { pc }, pane, ...where, keep, text: text.slice(keep) };
  };
}
