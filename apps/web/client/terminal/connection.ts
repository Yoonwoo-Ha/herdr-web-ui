import { joined, unpacker } from "../../../../packages/wire/unpack.ts";
import { type TerminalQuery, TerminalWord, type ViewerWord } from "../../../../packages/wire/v1.ts";
import { uuid } from "../outbox.ts";
import { openSocket } from "../way.ts";

export interface Grid { columns: number; rows: number }
export const same = (a: Grid | null, b: Grid | null): boolean => a?.columns === b?.columns && a?.rows === b?.rows;

/** Where what the PC tells is shown. Each says when that is done. */
export interface Screen {
  /** A whole screen in place of the one before, in one step. `whose`: the terminal has this size because it is wanted here, or by another program, which alone can change it. `kept`: only its size is new, and the lines above it stay. */
  show(grid: Grid, whose: "yours" | "theirs" | null, bytes: Uint8Array, kept: boolean): Promise<void>;
  print(bytes: Uint8Array): Promise<void>;
  /** The terminal was asked for another size: what its program draws next is all of its screen. */
  resized(): void;
}

/** What a person is told of the connection. */
export interface Line {
  state: "opening" | "live" | "lost" | "exited" | "gone" | "taken" | /** For a reason that only a newer PC knows. */ "ended";
  /** Since when what it shows is not known here, over all tries: Infinity while it is. */
  since: number;
  /** Why the PC cannot open it, as it says that in English, until it does. */
  problem: string | null;
  /** Typed here, and not there: there is no connection, or whether it goes in now is left to the person. */
  held: string | null;
  /** Among it is an answer that the screen does not show: that is for a question only, and what has none in it for no question. */
  secret: boolean;
  /** Sent just before the PC forgot this viewer, as when its Ovis starts anew: it may be typed or not. */
  unsure: string | null;
  /** Whether this device may type into it, and not only look. */
  types: boolean;
  /** What shows is what the terminal shows now: after a lost connection what was missed comes a moment later. */
  caught: boolean;
  /** Input still waiting for the PC to count it. Never copy its contents into a notice. */
  confirming: boolean;
}

/** The `n`th thing that was typed. `went`: it was sent on this connection, and may have arrived. `blind`: the terminal asked for a password by the time the line was back, and this may be it. `unsafe`: it was typed or went out behind an Enter of a shell before a loss was said, or as the screen asked for what it hides, and may be one too. */
interface Typed { n: number; bytes: Uint8Array<ArrayBuffer>; at: number; secret: boolean; went: boolean; blind?: boolean; unsafe?: boolean; /** No agent ran there as it was typed. */ shell?: boolean }

/** After a gap this short, what was typed in it still means what it did, and goes out by itself, but for an Enter: that sets to work what nobody has looked at since. */
const SAME_MOMENT_MS = 10_000;
/** So long after what waits was shown, a key is pressed by somebody who has seen it. */
const SEEN_MS = 1_000;
/** The PC says at once what it typed. One this quiet is gone, though the browser may not have noticed. */
const QUIET_MS = 5_000;
/** Somebody who only looks would take a dead connection for a program that says nothing: after so long the PC is asked, and one that is there answers before what shows is from long ago. */
const ASK_MS = 7_000, SEE_MS = 2_000;
/** A page put away for so long comes back to a connection that may be dead. */
const AWAY_MS = 5_000;
/** One that is looked at has heard of the PC by then, or given it up: else the machine slept, which no browser says. */
const SLEPT_MS = ASK_MS + SEE_MS + QUIET_MS;
/** So long, once the PC is there, what waits for its screen and its list does so unseen. */
const TOLD_MS = 5_000;
/** An agent that gets an Enter in one go with a text takes it for one more line of that: so far apart it knows it for one. */
const APART_MS = 150;
/** What is waited after each loss in a row. A line that had shown its screen for so long is lost by itself; one that drops sooner drops again. */
const RETRY_MS = [0, 500, 1_000, 2_000, 4_000], STANDS_MS = 10_000;
/** What is over sooner is said to nobody: a PC that is busy answers late for a moment, and what stands there stays as it is. */
export const SAY_MS = 3_000;
/** So long the line that somebody comes back to is asked before a new one is opened: one that is dead answers never. */
const BACK_MS = 1_000;
/** Somebody looks at this page, and at no other window. A page that is shown again has its focus a moment after that. */
export const isHere = (): boolean => !document.hidden && document.hasFocus();
/** Somebody who comes to it. */
const COMES = ["focus", "pointerdown"] as const;
/** The PC sends 256 KiB ahead of what it was told is shown. */
const TELL_BYTES = 64 * 1024, TELL_MS = 100;

/**
 * One terminal of a PC, over every connection it takes to show it. A lost one goes on where it was: the PC counts the
 * bytes it typed and the frames shown here, so nothing is typed twice and nothing flickers. What was typed without one is
 * typed once the screen of now is here, or left to the person.
 */
export class TerminalConnection {
  readonly #viewer = uuid();
  #socket: WebSocket | null = null;
  /** The PC has said its first word on this connection: what it is told before that would come out of turn. */
  #greeted = false;
  #console = false;
  #line: Line = { state: "opening", since: Date.now(), problem: null, held: null, secret: false, unsure: null, types: true, caught: false, confirming: false };
  #changed = new Set<() => void>();
  #closed = false;

  /** When the PC last said something. */
  #spoke = 0;
  /** When what stands here was last known to be what the terminal shows, and what was asked there then: whoever types has seen no other question. */
  fresh: number;
  #question: string | null = null;
  /** What waits is for whatever the terminal shows now: it was typed before the first screen of all, or what it follows has just gone in. */
  #meant: boolean;
  /** How many frames had come as a quiet PC was asked. With none since, what waits was typed on what the terminal shows. */
  #stood = -1;
  /** What waits for the screen of now is not to go out by itself: it is long ago, or came after something that may be typed or not. */
  #late = false;
  /** Until then nobody is told that it waits: the screen and the list of the PC mostly come in a moment. */
  #by = 0;
  #deciding: ReturnType<typeof setTimeout> | undefined;
  /** Before then nothing goes after what has gone last, as one of the two is an Enter for an agent. */
  #apart = 0;
  #asking = setInterval(() => {
    if (this.#slept() || document.hidden || this.#line.state !== "live" || this.#quiet !== undefined || Date.now() - this.#spoke < ASK_MS) return;
    this.#ask();
    this.#listen();
  }, SEE_MS);

  /** What the PC knows its counts by. */
  #mark: string | undefined;
  /** What was shown is gone: all of it is to come again. */
  #blank = false;
  /** Frames that came, and those shown. */
  #came = 0;
  #shown = 0;
  /** counts of an older whole screen are none of this one's */
  #round = 0;
  #untold = 0;
  /** Settles once the last of them is. */
  #drawn: Promise<void> = Promise.resolve();
  /** What says that all that was missed has come: a whole new screen, or the answer to a question asked after it. */
  #missed: "screen" | "answer" = "screen";
  #telling: ReturnType<typeof setTimeout> | undefined;
  /** Reads what the PC has packed on this connection. */
  #unpack = (bytes: Uint8Array): Uint8Array => bytes;
  /** A screen that is on its way. */
  #whole: { grid: Grid; whose: "yours" | "theirs" | null; kept: boolean; parts: Uint8Array[] } | null = null;

  /** Bytes the PC has said to have typed, and what came after them. */
  #typed = 0;
  #confirming: ReturnType<typeof setTimeout> | undefined;
  /** An Enter went out: what it began may ask for a password, and nothing tells for certain that it does not. */
  #entered = false;
  #typing: Typed[] = [];
  /** What the person is asked about, in the order in which it was typed. */
  #held: Typed[] = [];
  #count = 0;
  /** Since when they see it so. */
  #seen = 0;
  #quiet: ReturnType<typeof setTimeout> | undefined;
  /** One word at a time is timed: when it went out, and how many bytes its answer counts at least. */
  #asked: { at: number; bytes: number } | undefined;
  #takes: number | undefined;
  /** The size of the last whole screen, which this viewer has made (`yours`) or somebody else. `asked`: that of this window was asked for since. */
  #has: { grid: Grid; yours: boolean; asked?: true } | undefined;

  /** null: somebody here gave the size back. */
  #fit: "always" | "alone" | null;
  /** How often somebody here has said otherwise. `told`: what of the size the PC was told on this connection, or with its address. */
  #wish = 0;
  #told: { wish: number; grid: Grid };
  #tries = 0;
  /** Since when this connection shows what the terminal shows. */
  #stands: number | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #returning: ReturnType<typeof setTimeout> | undefined;
  #take = false;
  #hidden = 0;
  /** The PC was told that nobody is here. */
  #behind = false;
  #looks: ViewerWord | undefined;

  /**
   * `url`: the pane's socket. `fit`: whether the terminal is to have `grid` also while others look at it. `pane`: whether an agent runs
   * there, whether the screen asks for something that it `hides`, and which `question` its agent waits with; undefined while nobody can
   * say. `left`: when it showed what stands here already.
   */
  constructor(private readonly url: string, private readonly screen: Screen, private grid: Grid, private readonly history: number, fit: "always" | "alone", private readonly pane: { hasAgent: () => boolean; hides: () => boolean; question: () => string | null | undefined }, left?: number) {
    this.fresh = left ?? Date.now();
    this.#meant = Date.now() - this.fresh <= SAME_MOMENT_MS;
    this.#fit = fit;
    this.#told = { wish: 0, grid };
    window.addEventListener("online", this.#back);
    document.addEventListener("visibilitychange", this.#look);
    for (const comes of COMES) window.addEventListener(comes, this.#front);
    this.#connect();
  }

  readonly line = (): Line => this.#line;
  /** How long a word to the PC and back takes, in milliseconds; undefined until one has. */
  readonly roundTrip = (): number | undefined => this.#takes;
  /** It is a console of Windows, which has a word of its own for Ctrl+Enter (packages/terminal/keys.ts). Until the PC has said so on this connection nobody knows: it may run something else by now. */
  readonly isConsole = (): boolean => this.#greeted && this.#console;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** `secret`: an answer the screen does not show, so no word of it is shown here either. `whole`: a line that is sent, and not written there. false: it goes nowhere. */
  type(bytes: Uint8Array<ArrayBuffer>, secret: boolean, whole = false): boolean {
    this.#doubt();
    const { state, types } = this.#line, goes = this.#goes(), mouse = isMouse(bytes), stops = this.#stops(bytes), ends = stops && this.#isThere();
    // there is nobody to type it to, and the screen says so; and where the mouse was is worth nothing later
    if (this.#closed || !bytes.length || !types || state === "exited" || state === "gone" || state === "taken" || state === "ended" || (mouse && !goes)) return false;
    const typed: Typed = { n: ++this.#count, bytes, at: Date.now(), secret, went: false, shell: !this.pane.hasAgent(), unsafe: state === "live" && this.#mayBeSecret() };
    // whoever stops what runs there decides again on what was still to go in, as to an agent one line goes after the other
    if (ends) {
      this.#held = inOrder(this.#typing.filter(({ went }) => !went), this.#held);
      this.#typing = this.#typing.filter(({ went }) => went);
    }
    // what was typed ahead goes with the program that is stopped, as in any terminal; what was written to an agent does not. And where only
    // Enters wait, and the person has seen that, this is what they do instead: they press it now, or write on
    if (!mouse && ((stops && !this.pane.hasAgent()) || (goes && !whole && Date.now() - this.#seen > SEEN_MS && this.#held.every((one) => this.#enters(one.bytes) || (stops && this.#stops(one.bytes)))))) this.#held = [];
    // what the person has not decided on yet goes before it. But a program can be stopped at any time, and an answer is for the question that stands there now
    if (this.#held.length && !mouse && !stops && !(goes && secret && !this.#held.some((one) => one.secret))) this.#held.push(typed);
    else {
      this.#typing.push(typed);
      if (goes || ends) this.#send(typed); else this.#decide();
    }
    this.#show(this.#waiting());
    return true;
  }
  /** Ctrl+C, Ctrl+Z, Ctrl+\, and to an agent Esc: what somebody presses to stop what runs there. In an editor Esc belongs to what is written. */
  #stops = (bytes: Uint8Array): boolean => bytes.length === 1 && ([0x03, 0x1a, 0x1c].includes(bytes[0]!) || (bytes[0] === 0x1b && this.pane.hasAgent()));
  /** Nothing but Enter. With Shift or Alt it is one more line of what is written, and so is Ctrl+J to an agent. */
  #enters = (bytes: Uint8Array): boolean => PLAIN.test(LATIN1.decode(bytes)) && !(this.pane.hasAgent() && bytes.includes(0x0a));

  /** What stands here is what the terminal shows. */
  #isThere = (): boolean => this.#line.state === "live" && this.#line.caught;
  /** What is typed goes out at once. While something still waits for the screen of now it waits behind that. */
  #goes = (): boolean => this.#isThere() && this.#typing.every(({ went }) => went);
  /** A PC that has said nothing for so long may be gone, and what stands here be from long ago: nothing goes to it before it has said another word. */
  #doubt(): void {
    if (this.#slept() || !this.#isThere() || Date.now() - this.fresh <= SAME_MOMENT_MS) return;
    this.#asksFirst();
  }
  /** Nothing goes to the PC before it has said that it is there. */
  #asksFirst(): void {
    this.#stood = this.#came;
    this.#missed = "answer";
    this.#late = false;
    this.#by = Date.now() + TOLD_MS;
    this.#show({ caught: false });
    this.#ask();
    this.#listen();
  }
  /** Whether the machine slept, which no browser says: neither this connection nor the list of the PC is what it was then, and all that a net that is back begins anew is to. */
  #slept(): boolean {
    if (!this.#isThere() || document.hidden || Date.now() - this.fresh <= SLEPT_MS) return false;
    window.dispatchEvent(new Event("online"));
    return true;
  }
  /**
   * What was typed while the screen of now was not here goes out once it is, in its order and up to the first Enter: that sets
   * to work what nobody has looked at since, and is left to the person with all that came after it. Nothing of it goes out by
   * itself where it is `#late`, where it would answer a question that whoever typed it has not seen, and an answer that no
   * screen shows: that is for the question it was given to. What stops a program waits for none of it.
   */
  #decide = (): void => {
    clearTimeout(this.#deciding);
    // on a line that is not greeted yet that waits for the greeting
    if (this.#line.state !== "live" || !this.#greeted) return;
    const { caught } = this.#line, same = caught && this.#stood === this.#came, hasAgent = this.pane.hasAgent(), asks = !same && this.pane.hides(), stops = ({ bytes }: Typed): boolean => this.#stops(bytes);
    // it may be the password that a shell asks for by now
    if (caught && asks && !hasAgent) for (const one of [...this.#typing, ...this.#held]) one.blind = true;
    // that is pressed again where nothing seems to happen: more than one at once would end what the first one stops
    let waits = this.#typing.filter((one, n, all) => !one.went && !(stops(one) && all.some(({ bytes }, m) => m > n && String(bytes) === String(one.bytes))));
    if (!waits.length) return this.#show(this.#waiting());
    // in a shell what was typed ahead goes with the program that is stopped, and to an agent the line that it empties at a Ctrl+C: not where the Enter of that line is held
    const last = waits.findLastIndex((one) => hasAgent ? !this.#held.length && String(one.bytes) === "3" : stops(one)), sent = hasAgent ? waits.findLastIndex(({ bytes }, n) => n < last && this.#enters(bytes)) : -1;
    waits = waits.filter((one, n) => n > last || n <= sent || stops(one));
    const question = same ? null : caught ? this.pane.question() : undefined, isOpen = question === undefined && !this.#late && Date.now() < this.#by;
    const isNew = question !== null && (question === undefined || question !== this.#question), hides = asks || (!same && waits.some(({ secret }) => secret));
    const [goes, left] = isOpen || isNew || hides ? [[], waits] : same || this.#meant ? [waits, []] : atEnter(waits);
    // the one word of a PC that was only quiet, and may be gone, is all that a stop waits for
    const now = !isOpen || caught || this.#stood < 0 ? left.filter((one) => stops(one) && Date.now() - one.at <= SAME_MOMENT_MS) : [], stays = left.filter((one) => !now.includes(one));
    // an Enter goes to an agent by itself, though not where a password is asked: no agent reads that. It is for what the terminal shows then, which is the text before it by that time.
    // But one key answers a question, and the next one may be there then: its Enter goes with it
    const enters = goes.map(({ bytes }, n) => hasAgent && !this.pane.hides() && this.#enters(bytes) && !(n === 1 && goes[0]!.bytes.length === 1 && this.pane.question())), until = performance.now() < this.#apart ? 0 : enters.findIndex((one, n) => n > 0 && (one || enters[n - 1])), next = until < 0 ? [] : goes.splice(until);
    if (next.length) this.#meant = true;
    if (next.length && goes.length) this.#apart = performance.now() + APART_MS;
    goes.push(...now);
    this.#typing = [...this.#typing.filter(({ went }) => went), ...goes, ...next, ...isOpen ? stays : []];
    if (next.length || (isOpen && stays.length)) this.#deciding = setTimeout(() => {
      // the machine may have slept since
      this.#doubt();
      this.#decide();
    }, next.length ? this.#apart - performance.now() : 100);
    for (const typed of goes) this.#send(typed);
    if (isOpen) {
      if (stays.length) this.#waitForInput();
      return;
    }
    this.#held = inOrder(stays, this.#held);
    if (!this.#typing.length) this.#stopConfirming();
    this.#show(this.#waiting());
  };

  /** What was held goes out now, or is dropped. */
  settle(send: boolean): void {
    this.#doubt();
    const held = this.#held;
    this.#held = [];
    if (send) {
      // they have seen where it goes, and what is asked there
      if (this.#isThere()) {
        this.#stood = this.#came;
        this.#late = false;
        this.#question = this.pane.question() ?? this.#question;
      }
      this.#typing.push(...held.map((one) => ({ ...one, n: ++this.#count, at: Date.now(), went: false })));
      this.#decide();
    }
    this.#show(this.#waiting());
  }
  /** The person has looked whether it was typed. */
  sure(): void { this.#show({ unsure: null }); }

  /** The terminal is to have this size, from now on and on every connection. */
  size(grid: Grid): void {
    this.grid = grid;
    this.#fit = "always";
    this.#wish++;
    this.#sized();
    if (this.#has) this.#has.asked = true;
  }
  /** The terminal is to have the size it has without this viewer. */
  own(): void {
    this.#fit = null;
    this.#wish++;
    this.#sized();
  }
  /** Nobody uses it here now: the size it has is for who looks on the PC, as soon as somebody does. */
  alone(): void {
    this.#fit = "alone";
    this.#wish++;
    this.#sized();
  }
  /** Somebody pressed the mouse there: a terminal that somebody else gave another size has that of this window again, as with a key. A program that asks for no mouse is not told of it, and so nor is the PC. */
  pressed(): void { if (this.#fit === "always" && this.#has && !this.#has.asked && !same(this.#has.grid, this.grid)) this.size(this.grid); }
  /** What this viewer has room for. The terminal gets it where it has its size from here. */
  room(grid: Grid): void {
    this.grid = grid;
    this.#sized();
  }
  /** How the terminal looks here, for a program that asks. */
  looks(looks: Extract<ViewerWord, { type: "looks" }>): void {
    if (JSON.stringify(looks) === JSON.stringify(this.#looks)) return;
    this.#looks = looks;
    this.#say(looks);
  }

  /** What was shown is lost, as its engine began anew: the whole screen is to come once more. */
  again(): void {
    this.#blank = true;
    this.#back();
  }
  /** Opens it again, also from whoever has it now. */
  reopen(): void {
    this.#take = this.#line.state === "taken";
    this.#tries = 0;
    this.#show({ state: "opening", since: Date.now() });
    this.#connect();
  }

  /**
   * Says what is typed here and not there, as a text to write on. Without an agent only up to an Enter: a password may stand
   * behind that. `unsure` hears later of what had gone out where the PC never says that it arrived, as the line may have been dead already: null where
   * something had, but nothing that is no password for certain.
   */
  close(unsure?: (text: string | null) => void): string {
    const { state } = this.#line, isLive = state === "live", hasAgent = this.pane.hasAgent(), socket = this.#socket, keys = this.#typing.filter(({ bytes }) => !isMouse(bytes)), went = keys.filter((one) => one.went);
    const said = (typed: readonly Typed[]): readonly Typed[] => hasAgent && !typed.some(({ shell }) => shell) ? typed : atEnter(typed)[0], isPlain = ({ secret, blind }: Typed): boolean => !secret && blind !== true;
    /** What went out and was not told of as arrived, with what was written on behind it. */
    const tell = (left: readonly Typed[]): void => {
      if (!unsure || left.length === 0) return;
      // whatever stands behind what may be a password may be the rest of it
      const safe = said(left), n = safe.findIndex((one) => !isPlain(one) || one.unsafe === true), kept = n < 0 ? safe : safe.slice(0, n), text = asText(kept.map(({ bytes }) => bytes));
      if (text.trim()) unsure(text);
      const rest = LATIN1.decode(joined(left.map(({ bytes }) => bytes))).slice(kept.reduce((sum, { bytes }) => sum + bytes.length, 0));
      if (rest.replace(ENTER, (all: string, enter?: string) => enter === undefined ? all : "").trim() || (!text.trim() && rest)) unsure(null);
    };
    this.#closed = true;
    clearInterval(this.#asking);
    window.removeEventListener("online", this.#back);
    document.removeEventListener("visibilitychange", this.#look);
    for (const comes of COMES) window.removeEventListener(comes, this.#front);
    for (const timer of [this.#retry, this.#returning, this.#quiet, this.#telling, this.#deciding, this.#confirming]) clearTimeout(timer);
    // on a line that is known to be gone all of it is one text again; on one that seems to be there the PC may still tell
    const lost = !isLive && went.length > 0 && (state === "lost" || state === "opening"), all = lost ? [] : inOrder(isLive ? keys.filter((one) => !one.went) : keys, this.#held);
    this.#typing = went;
    if (isLive && unsure && socket && went.length > 0) this.#hearsOn(socket, () => { tell(this.#typing); });
    else socket?.close(1000);
    if (lost) tell(inOrder(keys, this.#held));
    // where the line was greeted anew, what had gone out before stands as not sent again, and may be a password still
    const back = said(all), n = back.findIndex((one) => one.unsafe === true);
    if (n >= 0 && (isLive || state === "lost" || state === "opening")) unsure?.(null);
    return asText((n < 0 ? back : back.slice(0, n)).filter(isPlain).map(({ bytes }) => bytes));
  }
  /** Nothing goes out any more and nothing is shown: until the PC has said that all arrived or that the terminal has ended, or is gone, or was quiet for too long. */
  #hearsOn(socket: WebSocket, over: () => void): void {
    const ends = (): void => {
      clearTimeout(waits);
      socket.onmessage = socket.onclose = null;
      socket.close(1000);
      over();
    }, waits = setTimeout(ends, QUIET_MS);
    socket.onclose = ends;
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      const word = typeof data === "string" ? TerminalWord.safeParse(JSON.parse(data)).data : undefined;
      // to one that has ended nothing can arrive, and no line was lost
      if (word?.type === "end") this.#typing = [];
      if (word?.type === "typed") this.#hasTyped(word.bytes);
      // one that took the place of a silent line says with its greeting what came over that, and more will not
      if (word?.type === "here") { this.#hasTyped(word.typed ?? 0); return ends(); }
      if (this.#typing.length === 0) ends();
    };
  }

  /** `unsaid`: the one before has not answered yet, and that it is lost is not known. */
  #connect(unsaid = false): void {
    clearTimeout(this.#retry);
    clearTimeout(this.#returning);
    this.#heard();
    // a new one takes its place: until that is greeted there is none
    if (unsaid) this.#blind(); else this.#cut();
    const { columns, rows } = this.grid;
    this.#behind = !isHere();
    const asked = {
      viewer: this.#viewer, columns: String(columns), rows: String(rows), history: String(this.history), wish: String(this.#wish), packed: "1", company: "1", ...this.#fit ? { fit: this.#fit } : {}, ...this.#behind ? { behind: "1" as const } : {},
      ...this.#mark === undefined ? {} : { mark: this.#mark }, ...this.#blank ? {} : { seen: String(this.#came) }, ...this.#take ? { take: "1" as const } : {},
    } satisfies TerminalQuery;
    const socket = openSocket(`${this.url}?${new URLSearchParams(asked)}`), before = this.#socket;
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    this.#stands = undefined;
    this.#greeted = false;
    this.#asked = undefined;
    this.#told = { wish: this.#wish, grid: this.grid };
    before?.close();
    // one that never answers is given up like one that fell silent
    this.#listen(2 * QUIET_MS);
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => { if (this.#socket === socket) this.#hear(data); };
    socket.onclose = () => this.#lost(socket);
  }

  /** What was typed while the line was asked has gone nowhere, and is seen once that is lost. What went before it may be there. */
  #tellLeft(): void {
    const left = inOrder(this.#typing.filter(({ went }) => !went), this.#held);
    this.#show({ held: this.#words(left), secret: left.some(({ secret, blind }) => secret || blind === true) });
  }
  /** What waits from here on was typed on what showed last. */
  #blind(): void { this.#meant = false; this.#stood = -1; }
  #cut(since = Date.now()): void {
    if (this.#line.state !== "live") return;
    this.#blind();
    clearTimeout(this.#confirming);
    this.#confirming = undefined;
    const asked = !this.#line.caught;
    this.#show({ state: "lost", since: Math.min(since, this.#line.since), confirming: false });
    if (asked) this.#tellLeft();
  }
  #lost(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    if (Date.now() - (this.#stands ?? Infinity) >= STANDS_MS) this.#tries = 0;
    this.#socket = null;
    this.#greeted = false;
    socket.close();
    this.#heard();
    const { state } = this.#line;
    if (this.#closed || state === "exited" || state === "gone" || state === "taken" || state === "ended") return;
    this.#cut();
    this.#retry = setTimeout(() => this.#connect(), RETRY_MS[Math.min(this.#tries++, RETRY_MS.length - 1)]);
  }

  #back = (): void => {
    const { state } = this.#line;
    if (state !== "live" && state !== "lost" && state !== "opening") return;
    this.#tries = 0;
    this.#connect();
  };
  #front = (): void => {
    if (this.#behind && this.#say({ type: "front" })) this.#behind = false;
  };
  #look = (): void => {
    if (document.hidden) { this.#hidden = Date.now(); return; }
    if (this.#socket && this.#socket.readyState >= WebSocket.CLOSING) return this.#back();
    if (Date.now() - this.#hidden <= AWAY_MS && this.#line.state === "live") return;
    if (!this.#isThere()) return this.#back();
    // it is mostly well, and is asked: only where it says nothing a new one is opened, and only where that says nothing either it is lost
    const since = Date.now(), waits = (): boolean => this.#line.state === "live" && !this.#line.caught;
    this.#asksFirst();
    clearTimeout(this.#returning);
    this.#returning = setTimeout(() => {
      if (!waits()) return;
      this.#connect(true);
      this.#returning = setTimeout(() => {
        if (waits() && !this.#greeted) this.#cut(since);
      }, SAY_MS - BACK_MS);
    }, BACK_MS);
  };

  #hear(data: string | ArrayBuffer): void {
    // what was on its way as the machine fell asleep says nothing of now
    if (this.#slept()) return;
    this.#spoke = Date.now();
    if (this.#isThere()) this.#see();
    if (typeof data !== "string") return this.#print(this.#unpack(new Uint8Array(data)));
    const word = TerminalWord.safeParse(JSON.parse(data)).data;
    if (word?.type === "here") return this.#here(word);
    if (word?.type === "typed") {
      if (this.#asked && word.bytes >= this.#asked.bytes) {
        const now = performance.now() - this.#asked.at;
        // longer it was no line, but a page or a PC that slept
        if (now < QUIET_MS) this.#takes = this.#takes === undefined ? now : this.#takes + (now - this.#takes) / 8;
        this.#asked = undefined;
      }
      this.#hasTyped(word.bytes);
      this.#heard();
      if (this.#typing.some(({ went }) => went)) this.#listen();
      // in the middle of a whole screen all of it has come once that is there
      if (this.#missed === "answer") if (this.#whole) this.#missed = "screen"; else this.#catch();
    }
    if (word?.type === "screen") {
      // it takes the place of one that was not whole yet, whose frames need not be shown any more
      if (this.#whole) this.#shown += this.#whole.parts.length + 1;
      this.#came++;
      this.#has = { grid: { columns: word.columns, rows: word.rows }, yours: word.yours === true };
      this.#whole = { grid: word, whose: word.yours ? "yours" : word.theirs ? "theirs" : null, kept: word.kept === true, parts: [] };
    }
    if (word?.type === "shown" && this.#whole) {
      const { grid, whose, kept, parts } = this.#whole;
      this.#whole = null;
      // the word that opened it and this one are shown with it
      this.#came++;
      this.#account(this.screen.show(grid, whose, joined(parts), kept), parts.length + 2, 0);
      // where the PC goes on, more of what was missed may come behind it
      if (this.#missed === "screen") this.#catch();
    }
    if (word?.type === "problem") this.#show({ problem: word.why });
    if (word?.type === "end") {
      this.#stopConfirming();
      this.#show({ state: word.why, since: Date.now() });
    }
  }

  #print(bytes: Uint8Array): void {
    this.#came++;
    if (this.#whole) {
      this.#whole.parts.push(bytes);
      // it is on its way for long, and all of it is kept here
      this.#account(Promise.resolve(), 0, bytes.length);
    } else this.#account(this.screen.print(bytes), 1, bytes.length);
  }

  /** All that was missed has come. Only now is the connection good for more than a greeting, which a PC may give whose runtime is down. */
  #catch(): void {
    if (this.#line.caught) return;
    const socket = this.#socket;
    void this.#drawn.then(() => {
      if (this.#socket !== socket || this.#line.state !== "live") return;
      this.#stands ??= Date.now();
      // whoever pressed Enter meanwhile has not seen yet where it would go
      this.#seen = Date.now();
      this.#show({ caught: true, since: Infinity, problem: null });
      this.#decide();
      this.#see();
    });
  }
  /** What stands here is what the terminal shows. Once nothing waits any more, whoever types sees what it asks. */
  #see(): void {
    this.fresh = Date.now();
    if (!this.#goes()) return;
    this.#question = this.pane.question() ?? this.#question;
    this.#meant = false;
    this.#stood = -1;
  }

  #account(done: Promise<void>, frames: number, bytes: number): void {
    const round = this.#round;
    if (frames) this.#drawn = done;
    void done.then(() => {
      if (round !== this.#round || this.#closed) return;
      this.#shown += frames;
      this.#untold += bytes;
      if (this.#untold >= TELL_BYTES) this.#tell();
      else this.#telling ??= setTimeout(() => this.#tell(), TELL_MS);
    });
  }

  #tell(): void {
    clearTimeout(this.#telling);
    this.#telling = undefined;
    this.#untold = 0;
    // of a screen on its way, what came counts: it is kept here, and a new connection goes on after it
    this.#say({ type: "seen", frames: this.#shown + (this.#whole ? this.#whole.parts.length + 1 : 0) });
  }

  #here({ mark, typed, goes_on, types, packed, console: windows }: Extract<TerminalWord, { type: "here" }>): void {
    this.#heard();
    this.#unpack = packed ? unpacker() : (bytes) => bytes;
    this.#greeted = true;
    this.#console = windows === true;
    this.#take = this.#blank = false;
    this.#mark = mark;
    this.#missed = goes_on ? "answer" : "screen";
    if (!goes_on) {
      this.#round++;
      this.#came = this.#shown = this.#untold = 0;
      this.#whole = null;
    }
    const lost = typed === null ? this.#typing.filter(({ went, bytes }) => went && !isMouse(bytes)) : [];
    if (typed === null) {
      this.#typed = 0;
      this.#typing = this.#typing.filter(({ went }) => !went);
    } else this.#hasTyped(typed);
    // the PC has said what of it is typed: the rest has not gone out on this connection
    this.#typing = types ? this.#typing.filter(({ bytes }) => !isMouse(bytes)).map((typed) => ({ ...typed, went: false })) : [];
    if (!types) this.#held = [];
    const [first] = this.#typing;
    this.#late = lost.length > 0 || (first !== undefined && Date.now() - first.at > SAME_MOMENT_MS);
    this.#show({ state: "live", types, caught: false, ...this.#waiting(true), unsure: lost.length ? (this.#line.unsure ?? "") + this.#words(lost)! : this.#line.unsure });
    this.#ask();
    this.#sized();
    // it was told of the size with the greeting: its program draws anew for that as well
    if (goes_on && this.#has?.yours && !same(this.#has.grid, this.grid)) this.screen.resized();
    // somebody came while it was opened
    if (isHere()) this.#front();
    if (this.#looks) this.#say(this.#looks);
    this.#by = Date.now() + TOLD_MS;
    this.#decide();
  }

  #hasTyped(bytes: number): void {
    let more = bytes - this.#typed;
    if (more <= 0) return;
    this.#typed = bytes;
    while (more > 0 && this.#typing.length) {
      const first = this.#typing[0]!;
      if (first.bytes.length > more) { this.#typing[0] = { ...first, bytes: first.bytes.subarray(more) }; break; }
      more -= first.bytes.length;
      this.#typing.shift();
    }
    // A receipt, not another key, starts the wait afresh. A reply that counted no new bytes did not help.
    this.#stopConfirming();
    if (this.#typing.some((part) => !isMouse(part.bytes))) this.#waitForInput();
  }

  #stopConfirming(): void {
    clearTimeout(this.#confirming);
    this.#confirming = undefined;
    if (this.#line.confirming) this.#show({ confirming: false });
  }

  /** A receipt or the PC's list may be the missing answer. Do not show what the person typed. */
  #waitForInput(): void {
    if (this.#closed || this.#line.confirming || this.#confirming !== undefined) return;
    this.#confirming = setTimeout(() => {
      this.#confirming = undefined;
      if (this.#line.state === "live" && this.#typing.some((part) => !isMouse(part.bytes))) this.#show({ confirming: true });
    }, SAY_MS);
  }

  /** Whether what is typed now may answer something that asks for a password, though nobody can say so. */
  #mayBeSecret(): boolean { return (this.#entered && !this.pane.hasAgent()) || this.pane.hides(); }
  #send(typed: Typed): void {
    typed.went = true;
    // as it is now: an agent that comes later makes no password a message
    typed.unsafe ||= this.#mayBeSecret();
    if (atEnter([typed])[1].length > 0) this.#entered = true;
    if (!isMouse(typed.bytes)) this.#waitForInput();
    this.#socket?.send(typed.bytes);
    this.#timed();
    this.#listen();
  }

  /** The PC is to say something soon. */
  #listen(within = QUIET_MS): void {
    const socket = this.#socket;
    this.#quiet ??= setTimeout(() => { if (socket) this.#lost(socket); }, within);
  }
  #heard(): void {
    clearTimeout(this.#quiet);
    this.#quiet = undefined;
  }

  /** The PC answers that it is there. */
  #ask(): void { if (this.#say({ type: "there" })) this.#timed(); }
  #timed(): void { this.#asked ??= { at: performance.now(), bytes: this.#typed + this.#typing.reduce((sum, { bytes, went }) => went ? sum + bytes.length : sum, 0) }; }

  /** Whether it could be said now. */
  #say(word: ViewerWord): boolean {
    if (this.#line.state !== "live" || !this.#greeted || this.#socket?.readyState !== WebSocket.OPEN) return false;
    this.#socket.send(JSON.stringify(word));
    return true;
  }

  /** Says what the PC has not been told of the size. */
  #sized(): void {
    const { grid } = this, before = this.#told, wished = before.wish !== this.#wish, told = before.grid, fit = this.#fit, always = fit === "always";
    if (this.#told.wish !== this.#wish && this.#say(always ? { type: "size", ...grid, wish: this.#wish } : { type: fit ?? "own", wish: this.#wish })) this.#told = { wish: this.#wish, grid: always ? grid : this.#told.grid };
    if (!same(this.#told.grid, grid) && this.#say({ type: "size", ...grid })) this.#told.grid = grid;
    // where it has its size from here, or gets it now, its program draws anew
    if ((wished ? always : this.#has?.yours && !same(told, this.#told.grid)) && !same(this.#has?.grid ?? null, grid)) this.screen.resized();
  }

  /** What is typed here and not there: without a connection that is all of it. */
  #waiting(live = this.#line.state === "live"): Pick<Line, "held" | "secret"> {
    const all = live ? this.#held : inOrder(this.#typing, this.#held);
    return { held: this.#words(all), secret: all.some(({ secret, blind }) => secret || blind === true) };
  }

  /** Without an agent a password may stand behind an Enter: there only the Enters are shown. */
  #words(all: readonly Typed[]): string | null {
    if (!all.length) return null;
    const [first, after] = this.pane.hasAgent() ? [all, []] : atEnter(all), words = ({ bytes, secret }: Typed): string => secret ? "•".repeat(bytes.length) : inWords(bytes), dots = (one: Typed): string => words(one).replace(/[^⏎]/gu, "•");
    return [...first.map((one) => one.blind || one.unsafe ? dots(one) : words(one)), ...after.map(dots)].join("");
  }

  #show(line: Partial<Line>): void {
    // with every letter that is typed it is said again that none is held: what stands round the screen is not drawn anew for that
    if (Object.entries(line).every(([name, value]) => this.#line[name as keyof Line] === value)) return;
    if (line.held !== undefined && this.#line.held === null) this.#seen = Date.now();
    this.#line = { ...this.#line, ...line };
    this.#turned();
  }
  /** Who follows the line looks at it anew. */
  #turned(): void { for (const changed of this.#changed) changed(); }
}

/** An Enter, also with other keys held, and as a console of Windows has it (herdr-input.ts, WINDOWS_CTRL_ENTER); within a paste that the program takes as one there is none. */
const ENTER = new RegExp(`${"\x1b"}\\[200~.*?${"\x1b"}\\[201~|(${"\x1b"}?[\r\n]|${"\x1b"}(?:OM|\\[13(?:;[\\d:]+)?u|\\[27;\\d+;13~|\\[13(?:;\\d+){5}_(?:${"\x1b"}\\[13(?:;\\d+){5}_)?))`, "gs");
const PLAIN = new RegExp(`^(?:[\r\n]|${"\x1b"}(?:OM|\\[13u))+$`);
/** A letter for each byte. */
const LATIN1 = new TextDecoder("latin1");
/** What was sent at once past what is held, and lost with its line, comes back behind that. */
const inOrder = (...typed: readonly Typed[][]): Typed[] => typed.flat().sort((a, b) => a.n - b.n);
/** What stands before the first Enter, and all from there on. */
function atEnter(typed: readonly Typed[]): [Typed[], Typed[]] {
  let left = [...LATIN1.decode(joined(typed.map(({ bytes }) => bytes))).matchAll(ENTER)].find(([, enter]) => enter !== undefined)?.index ?? Infinity;
  const before: Typed[] = [], after: Typed[] = [];
  for (const one of typed) {
    const { bytes } = one, at = Math.min(left, bytes.length);
    if (at > 0) before.push({ ...one, bytes: bytes.subarray(0, at) });
    if (at < bytes.length) after.push({ ...one, bytes: bytes.subarray(at), went: false });
    left -= at;
  }
  return [before, after];
}

/** A report of the mouse, in either of its two ways. */
export const isMouse = ([esc, bracket, kind]: Uint8Array): boolean => esc === 0x1b && bracket === 0x5b && (kind === 0x3c || kind === 0x4d);
const KEYS: Record<string, string> = { "\r": "⏎", "\x1b\r": "⇧⏎", "\x7f": "⌫", "\x1b": "Esc ", "\t": "⇥", "\x1b[A": "↑", "\x1b[B": "↓", "\x1b[C": "→", "\x1b[D": "←", "\x1b[Z": "⇧⇥", "\x1b[200~": "", "\x1b[201~": "" };
/** A key's own sequence, or one control character. */
const KEY = new RegExp(`${"\x1b"}(?:\\[[0-?]*[ -/]*[@-~]|O[A-Z]|\r)|\\p{Cc}`, "gu");
/** What was typed as a person knows it: letters as they are, a key by its sign. */
export function inWords(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes).replace(KEY, (key) =>
    KEYS[key.replace(/^(.)O([A-D])$/, "$1[$2")] ?? (key.length === 1 ? `^${String.fromCharCode(key.charCodeAt(0) + 64)}` : "·"));
}

/** What was typed as a text to go on writing: its letters and line breaks, without those that were taken back. */
export function asText(typed: readonly Uint8Array[]): string {
  const kept: Record<string, string> = { "\r": "\n", "\x1b\r": "\n", "\n": "\n", "\t": "\t", "\x7f": "\x7f" }, letters: string[] = [];
  for (const letter of new TextDecoder().decode(joined(typed)).replaceAll("\r\n", "\r").replace(KEY, (key) => kept[key] ?? "")) if (letter === "\x7f") letters.pop(); else letters.push(letter);
  // an Enter that was left to the person may stand first
  return letters.join("").replace(/^\n+/, "").trimEnd();
}
