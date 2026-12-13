import { machinePath } from "../protocol/machines.ts";
import type { PaneSplit, SplitPaneRequest } from "../protocol/pane-layout.ts";
import type {
  CreateWorkspaceRequest, CreateWorktreeRequest, RemoveWorktreeRequest, WorkspaceCreated,
  WorktreeListing, WorktreeOpened, WorktreeRemoved,
} from "../protocol/workspace-lifecycle.ts";
import type { HostHttp } from "./host-http.ts";

/** Workspace mutations take wire values. The SDK's convenience API validates its options before getting here. */
export function workspaceRequests({ getJson, postJson }: Pick<HostHttp, "getJson" | "postJson">) {
  return {
    createWorkspace: (request: CreateWorkspaceRequest, machineId = "local", signal?: AbortSignal): Promise<WorkspaceCreated> => {
      return postJson(machinePath(machineId, "workspace/create"), request, signal);
    },
    createWorktree: (request: CreateWorktreeRequest, machineId = "local", signal?: AbortSignal): Promise<WorktreeOpened> => {
      return postJson(machinePath(machineId, "worktree/create"), request, signal);
    },
    listWorktrees: (workspaceId: string, machineId = "local", signal?: AbortSignal): Promise<WorktreeListing> => {
      const query = new URLSearchParams({ workspace_id: workspaceId });
      return getJson(machinePath(machineId, `worktree/list?${query}`), { method: "GET", ...(signal && { signal }) });
    },
    removeWorktree: (request: RemoveWorktreeRequest, machineId = "local", signal?: AbortSignal): Promise<WorktreeRemoved> => {
      return postJson(machinePath(machineId, "worktree/remove"), request, signal);
    },
    split: (request: SplitPaneRequest, machineId = "local", signal?: AbortSignal): Promise<PaneSplit> => {
      return postJson(machinePath(machineId, "pane/split"), request, signal);
    },
  };
}
