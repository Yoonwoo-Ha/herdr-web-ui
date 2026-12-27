import { expect, test } from "bun:test";
import { cameFromNext } from "./otherClient.ts";

test("a tab knows once that it showed the new client before, and a reload is no second time", () => {
  const kept = new Map<string, string>(), storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
  expect(cameFromNext(() => storage)).toBe(false);
  kept.set("ovis:client", "next");
  expect([cameFromNext(() => storage), cameFromNext(() => storage)]).toEqual([true, false]);
  expect(cameFromNext(() => { throw new Error("no storage here"); })).toBe(false);
});
