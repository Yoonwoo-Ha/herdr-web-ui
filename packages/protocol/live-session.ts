import { OPENCODE_LAST_SEEN_SOURCE } from "./opencode-session.ts";
import type { AgentSessionInfo, PaneInfo } from "./runtime-api.ts";

type Session = AgentSessionInfo | null | undefined;
type Occupant = Pick<PaneInfo, "agent" | "agent_session"> & Partial<Pick<PaneInfo, "terminal_id">>;

export const OVIS_CODEX_SOURCE = "ovis:codex";
export const OVIS_CLAUDE_SOURCE = "ovis:claude";

export function validSessionSelection(session: Partial<AgentSessionInfo>): boolean {
  const { selection } = session;
  const owner = session.source === OVIS_CODEX_SOURCE ? "codex" : session.source === OVIS_CLAUDE_SOURCE ? "claude" : null;
  if (selection === undefined) return owner === null;
  if (typeof selection !== "string" || !/^\S+$/.test(selection)) return false;
  return owner === null || (session.agent === owner && session.kind === "id"
    && typeof session.value === "string" && session.value.trim() !== "");
}

export function agentSessionKey(session: Session): string | null {
  if (session == null) return null;
  const fields = [session.agent, session.kind, session.source, session.value];
  if (session.selection !== undefined) fields.push(session.selection);
  return JSON.stringify(fields);
}

export function sameAgentSession(a: Session, b: Session): boolean {
  return agentSessionKey(a) === agentSessionKey(b);
}

export function samePaneSession(before: PaneInfo, after: PaneInfo | null): boolean {
  return after !== null && before.pane_id === after.pane_id && before.terminal_id === after.terminal_id
    && before.agent === after.agent && sameAgentSession(before.agent_session, after.agent_session);
}

export function paneSessionKey(pane: Occupant): string {
  return JSON.stringify([pane.terminal_id, pane.agent, agentSessionKey(pane.agent_session)]);
}

export interface SessionTarget {
  readonly machineId: string;
  readonly paneId: string;
  readonly binding: string;
}

/** Why a host can offer no send target for a pane, as it names it beside the roster (GET /api/session/passive?targets=1). */
export interface TargetRefusal {
  readonly code: string;
  readonly message: string;
}

/** A saved session can move to a different terminal, and a replacement runtime can reuse pane IDs. */
export function sessionBinding(pane: Occupant & Pick<PaneInfo, "pane_id">, lifetime?: string): string | null {
  const session = pane.agent_session;
  if (!lifetime || !pane.terminal_id || !session?.value || session.agent !== pane.agent ||
      !session.source || session.source === OPENCODE_LAST_SEEN_SOURCE || !validSessionSelection(session)) return null;
  return JSON.stringify([lifetime, pane.pane_id, paneSessionKey(pane)]);
}

/**
 * Whether two bindings name one Claude Code or Codex session in one terminal. Its selection is new after any look that
 * missed it, so that alone is no other conversation. Pi's is its branch, and one session file holds every branch.
 */
export function sameBoundSession(a: string, b: string): boolean {
  const session = (binding: string): string | null => {
    try {
      const [lifetime, pane, occupant] = JSON.parse(binding) as [string, string, string];
      const [terminal, , key] = JSON.parse(occupant) as [string, string, string];
      const [agent, kind, , value] = JSON.parse(key) as string[];
      return agent === "claude" || agent === "codex" ? JSON.stringify([lifetime, pane, terminal, agent, kind, value]) : null;
    } catch { return null; }
  };
  const first = session(a);
  return first !== null && first === session(b);
}

/** The agents whose selection is a conversation of its own: Pi's is its branch. */
const BRANCHED: Readonly<Record<string, boolean>> = { pi: true };

/**
 * The conversation a sessionBinding names, for what outlives one send: without the pane ID, which a move changes, and the
 * selection, which a host restart makes anew. A Pi branch stays: another branch of its file is another conversation.
 */
export function boundConversation(binding: string): string {
  const [, , key] = JSON.parse(binding) as [string, string, string];
  const [terminal, agent, session] = JSON.parse(key) as [string, string, string];
  const [, kind, , value, selection] = JSON.parse(session) as string[];
  return JSON.stringify([terminal, agent, kind, value, ...(BRANCHED[agent] ? [selection] : [])]);
}
