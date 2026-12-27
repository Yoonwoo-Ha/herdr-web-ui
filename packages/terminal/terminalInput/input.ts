// Copyright (c) The xterm.js authors. MIT License.
// Adapted for Ovis.

import { copyMarked, handlePasteEvent, moveTextAreaUnderMouseCursor, paste } from "./clipboard.ts";
import { trimCopiedText } from "../trimCopiedText.ts";
import { CompositionHelper, type HeldCells } from "./composition.ts";
import { C0 } from "./controls.ts";
import { evaluateKeyboardEvent, KeyboardResultType } from "./keyboard.ts";
import { TerminalMouse } from "./mouse.ts";
import { detectInputPlatform, type InputPlatform } from "./platform.ts";
import { EchoPredictor, type PredictionPatch, type PredictiveEcho, type PredictLease, type PredictStatus } from "./predict.ts";
import { pageTimers } from "../secretScreen.ts";

export interface TerminalInputModes {
  readonly applicationCursorKeys: boolean;
  // xterm tracks this mode, but does not use it to encode browser keypad events.
  readonly applicationKeypad: boolean;
  readonly bracketedPaste: boolean;
  readonly sendFocus: boolean;
  readonly mouseProtocol: "none" | "x10" | "vt200" | "drag" | "any";
  readonly mouseEncoding: "default" | "sgr" | "sgrPixels";
  readonly alternateScreen: boolean;
}

export interface TextAreaViewportBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface TerminalInputHost {
  readonly element: HTMLElement;
  readonly screen: HTMLElement;
  cols(): number;
  rows(): number;
  cell(): { readonly width: number; readonly height: number };
  // The cell in the pixels its size reports give the program, where they are not CSS pixels (device pixels).
  pixelCell?(): { readonly width: number; readonly height: number };
  cursor(): { readonly x: number; readonly y: number } | null;
  /** the cursor for typing drawn ahead of its echo: null while the view is scrolled back, even by part of a row */
  predictionCursor?(): { readonly x: number; readonly y: number } | null;
  cellWidth(x: number, y: number): number;
  // The text the drawn screen shows in a cell ("" for a blank one).
  cellText?(x: number, y: number): string;
  modes(): TerminalInputModes;
  font(): { readonly family: string; readonly size: number };
  // The alternate screen always has no scrollback. A normal screen can opt out too.
  hasScrollback?(): boolean;
  screenReaderMode?(): boolean;
  // Whether the rows are drawn folded to the width of their box instead (terminalFold.ts).
  folded?(): boolean;
  // Whether a masked prompt (a password's) is up now: nothing typed there is drawn after it is sent.
  secretUp?(): boolean;
  // Whether the screen lets typing be drawn ahead of its echo (predict.ts): the normal screen, the cursor shown, no
  // synchronized update. The setting that turns it on, and a frame for the predictor's own changes.
  predictionOpen?(): boolean;
  predictiveEcho?(): PredictiveEcho;
  requestFrame?(): void;
  // A row of the live screen, every column; bracketed paste (a shell's line editor reading) and how often it went off.
  rowCells?(y: number): readonly { readonly text: string; readonly width: number }[];
  lineEditor?(): boolean;
  lineEditorEnds?(): number;
  // Output frames of the pane: the last one's receive number, and the highest one parsed; a count that moves when the
  // screen is a new one; the last live frame that turned bracketed paste on. The pane's typing lease where the PC grants
  // it; where it does not, another device viewing the pane and a count that moves when another client sized it. A count
  // that moves when this page sent input that was not its typing, read with or without a lease.
  outputReceived?(): number;
  outputParsed?(): number;
  predictionLifetime?(): number;
  predictionLease?(): PredictLease | null;
  predictionShared?(): boolean;
  predictionTypists?(): number;
  predictionUntyped?(): number;
  lineEditorStarted?(): number;
  hasSelection?(): boolean;
  selectionText?(): string;
  selectAll?(): void;
  selectWordAt?(event: MouseEvent): void;
  scrollLines?(lines: number): void;
  // The host scrolls to bottom if it follows user input and is scrolled back.
  scrollOnUserInput?(): void;
  readonly macOptionIsMeta?: boolean;
  readonly macOptionClickForcesSelection?: boolean;
  readonly rightClickSelectsWord?: boolean;
  readonly ignoreBracketedPasteMode?: boolean;
  readonly cancelEvents?: boolean;
  readonly scrollSensitivity?: number;
  readonly fastScrollSensitivity?: number;
}

/**
 * `guesses` with the committed text that waits for its echo drawn over them: held cells take their columns (a wide one
 * both of its own) and the cursor, and every guess outside them stays.
 */
export function withHeld(guesses: PredictionPatch, held: HeldCells | undefined): PredictionPatch {
  if (!held || held.rows.size === 0) return guesses;
  const rows = new Map(guesses.rows);
  for (const [y, cells] of held.rows) {
    const taken = new Set(cells.flatMap((cell) => cell.wide ? [cell.x, cell.x + 1] : [cell.x]));
    const kept = (guesses.rows.get(y) ?? []).filter((cell) => !taken.has(cell.x) && !(cell.wide && taken.has(cell.x + 1)));
    rows.set(y, [...kept, ...cells].sort((a, b) => a.x - b.x));
  }
  return { rows, cursor: held.cursor };
}

export type TerminalWheelHandler = (event: WheelEvent) => false | { readonly speed: number; readonly maxReports: number; readonly onReport?: ((delta: number) => void) | undefined } | undefined;

export interface InputSubscription { dispose(): void }
export interface TerminalKeyEvent { readonly key: string; readonly domEvent: KeyboardEvent }

class InputEventEmitter<T> {
  private readonly listeners = new Set<(value: T) => void>();

  public subscribe(listener: (value: T) => void): InputSubscription {
    const entry = (value: T) => listener(value);
    this.listeners.add(entry);
    return { dispose: () => { this.listeners.delete(entry); } };
  }

  public fire(value: T): void {
    for (const listener of [...this.listeners]) if (this.listeners.has(listener)) listener(value);
  }

  public clear(): void { this.listeners.clear(); }
}

export class TerminalInput {
  public readonly textarea: HTMLTextAreaElement;
  private readonly container: HTMLDivElement;
  private readonly platform: InputPlatform;
  private readonly listeners = new AbortController();
  private readonly _composition: CompositionHelper;
  /** what the frame drawn last holds, for rows that are drawn apart from the renderer's (terminalFold.ts) */
  public heldCells: HeldCells | undefined;
  private readonly predictor: EchoPredictor;
  private readonly mouse: TerminalMouse;
  private readonly dataEvent = new InputEventEmitter<string>();
  private readonly binaryEvent = new InputEventEmitter<string>();
  private readonly keyEvent = new InputEventEmitter<TerminalKeyEvent>();
  /** true for a mouse report: the person's own input, but no typing */
  private readonly userInputEvent = new InputEventEmitter<boolean>();
  private readonly focusEvent = new InputEventEmitter<void>();
  private readonly blurEvent = new InputEventEmitter<void>();
  private _customKeyEventHandler: ((event: KeyboardEvent) => boolean) | undefined;
  private customWheelHandler: TerminalWheelHandler | undefined;
  private _keyDownHandled = false;
  private _keyDownSeen = false;
  private _keyPressHandled = false;
  private _unprocessedDeadKey = false;
  private _keyAwaitsKeyPress = false;
  private _textKey: { readonly text: string; readonly key: string; readonly event: KeyboardEvent } | undefined;
  /** The character keypress sent since this key went down: its insertion is already in the PTY. */
  private _keyPressText: string | undefined;

  constructor(private readonly host: TerminalInputHost) {
    const doc = host.screen.ownerDocument;
    this.platform = detectInputPlatform(doc.defaultView?.navigator);
    this.container = doc.createElement("div");
    Object.assign(this.container.style, { position: "absolute", left: "0", top: "0", zIndex: "5" });

    const textarea = this.textarea = doc.createElement("textarea");
    // xterm's class name, which the page's styles and the browser scripts look the field up by
    textarea.className = "xterm-helper-textarea";
    textarea.setAttribute("aria-label", "Terminal input");
    if (!this.platform.isChromeOS) textarea.setAttribute("aria-multiline", "false");
    textarea.setAttribute("autocorrect", "off");
    textarea.setAttribute("autocapitalize", "off");
    textarea.setAttribute("spellcheck", "false");
    textarea.tabIndex = 0;
    textarea.readOnly = false;
    Object.assign(textarea.style, {
      padding: "0", border: "0", margin: "0", position: "absolute", opacity: "0", left: "-9999em",
      top: "0", width: "0", height: "0", zIndex: "-5", whiteSpace: "nowrap", overflow: "hidden", resize: "none",
    });

    const view = doc.createElement("div");
    view.className = "composition-view";
    // its colours are the rows' (terminal.css): an inline white on black outranked them, and each syllable changed look as it committed
    Object.assign(view.style, { display: "none", position: "absolute", whiteSpace: "nowrap", zIndex: "1", justifyContent: "flex-end" });
    this._composition = new CompositionHelper(textarea, view, host, this.platform,
      (text, committed) => this.triggerData(text, true, committed), () => this.disableStdin);
    this.predictor = new EchoPredictor({
      cursor: () => (host.predictionCursor ? host.predictionCursor() : host.cursor()),
      row: (y) => host.rowCells?.(y) ?? [],
      lineEditor: () => host.lineEditor?.() ?? false,
      lineEditorEnds: () => host.lineEditorEnds?.() ?? 0,
      received: () => host.outputReceived?.() ?? 0,
      parsed: () => host.outputParsed?.() ?? 0,
      lifetime: () => host.predictionLifetime?.() ?? 0,
      shared: () => host.predictionShared?.() ?? false,
      lineEditorStarted: () => host.lineEditorStarted?.() ?? 0,
      focused: () => doc.activeElement === textarea,
      typists: () => host.predictionTypists?.() ?? 0,
      untyped: () => host.predictionUntyped?.() ?? 0,
      lease: () => host.predictionLease?.() ?? null,
      open: () => (host.predictionOpen?.() ?? false) && !(host.secretUp?.() ?? false) && !this._composition.isComposing,
      mode: () => host.predictiveEcho?.() ?? "off",
      requestFrame: () => host.requestFrame?.(),
    }, pageTimers);
    this.container.append(textarea, view);
    host.screen.append(this.container);
    this.bindEvents();
    this.mouse = new TerminalMouse(host, this.platform, () => this.focus(), (ev, force) => this.cancel(ev, force),
      (text) => this.triggerData(text, true, false, true), (text) => this.triggerBinary(text),
      (ev) => this.customWheelHandler?.(ev), this.listeners.signal);
    this.cursorMoved();
  }

  public get disableStdin(): boolean { return this.textarea.readOnly; }
  public set disableStdin(value: boolean) { this.textarea.readOnly = value; }
  public get isComposing(): boolean { return this._composition.isComposing; }

  public onData(cb: (data: string) => void): InputSubscription { return this.dataEvent.subscribe(cb); }
  public onBinary(cb: (data: string) => void): InputSubscription { return this.binaryEvent.subscribe(cb); }
  public onKey(cb: (event: TerminalKeyEvent) => void): InputSubscription { return this.keyEvent.subscribe(cb); }
  public onUserInput(cb: (mouse: boolean) => void): InputSubscription { return this.userInputEvent.subscribe(cb); }
  public onFocus(cb: () => void): InputSubscription { return this.focusEvent.subscribe(cb); }
  public onBlur(cb: () => void): InputSubscription { return this.blurEvent.subscribe(cb); }

  public focus(): void { this.textarea.focus({ preventScroll: true }); }
  public blur(): void { this.textarea.blur(); }

  public attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
    this._customKeyEventHandler = handler;
  }

  public attachCustomWheelEventHandler(handler: TerminalWheelHandler): void {
    this.customWheelHandler = handler;
  }

  public finishComposition(): void { this._composition.finishReplacement(); }
  public commitComposition(): void { this._composition.commitNow(); }
  public flushCommits(): void { this._composition.flushCommits(); }
  public unsentComposition(): string { return this._composition.unsentComposition(); }
  public markCompositionSent(): void { this._composition.markCompositionSent(); }

  public setTextAreaViewportBounds(bounds: TextAreaViewportBounds | undefined): void {
    this._composition.setInputViewport(bounds);
  }

  // The host calls this after a cursor move or render, including DEC mode changes.
  public cursorMoved(): void {
    if (this.listeners.signal.aborted) return;
    this.mouse.syncMode();
    // a view scrolled back (a native scroll included, which draws no frame for it) lets go of held text at once
    this._composition.dropEchoOffCursor();
    if (this._composition.isComposing) this._composition.updateCompositionElements();
    else if (this.host.cursor()) {
      this.textarea.style.zIndex = "-5";
      this._composition.updateTextareaPosition();
    }
  }

  // The host calls this once a frame is drawn (`output`: it drew output): a commit whose echo it shows is no longer held.
  public drawn(output: boolean): void {
    if (this.listeners.signal.aborted) return;
    this._composition.echoDrawn(output);
    this.cursorMoved();
  }

  /** a key that left for the pane (terminalTyping.ts sendTyped); `predictable`: plain typing, drawn ahead of its echo */
  public predictTyped(data: string, predictable: boolean): void { this.predictor.typed(data, predictable); }
  /**
   * the frame being drawn: what typing it draws ahead of the echo, judged against the screen it shows, and the committed
   * text still waiting for its echo with the preedit after it (CompositionHelper.heldCells). Held cells take their
   * columns and the cursor; a guess keeps every other column.
   */
  public predictFrame(): PredictionPatch {
    const guesses = this.predictor.frame();
    // drawn on the live screen only, as guesses are: not over a view scrolled back by part of a row
    const live = this.host.predictionCursor ? this.host.predictionCursor() : this.host.cursor();
    this.heldCells = this._composition.heldCells(live !== null);
    return withHeld(guesses, this.heldCells);
  }
  /** a new attach or size: typing drawn ahead of its echo goes, and the next key waits for its echo */
  public dropPredictions(): void { this.predictor.drop(); }
  /** the typing lease went: as dropPredictions, then `then` once a frame without a guess is painted */
  public losePredictions(then?: () => void): void { this.predictor.lose(then); }
  /** the frame predictFrame() judged is painted */
  public predictionPainted(): void { this.predictor.painted(); }
  /** why typing is drawn ahead of its echo or not, as the last frame found */
  public predictionStatus(): PredictStatus { return this.predictor.status(); }
  /** a guess waits to be judged: output parsed may change what it draws */
  public predictionPending(): boolean { return this.predictor.pending(); }

  public input(data: string, wasUserInput = true): void {
    this._composition.clearTextarea();
    this.triggerData(data, wasUserInput);
  }

  /**
   * The terminal's own answer to the program (a cursor or device report): data only, as xterm's parser sends its
   * replies. It leaves the textarea and a composition in it alone, which input() would commit and clear.
   */
  public reply(data: string): void {
    this.triggerData(data, false);
  }

  /** the terminal was reset (another pane): a composition or key still pending is dropped, never sent to the new one */
  public reset(): void {
    this._composition.reset();
    this.predictor.reset();
    this._textKey = undefined;
    this._keyAwaitsKeyPress = false;
    this._keyDownSeen = false;
    this._unprocessedDeadKey = false;
  }

  public paste(text: string): void {
    this.finishText();
    this.pasteText(text);
  }

  /** What stands in the field and has not gone out goes now: the field is emptied after this. */
  private finishText(): void {
    this._composition.finishReplacement();
    this._composition.flushCommits();
  }

  /** Text the person marked goes into the field, for the browser's menu and, on Linux, for the middle button. It was never typed. */
  public stage(text: string): void {
    this._composition.commitNow();
    this.textarea.value = text;
    this.textarea.focus();
    this.textarea.select();
    this._composition.stageSelection();
  }

  public cancel(event: MouseEvent | KeyboardEvent | InputEvent, force?: boolean): false | undefined {
    if (!this.host.cancelEvents && !force) return;
    event.preventDefault();
    event.stopPropagation();
    return false;
  }

  public dispose(): void {
    if (this.listeners.signal.aborted) return;
    this.listeners.abort();
    this.predictor.dispose();
    this.mouse.dispose();
    this._composition.reset();
    this._textKey = undefined;
    this.container.remove();
    this.host.element.classList.remove("focus");
    for (const emitter of [this.dataEvent, this.binaryEvent, this.keyEvent, this.userInputEvent, this.focusEvent, this.blurEvent]) emitter.clear();
  }

  private triggerData(data: string, wasUserInput = false, committed = false, mouse = false): void {
    if (this.disableStdin || this.listeners.signal.aborted || (wasUserInput && this.textarea.disabled)) return;
    if (wasUserInput) {
      if (!mouse) this.host.scrollOnUserInput?.();
      this._composition.noteSent(data, committed);
      this.userInputEvent.fire(mouse);
    }
    this.dataEvent.fire(data);
  }

  // only mouse reports come this way: the person's own input, as an SGR report through triggerData is
  private triggerBinary(data: string): void {
    if (this.disableStdin || this.listeners.signal.aborted || this.textarea.disabled) return;
    this.userInputEvent.fire(true);
    this.binaryEvent.fire(data);
  }

  private bindEvents(): void {
    const { element, screen } = this.host;
    const { textarea } = this;
    const signal = this.listeners.signal;
    const capture = { capture: true, signal };
    textarea.addEventListener("focus", () => {
      if (this.host.modes().sendFocus) this.triggerData(C0.ESC + "[I");
      element.classList.add("focus");
      this.focusEvent.fire();
    }, { signal });
    textarea.addEventListener("blur", () => {
      this._sendTextKey();
      this._keyAwaitsKeyPress = false;
      this.finishText();
      textarea.value = "";
      if (this.host.modes().sendFocus) this.triggerData(C0.ESC + "[O");
      element.classList.remove("focus");
      this.blurEvent.fire();
    }, { signal });
    textarea.addEventListener("keyup", (ev) => this._keyUp(ev), capture);
    textarea.addEventListener("keydown", (ev) => this._keyDown(ev), capture);
    textarea.addEventListener("keypress", (ev) => this._keyPress(ev), capture);
    textarea.addEventListener("compositionstart", () => {
      if (!this.disableStdin) this.host.scrollOnUserInput?.();
      this.predictor.drop();
      this._composition.compositionstart(true);
    }, { signal });
    textarea.addEventListener("compositionupdate", (ev) => this._composition.compositionupdate(ev), { signal });
    textarea.addEventListener("compositionend", () => this._composition.compositionend(), { signal });
    textarea.addEventListener("beforeinput", (ev: InputEvent) => {
      // The matching insertion belongs to a whole-string key, not a preedit.
      if (ev.inputType === "insertText" && ev.data === this._textKey?.text) return;
      this._composition.beforeinput(ev, this._keyDownSeen);
    }, capture);
    textarea.addEventListener("input", (ev: InputEvent) => this._inputEvent(ev), capture);
    textarea.addEventListener("selectionchange", () => this._composition.selectionchange(), { signal });

    element.addEventListener("copy", (ev) => {
      if (!this.host.hasSelection?.() || !this.host.selectionText) return;
      copyMarked(ev, trimCopiedText(this.host.selectionText()));
    }, { signal });
    const onPaste = (ev: ClipboardEvent) => {
      this.finishText();
      handlePasteEvent(ev, this.pasteText);
    };
    textarea.addEventListener("paste", onPaste, { signal });
    element.addEventListener("paste", onPaste, { signal });

    const rightClick = (ev: MouseEvent) => {
      if (this.host.rightClickSelectsWord ?? this.platform.isMac) this.host.selectWordAt?.(ev);
      this.stage(trimCopiedText(this.host.selectionText?.() ?? ""));
      // last: an open syllable that was just sent scrolls to the newest line, and the field goes with the cursor
      moveTextAreaUnderMouseCursor(ev, textarea, screen);
    };
    if (this.platform.isFirefox) {
      element.addEventListener("mousedown", (ev) => { if (ev.button === 2) rightClick(ev); }, { signal });
    } else {
      element.addEventListener("contextmenu", rightClick, { signal });
    }
    if (this.platform.isLinux) {
      element.addEventListener("auxclick", (ev) => { if (ev.button === 1) moveTextAreaUnderMouseCursor(ev, textarea, screen); }, { signal });
    }
  }

  private pasteText = (text: string): void => {
    paste(text, this.textarea, this.host.modes().bracketedPaste && !this.host.ignoreBracketedPasteMode,
      (data) => this.triggerData(data, true));
  };

  private _keyDown(event: KeyboardEvent): boolean | undefined {
    this._sendTextKey();
    this._keyDownHandled = false;
    // the keypress of the key before (its keyup may come after this keydown) handled nothing of this one
    this._keyPressHandled = false;
    this._keyDownSeen = true;
    this._keyAwaitsKeyPress = false;
    this._keyPressText = undefined;

    if (this._customKeyEventHandler && this._customKeyEventHandler(event) === false) {
      return false;
    }

    // An iPad's or iPhone's Korean input method composes this key in the editor; keypress must not send it either
    if (this._composition.passHangulKey(event)) {
      this._keyDownHandled = true;
      return false;
    }

    // Ignore composing with Alt key on Mac when macOptionIsMeta is enabled
    const shouldIgnoreComposition = this.platform.isMac && this.host.macOptionIsMeta === true && event.altKey;

    const wasComposing = this._composition.isComposing === true;
    if (!shouldIgnoreComposition && !this._composition.keydown(event)) {
      this.host.scrollOnUserInput?.();
      return false;
    }

    if (!shouldIgnoreComposition && (event.key === 'Dead' || event.key === 'AltGraph')) {
      this._unprocessedDeadKey = true;
    }

    const result = evaluateKeyboardEvent(event, this.host.modes().applicationCursorKeys, this.platform.isMac, this.host.macOptionIsMeta === true);

    if (result.type === KeyboardResultType.PAGE_DOWN || result.type === KeyboardResultType.PAGE_UP) {
      const scrollCount = this.host.rows() - 1;
      this.host.scrollLines?.(result.type === KeyboardResultType.PAGE_UP ? -scrollCount : scrollCount);
      return this.cancel(event, true);
    }

    if (result.type === KeyboardResultType.SELECT_ALL) {
      this.host.selectAll?.();
      // the browser would mark what the hidden field holds too, and the next syllable would replace it there, unsent
      return this.cancel(event, true);
    }

    if (this._isThirdLevelShift(this.platform, event)) {
      return true;
    }

    if (result.cancel) {
      // The event is canceled at the end already, is this necessary?
      this.cancel(event, true);
    }

    if (!result.key) {
      return true;
    }

    // HACK: Process A-Z in the keypress event to fix an issue with macOS IMEs where lower case
    // letters cannot be input while caps lock is on.
    if (event.key && !event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1) {
      if (event.key.charCodeAt(0) >= 65 && event.key.charCodeAt(0) <= 90) {
        return true;
      }
    }

    // An input method can put another character in for a key without composing it: the keydown names
    // the key's own character, and the keypress and input that follow carry the input method's. A
    // Chinese one's full-width punctuation does so (macOS Pinyin's second " keeps key " and keyCode
    // 222, its keypress and insertion are ”; #5122), and a Linux one without in-app preedit picks a
    // candidate with a digit key (xterm.js #6036). An Android IME can start a composition with the
    // letter named by keydown. Sending it here too would turn a later commit of "aq" into "aaq".
    if (!this.host.screenReaderMode?.() && result.key === event.key && !event.ctrlKey && !event.altKey && !event.metaKey
      && (/^[^a-z0-9]$/i.test(event.key) || this.platform.isLinux && /^[0-9]$/.test(event.key)
        || this.platform.isAndroid && /^[a-z]$/.test(event.key))) {
      this._keyAwaitsKeyPress = true;
      return true;
    }

    if (this._unprocessedDeadKey) {
      this._unprocessedDeadKey = false;
      return true;
    }

    // If ctrl+c or enter is being sent, clear out the textarea. This is done so that screen readers
    // will announce deleted characters. This will not work 100% of the time but it should cover
    // most scenarios.
    // Gboard expects a Backspace to update its editor. We send DEL to the PTY and
    // cancel the DOM edit, so retaining this text leaves its next composition using
    // stale surrounding text (e.g. 한글 becomes ㅎㅏㄴ글 after deleting). Any other
    // control key (an arrow, Home, Tab, Esc, ^A, Alt+B) can move the shell cursor off
    // the end of this text, where the 229 fallback sends its DELs (#2836). Reset the
    // scratch editor only outside composition; screen readers own their DOM edits.
    const controlKey = result.key.charCodeAt(0) < 0x20 || result.key.charCodeAt(0) === 0x7f;
    const clearAfterControlKey = controlKey && !wasComposing && !event.isComposing
      && !this.host.screenReaderMode?.();
    if (result.key === C0.ETX || result.key === C0.CR || clearAfterControlKey) {
      this.textarea.value = '';
    }

    this.keyEvent.fire({ key: result.key, domEvent: event });
    this.triggerData(result.key, true);

    // Cancel events when not in screen reader mode so events don't get bubbled up and handled by
    // other listeners. When screen reader mode is enabled, we don't cancel them (unless ctrl or alt
    // is also depressed) so that the cursor textarea can be updated, which triggers the screen
    // reader to read it.
    if (!this.host.screenReaderMode?.() || event.altKey || event.ctrlKey) {
      return this.cancel(event, true);
    }

    this._keyDownHandled = true;
  }

  private _isThirdLevelShift(browser: InputPlatform, ev: KeyboardEvent): boolean {
    const thirdLevelKey =
      (browser.isMac && !this.host.macOptionIsMeta && ev.altKey && !ev.ctrlKey && !ev.metaKey) ||
      (browser.isWindows && ev.altKey && ev.ctrlKey && !ev.metaKey) ||
      (browser.isWindows && ev.getModifierState('AltGraph'));

    if (ev.type === 'keypress') {
      return thirdLevelKey;
    }

    // Don't invoke for arrows, pageDown, home, backspace, etc. (on non-keypress events)
    return thirdLevelKey && (!ev.keyCode || ev.keyCode > 47);
  }

  private _keyUp(ev: KeyboardEvent): void {
    this._sendTextKey();
    this._keyDownSeen = false;
    this._keyAwaitsKeyPress = false;
    this._composition.keyup(ev);

    if (this._customKeyEventHandler && this._customKeyEventHandler(ev) === false) {
      return;
    }

    if (!wasModifierKeyOnlyEvent(ev)) {
      this.focus();
    }

    this._keyPressHandled = false;
  }

  /**
   * Handle a keypress event.
   * Key Resources:
   *   - https://developer.mozilla.org/en-US/docs/DOM/KeyboardEvent
   * @param ev The keypress event to be handled.
   */
  private _keyPress(ev: KeyboardEvent): boolean {
    let key;

    this._sendTextKey();

    this._keyPressHandled = false;

    if (this._keyDownHandled) {
      return false;
    }

    if (this._customKeyEventHandler && this._customKeyEventHandler(ev) === false) {
      return false;
    }

    this.cancel(ev);

    if (ev.charCode) {
      key = ev.charCode;
    } else if (ev.which === null || ev.which === undefined) {
      key = ev.keyCode;
    } else if (ev.which !== 0 && ev.charCode !== 0) {
      key = ev.which;
    } else {
      return false;
    }

    if (!key || (
      (ev.altKey || ev.ctrlKey || ev.metaKey) && !this._isThirdLevelShift(this.platform, ev)
    )) {
      return false;
    }

    const charCode = key;
    key = String.fromCharCode(charCode);

    // An iOS keyboard that commits a whole string at once (dictation, a keyboard extension's
    // insertText) names it as the key and its first character as the charCode, then inserts it.
    // Hold that character: the insertion that follows sends the whole string instead (#1488). A key
    // name is never such a string (Enter's charCode is 13, not E). WebKit's charCode is the first
    // code point, which may lie outside the BMP (an emoji, or a CJK extension character).
    if (this._keyDownSeen && ev.key && ev.key.length > 1 && ev.key.codePointAt(0) === charCode && !this.host.screenReaderMode?.()
      && !this._composition.isComposing) {
      this._textKey = { text: ev.key, key: String.fromCodePoint(charCode), event: ev };
      this._keyPressHandled = true;
      this._unprocessedDeadKey = false;
      return true;
    }

    this.keyEvent.fire({ key, domEvent: ev });
    this.triggerData(key, true);
    // A key held back from keydown leaves the textarea as its keydown would have: no insertion, so an
    // input method that reads or replaces the field finds no text the pty already holds.
    if (this._keyAwaitsKeyPress) this.cancel(ev, true);

    this._keyPressHandled = true;
    this._keyPressText = key;

    // The key was handled so clear the dead key state, otherwise certain keystrokes like arrow
    // keys could be ignored
    this._unprocessedDeadKey = false;

    return true;
  }

  /**
   * Handle an input event.
   * Key Resources:
   *   - https://developer.mozilla.org/en-US/docs/Web/API/InputEvent
   * @param ev The input event to be handled.
   */
  private _inputEvent(ev: InputEvent): boolean {
    const textKey = this._textKey;
    if (textKey && ev.inputType === 'insertText' && ev.data === textKey.text) {
      this._textKey = undefined;
      this._composition.skipTextareaChange();
      this.keyEvent.fire({ key: textKey.text, domEvent: textKey.event });
      this.triggerData(textKey.text, true);
      this.cancel(ev);
      return true;
    }
    this._sendTextKey();
    const keyPressText = this._keyPressText;
    this._keyPressText = undefined;
    // A keypress after keydown(229) already sent this character: the 229 diff must not send it again.
    if (ev.inputType === 'insertText' && ev.data === keyPressText) this._composition.skipTextareaChange();
    if (this._composition.input(ev, this._keyDownSeen)) return true;
    // Text with no key of its own (an emoji panel, dictation, a touch keyboard) right after a syllable: sent here it would go
    // before the syllable, and once more with it.
    if (!this._keyDownSeen && ev.inputType === 'insertText' && this._composition.commitsPending) return false;
    // Only support emoji IMEs when screen reader mode is disabled as the event must bubble up to
    // support reading out character input which can doubling up input characters
    // Based on these event traces: https://github.com/xtermjs/xterm.js/issues/3679
    if (ev.data && ev.inputType === 'insertText' && (!ev.composed || !this._keyDownSeen || this._keyAwaitsKeyPress || this._composition.takeCommitInsert(ev)
      || this._composition.takeComposedKeyInsert(ev)) && !this.host.screenReaderMode?.()) {
      if (this._keyPressHandled) {
        return false;
      }

      // The key was handled so clear the dead key state, otherwise certain keystrokes like arrow
      // keys could be ignored
      this._unprocessedDeadKey = false;

      const text = ev.data;
      this.triggerData(text, true);

      this.cancel(ev);
      return true;
    }

    return false;
  }

  /** No insertion carried the held whole-string key: send its keypress's character, as before. */
  private _sendTextKey(): void {
    const textKey = this._textKey;
    if (!textKey) return;
    this._textKey = undefined;
    this.keyEvent.fire({ key: textKey.key, domEvent: textKey.event });
    this.triggerData(textKey.key, true);
  }
}

function wasModifierKeyOnlyEvent(ev: KeyboardEvent): boolean {
  return ev.keyCode === 16 || ev.keyCode === 17 || ev.keyCode === 18;
}
