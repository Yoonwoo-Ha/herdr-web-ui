/**
 * The host-free core of the wrapper over libghostty-vt compiled to WebAssembly; module.ts holds the module itself.
 *
 * A GhosttyEngine owns one terminal and one render state. Each frame hands every changed row to the caller as
 * runs of text that share one style, and lists the Kitty images on screen with their pixels. Reading rows (rows.ts),
 * searching the kept text (search.ts) and encoding input (input.ts) work over the engine's memory (memory.ts), with
 * the handles and state the engine owns handed in by each public method.
 *
 * An engine made with `events` is a terminal screen's: the module calls back into it (through a small helper
 * module, as Bun has no WebAssembly.Function) with its replies, holds, bells and clipboard writes, and its
 * frames keep showing the frame a synchronized-output hold began with; it also follows win32-input-mode and
 * records a trap on its module. One without them (the browser's) adds nothing to the module's own behaviour:
 * no callback, no 9001 watch and no trap bookkeeping, each call running as the browser's loader always had it.
 */
import { encodeKey, encodeMouse, encodePaste, type Coder } from "./input.ts";
import { AT, check, EngineMemory, SCRATCH_BYTES } from "./memory.ts";
import type { GhosttyExports, GhosttyModule } from "./module.ts";
import { drawRows, hex, rowCells, rowContinues, rowText, type RowStyles } from "./rows.ts";
import { lineAt, search, searchStep, textOf, wordAt } from "./search.ts";
import type {
  ColorForm, EngineCell, EngineColors, EngineCursor, EngineEffect, EngineEvents, EngineHistory, EngineKey, EngineModes, EngineMouse,
  EngineOptions, EngineRowText, EngineScreen, GhosttyCursor, GhosttyImage, GhosttyPixels, GhosttyRun, RunColor, Rgb, ScreenPoint, ScreenRange,
  WrittenColor,
} from "./types.ts";

// DEC private modes as ghostty_mode_new() encodes them (a DEC mode is its own number)
const MODE = {
  appCursor: 1, x10Mouse: 9, cursorShown: 25, appKeypad: 66, normalMouse: 1000, buttonMouse: 1002, anyMouse: 1003, focus: 1004, utf8Mouse: 1005,
  sgrMouse: 1006, altScroll: 1007, urxvtMouse: 1015, sgrPixelsMouse: 1016, bracketedPaste: 2004, syncOutput: 2026, graphemeCluster: 2027,
} as const;
const WIN32_INPUT_MODE = 9001;
/** DECCOLM: a program switches the grid to 80 or 132 columns with it */
const DECCOLM = 3;
const PALETTE_SIZE = 256;

export class GhosttyEngine {
  private readonly module: GhosttyModule;
  private readonly x: GhosttyExports;
  private readonly e: GhosttyModule["enums"];
  private readonly f: GhosttyModule["fields"];
  private readonly terminal: number;
  private readonly state: number;
  private readonly iterator: number;
  private readonly cells: number;
  private readonly images: number;
  private readonly slot: number;
  private readonly mem: EngineMemory;
  private readonly scratch: number;
  private readonly events: EngineEvents | undefined;
  private userdata: number | null = null;
  private input = 0;
  private inputCap = 0;
  private placementsGeneration = -1;
  /** the cursor the last frame() saw: libghostty marks no row dirty when only the cursor moves */
  private lastCursorSet = false;
  private lastCursorVisible = false;
  private lastCursorX = 0;
  private lastCursorY = 0;
  private lastCursorStyle = 0;
  private lastCursorBlinking = false;
  private readonly rowStyleCache: RowStyles = new Map();
  private cachedPalette: string[] | null = null;
  private size: { cols: number; rows: number; cellW: number; cellH: number };
  /** whether a synchronized-output hold is on: frames then come from the render state captured when it began */
  private held = false;
  private renderedScreen: EngineScreen | null = null;
  private contentVersion = 0;
  /** since the last resize the program switched its columns (DECCOLM), or the terminal was reset: the grid may not be the size the engine was given */
  private gridTouched = false;
  private win32Input = false;
  private browserResets = 0;
  /** where the written bytes stand in a `CSI ? Pm h|l` that may name 9001, carried from one write to the next */
  private scan: "ground" | "esc" | "csi" | "private" = "ground";
  private scanParam = 0;
  private scanNames9001 = false;
  private scanNamesColumns = false;
  /** an error a callback of the caller threw while the module ran: kept out of the wasm frames and thrown after them */
  private callbackError: unknown = null;
  private readonly keyCoder: Coder = { encoder: 0, event: 0 };
  private readonly mouseCoder: Coder = { encoder: 0, event: 0 };
  private searcher = 0;
  /** set on a screen's engine by dispose(): every later call refuses */
  private disposed = false;

  constructor(module: GhosttyModule, cols: number, rows: number, options: EngineOptions) {
    if (module.trap) throw new Error("ghostty-vt: the module trapped earlier and cannot make a terminal", { cause: module.trap });
    const exports = module.exports;
    this.module = module;
    this.x = exports;
    this.e = module.enums;
    this.f = module.fields;
    this.size = { cols, rows, cellW: 0, cellH: 0 };
    this.events = options.events;
    // what a screen's engine that fails half made undoes, newest first
    const undo: (() => void)[] = [];
    try {
      this.slot = exports.ghostty_wasm_alloc_opaque();
      if (this.events) {
        // a screen's engine refuses a slot the module had no room for before any call writes through it, and frees it
        if (this.slot === 0) throw new Error("ghostty-vt: no memory for the engine's handle slot");
        undo.push(() => exports.ghostty_wasm_free_opaque(this.slot));
      }
      this.mem = new EngineMemory(module, this.events !== undefined);
      this.scratch = this.mem.scratch;
      undo.push(() => exports.ghostty_wasm_free(this.scratch, SCRATCH_BYTES));
      const take = (result: number, what: string, free: (handle: number) => void): number => {
        check(result, what);
        const handle = exports.ghostty_wasm_take_opaque(this.slot);
        undo.push(() => free(handle));
        return handle;
      };
      this.terminal = take(exports.ghostty_terminal_new(0, this.slot, cols, rows), "terminal_new", exports.ghostty_terminal_free);
      this.state = take(exports.ghostty_render_state_new(0, this.slot), "render_state_new", exports.ghostty_render_state_free);
      this.iterator = take(exports.ghostty_render_state_row_iterator_new(0, this.slot), "row_iterator_new", exports.ghostty_render_state_row_iterator_free);
      this.cells = take(exports.ghostty_render_state_row_cells_new(0, this.slot), "row_cells_new", exports.ghostty_render_state_row_cells_free);
      this.images = take(exports.ghostty_render_state_image_iterator_new(0, this.slot), "image_iterator_new", exports.ghostty_render_state_image_iterator_free);
      this.setUp(module, options, undo);
      // every handle is taken, so a screen's engine needs its slot no more (the browser's keeps its loader's ways)
      if (this.events) exports.ghostty_wasm_free_opaque(this.slot);
    } catch (error) {
      // a screen's engine leaves nothing behind: its route goes, what it made is freed, and a trap marks the
      // module as one in any later call would; the browser's fails as its loader always had it
      if (options.events) {
        if (error instanceof WebAssembly.RuntimeError) {
          module.trapped(error, this);
          if (this.userdata !== null) module.disconnect(this.userdata);
        } else for (const step of undo.reverse()) step();
      }
      throw error;
    }
  }

  /** the options and, on a screen's engine, the callbacks: the constructor's second half */
  private setUp(module: GhosttyModule, options: EngineOptions, undo: (() => void)[]): void {
    const exports = this.x;
    const option = this.e.GhosttyTerminalOption;
    this.mem.view().setBigUint64(this.scratch, options.images === false ? 0n : options.images, true);
    check(exports.ghostty_terminal_set(this.terminal, option.KITTY_IMAGE_STORAGE_LIMIT, this.scratch), "image storage limit");
    if (options.widths === "core") this.setModeConfig(option.MODE_DEFAULT, MODE.graphemeCluster, true);
    if (options.scrollbackBytes !== undefined) this.setHistoryBytes(options.scrollbackBytes);

    if (this.events) {
      const { userdata, slots } = module.connect({
        reply: (ptr, len) => this.callback(() => this.events?.onReply?.(new Uint8Array(this.x.memory.buffer, ptr, len).slice())),
        size: (out) => {
          const grid = this.grid();
          const dv = this.mem.view();
          const report = this.f.GhosttySizeReportSize;
          dv.setUint16(out + report.rows, grid.rows, true);
          dv.setUint16(out + report.columns, grid.cols, true);
          dv.setUint32(out + report.cell_width, this.size.cellW, true);
          dv.setUint32(out + report.cell_height, this.size.cellH, true);
          return true;
        },
        bell: () => this.callback(() => this.events?.onEffect?.({ type: "bell" })),
        hold: (held) => this.setHeld(held),
        clipboardWrite: (request) => this.callback(() => this.events?.onEffect?.(this.readClipboardWrite(request))),
      });
      this.userdata = userdata;
      undo.push(() => module.disconnect(userdata));
      check(exports.ghostty_terminal_set(this.terminal, option.USERDATA, userdata), "userdata");
      check(exports.ghostty_terminal_set(this.terminal, option.WRITE_PTY, slots.reply), "write_pty callback");
      check(exports.ghostty_terminal_set(this.terminal, option.SIZE, slots.size), "size callback");
      check(exports.ghostty_terminal_set(this.terminal, option.BELL, slots.bell), "bell callback");
      check(exports.ghostty_terminal_set(this.terminal, option.RENDER_HOLD, slots.hold), "render_hold callback");
      check(exports.ghostty_terminal_set(this.terminal, option.CLIPBOARD_WRITE, slots.clipboardWrite), "clipboard_write callback");
    }
  }

  /** runs one public call: refuses on a trapped module, records a screen engine's trap, and throws what a callback threw */
  private guard<T>(run: () => T): T {
    const trap = this.module.trap;
    if (trap) throw new Error("ghostty-vt: the module trapped earlier; make a new one", { cause: trap });
    if (this.disposed) throw new Error("ghostty-vt: the engine was disposed");
    let result: T;
    try {
      result = run();
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError && this.events) this.module.trapped(error, this);
      // the call's own error is the one reported: a callback's from the same call must not surface on the next
      this.callbackError = null;
      throw error;
    }
    const failed = this.callbackError;
    if (failed !== null) {
      this.callbackError = null;
      throw failed;
    }
    return result;
  }

  /** a callback of the caller's, run while the module waits: a throw must not unwind through the wasm frames */
  private callback(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.callbackError ??= error;
    }
  }

  private readClipboardWrite(request: number): EngineEffect {
    const dv = this.mem.view();
    const write = this.f.GhosttyClipboardWrite, content = this.f.GhosttyClipboardContent, string = this.f.GhosttyString;
    const location = this.e.GhosttyClipboardLocation;
    const where = dv.getUint32(request + write.location, true);
    const list = dv.getUint32(request + write.contents, true);
    const count = dv.getUint32(request + write.contents_len, true);
    const bytes = (at: number): Uint8Array =>
      new Uint8Array(this.x.memory.buffer, dv.getUint32(at + string.ptr, true), dv.getUint32(at + string.len, true)).slice();
    const contents = Array.from({ length: count }, (_, index) => {
      const item = list + index * this.module.sizes.GhosttyClipboardContent;
      return { mime: new TextDecoder().decode(bytes(item + content.mime)), data: bytes(item + content.data) };
    });
    return { type: "clipboardWrite", location: where === location.SELECTION ? "selection" : where === location.PRIMARY ? "primary" : "standard", contents };
  }

  /** feeds bytes to the terminal as they are */
  write(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    // the browser's loader writes in many small pieces: its engines feed the module directly, as they always did
    if (!this.events) return this.feed(bytes);
    this.guard(() => this.feed(bytes));
  }

  private onAlternate(): boolean {
    return this.getU32(this.e.GhosttyTerminalData.ACTIVE_SCREEN) === this.e.GhosttyTerminalScreen.ALTERNATE;
  }

  private reserveInput(length: number): void {
    if (length > this.inputCap) {
      const cap = Math.max(length, 64 * 1024);
      if (this.events) {
        // a screen's: allocated before the old one is freed, so a refused write keeps it
        const next = this.mem.allocate(cap, "a write");
        if (this.input) this.x.ghostty_wasm_free(this.input, this.inputCap);
        this.input = next;
        this.inputCap = cap;
      } else {
        // the browser's: freed first, exactly as its loader always had it, so the allocator can hand the freed
        // block back and the page's one memory grows no more than it did
        if (this.input) this.x.ghostty_wasm_free(this.input, this.inputCap);
        this.inputCap = cap;
        this.input = this.mem.allocate(cap, "a write");
      }
    }
  }

  private feed(bytes: Uint8Array): void {
    this.cachedPalette = null;
    this.reserveInput(bytes.length);
    if (this.events) this.followWrittenModes(bytes);
    new Uint8Array(this.x.memory.buffer, this.input, bytes.length).set(bytes);
    this.changeContent(() => this.x.ghostty_terminal_vt_write(this.terminal, this.input, bytes.length));
  }

  /**
   * A hold can capture midway through a write or resize, before that call changes more text. Mark both boundaries,
   * also on failure: such a snapshot must never authorize a read of the terminal after the call. No parser mirror
   * or history copy is needed. The browser does not use frame-bound reads and keeps its existing behavior.
   */
  private changeContent(run: () => void): void {
    if (!this.events) return run();
    this.contentVersion++;
    try {
      run();
    } finally {
      this.contentVersion++;
    }
  }

  /**
   * Follows `CSI ? Pm h` and `CSI ? Pm l` naming 9001 (win32-input-mode), which the module parses but does not
   * keep, or 3 (DECCOLM, which changes the grid's columns), and a full reset (ESC c), across writes. Only the byte after an ESC and the inside of a `CSI ?`
   * are looked at: any other sequence is skipped to the next ESC, so plain and styled output costs one
   * indexOf per escape sequence. Screen lifetime is reported by the module, not inferred here.
   */
  private followWrittenModes(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at++) {
      const byte = bytes[at]!;
      if (this.scan === "ground") {
        const next = bytes.indexOf(0x1b, at);
        if (next < 0) return;
        at = next;
        this.scan = "esc";
        continue;
      }
      if (byte === 0x1b) { this.scan = "esc"; continue; }
      if (byte === 0x18 || byte === 0x1a) { this.scan = "ground"; continue; }
      switch (this.scan) {
        case "esc":
          if (byte === 0x63) {
            this.win32Input = false;
            this.gridTouched = true;
          }
          this.scan = byte === 0x5b ? "csi" : "ground";
          continue;
        case "csi":
          this.scan = byte === 0x3f ? "private" : "ground";
          this.scanParam = 0;
          this.scanNames9001 = false;
          this.scanNamesColumns = false;
          continue;
        case "private":
          if (byte >= 0x30 && byte <= 0x39) this.scanParam = Math.min(this.scanParam * 10 + byte - 0x30, 1e6);
          else if (byte === 0x3b) {
            if (this.scanParam === WIN32_INPUT_MODE) this.scanNames9001 = true;
            if (this.scanParam === DECCOLM) this.scanNamesColumns = true;
            this.scanParam = 0;
          } else if (byte >= 0x40 && byte <= 0x7e) {
            if ((byte === 0x68 || byte === 0x6c) && (this.scanNames9001 || this.scanParam === WIN32_INPUT_MODE)) this.win32Input = byte === 0x68;
            if ((byte === 0x68 || byte === 0x6c) && (this.scanNamesColumns || this.scanParam === DECCOLM)) this.gridTouched = true;
            this.scan = "ground";
          }
      }
    }
  }

  private setModeConfig(option: number, mode: number, on: boolean): void {
    const dv = this.mem.view();
    const config = this.scratch + AT.mode;
    dv.setUint16(config + this.f.GhosttyTerminalModeConfig.mode, mode, true);
    dv.setUint8(config + this.f.GhosttyTerminalModeConfig.value, on ? 1 : 0);
    check(this.x.ghostty_terminal_set(this.terminal, option, config), `mode ${mode}`);
  }

  /** sets a terminal mode as ghostty_mode_new() encodes it (a DEC private mode is its own number) */
  setMode(mode: number, on: boolean): void {
    if (mode === DECCOLM) this.gridTouched = true;
    // the browser's loader toggles 2027 around every emoji joiner: as with write, no guard on its engines
    if (!this.events) return this.setModeConfig(this.e.GhosttyTerminalOption.MODE, mode, on);
    this.guard(() => this.changeContent(() => {
      this.setModeConfig(this.e.GhosttyTerminalOption.MODE, mode, on);
      // setting the mode this way does not call back: a hold begins or ends here, as the program's own bytes would make it
      if (mode === MODE.syncOutput) this.setHeld(on);
    }));
  }

  private getMode(mode: number): boolean {
    const dv = this.mem.view();
    const config = this.scratch + AT.mode;
    dv.setUint16(config + this.f.GhosttyTerminalModeConfig.mode, mode, true);
    dv.setUint8(config + this.f.GhosttyTerminalModeConfig.value, 0);
    check(this.x.ghostty_terminal_get(this.terminal, this.e.GhosttyTerminalData.MODE, config), `mode ${mode}`);
    return this.mem.view().getUint8(config + this.f.GhosttyTerminalModeConfig.value) !== 0;
  }

  private getU32(key: number): number {
    this.mem.view().setUint32(this.scratch, 0, true);
    check(this.x.ghostty_terminal_get(this.terminal, key, this.scratch), `terminal_get ${key}`);
    return this.mem.view().getUint32(this.scratch, true);
  }

  /**
   * The grid the terminal has now, which a program can switch from the size it was given (DECCOLM: 80 or 132
   * columns), or that size where the module cannot say. It never throws: the module's size callback asks it.
   */
  private grid(): { cols: number; rows: number } {
    const read = (key: number): number | undefined => {
      this.mem.view().setUint16(this.scratch, 0, true);
      return this.x.ghostty_terminal_get(this.terminal, key, this.scratch) === 0 ? this.mem.view().getUint16(this.scratch, true) : undefined;
    };
    const data = this.e.GhosttyTerminalData;
    return { cols: read(data.COLS) ?? this.size.cols, rows: read(data.ROWS) ?? this.size.rows };
  }

  /** Whether the program shows the cursor (DECTCEM, DEC 25), as written, not as the last frame drew it. */
  cursorShown(): boolean {
    return this.guard(() => this.getMode(MODE.cursorShown));
  }

  /** Whether the program has bracketed paste on (DEC 2004): a shell's line editor reads a line while it is. */
  bracketedPaste(): boolean {
    return this.guard(() => this.getMode(MODE.bracketedPaste));
  }

  /** Fast single-mode query for synchronized output (DEC 2026) without polling all 17 modes. */
  syncOutput(): boolean {
    return this.guard(() => this.getMode(MODE.syncOutput));
  }

  /** Fast query for active mouse reporting mode without polling all 17 modes. */
  mouseMode(): EngineModes["mouse"] {
    return this.guard(() =>
      this.getMode(MODE.anyMouse) ? "any"
        : this.getMode(MODE.buttonMouse) ? "button"
        : this.getMode(MODE.normalMouse) ? "normal"
        : this.getMode(MODE.x10Mouse) ? "x10"
        : "none",
    );
  }

  modes(): EngineModes {
    return this.guard(() => {
      const data = this.e.GhosttyTerminalData;
      const on = (mode: number): boolean => this.getMode(mode);
      this.mem.view().setUint8(this.scratch, 0);
      check(this.x.ghostty_terminal_get(this.terminal, data.KITTY_KEYBOARD_FLAGS, this.scratch), "kitty keyboard flags");
      const kittyFlags = this.mem.view().getUint8(this.scratch);
      let screens = this.browserResets;
      if (this.events) {
        check(this.x.ghostty_terminal_get(this.terminal, data.SCREEN_GENERATION, this.scratch), "screen generation");
        screens = Number(this.mem.view().getBigUint64(this.scratch, true));
      }
      // with several on, the most capable wins: a program that sets one after another means the last, and the last is the most capable
      const mouse = on(MODE.anyMouse) ? "any" : on(MODE.buttonMouse) ? "button" : on(MODE.normalMouse) ? "normal" : on(MODE.x10Mouse) ? "x10" : "none";
      const mouseFormat = on(MODE.sgrPixelsMouse) ? "sgrPixels" : on(MODE.sgrMouse) ? "sgr" : on(MODE.urxvtMouse) ? "urxvt" : on(MODE.utf8Mouse) ? "utf8" : "x10";
      return {
        altScreen: this.onAlternate(),
        mouse, mouseFormat, bracketedPaste: on(MODE.bracketedPaste), kittyFlags, focusReports: on(MODE.focus),
        syncOutput: on(MODE.syncOutput), appCursor: on(MODE.appCursor), appKeypad: on(MODE.appKeypad), altScroll: on(MODE.altScroll),
        win32Input: this.win32Input, screens,
      };
    });
  }

  /**
   * Ends a hold the program forgot (synchronized output left on): the next frame shows what it wrote since,
   * and onHold(false) reports the end, as it does when the program ends a hold itself.
   */
  releaseHold(): void {
    this.guard(() => {
      if (!this.held) return;
      // turning the mode off this way does not call back, so the end is made here
      this.setModeConfig(this.e.GhosttyTerminalOption.MODE, MODE.syncOutput, false);
      this.setHeld(false);
    });
  }

  /**
   * The one way a hold begins or ends, whether the program's bytes, releaseHold or setMode(2026) turn it: a hold
   * already so changes nothing and reports nothing. A hold that begins keeps exactly the frame the program wants left
   * on screen, captured now (a failure is reported after the module returns, like any callback's, never thrown
   * through its frames; a trap marks the module, as one in any call does).
   */
  private setHeld(held: boolean): void {
    if (held === this.held) return;
    if (held) this.callback(() => {
      try {
        this.updateRenderState();
      } catch (error) {
        if (error instanceof WebAssembly.RuntimeError) this.module.trapped(error, this);
        throw error;
      }
    });
    this.held = held;
    this.callback(() => this.events?.onHold?.(held));
  }

  reset(): void {
    this.guard(() => {
      this.cachedPalette = null;
      this.gridTouched = true;
      this.changeContent(() => this.x.ghostty_terminal_reset(this.terminal));
      this.placementsGeneration = -1;
      this.win32Input = false;
      if (!this.events) this.browserResets++;
    });
  }

  /**
   * The browser's engine resizes every time, as its loader always did. A screen's engine skips a resize to the size it
   * has only while nothing changed its grid since (a written or set DECCOLM, which switches to 80 or 132 columns, or a
   * reset could): the module would send a program with mode 2048 a second size report.
   */
  resize(cols: number, rows: number, cellW: number, cellH: number): void {
    const w = Math.max(1, Math.round(cellW)), h = Math.max(1, Math.round(cellH));
    // the module reads the new size back through the SIZE callback during the call, so it is set first and put back
    // when the module refuses: the next resize to that size must reach the module again
    const apply = (): void => {
      const size = this.size;
      this.size = { cols, rows, cellW: w, cellH: h };
      try {
        check(this.x.ghostty_terminal_resize(this.terminal, cols, rows, w, h), "resize");
      } catch (error) {
        this.size = size;
        throw error;
      }
      this.gridTouched = false;
    };
    if (!this.events) return apply();
    this.guard(() => {
      const size = this.size;
      if (!this.gridTouched && size.cols === cols && size.rows === rows && size.cellW === w && size.cellH === h) return;
      this.changeContent(apply);
    });
  }

  /**
   * History above the screen, by the bytes libghostty's pages take (Ghostty's `scrollback-limit`), however many
   * rows they hold: 10 MB is about 9,200 rows of 120 columns, more of a narrower grid. The module frees history a
   * whole page at a time. 0 keeps none, as a line limit of 0 (which still keeps about 200 rows of 120 columns: a
   * reader leaves them out).
   */
  setScrollbackBytes(bytes: number): void {
    this.guard(() => this.changeContent(() => this.setHistoryBytes(bytes)));
  }

  private setHistoryBytes(bytes: number): void {
    const option = this.e.GhosttyTerminalOption;
    // -1 is no line limit; a NULL byte limit is none
    this.mem.view().setUint32(this.scratch, bytes > 0 ? 0xffff_ffff : 0, true);
    check(this.x.ghostty_terminal_set(this.terminal, option.SCROLLBACK_MAX_LINES, this.scratch), "scrollback");
    if (bytes > 0) this.mem.view().setUint32(this.scratch, bytes, true);
    check(this.x.ghostty_terminal_set(this.terminal, option.SCROLLBACK_MAX_BYTES, bytes > 0 ? this.scratch : 0), "scrollback bytes");
  }

  /** shows the screen `rowsAboveBottom` rows up in the history (0: the newest rows) */
  scrollFromBottom(rowsAboveBottom: number): void {
    this.guard(() => {
      const dv = this.mem.view();
      const behavior = this.scratch + AT.scroll;
      const { tag, value } = this.f.GhosttyTerminalScrollViewport;
      dv.setUint32(behavior + tag, this.e.GhosttyTerminalScrollViewportTag.BOTTOM, true);
      this.x.ghostty_terminal_scroll_viewport(this.terminal, behavior);
      if (rowsAboveBottom <= 0) return;
      dv.setUint32(behavior + tag, this.e.GhosttyTerminalScrollViewportTag.DELTA, true);
      dv.setInt32(behavior + value, -rowsAboveBottom, true);
      this.x.ghostty_terminal_scroll_viewport(this.terminal, behavior);
    });
  }

  setColors(colors: EngineColors): void {
    // checked before the module is called, so a refused set changes no colour
    const usable = (value: Rgb | null): boolean => value === null || value.every((c) => Number.isInteger(c) && c >= 0 && c <= 255);
    if (![colors.foreground, colors.background, colors.cursor, ...colors.palette].every(usable)) throw new Error("ghostty-vt: a colour outside 0-255");
    if (colors.palette.length !== 0 && colors.palette.length !== PALETTE_SIZE) throw new Error(`ghostty-vt: a palette of ${colors.palette.length} colours, not ${PALETTE_SIZE} or none`);
    this.guard(() => {
      const dv = this.mem.view();
      const option = this.e.GhosttyTerminalOption;
      const setColor = (key: number, value: Rgb | null): void => {
        if (!value) return;
        dv.setUint8(this.scratch, value[0]);
        dv.setUint8(this.scratch + 1, value[1]);
        dv.setUint8(this.scratch + 2, value[2]);
        check(this.x.ghostty_terminal_set(this.terminal, key, this.scratch), `color ${key}`);
      };
      setColor(option.COLOR_FOREGROUND, colors.foreground);
      setColor(option.COLOR_BACKGROUND, colors.background);
      setColor(option.COLOR_CURSOR, colors.cursor);
      const palette = this.scratch + AT.palette;
      colors.palette.forEach((value, index) => {
        dv.setUint8(palette + index * 3, value[0]);
        dv.setUint8(palette + index * 3 + 1, value[1]);
        dv.setUint8(palette + index * 3 + 2, value[2]);
      });
      if (colors.palette.length === PALETTE_SIZE) check(this.x.ghostty_terminal_set(this.terminal, option.COLOR_PALETTE, palette), "palette");
      this.cachedPalette = null;
    });
  }

  /** The terminal's active 256-colour palette as "#rrggbb" strings, including runtime OSC 4/104 updates. */
  palette(): readonly string[] {
    return this.guard(() => {
      if (this.cachedPalette) return this.cachedPalette;
      const buf = this.scratch + AT.palette;
      check(this.x.ghostty_terminal_get(this.terminal, this.e.GhosttyTerminalData.COLOR_PALETTE, buf), "palette");
      const bytes = new Uint8Array(this.x.memory.buffer, buf, PALETTE_SIZE * 3);
      const out = new Array<string>(PALETTE_SIZE);
      for (let i = 0; i < PALETTE_SIZE; i++) {
        const at = i * 3;
        out[i] = hex(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!);
      }
      this.cachedPalette = out;
      return out;
    });
  }

  /**
   * Snapshot the terminal and call `draw` for each row that changed since the last frame.
   * Returns false when nothing changed, the cursor included (an arrow key moves only the cursor, #3266).
   * During a synchronized-output hold the snapshot is the one taken when the hold began.
   */
  frame<F extends ColorForm = "hex">(draw: (y: number, runs: GhosttyRun<RunColor<F>>[]) => void, colors?: F): boolean {
    return this.guard(() => this.drawRows(draw as (y: number, runs: GhosttyRun<string | WrittenColor>[]) => void, false, colors === "written"));
  }

  /** frame() for every row, changed or not: a screen repaints a whole pane with it */
  frameAll<F extends ColorForm = "hex">(draw: (y: number, runs: GhosttyRun<RunColor<F>>[]) => void, colors?: F): void {
    this.guard(() => this.drawRows(draw as (y: number, runs: GhosttyRun<string | WrittenColor>[]) => void, true, colors === "written", false));
  }

  /** Decodes only row 0 of the current render state (used by smooth-scroll rowAbove to avoid decoding the full viewport). */
  frameFirstRow<F extends ColorForm = "hex">(colors?: F): GhosttyRun<RunColor<F>>[] | null {
    let first: GhosttyRun<RunColor<F>>[] | null = null;
    this.guard(() => this.drawRows((y, runs) => { if (y === 0) first = runs as GhosttyRun<RunColor<F>>[]; }, true, colors === "written", true));
    return first;
  }

  /** Read after frame/frameAll: the screen those cells came from, not the terminal behind a held snapshot. */
  frameScreen(): EngineScreen | null {
    return this.guard(() => this.renderedScreen);
  }

  private updateRenderState(): void {
    check(this.x.ghostty_render_state_update(this.state, this.terminal), "render_state_update");
    if (this.events) {
      check(this.x.ghostty_terminal_get(this.terminal, this.e.GhosttyTerminalData.SCREEN_GENERATION, this.scratch), "screen generation");
      const screens = Number(this.mem.view().getBigUint64(this.scratch, true));
      this.renderedScreen = { screens, altScreen: this.onAlternate(), history: this.readHistory(), contentVersion: this.contentVersion };
    }
  }

  private drawRows(draw: (y: number, runs: GhosttyRun<string | WrittenColor>[]) => void, all: boolean, written: boolean, firstRowOnly = false): boolean {
    if (!this.held) this.updateRenderState();
    if (!firstRowOnly) {
      const c = this.readCursor();
      const cursorMoved = !this.lastCursorSet
        || c.visible !== this.lastCursorVisible
        || c.x !== this.lastCursorX
        || c.y !== this.lastCursorY
        || c.style !== this.lastCursorStyle
        || c.blinking !== this.lastCursorBlinking;
      this.lastCursorSet = true;
      this.lastCursorVisible = c.visible;
      this.lastCursorX = c.x;
      this.lastCursorY = c.y;
      this.lastCursorStyle = c.style;
      this.lastCursorBlinking = c.blinking;
      check(this.x.ghostty_render_state_get(this.state, this.e.GhosttyRenderStateData.DIRTY, this.scratch), "dirty");
      if (!all && this.mem.view().getInt32(this.scratch, true) === 0) return cursorMoved;
    }
    drawRows(this.mem, this.state, this.iterator, this.cells, this.rowStyleCache, draw, all, written, firstRowOnly);
    return true;
  }

  private readCursor(): GhosttyCursor {
    const out = this.scratch + AT.cursor;
    const c = this.f.GhosttyRenderStateCursor;
    this.mem.view().setUint32(out + c.size, this.module.sizes.GhosttyRenderStateCursor, true);
    check(this.x.ghostty_render_state_get(this.state, this.e.GhosttyRenderStateData.CURSOR, out), "cursor");
    const dv = this.mem.view();
    const visible = dv.getUint8(out + c.visible) !== 0 && dv.getUint8(out + c.viewport_has_value) !== 0;
    if (!visible) return { visible: false, blinking: false, x: 0, y: 0, style: 1 };
    return { visible, blinking: dv.getUint8(out + c.blinking) !== 0, x: dv.getUint16(out + c.viewport_x, true), y: dv.getUint16(out + c.viewport_y, true), style: dv.getUint32(out + c.visual_style, true) };
  }

  /** the cursor of the last frame(), its style as the module's number */
  cursor(): GhosttyCursor {
    return this.guard(() => this.readCursor());
  }

  /** the cursor of the last frame() as a screen draws it */
  cursorState(): EngineCursor {
    return this.guard(() => {
      const out = this.scratch + AT.cursor;
      const c = this.f.GhosttyRenderStateCursor;
      this.mem.view().setUint32(out + c.size, this.module.sizes.GhosttyRenderStateCursor, true);
      check(this.x.ghostty_render_state_get(this.state, this.e.GhosttyRenderStateData.CURSOR, out), "cursor");
      const dv = this.mem.view();
      const shape = this.e.GhosttyRenderStateCursorVisualStyle;
      const visual = dv.getUint32(out + c.visual_style, true);
      const style = visual === shape.BAR ? "bar" : visual === shape.UNDERLINE ? "underline" : visual === shape.BLOCK_HOLLOW ? "hollow" : "block";
      const visible = dv.getUint8(out + c.visible) !== 0 && dv.getUint8(out + c.viewport_has_value) !== 0;
      return {
        visible, x: visible ? dv.getUint16(out + c.viewport_x, true) : 0, y: visible ? dv.getUint16(out + c.viewport_y, true) : 0, style,
        blinking: dv.getUint8(out + c.blinking) !== 0, wideTail: visible && dv.getUint8(out + c.wide_tail) !== 0,
      };
    });
  }

  /**
   * The bytes a key sends to the program in the keyboard mode it asked for; empty when the program
   * cannot see the chord (a lone modifier, a release in legacy mode): drop it.
   */
  encodeKey(key: EngineKey): Uint8Array {
    return this.guard(() => encodeKey(this.mem, this.terminal, this.keyCoder, key));
  }

  /** The bytes a mouse event sends to the program in the mouse mode and format it asked for; empty when it asked for none. */
  encodeMouse(mouse: EngineMouse): Uint8Array {
    return this.guard(() => encodeMouse(this.mem, this.terminal, this.mouseCoder, this.size, () => this.grid(), mouse));
  }

  /**
   * A paste as the program should receive it: one bracketed block when it turned mode 2004 on, with any
   * control byte inside (an end marker's ESC) made a space; each newline a CR when it did not.
   */
  encodePaste(text: string): Uint8Array {
    return this.guard(() => encodePaste(this.mem, this.getMode(MODE.bracketedPaste), text));
  }

  history(): EngineHistory {
    return this.guard(() => this.readHistory());
  }

  private readHistory(): EngineHistory {
    const data = this.e.GhosttyTerminalData;
    const scrollbar = this.scratch + AT.scrollbar, bar = this.f.GhosttyTerminalScrollbar;
    check(this.x.ghostty_terminal_get(this.terminal, data.SCROLLBAR, scrollbar), "scrollbar");
    const dv = this.mem.view();
    const total = Number(dv.getBigUint64(scrollbar + bar.total, true));
    const viewportTop = Number(dv.getBigUint64(scrollbar + bar.offset, true));
    return { scrollback: this.getU32(data.SCROLLBACK_ROWS), total, viewportTop };
  }

  /** Whether a kept row continues a soft wrap, even if the preceding row has been pruned. */
  rowContinues(y: number): boolean | null {
    return this.guard(() => rowContinues(this.mem, this.terminal, y));
  }

  /** the cursor's cell on the screen a program writes to, `y` counted from that screen's top row (the first one below the history) */
  screenCursor(): ScreenPoint {
    return this.guard(() => {
      const data = this.e.GhosttyTerminalData;
      const read = (key: number): number => {
        check(this.x.ghostty_terminal_get(this.terminal, key, this.scratch), `terminal_get ${key}`);
        return this.mem.view().getUint16(this.scratch, true);
      };
      return { x: read(data.CURSOR_X), y: read(data.CURSOR_Y) };
    });
  }

  /** whether a program has the alternate screen up (it keeps no history) */
  alternate(): boolean {
    return this.guard(() => this.onAlternate());
  }

  /**
   * The text of kept row `y` cell by cell, for a reader of the text alone: each cell's code point (0 where nothing was
   * printed, a background left by an erase included) and width (0 for a wide cell's second column), and the whole
   * grapheme of a cell that holds more than one code point, the OSC 8 target of a cell in a hyperlink, and whether the
   * row continues a soft wrap (rowContinues).
   * Null outside the kept rows. Unlike rowCells, no style is read.
   */
  rowText(y: number): EngineRowText | null {
    return this.guard(() => rowText(this.mem, this.terminal, this.grid().cols, y));
  }

  /** The cells of kept row `y` (screen coordinates, as rowContinues), as wide as the grid; null outside the kept rows. */
  rowCells(y: number): EngineCell[] | null {
    return this.guard(() => rowCells(this.mem, this.terminal, this.grid().cols, y));
  }

  /**
   * The text of a range, soft wraps joined and trailing blanks dropped. With a captured content version, refuse
   * instead of substituting text from a newer terminal state (including a held frame whose history was pruned).
   */
  textOf(range: ScreenRange, contentVersion?: number): string {
    return this.guard(() => {
      if (contentVersion !== undefined && contentVersion !== this.contentVersion) return "";
      return textOf(this.mem, this.terminal, range);
    });
  }

  /** the word under a point, as a double click selects it; null on a blank */
  wordAt(point: ScreenPoint): ScreenRange | null {
    return this.guard(() => wordAt(this.mem, this.terminal, point));
  }

  /** the line under a point, as a triple click selects it (a soft-wrapped line whole); null on a blank row */
  lineAt(point: ScreenPoint): ScreenRange | null {
    return this.guard(() => lineAt(this.mem, this.terminal, point));
  }

  /**
   * Every match of `needle` in the screen and the history, newest first (ASCII letters match either case).
   * An empty needle ends the search. The matches stay valid until the next write.
   */
  search(needle: string): ScreenRange[] {
    return this.guard(() => {
      if (!this.searcher) this.searcher = this.mem.handle((out) => this.x.ghostty_search_new(0, out, this.terminal), "search_new");
      return search(this.mem, this.terminal, this.searcher, needle);
    });
  }

  /**
   * Selects the next match of the last search toward older rows (up into history) or newer ones, wrapping
   * at the end, and scrolls the viewport to it when it is off screen; null when there is no match.
   */
  searchStep(toward: "older" | "newer"): ScreenRange | null {
    return this.guard(() => {
      if (!this.searcher) return null;
      return searchStep(this.mem, this.terminal, this.searcher, toward);
    });
  }

  /** the Kitty images on screen after the last frame(), or null when the list has not changed since the last call */
  placedImages(): GhosttyImage[] | null {
    return this.guard(() => this.readPlacedImages());
  }

  /** Updates the render state for the current viewport and returns changed Kitty image placements without decoding rows. */
  refreshPlacedImages(): GhosttyImage[] | null {
    return this.guard(() => {
      if (!this.held) this.updateRenderState();
      return this.readPlacedImages();
    });
  }

  private readPlacedImages(): GhosttyImage[] | null {
    const x = this.x;
    const rs = this.e.GhosttyRenderStateData, image = this.e.GhosttyRenderStateImageData;
    const dv0 = this.mem.view();
    dv0.setBigUint64(this.scratch, 0n, true);
    check(x.ghostty_render_state_get(this.state, rs.IMAGE_PLACEMENTS_GENERATION, this.scratch), "placements generation");
    const generation = Number(this.mem.view().getBigUint64(this.scratch, true));
    if (generation === this.placementsGeneration) return null;
    this.placementsGeneration = generation;
    this.mem.view().setUint32(this.scratch, this.images, true);
    check(x.ghostty_render_state_get(this.state, rs.IMAGE_ITERATOR, this.scratch), "image iterator");
    const out = this.scratch + 64;
    const read = (key: number, signed = false): number => {
      const dv = this.mem.view();
      dv.setBigUint64(out, 0n, true);
      if (x.ghostty_render_state_image_get(this.images, key, out) !== 0) return 0;
      const fresh = this.mem.view();
      return signed ? fresh.getInt32(out, true) : fresh.getUint32(out, true);
    };
    const list: GhosttyImage[] = [];
    while (x.ghostty_render_state_image_iterator_next(this.images)) {
      const dv = this.mem.view();
      dv.setBigUint64(out, 0n, true);
      x.ghostty_render_state_image_get(this.images, image.IMAGE_GENERATION, out);
      const imageGeneration = Number(this.mem.view().getBigUint64(out, true));
      list.push({
        id: read(image.IMAGE_ID), generation: imageGeneration, layer: read(image.LAYER), z: read(image.Z, true),
        col: read(image.VIEWPORT_COL, true), row: read(image.VIEWPORT_ROW, true), offsetX: read(image.CELL_OFFSET_X), offsetY: read(image.CELL_OFFSET_Y),
        width: read(image.PIXEL_WIDTH), height: read(image.PIXEL_HEIGHT),
        source: { x: read(image.SOURCE_X), y: read(image.SOURCE_Y), width: read(image.SOURCE_WIDTH), height: read(image.SOURCE_HEIGHT) },
      });
    }
    return list;
  }

  /** a stored Kitty image's pixels as RGBA, copied out of the module; null once the program deleted it */
  imagePixels(id: number): GhosttyPixels | null {
    return this.guard(() => {
      const x = this.x;
      const data = this.e.GhosttyKittyGraphicsImageData, format = this.e.GhosttyKittyImageFormat;
      this.mem.view().setUint32(this.scratch, 0, true);
      if (x.ghostty_terminal_get(this.terminal, this.e.GhosttyTerminalData.KITTY_GRAPHICS, this.scratch) !== 0) return null;
      const graphics = this.mem.view().getUint32(this.scratch, true);
      const image = x.ghostty_kitty_graphics_image(graphics, id);
      if (!image) return null;
      const u32 = (key: number): number => {
        check(x.ghostty_kitty_graphics_image_get(image, key, this.scratch + 64), `image ${key}`);
        return this.mem.view().getUint32(this.scratch + 64, true);
      };
      const width = u32(data.WIDTH), height = u32(data.HEIGHT), kind = u32(data.FORMAT);
      const ptr = u32(data.DATA_PTR), len = u32(data.DATA_LEN);
      if (width === 0 || height === 0) return null;
      const source = new Uint8Array(this.x.memory.buffer, ptr, len);
      const rgba = new Uint8ClampedArray(width * height * 4);
      const pixels = width * height;
      if (kind === format.RGBA) rgba.set(source.subarray(0, rgba.length));
      else {
        const channels = kind === format.RGB ? 3 : kind === format.GRAY_ALPHA ? 2 : kind === format.GRAY ? 1 : 0;
        if (channels === 0) return null;
        for (let p = 0; p < pixels; p++) {
          const s = p * channels, d = p * 4;
          if (channels >= 3) { rgba[d] = source[s]!; rgba[d + 1] = source[s + 1]!; rgba[d + 2] = source[s + 2]!; rgba[d + 3] = 255; }
          else { rgba[d] = rgba[d + 1] = rgba[d + 2] = source[s]!; rgba[d + 3] = channels === 2 ? source[s + 1]! : 255; }
        }
      }
      return { width, height, rgba };
    });
  }

  /** frees the terminal and everything made for it; on a trapped module only the callback route is dropped */
  dispose(): void {
    if (this.disposed) return;
    // a screen's engine refuses every call from now on; the browser's keeps its loader's old ways
    if (this.events) this.disposed = true;
    if (this.userdata !== null) this.module.disconnect(this.userdata);
    if (this.module.trap) return;
    const x = this.x;
    if (this.searcher) x.ghostty_search_free(this.searcher);
    if (this.keyCoder.event) x.ghostty_key_event_free(this.keyCoder.event);
    if (this.keyCoder.encoder) x.ghostty_key_encoder_free(this.keyCoder.encoder);
    if (this.mouseCoder.event) x.ghostty_mouse_event_free(this.mouseCoder.event);
    if (this.mouseCoder.encoder) x.ghostty_mouse_encoder_free(this.mouseCoder.encoder);
    x.ghostty_render_state_image_iterator_free(this.images);
    x.ghostty_render_state_row_cells_free(this.cells);
    x.ghostty_render_state_row_iterator_free(this.iterator);
    x.ghostty_render_state_free(this.state);
    x.ghostty_terminal_free(this.terminal);
    x.ghostty_wasm_free(this.scratch, SCRATCH_BYTES);
    if (this.input) x.ghostty_wasm_free(this.input, this.inputCap);
  }
}
