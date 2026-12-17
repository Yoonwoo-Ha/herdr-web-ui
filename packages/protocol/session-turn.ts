/**
 * What became of one send, told to the browser that sent it (feature "task-receipts"). `request_id` is the submit's
 * `command_key`: it names the send, not the pane, the socket's request number or the agent's turn.
 *
 * `sent`: the PC has the request and has not answered it yet. `accepted`: it typed the message, or keeps it queued
 * or held. `started`: the agent took it as the turn `turn_id` (Codex on its own server; no other agent names one yet).
 * Then how it ended: `finished`, `failed` or `cancelled` as the agent said of that turn, or `cancelled` for a queued
 * message discarded before it went. `failed` with no `accepted_at` is a refusal: nothing was typed. `outcome_unknown`:
 * the PC cannot say, because the agent names no turn, its end was not told, a write went unconfirmed, or the PC does
 * not know the request (never received, forgotten, or restarted since). It is never a guess at success.
 * The times are the PC's clock, in milliseconds.
 */
export type TaskOutcome = "finished" | "failed" | "cancelled" | "outcome_unknown";
export interface TaskReceipt {
  readonly type: "task-receipt";
  readonly pane_id: string;
  readonly request_id: string;
  readonly state: "sent" | "accepted" | "started" | TaskOutcome;
  readonly turn_id?: string;
  readonly accepted_at?: number;
  readonly started_at?: number;
  readonly reported_at?: number;
}
