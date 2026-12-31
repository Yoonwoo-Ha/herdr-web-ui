import { agentOf } from "../agents/index.ts";
import { inSteps } from "../wire/context.ts";
import { panesIn } from "../wire/shape.ts";
import { type Ended, type Entity, type Event, keyOf, OWN_CHROME, type Pane, type Pc, type Question, type Status, type Tab } from "../wire/v1.ts";
import { Late, Refusal } from "./ask.ts";
import { Called } from "./called.ts";
import { Chats } from "./chats.ts";
import { Names } from "./names.ts";
import type { Limits } from "./limits.ts";
import { Locks } from "./locks.ts";
import { Pulls } from "./pulls.ts";
import { Questions } from "./questions.ts";
import { Rests } from "./rests.ts";
import { Repos } from "./repos.ts";
import { ReposThere } from "./repos-there.ts";
import type { Runtime } from "./runtime.ts";
import { TreeCalled } from "./tree-called.ts";

const EXPECTED_MS = 10_000;
/** So long after a question was seen last, that it is gone says that it was answered just now. */
const ANSWERED_MS = 3_000;
/** So long it is told that a pane ended by itself: also to whoever was away for a moment. */
const ENDED_MS = 60_000;
/** So long after a pane is gone it may be heard that it ended by itself. */
const LEFT_MS = 10_000;

/** At work in a turn of its own, and not only on what it started in the background. */
const inTurn = ({ status, background }: Pane): boolean => status === "working" && !background;
/** An agent that handed a page over waits for a person as one that asks on its screen does, and longer than its turn may last. So does one for which the host asks: `since` then. */
const waiting = (entity: Entity, since = entity.kind === "pane" ? entity.handed?.at : undefined): Entity => entity.kind !== "pane" || since === undefined || entity.status === "blocked" ? entity : { ...entity, status: "blocked", since, background: undefined, failed: undefined };
const isOwn = (entity: Entity): entity is Question => entity.kind === "question" && entity.tool === OWN_CHROME;

/**
 * What this PC shows, kept as entities and told as changes. The runtime is asked again and again while somebody listens,
 * and never otherwise: that is one way for both runtimes, and no change can be missed.
 */
export class List {
  /** Each as it is, and as it is told. */
  #entities = new Map<string, { entity: Entity; told: Entity; json: string }>();
  #listeners = new Set<(event: Event) => void>();
  /** So many of those who are told have the accounts shown. */
  #wantLimits = 0;
  #pc: Pc;
  #isStale = false;
  #reading: Promise<void> | undefined;
  #watching = false;
  /** By pane, the agent that was at rest there and asked nothing at the last reading. */
  #resting: Map<string, string> | undefined;
  /** The panes whose agent works on what somebody has said to it since it handed its page over: it waits again once that is done. */
  #talks: ReadonlySet<string> = new Set();
  /** By pane, the questions of the last reading. */
  #asking = new Map<string, Question>();
  /** When those were read. */
  #askedAt = 0;
  /** By pane and mark, what those are that the runtime calls blocked and that ask nothing. */
  #instead = new Map<string, Status>();
  readonly #repos: Repos;
  /** The workspaces that are told with the repository they worked in before. */
  #unplaced: ReadonlySet<string> = new Set();
  #pulls: Pulls;
  #names = new Names();
  readonly #called: Called;
  #trees = new TreeCalled();
  /** By pane, until when it is looked at because something was typed into it. */
  #expected = new Map<string, number>();
  /** The panes that ended by themselves, and those that are gone, for which that may be heard only now. */
  #ended: readonly { told: Ended; term: string | undefined }[] = [];
  #left = new Map<string, { pane: Pane; at: number }>();

  constructor(private readonly runtime: Runtime, name: string, private readonly everyMs = 1_000, private readonly chats = new Chats(runtime), private readonly questions = new Questions(runtime, chats), private readonly rests = new Rests(runtime, chats), private readonly limits: Limits | null = null, private readonly known: (pane: string) => Pick<Pane, "quiet" | "finish" | "parent" | "context" | "plan" | "page" | "handed"> & { /** What the host asks a person for it. */ asks?: Question | undefined } = () => ({}), private readonly told: () => Pick<Pc, "run" | "server" | "others" | "usage" | "stopped" | "settings" | "only_marks" | "browses" | "pages" | "glances" | "chromes"> = () => ({}), private readonly asksPulls: () => boolean = () => true, readonly locks: Locks = new Locks(null), private readonly callsTrees: () => boolean = () => true) {
    this.#repos = new Repos(runtime.exec && new ReposThere(runtime.exec));
    this.#pulls = new Pulls(chats);
    this.#called = new Called(chats);
    this.#pc = { kind: "pc", name, runtime: runtime.kind, version: null, problem: null, workspaces: [], looks: true, puts: true, locks: true };
  }

  /** Somebody who is told now has the accounts shown. */
  get wantsLimits(): boolean { return this.#wantLimits > 0; }

  /** Tells `listener` everything, then each change, until the function it answers is called. */
  async listen(listener: (event: Event) => void, wantsLimits = false): Promise<() => void> {
    if (wantsLimits) this.#wantLimits += 1;
    await this.refresh();
    listener(this.all());
    this.#listeners.add(listener);
    void this.#watch();
    return () => { if (this.#listeners.delete(listener) && wantsLimits) this.#wantLimits -= 1; };
  }

  /** As it was at the last reading. */
  pane(id: string): Pane | undefined {
    return this.#entities.get(`pane:${id}`)?.entity as Pane | undefined;
  }

  /** The panes of a tab, as they were at the last reading. */
  panesOf(tab: string): Pane[] {
    const entity = this.#entities.get(`tab:${tab}`)?.entity as Tab | undefined;
    return entity ? panesIn(entity.shape).flatMap((id) => this.pane(id) ?? []) : [];
  }

  /** Whether the runtime has not answered the last time, also where that is not told yet. */
  get isStale(): boolean { return this.#isStale; }
  /** Whether that workspace is told with the repository that it worked in at the last reading, and not with one from before. */
  isPlaced(workspace: string): boolean { return !this.#unplaced.has(workspace); }

  all(): Event & { type: "all" } {
    // what the host says does not wait for the runtime to be read
    return { type: "all", entities: [...this.#entities.values()].map(({ told }) => told.kind === "pc" ? { ...told, ...this.told() } : told) };
  }

  /** The same while somebody waits for the first reading, which may only take its time: what was known, and at least the other PCs. */
  late(): Event {
    const { problem } = this.#pc;
    return { type: "all", entities: [{ ...this.#pc, ...problem === null ? { problem: "no answer yet", reads: true } : {}, ...this.told() }, ...[...this.#entities.values()].map(({ told }) => told).filter(({ kind }) => kind !== "pc")] };
  }

  /**
   * Something was typed into `pane` that may open a dialog, which the runtime need not call blocked: `/model` say. It is
   * looked for as long as the agent works, which may do it only after its turn, and a little longer.
   */
  expect(pane: string): void {
    this.#expected.set(pane, Date.now() + EXPECTED_MS);
  }

  /** The program in the pane that the host calls `own` ended by itself. The runtime's list says only that it is gone, before this or after. */
  ended(own: string): void {
    const isIt = (pane: Pane): boolean => (pane.own ?? pane.id) === own, here = [...this.#entities.values()].flatMap(({ entity }) => entity.kind === "pane" ? [entity] : []);
    const pane = here.find(isIt) ?? [...this.#left.values()].findLast(({ pane }) => isIt(pane))?.pane;
    if (!pane) return;
    const { id, title, agent, quiet, finish, term } = pane;
    // the host may say so twice of one, as its list and herdr's own word of it cross; a later one with that id has another terminal
    if (this.#ended.some((one) => one.told.id === id && one.term === term)) return;
    this.#ended = [...this.#ended, { told: { id, own: pane.own, at: Date.now(), title, agent, quiet, finish }, term }];
    if (this.#listeners.size > 0) void this.news();
  }
  #endings(): Ended[] | undefined {
    this.#ended = this.#ended.filter(({ told }) => Date.now() - told.at < ENDED_MS);
    return this.#ended.length > 0 ? this.#ended.map(({ told }) => told) : undefined;
  }

  /** Somebody looked at the work of `pane` that ended at `since`; false where that is not its last work, which nobody may have seen. */
  async seen(pane: string, since: number | null): Promise<boolean> {
    await this.rests.seen(pane, since);
    void this.refresh();
    const last = this.#entities.get(`pane:${pane}`)?.entity as Pane | undefined;
    return (last?.since ?? null) === since;
  }

  /** Asks the runtime now and tells what changed; who asks while it is being asked shares that answer. */
  refresh(): Promise<void> {
    return this.#reading ??= this.#read().finally(() => { this.#reading = undefined; });
  }

  /** The same for who knows of something new: what is being read since before may not have it. */
  async news(): Promise<void> {
    await this.#reading;
    await this.refresh();
  }

  /** Reads the accounts' limits again for somebody who wants to know now. */
  async readLimits(): Promise<void> {
    await this.limits?.again();
    await this.refresh();
  }

  async #watch(): Promise<void> {
    if (this.#watching) return;
    this.#watching = true;
    // each may wait in a dialog from before. The next reading looks once, as the first is not to wait for them all; where that failed all are new to it
    for (const id of (this.#resting ??= new Map()).keys()) if (!this.#expected.has(id)) this.#expected.set(id, 0);
    while (this.#listeners.size > 0) {
      await Bun.sleep(this.everyMs);
      if (this.#listeners.size > 0) await this.refresh();
    }
    this.#watching = false;
  }

  /** What the host knows of a pane, its context in steps: the tokens themselves are others with each word an agent says. */
  #hears(pane: string): ReturnType<List["known"]> {
    const { context, ...known } = this.known(pane);
    return { ...known, context: context && inSteps(context) };
  }

  async #read(): Promise<void> {
    try {
      const { version, workspaces, tabs, panes: found, marks, logout, lost, front } = await this.runtime.read();
      // The conversations that the last reading found: to look for them first would hold up the list, and a page that was just opened waits for it to name the agent
      const named = this.#names.of(found, tabs), bare = new Map<string, string>(), turns = new Map(marks);
      for (const { id, status, agent } of named) {
        const selection = this.chats.selection(id), terminal = this.#names.bare.get(id);
        // one whose record tells its turns follows its conversation itself: that its chat was opened is no change of what it does
        if (selection && !(agent && agentOf(agent.id)?.activity)) turns.set(id, `${marks.get(id) ?? status} ${selection}`);
        if (!this.runtime.elsewhere && terminal !== undefined) bare.set(id, `${terminal} ${selection}`);
      }
      const [stood, rested, chats] = await Promise.all([this.#repos.place(this.runtime.elsewhere ? workspaces.map((workspace) => ({ ...workspace, worktrees: undefined })) : workspaces, found), this.#ask(this.#called.of(named, bare, turns), marks).then((panes) => this.rests.of(panes, turns)), this.chats.marks(found.map(({ id }) => id))]), first = this.#pc.version === null, placed = this.callsTrees() ? this.#trees.of(stood, rested, tabs, new Set(found.flatMap(({ id, given }) => given ? [id] : []))) : stood;
      this.#isStale = false;
      this.#unplaced = this.#repos.unread;
      this.#pc = { ...this.#pc, version, problem: null, off: undefined, workspaces: workspaces.map(({ id }) => id), logout, lost, front, ended: this.#endings(), ...this.told() };
      this.locks.reads(found, (id) => [...tabs.filter(({ shape }) => panesIn(shape).includes(id)), ...workspaces.filter(({ panes }) => panes.includes(id))].map((one) => one.id));
      const here = new Set(found.map(({ id }) => id));
      const heard = new Map(rested.map(({ id }) => [id, this.#hears(id)]));
      this.#talks = await this.#talking(rested, heard);
      // herdr tells of a closed tab, not of its panes: the host may still name one that ended with it
      const known = (pane: Pane): Partial<Pane> => {
        const { id, parent } = pane, { parent: opened, asks: _, ...all } = heard.get(id)!;
        return { ...all, ...this.locks.has(pane) && { locked: true as const }, ...!parent && opened && here.has(opened) ? { parent: opened } : {} };
      };
      this.#take([this.#pc, ...this.runtime.elsewhere || !this.asksPulls() ? placed : this.#pulls.place(placed, new Map(found.flatMap(({ id, agent, terminal }) => agent ? [[id, `${marks.get(id)} ${terminal}`]] : [])), found), ...tabs, ...rested.map((pane) => ({ ...pane, ...chats.has(pane.id) ? { chat: chats.get(pane.id)! } : {}, ...known(pane) })), ...this.#asking.values(), ...this.#own(heard), ...this.limits?.now() ?? []], first);
    } catch (error) {
      // one that has answered before and is late once is busy, and not gone
      const isBusy = error instanceof Late && !this.#isStale && this.#pc.version !== null;
      this.#isStale = true;
      // what was known stays: a runtime that restarts must not empty anybody's list
      this.#pc = { ...this.#pc, problem: isBusy ? null : error instanceof Error ? error.message : String(error), off: this.#isOff(error) || undefined, ended: this.#endings(), ...this.told() };
      const now = (pane: Pane): Pane => { const { quiet, finish, context, plan, page, handed } = this.#hears(pane.id); return { ...pane, quiet, finish, context, plan, page, handed, locked: this.locks.has(pane) || undefined }; };
      const before = [...this.#entities.values()].map(({ entity }) => entity).filter((entity) => entity.kind !== "pc" && entity.kind !== "limit" && !isOwn(entity));
      this.#take([this.#pc, ...before.map((entity) => entity.kind === "pane" ? now(entity) : entity), ...this.#own(new Map(before.flatMap(({ kind, id }) => kind === "pane" ? [[id, this.#hears(id)]] : []))), ...this.limits?.now() ?? []]);
    }
  }
  /** Of the agents that handed a page over, those that somebody has written to since and that work on that now: a turn that ended after it leaves a later one to what woke the agent. Where that cannot be read just now, as before. */
  async #talking(panes: readonly Pane[], heard: ReadonlyMap<string, ReturnType<List["known"]>>): Promise<Set<string>> {
    const talks = await Promise.all(panes.map(async (pane) => {
      const { id } = pane, at = heard.get(id)?.handed?.at;
      if (at === undefined || !inTurn(pane)) return [];
      const { entries, wrote } = await this.chats.last(id, false).catch(() => ({ entries: [], wrote: undefined })), last = entries.findLastIndex(({ type }) => type === "user"), said = entries[last]?.at ?? wrote;
      const isOver = entries.slice(last + 1).some((entry) => entry.type === "text" && entry.ends);
      return (entries.length === 0 ? this.#talks.has(id) : !isOver && (said ?? 0) > at) ? [id] : [];
    }));
    return new Set(talks.flat());
  }
  /** What the host asks for an agent whose own screen asks nothing. */
  #own(heard: ReadonlyMap<string, ReturnType<List["known"]>>): Question[] { return [...heard].flatMap(([id, { asks }]) => asks && !this.#asking.has(id) ? [asks] : []); }

  /** One that is only started anew is there at the next reading. A machine of herdr-core is asked through the core of this PC, which is not its own. */
  #isOff = (error: unknown): boolean => error instanceof Refusal && error.kind === "not_running" && this.#pc.problem !== null && !this.runtime.elsewhere;

  /**
   * Looks for questions where one is told, where one was, and where the runtime cannot tell, as herdr of an agent's first
   * seconds. It also calls an agent at rest that waits in a dialog it does not know, as Claude from its second question in a
   * row on: so one that has just come to rest is looked at for a while. Answers `panes` as their screens tell them.
   */
  async #ask(panes: readonly Pane[], marks: ReadonlyMap<string, string>): Promise<Pane[]> {
    const resting = new Map(panes.flatMap(({ id, agent, status }) => agent && (status === "idle" || status === "done") ? [[id, agent.id] as const] : [])), were = this.#resting;
    for (const { id, status } of panes) if ((status === "working" && this.#expected.has(id)) || (were && resting.has(id) && were.get(id) !== resting.get(id))) this.expect(id);
    const failed = new Set<string>(), instead = new Map<string, Status>(), key = (id: string): string => `${id} ${marks.get(id)}`;
    // one that asks in the form of an extension may be called at work all the while
    const forms = new Set((await Promise.all(panes.map(async ({ id, agent, status }) => agent && status === "working" && !this.#asking.has(id) && await this.runtime.form?.(id, agent.id).catch(() => null) ? [id] : []))).flat());
    // one that was stopped while it asked may go on at any moment, and the runtime says nothing of that where it called it at rest
    const { stopped } = this.questions, looks = panes.filter(({ id, agent, status }) => agent && (status === "blocked" || status === "unknown" || forms.has(id) || this.#asking.has(id) || this.#expected.has(id) || stopped.has(id))).map(async ({ id, status }) => {
      const before = this.#asking.get(id);
      // of a pane that ends just now nothing can be read
      const look = await ((before ? !before.options.length : status !== "blocked") ? this.questions.look(id) : this.questions.settled(id, this.#instead.has(key(id)))).catch(() => void failed.add(id));
      // it waits for nobody meanwhile, and has not finished
      const now = look === undefined ? this.#instead.get(key(id)) : stopped.has(id) ? "unknown" : look && !look.question && (look.state.otherwise || look.state.status === "working") ? look.state.status : undefined;
      if (now && (status === "blocked" || (stopped.has(id) && (status === "idle" || status === "done")))) instead.set(key(id), now);
      // herdr says so for some seconds of a Claude that runs a command, whose own line goes on counting them
      if (status === "unknown" && (look === undefined ? now === "working" : look?.agent?.turn?.(look.screen)?.seconds != null)) instead.set(key(id), "working");
      return [id, look === undefined ? before : look?.question] as const;
    });
    const asking = await Promise.all(looks);
    // only now: while nobody listened nobody looked either. What could not be read is looked at again
    for (const [id, end] of this.#expected) if (end < Date.now() && !failed.has(id)) this.#expected.delete(id);
    const before = Date.now() - this.#askedAt < ANSWERED_MS ? this.#asking : new Map<string, Question>();
    this.#asking = new Map(asking.flatMap(([id, question]) => question ? [[id, question] as const] : []));
    this.#askedAt = Date.now();
    this.#instead = instead;
    for (const id of this.#asking.keys()) resting.delete(id);
    this.#resting = resting;
    return panes.map((pane) => {
      const { id, status } = pane, question = this.#asking.get(id);
      if (question) return { ...pane, status: "blocked", since: question.asked };
      // answered: until the next reading it works, for the runtime was read before the screen, and nobody is to hear that it has finished
      if (before.has(id) && !stopped.has(id) && (status === "idle" || status === "done")) return { ...pane, status: "working" };
      return { ...pane, status: instead.get(key(id)) ?? status };
    });
  }

  /** `first`: the runtime has answered for the first time, so whoever kept a list from before is told all that is there, and with it what is not. */
  #take(entities: readonly Entity[], first = false): void {
    const asked = new Map(entities.filter(isOwn).map(({ pane, asked }) => [pane, asked]));
    const now = new Map(entities.map((entity) => { const since = entity.kind === "pane" ? asked.get(entity.id) : undefined, told = since === undefined && entity.kind === "pane" && inTurn(entity) && this.#talks.has(entity.id) ? entity : waiting(entity, since); return [keyOf(entity), { entity, told, json: JSON.stringify(told) }]; }));
    const put = [...now].filter(([key, { json }]) => this.#entities.get(key)?.json !== json).map(([, { told }]) => told);
    const gone = [...this.#entities.keys()].filter((key) => !now.has(key)), at = Date.now();
    for (const [id, left] of this.#left) if (at - left.at > LEFT_MS) this.#left.delete(id);
    for (const key of gone) { const entity = this.#entities.get(key)!.entity; if (entity.kind === "pane") this.#left.set(entity.id, { pane: entity, at }); }
    this.#entities = now;
    if (first || put.length > 0 || gone.length > 0) for (const listener of this.#listeners) listener(first ? this.all() : { type: "change", put, gone });
  }
}
