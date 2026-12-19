import type { DelegationState } from "./delegation.ts";

/** A native task names one request, even when its tab moves or the submitting client disconnects. */
export const TASK_AGENTS = ["codex", "claude", "agy", "pi"] as const;
export type TaskAgent = typeof TASK_AGENTS[number];
export type NativeTaskState = "opening" | "needs_terminal" | DelegationState;

export interface TaskReport {
  readonly outcome: "completed" | "blocked" | "failed";
  readonly summary: string;
  /** Relative paths supplied by the worker. Never an instruction to open a file. */
  readonly artifacts: readonly string[];
}

export interface NativeTask {
  readonly id: string;
  readonly from: string;
  readonly to?: string;
  readonly agent: TaskAgent;
  readonly state: NativeTaskState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly delegationId?: string;
  readonly turnId?: string;
  readonly reason?: string;
  readonly waiting?: boolean;
  /** A worker's explicit report, independent of the transport's turn receipt. */
  readonly report?: TaskReport;
}

export interface TaskStart {
  readonly from: string;
  readonly key: string;
  readonly agent: TaskAgent;
  readonly prompt: string;
  readonly label?: string | undefined;
}

export const TASK_WAIT_MS = 60_000;
export const TASK_PATH = "/api/native-tasks";
export const TASK_REPORT_MAX = 4096;
export const TASK_ARTIFACT_MAX = 16;

export function taskNeedsAttention(task: NativeTask): boolean {
  return !!task.report || !!task.waiting || !["opening", "sent", "accepted", "working"].includes(task.state);
}
