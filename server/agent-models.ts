import { AGENT_MODELS_MISSING_CODES, AGENT_MODELS_PATH, type AgentModels, type AgentModelsMissing } from "../shared/agent-models.ts";
import { probeAgentModels, type LocateAgentBinary } from "./agent-model-probe.ts";
import { badRequest, jsonResponse, setRequestRoute } from "./http.ts";

/** How long an agent's list is kept: a sign-in or an update can change it, and a failed ask is not repeated at once. */
export const LISTED_KEPT_MS = 10 * 60_000;
export const UNLISTED_KEPT_MS = 60_000;

type Listed = AgentModels | AgentModelsMissing | null;
type Probe = (agent: string, locate: LocateAgentBinary) => Promise<Listed>;

const MISSING_MESSAGES: Readonly<Record<AgentModelsMissing, string>> = {
  not_installed: "This agent is not installed on this PC.",
  signed_out: "This agent asks for a sign-in before it lists its models.",
};

/**
 * GET /api/agents/models?agent=<id>: the models the agent lists (agent-model-probe.ts), kept a while per agent, one ask
 * at a time per agent; `again=1` asks again. A watching device is refused before this (dispatch.ts): asking starts a
 * program on the PC. Without a list it answers 404, saying why where the user can change it.
 */
export function createAgentModelsHandler(locate: LocateAgentBinary, probe: Probe = probeAgentModels, now: () => number = Date.now) {
  const kept = new Map<string, { models: Listed; until: number }>();
  const probing = new Map<string, Promise<Listed>>();

  function modelsFor(agent: string, again: boolean): Promise<Listed> {
    const pending = probing.get(agent);
    if (pending) return pending;
    const previous = kept.get(agent);
    if (!again && previous !== undefined && previous.until > now()) return Promise.resolve(previous.models);
    const asked = probe(agent, locate).catch((error: unknown) => {
      if (!(error instanceof Error)) throw error;
      console.warn(`agent model probe for ${agent} failed: ${error.message}`);
      return null;
    }).then((models) => {
      kept.set(agent, { models, until: now() + (models === null || typeof models === "string" ? UNLISTED_KEPT_MS : LISTED_KEPT_MS) });
      return models;
    }).finally(() => { probing.delete(agent); });
    probing.set(agent, asked);
    return asked;
  }

  return async (request: Request, url: URL): Promise<Response> => {
    setRequestRoute(AGENT_MODELS_PATH);
    if (request.method !== "GET") {
      return jsonResponse({ error: { code: "method_not_allowed", message: "Use GET." } }, 405, { allow: "GET" });
    }
    const agent = url.searchParams.get("agent");
    if (!agent) return badRequest("missing_agent", "agent query parameter is required");
    const models = await modelsFor(agent, url.searchParams.get("again") === "1");
    const headers = { "cache-control": "no-store" };
    if (models === null) return jsonResponse({ error: { code: "no_model_list", message: "This agent has no model list available." } }, 404, headers);
    if (typeof models === "string") return jsonResponse({ error: { code: AGENT_MODELS_MISSING_CODES[models], message: MISSING_MESSAGES[models] } }, 404, headers);
    return jsonResponse(models, 200, headers);
  };
}
