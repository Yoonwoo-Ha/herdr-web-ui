import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../shared/machines.ts";
import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../shared/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { SettingsProvider, SIDEBAR_LIST_SWITCH_STORAGE_KEY, SIDEBAR_LISTS_STORAGE_KEY, type SidebarLists } from "../lib/settings.ts";
import { MachineSidebar } from "./MachineSidebar.tsx";

const activity = { seqs: () => new Map<string, number>(), status: (_machineId: string, pane: { agent_status?: PaneInfo["agent_status"] }) => pane.agent_status };
const workspace = (id: string): WorkspaceInfo =>
  ({ workspace_id: id, label: id, active_tab_id: `${id}:t1`, number: 1, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: null });
const pane = (id: string, workspaceId: string, extra: Partial<PaneInfo> = {}): PaneInfo =>
  ({ pane_id: id, workspace_id: workspaceId, tab_id: `${workspaceId}:t1`, terminal_id: `${id}:term`, revision: 1, focused: false, agent_status: "idle", ...extra });
const snapshot: SessionSnapshot = {
  protocol: 22, version: "test", layouts: [], agents: [],
  workspaces: [workspace("api"), workspace("web")],
  tabs: ["api", "web"].map((id) => ({ tab_id: `${id}:t1`, workspace_id: id, label: "1", number: 1, pane_count: 1, focused: false, agent_status: "idle" as const })),
  panes: [
    pane("api:claude", "api", { agent: "claude", title: "fix login", agent_status: "working" }),
    pane("web:pi", "web", { agent: "pi", title: "styles" }),
  ],
};
const pc = (state: Machine["state"] = "connected", extra: Partial<Machine> = {}): Machine =>
  ({ id: "local", kind: "local", name: "Desk", enabled: true, state, snapshot, error: null, action_required: null, remote_ovis: null, ...extra }) as unknown as Machine;

describe("the switch atop the sidebar: All, Workspaces or Agents", () => {
  let page: Page;
  let newTabs: unknown[][];
  const actions = new Proxy({}, { get: (_, key) => key === "openNewTab" ? (...args: unknown[]) => { newTabs.push(args); } : () => {} }) as AppActions;
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let fetched: { mockRestore(): void };

  beforeEach(() => {
    page = openPage();
    // Settings → Appearance turns the switch on; it is off by default (the last tests)
    page.window.localStorage.setItem(SIDEBAR_LIST_SWITCH_STORAGE_KEY, "true");
    newTabs = [];
    for (const [key, value] of Object.entries({ localStorage: page.window.localStorage, HTMLElement: page.window.HTMLElement })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ error: "not a repository" }, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    fetched.mockRestore();
    await page.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  });

  const mount = async ({ lists = "agents" as SidebarLists | null, machine = pc(), selectedPaneId = "web:pi" as string | null, watching = false } = {}) => {
    if (lists !== null) page.window.localStorage.setItem(SIDEBAR_LISTS_STORAGE_KEY, JSON.stringify(lists));
    await page.render(createElement(SettingsProvider, null, createElement(MachineSidebar, {
      machines: [machine], selectedMachineId: "local", selectedPaneId, activity, actions, watching,
      onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
    })));
  };
  const plus = () => page.window.document.querySelector(".sidebar-lists-new") as unknown as HTMLButtonElement | null;

  it("keeps the PCs list out of sight with Agents: the Agents list alone, without a heading of its own, its agents in state groups", async () => {
    await mount();
    // mounted, so its branch labels still feed the filter; Sidebar.css hides it under .is-agents-only
    expect(page.window.document.querySelector(".sidebar-shell > .agents-sidebar + .pcs-sidebar")).not.toBeNull();
    expect(page.window.document.querySelector(".sidebar-split")).toBeNull();
    expect(page.window.document.querySelector(".sidebar-shell")?.classList.contains("is-agents-only")).toBe(true);
    expect([...page.window.document.querySelectorAll(".agents-sidebar li[data-pane]")].map((row) => row.getAttribute("data-pane")).sort()).toEqual(["api:claude", "web:pi"]);
    expect(page.window.document.querySelector(".agents-sidebar .agent-section-toggle")).toBeNull();
    expect([...page.window.document.querySelectorAll(".agents-sidebar .agent-group-label")].map((label) => label.getAttribute("data-group"))).toEqual(["working", "idle"]);
    expect(plus()?.getAttribute("aria-label")).toBe("New tab with agent…");
    expect(plus()?.disabled).toBe(false);
  });

  it("keeps the state groups on Agents alone while named groups exist but hold none of its agents", async () => {
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentNamedGroups: true, agentGroupNames: ["Project"] }));
    await mount();
    expect([...page.window.document.querySelectorAll(".agents-sidebar .agent-group-label")].map((label) => label.getAttribute("data-group"))).toEqual(["working", "idle"]);
  });

  it("starts the new agent in the open pane's workspace, with the same target as that workspace row's New tab with agent…", async () => {
    await mount();
    await act(async () => { plus()!.click(); });
    expect(newTabs).toEqual([[{ machineId: "local", workspaceId: "web" }]]);
  });

  it("offers no + while nothing on a connected PC is open, or this device only watches", async () => {
    for (const shape of [{ selectedPaneId: null }, { machine: pc("reconnecting") }, { watching: true }, { machine: pc("connected", { view_only: true } as Partial<Machine>) }, { selectedPaneId: "gone" }]) {
      await mount(shape);
      expect(plus()?.disabled).toBe(true);
      await page.render(null);
    }
  });

  it("says so on Agents alone when the filter keeps only a workspace with no agent", async () => {
    page.window.localStorage.setItem("ovis:sidebar-filter-shown", "true");
    const withShell: SessionSnapshot = { ...snapshot, workspaces: [...snapshot.workspaces, workspace("ops")], tabs: [...snapshot.tabs, { tab_id: "ops:t1", workspace_id: "ops", label: "1", number: 1, pane_count: 1, focused: false, agent_status: "idle" }], panes: [...snapshot.panes, pane("ops:shell", "ops")] };
    await mount({ lists: "agents", selectedPaneId: null, machine: pc("connected", { snapshot: withShell }) });
    const field = page.one<HTMLInputElement>(".sidebar-filter-input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(page.window.HTMLInputElement.prototype, "value")!.set!.call(field, "ops");
      field.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
    });
    expect(page.window.document.querySelectorAll(".agents-sidebar .agent-item").length).toBe(0);
    expect(page.window.document.querySelector(".sidebar-shell > .sidebar-filter-empty")?.textContent).toContain("No agents match");
  });

  it("says so on Agents alone when nothing matches, though the open agent stays in the list", async () => {
    page.window.localStorage.setItem("ovis:sidebar-filter-shown", "true");
    await mount({ lists: "agents", selectedPaneId: "web:pi" });
    const field = page.one<HTMLInputElement>(".sidebar-filter-input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(page.window.HTMLInputElement.prototype, "value")!.set!.call(field, "zzz");
      field.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
    });
    expect([...page.window.document.querySelectorAll(".agents-sidebar li[data-pane]")].map((row) => row.getAttribute("data-pane"))).toEqual(["web:pi"]);
    expect(page.window.document.querySelector(".sidebar-shell > .sidebar-filter-empty")?.textContent).toContain("No agents match");
  });

  it("keeps a PC waiting for its first Connect in sight on Agents alone, where its row is not", async () => {
    const setups: string[] = [];
    page.window.localStorage.setItem(SIDEBAR_LISTS_STORAGE_KEY, JSON.stringify("agents"));
    const lab = { ...pc("disconnected"), id: "lab", kind: "ssh", name: "Lab", snapshot: null, action_required: "connect" } as unknown as Machine;
    await page.render(createElement(SettingsProvider, null, createElement(MachineSidebar, {
      machines: [pc(), lab], selectedMachineId: "local", selectedPaneId: null, activity, actions,
      onSelect: () => {}, onNew: () => {}, onSetup: (machine: Machine) => { setups.push(machine.id); }, onUsageLogin: () => {},
    })));
    expect([...page.window.document.querySelectorAll(".sidebar-shell > .sidebar-alone-pc")].map((notice) => notice.getAttribute("aria-label"))).toEqual(["Lab"]);
    await act(async () => { page.one<HTMLButtonElement>(".sidebar-shell > .sidebar-alone-pc .machine-action .btn-primary").click(); });
    expect(setups).toEqual(["lab"]);
  });

  const pressed = () => [...page.window.document.querySelectorAll(".sidebar-lists-option")].map((button) => [button.textContent, button.getAttribute("aria-pressed")]);

  it("shows both lists by default, with All pressed, the Agents count, the + at the switch's end, and the Agents list as before", async () => {
    await mount({ lists: null });
    expect(page.window.document.querySelector(".pcs-sidebar")).not.toBeNull();
    expect(page.window.document.querySelector(".agents-sidebar")).not.toBeNull();
    expect(pressed()).toEqual([["All", "true"], ["Workspaces", "false"], ["Agents2", "false"]]);
    expect(plus()?.disabled).toBe(false);
    expect(page.window.document.querySelector(".agents-sidebar .agent-section-toggle")).not.toBeNull();
    expect(page.window.document.querySelector(".agents-sidebar .agent-group-label")).toBeNull();
  });

  it("shows the PCs list alone with Workspaces, and no Agents list or split", async () => {
    await mount({ lists: "workspaces" });
    expect(page.window.document.querySelector(".pcs-sidebar")).not.toBeNull();
    expect(page.window.document.querySelector(".agents-sidebar")).toBeNull();
    expect(page.window.document.querySelector(".sidebar-split")).toBeNull();
    expect(page.window.document.querySelector(".sidebar-shell")?.classList.contains("is-workspaces-only")).toBe(true);
    // the agents under their workspace, though Agents under workspaces is off: the only list shows them
    expect([...page.window.document.querySelectorAll(".pcs-sidebar li[data-agent-pane]")].map((row) => row.getAttribute("data-agent-pane")).sort()).toEqual(["api:claude", "web:pi"]);
  });

  it("keeps All as before: no agent under its workspace while Agents under workspaces is off", async () => {
    await mount({ lists: "all" });
    expect(page.window.document.querySelector(".pcs-sidebar li[data-agent-pane]")).toBeNull();
  });

  it("switches the lists from its buttons and keeps the choice on this device", async () => {
    await mount({ lists: null });
    const option = (label: string) => [...page.window.document.querySelectorAll(".sidebar-lists-option")].find((button) => button.textContent?.startsWith(label)) as unknown as HTMLButtonElement;
    await act(async () => { option("Agents").click(); });
    expect(page.window.document.querySelector(".sidebar-shell")?.classList.contains("is-agents-only")).toBe(true);
    expect(JSON.parse(page.window.localStorage.getItem(SIDEBAR_LISTS_STORAGE_KEY) ?? "null")).toBe("agents");
    await act(async () => { option("Workspaces").click(); });
    expect(page.window.document.querySelector(".agents-sidebar")).toBeNull();
    await act(async () => { option("All").click(); });
    expect(page.window.document.querySelector(".pcs-sidebar")).not.toBeNull();
    expect(page.window.document.querySelector(".agents-sidebar")).not.toBeNull();
  });

  it("draws no switch and both lists while Settings leaves it off, whatever list was chosen before", async () => {
    page.window.localStorage.removeItem(SIDEBAR_LIST_SWITCH_STORAGE_KEY);
    await mount({ lists: "agents" });
    expect(page.window.document.querySelector(".sidebar-lists")).toBeNull();
    expect(page.window.document.querySelector(".sidebar-shell")?.classList.contains("is-agents-only")).toBe(false);
    expect(page.window.document.querySelector(".pcs-sidebar")).not.toBeNull();
    expect(page.window.document.querySelector(".agents-sidebar .agent-section-toggle")).not.toBeNull();
  });

  it("gives way to Hide the Agents list: one list already, so no switch", async () => {
    page.window.localStorage.setItem("ovis:sidebar-agent-tree", "true");
    page.window.localStorage.setItem("ovis:sidebar-hide-agents-list", "true");
    await mount({ lists: "agents" });
    expect(page.window.document.querySelector(".sidebar-lists")).toBeNull();
    expect(page.window.document.querySelector(".agents-sidebar")).toBeNull();
    expect(page.window.document.querySelector(".sidebar-shell")?.classList.contains("is-agents-only")).toBe(false);
    expect([...page.window.document.querySelectorAll(".pcs-sidebar li[data-agent-pane]")].map((row) => row.getAttribute("data-agent-pane")).sort()).toEqual(["api:claude", "web:pi"]);
  });

  it("leaves By state as before with the switch off: named groups holding none of the agents keep one list", async () => {
    page.window.localStorage.removeItem(SIDEBAR_LIST_SWITCH_STORAGE_KEY);
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentNamedGroups: true, agentGroupNames: ["Project"] }));
    page.window.localStorage.setItem("ovis:agent-groups", "true");
    await mount({ lists: "agents" });
    expect(page.window.document.querySelectorAll(".agents-sidebar .agent-group-label").length).toBe(0);
    expect([...page.window.document.querySelectorAll(".agents-sidebar li[data-pane]")].map((row) => row.getAttribute("data-pane")).sort()).toEqual(["api:claude", "web:pi"]);
  });
});
