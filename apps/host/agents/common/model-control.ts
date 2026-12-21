import { hasModelChoice, type ModelChange, type PaneModelState } from "../../../../packages/protocol/pane-model.ts";

export const AGENT_CHANGED = "The agent in this pane changed: pick again from its list";
export const CHOICE_LOST = "That choice is not one the agent offers now.";

/** Asked right before a change's request goes, where it reaches the agent: false, and nothing goes (pane-control.ts). */
export type MayWrite = () => boolean;

/** A change the agent did not take, or that never reached it; `message` is the user's to read. */
export class ModelChangeFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelChangeFailed";
  }
}

/** A change that went to the agent and that nothing proves: it may be in force, so no one is told it failed. */
export class ModelChangeUnconfirmed extends ModelChangeFailed {
  constructor(message: string) {
    super(message);
    this.name = "ModelChangeUnconfirmed";
  }
}

export type CommandRefusalCode = "busy" | "waiting_human" | "taken_over" | "bad_request" | "unsupported" | "unavailable"
  /** the line went and its answer was lost: it may have been typed */
  | "unconfirmed";

export interface CommandRefusal {
  readonly code: CommandRefusalCode;
  readonly message: string;
}

/**
 * One pane's model and reasoning effort, asked and told as data on the path that reaches its agent beside its terminal
 * TUI (pane-control.ts). `read` is null once the agent offers nothing; `change` throws ModelChangeFailed (ModelChangeUnconfirmed
 * where it may have applied), and what `read` answers after it is the agent's word.
 */
export interface ModelControl {
  read(refresh?: boolean): Promise<PaneModelState | null>;
  change(change: ModelChange): Promise<void>;
}

/** Hide fixed lists, except on the read that confirms a write. A switch can leave no other choice. */
export function selectableModels(control: ModelControl): ModelControl {
  let confirming = false;
  return {
    async read(refresh) {
      const afterChange = confirming;
      confirming = false;
      const state = await control.read(refresh);
      if (!state || afterChange || state.efforts.length || hasModelChoice(state.models, state.current.model)) return state;
      return null;
    },
    async change(change) {
      await control.change(change);
      confirming = true;
    },
  };
}
