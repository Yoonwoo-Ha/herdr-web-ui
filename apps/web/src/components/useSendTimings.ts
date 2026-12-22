import { useLayoutEffect, useRef } from "react";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { paneCovered } from "../lib/panePresentation.ts";
import { pendingMessages, type PendingMessageView } from "../lib/pendingMessages.ts";
import { settleWaitingSends, shownRow, type WaitingPage } from "../lib/sentWaiting.ts";
import type { ChatViewScope } from "./chatViewScope.ts";

/** Times each send this browser made until its message is on the screen, as a waiting bubble or as its turn. */
export function useSendTimings({
  active, away, connected, covered, machineId, paneId, pendingRows, scroller, sentWaiting, settledSends, state, timelineRows, turns, turnsRead, visible,
  waitKey
}: { pendingRows: readonly PendingMessageView[]; turns: readonly ConversationTurn[] } & Pick<ChatViewScope, "active" | "away" | "connected" | "covered" | "machineId" | "paneId" | "scroller" | "sentWaiting" | "settledSends" | "state" | "timelineRows" | "turnsRead" | "visible" | "waitKey">): void {
  const immutablePage = useRef<WaitingPage | null>(null);
  useLayoutEffect(() => {
    settledSends.current = settleWaitingSends(waitKey, state.turns, Date.now(), turnsRead, state.conversationSource, immutablePage);
  }, [sentWaiting, state.conversationSource, state.turns, turnsRead, waitKey]);
  const readFor = useRef(waitKey);
  // one at a time: the next goes as the rows change
  useLayoutEffect(() => {
    // another pane without a remount: this once the turns are still those of the pane before
    const changed = readFor.current !== waitKey;
    readFor.current = waitKey;
    const id = turnsRead && !changed ? shownRow(waitKey, pendingRows, turns, state.conversationSource) : undefined;
    if (id !== undefined) pendingMessages.removeCopy(paneStorageId(machineId, paneId), id);
  }, [machineId, paneId, pendingRows, sentWaiting, state.conversationSource, turns, turnsRead, waitKey]);
  useLayoutEffect(() => {
    const settled = settledSends.current;
    if (!active || !visible || covered || !connected || away || state.source !== "conversation") return;
    const view = scroller.current;
    if (view === null) return;
    for (const send of sentWaiting) {
      if (send.timing === undefined || send.unanswered === true) continue;
      // A fast transcript can replace the waiting bubble before it gets a frame of its own.
      const match = settled?.get(send);
      const row = match === undefined ? undefined : timelineRows.find(({ turn }) => turn === match);
      send.timing(() => {
        const bubble = view.querySelector(`[data-timed-send="${send.id}"]`)
          ?? (row === undefined ? null : view.querySelector(`[data-chat-row="${CSS.escape(row.key)}"] .chat-turn-user`));
        if (bubble === null || !view.isConnected || paneCovered()) return false;
        const box = bubble.getBoundingClientRect(), clip = view.getBoundingClientRect();
        return box.height > 0 && box.bottom > Math.max(0, clip.top) && box.top < Math.min(window.innerHeight, clip.bottom);
      });
    }
  }, [active, away, connected, covered, sentWaiting, state.source, state.turns, timelineRows, visible]);
}
