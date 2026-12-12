import type { PaneSplit, SplitPaneDirection } from "../protocol/pane-layout.ts";
import type { HerdrWorkspace } from "../protocol/protocol.ts";
import type {
  TabCreated,
  WorkspaceCreated,
  WorktreeListing,
  WorktreeOpened,
  WorktreeRemoved,
} from "../protocol/workspace-lifecycle.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type OvisTransport, machinePath, readSnapshot, requestJson, sendJson } from "./transport.ts";

export interface WorkspaceAgentLaunch {
  readonly kind: string;
  readonly name?: string | undefined;
  readonly args?: readonly string[] | undefined;
}

export interface CreateWorkspaceOptions {
  readonly cwd?: string | null | undefined;
  readonly label?: string | null | undefined;
  readonly agent?: WorkspaceAgentLaunch | null | undefined;
  readonly first_message?: string | null | undefined;
  readonly first_message_connection?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | null | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface CreateTabOptions extends CreateWorkspaceOptions {}

export interface CloseWorkspaceOptions {
  readonly closeGroup?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SplitPaneOptions {
  readonly focus?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface CreateWorktreeOptions {
  readonly workspaceId: string;
  readonly branch: string;
  readonly base?: string | null | undefined;
  readonly label?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly agent?: WorkspaceAgentLaunch | null | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface RemoveWorktreeOptions {
  readonly force?: boolean | undefined;
  readonly expectedCheckout?: string | undefined;
  readonly expectedGitId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface WorktreesApi {
  list(workspaceId: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<WorktreeListing>;
  create(options: CreateWorktreeOptions): Promise<WorktreeOpened>;
  remove(workspaceId: string, options?: RemoveWorktreeOptions): Promise<WorktreeRemoved>;
}

export interface WorkspaceListOptions {
  readonly passive?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface WorkspacesApi {
  list(options?: WorkspaceListOptions): Promise<HerdrWorkspace[]>;
  create(options?: CreateWorkspaceOptions): Promise<WorkspaceCreated>;
  rename(workspaceId: string, label: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true }>;
  close(workspaceId: string, options?: CloseWorkspaceOptions): Promise<{ readonly ok: true }>;
  createTab(workspaceId: string, options?: CreateTabOptions): Promise<TabCreated>;
  split(paneId: string, direction: SplitPaneDirection, options?: SplitPaneOptions): Promise<PaneSplit>;
  readonly worktrees: WorktreesApi;
}

const LIST_KEYS = ["passive", "signal"] as const;
const CREATE_KEYS = ["cwd", "label", "agent", "first_message", "first_message_connection", "env", "signal"] as const;
const CLOSE_KEYS = ["closeGroup", "signal"] as const;
const SPLIT_KEYS = ["focus", "signal"] as const;
const WORKTREE_CREATE_KEYS = ["workspaceId", "branch", "base", "label", "path", "agent", "signal"] as const;
const WORKTREE_REMOVE_KEYS = ["force", "expectedCheckout", "expectedGitId", "signal"] as const;

function requireNonEmpty(value: string, field: string, context: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} requires a non-empty ${field}.`,
    });
  }
  return value;
}

function buildCreateBody(options?: CreateWorkspaceOptions): Record<string, unknown> {
  if (options === undefined) return {};
  return {
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.label !== undefined ? { label: options.label } : {}),
    ...(options.agent !== undefined ? { agent: options.agent } : {}),
    ...(options.first_message !== undefined ? { first_message: options.first_message } : {}),
    ...(options.first_message_connection !== undefined ? { first_message_connection: options.first_message_connection } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  };
}

/** Creates the HTTP-backed `WorkspacesApi` for a local or machine-scoped client. */
export function createWorkspacesApi(transport: OvisTransport, machineId?: string): WorkspacesApi {
  const pathOf = (path: string) => machinePath(path, machineId);

  const worktrees: WorktreesApi = {
    list(workspaceId: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<WorktreeListing> {
      requireNonEmpty(workspaceId, "workspaceId", "workspaces.worktrees.list");
      const query = new URLSearchParams({ workspace_id: workspaceId });
      const init: RequestInit = { method: "GET", ...(options?.signal !== undefined ? { signal: options.signal } : {}) };
      return requestJson<WorktreeListing>(transport, `${pathOf("/api/worktree/list")}?${query.toString()}`, init);
    },
    create(options: CreateWorktreeOptions): Promise<WorktreeOpened> {
      assertKnownKeys(options as unknown as Record<string, unknown>, WORKTREE_CREATE_KEYS, "workspaces.worktrees.create");
      requireNonEmpty(options.workspaceId, "workspaceId", "workspaces.worktrees.create");
      requireNonEmpty(options.branch, "branch", "workspaces.worktrees.create");
      return sendJson<WorktreeOpened>(
        transport,
        "POST",
        pathOf("/api/worktree/create"),
        {
          workspace_id: options.workspaceId,
          branch: options.branch,
          ...(options.base !== undefined ? { base: options.base } : {}),
          ...(options.label !== undefined ? { label: options.label } : {}),
          ...(options.path !== undefined ? { path: options.path } : {}),
          ...(options.agent !== undefined ? { agent: options.agent } : {}),
        },
        options.signal,
      );
    },
    remove(workspaceId: string, options?: RemoveWorktreeOptions): Promise<WorktreeRemoved> {
      requireNonEmpty(workspaceId, "workspaceId", "workspaces.worktrees.remove");
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, WORKTREE_REMOVE_KEYS, "workspaces.worktrees.remove");
      }
      return sendJson<WorktreeRemoved>(
        transport,
        "POST",
        pathOf("/api/worktree/remove"),
        {
          workspace_id: workspaceId,
          ...(options?.force !== undefined ? { force: options.force } : {}),
          ...(options?.expectedCheckout !== undefined ? { expected_checkout: options.expectedCheckout } : {}),
          ...(options?.expectedGitId !== undefined ? { expected_git_id: options.expectedGitId } : {}),
        },
        options?.signal,
      );
    },
  };

  return {
    async list(options?: WorkspaceListOptions): Promise<HerdrWorkspace[]> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, LIST_KEYS, "workspaces.list");
      }
      return (await readSnapshot(transport, machineId, options)).workspaces;
    },
    create(options?: CreateWorkspaceOptions): Promise<WorkspaceCreated> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, CREATE_KEYS, "workspaces.create");
      }
      return sendJson<WorkspaceCreated>(
        transport,
        "POST",
        pathOf("/api/workspace/create"),
        buildCreateBody(options),
        options?.signal,
      );
    },
    rename(
      workspaceId: string,
      label: string,
      options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<{ readonly ok: true }> {
      requireNonEmpty(workspaceId, "workspaceId", "workspaces.rename");
      requireNonEmpty(label, "label", "workspaces.rename");
      return sendJson<{ readonly ok: true }>(
        transport,
        "POST",
        pathOf("/api/workspace/rename"),
        { workspace_id: workspaceId, label },
        options?.signal,
      );
    },
    close(workspaceId: string, options?: CloseWorkspaceOptions): Promise<{ readonly ok: true }> {
      requireNonEmpty(workspaceId, "workspaceId", "workspaces.close");
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, CLOSE_KEYS, "workspaces.close");
      }
      return sendJson<{ readonly ok: true }>(
        transport,
        "POST",
        pathOf("/api/workspace/close"),
        {
          workspace_id: workspaceId,
          ...(options?.closeGroup !== undefined ? { close_group: options.closeGroup } : {}),
        },
        options?.signal,
      );
    },
    createTab(workspaceId: string, options?: CreateTabOptions): Promise<TabCreated> {
      requireNonEmpty(workspaceId, "workspaceId", "workspaces.createTab");
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, CREATE_KEYS, "workspaces.createTab");
      }
      return sendJson<TabCreated>(
        transport,
        "POST",
        pathOf("/api/tab/create"),
        { workspace_id: workspaceId, ...buildCreateBody(options) },
        options?.signal,
      );
    },
    split(paneId: string, direction: SplitPaneDirection, options?: SplitPaneOptions): Promise<PaneSplit> {
      requireNonEmpty(paneId, "paneId", "workspaces.split");
      if (direction !== "right" && direction !== "down") {
        throw new OvisError({
          kind: "usage",
          code: "invalid_direction",
          message: `Invalid split direction "${String(direction)}": expected right or down.`,
        });
      }
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, SPLIT_KEYS, "workspaces.split");
      }
      return sendJson<PaneSplit>(
        transport,
        "POST",
        pathOf("/api/pane/split"),
        {
          pane_id: paneId,
          direction,
          ...(options?.focus !== undefined ? { focus: options.focus } : {}),
        },
        options?.signal,
      );
    },
    worktrees,
  };
}
