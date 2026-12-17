import { machinePath } from "../protocol/machines.ts";
import type { PaneModelChange, PaneModelChanged, PaneModelState } from "../protocol/pane-model.ts";
import type { SessionHistoryAgent, SessionHistoryResponse, SessionResumeRequest, SessionResumeResponse } from "../protocol/session-history.ts";
import type { SlashCommand } from "../protocol/slash-commands.ts";
import type { StoppedSessionsOutcome, StoppedSessionsRequest, StoppedSessionsResponse } from "../protocol/stopped-sessions.ts";
import type { CreateTabRequest, TabCreated } from "../protocol/workspace-lifecycle.ts";

type Read<T> = (url: string, init: RequestInit) => Promise<T>;
type Post<T> = (url: string, body: unknown, signal?: AbortSignal) => Promise<T>;

export interface ConversationPage {
  readonly before?: string | undefined;
  readonly since?: string | undefined;
  readonly from?: string | undefined;
  readonly prompts?: number | undefined;
}

export const PAGE_KEYS = ["before", "since", "from", "prompts"] as const;

/** The page URL doubles as the browser cache key. History and ETag only qualify a particular read. */
export function conversationUrl(paneId: string, machineId: string, page: ConversationPage): string {
  const query = new URLSearchParams({ pane_id: paneId });
  for (const key of PAGE_KEYS) {
    const value = page[key];
    if (value !== undefined) query.set(key, String(value));
  }
  return machinePath(machineId, `pane/conversation?${query}`);
}

export function readConversation<T>(read: Read<T>, url: string, options: {
  signal?: AbortSignal | undefined;
  historyId?: string | undefined;
  etag?: string | undefined;
}): Promise<T> {
  const { signal, historyId, etag } = options;
  return read(historyId === undefined ? url : `${url}&history_id=${encodeURIComponent(historyId)}`, {
    cache: "no-store", ...(signal && { signal }), ...(etag !== undefined && { headers: { "if-none-match": etag } }),
  });
}

export async function paneCommands(read: Read<{ commands: SlashCommand[] }>, machineId: string, paneId: string, signal?: AbortSignal): Promise<SlashCommand[]> {
  const query = new URLSearchParams({ pane_id: paneId });
  return (await read(machinePath(machineId, `pane/commands?${query}`), { ...(signal && { signal }) })).commands;
}

export function paneModel(read: Read<PaneModelState>, machineId: string, paneId: string, signal?: AbortSignal): Promise<PaneModelState> {
  const query = new URLSearchParams({ pane_id: paneId });
  return read(machinePath(machineId, `pane/model?${query}`), { cache: "no-store", ...(signal && { signal }) });
}

export function updatePaneModel(post: Post<PaneModelChanged>, machineId: string, change: PaneModelChange, signal?: AbortSignal): Promise<PaneModelChanged> {
  return post(machinePath(machineId, "pane/model"), change, signal);
}

export function historyUrl(machineId: string): string {
  return machinePath(machineId, "sessions/history");
}

export interface SessionHistoryOptions {
  readonly workspaceId: string;
  readonly agent: SessionHistoryAgent;
  readonly paneId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export function sessionHistory(read: Read<SessionHistoryResponse>, machineId: string, options: SessionHistoryOptions): Promise<SessionHistoryResponse> {
  const { workspaceId, agent, paneId, signal } = options;
  const query = new URLSearchParams({ workspace_id: workspaceId, agent });
  if (paneId !== undefined) query.set("pane_id", paneId);
  return read(`${historyUrl(machineId)}?${query}`, { method: "GET", cache: "no-store", ...(signal && { signal }) });
}

export function resumeSession(post: Post<SessionResumeResponse>, machineId: string, request: SessionResumeRequest, signal?: AbortSignal): Promise<SessionResumeResponse> {
  return post(machinePath(machineId, "sessions/resume"), request, signal);
}

/** The agents a restart of the PC's runtime stopped, offered to start again (protocol/stopped-sessions.ts). */
export function stoppedSessions(read: Read<StoppedSessionsResponse>, machineId: string, signal?: AbortSignal): Promise<StoppedSessionsResponse> {
  return read(machinePath(machineId, "sessions/stopped"), { method: "GET", cache: "no-store", ...(signal && { signal }) });
}

export function actOnStoppedSessions(post: Post<StoppedSessionsOutcome>, machineId: string, request: StoppedSessionsRequest, signal?: AbortSignal): Promise<StoppedSessionsOutcome> {
  return post(machinePath(machineId, "sessions/stopped"), request, signal);
}

export function createTab(post: Post<TabCreated>, machineId: string, request: CreateTabRequest, signal?: AbortSignal): Promise<TabCreated> {
  return post(machinePath(machineId, "tab/create"), request, signal);
}
