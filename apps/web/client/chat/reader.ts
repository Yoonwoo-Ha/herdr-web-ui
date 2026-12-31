import { Chat, Detail, entriesIn, type Entry, type Runs, type Task } from "../../../../packages/wire/v1.ts";
import { fetch } from "../way.ts";
import { caughtUp, isLate, keep, kept, keptUnder } from "../kept.ts";
import { within } from "../outbox.ts";
import { askedAhead, chatAt, keptAs } from "./ahead.ts";
import type { Words } from "../writing.ts";

/** What is known of a pane's conversation. */
export interface ChatView {
  from: Chat["from"];
  why?: Chat["why"];
  conversation: string | null;
  /** Oldest first. */
  entries: readonly Entry[];
  /** Where older ones end; null at the beginning. */
  before: string | null;
  after: string | null;
  apart?: Apart | undefined;
  /** What the program runs, as far as anything said it. */
  runs?: Runs | undefined;
  /** Names the program whose model can be changed. */
  program?: string | undefined;
  /** Messages wait in the agent's own queue. */
  waits?: true | undefined;
  /** Its PC holds back what is sent now until the new conversation is there. */
  clears?: true | undefined;
  /** Those that its record tells to wait, whoever sent them, and whether it can read them now. */
  queue?: string[] | undefined;
  now?: true | undefined;
  /** When it is told to go on after the limit it ends with; null where it goes on by itself then. */
  later?: number | null | undefined;
  /** What the agent writes now, as the entry it will be; `unsure`: its PC does not know it any more, and this is the last it told. */
  writing?: Extract<Entry, { type: "text" }> | undefined;
  unsure?: boolean | undefined;
  /** It makes its conversation shorter now. */
  compacts?: boolean | undefined;
  /** What it works on, where it is that of a helper. */
  task?: Task | undefined;
  /** Another one each time that the PC told a newest page which does not reach back to what stood here. */
  round?: number | undefined;
  /** Entries taken back when the PC told a newest page anew, by the last surviving entry before each (null at the start). */
  gone?: ReadonlyMap<string, string | null> | undefined;
  /** By so much the clock of this device is ahead of the PC's, or by a little less: the answer that told it was on its way for a while. */
  ahead?: number | undefined;
  /** From when on this page knows of all that went on there, and would know of another conversation. */
  since?: number | undefined;
}

/** A part further up, where somebody went to what they had found. What is between it and the rest is not here. */
export interface Apart {
  entries: readonly Entry[];
  before: string | null;
  /** Where its last page ends, and where the pages after that do, the next one last. */
  end: string;
  newer: readonly string[];
}

/**
 * So many entries of so many chats are kept on the device. For one left further up, everything from a little above the reading
 * place (`KEPT_ABOVE`, snapped to a known server `before` cursor) to the end is kept with its `after`, up to `KEPT_LEFT` entries;
 * beyond `KEPT_LEFT` entries below that point, it falls back to `KEPT_ENTRIES` (`after: null`) so a reload returns to the end
 * rather than writing an unbounded chat. That part has a key of its own, which no tab at the end writes to, and counts as one more
 * chat; the end is kept beside it, for a tab that opens later and to know its conversation by.
 */
const KEPT_ENTRIES = 50, KEPT_ABOVE = 20, KEPT_LEFT = 2_000, KEPT_CHATS = 20;
const leftKey = (key: string): string => `${key}|left`;
export interface Kept { at?: number; form?: number; view: ChatView }
type LeftOf = (conversation: string | null) => string | boolean | undefined;
/** A chat as this page showed it last, with the names of its entries and what its agent wrote. */
interface Lately { view: ChatView; names: Map<string, string>; words: Words | undefined; cuts: Map<string, string | null>; keptFrom: { id: string | null; apart: string | null }; isLeft?: LeftOf | undefined; at: number }
/** Those chats by their keys, so many entries in all: the device tells what it kept only after an empty frame. */
const lately = new Map<string, Lately>(), LATELY_ENTRIES = 5_000;
/** How many answers this page saw being written. */
let parts = 0;
/** What entries tell since: those kept before are read anew. */
const FORM = 9;
/** One question to the PC may hold up the next so long. */
const PATIENCE_MS = 20_000;
/** And so long what was asked for ahead of all of them (ahead.ts). */
const AHEAD_MS = 2_000;

/** So long at most a PC that could not give older entries is not asked for them again by itself. */
const LONGEST_REST_MS = 30_000;

/** A model switch can reach the record before its level appears in the footer. The old level belongs to the old ID. */
function runsWith(previous: Runs | undefined, next: Runs | undefined): Runs {
  const runs = { ...previous, ...next };
  if (previous?.model && next?.model && previous.model.id !== next.model.id && next.effort === undefined) delete runs.effort;
  return runs;
}

const aheadOf = ({ clock }: Chat): number | undefined => clock && Date.now() - clock;

/** The conversation in one pane, read from what the device kept and then from the PC; or that of a `helper` of its agent, which the device does not keep. */
export class ChatReader {
  #view: ChatView | null = null;
  #failed = false;
  /** The PC was gone when that failed, and is there again. */
  #isBack = false;
  /** How many times it was asked what is new, and which of these the PC answered last. */
  #asked = 0;
  #told = 0;
  /** When the PC told first of what is not here; null where it has given all that it told of. `#next`: the same of what it told since the reading that goes on now began, which may not have that. */
  #owed: number | null = null;
  #next: number | null = null;
  /** The reading that has not begun yet. */
  #waiting: Promise<void> | undefined;
  /** When the PC last told this view; 0 before anything of it came from a PC or the store. */
  #at = 0;
  /** It tells nothing any more, for longer than a moment. */
  #isCut = false;
  #since = Date.now();
  #idle: number | undefined;
  /** How often in a row it did not give another page, and until when it is not asked for one that nobody pressed for. */
  #misses = 0;
  #rests = 0;
  /** What goes over the line that there is now ends with it. */
  #line = new AbortController();
  /** The last thing asked of the PC: one at a time, or an older page and the news could cross. */
  #last: Promise<unknown> = Promise.resolve();
  #changed = new Set<() => void>();
  /** Where the PC tells of it. */
  readonly at: string;
  readonly #whose: Record<string, string>;
  /** What the PC said last of what its agent writes, and the last of it that had its place in this view. */
  #said: Words | undefined;
  #placed: Words | undefined;
  #unsure = false;
  #compacts: boolean | undefined;
  /** By its id, the name under which an entry was seen while it was written, or work that began with it when less of that was here: on the screen it stays the same one. */
  readonly names: Map<string, string>;
  /** By its first entry id, the server's `before` cursor for each page seen in this conversation (null once seen with two different cursors). */
  readonly #cuts: Map<string, string | null>;
  /** The first entry id of the scrolled-up slice (and `apart` slice) last kept on the device (shared with `lately` for `keepLeft`). */
  readonly #keptFrom: { id: string | null; apart: string | null };
  #keptRow: string | boolean | undefined;
  #keptEntries: readonly Entry[] | undefined;
  #keptApart: readonly Entry[] | undefined;
  #saving: { seq: number; row: string | boolean | undefined; entries: readonly Entry[]; apart: readonly Entry[] | undefined; from: string | null; apartFrom: string | null } | null = null;
  #saveSeq = 0;
  #savedSeq = 0;
  /** It is kept once more when a late store has caught up. */
  #waits = false;

  /** `isLeft`: the row id (or truthy) where somebody left that conversation further up than at its end. */
  constructor(readonly address: string, private readonly pane: string, private readonly helper?: string, private readonly isLeft?: LeftOf, private readonly save: (key: string, view: ChatView, at: number) => Promise<boolean> = keepChat) {
    this.at = chatAt(address, pane);
    this.#whose = helper === undefined ? {} : { helper };
    const here = helper === undefined ? lately.get(this.#key) : undefined;
    this.names = here?.names ?? new Map();
    this.#cuts = here?.cuts ?? new Map();
    this.#keptFrom = here?.keptFrom ?? { id: null, apart: null };
    this.#at = here?.at ?? 0;
    if (helper !== undefined) return;
    // all that they had read stands there then, and the PC is asked for what came since. At the end only the newest page counts
    if (here) {
      // what was written then may still be, until the PC has told what became of it, and is nothing new
      this.#view = here.view;
      this.#placed = here.words;
      this.#unsure = true;
      const keepAll = isLeft?.(here.view.conversation);
      if (!keepAll) {
        for (const { id } of here.view.entries.slice(0, -KEPT_ENTRIES)) this.names.delete(id);
        for (const { id } of here.view.apart?.entries ?? []) this.names.delete(id);
      }
      this.#show(keepAll ? here.view : endOf(here.view));
    }
    const ahead = askedAhead(this.at);
    const before = here ? undefined : (ahead?.kept ?? kept<Kept>(this.#key)).then(async (end) => {
      const keepAll = end && isLeft?.(end.view.conversation), left = keepAll ? await kept<Kept>(leftKey(this.#key)) : undefined;
      // that may be of an earlier conversation
      const hasLeft = left?.view.conversation === end?.view.conversation, before = hasLeft ? left : end;
      if (!before || this.#view) return;
      this.#at = before.at ?? 0;
      const apart = before.form === FORM && before.view.apart ? { ...before.view.apart, entries: entriesIn(before.view.apart.entries) } : undefined;
      const view = { ...before.view, ...before.form !== FORM && { after: null }, entries: entriesIn(before.view.entries), apart };
      this.#show(keepAll ? view : endOf(view));
      this.#mark(view.entries, view.before);
      if (keepAll && view.apart) this.#mark(view.apart.entries, view.apart.before);
      if (hasLeft && view.after !== null) {
        this.#keptFrom.id = view.entries[0]?.id ?? null;
        this.#keptFrom.apart = view.apart?.entries[0]?.id ?? null;
      }
    }).catch(() => {});
    if (!ahead) return;
    let over = false;
    // what the device kept has more, and is only carried on
    const early = Promise.all([ahead.told, before]).then(([said]) => {
      const chat = Chat.safeParse(said).data;
      if (chat && !over && !this.#view) {
        this.#at = Date.now();
        const entries = entriesIn(chat.entries);
        this.#show(this.#anew({ ...chat, entries }));
        this.#mark(entries, chat.before);
      }
    });
    // the first reading brings what was said since, and waits for this, but not on a line that was cut meanwhile
    this.#last = Promise.race([early, new Promise((done) => { setTimeout(done, AHEAD_MS); })]).catch((error: unknown) => { console.warn(error); }).then(() => { over = true; });
  }

  /** The conversation; null until something of it is known. */
  readonly view = (): ChatView | null => this.#view;
  /** Whether the last reading came to nothing: what is here may be past. */
  readonly failed = (): boolean => this.#failed;
  /** Whether that is a trouble of the chat: what failed without its PC is none once that is there again, which is asked anew. */
  readonly troubled = (): boolean => this.#failed && !this.#isBack;
  /** For how long yet the PC is left alone after it could not give another page: by itself the chat would ask for that at each piece of news. */
  readonly rests = (): number => Math.max(0, this.#rests - Date.now());
  /** Since when its agent rests, by the clock of its PC, or undefined: from then on it has done nothing, whether anybody looked or not. */
  readonly idle = (since: number | undefined): void => { this.#idle = since; };
  /** The PC is there over another line, and nobody answers what went over the one before, or tells what went on in between. */
  readonly back = (): void => {
    this.#since = Date.now();
    this.#line.abort();
    this.#line = new AbortController();
    this.#misses = this.#rests = 0;
    if (!this.troubled()) return;
    this.#isBack = true;
    this.#tell();
  };
  /** Whether the PC has told what is new: until then this is what the device kept, or what it told once. */
  readonly heard = (): boolean => this.#told > 0 && !this.#isCut;
  /** Which reading of what is new was asked for last, and which one was answered last; 0 for none. */
  readonly asked = (): number => this.#asked;
  readonly told = (): number => this.#told;
  /** Since when the PC has something new that is not here; null for nothing. */
  readonly owed = (): number | null => this.#owed;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** Where a message written now belongs: in this conversation, after its newest entry. */
  end(): { conversation: string | null; after: string | null; ahead: number | undefined } { return { conversation: this.#view?.conversation ?? null, after: this.#view?.entries.at(-1)?.id ?? null, ahead: this.#view?.ahead }; }

  cut(): void {
    if (!this.heard()) return;
    this.#isCut = true;
    this.#tell();
  }

  /** The agent writes something else now, or nothing any more. */
  readonly hear = (words: Words): void => {
    const view = this.#view, asked = this.#said?.after;
    // it has only begun to look, as after a while in which nobody saw this page: what stands here may still be written
    this.#unsure = words.conversation === null;
    if (!this.#unsure) this.#said = words;
    this.#compacts = words.compacts;
    if (!view) return;
    if (this.#unsure) return this.#show(view);
    // the record has come further than this view: what was written may be in it, and gives its place to that and not to nothing
    const behind = words.text ? words.conversation === view.conversation && !has(view, words) : view.writing !== undefined;
    if (!behind) return this.#show(view);
    // that it makes the conversation shorter waits for no record
    if (words.compacts !== view.compacts) { this.#view = { ...view, compacts: words.compacts }; this.#tell(); }
    if (!words.text || words.after !== asked) void this.news();
  };

  /** The agent rests: words of which nothing is known any more are none that it goes on with. */
  readonly rest = (): void => {
    if (!this.#unsure) return;
    this.#said = this.#placed = undefined;
    if (this.#view?.writing) this.#show(this.#view);
  };

  /** Its words stand after the entry that was the newest when the PC told them, until a text comes after that: they are in it. `had`: those that stand in this conversation now. */
  #writing(view: ChatView, had: ChatView["writing"]): ChatView["writing"] {
    const since = ({ after }: Words): Entry[] => view.entries.slice(view.entries.findIndex(({ id }) => id === after) + 1);
    const was = this.#placed, landed = had && was && has(view, was) && since(was).find(({ type }) => type === "text");
    if (landed) this.names.set(landed.id, had.id);
    if (this.#said && has(view, this.#said)) this.#placed = this.#said;
    const now = this.#placed;
    if (!now?.text || !has(view, now) || since(now).some(({ type }) => type === "text" || (this.#unsure && type === "user"))) return undefined;
    if (had && !landed) return had.text === now.text ? had : { ...had, text: now.text };
    // after every answer that was given here
    return { type: "text", id: `writing ${++parts}`, at: Infinity, text: now.text };
  }

  /** The PC says that it has something new. */
  news(): Promise<void> {
    const now = Date.now(), isFirst = this.#owed === null;
    this.#owed ??= now;
    this.#next ??= now;
    const read = this.read();
    if (isFirst) this.#tell();
    return read;
  }

  /** Reads what is new. Who asks while a reading waits for its turn shares that one: it begins later, and brings what they ask for too. */
  read(): Promise<void> {
    const first = ++this.#asked;
    return this.#waiting ??= this.#turn(async () => {
      this.#waiting = undefined;
      this.#next = null;
      const which = this.#asked, now = this.#view, began = Date.now();
      const news = async (): Promise<{ chat: Chat; since: readonly Entry[] }> => {
        const chat = await this.#ask(now?.conversation && now.after !== null ? { conversation: now.conversation, after: now.after } : {});
        // another program goes on with the same conversation: what the last one ran says nothing of it
        return chat.fresh || chat.program === now?.program ? { chat, since: [] } : { chat: { ...await this.#ask({}), fresh: true }, since: chat.entries };
      };
      // where several ask, one failure is not the end for all of them, but a PC that says nothing is not waited for twice
      const { chat, since } = await news().catch((error: unknown) => { if (which === first || Date.now() - began >= PATIENCE_MS) throw error; return news(); });
      this.#told = which;
      this.#owed = this.#next;
      this.#isCut = false;
      this.#at = Date.now();
      // what stood apart may have been left meanwhile
      const here = this.#view;
      this.#show(!here ? this.#anew(chat) : chat.fresh ? onto(here, since, this.#anew(chat))
        : { ...here, entries: joined(here.entries, chat.entries), after: chat.after, runs: runsWith(here.runs, chat.runs), program: chat.program, waits: chat.waits, clears: chat.clears, queue: chat.queue, now: chat.now, later: chat.later, task: chat.task, ahead: aheadOf(chat) });
      if (chat.fresh) {
        if (this.#view!.round !== here?.round) this.#cuts.clear();
        this.#mark(chat.entries, chat.before);
      }
      // at the end only the small tail is kept; a scrolled-up chat is written only when leaving the end, going further up, or hiding the page
      if (!this.isLeft?.(this.#view!.conversation)) void this.#keep();
    });
  }

  /** Reads the page before the oldest entry. */
  older(): Promise<void> {
    return this.#page(({ apart, before }) => apart ? apart.before : before, ({ apart, ...now }, page) =>
      apart ? { ...now, apart: { ...apart, entries: without(page.entries, apart.entries), before: page.before } } : { ...now, entries: without(page.entries, now.entries), before: page.before });
  }

  /** Reads the page before the rest, though a part further up stands apart. */
  readonly fill = (): Promise<void> => this.#page(({ before }) => before, (now, page) => ({ ...now, entries: without(page.entries, now.entries), before: page.before }));

  /** Goes to the page that ends at `end`, and leaves out what is between; `newer` as `Apart` has it. Nobody waits for it any more once it is `over`. */
  go(end: string, newer: readonly string[], over: AbortSignal): Promise<void> {
    return this.#page(() => over.aborted ? null : end, (now, { entries, before }) => over.aborted ? now : { ...now, apart: { entries, before, end, newer } });
  }

  /** Reads the page after what stands apart; where nobody knows how far that would go, the one before the rest. */
  onward(): Promise<void> {
    const end = this.#view?.apart?.newer.at(-1);
    return end === undefined ? this.fill() : this.#page(() => end, ({ apart, ...now }, page) => ({ ...now, apart: apart && { ...apart, entries: [...apart.entries, ...page.entries.filter(({ id }) => !apart.entries.some((one) => one.id === id))], end, newer: apart.newer.slice(0, -1) } }));
  }

  /** Nobody reads what stands apart any more. */
  leave(): void { if (this.#view?.apart) this.#show({ ...this.#view, apart: undefined }); }

  /** Puts the page that ends there into the view. */
  #page(endOf: (now: ChatView) => string | null, into: (now: ChatView, page: Chat) => ChatView): Promise<void> {
    return this.#turn(async () => {
      const now = this.#view, before = now && endOf(now);
      if (!now?.conversation || before == null) return;
      // a line that was cut for a moment ends no way back
      const from = { conversation: now.conversation, before }, page = await this.#ask(from).catch(() => this.#ask(from)).catch((error: unknown) => { this.#rests = Date.now() + Math.min(LONGEST_REST_MS, 1_000 * 2 ** ++this.#misses); throw error; });
      this.#misses = this.#rests = 0;
      // the pane went on to another conversation meanwhile
      if (page.fresh) {
        this.#at = Date.now();
        this.#show(this.#anew(page));
        this.#cuts.clear();
        this.#mark(page.entries, page.before);
        if (!this.isLeft?.(this.#view!.conversation)) void this.#keep();
        return;
      }
      // it would be asked for without end
      if (page.before === before) throw new Error("The page before it is the same one");
      // it was read for a part that somebody has left since
      if (this.#view!.apart === now.apart) {
        this.#show(met(into(this.#view!, page)));
        this.#mark(page.entries, page.before);
        if (this.isLeft?.(this.#view!.conversation)) this.keep(true);
      }
    });
  }

  #here(): string { return `${new URLSearchParams({ ...this.#whose, conversation: this.#view?.conversation ?? "" })}`; }

  /** All of an entry that shows only its summary. */
  readonly detail = async (entry: string): Promise<Detail> => Detail.parse(await this.#get(`/${encodeURIComponent(entry)}?${this.#here()}`));

  /** Where the picture `n` of an entry is. */
  readonly picture = (entry: string, n: number): string => `${this.at}/${encodeURIComponent(entry)}/${n}?${this.#here()}`;

  #anew(chat: Chat): ChatView {
    const { from, why, conversation, entries, before, after, runs, program, waits, clears, queue, now, later, task } = chat;
    // a terminal does not always show what the program runs
    const same = program && this.#view?.program === program && this.#view.conversation === conversation ? this.#view.runs : undefined;
    return { from, why, conversation, entries, before, after, runs: runsWith(same, { over: undefined, ...runs }), program, waits, clears, queue, now, later, task, round: (this.#view?.round ?? 0) + 1, ahead: aheadOf(chat) };
  }

  get #key(): string { return keptAs(this.address, this.pane); }

  #turn(ask: () => Promise<void>): Promise<void> {
    const turn = this.#last.then(ask).catch((error: unknown) => { console.warn(error); this.#fail(true); });
    // whoever listens may throw: the next one has its turn all the same
    this.#last = turn.catch(() => {});
    return turn;
  }

  /** What its line was too dead to answer is asked again over the next one. */
  async #get(what: string): Promise<unknown> {
    const { signal } = this.#line;
    try {
      const answer = await fetch(this.at + what, { signal: within(PATIENCE_MS, signal) });
      if (!answer.ok) throw new Error(`The chat answered ${answer.status}`);
      return await answer.json();
    } catch (error) {
      if (signal.aborted) return this.#get(what);
      throw error;
    }
  }

  async #ask(from: Record<string, string>): Promise<Chat> {
    const chat = Chat.parse(await this.#get(`?${new URLSearchParams({ ...this.#whose, ...from })}`));
    this.#fail(false);
    return { ...chat, entries: entriesIn(chat.entries) };
  }

  #mark(entries: readonly Entry[], before: string | null): void {
    const first = entries[0];
    if (before === null || !first || first.type === "note") return;
    const known = this.#cuts.get(first.id);
    if (known === undefined) this.#cuts.set(first.id, before);
    else if (known !== before) this.#cuts.set(first.id, null);
  }

  #show(view: ChatView): void {
    const same = this.#view?.conversation === view.conversation;
    // one without a name gets that with its first words, and is another one once there is nothing where the terminal has shown something
    if (same ? view.conversation === null && this.#view!.from !== "record" && view.from === "record" && view.entries.length === 0 : this.#view && this.#view.conversation !== null) this.#since = Date.now();
    // the ids of another one may be the same
    if (this.#view && !same) {
      this.names.clear();
      this.#cuts.clear();
      this.#keptFrom.id = null;
      this.#keptFrom.apart = null;
      this.#keptRow = undefined;
      this.#keptEntries = undefined;
      this.#keptApart = undefined;
      this.#saving = null;
      this.#savedSeq = ++this.#saveSeq;
    }
    const writing = this.#writing(view, same ? this.#view?.writing : undefined), unsure = this.#unsure, compacts = this.#compacts;
    // of an agent without a record nobody may know that it works
    const since = view.from === "record" ? Math.min(this.#since, (this.#idle ?? Infinity) + (view.ahead ?? 0)) : this.#since;
    this.#view = writing === view.writing && unsure === view.unsure && compacts === view.compacts && since === view.since ? view : { ...view, writing, unsure, compacts, since };
    if (this.helper === undefined) remember(this.#key, { view: this.#view, names: this.names, words: this.#placed, cuts: this.#cuts, keptFrom: this.#keptFrom, isLeft: this.isLeft, at: this.#at });
    this.#tell();
  }

  /** Keeps this view on the device now, as when somebody leaves the end or goes further up (`onlyHigher`). */
  keep(onlyHigher = false): void {
    const view = this.#view;
    if (!view || this.helper !== undefined) return;
    const left = this.isLeft?.(view.conversation), apart = view.apart?.entries;
    const same = this.#saving
      ? left === this.#saving.row && view.entries === this.#saving.entries && apart === this.#saving.apart
      : left === this.#keptRow && view.entries === this.#keptEntries && apart === this.#keptApart;
    if (onlyHigher) {
      if (!left || same) return;
      const { start, apart: apartStart } = keptSlice(view, left, this.#cuts);
      const id = view.entries[start]?.id ?? null, apartId = apartStart >= 0 ? apart?.[apartStart]?.id ?? null : null;
      const from = this.#saving ? this.#saving.from : this.#keptFrom.id;
      const apartFrom = this.#saving ? this.#saving.apartFrom : this.#keptFrom.apart;
      const covers = (list: readonly Entry[] | undefined, at: number, nextId: string | null, prevId: string | null): boolean => {
        if (nextId === prevId) return true;
        if (prevId === null || !list || at < 0) return false;
        const had = list.findIndex((entry) => entry.id === prevId);
        return had >= 0 && at >= had;
      };
      const covered = apartId !== null
        ? covers(apart, apartStart, apartId, apartFrom)
        : apartFrom === null && covers(view.entries, start, id, from);
      if (covered) {
        if (!this.#saving && (apartId !== null ? apartFrom !== null : from !== null)) {
          this.#keptRow = left;
          this.#keptEntries = view.entries;
          this.#keptApart = apart;
        }
        return;
      }
    } else if (same) {
      return;
    }
    void this.#keep();
  }

  #fail(failed: boolean): void {
    if (failed === this.#failed && !this.#isBack) return;
    this.#failed = failed;
    this.#isBack = false;
    this.#tell();
  }

  #tell(): void { for (const changed of this.#changed) changed(); }

  /** Nothing waits for it. What a late store does not take is kept once it has caught up, as it is by then. */
  async #keep(): Promise<void> {
    if (this.helper !== undefined) return;
    const view = this.#view!, left = this.isLeft?.(view.conversation), { start, apart, view: kept } = keptSlice(view, left, this.#cuts);
    const from = left ? view.entries[start]?.id ?? null : null;
    const apartFrom = left && apart >= 0 ? view.apart?.entries[apart]?.id ?? null : null;
    const seq = ++this.#saveSeq;
    this.#saving = { seq, row: left, entries: view.entries, apart: view.apart?.entries, from, apartFrom };
    let saved = false;
    if (left) void keepChat(this.#key, endOf(view), this.#at);
    try { saved = await this.save(left ? leftKey(this.#key) : this.#key, kept, this.#at); } catch { saved = false; }
    if (this.#saving?.seq === seq) this.#saving = null;
    if (!saved && isLate() && !this.#waits) {
      this.#waits = true;
      void caughtUp().then(() => { this.#waits = false; return this.#keep(); });
    }
    if (!saved || seq < this.#savedSeq) return;
    this.#savedSeq = seq;
    this.#keptRow = left;
    this.#keptEntries = view.entries;
    this.#keptApart = view.apart?.entries;
    this.#keptFrom.id = from;
    this.#keptFrom.apart = apartFrom;
  }
}

/** Keeps the view at `at` when nothing newer stands there, and trims kept chats only when adding a new key. */
async function keepChat(key: string, view: ChatView, at: number): Promise<boolean> {
  if (isLate()) return false;
  let added = false;
  const saved = await keep(key, { at, form: FORM, view }, (now) => {
    if (now !== undefined && ((now as { at?: number }).at ?? 0) > at) return false;
    added = now === undefined;
    return true;
  });
  if (!saved) return false;
  if (added) {
    const all = await keptUnder<{ at: number }>("chat:").catch(() => []);
    for (const [one, { at: old }] of [...all].sort(([, a], [, b]) => b.at - a.at).slice(KEPT_CHATS)) void keep(`chat:${one}`, undefined, (now) => ((now as { at?: number } | undefined)?.at ?? 0) <= old);
  }
  return true;
}

/** The end of it, as the device keeps it. Cut short, it does not tell what came before: without `after` the next visit reads the newest page. */
const endOf = (view: ChatView): ChatView =>
  ({ ...view, entries: view.entries.slice(-KEPT_ENTRIES), ...view.entries.length > KEPT_ENTRIES && { before: null, after: null }, writing: undefined, unsure: undefined, apart: undefined, compacts: undefined, round: undefined });

function cutAbove(entries: readonly Entry[], at: number, before: string | null, cuts?: ReadonlyMap<string, string | null>): { start: number; before: string | null } {
  if (at >= 0 && cuts && cuts.size > 0) {
    for (let i = Math.max(0, at - KEPT_ABOVE); i > 0; i -= 1) {
      const cursor = cuts.get(entries[i]!.id);
      if (typeof cursor === "string") return { start: i, before: cursor };
    }
  }
  return { start: 0, before };
}

function keptSlice(view: ChatView, left: string | boolean | undefined, cuts?: ReadonlyMap<string, string | null>): { start: number; apart: number; view: ChatView } {
  if (!left) return { start: Math.max(0, view.entries.length - KEPT_ENTRIES), apart: -1, view: endOf(view) };
  const id = typeof left === "string" ? left.replace(/^(?:foot|turn):/, "") : "";
  const at = id ? view.entries.findIndex((entry) => entry.id === id) : -1;
  const apartAt = at < 0 && id && view.apart ? view.apart.entries.findIndex((entry) => entry.id === id) : -1;
  if (apartAt >= 0 && view.apart) {
    const cut = cutAbove(view.apart.entries, apartAt, view.apart.before, cuts);
    const entries = cut.start > 0 ? view.apart.entries.slice(cut.start) : view.apart.entries;
    const tail = cutAbove(view.entries, view.entries.length, view.before, cuts);
    const main = tail.start > 0 ? view.entries.slice(tail.start) : view.entries;
    if (entries.length + main.length > KEPT_LEFT) return { start: Math.max(0, view.entries.length - KEPT_ENTRIES), apart: -1, view: endOf(view) };
    return { start: tail.start, apart: cut.start, view: { ...view, entries: main, before: tail.before, apart: { ...view.apart, entries, before: cut.before }, writing: undefined, unsure: undefined, compacts: undefined, round: undefined } };
  }
  const { start, before } = cutAbove(view.entries, at, view.before, cuts);
  // beyond KEPT_LEFT entries from a little above the reading place to the end, fall back to KEPT_ENTRIES (after: null) so a reload returns to the end instead of writing an unbounded chat
  if (view.entries.length - start > KEPT_LEFT) return { start: Math.max(0, view.entries.length - KEPT_ENTRIES), apart: -1, view: endOf(view) };
  return { start, apart: -1, view: { ...view, entries: start > 0 ? view.entries.slice(start) : view.entries, before, writing: undefined, unsure: undefined, apart: undefined, compacts: undefined, round: undefined } };
}

/** What the device keeps of a chat: the newest tail at the end, or from a little above the reading place to the end when left further up. */
export const keptView = (view: ChatView, left: string | boolean | undefined, cuts?: ReadonlyMap<string, string | null>): ChatView => keptSlice(view, left, cuts).view;

/** Keeps from a little above the reading place to the end for every chat left further up when the page goes out of sight. */
function keepLeft(): void {
  for (const [key, { view, isLeft, at, cuts, keptFrom }] of lately) {
    const left = isLeft?.(view.conversation);
    if (!left) continue;
    const { start, apart, view: kept } = keptSlice(view, left, cuts);
    const from = view.entries[start]?.id ?? null, apartFrom = apart >= 0 ? view.apart?.entries[apart]?.id ?? null : null;
    const hadId = keptFrom.id, hadApart = keptFrom.apart;
    void keepChat(key, endOf(view), at);
    void keepChat(leftKey(key), kept, at).then((saved) => {
      if (saved && keptFrom.id === hadId && keptFrom.apart === hadApart) { keptFrom.id = from; keptFrom.apart = apartFrom; }
    });
  }
}
if (typeof window !== "undefined" && typeof document !== "undefined") {
  window.addEventListener("pagehide", keepLeft);
  document.addEventListener("visibilitychange", () => { if (document.hidden) keepLeft(); });
}

/** Remembers it as the one that was seen last, and forgets those that there is no room for, first those from longest ago. */
function remember(key: string, one: Lately): void {
  lately.delete(key);
  lately.set(key, one);
  let room = LATELY_ENTRIES;
  for (const [key, { view: { entries, apart } }] of [...lately].reverse()) {
    const many = entries.length + (apart?.entries.length ?? 0);
    if (many > room) lately.delete(key); else room -= many;
  }
}

/** The newest page, told anew, and what stood here from before it, for whoever reads that: only what was taken back is gone. `since`: what the PC told of what came meanwhile. */
function onto(here: ChatView, since: readonly Entry[], page: ChatView): ChatView {
  const first = page.entries.find(({ type }) => type !== "note")?.id, had = joined(here.entries, since);
  // cut short on the device, it does not tell what came before
  const at = page.conversation === here.conversation && here.after !== null ? had.findIndex(({ id }) => id === first) : -1;
  const next = at < 0 ? page : { ...page, entries: without(had.slice(0, at), page.entries), before: here.before, apart: here.apart, round: here.round };
  if (page.conversation !== here.conversation) return next;
  const kept = new Map(next.entries.map(({ id, type }) => [id, type])), gone = new Map<string, string | null>();
  let last: string | null = null, seen = at >= 0 || next.before === null;
  for (const { id, type } of had) {
    if (kept.has(id)) {
      last = id;
      if (type !== "note" && kept.get(id) !== "note") seen = true;
    } else if (seen) gone.set(id, last);
  }
  for (const [id, before] of here.gone ?? []) if (!kept.has(id) && (before === null || kept.has(before) || gone.has(before))) gone.set(id, before === null || kept.has(before) ? before : gone.get(before)!);
  return gone.size > 0 ? { ...next, gone } : next;
}

/** Whether these words have their place in it. */
const has = ({ conversation, entries }: ChatView, words: Words): boolean => words.conversation === conversation && (words.after === null || entries.some(({ id }) => id === words.after));

/** `page` before `now`, without what that has. */
const without = (page: readonly Entry[], now: readonly Entry[]): Entry[] => { const have = new Set(now.map(({ id }) => id)); return [...page.filter(({ id }) => !have.has(id)), ...now]; };

/**
 * Once nothing is left out between them, the part that stood apart and the rest are one: the first entry of one is in the
 * other too. A note may have the id of an earlier one that said the same.
 */
export function met({ apart, ...view }: ChatView): ChatView {
  if (!apart) return view;
  const begins = (part: readonly Entry[], other: readonly Entry[]): boolean => { const first = part.find(({ type }) => type !== "note"); return first !== undefined && other.some(({ id }) => id === first.id); };
  // cut short on the device, the rest does not tell what came before
  const whole = view.before === null && view.after !== null;
  return whole || apart.end === view.before || begins(view.entries, apart.entries) || begins(apart.entries, view.entries) ? { ...view, entries: without(apart.entries, view.entries), before: apart.before } : { ...view, apart };
}

/** `now` and what came since: an entry with a known id takes the place of that one. */
function joined(now: readonly Entry[], news: readonly Entry[]): Entry[] {
  const fresh = new Map(news.map((entry) => [entry.id, entry]));
  const kept = now.map((entry) => { const newer = fresh.get(entry.id); fresh.delete(entry.id); return newer ?? entry; });
  return [...kept, ...fresh.values()];
}
