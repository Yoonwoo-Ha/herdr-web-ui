import type { PaneModelEffort } from "./pane-model.ts";

export const AGENT_MODELS_PATH = "/api/agents/models";

export interface AgentModelChoice {
  id: string;
  label: string;
  /** Per-model efforts, when the agent reports them (Codex). */
  efforts?: PaneModelEffort[];
}

/**
 * Why there is no list where the user can change that: the agent is not installed on the PC, or its CLI asks for a
 * sign-in first. GET /api/agents/models answers 404 with `agent_not_installed` or `agent_signed_out`, else `no_model_list`.
 */
export type AgentModelsMissing = "not_installed" | "signed_out";
export const AGENT_MODELS_MISSING_CODES: Readonly<Record<AgentModelsMissing, string>> = {
  not_installed: "agent_not_installed",
  signed_out: "agent_signed_out",
};

export interface AgentModels {
  models: AgentModelChoice[];
  /** Agent-wide effort choices (ACP thought_level), empty when none are offered. */
  efforts: PaneModelEffort[];
}
