import { existsSync } from "node:fs";
import { basename } from "node:path";
import * as z from "zod/mini";
import type { Agent, Records } from "../agents/agent.ts";
import { agentOf } from "../agents/index.ts";
import { type AllowsChange, type Answer, COLLIE, type ConversationChange, type Entry, type Message, type Question, type Receipt, type Stop } from "../protocol/v1.ts";
import { type Ask, Channel, NAME, type Place, type Reply, type Went } from "./channel.ts";
import { Chats, type Found, nameOf } from "./chats.ts";
import type { Begins } from "./counts.ts";
import { HAND_ON, Hands, newsIn, type Starts } from "./hands.ts";
import { type Look, Questions } from "./questions.ts";
import type { Receipts, Result } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";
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
  async read(record, from = {}) {
    const stretch = await records.read(record, from);
    if (!stretch) return null;
    // where it was cut stands in one page alone, and whoever has read on from there has it
    const entries = stretch.entries.map((entry): Entry => {
      const news = entry.type === "user" ? newsIn(entry.text) : null;
      return news && channel.isNews(news.id) ? { type: "note", id: entry.id, at: entry.at, of: "task", title: news.name, text: news.text, ...!news.isDone && { ended: "failed" } } : entry;
    }), since = "after" in from ? Number(from.after) - 1 : Number(stretch.before ?? -1), until = "before" in from && from.before !== undefined ? Number(from.before) : Infinity;
    for (const { run, session, at, place, text, line, stopped } of channel.halves) {
      if (session !== basename(record, ".jsonl") || place <= since || place > until) continue;
      // called as its line in the record will be, whose words take its place once that has an end
      const next = entries.findIndex((entry) => entry.at !== null && entry.at > at), id = line === undefined ? `half.${run}` : `${line}.0`;
      entries.splice(next < 0 ? entries.length : next, 0, ...text.trim() && !entries.some((entry) => entry.id === id) ? [{ type: "text" as const, id, at, text: settled(text) }] : [], { type: "note", id: `cut.${run}`, at, ...stopped ? { text: "Stopped", of: "stop" } : { text: "The answer was cut off here", of: "cut", failed: true } });
    }
    return { ...stretch, entries };
  },
});

/**
 * Collie: a helper of Ovis's own, whom one talks to in the normal chat. It is Claude without a screen (./channel.ts), and to
 * all the rest of the server one more pane, of an agent called Collie: its `runtime` has that pane beside those of the PC's own
 * one, and leaves out the workspace it runs in. So the list, the record, the messages, the questions and Stop are those of
 * every chat, and only what a terminal would say is said by the channel here.
 */
export class Collie {
  readonly runtime: Runtime;
  readonly chats: Chats;
  readonly questions: CollieQuestions;
  readonly #channel: Channel;
  readonly #hands: Hands;
  /** What is known of Claude where it has no screen: its record, and how it takes a file in. */
  readonly #agent: Agent;

  /** `own`: the runtime of this PC. `place`: Collie's alone, which `leave` lets go of for another Ovis. */
  constructor(own: Runtime, place: Place, private readonly leave = (): void => {}) {
    const channel = this.#channel = new Channel(own, place), claude = agentOf("claude")!, { records } = claude;
    this.#agent = { id: COLLIE, name: NAME, staysAtWork: true, ...records && { records: withHalves(records, channel) }, names: (path) => claude.names?.(path) ?? path, ...claude.aside && { aside: claude.aside }, commands: async () => [{ name: "clear", about: "Start a new conversation" }], tells: (_record, hear) => {
      hear(channel.words);
      return channel.follow((what) => { if (what === "words") hear(channel.words); });
    } };
    const none = (): never => { throw new Error("Collie has no terminal of its own to look at or to type into"); };
    this.runtime = {
      ...own,
      async read() {
        const all = await own.read(), out = all.workspaces.filter(({ name, panes }) => channel.owns(name, panes)), panes = new Set(out.flatMap(({ panes }) => panes)), tabs = new Set(out.flatMap(({ tabs }) => tabs));
        return {
          ...all, workspaces: all.workspaces.filter((workspace) => !out.includes(workspace)), tabs: all.tabs.filter(({ id }) => !tabs.has(id)),
          panes: [...all.panes.filter(({ id }) => !panes.has(id)), { kind: "pane", id: COLLIE, agent: { id: COLLIE, name: NAME }, status: channel.status, folder: channel.home, given: NAME, titled: null, terminal: `collie.${channel.session}`, allows: { now: channel.allows, turn: channel.turn }, earlier: channel.earlier, hands: channel.handed.filter(({ works, conversation }) => works && conversation === channel.session).map(({ id, name, agent, pane }) => ({ id, name, agent, pane })) }],
          marks: new Map([...all.marks, [COLLIE, channel.mark]]),
        };
      },
      state: async (pane) => pane === COLLIE ? { agent: COLLIE, status: channel.status, mark: channel.mark, since: null } : own.state(pane),
      running: async (pane) => pane === COLLIE ? { folder: channel.home, processes: this.#processes(), session: channel.session } : own.running(pane),
      screen: async (pane) => pane === COLLIE ? "" : own.screen(pane),
      history: async (pane, lines) => pane === COLLIE ? "" : own.history(pane, lines),
      watched: async (pane) => pane !== COLLIE && await own.watched(pane),
      // the list keeps that itself
      seen: async (pane, since) => pane !== COLLIE && await own.seen(pane, since),
      type: async (pane, input, access, still) => pane === COLLIE ? none() : own.type(pane, input, access, still),
      open: async (pane, wanted, take) => pane === COLLIE ? none() : own.open(pane, wanted, take),
    };
    this.chats = new CollieChats(this.runtime, () => this.#find());
    this.questions = new CollieQuestions(this.runtime, this.chats, channel);
    this.#hands = new Hands(own, this.chats, {
      home: place.home, closed: place.closed, session: () => channel.session, record: async () => (await this.#find()).chat?.record, isFree: () => channel.isFree, handed: () => channel.handed, keep: (handed) => channel.hands(handed), note: (handed) => channel.noteHands(handed),
      number: () => channel.number(),
      say: async (text, conversation) => { const went = await channel.say(text, undefined, conversation, true); return went === "all" || went === "part"; },
    });
    channel.calls = (input) => this.#hands.take(input);
  }
  /** Who starts an agent for it, and from then on it is looked how those are that were started. */
  hands(starts: Starts, run?: Hands["run"]): void { this.#hands.starts = starts; if (run) this.#hands.run = run; this.#hands.begin(); }

  /** The agent in this pane, called `id` there. */
  agentIn = (pane: string, id: string): Agent | undefined => pane === COLLIE ? this.#agent : agentOf(id);
  /** Nobody is alerted of it: who talks to Collie sees what it asks, and in Work it stands nowhere. */
  isQuiet = (pane: string): boolean => pane === COLLIE;
  /** Whether that is the workspace it runs in, for whoever else reads those of the runtime. */
  runsIn = (name: string, panes: readonly string[]): boolean => this.#channel.owns(name, panes);

  talk(...given: ConstructorParameters<typeof Talk>): Talk { return new CollieTalk(this.#channel, this.questions, this.chats, this.#agent, given); }

  /** Calls `changed` whenever its pane has another status. */
  follow(changed: () => void): () => void { return this.#channel.follow((what) => { if (what === "state") changed(); }); }
  /** Ends nothing that Collie does: it goes on without Ovis, and the next one finds it, once this one writes nothing any more. */
  async stop(): Promise<void> { this.#hands.end(); await this.#channel.close(); this.leave(); }

  #processes(): { pid: number; argv: string[] }[] { const { pid } = this.#channel; return pid === null ? [] : [{ pid, argv: ["claude"] }]; }

  /** Which record is its own nobody has to guess: it says which conversation it is in. */
  async #find(): Promise<Found> {
    const { session, home: folder } = this.#channel, processes = this.#processes(), records = this.#agent.records!, found = { terminal: "", folder, processes, agent: this.#agent, program: undefined };
    let record = this.#channel.record;
    if (session !== null && !(record && existsSync(record))) {
      record = (await records.of({ folder, processes, session })).find((path) => basename(path, ".jsonl") === session);
      if (record && this.#channel.session === session) this.#channel.keep(session, record);
    }
    return record ? { ...found, chat: { conversation: nameOf(record), records, record, agrees: true, sure: true } } : { ...found, unsaid: true, chat: null };
  }
}

class CollieChats extends Chats {
  readonly #find: () => Promise<Found>;
  constructor(runtime: Runtime, find: () => Promise<Found>) { super(runtime); this.#find = find; }
  override find(pane: string, ...how: [said?: string, fresh?: boolean]): Promise<Found> { return pane === COLLIE ? this.#find() : super.find(pane, ...how); }
}

/** What Collie asks is told by the channel, and no dialog is read for it. */
export class CollieQuestions extends Questions {
  readonly #channel: Channel;
  readonly #runtime: Runtime;

  constructor(runtime: Runtime, chats: Chats, channel: Channel) { super(runtime, chats); this.#channel = channel; this.#runtime = runtime; }

  override async look(pane: string): Promise<Look | null> {
    if (pane !== COLLIE) return super.look(pane);
    return { state: (await this.#runtime.state(pane))!, agent: undefined, screen: "", question: this.asked()?.question ?? null };
  }
  override settled(pane: string, known?: boolean): Promise<Look | null> { return pane === COLLIE ? this.look(pane) : super.settled(pane, known); }

  /** The one question that is on the card: each request is one, or several one after the other. */
  asked(): { ask: Ask; question: Question; key: string | undefined; last: boolean } | null {
    const [ask] = this.#channel.asks;
    if (!ask) return null;
    const { id, tool, asked } = ask, several = tool === "AskUserQuestion" ? Several.safeParse(ask.input).data?.questions : undefined;
    // each is answered by its words
    const all = several && new Set(several.map(({ question }) => question)).size === several.length ? several : undefined;
    const is = { kind: "question" as const, pane: COLLIE, asked };
    if (!all) return { ask, key: undefined, last: true, question: {
      ...is, id: `${COLLIE}:${id}`, text: `Allow ${tool}?`, tool, ...aboutOf(ask), many: false, write: false,
      options: [{ id: "yes", label: "Yes", detail: null }, { id: "no", label: "No", detail: null }],
    } };
    const at = Math.min(Object.keys(this.#channel.given(id)).length, all.length - 1), { question: text, options, multiSelect } = all[at]!;
    return { ask, key: text, last: at === all.length - 1, question: {
      ...is, id: `${COLLIE}:${id}:${at}`, text, about: null, prose: true, many: multiSelect === true, write: true, ...all.length > 1 && { place: `${at + 1}/${all.length}` },
      options: options.map(({ label, description }, i) => ({ id: `${i + 1}`, label, detail: description ?? null })),
    } };
  }

  async answer({ question: id, options, text }: Answer, access?: AbortSignal): Promise<Result> {
    const now = this.asked();
    if (now?.question.id !== id) return { result: "gone", now: now?.question ?? null };
    access?.throwIfAborted();
    const { ask, key, last, question } = now, chosen = question.options.filter((option) => options.includes(option.id)), words = [...chosen.map(({ label }) => label), ...text?.trim() ? [text.trim()] : []];
    if (key === undefined) {
      const [one] = chosen;
      if (!one) return { result: "refused", why: "failed" };
      return this.#hand(ask, one.id === "yes" ? { behavior: "allow", updatedInput: ask.input } : { behavior: "deny", message: NO }, access);
    }
    if (words.length === 0) return { result: "refused", why: "failed" };
    const answers = { ...this.#channel.given(ask.id), [key]: words.join(", ") };
    if (last) return this.#hand(ask, { behavior: "allow", updatedInput: { ...ask.input, answers } }, access);
    return this.#channel.give(ask.id, answers) ? { result: "delivered" } : { result: "refused", why: "failed" };
  }
  async #hand(ask: Ask, response: Reply, access: AbortSignal | undefined): Promise<Result> {
    const went = await this.#channel.answer(ask, response, access);
    return went === "gone" ? { result: "gone", now: null } : became(went);
  }
}

/** Of a line of which only the beginning went in nobody knows yet whether it will be heard. */
const became = (went: Went): Result => went === "all" ? { result: "delivered" } : went === "part" ? { result: "unclear" } : { result: "refused", why: "failed" };

/** Hands on what is for Collie to the channel, whose own order it goes in: Stop waits for nothing that is still to be said. */
class CollieTalk extends Talk {
  readonly #receipts: Receipts;
  readonly #writes: (pane: string) => void;
  constructor(private readonly channel: Channel, private readonly cards: CollieQuestions, private readonly chatsHere: Chats, private readonly agent: Agent, given: ConstructorParameters<typeof Talk>) {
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

  override async views(pane: string): ReturnType<Talk["views"]> { return pane === COLLIE ? { view: false } : super.views(pane); }
  override answer(pane: string, given: Answer, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    return pane === COLLIE ? this.#once(given.request, () => this.cards.answer(given, access), begins) : super.answer(pane, given, access, begins);
  }
  override message(pane: string, given: Message, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    return pane === COLLIE ? this.#once(given.request, () => this.#say(given, access), begins) : super.message(pane, given, access, begins);
  }
  override goOn(pane: string, given: Message): Promise<Result> {
    return pane !== COLLIE ? super.goOn(pane, given) : this.channel.status === "working" ? Promise.resolve({ result: "refused", why: "working" }) : this.#say(given);
  }
  override stop(pane: string, given: Stop, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    return pane === COLLIE ? this.#once(given.request, async () => became(await this.channel.stop(access)), begins) : super.stop(pane, given, access, begins);
  }
  override allow(pane: string, { request, allows, turn }: AllowsChange, access?: AbortSignal): Promise<Receipt> {
    return pane !== COLLIE ? super.allow(pane, { request, allows, turn }) : this.#once(request, async () => { access?.throwIfAborted(); return this.channel.allow(allows, turn) ? { result: "delivered" } : { result: "refused", why: "failed" }; });
  }
  override converse(pane: string, { request, to }: ConversationChange, access?: AbortSignal): Promise<Receipt> {
    return pane !== COLLIE ? super.converse(pane, { request, to }) : this.#once(request, async () => {
      access?.throwIfAborted();
      return this.#moved(await this.channel.converse(to));
    });
  }
  // nothing of the sort is offered of an agent that says nothing of its models and its queue
  override model(...[pane, to, ...how]: Parameters<Talk["model"]>): Promise<Receipt> {
    return pane === COLLIE ? this.#once(to.request, async () => ({ result: "refused", why: "no_input" })) : super.model(pane, to, ...how);
  }
  override now(...[pane, given, ...how]: Parameters<Talk["now"]>): Promise<Receipt> {
    return pane === COLLIE ? this.#once(given.request, async () => ({ result: "delivered" })) : super.now(pane, given, ...how);
  }
  override async staysPut(...[pane, ...how]: Parameters<Talk["staysPut"]>): Promise<Result> { return pane === COLLIE ? { result: "delivered" } : super.staysPut(pane, ...how); }

  #moved(went: Awaited<ReturnType<Channel["converse"]>>): Result { return went === "all" ? { result: "delivered" } : { result: "refused", why: went }; }
  async #say({ conversation, text, files }: Message, access?: AbortSignal): Promise<Result> {
    const said = [text.trimEnd(), ...files.map((line) => line.replace(/^(Image \d+: )?(.*)$/s, (_, number = "", path) => number + this.agent.names!(path)))].filter(Boolean).join("\n");
    if (!said) return { result: "refused", why: "failed" };
    if (this.channel.asks.length > 0) return { result: "refused", why: "question" };
    const isClear = text.trim() === "/clear";
    if (isClear && files.length > 0) return { result: "refused", why: "failed" };
    const { session } = this.channel, chat = conversation === undefined ? null : (await this.chatsHere.find(COLLIE)).chat;
    if (conversation != null && chat?.conversation !== conversation) return { result: "refused", why: "conversation" };
    const of = conversation == null ? conversation : session ?? undefined;
    // as the button does it, so nothing comes between it and the new conversation
    if (isClear) {
      access?.throwIfAborted();
      return this.#moved(this.channel.isOther(of) ? "conversation" : await this.channel.converse(null));
    }
    this.#writes(COLLIE);
    const went = await this.channel.say(said, access, of);
    return went === "all" || went === "part" || went === "none" ? became(went) : { result: "refused", why: went };
  }
}
