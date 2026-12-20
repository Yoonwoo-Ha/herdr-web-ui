/**
 * The composer's model switch (GET and POST /api/pane/model): the models and reasoning efforts the agent in a pane
 * reports it can run, and the ones it runs now, read from the agent itself. Only a pane with a data path to its agent
 * answers: a Codex on the server Ovis started for it (model/list and thread settings), an OmO terminal (its control
 * socket), a pi terminal with the web UI's pi extension (its local socket, `/v2/model`), and a Claude Code or an
 * Antigravity terminal on this PC's herdr-core (its own `/model` and `/effort`, typed at rest and confirmed from what
 * it reports back: Claude Code's transcript, Antigravity's status row). Every other pane answers 404
 * `no_model_control`, or `model_in_terminal` with the reason as its message where the agent's own terminal is the
 * place to pick (omp, Copilot), and its pill stays display-only.
 */

export type PaneModelVia = "codex" | "omo" | "claude" | "pi" | "agy";

/** One model or effort the agent offers, by the id it takes and the name it gives it. */
export interface PaneModelChoice {
  id: string;
  label: string;
}

/** A reasoning effort the agent offers. `default` marks the one it names as its model's own: only a Codex server does. */
export interface PaneModelEffort extends PaneModelChoice {
  default?: true;
}

/** What the agent says it runs, by the choices' ids: null where it names none. */
export interface PaneModelSelection {
  model: string | null;
  effort: string | null;
}

/** GET /api/pane/model?pane_id= */
export interface PaneModelState {
  via: PaneModelVia;
  /** Echo this opaque identifier with a pick so it only reaches the session and control that offered it. */
  binding?: string;
  /** the models the agent offers; empty when it lets none be chosen */
  models: PaneModelChoice[];
  /** the reasoning efforts the current model offers; empty when it has none to choose */
  efforts: PaneModelEffort[];
  current: PaneModelSelection;
}

/** A single choice. The agent decides which efforts the new model supports. */
export type ModelChange = { model: string } | { effort: string };

/** POST /api/pane/model */
export type PaneModelChange = { pane_id: string; binding?: string } & ModelChange;

/**
 * The answer to a POST: the state read back from the agent after the change. `applied` is false when the agent took
 * the request but reports something else than what was asked (it clamped or ignored it).
 */
export interface PaneModelChanged extends PaneModelState {
  applied: boolean;
}

/** A lone offered model is still a choice if the agent runs a different, unlisted model. */
export function hasModelChoice(models: readonly PaneModelChoice[], current: string | null): boolean {
  return models.length > 1 || (models.length === 1 && current !== null && models[0]!.id !== current);
}

export function offersChange(state: PaneModelState, change: ModelChange): boolean {
  return "model" in change ? state.models.some(({ id }) => id === change.model) : state.efforts.some(({ id }) => id === change.effort);
}

export function changeApplied(state: PaneModelState, change: ModelChange): boolean {
  return "model" in change ? state.current.model === change.model : state.current.effort === change.effort;
}
