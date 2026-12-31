import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { TerminalWord, ViewerWord } from "../../../../packages/wire/v1.ts";
import { type Grid, same, TerminalConnection } from "./connection.ts";

const GRID: Grid = { columns: 80, rows: 24 };
/** The PC behind the connections: what it does as one is opened, before anybody hears it, and once one is closed. */
interface Far { opens(socket: Socket): void; closes(socket: Socket): void }
let far: Far;

/** A connection of the browser. */
class Socket {
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static last: Socket;
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  /** Those that were asked for the terminal over it. */
  readonly sizes: Extract<ViewerWord, { type: "size" }>[] = [];
  constructor() {
    Socket.last = this;
    far.opens(this);
  }
  says(...words: readonly TerminalWord[]): void { for (const word of words) this.onmessage?.({ data: JSON.stringify(word) }); }
  greets(): void { this.says({ type: "here", mark: "one", typed: null, goes_on: false, types: true }); }
  shows(grid = GRID, yours = false): void { this.says({ type: "screen", ...grid, yours }, { type: "shown" }); }
  send(said: string | Uint8Array): void {
    const word = typeof said === "string" ? JSON.parse(said) as ViewerWord : null;
    if (word?.type === "size") this.sizes.push(word);
    if (word?.type === "there") queueMicrotask(() => { this.says({ type: "typed", bytes: 0 }); });
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onmessage = this.onclose = null;
    far.closes(this);
  }
  /** It is lost. */
  cut(): void { const closed = this.onclose; this.close(); closed?.(); }
}

const before = { window: globalThis.window, document: globalThis.document, location: globalThis.location, WebSocket: globalThis.WebSocket };
beforeEach(() => {
  jest.useFakeTimers();
  far = { opens() {}, closes() {} };
  Object.assign(globalThis, { window: new EventTarget(), document: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }), location: { origin: "http://desk.test" }, WebSocket: Socket });
});
afterEach(() => { Object.assign(globalThis, before); jest.useRealTimers(); });
const lineOf = (grid: Grid, fit: "always" | "alone"): TerminalConnection => new TerminalConnection("/v1/panes/p/terminal", { show: async () => {}, print: async () => {}, resized() {} }, grid, 0, fit, { hasAgent: () => false, hides: () => false, question: () => null });
/** What was begun is over but for what waits for a time. */
const settled = async (turns: number): Promise<void> => { for (let turn = 0; turn < turns; turn += 1) await Promise.resolve(); };

/** So long a connection has to stand before its loss is one by itself. */
const STANDS_MS = 10_000;
/** How long a connection lasts, and how far it comes: it is cut before the PC greets, before its screen is here, or after that. */
interface Life { readonly comes: "nowhere" | "to a greeting" | "to its screen"; readonly ms: number; /** Whoever has it open comes back so long after it was lost, where that is not there again by then. */ readonly back?: number | undefined }
/** A PC whose connections last so long, one after the other, and then for good. One that never greets is given up by whoever opened it. When each was `opened`, and when it was `lost`; `back`: when somebody came back before it was opened again. */
function lasting(lives: readonly Life[]) {
  const opened: number[] = [], lost: { readonly at: number; readonly life: Life; back?: number }[] = [], of = new Map<Socket, Life>();
  far = {
    opens(socket) {
      const life = lives[opened.push(Date.now()) - 1];
      queueMicrotask(() => {
        if (life?.comes !== "nowhere") socket.greets();
        if (life === undefined || life.comes === "to its screen") socket.shows();
      });
      if (!life) return;
      of.set(socket, life);
      setTimeout(() => { socket.cut(); }, life.ms);
    },
    closes(socket) {
      const life = of.get(socket);
      if (!life) return;
      const nth = lost.push({ at: Date.now(), life }), { back } = life;
      if (back !== undefined) setTimeout(() => {
        if (opened.length !== nth) return;
        lost[nth - 1]!.back = Date.now();
        window.dispatchEvent(new Event("online"));
      }, back);
    },
  };
  return { opened, lost };
}

it("a terminal's line that drops again and again is opened ever later, up to four seconds, and at once where it had stood for ten or somebody comes back (#1183)", async () => {
  const ms = fc.oneof(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: STANDS_MS - 1 }), fc.integer({ min: STANDS_MS, max: 60_000 }));
  const life = fc.record({ comes: fc.constantFrom("to its screen", "to its screen", "to a greeting", "nowhere"), ms, back: fc.option(fc.integer({ min: 0, max: 3_000 }), { nil: undefined, freq: 8 }) });
  await fc.assert(fc.asyncProperty(fc.array(life, { minLength: 1, maxLength: 14 }), async (all) => {
    const { opened, lost } = lasting(all), line = lineOf(GRID, "alone");
    try {
      await settled(40);
      for (let steps = 0; opened.length <= all.length && steps < 4_000; steps += 1) { jest.advanceTimersToNextTimer(); await settled(12); }
      expect(opened.length).toBe(all.length + 1);
      let inARow = 0;
      for (const [i, { at, life: { comes, ms }, back }] of lost.entries()) {
        inARow = comes === "to its screen" && ms >= STANDS_MS ? 1 : inARow + 1;
        // the clock of a test has no wait of none
        expect([i, opened[i + 1]! - (back ?? at)]).toEqual([i, back !== undefined ? 0 : inARow === 1 ? 1 : Math.min(4_000, 250 * 2 ** (inARow - 1))]);
        // with somebody there it is as at the first time
        if (back !== undefined) inARow = 0;
      }
    } finally { line.close(); jest.clearAllTimers(); }
  }), { examples: [[Array.from({ length: 12 }, () => ({ comes: "to its screen", ms: 20, back: undefined }) as const)]] });
});

const grid: fc.Arbitrary<Grid> = fc.record({ columns: fc.constantFrom(50, 90, 120), rows: fc.constantFrom(20, 40) });
/** What happens to the terminal of a window: another size, given by this window (`yours`) or by somebody else; the window has other room; what is chosen for it; a press of the mouse. */
type Step = { has: Grid; yours: boolean } | { room: Grid } | { chooses: "fit" | "own" | "alone" } | "press";
const step: fc.Arbitrary<Step> = fc.oneof(fc.record({ has: grid, yours: fc.boolean() }), fc.record({ room: grid }), fc.record({ chooses: fc.constantFrom("fit" as const, "own" as const, "alone" as const) }), fc.constant("press" as const), fc.constant("press" as const));

it("gives a terminal the size of its window again with a press of the mouse, where it is to have that and has another by now, and with no other press (#839)", () => {
  fc.assert(fc.property(grid, fc.constantFrom("always" as const, "alone" as const), fc.array(step, { maxLength: 10 }), (first, fit, steps) => {
    const line = lineOf(first, fit), socket = Socket.last, { sizes } = socket;
    try {
      socket.greets();
      /** `asked`: for the size of the window, and no screen has come since. */
      let room = first, wants = fit === "always", has: Grid | null = null, asked = true;
      for (const step of [...steps, "press" as const]) {
        const { length } = sizes;
        if (step === "press") {
          const asks: boolean = wants && !asked && !same(has, room);
          line.pressed();
          expect(sizes.slice(length)).toEqual(asks ? [{ type: "size", ...room, wish: expect.any(Number) }] : []);
          asked ||= asks;
        } else if ("has" in step) { socket.shows(has = step.has, step.yours); asked = false; }
        else if ("room" in step) line.room(room = step.room);
        else {
          wants = step.chooses === "fit";
          if (wants) { line.size(room); asked = true; } else if (step.chooses === "own") line.own(); else line.alone();
        }
      }
    } finally { line.close(); }
  }), { examples: [
    // a shell on herdr-core asks for no mouse: nothing of the press goes there by itself
    [{ columns: 120, rows: 40 }, "always", [{ has: { columns: 50, rows: 20 }, yours: false }, "press"]],
    // a phone has just been told to give it its own, and is tapped for the keyboard
    [{ columns: 50, rows: 20 }, "alone", [{ has: { columns: 120, rows: 40 }, yours: false }, { chooses: "fit" }, "press"]],
  ] });
});

/** One connection after another: whether the PC greets on it, why it cannot open the terminal, whether that shows after all, and how long the connection stays. */
interface Try { greets: boolean; whys: readonly string[]; shows: boolean; stays: number }
const tries: fc.Arbitrary<readonly Try[]> = fc.array(fc.record({ greets: fc.boolean(), whys: fc.array(fc.constantFrom("herdr is not there", "herdr is too old"), { maxLength: 2 }), shows: fc.boolean(), stays: fc.constantFrom(0, 80, 2_000, STANDS_MS) }), { minLength: 1, maxLength: 8 });

it("tells why the PC cannot open a terminal, and since when it is not there, over all tries until it shows (#1012)", async () => {
  await fc.assert(fc.asyncProperty(tries, async (all) => {
    const line = lineOf(GRID, "always");
    try {
      let why: string | null = null, since = Date.now();
      for (const { greets, whys, shows, stays } of all) {
        const socket = Socket.last, isThere = greets && shows;
        if (greets) {
          socket.greets();
          for (const one of whys) socket.says({ type: "problem", why: why = one });
          if (shows) socket.shows();
        }
        await settled(20);
        if (isThere) why = null;
        expect(line.line()).toMatchObject({ problem: why, ...isThere && { state: "live", caught: true } });
        // one that says nothing at all is given up by whoever opened it
        for (let left = stays; left > 0 && Socket.last === socket; left -= 500) { jest.advanceTimersByTime(Math.min(left, 500)); await settled(4); }
        if (isThere) since = Date.now();
        socket.cut();
        // the longest that it waits before the next one
        for (let waited = 0; waited <= 4_000 && Socket.last === socket; waited += 500) {
          expect(line.line()).toMatchObject({ problem: why, since });
          jest.advanceTimersByTime(500);
        }
        expect(Socket.last).not.toBe(socket);
      }
    } finally { line.close(); }
  }), { examples: [
    // a PC that is asked again every few seconds, and says the same each time
    [Array.from({ length: 6 }, () => ({ greets: true, whys: ["herdr is not there"], shows: false, stays: 80 }))],
  ] });
});
