import { fields, first, text } from "../platform/protobuf.ts";
import { type AgentRecord, OpenRequests } from "./record.ts";

/** A step of Antigravity's conversation database (`steps`) that waits on the user, as apps/host/agents/agy/agy.ts reads it. */
export interface AgyPendingStep {
  readonly idx: number;
  readonly payload: Uint8Array;
}

/**
 * The command a waiting step asks to run: Antigravity CLI (1.5.15) writes a tool call's step (`step_type` 132) with
 * `status` 9 while it waits on the user, and only then a permission request in its payload, field 56: under its 21,
 * key/value entries (1), the one keyed `command` (1) holding the command (2). Its call id is the payload's 5.4.1.
 * Once answered the same step turns to 3 (run) or 7 (refused) and drops field 56.
 */
function command(payload: Uint8Array): { call: string | null; command: string | null } {
  try {
    const entries = fields(first(payload, 56, 21) ?? new Uint8Array()) ?? [];
    const keyed = entries.filter((entry) => entry.number === 1).find((entry) => text(first(entry.bytes, 1)) === "command");
    return { call: text(first(payload, 5, 4, 1)), command: text(first(keyed?.bytes, 2)) };
  } catch {
    return { call: null, command: null };
  }
}

/**
 * The one step that waits on the user to run a shell command (none, or more than one, waiting names none), and its
 * dialog, as Antigravity draws it:
 *
 *   Requesting permission for:
 *      touch am-short.flag
 *
 *   Run this command?
 *   > 1. Yes, run command
 */
export const agyRecord: AgentRecord<readonly AgyPendingStep[]> = {
  dialog: /^Requesting permission for:$/u,
  cut: /^⋯\s*\(\d+\s+lines?\s+hidden\)$/u,
  pending(steps) {
    const waiting = new OpenRequests();
    for (const step of steps) {
      const { call, command: shell } = command(step.payload);
      waiting.open(`${step.idx}:${call ?? ""}`, shell);
    }
    return waiting.only();
  },
};
