import type { AgentStatus, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { knownStatus, paneStatus } from "./status.ts";

export { activityOrder, liveSeqs, newSeqMemory, stateSeqs, type SeqMemory } from "../../../../packages/protocol/attention.ts";

export type SeenRecord = Readonly<Record<string, number>>;

type FinishPane = Pick<HerdrPane, "pane_id" | "agent_status" | "finish_id" | "background_wait" | "copilot_processing" | "turn_failed">;
export function isSeenDone(pane: FinishPane, seen: SeenRecord): boolean {
  return knownStatus(pane.agent_status) === "done" && pane.finish_id !== undefined
    && pane.finish_id > 0 && (seen[pane.pane_id] ?? 0) >= pane.finish_id;
}

export function copilotBadge(pane: FinishPane): "working" | "idle" | undefined {
  if (pane.background_wait || pane.copilot_processing === undefined) return undefined;
  if (pane.agent_status === "done") return pane.copilot_processing ? "working" : undefined;
  if (!["working", "idle", "unknown"].includes(pane.agent_status)) return undefined;
  return pane.copilot_processing ? "working" : "idle";
}

export function shownStatus(pane: FinishPane, seen: SeenRecord | null): AgentStatus | undefined {
  const status = paneStatus(pane);
  if (status === "waiting" || status === "failed" || status === "blocked") return status;
  if (status === "done") return seen && isSeenDone(pane, seen) ? copilotBadge(pane) ?? "idle" : "done";
  return copilotBadge(pane) ?? pane.agent_status;
}
