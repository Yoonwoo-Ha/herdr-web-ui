import { useLayoutEffect } from "react";
import { loadedChatTimeline } from "./chatTimelineLoader.ts";
import { createChatRowSlots, growChatRowSlots } from "../lib/chatRows.ts";
import { reconcileLiveStreamOverlay } from "../lib/conversationStream.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { readChatPosition } from "../lib/chatScrollMemory.ts";
import type { ConversationResponse, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { type ChatState, EMPTY_STATE, sameChatState, conversationState } from "./chatViewState.ts";
import { lastPrompts, keptPrompt } from "./useChatPrompt.ts";
import type { ChatViewScope } from "./chatViewScope.ts";

/** How ChatView takes a read of its conversation into what it shows, and starts over on another pane. */
export function useShownConversation({
  agentSession, agentStatus, burnUnclaimedSyntheticSlot, connected, enteredMoves, firstReplyKey, heldFrom, history,
  incarnation, lastAnswer, lastStopped, liveStreamRef, loadingOlder, machineId, olderCount, olderGeneration,
  onMetadataRef, pagePrompts, pagingAway, paneId, peekPaneConversation, prependAnchor, renderedState, restorePages,
  restoring, setAbandoned, setAway, setCancelledAtSend, setError, setErrorStatus, setFailures, setGoingCancel,
  setHistoryId, setLiveStream, setLoaded, setNewMessages, setOlder, setOlderCursor, setOlderState, setOutcomes,
  setOutcomesRead, setPrompt, setRestored, setScreenRead, setSentOver, setStale, setState, setTranscriptBytes, shownAt,
  shownPane, slots, slotsHistory, stickToBottom, stopRestore, wasConnected, workStatusRef
}: Pick<ChatViewScope, "agentSession" | "agentStatus" | "burnUnclaimedSyntheticSlot" | "connected" | "enteredMoves" | "firstReplyKey" | "heldFrom" | "history" | "incarnation" | "lastAnswer" | "lastStopped" | "liveStreamRef" | "loadingOlder" | "machineId" | "olderCount" | "olderGeneration" | "onMetadataRef" | "pagePrompts" | "pagingAway" | "paneId" | "peekPaneConversation" | "prependAnchor" | "renderedState" | "restorePages" | "restoring" | "setAbandoned" | "setAway" | "setCancelledAtSend" | "setError" | "setErrorStatus" | "setFailures" | "setGoingCancel" | "setHistoryId" | "setLiveStream" | "setLoaded" | "setNewMessages" | "setOlder" | "setOlderCursor" | "setOlderState" | "setOutcomes" | "setOutcomesRead" | "setPrompt" | "setRestored" | "setScreenRead" | "setSentOver" | "setStale" | "setState" | "setTranscriptBytes" | "shownAt" | "shownPane" | "slots" | "slotsHistory" | "stickToBottom" | "stopRestore" | "wasConnected" | "workStatusRef">): { dropOlder: () => void; showAnswerDetails: ChatViewScope["showAnswerDetails"]; showAnswer: ChatViewScope["showAnswer"] } {
  const dropOlder = (): void => {
    firstReplyKey.current = null;
    olderGeneration.current += 1; loadingOlder.current = false;
    heldFrom.current = null; olderCount.current = 0; setOlder([]); setOlderCursor(undefined); setOlderState("idle");
    incarnation.current += 1;
    prependAnchor.current = null;
    slots.current = createChatRowSlots({ machineId, paneId, historyId: history.current ?? null, incarnation: incarnation.current }, 0);
    slotsHistory.current = history.current ?? null;
  };

  const showAnswerDetails = (conversation: ConversationResponse): void => {
    if (heldFrom.current === null) setOlderCursor(conversation.source === "scrollback" ? undefined : conversation.cursor);
    onMetadataRef.current?.(paneId, conversation.metadata ?? null, conversation.source);
    setScreenRead(conversation.screen === true);
    setAbandoned(conversation.abandoned ?? null);
    setTranscriptBytes(conversation.transcript_bytes ?? null);
  };

  const showAnswer = (conversation: ConversationResponse, next: ChatState, moved: readonly ConversationTurn[] = [], fromCache = false): void => {
    setStale(false);
    if (next.source === "conversation") {
      const count = olderCount.current + next.turns.length;
      if (slotsHistory.current !== (history.current ?? null) || (lastAnswer.current?.source === "scrollback" && firstReplyKey.current === null)) {
        slots.current = createChatRowSlots({ machineId, paneId, historyId: history.current ?? null, incarnation: ++incarnation.current }, count);
        slotsHistory.current = history.current ?? null;
      } else if (count > slots.current.rows.length) {
        const previous = lastAnswer.current;
        const shown = previous !== null && previous.history_id === conversation.history_id ? previous.turns : [];
        slots.current = growChatRowSlots(slots.current, olderCount.current - moved.length, shown, moved, next.turns);
      } else if (count < slots.current.rows.length) {
        slots.current = { ...slots.current, rows: slots.current.rows.slice(0, count) };
      }
      // The first read can insert a user turn before the already mounted reply.
      if (firstReplyKey.current !== null && next.turns.at(-1)?.role === "assistant") {
        slots.current = { ...slots.current, rows: [...slots.current.rows.slice(0, -1), { key: firstReplyKey.current }] };
        firstReplyKey.current = null;
      }
    }
    const reconcileLiveStream = (turns: readonly ConversationTurn[], activity: ChatState["activity"]) => {
      if (liveStreamRef.current === null) return;
      const liveNow = workStatusRef.current === "working" || workStatusRef.current === "waiting"
        || activity === "thinking" || activity === "working";
      const reconciled = reconcileLiveStreamOverlay(liveStreamRef.current, {
        historyId: history.current,
        conversation,
        turns,
        liveStatus: liveNow,
      });
      if (reconciled !== liveStreamRef.current) {
        if (reconciled === null) burnUnclaimedSyntheticSlot();
        liveStreamRef.current = reconciled;
        setLiveStream(reconciled);
      }
    };
    if (!fromCache) reconcileLiveStream(next.turns, next.activity);
    const compared = sameChatState(renderedState.current, next);
    if (!compared.same) {
      if (renderedState.current !== null && !stickToBottom.current) setNewMessages(true);
      renderedState.current = compared.state;
      setState(compared.state);
    }
    setError(null); setErrorStatus(null); setFailures(0); setLoaded(true);
    lastAnswer.current = conversation;
  };

  useLayoutEffect(() => {
    shownPane.current = paneId;
    stopRestore.current?.();
    const saved = readChatPosition(paneStorageId(machineId, paneId));
    restoring.current = saved?.atEnd === false ? saved : null;
    restorePages.current = 0;
    history.current = undefined; setHistoryId(undefined); enteredMoves.current = null; shownAt.current = Date.now();
    pagingAway.current = restoring.current !== null;
    stickToBottom.current = !pagingAway.current;
    renderedState.current = null; setState(EMPTY_STATE); liveStreamRef.current = null; setLiveStream(null); setNewMessages(false); setAway(pagingAway.current); setLoaded(false); setError(null); setErrorStatus(null); setFailures(0); setPrompt(agentStatus === "blocked" ? keptPrompt(lastPrompts.get(paneStorageId(machineId, paneId)), agentSession) : null); setAbandoned(null); setRestored(null); setOutcomes([]); setOutcomesRead(false); setScreenRead(false);
    dropOlder();
    lastAnswer.current = null;
    setSentOver(null);
    setCancelledAtSend(null); setGoingCancel(null); lastStopped.current = null;
    wasConnected.current = connected;
    const cached = peekPaneConversation(paneId, pagePrompts);
    if (cached !== undefined && cached.source !== "scrollback" && loadedChatTimeline() !== null) {
      history.current = cached.history_id; setHistoryId(cached.history_id);
      showAnswerDetails(cached);
      showAnswer(cached, conversationState(cached, agentSession), [], true);
    }
  }, [paneId, machineId]);
  return { dropOlder, showAnswerDetails, showAnswer };
}
