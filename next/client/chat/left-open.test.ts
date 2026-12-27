import { expect, it } from "bun:test";
import { keepLast, shortOf } from "./left-open.ts";

it("keeps the last ones, and those that somebody came to again", () => {
  const all = new Map<string, boolean>();
  for (let i = 0; i < 300; i += 1) keepLast(all, `${i}`, true);
  keepLast(all, "0", false);
  for (let i = 300; i < 320; i += 1) keepLast(all, `${i}`, true);
  expect([all.size, all.get("0"), all.has("1"), all.has("20"), all.has("21")]).toEqual([300, false, false, false, true]);
});

it("knows a long text again by a few signs, and another one as another, also of the same length", () => {
  const file = (changed = -1): string => Array.from({ length: 5_000 }, (_, i) => `const line_${i} = ${i === changed ? "8" : "7"};`).join("\n"), names = new Set(Array.from({ length: 5_000 }, (_, i) => shortOf(file(i % 50 === 0 ? i : -1))));
  expect(names.size).toBe(101);
  expect(shortOf(file(3)).length).toBeLessThan(30);
});
