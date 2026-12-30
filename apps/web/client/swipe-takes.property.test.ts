import { afterEach, beforeEach, expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { swipeTakes } from "./swipe-takes.ts";

const WIDE = 390, EDGE = 24, before = { document: globalThis.document, innerWidth: globalThis.innerWidth, getComputedStyle: globalThis.getComputedStyle };
let page: EventTarget & { marks: boolean };
beforeEach(() => { page = Object.assign(new EventTarget(), { marks: false, getSelection: () => ({ isCollapsed: !page.marks }) }); Object.assign(globalThis, { document: page, innerWidth: WIDE }); });
afterEach(() => { Object.assign(globalThis, before); });

/** So far on along the line, the way that it is read, and down, in so long; told in so many pieces. */
interface Leg { along: number; down: number; ms: number; pieces: number }
/** A finger from where it comes down, with what else happens before which of its legs. */
interface Finger { from: number; legs: Leg[]; meanwhile?: { leg: number; what: "another finger" | "the browser scrolls" | "words are marked" } }

/** How often the words are taken. `rtl`: the line is read from the right, and the finger goes the other way. */
function takes({ from, legs, meanwhile }: Finger, rtl: boolean): number {
  const field = new EventTarget() as HTMLElement;
  Object.assign(globalThis, { getComputedStyle: () => ({ direction: rtl ? "rtl" : "ltr" }) });
  let taken = 0, at = { x: from, y: 300, ms: 1_000 };
  const end = swipeTakes(field, () => { taken += 1; }), tell = (type: string, on: EventTarget[], more = 0): void => {
    const finger = { clientX: rtl ? WIDE - at.x : at.x, clientY: at.y };
    for (const one of on) one.dispatchEvent(Object.defineProperty(Object.assign(new Event(type), { touches: type === "touchend" ? [] : Array(1 + more).fill(finger), changedTouches: [finger] }), "timeStamp", { value: at.ms }));
  };
  page.marks = false;
  tell("touchstart", [page, field]);
  for (const [i, leg] of legs.entries()) {
    if (meanwhile?.leg === i) {
      if (meanwhile.what === "words are marked") page.marks = true;
      else tell(meanwhile.what === "another finger" ? "touchstart" : "touchcancel", [meanwhile.what === "another finger" ? page : field], 1);
    }
    const was = at;
    for (let n = 1; n <= leg.pieces; n += 1) {
      const part = n / leg.pieces;
      at = { x: was.x + leg.along * part, y: was.y + leg.down * part, ms: was.ms + leg.ms * part };
      tell("touchmove", [field]);
    }
  }
  tell("touchend", [field]);
  // whoever has left the box takes nothing there any more
  end();
  at = { x: 60, y: 300, ms: at.ms + 1_000 };
  tell("touchstart", [page, field]);
  at = { x: 160, y: 300, ms: at.ms + 50 };
  tell("touchmove", [field]);
  return taken;
}

const pieces = fc.integer({ min: 1, max: 12 }), slant = fc.double({ min: -0.5, max: 0.5, noNaN: true }), soon = fc.integer({ min: 1, max: 380 }), long = fc.integer({ min: 0, max: 3_000 });
/** Along the line, and hardly up or down. */
const flat = (min: number, max: number, ms: fc.Arbitrary<number>): fc.Arbitrary<Leg> => fc.record({ along: fc.integer({ min, max }), slant, ms, pieces }).map(({ along, slant, ms, pieces }) => ({ along, down: along * slant, ms, pieces }));
const steep: fc.Arbitrary<Leg> = fc.record({ down: fc.oneof(fc.integer({ min: 12, max: 200 }), fc.integer({ min: -200, max: -12 })), slant, ms: soon, pieces }).map(({ down, slant, ms, pieces }) => ({ along: Math.abs(down) * slant, down, ms, pieces }));
const FROM = fc.integer({ min: EDGE, max: 120 }), goesOn = fc.array(flat(1, 60, long), { maxLength: 3 });

/** However fast it goes on once it has begun, and in however many pieces a phone tells of it. */
const across: fc.Arbitrary<Finger> = fc.record({ from: FROM, first: flat(48, 120, soon), rest: goesOn }).map(({ from, first, rest }) => ({ from, legs: [first, ...rest] }));
/** All else that a finger does there, by its name. */
const OTHERS = {
  "a tap": fc.record({ from: FROM, along: fc.integer({ min: -9, max: 9 }), down: fc.integer({ min: -9, max: 9 }), ms: long, pieces }).map(({ from, ...leg }) => ({ from, legs: [leg] })),
  "one that stops short": fc.record({ from: FROM, legs: fc.array(flat(1, 11, soon), { maxLength: 4 }) }),
  "one that goes back": fc.record({ from: fc.integer({ min: 150, max: WIDE - EDGE }), back: flat(12, 120, soon), then: across }).map(({ from, back, then }) => ({ from, legs: [{ ...back, along: -back.along }, ...then.legs] })),
  "one that scrolls": fc.record({ from: FROM, steep, then: across }).map(({ from, steep, then }) => ({ from, legs: [steep, ...then.legs] })),
  "one that turns to scrolling": fc.record({ from: FROM, first: flat(12, 40, soon), steep, then: across }).map(({ from, first, steep, then }) => ({ from, legs: [{ ...first, down: 0 }, { ...steep, along: 0 }, ...then.legs] })),
  "one that rests first": fc.record({ then: across, rest: fc.integer({ min: 401, max: 5_000 }), moves: fc.integer({ min: 0, max: 9 }), pieces }).map(({ then, rest, moves, pieces }) => ({ ...then, legs: [{ along: moves, down: 0, ms: rest, pieces }, ...then.legs] })),
  "one from the side of the screen": fc.record({ then: across, from: fc.oneof(fc.integer({ min: 0, max: EDGE - 1 }), fc.integer({ min: WIDE - EDGE + 1, max: WIDE })) }).map(({ then, from }) => ({ ...then, from })),
  "one that is not alone, that the browser scrolls with, or that marks words": fc.record({ from: FROM, first: flat(1, 40, soon), then: across, leg: fc.constantFrom(0, 1), what: fc.constantFrom("another finger", "the browser scrolls", "words are marked") }).map(({ from, first, then, leg, what }) => ({ from, legs: [first, ...then.legs], meanwhile: { leg, what } })),
} satisfies Record<string, fc.Arbitrary<Finger>>;

it("on a phone a finger that goes along the empty box takes what the agent suggests, once, and nothing else that it does there takes that (#4251, #3683)", () => {
  fc.assert(fc.property(across, fc.boolean(), (finger, rtl) => { expect(takes(finger, rtl)).toBe(1); }), { examples: [[{ from: 60, legs: [{ along: 170, down: 0, ms: 80, pieces: 5 }] }, false]] });
  for (const [what, others] of Object.entries(OTHERS)) fc.assert(fc.property(others as fc.Arbitrary<Finger>, fc.boolean(), (finger, rtl) => { expect([what, takes(finger, rtl)]).toEqual([what, 0]); }));
});
