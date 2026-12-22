import { afterEach, beforeEach, expect, test } from "bun:test";

import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { buttons, dialog, EMPTY_PLAN as plan, openMovePage, text, type MovePage } from "./RuntimeMove.fixture.ts";

const left = [
  { pane_id: "p1", agent: "codex", why: "unchecked" },
  { pane_id: "p2", agent: "claude", why: "unchecked" },
  { pane_id: "p3", agent: "pi", why: "unchecked" },
];
const interrupted: MovePlanResponse = { available: true, plan, status: { state: "interrupted", reason: "core_taken", left } };
// an earlier move's terminal still runs on herdr-core: a new move waits for it, the result does not
const withEarlier: MovePlanResponse = { ...interrupted, previous: { checked: true, shells: 0, running: [{ command: "sleep", cwd: "/w/one" }], others: 0 } };

let move: MovePage;
let answer: MovePlanResponse;
beforeEach(() => { move = openMovePage({ answer: () => answer }); });
afterEach(() => move.close());

/** the agents the result lists, in order */
const listed = (): string[] => [...document.body.querySelectorAll(".runtime-move-list .runtime-move-pane-name")].map((element) => element.textContent ?? "");

test("lists every agent of an interrupted move under one heading that claims nothing about each, with what to do by hand", async () => {
  answer = interrupted;
  await move.open("Move…");
  expect(dialog()?.dataset["view"]).toBe("result");
  expect(listed()).toEqual(["Codex", "Claude Code", "pi"]);
  expect(text()).toContain("Ovis could not check whether these still run on herdr-core.");
  // no verdict for any one agent
  expect(text()).not.toContain("Still running on herdr-core");
  expect(text()).not.toContain("copy has ended");
  expect(text()).toContain("reopen it from herdr yourself");
  expect(buttons().filter((button) => button.textContent?.startsWith("Reopen"))).toEqual([]);
});

test("says what to do by hand for an interrupted move even when it lists no agent", async () => {
  answer = { ...interrupted, status: { state: "interrupted", reason: "switch_not_started", left: [] } };
  await move.open("Move…");
  expect(dialog()?.dataset["view"]).toBe("result");
  expect(listed()).toEqual([]);
  expect(text()).toContain("reopen it from herdr yourself");
});

test("opens an interrupted move's result from the herdr-core row while an earlier move's terminals still hold a new move back", async () => {
  answer = withEarlier;
  await move.open("See the last move…");
  expect(dialog()?.dataset["view"]).toBe("result");
  expect(listed()).toEqual(["Codex", "Claude Code", "pi"]);
});
