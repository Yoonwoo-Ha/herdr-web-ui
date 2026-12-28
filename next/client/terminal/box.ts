import { type Handles, HERDR_MOUSE_SCROLL_LINES, type Link, type ModifierLatch, NO_MODIFIER_LATCH, openTerminal, releaseLatched, type Reads, type StickyModifiers, stepModifier, type Taken, type TerminalView } from "../../../packages/terminal/index.ts";
import { copy } from "../copy.ts";
import boldAt from "../fonts/JetBrainsMono-Bold.woff2?url";
import { within } from "../outbox.ts";
import type { PcView } from "../pc.ts";
import { paneOf, pcAt } from "../pcs.ts";
import { runOf } from "../run.ts";
import { subscribeSettings, touch } from "../settings.ts";
import { t } from "./words.ts";
import { type Grid, isHere, same, type Screen, TerminalConnection } from "./connection.ts";
import { type Count, Finder } from "./finder.ts";
import { keyboardIsUp, keyboardTakes } from "./keyboard.ts";
import { addKorean } from "./korean.ts";
import { askLines, type Ended, LongMark } from "./long.ts";
import { Place, type Write, write } from "./place.ts";
import { colorsNow, keepSize, keepWrap, SIZES, smallScreen, terminalSettings as settings } from "./settings.ts";
import { attachTouch } from "./touch.ts";

/** What a person is shown of a terminal beside its screen. */
export interface Shown {
  /** Its first screen is there. */
  ready: boolean;
  grid: Grid | null;
  /** It has the size of another screen, and no more room here or less. */
  foreign: boolean;
  /** Another program on the PC gives it that size, and nobody here can. */
  theirs: boolean;
  /** Somebody here asked for this screen's size while others look at it. */
  asked: boolean;
  /** The lines of a wider terminal are broken here; else it is moved sideways. */
  wraps: boolean;
  /** The question for a password that stands on it. */
  question: string | null;
  /** The newest lines are further down. */
  above: boolean;
  /** Marked by a finger: what, and where its ends are. */
  marks: { text: string; at: Handles | null } | null;
  /** Marked by the mouse, which has copied it, where somebody may write to an agent; not where `marks` has it. */
  marked: string;
  /** The keys of the key bar that are held for the next one. */
  latch: ModifierLatch;
  /** What came of looking for a text. */
  found: Count;
  /** A program wants to copy this, or it is all of a mark that is not copied whole, with what is said of that (`all`): this browser allows that only to a tap. */
  copy: { text: string; all?: string } | null;
  /** What just became of something, for a moment. */
  note: string | null;
  /** It cannot be drawn: its engine broke down again and again. */
  broken: boolean;
}

export interface Opened {
  url: string;
  /** Where its runtime is asked for a text in its old lines. */
  finds: string;
  /** And for what stands in them. */
  lines: string;
  /** Its old lines are kept here, and not by the runtime. */
  keeps: boolean;
  pc: string;
  pane: string;
  /** `address|pane`, by which what it showed is found again. */
  place: string;
  /** What its runtime runs as, where that is known: it gives the ids of its panes out again when it is started anew (run.ts). */
  run: string | undefined;
  agent: () => string | null;
  /** What its agent waits for an answer to, by a name that no other question has; null: nothing, undefined: nobody can say, as the list of its PC is not here. */
  question: () => string | null | undefined;
  /** Nothing is above what its agent shows (`Pane.whole`). */
  whole: () => boolean;
  /** Its agent waits with a question. */
  asks: () => boolean;
  /** To let go of a mark copies it; else it stays there until somebody does. */
  copies: () => boolean;
  link: (target: Link) => void;
  /** What its agent has said last. */
  said: (over: AbortSignal) => Promise<readonly string[]>;
}

/** These mark text under the mouse themselves. What Codex copies does not arrive through herdr 1, so with that it is a choice. */
const marksItself = (agent: string | null): boolean => agent === "opencode" || (agent === "codex" && settings.codexDrag);
/** A terminal that herdr's own window shares is given back so long after somebody left here, or used it last. */
const LEFT_MS = 1_000, UNUSED_MS = 10_000;
/** A PC that has not made it another size by then does not do so any more. */
const RESIZED_MS = 1_000;
/** A copy waits no longer for what the agent said. */
const SAID_MS = 1_000;
/** So soon after a button is let go of nobody has copied anything else. */
const SOON_MS = 500;
/** A PC that has not moved the old lines by then does not do so any more. */
const LINES_MS = 3_000;
/** Lines of the history asked for at once. */
const HISTORY_LINES = 5_000;
/** What moves the old lines where herdr 1 keeps them: a step of the wheel as a program is told of it, 64 up and 65 down, or a whole screen with a key. */
const WHEEL = /^\p{Cc}\[(?:<6([45]);|([56])~)/u;
const SETTLED_MS = 100, NOTE_MS = 2_000, SIGN_MS = 60;
/** What was marked can be quoted for so long after a move of the mouse has taken the mark away. */
const MOVED_MS = 10_000;

/**
 * The browser takes a copy only at once: it holds the place for `late`, what is to be there in place of `text` a moment
 * later. "early": it does no such thing, and `text` is there. null: somebody has copied something else since, and that stays.
 */
async function copyLate(text: string, late: Promise<string>, isLast: () => boolean, held: Write | null): Promise<boolean | "early" | null> {
  let came = false;
  void late.then(() => { came = true; });
  const since = performance.now();
  try {
    await (held ?? write)(late);
    return true;
  } catch {
    // the place that was held is lost with whatever was copied meanwhile, which may be older than this
    if (held) {
      const now = await late;
      return isLast() ? performance.now() - since < SOON_MS && copy(now) : null;
    }
    // refused at once it knows no such thing, or allows none; later there is something newer
    return came || !isLast() ? null : await copy(text) && "early";
  }
}

/** What was copied last out of any terminal of this page. */
let newest: { readonly all: string | Promise<string> } = { all: "" };

/**
 * The fonts it is measured with are here; `document.fonts.check` says so in Safari while the letters are still on their way. The
 * one with the signs of a prompt is among them, as it stands first in the list: Safari 26 takes the height of a row from it.
 */
let here = false;
/** The bold letters are those of the code in a chat, too: there they take the place of others only once they are here, or its lines would jump. They are asked for again where they did not come. */
let bold: Promise<unknown> | undefined;
const addBold = (): Promise<unknown> => bold ??= new FontFace("Ovis Mono", `url("${new URL(boldAt, location.href).href}")`, { weight: "700" }).load().then((face) => document.fonts.add(face)).catch((error: unknown) => { bold = undefined; throw error; });
const fonts = (): Promise<void> => Promise.all([addKorean(), document.fonts.load('16px "Ovis Powerline"', "\ue0b0").catch(() => {}), document.fonts.load('16px "Ovis Mono"'), addBold()]).then(() => { here = true; }, () => {});
/** The font somebody chose, where the PC has it for this device. It may come long after ours, and every terminal that is there is measured again. */
const measured = new Set<() => void>();
let chosen: Promise<void> | undefined, patience: Promise<unknown> | undefined;
const chosenFont = (): Promise<void> => chosen ??= import("../pc-fonts.ts").then(({ fontsOfPc }) => fontsOfPc(settings.ownFont!, () => { for (const again of measured) again(); })).catch(() => { chosen = undefined; });
const soon = (): Promise<unknown> => new Promise((done) => setTimeout(done, 1_500));
/** A slow line must not hold the terminal back for long: one that is there before them is measured again. The PC's own is waited for once. */
export const fontsReady = (): Promise<unknown> => Promise.all([Promise.race([fonts(), soon()]), settings.ownFont && Promise.race([chosenFont(), patience ??= soon()])]);

/** What each terminal showed when somebody left it last, by its place: who comes back sees that until the PC has said what it shows now. */
const left = new Map<string, { run: string | undefined; at: number; grid: Grid; whose: "yours" | "theirs" | null; bytes: Uint8Array }>();
const LEFT_MOST = 20;
/** And where they read, had they scrolled up. */
const leftReading = new Map<string, { run: string; reads: Reads }>();
/**
 * Never a question: it may be answered by now, and what is pressed on it would go to the next one. The page hears of one up to a
 * second after it stands there, so this is called at each change of the list and each time somebody has left. Where nobody can say
 * whether one was asked meanwhile, or the PC runs anew, nothing is kept either.
 */
export function forget(pcs: readonly PcView[]): void {
  for (const [place, { run }] of left) {
    const pc = pcAt(pcs, place), pane = pc && paneOf(pc, place.slice(pc.address.length + 1));
    if (pc?.connection !== "live" || !run || run !== runOf(pc) || !pane || pane.status === "blocked") left.delete(place);
  }
  // what one read is there again once the line is, but not in another run or a pane that is closed
  for (const [place, { run }] of leftReading) {
    const pc = pcAt(pcs, place);
    if (!pc || (pc.connection === "live" && (run !== runOf(pc) || !paneOf(pc, place.slice(pc.address.length + 1))))) leftReading.delete(place);
  }
}

/** One terminal on the page: the engine that draws it, its connection, the fingers on it, and how it fits the room there is. */
export class TerminalBox {
  readonly view: TerminalView;
  readonly line: TerminalConnection;
  readonly #finder: Finder;
  /** null: they are here, or a finger marks, which moves them itself. */
  readonly #long: LongMark | null;
  readonly #place: Place | null;
  #shown: Shown = { ready: false, grid: null, foreign: false, theirs: false, asked: false, wraps: settings.wide !== "original", question: null, above: false, marks: null, marked: "", latch: NO_MODIFIER_LATCH, found: null, copy: null, note: null, broken: false };
  #changed = new Set<() => void>();
  #off: (() => void)[] = [];
  /** The size of letters a person wants, and the one they have to be for a larger terminal to fit. */
  #wanted: number = settings.size;
  #size = this.#wanted;
  #room: Grid;
  /** Whether the terminal has its size from this screen. */
  #mine = false;
  #saying: ReturnType<typeof setTimeout> | undefined;
  /** Steps of the wheel up that went out, where the runtime keeps the old lines and does not say how far it is from the newest. */
  #up = 0;
  /** Where somebody read here before, until the PC has shown its lines: it is gone back to then. */
  #reads: Reads | null = null;
  /** It went there to show what was found, and goes back at once. */
  #jumped = false;
  /** So many rows it is still to go, whether something goes there, and whether somebody has gone back to the newest line meanwhile. */
  #by = 0;
  #moves = false;
  #returns = false;
  #marking = false;
  #said: readonly string[] = [];
  /** What it says now, on its way; null once that is here. */
  #hearing: Promise<readonly string[]> | null = null;
  #hasMark = false;
  /** The last that was copied: `all` of it, once that is there. */
  #copied = newest;
  #touch: ReturnType<typeof attachTouch> | null = null;
  /** Two taps paste, as the paste button does. */
  pastes = (): void => {};
  /** What was chosen for terminals larger than their screen, as this one follows it. */
  #wide = settings.wide;
  /** Somebody at a PC wants the terminal at the size of this window. */
  #sizes = this.#wide === "fit";
  /** Ends what `#shares` began; null where herdr's own window shares nothing. */
  #unshare: (() => void) | null = null;
  /** That window has it now. */
  #lent = false;
  /** When it was last taken back, until it is there at the size of this window. */
  #taken = -Infinity;
  #frame = 0;
  #closed = false;
  #noting: ReturnType<typeof setTimeout> | undefined;
  /** The mark is gone, by a move of the mouse alone. */
  #moved: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly box: HTMLElement, private readonly host: HTMLElement, private readonly opened: Opened) {
    this.view = openTerminal(host, {
      font: settings.font, size: this.#size, lineHeight: settings.lineHeight, colors: colorsNow(), wheelSpeed: settings.wheelSpeed, pictures: settings.pictures ?? opened.keeps, touch,
      pc: opened.pc, pane: opened.pane, agent: opened.agent, isConsole: () => this.line?.isConsole() ?? false, whole: opened.whole, asks: opened.asks, copiesMarks: opened.copies, lines: this.#lines, marksItself: this.#marksItself,
      key: () => true,
      held: () => this.#shown.latch.held,
      used: () => this.pressed(),
      noKey: () => this.note(t.noKey),
      typed: (bytes, mouse, whole) => this.#typed(bytes, mouse, whole),
      link: opened.link,
      said: () => this.#said,
      longer: () => this.#long ? this.#long.text : "",
      marked: (text, as, copying) => { this.#look(); this.#marked(text, as, copying); },
      // the other way to copy takes the focus, in the middle of what somebody types: that is for a tap
      copies: (text) => { if (settings.copies) void (async () => navigator.clipboard.writeText(text))().catch(() => this.#show({ copy: { text } })); },
      secret: (question) => this.#show({ question }),
      roundTrip: () => this.line.roundTrip(),
      // the first key may come before the line is there
      predicts: { mode: () => settings.predicts, underline: () => settings.underlines, allowed: () => this.line?.byItself() ?? false },
      drawn: () => {
        // before a key can come: without the mark Ctrl+C is the program's
        queueMicrotask(() => this.#long?.drawn());
        this.#frame ||= requestAnimationFrame(() => { this.#frame = 0; this.#look(); });
      },
      broke: (again) => {
        if (again) return this.line.again();
        this.line.close();
        this.#show({ broken: true });
      },
    });
    // the lines of a wider terminal are broken here, or it is moved sideways; one that should fit gets smaller letters
    if (settings.wide !== "fit") this.view.fold(this.#shown.wraps);
    this.#room = this.#fits() ?? { columns: 80, rows: 24 };
    // herdr-core has no window of its own
    const shares = (): boolean => settings.shares && !touch && !opened.keeps, before = left.get(opened.place), read = leftReading.get(opened.place);
    if (opened.keeps && read && read.run === opened.run) this.#reads = read.reads;
    this.line = new TerminalConnection(opened.url, { show: this.#screen, print: (bytes) => this.view.write(bytes), resized: () => this.view.resized() }, this.#room, opened.keeps ? HISTORY_LINES : 0, settings.wide === "fit" && !(shares() && !isHere()) ? "always" : "alone", { hasAgent: () => opened.agent() !== null, hides: () => this.view.asks(), question: opened.question }, before?.at);

    // what is drawn ahead goes with the line that was to answer it, and as somebody else comes
    this.#off.push(this.line.subscribe(() => { if (!this.line.byItself()) this.view.unguess(); }));
    this.#finder = new Finder(this.view, opened.keeps, opened.finds, { count: (found) => this.#show({ found }), behind: this.#behind });
    this.#place = touch ? null : new Place(host);
    this.#long = opened.keeps || touch ? null : new LongMark(host, this.view, opened.lines, (event) => this.view.holds(event) && this.line.line().types && (event.shiftKey || event.altKey || !this.#marksItself()), this.#behind, () => this.#place?.now());

    const boxes = new ResizeObserver(this.#fit);
    boxes.observe(box);
    const themes = new MutationObserver(() => {
      this.view.look({ colors: colorsNow() });
      this.#looks();
      // the ground around it takes them too
      this.#show({});
    });
    themes.observe(document.documentElement, { attributeFilter: ["data-theme", "data-palette"] });
    // a phone that is put away needs the size no more that it asked for
    const away = (): void => { if (touch && document.hidden && this.#shown.asked) this.ownSize(); };
    document.addEventListener("visibilitychange", away);
    // turned, or in a window made narrow, it has other letters where nobody chose them
    const turned = (): void => { this.#wanted = settings.size; this.view.look({ lineHeight: settings.lineHeight }); this.#fit(); };
    smallScreen.addEventListener("change", turned);
    const again = (): void => {
      // the same font once more changes nothing
      for (const font of ["monospace", settings.font]) this.view.look({ font });
      this.#fit();
    };
    measured.add(again);
    if (!here) void fonts().then(() => { if (here && !this.#closed) again(); });
    // another mark may stand in the place of this one before anything is drawn
    const pressed = ({ target }: MouseEvent): void => {
      if (!host.contains(target as Node)) return;
      this.#hasMark = false;
      this.#forget();
    };
    box.addEventListener("mousedown", pressed, true);
    let ahead = `${settings.predicts} ${settings.underlines}`;
    const follow = subscribeSettings(() => {
      // what is drawn ahead was so as chosen before. Else it stays: it begins again only with the next line
      const now = `${settings.predicts} ${settings.underlines}`;
      if (now !== ahead) this.view.unguess();
      ahead = now;
      const { wide } = settings, isOther = wide !== this.#wide, wasLent = this.#lent;
      this.#wanted = settings.size;
      // whatever else was chosen, the size somebody gave this one stays
      if (isOther) {
        this.#sizes = (this.#wide = wide) === "fit";
        this.view.fold(wide === "wrap");
        this.#show({ wraps: wide !== "original", asked: false });
      }
      this.view.look({ font: settings.font, lineHeight: settings.lineHeight });
      this.#fit();
      if (!shares()) {
        this.#unshare?.();
        this.#unshare = null;
        this.#lent = false;
      } else if (!this.#unshare) this.#shares(false);
      if (this.#sizes && !this.#lent && (isOther || wasLent)) this.line.size(this.#room);
      else if (isOther) this.line.alone();
    });
    this.#off.push(follow, () => this.#unshare?.(), () => measured.delete(again), () => boxes.disconnect(), () => themes.disconnect(), () => document.removeEventListener("visibilitychange", away), () => smallScreen.removeEventListener("change", turned), () => box.removeEventListener("mousedown", pressed, true));
    const paste = (): void => this.pastes();
    if (touch) this.#touch = attachTouch(box, this.view, {
      size: () => this.#wanted,
      resize: (size, done) => { this.#wanted = size; this.#fit(); if (done) keepSize(size); },
      marks: (active) => {
        this.#marking = active;
        this.#look();
        const text = active ? "" : this.view.marked();
        if (text) this.#marked(text, this.view.taken());
      },
      tapped: () => {
        if (this.#shown.marks) { this.unmark(); return true; }
        // a field that has the focus already brings no keyboard by getting it again
        if (!settings.keyboardOnRequest && document.activeElement === this.view.field && !keyboardIsUp()) this.view.field.blur();
        return false;
      },
      get twice() { return settings.tapsPaste ? paste : null; },
    });
    else if (shares()) this.#shares(!isHere());
    if (before) void this.#put(before.grid, before.whose, before.bytes);
  }

  #marksItself = (): boolean => marksItself(this.opened.agent());
  readonly shown = (): Shown => this.#shown;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** Says what was typed and did not arrive, once the Enter of the last line is out too. `unsure`: as the connection says it. */
  async close(unsure: (text: string | null) => void): Promise<string> {
    // a key that leads away takes the terminal along with the syllable Safari still composes in it
    this.view.commit();
    this.#closed = true;
    this.#touch?.detach();
    for (const undo of this.#off) undo();
    clearTimeout(this.#saying);
    clearTimeout(this.#noting);
    clearTimeout(this.#moved);
    cancelAnimationFrame(this.#frame);
    this.#finder.close();
    this.#leave();
    this.#long?.close();
    this.#place?.close();
    const { sent } = this.view;
    this.view.dispose();
    await sent();
    return this.line.close(unsure);
  }

  #leave(): void {
    const { place, run } = this.opened, { ready, theirs } = this.#shown, { state, caught } = this.line.line();
    // nothing newer than what was left before
    if (!ready) return;
    const reads = this.#reads ?? (this.opened.keeps ? this.view.reading() : null);
    leftReading.delete(place);
    if (reads && run) leftReading.set(place, { run, reads });
    if (leftReading.size > LEFT_MOST) leftReading.delete(leftReading.keys().next().value!);
    // what it shows while it is away may be over by now, as a question that was answered elsewhere
    const screen = state === "live" && caught ? this.view.screen() : null;
    left.delete(place);
    if (screen) left.set(place, { run, at: this.line.fresh, grid: { columns: screen.columns, rows: screen.rows }, whose: this.#mine ? "yours" : theirs ? "theirs" : null, bytes: screen.bytes });
    if (left.size > LEFT_MOST) left.delete(left.keys().next().value!);
  }

  // ── What the person does ──
  hold(modifier: keyof StickyModifiers): void {
    // what is being composed was begun without it
    this.view.commit();
    this.#show({ latch: stepModifier(this.#shown.latch, modifier) });
  }
  unhold(): void { this.#show({ latch: NO_MODIFIER_LATCH }); }
  /** A key of the key bar, with what it holds itself or else with what is held for it. */
  press(key: string, held?: StickyModifiers): void {
    this.view.press(key, held ?? this.#shown.latch.held);
    if (!held) this.pressed();
  }
  /** What was held for one key is not for the next. */
  pressed(): void { this.#show({ latch: releaseLatched(this.#shown.latch) }); }
  /** Back to the newest line, whatever still glides. */
  toEnd(): void {
    this.#reads = null;
    this.#touch?.stop();
    this.#long?.drop();
    this.view.toEnd();
    const finds = this.#finder.drop();
    if (this.#moves) return this.#return();
    if (finds || this.#jumped) return void this.#finder.toEnd();
    const { left, top, width, height } = this.box.getBoundingClientRect(), at = { clientX: left + width / 2, clientY: top + height / 2 }, turned = this.#up;
    for (let left = turned; left > 0; left--) this.view.wheel(1, at);
    this.#up = 0;
    this.#look();
    // a program that reads the wheel is back by that. Where the runtime has moved its own lines, those that came since lie further down
    if (turned > 0 && !this.opened.keeps) void this.#finder.toEnd();
  }
  /** Shows the page before or after this one, two lines of which stay in sight. Where no old lines are kept, that is the program's to do. */
  turnPage(by: -1 | 1): void {
    this.#touch?.stop();
    const { view } = this, { left, top, width, height } = this.box.getBoundingClientRect(), page = height * Math.max(0.5, 1 - 2 / view.rows);
    // to a shell it would be text, and part of a password
    if (view.swipes === "nothing" && (this.opened.keeps && !view.whole || this.#shown.question || this.line.line().state !== "live")) return;
    if (view.swipes === "nothing") return view.press(by < 0 ? "PageUp" : "PageDown", NO_MODIFIER_LATCH.held);
    if (view.swipes !== "wheel") return void view.scroll(by * page);
    for (let steps = Math.max(1, Math.floor(page / view.wheelStep)); steps > 0; steps--) view.wheel(by, { clientX: left + width / 2, clientY: top + height / 2 });
  }
  /** So many rows are further down than what the runtime shows now. */
  #behind = (lines: number): void => {
    this.#up = Math.ceil(lines / HERDR_MOUSE_SCROLL_LINES);
    this.#jumped = lines > 0;
    this.#look();
  };
  /** Moves the old lines that the runtime keeps, for all who look, as fast as it answers. */
  #lines = async (more: number): Promise<void> => {
    if (!this.line.line().types) return;
    this.#by += more;
    if (this.#moves) return;
    this.#moves = true;
    while ((this.#by || this.#returns) && !this.#closed) {
      if (this.#returns) {
        this.#returns = false;
        await this.#finder.toEnd();
        continue;
      }
      const by = this.#by;
      this.#by = 0;
      const step = askLines(this.opened.lines, { by }, within(LINES_MS));
      this.#finder.after(step);
      const said = await step;
      // a step that was on its way as somebody went back has moved the lines all the same
      if (this.#returns) continue;
      // what was turned while nobody answered is not made up for later
      if (said) this.#behind(said.behind); else this.#by = 0;
    }
    this.#moves = false;
  };
  #return(): void {
    this.#by = 0;
    this.#returns = this.#moves;
  }
  /** Goes to the next place of `text`, up from what shows or from the last one, or down. */
  find(text: string, to: "up" | "down"): void {
    // what was turned before and is not asked for yet would lead away from there
    this.#by = 0;
    void this.#finder.go(text, to);
  }
  unfind(): void { this.#finder.end(); }
  /** The size of letters somebody chose, whatever it takes to show a larger terminal whole. */
  get size(): number { return this.#wanted; }
  unmark(): void { this.#long?.drop(); this.view.mark(null); this.#forget(); this.#look(); }
  #offer(marked: string, late?: Promise<string>): void {
    this.#forget();
    if (touch || !this.opened.agent() || !this.line.line().types) return;
    this.#show({ marked });
    // it came later than the mouse went on
    if (this.view.markEnds === null && this.opened.copies()) this.#moved = setTimeout(() => this.#forget(), MOVED_MS);
    void late?.then((now) => { if (this.#shown.marked === marked) this.#show({ marked: now }); });
  }
  #forget(): void {
    clearTimeout(this.#moved);
    this.#moved = undefined;
    if (this.#shown.marked) this.#show({ marked: "" });
  }
  #hear(): void {
    if (!this.opened.agent() || this.#hearing) return;
    this.#hearing = this.opened.said(within(SAID_MS)).catch(() => this.#said).then((said) => {
      this.#hearing = null;
      this.#said = said;
      if (!this.#closed) this.#look();
      return said;
    });
  }
  #marked(text: string, as: Taken, copying = false): void {
    // a press of Ctrl+C in the midst of it: it is copied once it is let go of
    if (this.#long?.held) return;
    if (this.#long?.longer) return void this.#markedLong(text, this.#long.end(), copying);
    // only of several lines can one be a part of another
    const late = text.includes("\n") ? this.#hearing?.then(as) : undefined;
    this.#offer(text, late);
    if (copying || this.opened.copies()) void this.copy(text, late);
  }
  /** Not all of it shows, and the PC has the rest: `text` is what is copied where that does not come. */
  async #markedLong(text: string, { text: comes, moved, keep }: Ended, copying: boolean): Promise<void> {
    const whole = comes.then(async (said) => said && this.view.taken(said.text, said.col)(await (this.#hearing ?? this.#said)));
    if (!copying && !this.opened.copies()) {
      this.#offer(text, whole.then((all) => all ?? text));
      const all = await whole;
      if (all !== null) keep(all);
      return;
    }
    // Safari gives up what is still to come once anything touches the clipboard, as the browser's own copy does at its end
    if (copying) await new Promise((done) => setTimeout(done));
    const done = this.copy(text, whole.then((all) => all ?? text)), mine = this.#copied, copied = await done, all = await whole;
    if (all !== null) keep(all);
    // something else was marked or copied since
    if (this.#closed || this.#copied !== mine) return;
    this.#offer(all ?? text);
    if (copied && (all === null ? moved() : copied === "early")) this.note(t.partCopied);
    if (all !== null && (copied === false || copied === "early")) this.#show({ copy: { text: all, all: copied ? t.partCopied : t.notCopied } });
  }
  /** Whether it is copied; "early" and null as with `copyLate`. */
  async copy(text: string, late?: Promise<string>): Promise<boolean | "early" | null> {
    const mine = newest = this.#copied = { all: late ?? text }, isLast = (): boolean => newest === mine;
    this.#show({ copy: null });
    const typing = document.activeElement === this.view.field, held = this.#place?.take() ?? null;
    const done = await (late || held ? copyLate(text, Promise.resolve(late ?? text).then((now) => isLast() ? now : newest.all), isLast, held) : copy(text));
    if (this.#closed || done === null) return done;
    // without HTTPS a copy takes the focus, and the keyboard with it. Who is somewhere else by now stays there
    if (typing && document.activeElement === document.body) this.view.focus();
    this.note(done ? t.copied : t.notCopied);
    return done;
  }
  /** What a program wanted to copy stays where it is. */
  uncopied(): void { this.#show({ copy: null }); }
  /** `lasts`: until there is another one. */
  note(note: string | null, lasts = false): void {
    clearTimeout(this.#noting);
    if (!lasts) this.#noting = setTimeout(() => this.#show({ note: null }), Math.max(NOTE_MS, (note?.length ?? 0) * SIGN_MS));
    this.#show({ note });
  }
  /** The terminal gets the size of this screen, for everybody who looks at it; or the one it has without this one. */
  fitHere(): void {
    this.#sizes = true;
    this.#show({ asked: true });
    this.line.size(this.#room);
  }
  ownSize(): void {
    this.#sizes = false;
    this.#mine = false;
    this.#show({ asked: false });
    this.line.own();
  }
  /**
   * While nobody is here or uses it, herdr's own window has the terminal at its size, where one is open. A key or a press
   * here, or coming back, takes it again; and ten quiet seconds in the middle of something give nothing away. `lent`: it has it already.
   */
  #shares(lent: boolean): void {
    const over = new AbortController(), { signal } = over, place = this.box.closest("section")!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.#lent = lent;
    const wait = (): void => {
      clearTimeout(timer);
      if (!this.#lent) timer = setTimeout(() => {
        if (isHere() && (settings.line || this.#shown.question !== null || this.#shown.above || this.view.marked())) return wait();
        this.#lent = true;
        if (this.#sizes) this.line.alone();
      }, isHere() ? UNUSED_MS : LEFT_MS);
    };
    const used = (): void => {
      if (this.#lent && this.#sizes) {
        if (this.#shown.foreign && !this.#shown.theirs) this.#taken = performance.now();
        this.line.size(this.#room);
      }
      this.#lent = false;
      wait();
    };
    for (const type of ["input", "paste", "pointerdown"]) place.addEventListener(type, used, { capture: true, signal });
    // such a key alone may be the way to another window
    place.addEventListener("keydown", (event) => { if (!["Alt", "Control", "Meta", "Shift"].includes(event.key)) used(); }, { capture: true, signal });
    // what somebody presses is not there any more once the terminal has another size
    this.box.addEventListener("mousedown", (event) => {
      if (performance.now() - this.#taken > RESIZED_MS || !this.host.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      this.view.focus();
    }, { capture: true, signal });
    place.addEventListener("wheel", wait, { passive: true, signal });
    // a frame in this page takes the focus as well, and nobody has left for that
    window.addEventListener("blur", wait, { signal });
    window.addEventListener("focus", used, { signal });
    document.addEventListener("visibilitychange", () => isHere() ? used() : wait(), { signal });
    this.#unshare = () => { over.abort(); clearTimeout(timer); };
    wait();
  }
  wrap(wraps: boolean): void {
    this.view.fold(wraps);
    this.#show({ wraps });
    keepWrap(wraps);
    this.#wide = settings.wide;
  }

  // ── What becomes of it ──
  #typed(bytes: Uint8Array<ArrayBuffer>, mouse: boolean, whole: boolean): void {
    if (this.#closed) return void this.line.type(bytes, false);
    // who types looks at the newest line, and what still glides would leave it
    if (!mouse) { this.#reads = null; this.#touch?.stop(); this.#finder.drop(); }
    const said = new TextDecoder().decode(bytes);
    this.#long?.drop();
    if (!mouse || WHEEL.test(said)) this.#forget();
    // where the program hears of each move of the mouse, as herdr 1 does, that takes the mark away: on the way to the button too
    else if (this.#shown.marked && this.opened.copies()) this.#moved ??= setTimeout(() => this.#forget(), MOVED_MS);
    if (!this.line.type(bytes, this.#shown.question !== null, whole)) return;
    const [, turned, page] = this.opened.keeps ? [] : WHEEL.exec(said) ?? [];
    // whoever turns again is not at the end that was asked for before: its answer would say so
    if (turned || page) this.#finder.drop();
    if (turned || page) this.#up = Math.max(0, this.#up + (turned === "4" || page === "5" ? 1 : -1) * (page ? Math.ceil(this.view.rows / (this.view.oneRow ? 1 : HERDR_MOUSE_SCROLL_LINES)) : 1));
    // who types is taken to the newest line by the runtime too
    else if (bytes[0] !== 0x1b) { this.#up = 0; this.#jumped = false; this.#return(); }
    this.#look();
  }

  #screen = async (...[grid, whose, bytes, kept]: Parameters<Screen["show"]>): Promise<void> => {
    await this.#put(grid, whose, bytes, kept, () => {
      const reads = this.#reads;
      this.#reads = null;
      // who is asked something is to see that
      return typeof this.opened.question() === "string" ? null : reads;
    });
    if (!this.#shown.ready) this.#show({ ready: true });
  };
  /** Puts one up: what the PC shows, or what was left here before it says so. */
  async #put(grid: Grid, whose: "yours" | "theirs" | null, bytes: Uint8Array, kept = false, reads = (): Reads | null => null): Promise<void> {
    this.#show({ grid, theirs: whose === "theirs" });
    this.#mine = whose === "yours";
    this.#taken = -Infinity;
    if (!this.#jumped) this.#up = 0;
    this.#fit();
    this.#touch?.replaced();
    await this.view.show({ ...grid, bytes, history: this.opened.keeps ? settings.history : 0, kept: kept && this.opened.keeps, reads });
  }

  #draw(size: number): void { if (size !== this.#size) this.view.look({ size: this.#size = size }); }

  /** What there is room for. A keyboard hides a part of the terminal and does not make it shorter, for anybody. */
  #fits(before?: Grid): Grid | null {
    const room = this.view.room();
    if (!room || !touch || !keyboardIsUp()) return room;
    return { ...room, rows: before && room.columns === before.columns ? Math.max(room.rows, before.rows) : room.rows + Math.round(keyboardTakes() * devicePixelRatio / this.view.cell[1]) };
  }

  #fit = (): void => {
    this.#draw(this.#wanted);
    const { grid } = this.#shown, room = this.#fits(this.#room);
    if (!room) return;
    if (!same(room, this.#room)) {
      this.#room = room;
      clearTimeout(this.#saying);
      this.#saying = setTimeout(() => this.line.room(this.#room), SETTLED_MS);
    }
    const foreign = grid !== null && !this.#mine && !same(grid, room);
    if (foreign && settings.wide === "fit") for (let size = this.#wanted, now: Grid | null = room; now && size > SIZES.least && (now.columns < grid.columns || now.rows < grid.rows); now = this.view.room()) this.#draw(size -= 0.5);
    if (foreign !== this.#shown.foreign) this.#show({ foreign });
    this.#looks();
  };

  #looks(): void {
    const { foreground, background, cursor } = colorsNow();
    this.line.looks({ type: "looks", text: foreground!, back: background!, cursor: cursor!, cell: this.view.cell });
  }

  /** After something was drawn. */
  #look = (): void => {
    this.#finder.drawn();
    // whoever begins to mark something will want it as it was said
    const hasMark = this.view.markEnds !== null;
    if (hasMark && !this.#hasMark) this.#hear();
    this.#hasMark = hasMark;
    if (!hasMark && this.#moved === undefined) this.#forget();
    const { above, marks } = this.#shown;
    const text = touch ? this.view.marked() : "", now = this.opened.keeps ? this.view.behind > 0 : this.#up > 0;
    if (text || marks) this.#show({ above: now, marks: text ? { text: this.#marking ? "" : text, at: this.view.handles(this.box) } : null });
    else if (now !== above) this.#show({ above: now });
  };

  #show(shown: Partial<Shown>): void {
    this.#shown = { ...this.#shown, ...shown };
    for (const changed of this.#changed) changed();
  }
}
