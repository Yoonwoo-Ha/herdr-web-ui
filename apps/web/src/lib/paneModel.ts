import { hasModelChoice, type ModelChange, type PaneModelChoice, type PaneModelSelection, type PaneModelState } from "../../../../packages/protocol/pane-model.ts";

export type ModelPart = keyof PaneModelSelection;

export function offersPart(state: PaneModelState | null, part: ModelPart): boolean {
  if (!state) return false;
  return part === "effort" ? state.efforts.length > 1 : hasModelChoice(state.models, state.current.model);
}

/** The current model may be outside the list, for example after narrowing pi's provider scope. */
export function listedModels(state: PaneModelState): readonly PaneModelChoice[] {
  const running = state.current.model;
  if (running === null || state.models.some((choice) => choice.id === running)) return state.models;
  return [{ id: running, label: running }, ...state.models];
}

/** Agy reports a display name in its status line. Only a unique match can stand in for the ID. */
function listedAs(reported: string, offered: readonly PaneModelChoice[]): string {
  if (offered.some((choice) => choice.id === reported)) return reported;
  const named = offered.filter((choice) => choice.label === reported);
  return named.length === 1 ? named[0]!.id : reported;
}

/** Keep an acknowledged change until the transcript catches up. An effort-only pick does not rename a model. */
export function confirmedSelection(after: PaneModelState, wanted: ModelChange, previous: PaneModelSelection | null): PaneModelSelection {
  let model = after.current.model;
  // A pi or OmO transcript omits exactly one provider. The rest of the ID can itself contain slashes.
  if (model && (after.via === "pi" || after.via === "omo")) model = model.slice(model.indexOf("/") + 1);
  if ("effort" in wanted && !previous?.model) model = null;
  else if ("effort" in wanted && model === null) model = previous?.model ?? null;
  return { model, effort: after.current.effort };
}

export function shownSelection(state: PaneModelState | null, report: PaneModelSelection, confirmed: PaneModelSelection | null): PaneModelSelection {
  const model = report.model === null ? state?.current.model ?? null : listedAs(report.model, state?.models ?? []);
  if (!confirmed) return { model, effort: report.effort ?? state?.current.effort ?? null };
  const same = model !== null && confirmed.model?.endsWith(`/${model}`);
  return { model: same ? model : confirmed.model ?? model, effort: confirmed.effort };
}
