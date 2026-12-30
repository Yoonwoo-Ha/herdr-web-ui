import { expect, test } from "bun:test";
import { Swipe } from "./across.ts";

const turns = (swipe: Swipe, all: readonly (readonly [x: number, y: number])[], from = 0, may = true): boolean[] => all.map(([deltaX, deltaY], i) => swipe.takes({ deltaX, deltaY, ctrlKey: false, timeStamp: from + i * 16 }, () => may));
const every = (all: readonly boolean[], is: boolean): boolean => all.every((one) => one === is);

test("a swipe to the side is one from its first turn on until the fingers rest, whichever way it runs out", () => {
  const swipe = new Swipe();
  expect(every(turns(swipe, [[-1, 0], [-1, 0], [-9, 2], [-30, 4], [-2, 6], [0, 9]]), true)).toBe(true);
  expect(every(turns(swipe, [[0, 2], [1, 9], [30, 9]], 1_000), false)).toBe(true);
});

test("what goes down, makes larger or is not allowed there is left to what lies there", () => {
  expect(every(turns(new Swipe(), [[1, 9], [9, 30], [40, 30], [80, 2]]), false)).toBe(true);
  expect(every(turns(new Swipe(), [[9, 0], [90, 0]], 0, false), false)).toBe(true);
  expect(new Swipe().takes({ deltaX: 90, deltaY: 0, ctrlKey: true, timeStamp: 0 }, () => true)).toBe(false);
});
