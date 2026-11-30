/**
 * GET and POST /api/pane/model (shared/pane-model.ts): the composer's model switch, for the panes whose agent Ovis can
 * ask and tell as data. Which path a pane has is decided here, once: an ACP child this server drives, then a Codex on
 * the server Ovis started for it, then an OmO terminal's control socket. A change names one of the choices the agent
 * listed just before, and the answer is what the agent reports right after: nothing here guesses a value.
 */
import { changeApplied, type PaneModelChange, type PaneModelState } from "../shared/pane-model.ts";
import { changeAcpModel, acpModelState } from "./acp/model-options.ts";
import type { AcpChildren } from "./acp/children.ts";
import { KeeperDisconnected, KeeperRequestError } from "./acp/client.ts";
import { servedModelChange, servedModels, servedStatus } from "./approvals/codex.ts";
import { codexDisagrees, omoPaneSocket } from "./command-data-send.ts";
import { paneGet } from "./herdr/client.ts";
import { badRequest, conflictResponse, errorResponse, jsonResponse, readJsonObject, setRequestRoute } from "./http.ts";
import { changeOmoModel, OmoControlFailed, omoModelState } from "./omo-model.ts";

type Change = { model: string } | { effort: string };

/** A change the agent did not take, or that may not have reached it; `message` is the user's to read. */
export class ModelChangeFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelChangeFailed";
  }
}

/** One pane's model controls: `read` is null once the agent offers nothing; `change` throws ModelChangeFailed. */
export interface ModelControl {
  read(): Promise<PaneModelState | null>;
  change(change: Change): Promise<void>;
}

const codexWords: Record<"refused" | "unsent" | "unknown", string> = {
  refused: "Codex refused the change",
  unsent: "Codex shows another conversation in this pane now; change the model in its terminal",
  unknown: "Codex did not answer the change; check its terminal",
};

/** The pane's model controls, or null where its agent cannot be asked as data. */
export async function paneModelControl(paneId: string, acp: Pick<AcpChildren, "forPane"> | null): Promise<ModelControl | null> {
  const child = acp?.forPane(paneId);
  if (child) {
    const { client } = child;
    return {
      read: async () => acpModelState(client),
      change: (change) => changeAcpModel(client, change).catch((error: unknown) => {
        if (error instanceof KeeperRequestError) throw new ModelChangeFailed(error.message);
        if (error instanceof KeeperDisconnected) throw new ModelChangeFailed("The agent's session is not reachable now");
        throw error;
      }),
    };
  }
  const pane = await paneGet(paneId);
  if (pane.agent === "codex") {
    // the thread herdr says the pane shows, asked again before each call: the pane may have left Codex meanwhile
    const thread = async (): Promise<string | null> => {
      const threadId = servedStatus(paneId)?.threadId;
      const now = await paneGet(paneId);
      return threadId !== undefined && now.agent === "codex" && !codexDisagrees(now, threadId) ? threadId : null;
    };
    return {
      read: async () => await thread() === null ? null : await servedModels(paneId),
      change: async (change) => {
        const threadId = await thread();
        const answer = threadId === null ? "unsent" : await servedModelChange(paneId, threadId, change);
        if (answer !== "applied") throw new ModelChangeFailed(codexWords[answer]);
      },
    };
  }
  if (pane.agent !== "omo" && pane.agent !== "pi") return null;
  const socket = await omoPaneSocket(pane);
  if (socket === null) return null;
  return {
    // a socket that did not answer is no path to change the model through, as one that is not there
    read: () => omoModelState(socket).catch((error: unknown) => { if (error instanceof OmoControlFailed) return null; throw error; }),
    change: (change) => changeOmoModel(socket, change).catch((error: unknown) => {
      if (error instanceof OmoControlFailed) throw new ModelChangeFailed(error.message);
      throw error;
    }),
  };
}

const noControl = () => jsonResponse({ error: { code: "no_model_control", message: "This pane's agent takes no model change from here" } }, 404);

function parseChange(body: Record<string, unknown>): PaneModelChange | Response {
  if (typeof body["pane_id"] !== "string" || body["pane_id"] === "") return badRequest("missing_pane_id", "pane_id is required.");
  const { model, effort } = body;
  if (typeof model === "string" && effort === undefined) return { pane_id: body["pane_id"], model };
  if (typeof effort === "string" && model === undefined) return { pane_id: body["pane_id"], effort };
  return badRequest("invalid_model_change", "Name either a model or an effort.");
}

export type PaneModelSources = { control: (paneId: string) => Promise<ModelControl | null>; readOnly: boolean };

export async function handlePaneModelRequest(request: Request, url: URL, pathname: string, { control, readOnly }: PaneModelSources): Promise<Response | null> {
  if (pathname !== "/api/pane/model") return null;
  setRequestRoute(pathname);
  try {
    if (request.method === "GET") {
      const paneId = url.searchParams.get("pane_id");
      if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
      const found = await control(paneId);
      const state = await found?.read();
      return state ? jsonResponse(state) : noControl();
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
    if (!found || !before) return noControl();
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
