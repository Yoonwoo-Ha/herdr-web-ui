import { BROWSER_CONTROL_END_REASONS, BROWSER_NOT_STARTED, BROWSER_REFUSALS, ELEMENT_REFUSALS, FIELD_NOT_REPLACED, FILE_NOT_GIVEN, isBrowserRefusal, isUnloaded, PAGE_REFUSALS } from "../protocol/browser-panel.ts";
import { DELEGATION_REFUSALS } from "../protocol/delegation.ts";
import { TASK_REPORT_REFUSALS } from "../protocol/native-task.ts";
import { CODEX_BUSY_MESSAGE, CODEX_TARGET_REFUSALS } from "../protocol/submit.ts";

/** Structured error categories shared across HTTP host APIs and local hc connections. */
export type OvisErrorKind =
  | "usage"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "busy"
  | "writes_held"
  | "unsupported"
  | "unreachable"
  | "timeout"
  | "outcome_unknown"
  | "protocol"
  | "internal";

export interface OvisErrorOptions {
  readonly kind: OvisErrorKind;
  readonly code: string;
  readonly message: string;
  readonly hint?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
  readonly upstream?: boolean | undefined;
  /** The SDK wrote `message` and `hint` itself, so an `upstream` failure may show them. */
  readonly ownWords?: boolean | undefined;
  readonly cause?: unknown;
}

export interface SerializedOvisError {
  readonly kind: OvisErrorKind;
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface SafeSerializedOvisError {
  readonly kind: OvisErrorKind;
  readonly code: string;
  readonly status?: number;
  readonly message: string;
  readonly hint?: string;
  readonly retryable: boolean;
}

const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOST_ERROR_CODES: ReadonlySet<string> = new Set([
  "writes_held", "unsupported", "unsupported_platform", "timeout", "busy", "rate_limited", "conversation_read_pending",
  "read_only", "owner_only", "drive_only", "outside_pane", "forbidden", "unauthorized", "token_required", "not_found",
  "pane_unknown", "ambiguous_path", "too_large", "not_text", "mixed_line_endings", "machine_not_found",
  "machine_offline", "watch_roster_unsupported", "pc_update_required", "invalid_query", "invalid_arguments",
  "method_not_allowed", "stale_revision", "file_busy", "pane_not_found", "workspace_not_found", "conflict", "layout_not_saved",
  // the SDK's own name for a terminal refusal that came without a code
  "submit_refused", "agent_not_ready", "agent_blocked", "agent_locked", "pasted_not_sent", "submit_changed", "pending_target_changed", "session_target_unsupported",
  "prompt_changed", "invalid_answer", "reply_unconfirmed",
  "no_model_control", "model_in_terminal", "invalid_model_choice", "model_change_failed", "session_history_busy", "session_in_use",
  "invalid_job", "job_target_changed", "job_busy", "job_missing", "job_unavailable", "job_limit", "job_starting", "job_key_reused",
  "artifact_missing", "worker_unconfirmed", "invalid_task", "task_access", "task_missing", "task_limit", "task_busy", "task_key_reused", "task_unavailable",
  "task_reported", "task_target_changed", "invalid_report", "invalid_exec", "exec_unsupported", "outcome_unknown",
  ...Object.keys(BROWSER_REFUSALS),
  ...Object.keys(DELEGATION_REFUSALS).map((code) => `delegation_${code}`),
]);

/** An upstream code that is safe to show: one the protocol defines. A secret-shaped identifier never passes. */
function knownUpstreamCode(raw: unknown, known: ReadonlySet<string>, fallback: string): string {
  return typeof raw === "string" && known.has(raw) ? raw : fallback;
}

function sanitizeCode(raw: unknown, fallback: string): string {
  return typeof raw === "string" && SAFE_ERROR_CODE_RE.test(raw) ? raw : fallback;
}

function ownProperty(obj: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** The protocol's own sentences, of which each says more than its code: any other text of a host stays out. */
const SENTENCES: readonly string[] = [...Object.values(TASK_REPORT_REFUSALS), ...Object.values(BROWSER_CONTROL_END_REASONS), ...BROWSER_NOT_STARTED, ...Object.values(FILE_NOT_GIVEN), ...Object.values(ELEMENT_REFUSALS), ...Object.values(FIELD_NOT_REPLACED), ...Object.values(PAGE_REFUSALS)];
const refusal = (code: string, upstream: unknown): string | undefined => SENTENCES.find((text) => text === upstream) ?? (typeof upstream === "string" && isUnloaded(upstream) ? upstream : undefined) ?? (isBrowserRefusal(code) ? BROWSER_REFUSALS[code].message : undefined);

function safeHttpErrorMessage(status: number, kind: OvisErrorKind, code: string, upstream?: unknown): string {
  const known = refusal(code, upstream);
  if (known) return known;
  switch (kind) {
    case "unauthorized":
      return `Authentication required (HTTP ${status}).`;
    case "forbidden":
      return `Request forbidden by Ovis host (HTTP ${status}).`;
    case "not_found":
      return `Requested resource was not found (HTTP ${status}).`;
    case "conflict":
      return `Request conflicted with current state (HTTP ${status}).`;
    case "writes_held":
      return `Writes are currently held by the Ovis host (HTTP ${status}).`;
    case "busy":
      return `Ovis host is busy or rate-limited (HTTP ${status}).`;
    case "timeout":
      return `Request timed out (HTTP ${status}).`;
    case "unsupported":
      return `Operation is not supported by this Ovis host (HTTP ${status}).`;
    case "usage":
      return `Request was rejected by the Ovis host (HTTP ${status}).`;
    case "unreachable":
      return `Ovis host or upstream bridge is unavailable (HTTP ${status}).`;
    case "internal":
      return `Ovis host encountered an internal error (HTTP ${status}).`;
    case "outcome_unknown":
      return `Operation outcome is unknown (HTTP ${status}).`;
    case "protocol":
      return `Unexpected HTTP protocol response (${status}).`;
  }
}

function safeKindMessage(kind: OvisErrorKind, code?: string, upstream?: string): string {
  if (code === "agent_not_ready" && upstream === CODEX_BUSY_MESSAGE) return CODEX_BUSY_MESSAGE;
  if (code === "session_target_unsupported") {
    const known = Object.values(CODEX_TARGET_REFUSALS).find(reason => upstream === reason);
    if (known) return known;
  }
  switch (kind) {
    case "unauthorized":
      return "Authentication required.";
    case "forbidden":
      return "Operation is forbidden.";
    case "not_found":
      return "Requested resource was not found.";
    case "conflict":
      return "Operation conflicted with current state.";
    case "writes_held":
      return "Writes are currently held.";
    case "busy":
      return "Ovis host is busy; retry shortly.";
    case "timeout":
      return "The operation timed out or was aborted.";
    case "unsupported":
      return "Operation is not supported by this host.";
    case "usage":
      return "Request arguments were rejected.";
    case "unreachable":
      return "Failed to reach the Ovis host.";
    case "outcome_unknown":
      return "Operation outcome is unknown; inspect state before retrying.";
    case "protocol":
      return "Protocol error while communicating with the Ovis host.";
    case "internal":
      return code !== undefined ? `Operation failed (${code}).` : "An internal error occurred.";
  }
}

function defaultRetryable(kind: OvisErrorKind): boolean {
  return kind === "busy" || kind === "unreachable" || kind === "timeout";
}

/** Typed SDK error carrying stable machine-readable classification, code, hint, and retryability. */
export class OvisError extends Error {
  readonly kind: OvisErrorKind;
  readonly code: string;
  readonly hint: string | undefined;
  readonly retryable: boolean;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  readonly upstream: boolean;
  readonly ownWords: boolean;

  constructor(options: OvisErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "OvisError";
    this.kind = options.kind;
    this.code = options.code;
    this.hint = options.hint;
    this.retryable = options.retryable ?? defaultRetryable(options.kind);
    this.details = options.details;
    this.upstream = options.upstream === true;
    this.ownWords = options.ownWords ?? !this.upstream;
  }

  toJSON(): SerializedOvisError {
    return {
      kind: this.kind,
      code: this.code,
      message: this.message,
      ...(this.hint !== undefined ? { hint: this.hint } : {}),
      retryable: this.retryable,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

/**
 * Formats an `OvisError` for external CLI or MCP output using a strict allowlist.
 * Never forwards raw upstream HTTP bodies, arbitrary diagnostic fields, or unvalidated upstream text.
 */
export function toSafeErrorPayload(error: OvisError): SafeSerializedOvisError {
  const code = error.upstream
    ? (/^http_[1-5]\d\d$/.test(error.code) || error.code === "internal_error"
      || HOST_ERROR_CODES.has(error.code) ? error.code : "upstream_error")
    : sanitizeCode(error.code, "internal_error");
  const rawStatus = error.details !== undefined ? ownProperty(error.details, "status") : undefined;
  const status = typeof rawStatus === "number" && Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
    ? rawStatus
    : undefined;
  const message = !error.ownWords
    ? (status !== undefined ? safeHttpErrorMessage(status, error.kind, code, error.message) : safeKindMessage(error.kind, code, error.message))
    : error.message;
  const hint = error.ownWords && error.hint !== undefined ? error.hint : undefined;
  return {
    kind: error.kind,
    code,
    ...(status !== undefined ? { status } : {}),
    message,
    ...(hint !== undefined ? { hint } : {}),
    retryable: error.retryable,
  };
}

export function isOvisError(error: unknown): error is OvisError {
  return error instanceof OvisError;
}

/** Ensures an options or input object contains only keys from `allowed`; throws a `usage` error listing valid options. */
export function assertKnownKeys(
  obj: Readonly<Record<string, unknown>>,
  allowed: readonly string[] | ReadonlySet<string>,
  context: string,
): void {
  const validSet = allowed instanceof Set ? allowed : new Set(allowed);
  const unknown = Object.keys(obj).filter((key) => !validSet.has(key));
  if (unknown.length === 0) return;
  const validList = [...validSet].sort((a, b) => a.localeCompare(b));
  const validLabel = validList.length > 0 ? validList.join(", ") : "(none)";
  throw new OvisError({
    kind: "usage",
    code: "unknown_option",
    message: `Unknown option${unknown.length > 1 ? "s" : ""} for ${context}: ${unknown.join(", ")}. Valid options: ${validLabel}.`,
    hint: validList.length > 0 ? `Use only supported options: ${validLabel}.` : `${context} accepts no options.`,
    retryable: false,
    details: { context, unknown, allowed: validList },
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Converts an HTTP error response status and parsed body into a normalized `OvisError` without forwarding raw upstream text or diagnostic fields. */
export function fromHttpError(status: number, body: unknown, fallbackMessage?: string): OvisError {
  let code = `http_${status}`;
  let upstream: unknown;

  if (isPlainRecord(body)) {
    const rawError = ownProperty(body, "error");
    const inner = isPlainRecord(rawError) ? rawError : body;
    code = knownUpstreamCode(ownProperty(inner, "code"), HOST_ERROR_CODES, code);
    upstream = ownProperty(inner, "message");
  }

  let kind: OvisErrorKind;
  if (code === "outcome_unknown") {
    kind = "outcome_unknown";
  } else if (code === "writes_held") {
    kind = "writes_held";
  } else if (code === "unsupported" || code === "unsupported_platform" || code === "no_model_control" || code === "model_in_terminal"
      || code === "session_target_unsupported" || code === "exec_unsupported" || status === 501) {
    kind = "unsupported";
  } else if (code === "timeout" || status === 408 || status === 504) {
    kind = "timeout";
  } else if (code === "busy" || code === "rate_limited" || status === 429) {
    kind = "busy";
  } else if (status === 401) {
    kind = "unauthorized";
  } else if (status === 403) {
    kind = "forbidden";
  } else if (status === 404) {
    kind = "not_found";
  } else if (status === 409) {
    kind = "conflict";
  } else if (status === 400 || status === 405 || status === 413 || status === 415 || status === 422) {
    kind = "usage";
  } else if (status === 502 || status === 503) {
    kind = code === "conversation_read_pending" ? "busy" : "unreachable";
  } else if (status >= 500) {
    kind = "internal";
  } else {
    kind = "protocol";
  }

  return new OvisError({
    kind,
    code,
    message: fallbackMessage ?? safeHttpErrorMessage(status, kind, code, upstream),
    retryable: defaultRetryable(kind),
    details: { status },
    upstream: true,
  });
}

/** Normalizes any thrown error into an `OvisError`. */
export function toOvisError(error: unknown, fallbackKind: OvisErrorKind = "internal", fallbackCode = "internal_error"): OvisError {
  if (error instanceof OvisError) return error;
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return new OvisError({
        kind: "timeout",
        code: error.name === "TimeoutError" ? "timeout" : "aborted",
        message: error.name === "TimeoutError" ? "The operation timed out." : "The operation was aborted.",
        retryable: true,
        cause: error,
      });
    }
    return new OvisError({
      kind: fallbackKind,
      code: fallbackCode,
      message: safeKindMessage(fallbackKind, fallbackCode),
      upstream: true,
      cause: error,
    });
  }
  return new OvisError({
    kind: fallbackKind,
    code: fallbackCode,
    message: safeKindMessage(fallbackKind, fallbackCode),
    upstream: true,
    cause: error,
  });
}
