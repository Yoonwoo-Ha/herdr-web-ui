import { ApiError } from "@ovis/sdk/host";
import type { FailureKind } from "./userError.ts";

/** Slow reads in a row the chat waits through quietly before it alarms: about 50 s at the local 15 s deadline. */
export const SLOW_READS_BEFORE_ALARM = 3;
/** Pending answers in a row a run needs before the chat alarms, */
export const READ_PENDING_ANSWERS = 3;
/** and how old the run must be by then, however fast pushes bring the reads. */
export const READ_PENDING_QUIET_MS = 2_000;
/** The longest wait for the next read while a run waits: an early read comes no later than this after an answer. */
export const READ_PENDING_RETRY_MS = 1_000;

/** The server could not read the conversation consistently this time (503 conversation_read_pending): a retry may. */
export function readPendingAnswer(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 503 && cause.code === "conversation_read_pending";
}

/**
 * Whether the chat waits quietly through a failed read rather than alarm: a slow one for its first
 * SLOW_READS_BEFORE_ALARM in a row (`failures`, which pending answers leave alone), a pending one while its run waits.
 */
export function failedReadWaits(kind: FailureKind, failures: number, pendingWaits: boolean): boolean {
  return kind === "slow" ? failures < SLOW_READS_BEFORE_ALARM : kind === "busy" && pendingWaits;
}

/**
 * A run of pending answers in a row, apart from the chat's other failures. It waits until READ_PENDING_ANSWERS came and
 * it is READ_PENDING_QUIET_MS old; until then each answer asks for the next read soon: READ_PENDING_RETRY_MS at most,
 * and no later than the end of the quiet time, so a run whose pushes stopped is read again as it ends. Past that time
 * only a run still short of its answers asks again, so a run that persists falls back to the chat's usual cadence.
 * Ending it (any other answer, Try again, another session or pane) also refuses the answers of reads begun before.
 */
export class ReadPendingRun {
  private since: number | null = null;
  private answers = 0;
  private generation = 0;

  /** taken when a read begins, and handed back with its answer */
  get epoch(): number {
    return this.generation;
  }

  /** null for the answer of a read begun before the run was ended: a newer read is due, and it counts nothing */
  failed(now: number, epoch: number): { retryIn: number | null; waits: boolean } | null {
    if (epoch !== this.generation) return null;
    this.since ??= now;
    this.answers += 1;
    const age = now - this.since;
    if (this.answers >= READ_PENDING_ANSWERS && age >= READ_PENDING_QUIET_MS) return { retryIn: null, waits: false };
    return { retryIn: age < READ_PENDING_QUIET_MS ? Math.min(READ_PENDING_RETRY_MS, READ_PENDING_QUIET_MS - age) : READ_PENDING_RETRY_MS, waits: true };
  }

  end(): void {
    this.since = null;
    this.answers = 0;
    this.generation += 1;
  }
}
