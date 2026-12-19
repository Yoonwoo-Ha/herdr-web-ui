import type { FapError } from "../fap-link/link.ts";
import { BROWSER_REFUSALS } from "../protocol/browser-panel.ts";
import { DELEGATION_REFUSALS } from "../protocol/delegation.ts";

/** Structured error categories shared across HTTP host APIs, FAP agent links, and local hc connections. */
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
const ALLOWED_LINK_PHASES = new Set(["not_reached", "unanswered"]);
const ALLOWED_LINK_ROUTES = new Set(["socket"]);

/** The FAP wire's error codes (`packages/fap-link/link.ts`): only these pass from an agent link to output. */
const FAP_ERROR_CODES: ReadonlySet<string> = new Set([
  "invalid_arguments", "ambiguous_target", "model_not_found", "model_ambiguous", "thinking_level_unsupported",
  "message_too_large", "scope_denied", "not_found", "alias_taken", "name_conflict", "cursor_stale",
  "idempotency_conflict", "expected_turn_mismatch", "driver_changed", "already_answered", "closed", "writes_held",
  "unsupported", "approval_unavailable", "harness_unavailable", "device_unavailable",
]);

/** Ovis host error codes the SDK reads or its callers act on: any other host code is reported as `http_<status>`. */
const HOST_ERROR_CODES: ReadonlySet<string> = new Set([
  "writes_held", "unsupported", "unsupported_platform", "timeout", "busy", "rate_limited", "conversation_read_pending",
  "read_only", "owner_only", "drive_only", "outside_pane", "forbidden", "unauthorized", "token_required", "not_found",
  "pane_unknown", "ambiguous_path", "too_large", "not_text", "mixed_line_endings", "machine_not_found",
  "machine_offline", "watch_roster_unsupported", "pc_update_required", "invalid_query", "invalid_arguments",
  "method_not_allowed", "stale_revision", "file_busy", "pane_not_found", "workspace_not_found", "conflict", "layout_not_saved",
  // the SDK's own name for a terminal refusal that came without a code
  "submit_refused", "agent_not_ready", "agent_blocked", "pasted_not_sent", "submit_changed", "pending_target_changed", "session_target_unsupported",
  "prompt_changed", "invalid_answer", "reply_unconfirmed",
  "no_model_control", "model_in_terminal", "invalid_model_choice", "model_change_failed", "session_history_busy", "session_in_use",
  "invalid_job", "job_target_changed", "job_busy", "job_missing", "job_unavailable", "job_limit", "job_starting", "job_key_reused",
  "artifact_missing", "worker_unconfirmed", "invalid_task", "task_access", "task_missing", "task_limit", "task_busy", "task_key_reused", "task_unavailable",
  "task_unconfirmed", "borrow_unconfirmed", "fap_access", "fap_host_changed", "fap_host_unverified", "fap_unavailable", "fap_unsupported", "fap_refused", "fap_delivery_unknown",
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

function safeHttpErrorMessage(status: number, kind: OvisErrorKind): string {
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

function safeKindMessage(kind: OvisErrorKind, code?: string): string {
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

  constructor(options: OvisErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "OvisError";
    this.kind = options.kind;
    this.code = options.code;
    this.hint = options.hint;
    this.retryable = options.retryable ?? defaultRetryable(options.kind);
    this.details = options.details;
    this.upstream = options.upstream === true;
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
  // An upstream code reaches output only if the protocol defines it (or it is the SDK's own `http_<status>` or
  // `fap_error`); a local code is the SDK's own.
  const code = error.upstream
    ? (/^http_[1-5]\d\d$/.test(error.code) || error.code === "fap_error" || error.code === "internal_error"
      || FAP_ERROR_CODES.has(error.code) || HOST_ERROR_CODES.has(error.code) ? error.code : "upstream_error")
    : sanitizeCode(error.code, "internal_error");
  const rawStatus = error.details !== undefined ? ownProperty(error.details, "status") : undefined;
  const status = typeof rawStatus === "number" && Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
    ? rawStatus
    : undefined;
  const message = error.upstream
    ? (status !== undefined ? safeHttpErrorMessage(status, error.kind) : safeKindMessage(error.kind, code))
    : error.message;
  const hint = !error.upstream && error.hint !== undefined ? error.hint : undefined;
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

  if (isPlainRecord(body)) {
    const rawError = ownProperty(body, "error");
    const inner = isPlainRecord(rawError) ? rawError : body;
    code = knownUpstreamCode(ownProperty(inner, "code"), HOST_ERROR_CODES, code);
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
    message: fallbackMessage ?? safeHttpErrorMessage(status, kind),
    retryable: defaultRetryable(kind),
    details: { status },
    upstream: true,
  });
}

/** Converts a FAP `FapError` payload into a normalized `OvisError` with allowlisted metadata only. */
export function fromFapError(error: FapError, fallbackKind?: OvisErrorKind): OvisError {
  const rawDetails = isPlainRecord(error.details) ? error.details : undefined;
  const rawReason = rawDetails !== undefined ? ownProperty(rawDetails, "reason") : undefined;
  const reason = typeof rawReason === "string" && SAFE_ERROR_CODE_RE.test(rawReason) ? rawReason : undefined;
  const rawLinkInfo = rawDetails !== undefined ? ownProperty(rawDetails, "link") : undefined;
  const linkInfo = isPlainRecord(rawLinkInfo) ? rawLinkInfo : undefined;
  const rawPhase = linkInfo !== undefined ? ownProperty(linkInfo, "phase") : undefined;
  const phase = typeof rawPhase === "string" && ALLOWED_LINK_PHASES.has(rawPhase) ? rawPhase : undefined;
  const rawRoute = linkInfo !== undefined ? ownProperty(linkInfo, "route") : undefined;
  const route = typeof rawRoute === "string" && ALLOWED_LINK_ROUTES.has(rawRoute) ? rawRoute : undefined;
  // the host's word that a write may already have run (`delivery_unknown`, `prior_effect`): never sent again unseen
  const mayHaveRun = reason === "delivery_unknown" || (rawDetails !== undefined && ownProperty(rawDetails, "prior_effect") === true);

  let kind: OvisErrorKind;
  let retryable: boolean | undefined;

  switch (error.code) {
    case "invalid_arguments":
    case "ambiguous_target":
    case "model_not_found":
    case "model_ambiguous":
    case "thinking_level_unsupported":
    case "message_too_large":
      kind = "usage";
      break;
    case "scope_denied":
      kind = "forbidden";
      break;
    case "not_found":
      kind = "not_found";
      break;
    case "alias_taken":
    case "name_conflict":
    case "cursor_stale":
    case "idempotency_conflict":
    case "expected_turn_mismatch":
    case "driver_changed":
    case "already_answered":
    case "closed":
      kind = "conflict";
      break;
    case "writes_held":
      kind = "writes_held";
      break;
    case "unsupported":
    case "approval_unavailable":
      kind = "unsupported";
      break;
    case "harness_unavailable":
    case "device_unavailable": {
      if (reason === "protocol_error") {
        kind = "protocol";
        retryable = false;
      } else if (mayHaveRun || (phase === "unanswered" && (reason === "aborted" || reason === "link_lost"))) {
        kind = "outcome_unknown";
        retryable = false;
      } else if (reason === "busy") {
        kind = "busy";
        retryable = true;
      } else if (reason === "timeout") {
        kind = "timeout";
        retryable = true;
      } else if (reason === "too_large") {
        kind = "usage";
        retryable = false;
      } else if (reason === "app_outdated" || reason === "link_version" || reason === "link_serve_missing" || reason === "not_offered") {
        kind = "unsupported";
        retryable = false;
      } else {
        kind = fallbackKind ?? "unreachable";
        retryable = reason !== "not_installed" && reason !== "bad_command" && reason !== "runtime_missing" && reason !== "link_closed";
      }
      break;
    }
    default:
      // a code the wire does not define: a protocol mismatch, reported as one
      kind = "protocol";
      retryable = false;
  }

  const safeCode = knownUpstreamCode(error.code, FAP_ERROR_CODES, "fap_error");
  const safeDetails: Record<string, unknown> = {};
  if (reason !== undefined) safeDetails["reason"] = reason;
  if (phase !== undefined || route !== undefined) {
    safeDetails["link"] = {
      ...(phase !== undefined ? { phase } : {}),
      ...(route !== undefined ? { route } : {}),
    };
  }

  return new OvisError({
    kind,
    code: safeCode,
    message: safeKindMessage(kind, safeCode),
    retryable,
    details: Object.keys(safeDetails).length > 0 ? safeDetails : undefined,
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
