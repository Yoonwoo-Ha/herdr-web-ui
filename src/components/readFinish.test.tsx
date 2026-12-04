import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement, type ReactElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../shared/machines.ts";
import type { HerdrPane, SessionSnapshot, WorkspaceInfo } from "../../shared/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { SettingsProvider } from "../lib/settings.ts";
import { SidebarActivityProvider, type SidebarActivity } from "../lib/sidebarActivity.tsx";
import { shownStatus, type SeenRecord } from "../lib/sidebarOrder.ts";
import { CommandPalette } from "./CommandPalette.tsx";
import { TabStrip } from "./TabStrip.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const workspace: WorkspaceInfo = { workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 3, pane_count: 3, focused: false, agent_status: "idle", worktree: null };
const pane = (id: string, tabId: string, fields: Partial<HerdrPane> = {}): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: tabId, terminal_id: `${id}:term`, revision: 1, focused: false, agent_status: "idle", agent: "claude", ...fields });
const snapshot: SessionSnapshot = {
  protocol: 22, version: "test", workspaces: [workspace], layouts: [], agents: [],
  tabs: ["t1", "t2", "t3"].map((id, index) => ({ tab_id: id, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: index === 0, agent_status: "idle" })),
  panes: [pane("open", "t1"), pane("read", "t2", { agent_status: "done", finish_id: 3 }), pane("unread", "t3", { agent_status: "done", finish_id: 5 })],
};
const machines: Machine[] = [{ id: "local", name: "Host", kind: "local", enabled: true, state: "connected", error: null, snapshot }];
const activityOf = (seen: SeenRecord): SidebarActivity => ({ seqs: () => new Map(), status: (_machineId, shown) => shownStatus(shown, seen) });
const actions = new Proxy({}, { get: () => null }) as AppActions;

describe("a finish that was read", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "CSS", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    Object.defineProperties(page.window, {
      matchMedia: { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
      requestAnimationFrame: { configurable: true, value: () => 1 },
      cancelAnimationFrame: { configurable: true, value: () => {} },
    });
    for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  });

  afterEach(async () => {
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const under = (seen: SeenRecord, child: ReactElement) => page.render(createElement(SettingsProvider, null,
    createElement(AppLayoutContext.Provider, { value: TUI }, createElement(SidebarActivityProvider, { value: activityOf(seen) }, child))));
  const strip = createElement(TabStrip, { snapshot, workspace, selectedPane: snapshot.panes[0]!, onSelectPane: () => {}, onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {} });
  const palette = createElement(CommandPalette, { open: true, initialQuery: "", onClose: () => {}, machines, onSelect: () => {}, snapshot, online: true, selectedPaneId: "open", view: "chat", actions });
  const tabMark = (tabId: string) => page.container.querySelector(`[data-tab-id="${tabId}"] [data-status]`)?.getAttribute("data-status") ?? null;
  const rowState = (paneId: string) => page.container.querySelector(`[data-pane="${paneId}"] [data-status]`)?.getAttribute("data-status") ?? null;
  const count = (status: string) => page.container.querySelector(`[class="palette-filter"][data-status="${status}"] [class="palette-filter-count"]`)?.textContent ?? null;

  it("leaves its tab without a mark, as its sidebar row is", async () => {
    await under({ read: 3 }, strip);
    expect(tabMark("t2")).toBeNull();
    expect(tabMark("t3")).toBe("done");
  });

  it("marks the tab again once the agent finishes a later turn", async () => {
    await under({ read: 2 }, strip);
    expect(tabMark("t2")).toBe("done");
  });

  it("asks before closing a tab it draws at work while herdr still reads the pane at rest", async () => {
    const working: SessionSnapshot = { ...snapshot, panes: [snapshot.panes[0]!, pane("hinted", "t2", { fap_working: true }), snapshot.panes[2]!] };
    await under({}, createElement(TabStrip, { snapshot: working, workspace, selectedPane: working.panes[0]!, onSelectPane: () => {}, onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {} }));
    expect(tabMark("t2")).toBe("working");
    await act(async () => { page.one('[data-tab-id="t2"]').dispatchEvent(new window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 })); });
    expect(page.window.document.body.textContent).toContain("An agent in it is still at work, and stops with the tab.");
  });

  it("reads Ready in the palette and is counted there, not under Done", async () => {
    await under({ read: 3 }, palette);
    expect(rowState("read")).toBe("idle");
    expect(rowState("unread")).toBe("done");
    expect(count("done")).toBe("1");
    expect(count("idle")).toBe("2");
  });
});
