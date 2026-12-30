import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { TerminalWord } from "../../../../packages/wire/v1.ts";
import { TerminalConnection } from "./connection.ts";

/** How long a connection lasts, and how far it comes: it is cut before the PC greets, before its screen is here, or after that. */
interface Life { readonly comes: "nowhere" | "to a greeting" | "to its screen"; readonly ms: number; /** Whoever has it open comes back so long after it was lost, where that is not there again by then. */ readonly back?: number | undefined }
let lives: Life[], opened: number[], /** `back`: when somebody came back before it was opened again. */ lost: { readonly at: number; readonly life: Life; back?: number }[];

/** The connection of the browser, with a PC behind it that answers for as long as it lives. One that never greets is given up by whoever opened it. */
class Socket {
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  readyState = 1;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly #life = lives[opened.push(Date.now()) - 1];
  constructor() {
    const life = this.#life;
    if (life?.comes !== "nowhere") this.#says({ type: "here", mark: "one", typed: null, goes_on: false, types: true });
    if (life === undefined || life.comes === "to its screen") {
      this.#says({ type: "screen", columns: 80, rows: 24, yours: false });
      this.#says({ type: "shown" });
    }
    if (life) setTimeout(() => { const closed = this.onclose; this.close(); closed?.(); }, life.ms);
  }
  #says(word: TerminalWord): void { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(word) })); }
  send(said: string | Uint8Array): void { if (typeof said === "string" && said.includes("there")) this.#says({ type: "typed", bytes: 0 }); }
  close(): void {
    if (this.readyState === 3 || !this.#life) return;
    this.readyState = 3;
    this.onmessage = this.onclose = null;
    const nth = lost.push({ at: Date.now(), life: this.#life }), { back } = this.#life;
    if (back !== undefined) setTimeout(() => {
      if (opened.length !== nth) return;
      lost[nth - 1]!.back = Date.now();
      window.dispatchEvent(new Event("online"));
    }, back);
  }
}

const before = { window: globalThis.window, document: globalThis.document, location: globalThis.location, WebSocket: globalThis.WebSocket };
beforeEach(() => {
  jest.useFakeTimers();
  Object.assign(globalThis, { window: new EventTarget(), document: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }), location: { origin: "http://desk.test" }, WebSocket: Socket });
});
afterEach(() => { Object.assign(globalThis, before); jest.useRealTimers(); });

/** So long a connection has to stand before its loss is one by itself. */
const STANDS_MS = 10_000;

it("a terminal's line that drops again and again is opened ever later, up to four seconds, and at once where it had stood for ten or somebody comes back (#1183)", async () => {
  const ms = fc.oneof(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: STANDS_MS - 1 }), fc.integer({ min: STANDS_MS, max: 60_000 }));
  const life = fc.record({ comes: fc.constantFrom("to its screen", "to its screen", "to a greeting", "nowhere"), ms, back: fc.option(fc.integer({ min: 0, max: 3_000 }), { nil: undefined, freq: 8 }) });
  await fc.assert(fc.asyncProperty(fc.array(life, { minLength: 1, maxLength: 14 }), async (all) => {
    [lives, opened, lost] = [all, [], []];
    const line = new TerminalConnection("/v1/panes/p/terminal", { show: async () => {}, print: async () => {}, resized() {} }, { columns: 80, rows: 24 }, 0, "alone", { hasAgent: () => true, hides: () => false, question: () => null });
    try {
      for (let i = 0; i < 40; i += 1) await Promise.resolve();
      for (let steps = 0; opened.length <= all.length && steps < 4_000; steps += 1) { jest.advanceTimersToNextTimer(); for (let i = 0; i < 12; i += 1) await Promise.resolve(); }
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
