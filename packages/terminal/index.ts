import "./terminal.css";
import { fileUriPath } from "../protocol/fileUri.ts";
import { parseOsc52 } from "../protocol/osc52.ts";
import { isWebLink } from "../protocol/terminal-links.ts";
import { unwrapAgentRows } from "./agentCopy.ts";
import { codexTranscriptRow } from "./codexTranscript.ts";
import { hyperlinkProvider } from "./ghostty/hyperlinks.ts";
import type { RendererTheme } from "./ghostty/renderer.ts";
import { type Place, readPaint } from "./ghostty/painted.ts";
import { SettledCursor } from "./ghostty/settledCursor.ts";
import { GhosttyTerminal, TERMINAL_FAILED_EVENT, type TerminalFailure } from "./ghostty/terminal.ts";
import { layoutScroll } from "./layoutScroll.ts";
import { isMacPlatform } from "./platform.ts";
import { createSecretScreen, throttledReads } from "./secretScreen.ts";
import { createTerminalFold, endOf } from "./terminalFold.ts";
import { copyMarked } from "./terminalInput/clipboard.ts";
import type { PredictiveEcho } from "./terminalInput/predict.ts";
import { fitLineHeight } from "./terminalLineHeight.ts";
import { terminalScreen, viewRows } from "./terminalScreen.ts";
import { bareNameLinks, terminalFileLinkProvider, terminalFileLinks } from "./terminalSelection/fileLinks.ts";
import { webLinkProvider } from "./terminalSelection/webLinks.ts";
import { attachTerminalWheel, canPanTerminalGrid, oneRowWheel } from "./terminalWheel.ts";
import { computeHandleRects, extractNativeSelectText, touchSelectionLength, touchWord, type TouchCell, type TouchSelectionHandles, type TouchSelectionRange } from "./touchSelection.ts";
import { trimCopiedText } from "./trimCopiedText.ts";
import { type Edges, viewTop } from "./viewTop.ts";
import { attachTyping, type TypingOptions } from "./viewTyping.ts";
import { HERDR_MOUSE_SCROLL_LINES } from "./wheelSteps.ts";

/*
 * A terminal on a page, as the new client (next/) uses it: a program's output goes in, what the person types comes out.
 * This file is all it may import from here. The engine behind it is libghostty with our own drawing and input; another one
 * can take its place behind this interface. The old client uses the files beside this one directly.
 */

/** The agents that answer a step of the wheel with whole rows. */
const WHOLE_ROWS: Record<string, true | undefined> = { codex: true };
/** The agents that read the mouse on the main screen for their questions alone, and heed no wheel meanwhile. Their status tells of a question only seconds later. */
const MOUSE_ASKS: Record<string, true | undefined> = { omo: true };
/** The row where an agent heeds the wheel that does not do so everywhere: Codex between its head and the line one types in. */
const WHEEL_ROW: Record<string, typeof codexTranscriptRow | undefined> = { codex: codexTranscriptRow };

export { looksLikeKey } from "../protocol/secret-prompt.ts";
export { PREDICTIVE_ECHO_CHOICES, type PredictiveEcho } from "./terminalInput/predict.ts";
export { preloadGhostty as fetchEngine } from "./ghostty/vt.ts";
export { extendTouchRange, edgeScrollDelta } from "./touchSelection.ts";
export { createTouchFling, createVelocityTracker, FLING_SLOP_PX, TOUCH_GLIDE_STEP_INTERVAL_MS } from "./touchFling.ts";
export { createTouchWheelPacer } from "./touchWheelPacer.ts";
export { finalStep, HERDR_MOUSE_SCROLL_LINES, wheelSteps } from "./wheelSteps.ts";
export { DEFAULT_KEY_BAR_LAYOUT, isKeyBarText, KEY_BAR_CUSTOM_STYLES, KEY_BAR_INPUT_LINE_STORAGE_KEY, KEY_BAR_ITEMS_MAX, KEY_BAR_KEYS, KEY_BAR_LABEL_MAX, KEY_BAR_SEND_STORAGE_KEY, KEY_BAR_STEPS_MAX, KEY_BAR_STORAGE_KEY, KEY_BAR_TEXT_MAX, type KeyBarCustomStyle, keyBarFloats, keyBarInputSequence, type KeyBarItem, keyBarItemId, keyBarItemLabel, keyBarLabel, type KeyBarLayout, keyBarLayoutOf, type KeyBarStep, plainKeyBarItems, recordedKeyBar, sanitizeKeyBarItems, storedKeyBar } from "./keyBar.ts";
export { watchKeyDrag } from "./keyBarDrag.ts";
export { type CarriedKey, carryKey, putCarriedKeyDown, trackCarriedKey } from "./keyBarDrop.ts";
export { editKeyBar, KEY_BAR_OWN_MAX, KEY_PALETTE_BASIC, KEY_PALETTE_FUNCTION, type KeyBarEdit, keyBarEditRefusal, type KeyBarEditState, type KeyBarSnapshot, type KeyBarUndoStep, ownKeys, pushUndo, sameKeyBarState } from "./keyBarEdit.ts";
export { bootRows, chosenTheme, customRow, type CustomTheme, type CustomThemes, MAX_CUSTOM_THEMES, MAX_THEME_FILE_BYTES, nameKey, readThemeFile, sanitizeCustomThemes, type ThemeFileError, withImported, withoutTheme } from "./themes/customThemes.ts";
export { createKeyRepeat, isRepeatableKeyBarItem } from "./keyRepeat.ts";
export { KeyboardControlStore } from "./keyboardControl.ts";
export { clearSentHistory, sentHistory, setSentHistoryRecording, subscribeSentHistory } from "./sentHistory.ts";
export { hasModifiers, type ModifierLatch, NO_MODIFIER_LATCH, releaseLatched, stepModifier, type StickyModifiers } from "./keys.ts";
/** a cell by its row, counted from the oldest kept line, and its column */
export type Cell = TouchCell;
export type Range = TouchSelectionRange;
export type Handles = TouchSelectionHandles;
export type Colors = RendererTheme;
export type Reads = Place;
/** So many letters of what somebody read, and of what is before that, are kept while they are elsewhere. */
const READING_MOST = 2_000;
export type Link = { url: string } | { file: string };

export interface Look { font: string; size: number; lineHeight: number; colors: Colors }

export type Taken = (said: readonly string[]) => string;

export interface TerminalOptions extends Look, TypingOptions {
  pictures: boolean;
  /** how far a wheel's turn goes, 1 as the program has it */
  wheelSpeed: number;
  /** the agent in the pane: some draw one line as several rows, and some read the wheel by the row */
  agent: () => string | null;
  /** nothing is above what the program shows, where the runtime keeps the old lines: a turn of the wheel goes to the program */
  whole: () => boolean;
  /** the agent waits with a question, as its status tells: all that is known of its mouse where the runtime keeps the old lines */
  asks: () => boolean;
  /** to let go of a mark copies it; else it stays there, and no move of the mouse takes it away */
  copiesMarks: () => boolean;
  /** moves the old lines where the runtime keeps them, so many rows down, or up with a minus */
  lines: (by: number) => unknown;
  /** whether the program marks text under the mouse by itself (OpenCode, within the panel a drag begins in) */
  marksItself: () => boolean;
  link: (target: Link) => void;
  /** what the agent has said, as far as that is known: where a copy ends a line that goes on there, it was only the edge of the screen */
  said: () => readonly string[];
  /** the text of a mark that is longer than the screen, as it was copied; "" with none, null where only a part of it is here */
  longer: () => string | null;
  /** the person marked `text` with the mouse and let go; `as` is how it is copied once it is known what the agent has said */
  marked: (text: string, as: Taken, copying?: boolean) => void;
  /** the program copies `text` (OSC 52) */
  copies: (text: string) => void;
  /** the question for a password on the screen, whose answer is not shown; null once it is answered */
  secret: (question: string | null) => void;
  /** how long a word to the runtime and back takes, in milliseconds, as far as that is known: a picture that comes in parts is waited for longer on a slow line */
  roundTrip: () => number | undefined;
  /** what is typed is drawn before the program has answered (terminalInput/predict.ts): when, whether with a line under it, and whether that may be now */
  predicts?: { mode: () => PredictiveEcho; underline: () => boolean; allowed: () => boolean };
  /** something was drawn: new output, another part of the history, another mark */
  drawn: () => void;
  /** the engine broke down, and what it showed is gone. `again`: a new one is there, and waits for the whole screen */
  broke: (again: boolean) => void;
}

export interface Screen {
  columns: number;
  rows: number;
  bytes: Uint8Array;
  /** bytes of old lines to keep here; 0 where the runtime keeps them and the wheel moves them there */
  history: number;
  /** only the size is new: the old lines stay, and so does the place somebody reads at */
  kept?: boolean;
  /** what somebody read here before they left (`reading`), asked for once the screen stands: they read on there */
  reads?: () => Reads | null;
}

/** pictures the program may draw: a phone has less memory */
const PICTURES = {
  touch: { pixelLimit: 2048 * 2048, sixelSizeLimit: 8_000_000, sizeLimit: 8_000_000 },
  mouse: { pixelLimit: 4096 * 4096, sixelSizeLimit: 25_000_000, sizeLimit: 20_000_000 },
};

export type TerminalView = ReturnType<typeof openTerminal>;

/** Opens a terminal in `host`, which has the class `pane-terminal` and a height of its own. */
export function openTerminal(host: HTMLElement, options: TerminalOptions) {
  const off: (() => void)[] = [];
  const on = <K extends keyof WindowEventMap>(target: EventTarget, type: K, listener: (event: WindowEventMap[K]) => void, how?: AddEventListenerOptions): void => {
    target.addEventListener(type, listener as EventListener, how);
    off.push(() => target.removeEventListener(type, listener as EventListener, how));
  };
  let secret: string | null = null;
  let inputs = 0, keys = 0, over = false, came = 0;
  const { predicts } = options;
  const term = new GhosttyTerminal({
    ...predicts && { predictiveEcho: predicts.mode, predictiveEchoUnderline: predicts.underline, predictionAllowed: () => secret === null && options.agent() === null && predicts.allowed() },
    fontFamily: options.font, fontSize: options.size, theme: options.colors, cursorStyle: "block", cursorBlink: true,
    minimumContrastRatio: 4.5, macOptionClickForcesSelection: true, secretUp: () => secret !== null, syncHoldSrtt: options.roundTrip,
  });
  // the runtime answers what a program asks of its terminal; a second answer from here would be typed into it
  term.replyGate = () => false;
  term.pictureLimits = options.pictures ? PICTURES[options.touch ? "touch" : "mouse"] : null;
  let lineHeight = options.lineHeight;
  fitLineHeight(term, lineHeight);

  const text = terminalScreen(term);
  const plainPress = (event: MouseEvent): boolean => event.button === 0 && !text.hasSelection();
  const opens = (uri: string): boolean => isWebLink(uri) || fileUriPath(uri) !== null;
  const open = (event: MouseEvent, uri: string): void => {
    if (!plainPress(event)) return;
    const file = fileUriPath(uri);
    options.link(file === null ? { url: uri } : { file });
  };
  term.registerLinkProvider(hyperlinkProvider(() => viewRows(term), opens, open));
  term.registerLinkProvider(webLinkProvider(() => viewRows(term), open));
  const openFile = (file: string, event: MouseEvent): void => { if (plainPress(event)) options.link({ file }); };
  // `design.md` without a folder is a link only while Ctrl is held, or Cmd on a Mac
  const names = bareNameLinks(isMacPlatform());
  term.registerLinkProvider(terminalFileLinkProvider(() => viewRows(term), openFile, names));
  for (const type of ["keydown", "keyup", "mousemove"] as const) on(window, type, names.update, { capture: true });
  on(window, "blur", names.reset);
  on(host, TERMINAL_FAILED_EVENT as "error", (event) => options.broke((event as unknown as CustomEvent<TerminalFailure>).detail.restarting));
  term.open(host);
  // an Android keyboard shows its strip of words unless the field says this
  term.textarea?.setAttribute("autocomplete", "off");
  /** the person moved the view: it stays until they type or ask for the end */
  let moved = false;
  /** Back to the cursor, as far to the left as it still shows, with room for what is typed next. */
  const back = (): void => {
    if (moved) stood = null;
    moved = false;
    const width = grid.offsetWidth / term.cols, at = grid.offsetLeft + text.cursorX * width;
    if (fold.active || (at >= host.scrollLeft && at + 2 * width <= host.scrollLeft + host.clientWidth)) return;
    host.scrollLeft = at + 8 * width - host.clientWidth;
    // a browser goes back to the field in which it composes, if that is left behind
    boundInput();
  };
  // a prompt that was printed and not read yet counts for the key that is typed now
  const isSecret = (): boolean => { reads.now(); return secret !== null; };
  const typing = attachTyping(term, host, isSecret, { ...options, typed: (bytes, mouse, whole) => {
    inputs++;
    if (!mouse) keys++;
    if (!mouse && !over) back();
    options.typed(bytes, mouse, whole);
    if (!mouse) term.predictTyped(new TextDecoder().decode(bytes), true);
  } });
  off.push(typing.detach);
  // what a keyboard composes stands at the cursor before any of it is typed
  on(host, "compositionstart", back, { capture: true });
  const grid = term.element!.querySelector<HTMLElement>(".xterm-screen")!;

  // ── The part of a grid larger than its box that shows ──
  let folds = false;
  const larger = (): boolean => grid.offsetHeight > host.clientHeight + 1 || grid.offsetWidth > host.clientWidth + 1;
  const boundInput = (): void => {
    const box = host.getBoundingClientRect(), at = grid.getBoundingClientRect();
    const within = (value: number, max: number): number => Math.min(max, Math.max(0, value));
    const left = within(box.left - at.left, at.width), top = within(box.top - at.top, at.height);
    // the field the keyboard types in stays within what shows, or the browser scrolls the page to it
    term.setTextAreaViewportBounds({ left, top, right: Math.max(left, within(box.left + host.clientWidth - at.left, at.width)), bottom: Math.max(top, within(box.top + host.clientHeight - at.top, at.height)) });
  };
  /** The last row of what the cursor is in. What stands far below, as the last line of tmux does, is no part of it. */
  const lastRow = (): number => {
    const rows = text.active(), cell = rows.getNullCell();
    // also a program's own cursor, alone in a line
    const written = (row: number): boolean => { const line = rows.getLine(rows.baseY + row); return line !== undefined && endOf(line, term.cols, cell, null) > 0; };
    let last = rows.cursorY;
    for (let row = last + 1; row < term.rows && row <= last + 3; row++) if (written(row)) last = row;
    // a cursor that does not show may be left anywhere under what was written
    if (!term.cursorShown) while (last > 0 && !written(last)) last--;
    return last;
  };
  const wordsOf = (row: number): string => { const rows = text.active(); return rows.getLine(rows.baseY + row)?.translateToString() ?? ""; };
  /** Where the view was last put and what for, and the row the cursor was in with its words. */
  let stood: Edges & { top: number; at: number; words: string } | null = null;
  const follow = (): void => {
    const loose = !fold.active && larger();
    host.toggleAttribute("data-adopted-grid", loose);
    // for what the graphics card draws (webgl/place.ts). Today's screens set only the first one, also each time their window is left: their letters would jump with it
    host.toggleAttribute("data-larger-grid", loose);
    term.setNativeScroll(options.touch && !loose && !fold.active);
    if (moved) return raise();
    if (!settled.ready()) return;
    let top = 0;
    if (fold.active || loose) {
      const last = lastRow(), line = grid.offsetHeight / term.rows, edge = (row: number): number => grid.offsetTop + (row + 1) * line;
      const at = fold.active ? fold.edges(last) : { cursor: edge(text.cursorY), row: edge(last) };
      if (!at) return;
      top = viewTop(at, line, host.clientHeight, stood && { ...stood, stayed: stood.at === text.cursorY || wordsOf(stood.at) === stood.words });
      stood = { ...at, top, at: text.cursorY, words: wordsOf(text.cursorY) };
    }
    if (Math.abs(host.scrollTop - top) >= 1) layoutScroll(host, () => { host.scrollTop = top; });
    raise();
    boundInput();
  };
  /** What lies over the foot of the terminal, and so far the terminal went up for it: no size changes, so that its program hears of nothing. */
  let covers: HTMLElement | null = null, raised = 0, anew = false;
  const raise = (): void => {
    let by = 0;
    // whoever reads further up stays there
    if (covers && !moved && text.viewportY === text.baseY) {
      const box = host.getBoundingClientRect(), at = grid.getBoundingClientRect(), line = at.height / term.rows, last = lastRow();
      const { cursor, row } = (fold.active && fold.edges(last)) || { cursor: at.top - box.top + host.scrollTop + (text.cursorY + 1) * line, row: at.top - box.top + host.scrollTop + (last + 1) * line };
      const top = box.top + raised - host.scrollTop, needs = Math.ceil(top + row - covers.getBoundingClientRect().top);
      // the line with the cursor stays in the box, and the text where it is while the cursor goes about in it
      by = Math.max(0, Math.min(anew ? needs : Math.max(raised, needs), Math.floor(cursor - line - host.scrollTop)));
    }
    anew = false;
    if (by === raised) return;
    raised = by;
    host.style.transform = by > 0 ? `translateY(${-by}px)` : "";
  };
  const settled = new SettledCursor(term, () => follow());
  const fold = createTerminalFold(term, host, {
    shapes: true, foreign: () => folds, wrap: () => true, onWide: () => {},
    onDrawn: () => { follow(); drawPlaces(); },
    onTap: () => term.focus(),
    onLink: (target, event) => {
      const rows = viewRows(term), uri = "url" in target ? target.url : text.hyperlinkAt(rows.viewportY + target.row, target.col);
      if (uri !== null && opens(uri)) { open(event, uri); return true; }
      if ("url" in target) return false;
      const y = rows.viewportY + target.row + 1, x = target.col + 1;
      const file = terminalFileLinks(rows, y, openFile, names.pressed(event) ? names : undefined, () => viewRows(term)).find(({ range: { start, end } }) => (y > start.y || x >= start.x) && (y < end.y || x <= end.x));
      file?.activate(event);
      return file !== undefined;
    },
    onPan: () => { moved = true; },
  });
  const boxes = new ResizeObserver((changes) => {
    stood = null;
    // lines that fitted are broken once the box is narrower than they are
    if (changes.some(({ target }) => target === host)) fold.sync();
    follow();
    drawPlaces();
  });
  boxes.observe(host);
  boxes.observe(grid);
  on(host, "scroll", boundInput, { passive: true });

  // ── The wheel ──
  /** a step that is for the program, whatever part of the grid shows */
  let past = false;
  const mouseAsks = (): boolean => MOUSE_ASKS[options.agent() ?? ""] === true && (term.options.scrollback > 0 ? !term.isAlternate && term.mouseTrackingMode !== "none" : options.asks());
  attachTerminalWheel(term, { current: { speed: options.wheelSpeed, get omoQuestion() { return mouseAsks(); } } }, {
    drag: () => false, adopted: () => false, mirrored: () => false,
    scroll: (up) => { if (term.options.scrollback > 0) term.scrollLines(-up); else options.lines(-up); },
    oneRow: (mouse) => oneRowWheel(options.agent(), term.options.scrollback > 0, term.isAlternate, mouse),
    // those rows glide to their place, as old lines do
    onAppWheel: (delta) => { if (WHOLE_ROWS[options.agent() ?? ""] && term.options.scrollback > 0 && term.isAlternate && !fold.active && !larger()) term.noteAppWheel(delta); },
    pan: (event) => {
      if (past || !larger() || !canPanTerminalGrid(host, event.deltaY)) return false;
      moved = true;
      return true;
    },
  });

  // ── The mouse marks text, also where the program reads the mouse: herdr's attachment always does ──
  const mac = isMacPlatform();
  const cellAt = (at: { clientX: number; clientY: number }): Cell => {
    // a touched history is scrolled by the browser and may rest between two lines
    const scroller = term.nativeScrollActive ? grid.querySelector<HTMLElement>(".ghostty-text") : null;
    const box = (scroller ?? grid).getBoundingClientRect();
    const count = (part: number, whole: number, cells: number): number => Math.floor(part / (whole / cells));
    let column = Math.max(0, Math.min(term.cols - 1, count(at.clientX - box.left, box.width, term.cols)));
    // here they may, with a part of the row before the first one over it
    const cut = scroller ? 0 : term.scrollOffsetPixels, line = count(at.clientY - box.top + (scroller?.scrollTop ?? -cut), box.height, term.rows);
    const row = Math.max(0, Math.min(text.length - 1, scroller ? line : text.viewportY + Math.max(cut > 0 ? -1 : 0, Math.min(term.rows - 1, line))));
    if (column > 0 && text.getLine(row)?.getCell(column)?.getWidth() === 0) column--;
    return { row, col: column };
  };
  /** What is marked now, whatever becomes of the mark, or a text of this terminal that begins in `from`, as a copy has it: lines that the agent said as one are one. */
  const taken = (raw = text.getSelection(), from = text.getSelectionPosition()?.start.x ?? 0): Taken => {
    const agent = options.agent(), columns = term.cols;
    return (said) => trimCopiedText(agent ? unwrapAgentRows(raw, columns, from, said) : raw);
  };
  const marked = (): string => options.longer() || taken()(options.said());
  /** Whether it is of the letters themselves: rows folded to the width of the box lie beside them, and so does the bar that moves them. */
  const holds = ({ target }: Event): boolean => term.element!.contains(target as Node);
  let pressed: { cell: Cell; click: MouseEventInit | null } | null = null;
  on(host, "mousedown", (event) => {
    if (event.button !== 0 || !event.isTrusted || !holds(event)) return;
    const { ctrlKey, metaKey, altKey, shiftKey } = event;
    const link = grid.classList.contains("xterm-cursor-pointer");
    const reads = term.modes.mouseTrackingMode !== "none";
    if (reads && options.marksItself() && !shiftKey && !altKey && !link) {
      term.clearSelection();
      return;
    }
    const forced = mac ? altKey : shiftKey;
    pressed = { cell: cellAt(event), click: reads && !forced && !link && !text.hasSelection() ? { ctrlKey, metaKey, altKey, shiftKey } : null };
    if (reads) Object.defineProperty(event, mac ? "altKey" : "shiftKey", { value: true });
  }, { capture: true });
  // a program that hears of each move, as herdr 1 does, takes the mark away with the first
  // what the browser's own menu has copied is done with, and the next Ctrl+C is the program's; not in the midst of a mark
  on(host, "copy", () => { if (!options.copiesMarks() && !pressed) setTimeout(() => term.clearSelection()); });
  on(host, "mousemove", (event) => { if (event.buttons === 0 && !options.copiesMarks() && text.hasSelection() && holds(event)) event.stopPropagation(); }, { capture: true });
  on(window, "blur", () => { pressed = null; });
  on(window, "mouseup", (event) => {
    const press = pressed;
    if (event.button !== 0 || !press) return;
    pressed = null;
    if (text.hasSelection()) {
      // two presses on an empty place mark blanks alone: what was copied before stays
      const words = marked();
      if (words) options.marked(words, taken());
      return;
    }
    const cell = cellAt(event);
    // let go where it was pressed it was a click, which the program gets as it would have without us
    if (!press.click || !(event.target instanceof Element) || !term.element!.contains(event.target) || cell.row !== press.cell.row || cell.col !== press.cell.col) return;
    const click = { ...press.click, bubbles: true, cancelable: true, view: window, detail: 1, clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY };
    event.target.dispatchEvent(new MouseEvent("mousedown", { ...click, buttons: 1 }));
    event.target.dispatchEvent(new MouseEvent("mouseup", click));
  });
  on(host, "copy", (event) => {
    if (!text.hasSelection()) return;
    if (options.longer() !== null) return copyMarked(event, marked());
    event.preventDefault();
    options.marked(marked(), taken(), true);
  });
  term.onSelectionChange(options.drawn);

  // ── What the program says besides its output ──
  /** a screen shown again holds copies the program made long ago */
  let again = false;
  term.parser.registerOscHandler(52, (payload) => {
    const copy = again ? null : parseOsc52(payload);
    if (copy !== null) options.copies(copy);
    return true;
  });
  const asking = createSecretScreen(term, () => true, { now: () => performance.now(), inputs: () => inputs });
  const reads = throttledReads(50);
  const readSecret = (): void => {
    const now = asking.read("", !term.synchronizedOutput);
    if (now === secret) return;
    secret = now;
    options.secret(now);
  };
  // ── Places in the text are marked, and go with it ──
  const marksLayer = Object.assign(document.createElement("div"), { className: "pane-places" });
  marksLayer.setAttribute("aria-hidden", "true");
  let places: readonly Range[] = [], strong: Range | null = null, seeks = false;
  /** The letters on the page, and the first row of them that shows, which may be cut. The browser moves old lines before the engine knows. */
  const inView = () => {
    const scroller = term.nativeScrollActive ? grid.querySelector(".ghostty-text") : null, box = (scroller ?? grid).getBoundingClientRect(), height = box.height / term.rows;
    const lines = text.active(), widthAt = ({ row, col }: Cell): number => lines.getLine(row)?.getCell(col)?.getWidth() || 1;
    return { box, width: box.width / term.cols, height, first: scroller ? scroller.scrollTop / height : text.viewportY - term.scrollOffsetPixels / height, widthAt };
  };
  /** Where each row of `range` that shows is on the page. `reveal`: a table moves so that it does. */
  const boxesOf = ({ start, end }: Range, at: ReturnType<typeof inView>, reveal = false): { left: number; top: number; width: number; height: number }[] => {
    const { box, width, height, first } = at, boxes = [];
    for (let row = Math.max(start.row, Math.floor(first)); row <= Math.min(end.row, Math.ceil(first) + term.rows - 1); row++) {
      const from = row === start.row ? start.col : 0, to = row === end.row ? end.col + at.widthAt(end) : term.cols;
      if (fold.active) { boxes.push(...fold.boxesOf(row - text.viewportY, from, to, reveal)); continue; }
      const top = Math.max(box.top, box.top + (row - first) * height), bottom = Math.min(box.bottom, box.top + (row - first + 1) * height);
      if (bottom > top) boxes.push({ left: box.left + from * width, top, width: (to - from) * width, height: bottom - top });
    }
    return boxes;
  };
  const drawPlaces = (): void => {
    if (places.length === 0 && !strong) { marksLayer.remove(); return; }
    if (seeks && strong) {
      const [box] = boxesOf(strong, inView(), true), room = host.getBoundingClientRect();
      if (box) {
        seeks = false;
        // whoever looks for something has it in the middle, where nothing lies over it
        if (box.top < room.top + room.height / 5 || box.top + box.height > room.top + room.height * 4 / 5) host.scrollTop += box.top - room.top - room.height / 2;
        if (box.left < room.left || box.left + box.width > room.left + room.width) {
          host.scrollLeft += box.left - room.left - room.width / 4;
        }
      }
    }
    if (!marksLayer.isConnected) host.append(marksLayer);
    const at = host.getBoundingClientRect(), now = inView(), shown = now.first, { row, col } = strong?.start ?? { row: -1, col: -1 };
    const others = places.filter(({ start, end }) => end.row >= shown - 1 && start.row <= shown + term.rows && !(start.row === row && start.col === col));
    marksLayer.replaceChildren(...[...others, ...strong ? [strong] : []].flatMap((place) => boxesOf(place, now).map((box) => {
      const mark = document.createElement("i");
      mark.toggleAttribute("data-strong", place === strong);
      Object.assign(mark.style, { left: `${box.left - at.left + host.scrollLeft}px`, top: `${box.top - at.top + host.scrollTop}px`, width: `${box.width}px`, height: `${box.height}px` });
      return mark;
    })));
  };
  // also a table that moves by itself, and the old lines the browser moves, which are not drawn anew for that
  on(host, "scroll", () => { drawPlaces(); options.drawn(); }, { capture: true, passive: true });

  term.onWriteParsed(() => {
    settled.observe();
    if (asking.idle()) reads.read(readSecret);
    else { reads.cancel(); readSecret(); }
  });
  // with the rows it goes by, and not a frame before them
  term.onRender(() => { follow(); drawPlaces(); options.drawn(); });
  term.onResize(follow);

  const oneRow = (): boolean => {
    const agent = options.agent();
    return oneRowWheel(agent, term.options.scrollback > 0 || (options.whole() && WHEEL_ROW[agent ?? ""] !== undefined), term.isAlternate, term.mouseTrackingMode);
  };
  const swipes = (): "browser" | "wheel" | "here" | "nothing" =>
    term.nativeScrollActive ? "browser" : term.modes.mouseTrackingMode !== "none" ? "wheel" : text.baseY > 0 ? "here" : "nothing";

  /** A change of size is looked at first, and what comes meanwhile waits for it. */
  let last: Promise<void> | null = null;
  const inTurn = (act: () => Promise<void>, waits = false): Promise<void> => {
    if (!last && !waits) return act();
    const mine = last = last ? last.then(act) : act();
    void mine.then(() => { if (last === mine) last = null; });
    return mine;
  };
  /**
   * The runtime breaks its old lines anew by the same engine, and `bytes` paints its screen. Where this one shows the same by
   * then, that is not written: it would take away which rows belong to one line. It shows another one where the old lines came
   * with an attachment, which tells of no such rows.
   */
  const resize = async ({ columns, rows, bytes }: Screen): Promise<void> => {
    const painted = await readPaint(bytes, columns, rows).catch(() => null);
    term.dropPredictions();
    await new Promise<void>((done) => term.write("", () => {
      let paints = true;
      try {
        term.clearSelection();
        paints = term.makeRoom(painted, columns, rows);
      } finally {
        // whatever broke down, all that comes later waits for this
        if (!paints) {
          term.paintDone();
          done();
        } else {
          typing.reset();
          again = true;
          // a new size takes the rows off the page: they are there again before the browser shows it
          term.writeNow(bytes, () => {
            again = false;
            term.paintDone();
            done();
          });
        }
      }
    }));
  };

  return {
    /** Shows `screen` in place of what is there, without an empty frame between. */
    show: (screen: Screen): Promise<void> => screen.kept ? inTurn(async () => {
      await resize(screen);
      const read = screen.reads?.();
      if (read) term.readOn(read);
    }, true) : inTurn(() => new Promise((done) => {
      const { columns, rows, bytes, history } = screen;
      let read: Place | null = null, typed = 0;
      term.write("", () => {
        // who was away for long gets all of it anew, and reads on where they were, unless they type meanwhile
        read = term.reads();
        typed = keys;
        // a syllable that is being composed goes to the same program
        term.reset(true);
        typing.reset();
        term.options.scrollback = history;
        term.resize(columns, rows);
        again = true;
      });
      term.write(bytes, () => {
        again = false;
        read ??= screen.reads?.() ?? null;
        if (read && typed === keys) term.readOn(read);
        done();
      });
    })),
    /** what somebody reads who has scrolled up; null for who follows the newest line */
    reading: (): Reads | null => { const place = term.reads(); return place && { ...place, letters: place.letters.slice(0, READING_MOST), before: place.before.slice(-READING_MOST) }; },
    write: (bytes: Uint8Array): Promise<void> => {
      const frame = ++came;
      term.noteOutputReceived(frame, true);
      return inTurn(() => new Promise((done) => term.write(bytes, () => { term.noteOutputParsed(frame); done(); })));
    },
    /** what was drawn before the program has answered is taken away */
    unguess: (): void => term.dropPredictions(),
    /**
     * The screen it has now, without its old lines and its pictures, for another one to show. null with none, and where it ends with
     * the prompt of a password: another one could not know that it is answered.
     */
    screen: (): Omit<Screen, "history"> | null => {
      // an engine that has broken down prints nothing, and is not to be asked for more
      const printed = term.printed();
      return printed && asking.peek() === null ? { columns: term.cols, rows: term.rows, bytes: new TextEncoder().encode(printed + typing.asked()) } : null;
    },
    /** the grid shown now */
    get columns() { return term.cols; },
    get rows() { return term.rows; },
    /** the pixels of a cell on this device, across and down */
    get cell(): [number, number] { const { width, height } = term.pixelCell(); return [width, height]; },
    /** the program was asked for another size: one that erases its screen and draws it a moment later is shown once it has */
    resized: (): void => term.resizeSent(),
    /** the grid that would fill the box with letters of this size */
    room: (): { columns: number; rows: number } | null => {
      const room = term.proposeDimensions();
      // no more than a terminal can have (TerminalQuery)
      return room ? { columns: Math.min(1_000, room.cols), rows: Math.min(1_000, room.rows) } : null;
    },
    look: (look: Partial<Look>): void => {
      if (look.font !== undefined) term.options.fontFamily = look.font;
      if (look.size !== undefined) term.options.fontSize = look.size;
      if (look.colors !== undefined) term.options.theme = look.colors;
      if (look.lineHeight !== undefined) lineHeight = look.lineHeight;
      fitLineHeight(term, lineHeight);
      fold.sync();
      follow();
    },
    /** Keeps the line with the cursor in sight over `panel`, which lies over the foot of the terminal, until that is gone. Told anew when its size is another one. */
    lift: (panel: HTMLElement | null): void => {
      covers = panel;
      anew = true;
      // where the cursor is matters no more, also to a program that hides it now
      if (!panel) raise();
      follow();
    },
    /** Whether a grid wider than the box is drawn with its lines broken to the box's width. */
    fold: (wanted: boolean): void => {
      folds = wanted;
      fold.sync();
      follow();
    },

    /** Types text as it is. */
    type: typing.type,
    /** Presses a key of the key bar with the modifiers it is pressed with. */
    press: typing.press,
    /** Pastes, in brackets where the program asked for them. */
    paste: typing.paste,
    /** Whether the program takes a paste for one, and does not run each line of it. */
    get brackets(): boolean { return term.modes.bracketedPasteMode; },
    /** Whether what stands on the screen now asks for a password. */
    asks: (): boolean => isSecret(),
    /** Types a whole line and ends it with Enter, for an agent a moment later: `sent` settles then, also after `dispose`. */
    send: typing.send,
    sent: typing.sent,
    /** Types what a keyboard is composing, before something changes what that would mean. */
    commit: typing.commit,
    focus: (): void => term.focus(),
    blur: (): void => term.blur(),
    /** the field the keyboard types in */
    field: term.textarea!,

    /** who moves the old lines under a finger: the browser itself, `wheel`, `scroll` (`here`), or nobody */
    get swipes() { return swipes(); },
    /** A program has the whole screen, as an editor or a pager does. */
    get whole() { return term.isAlternate; },
    /** What a swipe goes to: another one once another program has the terminal, or another part of one. */
    get swipesIn() { return [swipes(), options.agent(), term.isAlternate, term.modes.mouseTrackingMode, oneRow()].join(" "); },
    /** Turns the wheel by one step at a place on the page, up when `step` is -1. It is for the program: `pan` moves what does not fit. */
    wheel: (step: -1 | 1, { clientX, clientY }: { clientX: number; clientY: number }): void => {
      const rowOf = oneRow() && WHEEL_ROW[options.agent() ?? ""];
      if (rowOf) {
        const row = rowOf(term.rows, text.active()), { top, height } = grid.getBoundingClientRect();
        if (row === null) return;
        clientY = top + (row + 0.5) * height / term.rows;
      }
      past = true;
      grid.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: step, deltaMode: WheelEvent.DOM_DELTA_LINE, clientX, clientY }));
      past = false;
    },
    /** one step of the wheel is one line, not a few */
    get oneRow() { return oneRow(); },
    /** how far a finger goes for one step of the wheel */
    get wheelStep() { return (oneRow() ? 1 : HERDR_MOUSE_SCROLL_LINES) * grid.offsetHeight / term.rows; },
    /** Moves the old lines kept here, down when positive; false at their end. */
    scroll: (pixels: number): boolean => {
      const scroller = term.nativeScrollActive ? grid.querySelector(".ghostty-text") : null;
      if (scroller) {
        const { scrollTop } = scroller;
        scroller.scrollTop += pixels;
        return scroller.scrollTop !== scrollTop;
      }
      term.scrollPixels(pixels, true);
      return pixels < 0 ? text.viewportY > 0 : text.viewportY < text.baseY;
    },
    /** Moves the part of a larger grid that shows; false when it was at its end. */
    pan: (across: number, down: number): boolean => {
      const { scrollLeft, scrollTop } = host;
      host.scrollBy(across, down);
      const changed = host.scrollLeft !== scrollLeft || host.scrollTop !== scrollTop;
      moved ||= changed;
      return changed;
    },
    /** the first line that shows, counted from the oldest one kept here */
    get top() { return text.viewportY; },
    /** another one after each change of the text */
    get revision() { return term.searchRevision; },
    /** lines between the last one and the view, of those kept here */
    get behind() { return text.baseY - text.viewportY; },
    /** Back to the last line and the cursor. */
    toEnd: (): void => {
      back();
      term.scrollToBottom();
      follow();
    },

    cellAt,
    holds,
    /** What stands in each cell that shows: a blank in an empty one, and nothing in the second one of a wide letter. */
    cells: (): string[][] => Array.from({ length: term.rows }, (_, row) => {
      const line = text.getLine(text.viewportY + row);
      return Array.from({ length: term.cols }, (_, col) => { const cell = line?.getCell(col); return cell?.getWidth() === 0 ? "" : cell?.getChars() || " "; });
    }),
    /** where on the page its rows show, and how high one is */
    get place(): { top: number; bottom: number; row: number } {
      const box = grid.getBoundingClientRect(), room = host.getBoundingClientRect();
      return { top: Math.max(box.top, room.top), bottom: Math.min(box.bottom, room.bottom), row: box.height / term.rows };
    },
    /** What is marked now, both ends included; null with nothing marked. */
    get range(): Range | null {
      const { start, end } = text.getSelectionPosition() ?? {};
      return start && end ? { start: { row: start.y, col: start.x }, end: end.x > 0 ? { row: end.y, col: end.x - 1 } : { row: end.y - 1, col: term.cols - 1 } } : null;
    },
    word: (cell: Cell): Range => touchWord(text.active(), term.cols, term.options.wordSeparator, cell),
    mark: (range: Range | null): void => {
      if (!range) { term.clearSelection(); return; }
      const width = text.getLine(range.end.row)?.getCell(range.end.col)?.getWidth() === 2 ? 2 : 1;
      term.select(range.start.col, range.start.row, touchSelectionLength(range, term.cols, width));
    },
    /** Every place of `wanted` in the lines kept here, the oldest first. Without a capital in it, capitals do not count. */
    find: (wanted: string): Range[] => term.search(wanted).map(({ start, end }) => ({ start: { row: start.y, col: start.x }, end: { row: end.y, col: end.x } })).reverse(),
    /** What stands at a place now. */
    reads: ({ start, end }: Range): string => Array.from({ length: end.row - start.row + 1 }, (_, i) => start.row + i)
      .map((row) => text.getLine(row)?.translateToString(false, row === start.row ? start.col : 0, row === end.row ? end.col + inView().widthAt(end) : term.cols) ?? "").join(""),
    /** Marks places in the text, one of them stronger than the others. `seek`: brings that one into view. */
    places: (all: readonly Range[], one: Range | null, seek = false): void => {
      [places, strong, seeks] = [all, one, seek];
      if (seek && one) {
        moved = true;
        // over the first rows lies what was asked for it with
        const top = text.viewportY, { first } = inView();
        if (one.start.row < first + 3 || one.end.row + 1 > first + term.rows + 0.1) term.scrollLines(Math.min(text.baseY, Math.max(0, one.start.row - Math.floor(term.rows / 2))) - top);
        // folded rows are drawn anew a moment later, and the marks with them
        if (fold.active && text.viewportY !== top) return;
      }
      drawPlaces();
    },
    /** The row in which what is marked ends, which goes up with all others as the oldest lines go; null with nothing marked. */
    get markEnds() { return text.getSelectionPosition()?.end.y ?? null; },
    /** the marked text as it is copied, "" with none */
    marked: (): string => text.hasSelection() ? marked() : "",
    taken,
    /** what shows and up to 600 lines above it as plain text, for a phone to mark by itself */
    plain: (): string => extractNativeSelectText(text, term.cols, { endRow: Math.max(text.getSelectionPosition()?.end.y ?? 0, text.viewportY + term.rows - 1), agent: options.agent() !== null, assistantTexts: options.said() }),
    /** where the marked text begins and ends within `box`, null when that is out of sight */
    handles: (box: HTMLElement): Handles | null =>
      computeHandleRects([...host.querySelectorAll(".xterm-selection div")].map((node) => node.getBoundingClientRect()), box.getBoundingClientRect()),

    dispose: (): void => {
      over = true;
      reads.cancel();
      settled.dispose();
      boxes.disconnect();
      fold.dispose();
      for (const undo of off) undo();
      term.dispose();
    },
  };
}
