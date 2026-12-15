import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { OmoTask } from "../../../../packages/protocol/protocol.ts";
import * as api from "../lib/api.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { Artifacts } from "./Artifacts.tsx";
import { BackgroundTasks } from "./BackgroundTasks.tsx";

let page: Page;
let savedMutationObserver: PropertyDescriptor | undefined;

beforeEach(() => {
  savedMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  page = openPage("https://ovis.test/");
  Object.defineProperty(globalThis, "MutationObserver", {
    configurable: true,
    writable: true,
    value: page.window.MutationObserver,
  });
  Object.defineProperty(page.window, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
});

afterEach(async () => {
  await page.close();
  if (savedMutationObserver) Object.defineProperty(globalThis, "MutationObserver", savedMutationObserver);
  else Reflect.deleteProperty(globalThis, "MutationObserver");
});

it("color-codes the composer pill by foreground state: working, blocked, quiet background, and idle", async () => {
  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={2} omo={false} agentStatus="working" /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("working");

  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={2} omo={false} agentStatus="blocked" /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("blocked");

  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={2} omo={false} agentStatus="done" backgroundWait /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("background");

  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={0} omo={false} agentStatus="idle" backgroundWait /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("background");

  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={0} omo={true} agentStatus="idle" /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("idle");
});

it("leaves a pill with nothing running and no plan idle, whatever the agent does: an agent that asks colors no empty chip", async () => {
  for (const agentStatus of ["blocked", "working"] as const) {
    await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={0} omo={true} agentStatus={agentStatus} /></SettingsProvider>);
    const pill = page.one(".bg-tasks-toggle");
    expect([agentStatus, pill.getAttribute("data-state"), pill.classList.contains("is-idle")]).toEqual([agentStatus, "idle", true]);
  }
});

it("lists each ended task of an id OmO gave twice, each row its own: none dropped, no key shared", async () => {
  const task = (startedAt: string, status: OmoTask["status"]): OmoTask => ({
    id: "bash_31", title: `make at ${startedAt}`, category: "bash", model: null, status, started_at: startedAt, ended_at: startedAt,
    turns: null, tool_calls: null, tokens: null, detail_kind: null,
  });
  const tasks = [task("2026-12-09T13:22:56.000Z", "completed"), task("2026-12-13T13:42:41.000Z", "ended")];
  const fetched = spyOn(api, "fetchPaneOmoActivity").mockResolvedValue({ tasks, runs: [], moreRunning: 0, serverTime: null } as never);
  const errors = spyOn(console, "error");
  try {
    await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={0} omo={true} agentStatus="idle" /></SettingsProvider>);
    await act(async () => { page.one<HTMLButtonElement>(".bg-tasks-toggle").click(); });
    // the popover is drawn in a portal on the page (UiPopover), a step after the press
    for (let i = 0; i < 6 && !document.querySelector(".bg-ended-toggle"); i += 1) await act(async () => { await Promise.resolve(); });
    await act(async () => { document.querySelector<HTMLButtonElement>(".bg-ended-toggle")!.click(); });
    expect([...document.querySelectorAll(".bg-task-title")].map((title) => title.firstChild?.textContent)).toEqual(tasks.map((each) => each.title));
    expect(errors.mock.calls.filter((args) => String(args[0]).includes("same key"))).toEqual([]);
  } finally {
    fetched.mockRestore();
    errors.mockRestore();
  }
});

it("opens BackgroundTasks popover via UiPopover, nests BackgroundAgentDetail UiDialog, and stacks Escape cleanly", async () => {
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("background-agent")) {
        return Response.json({
          session_id: "s1",
          title: "Investigate parser",
          agent: "explore",
          prompt: "Inspect parser edge cases",
          events: [{ kind: "tool", text: "Read src/parser.ts" }],
          truncated: false,
          incomplete: false,
        });
      }
      return Response.json({
        tasks: [{
          id: "t1",
          title: "Investigate parser",
          status: "running",
          category: "explore",
          model: "claude-sonnet",
          started_at: new Date().toISOString(),
          ended_at: null,
          turns: 2,
          tool_calls: 4,
          tokens: 1200,
          detail_kind: "claude-subagent",
        }],
        runs: [],
        more_running: 0,
        server_time: new Date().toISOString(),
      });
    }, globalThis.fetch),
  );

  try {
    await page.render(
      <SettingsProvider>
        <BackgroundTasks paneId="p1" count={1} omo={false} agentStatus="working" />
      </SettingsProvider>,
    );

    const toggle = page.one<HTMLButtonElement>(".bg-tasks-toggle");
    await act(async () => { toggle.click(); });
    for (let i = 0; i < 6 && !document.querySelector(".bg-task-open"); i += 1) {
      await act(async () => { await Promise.resolve(); });
    }

    const menu = document.querySelector<HTMLElement>('.bg-tasks-menu[role="dialog"]');
    expect(menu).not.toBeNull();
    const openBtn = menu!.querySelector<HTMLButtonElement>(".bg-task-open")!;
    expect(openBtn).not.toBeNull();

    // Opening BackgroundAgentDetail opens a UiDialog above the popover without closing the popover
    await act(async () => { openBtn.click(); });
    for (let i = 0; i < 6 && !document.querySelector(".bg-agent-detail"); i += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    const detail = document.querySelector<HTMLElement>('.bg-agent-detail[role="dialog"]');
    expect(detail).not.toBeNull();
    expect(document.querySelector(".bg-tasks-menu")).not.toBeNull();

    // First Escape closes only BackgroundAgentDetail, leaving the BackgroundTasks popover open
    await act(async () => {
      detail!.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(document.querySelector(".bg-agent-detail")).toBeNull();
    expect(document.querySelector(".bg-tasks-menu")).not.toBeNull();

    // Second Escape closes the BackgroundTasks popover
    await act(async () => {
      document.querySelector(".bg-tasks-menu")!.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(document.querySelector(".bg-tasks-menu")).toBeNull();
  } finally {
    fetched.mockRestore();
  }
});

it("closes BackgroundTasks and Artifacts popovers when PaneShownContext becomes false", async () => {
  page.window.localStorage.setItem("ovis:composer-artifacts", "true");
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("artifacts")) {
        return Response.json({
          artifacts: [{ url: "https://example.test/report", title: "Build report", at: new Date().toISOString() }],
        });
      }
      return Response.json({ tasks: [], runs: [], more_running: 0, server_time: new Date().toISOString() });
    }, globalThis.fetch),
  );

  const renderPair = (shown: boolean) => page.render(
    <SettingsProvider>
      <PaneShownContext.Provider value={shown}>
        <BackgroundTasks paneId="p1" count={1} omo={false} agentStatus="working" />
        <Artifacts paneId="p1" status="idle" />
      </PaneShownContext.Provider>
    </SettingsProvider>,
  );

  try {
    await renderPair(true);
    for (let i = 0; i < 6 && document.querySelectorAll(".bg-tasks-toggle").length < 2; i += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    const [tasksToggle, artifactsToggle] = [...document.querySelectorAll<HTMLButtonElement>(".bg-tasks-toggle")];
    expect(tasksToggle).toBeDefined();
    expect(artifactsToggle).toBeDefined();

    // Open BackgroundTasks popover, then hide the pane -> portaled popover must close immediately
    await act(async () => { tasksToggle!.click(); });
    expect(document.querySelector(".bg-tasks-menu")).not.toBeNull();
    await renderPair(false);
    expect(document.querySelector(".bg-tasks-menu")).toBeNull();

    // Show pane again, open Artifacts popover, then hide the pane -> portaled popover must close immediately
    await renderPair(true);
    const artifactsBtn = [...document.querySelectorAll<HTMLButtonElement>(".bg-tasks-toggle")][1]!;
    await act(async () => { artifactsBtn.click(); });
    expect(document.querySelector(".bg-tasks-menu")).not.toBeNull();
    await renderPair(false);
    expect(document.querySelector(".bg-tasks-menu")).toBeNull();
  } finally {
    fetched.mockRestore();
  }
});
