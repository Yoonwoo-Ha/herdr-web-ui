import { hasOngoingWork } from "../../../../packages/protocol/agent-status.ts";
import { useEffect } from "react";
import { finalAnswerIndex } from "../lib/panePresentation.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import type { ChatViewScope } from "./chatViewScope.ts";

/** The newest final answer ChatView reads out to a screen reader once it lands, a reply at a time. */
export function useReplyAnnouncement({
  canAnnounce, lastAnnounced, older, replyAnnouncement, replyRead, rowSlots, setReplyAnnouncement, state,
  timelineScope, turnsRead, workStatus
}: Pick<ChatViewScope, "canAnnounce" | "lastAnnounced" | "older" | "replyAnnouncement" | "replyRead" | "rowSlots" | "setReplyAnnouncement" | "state" | "timelineScope" | "turnsRead" | "workStatus">): string | null {
  // Use the latest transcript page and its stable row slots, not the mounted rows or paged history.
  const answerIndex = finalAnswerIndex({ source: state.conversationSource, turns: state.turns });
  const answerKey = answerIndex < 0 ? null : rowSlots[older.length + answerIndex]?.key ?? null;
  useEffect(() => {
    if (!canAnnounce) {
      lastAnnounced.current = null;
      setReplyAnnouncement(null);
      return;
    }
    // A cached render is not the opening baseline. A temporary read error is not a new opening.
    if (!replyRead || !turnsRead) return;
    const working = hasOngoingWork(workStatus);
    const previous = lastAnnounced.current;
    if (previous?.scope !== timelineScope) {
      lastAnnounced.current = { scope: timelineScope, key: working ? null : answerKey };
      setReplyAnnouncement(null);
      return;
    }
    if (working || answerKey === null || answerKey === previous.key) return;
    lastAnnounced.current = { scope: timelineScope, key: answerKey };
    const text = state.turns[answerIndex]?.parts
      .flatMap((part) => part.kind === "text" && part.phase === "final_answer" ? [part.text.trim()] : []).join(" ") ?? "";
    const limit = 300;
    setReplyAnnouncement({ scope: timelineScope, key: answerKey, text: text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text });
  }, [answerIndex, answerKey, canAnnounce, replyRead, state.turns, timelineScope, turnsRead, workStatus]);
  const replyWords = useAnnouncedText(canAnnounce && replyAnnouncement?.scope === timelineScope ? replyAnnouncement.text : null);
  return replyWords;
}
