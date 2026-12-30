/**
 * Virtualized browser-native `overflow-y: auto` scroller for local `herdr-core` history on touch devices.
 *
 * Keeps a pool of absolute-positioned rows with a large overscan margin above and below the viewport inside
 * `.ghostty-text`, so the browser's compositor thread drives touch drag and native momentum fling without
 * blocking on the main thread.
 *
 * Rows stay in ascending buffer-line DOM order, with visible viewport rows carrying `.ghostty-row` and
 * off-screen overscan rows carrying `.ghostty-row-buffer` (identical CSS), preserving `.ghostty-row`
 * selectors and hit-testing.
 */
import { laidOut } from "./cellMetrics.ts";
import { keyboardTypingField, keyboardUp } from "../keyboard.ts";
import { layoutScroll } from "../layoutScroll.ts";
import { FLING_STOPPED_MS } from "../touchFling.ts";
import type { GhosttyRun } from "./vt.ts";
import type { RowSelection } from "./renderer.ts";

/** Off-screen rows pre-rendered above and below the viewport so compositor flings never outrun JS refills. */
const OVERSCAN = 36;
/** Refill once the viewport comes within this many rows of the mounted overscan boundary. */
const REFILL_MARGIN = 18;
/** The mouse events a browser makes of a tap. */
const TAP_MOUSE_EVENTS = ["mousedown", "mouseup", "click"] as const;

interface PooledRow {
  el: HTMLDivElement;
  line: number;
  html: string;
  selKey: string;
  visible: boolean;
  /** what it was painted from last, the guesses over it too */
  runs: GhosttyRun[] | null;
}

export interface NativeScrollerHost {
  readonly container: HTMLElement;
  /** The rows stand in the flow, between two boxes as high as all the lines before and behind them, and not each at a place of its own. */
  readonly flows: boolean;
  readRow(screenY: number): GhosttyRun[] | null;
  buildRowHtml(runs: GhosttyRun[], selected: readonly [number, number] | null): string;
  onUserScroll(fromBottom: number, subRow: number): void;
}

export interface NativeScrollSync {
  readonly baseY: number;
  readonly rows: number;
  readonly cellH: number;
  readonly fromBottom: number;
  readonly subRow: number;
  readonly hadOutput: boolean;
  readonly selection: RowSelection;
  /** Viewport rows (0..rows-1) decoded by `vt.frame` on this draw, when available. */
  readonly frameRows?: ReadonlyMap<number, GhosttyRun[]>;
  /** True when the caller intentionally moved `fromBottom` (jump to bottom, page key, resize) rather than user scroll. */
  readonly syncScrollTop: boolean;
}

export interface NativeScroller {
  readonly active: boolean;
  activate(): void;
  deactivate(): void;
  reset(): void;
  sync(state: NativeScrollSync): void;
  redrawSelection(selection: RowSelection): void;
  /** paints the mounted rows of these kept lines again from the engine (what was drawn over them goes) */
  redrawLines(lines: Iterable<number>): void;
  /** fits what the mounted rows show to their cells again: a font came that it is drawn in */
  refit(): void;
  dispose(): void;
}

const selKeyOf = (sel: readonly [number, number] | null): string => (sel === null ? "null" : `${sel[0]},${sel[1]}`);

export function createNativeScroller(host: NativeScrollerHost): NativeScroller {
  const { container, flows } = host;
  const tracksScrollEnd = "onscrollend" in container;
  const makeSpacer = (): HTMLElement => {
    const spacer = document.createElement("div");
    spacer.className = "ghostty-scroll-spacer";
    spacer.setAttribute("aria-hidden", "true");
    return spacer;
  };
  /** As high as all lines, or where the rows stand in the flow as those behind them. */
  const spacer = makeSpacer(), above = flows ? makeSpacer() : null;

  let active = false;
  let disposed = false;
  let programmaticTarget: number | null = null;
  let layoutRemainder = 0;
  let pinnedTarget: number | null = null;
  let pinRaf = 0;
  let userScrolling = false;
  let lastUserScroll = -Infinity;
  let layoutEndTop: number | null = null;

  let baseY = 0;
  let rows = 0;
  let cellH = 0;
  let totalLines = 0;
  let spaced = "";
  let currentTopLine = 0;
  let currentFromBottom = 0;
  let currentSubRow = 0;
  let renderedStart = 0;
  let renderedEnd = -1;
  let lastSelection: RowSelection = () => null;

  const byLine = new Map<number, PooledRow>();
  const freePool: PooledRow[] = [];

  const selectionForLine = (line: number, topLine: number, subRow: number, selection: RowSelection): readonly [number, number] | null => {
    const y = line - topLine;
    return y >= (subRow > 0 ? -1 : 0) && y < rows ? selection(y) : null;
  };

  const acquireRow = (before: Node | null): PooledRow => {
    let entry = freePool.pop();
    if (!entry) {
      const el = document.createElement("div");
      el.className = "ghostty-row-buffer";
      entry = { el, line: -1, html: "", selKey: "null", visible: false, runs: null };
    } else if (entry.el.style.display === "none") {
      entry.el.style.display = "";
    }
    if (typeof container.insertBefore === "function") container.insertBefore(entry.el, before ?? (flows ? spacer : null));
    else container.append(entry.el);
    return entry;
  };

  const releaseRow = (entry: PooledRow): void => {
    byLine.delete(entry.line);
    entry.line = -1;
    if (entry.visible) {
      entry.visible = false;
      entry.el.className = "ghostty-row-buffer";
    }
    entry.el.style.display = "none";
    freePool.push(entry);
  };

  /** `spare`: so many rows are taken out for a moment. The history may be too high meanwhile and never too low, or the browser would move what shows. */
  const space = (spare = 0): void => {
    const mounted = above !== null && renderedEnd >= renderedStart, before = mounted ? renderedStart : 0, after = mounted ? renderedEnd + 1 : 0, end = totalLines + (above ? spare : 0);
    const key = `${before} ${after} ${end} ${cellH}`;
    if (key === spaced) return;
    spaced = key;
    if (above) above.style.height = `${laidOut(before * cellH)}px`;
    spacer.style.height = `${above ? laidOut(end * cellH) - laidOut(Math.min(after, end) * cellH) : end * cellH}px`;
  };

  const placeRow = (entry: PooledRow, line: number): void => {
    entry.line = line;
    if (flows) entry.el.style.height = `${laidOut((line + 1) * cellH) - laidOut(line * cellH)}px`;
    else entry.el.style.top = `${line * cellH}px`;
    byLine.set(line, entry);
  };

  const clearPool = (): void => {
    for (const entry of byLine.values()) {
      entry.line = -1;
      entry.visible = false;
      entry.el.className = "ghostty-row-buffer";
      entry.el.style.display = "none";
      freePool.push(entry);
    }
    byLine.clear();
    renderedStart = 0;
    renderedEnd = -1;
    space();
  };

  const paintEntry = (entry: PooledRow, runs: GhosttyRun[] | null, sel: readonly [number, number] | null): void => {
    const key = selKeyOf(sel);
    const html = runs ? host.buildRowHtml(runs, sel) : "";
    entry.selKey = key;
    entry.runs = runs;
    if (entry.html !== html) {
      entry.el.innerHTML = html;
      entry.html = html;
    }
  };

  const setVisibleRange = (topLine: number): void => {
    currentTopLine = topLine;
    const visEnd = topLine + rows - 1;
    for (const entry of byLine.values()) {
      const vis = entry.line >= topLine && entry.line <= visEnd;
      if (entry.visible !== vis) {
        entry.visible = vis;
        entry.el.className = vis ? "ghostty-row" : "ghostty-row-buffer";
      }
    }
  };

  const ensureWindow = (
    topLine: number,
    subRow: number,
    force: boolean,
    selection: RowSelection,
    frameRows?: ReadonlyMap<number, GhosttyRun[]>,
  ): void => {
    if (totalLines <= 0 || !(cellH > 0) || rows <= 0) return;
    const minTop = Math.max(0, topLine - REFILL_MARGIN);
    const maxBot = Math.min(totalLines - 1, topLine + rows - 1 + REFILL_MARGIN);
    if (!force && renderedEnd >= renderedStart && renderedStart <= minTop && renderedEnd >= maxBot) {
      if (currentTopLine !== topLine) setVisibleRange(topLine);
      return;
    }

    const wantStart = Math.max(0, topLine - OVERSCAN);
    const wantEnd = Math.min(totalLines - 1, topLine + rows - 1 + OVERSCAN);

    space(byLine.size);
    // 1. Release rows outside [wantStart, wantEnd] first so they are reused without allocations.
    if (renderedEnd >= renderedStart) {
      for (const entry of [...byLine.values()]) {
        if (entry.line < wantStart || entry.line > wantEnd) releaseRow(entry);
      }
    }

    // 2. Mount missing rows in exact ascending buffer-line DOM order:
    //    - prepend new leading rows before the oldest surviving row
    //    - append new trailing rows after the newest surviving row
    const firstSurviving = renderedEnd >= renderedStart
      ? byLine.get(Math.max(wantStart, renderedStart))?.el ?? null
      : null;
    // A window that moved down prepends nothing: appending from the old first line would mount the rows just let
    // go above it again, and the next move up would then mount a second row over each of them.
    const prependLimit = firstSurviving ? Math.max(wantStart, Math.min(wantEnd + 1, renderedStart)) : wantStart;
    for (let line = wantStart; line < prependLimit; line++) {
      const entry = acquireRow(firstSurviving);
      placeRow(entry, line);
      const y = line - topLine;
      const runs = (y >= 0 && y < rows && frameRows?.get(y)) || host.readRow(line);
      paintEntry(entry, runs, selectionForLine(line, topLine, subRow, selection));
    }

    for (let line = prependLimit; line <= wantEnd; line++) {
      if (byLine.has(line)) continue;
      const entry = acquireRow(null);
      placeRow(entry, line);
      const y = line - topLine;
      const runs = (y >= 0 && y < rows && frameRows?.get(y)) || host.readRow(line);
      paintEntry(entry, runs, selectionForLine(line, topLine, subRow, selection));
    }

    renderedStart = wantStart;
    renderedEnd = wantEnd;
    space();
    setVisibleRange(topLine);
  };

  const clearPin = (): void => {
    pinnedTarget = null;
    if (pinRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(pinRaf);
    pinRaf = 0;
  };

  const cancelPinOnGesture = (): void => {
    if (pinnedTarget !== null) clearPin();
  };

  // A touch that lands while the history still moves (a fling, or the finger's last scroll a moment ago)
  // stops it and is never claimed: Chrome scrolls no stroke whose touchstart was prevented, so the second
  // swipe of a quick series did nothing. Should it end as a tap, the tap only stops the history, as on a
  // native scroll view. Chromium shows the keyboard of the focused field for the tap it makes after the
  // touchend (WebFrameWidgetImpl::DidHandleGestureEvent), and Back puts the keyboard away with the
  // terminal's input still focused: with the keyboard down that field lets go of focus at the touchend,
  // and the tap's compatibility mouse events never reach the terminal, whose press would focus it again
  // or open a link. A stroke that moved is a scroll and keeps the focus (a hardware keyboard types on).
  let stoppingTap = false;
  const startTouch = (): void => {
    stoppingTap = userScrolling || performance.now() - lastUserScroll <= FLING_STOPPED_MS;
    cancelPinOnGesture();
  };
  const endTouch = (): void => {
    const field = stoppingTap ? document.activeElement : null;
    if (field && keyboardTypingField(field) && !keyboardUp()) (field as HTMLElement).blur();
  };
  // a moved stroke is a scroll, never a tap; a pointer goes down before its touch starts
  const leaveTap = (): void => { stoppingTap = false; };
  const pointerDown = (): void => {
    stoppingTap = false;
    cancelPinOnGesture();
  };
  const swallowTap = (event: MouseEvent): void => {
    if (!stoppingTap) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "click") stoppingTap = false;
  };

  const scrollEnded = (): void => {
    userScrolling = false;
    // Layout scroll writes also queue scrollend. If the compositor already moved beyond that
    // write, do not let its trailing event erase the movement just observed under an incoming touch.
    if (layoutEndTop === null || layoutEndTop === container.scrollTop) lastUserScroll = -Infinity;
    layoutEndTop = null;
  };

  const computeMaxScrollTop = (): number => (
    container.clientHeight > 0
      ? Math.max(0, container.scrollHeight - container.clientHeight)
      : Math.max(0, baseY * cellH)
  );

  const applyScrollTop = (target: number, instant: boolean): void => {
    const write = (): void => {
      const before = container.scrollTop;
      if (instant && typeof container.scrollTo === "function") {
        // `scrollTo` with `behavior: "instant"` cancels any active Chromium compositor fling.
        container.scrollTo({ top: target, behavior: "instant" });
      } else {
        container.scrollTop = target;
      }
      if (tracksScrollEnd && container.scrollTop !== before) layoutEndTop = container.scrollTop;
    };
    // Told as a layout scroll (layoutScroll.ts): the drawer swipe reads a move of its origin it was not told of as
    // the reader's own scroll and gives the stroke back, so it would not open while output is followed.
    if (typeof container.dispatchEvent === "function") layoutScroll(container, write);
    else write();
  };

  const setScrollTopSilently = (target: number, cancelFling = false): void => {
    const interior = target > 0 && target < computeMaxScrollTop();
    if (!cancelFling && Math.abs(container.scrollTop - target) <= 0.5) {
      layoutRemainder = interior ? target - container.scrollTop : 0;
      return;
    }
    applyScrollTop(target, cancelFling);
    const actual = container.scrollTop;
    programmaticTarget = actual;
    // Chrome can round each write down to a device pixel. Keep the requested fraction in
    // the logical scroll position, or the next native drag will adopt the rounding as movement.
    layoutRemainder = interior ? target - actual : 0;
    if (cancelFling) {
      clearPin();
      // Chromium can still deliver one in-flight compositor fling delta on the next BeginMainFrame
      // after an instant `scrollTo`. Hold the programmatic target across two frames unless the user
      // touches or wheels the scroller, snapping back any stale impl-thread offset delta.
      if (typeof requestAnimationFrame === "function") {
        pinnedTarget = actual;
        pinRaf = requestAnimationFrame(() => {
          if (disposed || !active || pinnedTarget === null) { pinRaf = 0; return; }
          if (Math.abs(container.scrollTop - pinnedTarget) > 1) {
            applyScrollTop(pinnedTarget, true);
            programmaticTarget = container.scrollTop;
          }
          pinRaf = requestAnimationFrame(() => {
            pinRaf = 0;
            if (disposed || !active || pinnedTarget === null) return;
            if (Math.abs(container.scrollTop - pinnedTarget) > 1) {
              applyScrollTop(pinnedTarget, true);
              programmaticTarget = container.scrollTop;
            }
            pinnedTarget = null;
          });
        });
      }
    } else if (pinnedTarget !== null) {
      pinnedTarget = actual;
    }
  };

  const onScroll = (): void => {
    if (!active || disposed || !(cellH > 0) || rows <= 0) return;
    const st = container.scrollTop;
    if (pinnedTarget !== null) {
      if (Math.abs(st - pinnedTarget) <= 1) {
        programmaticTarget = null;
        return;
      }
      applyScrollTop(pinnedTarget, true);
      programmaticTarget = container.scrollTop;
      return;
    }
    if (programmaticTarget !== null) {
      const expected = programmaticTarget;
      programmaticTarget = null;
      // The target was read back after the layout write. A different offset can include a
      // real compositor drag coalesced into this event, even if it moved less than a CSS pixel.
      if (st === expected) return;
    }
    if (tracksScrollEnd) {
      userScrolling = true;
      lastUserScroll = performance.now();
    }
    const maxScrollTop = computeMaxScrollTop();
    const logicalTop = st <= 0 || st >= maxScrollTop ? st : st + layoutRemainder;
    const pxAbove = Math.max(0, maxScrollTop - logicalTop);
    const nextFromBottom = Math.min(baseY, Math.floor(pxAbove / cellH));
    // Only snap at the edges: rounding a fraction near every interior row boundary
    // feeds the lost pixels back into subsequent layout writes while the finger is down.
    const nextSub = pxAbove < 0.5 || nextFromBottom === baseY ? 0 : pxAbove - nextFromBottom * cellH;
    currentFromBottom = nextFromBottom;
    currentSubRow = nextSub;
    const topLine = Math.max(0, baseY - nextFromBottom);
    ensureWindow(topLine, nextSub, false, lastSelection);
    host.onUserScroll(nextFromBottom, nextSub);
  };

  if (typeof container.addEventListener === "function") {
    container.addEventListener("scroll", onScroll, { passive: true });
    container.addEventListener("scrollend", scrollEnded, { passive: true });
    container.addEventListener("touchstart", startTouch, { passive: true });
    container.addEventListener("touchmove", leaveTap, { passive: true });
    container.addEventListener("touchend", endTouch, { passive: true });
    container.addEventListener("pointerdown", pointerDown, { passive: true });
    for (const type of TAP_MOUSE_EVENTS) container.addEventListener(type, swallowTap, { capture: true });
    container.addEventListener("wheel", cancelPinOnGesture, { passive: true });
  }

  return {
    get active() { return active; },
    activate() {
      if (active || disposed) return;
      active = true;
      container.textContent = "";
      if (above) container.append(above);
      container.append(spacer);
      byLine.clear();
      freePool.length = 0;
      spaced = "";
      renderedStart = 0;
      renderedEnd = -1;
    },
    deactivate() {
      if (!active) return;
      active = false;
      clearPin();
      byLine.clear();
      freePool.length = 0;
      spaced = "";
      renderedStart = 0;
      renderedEnd = -1;
      programmaticTarget = null;
      layoutRemainder = 0;
      scrollEnded();
      lastUserScroll = -Infinity;
      container.scrollTop = 0;
    },
    reset() {
      if (!active) return;
      clearPin();
      clearPool();
      scrollEnded();
      layoutRemainder = 0;
      lastUserScroll = -Infinity;
      spaced = "";
      baseY = 0;
      currentFromBottom = 0;
      currentSubRow = 0;
    },
    sync(state) {
      if (!active || disposed) return;
      lastSelection = state.selection;
      const prevBaseY = baseY;
      const prevFromBottom = currentFromBottom;
      const prevCellH = cellH;
      const prevRows = rows;
      baseY = state.baseY;
      rows = state.rows;
      cellH = state.cellH;
      currentFromBottom = state.fromBottom;
      currentSubRow = state.subRow;
      totalLines = baseY + rows;
      if (!(cellH > 0) || rows <= 0) return;

      const geometryChanged = prevCellH !== cellH || prevRows !== rows;
      space();

      if (geometryChanged) clearPool();

      // Derive both the mounted overscan window and DOM scrollTop from the same (baseY, fromBottom, subRow) anchor
      // so output while stopped at a fractional offset or at a capped scrollback never drifts the scrollport blank.
      const topLine = Math.max(0, baseY - state.fromBottom);
      const maxScrollTop = computeMaxScrollTop();
      const wantedScrollTop = state.fromBottom === 0 && state.subRow === 0
        ? maxScrollTop
        : Math.max(0, Math.min(maxScrollTop, maxScrollTop - state.fromBottom * cellH - state.subRow));
      const shouldSyncScrollTop = state.syncScrollTop
        || geometryChanged
        || baseY !== prevBaseY
        || (state.hadOutput && state.fromBottom !== prevFromBottom)
        || (state.fromBottom === 0 && state.subRow === 0);
      if (shouldSyncScrollTop) {
        setScrollTopSilently(wantedScrollTop, state.syncScrollTop || geometryChanged);
      }

      const poolWasEmpty = renderedEnd < renderedStart;
      ensureWindow(topLine, state.subRow, geometryChanged || poolWasEmpty, state.selection, state.frameRows);

      // Always apply dirty viewport rows decoded by `vt.frame` (independent of `hadOutput`, so `reset()`
      // and palette/attribute updates repaint existing pooled rows even with no new PTY write).
      const paintedByFrame = state.frameRows && state.frameRows.size > 0 && !poolWasEmpty
        ? new Set<number>()
        : null;
      if (state.frameRows && state.frameRows.size > 0 && !poolWasEmpty) {
        for (const [y, runs] of state.frameRows) {
          const line = topLine + y;
          const entry = byLine.get(line);
          if (!entry) continue;
          paintEntry(entry, runs, selectionForLine(line, topLine, state.subRow, state.selection));
          paintedByFrame!.add(line);
        }
      }

      // Refresh mounted history/live rows outside the decoded viewport when PTY output may have
      // scrolled or evicted lines. At the history's byte budget Ghostty evicts whole pages: the history
      // shrinks unless the same write added as many rows, a write that adds a page of rows redraws the whole
      // screen, and a view parked above the newest rows cannot tell the two apart from the rows it decoded.
      // In each case every mounted row outside the decoded viewport may hold another line now.
      if (state.hadOutput && !poolWasEmpty) {
        const cappedOrCleared = baseY < prevBaseY || (baseY > 0 && state.fromBottom > 0)
          || (baseY > 0 && (!state.frameRows || state.frameRows.size >= rows));
        if (cappedOrCleared) {
          for (const entry of byLine.values()) {
            if (paintedByFrame?.has(entry.line)) continue;
            paintEntry(entry, host.readRow(entry.line), selectionForLine(entry.line, topLine, state.subRow, state.selection));
          }
        } else {
          const pushedFrom = Math.max(renderedStart, prevBaseY);
          const pushedTo = Math.min(renderedEnd, baseY - 1);
          for (let line = pushedFrom; line <= pushedTo; line++) {
            if (paintedByFrame?.has(line)) continue;
            const entry = byLine.get(line);
            if (entry) paintEntry(entry, host.readRow(line), selectionForLine(line, topLine, state.subRow, state.selection));
          }
          if (state.fromBottom > 0) {
            const liveFrom = Math.max(renderedStart, baseY);
            const liveTo = Math.min(renderedEnd, totalLines - 1);
            for (let line = liveFrom; line <= liveTo; line++) {
              if (paintedByFrame?.has(line)) continue;
              const entry = byLine.get(line);
              if (entry) paintEntry(entry, host.readRow(line), selectionForLine(line, topLine, state.subRow, state.selection));
            }
          }
        }
      }

      // Sync selection highlights across mounted rows whose selection span changed.
      for (const entry of byLine.values()) {
        const sel = selectionForLine(entry.line, topLine, state.subRow, state.selection);
        if (entry.selKey !== selKeyOf(sel)) {
          const y = entry.line - topLine;
          const runs = (y >= 0 && y < rows && state.frameRows?.get(y)) || host.readRow(entry.line);
          paintEntry(entry, runs, sel);
        }
      }
    },
    redrawLines(lines) {
      if (!active || disposed) return;
      for (const line of lines) {
        const entry = byLine.get(line);
        if (entry) paintEntry(entry, host.readRow(line), selectionForLine(line, currentTopLine, currentSubRow, lastSelection));
      }
    },
    refit() {
      if (!active || disposed) return;
      for (const entry of byLine.values()) paintEntry(entry, entry.runs, selectionForLine(entry.line, currentTopLine, currentSubRow, lastSelection));
    },
    redrawSelection(selection) {
      if (!active || disposed) return;
      lastSelection = selection;
      for (const entry of byLine.values()) {
        const sel = selectionForLine(entry.line, currentTopLine, currentSubRow, selection);
        if (entry.selKey !== selKeyOf(sel)) {
          paintEntry(entry, host.readRow(entry.line), sel);
        }
      }
    },
    dispose() {
      disposed = true;
      clearPin();
      if (typeof container.removeEventListener === "function") {
        container.removeEventListener("scroll", onScroll);
        container.removeEventListener("scrollend", scrollEnded);
        container.removeEventListener("touchstart", startTouch);
        container.removeEventListener("touchmove", leaveTap);
        container.removeEventListener("touchend", endTouch);
        container.removeEventListener("pointerdown", pointerDown);
        for (const type of TAP_MOUSE_EVENTS) container.removeEventListener(type, swallowTap, { capture: true });
        container.removeEventListener("wheel", cancelPinOnGesture);
      }
      byLine.clear();
      freePool.length = 0;
    },
  };
}
