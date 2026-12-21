import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import type { GhosttyTerminal } from "../lib/ghostty/terminal.ts";
import type { PaneFindResponse, PaneScrollInfo } from "../../../../packages/protocol/protocol.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import type { ViewportIntentGate } from "../lib/viewportIntent.ts";
import { ApiError } from "@ovis/sdk/host";
import { useT } from "../lib/i18n.ts";
import { PAGE_OVERLAP_ROWS, pageScrollDistance } from "../lib/pageScroll.ts";
import { SCROLL_POLL_BUSY_MS, SCROLL_POLL_SETTLE_MS, scrollPollDelay, validScroll, visibleFindRects, type FindCellRect } from "../lib/terminalViewport.ts";
import { GHOSTTY_VIEW_EVENT, VIEW_MOVED_EVENT, ghosttyRowsAbove } from "../lib/ghostty/viewMoved.ts";
import { localFindRects } from "../lib/paneFind.ts";
import { viewRows } from "../lib/terminalScreen.ts";
import "./TerminalViewportTools.css";

export interface TerminalSearchState { query: string; result: PaneFindResponse }
interface Box { left: number; top: number; width: number; height: number; cols: number; rows: number; anchorX: number; anchorY: number }
interface Props {
  viewportIntent: ViewportIntentGate;
  terminal: GhosttyTerminal | null;
  localHistory?: boolean;
  paneId: string;
  pageScroll?: { current: ((direction: -1 | 1) => void) | null } | undefined;
  emptyHistoryRef?: { current: boolean };
  lineScroll?: { current: ((lines: number, source?: "touch") => void) | null } | undefined;
  onApplicationPage?: (direction: -1 | 1) => void;
  /** A wheel over a screen herdr keeps no history for; true when the program took it. */
  onApplicationWheel?: (lines: number) => boolean;
  enabled: boolean;
  interactive: boolean;
  search: TerminalSearchState | null;
  onError(message: string): void;
}

const HELD_PAGE_MS = 1000;
const HELD_PAGE_RETURN_MS = 3 * HELD_PAGE_MS;

/**
 * Jump to bottom takes a touch at its start, so no click follows the tap onto the terminal the button leaves bare.
 * Its end stays unhandled: Chrome on Android raises the keyboard of a focused field (the terminal's, left focused when
 * Back put the keyboard away) for every touchend a page handles. React's own touchstart listener is passive.
 */
function claimTouchStart(node: HTMLButtonElement | null): (() => void) | undefined {
  if (!node) return undefined;
  const claim = (event: TouchEvent): void => { if (event.cancelable) event.preventDefault(); };
  node.addEventListener("touchstart", claim, { passive: false });
  return () => node.removeEventListener("touchstart", claim);
}

export function TerminalViewportTools({ viewportIntent, terminal, localHistory = false, paneId, pageScroll, lineScroll, emptyHistoryRef, onApplicationPage, onApplicationWheel, enabled, interactive, search, onError }: Props) {
  const t = useT();
  const api = useMachineApi();
  const layer = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState<PaneScrollInfo | null>(null);
  // read up in the history xterm keeps itself (a herdr-core server's `terminal-history`): herdr's metrics never see it
  const [localBack, setLocalBack] = useState(false);
  const scrollRef = useRef(scroll); scrollRef.current = scroll;
  const emptyHistory = !localHistory && enabled && interactive && validScroll(scroll) && scroll.max_offset_from_bottom === 0;
  useLayoutEffect(() => {
    if (!emptyHistoryRef || !emptyHistory) return;
    emptyHistoryRef.current = true;
    return () => { emptyHistoryRef.current = false; };
  }, [emptyHistoryRef, emptyHistory]);
  const [box, setBox] = useState<Box | null>(null);
  const [hits, setHits] = useState<FindCellRect[]>([]);
  const previewRef = useRef<number | null>(null);
  const searchRef = useRef(search); searchRef.current = search;
  const errorRef = useRef(onError); errorRef.current = onError;
  const refreshRef = useRef<() => void>(() => {});
  const writeRef = useRef<(offset: number) => void>(() => {});
  /** drops a swipe no read has applied yet, when something later supersedes it */
  const dropTouchRef = useRef<() => void>(() => {});
  // Old bridges ignore unknown request fields and would scroll on an automatic search.
  // Only a new explicit result advertises the no-jump range response contract.
  const query = !localHistory && interactive && search && Array.isArray(search.result.matches) && search.result.scroll !== undefined ? search.query : "";

  useEffect(() => {
    if (!terminal || !enabled) { setScroll(null); setLocalBack(false); setHits([]); previewRef.current = null; if (pageScroll) pageScroll.current = null; if (lineScroll) lineScroll.current = null; return; }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timerDue = 0;
    let pending = false;
    let writing = false;
    let desired: number | null = null;
    let dirty = false;
    let urgent = false;
    let idle = 0;
    // the last read was answered with no scroll position (herdr-core keeps none): output alone then reads at the follow pace
    let noScroll = false;
    let version = 0;
    let outputVersion = 0;
    // the output the current metrics were read after: a program leaving its alternate screen hands the
    // history back, and until the next read says so its zero-history metrics must not turn a page into
    // keys for the shell. A page asked for meanwhile waits for that read, briefly.
    let metricsOutput = -1;
    let metricsAt = 0;
    let outputAt = -Infinity, burstFrom = -Infinity;
    // the latest output that did not come right after a wheel we handed the program (its repaint): a program leaving
    // its screen. Wheel lines on zero-history metrics read before it wait for a read, as a page does.
    let programWheelAt = -Infinity, foreignOutput = -1;
    let gestureUntil = 0;
    let heldPage: { steps: number; at: number; strict: boolean } | null = null;
    let heldLines: { lines: number; touchLines: number; at: number } | null = null;
    let data: PaneFindResponse | null = null;
    let lastKey = "";
    const showing = () => document.visibilityState !== "hidden" && !!terminal.element?.getClientRects().length
      && getComputedStyle(terminal.element).visibility !== "hidden";
    // Echoes repaint on every key. Skip React updates when neither the jump button nor
    // the search overlay changed, including the common case with no search open.
    let wasBack: boolean | undefined;
    const showBack = (back: boolean) => {
      if (back !== wasBack) { wasBack = back; setLocalBack(back); }
    };
    const clearHits = () => {
      data = null;
      if (lastKey === "[]") return;
      lastKey = "[]";
      setHits((old) => old.length ? [] : old);
    };
    const screen = terminal.element?.querySelector<HTMLElement>(".xterm-screen") ?? null;
    // the rows drawn: libghostty's while it holds the screen
    const rows = () => viewRows(terminal);
    const mount = terminal.element?.parentElement;
    const paintBox = () => {
      if (!alive || !showing()) return;
      const parent = layer.current?.parentElement;
      if (!screen || !parent) return;
      const rect = screen.getBoundingClientRect(), outer = parent.getBoundingClientRect();
      const view = mount?.getBoundingClientRect();
      const right = Math.min(rect.right, outer.right, mount && view ? view.left + mount.clientLeft + mount.clientWidth : Infinity);
      const bottom = Math.min(rect.bottom, outer.bottom, mount && view ? view.top + mount.clientTop + mount.clientHeight : Infinity);
      const next = { left: rect.left - outer.left, top: rect.top - outer.top, width: rect.width, height: rect.height, cols: terminal.cols, rows: terminal.rows,
        anchorX: right - outer.left, anchorY: bottom - outer.top };
      setBox((old) => old && Object.keys(next).every((key) => old[key as keyof Box] === next[key as keyof Box]) ? old : next);
    };
    const paintHits = () => {
      if (!alive) return;
      const active = searchRef.current;
      if (localHistory && active && showing()) {
        // Fractional scroll offsets can change without crossing into another row.
        layer.current?.style.setProperty("--find-offset", `${terminal.scrollOffsetPixels}px`);
        const rectangles = localFindRects(terminal, active.result);
        const key = JSON.stringify(rectangles);
        if (key !== lastKey) { lastKey = key; setHits(rectangles); }
        return;
      }
      if (!active || !data) {
        if (lastKey !== "[]") { lastKey = "[]"; setHits((old) => old.length ? [] : old); }
        return;
      }
      if (!showing()) return;
      const matches = data?.matches ?? [];
      const nativeScroll = data?.scroll;
      // the rows drawn, read once a paint (each read of libghostty's is a row read from wasm)
      const buffer = rows();
      const rectangles = active && data && validScroll(nativeScroll) ? visibleFindRects(matches, nativeScroll, active.query, terminal.cols, terminal.rows,
        (row, col) => {
          const cell = buffer.getLine(buffer.viewportY + row)?.getCell(col);
          return cell ? { chars: cell.getChars(), width: cell.getWidth() } : undefined;
        }, active.result.match) : [];
      const key = JSON.stringify(rectangles);
      if (key !== lastKey) { lastKey = key; setHits((old) => old.length === 0 && rectangles.length === 0 ? old : rectangles); }
    };
    const paint = () => { paintBox(); paintHits(); };
    if (localHistory) {
      // The attach carries this viewer's history. Read the current viewport for each gesture, even
      // while a native touch fling is in progress. No shared viewport reads or writes.
      setScroll(null);
      const update = () => {
        const above = ghosttyRowsAbove(terminal);
        if (above === null) {
          const buffer = viewRows(terminal);
          showBack(buffer.viewportY < buffer.baseY);
        } else showBack(above > 0);
        paintHits();
      };
      const mayScroll = () => alive && interactive && !viewportIntent.isSearching() && showing();
      const page = (direction: -1 | 1) => {
        if (!mayScroll()) return;
        if (terminal.isAlternate) onApplicationPage?.(direction);
        else terminal.scrollLines(direction * pageScrollDistance(terminal.rows, 1, PAGE_OVERLAP_ROWS));
      };
      const lines = (amount: number) => {
        if (mayScroll() && !terminal.isAlternate) terminal.scrollLines(-amount);
      };
      if (pageScroll) pageScroll.current = page;
      if (lineScroll) lineScroll.current = lines;
      const native = screen?.querySelector(".ghostty-text");
      native?.addEventListener("scroll", paintHits, { passive: true });
      const scrolled = terminal.onScroll(update);
      const rendered = terminal.onRender(update);
      const resized = terminal.onResize(paint);
      const observer = new ResizeObserver(paint);
      if (layer.current?.parentElement) observer.observe(layer.current.parentElement);
      if (screen) observer.observe(screen);
      mount?.addEventListener("scroll", paint, { passive: true });
      document.addEventListener("visibilitychange", paint);
      refreshRef.current = paint;
      paintBox();
      update();
      return () => {
        alive = false;
        if (pageScroll?.current === page) pageScroll.current = null;
        if (lineScroll?.current === lines) lineScroll.current = null;
        scrolled.dispose(); rendered.dispose(); resized.dispose(); observer.disconnect();
        native?.removeEventListener("scroll", paintHits);
        layer.current?.style.removeProperty("--find-offset");
        mount?.removeEventListener("scroll", paint);
        document.removeEventListener("visibilitychange", paint);
        refreshRef.current = () => {};
      };
    }
    const schedule = (delay = 250) => {
      if (!alive || document.visibilityState === "hidden") return;
      const due = Date.now() + delay;
      if (timer !== null && timerDue <= due) return;
      if (timer !== null) clearTimeout(timer);
      timerDue = due;
      timer = setTimeout(() => { timer = null; void read(); }, delay);
    };
    const read = async () => {
      if (!alive) return;
      if (pending || writing) { dirty = true; return; }
      if (!showing()) { idle = 0; schedule(1000); return; }
      pending = true; dirty = false; urgent = false;
      const startedAt = Date.now();
      const revision = version;
      const output = outputVersion;
      const cols = terminal.cols, rows = terminal.rows;
      let readMetrics: PaneScrollInfo | null = null;
      try {
        let found: PaneFindResponse | null = null;
        if (query) {
          try { found = await api.findPane({ pane_id: paneId, query, direction: "forward", jump: false }); }
          catch { /* Moving output can invalidate search while its scroll metrics remain useful. */ }
        }
        const metrics = found?.scroll ?? await api.fetchPaneScroll(paneId);
        if (!alive || revision !== version || cols !== terminal.cols || rows !== terminal.rows) return;
        readMetrics = metrics;
        noScroll = metrics === null;
        setScroll((old) => validScroll(metrics) ? old && old.offset_from_bottom === metrics.offset_from_bottom && old.max_offset_from_bottom === metrics.max_offset_from_bottom && old.viewport_rows === metrics.viewport_rows ? old : metrics : null);
        if (validScroll(metrics)) {
          const last = scrollRef.current;
          if (last && (last.offset_from_bottom !== metrics.offset_from_bottom || last.max_offset_from_bottom !== metrics.max_offset_from_bottom)) idle = 0;
          scrollRef.current = metrics; metricsOutput = output; metricsAt = startedAt;
        }
        data = output === outputVersion ? found : null;
        // also the box: a pane shown again by its visibility style, not its size, gets no ResizeObserver call
        paint();
        if (heldPage && validScroll(metrics) && (output === outputVersion || (!heldPage.strict && heldPage.at <= startedAt))) {
          const held = heldPage;
          heldPage = null;
          if (startedAt - held.at < HELD_PAGE_MS && Date.now() - held.at < HELD_PAGE_RETURN_MS) {
            for (let step = 0; step < Math.abs(held.steps); step++) scrollPage(held.steps > 0 ? 1 : -1, true);
          }
        }
        if (heldLines && validScroll(metrics) && (output === outputVersion || heldLines.at <= startedAt)) {
          const held = heldLines; heldLines = null;
          if (startedAt - held.at < HELD_PAGE_MS) scrollLines(held.lines, "read");
          // A lagging read can still finish a swipe through history, but not send stale input to a program.
          else if (held.touchLines !== 0 && metrics.max_offset_from_bottom > 0) scrollLines(held.touchLines, "read");
        }
      } catch {
        noScroll = false;
        if (alive && revision === version) { clearHits(); if (!query) setScroll(null); idle = 0; }
      } finally {
        pending = false;
        if (alive) schedule(scrollPollDelay(dirty || !!heldPage || !!heldLines, idle++, readMetrics, following(), noScroll));
      }
    };
    const following = () => {
      const now = Date.now();
      return !urgent && !query && !heldPage && !heldLines && now >= gestureUntil && now - burstFrom >= SCROLL_POLL_SETTLE_MS;
    };
    const holdPage = (direction: -1 | 1, strict: boolean) => {
      const now = Date.now();
      const live = heldPage && now - heldPage.at < HELD_PAGE_MS ? heldPage : null;
      heldPage = { steps: (live?.steps ?? 0) + direction, at: now, strict: strict || !!live?.strict };
      dirty = true; idle = 0; schedule(0);
    };
    const wake = () => { dirty = true; urgent = true; idle = 0; schedule(); };
    const flush = async () => {
      if (writing || desired === null || !alive || viewportIntent.isSearching()) return;
      writing = true;
      const target = desired; desired = null;
      version++;
      clearHits();
      try {
        const output = outputVersion;
        const startedAt = Date.now();
        const request = viewportIntent.scroll(() => api.scrollPane(paneId, target));
        if (!request) return;
        const metrics = await request;
        if (alive && validScroll(metrics)) { scrollRef.current = metrics; metricsOutput = output; metricsAt = startedAt; setScroll(metrics); }
      } catch (cause) {
        if (alive) {
          desired = null;
          errorRef.current(t("Scroll failed: {reason}", { reason: cause instanceof ApiError ? cause.detail : cause instanceof Error ? cause.message : String(cause) }));
        }
      } finally {
        writing = false;
        if (alive) {
          if (desired !== null) void flush();
          else { previewRef.current = null; wake(); }
        }
      }
    };
    writeRef.current = (offset) => {
      const metrics = scrollRef.current;
      if (!interactive || !alive || viewportIntent.isSearching() || !validScroll(metrics) || !showing()) return;
      desired = Math.max(0, Math.min(metrics.max_offset_from_bottom, Math.round(offset)));
      // herdr paints the moved view as output: the renderer tells it apart from new lines
      terminal.element?.dispatchEvent(new Event(VIEW_MOVED_EVENT, { bubbles: true }));
      previewRef.current = desired;
      void flush();
    };
    const scrollPage = (direction: -1 | 1, fresh = false) => {
      const metrics = scrollRef.current;
      if (!interactive || !alive || viewportIntent.isSearching() || !showing()) return;
      if (validScroll(metrics) && metrics.max_offset_from_bottom === 0) {
        // keys for the program only on metrics read after its latest output: it may just have left
        // its alternate screen, and the shell behind it has history to scroll instead
        if (metricsOutput !== outputVersion) { holdPage(direction, true); return; }
        onApplicationPage?.(direction);
        return;
      }
      // metrics that output has overtaken and that are older than the busy cadence (the follow pace reads
      // them up to 2 s apart): the program may have entered its alternate screen since, so read before
      // choosing herdr's scroll over the program's page keys
      if (!fresh && validScroll(metrics) && metricsOutput !== outputVersion && Date.now() - metricsAt > SCROLL_POLL_BUSY_MS) {
        holdPage(direction, false); return;
      }
      if (validScroll(metrics)) writeRef.current((previewRef.current ?? metrics.offset_from_bottom) - direction * pageScrollDistance(metrics.viewport_rows, 1, PAGE_OVERLAP_ROWS));
      else { dirty = true; idle = 0; schedule(0); }
    };
    if (pageScroll) pageScroll.current = scrollPage;
    const scrollLines = (lines: number, source?: "touch" | "read") => {
      if (!interactive || !alive || viewportIntent.isSearching() || !showing()) return;
      const metrics = scrollRef.current;
      const fresh = source === "read";
      const stale = !fresh && metricsOutput !== outputVersion && Date.now() - metricsAt > SCROLL_POLL_BUSY_MS;
      const holdLines = () => {
        const now = Date.now();
        const live = heldLines && now - heldLines.at < HELD_PAGE_MS ? heldLines : null;
        // an expired hold keeps its swipe, which a late read still applies; only its other lines lapse
        const touchLines = (heldLines?.touchLines ?? 0) + (source === "touch" ? lines : 0);
        heldLines = { lines: (live?.lines ?? heldLines?.touchLines ?? 0) + lines, touchLines, at: now };
        dirty = true; idle = 0; schedule(0);
      };
      // no history to move (a full-screen program on a mirror): the program scrolls its own screen, if it says it can.
      // Output since the read that was not its repaint waits for a read first: the program may have left that screen,
      // and the shell behind it has history.
      if (lines !== 0 && validScroll(metrics) && metrics.max_offset_from_bottom === 0 && onApplicationWheel) {
        if (!fresh && foreignOutput > metricsOutput) { holdLines(); return; }
        if (onApplicationWheel(lines)) { programWheelAt = Date.now(); return; }
      }
      if (validScroll(metrics) && !stale) {
        // lines held on stale metrics go out with a line these metrics are fresh enough for: the read that would release
        // them waits while the wheel's own writes run back to back, past the hold. The hold stays, empty, so the poll and
        // that read (and its write) come as they would have: page keys keep their timing. They wait for that read as
        // before behind a held page, which it hands out first; past the top these metrics know (the history may have
        // grown since); against this line's direction; and behind a write still out, whose failure drops what is queued
        // after it. At the bottom they stop, as the wheel would have.
        const from = previewRef.current ?? metrics.offset_from_bottom;
        const top = metrics.max_offset_from_bottom;
        let held = 0;
        if (heldLines && !heldPage && !writing && heldLines.lines * lines >= 0 && Date.now() - heldLines.at < HELD_PAGE_MS
          && from + heldLines.lines <= top && from + heldLines.lines + lines <= top) {
          held = heldLines.lines;
          heldLines = { lines: 0, touchLines: 0, at: heldLines.at };
        }
        writeRef.current((held ? Math.max(0, from + held) : from) + lines);
      } else holdLines();
    };
    if (lineScroll) lineScroll.current = scrollLines;
    const unregisterCancellation = viewportIntent.registerScrollCancellation(() => {
      desired = null; heldLines = null; heldPage = null; version++;
      previewRef.current = null;
      clearHits();
    });
    refreshRef.current = () => { dirty = true; urgent = true; idle = 0; paint(); schedule(0); };
    const parsed = terminal.onWriteParsed(() => {
      outputVersion++; clearHits(); dirty = true; idle = 0;
      const now = Date.now();
      if (now - programWheelAt > SCROLL_POLL_BUSY_MS) foreignOutput = outputVersion;
      if (now - outputAt > SCROLL_POLL_SETTLE_MS) burstFrom = now;
      outputAt = now;
      schedule(scrollPollDelay(true, 0, scrollRef.current, following(), noScroll));
    });
    // libghostty's scrollback is 0 on a herdr server, so its view sits above the screen only on a herdr-core one
    const readLocal = () => {
      // the view is libghostty's (terminal.ts): the rows it sits above the bottom, or its buffer's own position when
      // no view is registered
      const rowsAbove = ghosttyRowsAbove(terminal);
      showBack(rowsAbove === null ? terminal.buffer.active.viewportY < terminal.buffer.active.baseY : rowsAbove > 0);
    };
    const scrolled = terminal.onScroll(readLocal);
    terminal.element?.addEventListener(GHOSTTY_VIEW_EVENT, readLocal);
    const rendered = terminal.onRender(() => { readLocal(); paintHits(); });
    // a wheel or swipe that xterm sends to herdr as mouse reports comes back only as output, from a view
    // that left the bottom: read at the busy cadence, not the follow pace. Skip when the server has no
    // server-side scroll metrics (herdr-core) and Find is inactive so local gestures do not trigger polling.
    const gesture = () => {
      if (noScroll && !query) return;
      gestureUntil = Date.now() + SCROLL_POLL_SETTLE_MS;
      wake();
    };
    terminal.element?.addEventListener("wheel", gesture, { passive: true, capture: true });
    terminal.element?.addEventListener("touchmove", gesture, { passive: true, capture: true });
    const resized = terminal.onResize(() => { version++; noScroll = false; clearHits(); setScroll(null); wake(); paint(); });
    const dropTouch = () => {
      if (!heldLines?.touchLines) return;
      const lines = heldLines.lines - heldLines.touchLines;
      heldLines = lines === 0 ? null : { lines, touchLines: 0, at: heldLines.at };
    };
    dropTouchRef.current = dropTouch;
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        if (timer !== null) clearTimeout(timer);
        timer = null; clearHits(); dropTouch();
      } else wake();
    };
    const observer = new ResizeObserver(() => { paint(); wake(); });
    if (layer.current?.parentElement) observer.observe(layer.current.parentElement);
    if (screen) observer.observe(screen);
    mount?.addEventListener("scroll", paint, { passive: true });
    document.addEventListener("visibilitychange", visibility);
    paint(); readLocal(); void read();
    return () => {
      alive = false; desired = null; version++; heldPage = null;
      if (pageScroll?.current === scrollPage) pageScroll.current = null;
      if (lineScroll?.current === scrollLines) lineScroll.current = null;
      previewRef.current = null;
      unregisterCancellation();
      if (timer !== null) clearTimeout(timer);
      terminal.element?.removeEventListener(GHOSTTY_VIEW_EVENT, readLocal);
      parsed.dispose(); scrolled.dispose(); rendered.dispose(); resized.dispose(); observer.disconnect();
      mount?.removeEventListener("scroll", paint);
      terminal.element?.removeEventListener("wheel", gesture, { capture: true });
      terminal.element?.removeEventListener("touchmove", gesture, { capture: true });
      document.removeEventListener("visibilitychange", visibility);
      refreshRef.current = () => {}; writeRef.current = () => {}; dropTouchRef.current = () => {};
    };
  }, [terminal, localHistory, paneId, enabled, interactive, query, api, t, viewportIntent, pageScroll, lineScroll, onApplicationPage, onApplicationWheel]);

  useEffect(() => { refreshRef.current(); }, [search?.result]);
  return <div ref={layer} className="terminal-viewport-tools" aria-hidden={!enabled || undefined}>
    {enabled && search && box && hits.map((hit, index) => <span key={index} className={`terminal-find-hit${hit.current ? " is-current" : ""}`} aria-hidden="true"
      style={{ left: box.left + hit.col * box.width / box.cols, top: box.top + hit.row * box.height / box.rows, width: hit.width * box.width / box.cols, height: box.height / box.rows }} />)}
    {enabled && interactive && box && (localBack || (validScroll(scroll) && scroll.offset_from_bottom > 0)) && <button type="button" className="btn terminal-jump-bottom"
      aria-label={t("Jump to bottom")} title={t("Jump to bottom")} style={{ left: box.anchorX, top: box.anchorY }}
      ref={claimTouchStart} onPointerDown={(event) => event.preventDefault()}
      onTouchEnd={(event) => {
        // Chromium's native fling-cancel suppresses synthetic click on a mid-fling tap: honour a tap
        // whose finger lifted inside the button immediately so one tap always jumps to the bottom.
        // The touch is taken at its start (claimTouchStart), never here.
        const touch = event.changedTouches[0];
        if (touch) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (touch.clientX < rect.left || touch.clientX > rect.right || touch.clientY < rect.top || touch.clientY > rect.bottom) return;
        }
        dropTouchRef.current();
        if (localBack) terminal?.scrollToBottom();
        if (validScroll(scroll) && scroll.offset_from_bottom > 0) writeRef.current(0);
      }}
      onClick={() => {
        dropTouchRef.current();
        // the browser's own history scrolls here; herdr's viewport (shared with its other clients) only when it is scrolled
        if (localBack) terminal?.scrollToBottom();
        if (validScroll(scroll) && scroll.offset_from_bottom > 0) writeRef.current(0);
      }}><ArrowDown aria-hidden="true" /></button>}
  </div>;
}
