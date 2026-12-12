/**
 * Earlier sessions of a workspace's folder, as GET /api/sessions/history lists them (#1314), and
 * what the client does with a row: Resume starts the row's own argv as the agent of a new tab in
 * the workspace, unless a pane of the workspace already shows that session, which is then
 * selected in the browser instead (never focused in herdr). A session is known to be shown by
 * the pane's `agent_session`, which herdr reports as the session's id or its file, or, until herdr
 * reports it, by the record of a Resume a moment ago (RecentResume, kept by App across the dialog's
 * openings): the dialog's own in-flight guard ends with the dialog, and a list reopened before
 * herdr has looked at the new pane would otherwise start a second agent on the same session.
 *
 * Claude keeps one store per CLAUDE_CONFIG_DIR, and two stores can hold the same session id: a Claude
 * row is the session in the store its list was read from (`resume.source`), and is resumed through
 * POST /api/sessions/resume, which starts it in that store or answers with the pane already showing
 * it there. A pane reporting the same id is that row's only when it is the source pane itself;
 * another may be on another store. A Claude row without a source offers no Resume.
 */
import type { HerdrPane, SessionHistoryAgent, SessionHistoryRow } from "../../../../packages/protocol/protocol.ts";
import { paneShowingSession, recentResumeEnded, sessionHistoryAgent, type RecentResume } from "../../../../packages/protocol/session-history.ts";
import { formatChatTimestamp } from "./chatTimestamp.ts";
import type { Translate } from "./i18n.ts";

export { paneShowingSession, recentResumeEnded, sessionHistoryAgent, type RecentResume };
export { claudeResumeRequest, observeRecentResume, RECENT_RESUME_MS, resumeTabRequest, SESSION_HISTORY_AGENTS } from "../../../../packages/protocol/session-history.ts";

/**
 * A pane's request (its chat's /resume) lists that pane's
 * own agent or nothing: a Copilot chat never gets Claude's sessions, whose Resume would start another
 * agent.
 */
export function sessionHistoryListAgent(request: { agent?: string | null | undefined; scope?: "pane" | "workspace" } | undefined, front: string | null | undefined, workspaceAgents: readonly (string | null | undefined)[]): SessionHistoryAgent | null {
  const named = sessionHistoryAgent(request?.agent);
  if (request?.scope === "pane") return named;
  return named ?? sessionHistoryAgent(front) ?? workspaceAgents.map((agent) => sessionHistoryAgent(agent)).find((kind) => kind !== null) ?? "claude";
}

export function sessionHistorySourcePane(agent: SessionHistoryAgent, panes: readonly HerdrPane[], request: { readonly workspaceId: string; readonly askingPaneId?: string | null; readonly selectedPaneId?: string | null }): string | null {
  const workspacePanes = panes.filter((pane) => pane.workspace_id === request.workspaceId);
  const asking = workspacePanes.find((pane) => pane.pane_id === request.askingPaneId);
  const selected = workspacePanes.find((pane) => pane.pane_id === request.selectedPaneId);
  const candidates = [asking, selected, ...workspacePanes];
  const claude = agent === "claude" ? candidates.find((pane) => pane !== undefined && sessionHistoryAgent(pane.agent) === "claude") : undefined;
  return (claude ?? asking ?? selected ?? workspacePanes[0])?.pane_id ?? null;
}

/**
 * The pane of the workspace that shows the row's session. For Claude only the source pane counts:
 * the same id in another pane may be another store's session (the server decides those on Resume).
 */
export function paneShowingRow(panes: readonly HerdrPane[], workspaceId: string, agent: SessionHistoryAgent, row: SessionHistoryRow): HerdrPane | undefined {
  if (agent !== "claude") return paneShowingSession(panes, workspaceId, agent, row.id);
  const source = row.resume?.source;
  return source === undefined ? undefined : paneShowingSession(panes.filter((pane) => pane.pane_id === source.pane_id), workspaceId, agent, row.id);
}

export const rowStore = (row: SessionHistoryRow): string => row.resume?.source?.store_key ?? "";
export const rowKey = (row: SessionHistoryRow): string => `${rowStore(row)}:${row.id}`;

export function standingResume(records: readonly RecentResume[], panes: readonly HerdrPane[] | undefined, machineId: string, workspaceId: string, agent: SessionHistoryAgent, id: string, now: number, store = ""): RecentResume | undefined {
  return records.find((record) => record.machineId === machineId && record.workspaceId === workspaceId && record.agent === agent && record.id === id && (record.store ?? "") === store && !recentResumeEnded(record, panes, now));
}
export function recentlyResumedPane(records: readonly RecentResume[], panes: readonly HerdrPane[], machineId: string, workspaceId: string, agent: SessionHistoryAgent, id: string, now: number, store = ""): HerdrPane | undefined {
  const record = standingResume(records, panes, machineId, workspaceId, agent, id, now, store);
  return record === undefined ? undefined : panes.find((pane) => pane.pane_id === record.paneId && pane.workspace_id === workspaceId);
}
export function sessionRowTime(row: Pick<SessionHistoryRow, "startedAt" | "updatedAt">, now: number, locale: string, t: Translate): { label: string; title: string } | null {
  const updated = formatChatTimestamp(row.updatedAt, now, locale, t);
  if (updated === null) return null;
  const started = formatChatTimestamp(row.startedAt, now, locale, t);
  return { label: updated.label, title: started === null ? updated.full : t("Started {started} · last active {updated}", { started: started.full, updated: updated.full }) };
}

/** One task at a time: `run` refuses (null) while an earlier task has not settled, so a double click starts one agent. */
export function inFlightGuard(): { busy: () => boolean; run: <T>(task: () => Promise<T>) => Promise<T> | null } {
  let inFlight: Promise<unknown> | null = null;
  return {
    busy: () => inFlight !== null,
    run: <T>(task: () => Promise<T>): Promise<T> | null => {
      if (inFlight !== null) return null;
      const started = task().finally(() => { if (inFlight === started) inFlight = null; });
      inFlight = started;
      return started;
    },
  };
}
