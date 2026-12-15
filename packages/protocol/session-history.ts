import type { PaneInfo } from "./runtime-api.ts";
import type { ConversationResponse } from "./conversation.ts";
import type { CreateTabRequest } from "./workspace-lifecycle.ts";

/** The agents whose own stores GET /api/sessions/history reads. */
export type SessionHistoryAgent = "claude" | "codex" | "pi" | "omp" | "gjc" | "cmd" | "omo" | "opencode" | "hermes" | "grok" | "agy" | "devin";

/** A record chosen by the reader. It says nothing about where the TUI would send input. */
export interface CodexHistoryView {
  thread_id: string;
  conversation: ConversationResponse;
}

/**
 * Where a Claude row was listed from: the pane whose Claude's store was read, and that store's key
 * (a hash: no path). Resume sends both back (SessionResumeRequest).
 */
export interface SessionResumeSource {
  pane_id: string;
  store_key: string;
}

/**
 * One earlier session. `resume.argv` is the agent kind and its arguments; null where its syntax is
 * not verified. A Claude row carries `resume.source` from a bridge that binds its Resume to the
 * store it was listed from; without it a Claude row offers no Resume.
 */
export interface SessionHistoryRow {
  id: string;
  title: string | null;
  /** prompt text: only for a connection that may drive */
  firstMessage: string | null;
  startedAt: string | null;
  updatedAt: string;
  resume: { argv: string[]; source?: SessionResumeSource } | null;
}

/** POST /api/sessions/resume: a Claude row's Resume, with the source its listing gave. */
export interface SessionResumeRequest {
  workspace_id: string;
  pane_id: string;
  agent: "claude";
  session_id: string;
  store_key: string;
}

/** The workspace's pane already showing the session on the same store, or the new tab the session was started in. */
export type SessionResumeResponse =
  | { action: "opened"; workspace_id: string; pane_id: string }
  | { action: "created"; workspace_id: string; pane_id: string; agent_started: boolean; error?: { code: string; message: string } };

/**
 * Pi establishes all rows with bounded header reads before scanning labels. A label deadline keeps
 * every established row, with null unfinished labels or unchanged cached labels, even on label read
 * failures or file changes. Later listings resume unchanged files and unfinished headers. Header
 * expiry/failure with no checked rows, a full header queue or reader shutdown answers 503
 * `session_history_busy` with Retry-After: 1. Both responses carry Cache-Control: no-store.
 */
export interface SessionHistoryResponse {
  workspace_id: string;
  agent: SessionHistoryAgent;
  cwd: string;
  /** newest first, at most 50 */
  sessions: SessionHistoryRow[];
}

export const STORED_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

/** The exact-id CLI forms used by Earlier sessions and runtime moves. */
export const STORED_SESSION_ARG: Readonly<Record<SessionHistoryAgent, string>> = {
  claude: "--resume", codex: "resume", pi: "--session", omp: "--resume", gjc: "--resume",
  cmd: "--session", omo: "--session-id", opencode: "--session", hermes: "--resume",
  grok: "--resume", agy: "--conversation", devin: "--resume",
};

export const SESSION_HISTORY_AGENTS = Object.keys(STORED_SESSION_ARG) as readonly SessionHistoryAgent[];

export function sessionHistoryAgent(agent: string | null | undefined): SessionHistoryAgent | null {
  return agent && (SESSION_HISTORY_AGENTS as readonly string[]).includes(agent) ? (agent as SessionHistoryAgent) : null;
}

/**
 * A session file's name says the session: Claude names the file by the id, Codex ends the rollout
 * name with it, pi's family puts it after the start time and an underscore.
 */
function fileNamesSession(path: string, id: string): boolean {
  const stem = (path.split(/[/\\]/).pop() ?? "").replace(/\.[^.]+$/, "");
  if (stem === id) return true;
  if (!stem.endsWith(id)) return false;
  return /[-_.]/.test(stem[stem.length - id.length - 1] ?? "");
}

export function paneShowingSession<T extends PaneInfo>(panes: readonly T[], workspaceId: string, agent: SessionHistoryAgent, id: string): T | undefined {
  if (id === "") return undefined;
  return panes.find((pane) => {
    const session = pane.agent_session;
    if (pane.workspace_id !== workspaceId || !session || session.agent !== agent || typeof session.value !== "string" || session.value === "") return false;
    return session.kind === "id" ? session.value === id : session.kind === "path" && fileNamesSession(session.value, id);
  });
}

export function claudeResumeRequest(row: SessionHistoryRow, workspaceId: string): SessionResumeRequest | null {
  const source = row.resume?.source;
  if (row.resume?.argv[0] !== "claude" || source === undefined || source.pane_id === "" || source.store_key === "") return null;
  return { workspace_id: workspaceId, pane_id: source.pane_id, agent: "claude", session_id: row.id, store_key: source.store_key };
}

/**
 * POST /api/tab/create for the row: its argv's first word is the agent kind, the rest its arguments;
 * null without a verified resume, and for Claude, whose Resume is bound to its store (claudeResumeRequest).
 */
export function resumeTabRequest(row: SessionHistoryRow, workspaceId: string, cwd: string | null): CreateTabRequest | null {
  const [kind, ...args] = row.resume?.argv ?? [];
  if (!kind || kind === "claude") return null;
  return { workspace_id: workspaceId, cwd, label: null, agent: { kind, args } };
}

export interface RecentResume {
  machineId: string;
  workspaceId: string;
  agent: SessionHistoryAgent;
  id: string;
  store?: string;
  paneId: string;
  at: number;
  seen: boolean;
  /**
   * the roster has shown the pane running the resumed agent since: only after that does another agent
   * in it, or none, mean the agent stopped (while it starts the pane has no agent yet, and an omo pane
   * shows as pi or claude for a moment)
   */
  ran?: boolean;
}
export const RECENT_RESUME_MS = 2 * 60_000;
/**
 * A pane still listed without a session keeps it however long ago the Resume was: time alone never
 * brings Resume back for a pane that is there.
 */
export function recentResumeEnded(record: RecentResume, panes: readonly PaneInfo[] | undefined, now: number): boolean {
  if (panes === undefined) return false;
  const pane = panes.find((candidate) => candidate.pane_id === record.paneId);
  if (pane !== undefined && record.ran === true && sessionHistoryAgent(pane.agent) !== record.agent) return true;
  if (pane !== undefined) return pane.agent_session !== null && pane.agent_session !== undefined;
  if (record.seen) return true;
  return now - record.at > RECENT_RESUME_MS;
}
export function observeRecentResume(record: RecentResume, panes: readonly PaneInfo[] | undefined): RecentResume {
  const pane = panes?.find((candidate) => candidate.pane_id === record.paneId);
  if (pane === undefined) return record;
  const ran = record.ran === true || sessionHistoryAgent(pane.agent) === record.agent;
  return record.seen && record.ran === ran ? record : { ...record, seen: true, ran };
}
