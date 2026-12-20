import type { AgentModels } from "../../../../packages/protocol/agent-models.ts";
import type { PaneModelEffort } from "../../../../packages/protocol/pane-model.ts";
import { launchCapabilities, launchChoiceFault, modelSuggestions } from "./agentLaunchMode.ts";
import { modelOptions } from "./modelName.ts";

/** Discovery can narrow the CLI's supported levels, never add flags the launcher does not accept. */
export function launchCatalog(agent: string, list: AgentModels | null) {
  const models = (list?.models ?? []).filter(({ id }) => id && id.trim() === id && launchChoiceFault(agent, { model: id }) === null);
  const options = modelOptions(models.length ? models : modelSuggestions(agent).map((id) => ({
    id, label: id.charAt(0).toUpperCase() + id.slice(1),
  })));
  const allowed = launchCapabilities(agent).efforts;
  const fallback = allowed.map((id) => ({ id, label: id }));
  function effortsFor(model: string): PaneModelEffort[] {
    const reported = models.find((choice) => choice.id === model.trim())?.efforts ?? (list?.efforts?.length ? list.efforts : null);
    if (!reported) return fallback;
    const byId = new Map(reported.map((level) => [level.id, level]));
    return allowed.flatMap((id) => byId.get(id) ?? []);
  }
  return { options, effortsFor };
}
