import { expect, test } from "bun:test";
import { makesWay } from "./likeness.ts";

test("the words in the light are never under a hand, nor under what goes along with it, and in the middle where they can be", () => {
  // two lines or three, and a likeness under a mouse or over a finger, as they are drawn (show.ts, likeness.ts)
  const WORDS = 36, TALL = 800, MIDDLE = 400;
  for (let y = 0; y <= TALL; y++) {
    const by = makesWay(y, MIDDLE, TALL), top = MIDDLE + by - WORDS, bottom = MIDDLE + by + WORDS;
    for (const [from, to] of [[y, y + 38], [y - 66, y + 24]] as const) expect(bottom < from || top > to, `${y}: ${top} to ${bottom}`).toBe(true);
  }
  expect([200, 316, 512, 700].map((y) => makesWay(y, MIDDLE, TALL))).toEqual([0, 0, 0, 0]);
});

test("near an end of the window they stay in it", () => {
  for (const middle of [90, 730]) for (let y = middle - 60; y <= middle + 60; y++) {
    const at = middle + makesWay(y, middle, 800);
    expect(at).toBeGreaterThanOrEqual(44);
    expect(at).toBeLessThanOrEqual(756);
  }
});
