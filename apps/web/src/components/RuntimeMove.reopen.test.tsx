import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { HerdrCoreFacts, HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const CORE: HerdrCoreFacts = { version: "0.1.23", session: "default", running: false };
const plan = { workspaces: [], panes: [], ready: true, revision: "r" };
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

let page: Page;
let answer: MovePlanResponse;
let posted: unknown[];
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let intervalSpy: ReturnType<typeof spyOn<typeof globalThis, "setInterval">>;

beforeEach(() => {
  page = openPage();
  posted = [];
  page.setGlobals({ Event: page.window.Event, matchMedia: page.window.matchMedia.bind(page.window) });
  Object.defineProperty(page.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    if (url.pathname === "/api/health") return Response.json({ herdr_runtime: facts, web_ui: { boot_id: "boot-1" } });
    if (url.pathname === "/api/runtime/move") return Response.json(answer);
    if (url.pathname === "/api/runtime/move/reopen" && init?.method === "POST") {
      posted.push(typeof init.body === "string" ? JSON.parse(init.body) : init.body);
      return Response.json({ reopened: 1, failed: 0 });
    }
    return new Response(null, { status: 503 });
  }, { preconnect: () => {} }));
  intervalSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as unknown as typeof setInterval);
});
afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
  intervalSpy.mockRestore();
});

async function until(shown: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100 && !shown(); turn++) await act(async () => { await Promise.resolve(); });
  expect(shown()).toBe(true);
}
const button = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent === label) ?? null;
const group = (name: string): string[] => [...document.body.querySelectorAll(`.runtime-move-group[data-group="${name}"] .runtime-move-pane-name`)].map((element) => element.textContent ?? "");
const result = () => document.body.querySelector('.runtime-move[data-view="result"]');

async function openResult(opener: string): Promise<void> {
  await page.render(<SettingsProvider>
    <RuntimeFacts version="0.48.0" runtime="herdr" core={CORE} facts={facts} bootId="boot-1" onOpenPane={() => {}} />
  </SettingsProvider>);
  await until(() => button(opener) !== null);
  await act(async () => { button(opener)!.click(); });
  await until(() => result() !== null);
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
  await until(() => posted.length === 1);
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
  expect([...document.body.querySelectorAll("button")].some((element) => element.textContent?.startsWith("Reopen"))).toBe(false);
});

test("reaches the reopen from the herdr-core row while an earlier move's terminals hold a new move back", async () => {
  answer = withEarlier;
  await openResult("See the last move…");
  expect(button("Reopen 1 agent in herdr")).not.toBeNull();
});
