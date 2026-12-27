import { readFile, stat } from "node:fs/promises";
import type { Agent, Picture, Records } from "../agents/agent.ts";
import { agentOf } from "../agents/index.ts";
import { typedByCore } from "../agents/jsonl.ts";
import type { GoesOn } from "../agents/work.ts";
import { type Chat, type Detail, type Entry, type Finds, isWord, limitIn, type Runs, type Task, type Work } from "../protocol/v1.ts";
import { belongs, holds, without } from "./belongs.ts";
import { besideFiles } from "./names.ts";
import type { Running, Runtime } from "./runtime.ts";
import { search } from "./search.ts";

/**
 * A pane's terminal, and the record that agrees with it, where one does; `sure` unless it only did a
 * moment ago, or a fork of it has more of what is there: words said just now, or the pane has gone on in that one.
 */
export interface Found { terminal: string; folder: string; processes: Running["processes"]; agent: Agent | undefined; /** Names the program that runs, where that can be told. */ program: string | undefined; /** Nobody has said anything in it yet, so no record is its own. */ unsaid?: true; /** What the conversation that nothing is written of yet will be called, where its program proves which one it has begun. */ begun?: string; /** The conversation its program proved a moment ago and does not now. Another pane may write there meanwhile: nobody reads it. */ held?: string; chat: { conversation: string; records: Records; record: string; sure: boolean; /** The terminal shows something of it now. */ agrees: boolean } | null }

interface Shown { records: Records; record: string }
export interface From { conversation?: string | undefined; before?: string | undefined; after?: string | undefined; /** Nobody looks on. */ once?: boolean }

/** So many lines of a terminal a record is looked for in, and are the chat where there is none. */
const LINES = 300;
/** So many of them surely hold the line for messages, and what waits over it. */
const END = 40;
/** For so many panes, those whose chat was read last, the list tells when it has something new. */
const WATCHED = 8;
/** So long after it was sent a message may not be in the record yet. */
const SENT_MS = 5_000;
/** So long somebody may want to see how something ended. */
const RECENT_MS = 24 * 3_600_000;
/** Where nothing has changed in a pane for so long, neither its screen nor its program nor its record, its record is looked for only this often. */
const STILL_MS = 10_000;
/** Between two looks this close together hardly anybody ends a turn, goes to another conversation and has it at work. */
const CLOSE_MS = 3_000;

/**
 * The conversations in the panes. Which one a pane is in, its terminal says, each time anew: so the chat follows
 * `/clear`, `/resume` and whatever else moves a program on to another record, without knowing any of them.
 */
export class Chats {
  /** What agreed with a pane's terminal last and the runtime's mark at that time, and how the pane was at the last look. `wants`: the one it was not believed to be in. */
  #known = new Map<string, { record: string | undefined; sure: boolean; wants: string | undefined; pid: number | undefined; mark: string; busy: boolean; at: number; /** When its program itself proved it last. */ proven?: number }>();
  /** By pane, how all that tells its record stood at the last look, since when, and what was found: only where that was certain. `shows`: what may change within a turn. */
  #still = new Map<string, { stands: string; from: number; shows: string; at: number; chat: NonNullable<Found["chat"]> }>();
  /** By pane, the newest page of a proven record as it was read last, for the moment in which nothing is proven. */
  #pages = new Map<string, Chat>();
  /** By record, what its conversation is called where the name of the file is of another one. */
  #called = new Map<string, string>();
  /** The lines a record is known by, as long as it has not changed. */
  #lines = new Map<string, { mark: string; lines: string[] }>();
  /** By pane, the end of its record as it was read last. */
  #ends = new Map<string, { mark: string; entries: Entry[] }>();
  /** By the record of a helper. */
  #steps = new Map<string, { mark: string; step: string | undefined }>();
  #starts = new Map<string, { pids: string; at: number }>();
  #watched: string[] = [];
  /** By its record, the text that an agent is writing and that is not there yet, where the agent tells it. */
  readonly writes = new Map<string, string>();
  /** By pane, when its agent is told to go on, and after which entry. */
  later: ReadonlyMap<string, { conversation: string; entry: string; at: number }> = new Map();

  /** By pane, what was sent from here last. It is on the screen before it is in the record. */
  readonly sent = new Map<string, { text: string; at: number }>();

  constructor(private readonly runtime: Runtime) {}

  #nameOf(record: string): string { return this.#called.get(record) ?? nameOf(record); }

  /** `said`: words of ours that stand in the pane's line for messages now. `fresh`: set aside cached lock answers before typing. */
  async find(pane: string, said = "", fresh = false): Promise<Found> {
    const at = Date.now();
    const [state, running, terminal] = await Promise.all([this.runtime.state(pane), this.runtime.running(pane), this.runtime.history(pane, LINES)]);
    const agent = state && agentOf(state.agent), records = agent?.records;
    const pid = running.processes[0]?.pid, program = programOf(agent, pid);
    // the records of another machine are not on this PC, nor is what its program can be asked
    if (this.runtime.elsewhere) return { terminal, folder: running.folder, processes: running.processes, agent: agent ?? undefined, program: undefined, chat: null };
    if (!state || !records) return { terminal, folder: running.folder, processes: running.processes, agent: agent ?? undefined, program, chat: null };
    // what is known of the pane, and what its program tells, is of the conversation that is not on the screen then
    const beside = agent.isBeside?.(terminal) === true, last = beside ? undefined : this.#known.get(pane);
    const known = last?.pid === pid ? last?.record : undefined;
    // herdr says for seconds of an agent at work that it does not know what that does, and so it does of one at rest
    const { mark, status, background } = state, busy = (status === "working" && !background) || status === "blocked" || (status === "unknown" && last?.pid === pid && last?.busy === true);
    if (!beside && records.holds && records.own) {
      const held = await records.own(running, [], fresh);
      if (held !== undefined) {
        const record = typeof held === "string" ? held : "path" in held ? held.path : undefined;
        if (record !== undefined) if (typeof held === "object" && "as" in held) this.#called.set(record, nameOf(held.as)); else this.#called.delete(record);
        if ((this.#known.get(pane)?.at ?? 0) <= at) this.#known.set(pane, { record, sure: record !== undefined, wants: undefined, pid, mark, busy, at, proven: at });
        return { terminal, folder: running.folder, processes: running.processes, agent, program, ...typeof held === "object" && "begun" in held && { begun: nameOf(held.begun), ...!agent.fails?.(endOf(terminal)) && { unsaid: true as const } }, chat: record ? { conversation: this.#nameOf(record), records, record, agrees: true, sure: true } : null };
      }
    }
    // one that goes to another conversation holds none for a moment: what was proven just now stays, but nothing is certain.
    // Where others are open beside it that is so for good, and after a while its terminal alone is surely its own
    const isRecent = last?.pid === pid && last?.proven !== undefined && at - last.proven < STILL_MS;
    if (!beside && records.crowded && (isRecent || records.crowded(running))) {
      // and what somebody else writes there meanwhile is not shown for long
      const record = isRecent && at - last.proven! < CLOSE_MS ? known : undefined;
      this.#still.delete(pane);
      if ((this.#known.get(pane)?.at ?? 0) <= at) this.#known.set(pane, { record, sure: false, wants: undefined, pid, mark: "", busy, at, ...isRecent && { proven: last!.proven! } });
      return { terminal, folder: running.folder, processes: running.processes, agent, program, ...record === undefined && agent.unsaid?.(terminal) != null && { unsaid: true as const }, ...record !== undefined && { held: this.#nameOf(record) }, chat: null };
    }
    // to look through all that an agent has written is much work, and most panes stand still. A record may come later than what the
    // screen shows of it, so each second counts after a change, and before something is typed. A clock that was put back counts as one.
    // One that stays in its conversation while it works changes all the time: once it is in a turn, one look at each change is enough
    const isKept = known !== undefined && !said && !fresh && !beside, inTurn = busy && agent.staysAtWork === true;
    const shows = isKept ? [await records.mark(known).catch(() => at), this.writes.get(known), inTurn ? agent.steady?.(terminal) ?? terminal : terminal].join("\0") : "";
    const stands = isKept ? [known, state.agent, mark, status, background, JSON.stringify(running), inTurn || shows].join("\0") : undefined;
    const still = this.#still.get(pane), stood = still && still.stands === stands && still.at <= at ? still.from : at;
    if (last && still && still.shows === shows && at - stood >= STILL_MS && at - still.at < STILL_MS) {
      last.at = Math.max(last.at, at);
      return { terminal, folder: running.folder, processes: running.processes, agent, program, chat: still.chat };
    }
    const paths = [...new Set([...await records.of(running), ...known ? [known] : []])];
    const told = async (): Promise<string | undefined> => { const own = beside ? undefined : await records.own?.(running, paths, fresh); return typeof own === "string" ? own : undefined; };
    const just = last !== undefined && at - last.at < CLOSE_MS;
    // what came last is not on the screen while somebody looks further up, and what came before a fork stands in two: it stays the one it was just now
    if (agent.isUp?.(terminal)) {
      const own = await told(), record = own ?? (just ? known : undefined), sure = own !== undefined || last?.sure === true;
      this.#still.delete(pane);
      if (record && (this.#known.get(pane)?.at ?? 0) <= at) this.#known.set(pane, { record, sure, wants: undefined, pid, mark, busy, at });
      return { terminal, folder: running.folder, processes: running.processes, agent, program, chat: record ? { conversation: this.#nameOf(record), records, record, agrees: sure, sure } : null };
    }
    const lines = await Promise.all(paths.map(async (path) => [...await this.#linesOf(records, path), ...this.writes.get(path)?.split("\n") ?? []]));
    // where nobody has said anything since it started, what stands further up is of another conversation
    const since = agent.unsaid?.(terminal) ?? null;
    const fits = (typed: string): ReturnType<typeof belongs> => belongs(without(since ?? terminal, agent.written?.(terminal) ?? "", typed), lines, paths.indexOf(known!), just, typed, Boolean(running.session && paths[0]?.includes(running.session)));
    const found = fits(said), sent = this.sent.get(pane);
    // what was sent just now may begin as something in another one. Until the record has it nobody can tell, and nothing is typed into the one it was
    const awaits = known !== undefined && found.at >= 0 && paths[found.at] !== known && sent !== undefined && at - sent.at < SENT_MS && paths[fits(sent.text).at] === known;
    const { at: shown, ahead, thin } = awaits ? { at: paths.indexOf(known), ahead: true, thin: true } : found;
    // a long answer fills the terminal before it is in the record, and a dialog may cover all of it: within one turn it stays the same.
    // One that another pane is in is not believed at once: that agent has written the same, unless it wants ours, as we did its own before: then each was taken for the other
    const stays = busy && agent?.staysAtWork === true, sameStatus = stays && !awaits && status !== "unknown" && last?.mark === mark, moves = known !== undefined && shown >= 0 && paths[shown] !== known;
    const isTaken = moves && (sameStatus || just) && [...this.#known].some(([other, { record, wants }]) => other !== pane && record === paths[shown] && !(wants === known && last?.wants === record));
    const agrees = isTaken ? undefined : paths[shown], held = agrees ?? (sameStatus || isTaken ? known : undefined);
    // such an answer can take minutes, and after a start of ours no look came before it, or the terminal shows next to nothing:
    // then the program itself may tell, and what it says stands first
    const note = since === null && (held === undefined || isTaken || awaits || (moves && sameStatus) || (agrees && thin && shown > 0)) ? await told() : undefined;
    // one that names the conversation in doubt may be from before
    const own = awaits && note === known ? undefined : note, agreed = agrees !== undefined && !ahead && (own ?? agrees) === agrees;
    const record = own ?? held ?? (stays && last?.busy && just ? known : undefined), sure = agreed || sameStatus || own !== undefined;
    // one that looked later may be done before this one: what it saw stays, as does what was known at rest before one that is not believed yet.
    // One in doubt has no mark, or it would be held as the one of this turn
    if (!beside && (own || !isTaken || sameStatus) && (this.#known.get(pane)?.at ?? 0) <= at) this.#known.set(pane, { record, sure, wants: isTaken ? paths[shown] : undefined, pid, mark: awaits && !own ? "" : agrees || own || !last ? mark : last.mark, busy, at });
    else if (isTaken && last) last.sure = false;
    const chat = record ? { conversation: this.#nameOf(record), records, record, agrees: agreed, sure } : null;
    // one that looked later may be done before this one, and have doubted it
    const kept = this.#still.get(pane), isNewest = kept === still || (kept !== undefined && kept.at <= at);
    if (stands === undefined || !agreed || chat?.record !== known) this.#still.delete(pane); else if (isNewest) this.#still.set(pane, { stands, from: stood, shows, at, chat: chat! });
    return { terminal, folder: running.folder, processes: running.processes, agent, program, ...!record && since !== null && { unsaid: true as const }, chat };
  }

  async read(pane: string, { conversation, before, after, once }: From = {}): Promise<Chat> {
    if (!once) this.#watch(pane);
    const { terminal, agent, unsaid, begun, held, chat, ...found } = await this.find(pane), end = endOf(terminal), later = this.later.get(pane);
    const last = held === undefined ? undefined : this.#pages.get(pane);
    if (last && last.conversation === held) return conversation === held && after !== undefined ? { from: "record", conversation: held, fresh: false, entries: [], before: null, after, ...last.program !== undefined && { program: last.program } } : last;
    // nothing is said where a limit that it met since then lasts longer
    const waits = later && chat?.conversation === later.conversation && ((await limitOf(chat, later.entry))?.opens ?? Infinity) < later.at;
    const beside = {
      ...agent?.models && found.program && { program: found.program }, ...agent?.queued?.(end) && { waits: true as const }, ...chat && await this.#queueOf(pane, end, agent, found.processes, chat),
      ...agent?.staysPut?.(end) ? { later: null } : waits && { later: later.at },
    };
    if (unsaid) return { from: "record", conversation: begun ?? null, fresh: true, entries: [], before: null, after: null, ...ran(agent, terminal), ...beside };
    if (!chat) return { from: "screen", conversation: begun ?? null, fresh: true, entries: [{ type: "text", id: "terminal", at: null, text: words(terminal) }], before: null, after: null, ...ran(agent, terminal), ...beside };
    const { runs, ...told } = await page(chat.records, chat.record, chat.conversation, { conversation, before, after });
    const now = { ...told, ...before === undefined || told.fresh ? ran(agent, terminal, runs, told.fresh) : {}, ...beside };
    if (told.fresh && this.#known.get(pane)?.proven !== undefined) this.#pages.set(pane, now);
    return now;
  }

  #watch(pane: string): void { this.#watched = [pane, ...this.#watched.filter((other) => other !== pane)].slice(0, WATCHED); }

  /** What a helper of the pane's agent says, that it started as this task; null where the agent has none of it. */
  async helper(pane: string, id: string, from: From): Promise<Chat | null> {
    this.#watch(pane);
    const { processes, chat } = await this.find(pane), record = await chat?.records.helper?.(chat.record, id);
    if (!chat || !record) return null;
    const { runs: _runs, ...told } = await page(chat.records, record, nameOf(record), from), task = (await this.#tasksOf(pane, processes, chat)).find((task) => task.id === id);
    return { ...told, helper: id, ...task && { task } };
  }

  /** Names the program that runs in the pane now, where that can be told. */
  async program(pane: string): Promise<string | undefined> {
    const [state, running] = await Promise.all([this.runtime.state(pane), this.runtime.running(pane)]);
    return programOf(state && agentOf(state.agent), running.processes[0]?.pid);
  }

  /** What the pane's program runs now, as far as anything says it. */
  async runs(pane: string): Promise<Runs> {
    const { terminal, agent, chat } = await this.find(pane);
    return ran(agent, terminal, chat ? (await chat.records.read(chat.record))!.runs : undefined).runs ?? {};
  }

  /** Whether its program has another conversation open than this one, that it was just found in, or for a moment none; `undefined` for one of which nothing was proven then, and is now: asked right before something is typed, as that takes a fraction of a look. False where a program does not tell. */
  async hasLeft(pane: string, conversation: string | undefined): Promise<boolean> {
    const state = this.runtime.elsewhere ? null : await this.runtime.state(pane), records = state ? agentOf(state.agent)?.records : undefined;
    if (!records?.holds) return false;
    const held = await records.own?.(await this.runtime.running(pane), [], true);
    // the page that shows the terminal again asks for no conversation
    const last = this.#known.get(pane);
    return held === undefined ? last?.proven !== undefined && (conversation !== undefined || last.record !== undefined) : nameOf(typeof held === "string" ? held : "begun" in held ? held.begun : held.as) !== conversation;
  }

  /** The model that its record says it runs, and which conversation that is; null where it is not certain that this is its own. */
  async recorded(pane: string): Promise<{ conversation: string; model: string | undefined } | null> {
    const { chat } = await this.find(pane, "", true);
    return chat?.sure ? { conversation: chat.conversation, model: (await chat.records.read(chat.record))?.runs?.model?.id } : null;
  }

  /** The record of the conversation there, and what it is called in that, or else what a person said first in it; `title` is null where nothing says so, and all of it where no record is found. */
  async called(pane: string): Promise<{ record: string; title: string | null } | null> {
    const { chat, folder } = await this.find(pane), title = chat && (await chat.records.about(chat.record))?.title;
    const words = title ? besideFiles(title, folder) : "";
    return chat && { record: chat.record, title: words && !/^[/!]/.test(words) ? words : null };
  }

  /** For a program that reports the same status across turns. Follow only a record known to be this pane's.
   * When the process names it directly we need neither terminal history nor a page of chat at each reading. */
  async activity(pane: string, agent: Agent) {
    const records = agent.records!;
    const running = !this.runtime.elsewhere && records.holds && records.own ? await this.runtime.running(pane).catch(() => null) : null;
    const held = running ? await records.own!(running, []) : undefined;
    const found = held === undefined ? await this.find(pane) : null;
    const proven = found?.agent?.id === agent.id && found.chat?.sure ? found.chat : undefined;
    const record = typeof held === "string" ? held : held && "path" in held ? held.path : proven?.record;
    const conversation = typeof held === "object" ? nameOf("as" in held ? held.as : held.begun) : proven?.conversation ?? (record ? nameOf(record) : undefined);
    const work = record ? await records.work?.(record).catch(() => undefined) : undefined;
    const state = work?.activity;
    if (!state || !record) return { conversation, terminal: found?.terminal };
    const start = await this.#startOf(pane, found?.processes ?? running!.processes);
    // On resume its last step and running jobs can belong to the previous process.
    if (state.at !== null && state.at < start) return { conversation, terminal: found?.terminal };
    const count = state.count ?? work.tasks(start).filter((task) => task.state === "runs").length;
    return { state, count, conversation, terminal: found?.terminal, words: () => records.read(record) };
  }

  /** The end of its record, with `work` what goes on there too; no entries where no record agrees with its terminal, which leaves that open. */
  async last(pane: string, work: boolean): Promise<{ entries: readonly Entry[] } & GoesOn> {
    const { processes, chat } = await this.find(pane);
    if (!chat) return { entries: [], background: "unknown" };
    const { records, record } = chat, mark = `${record} ${await records.mark(record)}`, kept = this.#ends.get(pane);
    const { entries } = kept?.mark === mark ? kept : (await records.read(record))!;
    this.#ends.set(pane, { mark, entries });
    const told = work ? await records.work?.(record) : undefined;
    return { entries, ...told?.goesOn(told.goesOn().background === true ? await this.#startOf(pane, processes) : 0) };
  }

  /**
   * What ends with it when its pane is closed: whether something goes on there, however long and whichever turn began it, or it
   * is to go on by itself; and its record, where that is certain. `unsaid`: nobody has said anything there yet.
   */
  async closes(pane: string): Promise<{ goesOn: boolean | "unknown"; record: string | undefined; unsaid: boolean }> {
    const { terminal, agent, processes, unsaid, chat } = await this.find(pane), end = endOf(terminal), told = chat && await chat.records.work?.(chat.record, true), since = chat ? await this.#startOf(pane, processes) : 0;
    const { background } = told?.goesOn(since) ?? {}, runs = told?.tasks(since).some(({ state }) => state === "runs");
    const goesOn = runs || background === true || told?.rings(since) || this.later.has(pane) || agent?.staysPut?.(end) || agent?.leaves?.(end) || agent?.background?.shown?.(terminal);
    // of an agent whose record says nothing of such work nobody can say that there is none
    const unknown = background === "unknown" || (chat && !chat.records.work) || chat?.records.leaves && await chat.records.leaves(chat.record, since);
    return { goesOn: goesOn ? true : unknown ? "unknown" : false, record: chat?.sure ? chat.record : undefined, unsaid: unsaid === true };
  }

  /**
   * The limit that its record ends with, and `itself`: whether its program goes on by itself once that is over. null where
   * something came after it, or somebody has said something since the entry `since`.
   */
  async limit(pane: string, since?: string): Promise<{ conversation: string; entry: string; opens: number | null; itself: boolean } | null> {
    const { terminal, agent, chat } = await this.find(pane), limit = chat && await limitOf(chat, since);
    return limit && { conversation: chat.conversation, ...limit, itself: Boolean(agent?.staysPut?.(endOf(terminal))) };
  }

  /** The tools its agent has called that have not answered yet, and whether anything waits for it; null where it is not certain which record is its own. */
  async calls(pane: string): Promise<{ calls: string[]; waits: boolean } | null> {
    const { chat } = await this.find(pane), work = chat?.sure && await chat.records.work?.(chat.record);
    return work ? { calls: [...work.calls.values()], waits: work.queue().length > 0 } : null;
  }

  /** What waits for the agent, and whether it can read that at once. */
  async #queueOf(pane: string, end: string, agent: Agent | undefined, processes: Running["processes"], { records, record, sure }: NonNullable<Found["chat"]>): Promise<Pick<Chat, "queue" | "now">> {
    const told = agent?.readsNow && await records.work?.(record), queue = told?.queue().length ? told.queue(await this.#startOf(pane, processes)).filter((text) => !typedByCore(text)) : [];
    return queue.length === 0 ? {} : { queue, ...sure && agent!.readsNow!(end, [...told!.calls.values()]) && { now: true as const } };
  }

  /** What its agent has beside its answer, by its record; with `pages` also those it put on the web, and with `steps` what its helpers do now. What ended a day ago nobody asks for. */
  async work(pane: string, { pages: wanted = false, steps = false } = {}): Promise<Work> {
    const { processes, chat } = await this.find(pane), told = await chat?.records.work?.(chat.record, true), now = Date.now();
    if (!chat || !told) return { tasks: [], plan: [] };
    const tasks = (await this.#tasksOf(pane, processes, chat)).filter(({ state, ended }) => state === "runs" || (ended ?? now) > now - RECENT_MS);
    const pages = wanted ? await chat.records.pages?.(chat.record) ?? [] : [];
    return { ...pages.length > 0 && { pages }, plan: told.plan, tasks: await Promise.all(tasks.map(async (task): Promise<Task> => {
      const { records } = chat, record = await records.helper?.(chat.record, task.id);
      if (!record) return task;
      const step = steps && task.state === "runs" ? await this.#stepOf(records, record).catch(() => undefined) : undefined;
      return { ...task, talks: true, ...step !== undefined && { step } };
    })) };
  }

  async #tasksOf(pane: string, processes: Running["processes"], { records, record }: Shown): Promise<Task[]> {
    const told = await records.work?.(record, true);
    return told?.tasks(told.tasks().some(({ state }) => state === "runs") ? await this.#startOf(pane, processes) : 0) ?? [];
  }

  /** The tool that was called last in a record, read again only once that has changed. */
  async #stepOf(records: Records, record: string): Promise<string | undefined> {
    const mark = await records.mark(record), kept = this.#steps.get(record);
    if (kept?.mark === mark) return kept.step;
    const tool = (await records.read(record))?.entries.findLast((entry) => entry.type === "tool"), step = tool && (tool.summary || tool.name);
    if (this.#steps.size > 200) this.#steps.clear();
    this.#steps.set(record, { mark, step });
    return step;
  }

  /** When the first of the pane's programs began, asked once for each: what goes on in the background ends with it. 0 where nobody tells. */
  async #startOf(pane: string, processes: Running["processes"]): Promise<number> {
    const pids = processes.map(({ pid }) => pid).join(), known = this.#starts.get(pane), at = known?.pids === pids ? known.at : pids ? await startOf(pids) : 0;
    this.#starts.set(pane, { pids, at });
    return at;
  }

  /** The conversation of the pane, or of a helper of its agent, as long as it is the one that is shown; null once it is another. */
  async #shown(pane: string, conversation: string, helper: string | undefined): Promise<Shown | null> {
    const { chat } = await this.find(pane), record = helper === undefined ? chat?.record : await chat?.records.helper?.(chat.record, helper);
    return chat && record && this.#nameOf(record) === conversation ? { records: chat.records, record } : null;
  }

  /** All of one entry; null where the pane is in another conversation by now. */
  async detail(pane: string, conversation: string, entry: string, helper?: string): Promise<Detail | null> {
    const shown = await this.#shown(pane, conversation, helper);
    return shown && await shown.records.detail(shown.record, entry);
  }

  /** One picture of an entry; null where there is none, or the pane is in another conversation by now. */
  async picture(pane: string, conversation: string, entry: string, n: number, helper?: string): Promise<Picture | null> {
    const shown = await this.#shown(pane, conversation, helper);
    return await shown?.records.picture?.(shown.record, entry, n) ?? null;
  }

  /** What of its conversation holds these words; null where the pane is in another one by now, or in none that is written down. */
  async search(pane: string, words: string, conversation: string | undefined, before: string | undefined): Promise<Finds | null> {
    const { chat, begun } = await this.find(pane);
    if (begun !== undefined && begun === conversation) return { conversation, before: null, ends: [], finds: [] };
    return chat && (conversation ?? chat.conversation) === chat.conversation ? { conversation: chat.conversation, ...await search(chat.records, chat.record, words, before) } : null;
  }

  /** By pane, what changes with its chat, for those of `panes` whose chat was read last; what is known of others is dropped. */
  async marks(panes: readonly string[]): Promise<Map<string, string>> {
    for (const known of [this.#known, this.#still, this.#ends, this.#starts, this.#pages]) for (const pane of known.keys()) if (!panes.includes(pane)) known.delete(pane);
    const marks = await Promise.all(this.#watched.filter((pane) => panes.includes(pane)).map(async (pane) => {
      // a pane that ends just now has none
      const mark = await this.find(pane).then(async ({ terminal, agent, program, begun, chat }) => chat ? [chat.conversation, await chat.records.mark(chat.record), this.later.get(pane)?.at, agent?.staysPut?.(endOf(terminal)), agent?.readsNow?.(endOf(terminal), ["Bash"]), ...agent?.models ? [program, JSON.stringify(ran(agent, terminal))] : []].join(".") : [Bun.hash(terminal).toString(36), ...begun === undefined ? [] : [begun], ...agent?.models ? [program] : []].join(".")).catch(() => null);
      return mark === null ? [] : [[pane, mark] as const];
    }));
    return new Map(marks.flat());
  }

  /** The whole of what a dialog shows only a part of, or a `plan` as it stands now: from the record's call that has no answer yet and holds that part. null where two do. `changed`: since that call. */
  async whole(pane: string, part: string, plan = false): Promise<{ text: string; changed: boolean } | null> {
    const { chat } = await this.find(pane);
    if (!chat) return null;
    const found = new Map<string, boolean>();
    for (const entry of (await chat.records.read(chat.record))!.entries) {
      if (entry.type !== "tool" || entry.ok !== null) continue;
      const given = (await chat.records.detail(chat.record, entry.id))?.given ?? {}, said = plan ? given["plan"] : givenOf(given);
      if (typeof said !== "string") continue;
      const text = plan ? await planIn(given["planFilePath"]) ?? said : said;
      if (text && (holds(said, part) || holds(text, part))) found.set(text, text.trim() !== said.trim());
    }
    const [one] = found;
    return found.size === 1 ? { text: one![0], changed: one![1] } : null;
  }

  async #linesOf(records: Records, path: string): Promise<string[]> {
    try {
      const mark = await records.mark(path), kept = this.#lines.get(path);
      if (kept?.mark === mark) return kept.lines;
      const lines = (await records.read(path))?.shown.slice(-50) ?? [];
      if (this.#lines.size > 1_000) this.#lines.clear();
      this.#lines.set(path, { mark, lines });
      return lines;
    } catch { return []; /* one that cannot be read is nobody's */ }
  }
}

/** The limit that a record ends with; null where it does not, or somebody has said something since the entry `since`. */
async function limitOf({ records, record }: Shown, since?: string): Promise<{ entry: string; opens: number | null } | null> {
  const entries = (await records.read(record))?.entries ?? [], last = limitIn(entries), from = entries.findIndex(({ id }) => id === since);
  return !last || (since !== undefined && (from < 0 || entries.slice(from).some(isWord))) ? null : { entry: last.id, opens: last.limit.opens };
}

/** Where a terminal has its line for messages, and what stands around that. In one that is higher than its chat is long, rows without anything part the two. */
const endOf = (terminal: string): string => terminal.trimEnd().replace(/\n\s*\n/g, "\n\n").split("\n").slice(-END).join("\n");

/** What a conversation is called, by its record. Pi, and what is made from it, put a time before the id in its name, which nobody knows before the file is there: any time counts as the same. */
export const nameOf = (record: string): string => Bun.hash(record.replace(/(?<=[/\\])\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_(?=[^/\\]+\.jsonl$)/, "\0")).toString(36);

/** A page of a record, as somebody who has `conversation` asks for it. */
async function page(records: Records, record: string, name: string, { conversation, before, after }: From): Promise<Omit<Chat, "runs"> & { runs: Runs | undefined }> {
  const from = name !== conversation ? null : after !== undefined ? { after } : before !== undefined ? { before } : null;
  const more = from && await records.read(record, { ...from, files: true });
  const { entries, runs, ...ends } = more ?? (await records.read(record, { files: true }))!;
  return { from: "record", conversation: name, fresh: !more, entries, before: ends.before, after: more && from && "before" in from ? null : ends.after, runs };
}

/** When the first of these processes began, to a second; 0 where nobody tells. */
async function startOf(pids: string): Promise<number> {
  if (process.platform === "win32") return 0;
  const ages = (await Bun.$`ps -o etime= -p ${pids}`.quiet().nothrow().text()).split("\n").flatMap((line) => {
    const [, days = 0, hours = 0, minutes, seconds] = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(line) ?? [];
    return seconds === undefined ? [] : [((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds) + 1];
  });
  return ages.length > 0 ? Date.now() - Math.max(...ages) * 1_000 : 0;
}

/** A plan's file, which somebody may have changed since: what stands there a yes goes to, also where the dialog still draws the plan of before. */
async function planIn(path: unknown): Promise<string | null> {
  const file = typeof path === "string" && path.endsWith(".md") ? await stat(path).catch(() => null) : null;
  return file?.isFile() && file.size < 1_000_000 ? readFile(path as string, "utf8") : null;
}

/** Everything a tool was given, its texts as they are and not as JSON has them. */
const givenOf = (input: Detail["given"]): string => Object.entries(input).map(([key, value]) =>
  typeof value !== "string" ? `${key}: ${JSON.stringify(value, null, 1)}` : value.includes("\n") ? `${key}:\n${value}` : `${key}: ${value}`).join("\n");

const programOf = (agent: Agent | null | undefined, pid: number | undefined): string | undefined => agent && pid !== undefined ? Bun.hash(`${agent.id} ${pid}`).toString(36) : undefined;

/** `whole`: `recorded` is all that the record says, and not only what is new in it. */
const ran = (agent: Agent | undefined, terminal: string, recorded: Runs = {}, whole = true): { runs?: Runs } => {
  // A model choice can reach the record before its effort is shown in the footer.
  const runs = whole || (recorded.model && recorded.effort === undefined) ? agent?.runs?.(terminal, recorded) ?? recorded : { ...recorded, ...agent?.runs?.(terminal, null) };
  return Object.keys(runs).length > 0 ? { runs } : {};
};

/** A terminal's text without the lines that only draw boxes. */
const words = (terminal: string): string => terminal.split("\n").filter((line) => !/^[\s─-╿]+$/.test(line) || !line.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
