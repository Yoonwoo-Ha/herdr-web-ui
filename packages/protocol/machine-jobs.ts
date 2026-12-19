import { validMachineExec } from "./machine-exec.ts";

/** One background program in the selected PC's own herdr-core. */
export interface JobStart {
  readonly key: string;
  readonly argv: readonly string[];
  readonly cwd: string;
}

export type JobState = "starting" | "running" | "finished" | "unknown";

export interface JobStatus {
  readonly id: string;
  readonly state: JobState;
  readonly startedAt: number;
  readonly terminalId?: string;
  readonly finishedAt?: number;
  readonly code?: number | null;
  readonly signal?: number | null;
  readonly reason?: string;
}

export interface JobResult extends JobStatus {
  /** A terminal snapshot, including both output streams. Absent when the core lost the terminal. */
  readonly output?: string;
  readonly truncated?: boolean;
}

export const JOB_PATH = "/api/commands/jobs";
export const JOB_WAIT_MS = 60_000;
export const JOB_OPS = ["start", "list", "read", "wait", "cancel"] as const;
export type JobAction = typeof JOB_OPS[number];
export function validStart(input: unknown): input is JobStart {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const { key, ...command } = input as Record<string, unknown>;
  return typeof key === "string" && !!key.trim() && key.length <= 128
    && !Object.hasOwn(command, "timeoutSeconds") && validMachineExec(command);
}
