import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { PcView } from "./pc.ts";

// they belong to a browser: what they read of one while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), window: globalThis });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { tellLost } = await import("./lost-line.ts");

const MINUTE = 60_000, WEEK = 7 * 24 * 60 * MINUTE, before = { document: globalThis.document, fetch: globalThis.fetch };
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { Object.assign(globalThis, before); Reflect.deleteProperty(navigator, "onLine"); jest.useRealTimers(); });

interface Step { seq: number; at: number; connection: number; kind: string; socket_state: null; visibility: string; online: boolean; elapsed_ms: number }
/** Once the page has it back: when its PC was heard last, how long the line had stood by then and was gone after that, whether the page was hidden meanwhile, and whether the device had a network as that was found out. */
interface Loss { at: number; stood: number; gone: number; hidden: boolean; online: boolean }
const lossesIn = (steps: readonly Step[]): Loss[] => steps.flatMap((step, i) => {
  if (step.kind !== "close") return [];
  const back = steps[i + 1]!;
  expect([back.kind, back.connection, back.elapsed_ms]).toEqual(["open", step.connection + 1, Math.min(back.at - step.at, WEEK)]);
  return [{ at: step.at, stood: step.elapsed_ms, gone: back.elapsed_ms, hidden: step.visibility === "hidden", online: step.online }];
});
/** What apps/host/routes/client-connection-log.ts writes down; it refuses a report with anything else in it, and with a longer time. */
function isTaken({ client_id: id, target, events, ...more }: { client_id: string; target: string; events: Step[] }): void {
  expect([/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id), target, more, events.length > 0 && events.length <= 16]).toEqual([true, "local", {}, true]);
  for (const { seq, at, connection, kind, socket_state: socket, visibility, online, elapsed_ms: ms, ...rest } of events) {
    expect([rest, socket, ["close", "open"].includes(kind), ["visible", "hidden"].includes(visibility), typeof online]).toEqual([{}, null, true, true, "boolean"]);
    expect([seq, at, connection, ms].every((one) => Number.isSafeInteger(one) && one >= 0) && ms <= WEEK).toBe(true);
  }
}

const HAPPENS = ["the line is lost", "the line stands", "the PC speaks", "somebody looks away", "somebody comes back", "the network goes or comes", "the PC behind it is lost", "the PC behind it is back"] as const;
const ms = fc.oneof(fc.integer({ min: 1, max: 5_000 }), fc.integer({ min: 1, max: 3 * MINUTE }), fc.integer({ min: 1, max: 3 * WEEK }));
/** What the PC answers to one report after the other; null: nothing comes. */
const answers = fc.array(fc.constantFrom(204, 400, 404, 413, 429, 500, 503, null), { maxLength: 6 });

it("a PC hears for its log of each time that a page had lost it, once the page has it again, at most one report a minute, and of none again that it took or refused (#1357, #1423)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(ms, fc.constantFrom(...HAPPENS)), { maxLength: 40 }), answers, async (steps, says) => {
    // what an earlier run waits for is none of this one's
    jest.clearAllTimers();
    let online = true;
    Object.defineProperty(navigator, "onLine", { get: () => online, configurable: true });
    const page = Object.assign(new EventTarget(), { hidden: false }), listeners: (() => void)[] = [], answered = [...says];
    const own = { address: "", connection: "live", seen: Date.now() }, behind = { address: "/pc/mini", connection: "live", seen: Date.now() };
    let since = Date.now(), last = -Infinity, waits: Loss[] = [];
    let hiddenUntil = -Infinity;
    const faults: unknown[] = [];
    Object.assign(globalThis, { document: page, fetch: async (url: string, init: RequestInit) => {
      const report = JSON.parse(init.body as string) as Parameters<typeof isTaken>[0], status = answered.length > 0 ? answered.shift()! : 204;
      try {
        expect([url, init.method, own.connection, Date.now() - last >= MINUTE]).toEqual(["/api/connection-diagnostics", "POST", "live", true]);
        isTaken(report);
        expect(lossesIn(report.events)).toEqual(waits);
      } catch (error) { faults.push(error); }
      last = Date.now();
      if (status === null) throw new TypeError("Failed to fetch");
      if (status < 500 && status !== 429) waits = [];
      return new Response(null, { status });
    } });
    const tell = (): void => { for (const listener of listeners) listener(); };
    tellLost({ each: (listener) => { listeners.push(listener); }, latest: () => [{ ...own }, { ...behind }] as unknown as PcView[] });

    let lost: Omit<Loss, "gone"> | undefined;
    const happens = async (ms: number, what?: (typeof HAPPENS)[number]): Promise<void> => {
      jest.advanceTimersByTime(ms);
      const now = Date.now();
      if (what === "the PC speaks" && own.connection === "live") own.seen = now;
      else if (what === "the line is lost" && own.connection === "live") {
        own.connection = "lost";
        lost = { at: own.seen, stood: Math.min(own.seen - since, WEEK), hidden: hiddenUntil > own.seen, online };
      } else if (what === "the line stands" && lost) {
        waits = [...waits, { ...lost, gone: Math.min(now - lost.at, WEEK) }].slice(-8);
        lost = undefined;
        Object.assign(own, { connection: "live", seen: now });
        since = now;
      } else if (what === "somebody looks away" && !page.hidden) { page.hidden = true; hiddenUntil = Infinity; page.dispatchEvent(new Event("visibilitychange")); }
      else if (what === "somebody comes back" && page.hidden) { page.hidden = false; hiddenUntil = now; page.dispatchEvent(new Event("visibilitychange")); }
      else if (what === "the network goes or comes") online = !online;
      else if (what === "the PC behind it is lost") behind.connection = "off";
      else if (what === "the PC behind it is back") behind.connection = "live";
      tell();
      // until an answer has been read
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      if (faults.length > 0) throw faults[0];
    };
    for (const [ms, what] of steps) await happens(ms, what);
    // what did not arrive goes with the next loss, within a minute
    answered.length = 0;
    for (const what of ["the line stands", "the line is lost", "the line stands"] as const) await happens(1, what);
    await happens(MINUTE);
    expect(waits).toEqual([]);
  }), { examples: [[[[90_000, "the PC speaks"], [5_000, "the line is lost"], [2_000, "the line stands"]], []], [[[5_000, "the line is lost"], [2_000, "the line stands"]], [400]]] });
});
