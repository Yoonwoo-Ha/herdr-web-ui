import { useEffect, useRef, useState } from "react";
import { codexHeld } from "../lib/codexHold.ts";
import { loadChatTimeline, loadedChatTimeline } from "./chatTimelineLoader.ts";
import { continuesHistory } from "../lib/chatRows.ts";
import { applyConversationDelta, needsLiveStreamSync, reconcileLiveStreamOverlay } from "../lib/conversationStream.ts";
import { conversationFinishEvidence } from "../lib/panePresentation.ts";
import { seenKey } from "../lib/seenFinishes.ts";
import { ApiError } from "@ovis/sdk/host";
import { toTranscriptMessages } from "../lib/transcript.ts";
import { learnFromConversation } from "../lib/tabLabels.ts";
import { statusEdgeRead } from "../lib/status.ts";
import { forgetWaitingBaseline, waitingKey } from "../lib/sentWaiting.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { PREVIEW_REPLAY_MS } from "../../../../packages/protocol/conversation.ts";
import { readChatPosition, rememberChatPosition } from "../lib/chatScrollMemory.ts";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { userFailure } from "../lib/userError.ts";
import { readPendingAnswer } from "../lib/readPending.ts";
import { type ChatState, EMPTY_STATE, conversationState } from "./chatViewState.ts";
import { TRANSCRIPT_LINES } from "./ChatFallback.tsx";
import type { ChatViewScope } from "./chatViewScope.ts";

/** ChatView's reads of its conversation: the newest page, what makes it read again, the live stream and the terminal's output. */
export function useConversationReads({
  activity, agent, agentSession, agentStatus, autoTabNames, burnUnclaimedSyntheticSlot, canAnnounce, canAnnounceRef,
  connected, conversationPushes, conversationRefresh, covered, dropOlder, ended, enteredMoves, fetchPaneConversation,
  fetchPaneTranscript, finishRef, firstReplyKey, heldFrom, history, invalidationKey, lastAnswer, liveStreamRef,
  loadingOlder, machineId, moveMade, navigated, newestFailed, olderCount, olderGeneration, onConversationDelta,
  onConversationWatch, onTerminalOutput, outcomesNow, pagePrompts, pagingAway, paneId, pollKey, presentationKey,
  presentationRef, readPending, refreshKey, renderedState, restoring, screenRead, seenConnected, seenInvalidation, seenSession,
  seenStatus, setAway, setError, setErrorStatus, setFailures, setHistoryId, setHistoryMove, setLiveStream, setLoaded,
  setNewMessages, setOlder, setOlderState, setPollKey, setPrompt, setPromptPollKey, setReadPendingWaits, setReadPresentation, setReplyRead,
  setStale, setState, showAnswer, showAnswerDetails, slotsHistory, stale, state, stickToBottom, validatedPresentation,
  visible, wasConnected, workStatus, workStatusRef
}: Pick<ChatViewScope, "activity" | "agent" | "agentSession" | "agentStatus" | "autoTabNames" | "burnUnclaimedSyntheticSlot" | "canAnnounce" | "canAnnounceRef" | "connected" | "conversationPushes" | "conversationRefresh" | "covered" | "dropOlder" | "ended" | "enteredMoves" | "fetchPaneConversation" | "fetchPaneTranscript" | "finishRef" | "firstReplyKey" | "heldFrom" | "history" | "invalidationKey" | "lastAnswer" | "liveStreamRef" | "loadingOlder" | "machineId" | "moveMade" | "navigated" | "newestFailed" | "olderCount" | "olderGeneration" | "onConversationDelta" | "onConversationWatch" | "onTerminalOutput" | "outcomesNow" | "pagePrompts" | "pagingAway" | "paneId" | "pollKey" | "presentationKey" | "presentationRef" | "refreshKey" | "renderedState" | "restoring" | "screenRead" | "seenConnected" | "seenInvalidation" | "seenSession" | "seenStatus" | "setAway" | "setError" | "setErrorStatus" | "setFailures" | "setReadPendingWaits" | "readPending" | "setHistoryId" | "setHistoryMove" | "setLiveStream" | "setLoaded" | "setNewMessages" | "setOlder" | "setOlderState" | "setPollKey" | "setPrompt" | "setPromptPollKey" | "setReadPresentation" | "setReplyRead" | "setStale" | "setState" | "showAnswer" | "showAnswerDetails" | "slotsHistory" | "stale" | "state" | "stickToBottom" | "validatedPresentation" | "visible" | "wasConnected" | "workStatus" | "workStatusRef">): ReturnType<typeof codexHeld> {
  // local patch 29: why the conversation shown is being checked (codexHold.ts), and since when; null while it is not
  const [codexHold, setCodexHold] = useState<ReturnType<typeof codexHeld>>(null);
  const holdSince = useRef<number | null>(null);
  useEffect(() => {
    const seen = seenStatus.current;
    seenStatus.current = { pane: paneId, status: agentStatus };
    if (seen.pane === paneId && statusEdgeRead(seen.status, agentStatus)) setPollKey((key) => key + 1);
  }, [paneId, agentStatus]);
  useEffect(() => {
    const seen = seenSession.current;
    seenSession.current = { pane: paneId, session: agentSession };
    if (seen.pane === paneId && seen.session !== agentSession) {
      if (liveStreamRef.current?.preview !== undefined) {
        burnUnclaimedSyntheticSlot();
        liveStreamRef.current = null;
        setLiveStream(null);
      }
      // another conversation: what the last one's pending answers counted, and those still on their way, count nothing
      readPending.end(); setReadPendingWaits(true);
      setPrompt(null); setPromptPollKey((key) => key + 1); setPollKey((key) => key + 1);
    }
  }, [paneId, agentSession, readPending]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    readPending.end();
    const turnsBetween = async (held: string | null, start: string, signal: AbortSignal): Promise<ConversationTurn[] | null> => {
      const pages: ConversationTurn[][] = [];
      let before = start;
      try {
        for (let step = 0; step < 32 && before !== held; step++) {
          if (cancelled) return null;
          const page = await fetchPaneConversation(paneId, { before, ...(held === null ? {} : { since: held }), prompts: pagePrompts, signal });
          if (page.cursor === held) {
            pages.unshift(page.turns);
            return pages.flat();
          }
          if (typeof page.cursor !== "string") return null;
          pages.unshift(page.turns);
          before = page.cursor;
        }
      } catch (cause) {
        if (!(cause instanceof ApiError) || cause.status !== 409) throw cause;
        return null;
      }
      return before === held ? pages.flat() : null;
    };
    const read = async (signal: AbortSignal): Promise<void> => {
      const readKey = presentationRef.current;
      const pendingEpoch = readPending.epoch;
      const finish = finishRef.current;
      const previousAnswer = lastAnswer.current ?? undefined;
      const page = { ...(heldFrom.current === null ? {} : { from: heldFrom.current }), history_id: previousAnswer?.history_id, prompts: pagePrompts, fresh: readKey !== validatedPresentation.current, signal };
       let generation = olderGeneration.current;
      newestFailed.current = false;
      try {
        // Start loading the lazy timeline chunk in parallel with the conversation network read.
        let timelineLoad: Promise<unknown> | null = null;
        if (loadedChatTimeline() === null) {
          timelineLoad = loadChatTimeline();
          void timelineLoad.catch(() => undefined);
        }
        let conversation;
        try {
          conversation = await fetchPaneConversation(paneId, page);
        } catch (cause) {
          // a new session or a Codex backtrack replaced the transcript the older pages came from
          if (!(cause instanceof ApiError) || cause.status !== 409) throw cause;
          if (cancelled || generation !== olderGeneration.current) return;
          try {
            conversation = await fetchPaneConversation(paneId, { prompts: pagePrompts, signal });
          } finally {
            if (!cancelled && generation === olderGeneration.current) {
              dropOlder(); renderedState.current = null; lastAnswer.current = null;
              if (conversation === undefined) setState(EMPTY_STATE);
              generation = olderGeneration.current;
            }
          }
        }
        if (cancelled || generation !== olderGeneration.current) return;
        // local patch 29: a Codex conversation the server says may still be in front, for a passing reason (codexHold.ts):
        // kept as shown, nothing of it replaced, read again on the usual schedule; any other answer ends the run
        const holding = codexHeld(lastAnswer.current, conversation, holdSince.current, performance.now());
        if (holding !== null) {
          readPending.end();
          holdSince.current ??= performance.now();
          setCodexHold(holding); setLoaded(true); setError(null); setErrorStatus(null); setFailures(0); setReadPresentation(undefined);
          return;
        }
        holdSince.current = null; setCodexHold(null);
        // a pending run ends only with a read that is whole: a newest page whose gap read is pending is still pending
        if (conversation.recovery === "waiting" && lastAnswer.current?.source === "copilot-transcript") {
          readPending.end();
          setStale(true); setLoaded(true); setError(null); setErrorStatus(null); setFailures(0); setReadPresentation(undefined);
          return;
        }
        if (conversation !== previousAnswer) validatedPresentation.current = readKey;
        // a tab herdr still names by its number takes its label from the first message (#2019)
        if (autoTabNames.current) learnFromConversation(machineId, paneId, conversation);
        const proved = finish.status !== "done" || (readKey === presentationRef.current && finishRef.current.status === "done"
          && finish.epoch !== undefined && finish.id !== undefined
          && conversationFinishEvidence.accept(seenKey(machineId, finish.epoch, paneId), finish.id, conversation, previousAnswer));
        if (conversation.source !== "scrollback" && loadedChatTimeline() === null) {
          await (timelineLoad ?? loadChatTimeline());
          if (cancelled || generation !== olderGeneration.current) return;
        }
        if (history.current !== conversation.history_id) {
          // the same turns under a new ID (gjc rewrote its file): the rows, what the reader opened and
          // where they read stay, so it is no navigation.
          const continued = olderCount.current === 0 && history.current !== undefined && conversation.history_id !== undefined
            && continuesHistory(lastAnswer.current, conversation);
          if (history.current === undefined && firstReplyKey.current !== null && liveStreamRef.current !== null
            && conversation.source !== "scrollback" && conversation.turns.length <= 2
            && !conversation.cursor && (conversation.turns.length < 2 || conversation.turns[0]?.role === "user")) {
            // Binding an anonymous first reply to its first file is not a navigation.
            slotsHistory.current = conversation.history_id ?? null;
            liveStreamRef.current = { ...liveStreamRef.current, historyId: conversation.history_id };
            setLiveStream(liveStreamRef.current);
          } else if (continued) {
            slotsHistory.current = conversation.history_id ?? null;
            olderGeneration.current += 1; loadingOlder.current = false; setOlderState("idle");
            const storageId = paneStorageId(machineId, paneId);
            const kept = readChatPosition(storageId);
            if (kept !== undefined && kept.historyId === (history.current ?? null)) rememberChatPosition(storageId, { ...kept, historyId: conversation.history_id ?? null });
            if (restoring.current !== null && restoring.current.historyId === history.current) restoring.current = { ...restoring.current, historyId: conversation.history_id ?? null };
          }
          else {
            if (history.current !== undefined) {
              navigated();
              // the sends to the history left behind are no receipts of this one: the last prompt poll holds them,
              // and the server lists them until herdr names the new session, which can be a poll after this read
              moveMade.current = null;
              setHistoryMove({ history: conversation.history_id, held: outcomesNow.current, entered: new Set(enteredMoves.current), seenAt: Date.now() });
            }
            dropOlder();
          }
          generation = olderGeneration.current;
          history.current = conversation.history_id; setHistoryId(conversation.history_id);
          if (!continued) {
            pagingAway.current = conversation.source !== "scrollback" && restoring.current?.historyId === (conversation.history_id ?? null);
            stickToBottom.current = !pagingAway.current;
            setNewMessages(false); setAway(pagingAway.current);
          }
        }
        if (conversation.source === "scrollback" && restoring.current !== null) {
          // a pane that shows no transcript now has no row to come back to: it follows its end
          restoring.current = null; pagingAway.current = false; stickToBottom.current = true; setAway(false);
        }
        if (conversation === lastAnswer.current) {
          if (liveStreamRef.current !== null && conversation.source !== "scrollback") {
            const liveNow = workStatusRef.current === "working" || workStatusRef.current === "waiting"
              || renderedState.current?.activity === "thinking" || renderedState.current?.activity === "working";
            const reconciled = reconcileLiveStreamOverlay(liveStreamRef.current, {
              historyId: history.current,
              conversation,
              turns: conversation.turns,
              liveStatus: liveNow,
            });
            if (reconciled !== liveStreamRef.current) {
              if (reconciled === null) burnUnclaimedSyntheticSlot();
              liveStreamRef.current = reconciled;
              setLiveStream(reconciled);
            }
          }
          if (canAnnounceRef.current && conversation.source !== "scrollback") setReplyRead(true);
          readPending.end();
          setStale(false); setError(null); setErrorStatus(null); setFailures(0); setReadPresentation(proved ? readKey : undefined);
          return;
        }
        const previous = lastAnswer.current;
        const held = heldFrom.current ?? (previous?.source !== "scrollback" && previous?.history_id === conversation.history_id ? previous?.cursor : undefined);
        let moved: ConversationTurn[] = [];
        if (held !== undefined && conversation.source !== "scrollback" && typeof conversation.cursor === "string" && conversation.cursor !== held) {
          const between = await turnsBetween(held, conversation.cursor, signal);
          if (cancelled || generation !== olderGeneration.current) return;
          readPending.end();
          if (between === null) {
            dropOlder(); setState(EMPTY_STATE); setLoaded(false); forgetWaitingBaseline(waitingKey(machineId, paneId)); renderedState.current = null; lastAnswer.current = null;
            setPollKey((key) => key + 1); return;
          }
          else { moved = between; heldFrom.current = conversation.cursor; }
        } else readPending.end();
        if (moved.length > 0) {
          olderCount.current += moved.length;
          setOlder((turns) => [...turns, ...moved]);
        }
        showAnswerDetails(conversation);
        let next: ChatState;
        if (conversation.source !== "scrollback") next = conversationState(conversation, agentSession);
        else if (agent !== null) next = { source: "scrollback", turns: [], messages: [], truncated: false, hint: conversation.hint, unavailable: conversation.unavailable };
        else {
          // The reader has rejected this history. Hide it before the separate terminal
          // request, which may wait or fail; a transport error must not revive those turns.
          if (lastAnswer.current?.source !== "scrollback") {
            setState((previous) => previous.source === "conversation"
              ? { source: "scrollback", turns: [], messages: [], truncated: false } : previous);
            renderedState.current = null; lastAnswer.current = null;
          }
          const result = await fetchPaneTranscript(paneId, TRANSCRIPT_LINES, signal);
          if (cancelled || generation !== olderGeneration.current) return;
          next = { source: "scrollback", turns: [], messages: toTranscriptMessages(result.text).filter((message) => message.role !== "status"), scrollback: result.text, truncated: result.truncated === true, hint: conversation.hint, unavailable: conversation.unavailable };
        }
        showAnswer(conversation, next, moved);
        if (canAnnounceRef.current && conversation.source !== "scrollback") setReplyRead(true);
        setReadPresentation(proved ? readKey : undefined);
      } catch (cause) {
        if (cancelled || generation !== olderGeneration.current || (cause instanceof DOMException && cause.name === "AbortError")) return;
        // a read the server asked to repeat counts in its own run (readPending), never in failures; one begun before
        // the run ended (another session, Try again) counts nothing, as a newer read is due
        const pending = readPendingAnswer(cause) ? readPending.failed(performance.now(), pendingEpoch) : undefined;
        if (pending === null) return;
        newestFailed.current = true;
        setStale(false);
        setLoaded(true);
        setError(userFailure(cause));
        setErrorStatus(cause instanceof ApiError ? cause.status : null);
        if (pending === undefined) {
          readPending.end();
          setFailures((count) => count + 1);
        } else {
          setReadPendingWaits(pending.waits);
          if (pending.retryIn !== null) conversationRefresh.soon(pending.retryIn);
        }
      }
    };
    conversationRefresh.setRead(read);
    return () => {
      cancelled = true;
      // Older pages queued behind this reader must not start for a hidden/replaced screen.
      olderGeneration.current += 1;
      loadingOlder.current = false; setOlderState("idle");
      setStale(false);
      conversationRefresh.stop();
    };
  }, [paneId, pagePrompts, fetchPaneConversation, fetchPaneTranscript, conversationRefresh, readPending, visible, agent, agent === "opencode" ? agentSession : null]);

  // Terminal peek keeps the transcript mounted for the return to Chat, but covers its cards.
  useEffect(() => {
    if (!visible || covered || ended) return;
    onConversationWatch?.(paneId, true);
    return () => onConversationWatch?.(paneId, false);
  }, [paneId, visible, covered, ended, onConversationWatch]);

  useEffect(() => {
    if (visible) conversationRefresh.refresh();
  }, [paneId, pagePrompts, presentationKey, refreshKey, pollKey, visible, canAnnounce, fetchPaneConversation, fetchPaneTranscript, conversationRefresh, onConversationWatch, agent]);

  useEffect(() => {
    const seen = seenInvalidation.current;
    seenInvalidation.current = { pane: paneId, key: invalidationKey };
    if (seen.pane === paneId && seen.key !== invalidationKey && visible) conversationRefresh.invalidate();
  }, [paneId, invalidationKey, visible, conversationRefresh]);

  useEffect(() => {
    conversationRefresh.setWaiting(stale);
  }, [stale, conversationRefresh]);

  useEffect(() => {
    conversationRefresh.setPushes(conversationPushes && (agent !== "copilot" || state.source !== "scrollback"));
  }, [conversationPushes, state.source, conversationRefresh, agent]);

  useEffect(() => {
    conversationRefresh.setLive(visible && !covered && !ended && connected && (workStatus === "working" || activity !== "idle"));
  }, [visible, covered, ended, connected, workStatus, activity, conversationRefresh]);

  useEffect(() => {
    if (!visible || covered || ended || onConversationDelta === undefined) {
      burnUnclaimedSyntheticSlot();
      liveStreamRef.current = null;
      setLiveStream(null);
      return;
    }
    let previewExpiry: number | undefined;
    onConversationDelta((frame) => {
      const currentTurns = renderedState.current?.turns ?? [];
      let next = applyConversationDelta(liveStreamRef.current, frame, {
        historyId: history.current,
        conversation: lastAnswer.current,
        turnCount: currentTurns.length,
        lastTurn: currentTurns.at(-1),
      });
      // If the authoritative transcript already arrived before the final reset, reconcile
      // immediately so a cached 304 response never strands a settling overlay.
      if (next !== null && next.settling && renderedState.current?.source === "conversation") {
        const liveNow = workStatusRef.current === "working" || workStatusRef.current === "waiting"
          || renderedState.current.activity === "thinking" || renderedState.current.activity === "working";
        next = reconcileLiveStreamOverlay(next, {
          historyId: history.current,
          turns: currentTurns,
          liveStatus: liveNow,
        });
      }
      if (next === null || frame.resync === true) burnUnclaimedSyntheticSlot();
      if (next !== liveStreamRef.current && frame.reset !== true && !frame.claude_preview && !frame.codex_preview) conversationRefresh.noteDelta();
      liveStreamRef.current = next;
      setLiveStream(next);
      const preview = next?.preview && frame[next.preview.field];
      if (preview && next?.preview?.bytes === preview.transcript_bytes && next.historyId === preview.history_id) {
        window.clearTimeout(previewExpiry);
        previewExpiry = window.setTimeout(() => {
          if (liveStreamRef.current !== next) return;
          burnUnclaimedSyntheticSlot();
          liveStreamRef.current = null;
          setLiveStream(null);
          if (frame.codex_preview) conversationRefresh.invalidate();
        }, 3 * PREVIEW_REPLAY_MS);
      }
      if ((frame.reset === true && (frame.final === true || frame.resync === true)) || needsLiveStreamSync(currentTurns, next)) {
        conversationRefresh.invalidate();
      }
    });
    return () => {
      window.clearTimeout(previewExpiry);
      onConversationDelta(null);
      burnUnclaimedSyntheticSlot();
      liveStreamRef.current = null;
      setLiveStream(null);
    };
  }, [visible, covered, ended, onConversationDelta, conversationRefresh]);

  useEffect(() => {
    if (connected && !ended) return;
    burnUnclaimedSyntheticSlot();
    const current = liveStreamRef.current;
    const turns = renderedState.current?.turns ?? [];
    // After reconnect the next Codex delta may be only the tail of an item we saw before the socket dropped.
    const next = !ended && agent === "codex" && current?.historyId !== undefined && current.historyId === history.current
      && !current.settling && (current.textItemId !== undefined || current.thinkingItemId !== undefined)
      ? applyConversationDelta(current, { type: "conversation-delta", pane_id: paneId, reset: true, resync: true },
          { historyId: history.current, turnCount: turns.length, lastTurn: turns.at(-1) })
      : null;
    liveStreamRef.current = next;
    setLiveStream(next);
  }, [connected, ended, agent, paneId]);

  useEffect(() => {
    if ((state.source !== "scrollback" && !screenRead && !stale) || !visible || onTerminalOutput === undefined) return;
    onTerminalOutput(() => {
      if (liveStreamRef.current?.preview?.field !== "codex_preview") conversationRefresh.invalidate();
    });
    return () => onTerminalOutput(null);
  }, [state.source, screenRead, stale, visible, onTerminalOutput, conversationRefresh]);

  useEffect(() => {
    const before = seenConnected.current;
    seenConnected.current = connected;
    const reconnect = wasConnected.current;
    if (connected) wasConnected.current = true;
    if (!connected || before || !visible) return;
    if (!reconnect && conversationRefresh.reading) return;
    conversationRefresh.restart();
  }, [connected, visible, conversationRefresh]);
  return codexHold;
}
