import { isPaneStatusMessage, validStatusDetails } from "../../../../packages/protocol/pane-status.ts";
import { validSessionSelection } from "../../../../packages/protocol/live-session.ts";
import type { ServerMessage, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

/** What a field of a row holds: a JSON kind, `?` when it may also be null. */
export type FieldKind = "string" | "number" | "boolean" | "object" | "string?" | "number?" | "object?";

/**
 * Every field the wire types give a snapshot's rows (packages/protocol/runtime-api.ts PaneInfo, AgentInfo, WorkspaceInfo
 * and TabInfo, with protocol.ts HerdrPane's own fields), by kind. remote-frames.test.ts holds these tables equal to those
 * types, so a field added there is added here too.
 */
export const ROW_FIELDS = {
  pane: {
    agent: "string?", agent_session: "object?", agent_status: "string", cwd: "string?", display_agent: "string?", focused: "boolean",
    foreground_cwd: "string?", label: "string?", pane_id: "string", restore_error: "string?", revision: "number", scroll: "object?",
    state_labels: "object", tab_id: "string", terminal_id: "string", terminal_title: "string?", terminal_title_stripped: "string?",
    title: "string?", tokens: "object", workspace_id: "string",
    core_status_time: "object", copilot_processing: "boolean", background_tasks: "number", background_wait: "boolean", turn_failed: "boolean",
    plan: "object", context: "object", parent_pane_id: "string", own_tab: "boolean", agent_kind: "string", agent_message: "string",
    agent_progress: "number", grid: "object", finish_id: "number", changed_at: "number",
  },
  agent: {
    agent: "string?", agent_session: "object?", agent_status: "string", completion_seq: "number?", cwd: "string?", display_agent: "string?",
    focused: "boolean", foreground_cwd: "string?", interactive_ready: "boolean", launch_pending: "boolean", name: "string?", pane_id: "string",
    revision: "number", screen_detection_skipped: "boolean", state_change_seq: "number", state_labels: "object", tab_id: "string",
    terminal_id: "string", terminal_title: "string?", terminal_title_stripped: "string?", title: "string?", tokens: "object", workspace_id: "string",
  },
  workspace: {
    active_tab_id: "string", agent_status: "string", focused: "boolean", label: "string", number: "number", pane_count: "number",
    tab_count: "number", tokens: "object", workspace_id: "string", worktree: "object?",
  },
  tab: { agent_status: "string", focused: "boolean", label: "string", number: "number", pane_count: "number", tab_id: "string", workspace_id: "string" },
} as const satisfies Record<string, Record<string, FieldKind>>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function holds(kind: FieldKind, value: unknown): boolean {
  if (value === null) return kind.endsWith("?");
  const base = kind.replace("?", "");
  return base === "object" ? isRecord(value) : typeof value === base;
}

/** A row whose every known field present has its kind; `needs` are the fields it must have. Fields no type names pass. */
function rowHolds(fields: Readonly<Record<string, FieldKind>>, needs: readonly string[], value: unknown): boolean {
  if (!isRecord(value)) return false;
  for (const field of needs) if (value[field] === undefined) return false;
  for (const [field, kind] of Object.entries(fields)) if (value[field] !== undefined && !holds(kind, value[field])) return false;
  if (fields === ROW_FIELDS.pane && !validStatusDetails(value)) return false;
  const session = value["agent_session"];
  return !fields["agent_session"] || !isRecord(session) || validSessionSelection(session);
}

const rows = (fields: Readonly<Record<string, FieldKind>>, needs: readonly string[], value: unknown): boolean =>
  Array.isArray(value) && value.every((row) => rowHolds(fields, needs, row));

/**
 * Another PC's snapshot, when every field its rows carry has the kind the wire types give it (ROW_FIELDS): panes and
 * agents are lists of rows that name their pane, workspaces and tabs (when there) lists of their rows, and its finish
 * run a text. A field of another kind would otherwise reach a reader that takes it as typed (a label trimmed, tokens
 * walked) and break every roster this server sends while the snapshot is kept. null: a snapshot this server cannot use,
 * from the status socket, a read of /api/session or machines.json alike.
 */
export function remoteSnapshot(value: unknown): SessionSnapshot | null {
  if (!isRecord(value) || !rows(ROW_FIELDS.pane, ["pane_id"], value["panes"]) || !rows(ROW_FIELDS.agent, ["pane_id"], value["agents"])) return null;
  if (value["workspaces"] !== undefined && !rows(ROW_FIELDS.workspace, [], value["workspaces"])) return null;
  if (value["tabs"] !== undefined && !rows(ROW_FIELDS.tab, [], value["tabs"])) return null;
  if (value["finish_epoch"] !== undefined && typeof value["finish_epoch"] !== "string") return null;
  return value as unknown as SessionSnapshot;
}

/**
 * A frame from another PC's status socket, as far as this server acts on it: a JSON object with a type, and a
 * snapshot, pane-status, pane-exited or pane-moved frame with what this server reads of it. null for anything else,
 * which this server leaves unread: a status frame that names no pane would otherwise drop every finish this PC holds.
 */
export function remoteFrame(raw: string): ServerMessage | null {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!isRecord(value) || typeof value["type"] !== "string") return null;
  const { from, to } = value;
  if (value["type"] === "snapshot" && remoteSnapshot(value["snapshot"]) === null) return null;
  if (value["type"] === "pane-status" && !isPaneStatusMessage(value)) return null;
  if (value["type"] === "pane-exited" && typeof value["pane_id"] !== "string") return null;
  if (value["type"] === "pane-moved" && (typeof from !== "string" || typeof to !== "string")) return null;
  return value as unknown as ServerMessage;
}
