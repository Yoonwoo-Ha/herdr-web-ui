import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as z from "zod/mini";
import type { Written } from "../agents/agent.ts";
import { Allows, type Status } from "../wire/v1.ts";
import { goesAlone } from "./allows.ts";
import { look } from "./collie-looks.ts";
import { RUNNER, Runs } from "./collie-runs.ts";
import { writes } from "./collie-writes.ts";
import { HAND_ON, Handed, TOOL } from "./hands.ts";
import { Document, writePrivate } from "./private.ts";
import type { Runtime } from "./runtime.ts";
import { type Ask, Asked, type Call, type Missing, quoted, type Reply, type Speaks, USUAL_PLACES, type Voice } from "./speaks.ts";
import { speaksOf } from "./speaks-all.ts";
import { CLAUDE_SPEAKS } from "./speaks-claude.ts";
import { begin } from "./work.ts";

/** Its name. The workspace it runs in, which only the runtime's own window shows, has the mark of that start behind it. */
export const NAME = "Collie";
/** So long a line may wait for room in the pipe, a new program may take to say its first word, one that was told to stop to do so, one whose terminal was closed to end, and the rest of a line to go in while Ovis ends. */
const ROOM_MS = 10_000, START_MS = 20_000, DOES_MS = 120_000, STOP_MS = 5_000, END_MS = 3_000, LAST_MS = 2_000;
/** So long after it has ended nothing more of what it said is written down. */
const LATE_MS = 200;
/** Of so many commands it is kept what they said, until the record has it. */
const MOST_CAME = 20;
/** A line no longer than this goes into a pipe whole or not at all, on every system. */
const WHOLE = 512;
/** Between two looks at what it said: while it works, and at rest. Whether it is still there is asked no more often than the latter. */
const WORKS_MS = 40, RESTS_MS = 1_000;
/**
 * What it says goes into files, one after the other, each of so many pieces of at most so many bytes. Ovis takes one away once it
 * was read, and while so many of them wait, 64 MB, as where no Ovis runs, the program waits too: an answer that never ends fills no disk.
 * None is ever made shorter while something is written into it, for a line could come just then.
 */
const PIECES = 500, PIECE = 2_048, MOST_FILES = 64;
/** A longer line is let go, and so is what an answer has beyond so many letters: nothing that is needed here is as long, but a picture that it has read may be. */
const MOST_LINE = 16_000_000, MOST_WORDS = 1_000_000;

/** So many calls are remembered with their answers: only the last can be read again. */
const MOST_CALLED = 50;
const without = (all: Record<string, string> = {}, key: string): Record<string, string> => Object.fromEntries(Object.entries(all).filter(([one]) => one !== key));

/** What became of a line that was to go in: all of it, nothing, or its beginning, which the rest follows as soon as there is room. A message does not go past a question. */
export type Went = "all" | "none" | "part";

/** A line of the record with something that it answered. The message has the number there that it had when it was said. */
/** The message it is at, and the one that its words are of: with the next it may use a tool without a word. */
const Message = z.object({ now: z.optional(z.string()), words: z.optional(z.string()) });
const MARK = /^[0-9a-f]{8}$/;
/** What an Ovis that starts anew has to know beside what was said. `cut`: a line may have gone in by half, and nobody has the rest of it. */
const Kept = z.object({
  /** Which agent it is, whose conversation that is: Claude, where it is from before there was a choice. */
  agent: z.optional(z.string()),
  session: z.optional(z.string()), record: z.optional(z.string()), cut: z.optional(z.boolean()),
  /** The mark of this start of the program, which no other has, and the terminal that it runs in. */
  run: z.optional(z.string().check(z.regex(MARK))), pane: z.optional(z.string()),
  /** The start whose tools were counted. */
  counted: z.optional(z.string()),
  /** Its process, and when that began. */
  began: z.optional(z.object({ pid: z.number(), born: z.number() })),
  /** What was known at a place in what it says: whoever starts anew reads on from there. */
  from: z.optional(z.object({ file: z.number(), at: z.number(), /** In the middle of a line that is let go. */ skips: z.optional(z.boolean()), works: z.boolean(), asks: z.array(Asked), /** As `#uses`. */ uses: z.optional(z.record(z.string(), z.string())), message: z.optional(Message), /** Of ./speaks.ts. */ voice: z.optional(z.unknown()), words: z.nullable(z.object({ part: z.number(), text: z.string(), over: z.exactOptional(z.boolean()) })) })),
  /** The requests that were answered since, and what was said so far to one that asks several things. */
  answered: z.optional(z.array(z.string())),
  /** Answers that were never finished, as their program ended. `place`: how long the record was then. `text`: what the record has not. `line`: where the last line there has it after all, but no end, without which nobody reads it: Claude ends that line once it goes on. `stopped`: somebody wanted it so. */
  halves: z.optional(z.array(z.object({ run: z.string(), session: z.string(), at: z.number(), place: z.number(), text: z.string(), line: z.optional(z.number()), stopped: z.boolean() }))),
  given: z.optional(z.object({ id: z.string(), answers: z.record(z.string(), z.string()) })),
  /** The first words said in its conversation; and those it was in before, the last first. */
  title: z.optional(z.string()), earlier: z.optional(z.array(z.object({ conversation: z.string(), record: z.optional(z.string()), title: z.nullable(z.string()), at: z.number(), agent: z.optional(z.string()) }))),
  /** What it handed to other agents; what it called for in this run, by the request, with the answer once there is one, which is empty once it went in: it is read again after a restart, and nothing is to be begun twice. */
  handed: z.optional(z.array(Handed)), called: z.catch(z.optional(z.record(z.string(), z.nullable(z.object({ text: z.string(), isError: z.optional(z.boolean()) })))), undefined),
  /** The commands that were said yes to and that Ovis runs for it, by the ask, written down before they begin: none begins twice. */
  commands: z.optional(z.record(z.string(), z.object({ name: z.string(), call: z.union([z.string(), z.number()]), ms: z.optional(z.number()), /** Ovis did it itself: with that Ovis it ended. */ ours: z.optional(z.literal(true)) }))),
  /** What the numbers of news are made with. */
  seal: z.optional(z.string()),
  /** The calls to hand work on that were said yes to and have not come yet, by the use of the tool, with what was said yes to. */
  agreed: z.optional(z.record(z.string(), z.string())),
  /** The last that was said to it was news of an agent, and not the person's. */
  news: z.optional(z.boolean()),
  /** It was gone back to: a message for one that had nothing in it yet is for another, however much was said here since. */
  back: z.optional(z.boolean()),
  /** What it does without a question. */
  allows: z.optional(Allows), turn: z.optional(z.number()),
});

/** So many conversations are remembered. */
const MOST_EARLIER = 30;
const SOME = Buffer.allocUnsafe(262_144);
interface Due { bytes: Buffer; at: number; rank: number; until: number; access: AbortSignal | undefined; late?: true; /** Asked before its first letter goes in: whether it is still to. */ still: (() => boolean) | undefined; isAsked: (() => boolean) | undefined; over: (went: Went | "question") => void }

/** A path as it is written, and where it leads. */
const bothOf = (path: string): string[] => { try { return [path, realpathSync(path)]; } catch { return [path]; } };
/** The homes in `homes` that are not this one, by patterns, as nobody knows yet what the next one is called: each differs from it in one of the signs behind `collie-`. The other signs one by one, as Claude takes `[!a]` for `a` or `!`. */
export function strangers(homes: string, home: string): string[] {
  const all = [...new Set([homes, join(bothOf(dirname(homes)).at(-1)!, basename(homes))])], own = basename(home), begins = own.indexOf("-") + 1;
  return all.includes(dirname(home)) ? all.flatMap((folder) => Array.from(own.slice(begins), (sign, at) => `${folder}/${own.slice(0, begins + at)}[${"0123456789abcdef".replace(sign, "")}]*`)) : all;
}
const read = (path: string): string => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
/** What the workspace is called that the Collie runs in which keeps its notes of that in `folder`. */
export function nameIn(folder: string): string | null {
  try { return `${NAME} ${z.object({ run: z.string() }).parse(JSON.parse(read(join(folder, "session.json")))).run}`; } catch { return null; }
}
/** `folder`: where what goes between the two lies. `home`: where it works, and what it remembers; it is in none of the `closed` ones, which it never reads. `born`: when the process with a number began, which tells it from another one that has the number later; null where nobody knows. */
export interface Place { folder: string; home: string; closed: readonly string[]; born: (pid: number) => number | null; /** The other Collies: the folder that has their homes, and those that there are now. */ others?: { homes: string; now(): readonly string[] }; /** What the person called it, and what it is for. */ about?: () => { name: string; about: string } | undefined }

/**
 * An agent without a screen (./speaks.ts), in a terminal of the runtime, which outlives Ovis: what is said to it goes into a pipe, and what it
 * says into files, a line of JSON each. An Ovis that starts anew reads on in them, and knows all that this one knew.
 */
export class Channel {
  readonly home: string;
  readonly #folder: string; readonly #own: readonly string[]; readonly #others: NonNullable<Place["others"]> | undefined; readonly #about: NonNullable<Place["about"]>;
  readonly #born: Place["born"];
  readonly #kept: Document<typeof Kept>;
  /** Its home as it was found, which nothing else that comes there later is. */
  readonly #found: string;
  #known: z.infer<typeof Kept> = {};
  /** All that it asks; which of that is answered here, as the person has chosen; and to which an answer is on its way, whoever gives it. */
  #asks: readonly Ask[] = []; readonly #alone = new Set<string>(); readonly #answers = new Set<string>();
  /** What was asked before this Ovis began, up to the first time that all could be read, may have its answer already: so the person is asked. */
  #isBegun = false;
  /** The words it writes now, or wrote last. */
  words: Written | null = null;
  #message: z.infer<typeof Message> = {};
  /** Speaks with this start of the program. */
  #voice: Voice;
  /** How often its state has changed. */
  #changes = 0; #turns = 0;
  /** Its pipe holds half a line that an Ovis before this one wrote: whatever comes after it, the program ends at it. */
  #isBroken = false;
  #works = false; #isSignedOut = false; #why: Missing | "lost" | "failed" | undefined;
  /** Somebody waits for it to stop. */
  #isStopped = false;
  /** So far its files were read, where the last whole line ended there, and what came of the next one, which is so long by now. */
  #file = 0; #at = 0; #whole = { file: 0, at: 0 }; #line: Buffer[] = []; #long = 0;
  /** What is known was not written down the last time. */
  #isUnsaved = false;
  /** Those before this one are needed no more. */
  #gone = 0;
  /** So long whoever writes them may still rest, as MOST_FILES of them waited. */
  #rests = 0;
  /** Which of Ovis's own requests it has answered. */
  #heard = new Set<string>();
  #due: Due[] = []; #writing = false;
  #begins: Promise<Missing | "failed" | "none" | null> | undefined;
  /** Ends the start of a new program, while there is one. */
  #cancel: AbortController | undefined;
  #clears: Promise<void> | undefined;
  /** On its way to another conversation. */
  #moves: { to: string | null; agent: string | undefined; over: ReturnType<Channel["converse"]> } | undefined;
  /** So many messages are on their way in: until then it stays in its conversation. */
  #says = 0;
  #follows = false; #over = false; #isLeft = false; #wake = (): void => {};
  readonly #readers = new Set<(what: "words" | "state") => void>();

  constructor(private readonly runtime: Runtime, { folder, home, closed, born, others, about = () => undefined }: Place, private readonly usual: Speaks = CLAUDE_SPEAKS, private readonly picks: () => Promise<string | undefined> = async () => undefined) {
    this.#born = born;
    for (const made of [folder, home]) mkdirSync(made, { recursive: true, mode: 0o700 });
    this.#folder = realpathSync(folder);
    // where it was meant to be, and not where a link leads that came there since somebody looked
    this.home = join(realpathSync(dirname(home)), basename(home));
    this.#found = this.#homeNow();
    [this.#others, this.#about] = [others, about];
    this.#own = [...new Set([folder, ...closed].flatMap(bothOf))];
    const kept = join(this.#folder, "session.json"), isKept = lstatSync(kept, { throwIfNoEntry: false }) !== undefined;
    this.#kept = new Document(kept, Kept, "Collie does not know its conversation any more, and asks before each thing it does.");
    // without one nobody has said anything to it yet; of one that cannot be read nobody can say what they had chosen. One from before there was a choice has a start or a conversation
    this.#known = this.#kept.read() ?? { allows: isKept ? "ask" : "small" };
    this.#known.allows ??= this.#known.run ?? this.#known.session ? "small" : "ask";
    // none that was told before what was written down got lost
    this.#known.turn ??= Math.floor(Math.random() * 2 ** 50);
    const { cut, from, answered } = this.#known;
    this.#isBroken = cut === true;
    this.#voice = this.program.voice(from?.voice);
    if (from) {
      this.#gone = from.file;
      ({ file: this.#file, at: this.#at, works: this.#works, message: this.#message = {}, words: this.words } = from);
      this.#whole = { file: from.file, at: from.at };
      if (from.skips) this.#long = MOST_LINE + 1;
      this.#asks = from.asks.filter(({ id }) => !answered?.includes(id));
      for (const [id, use] of Object.entries(from.uses ?? {})) this.#uses.set(id, use);
    }
    this.#read();
    if (this.#lives() && !this.#isBroken) {
      void this.#follow();
      for (const [id, its] of Object.entries(this.#known.commands ?? {})) void this.#awaits(id, its);
    } else {
      this.#end();
      if (this.#isBroken) void this.#clear().catch(() => { /* the next message tries again */ });
    }
  }

  /** Who it is now. `usual`: whom it was made with, or Claude. A conversation without a word of that is from before there was a choice. */
  get program(): Speaks { return speaksOf(this.#known.agent) ?? (this.session === null ? this.usual : CLAUDE_SPEAKS); }
  get #closed(): readonly string[] { return [...this.#own, ...this.#others?.now().flatMap(bothOf) ?? []]; }
  /** What is closed to it right now, when Ovis reads for it: every home but its own. */
  #shutNow(): readonly string[] { return this.#others ? [...this.#closed, ...bothOf(this.#others.homes)].filter((path) => path !== this.home && !this.home.startsWith(`${path}/`)) : this.#closed; }
  /** What the program itself is told to read nowhere: the homes of the others too, also of those that are made while it works. */
  get #shut(): readonly string[] { return [...this.#closed, ...this.#strange]; }
  get #strange(): readonly string[] { return this.#others ? strangers(this.#others.homes, this.home) : []; }
  /** Whether it was started without a word of the others, as by an Ovis from before there were any, and may read in their homes therefore. */
  #isOpen(): boolean { return !this.program.isShut(this.#strange, (file) => read(join(this.#run, file))); }
  /** Ends a program that may read in the homes of the others, unless it is at something. The next message starts it anew in the same conversation. */
  async shuts(): Promise<"working" | null> {
    if (!this.#lives() || !this.#isOpen()) return null;
    if (this.#busy()) return "working";
    await this.#clear();
    return null;
  }

  /** The folder of this start of the program: the pipe it hears from, the files it says into, and what it was started with. */
  get #run(): string { return join(this.#folder, this.#known.run ?? "none"); }
  #said(file: number): string { return join(this.#run, `${file}`); }
  /** Which folder its home is by now. Throws where that is a link, or not its owner's alone to write in. */
  #homeNow(): string {
    const now = lstatSync(this.home);
    if (!now.isDirectory() || now.uid !== process.getuid?.() || (now.mode & 0o022) !== 0) throw new Error(`${this.home} is no folder of Collie's own`);
    return `${now.dev}.${now.ino}`;
  }

  /** Its conversation, and the record of that where it was found. */
  get session(): string | null { return this.#known.session ?? null; }
  get record(): string | undefined { return this.#known.record; }
  /** Those before it that can still be gone on with. */
  get earlier(): { conversation: string; title: string | null; at: number }[] { return (this.#known.earlier ?? []).filter(({ record }) => !record || existsSync(record)).map(({ conversation, title, at }) => ({ conversation, title, at })); }

  /** Its last answers that were never finished. */
  get halves(): NonNullable<z.infer<typeof Kept>["halves"]> { return this.#known.halves ?? []; }

  /** What it asks the person. */
  get asks(): readonly Ask[] { return this.#asks.filter(({ id }) => !this.#alone.has(id)); }
  get allows(): Allows { return this.#known.allows ?? "ask"; }
  get turn(): number { return this.#known.turn ?? 0; }
  /** From now on, and for what it asks already. False after another choice than that of `turn`, and where it cannot be written down: then all stays as it was, or the next Ovis would know it otherwise. */
  allow(allows: Allows, turn: number): boolean {
    if (turn !== this.turn || !this.#surely({ allows, turn: turn + 1 })) return false;
    this.#isBegun = true;
    for (const ask of this.#asks) this.#let(ask);
    this.#tell("state");
    return true;
  }
  /** Writes it down, or leaves all as it was. */
  #surely(more: z.infer<typeof Kept>): boolean {
    const before = this.#known;
    if (this.#keep(more)) return true;
    this.#known = before;
    return false;
  }
  /** With what it does this by itself, as things stand now. */
  #goes(ask: Ask): Record<string, unknown> | null {
    const memory = join(this.home, "MEMORY.md"), isOwn = (): boolean => { try { return this.#homeNow() === this.#found && !this.#linked(); } catch { return false; } };
    // news of one agent begins no other without the person
    return this.#isStopped || !this.#asks.includes(ask) || (ask.tool === HAND_ON && this.#known.news) ? null : goesAlone(this.allows, ask, isOwn() ? memory : null, this.#closed);
  }
  /** Says yes to it in the person's place, where they have chosen so. Where that does not reach the program they are asked after all. */
  #let(ask: Ask): void {
    const input = this.#goes(ask);
    if (!this.#isBegun || this.#isBroken || this.#alone.has(ask.id) || this.#answers.has(ask.id) || !input) return;
    this.#alone.add(ask.id);
    // not at once: it may have been read in the middle of writing a line
    queueMicrotask(() => void this.answer(ask, { behavior: "allow", updatedInput: input }, undefined, () => Bun.deepEquals(this.#goes(ask), input)).then(() => {
      this.#alone.delete(ask.id);
      // another choice since then may let it go otherwise
      const now = this.#goes(ask);
      if (now && !Bun.deepEquals(now, input)) this.#let(ask);
      if (this.#asks.includes(ask) && !this.#alone.has(ask.id)) this.#tell("state");
    }));
  }

  get status(): Status { return this.asks.length > 0 ? "blocked" : this.#works ? "working" : this.session ? "done" : "idle"; }
  get mark(): string { return `collie.${this.#changes}`; }
  /** Its process, while it runs. */
  get pid(): number | null { return this.#follows ? Number(read(join(this.#run, "pid"))) || null : null; }

  /** Tells `reader` whenever it writes, or has another state, until the function it answers is called. */
  follow(reader: (what: "words" | "state") => void): () => void { this.#readers.add(reader); return () => { this.#readers.delete(reader); }; }
  #tell(what: "words" | "state"): void {
    if (what === "state") this.#changes += 1;
    for (const reader of this.#readers) reader(what);
  }

  /** What is known of the conversations once it leaves this one for `to`. */
  #left(to?: string): Pick<z.infer<typeof Kept>, "earlier"> {
    const { session, record, title = null, earlier = [] } = this.#known, others = earlier.filter(({ conversation }) => conversation !== session && conversation !== to);
    return { earlier: [...session ? [{ conversation: session, record, title, at: Date.now(), agent: this.program.id }] : [], ...others].slice(0, MOST_EARLIER) };
  }
  /** Leaves its conversation for one before it, or for a new one: the next message begins the program there. */
  converse(to: string | null, agent?: string): Promise<"all" | "working" | "question" | "conversation" | "failed"> {
    // two that want the same get the same, and nobody is told that they are elsewhere than they asked for
    if (this.#moves) return this.#moves.to === to && this.#moves.agent === agent ? this.#moves.over : Promise.resolve("working");
    const over = this.#move(to, agent).finally(() => { this.#moves = undefined; });
    this.#moves = { to, agent, over };
    return over;
  }
  #busy(): "working" | "question" | null {
    if (this.#says > 0 || this.#begins || this.#cancel || this.#clears || this.#isStopped || this.#due.length > 0) return "working";
    this.#read();
    return this.#asks.length > 0 ? "question" : this.#works ? "working" : null;
  }
  /** Ends its program for good, not in the middle of something; `begins` comes right before. Throws where it cannot be ended, and goes on then. `now`: whatever it is at. */
  async leave({ now = false, begins = () => {} }: { now?: boolean; begins?: () => void } = {}): Promise<"working" | "question" | null> {
    while (this.#moves) await this.#moves.over.catch(() => {});
    const busy = now ? null : this.#busy();
    if (busy) return busy;
    begins();
    // nothing begins there any more meanwhile
    this.#over = true;
    try {
      await this.#clear();
      if (this.#known.run) throw new Error("The terminal of Collie could not be closed");
    } catch (error) {
      this.#over = false;
      void this.#follow();
      throw error;
    }
    await this.close();
    return null;
  }
  /** `agent`: who a new conversation is with, the one of this one without it. One that was before is with whom it was. */
  async #move(to: string | null, agent?: string): Promise<"all" | "working" | "question" | "conversation" | "failed"> {
    const busy = this.#busy();
    if (busy) return busy;
    const next = this.#known.earlier?.find(({ conversation }) => conversation === to);
    if (to !== null && !(next && this.earlier.some(({ conversation }) => conversation === to))) return "conversation";
    if (to === null && !this.session && (agent === undefined || agent === this.program.id) && (this.#known.agent !== undefined || agent === undefined)) return "all";
    await this.#clear();
    if (!this.#surely({ session: next?.conversation, record: next?.record, title: next?.title ?? undefined, back: next && true, news: undefined, agent: next ? next.agent ?? CLAUDE_SPEAKS.id : agent ?? this.program.id, ...this.#left(next?.conversation) })) return "failed";
    this.words = null;
    this.#tell("state");
    return "all";
  }

  /** Whether what was written for the conversation `of` is for another one than this. One that was gone back to has something in it, as long as its record is there; and one that has just begun may have its first words by now. */
  isOther(of: string | null | undefined): boolean { return of === null ? this.#known.back === true && this.record !== undefined && existsSync(this.record) : of !== undefined && of !== this.session; }

  /** Says it, and starts the program first where none runs. `of`: the conversation it is meant for, null for one that had nothing in it yet, if whoever wrote it knew. */
  async say(text: string, access?: AbortSignal, of?: string | null, news = false): Promise<Went | Missing | "question" | "conversation" | "failed"> {
    while (this.#moves) await this.#moves.over.catch(() => {});
    if (this.isOther(of)) return "conversation";
    this.#says += 1;
    try {
      // what the person says while it is still at the news, or that is still on its way, ends nothing of that: it goes on with both
      const before = this.#known.news === true, is = news || (before && (this.#works || this.#says > 1));
      // written down first: what it does with it may come at once
      if (is !== before && !this.#surely({ news: is })) return "failed";
      const went = await this.#say(text, access, news ? of : undefined);
      if (went !== "all" && went !== "part" && is !== before) this.#keep({ news: before });
      return went;
    } finally { this.#says -= 1; }
  }
  /** `only`: in this conversation or not at all, also where that is found to be lost as the program starts. What a person says goes into the new one then. */
  async #say(text: string, access?: AbortSignal, only?: string | null): Promise<Went | Missing | "question" | "conversation" | "failed"> {
    // what Stop took back is gone first: this was said after it
    while (this.#cancel?.signal.aborted) await this.#begins?.catch(() => {});
    const why = await (this.#begins ??= this.#begin(access).finally(() => { this.#begins = undefined; }));
    if (why) return why;
    if (only !== undefined && only !== this.session) return "conversation";
    access?.throwIfAborted();
    const went = await this.#put(this.#voice.says(text), 3, access);
    const isIn = went === "all" || went === "part";
    if (isIn && !this.#known.title && !text.startsWith("/")) this.#keep({ title: text.split("\n", 1)[0]!.slice(0, 120) });
    if (went === "all") { this.#works = true; this.#tell("state"); this.#wake(); }
    return went;
  }

  /** One answer goes to each request: "gone" for any that comes while the first is on its way, or once it is asked no more. */
  async answer(ask: Ask, response: Reply, access?: AbortSignal, still?: () => boolean): Promise<Went | "gone"> {
    const { id, use, tool } = ask;
    if (ask.call !== undefined) return this.#does(ask, ask.call, response, access, still);
    if (this.#answers.has(id)) return "gone";
    this.#answers.add(id);
    const isAsked = (): boolean => this.#asks.some((ask) => ask.id === id);
    // the call may come before anything else is written down
    const agrees = tool === HAND_ON && use !== undefined && response.behavior === "allow";
    if (agrees && !this.#surely({ agreed: { ...this.#known.agreed, [use]: JSON.stringify(response.updatedInput ?? {}) } })) { this.#answers.delete(id); return "none"; }
    const went = await this.#put(this.#voice.answers(id, response), still ? 2 : 1, access, still, isAsked) as Went;
    this.#answers.delete(id);
    if (went === "none") {
      if (agrees) this.#keep({ agreed: without(this.#known.agreed, use) });
      return isAsked() ? went : "gone";
    }
    // what it says next may be long in coming, and an Ovis that starts before that would ask it again
    this.#keep({ answered: [...this.#known.answered ?? [], id], ...this.#known.given?.id === id && { given: undefined } });
    this.#drop((ask) => ask.id === id);
    return went;
  }
  /** Runs what somebody said yes to, or tells it that they said no. */
  async #does(ask: Ask, call: string | number, response: Reply, access?: AbortSignal, still?: () => boolean): Promise<Went | "gone"> {
    const { id } = ask;
    if (!this.#asks.some((one) => one.id === id)) return "gone";
    if (this.#over || this.#isStopped || access?.aborted || still?.() === false) return "none";
    const input = response.behavior === "allow" ? response.updatedInput ?? ask.input : null;
    // what runs is what stood on the card, or what was judged to go without one, and nothing else
    if (input && !Bun.deepEquals(input, ask.input) && !Bun.deepEquals(input, this.#goes(ask))) return "none";
    const command = input?.["command"], ms = input?.["timeout"], name = crypto.randomUUID().slice(0, 8);
    const answered = [...this.#known.answered ?? [], id], its = { call, name, ...typeof ms === "number" && { ms }, ...ask.tool !== "Bash" && { ours: true as const } };
    if (!this.#surely({ answered, ...input && { commands: { ...this.#known.commands, [id]: its } } })) return "none";
    this.#drop((one) => one.id === id);
    if (input === null) return await this.#put(this.#voice.tells({ call }, response.behavior === "deny" && response.message || "The person said no to this.", true), 0) as Went;
    const runs = new Runs(this.#run);
    if (ask.tool === "Bash" && typeof command === "string") runs.begin(name, command, this.home, its.ms);
    // handing work on takes as long as its agent takes to begin
    void this.#awaits(id, its, ask.tool === "Bash" ? undefined : runs.does(name, () => ask.tool === HAND_ON ? this.calls?.(input) ?? Promise.reject(new Error("There is no such tool here.")) : writes(ask.tool, input)));
    return "all";
  }
  /** Those that run, by the ask: what each is called, and when it has ended. `isOurs`: Ovis does it itself, and nobody can stop it halfway. */
  readonly #running = new Map<string, { name: string; ended: Promise<unknown>; isOurs: boolean }>();
  /** What came of the last ones, by the call: its record has that only a moment after they ended. */
  readonly #came = new Map<string, string>();
  /** What the command of this call has said, as its record names the call; null where nobody knows of one that has begun. */
  saysNow(call: string): string | null {
    const now = [...this.#running].find(([id, { isOurs }]) => !isOurs && id.endsWith(` ${call}`));
    return now ? new Runs(this.#run).now(now[1].name) : this.#came.get(call) ?? null;
  }
  /** Tells what came of a command, once: also of one that an Ovis before this one began. */
  async #awaits(id: string, { name, call, ours }: NonNullable<z.infer<typeof Kept>["commands"]>[string], done?: Promise<void>): Promise<void> {
    if (this.#running.has(id)) return;
    const { run } = this.#known;
    const runs = new Runs(this.#run), ended = Promise.race([done, done && Bun.sleep(DOES_MS)]).then(() => runs.over(name, () => this.#over, ours === true));
    this.#running.set(id, { name, ended, isOurs: ours === true });
    const ran = await ended;
    if (ran !== null && ours !== true) {
      this.#came.set(id.slice(id.lastIndexOf(" ") + 1), ran.text);
      if (this.#came.size > MOST_CAME) this.#came.delete(this.#came.keys().next().value!);
    }
    this.#running.delete(id);
    // the next Ovis tells it, from what is written down
    if (ran === null || this.#over || this.#known.run !== run) return;
    if (await this.#put(this.#voice.tells({ call }, ran.text, ran.isError), 0) !== "none") this.#keep({ commands: Object.fromEntries(Object.entries(this.#known.commands ?? {}).filter(([one]) => one !== id)) });
  }

  /** What was said so far to the request `id`, which asks several things, each by its words. */
  given(id: string): Record<string, string> { return this.#known.given?.id === id ? this.#known.given.answers : {}; }
  give(id: string, answers: Record<string, string>): boolean { return this.#surely({ given: { id, answers } }); }

  /**
   * Ends its turn. A program that does not hear of it, or goes on all the same, is ended itself: the next message starts it anew,
   * in the same conversation. One that is only starting is taken back with its terminal. "part" where nobody knows yet that it is over.
   */
  async stop(access?: AbortSignal): Promise<Went> {
    access?.throwIfAborted();
    if (this.#cancel && this.#begins) {
      this.#cancel.abort();
      const over = await Promise.race([this.#begins.then(() => true, () => true), Bun.sleep(STOP_MS)]);
      return over && !this.#lives() ? "all" : "part";
    }
    if (!this.#works && this.#asks.length === 0) return "all";
    const turn = this.#turns, end = Date.now() + STOP_MS;
    this.#isStopped = true;
    const commands = [...this.#running.values()].filter(({ isOurs }) => !isOurs), ended = Promise.all(commands.map((one) => one.ended)).then(() => true);
    for (const { name } of commands) new Runs(this.#run).stop(name);
    try {
      for (const line of this.#voice.stops(crypto.randomUUID())) void this.#put(line, 0, access);
      this.#wake();
      while (this.#turns === turn && Date.now() < end && !this.#over) await Bun.sleep(WORKS_MS);
      // it is over once what it had run is
      if (this.#turns !== turn) return await Promise.race([ended, Bun.sleep(Math.max(0, end - Date.now())).then(() => false)]) ? "all" : "part";
      if (this.#over) return "part";
      return await this.#clear().then(() => "all", () => this.#lives() ? "part" : "all");
    } finally { this.#isStopped = false; }
  }

  /**
   * Whether a workspace of this name with these terminals is the one it runs in, also while that is being made: nothing else is
   * called by the mark of this start. One in which somebody has opened another terminal is theirs. Where its terminal could not be
   * noted the name is enough: the mark is random and new with each start, so nobody's own workspace has it.
   */
  owns(name: string, panes: readonly string[], { run, pane } = this.#known): boolean {
    return run !== undefined && name === `${NAME} ${run}` && panes.length === 1 && (pane === undefined || panes[0] === pane);
  }

  /** Over once nothing of this is on its way any more, and nothing will be: another Ovis may be the next that writes there. */
  async close(): Promise<void> {
    this.#over = true;
    this.#cancel?.abort();
    this.#wake();
    await Promise.allSettled([this.#begins, this.#clears]);
    while (this.#writing) await Bun.sleep(10);
    if (this.#isUnsaved) this.#keep({});
    this.#isLeft = true;
  }

  /** One line after the other, each whole, those of a lower rank first: Stop, an answer of the person, one from here, a message; a line that has begun goes on before any other. None begins once `access` has ended. */
  #put(line: object, rank: number, access?: AbortSignal, still?: () => boolean, isAsked?: () => boolean): Promise<Went | "question"> {
    const { promise, resolve } = Promise.withResolvers<Went | "question">(), before = this.#due.findIndex((due) => due.at === 0 && due.rank > rank);
    this.#due.splice(before < 0 ? this.#due.length : before, 0, { bytes: Buffer.from(`${JSON.stringify(line)}\n`), at: 0, rank, until: Date.now() + ROOM_MS, access, still, isAsked, over: resolve });
    void this.#write();
    return promise;
  }

  async #write(): Promise<void> {
    if (this.#writing) return;
    this.#writing = true;
    let pipe: number | undefined, isCut = false;
    try {
      // fails at once where nobody reads it
      pipe = openSync(join(this.#run, "in"), constants.O_WRONLY | constants.O_NONBLOCK);
      for (let due = this.#due[0]; due; due = this.#due[0]) {
        let room = 0;
        // it may have asked something since: whoever wrote this did not know of it
        const no = due.at > 0 ? null : this.#over || due.access?.aborted ? "none" : this.#mayGo(due);
        if (no === "later" && Date.now() < due.until) { await Bun.sleep(WORKS_MS); continue; }
        // what it said is lost, and may have been a question: the next message begins it anew, in the same conversation
        if (no === "later" && due.rank === 3) {
          this.#keep({ cut: true });
          this.#isBroken = true;
          for (const late of this.#due.filter(({ rank }) => rank === 3)) late.over("none");
          this.#due = this.#due.filter(({ rank }) => rank !== 3);
          continue;
        }
        if (no) { this.#due.shift(); due.over(no === "later" ? "none" : no); continue; }
        if (due.bytes.length > WHOLE) this.#cut(true);
        try { room = writeSync(pipe, due.bytes, due.at); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error; }
        due.at += room;
        if (due.at === due.bytes.length) {
          this.#due.shift();
          this.#cut(false);
          due.over("all");
          // whose question was answered by it is no longer asked when the next line comes
          await Promise.resolve();
          continue;
        }
        if (room > 0) continue;
        const now = Date.now();
        // while Ovis ends the rest of it has a moment: the next one knows then that it is cut, and begins a new program
        if (this.#over && (due.until = Math.min(due.until, now + LAST_MS)) <= now) { isCut = true; break; }
        // else that goes in whenever there is room: the program ends at a line that is cut
        for (const late of this.#due.filter(({ at, until, access }) => until < now || (at === 0 && access?.aborted))) if (late.at > 0) { late.over("part"); late.late = true; late.until = Infinity; } else { late.over("none"); late.until = 0; }
        this.#due = this.#due.filter(({ at, until }) => at > 0 || until >= now);
        await Bun.sleep(due.late ? 200 : 20);
      }
    } catch { /* it has ended */ } finally {
      for (const { at, over } of this.#due.splice(0)) over(at > 0 ? "part" : "none");
      if (pipe !== undefined) closeSync(pipe);
      this.#writing = false;
      if (!isCut) this.#cut(false);
    }
  }
  /** Whether it may go in now. An answer goes to what is asked still; one from here not before all is read that may have taken it back, and a message not past a question, nor before the answers from here, nor before all is read that may be one. */
  #mayGo({ rank, still, isAsked, until }: Due): "none" | "question" | "later" | null {
    if (rank === 0) return null;
    const isAll = this.#read() && this.#long === 0;
    if (rank < 3) return isAsked?.() === false ? "none" : !still ? null : !isAll ? "later" : still() ? null : "none";
    return this.asks.length > 0 ? "question" : !isAll || this.#asks.length > 0 ? "later" : Date.now() >= until ? "none" : null;
  }
  #cut(cut: boolean): void { if (cut !== (this.#known.cut === true) && !this.#isBroken) this.#keep({ cut }); }

  /** Whether a program has the pipe open. */
  #lives(): boolean {
    try { closeSync(openSync(join(this.#run, "in"), constants.O_WRONLY | constants.O_NONBLOCK)); return true; } catch { return false; }
  }

  async #begin(access: AbortSignal | undefined): Promise<Missing | "failed" | "none" | null> {
    // whoever signed in since is known to a new one alone
    if (this.#lives() && !this.#isSignedOut && !this.#isBroken && (!this.program.isCounted || this.#known.counted === this.#known.run) && (this.#works || this.#asks.length > 0 || !this.#isOpen())) return null;
    if (this.#over) return "failed";
    const cancel = this.#cancel = new AbortController(), ends = access ? AbortSignal.any([access, cancel.signal]) : cancel.signal;
    let came: Missing | "failed" | "lost" | null = "failed";
    try {
      came = await this.#come(this.session, ends);
      // nobody has chosen, and the usual one cannot be taken: another one that can
      if ((came === "not_installed" || came === "signed_out") && this.#known.agent === undefined && this.session === null) {
        const agent = await this.picks();
        ends.throwIfAborted();
        if (agent !== undefined && agent !== this.program.id) { this.#keep({ agent }); came = await this.#come(null, ends); }
      }
      if (came === "lost") {
        this.#keep({ session: undefined, record: undefined, title: undefined, back: undefined });
        came = await this.#come(null, ends);
      }
    } catch (error) { if (!cancel.signal.aborted) throw error; } finally {
      if (came === null) void this.#follow(); else await this.#clear().catch(() => {});
      this.#cancel = undefined;
    }
    return came === null ? null : cancel.signal.aborted ? "none" : came === "lost" ? "failed" : came;
  }

  /**
   * Starts it in a terminal of its own, as its owner would: with all that their shell gives it. `lost`: that conversation is not
   * there any more.
   */
  async #come(session: string | null, access: AbortSignal): Promise<Missing | "failed" | "lost" | null> {
    await this.#clear();
    access.throwIfAborted();
    // the runtime that did not close the one before makes no new one either
    if (this.#known.run) return "failed";
    if (this.#homeNow() !== this.#found) throw new Error(`${this.home} is not the folder it was`);
    const linked = this.#linked();
    if (linked) { console.error(`Collie does not start: ${linked} is a link, or no file of its own`); return "linked"; }
    const memory = join(this.home, "MEMORY.md");
    if (!existsSync(memory)) writePrivate(memory, "");
    for (const [name, text] of Object.entries(this.program.home(this.#about(), read(memory)))) writePrivate(join(this.home, name), text);
    const run = crypto.randomUUID().slice(0, 8);
    this.#keep({ run, cut: false, began: undefined });
    this.#voice = this.program.voice();
    mkdirSync(this.#run, { mode: 0o700 });
    const how = this.program.start(this.#shut, session, this.#run);
    try { return await this.#starts(how, session, access); } finally { how.counts?.end(); }
  }
  async #starts({ files, with: args, before = ":", told = {}, counts }: ReturnType<Speaks["start"]>, session: string | null, access: AbortSignal): Promise<Missing | "failed" | "lost" | null> {
    const { id, places, signedIn, isTold } = this.program, { run } = this.#known;
    for (const [name, text] of Object.entries(files)) writePrivate(join(this.#run, name), text);
    writePrivate(join(this.#run, "start"), `export D=${quoted(this.#run)}
PATH=${["$PATH", ...places, ...USUAL_PLACES].join(":")}
not() { printf '{"type":"ovis","why":"%s"}\\n' "$1" > "$D/0"; exit; }
cd ${quoted(this.home)} || exit
command -v ${id} > /dev/null || not not_installed
(${signedIn}) < /dev/null > ${isTold ? '"$D/first"' : "/dev/null"} 2> /dev/null
case $? in 0) ;; ${isTold ? "4) not lacks ;; 5) not failed ;; " : ""}*) not signed_out ;; esac
mkfifo -m 600 "$D/in" || exit
echo 'Collie of Ovis runs here. What it says is in Ovis.'
${before}
${this.program.runs ? RUNNER : "R="}
# a Mac's dd keeps what came until a whole piece of it is there, and the end of a line with it
size="bs=${PIECE}"; [ "$(uname)" != Darwin ] || size="ibs=${PIECE} obs=1"
sh -c '${isTold ? 'cat "$D/first"; ' : ""}echo $$ > "$D/pid"; unset D; exec ${id} "$@"' ${id} ${args} <> "$D/in" 2> "$D/err" | {
  n=0
  while :; do
    # on a full disk it would go on for nobody
    dd $size count=${PIECES} of="$D/$n" 2> /dev/null || { kill "$(cat "$D/pid")"; break; }
    [ -s "$D/$n" ] || break
    n=$((n + 1))
    while [ -e "$D/$((n - ${MOST_FILES}))" ]; do sleep 1; done
  done
}
[ -z "$R" ] || kill "$R"
`);
    this.#why = undefined;
    this.#isSignedOut = false;
    // not to be taken back on its way, for it would be there a moment later: it is closed again then
    const pane = await this.runtime.change({ do: "new_workspace", folder: this.home, name: `${NAME} ${run}` });
    if (pane === null) return "failed";
    this.#keep({ pane });
    access.throwIfAborted();
    // so every shell can say it, fish too, and the terminal ends with the program
    await Promise.race([
      begin(this.runtime, pane, () => `exec sh ${quoted(join(this.#run, "start"))}`, async () => undefined, access),
      new Promise((_, ends) => { access.addEventListener("abort", () => { ends(access.reason); }, { once: true }); }),
    ]);
    const hello = crypto.randomUUID();
    let came = false;
    for (const end = Date.now() + START_MS; Date.now() < end; await Bun.sleep(WORKS_MS)) {
      access.throwIfAborted();
      if (!this.#known.began) this.#note();
      this.#read();
      if (this.#why) return this.#why;
      if (this.#heard.has(hello)) return await this.#counted(counts, end, access);
      if (!this.#lives()) { if (came || this.#wasThere()) return this.program.isLost(read(join(this.#run, "err"))) ? "lost" : "failed"; } else if (!came) {
        came = true;
        for (const line of this.#voice.hello(hello, { session, home: this.home, told })) void this.#put(line, 0);
      }
    }
    return "failed";
  }

  /** Lets nothing go to one that has a tool which Ovis does not know, or of which nobody could count them. */
  async #counted(counts: ReturnType<Speaks["start"]>["counts"], end: number, access: AbortSignal): Promise<Missing | null> {
    if (!counts) return null;
    const late = Promise.withResolvers<null>(), ends = (): void => late.resolve(null), timer = setTimeout(ends, Math.max(0, end - Date.now()));
    access.addEventListener("abort", ends, { once: true });
    const more = await Promise.race([counts.found, late.promise]).finally(() => { clearTimeout(timer); access.removeEventListener("abort", ends); });
    access.throwIfAborted();
    if (more?.length === 0) { this.#keep({ counted: this.#known.run }); return null; }
    console.error(more ? `Collie does not start: ${this.program.id} has tools that Ovis does not know: ${more.join(", ")}` : `Collie does not start: ${this.program.id} told nobody which tools it has`);
    return "other_tools";
  }

  /** Whether it has begun and ended already, as it may between two looks. Only what is certain counts: when a process began cannot always be read. */
  #wasThere(): boolean {
    const pid = Number(read(join(this.#run, "pid")));
    try { return pid > 0 && !process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  }
  /** Writes down which process it is: the number alone may be another one's later. */
  #note(): void {
    const pid = Number(read(join(this.#run, "pid"))), born = pid > 0 ? this.#born(pid) : null;
    if (born !== null) this.#keep({ began: { pid, born } });
  }
  /** What of all that it would read at its start is a link, also a hard one, or not its owner's: what that leads to, as a key, it would be told without a question. Between this look and its start, and that at its home, only a program of the same person can put one there, which can read the key by itself. */
  #linked(): string | undefined {
    for (const names = [...this.program.reads]; names.length > 0;) {
      const name = names.pop()!, path = join(this.home, name), now = lstatSync(path, { throwIfNoEntry: false });
      if (!now) continue;
      if (now.uid !== process.getuid?.() || !(now.isDirectory() ? name.startsWith(this.program.readsIn) : now.isFile() && now.nlink === 1)) return path;
      if (now.isDirectory()) names.push(...readdirSync(path).map((one) => join(name, one)));
    }
    return undefined;
  }

  /** Closes the terminal it had, and waits until what ran there is gone: two would write into one file. Throws where it is still there, or what it said last cannot be kept. */
  #clear(): Promise<void> { return this.#clears ??= this.#clearNow().finally(() => { this.#clears = undefined; }); }
  async #clearNow(): Promise<void> {
    // it may answer only once there is another one, which this is not about
    const its = this.#known;
    let isClosed = false as boolean;
    const closes = async (): Promise<void> => {
      const left = async (): Promise<string[]> => (await this.runtime.read()).workspaces.flatMap(({ id, name, panes }) => this.owns(name, panes, its) ? [id] : []);
      for (const id of await left()) await this.runtime.change({ do: "close_workspace", workspace: id }).catch(async (error: unknown) => {
        // it goes by itself once its program has ended, also between the look and this
        if ((await left()).includes(id)) throw error;
      });
      isClosed = true;
    };
    // a runtime that is not there closes nothing, but the program can be ended all the same
    for (const ends of [closes, () => this.#kill()]) {
      await Promise.race([ends().catch(() => {}), Bun.sleep(END_MS)]);
      for (const end = Date.now() + END_MS; this.#lives() && Date.now() < end;) await Bun.sleep(WORKS_MS);
      if (!this.#lives()) break;
    }
    if (this.#lives()) throw new Error("What Collie ran in cannot be ended");
    // nothing goes on that nobody can stop any more
    const runs = new Runs(join(this.#folder, its.run ?? "none")), names = Object.values(its.commands ?? {}).map(({ name }) => name);
    for (const name of names) runs.stop(name);
    await Promise.all(names.map((name) => runs.over(name)));
    // it finds its pipe closed, and what is still in it goes nowhere
    while (this.#writing) await Bun.sleep(WORKS_MS);
    if (this.#works) await this.#last();
    this.#end();
    [this.#file, this.#at, this.#whole, this.#line, this.#long, this.#isBroken, this.#isBegun] = [0, 0, { file: 0, at: 0 }, [], 0, false, true];
    this.#gone = 0;
    this.#came.clear();
    // a terminal that could not be closed is Collie's still
    // what is left of an answer stands in its files alone until this is written down, as on a disk that was full
    if (!this.#keep({ ...isClosed && { run: undefined, pane: undefined }, began: undefined, cut: false, from: undefined, answered: undefined, given: undefined, called: undefined, agreed: undefined, commands: undefined })) throw new Error("What Collie said last cannot be written down");
    // of a start that is not over yet nothing is left that could still begin
    for (const name of readdirSync(this.#folder).filter((name) => MARK.test(name))) try { rmSync(join(this.#folder, name), { recursive: true, force: true }); } catch { /* it still says its last there: the next time */ }
  }
  /** Ends a program that does not hear its terminal close, with all it has started: the one whose number and beginning were noted, started with the settings of this very start. Without a note nothing is ended. */
  async #kill(): Promise<void> {
    const { began } = this.#known;
    const all = (await new Response(Bun.spawn(["ps", "-axww", "-o", "pid=,ppid=,command="], { stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout).text()).split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((line) => line !== null);
    const its = all.filter(([, pid, , command]) => Number(pid) === began?.pid && command!.includes(this.#run)).map(([, pid]) => pid!);
    for (const parent of its) its.push(...all.filter(([, , of]) => of === parent).map(([, pid]) => pid!));
    // asked last of all: it may have ended since, and its number be somebody's
    if (began && this.#born(began.pid) === began.born) for (const pid of its) try { process.kill(Number(pid), "SIGKILL"); } catch { /* it ended by itself */ }
  }

  /** It runs no more: nobody waits for an answer, and nothing goes on. The one it was at stays as far as it came: its record has only what is finished. */
  #end(): void {
    if (!this.#works && this.#asks.length === 0) return;
    const { words, session } = this, { run = "", record = "" } = this.#known, text = words?.text ?? "";
    let known = Buffer.alloc(0);
    try { known = readFileSync(record); } catch { /* it has none yet */ }
    this.#turns += 1;
    this.#works = false;
    this.#asks = [];
    this.words = words && { ...words, text: "", over: true };
    // on a full disk the record may lack also what is whole, or the end of its line
    const line = known.lastIndexOf(10) + 1, message = this.#message.words, has = (lines: Buffer): boolean => message !== undefined && this.program.hasSaid(lines.toString(), message, text);
    const half = { run, at: Date.now(), place: known.length, text: has(known.subarray(0, line)) ? "" : text, line: has(known.subarray(line)) ? line : undefined, stopped: this.#isStopped };
    this.#keep({ from: { ...this.#whole, works: false, asks: [], voice: this.#voice.kept, words: this.words }, answered: [], ...session !== null && { halves: [...this.halves.slice(-4), { ...half, session }] } });
    this.#tell("words");
    this.#tell("state");
  }
  /** Reads what it said before it ended, until nothing more of it comes. */
  async #last(): Promise<void> {
    for (let before = ""; before !== (before = `${this.#file} ${this.#at}`) || Date.now() < this.#rests;) { await Bun.sleep(LATE_MS); this.#read(); }
  }
  #drop(which: (ask: Ask) => boolean): void {
    const left = this.#asks.filter((ask) => !which(ask));
    if (left.length === this.#asks.length) return;
    this.#asks = left;
    this.#tell("state");
  }

  /** Reads on for as long as it runs. */
  async #follow(): Promise<void> {
    if (this.#follows) return;
    this.#follows = true;
    for (let asked = 0; !this.#over; ) {
      if (Date.now() - asked >= RESTS_MS) {
        asked = Date.now();
        this.#tidy();
        if (!this.#lives()) {
          const { run } = this.#known;
          await this.#last();
          // another one may have begun meanwhile
          if (run === this.#known.run) break;
        }
      }
      this.#read();
      const { promise, resolve } = Promise.withResolvers<void>(), timer = setTimeout(resolve, this.#works && this.asks.length === 0 ? WORKS_MS : RESTS_MS);
      timer.unref();
      this.#wake = resolve;
      await promise;
      clearTimeout(timer);
    }
    this.#follows = false;
    if (!this.#over) this.#end();
  }

  /** Reads what it has said since. False where there may be more that cannot be read now. */
  #read(): boolean {
    const { words, status } = this, changes = this.#changes, first = this.#file;
    let isAll = true;
    for (let isOver = true; isOver;) {
      // nothing more comes into one once the next is there, so that is asked before the rest of it is read
      isOver = existsSync(this.#said(this.#file + 1));
      let file: number;
      try { file = openSync(this.#said(this.#file), "r"); } catch (error) { isAll = (error as NodeJS.ErrnoException).code === "ENOENT" && this.#at === 0 && !isOver; break; }
      try {
        for (let got = readSync(file, SOME, 0, SOME.length, this.#at); got > 0; got = readSync(file, SOME, 0, SOME.length, this.#at)) { this.#at += got; this.#take(SOME.subarray(0, got)); }
      } catch { isAll = isOver = false; } finally { closeSync(file); }
      // the next one may have come since, and more before it
      if (isOver) this.#turn(); else isOver = isAll && existsSync(this.#said(this.#file + 1));
    }
    // once for all that were read, as that waits for the disk
    if (this.#file !== first) this.#tidy();
    if (this.status !== status && this.#changes === changes) this.#tell("state");
    if (this.words !== words) this.#tell("words");
    this.#isBegun ||= isAll;
    return isAll;
  }
  #take(bytes: Buffer): void {
    for (let from = 0; from < bytes.length;) {
      const at = bytes.indexOf(10, from), end = at < 0 ? bytes.length : at;
      this.#long += end - from;
      if (this.#long > MOST_LINE) this.#line = []; else this.#line.push(Buffer.from(bytes.subarray(from, end)));
      if (at < 0) return;
      from = end + 1;
      const line = Buffer.concat(this.#line).toString();
      this.#line = [];
      this.#long = 0;
      if (line) this.#hear(line);
      this.#whole = { file: this.#file, at: this.#at - bytes.length + from };
    }
  }
  /** Writes down how far all was read, and takes away the files that are needed no more; what does not go now is tried again. */
  #tidy(): void {
    if (this.#isUnsaved) this.#keep({});
    if (this.#gone < this.#whole.file && this.#keep({ from: { ...this.#whole, ...this.#long > MOST_LINE && { skips: true }, works: this.#works, asks: [...this.#asks], ...this.#uses.size > 0 && { uses: Object.fromEntries(this.#uses) }, message: this.#message, voice: this.#voice.kept, words: this.words }, answered: [] })) this.#gone = this.#whole.file;
    if (this.#gone === 0) return;
    try {
      const all = readdirSync(this.#run).filter((name) => /^\d+$/.test(name)).map(Number);
      // it looks again after a second, and one more may have come just now
      if (all.length >= MOST_FILES - 1) this.#rests = Date.now() + 1_500;
      for (const one of all) if (one < this.#gone) try { rmSync(this.#said(one), { force: true }); } catch { /* the next time */ }
    } catch { /* it has ended, and its folder with it */ }
  }
  /** Goes on to the next file. Those before the line that is under way go once what they told is written down (`#tidy`): until then an Ovis that starts anew needs them. */
  #turn(): void {
    this.#file += 1;
    this.#at = 0;
    // of a line that is let go nobody needs the beginning
    if (this.#long === 0 || this.#long > MOST_LINE) this.#whole = { file: this.#file, at: 0 };
  }

  #hear(line: string): void {
    for (const heard of this.#voice.hears(line)) switch (heard.is) {
      case "why": this.#why = heard.why; break;
      case "begins":
        this.#works = true;
        // those of the turn before are in its record, which may be another one now
        if (this.words) this.words = { ...this.words, text: "" };
        if (heard.session && heard.session !== this.session) this.#keep({ session: heard.session, record: heard.record, agent: this.program.id, ...this.session && { ...this.#left(), title: undefined, back: undefined } });
        break;
      case "message": this.#message = { ...this.#message, now: heard.id }; break;
      case "words": this.words = { part: (this.words?.part ?? 0) + 1, text: "" }; this.#message = { ...this.#message, words: this.#message.now }; break;
      case "more": if (this.words && !this.words.over) this.words = { ...this.words, text: this.words.text.length < MOST_WORDS ? this.words.text + heard.text : this.words.text }; break;
      case "whole": if (this.words) this.words = { ...this.words, over: true }; break;
      case "signedOut": this.#isSignedOut = true; break;
      case "asks": {
        const { id, use, tool } = heard.ask, ask = { ...heard.ask, asked: Date.now() };
        if (tool === HAND_ON && use) this.#uses.set(id, use);
        if (this.#known.answered?.includes(id)) break;
        this.#asks = [...this.#asks, ask];
        this.#let(ask);
        if (!this.#alone.has(id)) this.#tell("state");
        break;
      }
      case "calls": void this.#serve(heard.call); break;
      case "wants": void Promise.resolve().then(() => this.#put(heard.line, 0)); break;
      case "takesBack": this.#drop(({ id }) => id === heard.id); this.#takeBack(heard.id); break;
      case "heard": this.#heard.add(heard.id); break;
      case "used": this.#drop(({ use }) => use !== undefined && heard.uses.includes(use)); break;
      case "over":
        this.#works = false;
        this.#turns += 1;
        this.#asks = [];
        this.#takeBack();
        if (this.words) this.words = { ...this.words, over: true };
        this.#tell("state");
    }
  }

  /** The uses of the tool that were asked for in this turn, by the request. */
  readonly #uses = new Map<string, string>();
  /** A yes to a call that never came holds no longer than its request, or without one than the turn. */
  #takeBack(id?: string): void {
    const uses = id === undefined ? [...this.#uses.values()] : [this.#uses.get(id)], { agreed = {} } = this.#known;
    if (id === undefined) this.#uses.clear(); else this.#uses.delete(id);
    if (uses.some((use) => use !== undefined && use in agreed)) this.#keep({ agreed: Object.fromEntries(Object.entries(agreed).filter(([use]) => !uses.includes(use))) });
  }
  /** Does what it calls the tool for. Whoever has none lets it know so. */
  calls: ((input: unknown) => Promise<string>) | undefined;
  /** Does what it called the tool for, once, and only where somebody has said yes to just that. */
  async #serve(call: Call): Promise<void> {
    const { request, use, tool, input } = call, { run } = this.#known;
    // whoever began to read may not have said yet who does the work
    await Promise.resolve();
    const before = this.#known.called?.[request], words = async (text: string, isError = false): Promise<void> => {
      // nobody waits for it any more once it has gone in
      if (await this.#put(this.#voice.tells(call, text, isError), 0) !== "none") this.#keep({ called: { ...this.#known.called, [request]: { text: "" } } });
    };
    // what only looks needs no yes, and is no harm twice
    if (this.program.looks?.includes(tool ?? "")) {
      const [text, isError] = await look(tool!, input, () => this.#shutNow()).then((text) => [text, false] as const, (error: unknown) => [error instanceof Error ? error.message : String(error), true] as const);
      if (this.#known.run === run) await this.#put(this.#voice.tells(call, text, isError), 0);
      return;
    }
    if (before) return before.text ? words(before.text, before.isError) : undefined;
    // begun by an Ovis that ended in the middle of it
    if (before === null) return this.#serving.has(request) ? undefined : words("Ovis was started again in the middle of this, and it may have begun or not. Ask the person to look in Work before you hand it on once more.", true);
    const agreed = use === undefined ? undefined : this.#known.agreed?.[use];
    if (use === undefined || tool !== TOOL.name || agreed === undefined || !Bun.deepEquals(JSON.parse(agreed), input)) return words("Nobody said yes to this, so nothing was begun.", true);
    if (!this.#surely({ called: { ...Object.fromEntries(Object.entries(this.#known.called ?? {}).slice(-MOST_CALLED)), [request]: null }, agreed: without(this.#known.agreed, use) })) return words("This cannot be written down now, so nothing was begun.", true);
    this.#serving.add(request);
    let answer: string, isError = false;
    try { answer = await (this.calls?.(input) ?? Promise.reject(new Error("There is no such tool here."))); } catch (error) { [answer, isError] = [error instanceof Error ? error.message : String(error), true]; }
    this.#serving.delete(request);
    // another program has begun meanwhile, which knows nothing of this call
    if (this.#known.run !== run) return;
    this.#keep({ called: { ...this.#known.called, [request]: { text: answer, isError } } });
    await words(answer, isError);
  }
  readonly #serving = new Set<string>();
  get handed(): readonly Handed[] { return this.#known.handed ?? []; }
  hands(handed: readonly Handed[]): boolean { return this.#surely({ handed: [...handed] }); }
  noteHands(handed: readonly Handed[]): void { this.#keep({ handed: [...handed] }); }
  /** The second half of a number of news, which only this Ovis can make of the first: what a person writes that looks like news stays theirs. */
  #sealed(half: string): string { return new Bun.CryptoHasher("sha256", this.#known.seal!).update(half).digest("hex").slice(0, 8); }
  /** A number for news. */
  number(): string {
    if (!this.#known.seal) this.#keep({ seal: crypto.randomUUID() });
    const half = crypto.randomUUID().slice(0, 8);
    return half + this.#sealed(half);
  }
  isNews(id: string): boolean { return this.#known.seal !== undefined && id.slice(8) === this.#sealed(id.slice(0, 8)); }
  /** Whether something can be said to it now that nobody waits for: it is in a conversation and does nothing. */
  get isFree(): boolean { return !this.#over && !this.#works && this.#asks.length === 0 && !this.#begins && !this.#moves && !this.#cancel && !this.#clears && !this.#isStopped && this.#says === 0 && this.#due.length === 0; }

  /** Writes down which conversation it is in, and where that has its record. */
  keep(session: string, record?: string): void { this.#keep({ session, record }); }
  /** Whether it is written down: on a full disk it is so for as long as this runs. */
  #keep(more: z.infer<typeof Kept>): boolean {
    this.#known = { ...this.#known, ...more };
    if (this.#isLeft) return false;
    this.#isUnsaved = !this.#kept.keep(this.#known);
    return !this.#isUnsaved;
  }
}
