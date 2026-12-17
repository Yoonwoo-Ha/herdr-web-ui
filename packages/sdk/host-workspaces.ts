import { workspaceRequests } from "./workspace-requests.ts";
import { machinePath } from "../protocol/machines.ts";
import type { CodexHistoryView } from "../protocol/session-history.ts";
import type { WorkspaceMoved, CreateTabRequest, MoveTabRequest, MoveTabToWorkspaceRequest, TabMoved, TabMovedToWorkspace, OpenWorktreeRequest, SessionHistoryAgent, SessionHistoryResponse, SessionResumeRequest, SessionResumeResponse, TabCreated, WorktreeInventory, WorktreeOpened } from "../protocol/protocol.ts";
import { actOnStoppedSessions, createTab as requestTab, historyUrl, resumeSession as requestResume, sessionHistory, stoppedSessions } from "./session-requests.ts";
import type { StoppedSessionsOutcome, StoppedSessionsRequest, StoppedSessionsResponse } from "../protocol/stopped-sessions.ts";
import { ApiError, routeMissing, type HostHttp } from "./host-http.ts";

export function createWorkspacesRequests(http: HostHttp) {
  const { getJson, postJson, sendJson } = http;

  const { createWorkspace, createWorktree, listWorktrees, removeWorktree } = workspaceRequests(http);

  function readWorktreeInventory(workspaceIds: readonly string[], machineId = "local"): Promise<WorktreeInventory> {
    return getJson<WorktreeInventory>(`${machinePath(machineId, "worktree/inventory")}?${workspaceIds.map((id) => `workspace_id=${encodeURIComponent(id)}`).join("&")}`);
  }

  async function openWorktree(request: OpenWorktreeRequest, machineId = "local"): Promise<WorktreeOpened> {
    return postJson(machinePath(machineId, "worktree/open"), request);
  }

  function fetchSessionHistory(workspaceId: string, agent: SessionHistoryAgent, machineId = "local", paneId: string | null = null): Promise<SessionHistoryResponse> {
    return sessionHistory(getJson, machineId, { workspaceId, agent, paneId: paneId ?? undefined });
  }

  async function fetchCodexHistoryView(paneId: string, threadId: string, machineId = "local", before?: string, signal?: AbortSignal): Promise<CodexHistoryView> {
    const id = threadId.toLowerCase();
    const query = new URLSearchParams({ agent: "codex", pane_id: paneId, view_thread: id });
    if (before !== undefined) query.set("before", before);
    const url = historyUrl(machineId);
    const result = await getJson<CodexHistoryView>(`${url}?${query}`, { method: "GET", cache: "no-store", ...(signal && { signal }) });
    if (result?.thread_id !== id || result.conversation?.source !== "codex-transcript" || !Array.isArray(result.conversation.turns)) {
      throw new ApiError(url, 409, "The requested Codex conversation could not be confirmed.", "history_changed");
    }
    return result;
  }

  function resumeSession(request: SessionResumeRequest, machineId = "local"): Promise<SessionResumeResponse> {
    return requestResume(postJson, machineId, request);
  }

  /**
   * Whether the PC's bridge has the session history route, asked without a query so no session is
   * listed: a bridge that has it refuses the query (400), one from before it answers not_found (404).
   * Any other refusal (403 for a device that only watches) still says the route is there; a PC that
   * could not be asked rejects, so the caller asks again when it comes back.
   */
  async function sessionHistoryOffered(machineId = "local"): Promise<boolean> {
    try { await getJson(historyUrl(machineId)); return true; }
    catch (error) {
      if (routeMissing(error)) return false;
      if (error instanceof ApiError && error.status < 500) return true;
      throw error;
    }
  }

  function fetchStoppedSessions(machineId = "local", signal?: AbortSignal): Promise<StoppedSessionsResponse> {
    return stoppedSessions(getJson, machineId, signal);
  }

  function restoreStoppedSessions(request: StoppedSessionsRequest, machineId = "local"): Promise<StoppedSessionsOutcome> {
    return actOnStoppedSessions(postJson, machineId, request);
  }

  function createTab(request: CreateTabRequest, machineId = "local"): Promise<TabCreated> {
    return requestTab(postJson, machineId, request);
  }

  async function renameTab(tabId: string, label: string, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "tab/rename"), "POST", { tab_id: tabId, label });
  }

  async function moveTab(tabId: string, insertIndex: number, machineId = "local"): Promise<TabMoved> {
    const request: MoveTabRequest = { tab_id: tabId, insert_index: insertIndex };
    return postJson(machinePath(machineId, "tab/move"), request);
  }

  /** A one-pane tab into a new tab of another workspace; its pane answers under its new ID. */
  async function moveTabToWorkspace(tabId: string, workspaceId: string, machineId = "local"): Promise<TabMovedToWorkspace> {
    const request: MoveTabToWorkspaceRequest = { tab_id: tabId, workspace_id: workspaceId };
    return postJson(machinePath(machineId, "tab/move-to-workspace"), request);
  }

  /** POST /api/tab/close: the tab and every pane in it; a workspace's last tab takes the workspace with it. */
  async function closeTab(tabId: string, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "tab/close"), "POST", { tab_id: tabId });
  }

  async function renameWorkspace(workspaceId: string, label: string, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "workspace/rename"), "POST", { workspace_id: workspaceId, label });
  }

  async function moveWorkspace(workspaceId: string, insertIndex: number, machineId = "local"): Promise<WorkspaceMoved> {
    const response = await sendJson(machinePath(machineId, "workspace/move"), "POST", { workspace_id: workspaceId, insert_index: insertIndex });
    return (await response.json().catch(() => ({ ok: true }))) as WorkspaceMoved;
  }

  /** closeGroup takes the repository's open worktree workspaces with it; herdr refuses to close over them otherwise. */
  async function closeWorkspace(workspaceId: string, machineId = "local", closeGroup = false): Promise<void> {
    await sendJson(machinePath(machineId, "workspace/close"), "POST", { workspace_id: workspaceId, ...(closeGroup ? { close_group: true } : {}) });
  }

  return {
    createWorkspace, createWorktree, listWorktrees, readWorktreeInventory, openWorktree, fetchSessionHistory, fetchCodexHistoryView,
    resumeSession, sessionHistoryOffered, fetchStoppedSessions, restoreStoppedSessions, createTab, renameTab, moveTab, moveTabToWorkspace, closeTab,
    renameWorkspace, moveWorkspace, closeWorkspace, removeWorktree,
  };
}
