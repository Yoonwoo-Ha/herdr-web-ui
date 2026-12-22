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
import { claudeModelName, claudeModelRequest, initializeModels, type ClaudeModelInfo } from "../agents/claude/claude-models.ts";
import type { ModelControl } from "../agents/common/model-control.ts";
import { claudeProgram } from "../agents/claude/claude-program.ts";
import { askCli, keptList, typedModelControl, type TypedChoice, type TypedModelSources } from "./typed-model.ts";

/** The choices of Claude's list, each by the id the transcript reports, with its levels. */
export function claudeChoices(listed: readonly ClaudeModelInfo[]): Map<string, TypedChoice> {
  const choices = new Map<string, TypedChoice>();
  for (const model of listed) {
    const id = model.resolvedModel;
    if (model.value === "default" || !id || choices.has(id)) continue;
    choices.set(id, { choice: { id, label: claudeModelName(model, id) }, levels: model.supportedEffortLevels ?? [] });
  }
  return choices;
}

async function askClaude(): Promise<ClaudeModelInfo[] | null> {
  const answer = await askCli([await claudeProgram() ?? "claude", ...claudeModelRequest.args.slice(1)], claudeModelRequest.input);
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
export interface ClaudeModelSources extends Pick<TypedModelSources, "reported" | "type" | "refusal" | "confirm" | "confirmMs"> {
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
