import { expect, test } from "bun:test";
import { SizedCache } from "./sizedCache.ts";

test("counts replacements once and distinguishes a cached failure from a miss", () => {
  const cache = new SizedCache<string | null>(6);
  cache.set("a", null, 3);
  cache.set("b", "old", 3);
  expect(cache.get("a")).toBeNull();
  cache.set("c", "new", 2);
  expect(cache.get("b")).toBeUndefined();
  cache.set("a", "fixed", 3);
  cache.set("d", null, 1);
  expect(cache.get("c")).toBe("new");
  cache.set("a", "oversized", 7);
  expect(cache.get("a")).toBe("fixed");
});

test("charges only live entries after count-based eviction", () => {
  const cache = new SizedCache<number>(10, 2);
  cache.set("a", 1, 5);
  cache.set("b", 2, 1);
  cache.set("c", 3, 4);
  expect(cache.get("a")).toBeUndefined();
  cache.set("d", 4, 6);
  expect(cache.get("b")).toBeUndefined();
  expect(cache.get("c")).toBe(3);
  expect(cache.get("d")).toBe(4);
});
