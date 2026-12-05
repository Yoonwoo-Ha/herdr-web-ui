import { TERMINAL_HISTORY_LINES } from "../../shared/terminal-flow.ts";
import type { Channel, HcConnection } from "./connection.ts";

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

type Display = { fg?: string; bg?: string; cursor?: string; cell?: [number, number] };

/** Where terminal output stands: between sequences, or inside an escape, a CSI, or an OSC/DCS/APC/PM/SOS string. */
type SequenceState = "ground" | "escape" | "csi" | "string" | "string-escape";

/** Where `text` leaves output that stood at `state`: CAN and SUB cancel a sequence, BEL or ST ends a string. */
function sequenceAfter(state: SequenceState, text: string): SequenceState {
  const len = text.length;
  for (let at = 0; at < len; at++) {
    if (state === "ground") {
      // In ground state, CAN/SUB keep state at "ground"; only ESC (0x1b) can transition out.
      const esc = text.indexOf("\x1b", at);
      if (esc === -1) return "ground";
      state = "escape";
      at = esc;
      continue;
    }
    const code = text.charCodeAt(at);
    if (code === 0x18 || code === 0x1a) {
      state = "ground";
      continue;
    }
    switch (state) {
      case "escape":
        if (code === 0x5b) state = "csi";
        else if (code === 0x5d || code === 0x50 || code === 0x5f || code === 0x5e || code === 0x58) state = "string";
        // an intermediate (0x20-0x2f) or another ESC keeps it an escape
        else if (code !== 0x1b && (code < 0x20 || code > 0x2f)) state = "ground";
        break;
      case "csi":
        if (code === 0x1b) state = "escape";
        else if (code >= 0x40 && code <= 0x7e) state = "ground";
        break;
      case "string":
        if (code === 0x07) state = "ground";
        else if (code === 0x1b) state = "string-escape";
        break;
      case "string-escape":
        // ESC \ is ST; any other byte follows an ESC that ended the string, so it is read as an escape's
        if (code === 0x5c) state = "ground";
        else {
          state = "escape";
          at--;
        }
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
  onExit: (code: number | null) => void;
}

/**
 * It answers the calls the server makes on a PtySession:
 * keystrokes are DATA, a size is hc's RESIZE, and pausing holds back hc's credit, which stops the
 * stream once hc's window is spent.
 *
 * The viewer keeps the scrollback (`terminal-history`): each attach starts with the terminal's last
 * TERMINAL_HISTORY_LINES lines, main screen only, as `hc attach --history` shows them.
 */
export class CoreAttachSession {
  /** goes ahead of a joiner's cut main-screen replay, which lost the first attach's CLEAR_HISTORY */
  readonly replayPrefix = CLEAR_JOINER_HISTORY;
  readonly exited: Promise<void>;
  private channel: Channel | null = null;
  private closed = false;
  private paused = false;
  private owed = 0;
  private typed: { data: string; automatic: boolean }[] = [];
  private display: Display = {};
  private sentDisplay = "{}";
  /**
   * Asks ASK_DISPLAY, and turns focus reports on with it only on attach: xterm.js answers every
   * `ESC[?1004h` with a focus report, so turning them on again for each focus-in made every focused
   * viewer answer the others' focus-in, endlessly (#2815).
   */
  private readonly ask: (focusOn?: boolean) => void;
  private cols: number;
  private rows: number;
  private readonly end: (code: number | null) => void;
  /**
   * The program's cursor mode (DECCKM) as hc's stream last said. The viewer's terminal learns it a link's round trip
   * later: a key typed in between was encoded in the old mode.
   */
  private applicationCursor = false;
  /** where hc's stream stands in a sequence that may change the cursor mode, carried from frame to frame */
  private modeParse: "ground" | "escape" | "csi" | "private" | "bang" = "ground";
  private modeParams = "";
  /** where hc's stream stands, so a display query never lands inside a sequence a frame boundary cut */
  private sequence: SequenceState = "ground";
  /** an ask that came while hc's stream stood inside a sequence (whether it turns focus reports on), made once it ends */
  private askWaiting: boolean | null = null;

  constructor(options: CoreAttachOptions) {
    this.cols = options.cols;
    this.rows = options.rows;
    this.ask = (focusOn = false) => {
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
    this.end = (code) => {
      if (ended) return;
      ended = true;
      this.closed = true;
      const tail = decoder.decode();
      if (tail) options.onData(tail);
      options.onExit(code);
      resolve();
    };
    options.hc.open("terminal.attach", { terminal: options.terminal, cols: options.cols, rows: options.rows, history: TERMINAL_HISTORY_LINES }, {
      credit: "manual",
      onData: (payload) => {
        this.owed += payload.length;
        this.settle();
        let text = decoder.decode(payload, { stream: true });
        this.trackCursorMode(text);
        this.sequence = sequenceAfter(this.sequence, text);
        const painted = paintTail !== null && PAINT_ENDED.test(paintTail + text);
        if (paintTail !== null) paintTail = painted ? null : (paintTail + text).slice(-PAINT_END.length);
        if (text && first) {
          first = false;
          text = CLEAR_HISTORY + text;
        }
        // a program turning focus reports off would leave hc without this viewer's focus;
        // insert right after FOCUS_OFF so a trailing incomplete escape sequence at a 16 KiB chunk boundary stays intact
        if (text) options.onData(text.includes(FOCUS_OFF) ? text.replaceAll(FOCUS_OFF, FOCUS_OFF + FOCUS_ON) : text);
        if (painted) options.onPaintEnd();
        if (this.askWaiting !== null && this.sequence === "ground") {
          const focusOn = this.askWaiting;
          this.askWaiting = null;
          this.ask(focusOn);
        }
      },
      onClose: (reason) => this.end(typeof reason?.["exit_code"] === "number" ? reason["exit_code"] : null),
    }).then(({ channel }) => {
      if (this.closed) {
        void channel.close().then(() => this.end(null));
        return;
      }
      this.channel = channel;
      if (this.cols !== options.cols || this.rows !== options.rows) channel.resize(this.cols, this.rows);
      for (const { data, automatic } of this.typed) this.send(data, automatic);
      this.typed = [];
      this.settle();
      this.report();
      // the viewer's terminal answers through write(), as it answered `hc attach`
      this.ask(true);
    }, (error: unknown) => {
      // the old `hc attach` printed why in the pane; the server log is where it goes now
      console.error(`herdr-core attach for ${options.terminal} failed: ${error instanceof Error ? error.message : String(error)}`);
      this.end(null);
    });
  }

  /**
   * `automatic`: the viewer's terminal made these bytes itself (a query's answer), nobody typed them.
   * The tag comes from a client, so it holds only for what a reply looks like: escape sequences with
   * no line break. Anything else (a command and its Enter) goes as typing, whatever the client says.
   */
  write(data: string, automatic = false): boolean {
    if (this.closed) return false;
    automatic &&= /^\x1b[^\r\n]*$/.test(data);
    const { rest, focus } = takeReplies(data, this.display);
    this.report();
    for (const focused of focus) {
      this.channel?.focus(focused);
      if (focused) this.ask();
    }
    if (!rest) return true;
    // a lone cursor key goes in the form the program reads now, whichever the viewer's terminal still believed in
    const key = automatic ? null : CURSOR_KEY.exec(rest);
    const typed = key ? `${this.applicationCursor ? "\x1bO" : "\x1b["}${key[1]}` : rest;
    if (this.channel) this.send(typed, automatic);
    else this.typed.push({ data: typed, automatic });
    return true;
  }

  /**
   * Follows DECCKM as xterm does: `CSI ? … 1 … h/l` with 1 a top-level parameter (`?01h` too, `?1004:1h` is mode
   * 1004's), and the resets that put it back to normal mode, RIS (`ESC c`) and DECSTR (`CSI ! p`).
   */
  private trackCursorMode(text: string): void {
    let at = this.modeParse === "ground" ? text.indexOf("\x1b") : 0;
    while (at !== -1 && at < text.length) {
      const char = text[at]!;
      if (char === "\x1b") this.modeParse = "escape";
      else {
        switch (this.modeParse) {
          case "ground":
            break;
          case "escape":
            if (char === "c") this.applicationCursor = false;
            this.modeParse = char === "[" ? "csi" : "ground";
            break;
          case "csi":
            this.modeParams = "";
            this.modeParse = char === "?" ? "private" : char === "!" ? "bang" : "ground";
            break;
          case "bang":
            if (char === "p") this.applicationCursor = false;
            this.modeParse = "ground";
            break;
          case "private": {
            const code = char.charCodeAt(0);
            if ((code >= 0x30 && code <= 0x39) || code === 0x3b || code === 0x3a) {
              if (this.modeParams.length < 256) this.modeParams += char;
              break;
            }
            if ((char === "h" || char === "l") && hasParamOne(this.modeParams)) {
              this.applicationCursor = char === "h";
            }
            this.modeParse = "ground";
            break;
          }
        }
      }
      at = this.modeParse === "ground" ? text.indexOf("\x1b", at + 1) : at + 1;
    }
  }

  private send(data: string, automatic: boolean): void {
    if (automatic) this.channel!.writeAutomatic(data);
    else this.channel!.write(data);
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
   * Whether the cursor mode this attach parsed is hc's latest: while the stream is paused (a viewer behind on output
   * holds hc's credit back), hc may hold output that changed the mode, and only hc's `terminal.keys` reads it.
   */
  get modeCurrent(): boolean {
    return !this.paused;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.settle();
  }

  /**
   * Detaches; `exited` settles when `Channel.close` does: hc answered, or its line ended, so a next
   * attach cannot overlap this one.
   */
  kill(): void {
    if (this.closed) return;
    this.closed = true;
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

  private settle(): void {
    if (this.paused || !this.channel || this.owed === 0) return;
    this.channel.credit(this.owed);
    this.owed = 0;
  }
}

/** True when a CSI private parameter list contains a top-level numeric parameter equal to 1 (e.g. "1", "01", "25;1"). */
function hasParamOne(params: string): boolean {
  let start = 0;
  const len = params.length;
  while (start < len) {
    let end = params.indexOf(";", start);
    if (end === -1) end = len;
    if (end > start) {
      let digitsOnly = true;
      let val = 0;
      for (let i = start; i < end; i++) {
        const c = params.charCodeAt(i);
        if (c < 0x30 || c > 0x39) { digitsOnly = false; break; }
        val = val * 10 + (c - 0x30);
        if (val > 1) { digitsOnly = false; break; }
      }
      if (digitsOnly && val === 1) return true;
    }
    start = end + 1;
  }
  return false;
}
