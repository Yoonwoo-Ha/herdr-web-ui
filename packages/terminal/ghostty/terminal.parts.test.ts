import { afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { openPage, type Page } from "../../../next/bridge/lib/page.fixture.ts";
import { GhosttyTerminal } from "./terminal.ts";
import { GhosttyVt } from "./vt.ts";

/** The parts of the terminal its own tests reach: the engine, the drawing, the view and the layers it owns. */
interface Inside {
  vt: GhosttyVt | null;
  renderer: unknown;
  pending: boolean;
  failed: unknown;
  selection: unknown;
  dims: { cell: { width: number; height: number }; device: { width: number; height: number }; grid: { width: number; height: number } } | null;
  fromBottom: number;
  subRow: number;
  announceUntil: number;
  fitEngine(): void;
  flushDraw(): void;
  inputModes(): Record<string, unknown>;
  makeRowSelection(drawn: { start: [number, number]; end: [number, number]; column: boolean } | null, viewportY: number): (y: number) => readonly [number, number] | null;
  drawUnderline(range: { start: [number, number]; end: [number, number] } | null): void;
}
const inside = (term: GhosttyTerminal) => term as unknown as Inside;

const CELL = { width: 8, height: 16 };
const dimsFor = (cols: number, rows: number) => ({ cell: CELL, device: CELL, grid: { width: cols * CELL.width, height: rows * CELL.height } });
const history = (lines: number) => Array.from({ length: lines }, (_, row) => `history ${row}`).join("\r\n");

const saved = new Map<string, PropertyDescriptor | undefined>();
function setGlobal(key: string, value: unknown): void {
  if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, value });
}
const terms: GhosttyTerminal[] = [];
let page: Page | null = null;

afterEach(async () => {
  for (const term of terms.splice(0)) term.dispose();
  mock.restore();
  jest.useRealTimers();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
  await page?.close();
  page = null;
});

/**
 * A terminal with a real engine, a renderer that records when it drew, animation frames run at 60 Hz of the fake clock
 * and an element that records `data-scrolling`.
 */
async function clockedTerminal(cols = 20, rows = 6) {
  jest.useFakeTimers();
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 1;
  setGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(nextFrame, callback); return nextFrame++; });
  setGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
  setGlobal("document", { hidden: false, addEventListener() {}, removeEventListener() {} });
  const term = new GhosttyTerminal({ cols, rows });
  terms.push(term);
  const vt = await GhosttyVt.create(cols, rows);
  vt.resize(cols, rows, CELL.width, CELL.height);
  vt.setScrollback(1_000_000);
  const priv = inside(term);
  priv.vt = vt;
  priv.dims = dimsFor(cols, rows);
  priv.selection = { refresh() {}, drawnSelection: () => null, hasSelection: () => false, clearSelection() {}, dispose() {} };
  const drawn: number[] = [];
  priv.renderer = { draw: () => { drawn.push(performance.now()); return true; }, setPatch() {}, shift() {}, fit() {}, restyle() {}, dispose() {} };
  priv.pending = false;
  const attributes = new Map<string, boolean>();
  term.element = { toggleAttribute: (name: string, on: boolean) => { attributes.set(name, on); return on; }, dispatchEvent: () => true, remove() {} } as unknown as HTMLElement;
  const start = performance.now();
  /** one 16 ms step of the clock, then the animation frames due */
  const step = (): void => {
    jest.advanceTimersByTime(16);
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(performance.now());
  };
  return {
    term, vt, priv, drawn, step,
    scrolling: () => attributes.get("data-scrolling") ?? false,
    until(ms: number) { while (performance.now() - start < ms) step(); },
    elapsed: () => performance.now() - start,
  };
}

describe("pixel scrolling", () => {
  test("a move of a few rows lands at once on whole rows, and the terminal is marked scrolling until it settles", async () => {
    const t = await clockedTerminal();
    t.vt.write(history(100));
    t.term.scrollPixels(-2 * CELL.height);
    expect([t.priv.fromBottom, t.priv.subRow, t.scrolling()]).toEqual([2, 0, true]);
    t.until(200);
    expect([t.priv.fromBottom, t.priv.subRow, t.scrolling()]).toEqual([2, 0, false]);
  });

  test("a view left part of a row down settles on the nearest whole row a moment after the last move", async () => {
    const t = await clockedTerminal();
    t.vt.write(history(100));
    t.term.scrollPixels(-10);
    expect([t.priv.fromBottom, t.priv.subRow]).toEqual([0, 10]);
    t.until(100);
    expect([t.priv.fromBottom, t.priv.subRow]).toEqual([0, 10]);
    t.until(600);
    expect([t.priv.fromBottom, t.priv.subRow, t.scrolling()]).toEqual([1, 0, false]);

    t.term.scrollPixels(-5);
    expect([t.priv.fromBottom, t.priv.subRow]).toEqual([1, 5]);
    t.until(1200);
    expect([t.priv.fromBottom, t.priv.subRow, t.scrolling()]).toEqual([1, 0, false]);
  });

  test("a move of many rows at once glides there over frames instead of jumping", async () => {
    const t = await clockedTerminal();
    t.vt.write(history(100));
    t.term.scrollPixels(-10 * CELL.height);
    expect(t.priv.fromBottom).toBe(0);
    expect(t.scrolling()).toBe(true);
    t.step();
    expect(t.priv.fromBottom).toBeGreaterThan(0);
    expect(t.priv.fromBottom).toBeLessThan(10);
    t.until(1000);
    expect([t.priv.fromBottom, t.priv.subRow, t.scrolling()]).toEqual([10, 0, false]);
  });

  test("a glide stops at the oldest row kept, and scrolling to the bottom ends it at once", async () => {
    const t = await clockedTerminal();
    t.vt.write(history(10));
    const kept = t.vt.history().scrollback;
    t.term.scrollPixels(-50 * CELL.height);
    t.until(1000);
    expect([t.priv.fromBottom, t.priv.subRow]).toEqual([kept, 0]);
    t.term.scrollPixels(-1);
    expect([t.priv.fromBottom, t.priv.subRow]).toEqual([kept, 0]);
    t.term.scrollPixels(20 * CELL.height);
    t.term.scrollToBottom();
    expect([t.priv.fromBottom, t.priv.subRow, t.scrolling()]).toEqual([0, 0, false]);
    t.until(1500);
    expect(t.priv.fromBottom).toBe(0);
  });
});

describe("drawing paced through a flood", () => {
  /** a write of more than a flood's worth (drawPace.ts FLOOD_CHARS) every 16 ms from now until `ms` */
  const flood = (t: Awaited<ReturnType<typeof clockedTerminal>>, ms: number) => {
    const chunk = `${"x".repeat(5000)}\r\n`;
    for (let at = Math.ceil(t.elapsed()); at < ms; at += 16) setTimeout(() => t.term.write(chunk), at - t.elapsed());
  };

  test("after a few frames of a flood, frames for output wait out the pause instead of drawing every frame", async () => {
    const t = await clockedTerminal();
    flood(t, 1000);
    t.until(1000);
    const late = t.drawn.filter((at) => at >= 300);
    expect(late.length).toBeGreaterThan(0);
    expect(late.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < late.length; i++) expect(late[i]! - late[i - 1]!).toBeGreaterThanOrEqual(96);
  });

  test("a screen of Hangul redrawn again and again is drawn as soon from compressed output as from plain text", async () => {
    const redraw = `\x1b[H${"가".repeat(1500)}`;
    const drawnFrom = async (chunk: string | Uint8Array): Promise<number[]> => {
      const t = await clockedTerminal();
      const start = performance.now();
      for (let at = 0; at < 1000; at += 48) setTimeout(() => t.term.write(chunk), at);
      t.until(1000);
      return t.drawn.map((at) => at - start);
    };
    const text = await drawnFrom(redraw);
    expect(text.length).toBeGreaterThanOrEqual(20);
    expect(await drawnFrom(new TextEncoder().encode(redraw))).toEqual(text);
  });

  test("a flood of compressed Hangul is still paced", async () => {
    const t = await clockedTerminal();
    const chunk = new TextEncoder().encode(`${"가".repeat(5000)}\r\n`);
    for (let at = 0; at < 1000; at += 16) setTimeout(() => t.term.write(chunk), at);
    t.until(1000);
    const late = t.drawn.filter((at) => at >= 300);
    expect(late.length).toBeGreaterThan(0);
    expect(late.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < late.length; i++) expect(late[i]! - late[i - 1]!).toBeGreaterThanOrEqual(96);
  });

  test("output reported parsed as the mount reports it, with nothing predicted, keeps the flood's pause", async () => {
    const t = await clockedTerminal();
    const chunk = `${"x".repeat(5000)}\r\n`;
    let seq = 0;
    for (let at = Math.ceil(t.elapsed()); at < 1000; at += 16) {
      setTimeout(() => {
        const frame = ++seq;
        t.term.noteOutputReceived(frame, true);
        t.term.write(chunk, () => t.term.noteOutputParsed(frame));
      }, at - t.elapsed());
    }
    t.until(1000);
    const late = t.drawn.filter((at) => at >= 300);
    expect(late.length).toBeGreaterThan(0);
    expect(late.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < late.length; i++) expect(late[i]! - late[i - 1]!).toBeGreaterThanOrEqual(96);
  });

  test("a key typed during a flood has the frame waiting out the pause drawn at once", async () => {
    const t = await clockedTerminal();
    const chunk = `${"x".repeat(5000)}\r\n`;
    // a flood's writes, one a step, until one is parsed and its frame waits out the pause; then no more output comes
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      const drawn = t.drawn.length;
      t.term.write(chunk);
      t.step();
      waiting = i > 4 && t.drawn.length === drawn;
    }
    expect(waiting).toBe(true);
    const typedAt = t.elapsed();
    const before = t.drawn.length;
    t.term.noteTyping();
    t.step();
    expect(t.drawn.length).toBe(before + 1);
    expect(t.drawn.at(-1)! - typedAt).toBeLessThanOrEqual(16);
  });
});

describe("modes", () => {
  const modesAfter = async (sequence: string) => {
    const term = new GhosttyTerminal({ cols: 20, rows: 4 });
    terms.push(term);
    const vt = await GhosttyVt.create(20, 4);
    inside(term).vt = vt;
    vt.write(sequence);
    return { term, modes: term.modes, input: inside(term).inputModes() };
  };

  test("an unopened terminal reports xterm's defaults", () => {
    const term = new GhosttyTerminal({ cols: 20, rows: 4 });
    terms.push(term);
    expect(term.modes).toEqual({
      mouseTrackingMode: "none", bracketedPasteMode: false, synchronizedOutputMode: false,
      applicationCursorKeysMode: false, applicationKeypadMode: false, sendFocusMode: false,
    });
    expect(inside(term).inputModes()).toEqual({
      applicationCursorKeys: false, applicationKeypad: false, bracketedPaste: false, sendFocus: false,
      mouseProtocol: "none", mouseEncoding: "default", alternateScreen: false,
    });
    expect([term.mouseTrackingMode, term.isAlternate]).toEqual(["none", false]);
  });

  test("the program's modes read back under xterm's names", async () => {
    const { term, modes, input } = await modesAfter("\x1b[?1h\x1b=\x1b[?2004h\x1b[?1004h\x1b[?1000h\x1b[?1006h\x1b[?1049h");
    expect(modes).toEqual({
      mouseTrackingMode: "vt200", bracketedPasteMode: true, synchronizedOutputMode: false,
      applicationCursorKeysMode: true, applicationKeypadMode: true, sendFocusMode: true,
    });
    expect(input).toEqual({
      applicationCursorKeys: true, applicationKeypad: true, bracketedPaste: true, sendFocus: true,
      mouseProtocol: "vt200", mouseEncoding: "sgr", alternateScreen: true,
    });
    expect([term.mouseTrackingMode, term.isAlternate]).toEqual(["vt200", true]);
  });

  test("each mouse tracking mode and encoding has its xterm name", async () => {
    const seen: unknown[] = [];
    for (const [sequence] of [["\x1b[?9h"], ["\x1b[?1002h"], ["\x1b[?1003h\x1b[?1016h"], ["\x1b[?1000h\x1b[?1005h"], ["\x1b[?1000h\x1b[?1015h"]]) {
      const { term, input } = await modesAfter(sequence!);
      seen.push([term.modes.mouseTrackingMode, term.mouseTrackingMode, input["mouseProtocol"], input["mouseEncoding"]]);
    }
    expect(seen).toEqual([
      ["x10", "x10", "x10", "default"],
      ["drag", "drag", "drag", "default"],
      ["any", "any", "any", "sgrPixels"],
      ["vt200", "vt200", "vt200", "default"],
      ["vt200", "vt200", "vt200", "default"],
    ]);
  });
});

describe("events", () => {
  test("a listener added while an event fires hears the next one, and one disposed in its own call hears no more", async () => {
    const t = await clockedTerminal();
    t.vt.write(history(100));
    const heard: string[] = [];
    const first = t.term.onScroll(() => {
      heard.push("first");
      first.dispose();
      t.term.onScroll(() => heard.push("added"));
    });
    t.term.scrollLines(-1);
    expect(heard).toEqual(["first"]);
    t.term.scrollLines(-1);
    expect(heard).toEqual(["first", "added"]);
  });
});

describe("the write queue", () => {
  test("writes are parsed in a task after the call, in order, each callback once, however many come", () => {
    jest.useFakeTimers();
    const term = new GhosttyTerminal({ cols: 20, rows: 4 });
    terms.push(term);
    const priv = inside(term);
    priv.pending = false;
    priv.failed = new Error("offline");
    const calls: number[] = [];
    for (let i = 0; i < 200; i++) {
      term.write(`w${i}`, () => {
        calls.push(i);
        // a write from a callback, once in a while, joins the end of the queue
        if (i % 50 === 0) term.write(`late${i}`, () => calls.push(1000 + i));
      });
    }
    expect(calls).toEqual([]);
    jest.runAllTimers();
    expect(calls).toEqual([...Array.from({ length: 200 }, (_, i) => i), 1000, 1050, 1100, 1150]);
  });

  test("a long queue yields to the page once a task has parsed for its budget, and goes on in the next", () => {
    jest.useFakeTimers();
    const term = new GhosttyTerminal({ cols: 20, rows: 4 });
    terms.push(term);
    const priv = inside(term);
    priv.pending = false;
    priv.failed = new Error("offline");
    const calls: number[] = [];
    for (let i = 0; i < 10; i++) term.write(`w${i}`, () => calls.push(i));
    // every read of the clock is 5 ms later: a drain sees its budget spent after a few writes
    let now = 0;
    spyOn(performance, "now").mockImplementation(() => (now += 5));
    jest.runOnlyPendingTimers();
    const first = calls.length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(10);
    jest.runAllTimers();
    expect(calls).toEqual(Array.from({ length: 10 }, (_, i) => i));
  });
});

/** a terminal opened in happy-dom with its engine in, history written, and the cell the font would give it */
async function openedTerminal({ scrollback = 1_000_000, lines = 100 } = {}) {
  page = openPage();
  const window = page.window;
  for (const [key, value] of Object.entries({
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    HTMLElement: window.HTMLElement, HTMLDivElement: window.HTMLDivElement, HTMLTextAreaElement: window.HTMLTextAreaElement,
    Element: window.Element, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
    MouseEvent: window.MouseEvent, PointerEvent: window.PointerEvent, WheelEvent: window.WheelEvent, InputEvent: window.InputEvent,
    CompositionEvent: window.CompositionEvent, ResizeObserver: window.ResizeObserver,
  })) setGlobal(key, value);
  const host = document.createElement("div");
  page.container.append(host);
  const term = new GhosttyTerminal({ cols: 20, rows: 6, scrollback, theme: { background: "#101010", foreground: "#e0e0e0" } });
  terms.push(term);
  term.open(host);
  await new Promise<void>((resolve) => term.write(history(lines), resolve));
  const priv = inside(term);
  priv.dims = dimsFor(20, 6);
  priv.fitEngine();
  return { host, term, priv };
}

describe("the opened terminal", () => {
  test("is built in xterm's structure and class names, and taken down by dispose", async () => {
    const { host, term } = await openedTerminal();
    const element = term.element!;
    expect(host.dataset["renderer"]).toBe("ghostty");
    expect([element.className, element.dir, element.parentElement === host]).toEqual(["terminal xterm ovis-terminal", "ltr", true]);
    const [viewport, screen] = [...element.children] as HTMLElement[];
    expect(element.children).toHaveLength(2);
    expect(viewport!.className).toBe("xterm-viewport");
    expect([viewport!.style.position, viewport!.style.background]).toEqual(["absolute", "#101010"]);
    expect([screen!.className, screen!.style.position]).toEqual(["xterm-screen", "relative"]);
    const child = (name: string) => [...screen!.children].find((node) => node.classList.contains(name)) as HTMLElement;
    const layer = child("xterm-selection");
    expect([layer.getAttribute("aria-hidden"), layer.style.position, layer.style.pointerEvents]).toEqual(["true", "absolute", "none"]);
    expect(screen!.firstElementChild).toBe(layer);
    expect(child("xterm-helpers")).toBeDefined();
    const underline = child("ghostty-link");
    expect(underline.getAttribute("aria-hidden")).toBe("true");
    expect(term.textarea).toBeDefined();
    term.options.theme = { background: "#202020", foreground: "#e0e0e0" };
    expect(viewport!.style.background).toBe("#202020");
    term.dispose();
    expect([host.dataset["renderer"], element.isConnected]).toEqual([undefined, false]);
  });

  test("a link's underline is drawn one line a row, from its start to its end, and hidden without a link", async () => {
    const { term, priv } = await openedTerminal();
    const underline = term.element!.querySelector<HTMLElement>(".ghostty-link")!;
    priv.drawUnderline({ start: [3, 1], end: [5, 3] });
    expect(underline.style.display).toBe("block");
    const lines = [...underline.children].map((line) => {
      const { position, left, top, width, height } = (line as HTMLElement).style;
      return [position, left, top, width, height];
    });
    expect(lines).toEqual([
      ["absolute", "24px", "31px", "136px", "1px"],
      ["absolute", "0px", "47px", "160px", "1px"],
      ["absolute", "0px", "63px", "40px", "1px"],
    ]);
    expect([...underline.children].every((line) => (line as HTMLElement).className === "ghostty-link-line")).toBe(true);
    priv.drawUnderline(null);
    expect(underline.style.display).toBe("none");
  });

  test("a program can change blink without moving the cursor, and the option can disable it", async () => {
    const { term, priv } = await openedTerminal();
    const cursor = term.element!.querySelector<HTMLElement>(".ghostty-cursor")!;
    const blink = (shape: number) => {
      priv.vt!.write(`\x1b[${shape} q`);
      priv.flushDraw();
      return cursor.getAttribute("data-blink");
    };
    expect(blink(1)).toBe("false");
    term.options.cursorBlink = true;
    expect(cursor.getAttribute("data-blink")).toBe("true");
    expect(blink(2)).toBe("false");
    expect(blink(1)).toBe("true");
    term.options.cursorBlink = false;
    expect(cursor.getAttribute("data-blink")).toBe("false");
  });

  test("a wheel over history scrolls by its pixels, a line or a page of rows", async () => {
    const { host, priv } = await openedTerminal();
    host.dispatchEvent(new WheelEvent("wheel", { deltaY: -2, deltaMode: WheelEvent.DOM_DELTA_LINE }));
    expect([priv.fromBottom, priv.subRow]).toEqual([2, 0]);
    host.dispatchEvent(new WheelEvent("wheel", { deltaY: -24, deltaMode: WheelEvent.DOM_DELTA_PIXEL }));
    expect([priv.fromBottom, priv.subRow]).toEqual([3, 8]);
    // a mouse press lands on whole rows
    host.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse" }));
    expect([priv.fromBottom, priv.subRow]).toEqual([3, 0]);
    // a page is the screen's six rows, more than a few: it glides there over frames, run here on the fake clock
    jest.useFakeTimers();
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 1;
    setGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(nextFrame, callback); return nextFrame++; });
    setGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
    host.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, deltaMode: WheelEvent.DOM_DELTA_PAGE }));
    expect(priv.fromBottom).toBe(3);
    for (let step = 0; step < 120 && frames.size > 0; step++) {
      jest.advanceTimersByTime(16);
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(performance.now());
    }
    expect([priv.fromBottom, priv.subRow]).toEqual([9, 0]);
  });

  test("a wheel leaves the view alone where the screen keeps no history, and quiets the screen reader for a moment", async () => {
    const { host, term, priv } = await openedTerminal({ scrollback: 0 });
    expect(priv.announceUntil).toBe(0);
    host.dispatchEvent(new WheelEvent("wheel", { deltaY: -3, deltaMode: WheelEvent.DOM_DELTA_LINE }));
    expect(priv.fromBottom).toBe(0);
    expect(priv.announceUntil).toBeGreaterThan(performance.now());
    term.options.scrollback = 1_000_000;
    priv.announceUntil = 0;
    host.dispatchEvent(new WheelEvent("wheel", { deltaY: -3, deltaMode: WheelEvent.DOM_DELTA_LINE }));
    expect(priv.announceUntil).toBe(0);
  });

  test("the input layer's and the selection's events reach the terminal's listeners", async () => {
    const { term } = await openedTerminal();
    const heard: string[] = [];
    term.onUserInput((mouse) => heard.push(`user ${mouse}`));
    term.onData((data) => heard.push(`data ${data}`));
    term.onSelectionChange(() => heard.push("selection"));
    term.input("x");
    term.input("y", false);
    term.select(0, 0, 3);
    expect(heard).toEqual(["user false", "data x", "data y", "selection"]);
    expect(term.getSelection()).not.toBe("");
  });
});

describe("the selection's rows", () => {
  test("a line selection runs from its start to the row's end and from the row's start to its end; a block stays in its columns", () => {
    const term = new GhosttyTerminal({ cols: 20, rows: 4 });
    terms.push(term);
    const rows = (selected: (y: number) => readonly [number, number] | null) => [0, 1, 2, 3].map((y) => selected(y));
    const priv = inside(term);
    expect(rows(priv.makeRowSelection(null, 0))).toEqual([null, null, null, null]);
    expect(rows(priv.makeRowSelection({ start: [3, 11], end: [5, 13], column: false }, 10))).toEqual([null, [3, 20], [0, 20], [0, 5]]);
    // backwards, as a drag up makes it
    expect(rows(priv.makeRowSelection({ start: [9, 13], end: [2, 12], column: true }, 10))).toEqual([null, null, [2, 9], [2, 9]]);
    expect(rows(priv.makeRowSelection({ start: [4, 10], end: [4, 10], column: false }, 10))).toEqual([null, null, null, null]);
  });

  test("a kept row selection reads the width at each call, as the renderer repaints cached rows after a resize", () => {
    const term = new GhosttyTerminal({ cols: 20, rows: 4 });
    terms.push(term);
    const selected = inside(term).makeRowSelection({ start: [3, 11], end: [5, 13], column: false }, 10);
    expect(selected(2)).toEqual([0, 20]);
    term.resize(12, 4);
    expect([selected(1), selected(2)]).toEqual([[3, 12], [0, 12]]);
  });
});
