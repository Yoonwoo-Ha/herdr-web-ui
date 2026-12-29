import { expect, test } from "bun:test";
import type { Shape } from "../../../../packages/wire/v1.ts";
import { aim, put, putRight, shareBetween, type There } from "./aim.ts";
import { around, TAB, without } from "./around.ts";

const ROOM = { width: 1400, height: 800 }, NARROW = { width: 700, height: 800 }, alone: Shape = { pane: TAB };
/** A shape in one line: `[a|b]` stand beside each other, `[a/b]` one under the other, and `.` is the tab. Another share than half stands behind the first. */
const said = (all: Shape): string => "pane" in all ? all.pane || "." : `[${said(all.first)}${all.share === 0.5 ? "" : Math.round(all.share * 100)}${all.split === "right" ? "|" : "/"}${said(all.second)}]`;
/** What is shown once `one` was let go of at that point of the screen. */
const drops = (all: Shape, one: string, x: number, y: number, room = ROOM): string => { const it = aim(all, one, x, y, room); return !it ? "nothing" : "there" in it ? said(put(all, one, it.there)) : it.why; };

test("one goes to the side of the tab where it is let go of, and in its middle to the nearer of left and right", () => {
  expect(([[0.1, 0.5], [0.9, 0.5], [0.5, 0.1], [0.5, 0.9]] as const).map(([x, y]) => drops(alone, "a", x, y))).toEqual(["[a|.]", "[.|a]", "[a/.]", "[./a]"]);
  expect([drops(alone, "a", 0.45, 0.5), drops(alone, "a", 0.55, 0.5), drops(alone, "a", 0.45, 0.7)]).toEqual(["[a|.]", "[.|a]", "[a|.]"]);
  // the light is the part of the screen that it has then
  expect(aim(alone, "a", 0.1, 0.5, ROOM)).toEqual({ there: { at: TAB, side: "left" }, area: { left: 0, top: 0, width: 0.5, height: 1 } });
  expect(aim(alone, "a", 0.5, 0.95, ROOM)).toEqual({ there: { at: TAB, side: "down" }, area: { left: 0, top: 0.5, width: 1, height: 0.5 } });
});

test("beside one that is shown it has half of that one's room, and in its middle it takes its place", () => {
  const two = put(alone, "a", { at: TAB, side: "right" });
  expect(([[0.55, 0.5], [0.95, 0.5], [0.75, 0.05], [0.75, 0.95], [0.75, 0.5]] as const).map(([x, y]) => drops(two, "b", x, y))).toEqual(["[.|[b|a]]", "[.|[a|b]]", "[.|[b/a]]", "[.|[a/b]]", "[.|b]"]);
  // nothing ever takes the place of the tab
  expect([drops(two, "b", 0.24, 0.5), drops(two, "b", 0.26, 0.5)]).toEqual(["[[b|.]|a]", "[[.|b]|a]"]);
});

test("what is shown goes elsewhere by its head: to a side, or it changes places", () => {
  const three = put(put(alone, "a", { at: TAB, side: "right" }), "b", { at: "a", side: "down" });
  expect(said(three)).toBe("[.|[a/b]]");
  expect([drops(three, "b", 0.1, 0.5), drops(three, "b", 0.75, 0.25), drops(three, "a", 0.75, 0.95)]).toEqual(["[[b|.]|a]", "[.|[b/a]]", "[.|[b/a]]"]);
  // where it is already there is nowhere to go
  expect([drops(three, "b", 0.75, 0.75), drops(three, "b", 1.2, 0.5), drops(three, "b", -0.1, 0.5)]).toEqual(["nothing", "nothing", "nothing"]);
  // the light is where it will be, with the room that it leaves behind
  expect(aim(three, "b", 0.75, 0.05, ROOM)).toMatchObject({ there: { at: "a", side: "up" }, area: { left: 0.5, top: 0, width: 0.5, height: 0.5 } });
});

test("a hand that trembles at the line between two sides stays with the one it had", () => {
  const was: There = { at: TAB, side: "right" }, at = (x: number, y: number, was: There | null = null) => (aim(alone, "a", x, y, ROOM, was) as { there: There }).there.side;
  expect([at(0.49, 0.5), at(0.49, 0.5, was), at(0.47, 0.5, was)]).toEqual(["left", "right", "left"]);
  expect([at(0.81, 0.8, { at: TAB, side: "down" }), at(0.81, 0.8), at(0.86, 0.8, { at: TAB, side: "down" })]).toEqual(["down", "right", "right"]);
});

test("a fourth can only take the place of one, and nothing gets less than 240 by 120 pixels", () => {
  const four = put(put(put(alone, "a", { at: TAB, side: "right" }), "b", { at: "a", side: "down" }), "c", { at: TAB, side: "down" });
  expect(said(four)).toBe("[[./c]|[a/b]]");
  expect([drops(four, "d", 0.55, 0.2), drops(four, "d", 0.1, 0.1)]).toEqual(["[[./c]|[d/b]]", "full"]);
  // one of the three goes on to any side
  expect(drops(four, "a", 0.05, 0.2)).toBe("[[[a|.]/c]|b]");
  const two = put(alone, "a", { at: TAB, side: "right" });
  // half of 350 is too narrow, and half of its height is not
  expect([drops(two, "b", 0.05, 0.4, NARROW), drops(two, "b", 0.25, 0.95, NARROW), drops(two, "b", 0.95, 0.5, NARROW)]).toEqual(["[[b/.]|a]", "[[./b]|a]", "[.|b]"]);
  expect(drops(alone, "a", 0.5, 0.5, { width: 400, height: 200 })).toBe("small");
});

test("for who draws nothing it stands at the right of the tab, with an even share of the height there", () => {
  const column = ["a", "b", "c"].reduce<Shape>(putRight, alone);
  expect(said(column)).toBe("[.|[[a/b]67/c]]");
  // which is how an earlier page showed them
  expect(column).toEqual(around(null, ["a", "b", "c"]));
  expect(said(putRight(put(alone, "a", { at: TAB, side: "left" }), "b"))).toBe("[a|[.|b]]");
  expect(said(putRight(put(alone, "a", { at: TAB, side: "down" }), "b"))).toBe("[[.|b]/a]");
  // one that has left gave its room to its neighbour
  expect(said(putRight(without(column, (id) => id === "a")!, "d"))).toBe("[.|[[b67/c]67/d]]");
});

test("a line is drawn between two places, also where one between them is not seen now", () => {
  const all = put(put(alone, "a", { at: TAB, side: "right" }), "b", { at: "a", side: "right" });
  expect(said(shareBetween(all, [TAB, "a"], 0.3))).toBe("[.30|[a|b]]");
  expect(said(shareBetween(all, [TAB, "b"], 0.3))).toBe("[.30|[a|b]]");
  expect(said(shareBetween(all, ["a", "b"], 0.3))).toBe("[.|[a30|b]]");
  expect(said(without(all, (id) => id === "a")!)).toBe("[.|b]");
});
