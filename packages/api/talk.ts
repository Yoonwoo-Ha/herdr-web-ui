import { agy } from "../agents/agy/agent.ts";
import type { Press } from "../agents/agent.ts";
import { effortsNow } from "../wire/models.ts";
import { asWords, mayRun, whoRuns } from "../agents/index.ts";
import { type AllowsChange, type Answer, type ChatKey, type ConversationChange, KEYS, type Message, type ModelChange, type Receipt, type Stop } from "../wire/v1.ts";
import { type Chats, clearing, nameOf } from "./chats.ts";
import type { Begins } from "./counts.ts";
import { bare, fills, type Held, heldIn, holds, holdsAll, isAllInSight, isRuled, madeOf, more, proposes, type Said, sameLine, shown, standAlone, tail } from "./holds.ts";
import { alike, type Look, type Questions } from "./questions.ts";
import type { Receipts, Result } from "./receipts.ts";
import { type Input, type Runtime, typable } from "./runtime.ts";
import { partsOf, skillsIn, typesRest } from "./skills.ts";
import { Turns } from "./turns.ts";

/** How long an answer may take from its first key to its last, and how long a program may take to draw what a key did. */
const ANSWER_MS = 10_000, DRAWN_MS = 1_000, TAKEN_MS = 3_000, LOOK_MS = 30;
/** So long a new agent gets until its line for messages is there, how often that is looked for, and for so many looks in a row it stands: one that starts draws more than once. */
const STARTS_MS = 60_000, STARTED_MS = 200, STANDS = 3;
/** So long a message waits where nobody knows which run of the runtime is there, as right after one has ended: whoever sent it hears of it well before they give up. */
const KNOWN_MS = 10_000;
/** So long after a stop an agent may take to put into its line what it had not begun on. */
const BACK_MS = 500;
/** A view of a command's own comes within this time, and has no line for so many looks in a row: a program that draws itself anew has it back sooner. */
const VIEW_MS = 800, STAYS_GONE = 10;
/** So many of its last rows are asked of a terminal for the beginning of a line that is higher than it, and so often again where they do not tell: a program may be drawing. herdr has no more of them. */
const STORED_LINES = 1_000, DOUBTS = 5;
/** For an agent whose line for messages cannot be read: how long it gets to take a paste in before Enter. */
const PASTE_MS = 300;
/** For so long after a dialog has come up nothing is typed: Claude passes over keys for its first 150 ms or so, lest somebody answers by accident. */
const FRESH_MS = 400;
/** On a PC so busy that a look takes seconds, time alone says nothing: so many looks it gets in any case. */
const LOOKS = 12;
/** What stops an agent is not pressed again sooner: Hermes quits at a second Ctrl+C within 2 s. */
const AGAIN_MS = 2_000;
/** So many times more it is pressed all the same where something else took it: in Claude's vim mode the list behind "/" does, and then the mode. */
const MORE = 2;
/** By so much the seconds of a turn that began after the key may be more than have passed. */
const ROUND_MS = 1_000;
/** Between the two keys of what queues a message, and of what stops an agent: until then it may have stopped at the first one, and at rest the second does something else. */
const KEY_MS = 50, STOP_MS = 150;
/** So long before and after an agent forgets the keys of the last stop none goes in: the keys, and what is asked before them, take time. */
const FORGETS_MS = { before: 500, after: 150 };
/** How long a change of the model may take, through whatever the program asks for it, and how often its terminal is read for the word that it did it. */
const CHANGE_MS = 10_000, TOLD_MS = 150, TOLD_LINES = 200;
/** So many looks in a row the line must be empty before that alone says a command was taken: "/clear" leaves nothing else to see. */
const STAYS_EMPTY = 10;
/** What works moves something on its screen within this time. */
const STILL_MS = 500;
/** So long it is tried to have an agent read what waits: of a command that has just begun Claude says only after a moment that it can go on without it, and that hint stands for the record that was read just before. */
const NOW_MS = 3_000, HINT_MS = 2_000;
/** So long an agent may take from a command that begins a new conversation until that is there, and so long after it words written for the one before are meant for the new one: whoever wrote them had asked for it. How often that is looked at. */
const CLEARS_MS = 5_000, CLEARED_MS = 30_000, CLEARING_MS = 200;
/** So long the program may take to name it once somebody has spoken there. */
const NAMED_MS = 2_000;
/** Of a message, how many had come with it, and whether it was held back already. */
interface Behind { came: number; waited: boolean }
/** Of a message that waits for that: nothing was typed yet, and nobody is told so. */
const HELD: Result = { result: "refused", why: "failed" };

/** What the line for messages holds, as `Agent.input` tells it; undefined for an agent that cannot tell. */
const line = ({ agent, screen }: Look): "empty" | "draft" | null | undefined => agent?.input?.(screen);
/** The words somebody wrote there, wrapped or not; undefined where nobody can tell, or could take them out again. */
const draftIn = (look: Look): string | undefined => line(look) === "draft" ? look.agent?.written?.(look.screen)?.replace(/\s+/g, " ") : undefined;

/** What stands in that line, as far as it is in sight. */
const typedIn = ({ agent, screen }: Look): string => agent?.typed?.(screen) ?? "";
/** Where that went, as its receipt tells it. */
type Place = Extract<Receipt, { result: "delivered" }>["place"];
const rests = ({ status }: Look["state"]): boolean => status === "idle" || status === "done";

/** The runtime was started anew: the pane that was meant is gone, and another one may have its id. */
class Anew extends Error {}

/** The one that types into the panes: one thing at a time in each, and never without having seen what it types into. */
export class Talk {
  #stopped = new Map<string, /* each time that such keys went in, as far back as its agent knows of them */ readonly number[]>();
  #pressed(pane: string): readonly number[] { return this.#stopped.get(pane) ?? []; }
  /** By pane, what was sent there in this turn, in order: an agent that is stopped may put some of it back into its line. `before` is the resting mark before a message that was delivered before the runtime reported working. */
  #said = new Map<string, { before: string | null; at: number; items: readonly Said[] }>();
  /** By pane, the conversation that a command to begin a new one was sent in, when that waited last, and in which run of the runtime. `done`: the new one that came of it, null while that has no name. `failed`: it came to nothing, as this many messages had come. */
  #clears = new Map<string, { from: string | null; at: number; run: string | undefined; done?: string | null; failed?: number }>();
  /** Those that are held back go one after the other, without holding up a stop or an answer. */
  readonly #held = new Turns();
  /** How many messages have come. */
  #came = 0;
  /** By pane, what it put back there, at which stop. */
  #put = new Map<string, { stop: string; line: Held }>();
  /** By pane, what stood there as somebody was last asked whether it may go: they were shown it as `draft`, where a run of blanks is one. */
  #asked = new Map<string, { draft: string; line: Held }>();

  /** `writes` is told of each pane that somebody writes into or stops, in the moment they do. An answer is none: with it the agent goes on with the work it has. */
  constructor(private readonly runtime: Runtime, private readonly questions: Questions, private readonly chats: Chats, private readonly receipts: Receipts, private readonly turns: Turns, private readonly writes: (pane: string) => void = () => {}, /** What tells one run of the runtime from the next, where that is known. */ private readonly run: () => string | undefined = () => undefined) {}

  /**
   * Whether something else stands where the agent has its line for messages, as a view does or a question of one; and whether
   * somebody has written into that line. null of an agent of which nobody knows the line. It throws where that cannot be seen just now.
   */
  async views(pane: string): Promise<{ view: boolean; draft?: true } | null> {
    const look = await this.questions.look(pane);
    if (!look) throw new Error(`No agent is seen in ${pane}`);
    const holds = line(look);
    return look.agent?.input === undefined ? null : { view: holds === null, ...holds === "draft" && { draft: true as const } };
  }

  /** `access` ends when the one who asks may type no more: from then on no key goes in for them. */
  answer(pane: string, given: Answer, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    return this.#once(pane, given.request, () => given.screen === undefined && !given.back ? this.#answer(pane, given, access) : this.#key(pane, given, access), begins);
  }

  /** Into the terminal at once: what works on something else puts it into its own queue. */
  message(pane: string, given: Message, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    return this.receipts.once(given.request, async () => {
      // if it is held, a pane of another run may have its id by the time it goes
      const came = ++this.#came, pinned = { ...given, run: given.run ?? this.run() };
      const tries = async (waited: boolean): Promise<Result> => {
        const since = Date.now(), result = await this.#counted(() => this.#message(pane, waited ? pinned : given, access, false, undefined, { came, waited }), begins), noted = this.#clears.get(pane);
        // it was the first one there: only now the new conversation gets a name, and nobody else has the turn until then
        if (result.result === "delivered" && noted?.done === null && !given.text.startsWith("/")) for (const end = (noted.at = Date.now()) + NAMED_MS; noted.done === null && Date.now() < end; await Bun.sleep(LOOK_MS)) {
          const current = await this.#begunWith(pane, given.text, since).catch(() => null);
          if (current !== noted.from) noted.done = current;
        }
        return result;
      };
      const first = await this.turns.take(pane, async (): Promise<{ result: Result } | { later: Promise<Result> }> => {
        // behind those that are held already
        const result = this.#held.isTaken(pane) ? HELD : await tries(false);
        if (result !== HELD) return { result };
        // its place is taken before the next one has its turn
        return { later: this.#held.take(pane, async () => {
          for (;; await Bun.sleep(CLEARING_MS)) {
            const result = await this.turns.take(pane, async (): Promise<Result> => this.#ended || access?.aborted ? { result: "refused", why: "failed" } : tries(true));
            if (result !== HELD) return result;
          }
        }) };
      });
      return "later" in first ? first.later : first.result;
    });
  }

  /**
   * What a command to begin a new conversation that was sent before it means for a message: it goes as it is, or into the
   * new one, or not yet, or not at all. One that has `waited` goes nowhere but into the one that came of that command.
   */
  async #past(pane: string, { agent, screen, state, question }: Look, { conversation }: Message, { came, waited }: Behind): Promise<"goes" | { into: string | null } | Result> {
    if (!agent?.clears) return "goes";
    const run = this.run(), noted = this.#clears.get(pane), last = noted && noted.run === run && Date.now() - noted.at < CLEARED_MS ? noted : undefined;
    // nothing waits for an agent at rest: then these are words that it has shown
    if (!rests(state) && clearing(agent, screen)) {
      if (last?.from && last.from === conversation && last.done === undefined && last.failed === undefined) last.at = Date.now();
      else {
        const current = await this.#inNow(pane), look = await this.questions.look(pane);
        // carried out meanwhile: `current` may be the new one
        if (!look || !clearing(agent, look.screen)) return HELD;
        if (conversation != null && current && current !== conversation) return { result: "refused", why: "conversation" };
        const from = current ?? last?.from;
        if (from) this.#clears.set(pane, { from, at: Date.now(), run });
      }
      return HELD;
    }
    // nobody could tell which conversation it was
    if (!last) return waited ? { result: "refused", why: "failed" } : "goes";
    if (conversation != null && conversation !== last.from) return "goes";
    // those that waited behind it are refused as the first of them was; one that is sent since then is another matter
    if (last.failed !== undefined) return came <= last.failed ? { result: "refused", why: "failed" } : "goes";
    // a question covers what waits
    if (question && Date.now() - last.at < CLEARS_MS) { last.at = Date.now(); return HELD; }
    const current = await this.#inNow(pane);
    // the one in which nobody has spoken yet is what the command made, as long as that has no name
    if (current === null && !last.done) { last.done = null; return { into: null }; }
    if (current && current === last.done) return { into: current };
    // somebody went on to another one, or back
    if (current !== undefined && (last.done || current !== last.from)) return waited ? { result: "refused", why: "conversation" } : "goes";
    // it is not there yet, or its program still names the one before for a moment
    if (Date.now() - last.at < CLEARS_MS) return HELD;
    last.failed = this.#came;
    return { result: "refused", why: "failed" };
  }

  /** The conversation that surely is in the pane, if `text` is all that was said there, and not before `since`: somebody may have gone on to another one. */
  async #begunWith(pane: string, text: string, since: number): Promise<string | null> {
    const { chat } = await this.chats.find(pane, "", true), page = chat?.sure ? await chat.records.read(chat.record) : null;
    const [first, ...more] = page?.entries.flatMap((entry) => entry.type === "user" ? [entry] : []) ?? [];
    // some records tell whole seconds alone
    return page?.before === null && first && more.length === 0 && bare(first.text).includes(bare(text)) && (first.at === null || first.at > since - 1_000) ? chat!.conversation : null;
  }

  /** The conversation that surely is in the pane; null for one in which nobody has spoken yet, undefined where that is not known. */
  async #inNow(pane: string): Promise<string | null | undefined> {
    const { unsaid, begun, chat } = await this.chats.find(pane, "", true);
    return unsaid ? null : begun ?? (chat?.sure ? chat.conversation : undefined);
  }

  /** What became of the first message that a new agent was started with: whoever sends the same one hears it, and nothing is typed for it. */
  begun(request: string, went: boolean): void {
    this.receipts.tell(request, went ? { result: "delivered" } : { result: "refused", why: "failed" });
  }

  #ended = false;
  /** Ovis ends: a first message that still waits for its agent is not sent. One that is being typed goes on to its Enter. */
  end(): void { this.#ended = true; }

  /**
   * The first message of a new agent whose command could not take it: as any other, once its line is there. Whoever sends the
   * same one waits for this. Where the agent asks something first, as whether to trust the folder, it is not sent. Until then
   * others may type there, as for the answer to that. `term`: the terminal it is meant for, as the id of a pane can be given to
   * another one while this waits. From its line on it is pinned by its program.
   */
  first(pane: string, given: Message & { agent?: string | undefined; term?: string | undefined }, access: AbortSignal, begins?: Begins): Promise<Receipt> {
    // its pane was made a moment ago, in this one, where nobody says in which
    const run = given.run ?? this.run();
    return this.receipts.once(given.request, async () => {
      let target: { program: string | undefined; conversation: string | null } | undefined;
      try {
        let stands = 0;
        for (const end = Date.now() + STARTS_MS; stands < STANDS; await Bun.sleep(STARTED_MS)) {
          if (access.aborted || this.#ended) return { result: "refused", why: "failed" };
          if (this.#isAnother(run)) return { result: "refused", why: "conversation" };
          // A launcher may give way to the agent before it names its session.
          // Once named, a gap can only be filled by that very same session.
          const found = await this.chats.find(pane, "", true).catch(() => null);
          if (found?.agent && given.agent && found.agent.id !== given.agent) return { result: "refused", why: "conversation" };
          const conversation = found?.begun ?? (found?.chat?.sure ? found.chat.conversation : null);
          if (target?.conversation) {
            if (found && ((found.program && target.program && found.program !== target.program) || (conversation && conversation !== target.conversation))) return { result: "refused", why: "conversation" };
          } else if (found?.program) {
            if (target?.program !== undefined && target.program !== found.program) stands = 0;
            target = { program: found.program, conversation };
          }
          const look = await this.questions.look(pane).catch(() => null);
          if (look?.question) return { result: "refused", why: "question" };
          if (look?.agent && given.agent && look.agent.id !== given.agent) return { result: "refused", why: "conversation" };
          const terms = given.term === undefined ? undefined : await this.runtime.read().then(({ panes }) => panes.filter(({ id }) => id === pane).map(({ term }) => term), () => null);
          if (terms && !terms.includes(given.term!)) return { result: "refused", why: "conversation" };
          const ready = look && terms !== null && (!found || look.agent === found.agent) && (!target?.conversation || conversation === target.conversation);
          stands = ready && !look.early && line(look) ? stands + 1 : 0;
          if (stands >= STANDS && !target && look?.agent) target = { program: found?.program, conversation };
          if (stands < STANDS && Date.now() > end) return { result: "refused", why: !found?.program ? "no_agent" : target?.conversation && !conversation ? "conversation" : "no_input" };
        }
      } catch { return { result: "refused", why: "failed" }; }
      const pinned = target;
      if (!pinned) return { result: "refused", why: "no_agent" };
      return this.#inTurn(pane, async () => this.#ended ? { result: "refused", why: "failed" }
        : this.#message(pane, { ...given, conversation: pinned.conversation, run }, access, false, pinned.program), begins);
    });
  }

  stop(pane: string, { request, conversation }: Stop, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    return this.#once(pane, request, () => this.#stop(pane, request, access, conversation), begins);
  }

  /** The touch row goes through the same turn and receipt as a message. A question needs its own answer. */
  key(pane: string, given: ChatKey, access?: AbortSignal): Promise<Receipt> {
    const run = given.run ?? this.run();
    return this.#once(pane, given.request, async () => {
      let pressing = false;
      try {
        if (this.#isAnother(run) || await this.chats.hasLeft(pane, given.conversation)) return { result: "refused", why: "conversation" };
        const look = await this.questions.look(pane);
        if (!look?.agent || look.agent.id !== given.agent) return { result: "refused", why: "no_agent" };
        if (look.question || look.early) return { result: "refused", why: "question" };
        access?.throwIfAborted();
        pressing = true;
        return await this.#begin(pane, { key: given.key }, access, run) ? { result: "delivered" } : { result: "refused", why: "failed" };
      } catch {
        return pressing ? { result: "unclear" } : { result: "refused", why: "failed" };
      }
    });
  }

  /** Lets the agent read what waits in its queue, as long as that cuts nothing off. Where it does, or nothing waits, nothing is pressed. */
  now(pane: string, { request }: Stop, access?: AbortSignal): Promise<Receipt> {
    return this.#once(pane, request, () => this.#now(pane, access));
  }
  async #now(pane: string, access?: AbortSignal): Promise<Result> {
    let typed = false;
    try {
      for (const until = performance.now() + NOW_MS; ; await Bun.sleep(TOLD_MS)) {
        // the screen last, as somebody may type meanwhile
        const since = performance.now(), told = await this.chats.calls(pane), look = await this.#look(pane);
        if (!look?.agent?.readsNow) return { result: "refused", why: "no_agent" };
        if (look.question) return { result: "refused", why: "question" };
        // it has read them, or writes an answer, which the keys would cut off. The chat shows whether they wait on after that
        if (told && !(told.waits && told.calls.length)) return { result: "delivered" };
        // later than that the hint may be of a command that an answer still being written has called
        const names = told?.calls ?? [], keys = performance.now() - since < HINT_MS && look.agent.readsNow(look.screen, names);
        if (keys) {
          // these words would go with them
          if (line(look) !== "empty") return { result: "refused", why: line(look) === "draft" ? "draft" : "no_input" };
          access?.throwIfAborted();
          typed = true;
          this.writes(pane);
          await this.#press(pane, keys, access);
          return { result: (await this.#see(pane, (now) => !now?.agent?.readsNow?.(now.screen, names))).seen ? "delivered" : "unclear" };
        }
        if (performance.now() > until) return { result: "refused", why: "failed" };
      }
    } catch {
      return typed ? { result: "unclear" } : { result: "refused", why: "failed" };
    }
  }

  /** For ./later.ts, that has the pane's turn already: the same message, but to nobody who is at work by now. */
  goOn(pane: string, given: Message, access?: AbortSignal): Promise<Result> { return this.#message(pane, given, access, true); }

  /** For the same: keeps the program from going on by itself once its limit is over. `enough`: it need not be about to. */
  async staysPut(pane: string, enough: boolean, access?: AbortSignal): Promise<Result> {
    let typed = false;
    try {
      const look = await this.#look(pane);
      // a dialog covers whether it is about to
      if (!look || look.question) return enough ? { result: "delivered" } : { result: "refused", why: look ? "question" : "no_agent" };
      const key = look.agent?.staysPut?.(look.screen);
      // it has gone on, or somebody kept it from that
      if (!key) return enough || rests(look.state) ? { result: "delivered" } : { result: "refused", why: "working" };
      if (line(look) !== "empty") return { result: "refused", why: line(look) === "draft" ? "draft" : "no_input" };
      typed = true;
      await this.#press(pane, key, access);
      return { result: (await this.#see(pane, (now) => !now?.agent?.staysPut?.(now.screen))).seen ? "delivered" : "unclear" };
    } catch {
      return typed ? { result: "unclear" } : enough ? { result: "delivered" } : { result: "refused", why: "failed" };
    }
  }

  #once(pane: string, request: string, act: () => Promise<Result>, begins?: Begins): Promise<Receipt> {
    return this.receipts.once(request, () => this.#inTurn(pane, act, begins));
  }
  #inTurn(pane: string, act: () => Promise<Result>, begins?: Begins): Promise<Result> {
    return this.turns.take(pane, () => this.#counted(act, begins));
  }
  async #counted(act: () => Promise<Result>, begins?: Begins): Promise<Result> {
    const ends = begins?.(), result = await act();
    ends?.(result);
    return result;
  }

  async #answer(pane: string, given: Answer, access?: AbortSignal): Promise<Result> {
    const { conversation, question: id, options, text, over } = given;
    let last: { press: Press; at: number; ends: boolean } | undefined;
    try {
      for (const end = Date.now() + ANSWER_MS; Date.now() < end; await Bun.sleep(LOOK_MS)) {
        let look = await this.questions.look(pane);
        if (look?.question?.id !== id) look = await this.questions.settled(pane);
        const question = look?.question ?? null;
        // a key of ours may have gone to what stands there now
        if (!look || question?.id !== id) return last ? { result: "unclear" } : { result: "gone", now: question };
        if (look.form) return await this.#hand(pane, look, given, access);
        // what stands there may offer choices that the card does not, as nobody could read the whole of it
        const choice = { options, text, over, many: question.many }, press = question.options.length > 0 || question.write ? look.agent?.press?.(look.screen, choice) : null;
        if (!press) break;
        // not drawn yet. A key that moves is pressed again when nothing came of it; words never are
        if (last && JSON.stringify(last.press) === JSON.stringify(press) && ("text" in press || Date.now() - last.at < DRAWN_MS)) continue;
        // the first key ends its countdown, and with that it is a new one for Claude
        if (this.questions.shownFor(id) < FRESH_MS || (last?.ends && Date.now() - last.at < FRESH_MS)) continue;
        access?.throwIfAborted();
        if (await this.chats.hasLeft(pane, conversation)) return last ? { result: "unclear" } : { result: "refused", why: "conversation" };
        // Looking up a record can take longer than the question is on screen.
        const now = await this.questions.look(pane);
        if (now?.question?.id !== id || JSON.stringify(now.agent?.press?.(now.screen, choice)) !== JSON.stringify(press)) continue;
        const still = "last" in press ? this.questions.hand(id) : null;
        const before = last;
        last = { press, at: Date.now(), ends: question.ends !== undefined };
        // from here on its like is another question, asked anew
        if (still) this.questions.writing.delete(pane);
        else if (text || over?.text) this.questions.writing.add(pane);
        if (!await this.#begin(pane, "text" in press ? { text: press.text } : { key: press.key }, access)) return before ? { result: "unclear" } : { result: "refused", why: "failed" };
        last.at = Date.now();
        if (!still) continue;
        // it is gone, or its like is asked anew: without our words or ticks. One that only is not drawn over yet stands there while the agent works
        const written = (now: Look): boolean => (Boolean(text) || question.many) && "last" in (now.agent?.press?.(now.screen, { options, text, many: question.many }) ?? {});
        const { seen, look: next } = await this.#see(pane, (now) => !now?.question || ("shows" in press ? !alike(now.question, question) : now.question.id !== still && (!alike(now.question, question) || (now.state.status === "blocked" && !written(now)))));
        // who says no may be asked why before that counts. They have not said it, and may see nothing of that any more, as on a locked phone
        const more = (now: Look | null): string | null | undefined => now?.agent?.asksMore?.(now.screen, question.options.find(({ id }) => id === options[0])?.label ?? ""), key = seen ? more(next) : undefined;
        if (key === undefined) return { result: seen ? "delivered" : "unclear" };
        if (key === null || !await this.#begin(pane, { key }, access)) return { result: "unclear" };
        return { result: (await this.#see(pane, (now) => more(now) === undefined)).seen ? "delivered" : "unclear" };
      }
    } catch {
      return last ? { result: "unclear" } : { result: "refused", why: "failed" };
    } finally { this.questions.writing.delete(pane); }
    return last ? { result: "unclear" } : { result: "refused", why: "failed" };
  }

  /** To the extension that asks, which takes it itself and says what became of it. */
  async #hand(pane: string, { form, question }: Look, given: Answer, access?: AbortSignal): Promise<Result> {
    if (await this.chats.hasLeft(pane, given.conversation)) return { result: "refused", why: "conversation" };
    access?.throwIfAborted();
    const became = await form!.answer(given, access).catch(() => "unclear" as const);
    if (became === "gone") return { result: "gone", now: (await this.questions.look(pane))?.question ?? null };
    if (became === "refused") return { result: "refused", why: "failed" };
    // who comes back to one that was answered answers it anew
    if (!given.back) this.questions.hand(question!.id);
    return { result: became };
  }

  /** Into a dialog that nobody can read: the one key, or the words, that somebody chose, while the terminal shows what they saw. Or, in one that can be read, the key that leads back. */
  async #key(pane: string, given: Answer, access?: AbortSignal): Promise<Result> {
    const { conversation, question: id, options: [key], text, screen, back } = given;
    // one letter is a key too: a program that waits for a `y` takes no paste for it
    const chosen: Input | null = key !== undefined ? KEYS.some((known) => known === key) ? { key } : null : text ? /^[!-~]$/.test(text) ? { key: text } : { text } : null;
    const stands = (now: Look | null): boolean => now?.question?.id === id && now.question.screen?.id === screen;
    let typed = false, another = false;
    try {
      const look = await this.questions.look(pane);
      if (!stands(look)) return { result: "gone", now: look?.question ?? null };
      if (look!.form) return await this.#hand(pane, look!, given, access);
      const input = !back ? chosen : look!.question!.back ? { key: look!.question!.back } : null;
      if (!input) return { result: "refused", why: "failed" };
      if (await this.chats.hasLeft(pane, conversation)) return { result: "refused", why: "conversation" };
      access?.throwIfAborted();
      if (!stands(await this.questions.look(pane))) return { result: "gone", now: null };
      typed = true;
      typed = await this.#begin(pane, input, access);
      if (!typed) return { result: "refused", why: "failed" };
      const { seen, look: now } = await this.#see(pane, (now) => !stands(now));
      another = seen && Boolean(now?.question?.screen);
      return { result: seen ? "delivered" : "unclear" };
    } catch {
      return typed ? { result: "unclear" } : { result: "refused", why: "failed" };
    } finally { if (typed && !another) this.questions.keyed(pane); }
  }

  /** `atRest`: only there. */
  async #message(pane: string, given: Message, access?: AbortSignal, atRest = false, firstProgram?: string, behind?: Behind): Promise<Result> {
    const { request, files } = given, text = typable(given.text);
    let { conversation } = given;
    let typed = false, place: Place;
    try {
      if (!await this.#isKnown(given.run, access)) return { result: "refused", why: "failed" };
      if (this.#isAnother(given.run)) return { result: "refused", why: "conversation" };
      let before = await this.#look(pane);
      const replyTo = before?.replyTo;
      const past = before && behind ? await this.#past(pane, before, given, behind) : "goes";
      if (typeof past === "object" && "result" in past) return past;
      const anew = past === "goes" ? undefined : past.into;
      if (anew !== undefined) { conversation = null; before = await this.#look(pane); }
      // A terminal-only request must not sidestep an unresolved explicit
      // resume. Keep ordinary terminal sends and lock-owned sessions working.
      if (conversation == null && before?.agent === agy && process.platform === "linux" && !this.runtime.elsewhere) {
        const running = await this.runtime.running(pane);
        if (running.processes.some(({ argv }) => argv.slice(1).some(arg => /^(?:--conversation|--resume|-r)(?:=|$)/.test(arg)))) {
          const own = await before.agent.records?.own?.(running, [], true);
          if (typeof own === "string") conversation = nameOf(own);
          else if (own && "begun" in own) conversation = nameOf(own.begun);
          else return { result: "refused", why: "conversation" };
        }
      }
      // each file on a line of its own: its path, which every agent reads, as this one takes it in by itself
      const named = files.map((line) => { const [, number = "", path = line] = /^(Image \d+: )?(.*)$/s.exec(line)!; return { number, path: (): string => before?.agent?.names?.(path) ?? path }; });
      const said = (own = text.trimEnd()): string => [own, ...named.map(({ number, path }) => number + path())].filter(Boolean).join("\n");
      // before the last look, as reading them takes a while
      const skills = await skillsIn(text, before?.agent, this.runtime, pane);
      if (skills.length > 0) before = await this.#look(pane);
      // an agent that draws itself anew has no line for a moment
      const isDrawn = (now: Look | null): boolean => !now || now.question !== null || line(now) !== null;
      if (!isDrawn(before)) before = (await this.#see(pane, isDrawn, 1)).look;
      const hasLine = isDrawn(before);
      if (before && !before.question && conversation !== undefined) {
        if (conversation === null && !firstProgram) {
          place = await this.#placeIn(pane).catch(() => undefined);
          // somebody went on to another one just now
          if (anew !== undefined && (anew === null ? (place?.after ?? null) !== null : place?.conversation !== anew)) return HELD;
        } else if (await this.chats.hasLeft(pane, conversation, "", { program: firstProgram })) return { result: "refused", why: "conversation" };
        // reading the records takes long enough for somebody to type something
        before = await this.#look(pane);
      }
      const into = conversation ?? place?.conversation ?? null;
      const hasLeft = async (said = ""): Promise<boolean> => conversation !== undefined && await this.chats.hasLeft(pane, into, said, { program: firstProgram });
      // nor is anything of theirs taken out of another one's line
      if ((given.over !== undefined || given.stop) && await hasLeft()) return { result: "refused", why: "conversation" };
      // as the agent takes it that is there now: the first look may not have known which one that is
      const goes = async (look: Look) => {
        // herdr-core knows by what the agent itself reports
        const agent = look.agent && /^\s*!/.test(text) && this.runtime.kind === "herdr" ? whoRuns(look.agent, (await this.runtime.running(pane)).processes.map(({ argv }) => argv)) : look.agent;
        if (mayRun(agent, text)) return "command";
        const told = said(asWords(agent, text.trimEnd())), [, alone] = /^\s*\/(\S+)$/.exec(told) ?? [], name = alone ?? (look.agent?.opensList === "anywhere" ? /\s\/([^\s/]+)$/.exec(told)?.[1] : undefined);
        const hasRow = name === undefined ? null : await look.agent?.hasRow?.(name, await this.runtime.running(pane), this.runtime.elsewhere !== undefined) ?? null;
        // "@src/a" last leaves the agent's list of files open, "$review" that of its skills, "see /app" that of its commands, and Enter would take one of those; behind "\" it is a new line. Behind one of its own a blank opens the next list
        const isOpen = /(?:^|\s)(?:[@$]\S*|@"[^"\n]*")$|\\$/.test(told) || (name !== alone && hasRow !== "own");
        // where nothing that can be pressed keeps it for later, Enter would have it read at once
        const words = hasRow?.startsWith("/") ? `${hasRow} ` : isOpen || hasRow === "none" ? `${told} ` : told, command = words.startsWith("/"), key = await this.#sendsBy(pane, look, command);
        return key ? { told, words, command, key, hasRow } : "working";
      };
      if (!before) return { result: "refused", why: "no_agent" };
      // The key chosen here is valid only for the question we saw before looking up the conversation.
      if (before.replyTo !== replyTo) return { result: "refused", why: "question" };
      // what is there gives way only to what can go
      const was = before, isGiven = Boolean(said()) && this.#givesWay(pane, was, given), found = await goes(was);
      if (isGiven && typeof found === "string") return { result: "refused", why: found };
      // that may take seconds, long enough for somebody to go on with it, or to begin to type
      if (!was.question) before = await this.#look(pane);
      if (hasLine && !isDrawn(before)) before = (await this.#see(pane, isDrawn, 1)).look;
      if (isGiven && before && this.#givesWay(pane, before, given)) before = await this.#clear(pane, before, access, given.run);
      if (!before) return { result: "refused", why: "no_agent" };
      if (atRest && !before.question) {
        before = await this.#still(pane, before);
        if (!before || (before.state.status === "working" && !before.state.background)) return { result: "refused", why: "working" };
      }
      if (before.question || before.early || before.replyTo !== replyTo) return { result: "refused", why: "question" };
      const { state, agent } = before, held = line(before);
      if (held === "draft") {
        const draft = draftIn(before);
        if (draft !== undefined) this.#asked.set(pane, { draft, line: heldIn(before) });
        return { result: "refused", why: "draft", draft };
      }
      const written = said();
      if (held === null || !written) return { result: "refused", why: held === null ? "no_input" : "failed" };
      const how = agent === was.agent && state.status === was.state.status ? found : await goes(before);
      if (typeof how === "string") return { result: "refused", why: how };
      const { told, words, command, key, hasRow } = how;
      if (await hasLeft() || this.#isAnother(given.run)) return { result: "refused", why: "conversation" };
      access?.throwIfAborted();
      typed = true;
      this.writes(pane);
      const prev = this.#said.get(pane);
      const sameTurn = prev !== undefined && (!rests(state) || (prev.before !== null && prev.before === state.mark));
      const prior = sameTurn ? prev.items : [];
      const note = { before: sameTurn ? prev.before : null, at: sameTurn ? prev.at : 0, items: [...prior, { request, text: words, ...told !== written && { written } }] };
      this.#said.set(pane, note);
      this.#put.delete(pane);
      this.chats.sent.set(pane, { text: words, at: Date.now() });
      const parts = partsOf(words, skills), pastes = [parts[0]!.text];
      if (!await this.#begin(pane, { text: pastes[0]! }, access, given.run)) {
        // a stop looks for all that was said in what the agent gives back
        if (this.#said.get(pane) === note) { if (prev) this.#said.set(pane, prev); else this.#said.delete(pane); }
        return { result: "refused", why: this.#isAnother(given.run) ? "conversation" : "failed" };
      }
      // Enter only where these words stand in the line: in a dialog that came up meanwhile it would be an answer
      const original = before.screen, old = shown(original, words, true), paths = named.map(({ path }) => path());
      const stands = (now: Look): boolean => {
        // behind a skill that the agent has taken any word has another look, and is no proposal of its
        if (skills.length > 0) return line(now) !== null && holdsAll(typedIn(now), pastes);
        const state = line(now);
        if (state === null) return (held === "empty" ? agent?.pasted?.(original, now.screen, words) : undefined) ?? fills(now.screen, words);
        if (state !== "draft") return held === undefined;
        // what somebody typed since the last look would go with them
        const typed = typedIn(now);
        return holds(typed, words, paths, isAllInSight(agent, now.screen)) || proposes(now.screen, typed, words)
          // somebody may write what reads like the sign of a paste
          || bare(agent?.written?.(now.screen) ?? "") === bare(words);
      };
      // of a line that is higher than the terminal the first rows have left it: that has them stored. Where nobody can tell from those, what is in sight has to do
      const isInSight = (now: Look): boolean => line(now) !== null || isRuled(now.screen);
      let doubts = 0;
      // a read that fails tells nothing either: the words are in the line by now, and whoever sent them is to hear what became of them
      const isAlone = async (): Promise<boolean> => standAlone(agent, await this.runtime.history(pane, STORED_LINES).catch(() => ""), words, paths) ?? ++doubts > DOUBTS;
      const wait = held === undefined ? PASTE_MS : agent?.entersAfter, keys = process.platform === "win32" && !this.runtime.elsewhere ? agent?.asKeys : undefined;
      if (wait) await Bun.sleep(wait);
      const ready = (now: Look | null): boolean => now !== null && now.agent === agent && now.replyTo === replyTo && !now.question && !now.early && stands(now);
      // A retry would paste twice where the program cannot tell us that its line still holds the first paste.
      const stopped = async (now: Look | null): Promise<Result> => {
        const restore = held !== undefined && now?.agent === agent && !this.#isAnother(given.run) &&
          (!into || !await hasLeft(words)) && (now !== null && (stands(now) || (now.state.mark === state.mark && !more(shown(now.screen, words), old))));
        return { result: "unclear", place, ...restore && { noEnter: true } };
      };
      const all = await typesRest(parts, pastes, before, ready, { type: (input) => this.#begin(pane, input, access, given.run), see: (wanted) => this.#see(pane, wanted, 1) });
      if (!all.seen) return await stopped(all.look);
      // words that come one by one are all there once nothing was added to them for a while
      let last = "", since = 0;
      const pasted = await this.#see(pane, async (now, from) => {
        const text = keys && now ? typedIn(now) : "";
        if (text !== last) [last, since] = [text, from];
        return now !== null && ready(now) && (!keys || from - since >= keys.after) && (isInSight(now) || await isAlone());
      }, 1, TAKEN_MS + (keys?.each ?? 0) * words.length);
      if (!pasted.seen) return await stopped(pasted.look);
      // Its record has the words as they were written, without what made words of a "!".
      // An identical paste may push the first one off screen and a quick turn may leave the mark unchanged.
      const confirm = into && !command && old.some((count) => count > 1)
        ? await this.chats.confirmation(pane, into, written, prior.map(({ text, written = text }) => written.trim())).catch(() => undefined) : undefined;
      // A conversation can change while the screen is read, or a dialog can appear during the lookup. Check both twice, the screen last.
      const mayNot = async (isIt: (now: Look | null) => boolean): Promise<Result | null> => {
        for (let at = 0; at < 2; at++) {
          if (await hasLeft(words)) return { result: "unclear", place };
          // the last look was just now, unless more was read since
          if (conversation === undefined && isInSight(pasted.look!)) break;
          const now = await this.questions.look(pane);
          if (!isIt(now)) return await stopped(now);
        }
        return null;
      };
      // Enter takes the chosen row of an open list, which is another command where it has none of this name. Where none was ever open for it, nobody can tell
      const [, name = ""] = /^\s*\/(\S+)$/.exec(words) ?? [], own = (now: Look | null): number | null => now && name ? agent?.takes?.(now.screen, name, hasRow !== null) ?? null : null;
      let wasOpen = own(pasted.look) !== null;
      const list = name && agent?.takes && (agent.opensList || hasRow === null) ? await this.#see(pane, (now) => { const rows = own(now); wasOpen ||= rows !== null; return ready(now) && Boolean(rows); }, 1, agent.opensList ? DRAWN_MS : 0) : undefined;
      if (list && !list.seen && wasOpen) return await stopped(list.look);
      const not = await mayNot((now) => ready(now) && (list?.seen ? Boolean(own(now)) : own(now) !== 0));
      if (not) return not;
      if (agent?.clears?.(words)) this.#clears.set(pane, { from: into, at: Date.now(), run: this.run() });
      // of two rows one is the added one, which is meant then: behind a blank the list lets go of both, and Enter carries that one out
      const first = hasRow === "added" && Number(own(list?.look ?? null)) > 1 ? "space" : key;
      await this.#press(pane, first, access, given.run);
      // a list that has let go of the command and left it in the line has only written it down. The key that keeps one for later does both at once, or nothing.
      // To the sign, as another command may have the same letters
      const isWritten = (now: Look | null): boolean => now !== null && ready(now) && own(now) === null && bare(typedIn(now)) === bare(words);
      if (agent?.writesDown && list?.seen && (first !== key || key === "enter") && isWritten((await this.#see(pane, (now) => !now || line(now) !== "draft" || isWritten(now), 2, DRAWN_MS)).look)) {
        const not = await mayNot(isWritten);
        if (not) return not;
        await this.#press(pane, key, access, given.run);
      }

      let empty = 0;
      const { seen, look: after } = await this.#see(pane, (now) => {
        if (!now) return command;
        const left = line(now), { status, mark } = now.state;
        empty = left === "empty" ? empty + 1 : 0;
        if (left === "draft") return false;
        // out of the line is not enough: a program that draws itself anew shows an empty one too. A turn may be over by now
        const began = mark !== state.mark && (status === "working" || (rests(state) && rests(now.state)));
        const queued = agent?.queued ? agent.queued(now.screen) > agent.queued(before.screen) : false;
        if (began || queued || (held && tail(words) && more(shown(now.screen, words, true), old))) return left !== null || command;
        // a command may leave nothing, or open something in place of the line; what the agent asks there is not its doing, unless it was called blocked before
        return command && (left === null ? status !== "blocked" || mark === state.mark : empty >= STAYS_EMPTY);
      });
      if (!seen && !(confirm && empty >= 2 && after?.agent === agent && !this.#isAnother(given.run) && await confirm())) return { result: "unclear", place };
      if (!command) {
        const current = this.#said.get(pane);
        if (current) { current.before = rests(state) && after?.state.mark === state.mark ? state.mark : null; current.at = Date.now(); }
        return { result: "delivered", place };
      }
      // a view has come where the line stays away; not where a turn begins, or the chat has a card for what is asked there
      let gone = 0;
      await this.#see(pane, (now) => {
        const left = now && line(now);
        if (!now || now.question || left === undefined || (left !== null && now.state.status === "working" && now.state.mark !== state.mark)) return true;
        gone = left === null ? gone + 1 : 0;
        return gone === STAYS_GONE;
      }, 1, VIEW_MS).catch(() => null);
      return { result: "delivered", place, ...gone === STAYS_GONE ? { opened: true } : {} };
    } catch {
      return typed ? { result: "unclear", place } : { result: "refused", why: this.#isAnother(given.run) ? "conversation" : "failed" };
    }
  }

  /** The key that sends what stands in the line: while the agent works one that keeps it for after that, where it has such; undefined where none can be pressed. */
  async #sendsBy(pane: string, { state, agent, replyTo }: Look, command: boolean): Promise<string | undefined> {
    if (replyTo) return "enter";
    const queues = state.status === "working" && !(command && agent?.queuesWords) && agent?.queueKey || "enter";
    if (typeof queues === "string") return queues;
    const knows = async (key: string): Promise<boolean> => await this.runtime.knows?.(pane, key) ?? true;
    for (const keys of await queues(await this.runtime.running(pane), this.runtime.elsewhere !== undefined)) if ((await Promise.all(keys.split(" ").map(knows))).every(Boolean)) return keys;
    return undefined;
  }

  /** Whether its line holds what `stop` put back there, or `over`. Any other words stay, or the same with other blanks: nobody may have them. */
  #givesWay(pane: string, look: Look, { stop, over }: Pick<Message, "stop" | "over">): boolean {
    const draft = look.question ? undefined : draftIn(look), put = this.#put.get(pane), asked = this.#asked.get(pane);
    if (draft === undefined) return false;
    // a server that has begun anew since it asked knows only the words that they were shown
    const now = heldIn(look), agreed = over !== undefined && (asked?.draft === over ? sameLine(asked.line, now) : over.normalize("NFC") === draft.normalize("NFC"));
    return agreed || (put !== undefined && put.stop === stop && sameLine(put.line, now));
  }

  /** Takes that out, and gives the look after it. */
  async #clear(pane: string, look: Look, access?: AbortSignal, run?: Message["run"]): Promise<Look | null> {
    // only this once: the same words later are somebody's
    this.#put.delete(pane);
    const rows = look.agent!.written!(look.screen)!.split("\n").length;
    // to an empty line both do nothing, and to a dialog neither
    for (const key of ["ctrl+u", "ctrl+k"]) for (let at = 0; at < 2 * rows; at++) await this.#press(pane, key, access, run);
    const settled = async (sign = ""): Promise<Look | null> => (await this.#see(pane, (now) => !now || now.question !== null || line(now) === "empty" || draftIn(now) === sign, 2, DRAWN_MS)).look;
    const left = await settled("!");
    if (!left || draftIn(left) !== "!") return left;
    // the sign of Codex' shell, which only this takes out
    await this.#press(pane, "backspace", access, run);
    return settled();
  }

  /** That look, or for one that nobody knows to rest another a little later; null where something moved on its screen meanwhile. */
  async #still(pane: string, look: Look | null): Promise<Look | null> {
    if (look?.state.status !== "unknown") return look;
    await Bun.sleep(STILL_MS);
    const now = await this.#look(pane);
    return now?.screen === look.screen && now.state.mark === look.state.mark ? now : null;
  }

  /** What Collie does without a question, and no other agent is told by this. */
  converse(_pane: string, { request }: ConversationChange, _access?: AbortSignal): Promise<Receipt> { return Promise.resolve({ request, result: "refused", why: "no_agent" }); }
  allow(_pane: string, { request }: AllowsChange, _access?: AbortSignal): Promise<Receipt> { return Promise.resolve({ request, result: "refused", why: "no_agent" }); }

  /** Takes another model or effort, with the program's own words at its own line, and only while it rests. */
  model(pane: string, to: ModelChange, access?: AbortSignal, begins?: Begins): Promise<Receipt> {
    return this.#once(pane, to.request, () => this.#model(pane, to, access), begins);
  }
  async #model(pane: string, to: ModelChange, access?: AbortSignal): Promise<Result> {
    let typed = false;
    try {
      const quiet = ({ state, agent }: Look): boolean => rests(state) || (state.status === "unknown" && agent?.models?.late === true);
      const ready = (now: Look | null): boolean => !now || now.question !== null || (quiet(now) && line(now) !== null);
      const agent = (await this.#look(pane))?.agent, models = agent?.models;
      if (!models) return { result: "refused", why: "no_agent" };
      // Pin the selection before asking for the list, which may take seconds.
      const into = to.conversation ?? (await this.#placeIn(pane).catch(() => undefined))?.conversation ?? null;
      const listed = await models.list(agent?.id === "codex" ? await this.chats.codexHome(pane) : undefined), runs = listed && await this.chats.runs(pane);
      // only what it lists itself
      if (!runs || !("model" in to ? listed.some(({ id }) => id === to.model) : effortsNow(listed, runs).includes(to.effort))) return { result: "refused", why: "failed" };
      const change = models.change(to, runs, listed), squeeze = (text: string | null): string => text?.replace(/\s+/g, "") ?? "";
      const told = async (): Promise<number> => (await this.runtime.history(pane, TOLD_LINES)).replace(/\s+/g, " ").split(change.done).length;
      const there = (await this.#see(pane, ready, 1)).look;
      if (there && to.stop && await this.chats.hasLeft(pane, into)) return { result: "refused", why: "conversation" };
      // the records take long enough for somebody to go on with it
      const now = there && await this.#look(pane);
      if (now && this.#givesWay(pane, now, to)) await this.#clear(pane, now, access);
      const before = await told(), wanted = "model" in to ? to.model : null, was = wanted ? await this.chats.recorded(pane) : null;
      if (was && was.conversation !== into) return { result: "refused", why: "conversation" };
      // the last look before it types
      const first = await this.#look(pane), look = await this.#still(pane, first), held = look && line(look);
      // another program may have come in its place since somebody picked this
      if (await this.chats.program(pane) !== to.program) return { result: "refused", why: "conversation" };
      if (first && !look) return { result: "refused", why: "working" };
      if (look?.agent !== agent) return { result: "refused", why: "no_agent" };
      if (look.question) return { result: "refused", why: "question" };
      if (held === "draft") return { result: "refused", why: "draft" };
      if (!quiet(look)) return { result: "refused", why: "working" };
      if (held !== "empty" || agent?.written?.(look.screen) == null) return { result: "refused", why: "no_input" };
      if (await this.chats.hasLeft(pane, into)) return { result: "refused", why: "conversation" };
      access?.throwIfAborted();
      typed = true;
      this.writes(pane);
      if (!await this.#begin(pane, { text: change.words }, access)) return { result: "refused", why: "failed" };
      // Enter only for these words and nothing else in the line of this program, while it still rests
      const still = async (): Promise<boolean> => await this.chats.program(pane) === to.program && !await this.chats.hasLeft(pane, into, change.words);
      const stands = (now: Look | null): boolean => now?.agent === agent && !now!.question && quiet(now!) && line(now!) === "draft" && squeeze(agent!.written!(now!.screen)) === squeeze(change.words);
      const { seen, look: pasted } = await this.#see(pane, stands, 1);
      if (!seen || !pasted || !await still() || !stands(await this.#still(pane, await this.#look(pane))) || !await still() || !stands(await this.#look(pane))) return { result: "unclear" };
      await this.#press(pane, "enter", access);

      let last: { press: Press; at: number } | undefined, lost = 0;
      for (let end = Date.now() + CHANGE_MS, read = 0; Date.now() < end; await Bun.sleep(LOOK_MS)) {
        if (Date.now() - read >= TOLD_MS) {
          // pi says it in place of the last time it did, but its record tells whose model it is
          const says = was && was.model !== wanted ? await this.chats.recorded(pane) : null;
          if ((says && says.conversation === was?.conversation && says.model === wanted) || await told() > before) return { result: await still() ? "delivered" : "unclear" };
          read = Date.now();
        }
        const now = await this.questions.look(pane), press = now && change.press?.(now.screen);
        // another program, or something else that waits for a person
        if (now?.agent !== agent) return { result: "unclear" };
        if (!now?.question || press) lost = 0; else if (Date.now() - (lost ||= Date.now()) >= DRAWN_MS) break;
        // what is wanted is not there: it goes back out below
        if (press?.at === "none") break;
        if (!press || !("key" in press) || (last && JSON.stringify(last.press) === JSON.stringify(press) && Date.now() - last.at < DRAWN_MS)) continue;
        if (now.question && this.questions.shownFor(now.question.id) < FRESH_MS) continue;
        // the menu may have moved meanwhile
        const again = await this.questions.look(pane);
        if (JSON.stringify(again && change.press?.(again.screen)) !== JSON.stringify(press)) continue;
        if (!await still()) return { result: "unclear" };
        last = { press, at: Date.now() };
        await this.#press(pane, press.key, access);
      }
      // what it opened and cannot go on in is closed again
      for (let tries = 0; tries < 3; tries++) {
        const now = await this.questions.look(pane);
        if (now?.agent !== agent || !change.press?.(now!.screen) || !await still()) break;
        await this.#press(pane, "esc", access);
        await Bun.sleep(DRAWN_MS / 2);
      }
      return { result: "unclear" };
    } catch {
      return typed ? { result: "unclear" } : { result: "refused", why: "failed" };
    }
  }

  async #stop(pane: string, request: string, access?: AbortSignal, conversation?: string): Promise<Result> {
    let typed = false;
    try {
      const works = (now: Look | null): boolean => (now?.state.status === "working" && !now.state.background) || now?.state.status === "unknown";
      const keys = ({ agent, screen }: Look): string | null =>
        Date.now() < (this.#pressed(pane).at(-1) ?? 0) + AGAIN_MS ? null : agent?.stop ? agent.stop(screen) : "esc";
      let look = await this.#look(pane);
      const said = this.#said.get(pane);
      // a message that began this turn may have been delivered before the runtime heard that the agent works
      if (look && !look.question && !works(look) && said?.before !== null && said?.before === look.state.mark) {
        // counted from that message, however often it is stopped
        const left = said.at + TAKEN_MS - Date.now();
        if (left > 0) look = (await this.#see(pane, (now) => !now || now.question !== null || now.state.mark !== said.before, 1, left)).look;
      }
      // the status may be behind its screen, which then shows no work any more
      if (look && !look.question && works(look) && !keys(look)) look = (await this.#see(pane, (now) => !now || now.question !== null || !works(now) || keys(now) !== null, 1)).look;
      // an agent that draws itself anew has no line for a moment: wait for it before deciding whether words stood there
      if (look && !look.question && works(look) && said && look.agent?.input && line(look) === null) {
        look = (await this.#see(pane, (now) => !now || now.question !== null || !works(now) || line(now) !== null, 1, BACK_MS)).look;
      }
      // where it asks something the same key says no
      const ends = (now: Look | null): Result | null => !now ? { result: "refused", why: "no_agent" } : now.question || now.early ? { result: "refused", why: "question" }
        : !works(now) ? { result: "delivered" } : keys(now) ? null : { result: "refused", why: "failed" };
      const ended = ends(look), stood = look && line(look);
      if (ended) return ended;
      // those of each stop, as a later one ends none of them
      for (const at of look?.agent?.forgets === undefined ? [] : this.#pressed(pane)) {
        const left = at + look!.agent!.forgets! - Date.now();
        if (left < FORGETS_MS.before && left > -FORGETS_MS.after) await Bun.sleep(left + FORGETS_MS.after);
      }
      if (await this.chats.hasLeft(pane, conversation, "", { stopping: true })) return { result: "refused", why: "conversation" };
      // that takes time, in which the turn may end: at rest the same key opens or closes something else
      look = await this.#look(pane);
      const now = ends(look);
      if (now || !look) return now ?? { result: "refused", why: "no_agent" };
      // where it draws itself anew just then, as before
      const held = line(look) ?? stood, key = keys(look)!;
      access?.throwIfAborted();
      typed = true;
      this.writes(pane);
      // one that has messages in its own queue goes on with the next at once, and nobody can tell whether it stopped
      if (!await this.#stops(pane, key, look, (now) => !works(now), access, conversation)) return { result: "unclear" };
      if (held !== "empty" || !said) return { result: "delivered" };
      const { look: after } = await this.#see(pane, (now) => now !== null && line(now) === "draft", 2, BACK_MS), put = after && draftIn(after), back = put && madeOf(put, said.items);
      if (!back) return { result: "delivered" };
      this.#put.set(pane, { stop: request, line: heldIn(after) });
      return { result: "delivered", back: back.map(({ request, text, written = text }) => ({ request, text: written })) };
    } catch {
      return typed ? { result: "unclear" } : { result: "refused", why: "failed" };
    }
  }

  /** The conversation that the pane is in and the newest entry there; undefined where its terminal does not show that for certain. */
  async #placeIn(pane: string): Promise<Place> {
    const { chat, begun } = await this.chats.find(pane, "", true);
    if (begun !== undefined) return { conversation: begun, after: null };
    return chat?.sure ? { conversation: chat.conversation, after: (await chat.records.read(chat.record))?.entries.at(-1)?.id ?? null } : undefined;
  }

  /**
   * Presses the key that stops it, and says whether it came to rest. Where a list, a record or its way of writing took that
   * key, it goes again: the agent draws on, and is still in the turn it was in, as it counts more seconds than have passed since
   * or, where it counts none, neither said since that it was stopped nor counted less. At rest that key would do something else,
   * and in the turn after stop what nobody meant: so only what was read a while after the key had gone in tells.
   */
  async #stops(pane: string, key: string, { agent, screen }: Look, isOver: (now: Look | null) => boolean, access?: AbortSignal, conversation?: string): Promise<boolean> {
    const first = Date.now();
    let last = screen, isNext = false;
    for (let more = agent?.turn ? MORE : 0; ; more--) {
      access?.throwIfAborted();
      if (more < MORE && agent?.turn && await this.chats.hasLeft(pane, conversation, "", { stopping: true })) return false;
      const earlier = this.#pressed(pane).filter((at) => Date.now() - at < (agent?.forgets ?? 0) + FORGETS_MS.after), begun = Date.now();
      this.#stopped.set(pane, [...earlier, begun]);
      const [one, ...others] = key.split(" ");
      await this.#press(pane, one!, access);
      for (const next of others) {
        await Bun.sleep(STOP_MS);
        const now = await this.questions.look(pane);
        // at rest, and where it asks something by now, that one would do something else
        if (isOver(now) || now?.question || now?.early) break;
        await this.#press(pane, next, access);
      }
      // on a PC that is slow for a moment both a key and a look can take long
      const pressed = Date.now();
      this.#stopped.set(pane, [...earlier, begun, pressed]);
      let over = 0, draws = 0;
      await this.#see(pane, (now, from) => {
        over = isOver(now) ? over + 1 : 0;
        if (more > 0 && over === 0 && now && !now.question && !now.early && now.screen !== last) {
          const was = agent!.turn!(last), { seconds, stops, open } = agent!.turn!(now.screen), counted = seconds === null ? null : seconds * 1_000 - (Date.now() - first);
          // closing a list or view can bring an earlier turn's stop back into sight, so count stops anew after it
          isNext ||= (!(was.open && !open) && stops > was.stops) || (counted !== null && counted <= 0);
          last = now.screen;
          if (from - pressed >= DRAWN_MS && (counted === null ? !isNext : counted > ROUND_MS)) draws++;
        }
        return over === 2 || draws === 2;
      }, 1);
      if (over === 2) return true;
      if (draws < 2) return false;
    }
  }

  /** Whether the runtime was started anew since `run`: the pane that was meant is gone, and another one may have its id. */
  #isAnother(run: string | undefined): boolean { return run !== undefined && (this.run() ?? run) !== run; }
  /** Waits until it is known which run is there now, for what was written in `run`; false where that stays unknown. */
  async #isKnown(run: string | undefined, access?: AbortSignal): Promise<boolean> {
    for (const end = Date.now() + KNOWN_MS; run !== undefined && this.run() === undefined; await Bun.sleep(STARTED_MS)) if (Date.now() > end || access?.aborted || this.#ended) return false;
    return true;
  }
  /** For the runtime to call right before a key goes in, as each look before that takes time. One that nobody knows by then may be another one. */
  #staysIn(run: string | undefined): () => void { return () => { if (run !== undefined && this.run() !== run) throw new Anew(); }; }

  /** Types at once; false where the access ended while this waited for the runtime, or that was started anew, and nothing was typed. */
  async #begin(pane: string, input: Input, access?: AbortSignal, run?: string): Promise<boolean> {
    try { await this.runtime.type(pane, input, access, this.#staysIn(run)); return true; } catch (error) {
      if ((access?.aborted && error === access.reason) || error instanceof Anew) return false;
      throw error;
    }
  }

  /** One key, or two parted by a space. */
  async #press(pane: string, keys: string, access?: AbortSignal, run?: string): Promise<void> {
    for (const [at, key] of keys.split(" ").entries()) {
      // two Esc that come together are one key to a program that waits for the rest of one, as OpenCode does for 20 ms
      if (at > 0) await Bun.sleep(KEY_MS);
      access?.throwIfAborted();
      await this.runtime.type(pane, { key }, access, this.#staysIn(run));
    }
  }

  /** What is there now. A dialog that was answered just now is gone a moment before the status says so. */
  async #look(pane: string): Promise<Look | null> {
    let look = await this.questions.look(pane);
    if (look?.early) ({ look } = await this.#see(pane, (now) => !now?.early, 1));
    return look?.question?.options.length === 0 ? await this.questions.settled(pane) : look;
  }

  /** Looks until the pane shows what is wanted, twice in a row, as a program that draws itself anew shows anything for a moment. `from`: when that look began. */
  async #see(pane: string, wanted: (look: Look | null, from: number) => boolean | Promise<boolean>, wantedTimes = 2, ms = TAKEN_MS): Promise<{ seen: boolean; look: Look | null }> {
    for (let looks = 1, times = 0, end = Date.now() + ms; ; looks++) {
      const from = Date.now(), look = await this.questions.look(pane);
      times = await wanted(look, from) ? times + 1 : 0;
      if (times === wantedTimes) return { seen: true, look };
      if (Date.now() >= end && looks >= LOOKS) return { seen: false, look };
      await Bun.sleep(LOOK_MS);
    }
  }
}
