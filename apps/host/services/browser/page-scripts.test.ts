import { expect, it } from "bun:test";
import { runInNewContext } from "node:vm";
import { openFieldScript } from "./page-scripts.ts";

/** What the script finds where that list is open, whose picker looks like that. scripts/browser-panel-live.ts has a real Chrome open them. */
const found = (multiple: boolean, appearance = "none"): unknown => {
  const list = { localName: "select", multiple, options: [], selectedOptions: [], getBoundingClientRect: () => ({ x: 1, y: 2, width: 3, height: 4 }) };
  return runInNewContext(openFieldScript, { document: { activeElement: list, querySelector: () => list }, getComputedStyle: () => ({ appearance }) });
};

it("tells of a list that Chrome shows in a window of its own, and of none that is drawn in the page: one of its own, or one of which several can be chosen", () => {
  expect(found(false)).toMatchObject({ kind: "list", x: 1, y: 2, width: 3, height: 4 });
  expect([found(false, "base-select"), found(true), found(true, "base-select")]).toEqual([null, null, null]);
});
