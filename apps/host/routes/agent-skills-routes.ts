/**
 * GET /api/agent-skills: the skills this Ovis installs for coding agents, and each copy's state (Settings → Agents).
 * POST with { action: "install" | "remove" } installs or removes them (apps/host/services/agent-skills.ts). A watching
 * device's POST is refused before it gets here (permission-manager.ts).
 */
import type { AgentSkillsChange, AgentSkillsResponse } from "../../../packages/protocol/agent-skills.ts";
import { agentSkillsStatus, installAgentSkills, removeAgentSkills, type AgentSkillPlaces } from "../services/agent-skills.ts";
import { clearCommandsCache } from "../panes/commands.ts";
import { badRequest, jsonResponse, readJsonObject, setRequestRoute } from "../platform/http.ts";

export const AGENT_SKILLS_PATH = "/api/agent-skills";

export async function handleAgentSkillsRequest(request: Request, pathname: string, places: () => AgentSkillPlaces): Promise<Response | null> {
  if (pathname !== AGENT_SKILLS_PATH) return null;
  setRequestRoute(pathname);
  if (request.method === "GET") return jsonResponse(agentSkillsStatus(places()) satisfies AgentSkillsResponse);
  if (request.method !== "POST") return badRequest("method_not_allowed", "use GET or POST");
  const body = await readJsonObject<Partial<AgentSkillsChange>>(request);
  if (body instanceof Response) return body;
  if (body.action !== "install" && body.action !== "remove") return badRequest("invalid_action", "action is install or remove");
  try {
    return jsonResponse(body.action === "install" ? installAgentSkills(places(), { automatic: false }) : removeAgentSkills(places()));
  } catch (error) {
    return jsonResponse({ error: { code: "agent_skills_unwritable", message: error instanceof Error ? error.message : String(error) } }, 500);
  } finally {
    clearCommandsCache();
  }
}
