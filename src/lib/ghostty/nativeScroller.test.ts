import { afterEach, expect, test } from "bun:test";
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
      const spacer = el.children.find((child) => child.className === "ghostty-scroll-spacer");
      const h = spacer ? Number.parseFloat(spacer.style["height"] ?? "0") : 0;
      return Number.isFinite(h) ? h : 0;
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

const origDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const origRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
const origCancelRaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

afterEach(() => {
  if (origDocument) Object.defineProperty(globalThis, "document", origDocument);
  else delete (globalThis as { document?: unknown }).document;
  if (origRaf) Object.defineProperty(globalThis, "requestAnimationFrame", origRaf);
  else delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  if (origCancelRaf) Object.defineProperty(globalThis, "cancelAnimationFrame", origCancelRaf);
  else delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
});

function setup(options: { clientHeight?: number; totalLines?: number; withRaf?: boolean; scrollEnd?: boolean } = {}) {
  const { clientHeight = 320, totalLines = 220, withRaf = false, scrollEnd = false } = options;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: (tag: string) => makeFakeEl(tag) },
  });
  const rafQueue: Array<() => void> = [];
  if (withRaf) {
    let nextId = 1;
    const byId = new Map<number, () => void>();
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      value: (cb: () => void) => {
        const id = nextId++;
        byId.set(id, cb);
        rafQueue.push(() => {
          const fn = byId.get(id);
          if (!fn) return;
          byId.delete(id);
          fn();
        });
        return id;
      },
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      value: (id: number) => { byId.delete(id); },
    });
  } else {
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
  }

  const lines = Array.from({ length: totalLines }, (_, i) => `LINE-${i}`);
  const container = makeFakeEl("div", clientHeight);
  // a browser that sends scrollend (Chrome) tells the scroller when a fling is over
  if (scrollEnd) Object.assign(container, { onscrollend: null });
  const userScrolls: Array<{ fromBottom: number; subRow: number }> = [];
  const scroller = createNativeScroller({
    container: container as unknown as HTMLElement,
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
    const batch = rafQueue.splice(0);
    for (const fn of batch) fn();
  };
  return { scroller, container, lines, userScrolls, flushRaf };
}

test("mounts overscan window in ascending DOM order with visible rows tagged .ghostty-row", () => {
  const { scroller, container } = setup({ clientHeight: 320, totalLines: 220 });
  scroller.activate();
  scroller.sync({
    baseY: 200,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });

  const spacer = container.children.find((c) => c.className === "ghostty-scroll-spacer");
  expect(spacer?.style["height"]).toBe("3520px");
  expect(container.scrollTop).toBe(3200);

  const visible = container.children.filter((c) => c.className === "ghostty-row");
  const buffered = container.children.filter((c) => c.className === "ghostty-row-buffer" && c.style["display"] !== "none");
  expect(visible.length).toBe(20);
  expect(visible[0]!.innerHTML).toBe("LINE-200");
  expect(visible[19]!.innerHTML).toBe("LINE-219");
  expect(buffered.length).toBe(36);
  expect(buffered[0]!.innerHTML).toBe("LINE-164");

  const activeRows = container.children.filter((c) => c.className !== "ghostty-scroll-spacer" && c.style["display"] !== "none");
  const tops = activeRows.map((c) => Number.parseFloat(c.style["top"] ?? "0"));
  for (let i = 1; i < tops.length; i++) expect(tops[i]!).toBeGreaterThan(tops[i - 1]!);
  scroller.dispose();
});

test("scrolling up refills overscan, recycles rows without leaking DOM nodes, and preserves ascending order", () => {
  const { scroller, container, userScrolls } = setup({ clientHeight: 320, totalLines: 220 });
  scroller.activate();
  scroller.sync({
    baseY: 200,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });
  // First synthetic scroll matching programmatic scrollTop is ignored.
  container.dispatch("scroll");
  expect(userScrolls).toEqual([]);

  // User scrolls up 80 rows (1280px + 4px sub-row).
  container.scrollTop = 3200 - (80 * 16 + 4);
  container.dispatch("scroll");
  expect(userScrolls).toEqual([{ fromBottom: 80, subRow: 4 }]);

  const visible = container.children.filter((c) => c.className === "ghostty-row");
  expect(visible.length).toBe(20);
  expect(visible[0]!.innerHTML).toBe("LINE-120");
  expect(visible[19]!.innerHTML).toBe("LINE-139");

  // Scroll all the way to the top: total DOM rows remain bounded by viewport + 2*overscan.
  container.scrollTop = 0;
  container.dispatch("scroll");
  expect(userScrolls.at(-1)).toEqual({ fromBottom: 200, subRow: 0 });
  const visibleAtTop = container.children.filter((c) => c.className === "ghostty-row");
  expect(visibleAtTop[0]!.innerHTML).toBe("LINE-0");
  expect(visibleAtTop[19]!.innerHTML).toBe("LINE-19");

  const totalRowNodes = container.children.filter((c) => c.className !== "ghostty-scroll-spacer").length;
  expect(totalRowNodes).toBeLessThanOrEqual(20 + 72);

  const activeRows = container.children.filter((c) => c.className !== "ghostty-scroll-spacer" && c.style["display"] !== "none");
  const tops = activeRows.map((c) => Number.parseFloat(c.style["top"] ?? "0"));
  for (let i = 1; i < tops.length; i++) expect(tops[i]!).toBeGreaterThan(tops[i - 1]!);
  scroller.dispose();
});

test("re-indexes surviving rows in place when scrollback prunes from the top", () => {
  const { scroller, container, lines } = setup({ clientHeight: 320, totalLines: 225 });
  scroller.activate();
  scroller.sync({
    baseY: 200,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 50,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });
  const beforeTop = container.scrollTop;
  // Scrollback capped: 5 lines pruned from the top (`hidden` 0 -> 5), `baseY` unchanged at 200.
  scroller.sync({
    baseY: 200,
    hidden: 5,
    rows: 20,
    cellH: 16,
    fromBottom: 55,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: false,
  });
  expect(container.scrollTop).toBe(beforeTop - 5 * 16);
  const visible = container.children.filter((c) => c.className === "ghostty-row");
  // Buffer line 145 with hidden=5 maps to screenY 150 (`LINE-150`), the exact same line shown before pruning.
  expect(visible[0]!.innerHTML).toBe(lines[150]!);
  expect(visible[0]!.style["top"]).toBe(`${145 * 16}px`);
  scroller.dispose();
});

test("programmatic jump cancels fling and snaps back a stale 1-frame compositor delta without emitting user scroll", () => {
  const { scroller, container, userScrolls, flushRaf } = setup({ clientHeight: 320, totalLines: 220, withRaf: true });
  scroller.activate();
  scroller.sync({
    baseY: 200,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });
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
  scroller.sync({
    baseY: 200,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: false,
    selection: () => null,
    syncScrollTop: true,
  });
  container.dispatch("touchstart");
  container.scrollTop = 3200 - 48;
  container.dispatch("scroll");
  expect(userScrolls.at(-1)).toEqual({ fromBottom: 3, subRow: 0 });
  scroller.dispose();
});

test("a touch on moving history is left to scroll, and only its tap's mouse events and focus are taken", () => {
  const { scroller, container, userScrolls } = setup({ clientHeight: 320, totalLines: 220, scrollEnd: true });
  scroller.activate();
  scroller.sync({ baseY: 200, hidden: 0, rows: 20, cellH: 16, fromBottom: 0, subRow: 0, hadOutput: true, selection: () => null, syncScrollTop: true });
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
  const names = ["HTMLElement", "HTMLTextAreaElement", "HTMLInputElement"] as const;
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  Object.assign(globalThis, { HTMLElement: FakeElement, HTMLTextAreaElement: FakeTextArea, HTMLInputElement: class extends FakeElement {} });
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
  } finally {
    names.forEach((name, index) => {
      const descriptor = saved[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    });
  }
});

test("a fractional native drag coalesced with capped output keeps its movement", () => {
  const { scroller, container, userScrolls } = setup({ clientHeight: 320, totalLines: 2100 });
  const atCap = { baseY: 2000, hidden: 60, rows: 20, cellH: 16, subRow: 0, selection: () => null };
  scroller.activate();
  scroller.sync({ ...atCap, fromBottom: 60, hadOutput: false, syncScrollTop: true });
  container.dispatch("scroll");
  expect(userScrolls).toEqual([]);

  // One new row advances the cap. Chrome may coalesce this layout scroll and a subsequent
  // two-device-pixel finger movement into the same event (about 0.76 CSS px on the QA AVD).
  scroller.sync({ ...atCap, hidden: 61, fromBottom: 61, hadOutput: true, syncScrollTop: false });
  container.scrollTop -= 0.75;
  container.dispatch("scroll");
  expect(userScrolls).toEqual([{ fromBottom: 61, subRow: 0.75 }]);
  scroller.dispose();
});

test("a capped native drag does not pick up the browser's rounding of each output layout write", () => {
  const { scroller, container, userScrolls } = setup({ clientHeight: 325, totalLines: 2100 });
  let physicalTop = 0;
  Object.defineProperty(container, "scrollTop", {
    get: () => physicalTop,
    set: (top: number) => { physicalTop = Math.floor(top * 2) / 2; },
  });
  const cap = { baseY: 2000, hidden: 60, rows: 20, cellH: 16.25, subRow: 0, selection: () => null };
  scroller.activate();
  scroller.sync({ ...cap, fromBottom: 60, hadOutput: false, syncScrollTop: true });
  container.dispatch("scroll");
  scroller.sync({ ...cap, hidden: 61, fromBottom: 61, hadOutput: true, syncScrollTop: false });
  // The layout requested a quarter-pixel position that this scrollport could not represent.
  // Only the next one-pixel compositor displacement belongs in the terminal's scroll state.
  physicalTop -= 1;
  container.dispatch("scroll");
  expect(userScrolls).toEqual([{ fromBottom: 61, subRow: 1 }]);
  scroller.dispose();
});

test("PTY output arriving during a programmatic pin updates the pinned bottom target", () => {
  const { scroller, container, lines, userScrolls, flushRaf } = setup({ clientHeight: 320, totalLines: 225, withRaf: true });
  scroller.activate();
  scroller.sync({
    baseY: 200,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });
  // Before the 2-rAF pin finishes, 5 new lines arrive at bottom (`baseY` 200 -> 205).
  scroller.sync({
    baseY: 205,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: false,
  });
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
  const { scroller, container, userScrolls } = setup({ clientHeight: 320, totalLines: 220 });
  scroller.activate();
  scroller.sync({
    baseY: 200,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });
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
  scroller.sync({
    baseY: 0,
    hidden: 0,
    rows: 5,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });
  expect(container.children.filter((c) => c.className === "ghostty-row")[0]!.innerHTML).toBe(lines[0]!);

  // Dirty frameRows from reset (`hadOutput: false`) clears stale text without requiring a pool reset.
  const blankFrame = new Map<number, GhosttyRun[]>(
    Array.from({ length: 5 }, (_, y) => [y, [{ x: 0, fg: null, bg: null, flags: 0, cells: [{ text: "", wide: false }] }]]),
  );
  scroller.sync({
    baseY: 0,
    hidden: 0,
    rows: 5,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: false,
    selection: () => null,
    frameRows: blankFrame,
    syncScrollTop: false,
  });
  const visible = container.children.filter((c) => c.className === "ghostty-row");
  expect(visible.every((c) => c.innerHTML === "")).toBe(true);
  scroller.dispose();
});

test("keeps mounted rows inside the visible scrollport when output arrives while stopped a fraction of a row above bottom", () => {
  const { scroller, container, lines } = setup({ clientHeight: 80, totalLines: 140 });
  scroller.activate();
  scroller.sync({
    baseY: 20,
    hidden: 0,
    rows: 5,
    cellH: 16,
    fromBottom: 0,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });
  // Stop 8px (half a row) above bottom: fromBottom === 0, subRow === 8.
  container.dispatch("scroll");
  container.scrollTop = 20 * 16 - 8;
  container.dispatch("scroll");

  // 100 new lines arrive (`baseY` grows 20 -> 120, well past OVERSCAN).
  scroller.sync({
    baseY: 120,
    hidden: 0,
    rows: 5,
    cellH: 16,
    fromBottom: 0,
    subRow: 8,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: false,
  });

  expect(container.scrollTop).toBe(120 * 16 - 8);
  const visible = container.children.filter((c) => c.className === "ghostty-row");
  expect(visible.length).toBe(5);
  expect(visible[0]!.innerHTML).toBe(lines[120]!);
  const firstTop = Number.parseFloat(visible[0]!.style["top"] ?? "0");
  expect(firstTop).toBeGreaterThanOrEqual(container.scrollTop);
  expect(firstTop).toBeLessThan(container.scrollTop + container.clientHeight);
  scroller.dispose();
});

test("refreshes overscan history rows across real Ghostty page eviction even when raw scrollback stays equal", async () => {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: (tag: string) => makeFakeEl(tag) },
  });
  const vt = await GhosttyVt.create(40, 5);
  try {
    vt.resize(40, 5, 8, 16);
    vt.setScrollback(2000);
    const container = makeFakeEl("div", 5 * 16);
    const scroller = createNativeScroller({
      container: container as unknown as HTMLElement,
      readRow: (screenY) => vt.rowRuns(screenY),
      buildRowHtml: (runs) => runs.flatMap((r) => r.cells.map((c) => c.text)).join("").trimEnd(),
      onUserScroll() {},
    });
    scroller.activate();

    const syncFromVt = (syncScrollTop: boolean) => {
      const frameRows = new Map<number, GhosttyRun[]>();
      vt.frame((y, runs) => { frameRows.set(y, runs); });
      const history = vt.history();
      const hidden = Math.max(0, history.scrollback - vt.scrollback);
      const baseY = Math.max(0, history.scrollback - hidden);
      scroller.sync({
        baseY,
        hidden,
        rows: 5,
        cellH: 16,
        fromBottom: 0,
        subRow: 0,
        hadOutput: true,
        selection: () => null,
        frameRows,
        syncScrollTop,
      });
      return { history, hidden, baseY };
    };

    // Fill past Ghostty's 2,000-line cap so `hidden > 0`, then write enough lines in one burst to
    // trigger a full Ghostty page eviction leaving raw scrollback identical before and after.
    vt.write(Array.from({ length: 6100 }, (_, i) => `L${i}`).join("\r\n") + "\r\n");
    const before = syncFromVt(true);

    vt.write(Array.from({ length: 2266 }, (_, i) => `L${6100 + i}`).join("\r\n") + "\r\n");
    const after = syncFromVt(false);
    expect(after.history.scrollback).toBe(before.history.scrollback);

    const rowImmediatelyAbove = container.children.find(
      (c) => c.className === "ghostty-row-buffer" && c.style["display"] !== "none" && c.style["top"] === `${(after.baseY - 1) * 16}px`,
    );
    const expectedText = vt.rowRuns(after.hidden + after.baseY - 1)?.flatMap((r) => r.cells.map((c) => c.text)).join("").trimEnd();
    expect(rowImmediatelyAbove?.innerHTML).toBe(expectedText!);
    expect(rowImmediatelyAbove?.innerHTML).toBe("L8361");
    scroller.dispose();
  } finally {
    vt.dispose();
  }
});

test("a window that moves down and back up keeps one row per line, in line order, with none mounted outside it", () => {
  const { scroller, container, lines, userScrolls } = setup({ clientHeight: 320, totalLines: 520 });
  scroller.activate();
  scroller.sync({
    baseY: 500,
    hidden: 0,
    rows: 20,
    cellH: 16,
    fromBottom: 300,
    subRow: 0,
    hadOutput: true,
    selection: () => null,
    syncScrollTop: true,
  });
  // The scroll event of that programmatic move is ignored.
  container.dispatch("scroll");
  const mounted = () => container.children.filter((c) => c.className !== "ghostty-scroll-spacer" && c.style["display"] !== "none");
  const lineOf = (el: FakeEl) => Number.parseFloat(el.style["top"] ?? "0") / 16;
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
  const { scroller, container } = setup({ clientHeight: 320, totalLines: 225 });
  const told: string[] = [];
  Object.assign(container, { dispatchEvent: (event: Event) => { told.push(event.type); return true; } });
  const scrollTo = container.scrollTo.bind(container);
  container.scrollTo = (opts) => {
    told.push("write");
    scrollTo(opts);
  };
  scroller.activate();
  const atBottom = { hidden: 0, rows: 20, cellH: 16, fromBottom: 0, subRow: 0, hadOutput: true, selection: () => null };
  scroller.sync({ ...atBottom, baseY: 200, syncScrollTop: true });
  expect(told).toEqual([LAYOUT_SCROLL_START, "write", LAYOUT_SCROLL_END]);

  // Five new lines while the view follows the bottom: the move to the new end is told too.
  told.length = 0;
  scroller.sync({ ...atBottom, baseY: 205, syncScrollTop: false });
  expect(container.scrollTop).toBe(205 * 16);
  expect(told).toEqual([LAYOUT_SCROLL_START, LAYOUT_SCROLL_END]);
  scroller.dispose();
});
