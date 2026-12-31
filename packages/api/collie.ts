import { existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import * as z from "zod/mini";
import type { Agent, Records } from "../agents/agent.ts";
import { agentOf } from "../agents/index.ts";
import { legibly } from "../agents/legible.ts";
import { type AllowsChange, type Answer, COLLIE, type CollieAbout, type ConversationChange, type Entry, isCollie, type Message, type NewCollie, type PutAway, type Question, type Receipt, type Stop } from "../wire/v1.ts";
import { Channel, NAME, nameIn, type Place, type Went } from "./channel.ts";
import { Chats, type Found, nameOf } from "./chats.ts";
import { CollieList, type Row } from "./collie-list.ts";
import type { Begins } from "./counts.ts";
import { HAND_ON, Hands, newsIn, type Starts } from "./hands.ts";
import { type Look, Questions } from "./questions.ts";
import type { Receipts, Result } from "./receipts.ts";
import type { Found as Pane, Runtime, State } from "./runtime.ts";
import type { Ask, Reply, Speaks } from "./speaks.ts";
import { agentsHere, speaksOf } from "./speaks-all.ts";
import { Talk } from "./talk.ts";
import { settled } from "./writing.ts";

const NO = "The person said no to this. Do not do it another way: say what you wanted it for, or do something else.";

/** What its own tool for that asks, one after the other. */
const Several = z.object({ questions: z.array(z.object({
  question: z.string(), multiSelect: z.optional(z.boolean()), options: z._default(z.array(z.object({ label: z.string(), description: z.optional(z.string()) })), []),
})).check(z.minLength(1)) });

const told = (value: unknown): string => typeof value === "string" ? value : "";
const lines = (sign: string, text: string): string[] => text === "" ? [] : text.replace(/\n$/, "").split("\n").map((line) => `${sign}${line}`);
/** All of what it wants to do, which is never shortened: nobody says yes to what they could not read. What there are no words for here stands below by its name. */
function aboutOf({ tool, input, description }: Ask): Pick<Question, "about" | "command"> {
  const shown = new Set(tool === "Bash" && input["description"] === description ? ["description"] : []);
  const say = (...keys: string[]): string => { const key = keys.find((key) => typeof input[key] === "string" && input[key] !== ""); if (key === undefined) return ""; shown.add(key); return told(input[key]); };
  const all = (...said: string[]): string => [...said, ...Object.entries(input).filter(([key]) => !shown.has(key)).map(([key, value]) => `${key}: ${JSON.stringify(value)}`)].filter(Boolean).join("\n");
  if (tool === "Bash" && told(input["command"])) { const command = say("command"); return { about: all(description === command ? "" : told(description), command), command }; }
  if (tool === HAND_ON) { const work = say("work"), agent = say("agent"), name = say("name"), folder = say("folder"); return { about: all([`${name}: ${agent}`, folder].filter(Boolean).join("\n"), work) }; }
  if (tool === "WebFetch") { const prompt = say("prompt"), url = say("url"); return { about: all(prompt, url), command: url }; }
  if (tool === "WebSearch") return { about: all(say("query")) };
  if (told(input["file_path"]) || told(input["notebook_path"])) {
    const path = say("file_path", "notebook_path"), changes = [...lines("- ", say("old_string")), ...lines("+ ", say("new_string", "content", "new_source"))];
    if (typeof input["replace_all"] === "boolean") shown.add("replace_all");
    return { about: all(path, ...changes, input["replace_all"] === true ? "replace_all" : "") };
  }
  return { about: JSON.stringify(input, null, 1) };
}

/** Claude's record, and in it the answers that it has not, as their program ended in the middle of them: how far each came, and that it was cut there. */
const withHalves = (records: Records, channel: Channel): Records => ({
  ...records,
  mark: async (record) => `${await records.mark(record)} ${channel.halves.at(-1)?.at ?? ""}`,
  async detail(record, entry) {
    const all = await records.detail(record, entry), now = all?.call !== undefined && all.answer === null ? channel.saysNow(all.call) : null;
    return all && now !== null ? { ...all, answer: now, goesOn: true } : all;
  },
  async read(record, from = {}) {
    const stretch = await records.read(record, from);
    if (!stretch) return null;
    // where it was cut stands in one page alone, and whoever has read on from there has it
    const entries = stretch.entries.map((entry): Entry => {
      const news = entry.type === "user" ? newsIn(entry.text) : null;
      return news && channel.isNews(news.id) ? { type: "note", id: entry.id, at: entry.at, of: "task", title: news.name, text: news.text, ...!news.isDone && { ended: "failed" } } : entry;
    }), since = "after" in from ? Number(from.after) - 1 : Number(stretch.before ?? -1), until = "before" in from && from.before !== undefined ? Number(from.before) : Infinity;
    for (const { run, session, at, place, text, line, stopped } of channel.halves) {
      if (!channel.program.isRecord(record, session) || place <= since || place > until) continue;
      // called as its line in the record will be, whose words take its place once that has an end
      const next = entries.findIndex((entry) => entry.at !== null && entry.at > at), id = line === undefined ? `half.${run}` : `${line}.0`;
      entries.splice(next < 0 ? entries.length : next, 0, ...text.trim() && !entries.some((entry) => entry.id === id) ? [{ type: "text" as const, id, at, text: settled(text) }] : [], { type: "note", id: `cut.${run}`, at, ...stopped ? { text: "Stopped", of: "stop" } : { text: "The answer was cut off here", of: "cut", failed: true } });
    }
    return { ...stretch, entries };
  },
});

function strays(others: Others): string[] {
  let ids: string[];
  try { ids = readdirSync(others.homes).filter((id) => id !== COLLIE && isCollie(id)); } catch { return []; }
  // one that is a file or a link is no Collie, and keeps the first one from nothing
  return ids.flatMap((id) => { try { return nameIn(others.make(id).folder) ?? []; } catch { return []; } });
}

/** One Collie: an agent without a screen (./channel.ts), with a folder, a memory and conversations of its own, and what it handed to other agents. `id`: that of its pane. */
class Collie {
  readonly channel: Channel;
  readonly hands: Hands;
  /** What is known of that agent where it has no screen: its record, and how it takes a file in. */
  get agent(): Agent { const { program } = this.channel; if (program.id !== this.#is?.of) this.#is = { of: program.id, agent: this.#agentBy(program) }; return this.#is.agent; }
  #is: { of: string; agent: Agent } | undefined;

  readonly #agentBy: (program: Speaks) => Agent;

  /** `list`: what a person has said of it. `beside`: where new folders for work are made. `atWork`: so many work for all of them. */
  constructor(readonly id: string, own: Runtime, place: Place, chats: Pick<Chats, "last">, private readonly list: CollieList | null, { beside, atWork }: { beside: string; atWork: () => number }) {
    const channel = this.channel = new Channel(own, place, speaksOf(list?.about(id)?.agent), async () => {
      const isOpen = (): boolean => list?.about(id)?.agent === undefined, found = isOpen() ? (await agentsHere()).find(({ why }) => !why)?.id : undefined;
      // somebody may have chosen while they were asked
      return isOpen() ? found : undefined;
    });
    this.#agentBy = (program) => { const its = agentOf(program.id)!, { records } = its; return { id: COLLIE, name: NAME, staysAtWork: true, ...records && { records: withHalves(records, channel) }, names: (path) => its.names?.(path) ?? path, ...program.hasAside && its.aside && { aside: its.aside }, commands: async () => [{ name: "clear", about: "Start a new conversation" }], tells: (_record, hear) => {
      hear(channel.words);
      return channel.follow((what) => { if (what === "words") hear(channel.words); });
    } }; };
    this.hands = new Hands(own, chats, {
      home: place.home, beside, atWork, get closed() { return [...place.closed, ...place.others ? [place.others.homes, ...place.others.now()] : []]; }, session: () => channel.session, record: async () => (await this.find()).chat?.record, isFree: () => channel.isFree, handed: () => channel.handed, keep: (handed) => channel.hands(handed), note: (handed) => channel.noteHands(handed),
      number: () => channel.number(),
      say: async (text, conversation) => { const went = await channel.say(text, undefined, conversation, true); return went === "all" || went === "part"; },
    });
    channel.calls = (input) => this.hands.take(input);
  }

  /** As the runtime would tell of its pane. */
  get pane(): Pane {
    const { id, channel, list } = this, about = list?.about(id);
    return { kind: "pane", id, ...list && { collie: { ...about && { name: about.name, about: about.about, face: about.face }, agent: channel.program.id, ...!list.isWhole && { unread: true as const } } }, agent: { id: COLLIE, name: NAME }, status: channel.status, folder: channel.home, given: about?.name ?? NAME, titled: null, terminal: `${id}.${channel.session}`, allows: { now: channel.allows, turn: channel.turn }, earlier: channel.earlier, hands: channel.handed.filter(({ works, conversation }) => works && conversation === channel.session).map(({ id, name, agent, pane }) => ({ id, name, agent, pane })) };
  }
  get state(): State { return { agent: COLLIE, status: this.channel.status, mark: this.channel.mark, since: null }; }
  get processes(): { pid: number; argv: string[] }[] { const { pid } = this.channel; return pid === null ? [] : [{ pid, argv: [this.channel.program.id] }]; }

  /** Which record is its own nobody has to guess: it says which conversation it is in. */
  async find(): Promise<Found> {
    const { session, home: folder } = this.channel, { processes } = this, records = this.agent.records!, found = { terminal: "", folder, processes, agent: this.agent, program: undefined };
    let record = this.channel.record;
    if (session !== null && !(record && existsSync(record))) {
      record = (await records.of({ folder, processes, session })).find((path) => this.channel.program.isRecord(path, session));
      if (record && this.channel.session === session) this.channel.keep(session, record);
    }
    return record ? { ...found, chat: { conversation: nameOf(record), records, record, agrees: true, sure: true } } : { ...found, unsaid: true, chat: null };
  }

  /** The one question that is on the card: each request is one, or several one after the other. */
  asked(): { ask: Ask; question: Question; key: string | undefined; last: boolean } | null {
    const [ask] = this.channel.asks;
    if (!ask) return null;
    const { id, tool, asked } = ask, several = tool === "AskUserQuestion" ? Several.safeParse(ask.input).data?.questions : undefined;
    // each is answered by its words
    const all = several && new Set(several.map(({ question }) => question)).size === several.length ? several : undefined;
    const is = { kind: "question" as const, pane: this.id, asked };
    if (!all) return { ask, key: undefined, last: true, question: {
      ...is, id: `${this.id}:${id}`, text: `Allow ${tool}?`, tool, ...aboutOf(ask), many: false, write: false,
      options: [{ id: "yes", label: "Yes", detail: null }, { id: "no", label: "No", detail: null }],
    } };
    const at = Math.min(Object.keys(this.channel.given(id)).length, all.length - 1), { question: text, options, multiSelect } = all[at]!;
    return { ask, key: text, last: at === all.length - 1, question: {
      ...is, id: `${this.id}:${id}:${at}`, text, about: null, prose: true, many: multiSelect === true, write: true, ...all.length > 1 && { place: `${at + 1}/${all.length}` },
      options: options.map(({ label, description }, i) => ({ id: `${i + 1}`, label, detail: description ?? null })),
    } };
  }
  /** The same for whoever reads it. */
  get question(): Question | null { const asked = this.asked(); return asked && legibly(asked.question); }

  async answer({ question: id, options, text }: Answer, access?: AbortSignal): Promise<Result> {
    const now = this.asked();
    if (now?.question.id !== id) return { result: "gone", now: this.question };
    access?.throwIfAborted();
    const { ask, key, last, question } = now, chosen = question.options.filter((option) => options.includes(option.id)), words = [...chosen.map(({ label }) => label), ...text?.trim() ? [text.trim()] : []];
    if (key === undefined) {
      const [one] = chosen;
      if (!one) return { result: "refused", why: "failed" };
      return this.#hand(ask, one.id === "yes" ? { behavior: "allow", updatedInput: ask.input } : { behavior: "deny", message: NO }, access);
    }
    if (words.length === 0) return { result: "refused", why: "failed" };
    const answers = { ...this.channel.given(ask.id), [key]: words.join(", ") };
    if (last) return this.#hand(ask, { behavior: "allow", updatedInput: { ...ask.input, answers } }, access);
    return this.channel.give(ask.id, answers) ? { result: "delivered" } : { result: "refused", why: "failed" };
  }
  async #hand(ask: Ask, response: Reply, access: AbortSignal | undefined): Promise<Result> {
    const went = await this.channel.answer(ask, response, access);
    return went === "gone" ? { result: "gone", now: null } : became(went);
  }
}

/** Where others than the first one are kept: the list of them, the home of each, and its folders, made where they are not there yet. */
export interface Others { list: string; /** The folder that has all their homes. */ homes: string; home(id: string): string; make(id: string): Pick<Place, "folder" | "home"> }

/**
 * Collie: a helper of Ovis's own, whom one talks to in the normal chat, and to all the rest of the server one more pane, of an
 * agent called Collie. `runtime` has the pane of each beside those of the PC's own one, and leaves out the workspaces they run
 * in. So the list, the record, the messages, the questions and Stop are those of every chat, and only what a terminal would
 * say is said by their channels here. Which one a pane is, `#of` alone says.
 */
export class Collies {
  readonly runtime: Runtime;
  readonly chats: Chats;
  readonly questions: Questions;
  readonly #all = new Map<string, Collie>();
  /** Those that an Ovis before this one put away and could not end any more: what they run in is theirs until then. */
  readonly #leaving = new Map<Collie, Promise<unknown>>();
  /** What the workspaces are called that those run in of whom a list that cannot be read says nothing: each has that in what it keeps itself. */
  readonly #strays: ReadonlySet<string>;
  readonly #list: CollieList | null;
  readonly #readers = new Set<() => void>();
  readonly #make: (id: string, place: Pick<Place, "folder" | "home">) => Collie;
  #starts: Starts | undefined;
  #runs: Hands["run"] | undefined;

  /** `own`: the runtime of this PC. `place`: that of the first one, which `leave` lets go of for another Ovis. */
  constructor(own: Runtime, place: Place, private readonly leave = (): void => {}, private readonly others: Others | null = null) {
    const of = this.#of, none = (): never => { throw new Error("Collie has no terminal of its own to look at or to type into"); };
    this.runtime = {
      ...own,
      read: async () => {
        const all = await own.read(), out = all.workspaces.filter(({ name, panes }) => this.runsIn(name, panes)), panes = new Set(out.flatMap(({ panes }) => panes)), tabs = new Set(out.flatMap(({ tabs }) => tabs)), ours = [...this.#all.values()];
        return {
          ...all, workspaces: all.workspaces.filter((workspace) => !out.includes(workspace)), tabs: all.tabs.filter(({ id }) => !tabs.has(id)),
          panes: [...all.panes.filter(({ id }) => !panes.has(id)), ...ours.map(({ id, pane }) => id === COLLIE && this.#isLost() ? { ...pane, collie: { ...pane.collie, lost: true as const } } : pane)],
          marks: new Map([...all.marks, ...ours.map(({ id, channel }) => [id, channel.mark] as const)]),
        };
      },
      // one that is not there any more is no pane of the PC's own runtime either
      state: async (pane) => isCollie(pane) ? of(pane)?.state ?? null : own.state(pane),
      running: async (pane) => {
        const one = of(pane);
        if (one) return { folder: one.channel.home, processes: one.processes, session: one.channel.session };
        if (isCollie(pane)) throw new Error("This Collie is not there any more");
        return own.running(pane);
      },
      screen: async (pane) => isCollie(pane) ? "" : own.screen(pane),
      history: async (pane, lines) => isCollie(pane) ? "" : own.history(pane, lines),
      watched: async (pane, wanted) => !isCollie(pane) && await own.watched(pane, wanted),
      // the list keeps that itself
      seen: async (pane, since) => !isCollie(pane) && await own.seen(pane, since),
      type: async (pane, input, access, still) => isCollie(pane) ? none() : own.type(pane, input, access, still),
      open: async (pane, wanted, take) => isCollie(pane) ? none() : own.open(pane, wanted, take),
    };
    const chats = this.chats = new CollieChats(this.runtime, of);
    this.questions = new CollieQuestions(this.runtime, chats, of);
    const list = this.#list = others && new CollieList(others.list), work = { beside: dirname(place.home), atWork: () => [...this.#all.values()].reduce((sum, { channel }) => sum + channel.handed.filter(({ works, gone }) => works && !gone).length, 0) };
    this.#make = (id, its) => {
      const homes = (): string[] => [place.home, ...list?.others.map((row) => others!.home(row.id)) ?? []].filter((home) => home !== its.home);
      const one = new Collie(id, own, { ...place, ...its, ...others && { others: { homes: others.homes, now: homes } }, about: () => list?.about(id) }, chats, list, work);
      one.channel.follow((what) => { if (what === "state") this.#tell(); });
      return one;
    };
    this.#all.set(COLLIE, this.#make(COLLIE, place));
    this.#strays = new Set(others && !list!.isWhole ? strays(others) : []);
    // one that was made is finished, and one that was put away is ended, where an Ovis ended in the middle of that
    for (const { id, state } of list?.others ?? []) if (state !== "gone") try {
      const one = this.#make(id, others!.make(id));
      if (state === "away") { void this.#leaves(one); continue; }
      this.#all.set(id, one);
      if (state === "made") list!.turn(id, "there");
    } catch (error) { console.error(`Ovis runs without the Collie ${id}`, error); }
  }
  #tell(): void { for (const changed of this.#readers) changed(); }
  /** Ends one that was put away already, whatever it is at. */
  #leaves(one: Collie): Promise<unknown> {
    const ends = this.#end(one, true);
    this.#leaving.set(one, ends);
    ends.catch((error: unknown) => console.error(`Collie ${one.id} was put away and cannot be ended`, error));
    return ends;
  }

  /** Whether there is one with this pane. */
  has = (id: string): boolean => this.#all.has(id);
  /** Whether there is one on the list that could not be begun, as its folder is a link by now. */
  #isLost(): boolean { return this.#list?.others.some(({ id, state }) => (state === "made" || state === "there") && !this.#all.has(id)) === true; }
  /** Makes one, and answers its pane; the same request makes no second one. Throws where that cannot be written down, or its folders cannot be made. "working": another one is at something that may read in its home. */
  async make(given: NewCollie): Promise<{ pane: string } | "working"> {
    const list = this.#whole();
    if (given.agent !== undefined && speaksOf(given.agent) === undefined) throw new Error(`No Collie can be ${given.agent}`);
    for (const { channel } of this.#all.values()) if (await channel.shuts()) return "working";
    const { id, state } = list.add(given, (id) => !existsSync(this.others!.home(id)));
    if (state !== "made" || this.#all.has(id)) return { pane: id };
    try { this.#all.set(id, this.#make(id, this.others!.make(id))); } catch (error) { this.#list!.drop(id); throw error; }
    this.#list!.turn(id, "there");
    if (this.#starts) this.#begins(this.#all.get(id)!, this.#starts);
    this.#tell();
    return { pane: id };
  }
  /** Another name, purpose or face, which the program hears of with its next conversation or start; and another agent, with which a new conversation begins. */
  async change(id: string, about: CollieAbout): Promise<"working" | "question" | null> {
    // one after the other: two windows may want another thing each, and the last one holds whole
    const before = this.#changes.get(id), now = (async () => { await before?.catch(() => {}); return this.#changeNow(id, about); })();
    this.#changes.set(id, now);
    try { return await now; } finally { if (this.#changes.get(id) === now) this.#changes.delete(id); }
  }
  readonly #changes = new Map<string, Promise<unknown>>();
  async #changeNow(id: string, { agent, ...about }: CollieAbout): Promise<"working" | "question" | null> {
    const list = this.#whole(), { channel } = this.#all.get(id)!;
    if (agent !== undefined && speaksOf(agent) === undefined) throw new Error(`No Collie can be ${agent}`);
    // written down first: where that fails nothing has changed, and where it does not become the other one all is as it was
    const undo = list.change(id, { ...about, ...agent !== undefined && { agent } });
    if (agent !== undefined && agent !== channel.program.id) {
      const went = await channel.converse(null, agent).catch((error: unknown) => { undo(); throw error; });
      if (went !== "all") undo();
      if (went === "working" || went === "question") return went;
      if (went !== "all") throw new Error("This Collie could not be made another agent");
    }
    this.#tell();
    return null;
  }
  /** Ends its program and takes it off the list. All that it wrote stays where it is. Not while it is at something. */
  async putAway(id: string): Promise<PutAway | "working" | "question"> {
    const one = this.#all.get(id), row = this.#whole().others.find((row) => row.id === id);
    if (!row || !one && (row.state === "made" || row.state === "there")) throw new Error(`${id} is not to be put away`);
    // an Ovis before this one had begun with that, and where it did not go it is tried again
    const left = [...this.#leaving].find(([{ id: own }]) => own === id);
    if (left) await left[1].catch(() => this.#leaves(left[0]));
    // what it handed on goes on, and nobody would hear what came of it
    if (one?.channel.handed.some(({ works, gone }) => works && !gone)) return "working";
    return (one && await this.#end(one)) ?? this.#away(row);
  }
  /** Those that were put away, the last first. */
  get away(): PutAway[] { return (this.#list?.others ?? []).filter(({ id, state }) => (state === "away" || state === "gone") && !this.#all.has(id)).toReversed().map((row) => this.#away(row)); }
  #away({ id, name }: Row): PutAway { return { id, name, folder: this.others!.home(id) }; }
  #end(one: Collie, now = false): Promise<"working" | "question" | null> {
    const over = this.#ends(one, now);
    this.#ending.add(over);
    void over.catch(() => {}).finally(() => this.#ending.delete(over));
    return over;
  }
  /** Those that are being ended, each of which writes into the list last of all. */
  readonly #ending = new Set<Promise<unknown>>();
  async #ends(one: Collie, now: boolean): Promise<"working" | "question" | null> {
    let isBegun = false;
    try {
      const busy = await one.channel.leave({ now, begins: () => { this.#list!.turn(one.id, "away"); isBegun = true; } });
      if (busy) return busy;
    } catch (error) { if (isBegun && !now) this.#list!.turn(one.id, "there"); throw error; }
    one.hands.end();
    this.#all.delete(one.id);
    this.#leaving.delete(one);
    this.#list!.turn(one.id, "gone");
    this.#tell();
    return null;
  }
  #whole(): CollieList { if (!this.#list?.isWhole) throw new Error("The list of the Collies cannot be read"); return this.#list; }
  readonly #of = (pane: string): Collie | undefined => this.#all.get(pane);

  /** Who starts an agent for them, and from then on it is looked how those are that were started. */
  hands(starts: Starts, run?: Hands["run"]): void { [this.#starts, this.#runs] = [starts, run]; for (const one of this.#all.values()) this.#begins(one, starts); }
  #begins({ hands }: Collie, starts: Starts): void { hands.starts = starts; if (this.#runs) hands.run = this.#runs; hands.begin(); }

  /** The agent in this pane, called `id` there. */
  agentIn = (pane: string, id: string): Agent | undefined => this.#of(pane)?.agent ?? agentOf(id);
  /** Nobody is alerted of them: who talks to one sees what it asks, and in Work they stand nowhere. */
  isQuiet = isCollie;
  /** Whether that is a workspace one of them runs in, for whoever else reads those of the runtime. */
  runsIn = (name: string, panes: readonly string[]): boolean => [...this.#all.values(), ...this.#leaving.keys()].some(({ channel }) => channel.owns(name, panes)) || (panes.length === 1 && this.#strays.has(name));

  talk(...given: ConstructorParameters<typeof Talk>): Talk { return new CollieTalk(this.#of, given); }

  /** Calls `changed` whenever the pane of one has another status, or name, and whenever there is one more or less. */
  follow(changed: () => void): () => void { this.#readers.add(changed); return () => { this.#readers.delete(changed); }; }
  /** Ends nothing that they do: they go on without Ovis, and the next one finds them, once this one writes nothing any more. */
  async stop(): Promise<void> { await Promise.all([...this.#all.values(), ...this.#leaving.keys()].map(({ hands, channel }) => { hands.end(); return channel.close(); })); await Promise.allSettled(this.#ending); this.leave(); }
}
/** The Collie whose pane that is; undefined for any other pane. */
type Of = (pane: string) => Collie | undefined;

class CollieChats extends Chats {
  readonly #of: Of;
  constructor(runtime: Runtime, of: Of) { super(runtime); this.#of = of; }
  override find(pane: string, ...how: [said?: string, fresh?: boolean]): Promise<Found> { return this.#of(pane)?.find() ?? super.find(pane, ...how); }
}

/** What a Collie asks is told by its channel, and no dialog is read for it. */
class CollieQuestions extends Questions {
  readonly #of: Of;
  constructor(runtime: Runtime, chats: Chats, of: Of) { super(runtime, chats); this.#of = of; }
  override async look(pane: string): Promise<Look | null> {
    const one = this.#of(pane);
    return one ? { state: one.state, agent: undefined, screen: "", question: one.question } : super.look(pane);
  }
  override settled(pane: string, known?: boolean): Promise<Look | null> { return this.#of(pane) ? this.look(pane) : super.settled(pane, known); }
}

/** Of a line of which only the beginning went in nobody knows yet whether it will be heard. */
const became = (went: Went): Result => went === "all" ? { result: "delivered" } : went === "part" ? { result: "unclear" } : { result: "refused", why: "failed" };

/** Hands on what is for a Collie to its channel, whose own order it goes in: Stop waits for nothing that is still to be said. */
class CollieTalk extends Talk {
  readonly #receipts: Receipts;
  readonly #writes: (pane: string) => void;
  constructor(private readonly of: Of, given: ConstructorParameters<typeof Talk>) {
    super(...given);
    const [, , , receipts, , writes = () => {}] = given;
    this.#receipts = receipts;
    this.#writes = writes;
  }

  #once(request: string, act: () => Promise<Result>, begins?: Begins): Promise<Receipt> {
    return this.#receipts.once(request, async () => {
      const ends = begins?.(), result = await act().catch((): Result => ({ result: "refused", why: "failed" }));
      ends?.(result);
      return result;
    });
  }

  override async views(pane: string): ReturnType<Talk["views"]> { return this.of(pane) ? { view: false } : super.views(pane); }
  override answer(pane: string, given: Answer, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    const one = this.of(pane);
    return one ? this.#once(given.request, () => one.answer(given, access), begins) : super.answer(pane, given, access, begins);
  }
  override message(pane: string, given: Message, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    const one = this.of(pane);
    return one ? this.#once(given.request, () => this.#say(one, given, access), begins) : super.message(pane, given, access, begins);
  }
  override async goOn(pane: string, given: Message, access?: AbortSignal): Promise<Result> {
    const one = this.of(pane);
    return !one ? super.goOn(pane, given, access) : one.channel.status === "working" ? { result: "refused", why: "working" } : this.#say(one, given, access);
  }
  override stop(pane: string, given: Stop, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    const one = this.of(pane);
    return one ? this.#once(given.request, async () => became(await one.channel.stop(access)), begins) : super.stop(pane, given, access, begins);
  }
  override allow(pane: string, { request, allows, turn }: AllowsChange, access?: AbortSignal): Promise<Receipt> {
    const one = this.of(pane);
    return !one ? super.allow(pane, { request, allows, turn }) : this.#once(request, async () => { access?.throwIfAborted(); return one.channel.allow(allows, turn) ? { result: "delivered" } : { result: "refused", why: "failed" }; });
  }
  override converse(pane: string, { request, to }: ConversationChange, access?: AbortSignal): Promise<Receipt> {
    const one = this.of(pane);
    return !one ? super.converse(pane, { request, to }) : this.#once(request, async () => {
      access?.throwIfAborted();
      return this.#moved(await one.channel.converse(to));
    });
  }
  // nothing of the sort is offered of an agent that says nothing of its models and its queue
  override model(...[pane, to, ...how]: Parameters<Talk["model"]>): Promise<Receipt> {
    return this.of(pane) ? this.#once(to.request, async () => ({ result: "refused", why: "no_input" })) : super.model(pane, to, ...how);
  }
  override now(...[pane, given, ...how]: Parameters<Talk["now"]>): Promise<Receipt> {
    return this.of(pane) ? this.#once(given.request, async () => ({ result: "delivered" })) : super.now(pane, given, ...how);
  }
  override async staysPut(...[pane, ...how]: Parameters<Talk["staysPut"]>): Promise<Result> { return this.of(pane) ? { result: "delivered" } : super.staysPut(pane, ...how); }

  #moved(went: Awaited<ReturnType<Channel["converse"]>>): Result { return went === "all" ? { result: "delivered" } : { result: "refused", why: went }; }
  async #say(one: Collie, { conversation, text, files }: Message, access?: AbortSignal): Promise<Result> {
    const { channel, agent } = one, said = [text.trimEnd(), ...files.map((line) => line.replace(/^(Image \d+: )?(.*)$/s, (_, number = "", path) => number + agent.names!(path)))].filter(Boolean).join("\n");
    if (!said) return { result: "refused", why: "failed" };
    if (channel.asks.length > 0) return { result: "refused", why: "question" };
    const isClear = text.trim() === "/clear";
    if (isClear && files.length > 0) return { result: "refused", why: "failed" };
    const { session } = channel, chat = conversation === undefined ? null : (await one.find()).chat;
    if (conversation != null && chat?.conversation !== conversation) return { result: "refused", why: "conversation" };
    const of = conversation == null ? conversation : session ?? undefined;
    // as the button does it, so nothing comes between it and the new conversation
    if (isClear) {
      access?.throwIfAborted();
      return this.#moved(channel.isOther(of) ? "conversation" : await channel.converse(null));
    }
    this.#writes(one.id);
    const went = await channel.say(said, access, of);
    return went === "all" || went === "part" || went === "none" ? became(went) : { result: "refused", why: went };
  }
}
