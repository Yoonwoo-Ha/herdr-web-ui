/** The agents a restart stopped (apps/host/core/stopped-sessions.ts): listed to anyone who reads the roster, restored or set aside only by a device that drives. */
import type { StoppedSessions } from "../core/index.ts";
import { badRequest, jsonResponse, readJsonObject } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { RESUME_BUDGET_S } from "./session-history-routes.ts";

const MAX_PANES = 256;

export async function handleStoppedSessionsRequest(request: Request, options: { readOnly: boolean; service: StoppedSessions | null; holdOpen: (seconds: number) => void }): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  if (request.method === "GET") {
    if (options.service === null) return jsonResponse({ restart: null, sessions: [] }, 200, headers);
    try { return jsonResponse(await options.service.list(), 200, headers); } catch (error) { return errorResponse(error); }
  }
  if (request.method !== "POST") return badRequest("method_not_allowed", "use GET or POST");
  if (options.readOnly) return jsonResponse({ error: { code: "read_only", message: "this device can only watch" } }, 403);
  const body = await readJsonObject<{ restart?: unknown; action?: unknown; pane_ids?: unknown }>(request);
  if (body instanceof Response) return body;
  if (typeof body.restart !== "string" || body.restart === "") return badRequest("invalid_restart", "restart must name the restart the list came from");
  if (body.action !== "restore" && body.action !== "dismiss") return badRequest("invalid_action", "action must be restore or dismiss");
  const paneIds = body.pane_ids;
  if (!Array.isArray(paneIds) || paneIds.length === 0 || paneIds.length > MAX_PANES || !paneIds.every((id) => typeof id === "string" && id !== "")) {
    return badRequest("invalid_pane_ids", "pane_ids must name the panes to act on");
  }
  if (options.service === null) return jsonResponse({ error: { code: "not_offered", message: "This PC offers no stopped sessions." } }, 409, headers);
  // each start may wait for its pane's shell and herdr's agent.start, one after another
  options.holdOpen(RESUME_BUDGET_S);
  try {
    const outcome = body.action === "restore" ? await options.service.restore(body.restart, paneIds) : await options.service.dismiss(body.restart, paneIds);
    return jsonResponse(outcome, 200, headers);
  } catch (error) {
    return errorResponse(error);
  }
}
