import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";

import type { MovePlan, MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { actUntil } from "../lib/page.fixture.ts";
import { restartState } from "../lib/runtimeSwitch.ts";
import { button, dialog, openMovePage, text, type MovePage } from "./RuntimeMove.fixture.ts";

const plan: MovePlan = {
  workspaces: [{ workspace_id: "w1", name: "web", tabs: [{ tab_id: "t1", name: "1", root: { split: "right", ratio: 0.5, first: { pane: "p1" }, second: { pane: "p2" } } }] }],
  panes: [
    { pane_id: "p1", cwd: "/w/web", name: null, verdict: { kind: "shell" } },
    { pane_id: "p2", cwd: "/w/web", name: null, verdict: { kind: "needs_you", agent: "claude" } },
  ],
  ready: false,
  revision: "r",
};

let move: MovePage;
let answer: MovePlanResponse;
beforeEach(() => {
  // the desktop app's own server: herdr-core, locked, and herdr's TUI running beside it with work to bring in
  move = openMovePage({ answer: () => answer, rows: {
    version: "0.1.23",
    runtime: "herdr-core",
    core: { version: "0.1.23", session: "ovis", running: true },
    facts: { serving: "herdr-core", source: "env", tui: { installed: true, running: true }, app_installed: false, switch_to: null, locked: "desktop" },
  } });
});
afterEach(() => move.close());

test("offers bringing herdr's work in from the herdr TUI row of the desktop app, with the plan and no switch", async () => {
  answer = { available: true, mode: "import", plan, status: { state: "idle" } };
  await move.open("Bring in…");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Bring herdr's work into the app");
  expect(button("Switch the view only, without moving")).toBeNull();
  expect(button("Bring everything in once all work is done")).not.toBeNull();
  expect(text()).toContain("End it yourself");
});

test("while it waits, leaves herdr's agents and commands to the person: no End, no End all, no pane the app does not have", async () => {
  // p3 was tried and may be forced; p4 was never tried, so a move would offer End and End all for it
  const running: MovePlan = { ...plan, panes: [...plan.panes,
    { pane_id: "p3", cwd: "/w/logs", name: null, verdict: { kind: "busy", reason: "command_running", agent: null, command: "sleep" } },
    { pane_id: "p4", cwd: "/w/build", name: null, verdict: { kind: "busy", reason: "command_running", agent: null, command: "make" } }] };
  answer = { available: true, mode: "import", plan: running, status: { state: "waiting", revision: "r", stopping: [{ pane_id: "p3", force: true }] } };
  await move.open("Waiting…");
  expect(dialog()?.dataset["view"]).toBe("waiting");
  expect(text()).toContain("sleep running");
  expect(text()).toContain("make running");
  expect(text()).toContain("End each command and close each agent marked above in herdr yourself");
  for (const label of ["End", "Force end", "Ending…", "End all and move now", "Open the agent's pane"]) expect(button(label)).toBeNull();
});

test("shows an interrupted import from the herdr TUI row while herdr is closed", async () => {
  answer = { available: false, reason: "no_herdr_tui", mode: "import", status: { state: "interrupted", reason: "server_stopped", left: [] } };
  await move.open("See the last import…");
  expect(dialog()?.dataset["view"]).toBe("result");
  expect(text()).toContain("A server stopped partway");
  expect(button("Try again")).toBeNull();
});

test("says what may still run in the app when an import's rollback could not end it", async () => {
  answer = { available: true, mode: "import", plan, status: { state: "rolled_back", reason: "failed: split failed", left: [], uncleared: true } };
  await move.open("Bring in…");
  expect(dialog()?.dataset["view"]).toBe("result");
  expect(text()).toContain("Some terminals the import started in the app may still run.");
});

test("says the work runs in the app once done, and waits for no restart", async () => {
  answer = { available: true, mode: "import", plan, status: { state: "done" } };
  await move.open("Bring in…");
  expect(dialog()?.dataset["view"]).toBe("done");
  expect(text()).toContain("herdr's work now runs in the app.");
  expect(dialog()?.querySelector("footer .btn-primary")).toBeNull();
  // a move's end follows the server's restart onto herdr-core (awaitRestart); nothing restarts for an import
  expect(restartState()).toBeNull();
  expect(text()).not.toContain("Restarting Ovis");
});

test("returns from a finished import to a fresh plan only after its terminals have ended", async () => {
  answer = { available: true, mode: "import", plan, status: { state: "done" }, can_import_again: true };
  await move.open("Bring in…");
  const freshPlan = dialog()?.querySelector<HTMLButtonElement>("footer .btn-primary");
  expect(freshPlan?.textContent).toBe("Bring in…");
  await act(async () => { freshPlan!.click(); });
  await actUntil(() => dialog()?.dataset["view"] === "plan");
  expect(button("Bring everything in once all work is done")).not.toBeNull();
});

test("keeps the completed import on screen if its refreshed plan no longer offers another import", async () => {
  answer = { available: true, mode: "import", plan, status: { state: "done" }, can_import_again: true };
  await move.open("Bring in…");
  const freshPlan = dialog()?.querySelector<HTMLButtonElement>("footer .btn-primary");
  expect(freshPlan).not.toBeNull();
  const poll = move.intervals.mock.calls.find(([, delay]) => delay === 2000)?.[0];
  if (typeof poll !== "function") throw new Error("the import dialog did not start polling");
  const previous = Response.json(answer);
  const delayed = Promise.withResolvers<Response>();
  move.fetch.mockReturnValueOnce(delayed.promise);
  poll();
  answer = { available: true, mode: "import", plan, status: { state: "done" } };
  await act(async () => { freshPlan!.click(); });
  await actUntil(() => dialog()?.querySelector("footer .btn-primary") === null);
  await act(async () => { delayed.resolve(previous); });
  expect(dialog()?.dataset["view"]).toBe("done");
  expect(dialog()?.querySelector("footer .btn-primary")).toBeNull();
});
