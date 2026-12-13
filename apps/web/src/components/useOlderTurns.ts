import { useCallback, useLayoutEffect } from "react";
import { prependChatRowSlots } from "../lib/chatRows.ts";
import { ApiError } from "@ovis/sdk/host";
import { learnFromConversation } from "../lib/tabLabels.ts";
import { forgetWaitingBaseline, waitingKey } from "../lib/sentWaiting.ts";
import type { ConversationResponse } from "../../../../packages/protocol/protocol.ts";
import { EMPTY_STATE } from "./chatViewState.ts";
import type { ChatViewScope } from "./chatViewScope.ts";

/** The earlier pages of ChatView's conversation, put above the turns it shows without moving the row the reader is on. */
export function useOlderTurns({
  autoTabNames, conversationRefresh, dropOlder, fetchPaneConversation, heldFrom, history, lastAnswer, loadingOlder,
  machineId, older, olderCount, olderCursor, olderGeneration, pagePrompts, paneId, prependAnchor, renderedState,
  restoring, scroller, setLoaded, setOlder, setOlderCursor, setOlderState, setPollKey, setState, shownPane, slots,
  stale, timeline
}: Pick<ChatViewScope, "autoTabNames" | "conversationRefresh" | "dropOlder" | "fetchPaneConversation" | "heldFrom" | "history" | "lastAnswer" | "loadingOlder" | "machineId" | "older" | "olderCount" | "olderCursor" | "olderGeneration" | "pagePrompts" | "paneId" | "prependAnchor" | "renderedState" | "restoring" | "scroller" | "setLoaded" | "setOlder" | "setOlderCursor" | "setOlderState" | "setPollKey" | "setState" | "shownPane" | "slots" | "stale" | "timeline">): ChatViewScope["loadOlder"] {
  const loadOlder = useCallback(async (from?: { before: string; prompts: number }): Promise<ConversationResponse | null> => {
    const node = scroller.current;
    const before = from?.before ?? olderCursor;
    if (node === null || loadingOlder.current || stale || typeof before !== "string") return null;
    const generation = olderGeneration.current;
    let laid: ConversationResponse | null = null;
    loadingOlder.current = true;
    setOlderState("loading");
    await conversationRefresh.page(async (signal) => {
      try {
        if (shownPane.current !== paneId || olderGeneration.current !== generation) return;
        const page = await fetchPaneConversation(paneId, { before, prompts: from?.prompts ?? pagePrompts, signal });
        if (shownPane.current !== paneId || olderGeneration.current !== generation) return;
        if (autoTabNames.current) learnFromConversation(machineId, paneId, page);
        if (page.history_id !== history.current) {
          dropOlder(); setState(EMPTY_STATE); setLoaded(false); forgetWaitingBaseline(waitingKey(machineId, paneId)); renderedState.current = null; lastAnswer.current = null;
          setPollKey((key) => key + 1); return;
        }
        if (page.source === "scrollback" || page.cursor === undefined) { setOlderCursor(undefined); setOlderState("idle"); return; }
        if (page.cursor === before) { setOlderState("failed"); return; }
        const first = heldFrom.current === null;
        heldFrom.current ??= before;
        if (restoring.current === null) {
          const top = node.getBoundingClientRect().top;
          const anchor = [...node.querySelectorAll<HTMLElement>("[data-chat-row]")]
            .filter((row) => row.getBoundingClientRect().bottom > top)
            .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
          if (anchor?.dataset.chatRow) prependAnchor.current = { key: anchor.dataset.chatRow, offset: anchor.getBoundingClientRect().top - top };
        }
        slots.current = prependChatRowSlots(slots.current, page.turns.length);
        olderCount.current += page.turns.length;
        setOlder((turns) => [...page.turns, ...turns]);
        setOlderCursor(page.cursor);
        setOlderState("idle");
        laid = page;
        if (first) setPollKey((key) => key + 1);
      } catch (cause) {
        if (shownPane.current !== paneId || olderGeneration.current !== generation) return;
        if (cause instanceof ApiError && cause.status === 409) {
          dropOlder(); setState(EMPTY_STATE); setLoaded(false); forgetWaitingBaseline(waitingKey(machineId, paneId)); renderedState.current = null; lastAnswer.current = null;
          setPollKey((key) => key + 1);
        }
        else setOlderState("failed");
      } finally {
        if (olderGeneration.current === generation) loadingOlder.current = false;
      }
    }).catch((cause: unknown) => {
      // A page still queued when its screen closes is cancelled before its callback runs, so its
      // finally never clears the loading flags: clear them here, or Load older stays disabled
      if (!(cause instanceof DOMException && cause.name === "AbortError")) throw cause;
      if (olderGeneration.current === generation) { loadingOlder.current = false; setOlderState("idle"); }
    });
    return laid;
  }, [fetchPaneConversation, olderCursor, paneId, pagePrompts, conversationRefresh, stale]);

  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    if (anchor === null) return;
    prependAnchor.current = null;
    const index = slots.current.rows.findIndex((row) => row.key === anchor.key);
    if (index >= 0) void timeline.current?.scrollToIndex({ index, viewPosition: 0, viewOffset: anchor.offset, animated: false, layoutScroll: true });
  }, [older]);
  return loadOlder;
}
