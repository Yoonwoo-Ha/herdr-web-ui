import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { RosterContext, RosterStore } from "../lib/rosterStore.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SidebarActivity } from "../lib/sidebarActivity.tsx";
import { SidebarRail } from "./SidebarRail.tsx";

const stylesCss = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const appTsx = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");

const makePane = (id: string, workspaceId: string, label: string, agent?: string, status: HerdrPane["agent_status"] = "idle"): HerdrPane =>
  ({ pane_id: id, workspace_id: workspaceId, tab_id: `${workspaceId}:t1`, terminal_id: `${id}:term`, revision: 1, focused: id === "p1", agent, agent_status: status, label }) as HerdrPane;

const snapshot: SessionSnapshot = {
  protocol: 22, version: "test", agents: [],
  workspaces: [
    { workspace_id: "w1", label: "checkout-api", active_tab_id: "w1:t1", number: 1, tab_count: 1, pane_count: 2, focused: true, agent_status: "working", worktree: null },
    { workspace_id: "w2", label: "cli-tools", active_tab_id: "w2:t1", number: 2, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: null },
  ],
  tabs: [
    { tab_id: "w1:t1", workspace_id: "w1", label: "", number: 1, pane_count: 2, focused: true, agent_status: "working" },
    { tab_id: "w2:t1", workspace_id: "w2", label: "", number: 1, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [
    makePane("p1", "w1", "Idempotent payments", "claude", "working"),
    makePane("p2", "w1", "export-guard", "codex", "blocked"),
    makePane("p3", "w2", "shell"),
  ],
  layouts: [],
};

const machines: Machine[] = [{ id: "local", name: "workstation", kind: "local", state: "connected", snapshot } as Machine];
const activity: SidebarActivity = {
  status: (_machineId: string, pane: HerdrPane) => pane.agent_status ?? "idle",
  unread: () => false,
  markRead: () => {},
  count: () => 0,
} as unknown as SidebarActivity;

describe("collapsible sidebar icon rail", () => {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;

  beforeEach(() => {
    page = openPage();
    for (const [key, value] of Object.entries({ localStorage: page.window.localStorage, HTMLElement: page.window.HTMLElement })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
  });

  afterEach(async () => {
    await page.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  });

  it("defines the 44px --sidebar-rail-w token and renders SidebarRail when collapsed on desktop", () => {
    expect(stylesCss).toContain("--sidebar-rail-w: 44px;");
    expect(appTsx).toContain("<SidebarRail");
  });

  it("lists agents and shell workspaces with status dots and triggers expand, select, new, palette and settings", async () => {
    const events: string[] = [];
    await page.render(createElement(SettingsProvider, null, createElement(SidebarRail, {
      machines,
      selectedMachineId: "local",
      selectedPaneId: "p1",
      activity,
      newDisabled: false,
      onExpand: () => events.push("expand"),
      onNew: () => events.push("new"),
      onSelect: (m, p) => events.push(`select:${m}:${p}`),
      onPalette: () => events.push("palette"),
      onSettings: () => events.push("settings"),
    })));

    const nav = page.container.querySelector("nav.sidebar-rail")!;
    expect(nav).not.toBeNull();
    const listButtons = [...nav.querySelectorAll<HTMLButtonElement>(".sidebar-rail-list .sidebar-rail-item")];
    expect(listButtons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Idempotent payments · checkout-api · workstation · Agent Working",
      "export-guard · checkout-api · workstation · Agent Needs you",
      "shell · cli-tools · workstation",
    ]);
    expect(listButtons[0]!.getAttribute("aria-current")).toBe("true");
    expect(listButtons[0]!.querySelector('.sidebar-rail-status[data-status="working"]')).not.toBeNull();
    expect(listButtons[1]!.querySelector('.sidebar-rail-status[data-status="blocked"]')).not.toBeNull();
    expect(listButtons[2]!.querySelector(".sidebar-rail-status")).toBeNull();

    await act(async () => {
      nav.querySelector<HTMLButtonElement>('button[aria-label="Show workspace list"]')!.click();
      nav.querySelector<HTMLButtonElement>('button[aria-label="New workspace"]')!.click();
      listButtons[1]!.click();
      listButtons[2]!.click();
      nav.querySelector<HTMLButtonElement>('button[aria-label="Command palette"]')!.click();
      nav.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
    });
    expect(events).toEqual(["expand", "new", "select:local:p2", "select:local:p3", "palette", "settings"]);
  });

  it("disables reconnecting PC entries, suppresses live badges on offline snapshots, and includes PC names in accessible names", async () => {
    const selected: string[] = [];
    const twinSnapshot: SessionSnapshot = {
      protocol: 22, version: "test", agents: [],
      workspaces: [{ workspace_id: "w1", label: "checkout-api", active_tab_id: "w1:t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "blocked", worktree: null }],
      tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "blocked" }],
      panes: [makePane("p1", "w1", "export-guard", "codex", "blocked")],
      layouts: [],
    };
    const twoMachines: Machine[] = [
      { id: "local", name: "workstation", kind: "local", enabled: true, state: "connected", error: null, snapshot: twinSnapshot } as Machine,
      { id: "studio", name: "studio", kind: "relay", enabled: true, state: "connected", error: null, snapshot: twinSnapshot } as Machine,
      { id: "laptop", name: "laptop", kind: "relay", enabled: true, state: "reconnecting", error: null, snapshot: twinSnapshot } as Machine,
    ];
    await page.render(createElement(SettingsProvider, null, createElement(SidebarRail, {
      machines: twoMachines,
      selectedMachineId: "local",
      selectedPaneId: "p1",
      activity,
      newDisabled: false,
      onExpand: () => {},
      onNew: () => {},
      onSelect: (machineId, paneId) => selected.push(`${machineId}:${paneId}`),
      onPalette: () => {},
      onSettings: () => {},
    })));

    const buttons = [...page.container.querySelectorAll<HTMLButtonElement>(".sidebar-rail-list .sidebar-rail-item")];
    expect(buttons).toHaveLength(3);
    const [liveBtn, secondLiveBtn, offlineBtn] = buttons;
    expect(liveBtn!.disabled).toBe(false);
    expect(secondLiveBtn!.disabled).toBe(false);
    expect(offlineBtn!.disabled).toBe(true);
    expect(new Set(buttons.map((b) => b.getAttribute("aria-label"))).size).toBe(3);
    expect(liveBtn!.getAttribute("aria-label")).toContain("workstation");
    expect(secondLiveBtn!.getAttribute("aria-label")).toContain("studio");
    expect(offlineBtn!.getAttribute("aria-label")).toContain("laptop");
    expect(offlineBtn!.getAttribute("aria-label")).toMatch(/Reconnecting/i);
    expect(offlineBtn!.getAttribute("title")).toContain("laptop");
    expect(offlineBtn!.querySelector("[data-status]")).toBeNull();

    await act(async () => {
      secondLiveBtn!.click();
      offlineBtn!.click();
    });
    expect(selected).toEqual(["studio:p1"]);
  });

  it("exposes status words in accessible names/titles and draws non-color marks for blocked, failed, and waiting states", async () => {
    const statusSnapshot: SessionSnapshot = {
      protocol: 22, version: "test", agents: [],
      workspaces: [{ workspace_id: "w1", label: "checkout-api", active_tab_id: "w1:t1", number: 1, tab_count: 1, pane_count: 3, focused: true, agent_status: "blocked", worktree: null }],
      tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "", number: 1, pane_count: 3, focused: true, agent_status: "blocked" }],
      panes: [
        makePane("p-blocked", "w1", "export-guard", "codex", "blocked"),
        makePane("p-failed", "w1", "build-fail", "claude", "failed"),
        makePane("p-waiting", "w1", "bg-task", "claude", "waiting"),
      ],
      layouts: [],
    };
    const oneMachine: Machine[] = [{ id: "local", name: "workstation", kind: "local", enabled: true, state: "connected", error: null, snapshot: statusSnapshot } as Machine];
    await page.render(createElement(SettingsProvider, null, createElement(SidebarRail, {
      machines: oneMachine,
      selectedMachineId: "local",
      selectedPaneId: "p-blocked",
      activity,
      newDisabled: false,
      onExpand: () => {},
      onNew: () => {},
      onSelect: () => {},
      onPalette: () => {},
      onSettings: () => {},
    })));

    const buttons = [...page.container.querySelectorAll<HTMLButtonElement>(".sidebar-rail-list .sidebar-rail-item")];
    expect(buttons).toHaveLength(3);
    const [blockedBtn, failedBtn, waitingBtn] = buttons;

    expect(blockedBtn!.getAttribute("aria-label")).toContain("Needs you");
    expect(blockedBtn!.getAttribute("title")).toContain("Needs you");
    expect(blockedBtn!.textContent).toContain("?");
    expect(blockedBtn!.querySelector('[data-status="blocked"]')).not.toBeNull();

    expect(failedBtn!.getAttribute("aria-label")).toContain("Failed");
    expect(failedBtn!.getAttribute("title")).toContain("Failed");
    expect(failedBtn!.querySelector('[data-status="failed"]')).not.toBeNull();

    expect(waitingBtn!.getAttribute("aria-label")).toMatch(/waiting/i);
    expect(waitingBtn!.getAttribute("title")).toMatch(/waiting/i);
    expect(waitingBtn!.querySelector('[data-status="waiting"]')).not.toBeNull();
  });

  it("includes shell panes in mixed workspaces so selecting a shell pane marks it current on the rail", async () => {
    const mixedSnapshot: SessionSnapshot = {
      protocol: 22, version: "test", agents: [],
      workspaces: [{ workspace_id: "w1", label: "checkout-api", active_tab_id: "w1:t1", number: 1, tab_count: 2, pane_count: 2, focused: true, agent_status: "working", worktree: null }],
      tabs: [
        { tab_id: "w1:t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: false, agent_status: "working" },
        { tab_id: "w1:t2", workspace_id: "w1", label: "release", number: 2, pane_count: 1, focused: true, agent_status: "idle" },
      ],
      panes: [
        makePane("p-agent", "w1", "payments", "claude", "working"),
        makePane("p-shell", "w1", "release"),
      ],
      layouts: [],
    };
    const oneMachine: Machine[] = [{ id: "local", name: "workstation", kind: "local", enabled: true, state: "connected", error: null, snapshot: mixedSnapshot } as Machine];
    await page.render(createElement(SettingsProvider, null, createElement(SidebarRail, {
      machines: oneMachine,
      selectedMachineId: "local",
      selectedPaneId: "p-shell",
      activity,
      newDisabled: false,
      onExpand: () => {},
      onNew: () => {},
      onSelect: () => {},
      onPalette: () => {},
      onSettings: () => {},
    })));

    const buttons = [...page.container.querySelectorAll<HTMLButtonElement>(".sidebar-rail-list .sidebar-rail-item")];
    expect(buttons).toHaveLength(2);
    const current = page.container.querySelectorAll<HTMLButtonElement>('.sidebar-rail-list .sidebar-rail-item[aria-current="true"]');
    expect(current).toHaveLength(1);
    expect(current[0]!.getAttribute("aria-label")).toContain("release");
  });

  it("subscribes to live RosterStore pane detail updates when a background agent becomes blocked or failed without a structural change", async () => {
    const store = new RosterStore();
    const withPane = (patch: Partial<HerdrPane>): Machine[] => [{
      id: "local",
      name: "workstation",
      kind: "local",
      enabled: true,
      state: "connected",
      error: null,
      snapshot: {
        protocol: 22,
        version: "test",
        agents: [],
        workspaces: [{ workspace_id: "w1", label: "checkout-api", active_tab_id: "w1:t1", number: 1, tab_count: 1, pane_count: 2, focused: true, agent_status: "working", worktree: null }],
        tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "", number: 1, pane_count: 2, focused: true, agent_status: "working" }],
        panes: [
          { ...makePane("p1", "w1", "Idempotent payments", "claude", "working"), ...patch },
          makePane("p2", "w1", "release"),
        ],
        layouts: [],
      },
    } as Machine];

    const structuralMachines = withPane({});
    store.setMachines(structuralMachines);
    const initialShape = store.structure();

    // Pass the structural machine list (as App.tsx does) without stubbing activity.
    await page.render(createElement(
      RosterContext.Provider,
      { value: store },
      createElement(SettingsProvider, null, createElement(SidebarRail, {
        machines: structuralMachines,
        selectedMachineId: "local",
        selectedPaneId: "p2",
        newDisabled: false,
        onExpand: () => {},
        onNew: () => {},
        onSelect: () => {},
        onPalette: () => {},
        onSettings: () => {},
      })),
    ));

    const firstButton = () => page.container.querySelector<HTMLButtonElement>(".sidebar-rail-list .sidebar-rail-item")!;
    expect(firstButton().getAttribute("aria-label")).toContain("Agent Working");
    expect(firstButton().querySelector('[data-status="working"]')).not.toBeNull();

    // Detail-only status update: working -> blocked (no structural roster change).
    await act(async () => {
      store.setMachines(withPane({ agent_status: "blocked" }));
    });
    expect(store.structure()).toBe(initialShape);
    expect(firstButton().getAttribute("aria-label")).toContain("Agent Needs you");
    expect(firstButton().getAttribute("title")).toContain("Agent Needs you");
    expect(firstButton().textContent).toContain("?");
    expect(firstButton().querySelector('[data-status="blocked"]')).not.toBeNull();

    // Detail-only failure update: blocked -> failed (turn_failed, still no structural change).
    await act(async () => {
      store.setMachines(withPane({ agent_status: "idle", turn_failed: true }));
    });
    expect(store.structure()).toBe(initialShape);
    expect(firstButton().getAttribute("aria-label")).toContain("Agent Failed");
    expect(firstButton().getAttribute("title")).toContain("Agent Failed");
    expect(firstButton().querySelector('[data-status="failed"]')).not.toBeNull();
  });
});
