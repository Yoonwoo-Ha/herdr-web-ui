/**
 * GET and POST /api/pane/model (packages/protocol/pane-model.ts): the composer's model switch, for the panes whose agent Ovis can
 * ask and tell as data (pane-models/pane-control.ts). A change names one of the choices the agent listed just before,
 * and the answer is what the agent reports right after: nothing here guesses a value. A change that went out and was not
 * proven answers 409 `outcome_unknown`, which no caller may take for a refusal (`model_change_failed`).
 */
import { countRuntime } from "../runtime/quality.ts";
import { changeApplied, offersChange, type PaneModelChange } from "../../../packages/protocol/pane-model.ts";
import { AGENT_CHANGED, CHOICE_LOST, ModelChangeFailed, ModelChangeUnconfirmed, type ModelControl } from "../agents/common/model-control.ts";
import { badRequest, conflictResponse, jsonResponse, readJsonObject, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";

/** 404: `model_in_terminal` with the reason where the agent's own terminal is the place to pick (an older client shows the words alone either way) */
const noControl = (reason: string | null) => reason === null
  ? jsonResponse({ error: { code: "no_model_control", message: "This pane's agent takes no model change from here" } }, 404)
  : jsonResponse({ error: { code: "model_in_terminal", message: reason } }, 404);

function parseChange(body: Record<string, unknown>): PaneModelChange | Response {
  if (typeof body["pane_id"] !== "string" || body["pane_id"] === "") return badRequest("missing_pane_id", "pane_id is required.");
  const { model, effort, binding } = body;
  if (binding !== undefined && (typeof binding !== "string" || binding === "")) return badRequest("invalid_model_change", "Expected a model binding.");
  const target = { pane_id: body["pane_id"], ...(binding !== undefined && { binding }) };
  if (typeof model === "string" && effort === undefined) return { ...target, model };
  if (typeof effort === "string" && model === undefined) return { ...target, effort };
  return badRequest("invalid_model_change", "Name either a model or an effort.");
}

export type PaneModelSources = { control: (paneId: string) => Promise<ModelControl | null>; readOnly: boolean; inTerminal?: (paneId: string) => Promise<string | null> };

export async function handlePaneModelRequest(request: Request, url: URL, pathname: string, { control, readOnly, inTerminal }: PaneModelSources): Promise<Response | null> {
  const refused = async (paneId: string) => {
    const reason = await inTerminal?.(paneId).catch(() => null) ?? null;
    if (reason !== null) countRuntime("model_in_terminal");
    return noControl(reason);
  };
  if (pathname !== "/api/pane/model") return null;
  setRequestRoute(pathname);
  try {
    if (request.method === "GET") {
      const paneId = url.searchParams.get("pane_id");
      if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
      const found = await control(paneId);
      const state = await found?.read();
      return state ? jsonResponse(state) : await refused(paneId);
    }
    if (request.method !== "POST") return badRequest("method_not_allowed", "Use GET or POST.");
    if (readOnly) return jsonResponse({ error: { code: "read_only", message: "This device can only watch." } }, 403);
    const body = await readJsonObject(request);
    if (body instanceof Response) return body;
    const parsed = parseChange(body);
    if (parsed instanceof Response) return parsed;
    const { pane_id: paneId, binding, ...change } = parsed;
    const found = await control(paneId);
    const before = await found?.read();
    if (binding !== undefined && binding !== before?.binding) return conflictResponse("model_change_failed", AGENT_CHANGED);
    if (!found || !before) return await refused(paneId);
    if (!offersChange(before, change)) {
      return binding === undefined ? badRequest("invalid_model_choice", CHOICE_LOST) : conflictResponse("model_change_failed", CHOICE_LOST);
    }
    try {
      await found.change(change);
    } catch (error) {
      if (error instanceof ModelChangeUnconfirmed) return conflictResponse("outcome_unknown", error.message);
      if (error instanceof ModelChangeFailed) return conflictResponse("model_change_failed", error.message);
      throw error;
    }
    const after = await found.read();
    if (!after) return conflictResponse("outcome_unknown", "The agent did not report its model after the change; check its terminal");
    return jsonResponse({ ...after, applied: changeApplied(after, change) });
  } catch (error) {
    return errorResponse(error);
  }
}
