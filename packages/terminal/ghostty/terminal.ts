/**
 * libghostty parses and draws, our input layer (../terminalInput) takes keys, IME, paste,
 * focus and mouse reports, and our selection and links (../terminalSelection) take the pointer. The mount (useTerminalMount.ts) drives it.
 *
 * The view is one number, `fromBottom`: the rows it sits above the newest. 0 follows output, whatever resizes, reflows
 * or hidden repaints come; only the user's own scroll (wheel, swipe, page keys, a find) moves it off the bottom, and
 * output that arrives meanwhile keeps the rows in view where they are.
 */
import type { HeldCells } from "../terminalInput/composition.ts";
import { TerminalInput, type TerminalWheelHandler, type TextAreaViewportBounds } from "../terminalInput/input.ts";
import { NO_PREDICTION, type PredictiveEcho, type PredictLease, type PredictStatus } from "../terminalInput/predict.ts";
import { createLinkifier, createSelection, type ILinkProvider, type Linkifier, type LinkUnderline, type Selection } from "../terminalSelection/index.ts";
import { holdScreenRows } from "../terminalScreen.ts";
import { fitCompositionView } from "../terminalGlyphs.ts";
import { wheelPansGrid } from "../terminalWheel.ts";
import type { PictureLimits } from "../itermPictures.ts";
import { GHOSTTY_DREW_EVENT, GHOSTTY_VIEW_EVENT, ownView } from "./viewMoved.ts";
import { activeBuffer, type GhosttyBuffer, ghosttyRows } from "./screenRows.ts";
import { clearTail, type Painted, type Place, placeIn, rowOfPlace, shows } from "./painted.ts";
import { hookedStream, ParserHooks, type OscStringState } from "./hooks.ts";
import { itermPictureWriter } from "./itermPictureWriter.ts";
import { cellDimensions, measureChar, proposeGrid, type CellDimensions } from "./cellMetrics.ts";
import { createRowsRenderer, themeColors, type RendererTheme, type RowsRenderer } from "./renderer.ts";
import { pageRenderer } from "./webgl/host.ts";
import { GhosttyVt, rgb } from "./vt.ts";
import { Emitter, type Disposable } from "./emitter.ts";
import { answerModesAsXterm, inputModes, TRACKING_NAME, xtermModes } from "./modes.ts";
import { paintSelection, paintUnderline, rowSelection, shiftNativeSelection, terminalLayers, underlineLayer, type RowSelection } from "./layers.ts";
import { RedrawHold } from "./redrawHold.ts";
import { WriteQueue } from "./writeQueue.ts";
import { GlyphWarmup } from "./glyphWarmup.ts";
import { EngineLostError, Restarts } from "./restarts.ts";
import { Glide } from "./glide.ts";
import { textUnits } from "./drawPace.ts";
import { Frames } from "./frames.ts";
import { PictureSwitch } from "./pictureSwitch.ts";
import { listenHostScroll } from "./hostScroll.ts";

/** what the mount sizes the grid with: the grid the element's parent fits, and fitting it (xterm's fit addon's two calls) */
export interface GhosttyFit { fit(): void; proposeDimensions(): { cols: number; rows: number } | undefined }

export interface GhosttyTerminalOptions {
  fontFamily: string;
  fontSize: number;
  fontWeight?: string | number;
  fontWeightBold?: string | number;
  lineHeight: number;
  letterSpacing: number;
  theme: RendererTheme;
  /** bytes of history above the screen (Ghostty's `scrollback-limit`); 0 keeps none to scroll */
  scrollback: number;
  minimumContrastRatio: number;
  disableStdin: boolean;
  wordSeparator: string;
  macOptionClickForcesSelection: boolean;
  cursorStyle?: "block" | "underline" | "bar";
  cursorBlink?: boolean;
  /** whether a masked prompt is up now (lib/secretScreen.ts): the input layer then draws nothing typed once it is sent */
  secretUp?: () => boolean;
  /** Settings > Terminal: typing drawn ahead of its echo (terminalInput/predict.ts), and whether it is underlined */
  predictiveEcho?: () => PredictiveEcho;
  predictiveEchoUnderline?: () => boolean;
  /** the mount lets typing be drawn ahead of its echo now: a pane this device types into, no draft held for it */
  predictionAllowed?: () => boolean;
  /** the pane's typing lease where the PC grants it end to end, else null (terminalInput/typingLease.ts) */
  predictionLease?: () => PredictLease | null;
  /** where no lease is granted: another device views the pane (it may type into it) */
  predictionShared?: () => boolean;
  /** where no lease is granted: a count the mount moves when another client sized the pane */
  predictionTypists?: () => number;
  /** a count the mount moves when input this page did not type left for the pane (an input row's Enter, the composer) */
  predictionUntyped?: () => number;
  /** why typing is drawn ahead of its echo or not, told at every frame (Settings shows the pane in use's) */
  onPredictionStatus?: (status: PredictStatus) => void;
  /** smoothed network RTT in ms, used to extend DEC 2026 synchronized-output quiet windows on slow links */
  syncHoldSrtt?: () => number | undefined;
}

const DEFAULT_OPTIONS: GhosttyTerminalOptions = {
  fontFamily: "monospace", fontSize: 14, lineHeight: 1, letterSpacing: 0, theme: {}, scrollback: 0, minimumContrastRatio: 1,
  disableStdin: false, wordSeparator: " ()[]{}',\"`", macOptionClickForcesSelection: false,
};

/**
 * told on the pane's host when libghostty stopped drawing a terminal (ghostty/terminal.ts): `restarting` once a new engine
 * is in and the pane should be drawn again, or not when the terminal gave up
 */
export const TERMINAL_FAILED_EVENT = "ovis-terminal-failed";
export interface TerminalFailure { readonly error: unknown; readonly restarting: boolean }

const REPLY_DECODER = new TextDecoder();

export class GhosttyTerminal {
  element: HTMLElement | undefined;
  textarea: HTMLTextAreaElement | undefined;
  readonly options: GhosttyTerminalOptions;
  readonly parser = new ParserHooks();
  cols: number;
  rows: number;
  private readonly pictureSwitch = new PictureSwitch({
    engineIn: () => this.vt !== null,
    betweenSequences: () => this.stream.idle(),
    clearPictures: () => {
      try { this.vt!.write("\x1b_Ga=d,d=A\x1b\\"); } catch (error) { this.fail(error); }
      this.schedule();
    },
  });
  /** the limits pictures are drawn within, or null with pictures off (the mount's Settings choice); off, the pictures drawn go */
  get pictureLimits(): PictureLimits | null { return this.pictureSwitch.limits; }
  set pictureLimits(limits: PictureLimits | null) { this.pictureSwitch.set(limits); }
  /**
   * Whether the output being parsed now is the program's live output, which libghostty may answer. The mount says no
   * for a replay of earlier output, a hidden tab's view and output of a pane it left: their questions were answered
   * when they were new, and an answer now would reach the program as typing.
   */
  replyGate: () => boolean = () => true;
  /** the receive number of the pane's last output frame, and the highest one parsed (noteOutputReceived, noteOutputParsed) */
  private outputReceived = 0;
  private outputParsed = 0;
  /** times the program turned bracketed paste off (DECRST 2004): its line editor stopped reading a line */
  private lineEditorEnds = 0;
  /** terminal resets (RIS, DECSTR, reset()): each is a new screen, on which no earlier echo proves anything */
  private resets = 0;
  /** the last write ended in ESC: a RIS split across writes still counts */
  private escPending = false;
  /** times the program turned bracketed paste on, the count at the last frame parsed, and the receive number of the last
   *  live frame that turned it on: a prompt the line editor drew anew */
  private lineEditorStarts = 0;
  private startsAtParse = 0;
  private lineEditorStarted = 0;
  /** frames received that are not the pane's live output (a replay, another stream, a watched view), until parsed */
  private readonly notLive = new Set<number>();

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
  private readonly redraw = new RedrawHold({
    filledRows: () => this.filledRows(),
    syncOutput: () => this.syncOutputMode(),
    drawSoon: () => this.schedule(true),
  });
  private readonly restarts = new Restarts();
  /** set by restart(): the start that follows tells the mount to attach again, charged or not */
  private restarted = false;
  /** this terminal's own output trapped an engine: it runs on an instance of its own from then on */
  private alone = false;
  private broken = false;
  private readonly earlyLinks: { provider: ILinkProvider; registered: Disposable | null }[] = [];
  private vt: GhosttyVt | null = null;
  private renderer: RowsRenderer | null = null;
  private failed: unknown = null;
  private disposed = false;
  /** true until the engine is in: what is written waits in the queue */
  private pending = true;
  private readonly queue = new WriteQueue({
    parsing: () => !this.disposed && !this.pending,
    syncOutput: () => this.syncOutputMode(),
    srttMs: () => this.options.syncHoldSrtt?.(),
    releaseHold: () => { try { this.vt?.releaseHold(); } catch (error) { this.fail(error); } },
    parse: (data, callback) => this.parseWrite(data, callback),
  });
  private glyphWarmup: GlyphWarmup | null = null;
  private decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  private mayHavePartialUtf8 = false;
  private readonly stream = hookedStream(this.parser, (text) => this.vt?.write(text));
  private readonly pictures = itermPictureWriter(
    () => this.pictureSwitch.limits,
    () => ({ cols: this.cols, rows: this.rows, cellW: this.dims?.cell.width ?? 0, cellH: this.dims?.cell.height ?? 0 }),
    () => rgb(themeColors(this.options.theme).background) ?? [0, 0, 0],
  );
  private dims: CellDimensions | null = null;
  private fromBottom = 0;
  /** the screen is empty for a paint that is on its way (makeRoom): the last frame stays */
  private unpainted = false;
  private historyRevision = 0;
  get searchRevision(): number { return this.historyRevision; }
  get scrollOffsetPixels(): number { return this.subRow; }

  search(query: string) { return this.vt?.search(query) ?? []; }
  /** its screen as a program would print it (GhosttyEngine.printed), "" where there is no engine */
  printed(): string { try { return this.vt?.printed() ?? ""; } catch { return ""; } }
  /** pixels the view sits further up than `fromBottom`, under one row: a trackpad or a swipe scrolls between rows */
  private subRow = 0;
  /** the view the row drawn over the first was read for (renderer.shift), or null */
  private edgeFor: number | null = null;
  private readonly glide = new Glide({
    cellHeight: () => this.dims?.cell.height ?? 0,
    subRow: () => this.subRow,
    disposed: () => this.disposed,
    step: (pixels) => this.stepPixels(pixels),
    moving: (moving) => { this.element?.toggleAttribute("data-scrolling", moving); },
  });
  /** the kept row the view showed first after the last write, while it is scrolled back */
  private viewTop: number | null = null;
  private readonly frames = new Frames({ disposed: () => this.disposed, syncOutput: () => this.syncOutputMode(), draw: () => this.draw() });
  private written = false;
  private announceUntil = 0;
  private nativeScrollWanted = false;
  private domOnly = false;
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
    this.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
      if (params.some((param) => param === 2004)) this.lineEditorEnds++;
      return false;
    });
    this.parser.registerCsiHandler({ intermediates: "!", final: "p" }, () => { this.resets++; return false; });
    this.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
      if (params.some((param) => param === 2004)) this.lineEditorStarts++;
      return false;
    });
    answerModesAsXterm(this.parser, () => this.textarea ? this.textarea.ownerDocument.activeElement === this.textarea : null, (data) => this.reply(data));
    this.options = new Proxy(values, {
      set: (target, key, value) => {
        const changed = (target as unknown as Record<PropertyKey, unknown>)[key] !== value;
        (target as unknown as Record<PropertyKey, unknown>)[key] = value;
        if (changed) this.optionChanged(key as keyof GhosttyTerminalOptions);
        return true;
      },
    });
  }

  get modes() { return xtermModes(this.engineModes()); }

  /** Fast single-WASM-call check for whether the alternate screen is active (avoids full ScreenRows allocation). */
  get isAlternate(): boolean {
    return this.vt?.alternate() ?? false;
  }

  /** A program's synchronized update (CSI ?2026h) is open: what it draws is not a finished frame. */
  get synchronizedOutput(): boolean { return this.syncOutputMode(); }

  /** What was typed and is not echoed yet, as the frame drawn last has it. */
  get heldCells(): HeldCells | undefined { return this.inputLayer?.heldCells; }

  /** The program shows its cursor (CSI ?25h). */
  get cursorShown(): boolean {
    try { return this.vt?.cursorShown() ?? true; } catch { return true; }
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
    // the native scroller scrolls DOM rows: a terminal that asked for it once draws with DOM for the rest of its life,
    // across engine restarts, whether the scroller can turn on now or not
    if (wanted && !this.domOnly) {
      this.domOnly = true;
      this.renderer?.useDom();
    }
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
      this.glide.stop();
      this.nativeScrollNeedsTop = true;
      this.renderer?.setNativeScroll(true, (fromBottom, subRow) => this.handleNativeScroll(fromBottom, subRow));
    } else {
      this.renderer?.setNativeScroll(false);
    }
    this.drawAtOnce();
  }

  /** In this very task where that can be, else in the next frame that can. */
  private drawAtOnce(): void {
    if (this.vt && this.renderer && this.dims && !this.syncOutputMode() && (typeof document === "undefined" || !document.hidden)) {
      this.flushDraw();
    } else {
      this.schedule();
    }
  }

  private makeRowSelection(drawn: ReturnType<Selection["drawnSelection"]>, viewportY: number): RowSelection {
    return rowSelection(drawn, viewportY, () => this.cols);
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
        nextFromBottom = Math.min(history.scrollback, nextFromBottom + unlaid);
      } catch (error) { this.fail(error); return; }
    }
    const prevFromBottom = this.fromBottom;
    const rowChanged = nextFromBottom !== prevFromBottom;
    if (rowChanged) this.redraw.end();
    this.fromBottom = nextFromBottom;
    this.subRow = nextSub;
    let viewportY = 0;
    try {
      if (rowChanged) {
        this.vt.scrollFromBottom(nextFromBottom);
        const history = this.vt.history();
        this.viewTop = nextFromBottom > 0 ? history.viewportTop : null;
        viewportY = history.viewportTop;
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
        if (!rowChanged) viewportY = this.vt.history().viewportTop;
        this.drawSelection(this.makeRowSelection(drawn, viewportY), true);
      }
      shiftNativeSelection(this.selectionLayer, this.drawnSelectionKey, this.subRow);
    }
  }

  get buffer(): { readonly active: GhosttyBuffer } { return activeBuffer(this.vt); }

  open(host: HTMLElement): void {
    if (this.element) return;
    this.host = host;
    const { element, viewport, screen, selectionLayer } = terminalLayers(themeColors(this.options.theme).background);
    this.viewport = viewport;
    this.selectionLayer = selectionLayer;
    host.append(element);
    this.element = element;
    this.screen = screen;
    this.glyphWarmup = new GlyphWarmup(screen, () => ({
      fontFamily: this.options.fontFamily,
      fontSize: this.options.fontSize,
      fontWeight: this.options.fontWeight,
    }));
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
      selection.onLinuxMouseSelection((text) => this.inputLayer?.stage(text)),
    );
    const input = new TerminalInput({
      element, screen,
      cols: () => this.cols,
      rows: () => this.rows,
      cell: () => this.dims?.cell ?? { width: 0, height: 0 },
      pixelCell: () => this.pixelCell(),
      cursor: () => this.cursorInView(),
      // a guess is drawn only on the live screen: not scrolled back, not even by part of a row
      predictionCursor: () => (this.subRow === 0 ? this.cursorInView() : null),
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
      folded: () => screen.closest("[data-folded]") !== null,
      predictionOpen: () => this.predictionOpen(),
      predictiveEcho: () => this.options.predictiveEcho?.() ?? "off",
      requestFrame: () => this.schedule(),
      rowCells: (y) => this.vt?.rowCells(this.screenTop() + y) ?? [],
      lineEditor: () => this.vt?.bracketedPaste() ?? false,
      lineEditorEnds: () => this.lineEditorEnds,
      outputReceived: () => this.outputReceived,
      outputParsed: () => this.outputParsed,
      predictionLifetime: () => this.resets,
      predictionLease: () => this.options.predictionLease?.() ?? null,
      predictionShared: () => this.options.predictionShared?.() ?? false,
      predictionTypists: () => this.options.predictionTypists?.() ?? 0,
      predictionUntyped: () => this.options.predictionUntyped?.() ?? 0,
      lineEditorStarted: () => this.lineEditorStarted,
      macOptionClickForcesSelection: this.options.macOptionClickForcesSelection,
    });
    this.inputLayer = input;
    this.textarea = input.textarea;
    const view = screen.querySelector<HTMLElement>(".composition-view");
    if (view) this.cleanups.push(fitCompositionView(view, () => this.dims?.cell.width ?? 0, () => ({ family: this.options.fontFamily, size: this.options.fontSize, weight: this.options.fontWeight })));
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
      // a scroll comes to rest wherever the finger left it: a tap opens the link drawn under it
      rowOffset: () => this.subRow,
    });
    this.linkifier = linkifier;
    for (const early of this.earlyLinks) early.registered = linkifier.registerLinkProvider(early.provider);
    this.underline = underlineLayer(screen);
    this.cleanups.push(linkifier.onUnderlineChange((range) => this.drawUnderline(range)));

    this.cleanups.push(listenHostScroll(host, screen, {
      // a wheel that pans a grid wider than the screen (terminalWheel.ts) moves only that;
      // when native compositor scroll owns `.ghostty-text`, the browser scrolls `.ghostty-text` directly
      wheelScrolls: (event) => !(this.disposed || this.nativeScrollOn || wheelPansGrid(event) || this.options.scrollback === 0 || this.vt?.alternate() !== false || (this.vt?.mouseMode() ?? "none") !== "none"),
      cellHeight: () => this.dims?.cell.height ?? 0,
      rows: () => this.rows,
      scrollPixels: (pixels) => this.scrollPixels(pixels),
      mousePressed: () => {
        this.wheelMotion?.stop();
        if (this.subRow > 0) this.moveView(this.fromBottom);
      },
      // on herdr's own server nothing scrolls here: a wheel or a swipe scrolls herdr's screen, which comes back as
      // written bytes, and the frames until a moment after it tell nothing new to a screen reader
      viewMoved: () => { if (this.options.scrollback === 0) this.announceUntil = performance.now() + 1000; },
      measure: () => this.measure(),
    }));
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
      }, { alone: this.alone });
    } catch (error) {
      this.fail(error);
      return;
    }
    if (this.disposed) { vt.dispose(); return; }
    this.vt = vt;
    // the instance is lost: by this terminal's own call (a write, a key, a wheel, a read that swallowed the error) it is the
    // culprit; by another terminal's, a neighbour
    vt.onLost((trap) => { if (this.vt === vt) this.fail(vt.trappedHere ? trap : new EngineLostError(trap)); });
    try {
      const page = pageRenderer(), wanted = page.kind;
      this.renderer = createRowsRenderer(this.screen!, vt, () => ({
        fontFamily: this.options.fontFamily, fontSize: this.options.fontSize, fontWeight: this.options.fontWeight,
        fontWeightBold: this.options.fontWeightBold, cursorBlink: this.options.cursorBlink,
        theme: this.options.theme, minimumContrastRatio: this.options.minimumContrastRatio,
      }), this.domOnly ? "dom" : wanted, (kind, fallback) => {
        // the text layer in use, beside data-renderer="ghostty": scripts check a forced run really drew with it
        this.host?.setAttribute("data-renderer-kind", kind);
        // and, for a page that asked for WebGL2, why this pane draws with DOM
        const reason = fallback ?? (kind === "dom" && this.domOnly && wanted === "webgl2" ? "native-scroll" : kind === "dom" ? page.reason : undefined);
        if (reason) this.host?.setAttribute("data-renderer-fallback", reason);
        else this.host?.removeAttribute("data-renderer-fallback");
        this.paintViewport();
        // a new layer holds no row over the first: the next frame that sits between rows fetches it again
        this.edgeFor = null;
        if (this.renderer) this.schedule(true);
      });
      vt.setScrollback(this.options.scrollback);
      this.fitEngine();
      this.syncNativeScrollMode();
    } catch (error) {
      // a refusal because another terminal trapped the instance is that terminal's doing, not this one's
      this.fail(error instanceof WebAssembly.RuntimeError || !vt.trap || vt.trappedHere ? error : new EngineLostError(error));
      return;
    }
    // a step that failed the engine itself (fitting it catches its own) leaves nothing to attach again, and neither does one
    // whose trap a read swallowed before the loss is told
    if (this.failed === null && vt.trap) this.fail(vt.trappedHere ? vt.trap : new EngineLostError(vt.trap));
    if (this.failed !== null) return;
    if (this.restarted) {
      this.restarted = false;
      this.restarts.forgiveLater();
      // a new engine after a failure: the mount attaches the pane again now, so the server's replay reaches this one
      this.host?.dispatchEvent(new CustomEvent<TerminalFailure>(TERMINAL_FAILED_EVENT, { detail: { error: null, restarting: true } }));
      if (this.disposed) return;
    }
    this.pending = false;
    this.queue.drainWrites();
  }

  private reply(data: string): void {
    if (!this.disposed && this.replyGate()) this.inputLayer?.reply(data);
  }

  /** a synchronized update left open past a second is ended, as xterm ends one, so the screen does not stay frozen */
  private held(held: boolean): void {
    this.queue.hold(held);
    if (!held && !this.redraw.holding()) this.schedule(true);
  }

  /** this terminal asked the program for a new size: what it writes next is its redraw, held whole (redrawHold.ts) */
  resizeSent(): void { this.redraw.arm(); }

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
   * tells the mount it gave up (`restarting: false`). A terminal whose own call trapped starts again on an instance of
   * its own; one that only shared the instance (EngineLostError) starts again at once and is not charged for it.
   */
  private fail(error: unknown): void {
    if (this.failed !== null || this.disposed) return;
    this.failed = error;
    console.warn("libghostty stopped drawing this terminal", error);
    this.pending = false;
    this.queue.drainSoon();
    this.restarts.stopForgiving();
    // once the instance recorded its trap, whose call it was decides, whatever error reached this terminal first (a
    // refusal it caught, a raw trap a callback passed on); before that, only a trap of its own call or the loss tells
    const trap = this.vt?.trap ?? null;
    const neighbour = trap !== null ? !this.vt!.trappedHere : error instanceof EngineLostError;
    if (!neighbour && (trap !== null || error instanceof WebAssembly.RuntimeError)) this.alone = true;
    // the mount is told when there is something to do: attach again once the new engine is in (start), or say it gave up
    if (this.restarts.schedule(neighbour, () => this.restart())) return;
    // given up: a blank grid takes no typing, whatever the mount says about input later
    this.broken = true;
    if (this.inputLayer) this.inputLayer.disableStdin = true;
    // and its engine's seat is given back, so a trapped instance is not kept alive behind a pane that draws no more
    try { this.renderer?.dispose(); } catch { /* the layer goes with the engine */ }
    try { this.vt?.dispose(); } catch { /* a trapped engine is gone already */ }
    this.renderer = null;
    this.vt = null;
    // no layer draws now: scripts must not read a kind for it
    this.host?.removeAttribute("data-renderer-kind");
    this.host?.removeAttribute("data-renderer-fallback");
    this.paintViewport();
    this.host?.dispatchEvent(new CustomEvent<TerminalFailure>(TERMINAL_FAILED_EVENT, { detail: { error, restarting: false } }));
  }

  private restart(): void {
    if (this.disposed) return;
    try { this.renderer?.dispose(); } catch { /* the layer goes with the engine */ }
    try { this.vt?.dispose(); } catch { /* a trapped engine is gone already */ }
    this.renderer = null;
    this.vt = null;
    this.nativeScrollOn = false;
    this.host?.removeAttribute("data-native-scroll");
    // the next engine's layer names its kind once it is made
    this.host?.removeAttribute("data-renderer-kind");
    this.host?.removeAttribute("data-renderer-fallback");
    this.paintViewport();
    this.stream.reset();
    this.decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    this.mayHavePartialUtf8 = false;
    this.pictures.reset();
    this.selection?.clearSelection();
    this.fromBottom = 0;
    this.glide.stop();
    this.subRow = 0;
    this.viewTop = null;
    this.failed = null;
    this.pending = true;
    this.restarted = true;
    void this.start();
  }

  get failure(): unknown { return this.failed; }

  /** test builds only (the mount's __HERDR_TEST_HOOKS__): libghostty stopping, as a trap stops it */
  failForTest(): void { this.fail(new Error("a stop the test asked for")); }

  /** output is parsed in a task of its own, after the event that wrote it, as xterm's write buffer parses it (writeQueue.ts) */
  write(data: string | Uint8Array, callback?: () => void): void {
    if (this.disposed) return;
    this.queue.push(data, callback);
    if (!this.pending) this.queue.drainSoon();
  }

  /** Within the callback of a write: before all that waits, and before the browser shows anything. */
  writeNow(data: Uint8Array, callback: () => void): void { if (!this.disposed) this.parseWrite(data, callback); }

  private parseWrite(data: string | Uint8Array, callback: (() => void) | undefined): void {
    if (this.failed !== null) { callback?.(); return; }
    if (typeof data === "string") this.glyphWarmup?.noteText(data);
    else this.glyphWarmup?.note(data);
    this.frames.pace.wrote(textUnits(data));
    // a picture conversion past its deadline is skipped (itermPictureWriter.ts), so a frame is told parsed only once it is
    const done = (): void => {
      try {
        if (this.failed === null) this.afterWrite();
      } catch (error) {
        this.fail(error);
      } finally {
        callback?.();
      }
    };
    if (typeof data !== "string" && !this.escPending && !this.mayHavePartialUtf8 && this.stream.idle() && this.pictures.idle()) {
      let written = false;
      try { written = this.vt?.tryWriteAscii(data, this.parser) ?? false; } catch (error) { this.fail(error); }
      if (written || this.failed !== null) return done();
    }
    this.pictures.write(data, (part, picture) => this.parse(part, picture), done);
  }

  /**
   * A view scrolled back stays on its rows while new ones push the history up: libghostty keeps its viewport on the
   * rows it shows, so the offset is read back from it, and a selection follows the rows history let go of.
   */
  private afterWrite(): void {
    this.historyRevision++;
    this.frames.afterOutput = true;
    try { this.followWrite(); } finally { this.frames.afterOutput = false; }
  }

  private followWrite(): void {
    const vt = this.vt;
    if (vt && this.fromBottom > 0) {
      const top = this.viewTop;
      const history = vt.history();
      const max = vt.alternate() ? 0 : Math.min(history.scrollback, vt.scrollback);
      this.fromBottom = Math.max(0, Math.min(max, history.scrollback - history.viewportTop));
      // history let go of the rows over the view: there is no row left to show a strip of
      if (this.fromBottom >= max) { this.glide.stop(); this.subRow = 0; }
      vt.scrollFromBottom(this.fromBottom);
      this.selection?.refresh(top !== null ? Math.max(0, top - vt.history().viewportTop) : 0);
    } else this.selection?.refresh();
    if (this.subRow > 0 && !this.pixelsScroll()) { this.glide.stop(); this.subRow = 0; }
    this.viewTop = vt && this.fromBottom > 0 ? vt.history().viewportTop : null;
    this.pictureSwitch.clearBetweenSequences();
    this.written = true;
    this.syncNativeScrollMode();
    // the program's mouse and cursor modes may have changed: the input layer follows them now, as xterm's does
    this.inputLayer?.cursorMoved();
    this.onWriteParsedEmitter.fire();
    if (!this.syncOutputMode() && !this.redraw.holding()) this.schedule();
  }

  private syncOutputMode(): boolean {
    if (!this.vt) return false;
    try { return this.vt.syncOutput(); } catch { return false; }
  }

  private parse(part: string | Uint8Array, picture: boolean): void {
    if (!this.vt || this.failed !== null) return;
    try {
      let text: string;
      if (typeof part === "string") text = part;
      else {
        text = this.decoder.decode(part, { stream: true });
        if (part.length > 0) this.mayHavePartialUtf8 = part[part.length - 1]! >= 0x80;
      }
      if ((this.escPending && text.startsWith("c")) || text.includes("\x1bc")) this.resets++;
      if (text.length > 0) this.escPending = text.endsWith("\x1b");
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

  /** `keepsTyping`: it goes on showing the same pane, and a word that is being composed for it stays */
  reset(keepsTyping = false): void {
    this.historyRevision++;
    this.resets++;
    this.escPending = false;
    this.stream.reset();
    this.decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    this.mayHavePartialUtf8 = false;
    this.pictures.reset();
    this.selection?.clearSelection();
    if (!keepsTyping) this.inputLayer?.reset();
    this.fromBottom = 0;
    this.glide.stop();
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
    this.historyRevision++;
    this.inputLayer?.dropPredictions();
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
    // Center only the fraction of a row left over after fitting. A growing pane can be
    // much taller than the grid it still shows while a split closes.
    this.element?.style.setProperty("--ghostty-grid-limit", `${dims.grid.height + dims.cell.height}px`);
    this.fitEngine();
  }

  private fitEngine(): void {
    const { vt, renderer, dims } = this;
    if (!vt || !renderer || !dims) return;
    try {
      const cell = this.pixelCell();
      vt.resize(this.cols, this.rows, cell.width, cell.height);
      renderer.fit(this.cols, this.rows, dims.cell.width, dims.cell.height, cell);
      this.keepView();
    } catch (error) {
      this.fail(error);
    }
    this.inputLayer?.cursorMoved();
    this.schedule();
  }

  /** Lines broken at another width are other rows, and rows go above the screen or come back from there: libghostty keeps its view on the one that was first. */
  private keepView(): void {
    const { vt } = this;
    if (!vt || this.fromBottom === 0 || vt.alternate()) return this.clampView();
    const { scrollback, viewportTop } = vt.history();
    this.moveView(Math.max(0, Math.min(scrollback, vt.scrollback, scrollback - viewportTop)));
    this.viewTop = this.fromBottom > 0 ? viewportTop : null;
  }

  /**
   * Takes another size, for which the runtime has painted its screen. false: it shows the same already. Else there is room for that
   * paint now, under all that it does not show. Nothing is drawn from here until `paintDone`.
   */
  makeRoom(painted: Painted | null, cols: number, rows: number): boolean {
    this.unpainted = true;
    this.resize(cols, rows);
    const { vt } = this;
    if (!vt || this.failed !== null) return true;
    try {
      if (painted && shows(vt, painted)) return false;
      if (painted) {
        const cell = this.pixelCell();
        clearTail(vt, painted, (rows) => vt.resize(cols, rows, cell.width, cell.height));
        this.historyRevision++;
        this.keepView();
      }
    } catch (error) { this.fail(error); }
    return true;
  }
  /** What somebody reads who has scrolled up, to find it again in other lines (`readOn`). */
  reads(): Place | null {
    if (!this.vt || this.failed !== null) return null;
    try { return placeIn(ghosttyRows(this.vt)); } catch (error) { this.fail(error); return null; }
  }
  readOn(place: Place): void {
    if (!this.vt || this.failed !== null) return;
    try {
      const screen = ghosttyRows(this.vt), row = rowOfPlace(screen, place);
      if (row !== null) this.scrollLines(row - screen.baseY);
    } catch (error) { this.fail(error); }
  }

  paintDone(): void {
    this.unpainted = false;
    this.drawAtOnce();
  }

  /** the cell in the device pixels the engine is given: what its size reports tell the program */
  pixelCell(): { width: number; height: number } {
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

  /**
   * the viewport paints the terminal's background, but stays see-through over a pane drawn on the WebGL2 backdrop
   * (webgl/host.ts), which lies under it: the backdrop's text would be hidden
   */
  private paintViewport(): void {
    if (!this.viewport) return;
    this.viewport.style.background = this.host?.getAttribute("data-renderer-kind") === "webgl2" ? "transparent" : themeColors(this.options.theme).background;
  }

  private optionChanged(key: keyof GhosttyTerminalOptions): void {
    switch (key) {
      case "fontFamily": case "fontSize": case "lineHeight": case "letterSpacing":
        this.renderer?.restyle();
        this.measure(true);
        break;
      case "theme":
        this.paintViewport();
        this.drawnSelectionKey = null;
        this.renderer?.restyle();
        this.schedule();
        break;
      case "fontWeight": case "fontWeightBold": case "minimumContrastRatio": case "cursorBlink":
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
      case "cursorStyle": case "macOptionClickForcesSelection": case "secretUp":
      case "predictiveEcho": case "predictiveEchoUnderline": case "predictionAllowed": case "predictionLease": case "predictionShared": case "predictionTypists": case "predictionUntyped": case "onPredictionStatus":
      case "syncHoldSrtt": case "wordSeparator": break;
    }
  }

  private engineModes() {
    if (!this.vt) return null;
    try { return this.vt.modes(); } catch { return null; }
  }

  private inputModes() { return inputModes(this.engineModes()); }

  /** the screen's first row among the kept ones */
  private screenTop(): number {
    return this.vt?.history().scrollback ?? 0;
  }

  /** typing may be drawn ahead of its echo: the normal screen, the cursor shown, no synchronized update, the mount's yes */
  private predictionOpen(): boolean {
    const vt = this.vt;
    return vt !== null && !vt.alternate() && vt.cursorShown() && !this.syncOutputMode() && (this.options.predictionAllowed?.() ?? true);
  }

  /** a key that left for the pane (terminalTyping.ts); `predictable`: plain typing that may be drawn ahead of its echo */
  predictTyped(data: string, predictable: boolean): void { this.inputLayer?.predictTyped(data, predictable); }

  /** a guess waits to be judged (terminalInput/predict.ts): an input frame outside typing needs a frame to erase it */
  predictionPending(): boolean { return this.inputLayer?.predictionPending() ?? false; }

  /** a new attach: typing drawn ahead of its echo goes, and the next key waits for its echo */
  dropPredictions(): void {
    this.inputLayer?.dropPredictions();
    this.schedule();
  }

  /** the typing lease went: as dropPredictions, and `then` (an ack, the lease given back) once a frame without a guess is drawn */
  losePredictions(then?: () => void): void {
    if (this.inputLayer === undefined) { then?.(); return; }
    this.inputLayer.losePredictions(then);
    this.schedule();
  }

  /**
   * An output frame of the pane arrived (`seq`, counted by the mount as frames arrive): one that is not the pane's live
   * output (a replay, another stream) ends the guesses at once, and none is drawn until frames up to it are parsed.
   */
  noteOutputReceived(seq: number, live: boolean): void {
    this.outputReceived = Math.max(this.outputReceived, seq);
    if (live) return;
    this.notLive.add(seq);
    this.dropPredictions();
  }

  /** the frame received as `seq` is parsed, image conversions included */
  noteOutputParsed(seq: number): void {
    const live = !this.notLive.delete(seq);
    if (this.lineEditorStarts !== this.startsAtParse && live) this.lineEditorStarted = seq;
    this.startsAtParse = this.lineEditorStarts;
    if (seq <= this.outputParsed) return;
    this.outputParsed = seq;
    // only a guess waiting to be judged needs this frame: output's own frame is paced through a flood (frames.ts)
    if (this.inputLayer?.predictionPending()) this.schedule();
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
    this.glide.stop();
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
    this.redraw.end();
    const max = Math.min(this.vt.history().scrollback, this.vt.scrollback);
    this.moveView(Math.max(0, Math.min(max, this.fromBottom - amount)));
  }

  /**
   * Scrolls the history by pixels, toward the bottom when positive: the rows move with it between whole rows (glide.ts).
   * `atOnce`: under a finger, after which nothing glides. It may rest between two rows, as where the browser scrolls.
   */
  scrollPixels(pixels: number, atOnce = false): void {
    if (!this.vt || this.vt.alternate() || !(pixels !== 0) || !Number.isFinite(pixels)) return;
    const cellH = this.dims?.cell.height ?? 0;
    if (!(cellH > 0)) return;
    this.redraw.end();
    if (atOnce) this.glide.stop();
    this.glide.scroll(pixels, cellH, atOnce);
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

  scrollToBottom(): void {
    if (this.fromBottom > 0 || this.subRow > 0) this.redraw.end();
    this.moveView(0);
  }

  refresh(_start = 0, _end = this.rows - 1): void { this.schedule(); }

  /** a frame: for new output (`output`) it may wait out a flood's pause (frames.ts) */
  private schedule(output?: boolean): void { this.frames.schedule(output); }

  private flushDraw(): void {
    if (this.disposed || this.failed !== null || !this.vt || !this.renderer || !this.dims) return;
    if (typeof document !== "undefined" && document.hidden) {
      this.schedule(false);
      return;
    }
    this.frames.drawingNow();
    this.draw();
  }

  /**
   * the user typed, here or in a field that sends to this terminal: what the program answers is drawn at once. A mouse
   * report (`typed` false) is paced the same, but leaves a redraw's hold open: a click is how a viewer takes the pane back.
   */
  noteTyping(typed = true): void {
    if (typed) {
      this.wheelMotion?.stop();
      this.redraw.end();
    }
    this.frames.typed();
  }

  private get wheelMotion() { return this.renderer?.wheelMotion; }

  noteAppWheel(delta: number): void {
    if (!this.options.disableStdin) this.wheelMotion?.wheel(delta);
  }

  private draw(): void {
    const { vt, renderer } = this;
    if (!vt || !renderer || this.disposed || this.failed !== null) return;
    // a redraw's hold keeps the last frame whatever asks for one (the selection asks on every write): its end draws
    if (this.redraw.open || this.unpainted) return;
    const began = performance.now();
    // a flood's frame is told what it cost once the browser laid it out, in the task after this frame
    const { pace } = this.frames;
    if (pace.drawing(began)) setTimeout(() => { if (!this.disposed) pace.drawn(performance.now() - began); });
    try {
      // judged against the screen this frame shows, so a wrong guess goes in the same frame that shows the echo
      renderer.setPatch(this.inputLayer?.predictFrame() ?? NO_PREDICTION, this.options.predictiveEchoUnderline?.() ?? true);
      const status = this.inputLayer?.predictionStatus();
      if (status !== undefined) this.options.onPredictionStatus?.(status);
      const hadOutput = this.written;
      const drawn = this.selection?.drawnSelection() ?? null;
      if (drawn !== null) this.wheelMotion?.stop();
      if (this.nativeScrollOn && !vt.alternate()) {
        vt.scrollFromBottom(this.fromBottom);
        const history = vt.history();
        this.nativeLaidOut = history.scrollback;
        // native scrolling is on only while the terminal keeps history (vt.scrollback), which shows every row kept
        const baseY = history.scrollback;
        const viewportY = drawn ? history.viewportTop : 0;
        const selected = this.makeRowSelection(drawn, viewportY);
        const announce = hadOutput && performance.now() >= this.announceUntil;
        const syncScrollTop = this.nativeScrollNeedsTop;
        this.nativeScrollNeedsTop = false;
        this.written = false;
        const changed = renderer.drawNative(selected, this.fromBottom === 0, announce, {
          baseY,
          fromBottom: this.fromBottom,
          subRow: this.subRow,
          hadOutput,
          syncScrollTop,
        });
        renderer.shift(this.subRow);
        this.inputLayer?.predictionPainted();
        this.drawSelection(selected, drawn !== null);
        shiftNativeSelection(this.selectionLayer, this.drawnSelectionKey, this.subRow);
        if (changed) {
          this.linkifier?.refresh();
          if (hadOutput || this.fromBottom === 0) this.inputLayer?.drawn(hadOutput);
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
      this.inputLayer?.predictionPainted();
      if (this.selectionLayer) this.selectionLayer.style.transform = this.subRow > 0 ? `translateY(${this.subRow}px)` : "";
      this.drawSelection(selected, drawn !== null);
      if (changed) {
        // a row a link was read from may have been written over: the link under the pointer is read again, once a frame
        this.linkifier?.refresh();
        this.inputLayer?.drawn(hadOutput);
        this.host?.dispatchEvent(new Event(GHOSTTY_DREW_EVENT));
      }
      this.onRenderEmitter.fire({ start: 0, end: this.rows - 1 });
    } catch (error) {
      this.fail(error);
    }
  }

  /** the selection's rectangles, one a row, in the selection's colour under the rows, as xterm's selection layer draws them */
  private drawSelection(selected: RowSelection, hasSelection: boolean): void {
    const layer = this.selectionLayer;
    const cell = this.dims?.cell;
    if (!layer || !cell) return;
    this.drawnSelectionKey = paintSelection(layer, cell, this.rows, this.subRow, this.options.theme, selected, hasSelection, this.drawnSelectionKey);
  }

  private drawUnderline(range: LinkUnderline | null): void {
    const element = this.underline;
    const cell = this.dims?.cell;
    if (element && cell) paintUnderline(element, cell, this.cols, range);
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
  attachCustomWheelEventHandler(handler: TerminalWheelHandler): void { this.inputLayer?.attachCustomWheelEventHandler(handler); }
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
    this.frames.dispose();
    this.glide.stop();
    this.redraw.dispose();
    this.restarts.dispose();
    this.queue.dispose();
    this.glyphWarmup?.stop();
    this.glyphWarmup = null;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    holdScreenRows(this, null);
    ownView(this, null);
    this.selection?.dispose();
    this.linkifier?.dispose();
    this.inputLayer?.dispose();
    this.renderer?.dispose();
    this.renderer = null;
    this.pictures.reset();
    try { this.vt?.dispose(); } catch { /* a trapped module is gone already */ }
    this.vt = null;
    if (this.host) {
      delete this.host.dataset["renderer"];
      this.host.removeAttribute("data-renderer-kind");
      this.host.removeAttribute("data-renderer-fallback");
      this.host.removeAttribute("data-native-scroll");
    }
    this.element?.remove();
    for (const emitter of [this.onDataEmitter, this.onBinaryEmitter, this.onKeyEmitter, this.onResizeEmitter, this.onRenderEmitter, this.onScrollEmitter, this.onWriteParsedEmitter, this.onSelectionChangeEmitter, this.onUserInputEmitter]) emitter.clear();
  }
}
