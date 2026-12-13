import type { AgentModels, AgentModelsMissing } from "../../../packages/protocol/agent-models.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { hcMachine } from "../herdr-core/runtime.ts";

/**
 * The models an installed agent lists, asked without opening a session, so nothing is left in the agent's own state:
 * Codex through its app server's `model/list`, others through their CLI's own model list (agent-model-cli.ts). Each runs
 * from the user's home folder (a folder of its own would be recorded by a CLI that remembers where it ran), within
 * AGENT_MODEL_PROBE_MS, its process group killed after. Not on Windows, where an npm shim and its children cannot be run
 * and stopped this way. `locate` finds a binary as the agent catalog does (login shell PATH, install folders). An agent
 * that is not found, or whose CLI fails or lists nothing while asking for a sign-in, answers why (AgentModelsMissing).
 */
export const AGENT_MODEL_PROBE_MS = 15_000;

export type LocateAgentBinary = (agent: string, binary: string) => Promise<string | null>;

export async function probeAgentModels(agent: string, locate: LocateAgentBinary): Promise<AgentModels | AgentModelsMissing | null> {
  // A core that serves another machine runs its agents there. This PC's binaries would answer for the wrong one.
  if (process.platform === "win32" || hcMachine() !== null) return null;
  const probe = agentDriver(agent).models;
  if (!probe) return null;
  const signal = AbortSignal.timeout(AGENT_MODEL_PROBE_MS);
  const executable = await locate(agent, probe.binary);
  return executable === null ? "not_installed" : probe.read(executable, signal);
}
