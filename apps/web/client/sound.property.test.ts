import { afterAll, beforeAll, expect, jest, spyOn, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { settingsPage } from "./settings.fixture.ts";

/** What a window of the browser has for itself: a closed one hears nothing, says nothing and is not heard. */
interface Pane { sound: typeof import("./sound.ts").sound; state: string; closed: boolean; heard: number; /** When it began to sound. */ at?: number; hears?: (event: { data: unknown }) => void }
const page = settingsPage(), panes: Pane[] = [], kept = new Map<string, unknown>();
/** How long it takes until one window has the number of another one, and its word that it has sounded or that somebody looks at it; how the store that they share answers, and what number a window names. */
let late = 0, word = 0, store: "at once" | "never" | "refuses" = "at once", number = 0;
const spies = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(Math, "random").mockImplementation(() => number)], had = (["AudioContext", "BroadcastChannel", "indexedDB"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

/** As much of an IndexedDB as is asked of it here: whoever reads and then writes in one go does it before the next one. */
function transaction(): object {
  if (store === "refuses") throw new Error("InvalidStateError");
  const all: { oncomplete?: () => void; objectStore: () => object } = { objectStore: () => ({
    transaction: all,
    get: (key: string) => { const request: { result?: unknown; onsuccess?: () => void } = {}; if (store === "at once") queueMicrotask(() => { request.result = kept.get(key); request.onsuccess?.(); queueMicrotask(() => all.oncomplete?.()); }); return request; },
    put: (value: unknown, key: string) => { kept.set(key, value); },
  }) };
  return all;
}
beforeAll(async () => {
  jest.useFakeTimers();
  page.store.set("ovis:settings", JSON.stringify({ alertSound: true }));
  Object.assign(globalThis, { BroadcastChannel: undefined, indexedDB: { open: () => { const asked = { result: { transaction }, onsuccess: () => {} }; queueMicrotask(() => asked.onsuccess()); return asked; } } });
  // these are the same for all of them, and none hears of another by way of them
  await Promise.all([import("./kept.ts"), import("./settings.ts")]);
  const node = { connect: (to: unknown) => to, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } };
  for (let i = 0; i < 4; i++) {
    const own: Pane = { sound: () => {}, state: "running", closed: false, heard: 0 }, window = new EventTarget();
    const parts = {
      AudioContext: class { get state() { return own.closed ? "closed" : own.state; } get currentTime() { return Date.now() / 1_000; } destination = node; createGain = () => node; createOscillator = () => ({ ...node, frequency: {}, start() { own.heard += 1; own.at = Date.now(); }, stop() {} }); },
      BroadcastChannel: class { set onmessage(hears: NonNullable<Pane["hears"]>) { own.hears = hears; } postMessage(data: [string, number]) { if (!own.closed) for (const other of panes) if (other !== own) setTimeout(() => { if (!other.closed) other.hears?.({ data }); }, data[1] < 0 ? word : late); } },
    };
    Object.assign(globalThis, parts, { window: Object.assign(window, parts) });
    ({ sound: own.sound } = i === 0 ? await import("./sound.ts") : await import(`./sound.ts?${i}`) as typeof import("./sound.ts"));
    // a page may sound once somebody has pressed something on it
    window.dispatchEvent(new Event("pointerdown"));
    panes.push(own);
  }
});
afterAll(() => {
  jest.useRealTimers();
  for (const spy of spies) spy.mockRestore();
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  page.restore();
});

/** `hears`: when it is told of what happened; `over`: when it is closed, or the browser takes the sound from it. */
interface Window { hears: number; over?: { at: number; by: "closed" | "asleep" } | undefined; looks?: true | undefined }
const maybe = <T>(arbitrary: fc.Arbitrary<T>, none: number): fc.Arbitrary<T | undefined> => fc.oneof({ weight: none, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary });
const windows = (most: number): fc.Arbitrary<Window[]> => fc.array(fc.record({ hears: fc.integer({ min: 0, max: most }), over: maybe(fc.record({ at: fc.integer({ min: 0, max: 6_000 }), by: fc.constantFrom("closed" as const, "asleep" as const) }), 1), looks: maybe(fc.constant(true as const), 12) }), { minLength: 1, maxLength: 4 });
/** The windows stand in the order in which they would sound. Where the store does not answer, only what they say to each other can tell them: their numbers in time, and that one has sounded some seconds late as well. */
const all = fc.oneof(
  fc.record({ store: fc.constant("at once" as const), late: fc.constantFrom(0, 200, 1_000, 4_000), word: fc.constantFrom(0, 200, 1_000, 4_000), windows: windows(3_000) }),
  fc.record({ store: fc.constantFrom("never" as const, "refuses" as const), late: fc.constantFrom(0, 200), word: fc.constantFrom(0, 200, 1_500, 4_000), windows: windows(300) }),
);
const settle = async (): Promise<void> => { for (let turn = 0; turn < 12; turn++) await Promise.resolve(); };

let things = 0;
test("of the windows that are open one sounds, whichever of them is closed or put to sleep meanwhile, however late one hears of the other and whether they share a store or not, and none where somebody looks at it (#632)", async () => {
  await fc.assert(fc.asyncProperty(all, async ({ store: how, windows, ...takes }) => {
    [store, late, word] = [how, takes.late, takes.word];
    const key = `|a done ${things += 1}`;
    windows.forEach((_, i) => Object.assign(panes[i]!, { state: "running", closed: false, heard: 0, at: undefined }));
    const begins = Date.now();
    for (let now = 0; now < 30_000; now += 50) {
      windows.forEach(({ hears, over, looks }, i) => {
        const own = panes[i]!, isDue = (at: number): boolean => at >= now && at < now + 50, ends = (): void => { if (over && isDue(over.at)) if (over.by === "closed") own.closed = true; else own.state = "suspended"; };
        if (over && over.at <= hears) ends();
        number = i / 10;
        if (isDue(hears) && !own.closed) own.sound("done", key, looks === true, true);
        ends();
      });
      await settle();
      jest.advanceTimersByTime(50);
      await settle();
    }
    // two notes are one sound
    const heard = windows.reduce((sum, _, i) => sum + panes[i]!.heard / 2, 0);
    const seen = windows.filter(({ hears, over, looks }) => looks && !(over && over.by === "closed" && over.at <= hears)), stays = windows.some(({ over, looks }) => !over && !looks);
    if (seen.some(({ hears }) => hears + (store === "at once" ? 0 : word) < 900)) expect(heard).toBe(0);
    else if (stays && seen.length === 0) expect(heard).toBe(1);
    else expect(heard).toBeLessThan(2);
    // nobody waits for one that is closed or heard of it late
    if (store === "at once" && stays && seen.length === 0) expect(Math.min(...panes.map(({ at = Infinity }) => at)) - begins).toBeLessThan(Math.min(...windows.filter(({ over }) => !over).map(({ hears }) => hears)) + 1_200);
    jest.advanceTimersByTime(60_000);
  }), { numRuns: 400, examples: [
    [{ store: "at once", late: 0, word: 0, windows: [{ hears: 0, over: { at: 500, by: "closed" } }, { hears: 0 }] }],
    // nothing but its word says that one has sounded, and that is long on its way
    [{ store: "refuses", late: 0, word: 1_500, windows: [{ hears: 0 }, { hears: 0 }] }], [{ store: "refuses", late: 0, word: 4_000, windows: [{ hears: 0, over: { at: 500, by: "closed" } }, { hears: 0 }, { hears: 0 }] }],
  ] });
});
