import { afterEach, test as once, expect } from "bun:test";
import { stubGlobals } from "../../../apps/web/bridge/lib/test-helpers.ts";
import { createNativeScroller } from "./nativeScroller.ts";
import { LAYOUT_SCROLL_END, LAYOUT_SCROLL_START } from "../layoutScroll.ts";
import { GhosttyVt, type GhosttyRun } from "./vt.ts";

interface FakeEl {
  tagName: string;
  className: string;
  innerHTML: string;
  children: FakeEl[];
  style: Record<string, string>;
  attributes: Record<string, string>;
  scrollTop: number;
  clientHeight: number;
  readonly scrollHeight: number;
  scrollToCalls: Array<{ top: number; behavior?: string }>;
  listeners: Map<string, Set<(event?: unknown) => void>>;
  get textContent(): string;
  set textContent(value: string);
  append(...nodes: FakeEl[]): void;
  insertBefore(node: FakeEl, before: FakeEl | null): FakeEl;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, fn: (event?: unknown) => void): void;
  removeEventListener(type: string, fn: (event?: unknown) => void): void;
  dispatch(type: string, event?: unknown): void;
  scrollTo(opts: { top: number; behavior?: string }): void;
}

/** Whether the rows stand in the flow, as in WebKit, or each at a place of its own. All that is held here holds for both. */
let flows = false;
const test = (name: string, act: () => void | Promise<void>): void => {
  for (const how of [false, true]) once(`${name}${how ? ", in the flow" : ""}`, () => { flows = how; return act(); });
};
/** How high all is that stands in the flow under each other: the spacers, and the rows that are not put away. */
const heightOf = (els: FakeEl[]): number => els.reduce((sum, { style }) => sum + (style["display"] === "none" || style["top"] !== undefined ? 0 : Number.parseFloat(style["height"] ?? "0") || 0), 0);
/** Where a row is in the history, from the top of its first line. */
const topOf = (container: FakeEl, row: FakeEl): number => flows ? heightOf(container.children.slice(0, container.children.indexOf(row))) : Number.parseFloat(row.style["top"] ?? "");

function makeFakeEl(tagName: string, clientHeight = 0): FakeEl {
  let text = "";
  const listeners = new Map<string, Set<(event?: unknown) => void>>();
  const el: FakeEl = {
    tagName,
    className: "",
    innerHTML: "",
    children: [],
    style: {},
    attributes: {},
    scrollTop: 0,
    clientHeight,
    get scrollHeight() {
      return heightOf(el.children);
    },
    scrollToCalls: [],
    listeners,
    get textContent() { return text; },
    set textContent(value: string) {
      text = value;
      if (value === "") el.children = [];
    },
    append(...nodes: FakeEl[]) {
      el.children.push(...nodes);
    },
    insertBefore(node: FakeEl, before: FakeEl | null) {
      const idx = el.children.indexOf(node);
      if (idx >= 0) el.children.splice(idx, 1);
      if (before === null) el.children.push(node);
      else {
        const at = el.children.indexOf(before);
        if (at >= 0) el.children.splice(at, 0, node);
        else el.children.push(node);
      }
      return node;
    },
    setAttribute(name: string, value: string) {
      el.attributes[name] = value;
    },
    addEventListener(type: string, fn: (event?: unknown) => void) {
      let set = listeners.get(type);
      if (!set) { set = new Set(); listeners.set(type, set); }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (event?: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event?: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
    scrollTo(opts: { top: number; behavior?: string }) {
      el.scrollToCalls.push(opts);
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.max(0, Math.min(max, opts.top));
    },
  };
  return el;
}

const atBottom = Object.freeze({
  baseY: 200, rows: 20, cellH: 16, fromBottom: 0, subRow: 0,
  hadOutput: true, selection: () => null, syncScrollTop: true,
});

const restores: (() => void)[] = [];
afterEach(() => { for (const restore of restores.splice(0).reverse()) restore(); });

function setup(options: { clientHeight?: number; totalLines?: number; withRaf?: boolean; scrollEnd?: boolean } = {}) {
  const { clientHeight = 320, totalLines = 220, withRaf = false, scrollEnd = false } = options;
  const frames = new Map<number, () => void>();
  let nextId = 1;
  const raf = (callback: () => void) => {
    const id = nextId++;
    frames.set(id, callback);
    return id;
  };
  restores.push(stubGlobals({
    document: { createElement: (tag: string) => makeFakeEl(tag) },
    requestAnimationFrame: withRaf ? raf : undefined,
    cancelAnimationFrame: withRaf ? (id: number) => { frames.delete(id); } : undefined,
  }));

  const lines = Array.from({ length: totalLines }, (_, i) => `LINE-${i}`);
  const container = makeFakeEl("div", clientHeight);
  // a browser that sends scrollend (Chrome) tells the scroller when a fling is over
  if (scrollEnd) Object.assign(container, { onscrollend: null });
  const userScrolls: Array<{ fromBottom: number; subRow: number }> = [];
  const scroller = createNativeScroller({
    container: container as unknown as HTMLElement,
    flows,
    readRow(screenY: number): GhosttyRun[] | null {
      const text = lines[screenY];
      return text === undefined ? null : [{ x: 0, fg: null, bg: null, flags: 0, cells: [{ text, wide: false }] }];
    },
    buildRowHtml(runs, sel) {
      const text = runs.flatMap((r) => r.cells.map((c) => c.text)).join("");
      return sel ? `${text}[${sel[0]}:${sel[1]}]` : text;
    },
    onUserScroll(fromBottom, subRow) {
      userScrolls.push({ fromBottom, subRow });
    },
  });
  const flushRaf = () => {
    for (const id of [...frames.keys()]) {
      const fn = frames.get(id);
      frames.delete(id);
      fn?.();
    }
  };
  return { scroller, container, lines, userScrolls, flushRaf };
}

test("mounts the overscan window in order and recycles its rows when scrolling to the top", () => {
  const { scroller, container, userScrolls } = setup();
  scroller.activate();
  scroller.sync(atBottom);

  expect(container.scrollHeight).toBe(3520);
  expect(container.scrollTop).toBe(3200);

  const visible = container.children.filter((c) => c.className === "ghostty-row");
  const buffered = container.children.filter((c) => c.className === "ghostty-row-buffer" && c.style["display"] !== "none");
  expect(visible.length).toBe(20);
  expect(visible[0]!.innerHTML).toBe("LINE-200");
  expect(visible[19]!.innerHTML).toBe("LINE-219");
  expect(buffered.length).toBe(36);
  expect(buffered[0]!.innerHTML).toBe("LINE-164");

  const checkOrder = () => {
    const activeRows = container.children.filter((c) => c.className !== "ghostty-scroll-spacer" && c.style["display"] !== "none");
    expect(container.scrollHeight).toBe(3520);
    for (const row of activeRows) expect(row.innerHTML).toBe(`LINE-${topOf(container, row) / 16}`);
  };
  checkOrder();

  // First synthetic scroll matching programmatic scrollTop is ignored.
  container.dispatch("scroll");
  expect(userScrolls).toEqual([]);

  // User scrolls up 80 rows (1280px + 4px sub-row).
  container.scrollTop = 3200 - (80 * 16 + 4);
  container.dispatch("scroll");
  expect(userScrolls).toEqual([{ fromBottom: 80, subRow: 4 }]);

  const scrolled = container.children.filter((c) => c.className === "ghostty-row");
  expect(scrolled.length).toBe(20);
  expect(scrolled[0]!.innerHTML).toBe("LINE-120");
  expect(scrolled[19]!.innerHTML).toBe("LINE-139");

  // Scroll all the way to the top: total DOM rows remain bounded by viewport + 2*overscan.
  container.scrollTop = 0;
  container.dispatch("scroll");
  expect(userScrolls.at(-1)).toEqual({ fromBottom: 200, subRow: 0 });
  const visibleAtTop = container.children.filter((c) => c.className === "ghostty-row");
  expect(visibleAtTop[0]!.innerHTML).toBe("LINE-0");
  expect(visibleAtTop[19]!.innerHTML).toBe("LINE-19");

  const totalRowNodes = container.children.filter((c) => c.className !== "ghostty-scroll-spacer").length;
  expect(totalRowNodes).toBeLessThanOrEqual(20 + 72);

  checkOrder();
  scroller.dispose();
});

test("re-indexes surviving rows in place when a page leaves the top of a full history", () => {
  const { scroller, container, lines } = setup({ totalLines: 225 });
  scroller.activate();
  scroller.sync({ ...atBottom, fromBottom: 50 });
  const beforeTop = container.scrollTop;
  // The byte budget is full: five rows leave the top as five new ones arrive, so the history keeps 200 rows.
  lines.splice(0, 5);
  lines.push(...Array.from({ length: 5 }, (_, i) => `LINE-${225 + i}`));
  // the frame decoded only the one viewport row the write changed: the rest must be read again all the same
  const run = (text: string): GhosttyRun[] => [{ x: 0, fg: null, bg: null, flags: 0, cells: [{ text, wide: false }] }];
  scroller.sync({ ...atBottom, fromBottom: 55, frameRows: new Map([[19, run(lines[164]!)]]), syncScrollTop: false });
  expect(container.scrollTop).toBe(beforeTop - 5 * 16);
  const visible = container.children.filter((c) => c.className === "ghostty-row");
  // Line 145 now holds what line 150 held: the view shows the very line it showed before the page left.
  expect(visible[0]!.innerHTML).toBe("LINE-150");
  expect(topOf(container, visible[0]!)).toBe(145 * 16);
  scroller.dispose();
});

test("each row stands at its line to a 64th of a pixel, whatever a cell measures and wherever the mounted rows begin", () => {
  const cellH = 43 / 3, { scroller, container } = setup({ clientHeight: 20 * cellH, totalLines: 2020 });
  scroller.activate();
  scroller.sync({ ...atBottom, baseY: 2000, cellH });
  for (const topLine of [2000, 1977, 1400, 3, 0]) {
    // a hair above it: thirds that are added up may be a hair short
    container.scrollTop = topLine * cellH - 0.01;
    container.dispatch("scroll");
    const lineOf = (row: FakeEl): number => Number(row.innerHTML.slice("LINE-".length)), rows = container.children.filter((c) => c.className.startsWith("ghostty-row") && c.style["display"] !== "none");
    expect(rows.filter((c) => c.className === "ghostty-row").map(lineOf)).toEqual(Array.from({ length: 20 }, (_, i) => topLine + i));
    for (const row of rows) {
      const off = topOf(container, row) - lineOf(row) * cellH;
      expect(off).toBeGreaterThan(-1e-6);
      expect(off).toBeLessThan(1 / 64 + 1e-6);
    }
    expect(container.scrollHeight).toBeCloseTo(2020 * cellH, 1);
  }
  scroller.dispose();
});

test("programmatic jump cancels fling and snaps back a stale 1-frame compositor delta without emitting user scroll", () => {
  const { scroller, container, userScrolls, flushRaf } = setup({ withRaf: true });
  scroller.activate();
  scroller.sync(atBottom);
  expect(container.scrollToCalls.at(-1)).toEqual({ top: 3200, behavior: "instant" });

  // Stale in-flight compositor fling frame subtracts 36px on the next BeginMainFrame.
  container.scrollTop = 3200 - 36;
  container.dispatch("scroll");
  expect(container.scrollTop).toBe(3200);
  expect(userScrolls).toEqual([]);

  // After two rAFs the pin clears and genuine scroll events flow normally.
  flushRaf();
  flushRaf();
  container.scrollTop = 3200 - 32;
  container.dispatch("scroll");
  expect(userScrolls).toEqual([{ fromBottom: 2, subRow: 0 }]);

  // A new programmatic jump followed immediately by user touchstart releases the pin at once.
  scroller.sync({ ...atBottom, hadOutput: false });
  container.dispatch("touchstart");
  container.scrollTop = 3200 - 48;
  container.dispatch("scroll");
  expect(userScrolls.at(-1)).toEqual({ fromBottom: 3, subRow: 0 });
  scroller.dispose();
});

test("a touch on moving history is left to scroll, and only its tap's mouse events and focus are taken", () => {
  const { scroller, container, userScrolls } = setup({ scrollEnd: true });
  scroller.activate();
  scroller.sync(atBottom);
  // the terminal's input keeps the focus after Back put the soft keyboard away
  class FakeElement {}
  class FakeTextArea extends FakeElement {
    blurs = 0;
    classList = { contains: () => false };
    closest = () => null;
    blur() { this.blurs += 1; }
  }
  const field = new FakeTextArea();
  let keyboard = false;
  Object.assign(document, { activeElement: field, documentElement: { hasAttribute: (name: string) => name === "data-keyboard" && keyboard } });
  const restore = stubGlobals({ HTMLElement: FakeElement, HTMLTextAreaElement: FakeTextArea, HTMLInputElement: class extends FakeElement {} });
  try {
    const event = (type: string) => {
      const made = { type, cancelable: true, defaultPrevented: false, stopped: false,
        preventDefault() { made.defaultPrevented = true; }, stopPropagation() { made.stopped = true; } };
      return made;
    };
    const tap = (moved: boolean) => {
      container.dispatch("pointerdown");
      const start = event("touchstart");
      container.dispatch("touchstart", start);
      if (moved) container.dispatch("touchmove");
      container.dispatch("touchend");
      const mouse = ["mousedown", "mouseup", "click"].map((type) => {
        const made = event(type);
        container.dispatch(type, made);
        return made;
      });
      return { start, mouse };
    };
    // a swipe is still gliding: the next stroke stops it and is the browser's to scroll, focus kept
    container.scrollTop = 3200 - 80;
    container.dispatch("scroll");
    expect(userScrolls).toEqual([{ fromBottom: 5, subRow: 0 }]);
    const swipe = tap(true);
    expect(swipe.start.defaultPrevented).toBe(false);
    expect(swipe.mouse.map((made) => made.defaultPrevented || made.stopped)).toEqual([false, false, false]);
    expect(field.blurs).toBe(0);
    // a stroke that only stops it is no tap on the terminal, and leaves no field for the tap's keyboard
    const stop = tap(false);
    expect(stop.start.defaultPrevented).toBe(false);
    expect(stop.mouse.map((made) => made.defaultPrevented && made.stopped)).toEqual([true, true, true]);
    expect(field.blurs).toBe(1);
    // with the keyboard up the tap cannot raise it: the field keeps its focus and keyboard
    keyboard = true;
    const typing = tap(false);
    expect(typing.mouse.map((made) => made.defaultPrevented && made.stopped)).toEqual([true, true, true]);
    expect(field.blurs).toBe(1);
    // once the history rests (the layout write's queued scrollend, then the fling's), a tap is the terminal's again
    keyboard = false;
    container.dispatch("scrollend");
    container.dispatch("scrollend");
    const plain = tap(false);
    expect(plain.mouse.map((made) => made.defaultPrevented || made.stopped)).toEqual([false, false, false]);
    expect(field.blurs).toBe(1);
    scroller.dispose();
    for (const type of ["touchmove", "touchend", "mousedown", "mouseup", "click"]) expect(container.listeners.get(type)?.size ?? 0).toBe(0);
  } finally { restore(); }
});

test("a fractional native drag coalesced with output while scrolled up keeps its movement", () => {
  const { scroller, container, userScrolls } = setup({ totalLines: 2100 });
  const atCap = { baseY: 2000, rows: 20, cellH: 16, subRow: 0, selection: () => null };
  scroller.activate();
  scroller.sync({ ...atCap, fromBottom: 60, hadOutput: false, syncScrollTop: true });
  container.dispatch("scroll");
  expect(userScrolls).toEqual([]);

  // One new row arrives under the view. Chrome may coalesce this layout scroll and a subsequent
  // two-device-pixel finger movement into the same event (about 0.76 CSS px on the QA AVD).
  scroller.sync({ ...atCap, baseY: 2001, fromBottom: 61, hadOutput: true, syncScrollTop: false });
  container.scrollTop -= 0.75;
  container.dispatch("scroll");
  expect(userScrolls).toEqual([{ fromBottom: 61, subRow: 0.75 }]);
  scroller.dispose();
});

test("a native drag while scrolled up does not pick up the browser's rounding of each output layout write", () => {
  const { scroller, container, userScrolls } = setup({ clientHeight: 325, totalLines: 2100 });
  let physicalTop = 0;
  Object.defineProperty(container, "scrollTop", {
    get: () => physicalTop,
    set: (top: number) => { physicalTop = Math.floor(top * 2) / 2; },
  });
  const cap = { baseY: 2000, rows: 20, cellH: 16.25, subRow: 0, selection: () => null };
  scroller.activate();
  scroller.sync({ ...cap, fromBottom: 60, hadOutput: false, syncScrollTop: true });
  container.dispatch("scroll");
  scroller.sync({ ...cap, baseY: 2001, fromBottom: 61, hadOutput: true, syncScrollTop: false });
  // The layout requested a quarter-pixel position that this scrollport could not represent.
  // Only the next one-pixel compositor displacement belongs in the terminal's scroll state.
  physicalTop -= 1;
  container.dispatch("scroll");
  expect(userScrolls).toEqual([{ fromBottom: 61, subRow: 1 }]);
  scroller.dispose();
});

test("PTY output arriving during a programmatic pin updates the pinned bottom target", () => {
  const { scroller, container, lines, userScrolls, flushRaf } = setup({ totalLines: 225, withRaf: true });
  scroller.activate();
  scroller.sync(atBottom);
  // Before the 2-rAF pin finishes, 5 new lines arrive at bottom (`baseY` 200 -> 205).
  scroller.sync({ ...atBottom, baseY: 205, syncScrollTop: false });
  expect(container.scrollTop).toBe(205 * 16);
  // The scroll event for the updated bottom is accepted without snapping back to 200 * 16.
  container.dispatch("scroll");
  expect(container.scrollTop).toBe(205 * 16);
  expect(userScrolls).toEqual([]);
  const visible = container.children.filter((c) => c.className === "ghostty-row");
  expect(visible[19]!.innerHTML).toBe(lines[224]!);
  flushRaf();
  flushRaf();
  scroller.dispose();
});

test("deactivate and dispose clean up scrollTop and listeners", () => {
  const { scroller, container, userScrolls } = setup();
  scroller.activate();
  scroller.sync(atBottom);
  scroller.deactivate();
  expect(scroller.active).toBe(false);
  expect(container.scrollTop).toBe(0);
  container.scrollTop = 100;
  container.dispatch("scroll");
  expect(userScrolls).toEqual([]);

  scroller.dispose();
  expect(container.listeners.get("scroll")?.size ?? 0).toBe(0);
  expect(container.listeners.get("touchstart")?.size ?? 0).toBe(0);
});

test("applies dirty frameRows on reset even when hadOutput is false", () => {
  const { scroller, container, lines } = setup({ clientHeight: 80, totalLines: 5 });
  scroller.activate();
  scroller.sync({ ...atBottom, baseY: 0, rows: 5 });
  expect(container.children.filter((c) => c.className === "ghostty-row")[0]!.innerHTML).toBe(lines[0]!);

  // Dirty frameRows from reset (`hadOutput: false`) clears stale text without requiring a pool reset.
  const blankFrame = new Map<number, GhosttyRun[]>(
    Array.from({ length: 5 }, (_, y) => [y, [{ x: 0, fg: null, bg: null, flags: 0, cells: [{ text: "", wide: false }] }]]),
  );
  scroller.sync({ ...atBottom, baseY: 0, rows: 5, hadOutput: false, frameRows: blankFrame, syncScrollTop: false });
  const visible = container.children.filter((c) => c.className === "ghostty-row");
  expect(visible.every((c) => c.innerHTML === "")).toBe(true);
  scroller.dispose();
});

test("keeps mounted rows inside the visible scrollport when output arrives while stopped a fraction of a row above bottom", () => {
  const { scroller, container, lines } = setup({ clientHeight: 80, totalLines: 140 });
  scroller.activate();
  scroller.sync({ ...atBottom, baseY: 20, rows: 5 });
  // Stop 8px (half a row) above bottom: fromBottom === 0, subRow === 8.
  container.dispatch("scroll");
  container.scrollTop = 20 * 16 - 8;
  container.dispatch("scroll");

  // 100 new lines arrive (`baseY` grows 20 -> 120, well past OVERSCAN).
  scroller.sync({ ...atBottom, baseY: 120, rows: 5, subRow: 8, syncScrollTop: false });

  expect(container.scrollTop).toBe(120 * 16 - 8);
  const visible = container.children.filter((c) => c.className === "ghostty-row");
  expect(visible.length).toBe(5);
  expect(visible[0]!.innerHTML).toBe(lines[120]!);
  const firstTop = topOf(container, visible[0]!);
  expect(firstTop).toBeGreaterThanOrEqual(container.scrollTop);
  expect(firstTop).toBeLessThan(container.scrollTop + container.clientHeight);
  scroller.dispose();
});

test("refreshes overscan history rows across real Ghostty page eviction at the history's byte budget", async () => {
  restores.push(stubGlobals({ document: { createElement: (tag: string) => makeFakeEl(tag) } }));
  const vt = await GhosttyVt.create(40, 5);
  try {
    vt.resize(40, 5, 8, 16);
    vt.setScrollback(200_000);
    const container = makeFakeEl("div", 5 * 16);
    const scroller = createNativeScroller({
      container: container as unknown as HTMLElement,
      flows,
      readRow: (screenY) => vt.rowRuns(screenY),
      buildRowHtml: (runs) => runs.flatMap((r) => r.cells.map((c) => c.text)).join("").trimEnd(),
      onUserScroll() {},
    });
    scroller.activate();

    const syncFromVt = (syncScrollTop: boolean) => {
      const frameRows = new Map<number, GhosttyRun[]>();
      vt.frame((y, runs) => { frameRows.set(y, runs); });
      const history = vt.history();
      const baseY = history.scrollback;
      scroller.sync({ ...atBottom, baseY, rows: 5, frameRows, syncScrollTop });
      return { history, baseY };
    };

    // Fill the 200 kB budget (a few hundred rows of 40 columns), then write enough lines in one burst that whole
    // Ghostty pages leave the top: the rows mounted above the screen then hold other lines than before.
    vt.write(Array.from({ length: 6100 }, (_, i) => `L${i}`).join("\r\n") + "\r\n");
    const before = syncFromVt(true);

    vt.write(Array.from({ length: 2266 }, (_, i) => `L${6100 + i}`).join("\r\n") + "\r\n");
    const after = syncFromVt(false);
    expect(after.history.scrollback).toBeLessThan(before.history.scrollback + 2266);

    const rowImmediatelyAbove = container.children.find(
      (c) => c.className === "ghostty-row-buffer" && c.style["display"] !== "none" && topOf(container, c) === (after.baseY - 1) * 16,
    );
    const expectedText = vt.rowRuns(after.baseY - 1)?.flatMap((r) => r.cells.map((c) => c.text)).join("").trimEnd();
    expect(rowImmediatelyAbove?.innerHTML).toBe(expectedText!);
    expect(rowImmediatelyAbove?.innerHTML).toBe("L8361");
    scroller.dispose();
  } finally {
    vt.dispose();
  }
});

test("a window that moves down and back up keeps one row per line, in line order, with none mounted outside it", () => {
  const { scroller, container, lines, userScrolls } = setup({ totalLines: 520 });
  scroller.activate();
  scroller.sync({ ...atBottom, baseY: 500, fromBottom: 300 });
  // The scroll event of that programmatic move is ignored.
  container.dispatch("scroll");
  const mounted = () => container.children.filter((c) => c.className !== "ghostty-scroll-spacer" && c.style["display"] !== "none");
  const lineOf = (el: FakeEl) => topOf(container, el) / 16;
  const scrollToLine = (topLine: number) => {
    container.scrollTop = topLine * 16;
    container.dispatch("scroll");
  };

  // Down 30 rows, past the refill margin: the window moves from lines 164..255 to 194..285.
  scrollToLine(230);
  expect(userScrolls.at(-1)).toEqual({ fromBottom: 270, subRow: 0 });
  expect(mounted().map(lineOf)).toEqual(Array.from({ length: 92 }, (_, i) => 194 + i));

  // Back up 30 rows: lines 164..255 again, each mounted once.
  scrollToLine(200);
  const rows = mounted();
  expect(rows.map(lineOf)).toEqual(Array.from({ length: 92 }, (_, i) => 164 + i));
  expect(rows.map((el) => el.innerHTML)).toEqual(Array.from({ length: 92 }, (_, i) => lines[164 + i]!));
  scroller.dispose();
});

test("tells its own scroll writes as layout scrolls, so a drawer swipe begun on the terminal keeps its stroke while output is followed", () => {
  const { scroller, container } = setup({ totalLines: 225 });
  const told: string[] = [];
  Object.assign(container, { dispatchEvent: (event: Event) => { told.push(event.type); return true; } });
  const scrollTo = container.scrollTo.bind(container);
  container.scrollTo = (opts) => {
    told.push("write");
    scrollTo(opts);
  };
  scroller.activate();
  scroller.sync(atBottom);
  expect(told).toEqual([LAYOUT_SCROLL_START, "write", LAYOUT_SCROLL_END]);

  // Five new lines while the view follows the bottom: the move to the new end is told too.
  told.length = 0;
  scroller.sync({ ...atBottom, baseY: 205, syncScrollTop: false });
  expect(container.scrollTop).toBe(205 * 16);
  expect(told).toEqual([LAYOUT_SCROLL_START, LAYOUT_SCROLL_END]);
  scroller.dispose();
});
