import type { Json, JsonObject } from "../../../../../packages/fap-link/link.ts";
import type { PaneModelChoice } from "../../../../../packages/protocol/pane-model.ts";

export interface InitialFapThreadConfig {
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly availableModels?: readonly string[] | undefined;
  readonly availableReasoning?: readonly string[] | undefined;
}

export interface FapConfigState {
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly availableModels: readonly string[];
  readonly availableReasoning: readonly string[];
  readonly modelLabels: ReadonlyMap<string, string>;
  /** Each field can change and return to its earlier value before a request settles. */
  readonly revision: Readonly<Record<ConfigField, number>>;
}

export type ConfigField = "model" | "reasoning";

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

/** Both models and config events can list strings or labeled choices. Never send a display name in place of an ID. */
export function fapChoices(raw: unknown): PaneModelChoice[] {
  if (!Array.isArray(raw)) return [];
  const choices: PaneModelChoice[] = [];
  for (const entry of raw) {
    const item = typeof entry === "string" ? { id: entry } : entry;
    if (!item || typeof item !== "object") continue;
    const id = text(item.value ?? item.id ?? item.model ?? item.name);
    if (!id) continue;
    const label = text(item.label ?? item.displayName ?? item.display_name ?? item.name) ?? id;
    choices.push({ id, label });
  }
  return choices;
}

function selectedFirst(value: string | undefined, choices: readonly string[]): string[] {
  return [...new Set(value ? [value, ...choices] : choices)];
}

export function initialConfig(initial?: InitialFapThreadConfig): FapConfigState {
  const model = text(initial?.model);
  const reasoning = text(initial?.reasoning);
  return {
    model, reasoning,
    availableModels: selectedFirst(model, fapChoices(initial?.availableModels).map(({ id }) => id)),
    availableReasoning: selectedFirst(reasoning, fapChoices(initial?.availableReasoning ?? ["low", "medium", "high"]).map(({ id }) => id)),
    modelLabels: new Map(),
    revision: { model: 0, reasoning: 0 },
  };
}

export function selectConfig(config: FapConfigState, field: ConfigField, value: string): FapConfigState {
  if (config[field] === value) return config;
  const revision = { ...config.revision, [field]: config.revision[field] + 1 };
  if (field === "model") return { ...config, revision, model: value, availableModels: selectedFirst(value, config.availableModels) };
  return { ...config, revision, reasoning: value, availableReasoning: selectedFirst(value, config.availableReasoning) };
}

export function mergeModels(config: FapConfigState, choices: readonly PaneModelChoice[]): FapConfigState {
  const modelLabels = new Map(config.modelLabels);
  for (const { id, label } of choices) if (label !== id) modelLabels.set(id, label);
  return { ...config, modelLabels, availableModels: selectedFirst(config.model, [...config.availableModels, ...choices.map(({ id }) => id)]) };
}

export function mergeConfigOptions(current: FapConfigState, options: readonly Json[]): FapConfigState {
  let config = current;
  for (const item of options) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as JsonObject;
    const key = text(row["id"] ?? row["key"] ?? row["name"] ?? row["category"])?.toLowerCase();
    if (!key) continue;
    const value = text(row["currentValue"] ?? row["current_value"] ?? row["value"] ?? row["current"]);
    const raw = row["options"] ?? row["values"] ?? row["choices"];
    if (key === "model" || key === "models") {
      if (value) config = selectConfig(config, "model", value);
      config = mergeModels(config, fapChoices(raw));
    } else if (["reasoning", "reasoning_effort", "thinking", "thinking_level"].includes(key)) {
      // A model's own levels supersede the initial fallback and the previous model's levels.
      if (value) config = selectConfig(config, "reasoning", value);
      if (Array.isArray(raw)) {
        const levels = fapChoices(raw).map(({ id }) => id);
        config = { ...config, availableReasoning: selectedFirst(config.reasoning, levels) };
      }
    }
  }
  return config;
}
