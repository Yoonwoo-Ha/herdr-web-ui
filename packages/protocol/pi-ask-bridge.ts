/**
 * pi-ask answers only through `pi.events` inside the pi process (its docs/remote-events.md: no
 * terminal keystrokes, no network API). The extension, which the user installs with
 * `bun scripts/install-pi-integration.ts`, listens there and serves HTTP on a unix socket that only
 * the user can open on POSIX, or on 127.0.0.1 with a bearer token recorded in the same path on
 * Windows: `<pi agent dir>/<PI_ASK_BRIDGE_DIRECTORY>/<pid>.sock`.
 */

export const PI_ASK_BRIDGE_DIRECTORY = "herdr-web-ui-ask";
export const PI_ASK_BRIDGE_VERSION = 1;
export const PI_ASK_SUBMIT_TIMEOUT_MS = 3_000;
/** A unix socket path longer than this does not fit sockaddr_un on macOS (104 bytes, with its NUL). */
export const PI_ASK_SOCKET_PATH_MAX = 100;

/**
 * On Windows, where Node serves HTTP on loopback rather than a filesystem `.sock` path,
 * `<pi agent dir>/<PI_ASK_BRIDGE_DIRECTORY>/<pid>.sock` holds this JSON record and every request
 * carries `Authorization: Bearer <token>`.
 */
export interface PiBridgeWindowsEndpoint {
  version: typeof PI_ASK_BRIDGE_VERSION;
  pid: number;
  port: number;
  token: string;
}

/** pi-ask 1.2.0's channels (apps/web/src/remote-ask.ts). */
export const PI_ASK_EVENTS = {
  started: "@eko24ive/pi-ask:started",
  completed: "@eko24ive/pi-ask:completed",
  submit: "@eko24ive/pi-ask:submit",
  submitResult: "@eko24ive/pi-ask:submit-result",
} as const;

export interface PiAskOption {
  value: string;
  label: string;
  description?: string;
  preview?: string;
  recommended?: boolean;
}

export interface PiAskQuestion {
  id: string;
  label?: string;
  prompt: string;
  type?: "single" | "multi" | "preview";
  required?: boolean;
  options: PiAskOption[];
}

export interface PiAskFlow {
  flowId: string;
  toolCallId?: string | undefined;
  source: string;
  title?: string;
  questions: PiAskQuestion[];
  createdAt: number;
}

export interface PiBranchSelection {
  /** Changes on navigation, including a return to the same leaf, not on ordinary appends. */
  readonly generation: string;
  readonly leaf: string;
}

export interface PiAskBridgeState {
  version: typeof PI_ASK_BRIDGE_VERSION;
  pid: number;
  sessionFile: string | null;
  /** Absent on older bridges, null when Pi cannot name a live entry. */
  selection?: PiBranchSelection | null;
  /**
   * True only when Pi read its live branch (`getBranch()`) and it holds nothing but the model and thinking-level entries Pi records as a session starts: a session where nothing was said yet.
   * Absent on older bridges, and absent or false whenever the branch cannot be read or holds anything.
   */
  fresh?: boolean;
  /**
   * The bridge's current branch generation while `fresh` is true: preserved when the first message appends to the
   * same branch, changed on `/tree` navigation or session restart. Absent on older bridges or when not `fresh`.
   */
  freshGeneration?: string;
  flows: PiAskFlow[];
  /**
   * The ask_user calls pi-ask still waits on, read from pi's live branch (`getBranch()`): a /tree
   * move changes it without writing to the session file.
   */
  openCalls: string[] | null;
}

/**
 * pi-ask's own rule for an open ask_user call (apps/web/src/pending-ask.ts in 1.2.0), one session entry at a
 * time: opened by an assistant message that stopped for tool use, closed by its tool result or an
 * `ask:pending-dismissed` record.
 */
export function piAskOpenCalls(open: readonly string[], entry: unknown): string[] {
  if (typeof entry !== "object" || entry === null) return [...open];
  const { type, customType, data, message } = entry as { type?: unknown; customType?: unknown; data?: unknown; message?: unknown };
  const without = (id: unknown): string[] => open.filter((call) => call !== id);
  if (type === "custom") return customType === "ask:pending-dismissed" ? without((data as { toolCallId?: unknown } | null)?.toolCallId) : [...open];
  if (type !== "message" || typeof message !== "object" || message === null) return [...open];
  const { role, toolCallId, stopReason, content } = message as { role?: unknown; toolCallId?: unknown; stopReason?: unknown; content?: unknown };
  if (role === "toolResult") return without(toolCallId);
  if (role !== "assistant" || stopReason !== "toolUse" || !Array.isArray(content)) return [...open];
  const calls = (content as Record<string, unknown>[])
    .filter((part) => part?.["type"] === "toolCall" && part["name"] === "ask_user" && typeof part["id"] === "string")
    .map((part) => part["id"] as string);
  return calls.length ? [...open.filter((call) => !calls.includes(call)), ...calls] : [...open];
}

/** One extension command as `pi.getCommands()` lists it (pi 1.3.0 core/slash-commands.ts). */
export interface PiBridgeCommand {
  /** pi's invocation name, without the slash: `name:2` when two extensions register `name` */
  name: string;
  description?: string;
  /** `sourceInfo.scope`: user, project, temporary (-e) or system */
  scope?: string;
  /** `sourceInfo.origin`: package (an installed pi package) or top-level */
  origin?: string;
}

export interface PiBridgeCommands {
  version: typeof PI_ASK_BRIDGE_VERSION;
  pid: number;
  /** Null when pi could not say: no `getCommands` in this pi, or its extension runtime is not bound. */
  commands: PiBridgeCommand[] | null;
}

/**
 * The model routes (`GET` and `POST /v2/model`) answer with this version; the v1 routes above keep
 * version 1, so an older server and an older extension still understand each other there.
 */
export const PI_BRIDGE_MODEL_VERSION = 2;

/** One model pi offers: its scoped models (`--models`, /scoped-models) in pi's order, then the current one. */
export interface PiBridgeModel {
  /** `<provider>/<id>` */
  id: string;
  /** pi's display name */
  label: string;
  /** the thinking levels pi supports for this model (pi-ai's getSupportedThinkingLevels) */
  levels: string[];
}

export interface PiBridgeModelState {
  version: typeof PI_BRIDGE_MODEL_VERSION;
  pid: number;
  models: PiBridgeModel[];
  /** `<provider>/<id>` of pi's current model, null before it has one */
  current: string | null;
  /** pi's effective thinking level (`pi.getThinkingLevel()`) */
  thinkingLevel: string | null;
}

/** The pid is the process the caller resolved: another pi answering on the socket refuses. */
export type PiBridgeModelChange = { pid: number; model: string } | { pid: number; effort: string };

export type PiBridgeModelError =
  | "invalid_request"
  | "wrong_process"
  | "not_offered"
  | "unknown_model"
  | "no_login"
  | "unsupported_effort";

export type PiBridgeModelReply =
  | { version: typeof PI_BRIDGE_MODEL_VERSION; pid: number; ok: true; state: PiBridgeModelState }
  | { version: typeof PI_BRIDGE_MODEL_VERSION; pid: number; ok: false; error: PiBridgeModelError; message: string };

export interface PiAskRemoteAnswer {
  values?: string[];
  customText?: string;
}

export type PiAskResponse =
  | { kind: "answer"; mode: "submit"; answers: Record<string, PiAskRemoteAnswer> }
  | { kind: "cancel" };

export interface PiAskSubmitRequest {
  flowId: string;
  /** Navigation that displayed this card, including returns to the same tool call. */
  generation: string;
  /** The form the card was read from: pi-ask reopens a call's form under the same flowId. */
  createdAt: number;
  sessionFile: string;
  response: PiAskResponse;
}

export type PiAskSubmitReply =
  | { ok: true }
  | { ok: false; error: "flow_not_found" | "invalid_request" | "invalid_answer" | "timeout"; message: string };
