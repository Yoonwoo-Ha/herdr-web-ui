import { fetchPaneConversation, fetchPaneScroll, fetchPaneSelection, scrollPane } from "./api.ts";
import { copyText, hasNativeClipboardWrite } from "../../../../next/bridge/lib/clipboard.ts";
import { cancelPulseSelection, pulseSelection } from "./copyPulse.ts";
import { unwrapAgentRows } from "../../../../packages/terminal/agentCopy.ts";
import { trimCopiedText } from "../../../../packages/terminal/trimCopiedText.ts";
import { wheelSteps } from "../../../../packages/terminal/wheelSteps.ts";
import { terminalScreen } from "../../../../packages/terminal/terminalScreen.ts";
import { copyOnSelect } from "./herdrUi.ts";
import type { TerminalMount, Cell, Disposable } from "./terminalMountContext.ts";

/**
 * The mouse's selection and copy, made inside the terminal mount's effect: a left drag selects as herdr's TUI does, through
 * herdr's history when it outlives the screen, and letting go copies herdr's own text for it; a press let go in place is a
 * click for the program. Ctrl+C, Copy and the copy event take the whole selection too.
 */
export function createMouseSelection(m: TerminalMount) {
  const { host, term, viewRef, cancelCopy, reserveCopy, mayReserveCopy, clearTouchHandles, isMac } = m;
  const { agentRef, cancelTouchRef, machineId, noteClipboard, observeRef, codexDragRef, paneRef, setSelectionQuote, socketRef, tRef } = m.deps;
  let selectionChange: Disposable | null = null;
  let said: { pane: string; texts: readonly string[] } | null = null;
  const readSaid = (pane: string): Promise<readonly string[]> => fetchPaneConversation(pane, machineId).then((answer) => {
    const texts = answer.source === "scrollback" ? [] : answer.turns.flatMap((turn) => turn.role === "assistant"
      ? turn.parts.flatMap((part) => part.kind === "text" ? [part.text] : []) : []);
    said = { pane, texts };
    return texts;
  }, () => []);
  const saidNow = (): readonly string[] => said !== null && said.pane === paneRef.current ? said.texts : [];
  const asCopied = (text: string, firstCol: number, texts: readonly string[]): string =>
    trimCopiedText(agentRef.current ? unwrapAgentRows(text, term.cols, firstCol, texts) : text);
  const visibleSelection = (): string => asCopied(terminalScreen(term).getSelection(), terminalScreen(term).getSelectionPosition()?.start.x ?? 0, saidNow());
  // Run after xterm's own copy listener, including for Cmd+C and context-menu
  // Copy. Its buffer contains only the visible part of a scrolled selection.
  let awaitedText: { generation: number; text: Promise<string>; scrolled: boolean; reserved: boolean } | null = null;
  // An explicit copy made before herdr's text arrived writes that text when it does, reserved in
  // this gesture: the copy's own clearing of the selection must not leave the visible rows alone.
  const reserveAwaitedText = (): void => {
    const awaited = awaitedText;
    if (!awaited || awaited.reserved || awaited.generation !== m.selectionGeneration) return;
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return;
    awaited.reserved = true;
    const view = viewRef.current.changes;
    const left = (): boolean => m.disposed || viewRef.current.changes !== view;
    const blob = awaited.text.then((value) => {
      // left before herdr answered: this copy is cancelled, and the clipboard keeps the rows native copy took
      if (left()) throw new Error("left the pane");
      return new Blob([value], { type: "text/plain" });
    });
    void navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]).catch(() => {
      if (!left() && awaited.scrolled) noteClipboard(awaited.generation === m.selectionGeneration ? "copied the visible part; Copy or Ctrl+C copies the whole selection" : "clipboard write blocked by the browser");
    });
  };
  const onCopy = (event: ClipboardEvent): void => {
    if (!terminalScreen(term).hasSelection() || m.copiedText === null || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", m.copiedText);
    event.preventDefault();
    pulseSelection(host);
    reserveAwaitedText();
  };
  const copySelection = (): void => {
    const text = m.copiedText ?? visibleSelection();
    if (!text) return;
    if (hasNativeClipboardWrite()) {
      void copyText(text).then((copied) => {
        if (!m.disposed) {
          if (copied) pulseSelection(host);
          noteClipboard(copied ? "copied to clipboard" : "clipboard write blocked by the browser");
        }
      });
      return;
    }
    reserveAwaitedText();
    // Native copy still works in a user gesture when a Chromium/PWA site has
    // denied the async clipboard permission, or plain HTTP has no clipboard API.
    if (document.execCommand("copy")) {
      pulseSelection(host);
      noteClipboard("copied to clipboard");
      return;
    }
    if (!navigator.clipboard) {
      noteClipboard("clipboard write blocked by the browser");
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => { if (!m.disposed) { pulseSelection(host); noteClipboard("copied to clipboard"); } },
      () => { if (!m.disposed) noteClipboard("clipboard write blocked by the browser"); },
    );
  };

  // herdr's attach stream turns mouse reporting on, so xterm hands every click to the
  // pty and selects only with Shift (Option on macOS) held. Selection lives in herdr's
  // own TUI client, not in `herdr terminal attach`, so a left drag here selects as if the
  // modifier were held, and letting go copies, as the herdr TUI does; a press let go in
  // place is a click and goes to the program (forwardClick).
  //
  // xterm keeps no scrollback (herdr owns it), so a drag that outlives one screen is
  // tracked in herdr's history rows: a wheel, or dragging past the top or bottom edge,
  // scrolls the pane through the API, the highlight is repainted over the visible part,
  // and letting go copies herdr's own text for the range, soft-wrapped lines joined.
  // Without the API (plain HTTP, observe mode, an older remote bridge, a failed read)
  // only the visible selection is copied, as xterm has it.
  interface Drag {
    pane: string;
    anchor: Cell;
    cursor: Cell;
    top: number | null;
    anchorRow: number;
    offset: number;
    maxOffset: number;
    scrolled: boolean;
    edge: -1 | 0 | 1;
    wheelPixels: number;
    sentOffset: number;
    sending: boolean;
    click: ClickKeys | null;
    said: Promise<readonly string[]> | null;
  }
  interface ClickKeys { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }
  let drag: Drag | null = null;
  let edgeTimer: number | null = null;
  const cellAt = (event: { clientX: number; clientY: number }): { cell: Cell; edge: -1 | 0 | 1 } => {
    const rect = (term.element?.querySelector(".xterm-screen") ?? host).getBoundingClientRect();
    const col = Math.floor((event.clientX - rect.left) / (rect.width / term.cols));
    const row = Math.floor((event.clientY - rect.top) / (rect.height / term.rows));
    return {
      cell: { row: Math.max(0, Math.min(term.rows - 1, row)), col: Math.max(0, Math.min(term.cols - 1, col)) },
      edge: row < 0 ? -1 : row >= term.rows ? 1 : 0,
    };
  };
  const ordered = (a: Cell, b: Cell): [Cell, Cell] =>
    a.row < b.row || (a.row === b.row && a.col <= b.col) ? [a, b] : [b, a];
  const historyRange = (d: Drag): [Cell, Cell] =>
    ordered({ row: d.anchorRow, col: d.anchor.col }, { row: d.top! + d.cursor.row, col: d.cursor.col });
  const repaint = (d: Drag): void => {
    const [start, end] = historyRange(d);
    const first = d.top!;
    const last = first + term.rows - 1;
    if (end.row < first || start.row > last) {
      term.clearSelection();
      return;
    }
    const from = start.row < first ? { row: 0, col: 0 } : { row: start.row - first, col: start.col };
    const to = end.row > last ? { row: term.rows - 1, col: term.cols - 1 } : { row: end.row - first, col: end.col };
    term.select(from.col, from.row, to.row * term.cols + to.col + 1 - (from.row * term.cols + from.col));
  };
  const sendScroll = (d: Drag): void => {
    if (d.sending || d.sentOffset === d.offset) return;
    d.sending = true;
    const target = d.offset;
    void scrollPane(d.pane, target, machineId).catch(() => {}).finally(() => {
      d.sending = false;
      d.sentOffset = target;
      sendScroll(d);
    });
  };
  const cellHeight = (): number =>
    (term.element?.querySelector(".xterm-screen")?.getBoundingClientRect().height ?? term.rows) / term.rows;
  const scrollDrag = (d: Drag, lines: number): void => {
    if (d.top === null) return;
    const offset = Math.max(0, Math.min(d.maxOffset, d.offset + lines));
    if (offset === d.offset) return;
    d.offset = offset;
    d.top = d.maxOffset - offset;
    d.scrolled = true;
    repaint(d);
    sendScroll(d);
  };
  const dragWheel = (event: WheelEvent): void => {
    const d = drag;
    if (!d || d.top === null) return;
    const lineHeight = cellHeight();
    const { steps: lines, rest } = wheelSteps(
      d.wheelPixels + (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * lineHeight : event.deltaY), lineHeight);
    d.wheelPixels = rest;
    if (lines === 0) return;
    scrollDrag(d, -lines);
  };
  const stopEdge = (): void => {
    if (edgeTimer !== null) window.clearInterval(edgeTimer);
    edgeTimer = null;
  };
  let programPress: { pane: string | null; cell: Cell; codex: boolean; moved: boolean } | null = null;
  const onMouseDown = (event: MouseEvent): void => {
    programPress = null;
    if (event.button !== 0 || !event.isTrusted) return;
    if ((event as MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities?.firesTouchEvents) return;
    if (!term.element?.contains(event.target as Node)) return;
    cancelCopy();
    // with reporting off xterm already selects on a plain drag; only the history tracking is ours
    const reporting = term.modes.mouseTrackingMode !== "none";
    const selecting = isMac ? event.altKey : event.shiftKey;
    const onLink = term.element?.querySelector(".xterm-screen")?.classList.contains("xterm-cursor-pointer") === true;
    // OpenCode reads the mouse and selects inside the panel a drag starts in, as in a native terminal
    // (#2362). Codex selects through the history of its alternate screen and scrolls it while a drag is
    // held past an edge, where Ovis's selection stops at the screen (#2384), but it copies only with OSC 52,
    // which herdr's attach drops: a device hands it the drag only by choice (Settings, codexDrag). A plain
    // press is the program's, drags included, as a click is, and it clears a selection made here. herdr
    // reports which agent runs, never a program's mouse mode, so this goes by the agent.
    const agent = agentRef.current;
    const selfSelecting = agent === "opencode" || (agent === "codex" && codexDragRef.current);
    if (reporting && selfSelecting && !event.shiftKey && !event.altKey && !onLink && !term.options.disableStdin) {
      term.clearSelection();
      programPress = { pane: paneRef.current, cell: cellAt(event).cell, codex: agent === "codex", moved: false };
      return;
    }
    const click: ClickKeys | null = reporting && !selecting && !onLink && !terminalScreen(term).hasSelection()
      ? { ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey } : null;
    if (reporting) Object.defineProperty(event, isMac ? "altKey" : "shiftKey", { value: true });
    m.copiedText = null;
    m.selectionGeneration++;
    setSelectionQuote(null);
    const pane = paneRef.current;
    const { cell } = cellAt(event);
    const d: Drag = {
      pane: pane ?? "", anchor: cell, cursor: cell, top: null, anchorRow: 0, offset: 0, maxOffset: 0,
      scrolled: false, edge: 0, wheelPixels: 0, sentOffset: 0, sending: false, click,
      said: pane && agentRef.current ? readSaid(pane) : null,
    };
    drag = d;
    // Local selection already spans the kept rows, including a drag beyond the viewport.
    if (!pane || !navigator.clipboard || observeRef.current || socketRef.current?.hasTerminalHistory()) return;
    void fetchPaneScroll(pane, machineId).then((scroll) => {
      if (!scroll || drag !== d || d.scrolled) return;
      d.offset = d.sentOffset = scroll.offset_from_bottom;
      d.maxOffset = scroll.max_offset_from_bottom;
      d.top = d.maxOffset - d.offset;
      d.anchorRow = d.top + d.anchor.row;
    }, () => {});
  };
  // capture on window: ahead of xterm's own document listener, which would repaint a
  // scrolled drag from its stale screen anchor
  const onMouseMove = (event: MouseEvent): void => {
    const d = drag;
    if (!d) {
      if (programPress && !programPress.moved && (event.buttons & 1) !== 0) {
        const { cell, edge } = cellAt(event);
        programPress.moved = edge !== 0 || cell.row !== programPress.cell.row || cell.col !== programPress.cell.col;
      }
      // With herdr's copy_on_select off the selection is kept to be copied: a buttonless move over
      // the grid would reach the program as a hover report, and xterm clears its selection on any
      // input. herdr reports no moves to a pane holding a selection either. Copying on, the first
      // move clears the copied highlight as herdr's does, so Ctrl+C interrupts again.
      if (event.buttons === 0 && !copyOnSelect() && terminalScreen(term).hasSelection() && term.element?.contains(event.target as Node)) event.stopPropagation();
      return;
    }
    const { cell, edge } = cellAt(event);
    const grid = term.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
    const beside = grid !== undefined && (event.clientX < grid.left || event.clientX >= grid.right);
    if (beside || edge !== 0 || cell.row !== d.anchor.row || cell.col !== d.anchor.col) d.click = null;
    d.cursor = edge < 0 ? { row: 0, col: 0 } : edge > 0 ? { row: term.rows - 1, col: term.cols - 1 } : cell;
    if (d.top === null) return;
    if (edge !== d.edge) {
      d.edge = edge;
      stopEdge();
      if (edge !== 0) edgeTimer = window.setInterval(() => scrollDrag(d, -d.edge), 60);
    }
    if (d.scrolled || edge !== 0) {
      event.stopPropagation();
      d.scrolled = true;
      repaint(d);
    }
  };
  // A press that became no selection was a click, and a program that reads the mouse (a
  // close button in Claude Code's diff, a TUI's menu) expects it: herdr's attach forwards
  // left clicks to it, as a phone's tap already showed (#621). The press and release are
  // replayed without the selection modifier so xterm encodes them in the reporting mode
  // herdr asked for; xterm sends nothing while stdin is disabled (observing, a held pane).
  const forwardClick = (event: MouseEvent, keys: ClickKeys): void => {
    const target = event.target;
    if (!(target instanceof Element) || !term.element?.contains(target)) return;
    const init = { ...keys, bubbles: true, cancelable: true, view: window, button: 0, detail: 1, clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY };
    target.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
    target.dispatchEvent(new MouseEvent("mouseup", { ...init, buttons: 0 }));
  };
  // a release outside the window never arrives: stop scrolling the shared pane
  const onBlur = (): void => {
    stopEdge();
    drag = null;
    programPress = null;
    cancelTouchRef.current();
  };
  const onMouseUp = (event: MouseEvent): void => {
    const d = drag;
    if (event.button !== 0) return;
    if (!d) {
      const press = programPress;
      programPress = null;
      if (press?.pane == null || press.pane !== paneRef.current) return;
      if (mayReserveCopy()) reserveCopy(press.pane);
      // Codex's drag made Codex's own selection: on herdr its copy never reaches this device, and Ovis
      // cannot quote what it cannot read, so the way that does both is said where the drag ended
      if (press.codex && press.moved && socketRef.current?.hasTerminalHistory() !== true) {
        const t = tRef.current; // the language of now, not of the attach
        noteClipboard(isMac ? t("Codex selected this: Option+drag copies or quotes it here") : t("Codex selected this: Shift+drag copies or quotes it here"));
      }
      return;
    }
    drag = null;
    stopEdge();
    // Window bubble runs after xterm's document listener, still inside the
    // release gesture. A timer here loses clipboard permission in some browsers.
    if (d.scrolled) repaint(d);
    const released = cellAt(event).cell;
    // released on the pane it was pressed on: a pane switched meanwhile gets no click of this press
    if (d.click && d.pane !== "" && d.pane === paneRef.current && !d.scrolled && !terminalScreen(term).hasSelection()
      && released.row === d.anchor.row && released.col === d.anchor.col) {
      forwardClick(event, d.click);
      if (mayReserveCopy()) reserveCopy(d.pane);
      return;
    }
    if (!terminalScreen(term).hasSelection()) return;
    const visibleText = visibleSelection();
    m.copiedText = visibleText;
    // herdr's copy_on_select: letting go copies, or only selects for Ctrl+C or Copy (herdr's text below either way)
    const autoCopy = copyOnSelect();
    if (autoCopy) copySelection();
    const generation = m.selectionGeneration;
    const current = (): boolean => !m.disposed && paneRef.current === d.pane && generation === m.selectionGeneration;
    if (d.pane !== "") setSelectionQuote({ pane: d.pane, text: visibleText, range: null });
    let range: [Cell, Cell] | null = null;
    if (d.scrolled) range = historyRange(d);
    else if (d.top !== null) {
      const position = terminalScreen(term).getSelectionPosition();
      if (position) {
        // xterm's end column is exclusive, herdr's inclusive
        const end = position.end.x > 0
          ? { row: d.top + position.end.y, col: position.end.x - 1 }
          : { row: d.top + position.end.y - 1, col: term.cols - 1 };
        range = [{ row: d.top + position.start.y, col: position.start.x }, end];
      }
    }
    if (!range) return;
    let fromHerdr = true;
    const start = range[0];
    const herdrText = fetchPaneSelection(d.pane, range[0], range[1], machineId).then(async (value) => asCopied(value, start.col, await (d.said ?? []))).catch(() => {
      if (current() && d.scrolled) noteClipboard("could not read the selection from herdr");
      fromHerdr = false;
      return visibleText;
    });
    const awaited = { generation, text: herdrText.then((value) => value || visibleText), scrolled: d.scrolled, reserved: false };
    awaitedText = awaited;
    const text = herdrText.then((value) => {
      if (!current()) throw new Error("selection changed");
      // A redraw can remove the range before herdr reads it. Keep what the user
      // actually selected instead of replacing a successful copy with nothing.
      m.copiedText = value || visibleText;
      setSelectionQuote({ pane: d.pane, text: m.copiedText, range: fromHerdr && value ? { start: range[0].row, end: range[1].row } : null });
      return m.copiedText;
    });
    void herdrText.then(() => { if (awaitedText === awaited) awaitedText = null; });
    if (!autoCopy) {
      void text.catch(() => {});
      return;
    }
    // Reserve the write NOW, supplying the server text when it arrives. Never
    // start a fresh clipboard write from a delayed response or an older drag.
    if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
      const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
      void blob.catch(() => {});
      void navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]).catch(() => {
        if (current() && d.scrolled) noteClipboard("copied the visible part; Copy or Ctrl+C copies the whole selection");
      });
    } else {
      // Native copy already captured the visible text; the full text stays
      // available for the next explicit Copy where delayed items are unsupported.
      void text.then(() => {
        if (current() && d.scrolled) noteClipboard("copied the visible part; Copy or Ctrl+C copies the whole selection");
      }, () => {});
    }
  };
  const attach = (): void => {
    host.addEventListener("copy", onCopy);
    selectionChange = term.onSelectionChange(() => {
      // a selection is the user's own copy: no program's copy fills the clipboard over it
      if (terminalScreen(term).hasSelection()) cancelCopy();
      else {
        cancelPulseSelection(host);
        m.copiedText = null;
        m.selectionGeneration++;
        setSelectionQuote(null);
        clearTouchHandles();
      }
    });
    host.addEventListener("mousedown", onMouseDown, { capture: true });
    window.addEventListener("mousemove", onMouseMove, { capture: true });
    window.addEventListener("blur", onBlur);
    window.addEventListener("mouseup", onMouseUp);
  };
  /** a wheel turned while a drag is held scrolls the drag through herdr's history: false when no drag is held */
  const wheel = (event: WheelEvent): boolean => {
    if (!drag) return false;
    dragWheel(event);
    return true;
  };
  const detach = (): void => {
    host.removeEventListener("mousedown", onMouseDown, { capture: true });
    window.removeEventListener("mousemove", onMouseMove, { capture: true });
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("mouseup", onMouseUp);
  };
  /** the copy listener and selection watch go after the link keys' listeners (the effect's cleanup order) */
  const detachCopy = (): void => {
    host.removeEventListener("copy", onCopy);
    stopEdge();
    selectionChange?.dispose();
  };
  return { attach, detach, detachCopy, wheel, saidNow, visibleSelection, copySelection, cellAt, cellHeight };
}
