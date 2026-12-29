import { expect, test } from "bun:test";
import { panesIn } from "../../../../packages/wire/shape.ts";
import type { Shape } from "../../../../packages/wire/v1.ts";
import { around, place, TAB } from "./around.ts";

const beside = (first: Shape, second: Shape, share = 0.5): Shape => ({ split: "right", share, first, second }), under = (first: Shape, second: Shape, share = 0.5): Shape => ({ split: "down", share, first, second });
const tab: Shape = { pane: TAB }, a: Shape = { pane: "a" }, b: Shape = { pane: "b" };

test("what is not shown now leaves its room to its neighbour, and has its place again later", () => {
  const all = beside(tab, under(a, b, 0.3), 0.6);
  expect(around(all, ["a", "b"])).toEqual(all);
  expect(around(all, ["b"])).toEqual(beside(tab, b, 0.6));
  expect(around(all, [])).toEqual(tab);
  // as an earlier page has put one there, that knows of no places
  expect(around(all, ["a", "b", "c"])).toEqual(beside(all, { pane: "c" }));
});

test("the tab is never missing, whatever is written down", () => {
  for (const bad of [undefined, null, "", "{", 5, {}, [], { pane: "a" }, a, beside(a, b), beside(tab, tab), beside(tab, beside(a, a)), beside(tab, a, 0), beside(tab, a, 2), { split: "up", share: 0.5, first: tab, second: a }, { split: "right", share: 0.5, first: tab }]) {
    expect(panesIn(around(bad, ["a"])).sort()).toEqual([TAB, "a"]);
    expect(around(bad, [])).toEqual(tab);
  }
  // nor is it too small to be seen
  expect([around(beside(tab, a, 0), ["a"]), around(beside(tab, a, 7), ["a"])]).toEqual([beside(tab, a, 0.1), beside(tab, a, 0.9)]);
});

test("the places fill the screen, and a line knows the first on each side of it", () => {
  const { panes, dividers } = place(beside(tab, under(a, b, 0.25), 0.6));
  expect(panes).toEqual([{ id: TAB, area: { left: 0, top: 0, width: 0.6, height: 1 } }, { id: "a", area: { left: 0.6, top: 0, width: 0.4, height: 0.25 } }, { id: "b", area: { left: 0.6, top: 0.25, width: 0.4, height: 0.75 } }]);
  expect(dividers.map(({ path, across, share, between }) => ({ path, across, share, between }))).toEqual([{ path: [], across: true, share: 0.6, between: [TAB, "a"] }, { path: [true], across: false, share: 0.25, between: ["a", "b"] }]);
  // in the part of the screen that the tab has
  expect(place(beside(a, b), { left: 0.5, top: 0, width: 0.5, height: 0.5 }).panes[1]).toEqual({ id: "b", area: { left: 0.75, top: 0, width: 0.25, height: 0.5 } });
});
