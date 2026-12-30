import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { whileSeen } from "./while-seen.ts";

const MINUTE = 60_000, before = globalThis.document;
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { Object.assign(globalThis, { document: before }); jest.useRealTimers(); });

it("a list that stands open has what came or went elsewhere within a minute, at once for whoever comes back after one, and is read for nobody who does not look (#5534)", () => {
  const step = fc.tuple(fc.oneof(fc.integer({ min: 1, max: 5_000 }), fc.integer({ min: 1, max: 5 * MINUTE })), fc.constantFrom("something changes", "looks away", "comes back", "leaves the page"));
  fc.assert(fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    Object.assign(globalThis, { document: page });
    let there = 0, stands = 0, reads = 0, changed = Date.now(), last = Date.now(), isOpen = true;
    const ends = whileSeen(() => {
      expect([page.hidden, isOpen, reads === 0 || Date.now() - last >= MINUTE]).toEqual([false, true, true]);
      reads += 1; last = Date.now(); stands = there;
    });
    // somebody has looked at it for a minute since the last thing that happened, or not yet
    for (const [ms, what] of [...steps, [MINUTE, "nothing"] as const]) {
      const seen = !page.hidden && isOpen;
      jest.advanceTimersByTime(ms);
      if (seen && Date.now() - changed >= MINUTE) expect(stands).toBe(there);
      if (what === "something changes") there += 1;
      else if (what === "leaves the page") { isOpen = false; ends(); }
      else if (what !== "nothing") {
        page.hidden = what === "looks away";
        page.dispatchEvent(new Event("visibilitychange"));
        if (!page.hidden && isOpen && Date.now() - last >= MINUTE) throw new Error("It was not read for whoever came back");
      }
      if (what !== "nothing") changed = Date.now();
    }
    ends();
  }), { examples: [[[[2 * MINUTE, "something changes"], [10 * MINUTE, "something changes"]]]] });
});
