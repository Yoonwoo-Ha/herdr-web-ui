import { expect, it } from "bun:test";
import { hashOf, keepLast, requestFor } from "./left-open.ts";

it("keeps the last ones, and those that somebody came to again", () => {
  const all = new Map<string, boolean>();
  for (let i = 0; i < 300; i += 1) keepLast(all, `${i}`, true);
  keepLast(all, "0", false);
  for (let i = 300; i < 320; i += 1) keepLast(all, `${i}`, true);
  expect([all.size, all.get("0"), all.has("1"), all.has("20"), all.has("21")]).toEqual([300, false, false, false, true]);
});

it("knows a long text again by a few signs, and another one as another, also of the same length", () => {
  const file = (changed = -1): string => Array.from({ length: 5_000 }, (_, i) => `const line_${i} = ${i === changed ? "8" : "7"};`).join("\n"), names = new Set(Array.from({ length: 5_000 }, (_, i) => hashOf(file(i % 50 === 0 ? i : -1))));
  expect(names.size).toBe(101);
  expect(hashOf(file(3)).length).toBeLessThan(30);
});

it("sends one draft by one request, and what differs from it in a letter, a comment or a file by another", () => {
  const mark = "0f8fad5b-d9cb-469f-a165-70867728950e", file = (name: string, lastModified = 1): File => new File(["abc"], name, { lastModified });
  const all = [requestFor(mark, "Only once", []), requestFor(mark, "Only twic", []), requestFor(mark, "> a comment\n\nOnly once", []), requestFor(mark, "Only once", [file("a.png")]), requestFor(mark, "Only once", [file("b.png")]), requestFor(mark, "Only once", [file("a.png", 2)]), requestFor("1f8fad5b-d9cb-469f-a165-70867728950e", "Only once", []), requestFor("k3j9x", "Only once", [])];
  expect(new Set(all).size).toBe(all.length);
  expect(requestFor(mark, "Only once", [file("a.png")])).toBe(all[3]!);
  for (const one of all) expect(one).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
});
