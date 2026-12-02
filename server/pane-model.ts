/**
 * GET and POST /api/pane/model (shared/pane-model.ts): the composer's model switch, for the panes whose agent Ovis can
 * ask and tell as data. The FAP session drivers own how each wire asks and tells (agent-tools/drivers: ModelControl);
 * which wire a pane has is decided here, once: an ACP child this server drives, else the TUI in its terminal. A change
 * names one of the choices the agent listed just before, and the answer is what the agent reports right after: nothing
 * here guesses a value.
 */
import { changeApplied, type PaneModelChange } from "../shared/pane-model.ts";
import type { AcpChildren } from "./acp/children.ts";
import { acpModelControl } from "./agent-tools/drivers/acp-model.ts";
import { ModelChangeFailed, type ModelControl } from "./agent-tools/drivers/driver.ts";
import { terminalModelControl } from "./agent-tools/drivers/terminal-model.ts";
import { badRequest, conflictResponse, errorResponse, jsonResponse, readJsonObject, setRequestRoute } from "./http.ts";

// the controls a source hands this route, and the failure that becomes its 409
export { ModelChangeFailed, type ModelControl };

/** The pane's model controls, or null where its agent cannot be asked as data. */
export async function paneModelControl(paneId: string, acp: Pick<AcpChildren, "forPane"> | null, confirm?: Parameters<typeof terminalModelControl>[1]): Promise<ModelControl | null> {
  const child = acp?.forPane(paneId);
  return child ? acpModelControl(child.client) : terminalModelControl(paneId, confirm);
}

/** 404: `model_in_terminal` with the reason where the agent's own terminal is the place to pick (an older client shows the words alone either way) */
const noControl = (reason: string | null) => reason === null
  ? jsonResponse({ error: { code: "no_model_control", message: "This pane's agent takes no model change from here" } }, 404)
  : jsonResponse({ error: { code: "model_in_terminal", message: reason } }, 404);

function parseChange(body: Record<string, unknown>): PaneModelChange | Response {
  if (typeof body["pane_id"] !== "string" || body["pane_id"] === "") return badRequest("missing_pane_id", "pane_id is required.");
  const { model, effort } = body;
  if (typeof model === "string" && effort === undefined) return { pane_id: body["pane_id"], model };
  if (typeof effort === "string" && model === undefined) return { pane_id: body["pane_id"], effort };
  return badRequest("invalid_model_change", "Name either a model or an effort.");
}

export type PaneModelSources = { control: (paneId: string) => Promise<ModelControl | null>; readOnly: boolean; inTerminal?: (paneId: string) => Promise<string | null> };

export async function handlePaneModelRequest(request: Request, url: URL, pathname: string, { control, readOnly, inTerminal }: PaneModelSources): Promise<Response | null> {
  const refused = async (paneId: string) => noControl(await inTerminal?.(paneId).catch(() => null) ?? null);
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
    const { pane_id: paneId, ...change } = parsed;
    const found = await control(paneId);
    const before = await found?.read();
    if (!found || !before) return await refused(paneId);
    const offered = "model" in change ? before.models : before.efforts;
    if (!offered.some((choice) => choice.id === ("model" in change ? change.model : change.effort))) {
      return badRequest("invalid_model_choice", "That choice is not one the agent offers now.");
    }
    try {
      await found.change(change);
    } catch (error) {
      if (error instanceof ModelChangeFailed) return conflictResponse("model_change_failed", error.message);
      throw error;
    }
    const after = await found.read();
    if (!after) return conflictResponse("model_change_failed", "The agent did not report its model after the change");
    return jsonResponse({ ...after, applied: changeApplied(after, change) });
  } catch (error) {
    return errorResponse(error);
  }
}
