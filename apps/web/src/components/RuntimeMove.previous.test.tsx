import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { actUntil } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { EMPTY_PLAN as plan, openMovePage, type MovePage } from "./RuntimeMove.fixture.ts";

const withRunning: MovePlanResponse = { available: true, plan, status: { state: "idle" }, previous: { checked: true, shells: 0, running: [{ command: "sleep", cwd: "/w/one" }], others: 0 } };
const nothingLeft: MovePlanResponse = { available: true, plan, status: { state: "idle" } };

let move: MovePage;
let answers: MovePlanResponse[];
/** how many times the plan was read */
let reads: number;
let clearSpy: ReturnType<typeof spyOn<typeof globalThis, "clearInterval">>;
/** the repeating timers the page asked for: held here, and run by the test itself */
let polls: { id: number; ms: number | undefined; run: () => void }[];
let cleared: unknown[];

beforeEach(() => {
  answers = [];
  reads = 0;
  polls = [];
  cleared = [];
  move = openMovePage({ answer: () => { reads++; return answers.length > 1 ? answers.shift()! : answers[0]!; } });
  move.intervals.mockImplementation(((run: () => void, ms?: number) => {
    const id = 1000 + polls.length;
    polls.push({ id, ms, run });
    return id;
  }) as unknown as typeof setInterval);
  clearSpy = spyOn(globalThis, "clearInterval").mockImplementation(((id: unknown) => { cleared.push(id); }) as typeof clearInterval);
});
afterEach(async () => {
  try { await move.close(); } finally { clearSpy.mockRestore(); }
});

const text = (): string => move.page.container.textContent ?? "";
const coreRow = () => [...move.page.container.querySelectorAll(".settings-row")].find((element) => element.querySelector(".settings-label")?.textContent === "herdr-core");
const moveButton = () => [...coreRow()?.querySelectorAll<HTMLButtonElement>("button.btn") ?? []].find((button) => button.textContent === "Move…") ?? null;
const EARLIER = "An earlier move left one terminal running on herdr-core";

test("reads the plan again while the herdr-core row lists an earlier move's terminals, and offers the move once nothing is left, without a remount", async () => {
  answers = [withRunning, nothingLeft];
  await move.render();
  await actUntil(() => text().includes(EARLIER));
  expect(moveButton()?.disabled).toBe(true);
  // the row has no End for a program it leaves alone: only reading the plan again can show it is gone
  const poll = polls.find((entry) => entry.ms === 2000);
  expect(poll).toBeDefined();
  await act(async () => { poll!.run(); });
  await actUntil(() => moveButton()?.disabled === false);
  expect(text()).not.toContain("An earlier move left");
  // gone from the page, it reads no more
  await move.page.render(<SettingsProvider>{null}</SettingsProvider>);
  expect(cleared).toContain(poll!.id);
});

test("lays the row's condition out below its head, the whole row wide, never in a column beside its actions", async () => {
  answers = [withRunning];
  await move.render();
  await actUntil(() => text().includes(EARLIER));
  const row = coreRow()!;
  const lead = row.querySelector(".runtime-move-previous-lead")!;
  const condition = lead.closest(".settings-row-condition");
  expect(condition !== null && condition.parentElement === row).toBe(true);
  expect(lead.closest(".settings-row-text")).toBeNull();
  // the head stays label, fact and actions; the condition comes after all of them
  expect(row.lastElementChild === condition).toBe(true);
});

test("keeps the move held while the plan read again still lists an earlier move's terminals", async () => {
  answers = [withRunning];
  await move.render();
  await actUntil(() => text().includes(EARLIER));
  const poll = polls.find((entry) => entry.ms === 2000);
  expect(poll).toBeDefined();
  await act(async () => { poll!.run(); });
  await actUntil(() => reads >= 2);
  expect(text()).toContain(EARLIER);
  expect(moveButton()?.disabled).toBe(true);
});
