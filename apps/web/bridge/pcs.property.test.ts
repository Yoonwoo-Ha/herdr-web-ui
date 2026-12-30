import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { memoryStorage, stubGlobals } from "./lib/test-helpers.ts";
import { PhonePcs } from "./pcs.ts";
import { Shown } from "./shown.ts";

const MINUTE = 60_000, turns = async (): Promise<void> => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };
let restore: () => void;
beforeEach(() => { jest.useFakeTimers(); restore = stubGlobals({ window: undefined, document: undefined, localStorage: memoryStorage(), BroadcastChannel: undefined }); });
afterEach(() => { restore(); jest.useRealTimers(); });

/** The first page, with somebody signed in to an account whose PCs come and go elsewhere. */
function leftOpen() {
  // the page of the run before is closed
  jest.clearAllTimers();
  localStorage.clear();
  const page = Object.assign(new EventTarget(), { hidden: false }), all = new Set<string>(), asked: number[] = [];
  Object.assign(globalThis, { window: new EventTarget(), document: page });
  const now = { answers: true }, join = { relay: "wss://relay.test", server_public_key: "k" }, shown = new Shown<string | null>(null);
  void new PhonePcs(shown, () => {}, {
    devices: { list: async () => [] }, accounts: { get: (async () => ({ account: "me", sign_in_id: "i1" })) as never },
    account: () => ({ list: async () => {
      asked.push(Date.now());
      if (!now.answers) throw new TypeError("The account's service is away");
      return { account: "me", browserSignInId: "i1", pcs: [...all].map((name) => ({ server_id: name, name, joined: true, accountOpen: true, join })) } as never;
    } }),
  });
  return { page, all, asked, now, names: () => shown.list().flatMap(({ server, name }) => server ? [name] : []).sort() };
}

it("whoever has looked at the page for a minute sees the PCs that the account has by then, and whoever comes back after one sees them at once, wherever a PC came or left (#3543)", async () => {
  const does = fc.constantFrom("looks away", "comes back", "a PC comes", "a PC leaves", "the account is away", "the account is there again", "nothing");
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(fc.oneof(fc.integer({ min: 1, max: 5_000 }), fc.integer({ min: 1, max: 5 * MINUTE })), does), { minLength: 1, maxLength: 12 }), async (steps) => {
    const { page, all, asked, now, names } = leftOpen(), began = Date.now();
    await turns();
    let since = began, left = began, looks = 0, made = 0;
    for (const [ms, what] of [...steps, [2 * MINUTE, "nothing"] as const]) {
      for (let rest = ms; rest > 0; rest -= 5_000) { jest.advanceTimersByTime(Math.min(rest, 5_000)); await turns(); }
      if (!page.hidden && now.answers && Date.now() - since > MINUTE) expect(names()).toEqual([...all].sort());
      if (what === "nothing") continue;
      since = Date.now();
      if (what === "a PC comes") all.add(`pc ${made += 1}`);
      else if (what === "a PC leaves") all.delete([...all][0]!);
      else if (what.startsWith("the account")) now.answers = what.endsWith("again");
      else {
        looks += 1;
        const wasAway = page.hidden && Date.now() - left > MINUTE;
        if (!page.hidden && what === "looks away") left = Date.now();
        page.hidden = what === "looks away";
        page.dispatchEvent(new Event("visibilitychange"));
        await turns();
        if (wasAway && !page.hidden && now.answers) expect(names()).toEqual([...all].sort());
      }
      await turns();
    }
    // and the account is asked by nobody who does not look
    expect(asked.length).toBeLessThanOrEqual(2 + looks + (Date.now() - began) / MINUTE);
  }), { examples: [[[[2 * MINUTE, "a PC comes"], [10 * MINUTE, "nothing"]]]] });
});
