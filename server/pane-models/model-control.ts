import type { PaneModelState } from "../../shared/pane-model.ts";

export type ModelChange = { model: string } | { effort: string };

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
 * TUI (terminal-model.ts). `read` is null once the agent offers nothing; `change` throws ModelChangeFailed, and what
 * `read` answers after it is the agent's word.
 */
export interface ModelControl {
  read(): Promise<PaneModelState | null>;
  change(change: ModelChange): Promise<void>;
}
