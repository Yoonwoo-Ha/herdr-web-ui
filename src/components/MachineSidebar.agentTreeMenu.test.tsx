import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../shared/machines.ts";
import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../shared/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { currentPaneMutes, paneMuteKey, setPaneMutes } from "../lib/paneMutes.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { currentSidebarPins, setSidebarPins, sidebarPinKey } from "../lib/sidebarPins.ts";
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
const pc = (extra: Partial<Machine> = {}): Machine =>
  ({ id: "local", kind: "local", name: "Desk", enabled: true, state: "connected", snapshot, error: null, action_required: null, remote_ovis: null, ...extra }) as unknown as Machine;

describe("an agent row's own items under its workspace (#4250)", () => {
  let page: Page;
  let asked: string[];
  const actions = new Proxy({}, { get: (_, key) => {
    if (key === "renameTabOf" || key === "closeTabOf") return ({ paneId }: { paneId: string }) => { asked.push(`${String(key)} ${paneId}`); };
    return () => {};
  } }) as AppActions;
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let fetched: { mockRestore(): void };
  let pinsBefore: string[];
  let mutesBefore: readonly string[] | null;

  beforeEach(() => {
    page = openPage();
    asked = [];
    pinsBefore = currentSidebarPins();
    mutesBefore = currentPaneMutes();
    setSidebarPins([]);
    for (const [key, value] of Object.entries({ localStorage: page.window.localStorage, HTMLElement: page.window.HTMLElement })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    page.window.localStorage.setItem("ovis:sidebar-agent-tree", "true");
    // the phone's sheet: the popover places itself by layout, which the test page has none of (Sidebar.agentTree.test.tsx)
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => ({ matches: query !== "(pointer: coarse)", addEventListener() {}, removeEventListener() {} }) });
    fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ error: "not a repository" }, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    fetched.mockRestore();
    await page.close();
    setSidebarPins(pinsBefore);
    setPaneMutes(mutesBefore);
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  });

  const mount = async ({ machine = pc(), watching = false } = {}) => {
    await page.render(createElement(SettingsProvider, null, createElement(MachineSidebar, {
      machines: [machine], selectedMachineId: "local", selectedPaneId: "web:pi", activity, actions, watching,
      onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
    })));
  };
  const openMenu = (paneId: string) => act(async () => { page.one<HTMLButtonElement>(`.pcs-sidebar li[data-agent-pane="${paneId}"] .row-menu-toggle`).click(); });
  const items = () => [...page.window.document.body.querySelectorAll("[data-item]")] as unknown as HTMLButtonElement[];
  const item = (id: string) => items().find((node) => node.getAttribute("data-item") === id)!;
  const ids = () => items().map((node) => node.getAttribute("data-item"));

  it.each([
    [false, false, false], [false, true, false], [true, false, false], [true, true, true],
  ])("shows or hides the Agents list with tree=%s and hide=%s, in both section orders", async (tree, hide, hidden) => {
    page.window.localStorage.setItem("ovis:sidebar-agent-tree", JSON.stringify(tree));
    page.window.localStorage.setItem("ovis:sidebar-hide-agents-list", JSON.stringify(hide));
    for (const grouped of [false, true]) {
      page.window.localStorage.setItem("ovis:agent-groups", JSON.stringify(grouped));
      await mount();
      expect(page.container.querySelector(".agents-sidebar") === null).toBe(hidden);
      expect(page.container.querySelector(".sidebar-split") === null).toBe(hidden);
      expect(page.one(".sidebar-shell").classList.contains("is-agents-list-hidden")).toBe(hidden);
      expect(page.one(".sidebar-shell").classList.contains("is-agents-first")).toBe(grouped);
      expect(page.container.querySelector(".pcs-sidebar")).not.toBeNull();
      await page.render(null);
    }
  });

  it("leaves out what only the hidden Agents list shows, keeping mute, and the pin that leads to a lock", async () => {
    page.window.localStorage.setItem("ovis:sidebar-hide-agents-list", "true");
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentNamedGroups: true, agentGroupNames: ["Work"] }));
    setPaneMutes([]);
    await mount();
    expect(page.container.querySelector(".agents-sidebar")).toBeNull();
    await openMenu("api:claude");
    expect(ids()).not.toContain("pin");
    expect(ids()).not.toContain("group:Work");
    await act(async () => item("mute").click());
    expect(currentPaneMutes()).toContain(paneMuteKey("local", "api:claude"));
    await page.render(null);

    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentNamedGroups: true, agentGroupNames: ["Work"], agentLocks: true }));
    await mount();
    await openMenu("api:claude");
    expect(ids()).not.toContain("group:Work");
    await act(async () => item("pin").click());
    expect(currentSidebarPins()).toContain(sidebarPinKey("local", "api:claude"));
    await openMenu("api:claude");
    expect(ids()).toContain("lock");
  });

  it("leads with the agent's own items, which change the state the Agents list shows", async () => {
    await mount();
    await openMenu("api:claude");
    expect(ids()[0]).toBe("pin");
    expect(ids()).toContain("rename-tab");
    await act(async () => item("pin").click());
    expect(currentSidebarPins()).toContain(sidebarPinKey("local", "api:claude"));
    await openMenu("api:claude");
    expect(ids()[0]).toBe("unpin");
  });

  it("offers Stop agents it called where the agent's ACP children still take its work, as the Agents list does", async () => {
    const child = { ...pane("api:child", "api", { agent: "claude" }), acp_child: true as const, parent_pane_id: "api:claude" };
    await mount({ machine: pc({ snapshot: { ...snapshot, panes: [...snapshot.panes, child] } }) });
    await openMenu("api:claude");
    expect(item("stop-called").textContent).toContain("(1)");
  });

  it("holds a read-only PC's agent rows to what its device may do there, as the Agents list does: the tab's items disabled, no Close", async () => {
    await mount({ machine: pc({ view_only: true } as Partial<Machine>) });
    await openMenu("api:claude");
    expect(ids()).not.toContain("close-tab");
    for (const id of ["move-workspace", "new-agent-tab", "rename-tab"]) expect(item(id).getAttribute("aria-disabled")).toBe("true");
    await act(async () => item("rename-tab").click());
    expect(asked).toEqual([]);
  });
});
