import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";

import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { actUntil } from "../lib/page.fixture.ts";
import { button, buttons, dialog, EMPTY_PLAN as plan, openMovePage, type MovePage } from "./RuntimeMove.fixture.ts";

const left = [
  { pane_id: "a", agent: "codex", why: "running_on_herdr_core" },
  { pane_id: "b", agent: "claude", why: "herdr_core_copy_ended" },
  { pane_id: "c", agent: "opencode", why: "herdr_core_copy_ended" },
  { pane_id: "d", agent: "pi", why: "herdr_core_unknown" },
  { pane_id: "e", agent: "omp", why: "unchecked" },
  { pane_id: "f", agent: "gjc", why: "reopened" },
  { pane_id: "g", agent: "hermes", why: "reopen_unconfirmed" },
];
const interrupted: MovePlanResponse = { available: true, plan, status: { state: "interrupted", reason: "core_taken", left, reopen: { move: "m1", panes: ["b"] } } };
const withEarlier: MovePlanResponse = { ...interrupted, previous: { checked: true, shells: 0, running: [{ command: "codex", cwd: "/w/one" }], others: 0 } };

let move: MovePage;
let answer: MovePlanResponse;
let posted: unknown[];
beforeEach(() => {
  posted = [];
  move = openMovePage({ answer: () => answer, respond: (path, init) => {
    if (path !== "/api/runtime/move/reopen" || init?.method !== "POST") return undefined;
    posted.push(typeof init.body === "string" ? JSON.parse(init.body) : init.body);
    return Response.json({ reopened: 1, failed: 0 });
  } });
});
afterEach(() => move.close());

const group = (name: string): string[] => [...document.body.querySelectorAll(`.runtime-move-group[data-group="${name}"] .runtime-move-pane-name`)].map((element) => element.textContent ?? "");
async function openResult(opener: string): Promise<void> {
  await move.open(opener);
  expect(dialog()?.dataset["view"]).toBe("result");
}

test("shows an interrupted move's confirmed, unchecked and unconfirmed agents and reopens only the offered ones", async () => {
  answer = interrupted;
  await openResult("Move…");
  expect({ reopenable: group("reopenable"), ended: group("ended"), running: group("running"), unknown: group("unknown"), reopened: group("reopened") })
    .toEqual({ reopenable: ["Claude Code"], ended: ["OpenCode"], running: ["Codex"], unknown: ["pi", "Oh My Pi"], reopened: ["Gajae Code"] });
  expect(button("Reopen 1 agent in herdr")).not.toBeNull();
  expect(group("unconfirmed")).toEqual(["Hermes"]);
  expect(group("other")).toEqual([]);
  const heading = document.body.querySelector('.runtime-move-group[data-group="unconfirmed"] > .runtime-move-note')?.textContent;
  expect(heading).toBe("Ovis began reopening these in herdr and could not confirm it. Check each one's herdr pane before you start it yourself:");

  await act(async () => { button("Reopen 1 agent in herdr")!.click(); });
  await actUntil(() => posted.length === 1);
  expect(posted).toEqual([{ move: "m1", panes: ["b"] }]);
});

test("names each agent the move ended, not the shell its pane shows now, under the name the person gave the pane", async () => {
  const panes = [{ pane_id: "b", cwd: "/w", name: null, verdict: { kind: "shell" as const } }, { pane_id: "c", cwd: "/w", name: "api", verdict: { kind: "shell" as const } }];
  answer = { ...interrupted, plan: { ...plan, panes } };
  await openResult("Move…");
  expect({ reopenable: group("reopenable"), ended: group("ended") }).toEqual({ reopenable: ["Claude Code"], ended: ["api"] });
});

test("offers no reopen when the server offers none", async () => {
  answer = { ...interrupted, status: { state: "interrupted", reason: "core_taken", left } };
  await openResult("Move…");
  expect(group("reopenable")).toEqual([]);
  expect(group("ended")).toEqual(["Claude Code", "OpenCode"]);
  expect(buttons().some((element) => element.textContent?.startsWith("Reopen"))).toBe(false);
});

test("reaches the reopen from the herdr-core row while an earlier move's terminals hold a new move back", async () => {
  answer = withEarlier;
  await openResult("See the last move…");
  expect(button("Reopen 1 agent in herdr")).not.toBeNull();
});
