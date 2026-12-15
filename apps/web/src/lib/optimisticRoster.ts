import { useMemo, useSyncExternalStore } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type {
  AgentInfo,
  HerdrPane,
  HerdrTab,
  HerdrWorkspace,
  HerdrWorkspaceWorktree,
  SessionSnapshot,
  WorkspaceInfo,
  WorktreeOpened,
} from "../../../../packages/protocol/protocol.ts";
import { worktreeLabel } from "./worktreeName.ts";

export interface OptimisticHandle {
  commit(): void;
  rollback(): void;
}

interface TombstoneEntry {
  readonly id: number;
  committed: boolean;
  readonly at: number;
}

interface ProvisionalWorkspaceEntry {
  readonly workspace: HerdrWorkspace;
  readonly at: number;
}

interface ProvisionalTabEntry {
  readonly tab: HerdrTab;
  readonly at: number;
}

interface ProvisionalPaneEntry {
  readonly pane: HerdrPane;
  readonly agent: AgentInfo | null;
  readonly at: number;
}

interface MachineOverlay {
  version: number;
  readonly workspaces: Map<string, TombstoneEntry>;
  readonly tabs: Map<string, TombstoneEntry>;
  readonly panes: Map<string, TombstoneEntry>;
  readonly provWorkspaces: Map<string, ProvisionalWorkspaceEntry>;
  readonly provTabs: Map<string, ProvisionalTabEntry>;
  readonly provPanes: Map<string, ProvisionalPaneEntry>;
  readonly nullObserved: Set<string>;
  readonly adoptedTerminals: Map<string, string>;
  readonly snapshotCache: WeakMap<SessionSnapshot, { version: number; result: SessionSnapshot }>;
}

const COMMITTED_TOMBSTONE_TTL_MS = 20_000;
const PROVISIONAL_TTL_MS = 30_000;
const PROVISIONAL_TAB_PREFIX = "ovis-provisional-tab:";

const currentDocument = (): object | undefined => (typeof document === "object" && document !== null ? document : undefined);

function pathBasename(path: string): string {
  const trimmed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return trimmed.split("/").pop() || path;
}

function provisionalTabId(paneId: string): string {
  return `${PROVISIONAL_TAB_PREFIX}${paneId}`;
}

export function isProvisionalTabId(tabId: string): boolean {
  return tabId.startsWith(PROVISIONAL_TAB_PREFIX);
}

function emptyOverlay(): MachineOverlay {
  return {
    version: 0,
    workspaces: new Map(),
    tabs: new Map(),
    panes: new Map(),
    provWorkspaces: new Map(),
    provTabs: new Map(),
    provPanes: new Map(),
    nullObserved: new Set(),
    adoptedTerminals: new Map(),
    snapshotCache: new WeakMap(),
  };
}

function hasActiveData(overlay: MachineOverlay): boolean {
  return overlay.workspaces.size > 0
    || overlay.tabs.size > 0
    || overlay.panes.size > 0
    || overlay.provWorkspaces.size > 0
    || overlay.provTabs.size > 0
    || overlay.provPanes.size > 0;
}

function pruneExpired(overlay: MachineOverlay, now: number): boolean {
  let changed = false;
  for (const map of [overlay.workspaces, overlay.tabs, overlay.panes]) {
    for (const [key, entry] of map) {
      if (entry.committed && now - entry.at > COMMITTED_TOMBSTONE_TTL_MS) {
        map.delete(key);
        changed = true;
      }
    }
  }
  for (const [key, entry] of overlay.provWorkspaces) {
    if (now - entry.at > PROVISIONAL_TTL_MS) {
      overlay.provWorkspaces.delete(key);
      changed = true;
    }
  }
  for (const [key, entry] of overlay.provTabs) {
    if (now - entry.at > PROVISIONAL_TTL_MS) {
      overlay.provTabs.delete(key);
      changed = true;
    }
  }
  for (const [key, entry] of overlay.provPanes) {
    if (now - entry.at > PROVISIONAL_TTL_MS) {
      overlay.provPanes.delete(key);
      overlay.nullObserved.delete(key);
      changed = true;
    }
  }
  return changed;
}

function projectSnapshot(snapshot: SessionSnapshot, overlay: MachineOverlay): SessionSnapshot {
  const deadWorkspaces = overlay.workspaces;
  const deadTabs = overlay.tabs;
  const deadPanes = overlay.panes;
  const hasTombstones = deadWorkspaces.size > 0 || deadTabs.size > 0 || deadPanes.size > 0;

  let panes = snapshot.panes;
  let tabs = snapshot.tabs;
  let workspaces = snapshot.workspaces;
  let agents = snapshot.agents;
  let layouts = snapshot.layouts;
  let focusedPaneId = snapshot.focused_pane_id;
  let focusedTabId = snapshot.focused_tab_id;
  let focusedWorkspaceId = snapshot.focused_workspace_id;

  if (hasTombstones) {
    const initialPaneTabs = new Set<string>();
    const initialPaneWorkspaces = new Set<string>();
    for (const pane of snapshot.panes) {
      initialPaneTabs.add(pane.tab_id);
      initialPaneWorkspaces.add(pane.workspace_id);
    }
    const initialTabWorkspaces = new Set<string>();
    for (const tab of snapshot.tabs) {
      initialTabWorkspaces.add(tab.workspace_id);
    }

    panes = snapshot.panes.filter((pane) =>
      !deadPanes.has(pane.pane_id)
      && !deadTabs.has(pane.tab_id)
      && !deadWorkspaces.has(pane.workspace_id),
    );

    const remainingPaneIds = new Set(panes.map((pane) => pane.pane_id));
    const panesPerTab = new Map<string, number>();
    const panesPerWorkspace = new Map<string, number>();
    for (const pane of panes) {
      panesPerTab.set(pane.tab_id, (panesPerTab.get(pane.tab_id) ?? 0) + 1);
      panesPerWorkspace.set(pane.workspace_id, (panesPerWorkspace.get(pane.workspace_id) ?? 0) + 1);
    }

    tabs = [];
    for (const tab of snapshot.tabs) {
      if (deadTabs.has(tab.tab_id) || deadWorkspaces.has(tab.workspace_id)) continue;
      const count = panesPerTab.get(tab.tab_id) ?? 0;
      if (count === 0 && initialPaneTabs.has(tab.tab_id)) continue;
      tabs.push(count !== tab.pane_count && initialPaneTabs.has(tab.tab_id) ? { ...tab, pane_count: count } : tab);
    }

    const remainingTabIds = new Set(tabs.map((tab) => tab.tab_id));
    const tabsPerWorkspace = new Map<string, HerdrTab[]>();
    for (const tab of tabs) {
      let list = tabsPerWorkspace.get(tab.workspace_id);
      if (!list) tabsPerWorkspace.set(tab.workspace_id, list = []);
      list.push(tab);
    }

    workspaces = [];
    for (const workspace of snapshot.workspaces) {
      if (deadWorkspaces.has(workspace.workspace_id)) continue;
      const wsTabs = tabsPerWorkspace.get(workspace.workspace_id) ?? [];
      const wsPaneCount = panesPerWorkspace.get(workspace.workspace_id) ?? 0;
      if (wsTabs.length === 0 && initialTabWorkspaces.has(workspace.workspace_id)) continue;
      if (wsPaneCount === 0 && initialPaneWorkspaces.has(workspace.workspace_id)) continue;
      const activeTabId = remainingTabIds.has(workspace.active_tab_id)
        ? workspace.active_tab_id
        : (wsTabs[0]?.tab_id ?? workspace.active_tab_id);
      const nextTabCount = initialTabWorkspaces.has(workspace.workspace_id) ? wsTabs.length : workspace.tab_count;
      const nextPaneCount = initialPaneWorkspaces.has(workspace.workspace_id) ? wsPaneCount : workspace.pane_count;
      if (activeTabId !== workspace.active_tab_id || nextTabCount !== workspace.tab_count || nextPaneCount !== workspace.pane_count) {
        workspaces.push({ ...workspace, active_tab_id: activeTabId, tab_count: nextTabCount, pane_count: nextPaneCount });
      } else {
        workspaces.push(workspace);
      }
    }

    const remainingWorkspaceIds = new Set(workspaces.map((ws) => ws.workspace_id));
    agents = snapshot.agents.filter((agent) =>
      remainingPaneIds.has(agent.pane_id)
      && !deadPanes.has(agent.pane_id)
      && !deadTabs.has(agent.tab_id)
      && !deadWorkspaces.has(agent.workspace_id),
    );

    layouts = [];
    for (const layout of snapshot.layouts) {
      if (!remainingTabIds.has(layout.tab_id)) continue;
      const layoutPanes = layout.panes.filter((entry) => remainingPaneIds.has(entry.pane_id));
      if (layoutPanes.length === layout.panes.length) {
        layouts.push(layout);
      } else if (layoutPanes.length > 0) {
        const nextFocused = remainingPaneIds.has(layout.focused_pane_id)
          ? layout.focused_pane_id
          : layoutPanes[0]!.pane_id;
        layouts.push({ ...layout, panes: layoutPanes, focused_pane_id: nextFocused, splits: layoutPanes.length < 2 ? [] : layout.splits });
      }
    }

    if (focusedPaneId && !remainingPaneIds.has(focusedPaneId)) focusedPaneId = panes[0]?.pane_id ?? null;
    if (focusedTabId && !remainingTabIds.has(focusedTabId)) focusedTabId = tabs[0]?.tab_id ?? null;
    if (focusedWorkspaceId && !remainingWorkspaceIds.has(focusedWorkspaceId)) focusedWorkspaceId = workspaces[0]?.workspace_id ?? null;
  }

  const hasProvisionals = overlay.provWorkspaces.size > 0 || overlay.provTabs.size > 0 || overlay.provPanes.size > 0;
  if (hasProvisionals) {
    const existingWorkspaceIds = new Set(workspaces.map((ws) => ws.workspace_id));
    const existingTabIds = new Set(tabs.map((tab) => tab.tab_id));
    const existingPaneIds = new Set(panes.map((pane) => pane.pane_id));
    const existingAgentPaneIds = new Set(agents.map((agent) => agent.pane_id));

    let nextWorkspaces = workspaces;
    let nextTabs = tabs;
    let nextPanes = panes;
    let nextAgents = agents;

    for (const [wsId, entry] of overlay.provWorkspaces) {
      if (existingWorkspaceIds.has(wsId) || deadWorkspaces.has(wsId)) continue;
      if (nextWorkspaces === workspaces) nextWorkspaces = [...workspaces];
      const maxNumber = nextWorkspaces.reduce((max, ws) => Math.max(max, ws.number), 0);
      nextWorkspaces.push({ ...entry.workspace, number: maxNumber + 1 });
      existingWorkspaceIds.add(wsId);
    }

    for (const [tabId, entry] of overlay.provTabs) {
      if (existingTabIds.has(tabId) || deadTabs.has(tabId) || deadWorkspaces.has(entry.tab.workspace_id)) continue;
      // If a real server pane already arrived for this provisional tab's pane, skip the synthetic tab.
      if (isProvisionalTabId(tabId)) {
        const paneId = tabId.slice(PROVISIONAL_TAB_PREFIX.length);
        if (existingPaneIds.has(paneId)) continue;
      }
      if (!existingWorkspaceIds.has(entry.tab.workspace_id)) continue;
      if (nextTabs === tabs) nextTabs = [...tabs];
      const wsTabs = nextTabs.filter((candidate) => candidate.workspace_id === entry.tab.workspace_id);
      const maxNumber = wsTabs.reduce((max, candidate) => Math.max(max, candidate.number), 0);
      nextTabs.push({ ...entry.tab, number: maxNumber + 1 });
      existingTabIds.add(tabId);
      // Increment workspace tab_count if workspace came from server snapshot.
      const wsIndex = nextWorkspaces.findIndex((ws) => ws.workspace_id === entry.tab.workspace_id);
      if (wsIndex >= 0 && !overlay.provWorkspaces.has(entry.tab.workspace_id)) {
        if (nextWorkspaces === workspaces) nextWorkspaces = [...workspaces];
        const ws = nextWorkspaces[wsIndex]!;
        nextWorkspaces[wsIndex] = { ...ws, tab_count: ws.tab_count + 1 };
      }
    }

    for (const [paneId, entry] of overlay.provPanes) {
      if (existingPaneIds.has(paneId) || deadPanes.has(paneId) || deadTabs.has(entry.pane.tab_id) || deadWorkspaces.has(entry.pane.workspace_id)) continue;
      if (nextPanes === panes) nextPanes = [...panes];
      nextPanes.push(entry.pane);
      existingPaneIds.add(paneId);
      if (entry.agent && !existingAgentPaneIds.has(paneId)) {
        if (nextAgents === agents) nextAgents = [...agents];
        nextAgents.push(entry.agent);
        existingAgentPaneIds.add(paneId);
      }
      const wsIndex = nextWorkspaces.findIndex((ws) => ws.workspace_id === entry.pane.workspace_id);
      if (wsIndex >= 0 && !overlay.provWorkspaces.has(entry.pane.workspace_id)) {
        if (nextWorkspaces === workspaces) nextWorkspaces = [...workspaces];
        const ws = nextWorkspaces[wsIndex]!;
        nextWorkspaces[wsIndex] = { ...ws, pane_count: ws.pane_count + 1 };
      }
    }

    workspaces = nextWorkspaces;
    tabs = nextTabs;
    panes = nextPanes;
    agents = nextAgents;
  }

  if (
    workspaces === snapshot.workspaces
    && tabs === snapshot.tabs
    && panes === snapshot.panes
    && agents === snapshot.agents
    && layouts === snapshot.layouts
    && focusedPaneId === snapshot.focused_pane_id
    && focusedTabId === snapshot.focused_tab_id
    && focusedWorkspaceId === snapshot.focused_workspace_id
  ) {
    return snapshot;
  }

  return {
    ...snapshot,
    workspaces,
    tabs,
    panes,
    agents,
    layouts,
    ...(focusedPaneId !== undefined ? { focused_pane_id: focusedPaneId } : {}),
    ...(focusedTabId !== undefined ? { focused_tab_id: focusedTabId } : {}),
    ...(focusedWorkspaceId !== undefined ? { focused_workspace_id: focusedWorkspaceId } : {}),
  };
}

export class OptimisticRosterStore {
  private readonly machines = new Map<string, MachineOverlay>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private nextId = 1;
  private docRef: object | undefined = currentDocument();

  /** Resets overlay state automatically when a test fixture swaps `globalThis.document`. */
  private syncScope(): void {
    const doc = currentDocument();
    if (doc !== this.docRef) {
      this.docRef = doc;
      if (this.machines.size > 0) {
        this.machines.clear();
        this.revision += 1;
      }
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  version = (): number => {
    this.syncScope();
    return this.revision;
  };

  machineVersion(machineId: string): number {
    this.syncScope();
    return this.machines.get(machineId)?.version ?? 0;
  }

  private overlay(machineId: string): MachineOverlay {
    this.syncScope();
    let existing = this.machines.get(machineId);
    if (!existing) {
      existing = emptyOverlay();
      this.machines.set(machineId, existing);
    }
    return existing;
  }

  private bump(machineId: string, overlay: MachineOverlay): void {
    overlay.version += 1;
    this.revision += 1;
    if (!hasActiveData(overlay) && overlay.adoptedTerminals.size === 0) {
      this.machines.delete(machineId);
    }
    for (const listener of [...this.listeners]) listener();
  }

  private addTombstones(
    machineId: string,
    kind: "workspaces" | "tabs" | "panes",
    ids: readonly string[],
  ): OptimisticHandle {
    if (ids.length === 0) return { commit() {}, rollback() {} };
    const overlay = this.overlay(machineId);
    const map = overlay[kind];
    const token = this.nextId++;
    const now = Date.now();
    const unique = [...new Set(ids)];
    for (const id of unique) {
      map.set(id, { id: token, committed: false, at: now });
      if (kind === "workspaces") overlay.provWorkspaces.delete(id);
      else if (kind === "tabs") overlay.provTabs.delete(id);
      else if (kind === "panes") overlay.provPanes.delete(id);
    }
    this.bump(machineId, overlay);
    let settled = false;
    return {
      commit: () => {
        if (settled) return;
        settled = true;
        const current = this.machines.get(machineId);
        if (!current) return;
        let touched = false;
        const stamp = Date.now();
        for (const id of unique) {
          const entry = current[kind].get(id);
          if (entry && entry.id === token) {
            current[kind].set(id, { id: token, committed: true, at: stamp });
            touched = true;
          }
        }
        if (touched) this.bump(machineId, current);
      },
      rollback: () => {
        if (settled) return;
        settled = true;
        const current = this.machines.get(machineId);
        if (!current) return;
        let removed = false;
        for (const id of unique) {
          const entry = current[kind].get(id);
          if (entry && entry.id === token) {
            current[kind].delete(id);
            removed = true;
          }
        }
        if (removed) this.bump(machineId, current);
      },
    };
  }

  tombstoneWorkspaces(machineId: string, workspaceIds: readonly string[]): OptimisticHandle {
    return this.addTombstones(machineId, "workspaces", workspaceIds);
  }

  tombstoneTab(machineId: string, tabId: string): OptimisticHandle {
    return this.addTombstones(machineId, "tabs", [tabId]);
  }

  tombstonePanes(machineId: string, paneIds: readonly string[]): OptimisticHandle {
    return this.addTombstones(machineId, "panes", paneIds);
  }

  injectProvisionalWorkspace(machineId: string, opts: {
    workspaceId: string;
    paneId: string;
    tabId?: string | undefined;
    label: string;
    cwd?: string | null | undefined;
    agent?: string | null | undefined;
    worktree?: HerdrWorkspaceWorktree | null | undefined;
  }): void {
    const overlay = this.overlay(machineId);
    const now = Date.now();
    const tabId = opts.tabId || provisionalTabId(opts.paneId);
    overlay.workspaces.delete(opts.workspaceId);
    overlay.tabs.delete(tabId);
    overlay.panes.delete(opts.paneId);
    overlay.nullObserved.delete(opts.paneId);
    overlay.adoptedTerminals.delete(opts.paneId);

    const workspace: HerdrWorkspace = {
      workspace_id: opts.workspaceId,
      label: opts.label || opts.workspaceId,
      active_tab_id: tabId,
      number: 1,
      tab_count: 1,
      pane_count: 1,
      focused: false,
      agent_status: "idle",
      worktree: opts.worktree ?? null,
    };
    const tab: HerdrTab = {
      tab_id: tabId,
      workspace_id: opts.workspaceId,
      label: "",
      number: 1,
      pane_count: 1,
      focused: false,
      agent_status: "idle",
    };
    const pane: HerdrPane = {
      pane_id: opts.paneId,
      workspace_id: opts.workspaceId,
      tab_id: tabId,
      terminal_id: "",
      revision: 0,
      focused: false,
      agent_status: "idle",
      cwd: opts.cwd ?? null,
      agent: opts.agent ?? null,
      title: opts.label || null,
    };
    const agent: AgentInfo | null = opts.agent ? {
      pane_id: opts.paneId,
      workspace_id: opts.workspaceId,
      tab_id: tabId,
      terminal_id: "",
      revision: 0,
      focused: false,
      agent_status: "idle",
      agent: opts.agent,
      cwd: opts.cwd ?? null,
    } : null;

    overlay.provWorkspaces.set(opts.workspaceId, { workspace, at: now });
    overlay.provTabs.set(tabId, { tab, at: now });
    overlay.provPanes.set(opts.paneId, { pane, agent, at: now });
    this.bump(machineId, overlay);
  }

  injectProvisionalTab(machineId: string, opts: {
    workspaceId: string;
    paneId: string;
    tabId?: string | undefined;
    label?: string | null | undefined;
    cwd?: string | null | undefined;
    agent?: string | null | undefined;
  }): void {
    const overlay = this.overlay(machineId);
    const now = Date.now();
    const tabId = opts.tabId || provisionalTabId(opts.paneId);
    overlay.tabs.delete(tabId);
    overlay.panes.delete(opts.paneId);
    overlay.nullObserved.delete(opts.paneId);
    overlay.adoptedTerminals.delete(opts.paneId);

    const tab: HerdrTab = {
      tab_id: tabId,
      workspace_id: opts.workspaceId,
      label: opts.label ?? "",
      number: 1,
      pane_count: 1,
      focused: false,
      agent_status: "idle",
    };
    const pane: HerdrPane = {
      pane_id: opts.paneId,
      workspace_id: opts.workspaceId,
      tab_id: tabId,
      terminal_id: "",
      revision: 0,
      focused: false,
      agent_status: "idle",
      cwd: opts.cwd ?? null,
      agent: opts.agent ?? null,
      title: opts.label ?? null,
    };
    const agent: AgentInfo | null = opts.agent ? {
      pane_id: opts.paneId,
      workspace_id: opts.workspaceId,
      tab_id: tabId,
      terminal_id: "",
      revision: 0,
      focused: false,
      agent_status: "idle",
      agent: opts.agent,
      cwd: opts.cwd ?? null,
    } : null;

    overlay.provTabs.set(tabId, { tab, at: now });
    overlay.provPanes.set(opts.paneId, { pane, agent, at: now });
    this.bump(machineId, overlay);
  }

  injectProvisionalPane(machineId: string, opts: {
    workspaceId: string;
    tabId: string;
    paneId: string;
    cwd?: string | null | undefined;
    agent?: string | null | undefined;
  }): void {
    const overlay = this.overlay(machineId);
    const now = Date.now();
    overlay.panes.delete(opts.paneId);
    overlay.nullObserved.delete(opts.paneId);
    overlay.adoptedTerminals.delete(opts.paneId);

    const pane: HerdrPane = {
      pane_id: opts.paneId,
      workspace_id: opts.workspaceId,
      tab_id: opts.tabId,
      terminal_id: "",
      revision: 0,
      focused: false,
      agent_status: "idle",
      cwd: opts.cwd ?? null,
      agent: opts.agent ?? null,
    };
    const agent: AgentInfo | null = opts.agent ? {
      pane_id: opts.paneId,
      workspace_id: opts.workspaceId,
      tab_id: opts.tabId,
      terminal_id: "",
      revision: 0,
      focused: false,
      agent_status: "idle",
      agent: opts.agent,
      cwd: opts.cwd ?? null,
    } : null;

    overlay.provPanes.set(opts.paneId, { pane, agent, at: now });
    this.bump(machineId, overlay);
  }

  injectProvisionalWorktree(
    machineId: string,
    sourceWorkspace: WorkspaceInfo,
    opened: WorktreeOpened,
    opts?: {
      label?: string | null | undefined;
      agent?: string | null | undefined;
      repoSource?: { repo_key: string; repo_name: string; repo_root: string } | null | undefined;
    },
  ): void {
    const repo = sourceWorkspace.worktree ?? opts?.repoSource ?? null;
    const worktree: HerdrWorkspaceWorktree | null = repo ? {
      repo_key: repo.repo_key,
      repo_name: repo.repo_name,
      repo_root: repo.repo_root,
      checkout_path: opened.path,
      is_linked_worktree: true,
    } : null;
    const label = opts?.label?.trim() || (opened.branch ? worktreeLabel(opened.branch) : pathBasename(opened.path));
    this.injectProvisionalWorkspace(machineId, {
      workspaceId: opened.workspace_id,
      paneId: opened.pane_id,
      tabId: (opened as { tab_id?: string }).tab_id,
      label,
      cwd: opened.path,
      agent: opts?.agent ?? null,
      worktree,
    });
  }

  isProvisionalPane(machineId: string, paneId: string): boolean {
    this.syncScope();
    return this.machines.get(machineId)?.provPanes.has(paneId) === true;
  }

  /**
   * Keeps a provisional pane's terminalId stable across the transition from provisional (`""`)
   * to the first real server snapshot's `terminal_id`, preventing `usePaneAttach` from doing a
   * spurious reset + detach + re-attach when the real snapshot lands. A subsequent replacement
   * (different `terminal_id`, e.g. after a herdr restart) passes through normally.
   */
  stableTerminalId(machineId: string, paneId: string | null | undefined, terminalId: string | null | undefined): string | null {
    this.syncScope();
    if (!paneId) return null;
    const overlay = this.machines.get(machineId);
    if (!terminalId) {
      if (overlay?.provPanes.has(paneId)) overlay.nullObserved.add(paneId);
      return null;
    }
    if (!overlay) return terminalId;
    const adopted = overlay.adoptedTerminals.get(paneId);
    if (adopted === undefined) return terminalId;
    if (adopted === terminalId) return null;
    overlay.adoptedTerminals.delete(paneId);
    return terminalId;
  }

  /** Reconciles committed tombstones and provisional entries against authoritative server snapshots. */
  reconcileMachines(rows: readonly Machine[]): void {
    const now = Date.now();
    for (const machine of rows) {
      const overlay = this.machines.get(machine.id);
      if (!overlay) continue;
      let changed = pruneExpired(overlay, now);
      const snapshot = machine.snapshot;
      if (snapshot) {
        const wsIds = new Set(snapshot.workspaces.map((ws) => ws.workspace_id));
        const tabIds = new Set(snapshot.tabs.map((tab) => tab.tab_id));
        const paneById = new Map(snapshot.panes.map((pane) => [pane.pane_id, pane]));

        for (const [id, entry] of overlay.workspaces) {
          if (entry.committed && !wsIds.has(id)) { overlay.workspaces.delete(id); changed = true; }
        }
        for (const [id, entry] of overlay.tabs) {
          if (entry.committed && !tabIds.has(id)) { overlay.tabs.delete(id); changed = true; }
        }
        for (const [id, entry] of overlay.panes) {
          if (entry.committed && !paneById.has(id)) { overlay.panes.delete(id); changed = true; }
        }

        for (const [wsId] of overlay.provWorkspaces) {
          if (wsIds.has(wsId)) { overlay.provWorkspaces.delete(wsId); changed = true; }
        }
        for (const [paneId] of overlay.provPanes) {
          const realPane = paneById.get(paneId);
          if (realPane) {
            if (realPane.terminal_id && overlay.nullObserved.has(paneId)) {
              overlay.adoptedTerminals.set(paneId, realPane.terminal_id);
            }
            overlay.nullObserved.delete(paneId);
            overlay.provPanes.delete(paneId);
            const syntheticTab = provisionalTabId(paneId);
            if (overlay.provTabs.delete(syntheticTab)) changed = true;
            changed = true;
          }
        }
        for (const [tabId] of overlay.provTabs) {
          if (tabIds.has(tabId)) { overlay.provTabs.delete(tabId); changed = true; }
        }
        for (const [paneId] of overlay.adoptedTerminals) {
          if (!paneById.has(paneId)) overlay.adoptedTerminals.delete(paneId);
        }
      }
      if (changed) this.bump(machine.id, overlay);
      else if (!hasActiveData(overlay) && overlay.adoptedTerminals.size === 0) this.machines.delete(machine.id);
    }
  }

  applyToSnapshot<T extends SessionSnapshot | null>(machineId: string, snapshot: T): T {
    this.syncScope();
    if (!snapshot) return snapshot;
    const overlay = this.machines.get(machineId);
    if (!overlay || !hasActiveData(overlay)) return snapshot;
    const cached = overlay.snapshotCache.get(snapshot);
    if (cached && cached.version === overlay.version) return cached.result as T;
    const result = projectSnapshot(snapshot, overlay);
    overlay.snapshotCache.set(snapshot, { version: overlay.version, result });
    if (result !== snapshot) {
      // Idempotent second application on the already-projected snapshot returns itself in O(1).
      overlay.snapshotCache.set(result, { version: overlay.version, result });
    }
    return result as T;
  }

  applyToMachines(machines: readonly Machine[]): Machine[] {
    this.syncScope();
    if (this.machines.size === 0) return machines as Machine[];
    let changed = false;
    const next = machines.map((machine) => {
      if (!machine.snapshot) return machine;
      const projected = this.applyToSnapshot(machine.id, machine.snapshot);
      if (projected === machine.snapshot) return machine;
      changed = true;
      return { ...machine, snapshot: projected };
    });
    return changed ? next : (machines as Machine[]);
  }

  clear(): void {
    if (this.machines.size === 0) return;
    this.machines.clear();
    this.revision += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

export const optimisticRoster = new OptimisticRosterStore();

export function clearOptimisticRoster(): void {
  optimisticRoster.clear();
}

export function useOptimisticSnapshot<T extends SessionSnapshot | null>(machineId: string, snapshot: T): T {
  const version = useSyncExternalStore(
    optimisticRoster.subscribe,
    () => optimisticRoster.machineVersion(machineId),
    () => optimisticRoster.machineVersion(machineId),
  );
  return useMemo(() => optimisticRoster.applyToSnapshot(machineId, snapshot), [machineId, snapshot, version]);
}

export function useOptimisticMachines(machines: Machine[]): Machine[] {
  const version = useSyncExternalStore(optimisticRoster.subscribe, optimisticRoster.version, optimisticRoster.version);
  return useMemo(() => optimisticRoster.applyToMachines(machines), [machines, version]);
}
