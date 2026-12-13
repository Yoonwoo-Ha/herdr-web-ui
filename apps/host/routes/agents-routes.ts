/**
 * GET /api/agents: the agent kinds this PC can start, with display labels: herdr's agent manifests,
 * Oh My Pi and Claude Code on herdr, and the shell-started agents this server finds (shell-agents.ts).
 * The dispatcher in index.ts runs the access gate first.
 */
import type { AgentController } from "../core/index.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";

export async function handleAgentsRequest(request: Request, pathname: string, agents: AgentController, has: (kind: string) => Promise<boolean>): Promise<Response | null> {
  if (pathname !== "/api/agents") return null;
  setRequestRoute(pathname);
  if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
  try {
    return jsonResponse({ agents: await agents.available(has) });
  } catch (error) {
    return errorResponse(error);
  }
}
