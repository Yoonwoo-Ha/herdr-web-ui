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
  { pane_id: "p1", agent: "codex", why: "unchecked" },
  { pane_id: "p2", agent: "claude", why: "unchecked" },
  { pane_id: "p3", agent: "pi", why: "unchecked" },
];
const interrupted: MovePlanResponse = { available: true, plan, status: { state: "interrupted", reason: "core_taken", left } };
// an earlier move's terminal still runs on herdr-core: a new move waits for it, the result does not
const withEarlier: MovePlanResponse = { ...interrupted, previous: { checked: true, shells: 0, running: [{ command: "sleep", cwd: "/w/one" }], others: 0 } };

let page: Page;
let answer: MovePlanResponse;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let intervalSpy: ReturnType<typeof spyOn<typeof globalThis, "setInterval">>;

beforeEach(() => {
  page = openPage();
  // the dialog's focus trap asks for the window's own classes and animations, as in a browser
  page.setGlobals({ Event: page.window.Event, matchMedia: page.window.matchMedia.bind(page.window) });
  Object.defineProperty(page.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    if (url.pathname === "/api/health") return Response.json({ herdr_runtime: facts, web_ui: { boot_id: "boot-1" } });
    if (url.pathname === "/api/runtime/move") return Response.json(answer);
    return new Response(null, { status: 503 });
  }, { preconnect: () => {} }));
  // the row's and the dialog's two-second reads are the test's to run: none here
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
const buttons = (): string[] => [...document.body.querySelectorAll<HTMLButtonElement>("button")].map((element) => element.textContent ?? "");
const button = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent === label) ?? null;
/** the agents the result lists, in order */
const listed = (): string[] => [...document.body.querySelectorAll(".runtime-move-list .runtime-move-pane-name")].map((element) => element.textContent ?? "");
const text = (): string => document.body.textContent ?? "";
const result = () => document.body.querySelector('.runtime-move[data-view="result"]');

async function render(): Promise<void> {
  await page.render(<SettingsProvider>
    <RuntimeFacts version="0.48.0" runtime="herdr" core={CORE} facts={facts} bootId="boot-1" onOpenPane={() => {}} />
  </SettingsProvider>);
}

test("lists every agent of an interrupted move under one heading that claims nothing about each, with what to do by hand", async () => {
  answer = interrupted;
  await render();
  await until(() => button("Move…") !== null);
  await act(async () => { button("Move…")!.click(); });
  await until(() => result() !== null);
  expect(listed()).toEqual(["Codex", "Claude Code", "pi"]);
  expect(text()).toContain("Ovis could not check whether these still run on herdr-core.");
  // no verdict for any one agent
  expect(text()).not.toContain("Still running on herdr-core");
  expect(text()).not.toContain("copy has ended");
  expect(text()).toContain("reopen it from herdr yourself");
  expect(buttons().filter((label) => label.startsWith("Reopen"))).toEqual([]);
});

test("says what to do by hand for an interrupted move even when it lists no agent", async () => {
  answer = { ...interrupted, status: { state: "interrupted", reason: "switch_not_started", left: [] } };
  await render();
  await until(() => button("Move…") !== null);
  await act(async () => { button("Move…")!.click(); });
  await until(() => result() !== null);
  expect(listed()).toEqual([]);
  expect(text()).toContain("reopen it from herdr yourself");
});

test("opens an interrupted move's result from the herdr-core row while an earlier move's terminals still hold a new move back", async () => {
  answer = withEarlier;
  await render();
  await until(() => button("See the last move…") !== null);
  await act(async () => { button("See the last move…")!.click(); });
  await until(() => result() !== null);
  expect(listed()).toEqual(["Codex", "Claude Code", "pi"]);
});
