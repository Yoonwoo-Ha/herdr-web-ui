// allow: SIZE_OK - the terminal's facade keeps the write pipeline, the view and the events one object shares.
/**
 * libghostty parses and draws, our input layer (../terminalInput) takes keys, IME, paste,
 * focus and mouse reports, and our selection and links (../terminalSelection) take the pointer. The mount (useTerminalMount.ts) drives it.
 *
 * The view is one number, `fromBottom`: the rows it sits above the newest. 0 follows output, whatever resizes, reflows
 * or hidden repaints come; only the user's own scroll (wheel, swipe, page keys, a find) moves it off the bottom, and
 * output that arrives meanwhile keeps the rows in view where they are.
 */
import { TerminalInput, type TerminalInputModes, type TextAreaViewportBounds } from "../terminalInput/input.ts";
import { createLinkifier, createSelection, type ILinkProvider, type Linkifier, type LinkUnderline, type Selection } from "../terminalSelection/index.ts";
import { holdScreenRows, type ScreenRows } from "../terminalScreen.ts";
import { requestShownFrame } from "../shownFrame.ts";
import { DrawPace } from "./drawPace.ts";
import { fitCompositionView } from "../terminalGlyphs.ts";
import { wheelPansGrid } from "../terminalWheel.ts";
import type { PictureLimits } from "../itermPictures.ts";
import { GHOSTTY_DREW_EVENT, GHOSTTY_VIEW_EVENT, VIEW_MOVED_EVENT, ownView } from "./viewMoved.ts";
import { ghosttyRows } from "./screenRows.ts";
import { hookedStream, ParserHooks, type OscStringState } from "./hooks.ts";
import { itermPictureWriter } from "./itermPictureWriter.ts";
import { cellDimensions, measureChar, proposeGrid, type CellDimensions } from "./cellMetrics.ts";
import { createRowsRenderer, themeColors, type RendererTheme, type RowsRenderer } from "./renderer.ts";
import { GhosttyVt, rgb } from "./vt.ts";

export interface Disposable { dispose(): void }
/** what the mount sizes the grid with: the grid the element's parent fits, and fitting it (xterm's fit addon's two calls) */
export interface GhosttyFit { fit(): void; proposeDimensions(): { cols: number; rows: number } | undefined }
type Listener<T> = (value: T) => void;

class Emitter<T> {
  private readonly listeners = new Set<Listener<T>>();
  readonly event = (listener: Listener<T>): Disposable => {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  };
  fire(value: T): void { for (const listener of [...this.listeners]) listener(value); }
  clear(): void { this.listeners.clear(); }
}

export interface GhosttyTerminalOptions {
  fontFamily: string;
  fontSize: number;
  fontWeight?: string | number;
  fontWeightBold?: string | number;
  lineHeight: number;
  letterSpacing: number;
  theme: RendererTheme;
  scrollback: number;
  minimumContrastRatio: number;
  disableStdin: boolean;
  wordSeparator: string;
  macOptionClickForcesSelection: boolean;
  cursorStyle?: "block" | "underline" | "bar";
  cursorBlink?: boolean;
  /** whether a masked prompt is up now (lib/secretScreen.ts): the input layer then draws nothing typed once it is sent */
  secretUp?: () => boolean;
}

const DEFAULT_OPTIONS: GhosttyTerminalOptions = {
  fontFamily: "monospace", fontSize: 13, lineHeight: 1, letterSpacing: 0, theme: {}, scrollback: 0, minimumContrastRatio: 1,
  disableStdin: false, wordSeparator: " ()[]{}',\"`", macOptionClickForcesSelection: false,
};

/** the rows the app reads, as xterm's buffer gives them, with the screen up now */
export interface GhosttyBuffer extends ScreenRows { readonly type: "normal" | "alternate"; readonly alternate: boolean }

const EMPTY_ROWS: GhosttyBuffer = {
  type: "normal", alternate: false, length: 0, baseY: 0, viewportY: 0, cursorX: 0, cursorY: 0,
  getLine: () => undefined,
  getNullCell: () => ({ getChars: () => "", getWidth: () => 1, isBold: () => 0, isDim: () => 0, isItalic: () => 0, isUnderline: () => 0, isStrikethrough: () => 0, isOverline: () => 0, isInverse: () => 0, isInvisible: () => 0, isFgDefault: () => true, isBgDefault: () => true, isFgRGB: () => false, isBgRGB: () => false, getFgColor: () => -1, getBgColor: () => -1 }),
};

const MOUSE_PROTOCOL = { none: "none", x10: "x10", normal: "vt200", button: "drag", any: "any" } as const;
const MOUSE_ENCODING = { x10: "default", utf8: "default", urxvt: "default", sgr: "sgr", sgrPixels: "sgrPixels" } as const;
/** xterm's names for the mouse modes, which the mount compares against */
const TRACKING_NAME = { none: "none", x10: "x10", normal: "vt200", button: "drag", any: "any" } as const;

/** how long one task parses output before it lets the page draw and take input (xterm's write buffer budget) */
const WRITE_BUDGET_MS = 12;
/** how long a synchronized update may hold the screen before it is shown anyway (xterm's limit) */
const SYNC_HOLD_MS = 1000;
/**
 * how long the program's redraw after a resize this terminal sent may hold the screen, from its first output (resizeSent):
 * agy 1.5.25 erases its screen, then redraws about 150 ms later
 */
const REDRAW_HOLD_MS = 200;
/** output quiet this long ends a redraw's hold: one 60 Hz frame */
const REDRAW_QUIET_MS = 17;
/** a scroll that goes further than this many rows at once (a mouse wheel's notch) glides there over a few frames */
const GLIDE_PAST_ROWS = 3;
/** the part of a glide left after each 60 Hz frame */
const GLIDE_KEEP = 0.6;
/** how long after the last scroll a view left part of a row down glides to the nearest whole row */
const SETTLE_MS = 140;
/** how many times in a row a terminal starts over with a new engine before it gives up */
const MAX_RESTARTS = 3;
const RESTART_DELAY_MS = 500;
/** an engine that drew this long without failing counts as well again: a later failure has every restart again */
const RESTARTS_FORGOTTEN_MS = 60_000;

/**
 * told on the pane's host when libghostty stopped drawing a terminal (ghostty/terminal.ts): `restarting` once a new engine
 * is in and the pane should be drawn again, or not when the terminal gave up
 */
export const TERMINAL_FAILED_EVENT = "ovis-terminal-failed";
export interface TerminalFailure { readonly error: unknown; readonly restarting: boolean }

interface Pending { readonly data: string | Uint8Array; readonly callback: (() => void) | undefined }

const REPLY_DECODER = new TextDecoder();

export class GhosttyTerminal {
  element: HTMLElement | undefined;
  textarea: HTMLTextAreaElement | undefined;
  readonly options: GhosttyTerminalOptions;
  readonly parser = new ParserHooks();
  cols: number;
  rows: number;
  private pictureCaps: PictureLimits | null = null;
  /** the limits pictures are drawn within, or null with pictures off (the mount's Settings choice) */
  get pictureLimits(): PictureLimits | null { return this.pictureCaps; }
  /** turned off, the pictures drawn go (Kitty's delete-all, given to the engine alone, never to the program) */
  set pictureLimits(limits: PictureLimits | null) {
    const off = limits === null && this.pictureCaps !== null;
    this.pictureCaps = limits;
    if (!off || !this.vt) return;
    this.clearPictures = true;
    this.clearPicturesBetweenSequences();
  }

  private clearPicturesBetweenSequences(): void {
    if (!this.clearPictures || !this.vt || !this.stream.idle()) return;
    this.clearPictures = false;
    try { this.vt.write("\x1b_Ga=d,d=A\x1b\\"); } catch (error) { this.fail(error); }
    this.schedule();
  }
  /**
   * Whether the output being parsed now is the program's live output, which libghostty may answer. The mount says no
   * for a replay of earlier output, a hidden tab's view and output of a pane it left: their questions were answered
   * when they were new, and an answer now would reach the program as typing.
   */
  replyGate: () => boolean = () => true;

  private readonly onDataEmitter = new Emitter<string>();
  private readonly onBinaryEmitter = new Emitter<string>();
  private readonly onKeyEmitter = new Emitter<{ key: string; domEvent: KeyboardEvent }>();
  private readonly onResizeEmitter = new Emitter<{ cols: number; rows: number }>();
  private readonly onRenderEmitter = new Emitter<{ start: number; end: number }>();
  private readonly onScrollEmitter = new Emitter<number>();
  private readonly onWriteParsedEmitter = new Emitter<void>();
  private readonly onSelectionChangeEmitter = new Emitter<void>();
  private readonly onUserInputEmitter = new Emitter<boolean>();
  readonly onData = this.onDataEmitter.event;
  readonly onBinary = this.onBinaryEmitter.event;
  readonly onKey = this.onKeyEmitter.event;
  readonly onResize = this.onResizeEmitter.event;
  readonly onRender = this.onRenderEmitter.event;
  readonly onScroll = this.onScrollEmitter.event;
  readonly onWriteParsed = this.onWriteParsedEmitter.event;
  readonly onSelectionChange = this.onSelectionChangeEmitter.event;

  private host: HTMLElement | undefined;
  private screen: HTMLElement | undefined;
  private inputLayer: TerminalInput | undefined;
  private selection: Selection | undefined;
  private linkifier: Linkifier | undefined;
  private underline: HTMLElement | undefined;
  private viewport: HTMLElement | undefined;
  private selectionLayer: HTMLElement | undefined;
  private drawnSelectionKey: string | null = "";
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  /** until when each burst of output opens a redraw's hold, after a resize this terminal sent (resizeSent) */
  private redrawArmed = 0;
  /** when an open redraw's hold ends anyway, or 0 with none open */
  private redrawEnds = 0;
  /** the rows with text the screen had when the resize was sent */
  private redrawRows = 0;
  private redrawTimer: ReturnType<typeof setTimeout> | null = null;
  private restarts = 0;
  private broken = false;
  /** the pictures were turned off inside a sequence: they are cleared once the stream is between sequences */
  private clearPictures = false;
  private readonly earlyLinks: { provider: ILinkProvider; registered: Disposable | null }[] = [];
  private vt: GhosttyVt | null = null;
  private renderer: RowsRenderer | null = null;
  private failed: unknown = null;
  private disposed = false;
  /** true until the engine is in: what is written waits in `writes` */
  private pending = true;
  private readonly writes: (Pending | undefined)[] = [];
  private writeHead = 0;
  private draining: ReturnType<typeof setTimeout> | null = null;
  private inDrain = false;
  private decoder = new TextDecoder();
  private readonly stream = hookedStream(this.parser, (text) => this.vt?.write(text));
  private readonly pictures = itermPictureWriter(
    () => this.pictureCaps,
    () => ({ cols: this.cols, rows: this.rows, cellW: this.dims?.cell.width ?? 0, cellH: this.dims?.cell.height ?? 0 }),
    () => rgb(themeColors(this.options.theme).background) ?? [0, 0, 0],
  );
  private dims: CellDimensions | null = null;
  private fromBottom = 0;
  /** pixels the view sits further up than `fromBottom`, under one row: a trackpad or a swipe scrolls between rows */
  private subRow = 0;
  /** the view the row drawn over the first was read for (renderer.shift), or null */
  private edgeFor: number | null = null;
  /** pixels a glide has yet to scroll, toward the bottom when positive */
  private glideLeft = 0;
  private cancelGlide: (() => void) | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  /** the kept row the view showed first after the last write, while it is scrolled back */
  private viewTop: number | null = null;
  private cancelFrame: (() => void) | null = null;
  /** the frame asked for waits out a flood's pause (DrawPace) before it asks for an animation frame */
  private paced = false;
  /** while a parsed write is followed (afterWrite): a frame asked for then, by the selection's redraw too, is output's */
  private afterOutput = false;
  private readonly pace = new DrawPace();
  private written = false;
  private announceUntil = 0;
  private nativeScrollWanted = false;
  private nativeScrollOn = false;
  private nativeScrollNeedsTop = false;
  /** the rows the engine kept above the screen when the native scroller last laid them out */
  private nativeLaidOut = 0;
  private readonly cleanups: (() => void)[] = [];

  constructor(options: Partial<GhosttyTerminalOptions> & { cols?: number; rows?: number } = {}) {
    const { cols = 80, rows = 24, ...rest } = options;
    this.cols = cols;
    this.rows = rows;
    const values: GhosttyTerminalOptions = { ...DEFAULT_OPTIONS, ...rest };
    // the input layer encodes keys as xterm does, which knows no Kitty keyboard protocol: a program's request for it is
    // not taken, nor its question answered, so the program goes on with the keys it gets (as under xterm)
    for (const prefix of [">", "<", "=", "?"]) this.parser.registerCsiHandler({ prefix, final: "u" }, () => true);
    // focus reports turned on are answered at once with where the focus is, as xterm answers them
    this.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
      if (params.includes(1004) && this.textarea) this.reply(this.textarea.ownerDocument.activeElement === this.textarea ? "\x1b[I" : "\x1b[O");
      return false;
    });
    this.options = new Proxy(values, {
      set: (target, key, value) => {
        const changed = (target as unknown as Record<PropertyKey, unknown>)[key] !== value;
        (target as unknown as Record<PropertyKey, unknown>)[key] = value;
        if (changed) this.optionChanged(key as keyof GhosttyTerminalOptions);
        return true;
      },
    });
  }

  get modes() {
    const modes = this.engineModes();
    return {
      mouseTrackingMode: modes ? TRACKING_NAME[modes.mouse] : "none" as const,
      bracketedPasteMode: modes?.bracketedPaste ?? false,
      synchronizedOutputMode: modes?.syncOutput ?? false,
      applicationCursorKeysMode: modes?.appCursor ?? false,
      applicationKeypadMode: modes?.appKeypad ?? false,
      sendFocusMode: modes?.focusReports ?? false,
    };
  }

  /** Fast single-WASM-call check for whether the alternate screen is active (avoids full ScreenRows allocation). */
  get isAlternate(): boolean {
    return this.vt?.alternate() ?? false;
  }

  /** Fast single-WASM-call check for mouse tracking mode (avoids querying all 17 DEC modes in hot touch paths). */
  get mouseTrackingMode(): "none" | "x10" | "vt200" | "drag" | "any" {
    return this.vt ? TRACKING_NAME[this.vt.mouseMode()] : "none";
  }

  /** True when the browser's native compositor scroller currently owns local-history vertical scrolling. */
  get nativeScrollActive(): boolean {
    return this.nativeScrollOn;
  }

  /** Requests browser-native touch scrolling when local history is scrollable (not alternate screen or mouse reporting). */
  setNativeScroll(wanted: boolean): void {
    this.nativeScrollWanted = wanted;
    this.syncNativeScrollMode();
  }

  private canNativeScroll(): boolean {
    return this.nativeScrollWanted && this.options.scrollback > 0 && this.vt !== null && this.renderer !== null
      && !this.vt.alternate() && this.vt.mouseMode() === "none";
  }

  private syncNativeScrollMode(): void {
    const next = this.canNativeScroll();
    if (next === this.nativeScrollOn) return;
    this.nativeScrollOn = next;
    this.host?.toggleAttribute("data-native-scroll", next);
    if (next) {
      this.stopGlide();
      this.nativeScrollNeedsTop = true;
      this.renderer?.setNativeScroll(true, (fromBottom, subRow) => this.handleNativeScroll(fromBottom, subRow));
    } else {
      this.renderer?.setNativeScroll(false);
    }
    if (this.vt && this.renderer && this.dims && !this.syncOutputMode() && (typeof document === "undefined" || !document.hidden)) {
      this.flushDraw();
    } else {
      this.schedule();
    }
  }

  private makeRowSelection(
    drawn: ReturnType<Selection["drawnSelection"]>,
    viewportY: number,
  ): (y: number) => readonly [number, number] | null {
    return (y) => {
      if (!drawn) return null;
      const line = viewportY + y;
      const { start, end, column } = drawn;
      if (line < Math.min(start[1], end[1]) || line > Math.max(start[1], end[1])) return null;
      const [from, to] = column
        ? [Math.min(start[0], end[0]), Math.max(start[0], end[0])]
        : [line === start[1] ? start[0] : 0, line === end[1] ? end[0] : this.cols];
      return to > from ? [from, to] : null;
    };
  }

  private handleNativeScroll(laidOutFromBottom: number, nextSub: number): void {
    if (this.disposed || this.failed !== null || !this.vt || !this.nativeScrollOn) return;
    let nextFromBottom = laidOutFromBottom;
    // The scroller counts from the bottom it last laid out. Output parsed since stands under that bottom until the
    // next frame lays it out, so a view a row or more above it is that many rows further from the newest row: taken
    // as it is read, that frame would move the view down by every row written. At that old bottom, or a strip of a
    // row above it, the view goes on following the output.
    if (nextFromBottom > 0) {
      try {
        const history = this.vt.history();
        const unlaid = Math.max(0, history.scrollback - this.nativeLaidOut);
        nextFromBottom = Math.min(history.scrollback, this.vt.scrollback, nextFromBottom + unlaid);
      } catch (error) { this.fail(error); return; }
    }
    const prevFromBottom = this.fromBottom;
    const rowChanged = nextFromBottom !== prevFromBottom;
    if (rowChanged) this.endRedrawHold();
    this.fromBottom = nextFromBottom;
    this.subRow = nextSub;
    let viewportY = 0;
    try {
      if (rowChanged) {
        this.vt.scrollFromBottom(nextFromBottom);
        const history = this.vt.history();
        this.viewTop = nextFromBottom > 0 ? history.viewportTop : null;
        const hidden = Math.max(0, history.scrollback - this.vt.scrollback);
        viewportY = Math.max(0, history.viewportTop - hidden);
      }
      this.renderer?.syncNativeScroll(nextFromBottom === 0, nextSub, rowChanged);
    } catch (error) { this.fail(error); return; }
    if (rowChanged) {
      if (prevFromBottom === 0 || nextFromBottom === 0) this.inputLayer?.cursorMoved();
      this.linkifier?.refresh();
      this.onScrollEmitter.fire(viewportY);
      this.element?.dispatchEvent(new Event(GHOSTTY_VIEW_EVENT));
    }
    if (this.selection?.hasSelection()) {
      const drawn = this.selection.drawnSelection();
      if (drawn) {
        if (!rowChanged) {
          const history = this.vt.history();
          const hidden = Math.max(0, history.scrollback - this.vt.scrollback);
          viewportY = Math.max(0, history.viewportTop - hidden);
        }
        this.drawSelection(this.makeRowSelection(drawn, viewportY), true);
      }
      if (this.selectionLayer) {
        const selTransform = this.drawnSelectionKey !== "" && this.subRow > 0 ? `translateY(${this.subRow}px)` : "";
        if (this.selectionLayer.style.transform !== selTransform) this.selectionLayer.style.transform = selTransform;
      }
    }
  }

  get buffer(): { readonly active: GhosttyBuffer } {
    const vt = this.vt;
    return {
      get active(): GhosttyBuffer {
        if (!vt) return EMPTY_ROWS;
        const rows = ghosttyRows(vt);
        return { ...rows, type: rows.alternate ? "alternate" : "normal" };
      },
    };
  }

  open(host: HTMLElement): void {
    if (this.element) return;
    this.host = host;
    const element = document.createElement("div");
    element.className = "terminal xterm ovis-terminal";
    element.dir = "ltr";
    // xterm's structure and class names, which the page's styles and the browser scripts read: the viewport paints the
    // theme's background, the screen holds the grid, the selection is drawn under its rows
    const viewport = document.createElement("div");
    viewport.className = "xterm-viewport";
    Object.assign(viewport.style, { position: "absolute", inset: "0", background: themeColors(this.options.theme).background });
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    const selectionLayer = document.createElement("div");
    selectionLayer.className = "xterm-selection";
    selectionLayer.setAttribute("aria-hidden", "true");
    Object.assign(selectionLayer.style, { position: "absolute", inset: "0", pointerEvents: "none" });
    screen.append(selectionLayer);
    screen.style.position = "relative";
    const helpers = document.createElement("div");
    helpers.className = "xterm-helpers";
    screen.append(helpers);
    element.append(viewport, screen);
    this.viewport = viewport;
    this.selectionLayer = selectionLayer;
    host.append(element);
    this.element = element;
    this.screen = screen;
    host.dataset["renderer"] = "ghostty";

    // the selection hears a press before the input layer, which reports it to the program and prevents its default, as
    // xterm registers them
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
    const selection = createSelection({
      element, screen, isMac,
      macOptionClickForcesSelection: this.options.macOptionClickForcesSelection,
      cols: () => this.cols,
      rows: () => this.rows,
      cell: () => this.dims?.cell ?? { width: 0, height: 0 },
      screenRows: () => this.buffer.active,
      scrollLines: (amount) => this.scrollLines(amount),
      mouseReporting: () => this.modes.mouseTrackingMode !== "none",
      wordSeparator: () => this.options.wordSeparator,
      onUserInput: (listener) => this.onUserInputEmitter.event(() => listener()).dispose,
      focusedLink: () => this.linkifier?.focusedLink(),
    });
    this.selection = selection;
    this.cleanups.push(
      selection.onSelectionChange(() => this.onSelectionChangeEmitter.fire()),
      selection.onRedraw(() => this.schedule()),
      // Linux's primary selection: the selected text is put in the textarea, focused and selected, as xterm does
      selection.onLinuxMouseSelection((text) => {
        const textarea = this.textarea;
        if (!textarea) return;
        textarea.value = text;
        textarea.focus();
        textarea.select();
      }),
    );
    const input = new TerminalInput({
      element, screen,
      cols: () => this.cols,
      rows: () => this.rows,
      cell: () => this.dims?.cell ?? { width: 0, height: 0 },
      pixelCell: () => this.pixelCell(),
      cursor: () => this.cursorInView(),
      cellWidth: (x, y) => this.vt?.rowCells(this.screenTop() + y)?.[x]?.width === 2 ? 2 : 1,
      cellText: (x, y) => this.vt?.rowCells(this.screenTop() + y)?.[x]?.text ?? "",
      modes: () => this.inputModes(),
      font: () => ({ family: this.options.fontFamily, size: this.options.fontSize }),
      hasScrollback: () => !this.vt?.alternate() && this.options.scrollback > 0,
      hasSelection: () => this.hasSelection(),
      selectionText: () => this.getSelection(),
      selectAll: () => this.selection?.selectAll(),
      scrollLines: (lines) => this.scrollLines(lines),
      scrollOnUserInput: () => this.scrollToBottom(),
      secretUp: () => this.options.secretUp?.() ?? false,
      macOptionClickForcesSelection: this.options.macOptionClickForcesSelection,
    });
    this.inputLayer = input;
    this.textarea = input.textarea;
    for (const view of screen.querySelectorAll<HTMLElement>(".composition-view, .composition-echo")) {
      this.cleanups.push(fitCompositionView(view, () => this.dims?.cell.width ?? 0, () => ({ family: this.options.fontFamily, size: this.options.fontSize, weight: this.options.fontWeight })));
    }
    input.disableStdin = this.options.disableStdin;
    this.cleanups.push(
      input.onData((data) => this.onDataEmitter.fire(data)).dispose,
      input.onBinary((data) => this.onBinaryEmitter.fire(data)).dispose,
      input.onKey((event) => this.onKeyEmitter.fire(event)).dispose,
      input.onUserInput((mouse) => { this.noteTyping(!mouse); this.onUserInputEmitter.fire(mouse); }).dispose,
    );

    const linkifier = createLinkifier({
      screen,
      cols: () => this.cols,
      rows: () => this.rows,
      cell: () => this.dims?.cell ?? { width: 0, height: 0 },
      screenRows: () => this.buffer.active,
      // a native scroll comes to rest wherever the finger left it: a tap opens the link drawn under it
      rowOffset: () => this.nativeScrollOn ? this.subRow : 0,
    });
    this.linkifier = linkifier;
    for (const early of this.earlyLinks) early.registered = linkifier.registerLinkProvider(early.provider);
    const underline = document.createElement("div");
    underline.className = "ghostty-link";
    underline.setAttribute("aria-hidden", "true");
    screen.append(underline);
    this.underline = underline;
    this.cleanups.push(linkifier.onUnderlineChange((range) => this.drawUnderline(range)));

    // a wheel over history this terminal keeps scrolls its view by its pixels, a line the height of a row; the input
    // layer turns it into a report or arrow keys where the program reads the mouse or its screen keeps no history
    const onWheel = (event: WheelEvent): void => {
      // a wheel that pans a grid wider than the screen (terminalWheel.ts) moves only that;
      // when native compositor scroll owns `.ghostty-text`, the browser scrolls `.ghostty-text` directly
      if (this.disposed || this.nativeScrollOn || wheelPansGrid(event) || this.options.scrollback === 0 || this.vt?.alternate() !== false || (this.vt?.mouseMode() ?? "none") !== "none") return;
      const cellH = this.dims?.cell.height ?? 0;
      this.scrollPixels(event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * cellH : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * cellH * this.rows : event.deltaY);
    };
    host.addEventListener("wheel", onWheel, { passive: true });
    // a mouse press lands on whole rows: the selection and the program read the row under the pointer from the grid
    const onPress = (event: PointerEvent): void => { if (event.pointerType === "mouse" && this.subRow > 0) this.moveView(this.fromBottom); };
    host.addEventListener("pointerdown", onPress, { capture: true });
    // on herdr's own server nothing scrolls here: a wheel or a swipe scrolls herdr's screen, which comes back as
    // written bytes, and the frames until a moment after it tell nothing new to a screen reader
    const viewMoved = (): void => { if (this.options.scrollback === 0) this.announceUntil = performance.now() + 1000; };
    for (const gesture of ["wheel", "touchmove", VIEW_MOVED_EVENT]) host.addEventListener(gesture, viewMoved, { capture: true, passive: true });
    const resize = new ResizeObserver(() => this.measure());
    resize.observe(screen);
    this.cleanups.push(() => {
      host.removeEventListener("wheel", onWheel);
      host.removeEventListener("pointerdown", onPress, { capture: true });
      for (const gesture of ["wheel", "touchmove", VIEW_MOVED_EVENT]) host.removeEventListener(gesture, viewMoved, { capture: true });
      resize.disconnect();
    });
    ownView(this, () => this.fromBottom);
    holdScreenRows(this, () => this.buffer.active);
    this.measure();
    void this.start();
  }

  /** the engine's module loads once a page: output written before it is in is held, in order, with its callbacks */
  private async start(): Promise<void> {
    let vt: GhosttyVt;
    try {
      vt = await GhosttyVt.create(this.cols, this.rows, {
        onReply: (bytes) => this.reply(REPLY_DECODER.decode(bytes)),
        onHold: (held) => this.held(held),
      });
    } catch (error) {
      this.fail(error);
      return;
    }
    if (this.disposed) { vt.dispose(); return; }
    this.vt = vt;
    if (this.restarts > 0) {
      // a new engine after a failure: the mount attaches the pane again now, so the server's replay reaches this one
      this.host?.dispatchEvent(new CustomEvent<TerminalFailure>(TERMINAL_FAILED_EVENT, { detail: { error: null, restarting: true } }));
      const restarted = vt;
      setTimeout(() => { if (this.vt === restarted && this.failed === null) this.restarts = 0; }, RESTARTS_FORGOTTEN_MS);
    }
    this.renderer = createRowsRenderer(this.screen!, vt, () => ({
      fontFamily: this.options.fontFamily, fontSize: this.options.fontSize, fontWeight: this.options.fontWeight,
      fontWeightBold: this.options.fontWeightBold, theme: this.options.theme, minimumContrastRatio: this.options.minimumContrastRatio,
    }));
    vt.setScrollback(this.options.scrollback);
    this.fitEngine();
    this.syncNativeScrollMode();
    this.pending = false;
    this.drainWrites();
  }

  private reply(data: string): void {
    if (!this.disposed && this.replyGate()) this.inputLayer?.reply(data);
  }

  /** a synchronized update left open past a second is ended, as xterm ends one, so the screen does not stay frozen */
  private held(held: boolean): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    if (held) {
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null;
        try { this.vt?.releaseHold(); } catch (error) { this.fail(error); }
      }, SYNC_HOLD_MS);
    } else if (!this.holdingRedraw()) this.schedule(true);
  }

  /**
   * This terminal asked the program for a new size (the mount sent a resize): what the program writes next is its redraw,
   * which may come in parts. agy closes a synchronized update that erased its screen, clears it, and redraws ~150 ms
   * later, so a viewer would see a nearly empty frame. For a second, each burst of output opens a hold, as a synchronized
   * update holds, until output has been quiet for a frame on a screen not erased, at most REDRAW_HOLD_MS: herdr's own
   * repaint of the old screen comes first and goes quiet before the program erases. A resize another viewer sent holds
   * nothing here. Output that keeps coming up to the cap is a stream, not a redraw, and a key typed or a scroll wants its
   * frame now (a mouse report the program reads does not): either ends the hold and the second, so a streaming agent is
   * never held more than once per resize.
   */
  resizeSent(): void {
    this.redrawArmed = performance.now() + SYNC_HOLD_MS;
    this.redrawRows = this.filledRows();
  }

  /** whether a redraw's hold keeps the output just parsed from being drawn; output keeps it open */
  private holdingRedraw(): boolean {
    const now = performance.now();
    if (this.redrawEnds === 0) {
      if (now > this.redrawArmed) return false;
      this.redrawEnds = now + REDRAW_HOLD_MS;
    }
    if (this.redrawTimer !== null) clearTimeout(this.redrawTimer);
    this.redrawTimer = null;
    if (now >= this.redrawEnds) {
      // reopened by the next burst, the cap's frame would be swallowed by draw()'s gate for the rest of the second
      this.redrawEnds = 0;
      this.redrawArmed = 0;
      return false;
    }
    this.redrawTimer = setTimeout(() => this.redrawQuiet(), REDRAW_QUIET_MS);
    return true;
  }

  /** quiet for a frame: the redraw is drawn, unless the screen is erased (under a quarter of its rows) before the cap */
  private redrawQuiet(): void {
    const left = this.redrawEnds - performance.now();
    this.redrawTimer = left > 0 && this.filledRows() * 4 < this.redrawRows ? setTimeout(() => this.redrawQuiet(), left) : null;
    if (this.redrawTimer !== null) return;
    if (left <= 0) this.redrawArmed = 0;
    this.redrawEnds = 0;
    if (!this.syncOutputMode()) this.schedule(true);
  }

  /** the user typed or scrolled: an open redraw's hold is drawn now, and the rest of its second opens none */
  private endRedrawHold(): void {
    this.redrawArmed = 0;
    if (this.redrawTimer !== null) clearTimeout(this.redrawTimer);
    this.redrawTimer = null;
    if (this.redrawEnds === 0) return;
    this.redrawEnds = 0;
    if (!this.syncOutputMode()) this.schedule(true);
  }

  private filledRows(): number {
    const vt = this.vt;
    if (!vt) return 0;
    let filled = 0;
    try {
      const top = this.screenTop();
      for (let y = 0; y < this.rows; y++) if (vt.rowText(top + y)?.codes.some((code) => code > 32)) filled++;
    } catch (error) { this.fail(error); }
    return filled;
  }

  /**
   * libghostty could not start or stopped. What waits is still acknowledged, in order, so the server's flow control does
   * not take the pane for a reader that stopped. The terminal starts over with a new engine (a fresh module if this one
   * trapped) a few times, and tells the mount, which attaches the pane again so the server draws it anew; past that it
   * tells the mount it gave up (`restarting: false`).
   */
  private fail(error: unknown): void {
    if (this.failed !== null || this.disposed) return;
    this.failed = error;
    console.warn("libghostty stopped drawing this terminal", error);
    this.pending = false;
    if (this.draining === null && !this.inDrain && this.writeHead < this.writes.length) this.draining = setTimeout(() => this.drainWrites());
    const restarting = this.restarts < MAX_RESTARTS;
    // the mount is told when there is something to do: attach again once the new engine is in (start), or say it gave up
    if (restarting) {
      this.restarts++;
      // a moment between attempts, longer each time: a fetch that failed for a moment (a relay's hiccup) gets its chance
      setTimeout(() => this.restart(), RESTART_DELAY_MS * this.restarts);
    } else {
      // given up: a blank grid takes no typing, whatever the mount says about input later
      this.broken = true;
      if (this.inputLayer) this.inputLayer.disableStdin = true;
    }
    if (!restarting) this.host?.dispatchEvent(new CustomEvent<TerminalFailure>(TERMINAL_FAILED_EVENT, { detail: { error, restarting: false } }));
  }

  private restart(): void {
    if (this.disposed) return;
    try { this.renderer?.dispose(); } catch { /* the layer goes with the engine */ }
    try { this.vt?.dispose(); } catch { /* a trapped engine is gone already */ }
    this.renderer = null;
    this.vt = null;
    this.nativeScrollOn = false;
    this.host?.removeAttribute("data-native-scroll");
    this.stream.reset();
    this.decoder = new TextDecoder();
    this.pictures.reset();
    this.selection?.clearSelection();
    this.fromBottom = 0;
    this.stopGlide();
    this.subRow = 0;
    this.viewTop = null;
    this.failed = null;
    this.pending = true;
    void this.start();
  }

  get failure(): unknown { return this.failed; }

  /** test builds only (the mount's __HERDR_TEST_HOOKS__): libghostty stopping, as a trap stops it */
  failForTest(): void { this.fail(new Error("a stop the test asked for")); }

  /**
   * Output is parsed in a task of its own, after the event that wrote it, as xterm's write buffer parses it: a listener
   * the same message reaches after the mount's (a browser script's) sees it before its frame is parsed and told, and a
   * long run of frames yields to the page every WRITE_BUDGET_MS.
   */
  write(data: string | Uint8Array, callback?: () => void): void {
    if (this.disposed) return;
    this.writes.push({ data, callback });
    if (this.pending || this.draining !== null || this.inDrain) return;
    this.draining = setTimeout(() => this.drainWrites());
  }

  private drainWrites(): void {
    this.draining = null;
    this.inDrain = true;
    const start = performance.now();
    try {
      while (!this.disposed && !this.pending && this.writeHead < this.writes.length) {
        if (performance.now() - start > WRITE_BUDGET_MS) {
          this.draining = setTimeout(() => this.drainWrites());
          return;
        }
        const entry = this.writes[this.writeHead]!;
        this.writes[this.writeHead++] = undefined;
        const { data, callback } = entry;
        if (this.writeHead >= this.writes.length) {
          this.writes.length = 0;
          this.writeHead = 0;
        } else if (this.writeHead > 64 && this.writeHead * 2 >= this.writes.length) {
          this.writes.splice(0, this.writeHead);
          this.writeHead = 0;
        }
        this.parseWrite(data, callback);
      }
    } finally {
      this.inDrain = false;
      if (!this.disposed && !this.pending && this.writeHead < this.writes.length && this.draining === null) {
        this.draining = setTimeout(() => this.drainWrites());
      }
    }
  }

  private parseWrite(data: string | Uint8Array, callback: (() => void) | undefined): void {
    if (this.failed !== null) { callback?.(); return; }
    this.pace.wrote(typeof data === "string" ? data.length : data.byteLength);
    // a picture conversion past its deadline is skipped (itermPictureWriter.ts), so a frame is told parsed only once it is
    this.pictures.write(data, (part, picture) => this.parse(part, picture), () => {
      try {
        if (this.failed === null) this.afterWrite();
      } catch (error) {
        this.fail(error);
      } finally {
        callback?.();
      }
    });
  }

  /**
   * A view scrolled back stays on its rows while new ones push the history up: libghostty keeps its viewport on the
   * rows it shows, so the offset is read back from it, and a selection follows the rows history let go of.
   */
  private afterWrite(): void {
    this.afterOutput = true;
    try { this.followWrite(); } finally { this.afterOutput = false; }
  }

  private followWrite(): void {
    const vt = this.vt;
    if (vt && this.fromBottom > 0) {
      const top = this.viewTop;
      const history = vt.history();
      const max = vt.alternate() ? 0 : Math.min(history.scrollback, vt.scrollback);
      this.fromBottom = Math.max(0, Math.min(max, history.scrollback - history.viewportTop));
      // history let go of the rows over the view: there is no row left to show a strip of
      if (this.fromBottom >= max) { this.stopGlide(); this.subRow = 0; }
      vt.scrollFromBottom(this.fromBottom);
      this.selection?.refresh(top !== null ? Math.max(0, top - vt.history().viewportTop) : 0);
    } else this.selection?.refresh();
    if (this.subRow > 0 && !this.pixelsScroll()) { this.stopGlide(); this.subRow = 0; }
    this.viewTop = vt && this.fromBottom > 0 ? vt.history().viewportTop : null;
    this.clearPicturesBetweenSequences();
    this.written = true;
    this.syncNativeScrollMode();
    // the program's mouse and cursor modes may have changed: the input layer follows them now, as xterm's does
    this.inputLayer?.cursorMoved();
    this.onWriteParsedEmitter.fire();
    if (!this.syncOutputMode() && !this.holdingRedraw()) this.schedule();
  }

  private syncOutputMode(): boolean {
    if (!this.vt) return false;
    try { return this.vt.syncOutput(); } catch { return false; }
  }

  private parse(part: string | Uint8Array, picture: boolean): void {
    if (!this.vt || this.failed !== null) return;
    try {
      const text = typeof part === "string" ? part : this.decoder.decode(part, { stream: true });
      if (!picture) { this.stream(text); return; }
      // a picture ends on its last row at the column it began in, as xterm's default sixelScrolling leaves the cursor
      const { x } = this.vt.screenCursor();
      this.stream(text);
      if (this.vt.screenCursor().x !== x) this.stream(`\x1b[${x + 1}G`);
    } catch (error) {
      this.fail(error);
    }
  }

  oscStringState(): OscStringState { return this.stream.oscStringState(); }

  reset(): void {
    this.stream.reset();
    this.decoder = new TextDecoder();
    this.pictures.reset();
    this.selection?.clearSelection();
    this.inputLayer?.reset();
    this.fromBottom = 0;
    this.stopGlide();
    this.subRow = 0;
    this.viewTop = null;
    try { this.vt?.reset(); } catch (error) { this.fail(error); }
    this.renderer?.resetNative();
    this.nativeScrollNeedsTop = true;
    this.syncNativeScrollMode();
    this.schedule();
  }

  resize(cols: number, rows: number): void {
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    this.measure(true);
    this.onResizeEmitter.fire({ cols, rows });
  }

  /** the cell from the font; the screen and the engine take the grid's new size */
  private measure(force = false): void {
    const char = measureChar(this.options.fontFamily, this.options.fontSize);
    if (!char || !this.screen) return;
    const dims = cellDimensions(char, this.cols, this.rows, { lineHeight: this.options.lineHeight, letterSpacing: this.options.letterSpacing, dpr: window.devicePixelRatio || 1 });
    if (!force && this.dims && this.dims.cell.width === dims.cell.width && this.dims.cell.height === dims.cell.height
      && this.dims.grid.width === dims.grid.width && this.dims.grid.height === dims.grid.height) return;
    this.dims = dims;
    Object.assign(this.screen.style, { width: `${dims.grid.width}px`, height: `${dims.grid.height}px` });
    this.fitEngine();
  }

  private fitEngine(): void {
    const { vt, renderer, dims } = this;
    if (!vt || !renderer || !dims) return;
    try {
      const cell = this.pixelCell();
      vt.resize(this.cols, this.rows, cell.width, cell.height);
      renderer.fit(this.cols, this.rows, dims.cell.width, dims.cell.height, cell);
      this.clampView();
    } catch (error) {
      this.fail(error);
    }
    this.inputLayer?.cursorMoved();
    this.schedule();
  }

  /** the cell in the device pixels the engine is given: what its size reports tell the program */
  private pixelCell(): { width: number; height: number } {
    const device = this.dims?.device;
    return device ? { width: Math.round(device.width), height: Math.round(device.height) } : { width: 0, height: 0 };
  }

  /** the grid that fits the element's parent, as xterm's fit addon proposes it */
  proposeDimensions(): { cols: number; rows: number } | undefined {
    if (!this.element) return undefined;
    const char = measureChar(this.options.fontFamily, this.options.fontSize);
    if (!char) return undefined;
    const { cell } = cellDimensions(char, this.cols, this.rows, { lineHeight: this.options.lineHeight, letterSpacing: this.options.letterSpacing, dpr: window.devicePixelRatio || 1 });
    return proposeGrid(this.element, cell, 0) ?? undefined;
  }

  fit(): void {
    const grid = this.proposeDimensions();
    if (grid) this.resize(grid.cols, grid.rows);
  }

  /** the two calls as one object, whose fit the mount wraps to settle the font first */
  fitter(): GhosttyFit {
    return { fit: () => this.fit(), proposeDimensions: () => this.proposeDimensions() };
  }

  private optionChanged(key: keyof GhosttyTerminalOptions): void {
    switch (key) {
      case "fontFamily": case "fontSize": case "lineHeight": case "letterSpacing":
        this.renderer?.restyle();
        this.measure(true);
        break;
      case "theme":
        if (this.viewport) this.viewport.style.background = themeColors(this.options.theme).background;
        this.drawnSelectionKey = null;
        this.renderer?.restyle();
        this.schedule();
        break;
      case "fontWeight": case "fontWeightBold": case "minimumContrastRatio":
        this.renderer?.restyle();
        this.schedule();
        break;
      case "scrollback":
        this.vt?.setScrollback(this.options.scrollback);
        this.clampView();
        this.syncNativeScrollMode();
        this.schedule();
        break;
      case "disableStdin":
        if (this.inputLayer) this.inputLayer.disableStdin = this.options.disableStdin || this.broken;
        break;
    }
  }

  private engineModes() {
    if (!this.vt) return null;
    try { return this.vt.modes(); } catch { return null; }
  }

  private inputModes(): TerminalInputModes {
    const modes = this.engineModes();
    return {
      applicationCursorKeys: modes?.appCursor ?? false,
      applicationKeypad: modes?.appKeypad ?? false,
      bracketedPaste: modes?.bracketedPaste ?? false,
      sendFocus: modes?.focusReports ?? false,
      mouseProtocol: modes ? MOUSE_PROTOCOL[modes.mouse] : "none",
      mouseEncoding: modes ? MOUSE_ENCODING[modes.mouseFormat] : "default",
      alternateScreen: modes?.altScreen ?? false,
    };
  }

  /** the screen's first row among the kept ones */
  private screenTop(): number {
    return this.vt?.history().scrollback ?? 0;
  }

  private cursorInView(): { x: number; y: number } | null {
    // before the engine is in, the cursor is where a new terminal's is
    if (!this.vt) return { x: 0, y: 0 };
    if (this.fromBottom > 0) return null;
    const { x, y } = this.vt.screenCursor();
    return { x: Math.min(x, this.cols - 1), y };
  }

  private clampView(): void {
    if (!this.vt) return;
    const max = this.vt.alternate() ? 0 : Math.min(this.vt.history().scrollback, this.vt.scrollback);
    this.moveView(Math.min(this.fromBottom, max));
  }

  /** a view moved by whole rows (a key, a page, a find, the bottom) stands on a whole row */
  private moveView(rows: number): void {
    this.stopGlide();
    if (this.nativeScrollOn) {
      this.nativeScrollNeedsTop = true;
      this.subRow = 0;
      this.showRows(rows);
      this.flushDraw();
      return;
    }
    if (this.subRow > 0) { this.subRow = 0; this.schedule(); }
    this.showRows(rows);
  }

  private showRows(rows: number): void {
    if (rows === this.fromBottom) return;
    this.fromBottom = rows;
    try {
      this.vt?.scrollFromBottom(rows);
      this.viewTop = this.vt && rows > 0 ? this.vt.history().viewportTop : null;
    } catch (error) { this.fail(error); }
    this.selection?.refresh();
    this.linkifier?.refresh();
    this.inputLayer?.cursorMoved();
    this.onScrollEmitter.fire(this.buffer.active.viewportY);
    this.element?.dispatchEvent(new Event(GHOSTTY_VIEW_EVENT));
    this.schedule();
  }

  scrollLines(amount: number): void {
    if (!this.vt || this.vt.alternate()) return;
    this.endRedrawHold();
    const max = Math.min(this.vt.history().scrollback, this.vt.scrollback);
    this.moveView(Math.max(0, Math.min(max, this.fromBottom - amount)));
  }

  /**
   * Scrolls the history by pixels, toward the bottom when positive, as Ghostty's own view follows a trackpad: the rows
   * move with it between whole rows. A move of more than a few rows at once glides there, and a view left part of a
   * row down glides to the nearest whole one a moment after the last move.
   */
  scrollPixels(pixels: number): void {
    if (!this.vt || this.vt.alternate() || !(pixels !== 0) || !Number.isFinite(pixels)) return;
    const cellH = this.dims?.cell.height ?? 0;
    if (!(cellH > 0)) return;
    this.endRedrawHold();
    this.glideLeft += pixels;
    if (this.cancelGlide === null && Math.abs(this.glideLeft) <= GLIDE_PAST_ROWS * cellH) {
      this.stepPixels(this.glideLeft);
      this.glideLeft = 0;
    } else this.glide();
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.settle(), SETTLE_MS);
    this.markMoving();
  }

  /**
   * whether the history scrolls by pixels: the alternate screen keeps none, and a program that reads the mouse gets the
   * wheel, so a glide or a strip under a row left from before stands on whole rows again
   */
  private pixelsScroll(): boolean {
    return this.vt !== null && !this.vt.alternate() && this.vt.mouseMode() === "none";
  }

  /** moves the view `pixels` toward the bottom at once, within the history; false when an end stopped it */
  private stepPixels(pixels: number): boolean {
    const vt = this.vt;
    const cellH = this.dims?.cell.height ?? 0;
    if (!vt || !(cellH > 0)) return false;
    if (!this.pixelsScroll()) {
      if (this.subRow > 0) { this.subRow = 0; this.schedule(); }
      return false;
    }
    const max = Math.min(vt.history().scrollback, vt.scrollback) * cellH;
    const wanted = this.fromBottom * cellH + this.subRow - pixels;
    const at = Math.max(0, Math.min(max, wanted));
    let rows = Math.floor(at / cellH);
    let sub = at - rows * cellH;
    // a strip under a hundredth of a pixel is float error, not a move
    if (sub < 0.01) sub = 0;
    else if (cellH - sub < 0.01) { rows += 1; sub = 0; }
    this.showRows(rows);
    if (sub !== this.subRow) { this.subRow = sub; this.schedule(); }
    return at === wanted;
  }

  private glide(): void {
    if (this.cancelGlide !== null) return;
    let last = performance.now();
    const frame = (now: number): void => {
      const share = 1 - GLIDE_KEEP ** (Math.max(0, now - last) / (1000 / 60));
      last = now;
      let step = this.glideLeft * share;
      if (Math.abs(this.glideLeft - step) < 0.5) step = this.glideLeft;
      this.glideLeft -= step;
      if (!this.stepPixels(step)) this.glideLeft = 0;
      this.cancelGlide = this.glideLeft !== 0 && !this.disposed ? requestShownFrame(frame) : null;
      // a glide that outlasted the settle wait ends part of a row down: it settles after it
      if (this.cancelGlide === null && this.subRow > 0 && this.settleTimer === null) this.settleTimer = setTimeout(() => this.settle(), SETTLE_MS);
      this.markMoving();
    };
    this.cancelGlide = requestShownFrame(frame);
  }

  private settle(): void {
    this.settleTimer = null;
    const cellH = this.dims?.cell.height ?? 0;
    if (this.subRow !== 0 && this.glideLeft === 0 && cellH > 0) {
      this.glideLeft = this.subRow < cellH / 2 ? this.subRow : this.subRow - cellH;
      this.glide();
    }
    this.markMoving();
  }

  /** `data-scrolling` is on the terminal while a glide or a settle is still to move its view: a script waits it out */
  private markMoving(): void {
    this.element?.toggleAttribute("data-scrolling", this.cancelGlide !== null || this.settleTimer !== null);
  }

  private stopGlide(): void {
    this.glideLeft = 0;
    this.cancelGlide?.();
    this.cancelGlide = null;
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.markMoving();
  }

  scrollPages(pages: number): void { this.scrollLines(pages * (this.rows - 1)); }
  scrollToBottom(): void {
    if (this.fromBottom > 0 || this.subRow > 0) this.endRedrawHold();
    this.moveView(0);
  }
  scrollToTop(): void { this.scrollLines(-Infinity); }

  refresh(_start = 0, _end = this.rows - 1): void { this.schedule(); }

  /**
   * A frame for new output (`output`) may wait out a flood's pause (DrawPace); anything else (a scroll, a resize, a
   * selection, a key typed) is drawn in the next animation frame, and takes the place of a frame still waiting.
   */
  private schedule(output = this.afterOutput): void {
    if (this.disposed) return;
    const wait = output ? this.pace.wait(performance.now()) : 0;
    if (this.cancelFrame !== null) {
      // a frame waiting out a pause gives way once the pause is over (a key typed, even inside a synchronized update)
      if (!this.paced || wait > 0) return;
      this.cancelFrame();
    }
    this.paced = wait > 0;
    if (!this.paced) {
      this.requestFrame();
      return;
    }
    const timer = setTimeout(() => {
      this.paced = false;
      this.cancelFrame = null;
      // a synchronized update opened meanwhile: its end asks for the frame (held), which then has what it drew to tell
      if (!this.syncOutputMode()) this.requestFrame();
    }, wait);
    this.cancelFrame = () => clearTimeout(timer);
  }

  private flushDraw(): void {
    if (this.disposed || this.failed !== null || !this.vt || !this.renderer || !this.dims) return;
    if (typeof document !== "undefined" && document.hidden) {
      this.schedule(false);
      return;
    }
    if (this.cancelFrame !== null) {
      this.cancelFrame();
      this.cancelFrame = null;
      this.paced = false;
    }
    this.draw();
  }

  private requestFrame(): void {
    this.cancelFrame = requestShownFrame(() => {
      this.cancelFrame = null;
      this.draw();
    });
  }

  /**
   * the user typed, here or in a field that sends to this terminal: what the program answers is drawn at once. A mouse
   * report (`typed` false) is paced the same, but leaves a redraw's hold open: a click is how a viewer takes the pane back.
   */
  noteTyping(typed = true): void {
    if (typed) this.endRedrawHold();
    this.pace.typed();
    // inside a synchronized update the waiting frame stays: its end asks for the frame (held)
    if (this.paced && !this.syncOutputMode()) this.schedule();
  }

  private draw(): void {
    const { vt, renderer } = this;
    if (!vt || !renderer || this.disposed || this.failed !== null) return;
    // a redraw's hold keeps the last frame whatever asks for one (the selection asks on every write): its end draws
    if (this.redrawEnds !== 0) return;
    const began = performance.now();
    // a flood's frame is told what it cost once the browser laid it out, in the task after this frame
    if (this.pace.drawing(began)) setTimeout(() => { if (!this.disposed) this.pace.drawn(performance.now() - began); });
    try {
      const hadOutput = this.written;
      const drawn = this.selection?.drawnSelection() ?? null;
      if (this.nativeScrollOn && !vt.alternate()) {
        vt.scrollFromBottom(this.fromBottom);
        const history = vt.history();
        this.nativeLaidOut = history.scrollback;
        const hidden = Math.max(0, history.scrollback - vt.scrollback);
        const baseY = Math.max(0, history.scrollback - hidden);
        const viewportY = drawn ? Math.max(0, history.viewportTop - hidden) : 0;
        const selected = this.makeRowSelection(drawn, viewportY);
        const announce = hadOutput && performance.now() >= this.announceUntil;
        const syncScrollTop = this.nativeScrollNeedsTop;
        this.nativeScrollNeedsTop = false;
        this.written = false;
        const changed = renderer.drawNative(selected, this.fromBottom === 0, announce, {
          baseY,
          hidden,
          fromBottom: this.fromBottom,
          subRow: this.subRow,
          hadOutput,
          syncScrollTop,
        });
        renderer.shift(this.subRow);
        this.drawSelection(selected, drawn !== null);
        if (this.selectionLayer) {
          const selTransform = this.drawnSelectionKey !== "" && this.subRow > 0 ? `translateY(${this.subRow}px)` : "";
          if (this.selectionLayer.style.transform !== selTransform) this.selectionLayer.style.transform = selTransform;
        }
        if (changed) {
          this.linkifier?.refresh();
          if (hadOutput || this.fromBottom === 0) this.inputLayer?.cursorMoved();
          this.host?.dispatchEvent(new Event(GHOSTTY_DREW_EVENT));
        }
        this.onRenderEmitter.fire({ start: 0, end: this.rows - 1 });
        return;
      }
      vt.scrollFromBottom(this.fromBottom);
      // the row over the first is read again only when the view moved a row or output came, not on every pixel
      let above: ReturnType<GhosttyVt["rowAbove"]> | undefined;
      if (this.subRow > 0 && (hadOutput || this.edgeFor !== this.fromBottom)) {
        above = vt.rowAbove(this.fromBottom);
        this.edgeFor = this.fromBottom;
      } else if (this.subRow === 0) this.edgeFor = null;
      const viewportY = drawn ? this.buffer.active.viewportY : 0;
      const selected = this.makeRowSelection(drawn, viewportY);
      const announce = hadOutput && performance.now() >= this.announceUntil;
      this.written = false;
      const changed = renderer.draw(selected, this.fromBottom === 0, announce);
      renderer.shift(this.subRow, above);
      if (this.selectionLayer) this.selectionLayer.style.transform = this.subRow > 0 ? `translateY(${this.subRow}px)` : "";
      this.drawSelection(selected, drawn !== null);
      if (changed) {
        // a row a link was read from may have been written over: the link under the pointer is read again, once a frame
        this.linkifier?.refresh();
        this.inputLayer?.drawn();
        this.host?.dispatchEvent(new Event(GHOSTTY_DREW_EVENT));
      }
      this.onRenderEmitter.fire({ start: 0, end: this.rows - 1 });
    } catch (error) {
      this.fail(error);
    }
  }

  /** the selection's rectangles, one a row, in the selection's colour under the rows, as xterm's selection layer draws them */
  private drawSelection(selected: (y: number) => readonly [number, number] | null, hasSelection: boolean): void {
    const layer = this.selectionLayer;
    const cell = this.dims?.cell;
    if (!layer || !cell) return;
    if (!hasSelection) {
      if (this.drawnSelectionKey === "") return;
      this.drawnSelectionKey = "";
      layer.replaceChildren();
      return;
    }
    const spans: [number, number, number][] = [];
    const startY = this.subRow > 0 ? -1 : 0;
    for (let y = startY; y < this.rows; y++) {
      const columns = selected(y);
      if (columns) spans.push([y, columns[0], columns[1]]);
    }
    const partialKey = spans.length > 0 && spans[0]![0] === -1 ? `:${this.subRow}` : "";
    const key = spans.length === 0 ? "" : `${cell.width}:${cell.height}${partialKey}:${spans.map((s) => `${s[0]},${s[1]},${s[2]}`).join(";")}`;
    if (key === this.drawnSelectionKey) return;
    this.drawnSelectionKey = key;
    if (spans.length === 0) {
      layer.replaceChildren();
      return;
    }
    const colour = this.options.theme.selectionBackground ?? themeColors(this.options.theme).foreground;
    layer.replaceChildren(...spans.map(([y, from, to]) => {
      const box = document.createElement("div");
      const top = y === -1 ? -this.subRow : y * cell.height;
      const height = y === -1 ? this.subRow : cell.height;
      Object.assign(box.style, { position: "absolute", left: `${from * cell.width}px`, top: `${top}px`, width: `${(to - from) * cell.width}px`, height: `${height}px`, backgroundColor: colour });
      return box;
    }));
  }

  private drawUnderline(range: LinkUnderline | null): void {
    const element = this.underline;
    const cell = this.dims?.cell;
    if (!element || !cell) return;
    if (!range) { element.style.display = "none"; return; }
    // one line, or the first row to its end, whole rows between, and the last row to the link's end
    const rows = range.end[1] - range.start[1] + 1;
    element.replaceChildren(...Array.from({ length: rows }, (_, index) => {
      const y = range.start[1] + index;
      const from = index === 0 ? range.start[0] : 0;
      const to = index === rows - 1 ? range.end[0] : this.cols;
      const line = document.createElement("div");
      Object.assign(line.style, { position: "absolute", left: `${from * cell.width}px`, top: `${(y + 1) * cell.height - 1}px`, width: `${(to - from) * cell.width}px`, height: "1px", background: "currentColor" });
      return line;
    }));
    element.style.display = "block";
  }

  /** fired right before onData for what someone typed, pasted or pressed (`mouse` true for mouse reports), never for an answer to the program */
  onUserInput(listener: (mouse: boolean) => void): Disposable { return this.onUserInputEmitter.event(listener); }
  /** the cursor's shape as drawn now, or null while it is hidden or the view is off the bottom (the fold draws it) */
  cursorShape(): "block" | "bar" | "underline" | null {
    if (!this.vt || this.fromBottom > 0) return null;
    const cursor = this.vt.cursor();
    return !cursor.visible ? null : cursor.style === 0 ? "bar" : cursor.style === 2 ? "underline" : "block";
  }
  focus(): void { this.inputLayer?.focus(); }
  blur(): void { this.inputLayer?.blur(); }
  input(data: string, wasUserInput = true): void { this.inputLayer?.input(data, wasUserInput); }
  paste(text: string): void { this.inputLayer?.paste(text); }
  finishComposition(): void { this.inputLayer?.finishComposition(); }
  commitComposition(): void { this.inputLayer?.commitComposition(); }
  flushCommits(): void { this.inputLayer?.flushCommits(); }
  unsentComposition(): string { return this.inputLayer?.unsentComposition() ?? ""; }
  markCompositionSent(): void { this.inputLayer?.markCompositionSent(); }
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void { this.inputLayer?.attachCustomKeyEventHandler(handler); }
  attachCustomWheelEventHandler(handler: (event: WheelEvent) => boolean): void { this.inputLayer?.attachCustomWheelEventHandler(handler); }
  setTextAreaViewportBounds(bounds: TextAreaViewportBounds | undefined): void { this.inputLayer?.setTextAreaViewportBounds(bounds); }
  /** a provider registered before open (the mount registers its own first) is given to the linkifier when it is made */
  registerLinkProvider(provider: ILinkProvider): Disposable {
    if (this.linkifier) return this.linkifier.registerLinkProvider(provider);
    const early = { provider, registered: null as Disposable | null };
    this.earlyLinks.push(early);
    return {
      dispose: () => {
        early.registered?.dispose();
        this.earlyLinks.splice(this.earlyLinks.indexOf(early) >>> 0, 1);
      },
    };
  }

  hasSelection(): boolean { return this.selection?.hasSelection() ?? false; }
  getSelection(): string { return this.selection?.getSelection() ?? ""; }
  getSelectionPosition() { return this.selection?.getSelectionPosition(); }
  select(column: number, row: number, length: number): void { this.selection?.select(column, row, length); }
  selectAll(): void { this.selection?.selectAll(); }
  clearSelection(): void { this.selection?.clearSelection(); }
  drawnSelection() { return this.selection?.drawnSelection() ?? null; }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelFrame?.();
    this.stopGlide();
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    if (this.redrawTimer !== null) clearTimeout(this.redrawTimer);
    this.writes.length = 0;
    this.writeHead = 0;
    if (this.draining !== null) clearTimeout(this.draining);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    holdScreenRows(this, null);
    ownView(this, null);
    this.selection?.dispose();
    this.linkifier?.dispose();
    this.inputLayer?.dispose();
    this.renderer?.dispose();
    this.pictures.reset();
    try { this.vt?.dispose(); } catch { /* a trapped module is gone already */ }
    this.vt = null;
    if (this.host) {
      delete this.host.dataset["renderer"];
      this.host.removeAttribute("data-native-scroll");
    }
    this.element?.remove();
    for (const emitter of [this.onDataEmitter, this.onBinaryEmitter, this.onKeyEmitter, this.onResizeEmitter, this.onRenderEmitter, this.onScrollEmitter, this.onWriteParsedEmitter, this.onSelectionChangeEmitter, this.onUserInputEmitter]) emitter.clear();
  }
}
