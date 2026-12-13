/**
 * Typing drawn before the pane echoes it. While a shell's line editor reads a line, a key that left
 * (terminalTyping.ts sendTyped) is drawn at once as a guess the renderer paints over libghostty's cells
 * (ghostty/renderer.ts setPatch); nothing is ever written into the terminal, so its history, copy, search and screen
 * reads only see the pane's own bytes.
 *
 * Only the line editor's keys are guessed: bash's readline (5.1 and later), zsh's ZLE and fish turn bracketed paste
 * (DECSET 2004) on while they read a line and off before they run it, so a read outside them (sudo, getpass, ssh, a
 * script's `read -s`) has it off and nothing typed there is ever guessed. Bracketed paste going off ends every guess in
 * that same draw, even when it comes back on within the same write.
 *
 * Guesses come in epochs (the idea Mosh published). A new epoch's guesses are kept but not drawn until its first guess
 * is seen echoed: output received after that key went out, from the pane's current stream and not a replay, shows its
 * character in its cell and moves the cursor past it. Nothing is drawn while output that arrived is not parsed yet, and
 * a terminal reset ends the epoch.
 *
 * Where the PC grants the pane's typing lease (typingLease.ts) end to end, an epoch begins only with a key sent while
 * this page holds it, and its guesses are drawn only while the lease holds, checked at each frame: the PC then holds
 * every other Ovis writer's bytes until the guesses were erased (or the permission surely ran out). The lease is kept
 * while a key's echo is still due, and asked for when a prompt the line editor was seen echoing at shows again, so the
 * first key there already holds it (leaseWant.ts). Where it does not (an
 * older PC, or a forwarding PC on the way that does not vouch for it), nothing is drawn while another viewer may be
 * typing (another device on the pane, input this page did not type), and such input ends the epoch.
 *
 * A guess the screen contradicts (a cell the cursor passed that shows anything else, a blank included, or a settled
 * cursor somewhere else) or one older than four echo round trips ends the epoch in the frame that shows it; a drawn epoch that ends so stops all
 * guessing until the next prompt, the line editor having stopped and started again. Only printable ASCII, Backspace,
 * raw Left and Right, and Home and End are guessed; any other key, a paste, or output that leaves the row ends the epoch,
 * and so does a key typed while output that arrived is not parsed yet: its edit would rest on a screen older than the pane's.
 */
import type { ReadTimers } from "../secretScreen.ts";
import type { LeaseWant } from "./leaseDemand.ts";
import { TerminalWant } from "./leaseWant.ts";

export type PredictiveEcho = "auto" | "always" | "off";
export const PREDICTIVE_ECHO_CHOICES: readonly PredictiveEcho[] = ["auto", "always", "off"];

export interface PredictCell { readonly text: string; readonly width: number }

/** What the predictor reads of the terminal: the live screen (not a view scrolled back), its gates and the setting. */
export interface PredictScreen {
  /** the pane's cursor on the live screen, or null while the view is scrolled back (guesses are then hidden, not dropped) */
  cursor(): { readonly x: number; readonly y: number } | null;
  /** one row of the live screen, every column, "" for a blank cell: read once a decision */
  row(y: number): readonly PredictCell[];
  /** a guess may be drawn: the normal screen, the cursor shown, no synchronized update, no masked prompt, no composition,
   *  and a pane this device types into (not watched, mirrored, followed, recovering, an agent's, or holding a draft) */
  open(): boolean;
  /** the program has bracketed paste on: a shell's line editor is reading a line */
  lineEditor(): boolean;
  /** how many times the program turned bracketed paste off: a count that moved means the line editor stopped */
  lineEditorEnds(): number;
  /** the receive number of the last output frame that arrived for the pane (replays and other streams end guesses as they arrive) */
  received(): number;
  /** the highest receive number whose frame is parsed: behind received(), the screen is older than what arrived */
  parsed(): number;
  /** a count that moves when the pane's screen is a new one: a terminal reset */
  lifetime(): number;
  /** without a lease: another device may be typing into the pane (it watches it, sizes it, or sent input this page did not type) */
  shared(): boolean;
  /** without a lease: a count that moves when another client sized the pane, who may type into it */
  typists(): number;
  /** a count that moves when this page sent the pane input that was not its typing (an input row's Enter, the composer):
   *  the PC takes it as this connection's own, so no lease holds it back, and it ends a line with or without one */
  untyped(): number;
  /** the pane's typing lease where the PC grants it end to end; null where it does not */
  lease(): PredictLease | null;
  /** the receive number of the last live frame that turned bracketed paste on: a prompt the line editor drew anew */
  lineEditorStarted(): number;
  /** the terminal has the keyboard's focus: a prompt it shows may ask for the lease ahead of the first key */
  focused(): boolean;
  mode(): PredictiveEcho;
  requestFrame(): void;
}

/**
 * The permission to draw guesses (typingLease.ts): whether it holds now; a terminal's key that asks for it or renews it,
 * that key's echo shown, a prompt that asks for it ahead of the first key; and a terminal that may have stopped
 * qualifying (leaseDemand.ts).
 */
export interface PredictLease {
  held(): boolean;
  typing(by: LeaseWant, asks: boolean): void;
  echoed(by: LeaseWant): void;
  prompted(by: LeaseWant): void;
  recheck(): void;
}

/** why guesses are drawn or not, for Settings: `active` draws them once a line is confirmed */
export type PredictStatus = "active" | "off" | "viewer" | "editor" | "fast";

/**
 * a cell drawn over the screen: `wide` takes the column after it too; `held` is text the pty got and has yet to echo
 * (the composition echo hold, composition.ts), drawn as the program's own text: never marked as a guess, never inverse
 */
export interface PredictedCell { readonly x: number; readonly text: string; readonly wide?: true; readonly held?: true }
/** what a frame draws over the screen: guessed and held cells by row, and the cursor where they leave it, if elsewhere */
export interface PredictionPatch {
  readonly rows: ReadonlyMap<number, readonly PredictedCell[]>;
  readonly cursor: { readonly x: number; readonly y: number } | null;
}
export const NO_PREDICTION: PredictionPatch = { rows: new Map(), cursor: null };

/** Auto draws guesses once the echo round trip is above this, and stops only once it is below AUTO_OFF_MS */
const AUTO_ON_MS = 60;
const AUTO_OFF_MS = 30;
const EXPIRY_MIN_MS = 250;
/** the composition echo hold's cap (composition.ts ECHO_CAP_MS), also the expiry before any round trip was measured */
const EXPIRY_MAX_MS = 2500;
/** what a masked field prints for each key: never proof that the pane echoes what was typed */
const MASKS = new Set(["*", "\u2022"]);

type Edit = { readonly kind: "insert"; readonly text: string } | { readonly kind: "erase" | "left" | "right" | "home" | "end" };
/** a Map, so text that names an object property (`constructor`) is no key */
const KEYS: ReadonlyMap<string, Exclude<Edit["kind"], "insert">> = new Map([
  ["\x7f", "erase"], ["\b", "erase"], ["\x1b[D", "left"], ["\x1bOD", "left"], ["\x1b[C", "right"], ["\x1bOC", "right"],
  ["\x1b[H", "home"], ["\x1bOH", "home"], ["\x1b[1~", "home"], ["\x01", "home"], ["\x1b[F", "end"], ["\x1bOF", "end"], ["\x1b[4~", "end"], ["\x05", "end"],
]);

function editOf(data: string): Edit | null {
  if (/^[\x20-\x7e]$/.test(data)) return { kind: "insert", text: data };
  const kind = KEYS.get(data);
  return kind === undefined ? null : { kind };
}

const textAt = (row: readonly PredictCell[], x: number): string => row[x]?.text || " ";

interface Guess {
  readonly text: string;
  /** what the cell showed before any guess of the epoch */
  readonly original: string;
  /** the epoch's earlier guesses for the cell, in order: an echo still on its way may show one of them first */
  readonly earlier: readonly string[];
  /** how many of `earlier` the cell was seen to show: a match with one still ahead may be its echo, not this guess's */
  seen: number;
  /** the epoch's first guess, its cell changing to it: seen echoed, it proves the pane echoes */
  readonly witness: boolean;
  readonly sentAt: number;
  /** the receive number when the key went out: only output received after it can echo it */
  readonly after: number;
  expires: number | null;
}

interface Epoch {
  readonly y: number;
  /** the cursor's column when the epoch began, where the line being edited starts */
  readonly anchor: number;
  /** the row's text left of the anchor, the prompt: output that changes it is no echo */
  readonly prompt: string;
  /** the line editor's stops and the pane's lifetime when the epoch began: either moving ends it */
  readonly editorEnds: number;
  readonly lifetime: number;
  /** begun under the lease (its first key sent while held), or under the sole-viewer gates, counting `typists` from here */
  readonly leased: boolean;
  readonly typists: number;
  readonly untyped: number;
  confirmed: boolean;
  edits: number;
  /** the guessed text from the anchor to the last column, the guessed cursor in it, and where the typed text ends
   *  (a typed trailing space counts, unused columns do not) */
  line: readonly string[];
  cur: number;
  end: number;
  readonly guesses: Map<number, Guess>;
  cursorExpires: number | null;
  cursorPending: boolean;
}

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "epoch"; readonly epoch: Epoch }
  /** after a drawn guess was wrong, until the line editor stops and reads a line again (`editorEnds` moves) */
  | { readonly kind: "suspended"; readonly editorEnds: number };
const IDLE: State = { kind: "idle" };

const knownEnd = (line: readonly string[]): number => {
  let end = line.length;
  while (end > 0 && line[end - 1] === " ") end--;
  return end;
};

export class EchoPredictor {
  private state: State = IDLE;
  private srtt: number | null = null;
  private autoOn = false;
  private timer: unknown = null;
  private shownStatus: PredictStatus = "off";
  /** the receive number when the last epoch ended (or the pane was attached): only a prompt drawn after it starts one */
  private promptAfter = 0;
  /** the last frame returned a guess to draw, and the last frame painted drew one */
  private drawing = false;
  private shown = false;
  /** what waits for a frame painted without a guess: a revoke's ack, a lease given back (lose) */
  private readonly afterErase: (() => void)[] = [];
  /** this terminal's want of the pane's lease */
  private readonly want: TerminalWant;

  constructor(private readonly screen: PredictScreen, private readonly timers: ReadTimers) {
    this.want = new TerminalWant(screen);
  }

  /** a key that left for the pane (`predictable`: plain typing entered as such, not a chord, a paste or a named key) */
  typed(data: string, predictable: boolean): void {
    const lease = this.screen.lease();
    if (this.screen.mode() === "off" || !this.screen.lineEditor() || (lease === null && this.screen.shared())) { this.drop(); return; }
    this.resume();
    const edit = predictable ? editOf(data) : null;
    switch (this.state.kind) {
      // nothing is guessed until the line editor starts again, but the key is still a write the lease's wait follows
      case "suspended":
        if (lease !== null) this.want.sent(lease, edit === null, false);
        return;
      case "idle": case "epoch": break;
    }
    // a key that could be guessed asks for the lease, and any key at the prompt renews the one held; a key that goes
    // unguessed while it is asked for leaves the line unknown, as any unguessed key does: the next starts at a new prompt.
    // Any key is a write the lease's wait follows, and it uses up the prompt's hold, asking or not
    if (lease !== null) this.want.sent(lease, edit === null, edit !== null || lease.held());
    // a screen behind what arrived is no place to start a line from, nor to go on with one: output that arrived before
    // the key (a write this page never saw) may change cells the key's edit would take as settled
    const behind = this.screen.parsed() < this.screen.received();
    const live = this.state.kind === "epoch" && this.live(this.state.epoch, lease) ? this.state.epoch : null;
    const row = live === null || behind ? null : this.screen.row(live.y);
    // the key's edit may turn settled cells into guesses, which take what the screen shows there as their originals: the
    // line's settled cells, and the blank an insert would claim, must still be on the parsed screen as the line holds them
    const contradicted = live !== null && row !== null && (this.contradicted(live, row, 1) || this.moved(live, this.screen.cursor()));
    const current = behind || contradicted ? null : live;
    // an epoch the screen, another typist or the lease made stale ends here, before a draw finds it: no replacement on the
    // old prompt; one drawn and now contradicted stops all guessing until the next prompt, as a wrong guess does
    if (this.state.kind === "epoch" && current === null) {
      const shown = live !== null && live.confirmed;
      this.end();
      if (shown) {
        if (contradicted) this.state = { kind: "suspended", editorEnds: this.screen.lineEditorEnds() };
        this.screen.requestFrame();
      }
    }
    // a new line starts only at a prompt drawn after the last one ended: not on the previous command's late echo
    const fresh = !behind && this.screen.lineEditorStarted() > this.promptAfter && (lease === null || lease.held());
    const epoch = edit === null ? null : current ?? (fresh ? this.begin(lease) : null);
    if (edit === null || epoch === null || !this.apply(epoch, edit, row ?? this.screen.row(epoch.y))) { this.drop(); return; }
    this.screen.requestFrame();
  }

  /** Run as a frame is drawn, before its rows are painted: judges the guesses against the screen and returns the patch. */
  frame(): PredictionPatch {
    const patch = this.patch();
    this.drawing = patch !== NO_PREDICTION;
    return patch;
  }

  /** the frame frame() last judged is painted: what waited for the guesses to be off the screen goes once they are */
  painted(): void {
    this.shown = this.drawing;
    if (!this.shown) for (const then of this.afterErase.splice(0)) then();
  }

  /**
   * The lease went (revoked, given back, run out, the page put away): every guess goes as a drop's do, and `then` (the
   * revoke's ack, the lease given back) runs once a frame without them is painted, at once when none is on the screen.
   */
  lose(then?: () => void): void {
    const asked = this.state.kind === "epoch";
    this.drop();
    if (then === undefined) return;
    if (!this.shown) { then(); return; }
    this.afterErase.push(then);
    if (!asked) this.screen.requestFrame();
  }

  private patch(): PredictionPatch {
    const mode = this.screen.mode();
    this.shownStatus = mode === "off" ? "off" : this.screen.shared() && this.screen.lease() === null ? "viewer"
      : !this.screen.lineEditor() ? "editor" : mode === "auto" && !this.autoOn ? "fast" : "active";
    const lease = this.screen.lease();
    if (mode === "off") {
      this.end();
      // judged now, not asked for: the prompt shown with prediction off never asks once it is on
      if (lease !== null) this.want.tend(lease, this.screen.cursor(), false, this.promptAfter);
      return NO_PREDICTION;
    }
    this.resume();
    const at = this.screen.cursor();
    let patch = NO_PREDICTION;
    switch (this.state.kind) {
      case "idle": case "suspended": break;
      // scrolled back, or a screen behind what arrived: hidden, judged once it caught up
      case "epoch": if (at !== null && this.screen.parsed() >= this.screen.received()) patch = this.judge(this.state.epoch, at); break;
    }
    const epoch = this.state.kind === "epoch" ? this.state.epoch : null;
    if (lease !== null) this.want.tend(lease, at, epoch !== null && epoch.guesses.size === 0 && !epoch.cursorPending, this.promptAfter);
    // tending may have given the lease back within this draw: its release may already be on its way (nothing was shown
    // when it went), so this frame draws the epoch's guesses only if the epoch outlived it
    return this.state.kind === "epoch" && this.state.epoch === epoch ? patch : NO_PREDICTION;
  }

  /** why guesses are drawn or not, as the last frame found */
  status(): PredictStatus { return this.shownStatus; }

  /** an epoch waits to be judged: output parsed may change what it draws */
  pending(): boolean { return this.state.kind === "epoch"; }

  /** a new attach, a replay, a resize, a composition: every guess goes in a frame asked for now, and the next key waits;
   *  a stop after a wrong guess stays (only the line editor stopping and starting lifts it). Whether or not a line was
   *  being guessed (Up to recall one starts none), the next line starts only at a prompt drawn after this */
  drop(): void {
    this.promptAfter = this.screen.received();
    // no line starts at the prompt shown now: its unused hold goes too (a composition that starts and ends between two
    // looks of the lease is still remembered)
    this.want.retire();
    if (this.state.kind !== "epoch") return;
    this.end();
    this.screen.requestFrame();
  }

  /** the terminal goes and draws nothing more: what waited for its guesses to be erased goes now */
  dispose(): void {
    this.drop();
    this.want.dispose();
    this.shown = false;
    for (const then of this.afterErase.splice(0)) then();
  }

  /** another pane: the round trip measured is that pane's too */
  reset(): void {
    this.drop();
    this.end();
    this.want.reset();
    this.srtt = null;
    this.autoOn = false;
  }

  /** a stop after a wrong guess lasts until the line editor ran a line and reads the next */
  private resume(): void {
    if (this.state.kind === "suspended" && this.state.editorEnds !== this.screen.lineEditorEnds() && this.screen.lineEditor()) this.state = IDLE;
  }

  /** the epoch's screen, no input of this page's but its typing since, and its permission: the lease it began under still
   *  held, or no other typist since it began */
  private live(epoch: Epoch, lease: PredictLease | null): boolean {
    return epoch.editorEnds === this.screen.lineEditorEnds() && epoch.lifetime === this.screen.lifetime() && epoch.untyped === this.screen.untyped()
      && epoch.leased === (lease !== null) && (lease === null ? epoch.typists === this.screen.typists() : lease.held());
  }

  /**
   * Every cell of the edited line not still awaiting an echo is on the screen already, wherever the cursor is, and so are
   * the `claim` cells past it (the blank an insert takes): one the screen no longer shows as the line holds it was changed
   * by a write this page never saw (a Backspace or a line erase typed elsewhere).
   */
  private contradicted(epoch: Epoch, row: readonly PredictCell[], claim: number): boolean {
    const last = Math.min(epoch.line.length, Math.max(epoch.end, epoch.cur) + claim);
    for (let i = 0; i < last; i++) {
      if (!epoch.guesses.has(epoch.anchor + i) && textAt(row, epoch.anchor + i) !== epoch.line[i]) return true;
    }
    return false;
  }

  /** a cursor no guess is moving any more, somewhere else on the live screen: moved by a write this page never saw */
  private moved(epoch: Epoch, at: { readonly x: number; readonly y: number } | null): boolean {
    return !epoch.cursorPending && at !== null && (at.y !== epoch.y || at.x !== epoch.anchor + epoch.cur);
  }

  private begin(lease: PredictLease | null): Epoch | null {
    const at = this.screen.cursor();
    if (at === null || !this.screen.open()) return null;
    const row = this.screen.row(at.y);
    const line: string[] = [];
    for (let x = at.x; x < row.length; x++) {
      if (row[x]!.width === 2) return null;
      line.push(textAt(row, x));
    }
    const epoch: Epoch = {
      y: at.y, anchor: at.x, prompt: row.slice(0, at.x).map((cell) => cell.text || " ").join(""), editorEnds: this.screen.lineEditorEnds(), lifetime: this.screen.lifetime(),
      leased: lease !== null, typists: this.screen.typists(), untyped: this.screen.untyped(), confirmed: false, edits: 0, line, cur: 0, end: knownEnd(line), guesses: new Map(), cursorExpires: null, cursorPending: false,
    };
    this.state = { kind: "epoch", epoch };
    return epoch;
  }

  /** false when the key cannot be guessed (a line about to wrap): the epoch ends. `row` is the epoch's row as parsed now */
  private apply(epoch: Epoch, edit: Edit, row: readonly PredictCell[]): boolean {
    const next = [...epoch.line];
    let end = epoch.end;
    const from = epoch.cur;
    let cur = from;
    switch (edit.kind) {
      case "insert":
        if (Math.max(end, cur) + 1 >= next.length - 1) return false;
        end = Math.max(end, cur) + 1;
        next.splice(cur++, 0, edit.text);
        next.pop();
        break;
      case "erase":
        if (cur === 0) return true;
        end--;
        next.splice(--cur, 1);
        next.push(" ");
        break;
      case "left": if (cur === 0) return true; cur--; break;
      case "right": if (cur >= end) return true; cur++; break;
      case "home": cur = 0; break;
      case "end": cur = end; break;
    }
    const now = this.timers.now();
    const after = this.screen.received();
    const first = epoch.edits++ === 0 && edit.kind === "insert";
    for (let i = 0; i < next.length; i++) {
      if (next[i] === epoch.line[i]) continue;
      const x = epoch.anchor + i;
      const old = epoch.guesses.get(x);
      const original = old?.original ?? textAt(row, x);
      const earlier = old ? [...old.earlier, old.text] : epoch.line[i] !== original ? [epoch.line[i]!] : [];
      const text = next[i]!;
      const witness = first && i === from && text !== original && !earlier.includes(text) && !MASKS.has(text);
      epoch.guesses.set(x, { text, original, earlier, seen: 0, witness, sentAt: now, after, expires: null });
    }
    epoch.line = next;
    epoch.cur = cur;
    epoch.end = end;
    epoch.cursorPending = true;
    epoch.cursorExpires = null;
    return true;
  }

  private judge(epoch: Epoch, at: { readonly x: number; readonly y: number }): PredictionPatch {
    const row = this.screen.row(epoch.y);
    const lease = this.screen.lease();
    // the lease's expiry is checked here, at its use, before a guess is drawn
    if (!this.screen.open() || !this.screen.lineEditor() || (lease === null && this.screen.shared()) || !this.live(epoch, lease) || at.y !== epoch.y
      || row.slice(0, epoch.anchor).map((cell) => cell.text || " ").join("") !== epoch.prompt) {
      this.end();
      return NO_PREDICTION;
    }
    const now = this.timers.now();
    const parsed = this.screen.parsed();
    const expiry = this.srtt === null ? EXPIRY_MAX_MS : Math.min(EXPIRY_MAX_MS, Math.max(EXPIRY_MIN_MS, 4 * this.srtt));
    let wrong = false;
    for (const [x, guess] of epoch.guesses) {
      guess.expires ??= now + expiry;
      const shown = textAt(row, x);
      const live = parsed > guess.after;
      // the pane wrote this cell after the key went out: the cursor went past it
      const passed = live && at.x > x;
      // an echo on its way may show an earlier guess first; past the cursor, never what the cell showed before them
      const catching = guess.earlier.includes(shown) || (!passed && shown === guess.original);
      const expired = now >= guess.expires;
      // an earlier state seen: the echoes of the older edits are coming in, in order
      const next = live ? guess.earlier.indexOf(shown, guess.seen) : -1;
      // the guess's text is still one of the states ahead: this may be the older edit's echo, not this one's
      const ambiguous = guess.earlier.includes(guess.text, guess.seen);
      if (next >= 0) guess.seen = next + 1;
      // a cell settles only on output received after its key, before its deadline, once no older identical edit is ahead:
      // one that already shows the guess (an erase over a blank) keeps covering it, so an echo on its way never shows through;
      // a match past the deadline goes without confirming or timing anything
      if (shown === guess.text) {
        if (expired) epoch.guesses.delete(x);
        else if (live && !ambiguous) {
          epoch.guesses.delete(x);
          this.sample(now - guess.sentAt);
          if (guess.witness && passed) {
            epoch.confirmed = true;
            this.want.confirmed(epoch.prompt);
          }
        }
      } else if (!catching || expired) wrong = true;
    }
    if (this.contradicted(epoch, row, 0)) wrong = true;
    const cursorX = epoch.anchor + epoch.cur;
    if (epoch.cursorPending) {
      epoch.cursorExpires ??= now + expiry;
      if (at.x === cursorX) epoch.cursorPending = epoch.guesses.size > 0;
      else if (now >= epoch.cursorExpires) wrong = true;
    } else if (this.moved(epoch, at)) wrong = true;
    if (wrong) {
      const drawn = epoch.confirmed;
      this.end();
      if (drawn) this.state = { kind: "suspended", editorEnds: this.screen.lineEditorEnds() };
      return NO_PREDICTION;
    }
    this.arm(epoch, now);
    if (!epoch.confirmed || !(this.screen.mode() === "always" || this.autoOn)) return NO_PREDICTION;
    const cells = [...epoch.guesses].sort(([a], [b]) => a - b).map(([x, guess]) => ({ x, text: guess.text }));
    const cursor = epoch.cursorPending && at.x !== cursorX ? { x: cursorX, y: epoch.y } : null;
    return cells.length === 0 && cursor === null ? NO_PREDICTION : { rows: cells.length === 0 ? new Map() : new Map([[epoch.y, cells]]), cursor };
  }

  private sample(ms: number): void {
    this.srtt = this.srtt === null ? ms : this.srtt * 7 / 8 + ms / 8;
    if (this.srtt > AUTO_ON_MS) this.autoOn = true;
    else if (this.srtt < AUTO_OFF_MS) this.autoOn = false;
  }

  /** a frame at the first expiry, so a guess that never comes back is judged without output to draw */
  private arm(epoch: Epoch, now: number): void {
    this.disarm();
    let first = epoch.cursorPending && epoch.cursorExpires !== null ? epoch.cursorExpires : Infinity;
    for (const guess of epoch.guesses.values()) if (guess.expires !== null && guess.expires < first) first = guess.expires;
    if (first === Infinity) return;
    this.timer = this.timers.setTimeout(() => { this.timer = null; this.screen.requestFrame(); }, Math.max(0, first - now));
  }

  private disarm(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  /** the epoch or the stop ends with no frame of its own: frame() erases in the draw it is judging */
  private end(): void {
    this.disarm();
    this.state = IDLE;
    this.promptAfter = this.screen.received();
  }
}
