import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { HerdrPane, SessionSnapshot, WorkspaceInfo } from "../../shared/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { SettingsProvider } from "../lib/settings.ts";
import type { KnownStatus } from "../lib/status.ts";
import { StatusBadge } from "./Sidebar.tsx";
import { TabStrip } from "./TabStrip.tsx";

const STATES = [["t1", { agent_status: "blocked" }, "blocked"], ["t2", { agent_status: "done", finish_id: 1 }, "done"], ["t3", { agent_status: "working" }, "working"],
  ["t4", { agent_status: "idle", background_wait: true }, "waiting"], ["t5", { agent_status: "idle", turn_failed: true }, "failed"]] as const satisfies readonly (readonly [string, Partial<HerdrPane>, KnownStatus])[];
const workspace: WorkspaceInfo = { workspace_id: "w1", label: "w1", active_tab_id: "t0", number: 1, tab_count: 5, pane_count: 5, focused: false, agent_status: "idle", worktree: null };
const pane = (tabId: string, fields: Partial<HerdrPane> = {}): HerdrPane =>
  ({ pane_id: `${tabId}:p`, workspace_id: "w1", tab_id: tabId, terminal_id: `${tabId}:term`, revision: 1, focused: false, agent_status: "idle", agent: "claude", ...fields });
const snapshot: SessionSnapshot = {
  protocol: 22, version: "test", workspaces: [workspace], layouts: [], agents: [],
  tabs: ["t0", ...STATES.map(([id]) => id)].map((id, index) => ({ tab_id: id, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: index === 0, agent_status: "idle" })),
  panes: [pane("t0"), ...STATES.map(([id, fields]) => pane(id, fields))],
};

describe("an agent's state mark", () => {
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

  it.each(["classic", "dots", "symbols"] as const)("is drawn on a tab as on its sidebar row, with %s indicators", async (statusIndicators) => {
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ statusIndicators }));
    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: appLayoutOf({ version: "0.9.5", protocol: 22 }) },
      createElement(TabStrip, { snapshot, workspace, selectedPane: snapshot.panes[0]!, onSelectPane: () => {}, onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {} }),
      ...STATES.map(([id, , status]) => createElement("div", { key: id, "data-row": id }, createElement(StatusBadge, { compact: true, status }))))));
    for (const [id, , status] of STATES) {
      const tab = page.one(`[data-tab-id="${id}"] [data-status]`);
      const row = page.one(`[data-row="${id}"] [data-status]`);
      expect(tab.getAttribute("data-status")).toBe(status);
      expect(tab.querySelector('[aria-hidden="true"]')?.outerHTML).toBe(row.querySelector('[aria-hidden="true"]')?.outerHTML);
      expect(tab.querySelector('[aria-hidden="true"]')).not.toBeNull();
    }
    expect(page.container.querySelector('[data-tab-id="t0"] [data-status]')).toBeNull();
  });
});
