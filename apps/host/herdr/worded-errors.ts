import { randomBytes } from "node:crypto";
import { FileBusyError } from "../platform/file-pool.ts";
import { jsonResponse, requestIdContext, scrubAbsolutePaths } from "../platform/http.ts";
import { faultOf, HerdrError, type HerdrFailureView } from "./channel.ts";

/**
 * How a request words a failure of the runtime (herdr's or herdr-core's): the view and the reason wording the dispatcher
 * sets on the request's store (apps/host/platform/http.ts requestIdContext, whose slots name no herdr type), and the
 * error envelope that reads them. The one place that reads those slots as what they are.
 */
const failureView = (): HerdrFailureView | undefined => requestIdContext.getStore()?.herdrFailure as HerdrFailureView | undefined;

export function wordHerdrFailures(view: HerdrFailureView, reason: (reason: string) => string): void {
  const context = requestIdContext.getStore();
  if (context === undefined) return;
  context.herdrFailure = view;
  context.herdrReason = reason;
}
/** The headers of an answer that may carry what this request words: never stored inside a request that words them, else none. */
export const wordedHeaders = (): Record<string, string> => failureView() === undefined ? {} : { "cache-control": "no-store" };
/** A layout answer, whose `reason` may be herdr's: never stored, its reason worded, inside a request that words them; else as it is. */
export function layoutResponse<T extends { reason: string | null }>(body: T): Response {
  const word = requestIdContext.getStore()?.herdrReason;
  if (word === undefined) return jsonResponse(body);
  return jsonResponse({ ...body, reason: body.reason === null ? null : word(body.reason) }, 200, wordedHeaders());
}
export const requestFault = (error: unknown, code: string): { code: string; message: string } => faultOf(error, code, failureView());

function herdrErrorStatus(code: string): number {
  switch (code) {
    case "invalid_params":
    case "invalid_request":
      return 400;
    case "agent_blocked":
    case "agent_locked":
    case "cancelled":
    case "conflict":
    case "layout_not_saved":
    case "worktree_checkout_retained":
    case "worktree_branch_retained":
    case "stale_content":
      return 409;
    case "connect_failed":
    case "timeout":
    case "closed":
    case "socket_error":
    case "bad_frame":
      return 502;
    case "server_unavailable":
    case "server_stopped":
      return 503;
    default:
      return 404;
  }
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HerdrError) {
    const status = herdrErrorStatus(error.code);
    const view = failureView();
    if (error.code === "layout_not_saved") {
      // A concurrent close or move can invalidate the adapter's original placement.
      return jsonResponse({ error: { code: error.code, message: "The layout could not be saved. Check the current panes before trying again." } }, status, wordedHeaders());
    }
    if (view !== undefined && error.failedCall === true) {
      const { code, message } = view(error);
      return jsonResponse({ error: { code, message: error.fromReply ? message : scrubAbsolutePaths(message) } }, status, wordedHeaders());
    }
    return jsonResponse({ error: { code: error.code, message: error.fromReply ? error.message : scrubAbsolutePaths(error.message) } }, status);
  }
  if (error instanceof FileBusyError) return jsonResponse({ error: { code: error.code, message: error.message } }, 503, { "retry-after": "1" });
  // A system error carries absolute paths, the herdr socket and whatever a dependency
  // throws; the client is told none of it but a handle to quote in a bug report, and the
  // real exception is logged here beside that handle. Short enough to say out loud, long
  // enough that nobody reads another's.
  const id = requestIdContext.getStore()?.id ?? randomBytes(6).toString("hex");
  console.error(`internal_error ${id}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  return jsonResponse({ error: { code: "internal_error", message: `internal error (${id})` } }, 500);
}
