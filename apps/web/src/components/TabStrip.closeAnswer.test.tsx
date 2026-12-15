import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { SettingsProvider } from "../lib/settings.ts";
import { clearOptimisticRoster } from "../lib/optimisticRoster.ts";
import { TabStrip } from "./TabStrip.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const workspace: WorkspaceInfo = { workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null };
const pane = (tabId: string): PaneInfo => ({ pane_id: `${tabId}:p`, workspace_id: "w1", tab_id: tabId, terminal_id: `${tabId}:term`, revision: 1, focused: false, agent_status: "idle" });
const roster = (tabs: string[]): SessionSnapshot => ({
  protocol: 22, version: "test", workspaces: [{ ...workspace, tab_count: tabs.length, pane_count: tabs.length }], layouts: [], agents: [],
  tabs: tabs.map((tabId, index) => ({ tab_id: tabId, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: false, agent_status: "idle" })),
  panes: tabs.map(pane),
});

describe("a tab closed while it is open, answered after the strip moved on", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "CSS", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let fetch: Mock<typeof globalThis.fetch>;
  // herdr's answers to the close requests, held until the test gives them
  let answers: Array<(ok?: boolean) => void>;
  let picked: string[];
  // App's count of the user's picks: its selectPane adds one for each
  let picks: { current: number };

  beforeEach(() => {
    clearOptimisticRoster();
    page = openPage();
    answers = [];
    picked = [];
    picks = { current: 0 };
    Object.defineProperties(page.window, {
      matchMedia: { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
      innerWidth: { configurable: true, value: 1280 },
      innerHeight: { configurable: true, value: 800 },
      requestAnimationFrame: { configurable: true, value: () => 1 },
      cancelAnimationFrame: { configurable: true, value: () => {} },
    });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => {
      const ok = await new Promise<boolean>((resolve) => answers.push((succeeded = true) => resolve(succeeded)));
      if (!ok) return Response.json({ error: { code: "close_refused", message: "refused" } }, { status: 409 });
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    clearOptimisticRoster();
    fetch.mockRestore();
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const draw = (shown: SessionSnapshot | null, open: string) => page.render(shown && createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
    createElement(TabStrip, { snapshot: shown, workspace: shown.workspaces[0]!, selectedPane: pane(open), onSelectPane: (paneId: string) => { picks.current++; picked.push(paneId); }, picks, onNewTab: () => {}, onNewTerminal: async () => {} }))));
  const pressDelete = (tabId: string) => act(async () => {
    const tab = page.one<HTMLButtonElement>(`[data-tab-id="${tabId}"]`);
    tab.focus();
    tab.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
  });
  const drawnTabs = () => [...page.container.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => el.dataset["tabId"]);

  it("switches to the tab after the closed one and tombstones it immediately before herdr answers", async () => {
    await draw(roster(["t1", "t2", "t3", "t4"]), "t3");
    await pressDelete("t3");
    expect(answers).toHaveLength(1);
    // Optimistic close switches selection and hides the tab immediately without awaiting HTTP.
    expect(picked).toEqual(["t4:p"]);
    expect(drawnTabs()).toEqual(["t1", "t2", "t4"]);
    await draw(roster(["t1", "t2", "t3", "t4"]), "t4");
    await act(async () => { answers[0]!(); await Promise.resolve(); await Promise.resolve(); });
    expect(picked).toEqual(["t4:p"]);
  });

  it("rolls back the tombstone and shows an error when herdr refuses the close", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t2");
    await pressDelete("t2");
    expect(picked).toEqual(["t3:p"]);
    expect(drawnTabs()).toEqual(["t1", "t3"]);
    await act(async () => { answers[0]!(false); await Promise.resolve(); await Promise.resolve(); });
    expect(drawnTabs()).toEqual(["t1", "t2", "t3"]);
    expect(page.container.querySelector(".tab-strip-error")?.textContent).toContain("Close failed");
  });

  it("leaves the user's newer pick alone when herdr answers late", async () => {
    await draw(roster(["t1", "t2", "t3", "t4"]), "t3");
    await pressDelete("t3");
    expect(picked).toEqual(["t4:p"]);
    await draw(roster(["t1", "t2", "t4"]), "t4");
    // The user picks the first tab before herdr answers, then closes that one too.
    picks.current++;
    await draw(roster(["t1", "t2", "t4"]), "t1");
    await pressDelete("t1");
    expect(answers).toHaveLength(2);
    expect(picked).toEqual(["t4:p", "t2:p"]);
    await draw(roster(["t1", "t2", "t4"]), "t2");
    await act(async () => { answers[0]!(); answers[1]!(); await Promise.resolve(); await Promise.resolve(); });
    expect(picked).toEqual(["t4:p", "t2:p"]);
  });
});
