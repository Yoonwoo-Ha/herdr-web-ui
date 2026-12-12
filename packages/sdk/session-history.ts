import {
  claudeResumeRequest, observeRecentResume, paneShowingSession, recentResumeEnded, resumeTabRequest,
  sessionHistoryAgent, STORED_SESSION_ARG, STORED_SESSION_ID,
  type RecentResume, type SessionHistoryAgent, type SessionHistoryResponse, type SessionResumeResponse,
} from "../protocol/session-history.ts";
import type { PaneInfo } from "../protocol/runtime-api.ts";
import type { TabCreated } from "../protocol/workspace-lifecycle.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { machinePath, readSnapshot, requestJson, sendSessionChange, type OvisTransport } from "./transport.ts";

export interface SessionHistoryOptions {
  readonly workspaceId: string;
  readonly agent: SessionHistoryAgent;
  readonly paneId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SessionResumeOptions extends SessionHistoryOptions {
  readonly sessionId: string;
  /** Claude requires both paneId and storeKey from the selected history row's resume.source. */
  readonly storeKey?: string | undefined;
}

export interface SessionHistoryApi {
  history(options: SessionHistoryOptions): Promise<SessionHistoryResponse>;
  resume(options: SessionResumeOptions): Promise<SessionResumeResponse>;
}

const HISTORY_KEYS = ["workspaceId", "agent", "paneId", "signal"];
const RESUME_KEYS = [...HISTORY_KEYS, "sessionId", "storeKey"];
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function inProgress(): OvisError {
  return new OvisError({ kind: "conflict", code: "resume_in_progress", message: "The session is already being resumed." });
}

interface Resumes {
  pending: Set<string>;
  recent: Map<string, RecentResume>;
}
const resumesByTransport = new WeakMap<OvisTransport, Resumes>();

export function createSessionHistoryApi(transport: OvisTransport, machineId = "local") {
  const pathOf = (path: string) => machinePath(path, machineId);
  const state = resumesByTransport.get(transport) ?? { pending: new Set<string>(), recent: new Map<string, RecentResume>() };
  resumesByTransport.set(transport, state);

  function observe(panes: readonly PaneInfo[]) {
    const now = Date.now();
    for (const [id, record] of state.recent) {
      if (record.machineId !== machineId) continue;
      const observed = observeRecentResume(record, panes);
      // a listed pane without its session keeps the record at any age (recentResumeEnded); time ends only a vanished one
      if (recentResumeEnded(observed, panes, now)) state.recent.delete(id);
      else state.recent.set(id, observed);
    }
  }

  async function history(options: SessionHistoryOptions): Promise<SessionHistoryResponse> {
    assertKnownKeys(options as unknown as Record<string, unknown>, HISTORY_KEYS, "sessions.history");
    const { workspaceId, agent, paneId, signal } = options;
    if (!nonempty(workspaceId) || !sessionHistoryAgent(agent) || (paneId !== undefined && !nonempty(paneId))) {
      throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "Provide a workspace, a supported agent and, if present, a non-empty pane ID." });
    }
    const query = new URLSearchParams({ workspace_id: workspaceId, agent });
    if (paneId !== undefined) query.set("pane_id", paneId);
    const listing = await requestJson<SessionHistoryResponse>(transport, `${pathOf("/api/sessions/history")}?${query}`, {
      method: "GET", cache: "no-store", ...(signal !== undefined ? { signal } : {}),
    });
    if (listing?.workspace_id !== workspaceId || listing.agent !== agent || !nonempty(listing.cwd) || !Array.isArray(listing.sessions)) {
      throw new OvisError({ kind: "protocol", code: "invalid_session_history", message: "The host returned an invalid or mismatched session listing." });
    }
    return listing;
  }

  async function resume(options: SessionResumeOptions): Promise<SessionResumeResponse> {
    assertKnownKeys(options as unknown as Record<string, unknown>, RESUME_KEYS, "sessions.resume");
    const { workspaceId, agent, paneId, sessionId, storeKey, signal } = options;
    if (!nonempty(sessionId) || !STORED_SESSION_ID.test(sessionId)) {
      throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "Provide a valid session ID from history." });
    }
    if (agent === "claude" ? !nonempty(paneId) || !nonempty(storeKey) : storeKey !== undefined) {
      throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "Only Claude requires the pane ID and store key from history." });
    }
    const key = JSON.stringify([machineId, workspaceId, agent, sessionId, storeKey]);
    if (state.pending.has(key)) throw inProgress();
    state.pending.add(key);
    try {
      const listing = await history({ workspaceId, agent, paneId, signal });
      const matches = listing.sessions.filter((entry) => entry?.id === sessionId);
      const row = matches[0];
      if (!row) throw new OvisError({ kind: "not_found", code: "session_not_found", message: "This session is no longer in history." });
      const argv = row.resume?.argv;
      if (matches.length !== 1 || !Array.isArray(argv) || argv.length !== 3 ||
          argv[0] !== agent || argv[1] !== STORED_SESSION_ARG[agent] || argv[2] !== sessionId) {
        throw new OvisError({ kind: "conflict", code: "resume_unavailable", message: "History does not provide a verified resume for this session." });
      }
      if (agent === "claude" && (row.resume?.source?.pane_id !== paneId || row.resume?.source?.store_key !== storeKey)) {
        throw new OvisError({ kind: "conflict", code: "stale_source", message: "The Claude source changed. List the sessions again." });
      }

      if (agent !== "claude" || state.recent.has(key)) {
        const { panes } = await readSnapshot(transport, machineId, { signal });
        observe(panes);
        const shown = agent === "claude" ? undefined : paneShowingSession(panes, workspaceId, agent, sessionId);
        if (shown) return { action: "opened", workspace_id: workspaceId, pane_id: shown.pane_id };
        const recent = state.recent.get(key);
        if (recent) {
          const pane = panes.find(p => p.pane_id === recent.paneId && p.workspace_id === workspaceId && p.agent === agent);
          if (!pane) throw inProgress();
          return { action: "opened", workspace_id: workspaceId, pane_id: pane.pane_id };
        }
      }

      const request = agent === "claude" ? claudeResumeRequest(row, workspaceId) : resumeTabRequest(row, workspaceId, listing.cwd);
      if (!request) throw new OvisError({ kind: "conflict", code: "resume_unavailable", message: "The session cannot be resumed." });
      const answer: SessionResumeResponse = agent === "claude"
        ? await sendSessionChange<SessionResumeResponse>(transport, pathOf("/api/sessions/resume"), request, signal)
        : { ...await sendSessionChange<TabCreated>(transport, pathOf("/api/tab/create"), request, signal), action: "created" };
      if (answer.action === "created" && answer.agent_started) {
        state.recent.set(key, { machineId, workspaceId, agent, id: sessionId, paneId: answer.pane_id, at: Date.now(), seen: false });
      }
      return answer;
    } finally {
      state.pending.delete(key);
    }
  }

  return { history, resume, observe };
}
