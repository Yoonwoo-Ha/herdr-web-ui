import type { PaneModelChoice, PaneModelSelection, PaneModelState } from "../../../packages/protocol/pane-model.ts";

/** pi and OmO both use provider/model IDs and list thinking levels per model. */
export function providerModelState(
  via: "pi" | "omo",
  offered: readonly (PaneModelChoice & { levels: readonly string[] })[],
  current: PaneModelSelection,
): PaneModelState {
  const byId = new Map(offered.map((model) => [model.id, model]));
  const models = [...byId.values()].map(({ id, label }) => ({ id, label }));
  const levels = new Set(current.model ? byId.get(current.model)?.levels : []);
  // A model without reasoning lists only "off".
  const efforts = levels.size > 1 ? [...levels].map((id) => ({ id, label: id })) : [];
  return { via, models, efforts, current };
}
