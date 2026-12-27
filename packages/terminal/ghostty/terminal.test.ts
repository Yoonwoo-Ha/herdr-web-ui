import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { GhosttyTerminal } from "./terminal.ts";
import { GhosttyEngine } from "../../ghostty-wasm/engine.ts";
import { GhosttyVt } from "./vt.ts";
import { NO_PREDICTION, type PredictionPatch, type PredictStatus } from "../terminalInput/predict.ts";
import { dispatch, fixture } from "../terminalInput/testDom.test.ts";

interface MinimalEl {
  style: Record<string, string>;
  children: MinimalEl[];
  replaceChildren(...nodes: MinimalEl[]): void;
}

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const originalRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
const originalCaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

afterEach(() => {
  if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
  else delete (globalThis as { document?: unknown }).document;
  if (originalRaf) Object.defineProperty(globalThis, "requestAnimationFrame", originalRaf);
  else delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  if (originalCaf) Object.defineProperty(globalThis, "cancelAnimationFrame", originalCaf);
  else delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
  jest.useRealTimers();
});

/**
 * A terminal with a real engine whose drawn frames are recorded as the number of rows they showed with text, at 60 Hz
 * frames of the fake clock: `at(ms, data)` writes as the server's frames come, `until(ms)` runs the clock and the frames.
 */
async function framedTerminal(cols: number, rows: number, { holds = false } = {}) {
  jest.useFakeTimers();
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 1;
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (callback: FrameRequestCallback) => { frames.set(nextFrame, callback); return nextFrame++; } });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: (id: number) => { frames.delete(id); } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { hidden: false, addEventListener() {}, removeEventListener() {} } });
  const term = new GhosttyTerminal({ cols, rows });
  // `holds`: the engine reports a program's synchronized updates (DEC 2026) to the terminal, as the terminal's own does
  const vt = await GhosttyVt.create(cols, rows, holds ? { onHold: (held) => (term as unknown as { held(held: boolean): void }).held(held) } : undefined);
  const filled = (): number => {
    let count = 0;
    for (let y = 0; y < rows; y++) if (vt.rowText(vt.history().scrollback + y)?.codes.some((code) => code > 32)) count++;
    return count;
  };
  const drawn: { t: number; filled: number }[] = [];
  const priv = term as unknown as { vt: GhosttyVt; renderer: unknown; pending: boolean; selection: unknown };
  priv.vt = vt;
  // the selection asks for a frame whenever output is parsed, as terminalSelection's refresh does
  priv.selection = { refresh: () => term.refresh(), drawnSelection: () => null, clearSelection() {}, dispose() {} };
  // with `holds`, a frame counts the rows the renderer is handed (the engine's frame, which a hold keeps), not the live grid
  const shown: string[] = [];
  const framed = (): number => {
    vt.frame((y, runs) => { shown[y] = runs.flatMap((run) => run.cells.map((cell) => cell.text)).join("").trim(); });
    return shown.filter((row) => row.length > 0).length;
  };
  priv.renderer = { draw: () => { drawn.push({ t: performance.now(), filled: holds ? framed() : filled() }); return true; }, setPatch() {}, shift() {}, fit() {}, restyle() {}, dispose() {} };
  priv.pending = false;
  const start = performance.now();
  return {
    term, drawn,
    at: (ms: number, data: string) => { setTimeout(() => term.write(data), ms - (performance.now() - start)); },
    until(ms: number) {
      while (performance.now() - start < ms) {
        jest.advanceTimersByTime(16);
        const due = [...frames.values()];
        frames.clear();
        for (const callback of due) callback(performance.now());
      }
    },
    since: (ms: number) => drawn.filter((frame) => frame.t - start >= ms),
  };
}

test("passes plain and styled bytes to the engine unchanged and still intercepts split hooks", async () => {
  const t = await framedTerminal(40, 4);
  const { term } = t;
  const write = spyOn(GhosttyEngine.prototype, "write");
  try {
    const encoder = new TextEncoder();
    const plain = encoder.encode("one\r\ntwo\r\n");
    const styled = encoder.encode("\x1b[32mgreen\x1b[0m");
    const seen: string[] = [];
    term.parser.registerCsiHandler({ final: "n" }, () => { seen.push("query"); return true; });
    term.parser.registerOscHandler(52, (data) => { seen.push(data); return true; });
    term.write(plain);
    term.write(styled);
    term.write(encoder.encode("\x1b[6n\x1b]52;c;"));
    term.write(encoder.encode("QQ==\x07"));
    t.until(64);
    expect(seen).toEqual(["query", "c;QQ=="]);
    expect(term.buffer.active.getLine(2)?.translateToString(true)).toBe("green");
    expect(write.mock.calls[0]?.[0] === plain).toBe(true);
    expect(write.mock.calls[1]?.[0] === styled).toBe(true);
  } finally {
    write.mockRestore();
    term.dispose();
  }
});

test("keeps split modes, UTF-8 and emoji layout across direct byte writes", async () => {
  const t = await framedTerminal(40, 4);
  const { term } = t;
  try {
    const encoder = new TextEncoder();
    const wide = encoder.encode("한");
    term.write(encoder.encode("\x1b[?20"));
    term.write(encoder.encode("27h"));
    term.write("क्ष");
    term.write(encoder.encode("1"));
    term.write("\ufe0f\u20e3");
    term.write(wide.subarray(0, 1));
    term.write(wide.subarray(1));
    term.write(encoder.encode("X"));
    t.until(64);
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("क्ष1️⃣한X");
    expect(term.buffer.active.cursorX).toBe(7);
  } finally {
    term.dispose();
  }
});

test("ongoing output cannot keep a missing synchronized close from releasing the screen after one second", async () => {
  const t = await framedTerminal(40, 12, { holds: true });
  try {
    t.at(0, "\x1b[?2026hstart");
    for (let i = 1; i <= 9; i++) t.at(i * 100, `\rstep ${i}`);
    t.until(992);
    expect(t.term.modes.synchronizedOutputMode).toBe(true);
    expect(t.drawn.some((frame) => frame.filled > 0)).toBe(false);
    t.until(1040);
    expect(t.term.modes.synchronizedOutputMode).toBe(false);
    expect(t.drawn.at(-1)?.filled).toBe(1);
  } finally {
    t.term.dispose();
  }
});

test("a synchronized frame whose close arrived before the hold's timeout is drawn whole, however late its parse runs", async () => {
  const t = await framedTerminal(40, 12, { holds: true });
  const rowsOf = (from: number, to: number) => Array.from({ length: to - from }, (_, row) => `row ${from + row}`).join("\r\n");
  const priv = t.term as unknown as { queue: { draining: ReturnType<typeof setTimeout> | null; drainWrites(): void } };
  t.at(0, `\x1b[?2026h\x1b[2J\x1b[H${rowsOf(0, 6)}`);
  t.until(992);
  expect(t.since(16).map((frame) => frame.filled).filter((filled) => filled > 0)).toEqual([]);
  // the rest and the close reach the page before the timeout, but the page is busy: their parse runs 135 ms late
  priv.queue.draining = setTimeout(() => priv.queue.drainWrites(), 135);
  t.term.write(`\r\n${rowsOf(6, 12)}\x1b[?2026l`);
  // drawn whole at the timeout itself, before the late parse would have run
  t.until(1100);
  expect(t.since(992).map((frame) => frame.filled)).toEqual([12]);
  t.until(1300);
  expect(t.since(992).map((frame) => frame.filled)).toEqual([12]);
  t.term.dispose();
});

/** a block opened with six rows at 0 ms; at 992 ms one more write is queued whose parse would run 135 ms late */
async function openBlockWithLateWrite(callback: (t: Awaited<ReturnType<typeof framedTerminal>>) => void) {
  const t = await framedTerminal(40, 12, { holds: true });
  const rowsOf = (from: number, to: number) => Array.from({ length: to - from }, (_, row) => `row ${from + row}`).join("\r\n");
  const priv = t.term as unknown as { queue: { draining: ReturnType<typeof setTimeout> | null; drainWrites(): void } };
  t.at(0, `\x1b[?2026h\x1b[2J\x1b[H${rowsOf(0, 6)}`);
  t.until(992);
  priv.queue.draining = setTimeout(() => priv.queue.drainWrites(), 135);
  // no close comes
  t.term.write(`\r\n${rowsOf(6, 9)}`, () => callback(t));
  return t;
}

test("a timed-out block catches up only on the writes queued before its timeout, not on what their callbacks write", async () => {
  // whether the block was still held when the output a callback wrote was parsed
  const heldAtLaterParse: boolean[] = [];
  const t = await openBlockWithLateWrite((t) => {
    // the mount writes its next frame from a write's callback
    t.term.write("\r\nwritten from the callback", () => heldAtLaterParse.push(t.term.modes.synchronizedOutputMode));
  });
  t.until(1300);
  expect(heldAtLaterParse).toEqual([false]);
  expect(t.drawn.at(-1)?.filled).toBe(10);
  t.term.dispose();
});

test("a write callback that throws while a timed-out block catches up still ends the block", async () => {
  const t = await openBlockWithLateWrite(() => { throw new Error("callback broke"); });
  expect(() => jest.advanceTimersByTime(16)).toThrow("callback broke");
  t.until(1300);
  expect(t.term.modes.synchronizedOutputMode).toBe(false);
  expect(t.drawn.at(-1)?.filled).toBe(9);
  t.term.dispose();
});

/** agy's screen: a banner, a prompt box and a footer, 13 rows, the cursor on the last */
const AGY_SCREEN = Array.from({ length: 13 }, (_, row) => `agy row ${row}`).join("\r\n");
/**
 * What agy 1.5.25 wrote after a resize (term-input-flicker lane, evidence/resize-flash.json): a synchronized update
 * that erases its screen and closes before the redraw, a clear outside any, and the redraw ~150 ms later
 */
const AGY_ERASE = "\x1b[?2026h\x1b[?25l\x1b[0 q\r\x1b[12A\x1b[J\x1b[A\x1b[115C\x1b[38;2;95;99;104mGemini 4 Neon · xhigh\r\x1b[m\x1b[?2026l";
const AGY_CLEAR = "\x1b[2J\x1b[3J\x1b[H";
const AGY_REDRAW = Array.from({ length: 9 }, (_, row) => `agy redrawn ${row}`).join("\r\n");

test("after a resize this terminal sent, a redraw the program writes in parts is drawn whole, never its cleared screen", async () => {
  const t = await framedTerminal(136, 48);
  t.at(0, AGY_SCREEN);
  t.until(50);
  expect(t.drawn.at(-1)?.filled).toBe(13);
  t.term.resizeSent();
  // the answer comes a round trip later (80 ms), its parts as agy wrote them
  t.at(130, AGY_ERASE);
  t.at(270, AGY_CLEAR);
  t.at(280, AGY_REDRAW);
  t.until(600);
  expect(t.since(50).map((frame) => frame.filled).filter((filled) => filled < 9)).toEqual([]);
  expect(t.drawn.at(-1)?.filled).toBe(9);
  t.term.dispose();
});

test("the program's redraw in parts after the multiplexer's own repaint of the old screen is drawn whole too", async () => {
  const t = await framedTerminal(136, 48);
  t.at(0, AGY_SCREEN);
  t.until(50);
  t.term.resizeSent();
  // herdr draws the old screen again for the new size first (lib/inputRow.ts FrameGate), then the program redraws
  t.at(110, `\x1b[H${AGY_SCREEN}`);
  t.at(160, AGY_ERASE);
  t.at(300, AGY_CLEAR);
  t.at(310, AGY_REDRAW);
  t.until(600);
  expect(t.since(50).map((frame) => frame.filled).filter((filled) => filled < 9)).toEqual([]);
  expect(t.drawn.at(-1)?.filled).toBe(9);
  t.term.dispose();
});

test("a redraw written whole after a resize this terminal sent is drawn once output is quiet for a frame", async () => {
  const t = await framedTerminal(136, 48);
  t.at(0, AGY_SCREEN);
  t.until(50);
  t.term.resizeSent();
  t.at(130, `${AGY_CLEAR}${AGY_REDRAW}`);
  t.until(400);
  const shown = t.since(130)[0];
  expect(shown?.filled).toBe(9);
  expect(shown!.t - 130).toBeLessThanOrEqual(40);
  t.term.dispose();
});

test("output with no resize sent before it is drawn in the next frame, a cleared screen too", async () => {
  const t = await framedTerminal(136, 48);
  t.at(0, AGY_SCREEN);
  t.until(50);
  t.at(130, AGY_ERASE);
  t.until(170);
  const next = t.since(130)[0];
  expect(next?.filled).toBe(1);
  expect(next!.t - 130).toBeLessThanOrEqual(16);
  t.term.dispose();
});

test("a redraw that never goes quiet, or never comes, holds the screen no longer than the cap", async () => {
  const t = await framedTerminal(136, 48);
  t.at(0, AGY_SCREEN);
  t.until(50);
  t.term.resizeSent();
  // a line every 10 ms from 100 ms on: output never quiet for a frame
  for (let at = 100; at < 600; at += 10) t.at(at, `\r\nline ${at}`);
  t.until(600);
  const firstAfter = t.since(100)[0];
  expect(firstAfter).toBeDefined();
  expect(firstAfter!.t - 100).toBeLessThanOrEqual(250);

  const erased = await framedTerminal(136, 48);
  erased.at(0, AGY_SCREEN);
  erased.until(50);
  erased.term.resizeSent();
  erased.at(130, AGY_ERASE);
  erased.until(600);
  const shown = erased.since(130)[0];
  expect(shown?.filled).toBe(1);
  expect(shown!.t - 130).toBeLessThanOrEqual(250);
  t.term.dispose();
  erased.term.dispose();
});

/** the longest wait between drawn frames from `from` ms on, counting the wait from `from` to the first frame */
const longestGap = (t: { since: (ms: number) => { t: number }[] }, from: number, origin: number): number => {
  let last = origin + from;
  let longest = 0;
  for (const frame of t.since(from)) {
    longest = Math.max(longest, frame.t - last);
    last = frame.t;
  }
  return longest;
};

test("output that never goes quiet after a resize this terminal sent waits out one cap, then is drawn every frame", async () => {
  const t = await framedTerminal(136, 48);
  const origin = performance.now();
  t.at(0, AGY_SCREEN);
  t.until(50);
  t.term.resizeSent();
  // a streaming agent: a line every 10 ms, for longer than the second a sent resize arms the hold for
  for (let at = 100; at < 1600; at += 10) t.at(at, `\r\nline ${at}`);
  t.until(1600);
  expect(longestGap(t, 100, origin)).toBeLessThanOrEqual(250);
  expect(longestGap(t, 350, origin)).toBeLessThanOrEqual(40);
  t.term.dispose();
});

test("a hold that ends at the cap on a screen still erased ends the second: later output is drawn in the next frame", async () => {
  const t = await framedTerminal(136, 48);
  t.at(0, AGY_SCREEN);
  t.until(50);
  t.term.resizeSent();
  t.at(130, AGY_ERASE);
  t.at(500, "\r\nlater output");
  t.until(700);
  const next = t.since(500)[0];
  expect(next).toBeDefined();
  expect(next!.t - 500).toBeLessThanOrEqual(16);
  t.term.dispose();
});

test("a mouse report while a redraw's hold is open keeps the hold, a key typed does not", async () => {
  const t = await framedTerminal(136, 48);
  t.at(0, AGY_SCREEN);
  t.until(50);
  t.term.resizeSent();
  t.at(130, AGY_ERASE);
  t.until(150);
  t.term.noteTyping(false);
  t.until(250);
  expect(t.since(130).map((frame) => frame.filled)).toEqual([]);
  t.term.noteTyping();
  t.until(300);
  expect(t.since(250)[0]?.filled).toBe(1);
  t.term.dispose();
});

test("a key typed while a redraw's hold is open has the program's answer drawn in the next frame", async () => {
  const t = await framedTerminal(136, 48);
  const origin = performance.now();
  t.at(0, AGY_SCREEN);
  t.until(50);
  t.term.resizeSent();
  for (let at = 100; at < 600; at += 10) t.at(at, `\x1b[48;1Hworking ${at}`);
  t.until(150);
  t.term.noteTyping();
  t.until(600);
  expect(longestGap(t, 150, origin)).toBeLessThanOrEqual(40);
  t.term.dispose();
});

test("a scroll while a redraw's hold is open is drawn in the next frame", async () => {
  const t = await framedTerminal(136, 48);
  const origin = performance.now();
  t.at(0, Array.from({ length: 200 }, (_, row) => `history ${row}`).join("\r\n"));
  t.until(50);
  t.term.resizeSent();
  for (let at = 100; at < 600; at += 10) t.at(at, `\r\nline ${at}`);
  t.until(150);
  t.term.scrollLines(-20);
  t.until(600);
  expect(longestGap(t, 150, origin)).toBeLessThanOrEqual(40);
  t.term.dispose();
});

test("a throwing write callback does not strand a reentrant write behind it and releases consumed payloads", () => {
  jest.useFakeTimers();
  const term = new GhosttyTerminal({ cols: 20, rows: 4 });
  // Leave the terminal unopened (no engine start) and acknowledge writes in failed mode.
  const priv = term as unknown as {
    pending: boolean;
    failed: unknown;
    queue: { entries: ({ data: string | Uint8Array; callback?: () => void } | undefined)[] };
  };
  priv.pending = false;
  priv.failed = new Error("offline");

  const calls: string[] = [];
  const firstPayload = new Uint8Array([1, 2, 3]);
  term.write(firstPayload, () => {
    calls.push("A");
    // Reentrant write while inDrain === true, then throw.
    term.write("B", () => { calls.push("B"); });
    expect(priv.queue.entries[0]).toBeUndefined();
    throw new Error("boom");
  });
  term.write("C", () => { calls.push("C"); });

  // Run the timer that owns the first drain, then only the timers it left pending.
  expect(() => jest.runOnlyPendingTimers()).toThrow("boom");
  expect(calls).toEqual(["A"]);
  jest.runOnlyPendingTimers();
  expect(calls).toEqual(["A", "C", "B"]);
  term.dispose();
});

test("changing theme and clearing selection before the next draw still clears the selection layer", () => {
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
      createElement: () => {
        const el: MinimalEl = {
          style: {},
          children: [],
          replaceChildren(...nodes: MinimalEl[]) { el.children = nodes; },
        };
        return el;
      },
    },
  });
  const term = new GhosttyTerminal({ cols: 20, rows: 4 });
  const layer: MinimalEl = {
    style: {},
    children: [],
    replaceChildren(...nodes: MinimalEl[]) { layer.children = nodes; },
  };
  const priv = term as unknown as {
    selectionLayer: MinimalEl;
    dims: { cell: { width: number; height: number } };
    drawSelection(selected: (y: number) => readonly [number, number] | null, hasSelection: boolean): void;
  };
  priv.selectionLayer = layer;
  priv.dims = { cell: { width: 8, height: 16 } };

  // Paint one selection rectangle.
  priv.drawSelection((y) => (y === 0 ? [0, 5] : null), true);
  expect(layer.children).toHaveLength(1);

  // Change theme, then clear selection before drawSelection runs.
  term.options.theme = { background: "#111111", foreground: "#eeeeee", selectionBackground: "#334455" };
  priv.drawSelection(() => null, false);
  expect(layer.children).toHaveLength(0);

  // Paint again, change theme, then move selection offscreen (hasSelection=true, zero visible spans).
  priv.drawSelection((y) => (y === 0 ? [0, 5] : null), true);
  expect(layer.children).toHaveLength(1);
  term.options.theme = { background: "#222222", foreground: "#dddddd", selectionBackground: "#445566" };
  priv.drawSelection(() => null, true);
  expect(layer.children).toHaveLength(0);

  // Fractional native scroll (`subRow > 0`) clips selection on the partially visible top row (`y = -1`).
  (term as unknown as { subRow: number }).subRow = 10;
  priv.drawSelection((y) => (y === -1 ? [1, 4] : y === 0 ? [0, 5] : null), true);
  expect(layer.children).toHaveLength(2);
  expect(layer.children[0]!.style["top"]).toBe("-10px");
  expect(layer.children[0]!.style["height"]).toBe("10px");
  expect(layer.children[1]!.style["top"]).toBe("0px");
  expect(layer.children[1]!.style["height"]).toBe("16px");
  term.dispose();
});

test("a frame drawn for the native scroller tells the input layer it was drawn, which lets go of a commit its echo shows", async () => {
  const vt = await GhosttyVt.create(20, 4);
  vt.resize(20, 4, 8, 16);
  vt.setScrollback(100);
  const term = new GhosttyTerminal({ cols: 20, rows: 4 });
  const drawn = jest.fn();
  const priv = term as unknown as {
    vt: GhosttyVt;
    renderer: { drawNative(): boolean; setPatch(): void; shift(): void; dispose(): void };
    inputLayer: { drawn(): void; predictFrame(): PredictionPatch; predictionPainted(): void; predictionStatus(): PredictStatus; dispose(): void };
    nativeScrollOn: boolean;
    written: boolean;
    draw(): void;
  };
  priv.vt = vt;
  priv.renderer = { drawNative: () => true, setPatch() {}, shift() {}, dispose() {} };
  priv.inputLayer = { drawn, predictFrame: () => NO_PREDICTION, predictionPainted() {}, predictionStatus: () => "off", dispose() {} };
  priv.nativeScrollOn = true;
  vt.write("\uc548");
  priv.written = true;
  priv.draw();
  expect(drawn).toHaveBeenCalledTimes(1);
  term.dispose();
});

test("a native scroll back off the cursor lets go of a held syllable at once, before any frame is drawn", async () => {
  jest.useFakeTimers();
  try {
    const vt = await GhosttyVt.create(20, 4);
    vt.resize(20, 4, 8, 16);
    vt.setScrollback(100);
    vt.write(Array.from({ length: 30 }, (_, i) => `L${i + 1}`).join("\r\n") + "\r\n$ ");
    const term = new GhosttyTerminal({ cols: 20, rows: 4 });
    const priv = term as unknown as {
      vt: GhosttyVt;
      renderer: { syncNativeScroll(): void; dispose(): void };
      inputLayer: unknown;
      nativeScrollOn: boolean;
      nativeLaidOut: number;
      cursorInView(): { x: number; y: number } | null;
      handleNativeScroll(fromBottom: number, subRow: number): void;
    };
    priv.vt = vt;
    priv.renderer = { syncNativeScroll() {}, dispose() {} };
    priv.nativeScrollOn = true;
    priv.nativeLaidOut = vt.history().scrollback;
    // the terminal's own input layer reads its cursor from it, as GhosttyTerminal makes it
    const input = fixture();
    input.host.cursor = () => priv.cursorInView();
    priv.inputLayer = input.term;
    const { textarea } = input.term;
    dispatch(textarea, "compositionstart");
    textarea.value = "\uc548";
    dispatch(textarea, "compositionupdate", { data: "\uc548" });
    dispatch(textarea, "compositionend", { data: "\uc548" });
    jest.advanceTimersByTime(1);
    // what the next frame draws for the held text
    const held = () => [...input.term.predictFrame().rows.values()].flat().map((cell) => cell.text).join("");
    expect([input.sent, held()]).toEqual([["\uc548"], "\uc548"]);
    priv.handleNativeScroll(10, 0);
    expect(held()).toBe("");
    // let go, not hidden: back at the bottom, nothing is drawn for it
    priv.handleNativeScroll(0, 0);
    expect(held()).toBe("");
    term.dispose();
  } finally {
    jest.useRealTimers();
  }
});

test("a native scroll read before the frame that lays out new output counts the rows written since", async () => {
  const vt = await GhosttyVt.create(20, 4);
  vt.resize(20, 4, 8, 16);
  vt.setScrollback(1_000_000);
  vt.write(Array.from({ length: 30 }, (_, i) => `L${i + 1}`).join("\r\n"));
  const term = new GhosttyTerminal({ cols: 20, rows: 4 });
  const priv = term as unknown as {
    vt: GhosttyVt;
    renderer: { syncNativeScroll(): void; dispose(): void };
    nativeScrollOn: boolean;
    nativeLaidOut: number;
    fromBottom: number;
    handleNativeScroll(fromBottom: number, subRow: number): void;
  };
  priv.vt = vt;
  priv.renderer = { syncNativeScroll() {}, dispose() {} };
  priv.nativeScrollOn = true;
  // The scroller laid out the 26 rows kept above the screen, and the reader scrolled 10 rows back.
  priv.nativeLaidOut = vt.history().scrollback;
  priv.handleNativeScroll(10, 0);
  expect(priv.fromBottom).toBe(10);

  // Five more lines are parsed; no frame has laid them out when the next scroll is read, two rows further up.
  vt.write("\r\nL31\r\nL32\r\nL33\r\nL34\r\nL35");
  priv.handleNativeScroll(12, 0);
  expect(priv.fromBottom).toBe(17);
  const history = vt.history();
  expect(history.scrollback - history.viewportTop).toBe(17);

  // At the bottom the scroller laid out, or a strip of a row above it, the view follows the output.
  priv.handleNativeScroll(0, 6);
  expect(priv.fromBottom).toBe(0);
  priv.handleNativeScroll(0, 0);
  expect(priv.fromBottom).toBe(0);
  term.dispose();
});

test("while a screen is painted anew the last frame stays, and an engine that breaks down then holds nothing up", async () => {
  const t = await framedTerminal(40, 6), { term } = t, painted = { text: "another one", letters: 3, empty: 0 };
  term.write("one\r\ntwo");
  t.until(64);
  expect(term.makeRoom(painted, 40, 6)).toBe(true);
  const drawn = t.drawn.length;
  t.until(160);
  expect(t.drawn.length).toBe(drawn);
  term.write("one", () => term.paintDone());
  t.until(256);
  expect(t.drawn.length).toBeGreaterThan(drawn);

  // nor while it takes the size, which moves the view of who has scrolled up
  term.write("\r\nrow".repeat(40), () => { term.scrollLines(-10); });
  t.until(320);
  const before = t.drawn.length, resize = spyOn(term, "resize").mockImplementation(() => { term.scrollLines(-1); t.until(400); });
  term.makeRoom(painted, 40, 6);
  resize.mockRestore();
  expect(t.drawn.length).toBe(before);
  term.paintDone();
  t.until(464);
  expect(t.drawn.length).toBeGreaterThan(before);

  const breaks = spyOn(GhosttyVt.prototype, "history").mockImplementation(() => { throw new Error("trapped"); });
  let went = false;
  try {
    expect(term.makeRoom(painted, 40, 6)).toBe(true);
    expect(term.reads()).toBeNull();
    term.write("more", () => { went = true; });
    t.until(528);
    expect(went).toBe(true);
  } finally {
    breaks.mockRestore();
    term.dispose();
  }
});
