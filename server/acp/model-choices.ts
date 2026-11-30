import type { PaneModelChoice } from "../../shared/pane-model.ts";
import { record, text } from "./messages.ts";

interface SelectOption {
  readonly id: string;
  readonly category: string | null;
  readonly current: string | null;
  readonly choices: PaneModelChoice[];
}

/** A select's options, its groups (ACP `SessionConfigSelectGroup`) flattened. */
export function choices(options: unknown): PaneModelChoice[] {
  if (!Array.isArray(options)) return [];
  return options.flatMap((entry): PaneModelChoice[] => {
    const option = record(entry);
    if (Array.isArray(option?.options)) return choices(option.options);
    const id = text(option?.value);
    return id === null ? [] : [{ id, label: text(option?.name) ?? id }];
  });
}

export function selectOption(value: unknown): SelectOption | null {
  const option = record(value);
  const id = text(option?.id);
  if (option === null || id === null || (option.type !== undefined && option.type !== "select")) return null;
  return { id, category: text(option.category), current: text(option.currentValue), choices: choices(option.options) };
}

export function modelSelects(configOptions: readonly unknown[] | null): { model: SelectOption | undefined; effort: SelectOption | undefined } {
  const options = (configOptions ?? []).flatMap((option) => selectOption(option) ?? []);
  return { model: options.find((option) => option.category === "model"), effort: options.find((option) => option.category === "thought_level") };
}

export function listedModels(models: readonly unknown[] | null): PaneModelChoice[] {
  return (models ?? []).flatMap((entry): PaneModelChoice[] => {
    const model = record(entry);
    const id = text(model?.modelId);
    return id === null ? [] : [{ id, label: text(model?.name) ?? id }];
  });
}
