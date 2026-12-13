import type { PaneModelState } from "../../../../packages/protocol/pane-model.ts";

export type ModelChange = { model: string } | { effort: string };

export function offersChange(state: PaneModelState, change: ModelChange): boolean {
  return "model" in change ? state.models.some(({ id }) => id === change.model) : state.efforts.some(({ id }) => id === change.effort);
}

export const AGENT_CHANGED = "The agent in this pane changed: pick again from its list";
export const CHOICE_LOST = "That choice is not one the agent offers now.";

/** Asked right before a change's request goes, where it reaches the agent: false, and nothing goes (pane-control.ts). */
export type MayWrite = () => boolean;

/** A change the agent did not take, or that may not have reached it; `message` is the user's to read. */
export class ModelChangeFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelChangeFailed";
  }
}

export type CommandRefusalCode = "busy" | "waiting_human" | "taken_over" | "bad_request" | "unsupported" | "unavailable";

export interface CommandRefusal {
  readonly code: CommandRefusalCode;
  readonly message: string;
}

/**
 * One pane's model and reasoning effort, asked and told as data on the path that reaches its agent beside its terminal
 * TUI (pane-control.ts). `read` is null once the agent offers nothing; `change` throws ModelChangeFailed, and what
 * `read` answers after it is the agent's word.
 */
export interface ModelControl {
  read(refresh?: boolean): Promise<PaneModelState | null>;
  change(change: ModelChange): Promise<void>;
}
