import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { codexSelectionCurrent } from "../agents/codex/codex-send.ts";
import { claudeSelectionCurrent } from "../agents/claude/claude-selection.ts";

/** A hook or app-server event can supersede the last pane read while an action waits. */
export function selectionCurrent(pane: Pick<HerdrPane, "pane_id" | "agent_session">): boolean {
  return codexSelectionCurrent(pane) && claudeSelectionCurrent(pane);
}
