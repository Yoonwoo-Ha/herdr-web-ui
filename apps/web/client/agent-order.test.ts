import { expect, test } from "bun:test";
import type { Order, Ranked } from "./agent-order.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
const { familiesOf, inOrder } = await import("./agent-order.ts");

const starters: Record<string, string> = { b: "a", c: "b", d: "gone", x: "y", y: "x", z: "x" };
const families = (names: string): string[] => { const all = names.split(""); return familiesOf(all, (one) => all.find((other) => other === starters[one])).map((family) => family.join("")); };

test("helpers stand under who started them, whoever is left stands alone, and nobody is lost", () => {
  expect(families("abc")).toEqual(["abc"]);
  expect(families("cab")).toEqual(["acb"]);
  expect(families("cbd")).toEqual(["bc", "d"]);
  // two that name each other, and a third that one of them started
  expect(families("xyz")).toEqual(["xz", "y"]);
});

test("agents stand as somebody chose, and those of whom something is unknown last", () => {
  const all: Ranked[] = [{ title: "job 10", since: 30, asks: false }, { title: "Job 2", since: 10, asks: true }, { title: "alpha", since: undefined, asks: false }, { title: "beta", since: 20, asks: false }];
  const names = (order: Partial<Order>): string[] => [...all].sort(inOrder({ by: "state", within: "recent", reverse: false, ...order })).map(({ title }) => title);
  expect(names({})).toEqual(["job 10", "beta", "Job 2", "alpha"]);
  expect(names({ within: "wait" })).toEqual(["Job 2", "beta", "job 10", "alpha"]);
  expect(names({ by: "name" })).toEqual(["alpha", "beta", "Job 2", "job 10"]);
  expect(names({ by: "name", reverse: true })).toEqual(["job 10", "Job 2", "beta", "alpha"]);
  expect(names({ by: "waiting" })).toEqual(["Job 2", "job 10", "alpha", "beta"]);
  expect(names({ by: "activity" })).toEqual(["Job 2", "job 10", "beta", "alpha"]);
  expect(names({ by: "activity", reverse: true })).toEqual(["Job 2", "beta", "job 10", "alpha"]);
  expect(names({ by: "workspace" })).toEqual(all.map(({ title }) => title));
});
