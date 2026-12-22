import { askAnswerOf } from "../../../../packages/protocol/ask.ts";
import { isAgentAtRest, isAgentBusy } from "../../../../packages/protocol/agent-status.ts";
import { layoutScroll } from "../lib/layoutScroll.ts";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, CornerDownRight, History } from "lucide-react";

import "./ChatView.css";
// the timeline's styles stay in the entry: its chunk loads apart (chatTimelineLoader.ts), but
// .chat-frame and the loading state are drawn before it arrives
import "./ChatTimeline.css";

import { AgentMark } from "./AgentMark.tsx";
import { Markdown } from "./Markdown.tsx";
import { ChatMarkdownImages } from "./ChatMarkdownImages.tsx";
import { ImageLightbox } from "./ImageLightbox.tsx";
import { PromptCard } from "./PromptCard.tsx";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { ElapsedBadge, PendingWorkHead, ChatPaneContext, ChatHistoryContext, ImageViewerContext, ToolPathRootContext } from "./ChatWork.tsx";
import { type OutcomeActions, OutcomeRow, Turn, userText } from "./ChatTurn.tsx";
import { useChatTimeline } from "./chatTimelineLoader.ts";
import { ChatMinimap } from "./ChatMinimap.tsx";
import type { LegendListRef } from "@legendapp/list/react";
import { answerBeforeWaitingCopy, createChatRowSlots, nextChatRowSlotKey, type ChatRowScope } from "../lib/chatRows.ts";
import { mergeLiveStreamTail, type ConversationDeltaFrame, type LiveStreamOverlay } from "../lib/conversationStream.ts";
import { type ChatRowMemory } from "../lib/chatRowState.tsx";
import { turnRevision } from "../lib/turnRevision.ts";
import { conversationFinishEvidence, conversationFinishPresented } from "../lib/panePresentation.ts";
import { seenKey } from "../lib/seenFinishes.ts";
import { pinPaneConversation, unpinPaneConversation } from "../lib/api.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { endedOnAnswer, isLiveWorkTurn, isWaitingWorkTurn, splitTurn, visibleWorkParts } from "../lib/workBlocks.ts";
import { publishSessionStats, sessionStats } from "../lib/sessionStats.ts";
import { HISTORY_PROMPTS } from "../lib/settings.ts";
import { shallowEqual, useSettingsSelector } from "../lib/settingsSelectors.ts";
import { PAGE_OVERLAP_ROWS, pageScrollDistance } from "../lib/pageScroll.ts";
import { dropPendingListScroll, listEndPadded } from "../lib/followScroll.ts";
import { paneStatus } from "../lib/status.ts";
import { settleWaitingSends, waitingKey } from "../lib/sentWaiting.ts";
import { SentWaitingList, useWaitingSends } from "./SentWaiting.tsx";
import { AskCards, AsksOnContext } from "./AskCards.tsx";
import { DelegationCards, DelegationNotes, lastEndedTurn } from "./DelegationCards.tsx";
import { ConversationRefresh } from "../lib/conversationRefresh.ts";
import { failedReadWaits, ReadPendingRun } from "../lib/readPending.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { useVisibleAnimation } from "../lib/visibleAnimation.ts";
import { FileNameLookupContext, useFileNameLookup } from "../lib/fileNameLookup.ts";
import { toolPathRoot } from "../lib/workspacePath.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { chatTurnAnchor, rememberChatPosition, type ChatPosition } from "../lib/chatScrollMemory.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { skillSyntax } from "../../../../packages/protocol/skill-syntax.ts";
import { createSkillMatcher } from "../lib/skillMentions.ts";
import { endsWithTurn, stoppedTurn, type TurnIdentity } from "../lib/compose.ts";
import { afterMove, moveCommand, type HistoryMove, outcomeRows } from "../lib/outcomeChip.ts";
import { usePaneCommands } from "../lib/usePaneCommands.ts";
import type { AgentRecap } from "../lib/agentRecap.ts";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";

// Without a reader input event or a known layout correction, an upward scroll must leave
// this much room below the view before it stops following (screen readers, Firefox scrollbars).
const LAYOUT_ALLOWANCE_PX = 48;
const PENDING_BUBBLE_SHRINK_MS = 150;
import type { TypedAnswer } from "../lib/promptAnswer.ts";
import { screenWordsToShow } from "../lib/promptText.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import type { PendingMessageView } from "../lib/pendingMessages.ts";
import { heldCardTextFor, setCardText } from "../lib/cardText.ts";
import { composerDraftKey, composerDrafts } from "../lib/composerDraft.ts";
import type { ConversationSearchMatch } from "../../../../packages/protocol/conversation-search.ts";
import type { AgentStatus, CommandOutcome, ConversationMetadata, ConversationResponse, ConversationTurn, InteractivePrompt } from "../../../../packages/protocol/protocol.ts";
import { chatIsBlank, type ChatRead } from "../lib/greeting.ts";
import { useT } from "../lib/i18n.ts";
import { type UserFailure } from "../lib/userError.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { replyCommentsKey } from "../lib/replyComments.ts";
import { ReplyCommentAction } from "./ReplyComments.tsx";
import { ConversationSearch, type RevealResult } from "./ConversationSearch.tsx";
import { WorkingMark } from "./WorkingSpark.tsx";
import { CHAT_ABANDONED_CLS, CHAT_COMPACT_SUMMARY_CLS, CHAT_COMPACT_TEXT_CLS, CHAT_OUTCOME_ACTION_CLS } from "./chatClasses.ts";

import { type ChatState, type ChatRow, type TranscriptRow, EMPTY_STATE, EMPTY_LIVE_TURN, onlyAssistantTailChanged } from "./chatViewState.ts";
import { createLiveChatTail, ChatTranscriptRow } from "./ChatTranscriptRow.tsx";
import { CodexHistoryDialog } from "./CodexHistoryDialog.tsx";
import { FailureLine, ChatFallback } from "./ChatFallback.tsx";
import { ChatFirstReadFailure, ChatLoading } from "./ChatFirstRead.tsx";
import { useShownConversation } from "./useShownConversation.ts";
import { useConversationReads } from "./useConversationReads.ts";
import { useOlderTurns } from "./useOlderTurns.ts";
import { lastPrompts, useChatPrompt } from "./useChatPrompt.ts";
import { READER_ALLOWANCE_PX, SCROLL_INPUT_MS, useScrollFollow } from "./useScrollFollow.ts";
import { useChatRestore } from "./useChatRestore.ts";
import { useReplyAnnouncement } from "./useReplyAnnouncement.ts";
import { useHermesReplyWait } from "./useHermesReplyWait.ts";
import { useSendTimings } from "./useSendTimings.ts";

function ChatActivityLine({ className, reserved, label, elapsed = false, startedAt = null }: { className: string; reserved: boolean; label: string; elapsed?: boolean; startedAt?: string | null }) {
  const visibleRef = useVisibleAnimation(!reserved);
  return <p ref={visibleRef} className={`${className} chat-activity-line flex items-center gap-[var(--space-2)] w-full min-h-[var(--control-h)] [@media(pointer:fine)]:min-h-[28px] m-0 px-[var(--space-1)] border-0 rounded-md bg-transparent text-text text-sm font-medium text-left ${reserved ? "invisible" : ""}`} role="status" aria-hidden={reserved || undefined}>
    <WorkingMark prefix="chat-activity" />
    <span className="chat-activity-dot" aria-hidden="true" />
    <span className="chat-activity-text relative min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>
    {elapsed && !reserved && <ElapsedBadge startTs={startedAt} />}
  </p>;
}

/**
 * How long herdr's status may still say working after a turn's final answer is drawn: it trailed the
 * transcript by 100–400 ms at the Claude Code turn ends measured. Twice the longest, and still short
 * enough that a turn the agent begins by itself shows its Working head within a second.
 */
const ANSWER_STATUS_LAG_MS = 800;
/**
 * How long a turn stays "Working…" after herdr's status rests before its answer is read: a Claude
 * transcript trailed the status by up to about 1 s at the turn ends measured (#2550), and any harness's
 * answer arrives a read after it, which a phone's connection stretches.
 */
const ANSWER_READ_WAIT_MS = 2_000;
const LOAD_OLDER_PX = 400;

export interface ChatViewProps {
  presentationKey?: string | undefined;
  finishEpoch?: string | undefined;
  finishId?: number | undefined;
  paneId: string;
  active?: boolean;
  visible?: boolean;
  pageScroll?: { current: ((direction: -1 | 1) => void) | null };
  refreshKey: number;
  invalidationKey?: number;
  onConversationWatch?: (paneId: string, enabled: boolean) => void;
  onConversationDelta?: (listener: ((frame: ConversationDeltaFrame) => void) | null) => void;
  conversationPushes?: boolean;
  onTerminalOutput?: (listener: (() => void) | null) => void;
  sentKey?: number;
  unsentKey?: number;
  pendingRows?: readonly PendingMessageView[];
  localSend?: { key: number; navigationGeneration: number };
  navigation?: { current: number };
  connected: boolean;
  ended: boolean;
  agent: string | null;
  recap?: AgentRecap | null;
  agentStatus?: AgentStatus | undefined;
  backgroundWait?: boolean;
  /** no composer stands under this chat (an observer's view, a secret prompt): its tasks chip cannot say that the turn waits on background work, so the transcript's last line does */
  backgroundWaitLine?: boolean;
  agentSession?: string | null;
  /** Only the last session OpenCode reported in this pane is known. */
  agentSessionLastSeen?: boolean;
  onMetadata?: (paneId: string, metadata: ConversationMetadata | null, source: ConversationResponse["source"]) => void;
  onRead?: (paneId: string, read: ChatRead | null) => void;
  greeted?: boolean;
  onPrompt?: (paneId: string, prompt: InteractivePrompt | null, answered?: boolean) => void;
  onSuggestion?: (paneId: string, suggestion: string | null) => void;
  onRestored?: (paneId: string, restored: string | null) => void;
  promptRefreshKey?: number;
  approvalReflowRevision?: number;
  approvalReflowPromptId?: string | undefined;
  refreshingApproval?: boolean;
  onApprovalReflowRead?: (paneId: string, revision: number) => void;
  pendingAnswer?: { promptId: string; answer: TypedAnswer } | null;
  onPendingAnswerDone?: (paneId: string, promptId?: string) => void;
  promptDock?: HTMLElement | null;
  /** an answer to this pane's card whose sending could not be confirmed after its text may have been typed (PromptCard's
   * onAnswerMayRemain): the PC and pane it was sent to */
  onAnswerMayRemain?: (machineId: string, paneId: string) => void;
  onPromptAnswered?: (toMessageBox: boolean) => void;
  title?: string | null;
  onOpenTerminal?: ((text: string) => void) | undefined;
  covered?: boolean;
  /** this connection may type into the pane (it is no watching device or observer): only then can a message be rewound to */
  interactive?: boolean;
  /** this device may only watch (its pairing's permission, not a window that lets another type): the prompt card answers nothing */
  watching?: boolean;
  /** the pane's composer is there to take a quote of a selection: a secret prompt stands in its place */
  quotable?: boolean;
  /** the conversation is read here and never sent to: no comment is taken for a message */
  readOnly?: boolean;
  cwd?: string | null;
  promptContext?: string | null;
  onCloseSearch?: (() => void) | null;
}

const NO_ROWS: readonly PendingMessageView[] = [];


export const ChatView = memo(function ChatView({ paneId, presentationKey, finishEpoch, finishId, active = true, visible: paneVisible = true, pageScroll, refreshKey, invalidationKey = 0, onConversationWatch, onConversationDelta, conversationPushes = false, onTerminalOutput, sentKey = 0, unsentKey = 0, pendingRows = NO_ROWS, localSend, navigation, connected, ended, agent, recap = null, agentStatus, backgroundWait = false, backgroundWaitLine = false, agentSession = null, agentSessionLastSeen = false, onMetadata, onRead, greeted = false, onPrompt, onSuggestion, onRestored, promptRefreshKey = 0, approvalReflowRevision = 0, approvalReflowPromptId, refreshingApproval = false, onApprovalReflowRead, pendingAnswer = null, onPendingAnswerDone, promptDock = null, onPromptAnswered, title = null, onOpenTerminal, covered = false, interactive = false, watching = false, quotable = false, readOnly = false, cwd = null, promptContext = null, onCloseSearch, onAnswerMayRemain }: ChatViewProps) {
  const t = useT();
  const { fetchPaneConversation, peekPaneConversation, fetchPanePromptState, fetchPaneTranscript } = useMachineApi();
  const { showThinking, expandThinking, foldWork, foldUpdates, showDelegatedTasks, autoTabNames: autoTabNamesSetting } = useSettingsSelector(
    (s) => ({ showThinking: s.showThinking, expandThinking: s.expandThinking, foldWork: s.foldWork, foldUpdates: s.foldUpdates, showDelegatedTasks: s.showDelegatedTasks, autoTabNames: s.autoTabNames }),
    shallowEqual,
  );
  const pagePrompts = HISTORY_PROMPTS;
  const autoTabNames = useRef(autoTabNamesSetting);
  autoTabNames.current = autoTabNamesSetting;
  const machineId = useMachineId();
  useEffect(() => {
    pinPaneConversation(paneId, machineId);
    return () => unpinPaneConversation(paneId, machineId);
  }, [paneId, machineId]);
  const commands = usePaneCommands(paneId, agent);
  const skillMatcher = useMemo(() => createSkillMatcher(commands, skillSyntax(agent)), [commands, agent]);
  const pageVisible = usePageVisible();
  const visible = paneVisible && pageVisible;
  const canAnnounce = active && visible && !covered && connected && !ended;
  const canAnnounceRef = useRef(canAnnounce);
  const [replyRead, setReplyRead] = useState(false);
  useLayoutEffect(() => {
    canAnnounceRef.current = canAnnounce;
    if (!canAnnounce) setReplyRead(false);
  }, [canAnnounce]);
  const lastAnswer = useRef<ConversationResponse | null>(null);
  const [conversationRefresh] = useState(() => new ConversationRefresh());
  const [readPending] = useState(() => new ReadPendingRun());
  const onMetadataRef = useRef(onMetadata);
  onMetadataRef.current = onMetadata;
  const [state, setState] = useState<ChatState>(EMPTY_STATE);
  const [liveStream, setLiveStream] = useState<LiveStreamOverlay | null>(null);
  const liveStreamRef = useRef<LiveStreamOverlay | null>(null);
  /** Tracks a predicted slot key handed to a synthetic live row so if that row disappears without
   *  an authoritative turn claiming it, `nextSlot` advances and LegendList (recycleItems=false)
   *  never sees a removed key re-added later. */
  const syntheticSlotRef = useRef<{ scope: ChatRowScope; slot: number } | null>(null);
  const firstReplyKey = useRef<string | null>(null);
  const burnUnclaimedSyntheticSlot = (): void => {
    firstReplyKey.current = null;
    const used = syntheticSlotRef.current;
    if (used === null) return;
    syntheticSlotRef.current = null;
    if (slots.current.scope === used.scope && slots.current.nextSlot === used.slot) {
      slots.current = { ...slots.current, nextSlot: slots.current.nextSlot + 1 };
    }
  };
  const openedWithRef = useRef<{ scope: string; lastKey: string | null } | null>(null);
  const [screenRead, setScreenRead] = useState(false);
  // Native Grok/Agy events can arrive while Herdr still reports ready/done. This is display
  // feedback only: sending, queuing and stopping retain the server's input authority.
  const [answerWait, setAnswerWait] = useState<{ pane: string; page: ConversationTurn[] } | null>(null);
  const pageEnd = state.turns.at(-1);
  const awaitingAnswer = answerWait !== null && answerWait.pane === paneId && isAgentAtRest(agentStatus)
    && (answerWait.page === state.turns || (pageEnd?.role === "assistant" && !endedOnAnswer(pageEnd)));
  // A settled turn can leave a background tool in the transcript without a final answer (Antigravity).
  const settledBackgroundWait = backgroundWait && paneStatus({ agent_status: agentStatus, background_wait: true }) === "waiting" && state.activity !== "thinking";
  const shownStatus = settledBackgroundWait ? "idle" : awaitingAnswer ? "working" : agentStatus;
  const activity = settledBackgroundWait ? "idle" : state.activity ?? (shownStatus === "working" ? "working" : "idle");
  const workStatus = state.activity !== undefined && agentStatus !== "blocked" ? activity === "idle" ? "idle" : "working" : shownStatus;
  const workStatusRef = useRef<AgentStatus | undefined>(workStatus);
  workStatusRef.current = workStatus;
  const [error, setError] = useState<UserFailure | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [failures, setFailures] = useState(0);
  const [readPendingWaits, setReadPendingWaits] = useState(true);
  const [stale, setStale] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const [away, setAway] = useState(false);
  const [viewer, setViewer] = useState<{ images: GalleryImage[]; index: number } | null>(null);
  const openViewer = useCallback((images: GalleryImage[], index: number) => setViewer({ images, index }), []);
  const openMarkdownImage = useCallback((image: GalleryImage) => openViewer([image], 0), [openViewer]);
  const closeViewer = useCallback(() => setViewer(null), []);
  const fileNames = useFileNameLookup(paneId, cwd, finishId);
  const [historyPane, setHistoryPane] = useState<string | null>(null);
  const codexPane = agent === "codex" && interactive && !watching && connected && !ended && paneVisible && !covered
    ? paneStorageId(machineId, paneId) : null;
  useEffect(() => { setHistoryPane(null); }, [codexPane, agentSession]);
  const viewCodex = codexPane === null ? undefined : () => { onCloseSearch?.(); setHistoryPane(codexPane); };
  const [loaded, setLoaded] = useState(false);
  const presentationRef = useRef(presentationKey); presentationRef.current = presentationKey;
  const finishRef = useRef({ epoch: finishEpoch, id: finishId, status: agentStatus });
  finishRef.current = { epoch: finishEpoch, id: finishId, status: agentStatus };
  const validatedPresentation = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (finishEpoch !== undefined && finishId !== undefined) conversationFinishEvidence.observe(seenKey(machineId, finishEpoch, paneId), finishId);
  }, [machineId, paneId, finishEpoch, finishId]);
  const [readPresentation, setReadPresentation] = useState<string>();
  const [endPresentation, setEndPresentation] = useState<{ state: ChatState; key: string | undefined } | null>(null);
  const [prompt, setPrompt] = useState<InteractivePrompt | null>(null);
  const [answeredPrompt, setAnsweredPrompt] = useState<string | null>(null);
  const sessionRef = useRef(agentSession);
  sessionRef.current = agentSession;
  const promptNow = useRef(prompt);
  promptNow.current = prompt;
  const cardLifetime = paneLifetimes.generation(machineId);
  const heldCardText = heldCardTextFor(paneStorageId(machineId, paneId));
  const trackCardText = (promptId: string, lifetime: string | null | undefined, text: string, cardGone = false): void => {
    const key = paneStorageId(machineId, paneId);
    // typed for a herdr that has gone since: recovery offers it, the pane that took its ID never gets it
    if (paneLifetimes.generation(machineId) !== lifetime) {
      if (text.trim() !== "") paneLifetimes.keep(machineId, paneId, "message", text);
      return;
    }
    if (cardGone || promptNow.current?.id !== promptId) {
      if (text.trim() !== "") composerDrafts.restorePending(composerDraftKey(key), text);
      return;
    }
    const typed = { machineId, paneId, session: sessionRef.current, promptId, text };
    setCardText(key, typed);
  };
  const promptOccurrence = useRef<{ of: InteractivePrompt | null; count: number }>({ of: null, count: 0 });
  if (prompt === null) promptOccurrence.current.of = null;
  else if (promptOccurrence.current.of?.id !== prompt.id) promptOccurrence.current = { of: prompt, count: promptOccurrence.current.count + 1 };
  const [abandoned, setAbandoned] = useState<{ count: number; branches: number; summary: string | null } | null>(null);
  const [transcriptBytes, setTranscriptBytes] = useState<number | null>(null);
  // the suggestion is handed up from each read, with the pane that read it: never kept here,
  // where a pane switch or a send upstream could leave it stale
  const onSuggestionRef = useRef(onSuggestion);
  onSuggestionRef.current = onSuggestion;
  const onRestoredRef = useRef(onRestored);
  onRestoredRef.current = onRestored;
  const [restored, setRestored] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<CommandOutcome[]>([]);
  const [outcomesRead, setOutcomesRead] = useState(false);
  const outcomesNow = useRef(outcomes);
  outcomesNow.current = outcomes;
  const [historyMove, setHistoryMove] = useState<HistoryMove & { history: string | undefined } | null>(null);
  const moveMade = useRef<CommandOutcome | null>(null);
  const enteredMoves = useRef<Set<string> | null>(null);
  const shownAt = useRef(0);
  const catalogNoted = useRef(new Set<string>());
  const sentKeyRef = useRef(sentKey);
  sentKeyRef.current = sentKey;
  const [promptPollKey, setPromptPollKey] = useState(0);
  const ownNavigation = useRef(0);
  const navigationRef = navigation ?? ownNavigation;
  const navigated = (): void => { navigationRef.current += 1; };
  const seenLocalSend = useRef(localSend?.key ?? 0);
  const pendingBubbleRemovedAt = useRef(-Infinity);
  const scroller = useRef<HTMLDivElement>(null);
  const timeline = useRef<LegendListRef>(null);
  const ChatTimeline = useChatTimeline();
  const stickToBottom = useRef(true);
  const restoring = useRef<ChatPosition | null>(null);
  const restorePages = useRef(0);
  const manualLayout = useRef(false);
  const selecting = useRef(false);
  const pagingAway = useRef(false);
  const openedAway = useRef(false);
  const lastScrollTop = useRef(0);
  // Where the view was and where the end was, from one moment: the last scroll the chat heard or the last layout
  // write (the chat's own, or the list's), whichever came later. Every automatic move writes through layoutScroll.
  const lastPlace = useRef<{ readonly top: number; readonly end: number } | null>(null);
  const tookPlace = useCallback((node: HTMLElement) => {
    lastPlace.current = { top: node.scrollTop, end: node.scrollHeight - node.clientHeight };
  }, []);
  const scrollEventHeight = useRef<number | null>(null);
  const lastScrollGeometry = useRef<{ readonly node: HTMLDivElement; readonly height: number; readonly viewport: number } | null>(null);
  const scrollUpInputAt = useRef(-Infinity);
  const scrollDownInputAt = useRef(-Infinity);
  const scrollbarInputAt = useRef(-Infinity);
  // An upward input's scroll can still come: a slow page hears it long after the input, past any time counted from there.
  const upwardScroll = useRef(false);
  const markScrollInput = useCallback((direction: -1 | 1): void => {
    restoring.current = null;
    const now = performance.now();
    scrollUpInputAt.current = direction < 0 ? now : -Infinity;
    scrollDownInputAt.current = direction > 0 ? now : -Infinity;
    scrollbarInputAt.current = -Infinity;
    if (direction > 0) upwardScroll.current = false;
  }, []);
  const scrollGesture = useCallback((direction: -1 | 1): void => {
    markScrollInput(direction);
    if (direction < 0) dropPendingListScroll(timeline.current);
  }, [markScrollInput]);
  // A stroke holds following the end off while the finger is down and, when it moved the view up, until that
  // scroll has ended: a slow renderer can deliver the scroll long after the input, past any input window (CI).
  // Keys and the scrollbar hold nothing off: their late scroll is known by upwardScroll.
  const strokeHold = useRef<"touch" | "scroll" | null>(null);
  const scrollEndUnheard = useRef(false);
  const followHeld = useCallback(() => strokeHold.current !== null || performance.now() - scrollUpInputAt.current < SCROLL_INPUT_MS, []);
  const pointerDragAt = useRef(-Infinity);
  const scrollInputRead = useRef(-Infinity);
  // A primary press on the transcript's scrollbar, while held: where it went down, and whether the
  // transcript moved up since. No pointermove comes while its thumb is dragged.
  const scrollbarPress = useRef<{ y: number; movedUp: boolean } | null>(null);
  const onScrollRef = useRef<(corrected?: boolean) => void>(() => undefined);
  const onTimelineScroll = useCallback((corrected?: boolean) => onScrollRef.current(corrected), []);
  const followed = useCallback((top: number) => { lastScrollTop.current = top; }, []);
  const renderedState = useRef<ChatState | null>(null);
  const [older, setOlder] = useState<ConversationTurn[]>([]);
  const olderCount = useRef(0);
  const incarnation = useRef(0);
  const slots = useRef(createChatRowSlots({ machineId, paneId, historyId: null, incarnation: 0 }, 0));
  const slotsHistory = useRef<string | null>(null);
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>(undefined);
  const [olderState, setOlderState] = useState<"idle" | "loading" | "failed">("idle");
  const heldFrom = useRef<string | null>(null);
  const loadingOlder = useRef(false);
  const olderGeneration = useRef(0);
  const history = useRef<string | undefined>(undefined);
  const [historyId, setHistoryId] = useState<string | undefined>(undefined);
  const shownPane = useRef(paneId);
  const prependAnchor = useRef<{ key: string; offset: number } | null>(null);
  const revealing = useRef<{ match: ConversationSearchMatch; done: (result: RevealResult) => void } | null>(null);
  const [revealTick, setRevealTick] = useState(0);
  const newestFailed = useRef(false);
  const stopRestore = useRef<(() => void) | null>(null);
  const [pollKey, setPollKey] = useState(0);
  /**
   * The assistant turn that was last when a message went out, with the turns it was read from.
   * It holds only while those turns are unchanged: once the transcript moves at all, the status
   * applies again (a slash command Claude logs as no user turn continues the very same turn).
   */
  const [sentOver, setSentOver] = useState<{ turn: ConversationTurn; page: ConversationTurn[] } | null>(null);
  const [cancelledAtSend, setCancelledAtSend] = useState<TurnIdentity | null>(null);
  const lastStopped = useRef<TurnIdentity | null>(null);
  const [goingCancel, setGoingCancel] = useState<{ id: string; turn: TurnIdentity } | null>(null);
  const goingId = pendingRows.find((row) => row.state === "sending")?.id ?? null;
  const heldPage = useRef<ConversationTurn[]>([]);
  const seenSent = useRef(sentKey);
  const seenUnsent = useRef(unsentKey);
  const seenStatus = useRef<{ pane: string; status: AgentStatus | undefined }>({ pane: paneId, status: agentStatus });
  const seenSession = useRef({ pane: paneId, session: agentSession });
  const seenConnected = useRef(connected);
  const wasConnected = useRef(connected);
  const seenInvalidation = useRef({ pane: paneId, key: invalidationKey });

  const { dropOlder, showAnswerDetails, showAnswer } = useShownConversation({
    agentSession, agentStatus, burnUnclaimedSyntheticSlot, connected, enteredMoves, firstReplyKey, heldFrom, history,
    incarnation, lastAnswer, lastStopped, liveStreamRef, loadingOlder, machineId, olderCount, olderGeneration,
    onMetadataRef, pagePrompts, pagingAway, paneId, peekPaneConversation, prependAnchor, renderedState, restorePages,
    restoring, setAbandoned, setAway, setCancelledAtSend, setError, setErrorStatus, setFailures, setGoingCancel,
    setHistoryId, setLiveStream, setLoaded, setNewMessages, setOlder, setOlderCursor, setOlderState, setOutcomes,
    setOutcomesRead, setPrompt, setRestored, setScreenRead, setSentOver, setStale, setState, setTranscriptBytes,
    shownAt, shownPane, slots, slotsHistory, stickToBottom, stopRestore, wasConnected, workStatusRef
  });

  useEffect(() => {
    if (seenSent.current === sentKey) return;
    seenSent.current = sentKey;
    const page = heldPage.current;
    const last = page[page.length - 1];
    setSentOver(last?.role === "assistant" && !isAgentBusy(agentStatus) ? { turn: last, page } : null);
    setCancelledAtSend(lastStopped.current);
  }, [sentKey, agentStatus]);
  useEffect(() => {
    if (seenUnsent.current === unsentKey) return;
    seenUnsent.current = unsentKey;
    setCancelledAtSend(null);
  }, [unsentKey]);

  useEffect(() => {
    if (goingId !== null && lastStopped.current !== null) setGoingCancel({ id: goingId, turn: lastStopped.current });
  }, [goingId]);
  useEffect(() => {
    if (goingCancel !== null && pendingRows.some((row) => row.id === goingCancel.id && row.state !== "sending")) setGoingCancel(null);
  }, [goingCancel, pendingRows]);

  useConversationReads({
    activity, agent, agentSession, agentStatus, autoTabNames, burnUnclaimedSyntheticSlot, canAnnounce, canAnnounceRef,
    connected, conversationPushes, conversationRefresh, covered, dropOlder, ended, enteredMoves, fetchPaneConversation,
    fetchPaneTranscript, finishRef, firstReplyKey, heldFrom, history, invalidationKey, lastAnswer, liveStreamRef,
    loadingOlder, machineId, moveMade, navigated, newestFailed, olderCount, olderGeneration, onConversationDelta,
    onConversationWatch, onTerminalOutput, outcomesNow, pagePrompts, pagingAway, paneId, pollKey, presentationKey,
    presentationRef, refreshKey, renderedState, restoring, screenRead, seenConnected, seenInvalidation, seenSession,
    seenStatus, setAway, setError, setErrorStatus, setFailures, setHistoryId, setHistoryMove, setLiveStream, setLoaded,
    setNewMessages, setOlder, setOlderState, setPollKey, setPrompt, setPromptPollKey, setReadPendingWaits, setReadPresentation,
    readPending, setReplyRead, setStale, setState, showAnswer, showAnswerDetails, slotsHistory, stale, state, stickToBottom,
    validatedPresentation, visible, wasConnected, workStatus, workStatusRef
  });

  const loadOlder = useOlderTurns({
    autoTabNames, conversationRefresh, dropOlder, fetchPaneConversation, heldFrom, history, lastAnswer, loadingOlder,
    machineId, older, olderCount, olderCursor, olderGeneration, pagePrompts, paneId, prependAnchor, renderedState,
    restoring, scroller, setLoaded, setOlder, setOlderCursor, setOlderState, setPollKey, setState, shownPane, slots,
    stale, timeline
  });

  // Prompts belong to the visible screen, not the native transcript: a Codex directory-trust
  // menu can appear while idle without any file mutation. Keep their independent 2s poll.
  const [promptStale, setPromptStale] = useState(false);
  const failedPromptReads = useRef(0);
  const [readApprovalReflow, setReadApprovalReflow] = useState(0);
  const readApprovalReflowRef = useRef(0);
  const promptGone = ended || agent === null;
  const pollPrompt = connected && !promptGone;
  const blocked = agentStatus === "blocked";
  useChatPrompt({
    answeredPrompt, approvalReflowPromptId, approvalReflowRevision, blocked, catalogNoted, enteredMoves,
    failedPromptReads, fetchPanePromptState, machineId, onApprovalReflowRead, onPendingAnswerDone,
    onPrompt, onRestoredRef, onSuggestionRef, paneId, pollPrompt, prompt, promptGone, promptPollKey, promptRefreshKey,
    readApprovalReflow, readApprovalReflowRef, sentKeyRef, sessionRef, setAnsweredPrompt, setOutcomes, setOutcomesRead,
    setPrompt, setPromptStale, setReadApprovalReflow, setRestored, shownAt, visible
  });

  /** Forgets the reader's scroll input once a scroll has read it: false while one is still unread. */
  const clearReadScrollInput = (): boolean => {
    if (Math.max(scrollUpInputAt.current, scrollDownInputAt.current, pointerDragAt.current, scrollbarInputAt.current) > scrollInputRead.current) return false;
    scrollUpInputAt.current = -Infinity; scrollDownInputAt.current = -Infinity; pointerDragAt.current = -Infinity;
    scrollbarInputAt.current = -Infinity;
    return true;
  };

  const measureEnd = (): void => {
    const node = scroller.current;
    if (!node) return;
    if (!visible || (restoring.current !== null && state.source === "conversation")) { setEndPresentation(null); return; }
    // Every measurement path must respect a pending restore/minimap/page navigation.
    // Only genuinely short content cannot be moved away from its end, unless the reader opened
    // something in it: the records that make it longer must not pull that away (readOpened).
    if (!pagingAway.current) openedAway.current = false;
    if (pagingAway.current && (node.scrollHeight > node.clientHeight || openedAway.current)) {
      setEndPresentation(null);
      return;
    }
    const lastKey = timelineRows.at(-1)?.key;
    const last = lastKey === undefined ? null : node.querySelector<HTMLElement>(`[data-chat-row="${CSS.escape(lastKey)}"]`);
    const viewport = node.getBoundingClientRect();
    const bottom = last?.getBoundingClientRect().bottom;
    const atEnd = node.clientHeight > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 1
      && (lastKey === undefined || (bottom !== undefined && bottom >= viewport.top && bottom <= viewport.bottom + 1));
    setEndPresentation((before) => atEnd
      ? before?.state === state && before.key === presentationKey ? before : { state, key: presentationKey }
      : null);
    if (atEnd) {
      if (!stickToBottom.current) manualLayout.current = false;
      pagingAway.current = false; stickToBottom.current = true;
      clearReadScrollInput();
      setAway(false); setNewMessages(false);
    }
  };
  const measureEndRef = useRef(measureEnd);
  measureEndRef.current = measureEnd;

  const turns = useMemo(() => older.length > 0 ? [...older, ...state.turns] : state.turns, [older, state.turns]);
  const liveStreamActive = liveStream !== null && (liveStream.text !== "" || liveStream.thinking !== "");
  const blank = !ended && chatIsBlank({ loaded, failed: error !== null, transcript: state.source === "conversation", turns: turns.length, older: typeof olderCursor === "string", abandoned: abandoned?.count ?? 0, prompt: prompt !== null, agent });
  const showActivity = connected && loaded && !ended && !blocked && prompt === null && !(greeted && blank);
  const showBackgroundWait = showActivity && settledBackgroundWait && backgroundWaitLine;
  const fallbackWaitVisible = state.source !== "conversation" && showBackgroundWait;
  const followNewRows = useScrollFollow({
    ChatTimeline, active, agentStatus, connected, ended, fallbackWaitVisible, followed, lastScrollTop, liveStreamActive,
    manualLayout, markScrollInput, measureEndRef, navigated, onScrollRef, pagingAway, pointerDragAt, prompt, restoring,
    scrollEndUnheard, scrollEventHeight, scrollGesture, scrollUpInputAt, scrollbarInputAt, scrollbarPress, scroller, selecting, state,
    stickToBottom, strokeHold, timeline, tookPlace, upwardScroll, visible
  });
  const onScroll = (listCorrected = false): void => {
    const node = scroller.current;
    if (node === null || !visible || (restoring.current !== null && state.source === "conversation")) return;
    const distanceFromBottom = node.scrollHeight - node.clientHeight - node.scrollTop;
    const movedBy = node.scrollTop - lastScrollTop.current;
    const scrollingDown = movedBy > 0;
    const scrollingUp = movedBy < 0;
    const place = lastPlace.current;
    lastScrollTop.current = node.scrollTop;
    tookPlace(node);
    const geometry = lastScrollGeometry.current;
    lastScrollGeometry.current = { node, height: node.scrollHeight, viewport: node.clientHeight };
    // a shrink moves the view only before its scroll event: what the list measured while handling it did not
    const heightAtScroll = scrollEventHeight.current ?? node.scrollHeight;
    scrollEventHeight.current = null;
    const shrank = geometry?.node === node
      && (geometry.height - heightAtScroll > READER_ALLOWANCE_PX || node.clientHeight < geometry.viewport);
    if (scrollingUp && scrollbarPress.current !== null) scrollbarPress.current.movedUp = true;
    const directionalInput = scrollingDown ? scrollDownInputAt : scrollUpInputAt;
    if (scrollingUp || scrollingDown) {
      directionalInput.current = Math.max(directionalInput.current, pointerDragAt.current, scrollbarInputAt.current);
      scrollbarInputAt.current = -Infinity;
      scrollInputRead.current = Math.max(scrollInputRead.current, directionalInput.current);
    }
    const byReader = performance.now() - directionalInput.current < SCROLL_INPUT_MS || (scrollingUp && upwardScroll.current);
    const allowance = byReader ? READER_ALLOWANCE_PX : LAYOUT_ALLOWANCE_PX;
    // On first open the list can scroll down to the old end before the transcript grows.
    const stoppedShort = scrollingDown && timeline.current !== null;
    // A held selection can be trimmed by a pixel even when the rounded transcript height is unchanged.
    const selectionTrimmed = selecting.current && -movedBy <= READER_ALLOWANCE_PX;
    const pendingBubbleLeft = performance.now() - pendingBubbleRemovedAt.current < PENDING_BUBBLE_SHRINK_MS;
    // A follower's view the browser keeps a pixel inside a view whose height changed, heard only after the
    // transcript grew below (a box the list never measured): at the end at the last place the chat took in, no more
    // than that pixel below it now, and no gesture of the reader's under way. The room that grew is followed; any
    // further move up, or one a held stroke or scrollbar makes, is the reader's.
    const wentUp = place === null ? distanceFromBottom : place.end - node.scrollTop;
    const grewBelow = place !== null && place.end - place.top <= READER_ALLOWANCE_PX && wentUp <= READER_ALLOWANCE_PX
      && distanceFromBottom - wentUp > READER_ALLOWANCE_PX && !followHeld() && scrollbarPress.current === null;
    const layoutMoved = !byReader && (listCorrected || stoppedShort || (scrollingUp && (shrank || grewBelow || selectionTrimmed || pendingBubbleLeft)));
    const readingUp = scrollingUp && (byReader || (!layoutMoved && distanceFromBottom > LAYOUT_ALLOWANCE_PX));
    if (readingUp) navigated();
    if ((!pagingAway.current || scrollingDown) && distanceFromBottom <= 1) pagingAway.current = false;
    if (readingUp && distanceFromBottom > allowance && stickToBottom.current && !pagingAway.current) {
      pagingAway.current = true;
      dropPendingListScroll(timeline.current);
    }
    // A held scrollbar thumb may not send any pointermove: let pointerup resolve that gesture first. Under a finger the lift follows the end (release).
    if (layoutMoved && stickToBottom.current && !pagingAway.current && !manualLayout.current && !selecting.current
      && scrollbarPress.current === null && strokeHold.current !== "touch" && distanceFromBottom > READER_ALLOWANCE_PX) {
      if (!listEndPadded(node)) {
        layoutScroll(node, () => { node.scrollTop = node.scrollHeight; });
        followed(node.scrollTop);
      }
      else if (scrollingUp && distanceFromBottom > LAYOUT_ALLOWANCE_PX) void timeline.current?.scrollToEnd({ animated: false, layoutScroll: true });
    }
    if (!stickToBottom.current || readingUp || pagingAway.current) {
      const following = !pagingAway.current && distanceFromBottom <= allowance;
      if (following && !stickToBottom.current) manualLayout.current = false;
      stickToBottom.current = following;
    }
    // the last move of a scroll stroke whose scrollend came first has been judged with the stroke held: it lets go
    if (scrollEndUnheard.current) {
      scrollEndUnheard.current = false;
      if (strokeHold.current === "scroll") strokeHold.current = null;
    }
    setAway(!stickToBottom.current);
    measureEnd();
    if (stopRestore.current !== null) return;
    if (loaded && state.source === "conversation") rememberPlace(node);
    if (node.scrollTop < LOAD_OLDER_PX && olderState === "idle") void loadOlder();
  };
  onScrollRef.current = onScroll;
  const rememberPlace = (node: HTMLDivElement): void => {
    if (stickToBottom.current) {
      rememberChatPosition(paneStorageId(machineId, paneId), {
        historyId: history.current ?? null, turn: "", offset: 0, atEnd: true,
      });
      return;
    }
    const { top, bottom } = node.getBoundingClientRect();
    let first: { key: string; top: number } | null = null;
    for (const row of node.querySelectorAll<HTMLElement>("[data-chat-row]")) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top && rect.top < bottom && (first === null || rect.top < first.top)) first = { key: row.dataset.chatRow ?? "", top: rect.top };
    }
    const index = first === null ? undefined : rowPositions.get(first.key);
    const row = index === undefined ? undefined : timelineRows[index];
    if (row === undefined || first === null) return;
    rememberChatPosition(paneStorageId(machineId, paneId), {
      historyId: history.current ?? null,
      turn: row.turn === null ? `outcome|${row.outcome.id}` : chatTurnAnchor(row.turn),
      offset: first.top - top,
      atEnd: false,
    });
  };
  const readOpened = useCallback((): void => {
    navigationRef.current += 1;
    restoring.current = null;
    if (!stickToBottom.current) return;
    pagingAway.current = true; stickToBottom.current = false; openedAway.current = true;
    dropPendingListScroll(timeline.current);
    const node = scroller.current;
    if (node !== null) node.scrollTo({ top: node.scrollTop, behavior: "instant" });
    setAway(true);
  }, [navigationRef]);
  const scrollToBottom = (source: "reader" | "layout"): void => {
    const node = scroller.current;
    if (node === null) return;
    restoring.current = null;
    stopRestore.current?.();
    pagingAway.current = false; stickToBottom.current = true;
    manualLayout.current = false;
    if (source === "reader") upwardScroll.current = false;
    rememberPlace(node);
    if (timeline.current) void timeline.current.scrollToEnd({ animated: false, layoutScroll: source === "layout" });
    else node.scrollTo({ top: node.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    measureEnd();
  };
  useLayoutEffect(() => {
    if (localSend === undefined || seenLocalSend.current === localSend.key) return;
    seenLocalSend.current = localSend.key;
    if (localSend.navigationGeneration === navigationRef.current) {
      // This send resumes following. A scroll already read before it must not make the
      // list's upward correction when the sent bubble becomes a turn look like another gesture.
      if (clearReadScrollInput()) upwardScroll.current = false;
      scrollToBottom("layout");
    }
  }, [localSend]);
  useEffect(() => { if (!paneVisible) navigationRef.current += 1; }, [paneVisible, navigationRef]);
  useEffect(() => () => { navigationRef.current += 1; }, [navigationRef]);
  useLayoutEffect(() => {
    if (!pageScroll || covered) return;
    const scroll = (direction: -1 | 1) => {
      const node = scroller.current;
      if (!node) return;
      const prose = node.querySelector<HTMLElement>(".chat-turn-agent > .markdown, .chat-bubble") ?? node;
      const style = getComputedStyle(prose);
      const lineHeight = parseFloat(style.lineHeight);
      const rowHeight = Number.isFinite(lineHeight) ? lineHeight : parseFloat(style.fontSize);
      const distance = pageScrollDistance(node.clientHeight, rowHeight, PAGE_OVERLAP_ROWS);
      const before = node.scrollTop;
      node.scrollTo({ top: before + direction * distance, behavior: "instant" });
      const moved = node.scrollTop !== before;
      const gap = node.scrollHeight - node.clientHeight - node.scrollTop;
      // PageUp may already be clamped at the start, with the scroll that got there still undelivered.
      const pageUp = direction < 0 && (moved || (stickToBottom.current && gap > READER_ALLOWANCE_PX));
      if (moved || (pageUp && before < lastScrollTop.current)) markScrollInput(direction);
      if (pageUp) {
        pagingAway.current = true;
        dropPendingListScroll(timeline.current);
      }
      if (moved) lastScrollTop.current = before;
      // A physical end may still report a positive subpixel gap, even with no movement.
      if (direction > 0 && gap <= READER_ALLOWANCE_PX) pagingAway.current = false;
      onScroll();
    };
    pageScroll.current = scroll;
    return () => { if (pageScroll.current === scroll) pageScroll.current = null; };
  });
  const stopped = useMemo(() => stoppedTurn(turns, restored), [turns, restored]);
  if (stopped !== null) lastStopped.current = stopped;
  const goneOut = goingCancel !== null && !pendingRows.some((row) => row.id === goingCancel.id && row.state !== "sending");
  const hiddenTurn = stopped ?? (endsWithTurn(turns, cancelledAtSend) ? cancelledAtSend : null)
    ?? (goneOut && endsWithTurn(turns, goingCancel.turn) ? goingCancel.turn : null);
  const hiddenSend = restored ?? hiddenTurn?.text ?? null;
  const shownTurns = useMemo(() => hiddenTurn !== null ? turns.slice(0, -1) : turns, [turns, hiddenTurn]);
  heldPage.current = state.turns;
  const finishedBeforeSend = sentOver !== null && sentOver.page === state.turns ? sentOver.turn : null;
  const lastTranscriptTurn = state.source === "conversation" ? shownTurns.at(-1) : undefined;
  const beforeFirstRecord = historyId === undefined && shownTurns.length === 0 && agent !== null
    && (state.source === "conversation" || state.unavailable === "not_found");
  const drawTranscript = state.source === "conversation" || (beforeFirstRecord && liveStreamActive);
  const { turn: lastShownTurn, syntheticAssistant } = useMemo(() =>
    mergeLiveStreamTail(lastTranscriptTurn, drawTranscript ? liveStream : null, finishedBeforeSend),
  [drawTranscript, lastTranscriptTurn, liveStream, finishedBeforeSend]);
  const lastShownIndex = shownTurns.length - (syntheticAssistant ? 0 : 1);
  const stats = useMemo(() => loaded && state.source === "conversation" ? sessionStats(shownTurns, olderCursor === null, transcriptBytes) : null,
    [loaded, state.source, shownTurns, olderCursor, transcriptBytes]);
  const statsView = useRef(Symbol("chat view")).current;
  useEffect(() => { publishSessionStats(machineId, paneId, statsView, stats); }, [machineId, paneId, statsView, stats]);
  useEffect(() => () => publishSessionStats(machineId, paneId, statsView, null), [machineId, paneId, statsView]);
  // Without native activity the chat's is herdr's status, which can rest before a read holds the turn's answer:
  // the turn stays at work until one does. Before paint, so no frame shows it ended with no answer.
  const answerEdge = useRef<{ pane: string; status: AgentStatus | undefined }>({ pane: paneId, status: agentStatus });
  useLayoutEffect(() => {
    const seen = answerEdge.current;
    answerEdge.current = { pane: paneId, status: agentStatus };
    if (seen.pane !== paneId || seen.status !== "working" || !isAgentAtRest(agentStatus)) return;
    if (state.source !== "conversation" || state.conversationSource === "scrollback" || state.activity !== undefined || lastShownTurn === undefined) return;
    if (lastShownTurn.role === "assistant" && endedOnAnswer(lastShownTurn)) return;
    setAnswerWait({ pane: paneId, page: state.turns });
  }, [paneId, agentStatus]);
  const awaitedPage = awaitingAnswer ? state.turns : null;
  useEffect(() => {
    if (answerWait === null) return;
    const timer = window.setTimeout(() => setAnswerWait(null), ANSWER_READ_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [answerWait, awaitedPage]);
  const lastSplit = lastShownTurn !== undefined && (isLiveWorkTurn(lastShownTurn, true, workStatus, finishedBeforeSend) || liveStreamActive) ? splitTurn(lastShownTurn.parts) : null;
  const workBlockLive = lastSplit !== null && (visibleWorkParts(lastSplit.work, showThinking).length > 0 || lastSplit.answer.length === 0);
  const answerOnlyLive = lastSplit !== null && !workBlockLive;
  const answeredRow = lastShownTurn?.role === "assistant" && endedOnAnswer(lastShownTurn) ? slots.current.rows[shownTurns.length - 1]?.key ?? null : null;
  const restedUnder = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (isAgentAtRest(workStatus) && answeredRow !== null) restedUnder.current = answeredRow;
  }, [workStatus, answeredRow]);
  const afterAnswer = workStatus === "working" && lastShownTurn !== finishedBeforeSend && answeredRow !== null;
  const answerTurn = afterAnswer && restedUnder.current === answeredRow ? answeredRow : null;
  const [lagOutFor, setLagOutFor] = useState<string | null>(null);
  useEffect(() => {
    if (answerTurn === null) { setLagOutFor(null); return; }
    const timer = window.setTimeout(() => setLagOutFor(answerTurn), ANSWER_STATUS_LAG_MS);
    return () => window.clearTimeout(timer);
  }, [answerTurn, paneId]);
  const answerLagOut = answerTurn !== null && lagOutFor === answerTurn;
  const activityReserved = afterAnswer && !answerLagOut;
  const activityClass = activityReserved ? "chat-activity-reserved invisible" : "chat-activity";
  const empty = state.source === "conversation" ? turns.length === 0 : agent === null && (state.scrollback ?? "").trim() === "";
  const known = loaded && error === null && !ended && state.source === "conversation";
  const held = turns.length + (abandoned?.count ?? 0);
  useLayoutEffect(() => {
    onRead?.(paneId, known ? { blank, turns: held, history: historyId } : null);
  }, [onRead, paneId, known, blank, held, historyId]);
  useLayoutEffect(() => () => onRead?.(paneId, null), [onRead, paneId]);

  const rowSlots = slots.current.rows;
  const timelineScope = JSON.stringify(slots.current.scope);
  useEffect(() => setViewer(null), [timelineScope]);
  const rowMemories = useMemo(() => new Map<string, ChatRowMemory>(), [timelineScope]);
  const shownOutcomes = useMemo(() => {
    if (historyMove === null || historyMove.history !== historyId) return outcomes;
    if (moveMade.current === null) {
      moveMade.current = moveCommand(outcomes, historyMove);
      if (moveMade.current !== null) enteredMoves.current?.add(moveMade.current.id);
    }
    return afterMove(outcomes, historyMove, moveMade.current, shownTurns);
  }, [outcomes, historyMove, historyId, shownTurns]);
  const withOutcomes = useMemo(() => outcomeRows(shownTurns, shownOutcomes, { restored: hiddenSend, beginningLoaded: olderCursor === null }), [shownTurns, shownOutcomes, hiddenSend, olderCursor]);
  const syntheticKey = syntheticAssistant ? firstReplyKey.current
    ?? `${beforeFirstRecord ? "first:" : ""}${nextChatRowSlotKey(slots.current)}` : null;
  const syntheticScope = slots.current.scope;
  const syntheticSlot = slots.current.nextSlot;
  // A message this browser sent that the pane has not written as a turn yet: Claude records the user
  // turn only when its next turn starts, so without this the chat would show nothing at all.
  const waitKey = waitingKey(machineId, paneId);
  const sentWaiting = useWaitingSends(machineId, paneId, connected);
  const waitingShown = sentWaiting.length > 0 && state.source === "conversation";
  const transcriptRows = useMemo((): ChatRow[] => {
    return withOutcomes.map((row, index): ChatRow => {
      if (row.kind === "sent") return { key: `outcome:${row.outcome.id}`, turn: null, outcome: row.outcome, beforeUser: false };
      const slot = rowSlots[row.index];
      if (!slot) throw new Error("A loaded chat turn has no row identity");
      const turn = shownTurns[row.index]!;
      const next = withOutcomes[index + 1];
      const beforeUser = turn.role === "assistant" && next !== undefined && (next.kind === "sent" || shownTurns[next.index]!.role === "user");
      return { key: slot.key, turn, index: row.index, outcome: row.outcome, beforeUser };
    });
  }, [withOutcomes, shownTurns, rowSlots]);
  const timelineRows = useMemo((): ChatRow[] => {
    const rows: ChatRow[] = syntheticKey === null ? transcriptRows
      : [...transcriptRows, { key: syntheticKey, turn: EMPTY_LIVE_TURN, index: shownTurns.length, outcome: null, beforeUser: false }];
    // The answer a waiting copy's turn will be recorded after is spaced as before a user's turn from the send
    // on, so nothing above the copy moves when that turn is recorded.
    const answer = waitingShown ? answerBeforeWaitingCopy(rows, syntheticKey !== null) : -1;
    return answer < 0 ? rows : rows.map((row, index) => index === answer ? { ...row, beforeUser: true } : row);
  }, [syntheticKey, shownTurns.length, transcriptRows, waitingShown]);
  const [liveTail] = useState(createLiveChatTail);
  const committedRows = useRef(timelineRows);
  const listRows = useMemo(() => !manualLayout.current && !selecting.current && onlyAssistantTailChanged(committedRows.current, timelineRows)
    ? committedRows.current : timelineRows, [timelineRows]);
  const liveTurn = listRows !== timelineRows || lastShownTurn !== lastTranscriptTurn ? lastShownTurn : undefined;
  const liveRowKey = syntheticKey ?? rowSlots[lastShownIndex]?.key;
  // Publish after the matching list/snapshot commits, before paint. A delta must not
  // propagate context through the list, and a stale overlay must not paint on a new row.
  useLayoutEffect(() => {
    committedRows.current = listRows;
    if (syntheticKey !== null) syntheticSlotRef.current = { scope: syntheticScope, slot: syntheticSlot };
    if (beforeFirstRecord && syntheticKey !== null) firstReplyKey.current = syntheticKey;
    liveTail.publish(liveRowKey, liveTurn);
  }, [liveTail, liveRowKey, liveTurn, listRows, syntheticKey, syntheticScope, syntheticSlot, beforeFirstRecord]);
  const rowPositions = useMemo(() => {
    const positions = new Map<string, number>();
    listRows.forEach((row, index) => positions.set(row.key, index));
    return positions;
  }, [listRows]);
  const revealTurn = useChatRestore({
    connected, conversationRefresh, error, history, loadOlder, loaded, machineId, navigated, newestFailed, olderCount,
    olderCursor, olderGeneration, olderState, outcomes, outcomesRead, pagingAway, paneId, pollPrompt, prependAnchor,
    rememberPlace, restorePages, restoring, revealTick, revealing, rowMemories, scrollToBottom, scroller, setAway,
    setRevealTick, shownTurns, state, stickToBottom, stopRestore, timeline, timelineRows, visible
  });
  useLayoutEffect(() => { measureEnd(); }, [state, liveStreamActive, older, outcomes, visible, presentationKey, prompt, error, loaded, ended, ChatTimeline, away]);
  useEffect(() => () => stopRestore.current?.(), []);
  const jumpToTurn = useCallback((index: number) => {
    restoring.current = null;
    stopRestore.current?.();
    pagingAway.current = true; stickToBottom.current = false; setAway(true);
    navigationRef.current += 1;
    void timeline.current?.scrollToIndex({ index, animated: false, viewPosition: 0 });
  }, [navigationRef]);
  const minimapWheel = useCallback((deltaY: number) => {
    if (deltaY !== 0) scrollGesture(deltaY < 0 ? -1 : 1);
  }, [scrollGesture]);
  const focusPrompt = useCallback(() => {
    const card = promptDock?.querySelector<HTMLElement>(".prompt-card");
    if (!card) return;
    const control = card.querySelector<HTMLElement>(".prompt-card-options button:not([disabled]), .prompt-card-options input:not([disabled])") ?? card.querySelector<HTMLElement>("button:not([disabled]), input:not([disabled])");
    control?.focus();
  }, [promptDock]);
  const promptUp = prompt !== null;
  const openTerminal = useMemo(() => onOpenTerminal ? () => onOpenTerminal("") : undefined, [onOpenTerminal]);
  const outcomeActions = useMemo((): OutcomeActions => ({ answer: promptUp ? focusPrompt : null, terminal: onOpenTerminal ?? null }), [promptUp, focusPrompt, onOpenTerminal]);

  useEffect(() => {
    if (loaded && ChatTimeline !== null && state.source === "conversation" && openedWithRef.current?.scope !== timelineScope) {
      openedWithRef.current = { scope: timelineScope, lastKey: timelineRows.at(-1)?.key ?? null };
    }
  }, [loaded, ChatTimeline, state.source, timelineScope, timelineRows]);

  const renderTranscriptTurn = useCallback((row: TranscriptRow, turn: ConversationTurn, isLast: boolean) => {
    const live = isLiveWorkTurn(turn, isLast, workStatus, finishedBeforeSend) || (isLast && liveStreamActive);
    const opened = openedWithRef.current;
    const arrived = isLast && opened !== null && opened.scope === timelineScope && row.key !== opened.lastKey;
    return <RenderBoundary resetKey={live ? turn : turnRevision(turn, true)} fallback={() => <p className="chat-inline-state chat-inline-error" data-pane-content-error>{t("This message can't be shown here. The terminal has it.")}</p>}>
      <Turn paneId={paneId} agent={agent} turn={turn} rowKey={row.key} live={live} waiting={isWaitingWorkTurn(live, agentStatus)} showThinking={showThinking}
        expandThinking={expandThinking} foldWork={foldWork} foldUpdates={foldUpdates} requestDetails skills={skillMatcher} userSkills={skillMatcher} outcome={row.outcome} outcomeActions={outcomeActions} arrived={arrived} />
    </RenderBoundary>;
  }, [liveStreamActive, timelineScope, workStatus, finishedBeforeSend, t, paneId, agent, agentStatus, showThinking, expandThinking, foldWork, foldUpdates, skillMatcher, outcomeActions]);
  const renderTurn = useCallback((row: ChatRow) => row.turn === null
    ? <OutcomeRow outcome={row.outcome} actions={outcomeActions} skills={skillMatcher} />
    : <ChatTranscriptRow row={row} tail={row.index === lastShownIndex ? liveTail : null} render={renderTranscriptTurn} />,
  [lastShownIndex, liveTail, renderTranscriptTurn, outcomeActions, skillMatcher]);
  const shownTitle = title?.trim() ?? "";
  const logLabel = shownTitle !== "" && shownTitle !== paneId ? t("conversation of {pane}", { pane: shownTitle }) : t("Conversation");
  const header = useMemo(() => <>
      {/* the conversation below is not all the file holds: a /tree left these behind, and pi moved
          its leaf without writing anything, so nothing here could say they were ever there. First
          in the transcript, because paging back would otherwise drop them under their own heading */}
      {state.source === "conversation" && abandoned !== null && abandoned.count > 0 && (
        <details className={CHAT_ABANDONED_CLS}>
          <summary className={`${CHAT_COMPACT_SUMMARY_CLS} italic`}>{t(abandoned.branches > 1
            ? abandoned.count === 1 ? "{n} earlier turn on {b} branches you navigated away from" : "{n} earlier turns on {b} branches you navigated away from"
            : abandoned.count === 1 ? "{n} earlier turn on a branch you navigated away from" : "{n} earlier turns on a branch you navigated away from",
            { n: abandoned.count, b: abandoned.branches })}</summary>
          {abandoned.summary !== null
            ? <div className={CHAT_COMPACT_TEXT_CLS}><Markdown>{abandoned.summary}</Markdown></div>
            : <p className="chat-abandoned-note mt-[var(--space-2)] mb-0 text-text-dim">{t("pi kept them in the session file but answers from the branch you chose. Use /tree in the terminal to go back.")}</p>}
        </details>
      )}
      {/* one button in every state: swapping it for a status line of another height would shift the reader */}
      {state.source === "conversation" && typeof olderCursor === "string" && (
        <button type="button" className="btn btn-ghost chat-older self-center min-h-[var(--control-h)] text-text-dim text-xs" disabled={olderState === "loading" || stale} onClick={() => void loadOlder()}>
          {t(olderState === "loading" ? "Loading earlier messages…" : olderState === "failed" ? "Couldn't load earlier messages — retry" : "Earlier messages")}
        </button>
      )}
      {state.source === "conversation" && olderCursor === null && older.length > 0 && <p className="chat-endcap self-center m-0 text-text-dim text-xs w-full flex items-center gap-[var(--space-2)] before:content-[''] before:flex-1 before:border-t-[length:var(--hairline)] before:border-t-border after:content-[''] after:flex-1 after:border-t-[length:var(--hairline)] after:border-t-border">{t("beginning of conversation")}</p>}
  </>, [state.source, abandoned, olderCursor, olderState, stale, loadOlder, older.length, t]);
  // the chat's one wait is a live region in the footer from the view's first render, clipped while
  // empty (never display: none); its words land a frame after it (lib/useAnnouncedText.ts).
  const waiting = error !== null && failedReadWaits(error.kind, failures, readPendingWaits);
  const lastWaitingCount = useRef(sentWaiting.length);
  useLayoutEffect(() => {
    // A recorded turn can replace the lost footer height. Mark the removal before the
    // scroll event so the browser's upward correction does not look like a new gesture.
    if (sentWaiting.length < lastWaitingCount.current) pendingBubbleRemovedAt.current = performance.now();
    lastWaitingCount.current = sentWaiting.length;
  }, [sentWaiting.length]);
  const turnsRead = loaded && error === null && !stale && state.source === "conversation";
  const lastAnnounced = useRef<{ scope: string; key: string | null } | null>(null);
  const [replyAnnouncement, setReplyAnnouncement] = useState<{ scope: string; key: string; text: string } | null>(null);
  const replyWords = useReplyAnnouncement({
    canAnnounce, lastAnnounced, older, replyAnnouncement, replyRead, rowSlots, setReplyAnnouncement, state,
    timelineScope, turnsRead, workStatus
  });
  // the sends the last settling matched to their turns, for the send timings below
  const settledSends = useRef<ReturnType<typeof settleWaitingSends>>(undefined);
  useSendTimings({
    active, away, connected, covered, machineId, paneId, pendingRows, scroller, sentWaiting, settledSends, state, timelineRows, turns, turnsRead, visible,
    waitKey
  });
  const showHermesWait = useHermesReplyWait({
    scope: JSON.stringify([waitKey, presentationKey]),
    enabled: agent === "hermes" && connected && !ended && !blocked && prompt === null && !backgroundWait && activity === "idle",
    loaded, sends: sentWaiting, matches: settledSends, tail: state.turns.at(-1),
  });
  const waitWords = useAnnouncedText(!loaded && error === null ? t("Loading conversation…") : waiting ? t("Waiting for the PC…") : null);
  // no read of this agent's conversation has answered yet (a failed one counts as `loaded`) and nothing of it is on
  // screen: the read has the whole chat to say how it goes
  const firstRead = state === EMPTY_STATE && agent !== null && timelineRows.length === 0 && sentWaiting.length === 0;
  const retryRead = useCallback(() => {
    readPending.end(); setReadPendingWaits(true); setFailures(0);
    if (!firstRead) { conversationRefresh.refresh(); return; }
    // the first read starts over: it loads until the one read that is left settles
    setError(null); setErrorStatus(null); setLoaded(false); conversationRefresh.restart();
  }, [firstRead, readPending, conversationRefresh]);
  const loading = firstRead && (error === null ? !loaded : waiting);
  const endedTurn = useMemo(() => showDelegatedTasks ? lastEndedTurn(state.turns, isAgentAtRest(workStatus)) : null, [showDelegatedTasks, state.turns, workStatus]);
  const asksOn = useSettingsSelector((settings) => settings.collie);
  // the answers whose own turn is loaded: their card's line goes (AskCards)
  const answeredAsks = useMemo(() => turns.flatMap((turn) => turn.role === "user" ? askAnswerOf(userText(turn))?.id ?? [] : []).join(" "), [turns]);
  const footer = useMemo(() => <>
      <p className={waitWords === null || (loading && !waiting) ? "visually-hidden" : "chat-inline-state"} role="status">{waitWords}</p>
      {loading && <ChatLoading />}
      <AskCards paneId={paneId} interactive={interactive && !watching} answered={answeredAsks} onOpenTerminal={openTerminal} />
      {showDelegatedTasks ? <DelegationCards paneId={paneId} interactive={interactive && !watching} endedTurn={endedTurn} /> : <DelegationNotes />}
      {waitingShown && <SentWaitingList sends={sentWaiting} paneKey={waitKey} agent={agent}
        resting={isAgentAtRest(workStatus)} onOpenTerminal={openTerminal} />}
      {error !== null && !waiting && (errorStatus === 401
        ? <p className="chat-inline-state chat-inline-error" role="alert">{t("locked — the token gate is asking again")}</p>
        : firstRead ? <ChatFirstReadFailure failure={error} onRetry={retryRead} onOpenTerminal={openTerminal} />
        : <FailureLine action={t("Couldn't load the conversation")} failure={error} onRetry={retryRead} />)}
      {stale && error === null && <p className="chat-inline-state" role="status">{t("Updates paused — waiting for the agent's next activity")}</p>}
      {loaded && error === null && agent === "grok" && state.source !== "conversation" && state.unavailable === undefined && <p className="chat-inline-state" role="status">{t("Grok chat is unavailable. Open Terminal to see activity and tool calls.")}</p>}
      {loaded && error === null && agent === "agy" && state.source !== "conversation" && state.unavailable === undefined && <p className="chat-inline-state" role="status">{t("Antigravity chat is unavailable. Open Terminal to see activity and tool calls.")}</p>}
      {loaded && error === null && agent === "copilot" && state.source === "scrollback" && state.hint === "copilot_ui_server" && <p className="chat-inline-state" role="status">{t("Copilot chat is unavailable. On Linux, starting Copilot with copilot --ui-server --port=0 may help. Its local API has no authentication: any program on this PC can control that session.")}</p>}
      {/* The agent's activity, where no open work block says it: before the turn has an assistant or
          tool row (Claude Code's spinner writes nothing to the transcript), and while a native turn
          thinks (a work block's head says Working). Without native activity the pane status stands
          in. One Working at a time, so none before the first read: its rows may hold the running
          turn's own head. None seen under an answer while the status may still be catching up with it. */}
      {showActivity && activity !== "idle" && (activity === "thinking" || !workBlockLive) && (workBlockLive
        ? <ChatActivityLine className={activityClass} reserved={activityReserved} label={t("Thinking…")} />
        : answerOnlyLive
          ? <ChatActivityLine className={activityClass} reserved={activityReserved} label={activity === "thinking" ? t("Thinking…") : t("Working…")} elapsed startedAt={lastShownTurn?.ts ?? null} />
          : <PendingWorkHead className={activityClass} reserved={activityReserved} title={activity === "thinking" ? t("Thinking…") : t("Working…")} />)}
      {showHermesWait && <ChatActivityLine className="chat-activity" reserved={false} label={t("Waiting for a response…")} />}
      {showBackgroundWait && <ChatActivityLine className={activityClass} reserved={activityReserved} label={t("Waiting for background tasks…")} />}
      {loaded && empty && recap === null && error === null && prompt === null && activity === "idle" && !showBackgroundWait && !showHermesWait && !(greeted && blank) && sentWaiting.length === 0 && <div className="chat-empty"><AgentMark agent={agent ?? "agent"} size={32} /><p>{t("No conversation yet — say something below")}</p></div>}
      {(agentSessionLastSeen || (state.openCodeSession !== undefined && state.openCodeSession !== agentSession)) && loaded && !empty && !ended && <p className="chat-inline-state chat-last-seen" role="status">
        {t("Showing the last session OpenCode reported in this pane. OpenCode may show another one now.")}
        {openTerminal && <> <button type="button" className={CHAT_OUTCOME_ACTION_CLS} onClick={openTerminal}>{t("Open Terminal to confirm")}</button></>}
      </p>}
      {visible && recap !== null && prompt === null && agent !== null && <dl className="chat-agent-recap">
        <div>
          <dt><History aria-hidden="true" />{t("{agent} recap", { agent: agentDisplayName(agent) })}</dt>
          <dd dir="auto">{recap.summary}</dd>
        </div>
        {recap.next && <div>
          <dt><CornerDownRight aria-hidden="true" />{t("Next step")}</dt>
          <dd dir="auto">{recap.next}</dd>
        </div>}
      </dl>}
      {ended && <p className="chat-endcap self-center m-0 text-text-dim text-xs w-full flex items-center gap-[var(--space-2)] before:content-[''] before:flex-1 before:border-t-[length:var(--hairline)] before:border-t-border after:content-[''] after:flex-1 after:border-t-[length:var(--hairline)] after:border-t-border">{t("terminal ended")}</p>}
  </>, [paneId, waitWords, answeredAsks, firstRead, loading, sentWaiting, state.source, state.unavailable, waitKey, agent, workStatus, openTerminal, error,
    waiting, errorStatus, retryRead, loaded, stale, showActivity, activity, workBlockLive, activityClass,
    activityReserved, answerOnlyLive, showBackgroundWait, showHermesWait, empty, prompt, greeted, blank,
    ended, agentSessionLastSeen, agentSession, state.openCodeSession, interactive, watching, visible, recap, showDelegatedTasks, endedTurn, t]);
  const transcript = useMemo(() => ChatTimeline === null ? null : <ChatTimeline
    rows={listRows}
    positions={rowPositions}
    scope={timelineScope}
    source={state.conversationSource}
    scroller={scroller}
    listRef={timeline}
    following={stickToBottom}
    manualLayout={manualLayout}
    selecting={selecting}
    followHeld={followHeld}
    memories={rowMemories}
    header={header}
    footer={footer}
    label={logLabel}
    onScroll={onTimelineScroll}
    onFollowed={followed}
    onOpen={readOpened}
    renderRow={renderTurn}
  />, [ChatTimeline, listRows, rowPositions, timelineScope, state.conversationSource, rowMemories, header, footer, logLabel,
    onTimelineScroll, followed, readOpened, renderTurn]);
  const jumpBase = "btn chat-new-messages chat-virtual-jump bg-surface-overlay border-border-hairline-active hover-fine:hover:enabled:border-border-strong z-[var(--z-popover)] bottom-[calc(var(--space-2)+var(--composer-over,0px))] left-1/2 min-h-[var(--control-h)] -translate-x-1/2 shadow-menu [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] [@media(pointer:coarse)]:touch-manipulation";
  const jump = newMessages ? <button type="button" className={jumpBase} onClick={() => scrollToBottom("reader")}>{t("New messages")} <ArrowDown aria-hidden="true" /></button>
    : away && <button type="button" className={`${jumpBase} is-icon w-[var(--control-h)] p-0 justify-center rounded-pill [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]`} aria-label={t("Jump to latest")} title={t("Jump to latest")} onClick={() => scrollToBottom("reader")}><ArrowDown aria-hidden="true" /></button>;
  return <ChatMarkdownImages paneId={paneId} cwd={cwd} connected={connected} onOpen={openMarkdownImage}><FileNameLookupContext.Provider value={fileNames}><ChatPaneContext.Provider value={paneId}><AsksOnContext.Provider value={asksOn}><ChatHistoryContext.Provider value={historyId ?? ""}><ImageViewerContext.Provider value={openViewer}><ToolPathRootContext.Provider value={toolPathRoot(cwd)}>
    {/* a reader away from the end has not seen the answer a finish lands there: presented only at the end */}
    <div className="chat-frame" data-pane-content={active && visible && !covered && connected && !ended && loaded && error === null && !away && !newMessages
      && endPresentation?.state === state && endPresentation.key === presentationKey
      && (agentStatus !== "done" || conversationFinishPresented({ source: state.conversationSource, turns: state.turns }))
      && readPresentation === presentationKey && (state.source === "conversation" ? ChatTimeline !== null : agent === null) ? presentationKey : undefined}>
    <div className="chat-frame-body">
    <p className="visually-hidden chat-announcement" aria-live={canAnnounce ? "polite" : "off"} aria-atomic="true">{replyWords && <span key={replyAnnouncement?.key}>{replyWords}</span>}</p>
    {drawTranscript ? ChatTimeline === null
      ? <div className="chat-view chat-view-virtual" role="log" aria-live="off" aria-label={logLabel}>
        <div className="chat-transcript chat-transcript-virtual">
          <div className="chat-virtual-header">{header}</div>
          <div className="chat-virtual-footer">{footer}</div>
        </div>
      </div>
      : transcript
      : <div className="chat-view" ref={scroller} onScroll={() => onScroll()} role="log" aria-live="off" aria-label={logLabel}>
      <div className="chat-transcript" data-conversation-source={state.conversationSource}>
        <ChatFallback key={agent === "codex" ? JSON.stringify([machineId, paneId, agentSession]) : undefined}
          paneId={paneId} agent={agent} visible={visible && (agent !== "codex" || connected && !ended && !covered)} onMessages={followNewRows}
          messages={state.messages} scrollback={state.scrollback} outcomes={outcomes} restored={restored} actions={outcomeActions} skills={skillMatcher}
          unavailable={state.hint !== undefined ? undefined : state.unavailable} onOpenTerminal={openTerminal} onViewCodex={viewCodex} />
        {footer}
      </div>
    </div>}
    {state.source === "conversation" && <ChatMinimap rows={listRows} positions={rowPositions} scroller={scroller} onJump={jumpToTurn} onWheel={minimapWheel} />}
    {jump}
    {/* only a pane this device may send to takes quotes and comments: they go with its next message */}
    {state.source === "conversation" && interactive && !readOnly && !ended && <ReplyCommentAction scroller={scroller} storageKey={replyCommentsKey(paneStorageId(machineId, paneId))} paneKey={quotable ? paneStorageId(machineId, paneId) : null} />}
    </div>
    </div>
  {/* The prompt card is not part of the transcript: it is drawn on the composer's column, over the
      input card, where PaneTerminal keeps its place. The prompt itself (its poll, the answer, the
      re-read) stays here. */}
  {prompt !== null && promptDock !== null && createPortal(
    <PromptCard key={promptOccurrence.current.count} paneId={paneId} prompt={prompt} {...(onAnswerMayRemain ? { onAnswerMayRemain: () => onAnswerMayRemain(machineId, paneId) } : {})} context={promptContext} watching={watching} answered={answeredPrompt === prompt.id} refreshing={refreshingApproval} stale={promptStale} screenWords={screenWordsToShow(prompt, state.source === "conversation" ? state.turns : [])} typedAnswer={pendingAnswer?.promptId === prompt.id ? pendingAnswer.answer : null} onTypedAnswerDone={() => onPendingAnswerDone?.(paneId, prompt.id)} onPromptChanged={() => setPromptPollKey((key) => key + 1)} initialText={heldCardText?.promptId === prompt.id && heldCardText.session === agentSession ? heldCardText.text : undefined} onTextChange={(text, cardGone) => trackCardText(prompt.id, cardLifetime, text, cardGone)} onAnswered={(toMessageBox) => {
      onPromptAnswered?.(toMessageBox);
      setAnsweredPrompt(prompt.id);
      lastPrompts.delete(paneStorageId(machineId, paneId));
      if (prompt.steps) setPromptPollKey((key) => key + 1);
      setPollKey((key) => key + 1);
      setPromptPollKey((key) => key + 1);
      onPendingAnswerDone?.(paneId, prompt.id);
    }} />, promptDock)}
  {viewer !== null && <ImageLightbox images={viewer.images} index={viewer.index} onClose={closeViewer} />}
  {historyPane !== null && historyPane === codexPane && <CodexHistoryDialog paneId={paneId} onClose={() => setHistoryPane(null)} />}
  {onCloseSearch && <ConversationSearch onViewCodex={viewCodex} paneId={paneId} agent={agent} historyId={historyId} title={title} onClose={onCloseSearch} onPick={revealTurn} />}
  </ToolPathRootContext.Provider></ImageViewerContext.Provider></ChatHistoryContext.Provider></AsksOnContext.Provider></ChatPaneContext.Provider></FileNameLookupContext.Provider></ChatMarkdownImages>;
});
