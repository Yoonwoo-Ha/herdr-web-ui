import { afterEach, beforeEach, describe, expect, it, jest, setSystemTime, spyOn } from "bun:test";
import { act, useLayoutEffect, useState } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import machinesFixture from "../../site/demo/fixtures/machines.json";
import { currentAgentRowTokens, setAgentRowTokens } from "../lib/agentRowTokens.ts";
import { SettingsProvider, useSettings } from "../lib/settings.ts";
import { BACK_QUERY } from "../lib/sheetHistory.ts";
import { SidebarActivityProvider, useSidebarActivity } from "../lib/sidebarActivity.tsx";
import { stateWatch } from "../lib/agentStateWatch.ts";
import { stateSince, type StateStamps } from "../lib/agentStateSince.ts";
import { useAgentStateStamping, useAgentStateStamps } from "../lib/useAgentStateSince.ts";
import type { SidebarFilter } from "../lib/sidebarFilter.ts";
import { SidebarFilterProvider } from "../lib/sidebarFilterContext.ts";
import { setSidebarPins } from "../lib/sidebarPins.ts";
import { clearAgentStep, drawnAgentList, stepAgent, syncAgentStep } from "../lib/adjacentTarget.ts";
import { AgentSidebar } from "./AgentSidebar.tsx";

const fixture: Machine[] = JSON.parse(JSON.stringify(machinesFixture.machines));
const paneId = "w1C:p1";

function Stamping({ machines }: { machines: Machine[] }) {
  useAgentStateStamping(machines, useSidebarActivity());
  return null;
}

function roster(tokens: Record<string, string> = { quota: "95%" }): Machine[] {
  return structuredClone(fixture).map((machine) => ({
    ...machine,
    snapshot: machine.snapshot === null ? null : {
      ...machine.snapshot,
      panes: machine.snapshot.panes.map((pane) => ({ ...pane, tokens: pane.pane_id === paneId ? tokens : {} })),
    },
  }));
}

const all = (selector: string) => [...page.window.document.body.querySelectorAll(selector)];
const one = (selector: string) => {
  const [element, ...others] = all(selector);
  if (!element || others.length) throw new Error(`Expected one element matching ${selector}`);
  return element;
};
const rowOf = (id: string) => one(`[data-machine="local"][data-pane="${id}"]`);
const label = (element: { textContent: string | null }) => element.textContent ?? "";
const pointer = (element: ReturnType<typeof one>, type: "pointerover" | "pointerout") => element.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true }));
const menuItems = () => all('.row-sheet button[data-item]');
const menuItem = (id: string) => one(`.row-sheet button[data-item="${id}"]`);
const openRowMenu = () => act(async () => { one(`[data-machine="local"][data-pane="${paneId}"] .row-menu-toggle`).click(); });
const expanded = (element: { getAttribute(name: string): string | null }): boolean => {
  const value = element.getAttribute("aria-expanded");
  if (value !== "true" && value !== "false") throw new Error("Expected aria-expanded");
  return value === "true";
};
let page: Page;
const descriptors = new Map<string, PropertyDescriptor | undefined>();
function installPage() {
  page = openPage();
  for (const [key, value] of Object.entries({ HTMLElement: page.window.HTMLElement, Element: page.window.Element, Node: page.window.Node, Event: page.window.Event, CustomEvent: page.window.CustomEvent, ResizeObserver: page.window.ResizeObserver })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  Object.assign(page.window, { requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
}
async function closePage() {
  jest.useRealTimers();
  await page.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  descriptors.clear();
}

describe("AgentSidebar phone sheet live row", () => {
  let originalTokens: ReturnType<typeof currentAgentRowTokens>;

  beforeEach(() => {
    originalTokens = currentAgentRowTokens();
    setAgentRowTokens(null);
    installPage();
    // The row is tested as a phone sheet, without a browser history that can land on Back.
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => ({
      matches: query !== BACK_QUERY, addEventListener() {}, removeEventListener() {},
    }) });
  });

  afterEach(async () => {
    try { await closePage(); } finally { setAgentRowTokens(originalTokens); }
  });

  const view = (machines: Machine[]) => <SettingsProvider>
    <Stamping machines={machines} />
    <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={paneId} stateWord={(machine) => machine.state} onSelect={() => {}} />
  </SettingsProvider>;

  it("says how long an agent has been in its state only where this page saw the state begin, never a reload's guess", async () => {
    const at = (status: AgentStatus) => roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status } : pane),
    } }));
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    // already waiting when the page opened: herdr says nothing of when it began, so the row says no time
    await page.render(view(at("blocked")));
    expect(since()).toEqual([]);
    await page.render(view(at("working")));
    expect(since()).toEqual(["<1m"]);
    const otherChanged = at("working").map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === "w1E:p1" ? { ...pane, agent_status: "working" as const } : pane),
    } }));
    await page.render(view(otherChanged));
    expect(since()).toEqual(["<1m"]);
  });

  it("makes no wait time from a PC's return: a wait it finds there began out of sight", async () => {
    const at = (status: AgentStatus, state: Machine["state"] = "connected") => roster().map((machine) => ({ ...machine, ...(machine.id === "local" ? { state } : {}), snapshot: machine.snapshot && {
      ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status } : pane),
    } }));
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    await page.render(view(at("working")));
    await page.render(view(at("working", "disconnected")));
    await page.render(view(at("blocked")));
    expect(since()).toEqual([]);
  });

  async function open() {
    await page.render(view(roster()));
    const row = () => rowOf(paneId);
    await act(async () => { row().querySelector('[class="sidebar-row-action row-menu-toggle"]')!.click(); });
    expect(all('[role="dialog"]')).toHaveLength(1);
    expect(label(one('[class="row-menu-target-name"]'))).toBe("Idempotent payments");
    expect(label(one('[class="row-menu-target-place"]'))).toBe("checkout-api");
    expect(label(one('[class="row-sheet-detail"]'))).toBe("95%");
    return {
      row,
      update: async (machines: Machine[]) => { await page.render(view(machines)); },
    };
  }

  const lockSetting = (agentLocks: boolean, lockedAgents: string[] = []) => {
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentLocks, lockedAgents }));
  };

  it("offers no lock, and holds none, until Lock pinned agents is turned on (#2432)", async () => {
    lockSetting(false, [`local:${paneId}`]);
    setSidebarPins([`local:${paneId}`]);
    try {
      await open();
      expect(menuItems().map((item) => item.dataset.item)).toEqual(["unpin"]);
      expect(all('[data-testid="agent-locked"]')).toHaveLength(0);
    } finally {
      await act(async () => { setSidebarPins([]); });
    }
  });

  describe("the agent's tab items (#4250)", () => {
    const tabView = (asked: string[], { watching = false, renames = true, offered = true } = {}) => <SettingsProvider>
      <AgentSidebar machines={roster()} selectedMachineId="local" selectedPaneId={null} watching={watching} stateWord={(machine) => machine.state} onSelect={() => {}}
        appLayout={() => ({ rename: renames, split: true, move: true, arrange: true, worktrees: true })}
        tabActions={{
          openNewTab: (target) => { asked.push(`openNewTab ${target?.machineId} ${target?.workspaceId}`); },
          renameTabOf: offered ? ({ machineId, paneId: pane }) => { asked.push(`renameTabOf ${machineId} ${pane}`); } : null,
          closeTabOf: offered ? ({ machineId, paneId: pane }) => { asked.push(`closeTabOf ${machineId} ${pane}`); } : null,
          moveTabToWorkspace: async ({ machineId, tabId, workspaceId }) => { asked.push(`moveTabToWorkspace ${machineId} ${tabId} ${workspaceId}`); },
        }} />
    </SettingsProvider>;
    const ids = () => menuItems().map((item) => item.dataset.item);

    it("follows the agent's own items with its tab's, aimed at the row's pane and workspace", async () => {
      const asked: string[] = [];
      await page.render(tabView(asked));
      await openRowMenu();
      expect(ids()).toEqual(["pin", "move-workspace", "new-agent-tab", "rename-tab", "close-tab"]);
      await act(async () => { menuItem("close-tab").click(); });
      expect(asked).toEqual([`closeTabOf local ${paneId}`]);
    });

    it("leaves Rename tab out where the PC's layout does not rename, and Close tab out of a tab holding a locked agent", async () => {
      lockSetting(true, [`local:${paneId}`]);
      setSidebarPins([`local:${paneId}`]);
      try {
        await page.render(tabView([], { renames: false }));
        await openRowMenu();
        expect(ids()).toEqual(["unlock", "move-workspace", "new-agent-tab"]);
      } finally {
        await act(async () => { setSidebarPins([]); });
      }
    });

    it("shows a watching device the tab's items disabled, with no Close", async () => {
      await page.render(tabView([], { watching: true, offered: false }));
      await openRowMenu();
      expect(menuItems().map((item) => [item.dataset.item, item.getAttribute("aria-disabled")]).slice(-1)).toEqual([["new-agent-tab", "true"]]);
      expect(ids()).not.toContain("close-tab");
    });
  });

  it("locks only a pinned row, which keeps its pin and shows a lock until it is unlocked (#2432)", async () => {
    lockSetting(true);
    setSidebarPins([]);
    try {
      await open();
      const ids = () => menuItems().map((item) => item.dataset.item);
      const run = async (id: string) => {
        await act(async () => { menuItem(id).click(); });
        await openRowMenu();
      };
      const lockIcons = () => all('[data-testid="agent-locked"]');
      expect(ids()).toEqual(["pin"]);
      await act(async () => { setSidebarPins([`local:${paneId}`]); });
      if (!menuItems().length) await openRowMenu();
      expect(ids()).toEqual(["unpin", "lock"]);
      await run("lock");
      expect(ids()).toEqual(["unlock"]);
      expect(lockIcons()).toHaveLength(1);
      await run("unlock");
      expect(ids()).toEqual(["unpin", "lock"]);
      expect(lockIcons()).toHaveLength(0);
    } finally {
      await act(async () => { setSidebarPins([]); });
    }
  });

  const groupSetting = (agentNamedGroups: boolean, agentGroupOf: Record<string, string> = {}, folded: string[] = []) => {
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentNamedGroups, agentGroupNames: ["Agents", "Tasks"], agentGroupOf }));
    page.window.localStorage.setItem("ovis:agent-group-folds", JSON.stringify(folded));
  };
  const groupHeadings = () => all(".agent-named-group-name").map(label);

  it("draws no named group and offers no move until Named agent groups is turned on (#2431)", async () => {
    groupSetting(false, { [`local:${paneId}`]: "Tasks" });
    await open();
    expect(groupHeadings()).toEqual([]);
    expect(menuItems().map((item) => item.dataset.item)).toEqual(["pin"]);
  });

  it("draws a row under its named group and moves it from the row's menu (#2431)", async () => {
    groupSetting(true, { [`local:${paneId}`]: "Tasks" });
    await open();
    const run = async (id: string) => {
      await act(async () => { menuItem(id).click(); });
      await openRowMenu();
    };
    expect(groupHeadings()).toContain("Tasks");
    expect(menuItems().map((item) => item.dataset.item)).toEqual(["pin", "group:Agents", "ungroup"]);
    await run("group:Agents");
    expect(groupHeadings()).toContain("Agents");
    expect(groupHeadings()).not.toContain("Tasks");
    expect(menuItems().map((item) => item.dataset.item)).toEqual(["pin", "group:Tasks", "ungroup"]);
    await run("ungroup");
    expect(groupHeadings()).toEqual([]);
  });

  it("folds a named group, keeping its count and its rows out of sight (#2431)", async () => {
    groupSetting(true, { [`local:${paneId}`]: "Tasks" });
    const { row } = await open();
    const toggle = one('[data-named-group="Tasks"] button');
    expect(expanded(toggle)).toBe(true);
    await act(async () => { toggle.click(); });
    expect(expanded(one('[data-named-group="Tasks"] button'))).toBe(false);
    expect(row().hidden).toBe(true);
  });

  it("offers no group move for a background agent, which stays under Background agents (#2431)", async () => {
    groupSetting(true);
    await page.render(view(roster({ role: "background" })));
    await act(async () => { rowOf(paneId).querySelector('[class="sidebar-row-action row-menu-toggle"]')!.click(); });
    expect(menuItems().map((item) => item.dataset.item)).toEqual(["pin"]);
  });

  it("opens a folded group a row is moved into, so the row stays in sight (#2431)", async () => {
    groupSetting(true, { [`local:${paneId}`]: "Tasks" }, ["Agents"]);
    const { row } = await open();
    await act(async () => { menuItem("group:Agents").click(); });
    expect(expanded(one('[data-named-group="Agents"] button'))).toBe(true);
    expect(row().hidden).toBe(false);
  });

  it("updates the open sheet when a plugin value changes", async () => {
    const { update } = await open();
    await update(roster({ quota: "40%" }));
    expect(label(one('[class="row-sheet-detail"]'))).toBe("40%");
  });

  it("says a blocked agent's whole reason in the open sheet, which has no tooltip", async () => {
    const { update } = await open();
    await update(roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : {
        ...machine.snapshot,
        panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: "blocked" as const, agent_kind: "permission", agent_message: "Allow bash?" } : pane),
      },
    })));
    expect(label(one('[class="row-sheet-alert"]'))).toBe("Needs permission: Allow bash?");
    expect(label(one('[class="row-sheet-detail"]'))).toBe("95%");
  });

  it("removes the sheet detail when a token is deleted", async () => {
    const { update } = await open();
    await update(roster({}));
    expect(all('[role="dialog"]')).toHaveLength(1);
    expect(all('[class="row-sheet-detail"]')).toHaveLength(0);
  });

  it("removes the sheet detail when a new hide rule matches", async () => {
    await open();
    await act(async () => { setAgentRowTokens({ rows: [{ name: "quota", rules: [{ equals: "95%", hide: true }] }], by_agent: {} }); });
    expect(all('[role="dialog"]')).toHaveLength(1);
    expect(all('[class="row-sheet-detail"]')).toHaveLength(0);
  });

  for (const state of ["connecting", "reconnecting"] as const) {
    it(`keeps the sheet open when its PC briefly enters ${state} then recovers`, async () => {
      const { row, update } = await open();
      await update(roster().map((machine) => ({ ...machine, state })));
      expect(all('[role="dialog"]')).toHaveLength(1);
      expect(expanded(row().querySelector('[class="sidebar-row-action row-menu-toggle"]')!)).toBe(true);
      expect(row().querySelectorAll(".agent-tokens")).toHaveLength(0);
      expect(all('[class="row-sheet-detail"]')).toHaveLength(0);
      await update(roster({ quota: "40%" }));
      expect(all('[role="dialog"]')).toHaveLength(1);
      expect(label(one('[class="row-sheet-detail"]'))).toBe("40%");
    });
  }

  for (const state of ["disconnected", "error"] as const) {
    it(`closes the sheet when its PC enters ${state} with a cached roster`, async () => {
      const { row, update } = await open();
      await update(roster().map((machine) => ({ ...machine, state })));
      expect(row().querySelector(".agent-select.agent-row")!.hasAttribute("disabled")).toBe(true);
      expect(all('[role="dialog"]')).toHaveLength(0);
      expect(expanded(row().querySelector('[class="sidebar-row-action row-menu-toggle"]')!)).toBe(false);
    });
  }

  it("keeps the sheet closed when a disconnected PC reconnects", async () => {
    const { update } = await open();
    await update(roster().map((machine) => ({ ...machine, state: "disconnected" })));
    await update(roster({ quota: "40%" }));
    expect(all('[role="dialog"]')).toHaveLength(0);
  });

  it("keeps the sheet closed when a removed row returns", async () => {
    const { update } = await open();
    await update([]);
    expect(all('[role="dialog"]')).toHaveLength(0);
    await update(roster());
    expect(all('[role="dialog"]')).toHaveLength(0);
  });
});

describe("AgentSidebar fold memory", () => {
  const FOLD_KEY = "ovis:agents-collapsed";
  let stored: { get(key: string): string | null; set(key: string, value: string): void; delete(key: string): void };
  let writes: string[];
  let phone: boolean;

  beforeEach(() => {
    installPage();
    const storage = page.window.localStorage;
    writes = [];
    phone = false;
    const setItem = storage.setItem.bind(storage);
    const removeItem = storage.removeItem.bind(storage);
    stored = { get: (key: string) => storage.getItem(key), set: setItem, delete: removeItem };
    Object.defineProperties(storage, {
      setItem: { configurable: true, value: (key: string, value: string) => { writes.push(key); setItem(key, value); } },
      removeItem: { configurable: true, value: (key: string) => { writes.push(key); removeItem(key); } },
    });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }) });
  });

  afterEach(closePage);

  const inactive: SidebarFilter = { query: "", active: false, machines: new Map(), matches: 0 };
  const view = (filter: SidebarFilter) => <SettingsProvider>
    <SidebarFilterProvider value={{ filter, reportBranches: () => {} }}>
      <AgentSidebar machines={roster()} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
    </SidebarFilterProvider>
  </SettingsProvider>;

  async function mount(filter = inactive) {
    await page.render(view(filter));
    const toggle = () => one(".agent-section-toggle.sidebar-section-label");
    return {
      expanded: (): boolean => expanded(toggle()),
      click: async () => { await act(async () => { toggle().click(); }); },
      remount: async (next = filter) => {
        await page.render(null);
        return mount(next);
      },
    };
  }

  it("keeps the defaults with nothing stored: open on a desktop, folded in the phone drawer", async () => {
    expect((await mount()).expanded()).toBe(true);
    await page.render(null);
    phone = true;
    expect((await mount()).expanded()).toBe(false);
    expect(writes).toEqual([]);
  });

  it("remembers the reader's fold across a reload", async () => {
    const sidebar = await mount();
    await sidebar.click();
    expect(sidebar.expanded()).toBe(false);
    const reloaded = await sidebar.remount();
    expect(reloaded.expanded()).toBe(false);
    await reloaded.click();
    expect((await reloaded.remount()).expanded()).toBe(true);
  });

  it("lets a stored choice win over the screen's default", async () => {
    phone = true;
    stored.set(FOLD_KEY, "0");
    expect((await mount()).expanded()).toBe(true);
    await page.render(null);
    phone = false;
    stored.set(FOLD_KEY, "1");
    expect((await mount()).expanded()).toBe(false);
  });

  it("opening an agent's helpers keeps another tab's choices and a loading PC's, and drops a gone pane's (#772)", async () => {
    stored.set("ovis:fold-helpers", "true");
    stored.set("ovis:agents-helpers-open", JSON.stringify(["pc2:w1:p1", "local:gone:p1"]));
    const parents: Record<string, string> = { "w1E:p1": "w1C:p1", "w1F:p1": "w1D:p1" };
    const machines = roster().map((machine) => machine.snapshot === null ? machine : { ...machine, snapshot: { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => parents[pane.pane_id] ? { ...pane, parent_pane_id: parents[pane.pane_id] } : pane) } });
    machines.push({ id: "pc2", name: "laptop", kind: "ssh", enabled: true, state: "connecting", error: null, snapshot: null } as Machine);
    await page.render(<SettingsProvider><SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider></SettingsProvider>);
    const line = (agent: string) => one(`li[data-helpers-of="local:${agent}"] button`);
    expect(expanded(line("w1C:p1"))).toBe(false);
    stored.set("ovis:agents-helpers-open", JSON.stringify(["pc2:w1:p1", "local:gone:p1", "local:w1D:p1"]));
    await act(async () => { line("w1C:p1").click(); });
    expect(JSON.parse(stored.get("ovis:agents-helpers-open")!)).toEqual(["pc2:w1:p1", "local:w1D:p1", "local:w1C:p1"]);
    expect(expanded(line("w1C:p1"))).toBe(true);
  });

  it("never writes the filter's temporary fold", async () => {
    const sidebar = await mount({ query: "nothing", active: true, machines: new Map(), matches: 0 });
    const before = sidebar.expanded();
    await sidebar.click();
    expect(sidebar.expanded()).toBe(!before);
    await sidebar.click();
    expect(writes).toEqual([]);
    expect((await sidebar.remount(inactive)).expanded()).toBe(true);
  });

  const groupedList = (filter: SidebarFilter, machines: Machine[] = roster(), watching = false) => <SettingsProvider>
    <Stamping machines={machines} />
    <SidebarFilterProvider value={{ filter, reportBranches: () => {} }}>
      <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} watching={watching} stateWord={(machine) => machine.state} onSelect={() => {}} />
    </SidebarFilterProvider>
  </SettingsProvider>;
  const heading = (group: string) => one(`li[class="agent-group-label"][data-group="${group}"] button`);
  const foldedRows = (): string[] => all('li[data-pane][hidden]').map((node) => node.dataset.pane ?? "");

  it("starts with Idle folded and the other groups open, and keeps what the reader then folds and opens (#3505)", async () => {
    stored.set("ovis:agent-groups", "true");
    await page.render(groupedList(inactive));
    expect(expanded(heading("idle"))).toBe(false);
    expect(expanded(heading("working"))).toBe(true);
    expect(foldedRows()).toEqual(["w1E:p1", "w1F:p1"]);
    expect(label(one('li[data-group="idle"] .agent-group-count'))).toBe("2");
    await act(async () => { heading("idle").click(); });
    await act(async () => { heading("working").click(); });
    expect(foldedRows()).toEqual([paneId]);
    expect(label(one('li[data-group="working"] .agent-group-count'))).toBe("1");
    await page.render(null);
    await page.render(groupedList(inactive));
    expect(expanded(heading("idle"))).toBe(true);
    expect(foldedRows()).toEqual([paneId]);
  });

  it("keeps the fold another tab made when this one folds another group (#3505)", async () => {
    stored.set("ovis:agent-groups", "true");
    stored.set("ovis:agent-state-folds", "[]");
    await page.render(groupedList(inactive));
    stored.set("ovis:agent-state-folds", JSON.stringify(["working"]));
    await act(async () => { heading("idle").click(); });
    expect(JSON.parse(stored.get("ovis:agent-state-folds")!)).toEqual(["working", "idle"]);
    expect(expanded(heading("working"))).toBe(false);
    expect(expanded(heading("idle"))).toBe(false);
  });

  it("keeps the selected agent in sight under its folded group, as the list's other folds do (#3505)", async () => {
    stored.set("ovis:agent-groups", "true");
    const selecting = (pane: string) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={roster()} selectedMachineId="local" selectedPaneId={pane} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(selecting("w1E:p1"));
    expect(foldedRows()).toEqual(["w1F:p1"]);
    expect(label(one('li[data-group="idle"] .agent-group-count'))).toBe("2");
    await page.render(selecting(paneId));
    expect(foldedRows()).toEqual(["w1E:p1", "w1F:p1"]);
  });

  it("says a waiting agent's whole reason in the menu's popover, where no sheet is drawn and a touch screen has no tooltip (#3505)", async () => {
    const blocked = roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : {
        ...machine.snapshot,
        panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: "blocked" as const, agent_kind: "permission", agent_message: "Allow bash?" } : pane),
      },
    }));
    await page.render(<SettingsProvider>
        <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
          <AgentSidebar machines={blocked} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
        </SidebarFilterProvider>
      </SettingsProvider>);
    await act(async () => { rowOf(paneId).querySelector('[class="sidebar-row-action row-menu-toggle"]')!.click(); });
    expect(all('[role="dialog"]')).toHaveLength(0);
    const reason = one('[role="menu"] [class="row-menu-alert"]');
    expect(label(reason)).toBe("Needs permission: Allow bash?");
    // And the menu is described by it: a screen reader inside a menu reads its items, and nothing between them.
    expect(reason.getAttribute("id")).toEqual(expect.any(String));
    expect(one('[role="menu"]').getAttribute("aria-describedby")).toBe(reason.getAttribute("id"));
    await act(async () => { one('[data-machine="local"][data-pane="w1E:p1"]').querySelector('[class="sidebar-row-action row-menu-toggle"]')!.click(); });
    expect(all('[role="menu"] [class="row-menu-alert"]')).toHaveLength(0);
    expect(one('[role="menu"]').getAttribute("aria-describedby")).toBeNull();
  });

  it("opens every folded group while the filter is in use, and leaves the stored fold alone (#3505)", async () => {
    stored.set("ovis:agent-groups", "true");
    stored.set("ovis:agent-state-folds", JSON.stringify(["idle"]));
    const keepsIdle: SidebarFilter = { query: "backup", active: true, matches: 1, machines: new Map([["local", {
      shown: true, matched: false, workspaces: new Set(), matchedWorkspaces: new Set(), revealedWorkspaces: new Set(), panes: new Set(["w1E:p1"]), matchedPanes: new Set(["w1E:p1"]),
    }]]) };
    await page.render(groupedList(keepsIdle));
    expect(expanded(heading("idle"))).toBe(true);
    expect(heading("idle").hasAttribute("disabled")).toBe(true);
    expect(foldedRows()).toEqual([]);
    await page.render(groupedList(inactive));
    expect(foldedRows()).toEqual(["w1E:p1", "w1F:p1"]);
    expect(JSON.parse(stored.get("ovis:agent-state-folds")!)).toEqual(["idle"]);
  });

  it("lets a watching device fold its groups: the fold is the device's own, and nothing is sent for it (#3505)", async () => {
    stored.set("ovis:agent-groups", "true");
    stored.set("ovis:agent-state-folds", "[]");
    await page.render(groupedList(inactive, roster(), true));
    await act(async () => { heading("working").click(); });
    expect(foldedRows()).toEqual([paneId]);
    expect(JSON.parse(stored.get("ovis:agent-state-folds")!)).toEqual(["working"]);
  });

  it("counts an agent's time in its state from the change this device saw, through a read finish and a reload (#3505)", async () => {
    const start = 1_800_000_000_000;
    // the roster as the server sends it: herdr's counter moves with each state of its own, and the server counts the finish
    const at = (status: AgentStatus, seq: number, finishes: number) => roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, finish_epoch: "server-1",
      panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status, finish_id: finishes } : pane),
      agents: machine.snapshot.agents.map((agent) => agent.pane_id === paneId ? { ...agent, agent_status: status, state_change_seq: seq } : agent),
    } }));
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    jest.useFakeTimers();
    jest.setSystemTime(new Date(start));
    try {
      await page.render(groupedList(inactive, at("working", 50, 0)));
      await page.render(groupedList(inactive, at("done", 51, 1)));
      expect(since()).toEqual(["<1m"]);
      jest.setSystemTime(new Date(start + 5 * 60_000));
      await act(async () => { jest.advanceTimersByTime(30_000); });
      expect(since()).toEqual(["5m"]);
      await page.render(groupedList(inactive, at("idle", 51, 1)));
      await page.render(groupedList(inactive, at("idle", 52, 1)));
      expect(since()).toEqual(["5m"]);
      await page.render(null);
      await page.render(groupedList(inactive, at("idle", 52, 1)));
      expect(since()).toEqual(["5m"]);
      await page.render(null);
      await page.render(groupedList(inactive, at("idle", 52, 2)));
      expect(since()).toEqual([]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
      setSystemTime();
    }
  });

  it("says the times as of now when the folded list is opened, not as of when it was folded (#3505)", async () => {
    const start = 1_800_000_000_000;
    const at = (status: AgentStatus) => roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status } : pane),
    } }));
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    const section = () => one(".agent-section-toggle.sidebar-section-label");
    stored.set("ovis:agent-groups", "true");
    stored.set("ovis:agent-state-folds", "[]");
    jest.useFakeTimers();
    jest.setSystemTime(new Date(start));
    try {
      await page.render(groupedList(inactive, at("working")));
      await page.render(groupedList(inactive, at("done")));
      expect(since()).toEqual(["<1m"]);
      await act(async () => { section().click(); });
      expect(expanded(section())).toBe(false);
      await act(async () => { jest.setSystemTime(new Date(start + 2 * 3_600_000)); });
      await act(async () => { section().click(); });
      expect(since()).toEqual(["2h"]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
      setSystemTime();
    }
  });

  it("shows a core-reported age on first load, but not for a different displayed state", async () => {
    const now = 1_800_000_000_000;
    const machines = roster();
    const pane = machines[0]?.snapshot?.panes.find((candidate) => candidate.pane_id === paneId);
    if (!pane) throw new Error("Missing demo agent");
    pane.agent_status = "working";
    const withTime = (state: AgentStatus): Machine[] => machines.map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot,
      panes: machine.snapshot.panes.map((row) => row.pane_id === paneId ? { ...row, core_status_time: { state, status_ms: now - 2 * 3_600_000 } } : row),
    } }));
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    jest.useFakeTimers();
    jest.setSystemTime(new Date(now));
    try {
      await page.render(groupedList(inactive, withTime("working")));
      expect(since()).toEqual(["2h"]);
      await act(async () => { jest.advanceTimersByTime(3_600_000); });
      expect(since()).toEqual(["3h"]);
      await page.render(groupedList(inactive, withTime("blocked")));
      expect(since()).toEqual([]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
      setSystemTime();
    }
  });

  it("looks at a roster in the commit that draws it, so no frame is painted with a time the look takes back (#3505)", async () => {
    const start = 1_800_000_000_000;
    const loaded = roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, finish_epoch: "server-1",
      panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: "working" as const, finish_id: 0 } : pane),
      agents: machine.snapshot.agents.map((agent) => agent.pane_id === paneId ? { ...agent, agent_status: "working" as const, state_change_seq: 50 } : agent),
    } }));
    const terminal = loaded.flatMap((machine) => machine.snapshot?.panes ?? []).find((pane) => pane.pane_id === paneId)!.terminal_id;
    stored.set("ovis:agent-state-since", JSON.stringify({ version: 1, pcs: { local: { lifetime: null, epoch: "server-1", rows: { [paneId]: { state: "working", at: start - 10 * 3_600_000, terminal, seq: 40, finish: 0 } } } } }));
    const kept = (): unknown => JSON.parse(stored.get("ovis:agent-state-since") ?? "{}").pcs?.local?.rows?.[paneId];
    const beforePaint: unknown[] = [];
    function LaidOut({ machines }: { machines: Machine[] }) {
      useLayoutEffect(() => { if (machines.length > 0) beforePaint.push(kept()); });
      return null;
    }
    const view = (machines: Machine[]) => <SettingsProvider>
      <Stamping machines={machines} />
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
      <LaidOut machines={machines} />
    </SettingsProvider>;
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    jest.useFakeTimers();
    jest.setSystemTime(new Date(start));
    try {
      // When the page loads, as the app does with no roster yet: nothing is looked at, so nothing the device keeps is
      // touched (a look at no PC would mark every stamp as its PC's having left the roster, for other tabs to read).
      const seeded = kept();
      await page.render(view([]));
      expect(kept()).toEqual(seeded);
      expect(writes.filter((key) => key === "ovis:agent-state-since")).toEqual([]);
      await page.render(view(loaded));
      expect(beforePaint).toEqual([undefined]);
      expect(since()).toEqual([]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
      setSystemTime();
    }
  });

  it("tells a list only the times of PCs the page has looked at: one first drawn with its roster reads none that is not judged (#3505)", async () => {
    const start = 1_800_000_000_000;
    const withLocal = (state: Machine["state"]) => roster().map((machine) => ({ ...machine, state: machine.id === "local" ? state : machine.state, snapshot: machine.snapshot && {
      ...machine.snapshot, finish_epoch: "server-1",
      panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: "working" as const, finish_id: 0 } : pane),
      agents: machine.snapshot.agents.map((agent) => agent.pane_id === paneId ? { ...agent, agent_status: "working" as const, state_change_seq: 50 } : agent),
    } }));
    const terminal = withLocal("connected").flatMap((machine) => machine.snapshot?.panes ?? []).find((pane) => pane.pane_id === paneId)!.terminal_id;
    const unproven = JSON.stringify({ version: 1, pcs: { local: { lifetime: null, epoch: "server-1", rows: { [paneId]: { state: "working", at: start - 10 * 3_600_000, terminal, seq: 40, finish: 0 } } } } });
    const firstRead: Array<number | null> = [];
    function FirstDrawn() {
      const stamps: StateStamps = useAgentStateStamps();
      const [read] = useState(() => stateSince(stamps, "local", paneId, terminal, "working"));
      useLayoutEffect(() => { firstRead.push(read); }, [read]);
      return null;
    }
    const view = (machines: Machine[], list: boolean) => <SettingsProvider><Stamping machines={machines} />{list && <FirstDrawn />}</SettingsProvider>;
    jest.useFakeTimers();
    jest.setSystemTime(new Date(start));
    try {
      stored.set("ovis:agent-state-since", unproven);
      await page.render(view([], false));
      await page.render(view(withLocal("connected"), true));
      expect(firstRead).toEqual([null]);
      await page.render(null);

      firstRead.length = 0;
      stored.set("ovis:agent-state-since", unproven);
      await page.render(view(withLocal("connecting"), false));
      expect(JSON.parse(stored.get("ovis:agent-state-since")!)).toEqual(JSON.parse(unproven));
      await page.render(view(withLocal("connected"), true));
      expect(firstRead).toEqual([null]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
      setSystemTime();
    }
  });

  it("gives no time to a change that reached a page that was not running, and counts again once a roster has come (#3505)", async () => {
    const start = 1_800_000_000_000;
    const at = (status: AgentStatus) => roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status } : pane),
    } }));
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    jest.useFakeTimers();
    jest.setSystemTime(new Date(start));
    try {
      await page.render(groupedList(inactive, at("working")));
      await act(async () => { stateWatch.read(stateWatch.asked()); });
      jest.setSystemTime(new Date(start + 60 * 60_000));
      await page.render(groupedList(inactive, at("blocked")));
      expect(since()).toEqual([]);
      await act(async () => { stateWatch.read(stateWatch.asked()); });
      expect(since()).toEqual([]);
      await page.render(groupedList(inactive, at("working")));
      expect(since()).toEqual(["<1m"]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
      setSystemTime();
    }
  });

  it("keeps a time through a silent stream's ten minutes, and drops it when that stream proves dead as the tab is shown again (#3505)", async () => {
    const start = 1_800_000_000_000;
    const at = (status: AgentStatus) => roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status } : pane),
    } }));
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    jest.useFakeTimers();
    jest.setSystemTime(new Date(start));
    try {
      await page.render(groupedList(inactive, at("working")));
      await act(async () => { stateWatch.subscription("opened"); stateWatch.pushed(); });
      await page.render(groupedList(inactive, at("blocked")));
      expect(since()).toEqual(["<1m"]);
      await act(async () => { jest.advanceTimersByTime(10 * 60_000); });
      await act(async () => { stateWatch.read(stateWatch.asked()); });
      expect(since()).toEqual(["10m"]);
      await act(async () => { jest.advanceTimersByTime(6_000); stateWatch.subscription("lost"); });
      expect(since()).toEqual([]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
      setSystemTime();
    }
  });

  it("keeps an agent's time when herdr moves its pane to another workspace, under a new ID (#3505)", async () => {
    const start = 1_800_000_000_000;
    const at = (status: AgentStatus, id = paneId) => roster().map((machine) => {
      if (machine.snapshot === null) return machine;
      const snapshot = { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status } : pane) };
      // herdr names the moved pane anew wherever it names it (the panes, the agents, the layouts) and leaves it its terminal
      return { ...machine, snapshot: JSON.parse(JSON.stringify(snapshot).replaceAll(JSON.stringify(paneId), JSON.stringify(id))) as typeof snapshot };
    });
    const since = (id: string) => [...rowOf(id).querySelectorAll(".agent-since")].map(label);
    jest.useFakeTimers();
    jest.setSystemTime(new Date(start));
    try {
      await page.render(groupedList(inactive, at("working")));
      await act(async () => { stateWatch.subscription("opened"); stateWatch.pushed(); });
      await page.render(groupedList(inactive, at("blocked")));
      await act(async () => { jest.advanceTimersByTime(120 * 60_000); });
      expect(since(paneId)).toEqual(["2h"]);
      await page.render(groupedList(inactive, at("blocked", "w9:p1")));
      expect(since("w9:p1")).toEqual(["2h"]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
      setSystemTime();
    }
  });

  it("reads no time from a stamping that has ended: the page's stamps leave with it, and the device keeps them", async () => {
    const finished = roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: "done" as const } : pane),
    } }));
    const since = () => [...rowOf(paneId).querySelectorAll(".agent-since")].map(label);
    await page.render(groupedList(inactive));
    await page.render(groupedList(inactive, finished));
    expect(since()).toEqual(["<1m"]);
    await page.render(null);
    await page.render(<SettingsProvider><AgentSidebar machines={finished} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} /></SettingsProvider>);
    expect(since()).toEqual([]);
    expect(JSON.parse(stored.get("ovis:agent-state-since")!).pcs.local.rows[paneId].state).toBe("idle");
  });

  it("draws the composer's context ring on agent rows only while Context left on agent rows is on", async () => {
    const contexts: Record<string, { used: number; window: number | null }> = {
      [paneId]: { used: 120_000, window: 200_000 },
      "w1E:p1": { used: 170_000, window: 200_000 },
      "w1F:p1": { used: 30_000, window: null },
    };
    const filled = roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => contexts[pane.pane_id] ? { ...pane, context: contexts[pane.pane_id] } : pane) },
    }));
    const rings = async () => {
      await page.render(null);
      await page.render(<SettingsProvider><SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={filled} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider></SettingsProvider>);
      return all('span[data-testid="context-left"]')
        .map((node) => [node.getAttribute("aria-label"), node.classList.contains("context-count"), node.classList.contains("is-low")]);
    };
    expect(await rings()).toEqual([]);
    stored.set("ovis:sidebar-context", "true");
    expect(await rings()).toEqual([
      ["Context 40% left · 120k of 200k tokens", true, false],
      ["Context 15% left · 170k of 200k tokens", true, true],
    ]);
  });

  it("draws the groups in one list, so a row whose state changes moves to its new group instead of being drawn anew", async () => {
    stored.set("ovis:agent-groups", "true");
    const blockedRoster = (blocked: boolean) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: blocked ? "blocked" as const : "working" as const } : pane) },
    }));
    const grouped = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(grouped(blockedRoster(false)));
    const list = () => one(".agent-list.agent-list-grouped");
    const groupOf = (pane: string): string | undefined => {
      let group: string | undefined;
      for (const child of [...list().children]) {
        if (child.className === "agent-group-label") group = child.getAttribute("data-group") ?? "";
        if (child.getAttribute("data-pane") === pane) return group;
      }
      return undefined;
    };
    expect(groupOf(paneId)).toBe("working");
    await page.render(grouped(blockedRoster(true)));
    expect(groupOf(paneId)).toBe("blocked");
    expect(all(".agent-list:not(.agent-list-grouped)")).toHaveLength(0);
  });

  it("holds a row under its state group's heading while the pointer is in the list, its own mark saying the new state, and moves it once the pointer leaves", async () => {
    stored.set("ovis:agent-groups", "true");
    const inState = (status: AgentStatus) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status } : pane) },
    }));
    const drawn = (): string[] => [...one(".agent-list.agent-list-grouped").children]
      .map((child) => child.className === "agent-group-label" ? `# ${child.getAttribute("data-group")}` : `${child.getAttribute("data-pane")}${child.getAttribute("data-state-own") === "" ? " (own)" : ""}`);
    await page.render(groupedList(inactive, inState("working")));
    expect(drawn()).toEqual(["# blocked", "w1D:p1", "# working", paneId, "# idle", "w1E:p1", "w1F:p1"]);

    await act(async () => { pointer(one("section"), "pointerover"); });
    await page.render(groupedList(inactive, inState("blocked")));
    expect(drawn()).toEqual(["# blocked", "w1D:p1", "# working", `${paneId} (own)`, "# idle", "w1E:p1", "w1F:p1"]);
    await act(async () => { pointer(one("section"), "pointerout"); });
    expect(drawn()).toEqual(["# blocked", paneId, "w1D:p1", "# idle", "w1E:p1", "w1F:p1"]);
  });

  it("shows a held row through its folded group while its new state's group is open, so a wait that began during the hold is seen", async () => {
    stored.set("ovis:agent-groups", "true");
    const inState = (status: AgentStatus) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === "w1E:p1" ? { ...pane, agent_status: status } : pane) },
    }));
    await page.render(groupedList(inactive, inState("idle")));
    expect(foldedRows()).toEqual(["w1E:p1", "w1F:p1"]);

    await act(async () => { pointer(one("section"), "pointerover"); });
    await page.render(groupedList(inactive, inState("blocked")));
    expect(foldedRows()).toEqual(["w1F:p1"]);
    expect(rowOf("w1E:p1").getAttribute("data-state-own")).toBe("");
    await page.render(groupedList(inactive, inState("idle")));
    expect(foldedRows()).toEqual(["w1E:p1", "w1F:p1"]);
  });

  it("keeps a held family's rows hidden under its folded group when the pointer only comes in", async () => {
    stored.set("ovis:agent-groups", "true");
    stored.set("ovis:agent-state-folds", JSON.stringify(["working"]));
    const family = roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === "w1F:p1" ? { ...pane, agent_status: "working" as const, parent_pane_id: "w1E:p1" } : pane) },
    }));
    await page.render(groupedList(inactive, family));
    expect(foldedRows()).toEqual([paneId, "w1E:p1", "w1F:p1"]);
    await act(async () => { pointer(one("section"), "pointerover"); });
    await page.render(groupedList(inactive, family));
    expect(foldedRows()).toEqual([paneId, "w1E:p1", "w1F:p1"]);
  });

  it("draws an agent back from Background during a hold just above its held helper, so the helper stays nested under it", async () => {
    stored.set("ovis:agent-groups", "true");
    stored.set("ovis:agents-background-collapsed", "0");
    const family = (parent: AgentStatus) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) =>
        pane.pane_id === paneId ? { ...pane, tokens: { role: "background" }, agent_status: parent }
        : pane.pane_id === "w1E:p1" ? { ...pane, agent_status: "blocked" as const, parent_pane_id: paneId } : pane) },
    }));
    const nested = () => all('li[data-pane]').map((node) => `${node.getAttribute("data-pane")}${node.getAttribute("data-depth") ? `>${node.getAttribute("data-depth")}` : ""}`);
    await page.render(groupedList(inactive, family("working")));
    await act(async () => { pointer(one("section"), "pointerover"); });
    await page.render(groupedList(inactive, family("blocked")));
    const drawn = nested();
    expect(drawn.indexOf(paneId)).toBe(drawn.indexOf("w1E:p1>1") - 1);
  });

  it("holds the rows of a named group in their order while the pointer is in the list, and orders them by state once it leaves", async () => {
    stored.set("ovis:agent-groups", "true");
    const panes = ["w1C:p1", "w1D:p1", "w1E:p1", "w1F:p1"];
    stored.set("ovis:settings", JSON.stringify({ agentNamedGroups: true, agentGroupNames: ["Tasks"], agentGroupOf: Object.fromEntries(panes.map((pane) => [`local:${pane}`, "Tasks"])) }));
    const withBlocked = (pane: string | null) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((each) => each.pane_id === pane ? { ...each, agent_status: "blocked" as const } : each) },
    }));
    const order = () => all("li[data-pane]").map((node) => node.getAttribute("data-pane"));
    await page.render(groupedList(inactive, withBlocked(null)));
    expect(order()).toEqual(["w1D:p1", "w1C:p1", "w1E:p1", "w1F:p1"]);

    await act(async () => { pointer(one("section"), "pointerover"); });
    await page.render(groupedList(inactive, withBlocked("w1F:p1")));
    expect(order()).toEqual(["w1D:p1", "w1C:p1", "w1E:p1", "w1F:p1"]);
    await act(async () => { pointer(one("section"), "pointerout"); });
    expect(order()).toEqual(["w1D:p1", "w1F:p1", "w1C:p1", "w1E:p1"]);
  });

  it("keeps a row's own mark where its heading says another state than its own: BG under Working, a state nobody knows under Idle (#3505)", async () => {
    stored.set("ovis:agent-groups", "true");
    const machines = roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) =>
        pane.pane_id === "w1D:p1" ? { ...pane, agent_status: "idle" as const, background_wait: true as const }
          : pane.pane_id === "w1E:p1" ? { ...pane, agent_status: "unknown" as const }
            : pane) },
    }));
    await page.render(groupedList(inactive, machines));
    const drawn: Record<string, { under: string | undefined; said: boolean; own: boolean }> = {};
    let under: string | undefined;
    for (const child of [...one(".agent-list.agent-list-grouped").children]) {
      if (child.className === "agent-group-label") under = child.getAttribute("data-group") ?? "";
      else {
        const pane = child.getAttribute("data-pane");
        if (pane !== null) drawn[pane] = { under, said: child.getAttribute("data-state-said") === "", own: child.getAttribute("data-state-own") === "" };
      }
    }
    expect(drawn).toEqual({
      [paneId]: { under: "working", said: true, own: false },
      "w1D:p1": { under: "working", said: false, own: true },
      "w1F:p1": { under: "idle", said: true, own: false },
      "w1E:p1": { under: "idle", said: false, own: true },
    });
  });

  it("hands a row's focus to its group's heading when its new state files it under a folded group, and takes no focus the reader has put elsewhere (#3505)", async () => {
    stored.set("ovis:agent-groups", "true");
    const inState = (status: AgentStatus) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === paneId ? { ...pane, agent_status: status } : pane) },
    }));
    const grouped = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(grouped(inState("working")));
    const hidden = (): boolean => rowOf(paneId).hidden;
    const idleHeading = () => one('li[class="agent-group-label"][data-group="idle"] button');
    const focusHeading = spyOn(idleHeading(), "focus");
    const composer = page.window.document.createElement("textarea");
    page.window.document.body.append(composer);
    const control = () => rowOf(paneId).querySelector<HTMLButtonElement>(".agent-select")!;
    const becomes = (status: AgentStatus) => page.render(grouped(inState(status)));
    const rowTakesFocus = () => act(async () => { control().focus(); });
    expect(idleHeading().getAttribute("aria-expanded")).toBe("false");

    await rowTakesFocus();
    // A browser can return focus to the body when the focused row moves.
    const document = page.window.document;
    const focusReturnsToBody = async (update: () => Promise<void>) => {
      Object.defineProperty(document, "activeElement", { configurable: true, value: document.body });
      try { await update(); }
      finally { Reflect.deleteProperty(document, "activeElement"); }
    };
    await focusReturnsToBody(() => becomes("idle"));
    expect(hidden()).toBe(true);
    expect(focusHeading).toHaveBeenCalledTimes(1);

    await act(async () => { composer.focus(); });
    await becomes("working");
    await rowTakesFocus();
    await act(async () => { composer.focus(); });
    await becomes("idle");
    expect(hidden()).toBe(true);
    expect(focusHeading).toHaveBeenCalledTimes(1);

    await becomes("working");
    await rowTakesFocus();
    await focusReturnsToBody(async () => {
      await becomes("blocked");
      expect(hidden()).toBe(false);
      await becomes("idle");
    });
    expect(hidden()).toBe(true);
    expect(focusHeading).toHaveBeenCalledTimes(1);
  });

  it("keeps a background row's element when it becomes blocked and moves up, so its focus and open menu stay", async () => {
    stored.set("ovis:agents-background-collapsed", "0");
    const tagged = (blocked: boolean) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) =>
        pane.pane_id === paneId ? { ...pane, tokens: { role: "background" }, agent_status: blocked ? "blocked" as const : "working" as const }
        : pane.pane_id === "w1E:p1" ? { ...pane, tokens: { role: "background" } } : pane) },
    }));
    const view = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(view(tagged(false)));
    const row = () => one(`li[data-pane="${paneId}"]`);
    const order = () => all("li[data-pane], li.agent-background-label").map((node) => node.getAttribute("data-pane") ?? "BG");
    expect(order().indexOf(paneId)).toBeGreaterThan(order().indexOf("BG"));
    const before = row();
    await page.render(view(tagged(true)));
    expect(order().indexOf(paneId)).toBeLessThan(order().indexOf("BG"));
    expect(row()).toBe(before);
  });

  it("orders the groups the same whichever Agents order is chosen: ties keep herdr's order, not Activity's", async () => {
    stored.set("ovis:agent-groups", "true");
    stored.set("ovis:agent-group-sort", JSON.stringify("name"));
    const sameNames = roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === "w1E:p1" || pane.pane_id === "w1F:p1" ? { ...pane, label: "Same" } : pane) },
    }));
    const seqs = new Map([["w1E:p1", 43], ["w1F:p1", 44]]);
    const activity = { seqs: () => seqs, status: (_machineId: string, pane: { agent_status?: AgentStatus }) => pane.agent_status };
    const order = async (agentOrder: string): Promise<string[]> => {
      stored.set("ovis:settings", JSON.stringify({ agentOrder }));
      await page.render(null);
      await page.render(<SettingsProvider><SidebarActivityProvider value={activity}>
        <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
          <AgentSidebar machines={sameNames} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
        </SidebarFilterProvider>
      </SidebarActivityProvider></SettingsProvider>);
      return all('[data-pane]').map((node) => node.dataset.pane ?? "");
    };
    expect(await order("activity")).toEqual(await order("workspace"));
  });

  it("sorts the list from its head: the Settings choices, Name A to Z or Z to A, and Activity either way, all kept as Settings keeps them", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "workspace", sidebarRows: "two" }));
    const seqs = new Map([["w1C:p1", 3], ["w1D:p1", 1], ["w1E:p1", 5], ["w1F:p1", 2]]);
    const activity = { seqs: () => seqs, status: (_machineId: string, pane: { agent_status?: AgentStatus }) => pane.agent_status };
    await page.render(<SettingsProvider><SidebarActivityProvider value={activity}>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={roster()} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SidebarActivityProvider></SettingsProvider>);
    const order = () => all("li[data-pane]").map((node) => node.dataset.pane ?? "");
    const sortButton = () => one(".agent-sort-toggle");
    const items = () => all(".row-menu button[data-item]");
    const choose = async (id: string) => {
      await act(async () => { sortButton().click(); });
      await act(async () => { one(`.row-menu button[data-item="${id}"]`).click(); });
    };
    expect(sortButton().getAttribute("aria-label")).toBe("Sort agents");
    expect(sortButton().getAttribute("aria-expanded")).toBe("false");
    await act(async () => { sortButton().click(); });
    expect(sortButton().getAttribute("aria-expanded")).toBe("true");
    expect(items().map((item) => item.getAttribute("data-item"))).toEqual(["order-waiting", "order-workspace", "order-activity", "order-name", "order-state"]);
    expect(items().filter((item) => item.getAttribute("aria-checked") === "true").map((item) => item.getAttribute("data-item"))).toEqual(["order-workspace"]);
    await act(async () => { sortButton().click(); });
    const workspaceOrder = order();

    // Name: the titles the rows draw, A to Z, then Z to A
    await choose("order-name");
    expect(order()).toEqual(["w1D:p1", "w1C:p1", "w1F:p1", "w1E:p1"]);
    expect(JSON.parse(stored.get("ovis:agent-sort") ?? "null")).toEqual({ by: "name", reverse: false });
    await act(async () => { sortButton().click(); });
    expect(items().map((item) => item.getAttribute("data-item")).slice(-2)).toEqual(["way-forward", "way-reverse"]);
    await act(async () => { one('.row-menu button[data-item="way-reverse"]').click(); });
    expect(order()).toEqual(["w1E:p1", "w1F:p1", "w1C:p1", "w1D:p1"]);

    // Activity: the agent that needs you (w1D) first either way, then the oldest change first, or the latest; the
    // shared Agents order is what changes, and the way chosen for Name is kept
    await choose("order-activity");
    expect(JSON.parse(stored.get("ovis:settings") ?? "{}").agentOrder).toBe("activity");
    expect(order()).toEqual(["w1D:p1", "w1F:p1", "w1C:p1", "w1E:p1"]);
    await choose("way-forward");
    expect(order()).toEqual(["w1D:p1", "w1E:p1", "w1C:p1", "w1F:p1"]);

    // By state is Settings' own: Within a state's choices follow it, and Workspaces puts herdr's order back
    await choose("order-state");
    expect(stored.get("ovis:agent-groups")).toBe("true");
    await act(async () => { sortButton().click(); });
    expect(items().map((item) => item.getAttribute("data-item")).slice(-3)).toEqual(["within-wait", "within-recent", "within-name"]);
    await act(async () => { one('.row-menu button[data-item="within-name"]').click(); });
    expect(JSON.parse(stored.get("ovis:agent-group-sort") ?? "null")).toBe("name");
    await choose("order-workspace");
    expect(stored.get("ovis:agent-groups")).toBe("false");
    expect(order()).toEqual(workspaceOrder);
  });

  it("applies a sort chosen from the list's head at once, though the pointer and the focus that chose it are in the list (#3439's hold)", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "workspace", sidebarRows: "two" }));
    await page.render(<SettingsProvider><SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
      <AgentSidebar machines={roster()} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
    </SidebarFilterProvider></SettingsProvider>);
    const order = () => all("li[data-pane]").map((node) => node.dataset.pane ?? "");
    const sortButton = () => one(".agent-sort-toggle");
    // a real click: the pointer is over the list and the menu hands the focus back to the sort button
    await act(async () => { pointer(one("section"), "pointerover"); sortButton().focus(); });
    const workspaceOrder = order();
    await act(async () => { sortButton().click(); });
    await act(async () => { one('.row-menu button[data-item="order-name"]').click(); });
    await act(async () => { sortButton().focus(); });
    expect(order()).toEqual(["w1D:p1", "w1C:p1", "w1F:p1", "w1E:p1"]);
    await act(async () => { sortButton().click(); });
    await act(async () => { one('.row-menu button[data-item="order-workspace"]').click(); });
    expect(order()).toEqual(workspaceOrder);
  });

  it("a resting row that starts to wait while the pointer or focus is in the list shows through the closed resting line in its place, and moves up once they leave (#3439)", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "waiting" }));
    const withStatuses = (overrides: Record<string, AgentStatus>) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : {
        ...machine.snapshot,
        panes: machine.snapshot.panes.map((pane) => overrides[pane.pane_id] ? { ...pane, agent_status: overrides[pane.pane_id] } : pane),
      },
    }));
    const renderList = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={paneId} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(renderList(roster()));
    const section = () => { const section = one("section"); section.tabIndex = -1; return section; };
    const drawnEntries = () => all("li[data-pane]:not([hidden]), li.agent-background-label.agent-resting-label:not([hidden])")
      .map((node) => node.getAttribute("data-pane") ?? "RESTING");
    const restingLabel = () => label(one(".agent-background-label.agent-resting-label span"));
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "RESTING"]);
    expect(restingLabel()).toBe("+2 ready");

    await act(async () => { pointer(section(), "pointerover"); });
    await page.render(renderList(withStatuses({ "w1E:p1": "blocked" })));
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "RESTING", "w1E:p1"]);
    expect(restingLabel()).toBe("+1 ready");
    await act(async () => { pointer(section(), "pointerout"); });
    expect(drawnEntries()).toEqual(["w1D:p1", "w1E:p1", "w1C:p1", "RESTING"]);

    await act(async () => { section().focus(); });
    await page.render(renderList(withStatuses({ "w1E:p1": "blocked", "w1F:p1": "blocked" })));
    // the last row under the line waits too: the line holds none and is not drawn
    expect(drawnEntries()).toEqual(["w1D:p1", "w1E:p1", "w1C:p1", "w1F:p1"]);
    await act(async () => { section().blur(); });
    expect(drawnEntries()).toEqual(["w1D:p1", "w1E:p1", "w1F:p1", "w1C:p1"]);
  });

  it("a resting row that starts to work while the pointer is in the list shows through the closed resting line, which no longer counts it as ready", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "waiting" }));
    const withStatuses = (overrides: Record<string, AgentStatus>) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : {
        ...machine.snapshot,
        panes: machine.snapshot.panes.map((pane) => overrides[pane.pane_id] ? { ...pane, agent_status: overrides[pane.pane_id] } : pane),
      },
    }));
    const renderList = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={paneId} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(renderList(roster()));
    const section = () => one("section");
    const drawnEntries = () => all("li[data-pane]:not([hidden]), li.agent-background-label.agent-resting-label:not([hidden])")
      .map((node) => node.getAttribute("data-pane") ?? "RESTING");
    const restingLabel = () => label(one(".agent-background-label.agent-resting-label span"));
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "RESTING"]);
    expect(restingLabel()).toBe("+2 ready");

    await act(async () => { pointer(section(), "pointerover"); });
    await page.render(renderList(withStatuses({ "w1E:p1": "working" })));
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "RESTING", "w1E:p1"]);
    expect(restingLabel()).toBe("+1 ready");
    await act(async () => { pointer(section(), "pointerout"); });
    expect(drawnEntries().indexOf("w1E:p1")).toBeLessThan(drawnEntries().indexOf("RESTING"));
  });

  it("hands the resting line's focus to the row that takes its place when its last row starts to wait, so leaving the list still ends the hold (#3439)", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "waiting" }));
    const withStatuses = (overrides: Record<string, AgentStatus>) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : {
        ...machine.snapshot,
        panes: machine.snapshot.panes.map((pane) => overrides[pane.pane_id] ? { ...pane, agent_status: overrides[pane.pane_id] } : pane),
      },
    }));
    const renderList = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={paneId} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(renderList(withStatuses({ "w1E:p1": "working" })));
    const drawnEntries = () => all("li[data-pane]:not([hidden]), li.agent-background-label.agent-resting-label:not([hidden])")
      .map((node) => node.getAttribute("data-pane") ?? "RESTING");
    const line = () => one(".agent-background-label.agent-resting-label button");
    const outside = page.window.document.createElement("button");
    page.window.document.body.append(outside);
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "w1E:p1", "RESTING"]);

    await act(async () => { line().focus(); });
    await page.render(renderList(withStatuses({ "w1E:p1": "working", "w1F:p1": "blocked" })));
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "w1E:p1", "w1F:p1"]);
    expect(page.window.document.activeElement?.closest("li[data-pane]")?.getAttribute("data-pane") ?? null).toBe("w1F:p1");

    await act(async () => { outside.focus(); });
    expect(drawnEntries()).toEqual(["w1D:p1", "w1F:p1", "w1C:p1", "w1E:p1"]);
  });

  it("an active row turning idle while the pointer or focus is in the list keeps its place above the resting line, which counts the rows under it, until both leave", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "waiting" }));
    const withStatuses = (overrides: Record<string, AgentStatus>) => roster().map((machine) => ({
      ...machine,
      snapshot: machine.snapshot === null ? null : {
        ...machine.snapshot,
        panes: machine.snapshot.panes.map((pane) => overrides[pane.pane_id] ? { ...pane, agent_status: overrides[pane.pane_id] } : pane),
      },
    }));
    const renderList = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={paneId} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(renderList(roster()));
    const section = () => { const section = one("section"); section.tabIndex = -1; return section; };
    const drawnEntries = () => all("li[data-pane]:not([hidden]), li.agent-background-label.agent-resting-label:not([hidden])")
      .map((node) => node.getAttribute("data-pane") ?? "RESTING");
    const restingLabel = () => label(one(".agent-background-label.agent-resting-label span"));
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "RESTING"]);
    expect(restingLabel()).toBe("+2 ready");

    await act(async () => { pointer(section(), "pointerover"); section().focus(); });
    await page.render(renderList(withStatuses({ [paneId]: "idle", "w1D:p1": "idle" })));
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "RESTING"]);
    expect(restingLabel()).toBe("+2 ready");

    await act(async () => { pointer(section(), "pointerout"); });
    expect(drawnEntries()).toEqual(["w1D:p1", "w1C:p1", "RESTING"]);

    await act(async () => { section().blur(); });
    expect(drawnEntries()).toEqual(["RESTING", "w1C:p1"]);
    expect(restingLabel()).toBe("+4 ready");
  });

  it("keeps a helper with the agent that started it across the resting line, whichever of the two is resting", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "waiting" }));
    // a helper that finished while the agent that asked it still works, then one still working under a resting agent
    const family = (parent: AgentStatus, helper: AgentStatus) => roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
      ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === "w1D:p1" ? { ...pane, agent_status: parent }
        : pane.pane_id === "w1E:p1" ? { ...pane, agent_status: helper, parent_pane_id: "w1D:p1" } : pane),
    } }));
    const renderList = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(renderList(family("working", "done")));
    const drawnEntries = () => all("li[data-pane]:not([hidden]), li.agent-background-label.agent-resting-label:not([hidden])")
      .map((node) => [node.getAttribute("data-pane") ?? "RESTING", Number(node.getAttribute("data-depth"))]);
    const restingLabel = () => label(one(".agent-background-label.agent-resting-label span"));
    expect(drawnEntries()).toEqual([["w1C:p1", 0], ["w1D:p1", 0], ["w1E:p1", 1], ["RESTING", 0]]);
    expect(restingLabel()).toBe("+1 ready");

    await page.render(renderList(family("idle", "working")));
    expect(drawnEntries()).toEqual([["w1C:p1", 0], ["w1D:p1", 0], ["w1E:p1", 1], ["RESTING", 0]]);
    expect(restingLabel()).toBe("+1 ready");
  });

  it("while the pointer is in the list, an agent kept above the resting line by its busy helper stays when the helper leaves, and a new helper stands with its agent", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "waiting" }));
    type Panes = NonNullable<Machine["snapshot"]>["panes"];
    const scene = (edit: (panes: Panes) => Panes) => roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && { ...machine.snapshot, panes: edit(machine.snapshot.panes) } }));
    const helped = (helper: boolean) => scene((panes: Panes) => panes.flatMap((pane) => pane.pane_id === "w1D:p1" ? [{ ...pane, agent_status: "idle" as const }]
      : pane.pane_id === "w1E:p1" ? helper ? [{ ...pane, agent_status: "working" as const, parent_pane_id: "w1D:p1" }] : [] : [pane]));
    const working = (newHelper: boolean) => scene((panes: Panes) => panes.flatMap((pane) => pane.pane_id !== "w1D:p1" ? [pane]
      : [{ ...pane, agent_status: "working" as const }, ...newHelper ? [{ ...pane, pane_id: "w1D:p9", terminal_id: "w1D:p9", agent_status: "done" as const, parent_pane_id: "w1D:p1" }] : []]));
    const renderList = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(renderList(helped(true)));
    const section = () => { const section = one("section"); section.tabIndex = -1; return section; };
    const drawnEntries = () => all("li[data-pane]:not([hidden]), li.agent-background-label.agent-resting-label:not([hidden])")
      .map((node) => [node.getAttribute("data-pane") ?? "RESTING", Number(node.getAttribute("data-depth"))]);
    const restingLabel = () => label(one(".agent-background-label.agent-resting-label span"));
    expect(drawnEntries()).toEqual([["w1C:p1", 0], ["w1D:p1", 0], ["w1E:p1", 1], ["RESTING", 0]]);

    await act(async () => { pointer(section(), "pointerover"); });
    await page.render(renderList(helped(false)));
    expect(drawnEntries()).toEqual([["w1C:p1", 0], ["w1D:p1", 0], ["RESTING", 0]]);
    await act(async () => { pointer(section(), "pointerout"); });
    expect(drawnEntries()).toEqual([["w1C:p1", 0], ["RESTING", 0]]);

    await page.render(renderList(working(false)));
    const before = restingLabel();
    expect(drawnEntries()).toEqual([["w1C:p1", 0], ["w1D:p1", 0], ["RESTING", 0]]);
    await act(async () => { pointer(section(), "pointerover"); });
    await page.render(renderList(working(true)));
    expect(drawnEntries()).toEqual([["w1C:p1", 0], ["w1D:p1", 0], ["w1D:p9", 1], ["RESTING", 0]]);
    expect(restingLabel()).toBe(before);
  });

  it("draws the tree lines of the order it shows while the pointer is in the list, a helper that came meanwhile included", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "workspace" }));
    type Panes = NonNullable<Machine["snapshot"]>["panes"];
    const helpers = (ids: string[]) => roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && { ...machine.snapshot, panes: machine.snapshot.panes.flatMap((pane): Panes => pane.pane_id !== "w1D:p1" ? [pane]
      : [pane, ...ids.map((id) => ({ ...pane, pane_id: id, terminal_id: id, agent_status: "working" as const, parent_pane_id: "w1D:p1" }))]) } }));
    const renderList = (machines: Machine[]) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
        <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(renderList(helpers(["w1D:p7", "w1D:p8"])));
    const family = () => all('li[data-pane^="w1D:"]')
      .map((node) => [node.getAttribute("data-pane"), node.getAttribute("data-more") === ""]);
    expect(family()).toEqual([["w1D:p1", false], ["w1D:p7", true], ["w1D:p8", false]]);
    await act(async () => { pointer(one("section"), "pointerover"); });
    await page.render(renderList(helpers(["w1D:p7", "w1D:p8", "w1D:p9"])));
    expect(family()).toEqual([["w1D:p1", false], ["w1D:p9", true], ["w1D:p7", true], ["w1D:p8", false]]);
  });

  it("keeps rows still for one second after a touch ends, then applies the new order without changing selection", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "waiting" }));
    jest.useFakeTimers();
    try {
      const renderList = (blocked: boolean) => <SettingsProvider>
        <SidebarFilterProvider value={{ filter: inactive, reportBranches: () => {} }}>
          <AgentSidebar machines={roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && {
            ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => pane.pane_id === "w1E:p1" && blocked ? { ...pane, agent_status: "blocked" } : pane),
          } }))} selectedMachineId="local" selectedPaneId={paneId} stateWord={(machine) => machine.state} onSelect={() => {}} />
        </SidebarFilterProvider>
      </SettingsProvider>;
      await page.render(renderList(false));
      const section = () => one("section");
      const order = () => all('li[data-pane]:not([hidden])').map((node) => node.dataset.pane ?? "");
      await act(async () => { pointer(section(), "pointerover"); });
      await act(async () => { section().dispatchEvent(new page.window.Event("touchend", { bubbles: true })); pointer(section(), "pointerout"); });
      await page.render(renderList(true)); jest.advanceTimersByTime(999);
      // the rows drawn keep their places: the one that now waits shows after them, through the resting line
      expect(order()).toEqual(["w1D:p1", paneId, "w1E:p1"]);
      await act(async () => { jest.advanceTimersByTime(1); });
      expect(order()).toEqual(["w1D:p1", "w1E:p1", paneId]);
      expect(all('li[class*="is-selected"]').map((node) => node.getAttribute("data-pane"))).toEqual([paneId]);
    } finally {
      await page.render(null);
      jest.useRealTimers();
    }
  });

  it("clearing the filter while the pointer is in the list shows the rows in their normal order", async () => {
    stored.set("ovis:settings", JSON.stringify({ agentOrder: "waiting" }));
    const keepsWorking: SidebarFilter = { query: "pay", active: true, matches: 1, machines: new Map([["local", {
      shown: true, matched: false, workspaces: new Set(), matchedWorkspaces: new Set(), revealedWorkspaces: new Set(), panes: new Set([paneId]), matchedPanes: new Set([paneId]),
    }]]) };
    const renderList = (filter: SidebarFilter) => <SettingsProvider>
      <SidebarFilterProvider value={{ filter, reportBranches: () => {} }}>
        <AgentSidebar machines={roster()} selectedMachineId="local" selectedPaneId={null} stateWord={(machine) => machine.state} onSelect={() => {}} />
      </SidebarFilterProvider>
    </SettingsProvider>;
    await page.render(renderList(keepsWorking));
    const drawnEntries = () => all("li[data-pane]:not([hidden]), li.agent-background-label.agent-resting-label:not([hidden])")
      .map((node) => node.getAttribute("data-pane") ?? "RESTING");
    expect(drawnEntries()).toEqual([paneId]);
    await act(async () => { pointer(one("section"), "pointerover"); });
    await page.render(renderList(inactive));
    expect(drawnEntries()).toEqual(["w1D:p1", paneId, "RESTING"]);
  });
});

describe("AgentSidebar picks agents to close together (#5545)", () => {
  let closed: string[];
  let refused: Set<string>;
  let selected: string[];

  beforeEach(() => {
    installPage();
    closed = [];
    refused = new Set();
    selected = [];
    // every row in sight, in herdr's order
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentOrder: "workspace", sidebarRows: "two" }));
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
      if (pathname !== "/api/pane/close" || init?.method !== "POST") return new Response(null, { status: 404 });
      const { pane_id } = JSON.parse(String(init.body)) as { pane_id: string };
      if (refused.has(pane_id)) return Response.json({ error: { code: "internal", message: "no" } }, { status: 500 });
      closed.push(pane_id);
      return Response.json({ ok: true });
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await act(async () => { setSidebarPins([]); });
    await closePage();
  });

  const view = (watching = false, machines = roster()) => <SettingsProvider>
    <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={null} watching={watching} stateWord={(machine) => machine.state} onSelect={(_machine, pane) => { selected.push(pane); }} />
  </SettingsProvider>;
  const click = (pane: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}) => act(async () => {
    rowOf(pane).querySelector(".agent-select")!.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, ...modifiers }));
  });
  const picked = () => all(".agent-item.is-picked").map((item) => item.getAttribute("data-pane"));
  const said = () => all('.visually-hidden[role="status"]').map(label).filter(Boolean);
  // the row's own menu, as a right-click opens it, and its Close of the pick
  const rightClick = (pane: string) => act(async () => {
    rowOf(pane).dispatchEvent(new page.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 12, clientY: 12 }));
  });
  const menuItems = () => all(".row-menu button[data-item]").map((item) => item.getAttribute("data-item"));
  const closeFromMenu = async (pane: string) => {
    await rightClick(pane);
    await act(async () => { one('.row-menu button[data-item="close-picked"]').click(); });
  };
  const escape = () => act(async () => { page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape" })); });

  it("Ctrl-click picks and unpicks a row without opening it, and a plain click opens the row and drops the pick", async () => {
    await page.render(view());
    await click("w1C:p1", { ctrlKey: true });
    await click("w1E:p1", { ctrlKey: true });
    expect(picked()).toEqual(["w1C:p1", "w1E:p1"]);
    expect(selected).toEqual([]);
    expect(said()).toContain("2 selected");
    await click("w1C:p1", { ctrlKey: true });
    expect(picked()).toEqual(["w1E:p1"]);
    await click("w1D:p1");
    expect(picked()).toEqual([]);
    expect(said()).not.toContain("1 selected");
    expect(selected).toEqual(["w1D:p1"]);
  });

  it("Shift-click picks every row drawn between the last picked one and the clicked one, passing over a pinned agent", async () => {
    setSidebarPins(["local:w1E:p1"]);
    await page.render(view());
    const drawn = all(".agent-item:not([hidden])").map((item) => item.getAttribute("data-pane"));
    expect(drawn).toEqual(["w1E:p1", "w1C:p1", "w1D:p1", "w1F:p1"]);
    await click("w1C:p1", { ctrlKey: true });
    await click("w1F:p1", { shiftKey: true });
    expect(picked()).toEqual(["w1C:p1", "w1D:p1", "w1F:p1"]);
    // a pinned agent joins when it is the row clicked
    await click("w1E:p1", { shiftKey: true });
    expect(picked()).toEqual(["w1E:p1", "w1C:p1", "w1D:p1", "w1F:p1"]);
  });

  it("asks once, then closes each picked pane through Close pane's call, and Escape drops the pick without asking", async () => {
    await page.render(view());
    await click("w1D:p1", { ctrlKey: true });
    await click("w1F:p1", { ctrlKey: true });
    await closeFromMenu("w1F:p1");
    expect(label(one(".confirm-dialog .modal-title"))).toBe("Close 2 agents?");
    expect(closed).toEqual([]);
    await act(async () => { one(".confirm-dialog .btn-danger").click(); });
    expect(closed).toEqual(["w1D:p1", "w1F:p1"]);
    expect(all(".confirm-dialog")).toHaveLength(0);
    expect(picked()).toEqual([]);

    await click("w1C:p1", { ctrlKey: true });
    await escape();
    expect(picked()).toEqual([]);
    expect(closed).toEqual(["w1D:p1", "w1F:p1"]);
  });

  it("keeps the agents that did not close picked and says so", async () => {
    refused.add("w1F:p1");
    await page.render(view());
    await click("w1D:p1", { ctrlKey: true });
    await click("w1F:p1", { ctrlKey: true });
    await closeFromMenu("w1D:p1");
    await act(async () => { one(".confirm-dialog .btn-danger").click(); });
    expect(closed).toEqual(["w1D:p1"]);
    expect(label(one(".confirm-error"))).toBe("Some agents were not closed. Try again.");
    expect(picked()).toEqual(["w1F:p1"]);
  });

  it("drops the pick on Escape, and the Close pane shortcut asks to close the pick only while there is one", async () => {
    const { closePickedAgents } = await import("../lib/agentPicks.ts");
    await page.render(view());
    expect(closePickedAgents()).toBe(false);
    await click("w1C:p1", { ctrlKey: true });
    await act(async () => { expect(closePickedAgents()).toBe(true); });
    expect(label(one(".confirm-dialog .modal-title"))).toBe("Close 1 agent?");
    await act(async () => { one(".confirm-dialog .btn:not(.btn-danger)").click(); });
    await act(async () => { page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape" })); });
    expect(picked()).toEqual([]);
    expect(closePickedAgents()).toBe(false);
  });

  it("picks from the keyboard as from the pointer: Ctrl+Enter toggles the focused row, Shift+Enter picks up to it", async () => {
    await page.render(view());
    const key = (pane: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean }) => act(async () => {
      rowOf(pane).querySelector(".agent-select")!.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...modifiers }));
    });
    await key("w1C:p1", { ctrlKey: true });
    expect(picked()).toEqual(["w1C:p1"]);
    await key("w1F:p1", { shiftKey: true });
    expect(picked()).toEqual(["w1C:p1", "w1D:p1", "w1E:p1", "w1F:p1"]);
    await key("w1D:p1", { ctrlKey: true });
    expect(picked()).toEqual(["w1C:p1", "w1E:p1", "w1F:p1"]);
    expect(selected).toEqual([]);
  });

  it("says in the one question what a single close asks about apart: agents at work or waiting, and workspaces that close", async () => {
    await page.render(view());
    const body = async (panes: string[]) => {
      for (const pane of panes) await click(pane, { ctrlKey: true });
      await closeFromMenu(panes[0]!);
      const asked = label(one(".confirm-dialog .confirm-body"));
      await act(async () => { one(".confirm-dialog .btn:not(.btn-danger)").click(); });
      await escape();
      return asked;
    };
    // w1C works and w1D waits; every fixture workspace has the one pane
    expect(await body(["w1C:p1", "w1D:p1", "w1E:p1"])).toBe("Their panes close and the terminals in them end. 2 of them are working or waiting for you. 3 workspaces close with them, as their last panes go.");
    expect(await body(["w1E:p1"])).toBe("Their panes close and the terminals in them end. 1 workspace closes with them, as its last pane goes.");
    const shared = roster().map((machine) => ({ ...machine, snapshot: machine.snapshot && { ...machine.snapshot,
      panes: machine.snapshot.panes.map((pane) => ({ ...pane, workspace_id: "w1C" })) } }));
    await page.render(view(false, shared));
    expect(await body(["w1F:p1"])).toBe("Their panes close and the terminals in them end.");
    expect(closed).toEqual([]);
  });

  it("picks nothing on a watching device or a PC this one only views: a modified click opens the row as before", async () => {
    await page.render(view(true));
    await click("w1C:p1", { ctrlKey: true });
    expect(picked()).toEqual([]);
    expect(selected).toEqual(["w1C:p1"]);
    await page.render(view(false, roster().map((machine) => ({ ...machine, view_only: true }))));
    await click("w1D:p1", { ctrlKey: true });
    expect(picked()).toEqual([]);
    await rightClick("w1D:p1");
    expect(menuItems()).not.toContain("close-picked");
  });

  it("puts Close of the whole pick first in a picked row's right-click menu, and leaves the menu of a row outside the pick as it was", async () => {
    await page.render(view());
    await rightClick("w1E:p1");
    const before = menuItems();
    expect(before).not.toContain("close-picked");
    await escape();
    await click("w1D:p1", { ctrlKey: true });
    await click("w1F:p1", { ctrlKey: true });
    await rightClick("w1E:p1");
    expect(menuItems()).toEqual(before);
    await escape();
    await rightClick("w1D:p1");
    expect(menuItems()[0]).toBe("close-picked");
    expect(label(one('.row-menu button[data-item="close-picked"]'))).toBe("Close 2 agents");
    expect(picked()).toEqual(["w1D:p1", "w1F:p1"]);
  });
});

describe("AgentSidebar drawnAgentList for Previous/Next agent", () => {
  beforeEach(() => {
    installPage();
    clearAgentStep();
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentOrder: "waiting", sidebarRows: "one" }));
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  });
  afterEach(async () => { clearAgentStep(); await closePage(); });

  const view = (machines = roster(), selectedPaneId: string | null = null) => <SettingsProvider>
    <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={selectedPaneId} stateWord={(machine) => machine.state} onSelect={() => {}} />
  </SettingsProvider>;

  it("publishes exact DOM row order, skips folded/offline rows, and returns null when the section is folded", async () => {
    // roster() has blocked w1D:p1, working w1C:p1, idle w1E:p1, w1F:p1; Waiting-first puts w1D:p1, w1C:p1 visible and folds w1E:p1, w1F:p1 under +2 ready
    const online = roster().filter((machine) => machine.id === "local");
    const withOffline = [
      ...online,
      { ...structuredClone(online[0]!), id: "away", name: "away", state: "error" as const },
    ];
    page.window.localStorage.setItem("ovis:agent-resting-open", "0");
    await page.render(view(withOffline));
    const drawn = drawnAgentList();
    expect(drawn).not.toBeNull();
    // roster() draws w1D:p1 (blocked) then w1C:p1 (working), with resting w1E:p1, w1F:p1 folded under +2 ready
    expect(drawn!.visible).toEqual([
      { machineId: "local", paneId: "w1D:p1" },
      { machineId: "local", paneId: "w1C:p1" },
    ]);
    expect(drawn!.all).toEqual([
      { machineId: "local", paneId: "w1D:p1" },
      { machineId: "local", paneId: "w1C:p1" },
      { machineId: "local", paneId: "w1E:p1" },
      { machineId: "local", paneId: "w1F:p1" },
    ]);

    await act(async () => {
      one(".agent-section-toggle").dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }));
    });
    expect(drawnAgentList()).toBeNull();
  });

  it("keeps stepping through unread finished agents under default one-line Waiting-first settings when viewing one turns it idle", async () => {
    const base = structuredClone(roster()[0]!);
    const makePane = (id: string, status: "working" | "done" | "idle") => ({
      ...structuredClone(base.snapshot!.panes[0]!),
      pane_id: id,
      agent_status: status,
    });
    // One working (w1), three unread finished agents (d1, d2, d3)
    const panes = [makePane("w1", "working"), makePane("d1", "done"), makePane("d2", "done"), makePane("d3", "done")];
    const withPanes = (list: typeof panes) => {
      const next = structuredClone(base);
      next.snapshot!.panes = list;
      next.snapshot!.agents = list.map((pane) => ({ pane_id: pane.pane_id, name: "claude", kind: "claude", status: pane.agent_status }));
      return [next];
    };

    await page.render(view(withPanes(panes), "w1"));
    const first = stepAgent(drawnAgentList(), () => [], { machineId: "local", paneId: "w1" }, 1);
    expect(first).toEqual({ machineId: "local", paneId: "d1" });
    syncAgentStep(first);

    // Selecting d1 marks its finish seen -> idle, dropping d1 to the bottom under +n ready
    const afterFirst = [makePane("w1", "working"), makePane("d1", "idle"), makePane("d2", "done"), makePane("d3", "done")];
    await page.render(view(withPanes(afterFirst), "d1"));
    const second = stepAgent(drawnAgentList(), () => [], { machineId: "local", paneId: "d1" }, 1);
    expect(second).toEqual({ machineId: "local", paneId: "d2" });
  });

  it("drops the tour when named groups are turned on, as for any other grouping change", async () => {
    const base = structuredClone(roster()[0]!);
    const makePane = (id: string, status: "working" | "done" | "idle") => ({
      ...structuredClone(base.snapshot!.panes[0]!),
      pane_id: id,
      agent_status: status,
    });
    const withPanes = (list: ReturnType<typeof makePane>[]) => {
      const next = structuredClone(base);
      next.snapshot!.panes = list;
      next.snapshot!.agents = list.map((pane) => ({ pane_id: pane.pane_id, name: "claude", kind: "claude", status: pane.agent_status }));
      return [next];
    };
    let update: ReturnType<typeof useSettings>["update"] | null = null;
    const Probe = () => { update = useSettings().update; return null; };
    const probed = (machines: ReturnType<typeof withPanes>, selectedPaneId: string) => <SettingsProvider>
      <Probe />
      <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId={selectedPaneId} stateWord={(machine) => machine.state} onSelect={() => {}} />
    </SettingsProvider>;

    const panes = [makePane("w1", "working"), makePane("d1", "done"), makePane("d2", "done"), makePane("d3", "done")];
    await page.render(probed(withPanes(panes), "w1"));
    const first = stepAgent(drawnAgentList(), () => [], { machineId: "local", paneId: "w1" }, 1);
    expect(first).toEqual({ machineId: "local", paneId: "d1" });
    syncAgentStep(first);

    await act(async () => { update!({ agentNamedGroups: true }); });
    // d1 turns idle and drops under +n ready: with the tour dropped, Next follows the list from d1's new place, round to w1
    const afterFirst = [makePane("w1", "working"), makePane("d1", "idle"), makePane("d2", "done"), makePane("d3", "done")];
    await page.render(probed(withPanes(afterFirst), "d1"));
    const second = stepAgent(drawnAgentList(), () => [], { machineId: "local", paneId: "d1" }, 1);
    expect(second).not.toEqual({ machineId: "local", paneId: "d2" });
  });
});
