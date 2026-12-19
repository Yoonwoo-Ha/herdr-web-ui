import type { DelegationState } from "./delegation.ts";
import type { SessionTarget } from "./live-session.ts";
import { firstMessageFault, hasNoControlCharacters, MODEL_NAME } from "./launch-rules.ts";

/** A native task names one request, even when its tab moves or the submitting client disconnects. */
export const TASK_AGENTS = ["codex", "claude", "agy", "pi"] as const;
export type TaskAgent = typeof TASK_AGENTS[number];

/** The destination opens an ordinary tab. Only the caller's own machine-scoped socket may send its prompt. */
export const WORKER_PATH = "/api/commands/worker";
export interface WorkerLaunch {
  readonly agent: TaskAgent;
  readonly workspaceId: string;
  readonly label?: string | undefined;
}
export interface WorkerOpened {
  readonly agent: TaskAgent;
  readonly workspaceId: string;
  readonly paneId: string;
  readonly terminalId: string;
  readonly binding: string | null;
  readonly reason?: string;
}

export type NativeTaskState = "opening" | "needs_terminal" | DelegationState;

/** Bytes explicitly supplied by the worker. The host never reads a path supplied by a model. */
export interface WorkerArtifact {
  readonly path: string;
  readonly base64: string;
}
export const ARTIFACT_PATH = "/api/commands/artifact";
export const ARTIFACT_LIMIT = 512 * 1024;

export interface TaskReport {
  readonly outcome: "completed" | "blocked" | "failed";
  readonly summary: string;
  /** Relative paths supplied by the worker. Never an instruction to open a file. */
  readonly artifacts: readonly string[];
  readonly uploads?: readonly { readonly path: string; readonly bytes: number; readonly sha256: string }[];
}

export interface NativeTask {
  readonly id: string;
  readonly from: string;
  readonly to?: string;
  readonly agent: string;
  /** Missing on a native task, including records from before background tasks. */
  readonly backend?: "fap";
  readonly workspaceId?: string;
  /** Display grouping only. A parent never conveys any of its permission grants. */
  readonly parentId?: string;
  readonly surface?: string;
  readonly permission?: BackgroundTaskStart["permission"];
  readonly hostId?: string;
  readonly threadId?: string;
  readonly state: NativeTaskState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly delegationId?: string;
  readonly turnId?: string;
  readonly reason?: string;
  readonly waiting?: boolean;
  /** An explicit native report or a bounded summary of the exact background turn. */
  readonly report?: TaskReport;
}

export interface TaskStart {
  readonly from: string;
  readonly key: string;
  readonly agent: TaskAgent;
  readonly prompt: string;
  readonly label?: string | undefined;
  readonly parentId?: string | undefined;
  readonly backend?: "native" | undefined;
}

export const BACKGROUND_PERMISSIONS = ["read-only", "accept-edits", "auto", "full-access"] as const;

/** On an interactive terminal the ceiling acknowledges native permissions. The person answers in Terminal. */
export function backgroundRequests(surface: string | undefined, permission: BackgroundTaskStart["permission"]): "wait" | "preset" {
  return permission === "full-access" && surface !== "terminal-interactive" ? "preset" : "wait";
}

/** POST /api/native-tasks/background. Never fall back to a different surface or a native launch. */
export interface BackgroundTaskStart extends Omit<TaskStart, "agent" | "backend"> {
  readonly backend: "fap";
  readonly agent: string;
  readonly surface: string;
  readonly permission: (typeof BACKGROUND_PERMISSIONS)[number];
  readonly model?: string | undefined;
  /** A plan may pin a particular caller. These values can only narrow the current local selection. */
  readonly expected?: { readonly hostId: string; readonly workspaceId: string; readonly terminalId: string; readonly cwd: string } | undefined;
}

export const validTaskParent = (value: unknown): boolean => value === undefined ||
  (typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));

const identifier = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const field = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit && value.trim() !== "" && hasNoControlCharacters(value);

export function validBackgroundTask(value: unknown): value is BackgroundTaskStart {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const { from, key, agent, prompt, backend, surface, permission, model, label, parentId, expected } = input;
  if (expected !== undefined) {
    if (!expected || typeof expected !== "object" || Array.isArray(expected)) return false;
    const { hostId, workspaceId, terminalId, cwd } = expected as Record<string, unknown>;
    if (Object.keys(expected).length !== 4 || !field(hostId, 256) || !field(workspaceId, 256) ||
      !field(terminalId, 256) || !field(cwd, 4096)) return false;
  }
  return Object.keys(input).every(name => ["from", "key", "agent", "prompt", "backend", "surface", "permission", "model", "label", "parentId", "expected"].includes(name))
    && backend === "fap" && field(from, 256) && field(key, 128) && identifier(agent) && identifier(surface)
    && BACKGROUND_PERMISSIONS.some(preset => preset === permission)
    && (model === undefined || (field(model, 256) && MODEL_NAME.test(model)))
    && (label === undefined || field(label, 80)) && validTaskParent(parentId)
    && typeof prompt === "string" && prompt.length <= 19_000 && firstMessageFault(prompt, agent) === null;
}

/** Keep an existing worker's conversation and permissions. Never open a replacement tab. */
export interface TaskAssign extends Omit<TaskStart, "label"> {
  /** Explicitly use the local FAP owner for this one assignment, accepting the running CLI's permissions. */
  readonly borrow?: "full-access" | undefined;
  readonly to: string;
  readonly target: SessionTarget;
}

/** POST /api/native-tasks/assign on the caller's PC. The SDK checks the machine and pane before sending the binding. */
export interface TaskAssignRequest extends Omit<TaskAssign, "target"> {
  readonly target: string;
}

export const TASK_WAIT_MS = 60_000;
export const TASK_PATH = "/api/native-tasks";
export const TASK_REPORT_MAX = 4096;
export const TASK_ARTIFACT_MAX = 16;

export function taskNeedsAttention(task: NativeTask): boolean {
  return !!task.report || !!task.waiting || !["opening", "sent", "accepted", "working"].includes(task.state);
}
