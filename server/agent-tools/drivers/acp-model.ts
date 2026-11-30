/**
 * An ACP child's model and reasoning effort, as its agent reports them: the session's `select` config options of
 * category `model` and `thought_level` (Claude, Codex, Antigravity and Copilot adapters, recorded in
 * server/agent-tools/fixtures), or the older `models.availableModels` where an agent reports no config options
 * (Gemini CLI). A change goes to the agent as `session/set_config_option` (or `session/set_model` for the older form),
 * and what the client reads from the keeper's log afterwards is the answer.
 */
import type { PaneModelChoice, PaneModelState } from "../../../shared/pane-model.ts";
import { KeeperDisconnected, KeeperRequestError, type KeeperClient } from "../../acp/client.ts";
import { record, text } from "../../acp/messages.ts";
import { ModelChangeFailed, type ModelChange, type ModelControl } from "./driver.ts";

interface SelectOption { id: string; category: string | null; current: string | null; choices: PaneModelChoice[] }

/** A select's options, its groups (ACP `SessionConfigSelectGroup`) flattened. */
function choices(options: unknown): PaneModelChoice[] {
  if (!Array.isArray(options)) return [];
  return options.flatMap((entry): PaneModelChoice[] => {
    const option = record(entry);
    if (Array.isArray(option?.options)) return choices(option.options);
    const id = text(option?.value);
    return id === null ? [] : [{ id, label: text(option?.name) ?? id }];
  });
}

function selectOption(value: unknown): SelectOption | null {
  const option = record(value);
  const id = text(option?.id);
  if (option === null || id === null || (option.type !== undefined && option.type !== "select")) return null;
  return { id, category: text(option.category), current: text(option.currentValue), choices: choices(option.options) };
}

function selects(client: KeeperClient): { model: SelectOption | undefined; effort: SelectOption | undefined } {
  const options = (client.configOptions ?? []).flatMap((option) => selectOption(option) ?? []);
  return { model: options.find((option) => option.category === "model"), effort: options.find((option) => option.category === "thought_level") };
}

const listedModels = (models: readonly unknown[] | null): PaneModelChoice[] => (models ?? []).flatMap((entry): PaneModelChoice[] => {
  const model = record(entry);
  const id = text(model?.modelId);
  return id === null ? [] : [{ id, label: text(model?.name) ?? id }];
});

/** What the child's agent reports, or null while its session is not up or it offers nothing to choose. */
function acpModelState(client: KeeperClient): PaneModelState | null {
  if (!client.connected || client.session === null) return null;
  const { model, effort } = selects(client);
  const models = model?.choices ?? listedModels(client.availableModels);
  const efforts = effort?.choices ?? [];
  if (models.length < 2 && efforts.length === 0) return null;
  return { via: "acp", models, efforts, current: { model: model ? model.current : client.model, effort: effort?.current ?? null } };
}

/** Sends the change to the agent; rejects with its error (KeeperRequestError) or when the keeper is gone (KeeperDisconnected). */
async function changeAcpModel(client: KeeperClient, change: ModelChange): Promise<void> {
  const sessionId = client.session;
  const { model, effort } = selects(client);
  if ("model" in change) {
    if (model) await client.request("session/set_config_option", { sessionId, configId: model.id, value: change.model });
    else await client.request("session/set_model", { sessionId, modelId: change.model });
    return;
  }
  if (effort) await client.request("session/set_config_option", { sessionId, configId: effort.id, value: change.effort });
}

/** The model controls of the ACP child `client` drives: the agent's refusal, or a keeper that is gone, fails the change. */
export function acpModelControl(client: KeeperClient): ModelControl {
  return {
    read: async () => acpModelState(client),
    change: (change) => changeAcpModel(client, change).catch((error: unknown) => {
      if (error instanceof KeeperRequestError) throw new ModelChangeFailed(error.message);
      if (error instanceof KeeperDisconnected) throw new ModelChangeFailed("The agent's session is not reachable now");
      throw error;
    }),
  };
}
