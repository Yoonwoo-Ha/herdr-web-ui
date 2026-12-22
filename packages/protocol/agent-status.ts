import type { CoreStatusTime } from "./protocol.ts";
import type { AgentSessionInfo, AgentStatus, PaneInfo } from "./runtime-api.ts";

/**
 * The runtime vocabulary is open. Only explicit rest can qualify a pane for a
 * delivery check. A missing report, "unknown" or a future state proves neither
 * rest nor work. The legacy runtime's special transition out of "unknown" lives
 * in CompletionTracker, where the identity of the agent that worked is known.
 */
export function isAgentAtRest(status: unknown): status is "idle" | "done" {
  return status === "idle" || status === "done";
}

export function isAgentBusy(status: unknown): status is "working" | "blocked" {
  return status === "working" || status === "blocked";
}

/** A program's OSC 7501 report, before seen markers and display overrides. */
export function reportedStatus(state: unknown) {
  return isAgentBusy(state) || isAgentAtRest(state) ? state : "unknown";
}

export function statusTime(state: unknown, ms: unknown): CoreStatusTime | undefined {
  return (isAgentBusy(state) || isAgentAtRest(state)) && typeof ms === "number" && Number.isSafeInteger(ms) && ms >= 0
    ? { state, status_ms: ms } : undefined;
}

/** Display-only states never authorize delivery or identify a completed turn. */
export type KnownStatus = ReturnType<typeof reportedStatus> | "waiting" | "failed";

export function knownStatus(status?: AgentStatus): KnownStatus {
  if (status === "waiting") return "waiting";
  if (status === "failed") return "failed";
  return reportedStatus(status);
}

export function paneStatus(pane: { agent_status?: AgentStatus | undefined; background_wait?: true | undefined; turn_failed?: true | undefined }): KnownStatus {
  const known = knownStatus(pane.agent_status);
  if (pane.background_wait && !isAgentBusy(known)) return "waiting";
  return pane.turn_failed && known === "idle" ? "failed" : known;
}

/** A turn can still be waiting for its background tasks after the prompt returns. */
export function hasOngoingWork(status: unknown): status is "working" | "blocked" | "waiting" {
  return isAgentBusy(status) || status === "waiting";
}

export type MarkedStatus = Exclude<KnownStatus, "idle" | "unknown">;

export function hasStatusMark(status: unknown): status is MarkedStatus {
  return hasOngoingWork(status) || status === "done" || status === "failed";
}

/** A question needs attention first, then a failure, then an unread finish. */
const PRIORITY: Record<KnownStatus, number> = { blocked: 6, failed: 5, done: 4, working: 3, waiting: 2, idle: 1, unknown: 0 };

export function moreUrgentStatus(before: KnownStatus | undefined, next: AgentStatus | undefined): KnownStatus {
  const status = knownStatus(next);
  return before === undefined || PRIORITY[status] > PRIORITY[before] ? status : before;
}

export function rollupStatus(statuses: readonly (AgentStatus | undefined)[]): KnownStatus {
  return statuses.reduce<KnownStatus>(moreUrgentStatus, "unknown");
}

/**
 * Only for continuity of a turn. A foreground lookup can add a selection
 * to a report that already named the same conversation. Two distinct known
 * selections, even of the same saved ID, are different visits. Input and
 * approvals still require the full binding in protocol/live-session.ts.
 */
export function differentStatusSession(before: AgentSessionInfo, next: AgentSessionInfo): boolean {
  return before.agent !== next.agent || before.kind !== next.kind || before.value !== next.value
    || (before.selection !== undefined && next.selection !== undefined && before.selection !== next.selection);
}

type SessionReport = AgentSessionInfo | null | undefined;

/** Keep a confirmed selection through a less specific report from the same
 * conversation. This is evidence for status continuity only, never a target. */
export function continuedStatusSession(before: SessionReport, report: AgentSessionInfo): AgentSessionInfo;
export function continuedStatusSession(before: SessionReport, report: SessionReport): AgentSessionInfo | undefined;
export function continuedStatusSession(before: SessionReport, report: SessionReport): AgentSessionInfo | undefined {
  if (!report) return before ?? undefined;
  if (before?.selection && !report.selection && !differentStatusSession(before, report)) return before;
  return report;
}

/**
 * The agents whose status Ovis reads from their own session files in place of the runtime's: the names the server's
 * trackers report under (apps/host/agents/omo/omo-status.ts for OmO, and apps/host/agents/gjc/gjc-status.ts and
 * apps/host/agents/letta/letta-status.ts, built on it). The runtime goes on calling such a pane what it took it for, so
 * its counter stands still while the agent works, waits and rests.
 */
const OWN_STATUS: Readonly<Record<string, true>> = { omo: true, gjc: true, letta: true };
export const ownsItsStatus = (agent: string | null | undefined): boolean => agent != null && Object.hasOwn(OWN_STATUS, agent);

type StatusOwner = Pick<PaneInfo, "terminal_id" | "agent" | "agent_session">;

/** Call only after matching the PC, runtime and pane. Missing detail is not a handoff. */
export function differentStatusOwner(before: StatusOwner, next: StatusOwner): boolean {
  if (before.terminal_id && next.terminal_id && before.terminal_id !== next.terminal_id) return true;
  if ((before.agent ?? null) !== (next.agent ?? null)) return true;
  return !!before.agent_session && !!next.agent_session && differentStatusSession(before.agent_session, next.agent_session);
}
