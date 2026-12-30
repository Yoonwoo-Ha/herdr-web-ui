import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";

const store = new Map<string, string>(), before = { fetch: globalThis.fetch };
// they belong to a browser: what they read of one while they load
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), window: globalThis, CSS: { supports: () => true },
  localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } },
  location: new URL("http://127.0.0.1/settings"),
  getComputedStyle: () => ({ fontFamily: '"Ovis Sans", sans-serif', getPropertyValue: () => "" }),
  document: Object.assign(new EventTarget(), { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" } }, head: { append() {} }, body: {}, createElement: () => ({}), querySelector: () => null, adoptedStyleSheets: [] }),
});
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { all, said, set } = await import("./settings.ts"), { resetSyncForTest, sharedValue } = await import("./settings-sync.ts");

/** All that happens does so on one clock, in steps of this. */
const STEP = 50, steps = (most: number) => fc.integer({ min: 0, max: most / STEP }).map((n) => n * STEP);
async function goesBy(ms: number): Promise<void> {
  for (let left = ms; left >= 0; left -= STEP) { await new Promise<void>((done) => { setImmediate(done); }); if (left > 0) jest.advanceTimersByTime(STEP); }
}
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); Object.assign(globalThis, before); });

const FIRST = { theme: "system", showThinking: false, showQuickReplies: false, claudeLaunchMode: "default" };
/** Of one value each. A list or a map goes out with what it was made from, and the PC may refuse the second of two (#8310). */
const change = fc.oneof(
  fc.tuple(fc.constant("theme" as const), fc.constantFrom("dark", "light", "system")),
  fc.tuple(fc.constantFrom("showThinking" as const, "showQuickReplies" as const), fc.boolean()),
  fc.tuple(fc.constant("claudeLaunchMode" as const), fc.constantFrom("default", "plan", "bypassPermissions")),
);

it("what the settings show as somebody leaves the page is what the PC has in the end, however long a save takes to it, where one is lost, and whenever the browser ends what is on its way (#8893)", async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.tuple(steps(1_500), change), { minLength: 1, maxLength: 4 }),
    // to the PC and back; and after how long the line loses the first saves, or null where it does not
    steps(3_000), steps(3_000), fc.array(fc.option(steps(3_000)), { maxLength: 2 }),
    // since the last change, and from there to `pagehide`: Safari ends all as the next page begins to load, others as this one goes, and may tell of it only after that
    steps(6_000), steps(2_900), fc.boolean(),
    async (changes, there, back, lost, stays, goes, toldAfter) => {
      jest.clearAllTimers(); store.clear(); resetSyncForTest();
      for (const key of Object.keys(all)) delete all[key];
      said.byPc = { ...FIRST };
      const pc = { revision: 1, settings: { ...FIRST } as Record<string, unknown> }, open = new Set<() => void>(), fates = [...lost], lostHere = new Set<string>();
      globalThis.fetch = ((_: string, init?: RequestInit) => new Promise<Response>((done, fail) => {
        const put = init?.method === "PUT" ? JSON.parse(init.body as string) as { settings: Record<string, unknown> } : null;
        const fate = put && !init?.keepalive ? fates.shift() ?? null : null, ends = (): void => { clearTimeout(comes); open.delete(ends); fail(new TypeError("Load failed")); };
        let comes = fate !== null ? setTimeout(() => { for (const key of Object.keys(put!.settings)) lostHere.add(key); ends(); }, fate) : setTimeout(() => {
          if (put) { pc.revision++; pc.settings = { ...pc.settings, ...put.settings }; }
          const answer = Response.json(pc);
          comes = setTimeout(() => { open.delete(ends); done(answer); }, back);
        }, there);
        if (!init?.keepalive) open.add(ends);
      })) as typeof fetch;

      for (const [ms, [key, value]] of changes) { await goesBy(ms); set(key, value, { address: "", watch: false }); }
      await goesBy(stays);
      const shows = Object.fromEntries(Object.keys(FIRST).map((key) => [key, sharedValue(key)])), endAll = (): void => { for (const ends of [...open]) ends(); }, late = [...lostHere];
      if (goes > 0 || !toldAfter) { endAll(); await goesBy(goes); }
      // that the line had lost one before is said only now, where the next page takes its time to come
      for (const key of late) shows[key] = sharedValue(key);
      globalThis.dispatchEvent(new Event("pagehide"));
      endAll();
      await goesBy(there + back + 5_000);
      expect(pc.settings).toEqual(shows);
    },
  ), { examples: [[[[0, ["theme", "dark"]]], 1_500, 0, [], 900, 350, false]] });
});
