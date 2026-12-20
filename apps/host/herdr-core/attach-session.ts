import { TERMINAL_REPLAY_LINES } from "../../../packages/protocol/terminal-flow.ts";
import type { Channel, HcConnection } from "../../../packages/hc/connection.ts";
import { encodeKey } from "./key-encoding.ts";
import { KeyModeTracker } from "./key-modes.ts";
import { type Admission, type HandOff, handOver, handOverAs, UNNAMED } from "../herdr/channel.ts";

/** Asks the viewer's terminal for its colours, cursor colour and cell size; DA1 marks the end (as `hc attach` asks). */
const ASK_DISPLAY = "\x1b]10;?\x1b\\\x1b]11;?\x1b\\\x1b]12;?\x1b\\\x1b[16t\x1b[c";
/** Focus reports pick hc's active viewer, so they stay on whatever the program asks (as `hc attach` keeps them). */
const FOCUS_ON = "\x1b[?1004h";
const FOCUS_OFF = "\x1b[?1004l";
/**
 * Erases the viewer's scrollback (ED 3) and screen ahead of the history hc replays first: a viewer that kept
 * the last attach's lines (a reconnect, a recent tab coming back, a joiner's bounded replay) holds them once,
 * not once per attach. It leaves the alternate screen first, or ED 3 would clear that buffer and leave the
 * main screen's old history for the replay to double.
 */
export const CLEAR_HISTORY = "\x1b[?1049l\x1b[3J\x1b[H\x1b[2J";
/**
 * The scrollback alone, for a joiner whose bounded tail starts on the main screen: its screen stays, as a cut
 * tail of in-place updates cannot draw it again (hc has no repaint), and the tail's lines land once.
 */
export const CLEAR_JOINER_HISTORY = "\x1b[?1049l\x1b[3J";
/**
 * What hc sends right after the screen in a first paint: the win32-input-mode state (herdr-core viewers.rs
 * `first_paint`, since hc 0.1.11; its README lists it in the first paint). hc queues the whole paint before any
 * live byte and the screen's own bytes never carry it, so its first `h` or `l` ends the history replay.
 */
export const PAINT_END = "\x1b[?9001";
const PAINT_ENDED = /\x1b\[\?9001[hl]/;
/** One unmodified cursor or Home/End key, in either cursor mode's form. */
export const CURSOR_KEY = /^\x1b[[O]([ABCDHF])$/;
/** The key a CURSOR_KEY names, as hc's `terminal.keys` names it. */
export const CURSOR_KEY_NAMES: Record<string, string> = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" };
/** Coalesced FRAME_CREDIT byte threshold (quarter of hc's 256 KiB window). */
export const CREDIT_BATCH_BYTES = 64 * 1024;
/** Quiet timer before returning sub-threshold FRAME_CREDIT bytes to hc. */
export const CREDIT_QUIET_MS = 100;

type Display = { fg?: string | undefined; bg?: string | undefined; cursor?: string | undefined; cell?: [number, number] };

/** Where terminal output stands: between sequences, or inside an escape, a CSI, or an OSC/DCS/APC/PM/SOS string. */
type SequenceState = "ground" | "escape" | "csi" | "string";

/** Where `text` leaves output that stood at `state`: CAN and SUB cancel a sequence, BEL or ST ends a string. */
function sequenceAfter(state: SequenceState, text: string): SequenceState {
  // Every ESC starts afresh, even in a string: ESC \ ends it, and any other ESC begins a new sequence.
  // After the last ESC, reaching ground is final for this frame.
  let at = 0;
  if (text.includes("\x1b")) {
    state = "escape";
    at = text.lastIndexOf("\x1b") + 1;
  } else if (state === "ground") return state;
  for (; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code === 0x18 || code === 0x1a) return "ground";
    switch (state) {
      case "escape":
        if (code === 0x5b) state = "csi";
        else if (code === 0x5d || code === 0x50 || code === 0x5f || code === 0x5e || code === 0x58) state = "string";
        else if (code < 0x20 || code > 0x2f) return "ground";
        break;
      case "csi":
        if (code >= 0x40 && code <= 0x7e) return "ground";
        break;
      case "string":
        if (code === 0x07) return "ground";
        break;
    }
  }
  return state;
}

const OSC_REPLY = /\x1b\](1[012]);([^\x07\x1b]*)(?:\x07|\x1b\\)/y;
const CELL_REPLY = /\x1b\[6;(\d+);(\d+)t/y;
const DA1_REPLY = /\x1b\[\?[\d;]*c/y;

function rgb(body: string): string | undefined {
  const parts = /^rgb:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)$/i.exec(body);
  if (!parts) return undefined;
  return `#${parts.slice(1).map((part) => part.slice(0, 2).padEnd(2, part[0]!)).join("").toLowerCase()}`;
}

/** Ported from `hc attach`'s take_replies. */
export function takeReplies(input: string, display: Display): { rest: string; focus: boolean[] } {
  let at = input.indexOf("\x1b");
  if (at === -1) return { rest: input, focus: [] };
  const focus: boolean[] = [];
  let parts: string[] | null = null;
  let plainFrom = 0;
  while (at !== -1 && at < input.length) {
    let matchedLen = 0;
    const nextCode = input.charCodeAt(at + 1);
    if (nextCode === 0x5d) { // ']'
      OSC_REPLY.lastIndex = at;
      const osc = OSC_REPLY.exec(input);
      if (osc) {
        const color = rgb(osc[2]!);
        if (osc[1] === "10") display.fg = color;
        else if (osc[1] === "11") display.bg = color;
        else display.cursor = color;
        matchedLen = osc[0].length;
      }
    } else if (nextCode === 0x5b) { // '['
      const third = input.charCodeAt(at + 2);
      if (third === 0x49 || third === 0x4f) { // 'I' or 'O'
        focus.push(third === 0x49);
        matchedLen = 3;
      } else if (third === 0x36) { // '6'
        CELL_REPLY.lastIndex = at;
        const cell = CELL_REPLY.exec(input);
        if (cell) {
          display.cell = [Number(cell[2]), Number(cell[1])];
          matchedLen = cell[0].length;
        }
      } else if (third === 0x3f) { // '?'
        DA1_REPLY.lastIndex = at;
        const da1 = DA1_REPLY.exec(input);
        if (da1) matchedLen = da1[0].length;
      }
    }
    if (matchedLen > 0) {
      if (parts === null) parts = [];
      if (at > plainFrom) parts.push(input.slice(plainFrom, at));
      at += matchedLen;
      plainFrom = at;
      at = input.indexOf("\x1b", at);
    } else {
      at = input.indexOf("\x1b", at + 1);
    }
  }
  if (parts === null) return { rest: input, focus };
  if (plainFrom < input.length) parts.push(input.slice(plainFrom));
  return { rest: parts.join(""), focus };
}

export interface CoreAttachOptions {
  hc: HcConnection;
  terminal: string;
  cols: number;
  rows: number;
  onData: (data: string, source?: "display-query") => void;
  /** hc's first paint is all in onData now (its PAINT_END came): what follows is the program's live output */
  onPaintEnd: () => void;
  onExit: (code: number | null, terminalFinished?: boolean) => void;
  /** Post-paint frames that may contain control strings, including split introducers. */
  liveOutput?: { feed(data: string, atGround: boolean): void; reset(): void; close(): void };
  /** A joiner's private output stream. The original channel still owns all typing and size changes. */
  observer?: { onResize(cols: number, rows: number): void };
}

/**
 * It answers the calls the server makes on a PtySession:
 * keystrokes are DATA, a size is hc's RESIZE, and pausing holds back hc's credit, which stops the
 * stream once hc's window is spent.
 *
 * The viewer keeps the scrollback (`terminal-history`): each attach starts with the terminal's last
 * TERMINAL_REPLAY_LINES lines (all hc keeps, as a rule), main screen only, as `hc attach --history` shows them.
 */
export class CoreAttachSession {
  /** goes ahead of a joiner's cut main-screen replay, which lost the first attach's CLEAR_HISTORY */
  readonly replayPrefix = CLEAR_JOINER_HISTORY;
  readonly exited: Promise<void>;
  private channel: Channel | null = null;
  private checking: ReturnType<typeof Promise.withResolvers<boolean>> | null = null;
  private waiting: ReturnType<typeof Promise.withResolvers<boolean>> | null = null;
  private closed = false;
  private paused = false;
  private owed = 0;
  private creditTimer: ReturnType<typeof setTimeout> | undefined;
  /** writes made while the attach opens, each admitted at the pane's write gate when it was made (HandOff) */
  private typed: { data: string; automatic: boolean; admission: Admission }[] = [];
  private display: Display = {};
  private sentDisplay = "{}";
  /**
   * Asks ASK_DISPLAY, and turns focus reports on with it only on attach: xterm.js answers every
   * `ESC[?1004h` with a focus report, so turning them on again for each focus-in made every focused
   * viewer answer the others' focus-in, endlessly (#2815).
   */
  readonly askDisplay: (focusOn?: boolean) => void;
  private cols: number;
  private rows: number;
  private readonly end: CoreAttachOptions["onExit"];
  /**
   * The program's keyboard modes as hc's stream last said. The viewer's terminal learns them a link's round trip
   * later: a key typed in between was encoded in the old modes.
   */
  private readonly keyModes = new KeyModeTracker();
  /** the stream was paused: what hc sent meanwhile may not all have come, and the keyboard modes may be stale (keyboardModesCurrent) */
  private pausedOnce = false;
  /** where hc's stream stands, so a display query never lands inside a sequence a frame boundary cut */
  private sequence: SequenceState = "ground";
  /** an ask that came while hc's stream stood inside a sequence (whether it turns focus reports on), made once it ends */
  private askWaiting: boolean | null = null;

  constructor(private readonly options: CoreAttachOptions) {
    this.cols = options.cols;
    this.rows = options.rows;
    this.askDisplay = (focusOn = false) => {
      if (this.closed) return;
      if (this.sequence !== "ground") this.askWaiting = (this.askWaiting ?? false) || focusOn;
      else options.onData((focusOn ? FOCUS_ON : "") + ASK_DISPLAY, "display-query");
    };
    const { promise, resolve } = Promise.withResolvers<void>();
    this.exited = promise;
    const decoder = new TextDecoder();
    let ended = false;
    let first = true;
    /** the stream's last bytes while the first paint lasts, as a PAINT_END split across hc's frames needs them */
    let paintTail: string | null = "";
    this.end = (code, terminalFinished) => {
      if (ended) return;
      ended = true;
      this.clearCreditTimer();
      options.liveOutput?.close();
      this.closed = true;
      this.checking?.resolve(false);
      this.waiting?.resolve(false);
      this.checking = this.waiting = null;
      for (const { admission } of this.typed.splice(0)) admission.leave();
      const tail = decoder.decode();
      if (tail) options.onData(tail);
      options.onExit(code, terminalFinished);
      resolve();
    };
    const { observer } = options;
    options.hc.open("terminal.attach", {
      terminal: options.terminal, cols: options.cols, rows: options.rows, history: TERMINAL_REPLAY_LINES,
      ...(observer && { observe: true, resize_notifications: true }),
    }, {
      credit: "manual",
      ...(observer && { onResize: (cols: number, rows: number) => {
        if (this.closed) return;
        paintTail = "";
        observer.onResize(cols, rows);
      } }),
      onData: (payload) => {
        if (this.closed) return;
        this.owed += payload.length;
        this.settle();
        let text = decoder.decode(payload, { stream: true });
        this.trackCursorMode(text);
        const previous = this.sequence;
        this.sequence = sequenceAfter(previous, text);
        const end = paintTail === null ? null : PAINT_ENDED.exec(paintTail + text);
        const painted = end !== null;
        // A channel frame can contain the end of the paint and live bytes.
        // Do not discard a live clipboard event as part of the joiner's replay.
        const boundary = end ? end.index + end[0].length - (paintTail?.length ?? 0) : 0;
        const live = options.liveOutput && !observer && !this.paused && (painted || paintTail === null)
          && (previous === "string" || previous === "escape" || this.sequence === "string"
            || this.sequence === "escape" || text.includes("\x1b]")) ? text.slice(boundary) : "";
        let after = "";
        if (observer && end) {
          after = text.slice(boundary);
          text = text.slice(0, boundary);
        }
        if (paintTail !== null) paintTail = painted ? null : (paintTail + text).slice(-PAINT_END.length);
        if (text && first) {
          first = false;
          text = CLEAR_HISTORY + text;
        }
        // a program turning focus reports off would leave hc without this viewer's focus;
        // insert right after FOCUS_OFF so a trailing incomplete escape sequence at a 16 KiB chunk boundary stays intact
        if (text) options.onData(text.includes(FOCUS_OFF) ? text.replaceAll(FOCUS_OFF, FOCUS_OFF + FOCUS_ON) : text);
        if (painted) options.onPaintEnd();
        if (after && !this.closed) options.onData(after.includes(FOCUS_OFF) ? after.replaceAll(FOCUS_OFF, FOCUS_OFF + FOCUS_ON) : after);
        if (live && !this.closed && !this.paused) options.liveOutput?.feed(live, this.sequence === "ground");
        if (this.askWaiting !== null && this.sequence === "ground") {
          const focusOn = this.askWaiting;
          this.askWaiting = null;
          this.askDisplay(focusOn);
        }
      },
      onClose: (reason) => this.end(typeof reason?.["exit_code"] === "number" ? reason["exit_code"] : null,
        reason != null && "finished_ms" in reason),
    }).then(({ channel }) => {
      if (this.closed) {
        void channel.close().then(() => this.end(null));
        return;
      }
      this.channel = channel;
      if (observer) {
        this.settle();
        return;
      }
      const queued = this.typed.splice(0);
      try {
        if (this.cols !== options.cols || this.rows !== options.rows) channel.resize(this.cols, this.rows);
        for (const { data, automatic, admission } of queued) handOverAs(admission, () => automatic ? channel.writeAutomatic(data) : channel.write(data));
        void this.checkInput();
        this.settle();
        this.report();
        // the viewer's terminal answers through write(), as it answered `hc attach`
        this.askDisplay(true);
      } catch (error) {
        // a line that broke under the first writes: the session ends as on any lost line
        console.error(`herdr-core attach for ${options.terminal} failed as it opened: ${error instanceof Error ? error.message : String(error)}`);
        this.end(null);
      } finally {
        // every queued write is done at the gate, the ones never written too: none keeps the pane from a lease
        for (const { admission } of queued) admission.leave();
      }
    }, (error: unknown) => {
      // the old `hc attach` printed why in the pane; the server log is where it goes now
      console.error(`herdr-core attach for ${options.terminal} failed: ${error instanceof Error ? error.message : String(error)}`);
      this.end(null);
    });
  }

  /** hc queues a snapshot and every subsequent byte on one channel. A separate
   * terminal.read followed by the shared stream would have no common byte offset. */
  observe(view: Pick<CoreAttachOptions, "onData" | "onPaintEnd" | "onExit"> & { onResize(cols: number, rows: number): void }): Pick<CoreAttachSession, "pause" | "resume" | "kill" | "exited" | "askDisplay"> {
    return new CoreAttachSession({
      hc: this.options.hc, terminal: this.options.terminal, cols: this.cols, rows: this.rows,
      observer: view, onData: view.onData, onPaintEnd: view.onPaintEnd, onExit: view.onExit,
    });
  }

  /**
   * `automatic`: the viewer's terminal made these bytes itself (a query's answer), nobody typed them.
   * The tag comes from a client, so it holds only for what a reply looks like: escape sequences with
   * no line break. Anything else (a command and its Enter) goes as typing, whatever the client says.
   * `hand` is told when the bytes reach hc's channel (a write queued while the attach opens, once it opened), never
   * for what the session took as the viewer's own reply or focus, nor for a write after it closed. false: nothing went,
   * also when the pane's write gate is shut (another connection holds its typing lease).
   */
  write(data: string, automatic = false, hand: HandOff = UNNAMED): boolean {
    if (this.closed) return false;
    automatic &&= /^\x1b[^\r\n]*$/.test(data);
    const { rest, focus } = takeReplies(data, this.display);
    this.report();
    for (const focused of focus) {
      this.channel?.focus(focused);
      if (focused) this.askDisplay();
    }
    if (!rest) return true;
    // a lone cursor key goes in the form the program reads now, whichever the viewer's terminal still believed in
    const key = automatic ? null : CURSOR_KEY.exec(rest);
    const typed = key ? `${this.keyModes.applicationCursor ? "\x1bO" : "\x1b["}${key[1]}` : rest;
    return this.send(typed, automatic, hand);
  }

  /**
   * What a person's named keys (`esc`, `ctrl+c`, `up`) type now, in the keyboard modes hc's stream last set, for
   * typeKeys(): typed as the person's own keystrokes they go at once, where hc's `terminal.keys` holds a key until
   * nobody has typed for ~3 s (#6311). null while those modes may be stale (keyboardModesCurrent) or are not known
   * (KeyModeTracker.keyboard), or for a key or mode encodeKey leaves to hc.
   */
  encodeKeys(keys: readonly string[]): string | null {
    if (!this.keyboardModesCurrent) return null;
    const modes = this.keyModes.keyboard;
    if (modes === null) return null;
    let bytes = "";
    for (const key of keys) {
      const encoded = encodeKey(key, modes);
      if (encoded === null) return null;
      bytes += encoded;
    }
    return bytes;
  }

  /**
   * Types bytes a person made (what encodeKeys made of their keys, text they typed that waited its turn) as they are:
   * not read for the viewer terminal's replies the way write() reads its input (`ESC [ I` in them, a legacy Alt+[ then
   * I or a paste, is not a focus-in).
   */
  typeLiterally(bytes: string, hand: HandOff = UNNAMED): boolean {
    if (this.closed) return false;
    return this.send(bytes, false, hand);
  }

  /** Follows the program's keyboard modes in hc's stream (KeyModeTracker). */
  private trackCursorMode(text: string): void {
    this.keyModes.feed(text);
  }

  /** Writes now, or queues the write admitted while the attach opens. */
  private send(data: string, automatic: boolean, hand: HandOff): boolean {
    const channel = this.channel;
    if (channel) return handOver(hand, () => automatic ? channel.writeAutomatic(data) : channel.write(data)) !== false;
    const admission = hand.enter();
    if (admission === null) return false;
    this.typed.push({ data, automatic, admission });
    return true;
  }

  /** Share one receipt for a burst, and a separate one for input after the check began. Typing never waits for it. */
  confirmInput(): Promise<boolean> {
    if (this.closed || this.options.observer) return Promise.resolve(false);
    if (!this.waiting) {
      this.waiting = Promise.withResolvers<boolean>();
      if (this.channel && !this.checking) queueMicrotask(() => { void this.checkInput(); });
    }
    return this.waiting.promise;
  }

  private async checkInput(): Promise<void> {
    if (!this.channel || !this.waiting || this.checking || this.closed) return;
    const batch = this.waiting;
    this.checking = batch;
    this.waiting = null;
    const received = await this.channel.confirmInput?.();
    batch.resolve(received === true && !this.closed);
    this.checking = null;
    if (this.waiting) void this.checkInput();
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.channel?.resize(cols, rows);
  }

  /**
   * Nothing to do: `hc attach` sends RESIZE only when its grid changed, and a same-size RESIZE would
   * make this viewer the active one, taking the size from whoever works in the terminal.
   */
  winch(): void {}

  /**
   * Whether a lone cursor key can go in the cursor mode (DECCKM) this attach tracks, as write() sends it: once hc's
   * first paint has ended (before it, the paint's mode bytes may not have come), and not while the stream is paused
   * (a viewer behind on output holds hc's credit back), as hc may hold output that changed the mode and only hc's
   * `terminal.keys` reads it. Otherwise the key goes through `terminal.keys`, which holds it until nobody has typed
   * for ~3 s (#6311).
   *
   * This is a trade-off, not proof the mode is fresh. resume() gives hc credit back; it does not show that what hc
   * held has come. A DECCKM change (or a reset that clears it) still on its way when the person presses an arrow right
   * after a resume sends the arrow, and every repeat until that output lands, in the old cursor form. That window is
   * the one every lone cursor key had before #6315; a named key, where a stale kitty or modifyOtherKeys mode would type
   * a different key, never takes it (keyboardModesCurrent).
   */
  get cursorModeCurrent(): boolean {
    return this.keyModes.painted && !this.paused;
  }

  /**
   * Whether the keyboard modes this attach parsed are hc's latest, for a person's named keys (encodeKeys): once hc's
   * first paint has set them, and never again after the stream was paused. Output hc sent or held meanwhile may have
   * changed them (a kitty push, where a wrong guess types the wrong key, not just the other cursor form), and nothing
   * proves it has all come: this attach counts the bytes it received, not the ones hc sent, and the stream carries no
   * mark that says it caught up. So from the first pause until the attach ends (a new attach starts from hc's first
   * paint again), named keys go through hc's `terminal.keys`, which reads hc's own screen.
   */
  private get keyboardModesCurrent(): boolean {
    return this.keyModes.painted && !this.pausedOnce;
  }

  pause(): void {
    if (!this.paused) this.flushCredit();
    this.paused = true;
    this.pausedOnce = true;
    this.options.liveOutput?.reset();
  }

  resume(): void {
    const wasPaused = this.paused;
    this.paused = false;
    if (wasPaused) this.flushCredit();
    else this.settle();
  }

  /**
   * Detaches; `exited` settles when `Channel.close` does: hc answered, or its line ended, so a next
   * attach cannot overlap this one.
   */
  kill(): void {
    if (this.closed) return;
    if (!this.paused) this.flushCredit();
    this.clearCreditTimer();
    this.closed = true;
    this.options.liveOutput?.close();
    if (this.channel) void this.channel.close().then(() => this.end(null));
  }

  /** As `kill`: hc reads the close after what was typed, both going over the one connection in the order written. */
  leave(): void {
    this.kill();
  }

  private report(): void {
    const json = JSON.stringify(this.display);
    if (!this.channel || json === this.sentDisplay) return;
    this.sentDisplay = json;
    this.channel.facts(this.display);
  }

  private clearCreditTimer(): void {
    if (this.creditTimer === undefined) return;
    clearTimeout(this.creditTimer);
    this.creditTimer = undefined;
  }

  private flushCredit(): void {
    this.clearCreditTimer();
    if (this.paused || !this.channel || this.owed === 0) return;
    const bytes = this.owed;
    this.owed = 0;
    this.channel.credit(bytes);
  }

  private settle(): void {
    if (this.paused || !this.channel || this.owed === 0) return;
    // Native SDK iterators wait for each frame's credit. They cannot fill a batch while waiting.
    if (this.channel.creditPerFrame || this.owed >= CREDIT_BATCH_BYTES) {
      this.flushCredit();
      return;
    }
    if (this.creditTimer === undefined) {
      this.creditTimer = setTimeout(() => {
        this.creditTimer = undefined;
        this.flushCredit();
      }, CREDIT_QUIET_MS);
      this.creditTimer.unref?.();
    }
  }
}

