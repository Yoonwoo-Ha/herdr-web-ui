import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { PullRequestOverviewItem, PullRequestsOverviewResponse } from "../../../../packages/protocol/pull-request.ts";
import { useMachineApi } from "./machineContext.tsx";
import { useIntervalRead } from "./useIntervalRead.ts";

const REFRESH_MS = 60_000;

export interface WorkspacePrSelection {
  machineId: string;
  paneId: string;
  workspaceTitle: string;
  branch?: string | undefined;
  checkoutPath: string;
  prs: readonly PullRequestOverviewItem[];
  initialPr?: { repo: string; number: number } | undefined;
}

export interface SidebarPullRequestsContextValue {
  onOpenWorkspacePr: (selection: WorkspacePrSelection) => void;
}

export const SidebarPullRequestsContext = createContext<SidebarPullRequestsContextValue | null>(null);

export function useSidebarPullRequestsContext(): SidebarPullRequestsContextValue | null {
  return useContext(SidebarPullRequestsContext);
}

export function isPrNeedingAttention(item: PullRequestOverviewItem): boolean {
  if (item.state === "merged" || item.state === "closed") return false;
  return item.checks_state === "fail" || item.review_decision === "CHANGES_REQUESTED";
}

export function indexPrsByWorkspace(data: PullRequestsOverviewResponse | null): ReadonlyMap<string, PullRequestOverviewItem[]> {
  const map = new Map<string, PullRequestOverviewItem[]>();
  const add = (workspaceId: string, item: PullRequestOverviewItem): void => {
    const list = map.get(workspaceId);
    if (!list) {
      map.set(workspaceId, [item]);
      return;
    }
    const key = `${item.repo.toLowerCase()}#${item.number}`;
    if (!list.some((existing) => `${existing.repo.toLowerCase()}#${existing.number}` === key)) {
      list.push(item);
    }
  };
  for (const item of data?.items ?? []) {
    if (item.workspace_id) add(item.workspace_id, item);
    for (const linkedId of item.linked_workspace_ids ?? []) {
      if (linkedId) add(linkedId, item);
    }
  }
  return map;
}

/**
 * Loads PRs (open + per-worktree branch history) for one machine via its MachineContext API.
 * Keeps each response bound to its originating `machineId` and discards superseded in-flight polls.
 */
export function useMachinePullRequests(
  machineId: string,
  enabled: boolean,
  workspaceSignature: string,
): PullRequestsOverviewResponse | null {
  const { fetchPullRequestsOverview } = useMachineApi();
  const [entry, setEntry] = useState<{ machineId: string; data: PullRequestsOverviewResponse } | null>(null);
  useEffect(() => {
    if (!enabled) setEntry((current) => (current?.machineId === machineId ? null : current));
  }, [enabled, machineId]);
  // Sidebar badge fetch is best-effort; full details show in PullRequestPanel.
  useIntervalRead(enabled ? async (signal) => ({ machineId, data: await fetchPullRequestsOverview(false, signal) }) : null, REFRESH_MS, setEntry, `${machineId}\n${workspaceSignature}`);

  return useMemo(() => (entry && entry.machineId === machineId ? entry.data : null), [entry, machineId]);
}
