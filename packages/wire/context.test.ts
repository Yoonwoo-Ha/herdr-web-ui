import { expect, it } from "bun:test";
import { inSteps, leftOf } from "./context.ts";

it("says how much of a context is left, never more than all of it and never less than nothing", () => {
  expect([0, 1, 100_000, 160_000, 199_999, 200_000, 260_000].map((used) => leftOf({ used, window: 200_000 }))).toEqual([100, 100, 50, 20, 0, 0, 0]);
});

it("has the same percent in its steps, of which there are a hundred and one", () => {
  for (const window of [32_000, 200_000, 258_400, 1_000_000]) {
    const all = Array.from({ length: 5_000 }, (_, i) => ({ used: Math.round(window * i / 4_800), window })), told = all.map(inSteps);
    expect(told.map(leftOf)).toEqual(all.map(leftOf));
    expect(new Set(told.map(({ used }) => used)).size).toBe(101);
  }
});
