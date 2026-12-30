import { expect, test } from "bun:test";
import { Swipe } from "./across.ts";

const turns = (swipe: Swipe, all: readonly (readonly [x: number, y: number])[], from = 0, may = true): (number | null)[] => all.map(([deltaX, deltaY], i) => swipe.takes({ deltaX, deltaY, deltaMode: 0, ctrlKey: false, timeStamp: from + i * 16 }, () => may));
const led = (all: readonly (number | null)[]): number[] => all.filter((by): by is number => by === 1 || by === -1);
/** Fingers that get faster and leave, and what a Mac sends on after that. */
const one = [2, 8, 20, 35, 50, 60, 55, 45, 38, 30, 24, 19, 15, 12, 9, 7, 5, 4, 3, 2, 1, 1].map((x) => [x, 0] as const), back = one.map(([x]) => [-x, 1] as const);

test("a swipe leads to one thing, however long it runs out", () => {
  expect(led(turns(new Swipe(), one))).toEqual([1]);
  expect(led(turns(new Swipe(), back))).toEqual([-1]);
});

test("another swipe counts after a rest, and also while the one before runs out", () => {
  const swipe = new Swipe();
  expect([...led(turns(swipe, one)), ...led(turns(swipe, back, 1_000))]).toEqual([1, -1]);
  expect(led(turns(new Swipe(), [...one.slice(0, 16), ...one, ...one]))).toEqual([1, 1, 1]);
});

test("no turn of a swipe is left to the browser, which would go back a page by it", () => {
  expect(turns(new Swipe(), back.map(([x]) => [x, 0] as const)).includes(null)).toBe(false);
  expect(turns(new Swipe(), [[-1, 0], [-1, 0], [-2, 1]])).toEqual([0, 0, 0]);
});

test("what goes down, makes larger, is too short or is not allowed there is left to what lies there", () => {
  expect(turns(new Swipe(), [[1, 9], [9, 30], [40, 30], [80, 2]])).toEqual([null, null, null, null]);
  expect(led(turns(new Swipe(), [[10, 0], [20, 1], [10, 0]]))).toEqual([]);
  expect(turns(new Swipe(), one, 0, false).every((by) => by === null)).toBe(true);
  expect(new Swipe().takes({ deltaX: 90, deltaY: 0, deltaMode: 0, ctrlKey: true, timeStamp: 0 }, () => true)).toBeNull();
});
