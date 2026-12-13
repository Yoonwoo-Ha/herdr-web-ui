import { workspaceRequests } from "./workspace-requests.ts";
import { machinePath } from "../protocol/machines.ts";
import type { WorkspaceMoved, CreateTabRequest, MoveTabRequest, MoveTabToWorkspaceRequest, TabMoved, TabMovedToWorkspace, OpenWorktreeRequest, SessionHistoryAgent, SessionHistoryResponse, SessionResumeRequest, SessionResumeResponse, TabCreated, WorktreeInventory, WorktreeOpened } from "../protocol/protocol.ts";
import { createTab as requestTab, historyUrl, resumeSession as requestResume, sessionHistory } from "./session-requests.ts";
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
    createWorkspace, createWorktree, listWorktrees, readWorktreeInventory, openWorktree, fetchSessionHistory,
    resumeSession, sessionHistoryOffered, createTab, renameTab, moveTab, moveTabToWorkspace, closeTab,
    renameWorkspace, moveWorkspace, closeWorkspace, removeWorktree,
  };
}
