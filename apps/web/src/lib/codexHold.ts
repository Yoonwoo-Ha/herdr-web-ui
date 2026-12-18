import type { CodexHold, ConversationResponse } from "../../../../packages/protocol/conversation.ts";

/**
 * local patch 29: how long, at most, one run of held answers keeps a Codex conversation shown. Each answer must say
 * again that it may be kept (codex_hold); this only ends a run that would otherwise never end.
 */
export const CODEX_HOLD_MAX_MS = 10 * 60_000;

/**
 * Whether the chat keeps showing the Codex conversation it read last (`shown`) for an answer that found none
 * (`answer`): the server says the same Codex process is still in front of that same conversation, for a passing
 * reason, and the run of such answers began (`since`) less than CODEX_HOLD_MAX_MS ago. Null: it does not.
 */
export function codexHeld(shown: Pick<ConversationResponse, "source" | "history_id"> | null, answer: ConversationResponse,
  since: number | null, now: number): CodexHold["why"] | null {
  const hold = answer.codex_hold;
  if (answer.source !== "scrollback" || hold === undefined || shown === null) return null;
  if (shown.source !== "codex-transcript" || shown.history_id === undefined || shown.history_id !== hold.history_id) return null;
  return since !== null && now - since >= CODEX_HOLD_MAX_MS ? null : hold.why;
}
