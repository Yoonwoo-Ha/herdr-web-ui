import { expect, it } from "bun:test";
import { remember } from "./remember.ts";

it("evicts the oldest write, refreshing replaced entries but not reads", () => {
  const map = new Map<string, number>();
  for (const key of ["a", "b", "c"]) remember(map, key, 1, 3);
  remember(map, "a", 2, 3);
  expect(map.get("b")).toBe(1);
  remember(map, "d", 1, 3);
  expect([...map.keys()]).toEqual(["c", "a", "d"]);
  expect(map.get("a")).toBe(2);
});

it("retains nothing at zero capacity", () => {
  const map = new Map<number, string>();
  remember(map, 0, "value", 0);
  expect(map.size).toBe(0);
});
