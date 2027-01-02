import { expect, test } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Open } from "./open.ts";

// what the settings read of a browser while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), window: globalThis.window ?? globalThis, document: globalThis.document ?? Object.assign(new EventTarget(), { activeElement: null, querySelector: () => null }) });
const { PADDING_PX, partsOf, withHeights } = await import("./heights.ts"), { withFront, withOpen } = await import("./with-open.ts");

const FILE = { pane: "p", at: "file/a" }, WEB = { pane: "p", at: "web/-" };
const sum = (of: readonly number[]): number => of.reduce((sum, one) => sum + one, 0);
/** What stands in sight from the top down, and how high. */
const seen = (all: readonly Open[]): (readonly [string, number])[] => partsOf(all).map(({ box, part }) => [box.at, Number(part.toFixed(6))]);

/** The line under the one `at` that place is drawn, as boxes.tsx does it: the two have `share` of their room and the rest, and all others what they had. */
function drawn(all: readonly Open[], at: number, share: number): readonly Open[] {
  const parts = partsOf(all), upper = parts[at], lower = parts[at + 1];
  if (!upper || !lower) return all;
  const both = upper.part + lower.part;
  return withHeights(all, new Map(parts.map((one) => [one.box.id, PADDING_PX + 300 * (one === upper ? both * share : one === lower ? both * (1 - share) : one.part)])));
}

type Step = { open: string } | { close: number } | { pin: number } | { front: number } | { draw: number; share: number };
const nth = fc.nat({ max: 9 }), step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ open: fc.constantFrom("file/a", "file/b", "file/c", "changes", "web/-", "helper/x") }), fc.record({ close: nth }), fc.record({ pin: nth }), fc.record({ front: nth }),
  fc.record({ draw: nth, share: fc.double({ min: 0.05, max: 0.95, noNaN: true }) }),
);
/** As boxes.tsx does it; what nobody drew is the same list as before. */
function after(all: readonly Open[], step: Step): readonly Open[] {
  if ("open" in step) return withOpen(all, { pane: "p", at: step.open });
  const one = <T>(of: readonly T[], at: number): T | undefined => of[at % (of.length || 1)];
  if ("draw" in step) return drawn(all, step.draw % (partsOf(all).length || 1), step.share);
  const box = one(all, "close" in step ? step.close : "pin" in step ? step.pin : step.front);
  if (!box) return all;
  return "close" in step ? all.filter((one) => one !== box) : "front" in step ? withFront(all, box.id) : all.map((one) => one === box ? { ...one, pinned: !one.pinned, tall: undefined } : one);
}

test("whatever was opened, closed, pinned and drawn: the boxes in sight have all of the height, and a line that is drawn moves for its two alone", () => {
  fc.assert(fc.property(fc.array(step, { maxLength: 25 }), (steps) => {
    let all: readonly Open[] = [];
    for (const step of steps) {
      const before = partsOf(all);
      all = after(all, step);
      const now = partsOf(all), parts = now.map(({ part }) => part);
      if (now.length > 0) expect(sum(parts)).toBeCloseTo(now.length, 6);
      for (const part of parts) expect(part).toBeGreaterThan(0);
      if ("front" in step) expect(parts).toEqual(before.map(({ part }) => part));
      if (!("draw" in step) || now.length === 0) continue;
      const at = step.draw % now.length;
      expect(now.map(({ box }) => box.id)).toEqual(before.map(({ box }) => box.id));
      for (const [i, { part }] of before.entries()) if (at === before.length - 1 || (i !== at && i !== at + 1)) expect(parts[i]!).toBeCloseTo(part, 6);
      if (at < now.length - 1) expect(parts[at]! / (parts[at]! + parts[at + 1]!)).toBeCloseTo(step.share, 6);
    }
  }));
});

test("one that is closed and opened again is as high as it was, and so is the place of the tabs whichever file is in sight", () => {
  const two = withOpen(withOpen([], FILE), WEB);
  expect(seen(two)).toEqual([["file/a", 1], ["web/-", 1]]);
  const low = drawn(two, 0, 0.25);
  expect(seen(low)).toEqual([["file/a", 0.5], ["web/-", 1.5]]);
  const alone = low.filter(({ at }) => at !== WEB.at);
  expect(seen(alone)).toEqual([["file/a", 1]]);
  expect(seen(withOpen(alone, WEB))).toEqual([["file/a", 0.5], ["web/-", 1.5]]);
  expect(seen(withOpen(low, { pane: "p", at: "file/b" }))).toEqual([["file/b", 0.5], ["web/-", 1.5]]);
});

test("one that is not on the screen keeps its height, and those that are have what was seen there", () => {
  fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 192, max: 2_000 }), fc.boolean()), { minLength: 1, maxLength: 6 }), (given) => {
    // each stands on its own; what is hidden was given a height before
    const all = given.map(([, shown], i): Open => ({ pane: "p", at: `file/${i}`, id: i, pinned: true, was: [], ...!shown && { tall: 1.25 } }));
    const heights = new Map(given.flatMap(([height, shown], i) => shown ? [[i, height] as const] : [])), now = withHeights(all, heights), room = sum([...heights.values()]);
    expect(now.filter(({ id }) => !heights.has(id))).toEqual(all.filter(({ id }) => !heights.has(id)));
    for (const { box, part } of partsOf(now.filter(({ id }) => heights.has(id)))) expect(PADDING_PX + part / heights.size * (room - PADDING_PX * heights.size)).toBeCloseTo(heights.get(box.id)!, 6);
  }));
});

test("a page is as high beside the files as it was left, whatever is drawn beside them in another tab", () => {
  const share = fc.double({ min: 0.1, max: 0.9, noNaN: true }), other = { pane: "q", at: "web/-" };
  /** What a tab shows: the files and the page of its own pane. */
  const inTab = (all: readonly Open[], pane: string): readonly Open[] => all.filter((box) => !box.at.startsWith("web/") || box.pane === pane);
  const draws = (all: readonly Open[], pane: string, share: number): readonly Open[] => withHeights(all, new Map(partsOf(inTab(all, pane)).map(({ box }) => [box.id, PADDING_PX + 800 * (box.at.startsWith("web/") ? 1 - share : share)])));
  fc.assert(fc.property(share, fc.array(share, { minLength: 1, maxLength: 4 }), (mine, theirs) => {
    let all = draws(withOpen(withOpen(withOpen([], FILE), WEB), other), "p", mine);
    // one that nobody gave a height stands as the last one that somebody drew
    expect(partsOf(inTab(all, "q")).map(({ part }) => part / 2)[0]).toBeCloseTo(mine, 6);
    for (const share of theirs) all = draws(all, "q", share);
    expect(partsOf(inTab(all, "p")).map(({ part }) => part / 2)[0]).toBeCloseTo(mine, 6);
    expect(partsOf(inTab(all, "q")).map(({ part }) => part / 2)[0]).toBeCloseTo(theirs.at(-1)!, 6);
  }));
});
