import type { Goal, Runs, Step, Task } from "../wire/v1.ts";
import { typedByCore } from "./core-notes.ts";
import type { Json, Told } from "./jsonl.ts";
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
/** So long the list that a program keeps of what goes on may be behind: it has something still that is over, or has not yet what goes on. */
const BEHIND_MS = 60_000;

type Call = Extract<Told, { type: "call" }>;
type Kind = Pick<Call, "apart" | "until"> & Pick<Task, "kind" | "model">;
type Ends = Extract<Told, { type: "ended" }>;
/** `turn`: the one that started it. `lives`: when somebody said last that it goes on. `list`: that of the program's own which has it, and since when it goes on by that. `told`: how it ended, as something else said while it stood there. */
type Kept = Task & Kind & { turn: number; lives?: number; list?: { of: string; began: number | null }; told?: Pick<Task, "state" | "ended"> };

/** What somebody says that may be a command, or one for the shell, and no word to the model. */
const COMMAND = /^(?:\/|! )/;
/** With these an agent waits for a person. */
const ASKS = /^(?:ask(?:_?user)?(?:_?question)?|question(?:naire)?|clarify|request_(?:user_input|permissions)|exit_?plan_?mode)$/i;
/** What a tool starts, by the names the agents give theirs. */
const KINDS = [["helper", /^(?:agent|task|subagent|spawn_agent|invoke_subagent)$/i], ["monitor", /^monitor$/i], ["workflow", /^workflow$/i], ["command", /bash|shell|exec|command|terminal/i]] as const;
export const kindOf = (tool: string): Pick<Task, "kind"> => { const kind = KINDS.find(([, names]) => names.test(tool))?.[0]; return kind ? { kind } : {}; };
/** In a script of Codex's: a piece of text, a number or a word, with no sign in it that would have to be read otherwise than its record does. */
const SIGN = String.raw`\\(?:[nrt"'\\/]|u[\da-fA-F]{4}|x[\da-fA-F]{2})`, LITERAL = String.raw`(?:"[^"\\]*(?:${SIGN}[^"\\]*)*"|'[^'\\]*(?:${SIGN}[^'\\]*)*'|-?[\d.]+|true|false)`, PAIR = String.raw`["']?\w+["']?\s*:\s*${LITERAL}\s*`;
// blanks are taken with what stands before them and nowhere else: a script may have thousands, and is looked at each second
const COMMAND_ALONE = new RegExp(String.raw`^\s*(?:(?:const|let|var)\s+(\w+)\s*=\s*|text\(\s*)?await\s+tools\.exec_command\(\s*\{\s*(?:${PAIR}(?:,\s*${PAIR})*(?:,\s*)?)?\}\s*\)\s*(?:\)\s*)?(?:;\s*)?(?:text\(\s*(?=\w)\1(?:\.\w+)?\s*\)\s*(?:;\s*)?)*$`);
/** Who else may ask in the terminal while a call of this tool has no answer: a helper, or what a program calls, of which no record tells. One command in a program is the call itself. */
export const asksWithin = (tool: string, given: Json): "helper" | "program" | undefined => /agent|^(?:task|delegate_task|workflow)$/i.test(tool) ? "helper"
  : /^(?:eval|execute_code|repl)$/i.test(tool) || (/^(?:exec|execute)$/i.test(tool) && typeof given["command"] !== "string") || (typeof given["script"] === "string" && !COMMAND_ALONE.test(given["script"])) ? "program" : undefined;

/** What a piece of text in a JavaScript program is, by the signs that are written in it otherwise. */
export const literalIn = (text: string): string => text.replace(/\\(?:u\{([\da-fA-F]{1,6})\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|(\r\n|[^]))/gu, (all, long?: string, wide?: string, two?: string, sign = "") => {
  const code = parseInt(long ?? wide ?? two ?? "", 16);
  return Number.isNaN(code) ? ({ b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", 0: "\0", "\n": "", "\r\n": "", "\u2028": "", "\u2029": "" })[sign as string] ?? sign : code > 0x10ffff ? all : String.fromCodePoint(code);
});

/** Follows what a record tells, one after the other, for what an agent has started, and for the plan it keeps. */
export class Work {
  /** By its name. The one that began or ended last stands last. */
  readonly #tasks = new Map<string, Kept>();
  /** By a call that has no answer yet, what it is about, and what it says of what it starts. */
  readonly #calls = new Map<string, { title: string } & Pick<Call, "at" | "name" | "about" | "stops"> & Kind>();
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
  /** The conversation it is of, where the record says that. */
  #own: Extract<Told, { type: "own" }> | undefined;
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
      if (this.#isOthers(item.by)) return;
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
      this.#calls.set(item.call, { title: summaryOf(item), at: item.at, name: item.name, about: item.about, apart: item.apart, until: item.until, stops: item.stops });
    } else if (item.type === "over") this.#over = true;
    else if (item.type === "answer") this.#answered(item);
    else if (item.type === "began") { if (!item.by || this.#calls.get(item.by.call)?.name === item.by.name) for (const { id, title, ...kind } of item.tasks) if ((item.at ?? Infinity) < (this.#own?.at ?? 0)) this.#about(id, title); else this.#began(id, title, item.at, kind); }
    else if (item.type === "tasks") this.#stand(item.tasks);
    else if (item.type === "ended") for (const id of item.background === null ? [...this.#tasks.keys()] : [item.background]) this.#ended(id, item);
    else if (item.type === "own") this.#own = item;
    else if (item.type === "listed") this.#listed(item);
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

  #answered({ call, at: answered = null, ok, background, makes, waits, ended }: Extract<Told, { type: "answer" }>): void {
    const { title, at = null, name = "", about, stops = [], ...kind } = this.#calls.get(call) ?? {};
    this.#calls.delete(call);
    if (about && ended) this.#ended(about, { type: "ended", background: about, at: answered, how: ended });
    if (ok) for (const id of stops) this.#ended(id, { type: "ended", background: id, at: answered ?? at, how: "cancelled" });
    if (waits) this.#waits = { began: at };
    if (background && makes) this.made.add(background);
    if (background) this.#began(background, title ?? background, at, { ...kind, ...kindOf(name) });
  }

  /** One that goes on by a message is not called by that, and has run since it began, or anew where it had ended. */
  #began(id: string, title: string, at: number | null, kind: Kind = {}): void {
    const known = this.#tasks.get(id), told = known?.state === "runs" ? toldOf(known) : undefined, isOn = known?.state === "runs" && !told;
    // a list that had it since its end is of now. The one of before says nothing of this: the next may be without it still
    const { list, lives = 0 }: Partial<Kept> = isOn || (told && known!.lives! > told.ended!) ? known! : {}, last = Math.max(at ?? 0, lives);
    // the one that began last stands last
    if (!isOn) this.#tasks.delete(id);
    this.#tasks.set(id, { ...known?.kind && { kind: known.kind }, ...known?.model && { model: known.model }, ...list && { list }, ...last > 0 && { lives: last }, id, title: this.#about(id, title), state: "runs", began: isOn ? known.began : at, ended: null, turn: this.#turn, ...kind });
  }

  /** What a task is about, by the first words for it: its number alone is none. */
  #about(id: string, title: string): string {
    const known = this.titles.get(id), about = known === undefined || known === id ? title.slice(0, 300) : known;
    this.titles.set(id, about);
    return about;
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

  #ended(name: string, { how = "done", at = null, rang, called }: Ends): void {
    // two that are called the same nobody can tell apart
    const [one, other] = called ? [...this.#tasks.values()].filter((task) => task.title === called.title && task.kind === called.kind && (task.state === "unknown" || runs(task))) : [];
    const task = this.#tasks.get(name) ?? (other ? undefined : one);
    if (!task) {
      this.ends.set(name, [...(this.ends.get(name) ?? []).slice(1 - ENDED), { at: at ?? 0, how }]);
      if (this.ends.size > ENDS) this.ends.delete(this.ends.keys().next().value!);
    }
    // how it came to its end may be told after that it did
    if (task?.state === "unknown") task.state = how;
    if (task?.state !== "runs" || (rang && task.apart)) return;
    // whether that is so shows in the list
    if (task.list) task.told = { state: how, ended: at }; else this.#close(task, { state: how, ended: at });
  }

  #close(task: Kept, how: Pick<Task, "state" | "ended">): void {
    this.#tasks.delete(task.id);
    this.#tasks.set(task.id, { ...task, ...how });
    const over = [...this.#tasks.values()].filter(({ state }) => state !== "runs");
    // as `tasks` shows them, for an end may be told long after another one
    if (over.length > ENDED) this.#tasks.delete(over.reduce((first, other) => (other.ended ?? 0) < (first.ended ?? 0) ? other : first).id);
  }

  /** What goes on in the conversation that this was copied from, and behind it, is none of this one's. */
  #isOthers(by: string | undefined): boolean { return by !== undefined && this.#own !== undefined && by !== this.#own.id; }

  #listed({ by, at, lists }: Extract<Told, { type: "listed" }>): void {
    if (this.#isOthers(by)) return;
    const tasks = lists.flatMap(({ of, kind, tasks }) => tasks.map((task) => ({ of, kind, ...task })));
    for (const task of [...this.#tasks.values()]) {
      const { id, kind, state, lives = 0, list } = task, one = tasks.find((one) => one.id === id);
      // another one goes by its name by now, or none does in a list that has all of its kind. One that is only said to go on may have come after that
      const isOut = one ? list && list.began !== one.began : lists.every(({ of, kind: its, isWhole }) => isWhole || (list ? of !== list.of : its !== kind)) && (list || (at ?? 0) - lives >= BEHIND_MS);
      if (state === "runs" && isOut) this.#close(task, toldOf(task) ?? { state: "unknown", ended: at });
    }
    for (const { of, id, title, began, kind } of tasks.toSorted((a, b) => (a.began ?? 0) - (b.began ?? 0))) {
      const known = this.#tasks.get(id), last = known?.list && known.list.began !== began ? `${id} ${known.list.began}` : null;
      // the next program may call something else by the same name
      if (known && last) {
        const all = [...this.#tasks.values()];
        this.#tasks.clear();
        for (const task of all) this.#tasks.set(task === known ? last : task.id, task === known ? { ...task, id: last } : task);
      }
      if (!known || last) this.titles.delete(id);
      // a helper that had ended goes on anew, and its list has when it was made
      if (last || known?.state !== "runs" || (kind === "helper" && toldOf(known) && !toldOf(known, at ?? 0))) this.#began(id, title, known && !last && kind === "helper" ? at : began ?? at, { kind });
      Object.assign(this.#tasks.get(id)!, { title: this.#about(id, title), list: { of, began } });
      if (at !== null) this.lives(id, at);
    }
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
    const ended = all.flatMap((task) => { const how = task.state !== "runs" ? {} : toldOf(task) ?? (isLost(task, since) ? { state: "lost" as const, ended: since } : null); return how ? [{ ...task, ...how }] : []; });
    return [...workers.filter(({ state }) => state === "runs"), ...all.filter((task) => runs(task) && !isLost(task, since)), ...[...workers.filter(({ state }) => state !== "runs"), ...ended].sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0)).slice(0, ENDED)]
      .map(({ turn: _turn, lives: _lives, list: _list, told: _told, apart: _apart, until: _until, ...task }: Task & Partial<Kept>) => task);
  }
  /** By its name in the record, each tool that was called and has not answered. */
  get calls(): ReadonlyMap<string, string> { return new Map([...this.#calls].map(([call, { name }]) => [call, name])); }
  /** What a person said that waits for it, the oldest first. `since`: what waited in the program before this one is gone. */
  queue(since = 0): string[] { return this.#queue.filter((one) => !isLost(one, since)).map(({ text }) => text); }
  /** Whether it is to go on by itself, whichever turn set that. A schedule ends with the program that has it. */
  rings(since = 0): boolean { return this.#rings > Date.now() || [...this.#schedules.values()].some((began) => !isLost({ began }, since)); }
  get plan(): Step[] { return [...this.#plan.values()]; }
}

/** How it ended, as something told while it stood in a list of its program's own; undefined where it stands there still so long after, and so goes on. */
const toldOf = ({ told, lives = 0 }: Kept, at = lives): Kept["told"] => told && at - (told.ended ?? 0) < BEHIND_MS ? told : undefined;
const runs = (task: Kept): boolean => task.state === "runs" && !toldOf(task) && (task.until ?? Infinity) > Date.now();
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
