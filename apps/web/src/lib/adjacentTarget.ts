import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { worktreeGroups } from "../../../../packages/protocol/worktree-groups.ts";
import { agentRoster } from "./agentRoster.ts";
import { rosterPanes } from "./dagPane.ts";
import type { ViewedScope } from "./lastViewedPane.ts";
import { machineOnline } from "./relay/pcSession.ts";
import { splitPinnedGroups, type WorkspaceGroup } from "./sidebarPins.ts";
import { pinnedFirst } from "./tabPins.ts";
import { splitBackgroundGroups } from "./workspaceOrder.ts";

type Roster = Pick<SessionSnapshot, "workspaces" | "tabs" | "panes" | "layouts">;
export type ViewedPane = (scope: ViewedScope, id: string) => string | undefined;

function firstPane(panes: readonly PaneInfo[], ...ids: (string | null | undefined)[]): PaneInfo | undefined {
  for (const id of ids) {
    const pane = id ? panes.find((candidate) => candidate.pane_id === id) : undefined;
    if (pane) return pane;
  }
  return panes.find((pane) => pane.focused) ?? panes[0];
}

function step<T>(items: readonly T[], index: number, direction: -1 | 1): T | undefined {
  if (index < 0) return direction > 0 ? items[0] : items[items.length - 1];
  return items[(index + direction + items.length) % items.length];
}

/** `lead`, then `pinned`: the tabs the row draws first (lib/tabPins.ts). Next tab and a tab's number go by the row as it is drawn. */
export function adjacentTabPane(roster: Roster, selectedPaneId: string | null, direction: -1 | 1, viewed: ViewedPane, pinned: ReadonlySet<string>, lead?: ReadonlySet<string>): string | null {
  const strip = tabStrip(roster, selectedPaneId, pinned, lead);
  if (!strip || strip.tabs.length < 2) return null;
  const next = step(strip.tabs, strip.tabs.findIndex((tab) => tab.tab_id === strip.selected.tab_id), direction);
  return next ? tabPane(roster, strip.panes, next.tab_id, viewed) : null;
}

export function numberedTabPane(roster: Roster, selectedPaneId: string | null, number: number, viewed: ViewedPane, pinned: ReadonlySet<string>, lead?: ReadonlySet<string>): string | null {
  const strip = tabStrip(roster, selectedPaneId, pinned, lead);
  const tab = strip?.tabs[number - 1];
  return strip && tab ? tabPane(roster, strip.panes, tab.tab_id, viewed) : null;
}

function tabStrip(roster: Roster, selectedPaneId: string | null, pinned: ReadonlySet<string>, lead?: ReadonlySet<string>) {
  const selected = roster.panes.find((pane) => pane.pane_id === selectedPaneId);
  if (!selected) return null;
  const panes = rosterPanes(roster.panes.filter((pane) => pane.workspace_id === selected.workspace_id), selectedPaneId);
  const tabs = pinnedFirst(roster.tabs.filter((tab) => tab.workspace_id === selected.workspace_id && panes.some((pane) => pane.tab_id === tab.tab_id)), pinned, lead);
  return { selected, panes, tabs };
}

function tabPane(roster: Roster, panes: readonly PaneInfo[], tabId: string, viewed: ViewedPane): string | null {
  const own = panes.filter((pane) => pane.tab_id === tabId);
  return firstPane(own, viewed("tab", tabId), roster.layouts?.find((layout) => layout.tab_id === tabId)?.focused_pane_id)?.pane_id ?? null;
}

export function workspaceRows(groups: readonly WorkspaceGroup<WorkspaceInfo>[], folded: (group: WorkspaceGroup<WorkspaceInfo>) => boolean, selectedWorkspaceId: string | null): string[] {
  return groups.flatMap((group) => {
    const hidden = folded(group);
    return [group.workspace, ...group.children.filter((child) => !hidden || child.workspace_id === selectedWorkspaceId)].map((row) => row.workspace_id);
  });
}

export function sidebarWorkspaceSteps(ordered: readonly WorkspaceInfo[], pinnedIds: readonly string[], folded: (repoKey: string) => boolean, selectedWorkspaceId: string | null, backgroundFolded: boolean | null = null, blocked: ReadonlySet<string> = new Set()): string[] {
  const tree = worktreeGroups(ordered);
  const { pinned, rest } = splitPinnedGroups(tree, pinnedIds, (workspace) => workspace.workspace_id);
  const worktreeIds = new Set(tree.flatMap((group) => group.children.map((child) => child.workspace_id)));
  const { people, background } = backgroundFolded === null ? { people: rest, background: [] } : splitBackgroundGroups(rest, worktreeIds);
  const shown = backgroundFolded ? background.filter((group) => [group.workspace, ...group.children].some((member) => member.workspace_id === selectedWorkspaceId || blocked.has(member.workspace_id))) : background;
  return workspaceRows([...pinned, ...people, ...shown], (group) => folded(group.workspace.worktree?.repo_key ?? ""), selectedWorkspaceId);
}

const drawnRows = new Map<string, readonly string[]>();

export function publishWorkspaceRows(machineId: string, rows: readonly string[]): () => void {
  drawnRows.set(machineId, rows);
  return () => { if (drawnRows.get(machineId) === rows) drawnRows.delete(machineId); };
}

export function drawnWorkspaceRows(machineId: string): readonly string[] | null {
  return drawnRows.get(machineId) ?? null;
}

export function adjacentWorkspacePane(roster: Roster, order: readonly string[], selectedPaneId: string | null, direction: -1 | 1, viewed: ViewedPane): string | null {
  const panes = rosterPanes(roster.panes, selectedPaneId);
  const live = order.filter((id) => roster.workspaces.some((workspace) => workspace.workspace_id === id) && panes.some((pane) => pane.workspace_id === id));
  const current = panes.find((pane) => pane.pane_id === selectedPaneId)?.workspace_id;
  const index = current === undefined ? -1 : live.indexOf(current);
  if (live.length === 0 || (index >= 0 && live.length < 2)) return null;
  const nextId = step(live, index, direction);
  const workspace = roster.workspaces.find((candidate) => candidate.workspace_id === nextId);
  if (!workspace) return null;
  const own = panes.filter((pane) => pane.workspace_id === workspace.workspace_id);
  return firstPane(own, viewed("workspace", workspace.workspace_id), roster.layouts?.find((layout) => layout.tab_id === workspace.active_tab_id)?.focused_pane_id)?.pane_id ?? null;
}

/** an agent's pane on its PC: an Agents list row */
export interface AgentTarget { machineId: string; paneId: string }

export interface DrawnAgentList {
  /** enabled rows in sight, in the order drawn */
  visible: readonly AgentTarget[];
  /** all enabled rows in the mounted list (folded groups included, unless the list itself is folded) */
  all: readonly AgentTarget[];
}

let drawnAgents: (() => DrawnAgentList | null) | null = null;
let stepped: { order: readonly AgentTarget[]; target: AgentTarget } | null = null;

function sameAgent(a: AgentTarget | null, b: AgentTarget | null): boolean {
  return a !== null && b !== null && a.machineId === b.machineId && a.paneId === b.paneId;
}

function agentKey(target: AgentTarget): string {
  return `${target.machineId}\0${target.paneId}`;
}

function mergeTourOrder(tour: readonly AgentTarget[], visible: readonly AgentTarget[]): AgentTarget[] {
  const merged = [...tour];
  const keys = new Set(merged.map(agentKey));
  let anchor = 0;
  for (const row of visible) {
    const key = agentKey(row);
    if (keys.has(key)) {
      const at = merged.findIndex((entry) => agentKey(entry) === key);
      if (at >= 0) anchor = at + 1;
    } else {
      merged.splice(anchor, 0, row);
      keys.add(key);
      anchor += 1;
    }
  }
  return merged;
}

/**
 * The Agents list hands over how to read its rows in the order drawn, read when the key is pressed. One list draws at a
 * time (MachineSidebar.tsx), and a list that unmounts takes its own away. Returning null means the list itself is
 * folded, so step falls back to `agentStepOrder`; returning `{ visible: [], all }` means the list is open with every
 * row folded or filtered out, so nothing steps.
 */
export function publishAgentRows(read: () => DrawnAgentList | null): () => void {
  drawnAgents = read;
  return () => { if (drawnAgents === read) drawnAgents = null; };
}

/** the Agents list's visible and mounted rows, or null when no Agents list is shown (unmounted or section-folded) */
export function drawnAgentList(): DrawnAgentList | null {
  return drawnAgents?.() ?? null;
}

/**
 * Keep or drop the active step tour when the selection changes outside a step (e.g. clicking a row, switching tabs,
 * or opening a workspace).
 */
export function syncAgentStep(current: AgentTarget | null): void {
  if (stepped !== null && !sameAgent(current, stepped.target)) stepped = null;
}

export function clearAgentStep(): void {
  stepped = null;
}

/**
 * Whether picking this agent lands on another pane: a tab zoomed onto another of its panes shows only that one, so the
 * pick lands there (useSelectedLayout). Previous/Next agent passes such a row over, or it would step back where it was.
 */
export function zoomedAway(machines: readonly Machine[], target: AgentTarget): boolean {
  const snapshot = machines.find((machine) => machine.id === target.machineId)?.snapshot;
  const pane = snapshot?.panes.find((entry) => entry.pane_id === target.paneId);
  const layout = pane === undefined ? undefined : snapshot?.layouts.find((entry) => entry.tab_id === pane.tab_id);
  return layout?.zoomed === true && layout.focused_pane_id !== target.paneId
    && snapshot?.panes.some((entry) => entry.pane_id === layout.focused_pane_id) === true;
}

/**
 * The agents Previous/Next agent steps through when no Agents list is shown (Workspaces alone, Agents list hidden in
 * Settings, or the list folded): pinned first, then herdr's order, on the PCs that answer.
 */
export function agentStepOrder(machines: readonly Machine[], pinned: readonly string[]): AgentTarget[] {
  const { pinned: first, rest } = agentRoster(machines, { byActivity: false, seqs: () => new Map(), pinned });
  return [...first, ...rest].filter((row) => machineOnline(row.machine)).map(({ machine, entry }) => ({ machineId: machine.id, paneId: entry.pane.pane_id }));
}

/**
 * The agent before or after the open one in `order`, round at the ends; from a pane that is no row (a shell), the first
 * or the last. null with no agent to go to.
 */
export function adjacentAgent(order: readonly AgentTarget[], current: AgentTarget | null, direction: -1 | 1): AgentTarget | null {
  const index = current === null ? -1 : order.findIndex((row) => row.machineId === current.machineId && row.paneId === current.paneId);
  if (order.length === 0 || (index >= 0 && order.length < 2)) return null;
  return step(order, index, direction) ?? null;
}

/**
 * Pick the next or previous agent while keeping a step tour's order stable: showing a finished agent marks it seen and
 * turns it idle, which can drop it to the bottom under Waiting-first or into Idle under By state; stepping from the
 * remembered tour order avoids skipping the remaining finished agents. Also handles stepping out of an open pane that
 * sits inside a folded group (`all` vs `visible`).
 */
export function stepAgent(list: DrawnAgentList | null, fallback: () => readonly AgentTarget[], current: AgentTarget | null, direction: -1 | 1): AgentTarget | null {
  if (list === null) {
    stepped = null;
    return adjacentAgent(fallback(), current, direction);
  }
  const { visible, all } = list;
  const visibleKeys = new Set(visible.map(agentKey));

  if (stepped !== null && sameAgent(current, stepped.target)) {
    const order = mergeTourOrder(stepped.order, visible);
    const index = order.findIndex((row) => sameAgent(row, current));
    if (index >= 0) {
      for (let offset = 1; offset < order.length; offset++) {
        const candidate = order[(index + direction * offset + order.length * 2) % order.length]!;
        if (visibleKeys.has(agentKey(candidate)) && !sameAgent(candidate, current)) {
          stepped = { order, target: candidate };
          return candidate;
        }
      }
      stepped = null;
      return null;
    }
    stepped = null;
  }

  const next = current !== null && !visibleKeys.has(agentKey(current))
    ? (() => {
      const index = all.findIndex((row) => sameAgent(row, current));
      if (index < 0) return adjacentAgent(visible, current, direction);
      for (let offset = 1; offset < all.length; offset++) {
        const candidate = all[(index + direction * offset + all.length * 2) % all.length]!;
        if (visibleKeys.has(agentKey(candidate))) return candidate;
      }
      return null;
    })()
    : adjacentAgent(visible, current, direction);
  stepped = next === null ? null : { order: visible, target: next };
  return next;
}
