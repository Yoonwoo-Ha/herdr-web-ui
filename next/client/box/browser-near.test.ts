import { expect, it } from "bun:test";
import { held } from "./browser-near.ts";

const page = { width: 390, height: 244 }, box = { width: 390, height: 600 };

it("keeps a page that is narrower than its box in the middle, and one that is moved within its sides", () => {
  const narrow = { width: 200, height: 600 };
  expect(held({ by: 1.5, x: -500, y: 40 }, narrow, box)).toEqual({ by: 1.5, x: -50, y: 0 });
  expect(held({ by: 3, x: 500, y: -5_000 }, narrow, box)).toEqual({ by: 3, x: -95, y: 600 - 1_800 });
});

it("lets a page that is lower than its box stay under two fingers, and its lower side go no higher than it was", () => {
  // twice as large around a place 200 down
  expect(held({ by: 2, x: -195, y: -200 }, page, box)).toEqual({ by: 2, x: -195, y: -200 });
  expect(held({ by: 2, x: -195, y: -400 }, page, box)).toEqual({ by: 2, x: -195, y: -244 });
});
