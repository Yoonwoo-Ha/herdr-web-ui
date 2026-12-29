import { expect, it } from "bun:test";
import { Quiet, type Spot } from "./browser-quiet.ts";

/** A white picture of 200 by 120 with something written in each of these places. */
function written(...places: Spot[]): Quiet {
  const pixels = new Uint8ClampedArray(200 * 120 * 4).fill(255);
  for (const { x, y, width, height } of places) for (let down = y; down < y + height; down++) for (let across = x; across < x + width; across += 2) pixels.fill(0, (down * 200 + across) * 4, (down * 200 + across) * 4 + 3);
  return new Quiet(pixels, 200, 120);
}
const BUTTON = { x: 80, y: 50, width: 40, height: 16 }, SAYS = { width: 60, height: 14 };
const meet = (one: Spot, other: Spot): boolean => one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height;

it("finds a place beside what it is about, and not on it", () => {
  const at = written(BUTTON).near(BUTTON, SAYS, 6, 200)!;
  expect(meet({ ...at, ...SAYS }, BUTTON)).toBe(false);
  expect(at.y - BUTTON.y - BUTTON.height).toBeLessThan(12);
});

it("steps aside from what is written there", () => {
  const below = { x: 0, y: 70, width: 200, height: 50 }, at = written(BUTTON, below).near(BUTTON, SAYS, 6, 200)!;
  expect(meet({ ...at, ...SAYS }, below)).toBe(false);
});

it("finds none where the picture is full, or the next one is too far", () => {
  expect(written({ x: 0, y: 0, width: 200, height: 120 }).near(BUTTON, SAYS, 6, 200)).toBeNull();
  const full = { x: 0, y: 20, width: 200, height: 100 };
  expect([written(full).near(BUTTON, SAYS, 2, 200)?.y, written(full).near(BUTTON, SAYS, 2, 20)]).toEqual([2, null]);
});
