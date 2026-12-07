import { layoutScroll } from "../lib/layoutScroll.ts";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, SquareTerminal } from "lucide-react";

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
import { userText, CopyButton, type OutcomeActions, OutcomeChip, OutcomeRow, Turn } from "./ChatTurn.tsx";
import { loadChatTimeline, loadedChatTimeline, useChatTimeline } from "./chatTimelineLoader.ts";
import { ChatMinimap } from "./ChatMinimap.tsx";
import { minimapTurns } from "../lib/chatMinimap.ts";
import type { LegendListRef } from "@legendapp/list/react";
import { answerBeforeWaitingCopy, continuesHistory, createChatRowSlots, growChatRowSlots, nextChatRowSlotKey, prependChatRowSlots, type ChatRowScope } from "../lib/chatRows.ts";
import { applyConversationDelta, mergeLiveStreamTail, needsLiveStreamSync, reconcileLiveStreamOverlay, type ConversationDeltaFrame, type LiveStreamOverlay } from "../lib/conversationStream.ts";
import { chatRowMemory, type ChatRowMemory } from "../lib/chatRowState.tsx";
import { turnRevision } from "../lib/turnRevision.ts";
import { conversationFinishEvidence, conversationFinishPresented, finalAnswerIndex, paneCovered } from "../lib/panePresentation.ts";
import { seenKey } from "../lib/seenFinishes.ts";
import { ApiError, pinPaneConversation, unpinPaneConversation } from "../lib/api.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { toTranscriptMessages, type TranscriptMessage } from "../lib/transcript.ts";
import { endedOnAnswer, foldedRequestsMatch, isLiveWorkTurn, isWaitingWorkTurn, splitTurn, visibleWorkParts } from "../lib/workBlocks.ts";
import { publishSessionStats, sessionStats } from "../lib/sessionStats.ts";
import { HISTORY_PROMPTS, useSettings } from "../lib/settings.ts";
import { learnFromConversation } from "../lib/tabLabels.ts";
import { PAGE_OVERLAP_ROWS, pageScrollDistance } from "../lib/pageScroll.ts";
import { dropPendingListScroll, listEndPadded } from "../lib/followScroll.ts";
import { paneStatus, statusEdgeRead } from "../lib/status.ts";
import { forgetWaitingBaseline, settleWaitingSends, waitingKey } from "../lib/sentWaiting.ts";
import { SentWaitingList, useWaitingSends } from "./SentWaiting.tsx";
import { ConversationRefresh } from "../lib/conversationRefresh.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { useVisibleAnimation } from "../lib/visibleAnimation.ts";
import { dismissKeyboardOn } from "../lib/keyboard.ts";
import { useFacesArrived } from "../lib/fontFaces.ts";
import { FileNameLookupContext, useFileNameLookup } from "../lib/fileNameLookup.ts";
import { toolPathRoot } from "../lib/workspacePath.ts";
import { paneStorageId } from "../../shared/machines.ts";
import { chatRestoreIndex, chatTurnAnchor, drawnMatch, readChatPosition, rememberChatPosition, type ChatPosition } from "../lib/chatScrollMemory.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { skillSyntax } from "../../shared/skill-syntax.ts";
import { createSkillMatcher, type SkillMatcher } from "../lib/skillMentions.ts";
import { agentDisplayLabel, endsWithTurn, stoppedTurn, type TurnIdentity } from "../lib/compose.ts";
import { shouldFoldUserMessage } from "../lib/userMessageFold.ts";
import { invalidatePaneCommands } from "../lib/paneCommandCache.ts";
import { agentName } from "../lib/runtimeMove.ts";
import { afterMove, isSessionChange, moveCommand, noteCatalogChanges, type HistoryMove, outcomeRows } from "../lib/outcomeChip.ts";
import { usePaneCommands } from "../lib/usePaneCommands.ts";
import { commandScreenClosed, sentOutcome, type TerminalPeek } from "../lib/terminalPeek.ts";

const SCROLL_INPUT_MS = 500;
// a touch moving less than this is a tap to Chrome (its touch slop), which scrolls nothing
const TOUCH_SLOP_PX = 10;
// a scroll hold that has seen no scroll for this long lets go: its scroll stopped without a scrollend
const NO_SCROLL_MS = 1_000;
// How far the reader's own upward move may leave the end and still follow: only endpoint rounding.
const READER_ALLOWANCE_PX = 1;
// Without a reader input event or a known layout correction, an upward scroll must leave
// this much room below the view before it stops following (screen readers, Firefox scrollbars).
const LAYOUT_ALLOWANCE_PX = 48;
const PENDING_BUBBLE_SHRINK_MS = 150;
const LARGEST_PAGE = 50;
import type { TypedAnswer } from "../lib/promptAnswer.ts";
import { polledPrompt, screenWordsToShow } from "../lib/promptText.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { getMemoryCardText, heldCardTextFor, setCardText } from "../lib/cardText.ts";
import { composerDraftKey, composerDrafts } from "../lib/composerDraft.ts";
import type { ConversationSearchMatch } from "../../shared/conversation-search.ts";
import { pickAhead, pickedTurn, pickSettled } from "../../shared/conversation-search.ts";
import type { AgentStatus, CommandOutcome, ConversationMetadata, ConversationResponse, ConversationTurn, InteractivePrompt, PendingMessage } from "../../shared/protocol.ts";
import { chatIsBlank, type ChatRead } from "../lib/greeting.ts";
import { useT } from "../lib/i18n.ts";
import { offersRetry, userFailure, type UserFailure } from "../lib/userError.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { replyCommentsKey } from "../lib/replyComments.ts";
import { ReplyCommentAction } from "./ReplyComments.tsx";
import { ConversationSearch, type RevealResult } from "./ConversationSearch.tsx";
import { WorkingMark } from "./WorkingSpark.tsx";

/** Slow reads in a row the chat waits through quietly before it alarms: about 50 s at the local 15 s deadline. */
const SLOW_READS_BEFORE_ALARM = 3;

function ChatActivityLine({ className, reserved, label, elapsed = false, startedAt = null }: { className: string; reserved: boolean; label: string; elapsed?: boolean; startedAt?: string | null }) {
  const visibleRef = useVisibleAnimation(!reserved);
  return <p ref={visibleRef} className={`${className} chat-activity-line`} role="status" aria-hidden={reserved || undefined}>
    <WorkingMark prefix="chat-activity" />
    <span className="chat-activity-dot" aria-hidden="true" />
    <span className="chat-activity-text">{label}</span>
    {elapsed && !reserved && <ElapsedBadge startTs={startedAt} />}
  </p>;
}

function FailureLine({ action, failure, onRetry }: { action: string; failure: UserFailure; onRetry: () => void }) {
  const t = useT();
  const slow = failure.kind === "slow";
  const line = slow ? t("The PC isn't responding") : failure.cause === null ? action : `${action} · ${failure.cause}`;
  return <div className="chat-inline-error chat-failure" role="alert">
    <span className="chat-failure-line">{line}</span>
    {offersRetry(failure) && <button type="button" className="btn chat-failure-retry" onClick={onRetry}>{t("Try again")}</button>}
    {(failure.advice !== null || failure.detail !== null) && <details className="chat-failure-details">
      <summary>{t("Details")}</summary>
      {failure.advice !== null && <p>{failure.advice}</p>}
      {failure.detail !== null && <code>{failure.detail}</code>}
    </details>}
  </div>;
}

const TRANSCRIPT_LINES = 400;
const PROMPT_POLL_MS = 2000;
/**
 * herdr can say blocked before the agent has drawn its question: while the pane waits and no read
 * has found the question yet, the next reads come this soon, this many times, before the poll's 2 s.
 */
const BLOCKED_PROMPT_READ_MS = 250;
const BLOCKED_PROMPT_READS = 6;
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
const PROMPT_STALE_READS = 2;
/** The prompt each pane's chat last read (by paneStorageId): a chat drawn again (back from the
 * Terminal lens) shows its card before paint, as it shows its turns, while its first read revalidates
 * it. Only while herdr still says the pane waits, and for the session it was read in: one answered in
 * the terminal, or asked by the pane's session before, is not drawn again. Another herdr's pane IDs
 * forget it (lib/paneLifetime.ts). */
const lastPrompts = new Map<string, { machineId: string; session: string | null; prompt: InteractivePrompt }>();
paneLifetimes.onRetire((machineId) => {
  for (const [key, kept] of lastPrompts) if (kept.machineId === machineId) lastPrompts.delete(key);
});
const keptPrompt = (kept: { session: string | null; prompt: InteractivePrompt } | undefined, session: string | null): InteractivePrompt | null =>
  kept !== undefined && kept.session === session ? kept.prompt : null;
const LOAD_OLDER_PX = 400;
// a kept row with no time to bound the search: at most this many earlier pages are read to find it
const RESTORE_PAGES = 10;

export interface ChatViewProps {
  presentationKey?: string;
  finishEpoch?: string;
  finishId?: number;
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
  pendingRows?: readonly Pick<PendingMessage, "id" | "state">[];
  localSend?: { key: number; navigationGeneration: number };
  navigation?: { current: number };
  connected: boolean;
  ended: boolean;
  agent: string | null;
  agentStatus?: AgentStatus;
  backgroundWait?: boolean;
  /** no composer stands under this chat (an observer's view, a secret prompt): its tasks chip cannot say that the turn waits on background work, so the transcript's last line does */
  backgroundWaitLine?: boolean;
  agentSession?: string | null;
  /** the session is only the one last seen on the pane's screen (shared/opencode-session.ts): said at its end between turns */
  agentSessionLastSeen?: boolean;
  onMetadata?: (paneId: string, metadata: ConversationMetadata | null) => void;
  onRead?: (paneId: string, read: ChatRead | null) => void;
  greeted?: boolean;
  onPrompt?: (paneId: string, prompt: InteractivePrompt | null, answered?: boolean) => void;
  onSuggestion?: (paneId: string, suggestion: string | null) => void;
  onRestored?: (paneId: string, restored: string | null) => void;
  promptRefreshKey?: number;
  approvalReflowRevision?: number;
  approvalReflowPromptId?: string;
  refreshingApproval?: boolean;
  onApprovalReflowRead?: (paneId: string, revision: number) => void;
  pendingAnswer?: { promptId: string; answer: TypedAnswer } | null;
  onPendingAnswerDone?: (paneId: string, promptId?: string) => void;
  promptDock?: HTMLElement | null;
  onPromptAnswered?: (toMessageBox: boolean) => void;
  title?: string | null;
  onOpenTerminal?: (text: string) => void;
  covered?: boolean;
  peek?: TerminalPeek | null;
  onCommandScreenClosed?: (peek: TerminalPeek) => void;
  onOutcomes?: (paneId: string, ids: readonly string[]) => void;
  /** this connection may type into the pane (it is no watching device or observer): only then can a message be rewound to */
  interactive?: boolean;
  /** this device may only watch (its pairing's permission, not a window that lets another type): the prompt card answers nothing */
  watching?: boolean;
  /** the pane's composer is there to take a quote of a selection: a secret prompt stands in its place */
  quotable?: boolean;
  cwd?: string | null;
  promptContext?: string | null;
  searchRequest?: number;
}

function matchTop(row: HTMLElement, words: string): number | null {
  const found = drawnMatch<Node>(row, words);
  if (found === null) return null;
  const range = document.createRange();
  range.setStart(found.start, found.startOffset);
  range.setEnd(found.end, found.endOffset);
  return range.getBoundingClientRect().top - row.getBoundingClientRect().top;
}

interface ChatState {
  activity?: ConversationResponse["activity"];
  source: "conversation" | "scrollback";
  conversationSource?: ConversationResponse["source"];
  turns: ConversationTurn[];
  messages: TranscriptMessage[];
  scrollback?: string;
  truncated: boolean;
  hint?: ConversationResponse["hint"];
  unavailable?: ConversationResponse["unavailable"];
}

const EMPTY_STATE: ChatState = { source: "conversation", turns: [], messages: [], truncated: false };
const NO_ROWS: readonly Pick<PendingMessage, "id" | "state">[] = [];

/** Fast structural equality for JSON values (avoids multi-MB JSON.stringify on every chat poll). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJson(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = Object.keys(ao);
  let definedA = 0;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    const av = ao[k];
    if (av === undefined) continue;
    definedA++;
    if (!Object.hasOwn(bo, k) || !sameJson(av, bo[k])) return false;
  }
  let definedB = 0;
  for (const k in bo) if (Object.prototype.hasOwnProperty.call(bo, k) && bo[k] !== undefined) definedB++;
  return definedA === definedB;
}

/** Preserves previous ConversationTurn references for unchanged turns so React.memo(<Turn>) skips them during streaming. */
function shareUnchangedTurns(previous: readonly ConversationTurn[], incoming: ConversationTurn[]): { turns: ConversationTurn[]; same: boolean } {
  let allSame = previous.length === incoming.length;
  const shared = new Array<ConversationTurn>(incoming.length);
  for (let i = 0; i < incoming.length; i++) {
    const next = incoming[i]!;
    const prev = i < previous.length ? previous[i] : undefined;
    if (prev !== undefined && sameJson(prev, next)) {
      shared[i] = prev;
    } else {
      shared[i] = next;
      allSame = false;
    }
  }
  return allSame ? { turns: previous as ConversationTurn[], same: true } : { turns: shared, same: false };
}

export function sameChatState(a: ChatState | null, b: ChatState): { state: ChatState; same: boolean } {
  if (a === null) return { state: b, same: false };
  const sharedTurns = a.source === "conversation" && b.source === "conversation"
    ? shareUnchangedTurns(a.turns, b.turns)
    : { turns: b.turns, same: sameJson(a.turns, b.turns) };
  const same = sharedTurns.same
    && a.source === b.source
    && a.conversationSource === b.conversationSource
    && a.scrollback === b.scrollback
    && a.truncated === b.truncated
    && a.hint === b.hint
    && a.unavailable === b.unavailable
    && sameJson(a.activity, b.activity)
    && sameJson(a.messages, b.messages);
  if (same) return { state: a, same: true };
  // Give state.turns a fresh array identity whenever non-turn state (e.g. native activity) changed
  // so page-identity guards like sentOver.page !== state.turns observe the change, while keeping
  // every unchanged ConversationTurn object identical for React.memo(<Turn>).
  const nextTurns = sharedTurns.turns === a.turns ? [...sharedTurns.turns] : sharedTurns.turns;
  return { state: nextTurns === b.turns ? b : { ...b, turns: nextTurns }, same: false };
}

type ChatRow = { key: string; beforeUser: boolean } & (
  | { turn: ConversationTurn; index: number; outcome: CommandOutcome | null }
  | { turn: null; outcome: CommandOutcome }
);

const EMPTY_LIVE_TURN: ConversationTurn = { role: "assistant", ts: null, parts: [] };
type TranscriptRow = Extract<ChatRow, { turn: ConversationTurn }>;
function createLiveChatTail() {
  let current: { key: string; turn: ConversationTurn } | undefined;
  const listeners = new Set<() => void>();
  return {
    read: (key: string) => current?.key === key ? current.turn : undefined,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish(key: string | undefined, turn: ConversationTurn | undefined) {
      if (current?.key === key && current?.turn === turn) return;
      current = key !== undefined && turn !== undefined ? { key, turn } : undefined;
      for (const listener of listeners) listener();
    },
  };
}
type TranscriptTurnRenderer = (row: TranscriptRow, turn: ConversationTurn, last: boolean) => ReactNode;
const ignoreTail = () => () => {};
const ChatTranscriptRow = memo(function ChatTranscriptRow({ row, tail, render }: {
  row: TranscriptRow;
  tail: ReturnType<typeof createLiveChatTail> | null;
  render: TranscriptTurnRenderer;
}) {
  // The former tail keeps its Turn mounted when it becomes part of history.
  const overlay = useSyncExternalStore(tail?.subscribe ?? ignoreTail, () => tail?.read(row.key));
  return render(row, overlay ?? row.turn, tail !== null);
});

function conversationState(conversation: ConversationResponse): ChatState {
  return { source: "conversation", conversationSource: conversation.source, turns: conversation.turns, messages: [], truncated: false, activity: conversation.activity };
}

function fallbackTurn(message: TranscriptMessage): ConversationTurn {
  return { role: message.role === "user" ? "user" : "assistant", ts: null, parts: [{ kind: "text", text: message.text }] };
}

export function ChatFallback({ paneId, agent, visible, messages, scrollback, outcomes, restored, actions, skills, unavailable, onOpenTerminal }: {
  paneId: string; agent: string | null; visible: boolean; messages: readonly TranscriptMessage[]; outcomes: readonly CommandOutcome[];
  scrollback?: string;
  unavailable?: ConversationResponse["unavailable"];
  onOpenTerminal?: () => void;
  restored: string | null; actions: OutcomeActions | null; skills: SkillMatcher | null;
}) {
  const turns = useMemo(() => messages.filter((message) => message.role !== "status").map(fallbackTurn), [messages]);
  const rows = useMemo(() => outcomeRows(turns, outcomes, { restored }), [turns, outcomes, restored]);
  if (agent === null && scrollback !== undefined) return <>
    {scrollback.trim() !== "" && <TerminalSnapshot text={scrollback} />}
    {rows.map((row) => row.outcome !== null && <OutcomeChip key={`outcome:${row.outcome.id}`} outcome={row.outcome} actions={actions} snapshot={scrollback} />)}
  </>;
  return <>
    {agent !== null && unavailable !== undefined && <UnavailableReason agent={agent} reason={unavailable} onOpenTerminal={onOpenTerminal} />}
    {agent !== null && <TerminalFallback key={paneId} paneId={paneId} visible={visible} explained={unavailable !== undefined} />}
    {rows.map((row) => row.kind === "sent"
      ? <OutcomeRow key={`outcome:${row.outcome.id}`} outcome={row.outcome} actions={actions} skills={skills} />
      : <Turn key={row.index} paneId={paneId} turn={turns[row.index]!} rowKey={`fallback:${row.index}`} live={false} waiting={false} showThinking={false} outcome={row.outcome} outcomeActions={actions} />)}
  </>;
}

function UnavailableReason({ agent, reason, onOpenTerminal }: { agent: string; reason: NonNullable<ConversationResponse["unavailable"]>; onOpenTerminal?: () => void }) {
  const t = useT();
  const listed = agentName(agent);
  const name = listed === agent ? agentDisplayLabel(agent) : listed;
  const words = (() => {
    switch (reason) {
      case "not_found": return t("{agent} has not recorded a conversation Ovis can find for this pane yet. Before the first message this is normal; if it stays, use the terminal.", { agent: name });
      case "no_reader": return t("Ovis can't read {agent} conversations yet. Use the terminal to work with it.", { agent: name });
      case "unreadable": return t("Ovis couldn't find or read the file {agent} keeps this conversation in. Use the terminal.", { agent: name });
      case "no_integration": return t("{agent} chat needs herdr's {agent} integration, which is not installed on this PC. Settings → Agents shows the command that installs it; then start {agent} again in this pane.", { agent: name });
      case "no_folder": return t("herdr has not said which folder this pane is in, so Ovis can't find its conversation. Use the terminal.");
    }
  })();
  return <p className="chat-inline-state chat-unavailable-reason" role="status">
    {words}
    {onOpenTerminal && <> <button type="button" className="chat-outcome-action" onClick={onOpenTerminal}>{t("Open Terminal")}</button></>}
  </p>;
}

function TerminalSnapshot({ text }: { text: string }) {
  const t = useT();
  const [copyFailed, setCopyFailed] = useState(false);
  const section = useRef<HTMLElement>(null);
  // a new read replaces the whole text and would drop a selection in it: while one touches the snapshot, the
  // text on screen is pinned and the newer read waits; otherwise each read renders at once, so the chat's
  // follow of its end measures the new height in the same commit
  const [pinned, setPinned] = useState<string | null>(null);
  const followOnRelease = useRef(false);
  useEffect(() => {
    const update = () => {
      const selection = document.getSelection();
      const node = section.current;
      const held = selection !== null && !selection.isCollapsed && node !== null && selection.containsNode(node, true);
      if (!held) {
        const view = node?.closest<HTMLElement>(".chat-view");
        followOnRelease.current = view != null && view.scrollHeight - view.scrollTop - view.clientHeight <= 2;
      }
      setPinned((current) => held ? current ?? node?.querySelector("pre")?.textContent ?? null : null);
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);
  const shown = pinned ?? text;
  useLayoutEffect(() => {
    if (pinned !== null || !followOnRelease.current) return;
    followOnRelease.current = false;
    const view = section.current?.closest<HTMLElement>(".chat-view");
    if (view) layoutScroll(view, () => { view.scrollTop = view.scrollHeight; });
  }, [pinned]);
  return <section ref={section} className="chat-terminal-snapshot" aria-label={t("Terminal")} data-newer-read={shown !== text ? "" : undefined}>
    <div className="chat-terminal-snapshot-head"><span><SquareTerminal aria-hidden="true" />{t("Terminal")}</span>
      <CopyButton className="chat-meta-btn" text={shown} label={t("Copy as plain text")} onResult={(ok) => setCopyFailed(!ok)}><span>{t("Copy")}</span></CopyButton>
    </div>
    <pre>{shown}</pre>
    {copyFailed && <p className="chat-copy-error" role="alert">{t("Couldn't copy. Select the text and copy it manually.")}</p>}
  </section>;
}

/** Optional terminal output must never hold initial display or transcript polling. */
function TerminalFallback({ paneId, visible, explained = false }: { paneId: string; visible: boolean; explained?: boolean }) {
  const { fetchPaneTranscript } = useMachineApi();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<UserFailure | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => {
    if (!open || !visible) return;
    let cancelled = false;
    let timer: number | undefined;
    const read = async (): Promise<void> => {
      try {
        const result = await fetchPaneTranscript(paneId, TRANSCRIPT_LINES);
        if (cancelled) return;
        setText(result.text);
        setError(null);
      } catch (cause) {
        if (!cancelled) setError(userFailure(cause));
      } finally {
        if (!cancelled) timer = window.setTimeout(() => void read(), PROMPT_POLL_MS);
      }
    };
    void read();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [paneId, open, visible, fetchPaneTranscript, retryKey]);
  return <details className="chat-terminal-fallback" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    {/* a snapshot of the terminal's last lines, read again every few seconds: not the live terminal the header's Terminal opens */}
    <summary>{explained ? t("Show a terminal output preview") : t("Conversation unavailable — show a terminal output preview")}</summary>
    {text !== null && <TerminalSnapshot text={text} />}
    {text === null && error === null && <p className="chat-inline-state" role="status">{t("Loading…")}</p>}
    {error !== null && <FailureLine action={t("Couldn't load the terminal output")} failure={error} onRetry={() => setRetryKey((key) => key + 1)} />}
  </details>;
}

export const ChatView = memo(function ChatView({ paneId, presentationKey, finishEpoch, finishId, active = true, visible: paneVisible = true, pageScroll, refreshKey, invalidationKey = 0, onConversationWatch, onConversationDelta, conversationPushes = false, onTerminalOutput, sentKey = 0, unsentKey = 0, pendingRows = NO_ROWS, localSend, navigation, connected, ended, agent, agentStatus, backgroundWait = false, backgroundWaitLine = false, agentSession = null, agentSessionLastSeen = false, onMetadata, onRead, greeted = false, onPrompt, onSuggestion, onRestored, promptRefreshKey = 0, approvalReflowRevision = 0, approvalReflowPromptId, refreshingApproval = false, onApprovalReflowRead, pendingAnswer = null, onPendingAnswerDone, promptDock = null, onPromptAnswered, title = null, onOpenTerminal, covered = false, peek = null, onCommandScreenClosed, onOutcomes, interactive = false, watching = false, quotable = false, cwd = null, promptContext = null, searchRequest = 0 }: ChatViewProps) {
  const t = useT();
  const { fetchPaneConversation, peekPaneConversation, fetchPanePromptState, fetchPaneTranscript } = useMachineApi();
  const { settings } = useSettings();
  const pagePrompts = HISTORY_PROMPTS;
  const autoTabNames = useRef(settings.autoTabNames);
  autoTabNames.current = settings.autoTabNames;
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
  const awaitingAnswer = answerWait !== null && answerWait.pane === paneId && (agentStatus === "idle" || agentStatus === "done")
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
  const [stale, setStale] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const [away, setAway] = useState(false);
  const [viewer, setViewer] = useState<{ images: GalleryImage[]; index: number } | null>(null);
  const openViewer = useCallback((images: GalleryImage[], index: number) => setViewer({ images, index }), []);
  const openMarkdownImage = useCallback((image: GalleryImage) => openViewer([image], 0), [openViewer]);
  const closeViewer = useCallback(() => setViewer(null), []);
  const fileNames = useFileNameLookup(paneId, cwd, finishId);
  const [searching, setSearching] = useState(false);
  const seenSearchRequest = useRef(searchRequest);
  useEffect(() => {
    if (seenSearchRequest.current === searchRequest) return;
    seenSearchRequest.current = searchRequest;
    if (searchRequest > 0) setSearching(true);
  }, [searchRequest]);
  useEffect(() => { if (!paneVisible || covered) setSearching(false); }, [paneVisible, covered]);
  const closeSearch = useCallback(() => setSearching(false), []);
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
  const onOutcomesRef = useRef(onOutcomes);
  onOutcomesRef.current = onOutcomes;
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
  const lastScrollGeometry = useRef<{ readonly node: HTMLDivElement; readonly height: number; readonly viewport: number } | null>(null);
  const scrollUpInputAt = useRef(-Infinity);
  const scrollDownInputAt = useRef(-Infinity);
  const scrollbarInputAt = useRef(-Infinity);
  const markScrollInput = useCallback((direction: -1 | 1): void => {
    restoring.current = null;
    const now = performance.now();
    scrollUpInputAt.current = direction < 0 ? now : -Infinity;
    scrollDownInputAt.current = direction > 0 ? now : -Infinity;
    scrollbarInputAt.current = -Infinity;
  }, []);
  const scrollGesture = useCallback((direction: -1 | 1): void => {
    markScrollInput(direction);
    if (direction < 0) dropPendingListScroll(timeline.current);
  }, [markScrollInput]);
  // A stroke holds following the end off while the finger is down and, when it moved the view up, until that
  // scroll has ended: a slow renderer can deliver the scroll long after the input, past any input window (CI).
  // Keys and the scrollbar keep the input window.
  const strokeHold = useRef<"touch" | "scroll" | null>(null);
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
    onMetadataRef.current?.(paneId, conversation.metadata ?? null);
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
      showAnswer(cached, conversationState(cached), [], true);
    }
  }, [paneId, machineId]);

  useEffect(() => {
    if (seenSent.current === sentKey) return;
    seenSent.current = sentKey;
    const page = heldPage.current;
    const last = page[page.length - 1];
    setSentOver(last?.role === "assistant" && agentStatus !== "working" && agentStatus !== "blocked" ? { turn: last, page } : null);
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

  useEffect(() => {
    const seen = seenStatus.current;
    seenStatus.current = { pane: paneId, status: agentStatus };
    if (seen.pane === paneId && statusEdgeRead(seen.status, agentStatus)) setPollKey((key) => key + 1);
  }, [paneId, agentStatus]);
  useEffect(() => {
    const seen = seenSession.current;
    seenSession.current = { pane: paneId, session: agentSession };
    if (seen.pane === paneId && seen.session !== agentSession) { setPrompt(null); setPromptPollKey((key) => key + 1); }
    if (seen.pane === paneId && seen.session !== agentSession) setPollKey((key) => key + 1);
  }, [paneId, agentSession]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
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
      const finish = finishRef.current;
      const previousAnswer = lastAnswer.current ?? undefined;
      const page = { ...(heldFrom.current === null ? {} : { from: heldFrom.current }), history_id: previousAnswer?.history_id, prompts: pagePrompts, fresh: readKey !== validatedPresentation.current, signal };
       let generation = olderGeneration.current;
      newestFailed.current = false;
      try {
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
        if (conversation.recovery === "waiting" && lastAnswer.current?.source === "copilot-transcript") {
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
          await loadChatTimeline();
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
          setStale(false); setError(null); setErrorStatus(null); setFailures(0); setReadPresentation(proved ? readKey : undefined);
          return;
        }
        const previous = lastAnswer.current;
        const held = heldFrom.current ?? (previous?.source !== "scrollback" && previous?.history_id === conversation.history_id ? previous?.cursor : undefined);
        let moved: ConversationTurn[] = [];
        if (held !== undefined && conversation.source !== "scrollback" && typeof conversation.cursor === "string" && conversation.cursor !== held) {
          const between = await turnsBetween(held, conversation.cursor, signal);
          if (cancelled || generation !== olderGeneration.current) return;
          if (between === null) {
            dropOlder(); setState(EMPTY_STATE); setLoaded(false); forgetWaitingBaseline(waitingKey(machineId, paneId)); renderedState.current = null; lastAnswer.current = null;
            setPollKey((key) => key + 1); return;
          }
          else { moved = between; heldFrom.current = conversation.cursor; }
        }
        if (moved.length > 0) {
          olderCount.current += moved.length;
          setOlder((turns) => [...turns, ...moved]);
        }
        showAnswerDetails(conversation);
        let next: ChatState;
        if (conversation.source !== "scrollback") next = conversationState(conversation);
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
        newestFailed.current = true;
        setStale(false);
        setLoaded(true);
        setError(userFailure(cause));
        setErrorStatus(cause instanceof ApiError ? cause.status : null);
        setFailures((count) => count + 1);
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
  }, [paneId, pagePrompts, fetchPaneConversation, fetchPaneTranscript, conversationRefresh, visible, agent]);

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
    onConversationDelta((frame) => {
      const currentTurns = renderedState.current?.turns ?? [];
      let next = applyConversationDelta(liveStreamRef.current, frame, {
        historyId: history.current,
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
      if (next !== liveStreamRef.current && frame.reset !== true) conversationRefresh.noteDelta();
      liveStreamRef.current = next;
      setLiveStream(next);
      if ((frame.reset === true && (frame.final === true || frame.resync === true)) || needsLiveStreamSync(currentTurns, next)) {
        conversationRefresh.invalidate();
      }
    });
    return () => {
      onConversationDelta(null);
      burnUnclaimedSyntheticSlot();
      liveStreamRef.current = null;
      setLiveStream(null);
    };
  }, [visible, covered, ended, onConversationDelta, conversationRefresh]);

  useEffect(() => {
    if (connected && !ended) return;
    burnUnclaimedSyntheticSlot();
    liveStreamRef.current = null;
    setLiveStream(null);
  }, [connected, ended]);

  useEffect(() => {
    if ((state.source !== "scrollback" && !screenRead && !stale) || !visible || onTerminalOutput === undefined) return;
    onTerminalOutput(() => conversationRefresh.invalidate());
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

  // Prompts belong to the visible screen, not the native transcript: a Codex directory-trust
  // menu can appear while idle without any file mutation. Keep their independent 2s poll.
  const [promptStale, setPromptStale] = useState(false);
  const failedPromptReads = useRef(0);
  const [readApprovalReflow, setReadApprovalReflow] = useState(0);
  const readApprovalReflowRef = useRef(0);
  const promptGone = ended || agent === null;
  const pollPrompt = connected && !promptGone;
  const blocked = agentStatus === "blocked";
  useEffect(() => {
    const promptKey = paneStorageId(machineId, paneId);
    // (the same question asked by another session is another question: its card does not get the text)
    const keepCardText = (shown: string | null, session: string | null): void => {
      const typed = getMemoryCardText(promptKey);
      if (typed === undefined || (typed.promptId === shown && typed.session === session)) return;
      setCardText(promptKey, null);
      if (typed.text.trim() !== "") composerDrafts.restorePending(composerDraftKey(promptKey), typed.text);
    };
    if (promptGone) { lastPrompts.delete(promptKey); keepCardText(null, null); setPrompt(null); }
    if (!pollPrompt) { setPromptStale(false); failedPromptReads.current = 0; setRestored(null); onSuggestionRef.current?.(paneId, null); onRestoredRef.current?.(paneId, null); return; }
    if (!visible) return;
    const controller = new AbortController();
    let cancelled = false;
    let timer = 0;
    let quickReads = blocked ? BLOCKED_PROMPT_READS : 0;
    const needsReflowRead = () => approvalReflowRevision !== 0 && readApprovalReflowRef.current !== approvalReflowRevision;
    let reflowRetries = needsReflowRead() ? BLOCKED_PROMPT_READS : 0;
    const finishReflowRead = () => {
      if (!needsReflowRead()) return;
      readApprovalReflowRef.current = approvalReflowRevision;
      setReadApprovalReflow(approvalReflowRevision);
    };
    const readPrompt = async (): Promise<void> => {
      const sent = sentKeyRef.current;
      const session = sessionRef.current;
      const lifetime = paneLifetimes.generation(machineId);
      let quick = false;
      try {
        const next = await fetchPanePromptState(paneId, controller.signal);
        if (!cancelled) {
          failedPromptReads.current = 0;
          setPromptStale(false);
          // a read begun under a herdr that has gone since draws no card and keeps nothing for the new one
          if (paneLifetimes.generation(machineId) === lifetime) {
            // The old card, a blank frame and a fallback menu can all precede Claude's redraw.
            // Bound the wait so a resize that doesn't change the ID still lets the user answer.
            if (needsReflowRead() && reflowRetries > 0
              && (next.prompt === null || next.prompt.fallback === true || next.prompt.id === approvalReflowPromptId)) {
              reflowRetries -= 1;
              quick = true;
              return;
            }
            keepCardText(next.prompt?.id ?? null, session);
            setPrompt((current) => polledPrompt(current, next.prompt));
            if (next.prompt === null) lastPrompts.delete(promptKey); else lastPrompts.set(promptKey, { machineId, session, prompt: next.prompt });
            finishReflowRead();
          }
          if (next.prompt === null && quickReads > 0) { quickReads -= 1; quick = true; } else quickReads = 0;
          setAnsweredPrompt(null);
          setOutcomes((current) => sameJson(current, next.outcomes) ? current : next.outcomes);
          setOutcomesRead(true);
          enteredMoves.current ??= new Set(next.outcomes.filter((outcome) => isSessionChange(outcome)
            && Date.parse(outcome.created_at) < shownAt.current).map((outcome) => outcome.id));
          onOutcomesRef.current?.(paneId, next.outcomes.map((outcome) => outcome.id));
          noteCatalogChanges(next.outcomes, catalogNoted.current, () => invalidatePaneCommands(paneId, machineId));
          if (sentKeyRef.current === sent) {
            onSuggestionRef.current?.(paneId, next.suggestion);
            setRestored(next.restored);
            onRestoredRef.current?.(paneId, next.restored);
          }
        }
      }
      // a read that failed (a network error, a server hiccup) says nothing about the screen: the card,
      // the suggestion and the restored send stay as they are until the next read answers. Reads that
      // keep failing let the card say so (#1335): answering stays safe, the server re-reads first
      catch {
        if (!cancelled) {
          setOutcomesRead(true);
          failedPromptReads.current += 1;
          if (failedPromptReads.current >= PROMPT_STALE_READS) {
            setPromptStale(true);
            // Restore the normal stale-card path: the answer still checks the live prompt.
            finishReflowRead();
          }
        }
      }
      finally { if (!cancelled) timer = window.setTimeout(() => void readPrompt(), quick ? BLOCKED_PROMPT_READ_MS : PROMPT_POLL_MS); }
    };
    // The geometry frame can precede the PTY resize and Claude's redraw. Coalesce resize bursts
    // before reading again; the answer endpoint still checks against the live screen.
    if (needsReflowRead()) {
      timer = window.setTimeout(() => void readPrompt(), BLOCKED_PROMPT_READ_MS);
    } else void readPrompt();
    return () => { cancelled = true; controller.abort(); window.clearTimeout(timer); };
  }, [pollPrompt, promptGone, paneId, machineId, promptPollKey, promptRefreshKey, approvalReflowRevision, approvalReflowPromptId, fetchPanePromptState, visible, blocked]);

  useEffect(() => {
    onPrompt?.(paneId, prompt, prompt !== null && answeredPrompt === prompt.id);
    return () => onPrompt?.(paneId, null);
  }, [onPrompt, paneId, prompt, answeredPrompt]);

  // The effect above gives the composer its new card before it can send an answer again.
  useEffect(() => {
    if (readApprovalReflow !== 0 && readApprovalReflow === approvalReflowRevision) onApprovalReflowRead?.(paneId, readApprovalReflow);
  }, [approvalReflowRevision, onApprovalReflowRead, paneId, readApprovalReflow]);

  useEffect(() => () => { onSuggestionRef.current?.(paneId, null); onRestoredRef.current?.(paneId, null); }, [paneId]);

  // away from the page, the prompt is not read: it can be answered in the terminal and asked
  // again unseen, so a typed pick waiting for Confirm does not outlive the page being hidden
  useEffect(() => {
    if (!visible) onPendingAnswerDone?.(paneId);
  }, [visible, onPendingAnswerDone, paneId]);

  const clearReadScrollInput = (): void => {
    if (Math.max(scrollUpInputAt.current, scrollDownInputAt.current, pointerDragAt.current, scrollbarInputAt.current) > scrollInputRead.current) return;
    scrollUpInputAt.current = -Infinity; scrollDownInputAt.current = -Infinity; pointerDragAt.current = -Infinity;
    scrollbarInputAt.current = -Infinity;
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
  useLayoutEffect(() => {
    const node = scroller.current;
    // a stroke under way keeps its place (a key's or the scrollbar's input window does not: nothing would
    // follow again after it); a tap's release follows the end if the reader still follows it
    if (node !== null && stickToBottom.current && !selecting.current && strokeHold.current === null) {
      if (state.source === "conversation") timeline.current?.scrollToEnd({ animated: false, layoutScroll: true });
      else layoutScroll(node, () => { node.scrollTop = node.scrollHeight; });
    }
  }, [state, liveStreamActive, prompt, agentStatus, connected, ended, fallbackWaitVisible]);

  // A resized composer, a raised keyboard or a narrower window shrinks the view
  // without a scroll event; a reader at the end stays at the end, at once. So does a
  // conversation that rewraps inside an unchanged view: its width or its type changed
  // (Settings → Chat width, Chat font size, Chat font). One that only grew taller did so under
  // the reader's hand (a folded block opened, a whole output asked for): following the end there
  // would jump past what was just opened. New messages follow in the layout effect above, and a
  // footer that grew (a sent message's bubble) in ChatTimeline.
  useEffect(() => {
    const node = scroller.current;
    if (node === null) return;
    let lane = "";
    const observer = new ResizeObserver((entries) => {
      let follow = false;
      for (const entry of entries) {
        if (entry.target === node) { follow = true; continue; }
        const style = getComputedStyle(entry.target);
        const next = `${entry.contentRect.width}|${style.fontSize}|${style.fontFamily}`;
        if (next !== lane) { lane = next; follow = true; }
      }
      if (follow && stickToBottom.current && !selecting.current) {
        // Put the view at the DOM end before paint. A deferred scroll to the list's measured
        // end could undo that write if some of the transcript is still unmeasured.
        dropPendingListScroll(timeline.current);
        layoutScroll(node, () => { node.scrollTop = node.scrollHeight; });
        followed(node.scrollTop);
      }
      measureEndRef.current();
    });
    observer.observe(node);
    if (node.firstElementChild !== null) observer.observe(node.firstElementChild);
    let raf: number | null = null;
    const content = new MutationObserver(() => {
      if (raf !== null) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        measureEndRef.current();
      });
    });
    content.observe(node, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["style"] });
    return () => { if (raf !== null) cancelAnimationFrame(raf); observer.disconnect(); content.disconnect(); };
  }, [state.source, ChatTimeline, followed]);
  // One of the app's faces arrived (font-display: swap; a unicode-range chunk on the first Korean
  // answer): the conversation rewraps with no width, size or family string changed, so the
  // observer above takes it for one that only grew taller. A reader at the end stays at the end.
  const faces = useFacesArrived();
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node !== null && stickToBottom.current && !selecting.current && strokeHold.current === null) {
      if (timeline.current) timeline.current.scrollToEnd({ animated: false, layoutScroll: true });
      else layoutScroll(node, () => node.scrollTo({ top: node.scrollHeight, behavior: "instant" }));
    }
  }, [faces]);
  useEffect(() => {
    const node = scroller.current;
    return node === null ? undefined : dismissKeyboardOn(node);
  }, [state.source, ChatTimeline]);

  useEffect(() => {
    if (!visible) return;
    let pointer: { x: number; y: number } | null = null;
    let touchY: number | undefined;
    let stroke: { y: number; up: boolean } | null = null;
    let heldFrom = 0;
    let settle: ReturnType<typeof setTimeout> | null = null;
    // every element a finger of the stroke began on: each finger's end goes there
    const touched = new Set<EventTarget>();
    // A stroke that scrolled lets go at its scrollend and leaves the view to onScroll: a write there could
    // cancel a wheel's smooth scroll still under way. A touch that scrolled nothing (a tap) lets go at its
    // last finger's end, and a scroll hold that has seen no scroll for a while lets go too; a view either
    // left at the end gets the end that grew under it.
    const release = (follow = false): void => {
      if (strokeHold.current === null) return;
      strokeHold.current = null;
      if (settle !== null) { clearTimeout(settle); settle = null; }
      for (const target of touched) { target.removeEventListener("touchend", lifted); target.removeEventListener("touchcancel", lifted); }
      touched.clear();
      const node = scroller.current;
      if (!follow || node === null || !stickToBottom.current || manualLayout.current || selecting.current) return;
      if (heldFrom - node.scrollTop > READER_ALLOWANCE_PX) return;
      if (node.scrollHeight - node.clientHeight - node.scrollTop > READER_ALLOWANCE_PX) layoutScroll(node, () => { node.scrollTop = node.scrollHeight; });
    };
    // a scroll that stopped without a scrollend (the browser scrolled nothing, another element took the stroke)
    const settleLater = (): void => {
      if (settle !== null) clearTimeout(settle);
      settle = setTimeout(() => { settle = null; if (strokeHold.current === "scroll") release(true); }, NO_SCROLL_MS);
    };
    const holdScroll = (node: HTMLDivElement): void => {
      if (strokeHold.current === null) heldFrom = node.scrollTop;
      strokeHold.current = "scroll";
      settleLater();
    };
    // Upward wheel and touch gestures cancel queued following before the scroll event (#2594).
    // Paging keys record their direction; the scroll event confirms they moved the transcript.
    const mark = (event: Event): void => {
      const node = scroller.current;
      // a scroll that never ended (it moved nothing) lets go at the next input
      if (strokeHold.current === "scroll" && (event.type === "keydown" || event.type === "touchstart" || (event instanceof PointerEvent && event.type === "pointerdown" && event.pointerType !== "touch"))) release();
      if (event instanceof KeyboardEvent) {
        if (!active || event.isComposing || event.keyCode === 229) return;
        if (event.target instanceof Element) {
          if (event.target.closest("input, textarea, select, [contenteditable]")) return;
          // Space activates the focused control, including a retry of the pending restore.
          if (event.key === " " && event.target.closest("button, summary, [role='button'], [role='tab']")) return;
        }
        if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home" || (event.key === " " && event.shiftKey)) markScrollInput(-1);
        else if (event.key === "ArrowDown" || event.key === "PageDown" || event.key === "End" || event.key === " ") markScrollInput(1);
        return;
      }
      if (event instanceof PointerEvent && (event.type === "pointerup" || event.type === "pointercancel")) {
        const press = scrollbarPress.current;
        if (event.type === "pointercancel") scrollbarInputAt.current = -Infinity;
        const dragged = press !== null && event.type === "pointerup" && event.clientY !== press.y;
        if (node !== null && node.scrollTop < lastScrollTop.current) {
          scrollUpInputAt.current = Math.max(scrollUpInputAt.current, dragged ? performance.now() : pointerDragAt.current);
          if (dragged) navigated();
        } else if (node !== null && dragged && press.movedUp && node.scrollHeight - node.clientHeight - node.scrollTop > READER_ALLOWANCE_PX) {
          navigated();
          if (stickToBottom.current) {
            pagingAway.current = true;
            dropPendingListScroll(timeline.current);
            onScrollRef.current();
          }
        }
        pointer = null; pointerDragAt.current = -Infinity; scrollbarPress.current = null; return;
      }
      // a press released where this page saw no pointerup has no button down by the next pointer
      // event, and a new press is a new gesture
      if (event instanceof PointerEvent && (event.type === "pointerdown" || (event.buttons === 0 && scrollbarPress.current !== null))) {
        scrollbarPress.current = null;
        scrollbarInputAt.current = -Infinity;
      }
      if (node === null || !(event.target instanceof Node) || !node.contains(event.target)) return;
      if (event instanceof WheelEvent && event.deltaY !== 0) {
        scrollGesture(event.deltaY < 0 ? -1 : 1);
        if (event.deltaY < 0 && node.scrollTop > 0 && "onscrollend" in node) holdScroll(node);
      }
      if (event instanceof PointerEvent) {
        if (event.type === "pointerdown") {
          pointer = { x: event.clientX, y: event.clientY };
          pointerDragAt.current = -Infinity;
          // Track and arrow presses can scroll in either direction, even after pointerup.
          if (event.button === 0 && event.target === node && event.clientX >= node.getBoundingClientRect().left + node.clientWidth) {
            restoring.current = null;
            scrollbarInputAt.current = performance.now();
            scrollbarPress.current = { y: event.clientY, movedUp: false };
          }
        }
        else if (pointer !== null && event.buttons !== 0 && (event.clientX !== pointer.x || event.clientY !== pointer.y)) pointerDragAt.current = performance.now();
      }
      if ((event.type === "touchstart" || event.type === "touchmove") && event instanceof TouchEvent) {
        const y = event.touches[0]?.clientY;
        if (event.type === "touchmove" && y !== undefined && touchY !== undefined && y !== touchY) scrollGesture(y > touchY ? -1 : 1);
        touchY = y;
        if (event.type === "touchstart" && y !== undefined) {
          // a second finger joins the stroke the first began
          if (strokeHold.current !== "touch" || stroke === null) { strokeHold.current = "touch"; stroke = { y, up: false }; heldFrom = node.scrollTop; }
          // a touch's end goes to the element it began on, even one a render has taken out of the page
          touched.add(event.target);
          event.target.addEventListener("touchend", lifted, { passive: true });
          event.target.addEventListener("touchcancel", lifted, { passive: true });
        }
        // past the browser's touch slop a stroke moving the view up scrolls it (a tap's jitter does not)
        else if (stroke !== null && y !== undefined && y - stroke.y >= TOUCH_SLOP_PX) stroke.up = true;
      }
    };
    const lifted = (event: Event): void => {
      // the stroke lasts until its last finger is up
      if (!(event instanceof TouchEvent) || event.touches.length > 0) return;
      for (const target of touched) { target.removeEventListener("touchend", lifted); target.removeEventListener("touchcancel", lifted); }
      touched.clear();
      const node = scroller.current;
      if (strokeHold.current !== "touch" || node === null) return;
      if (stroke?.up && node.scrollTop > 0 && "onscrollend" in node) holdScroll(node);
      else {
        if (!stroke?.up) scrollUpInputAt.current = -Infinity;
        release(true);
      }
      stroke = null;
    };
    const ended = (event: Event): void => { if (event.target === scroller.current && strokeHold.current === "scroll") release(); };
    const moved = (event: Event): void => { if (event.target === scroller.current && strokeHold.current === "scroll") settleLater(); };
    const options = { capture: true, passive: true } as const;
    const types = ["wheel", "touchstart", "touchmove", "pointerdown", "pointermove", "pointerup", "pointercancel", "keydown"] as const;
    for (const type of types) document.addEventListener(type, mark, options);
    document.addEventListener("scrollend", ended, options);
    document.addEventListener("scroll", moved, options);
    // a finger that began outside the chat can be the stroke's last one up
    document.addEventListener("touchend", lifted, options);
    document.addEventListener("touchcancel", lifted, options);
    const letGo = (): void => { scrollbarPress.current = null; scrollbarInputAt.current = -Infinity; };
    const hidden = (): void => { if (document.visibilityState === "hidden") letGo(); };
    window.addEventListener("blur", letGo);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      for (const type of types) document.removeEventListener(type, mark, options);
      document.removeEventListener("scrollend", ended, options);
      document.removeEventListener("scroll", moved, options);
      document.removeEventListener("touchend", lifted, options);
      document.removeEventListener("touchcancel", lifted, options);
      if (settle !== null) clearTimeout(settle);
      for (const target of touched) { target.removeEventListener("touchend", lifted); target.removeEventListener("touchcancel", lifted); }
      strokeHold.current = null;
      window.removeEventListener("blur", letGo);
      document.removeEventListener("visibilitychange", hidden);
      letGo();
    };
  }, [active, visible, markScrollInput, scrollGesture]);
  const onScroll = (listCorrected = false): void => {
    const node = scroller.current;
    if (node === null || !visible || (restoring.current !== null && state.source === "conversation")) return;
    const distanceFromBottom = node.scrollHeight - node.clientHeight - node.scrollTop;
    const movedBy = node.scrollTop - lastScrollTop.current;
    const scrollingDown = movedBy > 0;
    const scrollingUp = movedBy < 0;
    lastScrollTop.current = node.scrollTop;
    const geometry = lastScrollGeometry.current;
    lastScrollGeometry.current = { node, height: node.scrollHeight, viewport: node.clientHeight };
    const shrank = geometry?.node === node
      && (geometry.height - node.scrollHeight > READER_ALLOWANCE_PX || node.clientHeight < geometry.viewport);
    if (scrollingUp && scrollbarPress.current !== null) scrollbarPress.current.movedUp = true;
    const directionalInput = scrollingDown ? scrollDownInputAt : scrollUpInputAt;
    if (scrollingUp || scrollingDown) {
      directionalInput.current = Math.max(directionalInput.current, pointerDragAt.current, scrollbarInputAt.current);
      scrollbarInputAt.current = -Infinity;
      scrollInputRead.current = Math.max(scrollInputRead.current, directionalInput.current);
    }
    const byReader = performance.now() - directionalInput.current < SCROLL_INPUT_MS;
    const allowance = byReader ? READER_ALLOWANCE_PX : LAYOUT_ALLOWANCE_PX;
    // On first open the list can scroll down to the old end before the transcript grows.
    const stoppedShort = scrollingDown && timeline.current !== null;
    // A held selection can be trimmed by a pixel even when the rounded transcript height is unchanged.
    const selectionTrimmed = selecting.current && -movedBy <= READER_ALLOWANCE_PX;
    const pendingBubbleLeft = performance.now() - pendingBubbleRemovedAt.current < PENDING_BUBBLE_SHRINK_MS;
    const layoutMoved = !byReader && (listCorrected || stoppedShort || (scrollingUp && (shrank || selectionTrimmed || pendingBubbleLeft)));
    const readingUp = scrollingUp && (byReader || (!layoutMoved && distanceFromBottom > LAYOUT_ALLOWANCE_PX));
    if (readingUp) navigated();
    if ((!pagingAway.current || scrollingDown) && distanceFromBottom <= 1) pagingAway.current = false;
    if (readingUp && distanceFromBottom > allowance && stickToBottom.current && !pagingAway.current) {
      pagingAway.current = true;
      dropPendingListScroll(timeline.current);
    }
    // A held scrollbar thumb may not send any pointermove: let pointerup resolve that gesture
    // before correcting the view.
    if (layoutMoved && stickToBottom.current && !pagingAway.current && !manualLayout.current && !selecting.current
      && scrollbarPress.current === null && distanceFromBottom > READER_ALLOWANCE_PX) {
      if (!listEndPadded(node)) {
        layoutScroll(node, () => { node.scrollTop = node.scrollHeight; });
        followed(node.scrollTop);
      }
      else if (scrollingUp && distanceFromBottom > LAYOUT_ALLOWANCE_PX) timeline.current?.scrollToEnd({ animated: false, layoutScroll: true });
    }
    if (!stickToBottom.current || readingUp || pagingAway.current) {
      const following = !pagingAway.current && distanceFromBottom <= allowance;
      if (following && !stickToBottom.current) manualLayout.current = false;
      stickToBottom.current = following;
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
    const row = first === null ? undefined : timelineRowByKey.get(first.key);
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
    rememberPlace(node);
    if (timeline.current) timeline.current.scrollToEnd({ animated: false, layoutScroll: source === "layout" });
    else node.scrollTo({ top: node.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    measureEnd();
  };
  useLayoutEffect(() => {
    if (localSend === undefined || seenLocalSend.current === localSend.key) return;
    seenLocalSend.current = localSend.key;
    if (localSend.navigationGeneration === navigationRef.current) {
      // This send resumes following. A scroll already read before it must not make the
      // list's upward correction when the sent bubble becomes a turn look like another gesture.
      clearReadScrollInput();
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
  const liveTurn = lastShownTurn !== lastTranscriptTurn ? lastShownTurn : undefined;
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
    if (seen.pane !== paneId || seen.status !== "working" || (agentStatus !== "idle" && agentStatus !== "done")) return;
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
  const workBlockLive = lastSplit !== null && (visibleWorkParts(lastSplit.work, settings.showThinking).length > 0 || lastSplit.answer.length === 0);
  const answerOnlyLive = lastSplit !== null && !workBlockLive;
  const answeredRow = lastShownTurn?.role === "assistant" && endedOnAnswer(lastShownTurn) ? slots.current.rows[shownTurns.length - 1]?.key ?? null : null;
  const restedUnder = useRef<string | null>(null);
  useLayoutEffect(() => {
    if ((workStatus === "idle" || workStatus === "done") && answeredRow !== null) restedUnder.current = answeredRow;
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
  const activityClass = activityReserved ? "chat-activity-reserved" : "chat-activity";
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
    const rows = withOutcomes.map((row): ChatRow => {
      if (row.kind === "sent") return { key: `outcome:${row.outcome.id}`, turn: null, outcome: row.outcome, beforeUser: false };
      const slot = rowSlots[row.index];
      if (!slot) throw new Error("A loaded chat turn has no row identity");
      return { key: slot.key, turn: shownTurns[row.index]!, index: row.index, outcome: row.outcome, beforeUser: false };
    });
    return rows.map((row, index) => {
      const next = rows[index + 1];
      return { ...row, beforeUser: row.turn?.role === "assistant" && next !== undefined && (next.turn === null || next.turn.role === "user") };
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
  const liveRowKey = syntheticKey ?? rowSlots[lastShownIndex]?.key;
  // Publish after the matching list/snapshot commits, before paint. A delta must not
  // propagate context through the list, and a stale overlay must not paint on a new row.
  useLayoutEffect(() => {
    if (syntheticKey !== null) syntheticSlotRef.current = { scope: syntheticScope, slot: syntheticSlot };
    if (beforeFirstRecord && syntheticKey !== null) firstReplyKey.current = syntheticKey;
    liveTail.publish(liveRowKey, liveTurn);
  }, [liveTail, liveRowKey, liveTurn, syntheticKey, syntheticScope, syntheticSlot, beforeFirstRecord]);
  const timelineRowByKey = useMemo(() => new Map(timelineRows.map((row) => [row.key, row])), [timelineRows]);
  const placeRow = (list: LegendListRef, node: HTMLDivElement, position: { readonly index: number; readonly offset: number; readonly layoutScroll?: boolean }): void => {
    const { index, offset, layoutScroll } = position;
    stopRestore.current?.();
    const key = timelineRows[index]!.key;
    pagingAway.current = true; stickToBottom.current = false; setAway(true);
    navigated();
    void list.scrollToIndex({ index, viewPosition: 0, viewOffset: offset, animated: false, layoutScroll });
    const olderAt = olderCount.current;
    let frame = 0, frames = 0, stable = 0;
    const stop = (): void => {
      cancelAnimationFrame(frame);
      for (const type of ["wheel", "touchmove", "pointerdown"]) node.removeEventListener(type, stop);
      document.removeEventListener("keydown", stop, true);
      if (stopRestore.current === stop) stopRestore.current = null;
    };
    const settle = (): void => {
      if (++frames > 30 || timeline.current !== list || olderCount.current !== olderAt || prependAnchor.current !== null) { stop(); return; }
      const row = node.querySelector<HTMLElement>(`[data-chat-row="${CSS.escape(key)}"]`);
      if (row !== null) {
        const delta = row.getBoundingClientRect().top - node.getBoundingClientRect().top - offset;
        if (Math.abs(delta) > 1) { stable = 0; void list.scrollToOffset({ offset: node.scrollTop + delta, animated: false, layoutScroll: true }); }
        else if (++stable >= 2) { stop(); rememberPlace(node); return; }
      }
      frame = requestAnimationFrame(settle);
    };
    for (const type of ["wheel", "touchmove", "pointerdown"]) node.addEventListener(type, stop, { passive: true });
    document.addEventListener("keydown", stop, true);
    stopRestore.current = stop;
    frame = requestAnimationFrame(settle);
  };
  // A retained pane can scroll during its hidden layout. Only a visible chat supplies a place.
  useLayoutEffect(() => {
    if (visible) return;
    stopRestore.current?.();
    // a restore on its way keeps going; a chat at its end (reached without a scroll too, when the whole
    // transcript came to fit) or with no transcript has no place to come back to
    if (restoring.current !== null || stickToBottom.current || state.source !== "conversation") return;
    const saved = readChatPosition(paneStorageId(machineId, paneId));
    restoring.current = saved?.atEnd === false ? saved : null;
    restorePages.current = 0;
  }, [visible, machineId, paneId]);
  // Where a kept row missing from the loaded rows can still come from: outcome rows come with the prompt
  // state, turns with earlier pages, until the loaded turns reach back past the row's time.
  const restoreReach = (saved: ChatPosition): "wait" | "older" | "gone" => {
    const outcome = saved.turn.startsWith("outcome|");
    if (outcome && (pollPrompt || !connected) && !outcomesRead) return "wait";
    const at = outcome ? outcomes.find((item) => `outcome|${item.id}` === saved.turn)?.created_at : saved.turn.split("|")[1];
    if ((outcome && at === undefined) || typeof olderCursor !== "string") return "gone";
    const time = Date.parse(at ?? "");
    const first = Date.parse(shownTurns.find((turn) => turn.ts !== undefined)?.ts ?? "");
    if (Number.isFinite(time)) return Number.isFinite(first) && first < time ? "gone" : "older";
    return restorePages.current < RESTORE_PAGES ? "older" : "gone";
  };
  useLayoutEffect(() => {
    const saved = restoring.current;
    if (saved === null || !visible || !loaded || error !== null || state.source !== "conversation") return;
    const list = timeline.current, node = scroller.current;
    if (node === null || list === null) return;
    if (saved.historyId !== (history.current ?? null)) {
      scrollToBottom("layout");
      return;
    }
    const index = chatRestoreIndex(saved, history.current ?? null, timelineRows.map((row) => row.turn === null ? `outcome|${row.outcome.id}` : chatTurnAnchor(row.turn)));
    if (index !== null) {
      restoring.current = null;
      placeRow(list, node, { index, offset: saved.offset, layoutScroll: true });
    } else if (restoreReach(saved) !== "gone") {
      // Remounts initially have only the newest page. Keep the place until its row is loaded.
      dropPendingListScroll(list);
      pagingAway.current = true; stickToBottom.current = false; setAway(true);
    } else scrollToBottom("layout");
  }, [visible, loaded, error, state.source, timelineRows, olderCursor, outcomesRead, pollPrompt, connected]);
  useEffect(() => {
    const saved = restoring.current;
    if (!visible || !loaded || error !== null || state.source !== "conversation" || saved === null || olderState !== "idle" || restoreReach(saved) !== "older") return;
    restorePages.current += 1;
    void loadOlder();
  }, [visible, loaded, error, state.source, olderState, olderCursor, loadOlder, outcomes, outcomesRead, pollPrompt, connected]);
  useLayoutEffect(() => {
    const pick = revealing.current;
    const list = timeline.current, node = scroller.current;
    if (pick === null) return;
    revealing.current = null;
    if (list === null || node === null) { pick.done("failed"); return; }
    const index = pickedTurn(timelineRows.map((row) => row.turn), pick.match);
    if (typeof index !== "number") { pick.done("missing"); return; }
    placeRow(list, node, { index, offset: 0 });
    const { turn, key } = timelineRows[index]!;
    const folded = turn !== null ? foldedRequestsMatch(turn, pick.match.match) : null;
    if (folded !== null) {
      chatRowMemory(rowMemories, key).toggles.set(`failed:${folded}`, true);
      const row = node.querySelector<HTMLDetailsElement>(`[data-chat-row="${CSS.escape(key)}"] details[data-failed-requests="${folded}"]`);
      if (row !== null) row.open = true;
    }
    if (turn !== null && turn.role === "user" && shouldFoldUserMessage(userText(turn))) {
      chatRowMemory(rowMemories, key).toggles.set("fold", true);
      node.querySelector<HTMLButtonElement>(`[data-chat-row="${CSS.escape(key)}"] .chat-bubble.is-capped .chat-bubble-fold`)?.click();
      const words = pick.match.match;
      requestAnimationFrame(() => {
        if (timeline.current !== list) return;
        const row = node.querySelector<HTMLElement>(`[data-chat-row="${CSS.escape(key)}"]`);
        const at = row === null ? null : matchTop(row, words);
        if (at !== null && at > node.clientHeight / 3) placeRow(list, node, { index, offset: Math.round(node.clientHeight / 3 - at) });
      });
    }
    pick.done("shown");
  }, [timelineRows, revealTick]);
  const revealTurn = async (match: ConversationSearchMatch): Promise<RevealResult> => {
    restoring.current = null;
    stopRestore.current?.();
    const reveal = (): Promise<RevealResult> => new Promise((done) => {
      revealing.current?.done("missing");
      revealing.current = { match, done };
      setRevealTick((tick) => tick + 1);
    });
    let read: readonly ConversationTurn[] = shownTurns;
    const generation = olderGeneration.current;
    const revealNewest = async (): Promise<RevealResult> => {
      await conversationRefresh.refreshed();
      if (olderGeneration.current !== generation) return "missing";
      return newestFailed.current ? "failed" : reveal();
    };
    if (pickAhead(read, match)) return revealNewest();
    if (pickSettled(read, match)) return reveal();
    for (let before = olderCursor; typeof before === "string";) {
      const page = await loadOlder({ before, prompts: LARGEST_PAGE });
      if (olderGeneration.current !== generation) return "missing";
      if (page === null) return "failed";
      read = [...page.turns, ...read];
      if (pickAhead(read, match)) return revealNewest();
      if (pickSettled(read, match)) return reveal();
      before = page.cursor;
    }
    return match.row !== undefined ? revealNewest() : reveal();
  };
  useLayoutEffect(() => { measureEnd(); }, [state, liveStreamActive, older, outcomes, visible, presentationKey, prompt, error, loaded, ended, ChatTimeline, away]);
  useEffect(() => () => stopRestore.current?.(), []);
  const minimap = useMemo(() => {
    const rowOfTurn = new Map(timelineRows.flatMap((row, index) => row.turn === null ? [] : [[row.index, index] as const]));
    return minimapTurns(shownTurns).map((tick) => ({ ...tick, row: rowOfTurn.get(tick.row) ?? tick.row }));
  }, [shownTurns, timelineRows]);
  const rowKeys = useMemo(() => timelineRows.map((row) => row.key), [timelineRows]);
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
  const peekSentAt = useRef<{ peek: TerminalPeek; at: string } | null>(null);
  useEffect(() => {
    if (peek === null || onCommandScreenClosed === undefined) return;
    let at = peekSentAt.current?.peek === peek ? peekSentAt.current.at : null;
    if (at === null) {
      at = sentOutcome(peek, outcomes)?.created_at ?? null;
      if (at === null) return;
      peekSentAt.current = { peek, at };
    }
    if (commandScreenClosed(peek, agent, at, turns)) onCommandScreenClosed(peek);
  }, [peek, outcomes, turns, agent, onCommandScreenClosed]);
  const openTerminal = useMemo(() => onOpenTerminal ? () => onOpenTerminal("") : undefined, [onOpenTerminal]);
  const outcomeActions = useMemo((): OutcomeActions => ({ answer: promptUp ? focusPrompt : null, terminal: onOpenTerminal ?? null, commands }), [promptUp, focusPrompt, onOpenTerminal, commands]);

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
      <Turn paneId={paneId} agent={agent} turn={turn} rowKey={row.key} live={live} waiting={isWaitingWorkTurn(live, agentStatus)} showThinking={settings.showThinking}
        expandThinking={settings.expandThinking} foldWork={settings.foldWork} requestDetails skills={skillMatcher} userSkills={skillMatcher} outcome={row.outcome} outcomeActions={outcomeActions} arrived={arrived} />
    </RenderBoundary>;
  }, [liveStreamActive, timelineScope, workStatus, finishedBeforeSend, t, paneId, agent, agentStatus, settings.showThinking, settings.expandThinking, settings.foldWork, skillMatcher, outcomeActions]);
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
        <details className="chat-compact chat-abandoned">
          <summary>{t(abandoned.branches > 1
            ? abandoned.count === 1 ? "{n} earlier turn on {b} branches you navigated away from" : "{n} earlier turns on {b} branches you navigated away from"
            : abandoned.count === 1 ? "{n} earlier turn on a branch you navigated away from" : "{n} earlier turns on a branch you navigated away from",
            { n: abandoned.count, b: abandoned.branches })}</summary>
          {abandoned.summary !== null
            ? <div className="chat-compact-text"><Markdown>{abandoned.summary}</Markdown></div>
            : <p className="chat-abandoned-note">{t("pi kept them in the session file but answers from the branch you chose. Use /tree in the terminal to go back.")}</p>}
        </details>
      )}
      {/* one button in every state: swapping it for a status line of another height would shift the reader */}
      {state.source === "conversation" && typeof olderCursor === "string" && (
        <button type="button" className="btn btn-ghost chat-older" disabled={olderState === "loading" || stale} onClick={() => void loadOlder()}>
          {t(olderState === "loading" ? "Loading earlier messages…" : olderState === "failed" ? "Couldn't load earlier messages — retry" : "Earlier messages")}
        </button>
      )}
      {state.source === "conversation" && olderCursor === null && older.length > 0 && <p className="chat-endcap">{t("beginning of conversation")}</p>}
  </>, [state.source, abandoned, olderCursor, olderState, stale, loadOlder, older.length, t]);
  // the chat's one wait is a live region in the footer from the view's first render, clipped while
  // empty (never display: none); its words land a frame after it (lib/useAnnouncedText.ts).
  const waiting = error !== null && error.kind === "slow" && failures < SLOW_READS_BEFORE_ALARM;
  const lastWaitingCount = useRef(sentWaiting.length);
  useLayoutEffect(() => {
    // A recorded turn can replace the lost footer height. Mark the removal before the
    // scroll event so the browser's upward correction does not look like a new gesture.
    if (sentWaiting.length < lastWaitingCount.current) pendingBubbleRemovedAt.current = performance.now();
    lastWaitingCount.current = sentWaiting.length;
  }, [sentWaiting.length]);
  const turnsRead = loaded && error === null && !stale && state.source === "conversation";
  // Use the latest transcript page and its stable row slots, not the mounted rows or paged history.
  const answerIndex = finalAnswerIndex({ source: state.conversationSource, turns: state.turns });
  const answerKey = answerIndex < 0 ? null : rowSlots[older.length + answerIndex]?.key ?? null;
  const lastAnnounced = useRef<{ scope: string; key: string | null } | null>(null);
  const [replyAnnouncement, setReplyAnnouncement] = useState<{ scope: string; key: string; text: string } | null>(null);
  useEffect(() => {
    if (!canAnnounce) {
      lastAnnounced.current = null;
      setReplyAnnouncement(null);
      return;
    }
    // A cached render is not the opening baseline. A temporary read error is not a new opening.
    if (!replyRead || !turnsRead) return;
    const working = workStatus === "working" || workStatus === "waiting" || workStatus === "blocked";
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
  // the sends the last settling matched to their turns, for the send timings below
  const settledSends = useRef<ReturnType<typeof settleWaitingSends>>(undefined);
  useLayoutEffect(() => {
    settledSends.current = settleWaitingSends(waitKey, state.turns, Date.now(), turnsRead, state.conversationSource);
  }, [sentWaiting, state.conversationSource, state.turns, turnsRead, waitKey]);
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
  const waitWords = useAnnouncedText(!loaded && error === null ? t("Loading conversation…") : waiting ? t("Waiting for the PC…") : null);
  const retryRead = useCallback(() => { setFailures(0); conversationRefresh.refresh(); }, [conversationRefresh]);
  const footer = useMemo(() => <>
      <p className={waitWords === null ? "visually-hidden" : "chat-inline-state"} role="status">{waitWords}</p>
      {waitingShown && <SentWaitingList sends={sentWaiting} paneKey={waitKey} agent={agent}
        resting={workStatus === "idle" || workStatus === "done"} onOpenTerminal={openTerminal} />}
      {error !== null && !waiting && (errorStatus === 401
        ? <p className="chat-inline-state chat-inline-error" role="alert">{t("locked — the token gate is asking again")}</p>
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
      {showBackgroundWait && <ChatActivityLine className={activityClass} reserved={activityReserved} label={t("Waiting for background tasks…")} />}
      {loaded && empty && error === null && prompt === null && activity === "idle" && !showBackgroundWait && !(greeted && blank) && sentWaiting.length === 0 && <div className="chat-empty"><AgentMark agent={agent ?? "agent"} size={32} /><p>{t("No conversation yet — say something below")}</p></div>}
      {agentSessionLastSeen && agentStatus !== "working" && agentStatus !== "blocked" && loaded && !empty && !ended && <p className="chat-inline-state chat-last-seen" role="status">
        {t("Showing the last session seen in this pane; OpenCode may show another one now.")}
        {openTerminal && <> <button type="button" className="chat-outcome-action" onClick={openTerminal}>{t("Open Terminal to confirm")}</button></>}
      </p>}
      {ended && <p className="chat-endcap">{t("terminal ended")}</p>}
  </>, [waitWords, sentWaiting, state.source, state.unavailable, waitKey, agent, workStatus, openTerminal, error,
    waiting, errorStatus, retryRead, loaded, stale, showActivity, activity, workBlockLive, activityClass,
    activityReserved, answerOnlyLive, showBackgroundWait, empty, prompt, greeted, blank,
    ended, agentSessionLastSeen, agentStatus, t]);
  const transcript = useMemo(() => ChatTimeline === null ? null : <ChatTimeline
    rows={timelineRows}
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
  />, [ChatTimeline, timelineRows, timelineScope, state.conversationSource, rowMemories, header, footer, logLabel,
    onTimelineScroll, followed, readOpened, renderTurn]);
  const jump = newMessages ? <button type="button" className="btn chat-new-messages chat-virtual-jump" onClick={() => scrollToBottom("reader")}>{t("New messages")} <ArrowDown aria-hidden="true" /></button>
    : away && <button type="button" className="btn chat-new-messages chat-virtual-jump is-icon" aria-label={t("Jump to latest")} title={t("Jump to latest")} onClick={() => scrollToBottom("reader")}><ArrowDown aria-hidden="true" /></button>;
  return <ChatMarkdownImages paneId={paneId} cwd={cwd} connected={connected} onOpen={openMarkdownImage}><FileNameLookupContext.Provider value={fileNames}><ChatPaneContext.Provider value={paneId}><ChatHistoryContext.Provider value={historyId ?? ""}><ImageViewerContext.Provider value={openViewer}><ToolPathRootContext.Provider value={toolPathRoot(cwd)}>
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
        <ChatFallback paneId={paneId} agent={agent} visible={visible} messages={state.messages} scrollback={state.scrollback} outcomes={outcomes} restored={restored} actions={outcomeActions} skills={skillMatcher}
          unavailable={state.hint !== undefined ? undefined : state.unavailable} onOpenTerminal={openTerminal} />
        {footer}
      </div>
    </div>}
    {state.source === "conversation" && <ChatMinimap turns={minimap} rowKeys={rowKeys} scroller={scroller} onJump={jumpToTurn} onWheel={minimapWheel} />}
    {jump}
    {/* only a pane this device may send to takes quotes and comments: they go with its next message */}
    {state.source === "conversation" && interactive && !ended && <ReplyCommentAction scroller={scroller} storageKey={replyCommentsKey(paneStorageId(machineId, paneId))} paneKey={quotable ? paneStorageId(machineId, paneId) : null} />}
    </div>
    </div>
  {/* The prompt card is not part of the transcript: it is drawn on the composer's column, over the
      input card, where PaneTerminal keeps its place. The prompt itself (its poll, the answer, the
      re-read) stays here. */}
  {prompt !== null && promptDock !== null && createPortal(
    <PromptCard key={promptOccurrence.current.count} paneId={paneId} prompt={prompt} context={promptContext} watching={watching} answered={answeredPrompt === prompt.id} refreshing={refreshingApproval} stale={promptStale} screenWords={screenWordsToShow(prompt, state.source === "conversation" ? state.turns : [])} typedAnswer={pendingAnswer?.promptId === prompt.id ? pendingAnswer.answer : null} onTypedAnswerDone={() => onPendingAnswerDone?.(paneId, prompt.id)} onPromptChanged={() => setPromptPollKey((key) => key + 1)} initialText={heldCardText?.promptId === prompt.id && heldCardText.session === agentSession ? heldCardText.text : undefined} onTextChange={(text, cardGone) => trackCardText(prompt.id, cardLifetime, text, cardGone)} onAnswered={(toMessageBox) => {
      onPromptAnswered?.(toMessageBox);
      setAnsweredPrompt(prompt.id);
      lastPrompts.delete(paneStorageId(machineId, paneId));
      if (prompt.steps) setPromptPollKey((key) => key + 1);
      setPollKey((key) => key + 1);
      setPromptPollKey((key) => key + 1);
      onPendingAnswerDone?.(paneId, prompt.id);
    }} />, promptDock)}
  {viewer !== null && <ImageLightbox images={viewer.images} index={viewer.index} onClose={closeViewer} />}
  {searching && <ConversationSearch paneId={paneId} agent={agent} historyId={historyId} title={title} onClose={closeSearch} onPick={revealTurn} />}
  </ToolPathRootContext.Provider></ImageViewerContext.Provider></ChatHistoryContext.Provider></ChatPaneContext.Provider></FileNameLookupContext.Provider></ChatMarkdownImages>;
});
