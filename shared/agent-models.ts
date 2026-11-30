import type { PaneModelEffort } from "./pane-model.ts";

export const AGENT_MODELS_PATH = "/api/agents/models";

export interface AgentModelChoice {
  id: string;
  label: string;
  /** Per-model efforts, when the agent reports them (Codex). */
  efforts?: PaneModelEffort[];
}

export interface AgentModels {
  models: AgentModelChoice[];
  /** Agent-wide effort choices (ACP thought_level), empty when none are offered. */
  efforts: PaneModelEffort[];
}
