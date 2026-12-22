import type { DelegationState } from "./delegation.ts";
import type { SessionTarget } from "./live-session.ts";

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
  readonly agent: TaskAgent;
  readonly workspaceId?: string;
  /** Display grouping only. A parent never conveys any of its permission grants. */
  readonly parentId?: string;
  readonly state: NativeTaskState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly delegationId?: string;
  readonly turnId?: string;
  readonly reason?: string;
  readonly waiting?: boolean;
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

export const validTaskParent = (value: unknown): boolean => value === undefined ||
  (typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));

/** Keep an existing worker's conversation and permissions. Never open a replacement tab. */
export interface TaskAssign extends Omit<TaskStart, "label"> {
  readonly to: string;
  readonly target: SessionTarget;
}

/** POST /api/native-tasks/assign on the selected PC. The SDK checks the machine and pane before sending the binding. */
export interface TaskAssignRequest extends Omit<TaskAssign, "target"> {
  readonly target: string;
}

export const TASK_WAIT_MS = 60_000;
export const TASK_PATH = "/api/native-tasks";
export const TASK_REPORT_MAX = 4096;
export const TASK_ARTIFACT_MAX = 16;

/**
 * Why a report is refused, in words its worker can act on. The SDK shows these as they are, and no other text of a host.
 * `conversation` and `closed` come as `task_target_changed`, the others as `task_access`.
 */
export const TASK_REPORT_REFUSALS = {
  conversation: "Ovis cannot prove that this pane shows the conversation that got this task. Do not report again: put the result in your reply, where whoever sent the task can read it.",
  closed: "Ovis takes no report of this task now: it was cancelled or never sent, or its prompt is still on its way. Try once more in a few seconds. If it is refused again, put the result in your reply.",
  pane: "`by` is not the pane that got this task. Pass your own pane ID. If you did, put the result in your reply, where whoever sent the task can read it.",
  unseen: "Ovis cannot see now which conversation this pane shows. Try once more in a few seconds. If it is refused again, put the result in your reply.",
} as const;

export function taskNeedsAttention(task: NativeTask): boolean {
  return !!task.report || !!task.waiting || !["opening", "sent", "accepted", "working"].includes(task.state);
}
