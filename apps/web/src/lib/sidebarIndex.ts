import type { HerdrTab, PaneInfo } from "../../../../packages/protocol/protocol.ts";
import type { SidebarAgent } from "./sidebarAgents.ts";

export const EMPTY_PANES: readonly PaneInfo[] = Object.freeze([]);
export const EMPTY_TABS: readonly HerdrTab[] = Object.freeze([]);
export const EMPTY_AGENTS: readonly SidebarAgent[] = Object.freeze([]);

/** Pre-indexes panes by workspace_id in O(P) once per roster update. */
export function indexPanesByWorkspace(panes: readonly PaneInfo[]): ReadonlyMap<string, PaneInfo[]> {
  const byWorkspace = new Map<string, PaneInfo[]>();
  for (const pane of panes) {
    let list = byWorkspace.get(pane.workspace_id);
    if (!list) byWorkspace.set(pane.workspace_id, list = []);
    list.push(pane);
  }
  return byWorkspace;
}

/** Pre-indexes tabs by workspace_id in O(T) once per snapshot update. */
export function indexTabsByWorkspace(tabs: readonly HerdrTab[]): ReadonlyMap<string, HerdrTab[]> {
  const byWorkspace = new Map<string, HerdrTab[]>();
  for (const tab of tabs) {
    let list = byWorkspace.get(tab.workspace_id);
    if (!list) byWorkspace.set(tab.workspace_id, list = []);
    list.push(tab);
  }
  return byWorkspace;
}

/** Pre-indexes pane counts per tab_id in O(P) once per snapshot update. */
export function indexPaneCountByTab(panes: readonly PaneInfo[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const pane of panes) {
    counts.set(pane.tab_id, (counts.get(pane.tab_id) ?? 0) + 1);
  }
  return counts;
}

/** Pre-indexes sidebar agents by workspace_id in O(A) once per snapshot update. */
export function indexAgentsByWorkspace(agents: readonly SidebarAgent[]): ReadonlyMap<string, SidebarAgent[]> {
  const byWorkspace = new Map<string, SidebarAgent[]>();
  for (const entry of agents) {
    let list = byWorkspace.get(entry.pane.workspace_id);
    if (!list) byWorkspace.set(entry.pane.workspace_id, list = []);
    list.push(entry);
  }
  return byWorkspace;
}
