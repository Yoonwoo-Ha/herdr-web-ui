import { copyText } from "./clipboard.ts";
import { cancelPulseSelection, pulseSelection } from "./copyPulse.ts";
import { fitLineHeight } from "./terminalLineHeight.ts";
import { pinchFontSize } from "./pinchFontSize.ts";
import { finalStep, HERDR_MOUSE_SCROLL_LINES, wheelSteps } from "./wheelSteps.ts";
import { createTouchFling, createVelocityTracker, FLING_SLOP_PX, TOUCH_GLIDE_STEP_INTERVAL_MS } from "./touchFling.ts";
import { createTouchWheelPacer } from "./touchWheelPacer.ts";
import { terminalTouchSelections, TOUCH_STROKE_CLAIMED } from "./touchClaim.ts";
import { computeHandleRects, edgeScrollDelta, extendTouchRange, extractNativeSelectText, touchSelectionLength, touchWord, type TouchSelectionRange } from "./touchSelection.ts";
import { canPanTerminalGrid, oneRowWheel } from "./terminalWheel.ts";
import { terminalScreen, type ScreenCell, type ScreenLine, type ScreenRows } from "./terminalScreen.ts";
import { inUse } from "./paneTerminalShared.ts";
import { copyOnSelect } from "./herdrUi.ts";
import type { TerminalMount, Cell } from "./terminalMountContext.ts";

// Matches Codex's prompt markers (`›` normally, `»` at Ultra effort; packages/protocol/input-row.ts),
// excluding arbitrary `>` text such as Markdown blockquotes.
const isCodexPromptMarker = (text: string): boolean => /^[›»](?: |$)/.test(text.trimStart());
const isCodexNumberedRow = (text: string): boolean => /^[›»] \d+\./.test(text.trimStart());
const CODEX_PICKER_HINT = /\besc (?:back|cancel|close|exit|dismiss)\b|\benter (?:select|submit|save|continue|open|resume)\b/;

function rowBgKey(line: ScreenLine | undefined, scratch: ScreenCell): string | null {
  if (!line) return null;
  const cell = line.getCell(0, scratch);
  if (!cell || cell.isBgDefault()) return null;
  return `${cell.isBgRGB() ? "r" : "p"}:${cell.getBgColor()}`;
}

/**
 * Zero-based row inside Codex's scrollable transcript for touch wheel reports, or null when
 * the grid has no visible transcript row between Codex's header and composer.
 *
 * Inspects the rendered screen when available to clear both multi-row top headers (top bar +
 * wrapped pinned prompt sharing a non-default background) and bottom composers (including tall
 * multiline drafts starting with `›`). Falls back to a safe interior band on blank grids.
 */
export function codexTranscriptRow(rows: number, screen?: ScreenRows | null): number | null {
  if (rows <= 2) return null;
  let top = 2;
  let bottom = Math.max(top, rows - 7);
  if (screen) {
    const base = screen.viewportY;
    const scratch = screen.getNullCell();
    const textAt = (y: number): string => screen.getLine(base + y)?.translateToString(true) ?? "";

    const bg0 = rowBgKey(screen.getLine(base), scratch);
    const bg1 = rowBgKey(screen.getLine(base + 1), scratch);
    const promptAt0 = isCodexPromptMarker(textAt(0)) && !isCodexNumberedRow(textAt(0));
    const promptAt1 = isCodexPromptMarker(textAt(1)) && !isCodexNumberedRow(textAt(1));
    let headerEnd = 0;
    if (promptAt1) {
      headerEnd = 2;
      if (bg1 !== null) {
        while (headerEnd < rows && rowBgKey(screen.getLine(base + headerEnd), scratch) === bg1) headerEnd++;
      }
    } else if (promptAt0) {
      headerEnd = 1;
      if (bg0 !== null) {
        while (headerEnd < rows && rowBgKey(screen.getLine(base + headerEnd), scratch) === bg0) headerEnd++;
      }
    }

    // Bottom landmark: last composer prompt (`› ` or Ultra `» `) below any pinned header band.
    // Skip numbered picker items (`› 1.`) only when a picker hint sits below them so a user's
    // numbered composer draft (`› 1. ...`) is still recognized as the composer boundary.
    let composerTop = -1;
    let sawPickerHintBelow = false;
    for (let y = rows - 1; y >= Math.max(1, headerEnd); y--) {
      const lineText = textAt(y);
      if (isCodexPromptMarker(lineText) && !(sawPickerHintBelow && isCodexNumberedRow(lineText))) {
        composerTop = y;
        break;
      }
      if (CODEX_PICKER_HINT.test(lineText)) sawPickerHintBelow = true;
    }
    if (headerEnd > 0) top = headerEnd;
    else if (composerTop >= 0) top = 1;
    if (composerTop >= 0) bottom = composerTop - 1;
    if (composerTop >= 0 && bottom < top) return null;
  }
  if (top >= rows) return null;
  const clampedBottom = Math.min(rows - 1, Math.max(top, bottom));
  return Math.floor((top + clampedBottom) / 2);
}

/**
 * Touch on the terminal, made inside the terminal mount's effect: a swipe scrolls (herdr's history, the program's wheel or
 * this terminal's own), glides on, or pans a grid wider than the screen; a long press selects, its handles move the
 * selection's ends, and the lift offers it to quote or copy; two fingers pinch the text size.
 */
export function createTouchSelection(m: TerminalMount) {
  const { host, term, fit, fold, socket, viewRef, adopted, interactiveAdopted, scrollableMirror, usesNativeScroll, fitted, saidNow, visibleSelection, cellAt, cellHeight } = m;
  const { agentRef, baseFontRef, pinchingRef, cancelTouchRef, chatViewRef, heldRef, lineScroll, noteClipboard, observeRef, paneRef, pinchBadgeRef, pinchStatusRef, releasedRef, setSelectionQuote, setTouchHandles, touchHandleDragRef, captureNativeSelectTextRef, sizesPty, tRef, updateSettings, watchingRef, wheelStateRef } = m.deps;
  // Touch screens never emit wheel events and xterm.js has no touch scrolling:
  // translate a single-finger drag on the terminal into wheel events, so the
  // normal buffer scrolls its own viewport and the alternate buffer (with mouse
  // reporting on) forwards the gesture to herdr, exactly like a mouse wheel.
  // The text follows the finger, as everywhere on a phone: dragging down brings
  // older lines in.
  let touchX = 0;
  let touchY = 0;
  let touchPixels = 0;
  let tracking = false;
  const touchPacer = createTouchWheelPacer();
  const touchVelocity = createVelocityTracker();
  const touchFling = createTouchFling();
  let touchTravel = 0;
  let touchPane: string | null = null;
  let touchGeneration = -1;
  let touchView = -1;
  let touchMode = "";
  let selectionHold: number | null = null;
  // the grid and the selection handles beside it: a stroke on either is the selection's (lib/touchClaim.ts)
  const selectionSurface = host.parentElement ?? host;
  let touchAnchor: TouchSelectionRange | null = null;
  let touchRange: TouchSelectionRange | null = null;
  let handleFixedAnchor: Cell | null = null;
  let lastTouchPoint: { clientX: number; clientY: number } | null = null;
  let edgeScrollTimer: number | null = null;
  let edgeScrollStep = 0;
  const stopEdgeScroll = (): void => {
    if (edgeScrollTimer !== null) window.clearInterval(edgeScrollTimer);
    edgeScrollTimer = null;
    edgeScrollStep = 0;
  };
  const clearTouchHandles = (): void => {
    touchRange = null;
    handleFixedAnchor = null;
    stopEdgeScroll();
    cancelPulseSelection(host);
    setTouchHandles(null);
  };
  const syncTouchHandles = (): void => {
    const surface = host.parentElement;
    if (!surface || !terminalScreen(term).hasSelection()) {
      setTouchHandles(null);
      return;
    }
    const boxes = Array.from(host.querySelectorAll<HTMLElement>(".xterm-selection div"), (node) => node.getBoundingClientRect());
    setTouchHandles(computeHandleRects(boxes, surface.getBoundingClientRect()));
  };
  const selectionCurrent = (): boolean => !m.disposed && !chatViewRef.current && !fold.active
    && viewRef.current.changes === touchView && m.outputGeneration === touchGeneration;
  const stopSelectionHold = (): void => {
    if (selectionHold === null) return;
    window.clearTimeout(selectionHold);
    selectionHold = null;
    terminalTouchSelections.delete(selectionSurface);
  };
  const touchCellAt = (point: { clientX: number; clientY: number }): Cell => {
    const screen = terminalScreen(term);
    let row: number;
    let col: number;
    const scroller = term.nativeScrollActive ? term.element?.querySelector<HTMLElement>(".ghostty-text") : null;
    if (scroller && term.rows > 0 && term.cols > 0) {
      const rect = scroller.getBoundingClientRect();
      const cellW = rect.width / term.cols;
      const cellH = rect.height / term.rows;
      col = cellW > 0 ? Math.max(0, Math.min(term.cols - 1, Math.floor((point.clientX - rect.left) / cellW))) : 0;
      row = cellH > 0
        ? Math.max(0, Math.min(screen.baseY + term.rows - 1, Math.floor((point.clientY - rect.top + scroller.scrollTop) / cellH)))
        : screen.viewportY;
    } else {
      const cell = cellAt(point).cell;
      row = cell.row + screen.viewportY;
      col = cell.col;
    }
    if (col > 0 && screen.getLine(row)?.getCell(col)?.getWidth() === 0) col -= 1;
    return { row, col };
  };
  const paintTouchRange = (range: TouchSelectionRange): void => {
    touchRange = range;
    const width = terminalScreen(term).getLine(range.end.row)?.getCell(range.end.col)?.getWidth() === 2 ? 2 : 1;
    term.select(range.start.col, range.start.row, touchSelectionLength(range, term.cols, width));
    syncTouchHandles();
  };
  const paintTouchSelection = (anchor: TouchSelectionRange | Cell, point: { clientX: number; clientY: number }): void => {
    paintTouchRange(extendTouchRange(anchor, touchCellAt(point)));
  };
  const updateEdgeScroll = (clientY: number, onStep: () => void): void => {
    const delta = touchScrollState().ownHistory ? edgeScrollDelta(clientY, host.getBoundingClientRect(), cellHeight()) : 0;
    if (delta === 0) {
      stopEdgeScroll();
      return;
    }
    edgeScrollStep = delta;
    if (edgeScrollTimer !== null) return;
    edgeScrollTimer = window.setInterval(() => {
      if (!selectionCurrent() || !touchScrollState().ownHistory || edgeScrollStep === 0) {
        stopEdgeScroll();
        return;
      }
      term.scrollPixels(edgeScrollStep);
      onStep();
    }, 60);
  };
  const commitTouchSelection = (): void => {
    const text = visibleSelection();
    if (!text) {
      clearTouchHandles();
      setSelectionQuote(null);
      return;
    }
    m.copiedText = text;
    syncTouchHandles();
    if (touchPane !== null) setSelectionQuote({ pane: touchPane, text, range: null, action: "copy" });
    if (!copyOnSelect()) return;
    const view = touchView;
    void copyText(text).then((copied) => {
      if (!m.disposed && viewRef.current.changes === view) {
        if (copied) pulseSelection(host);
        noteClipboard(copied ? "copied to clipboard" : "clipboard write blocked by the browser");
      }
    });
  };
  const stopTouchScroll = (): void => {
    touchFling.cancel();
    delete host.dataset.touchFling;
    touchPacer.cancel();
  };
  let pinchStroke = false;
  let pinchStatusFrame: number | null = null;
  const spread = (a: Touch, b: Touch): number => Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
  const hidePinchBadge = (): void => {
    if (pinchBadgeRef.current) pinchBadgeRef.current.hidden = true;
  };
  const applyLiveFont = (size: number): void => {
    if (baseFontRef.current === size) return;
    baseFontRef.current = size;
    term.options.fontSize = size;
    fitLineHeight(term);
    if (adopted() || chatViewRef.current) {
      if (adopted()) fold.sync();
      return;
    }
    try {
      fit.fit();
      fitted();
    } catch {
      return;
    }
  };
  const finishPinch = (save: boolean): void => {
    const finished = m.pinch;
    pinchingRef.current = false;
    if (finished && (!save || finished.size === finished.startSize)) applyLiveFont(m.settingFontSize());
    m.pinch = null;
    const current = paneRef.current;
    if (m.pinchWatchPending && current && releasedRef.current && watchingRef.current) socket.watch(current, term.cols, term.rows);
    m.pinchWatchPending = false;
    if (finished && !(save && finished.size !== finished.startSize) && (term.cols !== finished.startCols || term.rows !== finished.startRows)
        && current && inUse() && !adopted() && !chatViewRef.current && sizesPty()) socket.resize(current, term.cols, term.rows, true);
    if (finished && save && finished.size !== finished.startSize) {
      // a pinch can end after the pane went behind a sibling of its split: it saves the size, sizing no pty
      if (current && inUse() && !adopted() && !chatViewRef.current && sizesPty()) socket.resize(current, term.cols, term.rows, true);
      updateSettings({ terminalFontSize: finished.size });
      const t = tRef.current; // the language of now, not of the attach
      if (pinchStatusFrame !== null) cancelAnimationFrame(pinchStatusFrame);
      if (pinchStatusRef.current) pinchStatusRef.current.textContent = "";
      pinchStatusFrame = requestAnimationFrame(() => {
        pinchStatusFrame = null;
        if (pinchStatusRef.current) pinchStatusRef.current.textContent = t("Terminal text size {px} px", { px: finished.size });
      });
    }
    hidePinchBadge();
  };
  const claimTerminalTouch = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  // Browsers deliver a touch's subsequent move/end events only to the node it landed on, even
  // after streaming output redraws and detaches that node from `host` so events stop bubbling.
  // Follow each touched child node directly and forward only once it is detached from `host`.
  const isTouchEvent = (event: Event): event is TouchEvent => "touches" in event;
  const touchedTargets = new Set<EventTarget>();
  const onDetachedTouchMove = (event: Event): void => {
    if (isTouchEvent(event) && event.currentTarget instanceof Node && !host.contains(event.currentTarget)) {
      onTouchMove(event);
    }
  };
  const onDetachedTouchEnd = (event: Event): void => {
    if (isTouchEvent(event) && event.currentTarget instanceof Node && !host.contains(event.currentTarget)) {
      onTouchEnd(event);
    }
    if (!isTouchEvent(event) || event.touches.length === 0) releaseTouchedTargets();
  };
  const followTouchTarget = (target: EventTarget | null): void => {
    if (!(target instanceof Node) || target === host || touchedTargets.has(target)) return;
    touchedTargets.add(target);
    target.addEventListener("touchmove", onDetachedTouchMove, { passive: false });
    target.addEventListener("touchend", onDetachedTouchEnd, { passive: false });
    target.addEventListener("touchcancel", onDetachedTouchEnd, { passive: false });
  };
  const releaseTouchedTargets = (): void => {
    for (const target of touchedTargets) {
      target.removeEventListener("touchmove", onDetachedTouchMove);
      target.removeEventListener("touchend", onDetachedTouchEnd);
      target.removeEventListener("touchcancel", onDetachedTouchEnd);
    }
    touchedTargets.clear();
  };
  const onTouchStart = (event: TouchEvent): void => {
    if (chatViewRef.current) return;
    if (event.touches.length === 1) releaseTouchedTargets();
    followTouchTarget(event.target);
    // the touch that stops a glide only stops it, as on a native scroll view: no click, focus or mouse report.
    // It is taken at its start, never at its end: Chrome on Android raises the keyboard of a focused field
    // (the terminal's, left focused when Back put the keyboard away) for every touchend a page handles
    if (touchFling.active) event.preventDefault();
    cancelTouchRef.current();
    if (event.touches.length === 1 && pinchStroke) {
      finishPinch(false);
      pinchStroke = false;
    }
    if (pinchStroke) {
      claimTerminalTouch(event);
      return;
    }
    if (event.touches.length >= 2) {
      if (pinchStatusFrame !== null) cancelAnimationFrame(pinchStatusFrame);
      pinchStatusFrame = null;
      tracking = false;
      pinchStroke = true;
      claimTerminalTouch(event);
      const a = event.touches[0];
      const b = event.touches[1];
      if (event.touches.length !== 2 || !a || !b ||
          !host.contains(a.target as Node) || !host.contains(b.target as Node) ||
          spread(a, b) <= 0) return;
      const startSize = baseFontRef.current;
      m.pinch = { first: a.identifier, second: b.identifier, startSize, startDistance: spread(a, b), size: startSize, startCols: term.cols, startRows: term.rows };
      pinchingRef.current = true;
      if (pinchBadgeRef.current) {
        pinchBadgeRef.current.textContent = `${startSize}px`;
        pinchBadgeRef.current.hidden = false;
      }
      return;
    }
    tracking = event.touches.length === 1;
    touchPixels = 0;
    touchTravel = 0;
    touchVelocity.reset();
    const first = event.touches[0];
    if (tracking && first) {
      touchX = first.clientX;
      touchY = first.clientY;
      touchVelocity.add(event.timeStamp, 0);
      touchPane = paneRef.current;
      touchGeneration = m.outputGeneration;
      touchView = viewRef.current.changes;
      touchMode = touchScrollMode();
      const screen = term.element?.querySelector(".xterm-screen");
      if (!fold.active && event.target instanceof Node && screen?.contains(event.target)) {
        const viewport = terminalScreen(term).viewportY;
        const holdScrollTop = term.nativeScrollActive ? (term.element?.querySelector<HTMLElement>(".ghostty-text")?.scrollTop ?? 0) : 0;
        // a stationary long press starts a selection instead of a scroll, as in Termux
        selectionHold = window.setTimeout(() => {
          stopSelectionHold();
          const scroller = term.nativeScrollActive ? term.element?.querySelector<HTMLElement>(".ghostty-text") : null;
          if (!tracking || !selectionCurrent() || terminalScreen(term).viewportY !== viewport
            || (scroller && Math.abs(scroller.scrollTop - holdScrollTop) > 1)) return;
          tracking = false;
          stopTouchScroll();
          m.copiedText = null;
          m.selectionGeneration++;
          setSelectionQuote(null);
          touchAnchor = touchWord(terminalScreen(term).active(), term.cols, term.options.wordSeparator, touchCellAt(first));
          terminalTouchSelections.set(selectionSurface, "selecting");
          paintTouchRange(touchAnchor);
        }, 450);
        terminalTouchSelections.set(selectionSurface, stopSelectionHold);
      }
    }
  };
  const touchScrollState = () => {
    const alternate = term.isAlternate;
    const mouse = term.mouseTrackingMode;
    const mirror = scrollableMirror();
    const omo = wheelStateRef.current.omoQuestion;
    const agent = agentRef.current;
    // A herdr attach always reports a fullscreen mouse target. When herdr has no history
    // it forwards the wheel to Codex, which scrolls one row per report.
    const appScroll = socket.hasTerminalHistory() || (agent === "codex" && m.deps.emptyHistoryRef.current);
    const route: "line-api" | "app-wheel" | "wheel" = mirror || omo || host.hasAttribute("data-reading")
      ? "line-api"
      : oneRowWheel(agent, appScroll, alternate, mouse)
        ? "app-wheel"
        : "wheel";
    const ownHistory = (term.options.scrollback ?? 0) > 0 && !alternate && mouse === "none" && !mirror && !omo;
    const pane = paneRef.current;
    const stretch = ownHistory || pane === null ? "" : socket.inputStretch(pane);
    return {
      route,
      mode: `${route}:${alternate}:${mouse}:${agent === "codex"}:${stretch}`,
      ownHistory,
    };
  };
  const touchScrollRoute = (): "line-api" | "app-wheel" | "wheel" => touchScrollState().route;
  const touchStepPixels = (route = touchScrollRoute()): number =>
    cellHeight() * (route === "app-wheel" ? 1 : HERDR_MOUSE_SCROLL_LINES);
  // everything that decides where a swipe's travel goes: a program that switches its screen or
  // mouse mode mid-swipe gets none of the travel or queued reports meant for the mode before
  const touchScrollMode = (): string => touchScrollState().mode;
  const onTouchMove = (event: TouchEvent): void => {
    if (!pinchStroke && event.touches.length > 1) {
      cancelTouchRef.current();
      pinchStroke = true;
    }
    if (pinchStroke) {
      claimTerminalTouch(event);
      if (m.pinch && event.touches.length === 2) {
        let first: Touch | undefined;
        let second: Touch | undefined;
        for (let i = 0; i < event.touches.length; i++) {
          const touch = event.touches[i]!;
          if (touch.identifier === m.pinch.first) first = touch;
          if (touch.identifier === m.pinch.second) second = touch;
        }
        if (first && second) {
          const size = pinchFontSize(m.pinch.startSize, m.pinch.startDistance, spread(first, second));
          if (size !== m.pinch.size) {
            m.pinch.size = size;
            applyLiveFont(size);
            if (pinchBadgeRef.current) pinchBadgeRef.current.textContent = `${size}px`;
          }
        }
      }
      return;
    }
    const first = event.touches[0];
    if (event.touches.length !== 1 || !first) return;
    if (touchAnchor !== null) {
      claimTerminalTouch(event);
      if (selectionCurrent()) {
        lastTouchPoint = { clientX: first.clientX, clientY: first.clientY };
        paintTouchSelection(touchAnchor, first);
        updateEdgeScroll(first.clientY, () => {
          if (touchAnchor && lastTouchPoint && selectionCurrent()) paintTouchSelection(touchAnchor, lastTouchPoint);
        });
      } else cancelTouchRef.current();
      return;
    }
    if (!tracking) return;
    if (chatViewRef.current) {
      cancelTouchRef.current();
      return;
    }
    if (usesNativeScroll()) {
      if (selectionHold !== null && Math.hypot(first.clientX - touchX, first.clientY - touchY) >= FLING_SLOP_PX) stopSelectionHold();
      return;
    }
    event.preventDefault();
    // Small movement while the hold is pending is neither a scroll nor a selection.
    if (selectionHold !== null && Math.hypot(first.clientX - touchX, first.clientY - touchY) < FLING_SLOP_PX) return;
    stopSelectionHold();
    const delta = touchY - first.clientY;
    const across = touchX - first.clientX;
    touchX = first.clientX;
    touchY = first.clientY;
    const interactiveWide = interactiveAdopted();
    const edged = scrollableMirror() || interactiveWide || (fold.active && !adopted());
    if ((adopted() || fold.active) && (!edged || canPanTerminalGrid(host, delta)
      || (!fold.active && Math.abs(across) > Math.abs(delta) && host.scrollWidth > host.clientWidth + 1))) {
      touchPixels = 0;
      touchTravel = 0;
      touchVelocity.reset();
      stopTouchScroll();
      m.panned = true;
      host.scrollBy(fold.active ? 0 : across, delta);
      return;
    }
    if ((scrollableMirror() || interactiveWide) && !fold.active && across !== 0) host.scrollBy(across, 0);
    const state = touchScrollState();
    if (state.mode !== touchMode || (!state.ownHistory && (touchPane === null || !socket.canInput(touchPane)))) {
      touchMode = state.mode;
      touchPixels = 0;
      touchTravel = 0;
      touchVelocity.reset();
      touchVelocity.add(event.timeStamp, 0);
      return;
    }
    touchTravel += delta;
    touchVelocity.add(event.timeStamp, touchTravel);
    if (state.ownHistory) {
      term.scrollPixels(delta);
      return;
    }
    const { steps, rest } = wheelSteps(touchPixels + delta, touchStepPixels(state.route));
    touchPixels = rest;
    sendTouchWheels(steps);
  };
  const sendTouchWheels = (steps: number): void => {
    if (steps === 0) return;
    const route = touchScrollRoute();
    const mode = touchScrollMode();
    if (route === "line-api") {
      lineScroll.current?.(-steps * HERDR_MOUSE_SCROLL_LINES, "touch");
      return;
    }
    const target = term.element ?? host;
    // Drop the rest of a queued swipe if its pane, attach, input role or scroll mode changes.
    const pane = paneRef.current;
    if (pane === null || !socket.canInput(pane)) return;
    const generation = m.outputGeneration;
    const clientX = touchX;
    // Codex ignores wheels over its top bar, pinned prompt header and composer. Recompute the
    // transcript band from the live screen as each queued report emits so wrapped headers,
    // composer redraws, and scrolled adopted/folded views stay inside the scrollable region;
    // drop any report when no transcript fits.
    const codexAppWheel = route === "app-wheel" && agentRef.current === "codex";
    const resolveClientY = (): number | null => {
      if (!codexAppWheel) return touchY;
      const codexRow = codexTranscriptRow(term.rows, terminalScreen(term).active());
      if (codexRow === null) return null;
      const screen = target.querySelector(".xterm-screen")?.getBoundingClientRect();
      return screen && term.rows > 0
        ? screen.top + (codexRow + 0.5) * screen.height / term.rows
        : touchY;
    };
    if (codexAppWheel && resolveClientY() === null) return;
    touchPacer.push(steps, {
      allowed: () => !m.disposed && paneRef.current === pane && generation === m.outputGeneration
        && !chatViewRef.current && !observeRef.current && !heldRef.current && !releasedRef.current && (!adopted() || interactiveAdopted()) && socket.canInput(pane)
        && mode === touchScrollMode(),
      emit: (sign) => {
        const clientY = resolveClientY();
        if (clientY === null) return;
        m.touchWheelDispatching = true;
        try {
          target.dispatchEvent(new WheelEvent("wheel", {
            bubbles: true, cancelable: true, deltaY: sign, deltaMode: WheelEvent.DOM_DELTA_LINE, clientX, clientY,
          }));
        } finally {
          m.touchWheelDispatching = false;
        }
      },
    });
    if (touchPacer.dropped > 0) host.dataset.touchWheelDropped = String(touchPacer.dropped);
  };
  const onTouchEnd = (event: TouchEvent): void => {
    if (event.touches.length === 0) releaseTouchedTargets();
    stopSelectionHold();
    if (touchAnchor !== null) {
      claimTerminalTouch(event);
      stopEdgeScroll();
      if (event.type !== "touchend" || !selectionCurrent()) {
        cancelTouchRef.current();
        return;
      }
      touchAnchor = null;
      terminalTouchSelections.delete(selectionSurface);
      commitTouchSelection();
      return;
    }
    if (!usesNativeScroll() && tracking && event.type === "touchend" && !pinchStroke && (!adopted() || scrollableMirror() || interactiveAdopted()) && touchMode === touchScrollMode()) {
      const velocity = touchVelocity.release(event.timeStamp);
      const pane = touchPane;
      const generation = touchGeneration;
      const view = touchView;
      let left = touchPixels;
      const mode = touchMode;
      const route = touchScrollRoute();
      // a one-row step's slow tail is a string of isolated one-row jumps, so that glide stops
      // early; herdr's three-row step keeps its whole glide and its last half step
      const oneRow = route === "app-wheel";
      const stopVelocity = oneRow ? touchStepPixels(route) / TOUCH_GLIDE_STEP_INTERVAL_MS : undefined;
      let glided = false;
      // the glide belongs to the pane and attach the touch began on: a switch, a lost attach or a
      // role change, even one before the lift, stops it, as they drop the swipe's queued reports
      // (sendTouchWheels' pacer checks them too)
      const current = (): boolean => !m.disposed && pane !== null && paneRef.current === pane && generation === m.outputGeneration
        && viewRef.current.changes === view && !chatViewRef.current
        && !observeRef.current && !heldRef.current && !releasedRef.current && (!adopted() || scrollableMirror() || interactiveAdopted()) && socket.canInput(pane);
      host.dataset.touchFling = "";
      touchFling.start(velocity, (pixels) => {
        const state = touchScrollState();
        if (!current() || mode !== state.mode) {
          delete host.dataset.touchFling;
          return false;
        }
        if (state.ownHistory) {
          term.scrollPixels(pixels);
          return true;
        }
        if (pixels !== 0) glided = true;
        const { steps, rest } = wheelSteps(left + pixels, touchStepPixels(route));
        left = rest;
        sendTouchWheels(steps);
        return true;
      }, () => {
        delete host.dataset.touchFling;
        // Round the finger's release as before, but do not tack one late report on
        // to a completed glide: terminal motion can only land on discrete steps.
        if (current() && mode === touchScrollMode() && !(oneRow && glided)) sendTouchWheels(finalStep(left, touchStepPixels(route)));
      }, stopVelocity);
    }
    touchPixels = 0;
    tracking = false;
    if (!pinchStroke) return;
    claimTerminalTouch(event);
    if (event.type === "touchcancel" || event.touches.length < 2) finishPinch(event.type === "touchend");
    if (event.touches.length === 0) pinchStroke = false;
  };
  const onTouchContextMenu = (event: MouseEvent): void => {
    if (selectionHold !== null || touchAnchor !== null) claimTerminalTouch(event);
  };
  const onTouchClaimed = (): void => cancelTouchRef.current();
  // Safari zooms inside an overflow region (xterm's viewport) despite touch-action: none
  const onGesture = (event: Event): void => { if (!chatViewRef.current) event.preventDefault(); };
  // a finger landing anywhere else on the page (a second one beside the swipe too) never reaches
  // the host's listener: it ends the swipe all the same
  const onPageTouchStart = (event: TouchEvent): void => {
    if (event.target instanceof Element && event.target.closest(".terminal-selection-handle, .terminal-quote, .terminal-select-trigger")) return;
    if (event.touches.length > 1 || !(event.target instanceof Node && host.contains(event.target))) cancelTouchRef.current();
  };
  const attach = (): void => {
    touchHandleDragRef.current = (edge, phase, point) => {
      if (phase === "start") {
        if (!touchRange || !selectionCurrent()) return;
        stopTouchScroll();
        stopSelectionHold();
        handleFixedAnchor = edge === "start" ? touchRange.end : touchRange.start;
        setSelectionQuote(null);
        terminalTouchSelections.set(selectionSurface, "selecting");
        return;
      }
      if (phase === "move") {
        if (!handleFixedAnchor || !point || !selectionCurrent()) {
          stopEdgeScroll();
          return;
        }
        lastTouchPoint = point;
        paintTouchSelection(handleFixedAnchor, point);
        updateEdgeScroll(point.clientY, () => {
          if (handleFixedAnchor && lastTouchPoint && selectionCurrent()) paintTouchSelection(handleFixedAnchor, lastTouchPoint);
        });
        return;
      }
      stopEdgeScroll();
      terminalTouchSelections.delete(selectionSurface);
      if (phase === "end" && handleFixedAnchor && selectionCurrent()) {
        handleFixedAnchor = null;
        commitTouchSelection();
        return;
      }
      if (handleFixedAnchor) cancelTouchRef.current();
    };
    captureNativeSelectTextRef.current = () => {
      const screen = terminalScreen(term);
      // The sheet opens at its bottom. Keep the selected viewport there, not the live tail below it.
      const endRow = Math.max(touchRange?.end.row ?? 0, screen.viewportY + term.rows - 1);
      return extractNativeSelectText(screen, term.cols, { endRow, agent: agentRef.current !== null, assistantTexts: saidNow() });
    };
    cancelTouchRef.current = () => {
      stopTouchScroll();
      stopSelectionHold();
      const hadSelection = touchAnchor !== null || touchRange !== null;
      touchAnchor = null;
      clearTouchHandles();
      if (hadSelection) term.clearSelection();
      terminalTouchSelections.delete(selectionSurface);
      touchPixels = 0;
      tracking = false;
    };
    host.addEventListener(TOUCH_STROKE_CLAIMED, onTouchClaimed, { capture: true, passive: true });
    host.addEventListener("contextmenu", onTouchContextMenu, { capture: true });
    host.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    document.addEventListener("touchstart", onPageTouchStart, { capture: true, passive: true });
    host.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    host.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
    host.addEventListener("touchcancel", onTouchEnd, { capture: true, passive: false });
    host.addEventListener("gesturestart", onGesture, { passive: false });
    host.addEventListener("gesturechange", onGesture, { passive: false });
  };
  const detach = (): void => {
    host.removeEventListener("touchstart", onTouchStart, { capture: true });
    document.removeEventListener("touchstart", onPageTouchStart, { capture: true });
    host.removeEventListener("touchmove", onTouchMove, { capture: true });
    host.removeEventListener("touchend", onTouchEnd, { capture: true });
    host.removeEventListener("touchcancel", onTouchEnd, { capture: true });
    host.removeEventListener(TOUCH_STROKE_CLAIMED, onTouchClaimed, { capture: true });
    host.removeEventListener("contextmenu", onTouchContextMenu, { capture: true });
    cancelTouchRef.current();
    releaseTouchedTargets();
    touchFling.dispose();
    touchPacer.dispose();
    cancelTouchRef.current = () => undefined;
    host.removeEventListener("gesturestart", onGesture);
    host.removeEventListener("gesturechange", onGesture);
    finishPinch(false);
    if (pinchStatusFrame !== null) cancelAnimationFrame(pinchStatusFrame);
    touchHandleDragRef.current = null;
    captureNativeSelectTextRef.current = null;
    clearTouchHandles();
  };
  return { attach, detach, clearTouchHandles };
}
