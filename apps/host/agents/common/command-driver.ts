import type { TaskOutcome } from "../../../../packages/protocol/session-turn.ts";

export type CommandDataRoute = { agent: "opencode"; kind: "compact" } | { agent: "opencode"; kind: "command"; name: string; text: string }
  | { agent: "codex"; kind: "plan" } | { agent: "omo"; kind: "effort"; level: string };

/** A command sent by data: when it went, and whether the answer itself shows it ran (an OpenCode command's callback, Codex's settings, OmO's control answer). */
export interface DataSent { at: number; ran: boolean }

/** The agent's own id for the turn a message became, and how that turn ended: `outcome_unknown` where the agent did not say. */
export interface HarnessTask { readonly id: string; readonly outcome: Promise<TaskOutcome> }

/**
 * What became of a plain chat message at Codex's own server: taken as a turn of the pane's thread (`at`: when it went;
 * `task`: that turn), or not sent, as that thread runs a turn. `over`: that turn's end, as the server tells it (ServedTurn).
 */
export type TextSent = { readonly turn: "started"; readonly at: number; readonly over: Promise<boolean>; readonly task?: HarnessTask }
  | { readonly turn: "running"; readonly over: Promise<boolean> };

/**
 * A message whose last word is an `@file` mention leaves the agent's file suggestions open over
 * it, and the Enter after the paste takes the suggestion instead of sending: the message stays in
 * the input box (Claude Code 2.1.295, #404). A space after the mention closes them first; a
 * payload already in bracketed-paste markers gets it inside them.
 */
export const closeMention = (text: string): string => {
  const open = text.startsWith("\u001b[200~") ? "\u001b[200~" : "";
  const close = open && text.endsWith("\u001b[201~") ? "\u001b[201~" : "";
  const body = text.slice(open.length, text.length - close.length);
  return /(?:^|\s)@\S+$/.test(body) ? `${open}${body} ${close}` : text;
};
