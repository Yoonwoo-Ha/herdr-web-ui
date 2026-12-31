import type { Goal, Runs, Step, Task } from "../wire/v1.ts";
import { typedByCore } from "./core-notes.ts";
import type { Told } from "./jsonl.ts";
import { summaryOf } from "./summary.ts";
import type { Worker } from "./worker.ts";

/** What goes on after a turn, as the record of an agent tells it. */
export interface GoesOn {
  /** Something that its last turn started in the background goes on; "unknown" where none is seen that does, and the turn began before what was read. */
  background?: true | "unknown";
  /** When it goes on by itself, as its last turn set; 0 where that was taken back. */
  wakes?: number;
  /** Its last turn is over as its record says, and nothing was asked since. */
  over?: true;
}

/** So many steps of a plan are kept, and so many things that have ended; and of so many others it is known that they have. */
const STEPS = 100, ENDED = 10, ENDS = 1_000;

type Call = Extract<Told, { type: "call" }>;
type Kind = Pick<Call, "apart" | "until"> & Pick<Task, "kind" | "model">;

/** What somebody says that may be a command, or one for the shell, and no word to the model. */
const COMMAND = /^(?:\/|! )/;
/** With these an agent waits for a person. */
const ASKS = /^(?:ask(?:_?user)?(?:_?question)?|question(?:naire)?|clarify|request_(?:user_input|permissions)|exit_?plan_?mode)$/i;
/** What a tool starts, by the names the agents give theirs. */
const KINDS = [["helper", /^(?:agent|task|subagent|spawn_agent|invoke_subagent)$/i], ["monitor", /^monitor$/i], ["workflow", /^workflow$/i], ["command", /bash|shell|exec|command|terminal/i]] as const;
export const kindOf = (tool: string): Pick<Task, "kind"> => { const kind = KINDS.find(([, names]) => names.test(tool))?.[0]; return kind ? { kind } : {}; };

/** Follows what a record tells, one after the other, for what an agent has started, and for the plan it keeps. */
export class Work {
  /** By its name, with the turn that started it. The one that began or ended last stands last. */
  readonly #tasks = new Map<string, Task & Kind & { turn: number; lives?: number }>();
  /** By a call that has no answer yet, what it is about, and what it says of what it starts. */
  readonly #calls = new Map<string, { title: string } & Pick<Call, "at" | "name" | "stops"> & Kind>();
  /** What a person said that it has not read yet. */
  #queue: { text: string; began: number | null }[] = [];
  /** How many wait there in all. */
  #waiting = 0;
  /** The helpers it made, also those that ended long ago. */
  readonly made = new Set<string>();
  /** By its name, what each task is about, also of those that ended long ago. */
  readonly titles = new Map<string, string>();
  /** What it runs, as each kind of that was told last. */
  runs: Runs | undefined;
  /** Each time that something was told to have ended of which nothing here told before, and how: it may be known elsewhere. */
  readonly ends = new Map<string, { at: number; how: Exclude<Task["state"], "runs"> }[]>();
  /** Who else works for it, as they stood when it was last asked for. Each says itself when it goes on, so none stands in what this record tells. */
  workers: readonly Worker[] = [];
  /** Not all that they wrote could be read just now, so that nobody can say that none is at work. */
  unread = false;
  /** When all that it had started was stopped last. */
  #stopped = 0;
  /** Latest foreground report, and the person's last message even if it has scrolled out of the chat page. */
  activity?: Extract<Told, { type: "activity" }> & { prompt: number | null };
  #prompt: number | null = null;
  #promptText = "";
  #lifecycle = false;
  #replyFailed = false;
  #plan = new Map<string, Step>();
  #turn = 0;
  /** When the person's word came that began it. */
  #asked = 0;
  #wakes: number | undefined;
  /** The same, whatever was said since: a message takes no wake-up back. */
  #rings = 0;
  /** By its name, when each was made that wakes it on its own days and hours. */
  readonly #schedules = new Map<string, number | null>();
  /** It has stopped for a word of others, since then. */
  #waits: Pick<Task, "began"> | null = null;
  /** The turn is over, and the next message begins one. */
  #over: boolean;
  /** It has said its last word. */
  #rests = false;
  goal: Goal | undefined;
  /** For how long it was at the turns that are over, and from when to when at the last one. */
  #worked = 0;
  #at: { from: number; to: number; asks?: boolean; /** Only a command stands there yet, and nothing was done for it. */ idle?: boolean } | null = null;
  /** The calls that ask a person, and have no answer yet: others called beside one are told after it. */
  readonly #questions = new Set<string>();
  /** All that was ever said is told. */
  readonly whole: boolean;

  /** `begins`: what is told goes back to where a turn began, or the record did. `steers`: a message before its turn is over got in on the way, which nothing else says. */
  constructor(private begins: boolean, private readonly steers: boolean) { this.#over = begins; this.whole = begins; }

  take(item: Told): void {
    this.#clock(item);
    if (item.type === "user" && !item.during) { this.#prompt = item.at; this.#promptText = item.text; this.#replyFailed = false; }
    if (item.type === "activity") {
      if (item.source === "checkpoint") { if (this.#promptText !== "/compact") return; this.#promptText = ""; }
      // A reply can precede an automatic retry by minutes. Once the program reports its own
      // lifecycle, only that report can end the run, with the outcome of the last attempt.
      if (item.source === "lifecycle" || item.source === "waiting") this.#lifecycle = true;
      if (item.source === "reply") {
        this.#replyFailed = item.failed === true;
        if (this.#lifecycle && !item.working) return;
      }
      if (item.wake) { this.#replyFailed = false; this.#promptText = ""; }
      const previous = this.activity;
      // A lifecycle snapshot supplies a fresh count. Individual tool and model steps do not.
      const count = item.count ?? previous?.count;
      const wake = item.wake || (previous?.wake && previous.prompt === this.#prompt);
      // Waiting for the person after an error is terminal even if the run flag lingers.
      const working = item.working && !(item.source === "waiting" && this.#replyFailed);
      const failed = !working && (item.failed || this.#replyFailed);
      this.activity = { ...item, working, prompt: this.#prompt, ...count !== undefined && { count }, ...wake && { wake }, ...failed && { failed } };
      return;
    }
    if (item.type === "over") this.#rests = true; else if (item.type === "asked" || (item.type === "call" && !item.late) || item.type === "text" || item.type === "thinking" || beginsTurn(item)) this.#rests = false;
    if (item.type === "call" || item.type === "over" || item.type === "user" || (item.type === "ended" && item.background === null)) this.#waits = null;
    if (item.type === "ended" && item.background === null) this.#stopped = item.at ?? 0;
    if (item.type === "call") {
      this.#over = false;
      this.#calls.set(item.call, { title: summaryOf(item), at: item.at, name: item.name, apart: item.apart, until: item.until, stops: item.stops });
    } else if (item.type === "over") this.#over = true;
    else if (item.type === "answer") this.#answered(item);
    else if (item.type === "began") { if (!item.by || this.#calls.get(item.by.call)?.name === item.by.name) for (const { id, title, ...kind } of item.tasks) this.#began(id, title, item.at, kind); }
    else if (item.type === "tasks") this.#stand(item.tasks);
    else if (item.type === "ended") for (const id of item.background === null ? [...this.#tasks.keys()] : [item.background]) this.#ended(id, item);
    else if (item.type === "goal") this.goal = typeof item.goal !== "string" ? item.goal ?? undefined : this.goal && { ...this.goal, state: item.goal };
    else if (item.type === "runs") this.runs = { ...this.runs, ...item.runs };
    else if (item.type === "wakes") { this.#wakes = item.at; this.#rings = item.at ?? 0; }
    else if (item.type === "schedule") { if (item.off) this.#schedules.delete(item.id); else this.#schedules.set(item.id, item.at); }
    else if (item.type === "queued") {
      this.#waiting = Math.max(0, this.#waiting + (item.out ? -1 : 1));
      if (item.text !== null) if (item.out) this.#read(item.text); else this.#queue.push({ text: item.text, began: item.at });
      if (this.#waiting === 0) this.#queue = [];
    }
    else if (item.type === "plan") {
      const before = [...this.#plan.values()];
      this.#plan = new Map(item.steps.slice(0, STEPS).map((step, at) => [`${at}`, stepped(before.find(({ title }) => title === step.title) ?? NEW, step, item.at)]));
    } else if (item.type === "step") this.#step(item);
    else if (beginsTurn(item) && (!this.steers || this.#over)) {
      this.#over = false;
      if (isPersons(item)) {
        this.#turn += 1;
        this.#asked = this.#prompt ?? 0;
        this.#wakes = undefined;
        this.begins = true;
      }
      // a call that a message follows was given up
      this.#calls.clear();
      // what waited in a program that has ended is lost, or it would have come first
      if (item.type === "user" && !this.#read(item.text)) { this.#queue = []; this.#waiting = 0; }
    // a command that waited for the end of a turn begins none
    } else if (item.type === "user" && COMMAND.test(item.text)) this.#read(item.text);
  }

  /** A turn lasts from what began it to the last that was said or done in it: nobody works between two of them, nor while a person is asked. */
  #clock(item: Told): void {
    const begins = beginsTurn(item) && (!this.steers || this.#over);
    const rests = (): void => { this.#worked = this.worked; this.#at = null; }, asks = item.type === "call" && ASKS.test(item.name);
    if (item.type === "over" && item.at && this.#at && !this.#at.asks) this.#at.to = Math.max(this.#at.to, item.at);
    if (begins || item.type === "over") { rests(); this.#questions.clear(); }
    if (asks) this.#questions.add(item.call);
    if (item.type === "answer" && this.#questions.delete(item.call) && item.at && this.#at) { rests(); this.#at = { from: item.at, to: item.at, asks: this.#questions.size > 0 }; }
    // what a person says on the way is no work, and neither is a command such as `/effort` that comes while nobody works: only what the agent does next is
    if ((item.type !== "user" && item.type !== "text" && item.type !== "thinking" && item.type !== "call") || (item.type === "user" && item.during) || item.at === null) return;
    // no line tells the end of a command such as `/compact`: nothing was done for it by when the next word of a person comes
    if ((this.#at?.asks && item.at > this.#at.to) || (item.type === "user" && this.#at?.idle)) rests();
    const idle = item.type === "user" && !this.#at && COMMAND.test(item.text);
    this.#at = { from: this.#at?.from ?? item.at, to: Math.max(this.#at?.to ?? 0, item.at), asks: asks || (item.type === "text" && item.asks === true) || (this.#at?.asks === true && this.#at.to === item.at), idle };
  }
  get worked(): number { return this.#worked + (this.#at ? this.#at.to - this.#at.from : 0); }

  /** Whether that was in its queue, where one for the shell stands without its `!`. */
  #read(text: string): boolean {
    const at = this.#queue.findIndex((one) => one.text === text || `! ${one.text}` === text);
    if (at >= 0) this.#queue.splice(at, 1);
    return at >= 0;
  }

  #answered({ call, at: answered, ok, background, makes, waits }: Extract<Told, { type: "answer" }>): void {
    const { title, at = null, name = "", stops = [], ...kind } = this.#calls.get(call) ?? {};
    this.#calls.delete(call);
    if (ok) for (const id of stops) this.#ended(id, { type: "ended", background: id, at: answered ?? at, how: "cancelled" });
    if (waits) this.#waits = { began: at };
    if (background && makes) this.made.add(background);
    if (background) this.#began(background, title ?? background, at, { ...kind, ...kindOf(name) });
  }

  /** One that goes on by a message is not called by that, and has run since it began, or anew where it had ended. */
  #began(id: string, title: string, at: number | null, kind: Kind = {}): void {
    const known = this.#tasks.get(id), about = this.titles.get(id) ?? title.slice(0, 300);
    this.titles.set(id, about);
    // the one that began last stands last
    if (known?.state !== "runs") this.#tasks.delete(id);
    this.#tasks.set(id, { ...known?.kind && { kind: known.kind }, ...known?.model && { model: known.model }, id, title: about, state: "runs", began: known?.state === "runs" ? known.began : at, ended: null, turn: this.#turn, ...kind });
  }

  /** By a list of all of them. One that began before the person's last word is of an earlier turn, also where that turn was not read. */
  #stand(tasks: Extract<Told, { type: "tasks" }>["tasks"]): void {
    for (const [id, { state }] of this.#tasks) if (state === "runs" && !tasks.some((task) => task.id === id)) this.#tasks.delete(id);
    for (const { id, title, state, began, ended, ...kind } of tasks) {
      const known = this.#tasks.get(id)?.state;
      if (!known || (known !== "runs" && state === "runs")) this.#began(id, title, began, kind);
      if (!known && began !== null && began < this.#asked) this.#tasks.get(id)!.turn = this.#turn - 1;
      if (state !== "runs") this.#ended(id, { type: "ended", background: id, at: ended, how: state });
    }
  }

  #ended(id: string, { how = "done", at = null, rang }: Extract<Told, { type: "ended" }>): void {
    const task = this.#tasks.get(id);
    if (!task) {
      this.ends.set(id, [...(this.ends.get(id) ?? []).slice(1 - ENDED), { at: at ?? 0, how }]);
      if (this.ends.size > ENDS) this.ends.delete(this.ends.keys().next().value!);
    }
    if (task?.state !== "runs" || (rang && task.apart)) return;
    this.#tasks.delete(id);
    this.#tasks.set(id, { ...task, state: how, ended: at });
    const over = [...this.#tasks.values()].filter(({ state }) => state !== "runs");
    // as `tasks` shows them, for an end may be told long after another one
    if (over.length > ENDED) this.#tasks.delete(over.reduce((first, other) => (other.ended ?? 0) < (first.ended ?? 0) ? other : first).id);
  }

  /** It was at work then, as somebody else tells: also where the program it began in is another one by now. */
  lives(id: string, at: number): void {
    const task = this.#tasks.get(id);
    if (task) task.lives = at;
  }

  /** One step of a plan that is told step by step. After the last one is done a new one begins another plan. */
  #step({ step: id, at, title, state }: Extract<Told, { type: "step" }>): void {
    const known = this.#plan.get(id);
    if (state === null) return void this.#plan.delete(id);
    if (!known && title === undefined) return;
    if (!known && [...this.#plan.values()].every(({ state }) => state === "done")) this.#plan.clear();
    if (known || this.#plan.size < STEPS) this.#plan.set(id, stepped(known ?? NEW, { title: title ?? known!.title, state: state ?? known?.state ?? "open" }, at));
  }

  /** Whether it is at work, and not one that ended with the program or was stopped with all others. */
  #works({ state, at }: Worker, since: number): boolean { return state === "runs" && at >= since && at > this.#stopped; }

  /** `since`: when the program that runs now began. What the one before it had started ended with that, which no record tells. */
  goesOn(since = 0): GoesOn {
    const background = (this.#waits !== null && !isLost(this.#waits, since)) || this.workers.some((worker) => this.#works(worker, since)) || [...this.#tasks.values()].some((task) => task.turn === this.#turn && !task.apart && runs(task) && !isLost(task, since)) || (this.begins && !this.unread ? undefined : "unknown");
    return { ...background && { background }, ...this.#rests && { over: true as const }, ...this.#wakes !== undefined && { wakes: this.#wakes } };
  }

  /** What runs, the newest first, and then what ended last. */
  tasks(since = 0): Task[] {
    const all = [...this.#tasks.values()].reverse();
    const workers = this.workers.map(({ at, ...worker }): Task => ({ ...worker, kind: "helper", ...worker.state === "runs" && !this.#works({ at, ...worker }, since) && { state: "lost", ended: Math.max(at, since, this.#stopped) } }));
    const ended = all.flatMap((task) => task.state !== "runs" ? [task] : isLost(task, since) ? [{ ...task, state: "lost" as const, ended: since }] : []);
    return [...workers.filter(({ state }) => state === "runs"), ...all.filter((task) => runs(task) && !isLost(task, since)), ...[...workers.filter(({ state }) => state !== "runs"), ...ended].sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0)).slice(0, ENDED)]
      .map(({ turn: _turn, lives: _lives, apart: _apart, until: _until, ...task }: Task & Kind & { turn?: number; lives?: number }) => task);
  }
  /** By its name in the record, each tool that was called and has not answered. */
  get calls(): ReadonlyMap<string, string> { return new Map([...this.#calls].map(([call, { name }]) => [call, name])); }
  /** What a person said that waits for it, the oldest first. `since`: what waited in the program before this one is gone. */
  queue(since = 0): string[] { return this.#queue.filter((one) => !isLost(one, since)).map(({ text }) => text); }
  /** Whether it is to go on by itself, whichever turn set that. A schedule ends with the program that has it. */
  rings(since = 0): boolean { return this.#rings > Date.now() || [...this.#schedules.values()].some((began) => !isLost({ began }, since)); }
  get plan(): Step[] { return [...this.#plan.values()]; }
}

const runs = ({ state, until = Infinity }: Pick<Task, "state"> & Kind): boolean => state === "runs" && until > Date.now();
const isLost = ({ began, lives = began }: Pick<Task, "began"> & { lives?: number | null }, since: number): boolean => lives !== null && lives < since;

const NEW: Step = { title: "", state: "open", began: null, ended: null };
const stepped = ({ began, ended, state: was }: Step, { title, state }: Pick<Step, "title" | "state">, at: number | null): Step =>
  ({ title: title.slice(0, 300), state, began: state === "open" ? null : began ?? at, ended: state !== "done" ? null : was === "done" ? ended : at });

/** A message that the turn got on its way begins none. */
export const beginsTurn = (item: Told): boolean => item.type === "user" && !item.during;
/** What herdr-core types into it, as the report of another terminal, begins one that goes on with the one before: what that has started still counts. */
const isPersons = (item: Told): boolean => item.type !== "user" || !typedByCore(item.text);
/** Whether somebody begins a turn among these for sure. */
export function begunIn(told: readonly Told[], steers: boolean): boolean {
  let over = !steers;
  return told.some((item) => { if (item.type === "over") over = true; return over && beginsTurn(item) && isPersons(item); });
}
