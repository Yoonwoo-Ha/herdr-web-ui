/**
 * GET /api/agent-catalog: every agent Ovis can install, with this PC's own official command for each
 * and whether it is installed here, at which version (apps/host/panes/agent-catalog-detect.ts). Read only:
 * nothing here installs, updates or signs in. The dispatcher in index.ts runs the access gate first.
 */
import { AGENT_CATALOG, catalogPlatform, catalogRow, type AgentCatalogResponse, type AgentInstallState, type CatalogPlatform } from "../../../packages/protocol/agent-catalog.ts";
import { knownUsageProviders } from "../../../packages/protocol/usage.ts";
import type { AgentDetector } from "../panes/agent-catalog-detect.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";

const UNKNOWN = { installed: null, binary: null, on_path: null, version: null, version_error: null, meets_min_version: null } as const;
const OTHER_MACHINE = "Ovis cannot tell what this machine has installed: install agents from a terminal on it.";

export async function agentCatalogFor(platform: CatalogPlatform | null, detector: AgentDetector): Promise<AgentCatalogResponse> {
  return catalogOf(platform, detector, await Promise.all(AGENT_CATALOG.map((entry) => detector.state(entry, platform))));
}

function catalogOf(platform: CatalogPlatform | null, detector: AgentDetector, states: readonly AgentInstallState[]): AgentCatalogResponse {
  const agents = AGENT_CATALOG.map((entry, i) => catalogRow(entry, platform, states[i]!));
  const problem = detector.pathProblem();
  return problem === null ? { platform, agents } : { platform, agents, path_problem: problem };
}

/**
 * `readOnly`: a watching device's request, and `looks` false one of its own PC for it (machine-proxy.ts). It reads what is
 * known already, unknown where nobody who drives this PC had it looked at: no agent and no shell is run for it.
 * Only devices that may install agents can see installer terminals.
 */
export async function handleAgentCatalogRequest(request: Request, pathname: string, detector: AgentDetector, platform = catalogPlatform(process.platform), readOnly = false, looks = !readOnly, begun?: () => Promise<AgentCatalogResponse["installs"]>): Promise<Response | null> {
  if (pathname !== "/api/agent-catalog") return null;
  setRequestRoute(pathname);
  if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
  try {
    const { searchParams } = new URL(request.url);
    // Check the terminals first so a completed install is followed by a fresh executable check.
    const installs = !readOnly && looks && hcMachine() === null ? await begun?.().catch(() => undefined) : undefined;
    const catalog: AgentCatalogResponse = hcMachine() !== null
      ? { platform: null, agents: AGENT_CATALOG.map((entry) => ({ ...catalogRow(entry, null, { ...UNKNOWN }), no_install: OTHER_MACHINE })) }
      : !looks ? catalogOf(platform, detector, AGENT_CATALOG.map((entry) => detector.found(entry) ?? { ...UNKNOWN }))
      : await (searchParams.get("recheck") === "1" ? detector.refreshPath() : Promise.resolve()).then(() => agentCatalogFor(platform, detector));
    const known = knownUsageProviders(searchParams);
    const agents = catalog.agents.map((agent) => {
      const signIn = agent.sign_in;
      return signIn?.provider == null || known.has(signIn.provider) ? agent : { ...agent, sign_in: { ...signIn, provider: null } };
    });
    return jsonResponse({ ...catalog, agents, installs }, 200, { "cache-control": "no-store" });
  } catch (error) {
    return errorResponse(error);
  }
}
