import type { AgentModelChoice } from "../../../../packages/protocol/agent-models.ts";

/** Ask for capabilities only. Never send a prompt, persist a session, run hooks or load MCP servers. */
export const claudeModelRequest = {
  args: ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--no-session-persistence", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}'],
  input: `${JSON.stringify({ type: "control_request", request_id: "ovis-models", request: { subtype: "initialize" } })}\n`,
} as const;

/** One model of Claude's `initialize` answer, as much of it as is read here. */
export interface ClaudeModelInfo {
  value: string;
  resolvedModel?: string;
  displayName?: string;
  description?: string;
  supportedEffortLevels?: string[];
}

/** The name a model is listed by: the head of Claude's description where it names the model ("Opus 5.5 · …"), else its display name. */
export function claudeModelName(model: ClaudeModelInfo, id: string): string {
  const head = model.description?.split(" · ")[0]?.trim();
  const display = model.displayName?.trim();
  return head && display && head.startsWith(display) ? head : display || id;
}

/** The `models` of Claude's answer to `initialize` on stream-json `stdout`, or null where it gave none. */
export function initializeModels(stdout: string): ClaudeModelInfo[] | null {
  for (const line of stdout.split("\n")) {
    let message: unknown;
    try { message = JSON.parse(line); } catch { continue; }
    const answer = message as { type?: unknown; response?: { response?: { models?: unknown } } } | null;
    if (answer?.type !== "control_response") continue;
    const models = answer.response?.response?.models;
    return Array.isArray(models) ? models.flatMap(modelInfo) : null;
  }
  return null;
}

/** One model of Claude's answer with only the fields of the shape read here: a field of another shape is left out, a model without a `value` too. */
function modelInfo(model: unknown): ClaudeModelInfo[] {
  const { value, resolvedModel, displayName, description, supportedEffortLevels } = (model ?? {}) as Record<string, unknown>;
  if (typeof value !== "string" || !value || value.trim() !== value) return [];
  return [{
    value,
    ...typeof resolvedModel === "string" && resolvedModel.trim() === resolvedModel && { resolvedModel },
    ...typeof displayName === "string" && { displayName },
    ...typeof description === "string" && { description },
    ...Array.isArray(supportedEffortLevels) && { supportedEffortLevels: supportedEffortLevels.filter((level): level is string => typeof level === "string") },
  }];
}

/** --model takes the alias. Live /model uses resolvedModel so the transcript can confirm the exact change. */
export function claudeLaunchModels(output: string): AgentModelChoice[] {
  const choices: AgentModelChoice[] = [];
  for (const model of initializeModels(output) ?? []) {
    const id = model.value;
    if (id === "default") continue;
    const efforts = model.supportedEffortLevels?.map((level) => ({ id: level, label: level }));
    choices.push({ id, label: claudeModelName(model, id), ...(efforts && { efforts }) });
  }
  return choices;
}
