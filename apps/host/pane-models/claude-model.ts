/**
 * Claude Code's model and effort in a terminal. Claude takes no change as data, so a change is its own `/model <id>` or
 * `/effort <level>` (typed-model.ts), and it counts only once Claude wrote it back: the model and effort the transcript
 * reader takes from Claude's own answer to the command (conversation-metadata.ts claudeSetting). Recorded on Claude
 * Code 2.1.330 in apps/host/fixtures/claude-model-2.1.330.jsonl, a refusal ("model not changed") included.
 *
 * What it offers is Claude's own list: the `models` of its SDK `initialize` answer
 * (apps/host/fixtures/claude-initialize-2.1.330.json), asked of a headless Claude that sends no prompt and saves no
 * session, with every hook and MCP server of the user's off (each of them ran otherwise, measured), in the home folder,
 * through hc as Ovis starts every agent. Each model there is named by the id the transcript reports (`resolvedModel`),
 * which is the choice's id here and what `/model` is given: an alias may name another model in a pane started with
 * other settings, an id names one. Claude's `default` is left out: it runs a model the list names again, and its answer
 * ("Default (recommended)") names no model to confirm.
 */
import type { PaneModelChoice } from "../../../packages/protocol/pane-model.ts";
import type { ModelControl } from "../agents/common/model-control.ts";
import { askCli, keptList, typedModelControl, type TypedModelSources } from "./typed-model.ts";

/** One model of Claude's `initialize` answer, as much of it as is read here. */
export interface ClaudeModelInfo {
  value: string;
  resolvedModel?: string;
  displayName?: string;
  description?: string;
  supportedEffortLevels?: string[];
}

/** The name a model is listed by: the head of Claude's description where it names the model ("Opus 5.5 · …"), else its display name. */
function nameOf(model: ClaudeModelInfo, id: string): string {
  const head = model.description?.split(" · ")[0]?.trim();
  const display = model.displayName?.trim();
  return head && display && head.startsWith(display) ? head : display || id;
}

/** The choices of Claude's list, each by the id the transcript reports, with its levels. */
export function claudeChoices(listed: readonly ClaudeModelInfo[]): Map<string, { choice: PaneModelChoice; levels: readonly string[] }> {
  const choices = new Map<string, { choice: PaneModelChoice; levels: readonly string[] }>();
  for (const model of listed) {
    const id = model.resolvedModel;
    if (model.value === "default" || !id || choices.has(id)) continue;
    choices.set(id, { choice: { id, label: nameOf(model, id) }, levels: model.supportedEffortLevels ?? [] });
  }
  return choices;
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
  if (typeof value !== "string") return [];
  return [{
    value,
    ...typeof resolvedModel === "string" && { resolvedModel },
    ...typeof displayName === "string" && { displayName },
    ...typeof description === "string" && { description },
    ...Array.isArray(supportedEffortLevels) && { supportedEffortLevels: supportedEffortLevels.filter((level): level is string => typeof level === "string") },
  }];
}

async function askClaude(): Promise<ClaudeModelInfo[] | null> {
  const request = `${JSON.stringify({ type: "control_request", request_id: "ovis-models", request: { subtype: "initialize" } })}\n`;
  const answer = await askCli(["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
    "--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true })], request);
  return answer === null ? null : initializeModels(answer);
}

const kept = keptList(askClaude);
/** Claude's list, asked once and kept a while (typed-model.ts keptList). */
export function claudeModelList(now?: number, ask?: typeof askClaude): Promise<ClaudeModelInfo[] | null> {
  return kept(now, ask);
}

/**
 * `reported`: the model and effort the pane's transcript reports now. `confirm`: answers Claude's confirmation of a
 * switch through its prompt card (prompt.ts confirmClaudeModelSwitch).
 */
export interface ClaudeModelSources extends Pick<TypedModelSources, "reported" | "type" | "confirm" | "confirmMs"> {
  /** Claude's list of models (claudeModelList) */
  offered(): Promise<readonly ClaudeModelInfo[] | null>;
}

/** The model controls of the Claude Code in a terminal pane, from its sources: a model is typed by its id. */
export function claudeModelControl(sources: ClaudeModelSources): ModelControl {
  return typedModelControl({
    ...sources, via: "claude", agent: "Claude Code", unread: "Claude Code's conversation could not be read: pick again in a moment",
    offered: async () => {
      const listed = await sources.offered();
      return listed === null ? null : claudeChoices(listed);
    },
  });
}
