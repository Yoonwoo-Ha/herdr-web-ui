import { isAgentAtRest } from "../../../../packages/protocol/agent-status.ts";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { fontSettled, terminalFontStack } from "../lib/fontFamily.ts";
import type { GhosttyFit, GhosttyTerminal } from "../../../../packages/terminal/ghostty/terminal.ts";
import "./PaneTerminal.css";

import { HerdrSocket } from "../lib/ws.ts";
import { MachineSession, type MachineMessage } from "../lib/machineSession.ts";
import { useMachineSessions } from "../lib/machineSessionContext.tsx";
import { ViewportIntentGate } from "../lib/viewportIntent.ts";
import { PaneCachedContext, PaneWatchedContext, PanePresentedContext, PaneFollowContext, PaneShownContext, PaneTerminalContext, PaneSubmitContext } from "../lib/paneSubmitContext.ts";
import { NO_MODIFIER_LATCH, NO_STICKY_MODIFIERS, releaseLatched, type ModifierLatch, type StickyModifiers } from "../../../../packages/terminal/keys.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { EMPTY_DRAFT, draftIsEmpty, type InputDraft } from "../lib/draft.ts";
import { useReconnectGrace } from "../lib/reconnectGrace.ts";
import { messageQueues } from "../lib/messageQueue.ts";
import { pendingMessages } from "../lib/pendingMessages.ts";
import { heldOpenAtFold, heldRefocusDue, heldRowError, heldRowsFold, heldRowsHidden, heldToggleShown, SHORT_PHONE_QUERY } from "../lib/heldRows.ts";
import { arrangeNotices, dismissNotice, NO_DISMISSALS, settleDismissed, type DismissedNotices } from "../lib/composerNotices.ts";
import { agentDisplayLabel, claudeMainAtRest } from "../lib/compose.ts";
import { paneLensFlags, type PeekRequest, type TerminalPeek } from "../lib/terminalPeek.ts";
import { chatComposerMounted } from "../lib/paneLens.ts";
import { useChatReadOnly } from "../lib/chatReadOnly.ts";
import { FrameGate, inputRowState, readScreen, readScreenLines, readsInputRow, type InputRowState } from "../lib/inputRow.ts";
import { frameRows } from "../../../../packages/terminal/terminalScreen.ts";
import { outcomeCommand } from "../lib/outcomeChip.ts";
import { composerLift, greetingMemory, greetingFits, greetingFolder, roomOverComposer, showsGreeting } from "../lib/greeting.ts";
import { answerHint, answerRefusal } from "../lib/promptAnswer.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useSessionHistoryOffered } from "../lib/useSessionHistoryOffered.ts";
import { keyedConversation } from "../../../../packages/protocol/live-session.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { labelledAgent } from "../../../../packages/protocol/supported-agents.ts";
import { KeyBar, LineKeysButton } from "./KeyBar.tsx";
import { PaneFindContext } from "./PaneCanvas.tsx";
import "./TerminalInput.css";
import { TerminalInput, type TerminalInputHandle } from "./TerminalInput.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { FindBar } from "./FindBar.tsx";
import { TerminalSelectOverlay, TerminalHistorySnapshot } from "./TerminalSelectOverlay.tsx";
import { TerminalViewportTools, type TerminalSearchState } from "./TerminalViewportTools.tsx";
import { PanePlaceholder, PaneTerminalBanners } from "./PaneTerminalBanners.tsx";
import { TerminalSelectionHandles, TerminalSelectionRow } from "./TerminalSelectionParts.tsx";
import { HeldQueue, heldRowNotes } from "./HeldQueue.tsx";
import { answerLeftFor, clearAnswerLeft, noteAnswerLeft, paneNoticeItems, subscribeAnswerLeft } from "./paneNotices.tsx";
import type { TouchSelectionHandles } from "../../../../packages/terminal/touchSelection.ts";
import { SecretInput } from "./SecretInput.tsx";
import "./ChatView.css";
import "./ChatTimeline.css";
import "./AnimatedHeight.css";
import "./PromptCard.css";
import type { ChatViewProps } from "./ChatView.tsx";
import { ChatViewLoadError, useChatView } from "./chatViewLoader.ts";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { Composer } from "./Composer.tsx";
import { COMPOSER_GREETING_BASE_CLS } from "./composerClasses.ts";
import { ComposerNotices } from "./ComposerNotices.tsx";
import { PendingMessages } from "./PendingMessages.tsx";
import { ReadOnlyComposer } from "./ReadOnlyComposer.tsx";
import type { AgentStatus, ClientRole, PlanSummary } from "../../../../packages/protocol/protocol.ts";
import { rememberUploadedImage } from "../lib/uploadedImages.ts";
import type { PaneControls, PaneView } from "../lib/actions.ts";
import { usePaneLane } from "../lib/chatLane.ts";
import { MOBILE_TERMINAL_QUERY, quickReplyButtons, secretFieldOn, terminalKeepsWidth, terminalLineHeightSetting, terminalScrollbackBytes, terminalWrapsWide } from "../lib/settings.ts";
import { useSettingsSelector, useSettingsStore } from "../lib/settingsSelectors.ts";
import type { KeyBarItem } from "../../../../packages/terminal/keyBar.ts";
import { clearSentHistory } from "../../../../packages/terminal/sentHistory.ts";
import type { TerminalColors } from "../lib/themes.ts";
import { learnFromSend } from "../lib/tabLabels.ts";
import { useT } from "../lib/i18n.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { keyboardUp } from "../../../../packages/terminal/keyboard.ts";
import { keyboardControl } from "../../../../packages/terminal/keyboardControl.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { WebPanelContext } from "../lib/webPanel.ts";
import { hyperlinkFilter } from "../../../../packages/terminal/terminalSelection/fileLinks.ts";
import { terminalLabel } from "../lib/terminalLabel.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { MIRROR_WRAP_QUERY } from "../../../../packages/terminal/terminalFold.ts";
import { modalOpen } from "../lib/focus.ts";
import { connectedSockets } from "../lib/paneTerminalShared.ts";
import { useTerminalMount, type TerminalPasteReview, type TerminalSelectionOffer } from "../lib/useTerminalMount.ts";
import { useTerminalRefits } from "../lib/useTerminalRefits.ts";
import { usePaneAttach } from "../lib/usePaneAttach.ts";
import { useTerminalSends } from "../lib/useTerminalSends.ts";
import { useComposerSends } from "../lib/useComposerSends.ts";
import { usePeekReturn } from "../lib/usePeekReturn.ts";
import { useAgentRecap } from "../lib/useAgentRecap.ts";
import { useChatCallbacks } from "../lib/useChatCallbacks.ts";
import { useTypedKeys } from "../lib/useTypedKeys.ts";
import { useAgyBackgroundTask } from "../lib/useAgyBackgroundTask.ts";
import { useTerminalImages } from "../lib/terminalImages.ts";
import { mountRole, paneObserving } from "../lib/paneObserving.ts";
import { typeAheadFocused } from "../lib/typeAhead.ts";
import { usePanelLift } from "../lib/usePanelLift.ts";
import { useKeyboardRequest } from "../lib/useKeyboardRequest.ts";
import { useHeldDraftStore } from "../lib/useHeldDraftStore.ts";
import { useKeyBarInput } from "../lib/useKeyBarInput.ts";
import { AGENT_SEND_COUNTERS, tally, usageCounters, useShownCount } from "../lib/usageCounters.ts";
import { useDoubleTapPaste } from "../lib/useDoubleTapPaste.ts";
import { usePanePaging } from "../lib/usePanePaging.ts";
import { useInputSlotLayout } from "../lib/useInputSlotLayout.ts";
import { usePaneHostClasses } from "../lib/usePaneHostClasses.ts";

export interface PaneTerminalProps {
  presentationKey?: string | undefined;
  finishEpoch?: string | undefined;
  finishId?: number | undefined;
  paneId: string | null;
  /** A restored pane keeps its ID but gets a new terminal after herdr restarts. */
  terminalId?: string | null;
  mirrored?: boolean | null;
  /**
   * herdr's reason it could not restore the selected pane (0.9.3+): the pane has no
   * terminal to attach, so App passes a null paneId and the placeholder says why.
   */
  restoreError?: string | null;
  title?: string | null;
  agent?: string | null;
  agentStatus?: AgentStatus | undefined;
  agentSession?: string | null;
  codexTarget?: string | null;
  claudeTarget?: string | null;
  openCodeTarget?: string | null;
  /** the session is only the one last seen on the pane's screen (packages/protocol/opencode-session.ts) */
  agentSessionLastSeen?: boolean;
  backgroundTasks?: number;
  plan?: PlanSummary | null;
  backgroundWait?: boolean;
  turnFailed?: boolean;
  cwd?: string | null;
  workspaceLabel?: string | null;
  machineName?: string;
  view: PaneView;
  onOpenTerminal?: (() => void) | undefined;
  peek?: TerminalPeek | null;
  onPeek?: ((request: PeekRequest) => void) | undefined;
  onEndPeek?: (peek: TerminalPeek) => void;
  onOpenHistory?: (() => void) | undefined;
  findRequest?: number;
  searchRequest?: number;
  controls?: { current: PaneControls | null } | undefined;
  active?: boolean;
  autoSelected?: boolean;
  terminalFontSize: number;
  terminalLineHeight?: number;
  split?: boolean;
  /** mouse reports sent per wheel event (settings): 1 is xterm's own one report */
  terminalWheelSpeed: number;
  terminalFontFamily: string;
  /** the drawn theme's terminal colours (lib/themes.ts): xterm reads no CSS, so its theme object is given them */
  colors: TerminalColors;
  role?: ClientRole;
  onRoleAck?: (mode: ClientRole) => void;
  /** this device's pairing may only watch (App's auth): the prompt card answers nothing. Not the connection's role, which the user toggles */
  deviceWatching?: boolean;
  onConnectionChange?: ((connected: boolean, connectedBefore: boolean) => void) | undefined;
  onServerMessage?: ((message: MachineMessage) => void) | undefined;
}

function isDemoWatch(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get("demo_security") === "watch" || params.get("demo_devices") === "watch") return true;
  try { return window.sessionStorage.getItem("ovis:demo-security") === "watch"; } catch { return false; }
}

/** Chat's own key row (Settings, off by default): what picking from an agent's menu or stopping it takes */
const CHAT_KEY_ROW: readonly KeyBarItem[] = ["Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter"].map((key) => ({ type: "key", key }));

function ChatView({ searchRequest, ...props }: Omit<ChatViewProps, "onCloseSearch"> & { searchRequest: number }) {
  const View = useChatView();
  const [dismissedSearch, setDismissedSearch] = useState(searchRequest);
  const closeSearch = useCallback(() => setDismissedSearch(searchRequest), [searchRequest]);
  const visible = props.visible !== false && !props.covered;
  useEffect(() => { if (!visible) closeSearch(); }, [visible, closeSearch]);
  if (View instanceof ChatViewLoadError) throw View;
  if (View === null) return <OpeningChat />;
  return <View {...props} onCloseSearch={visible && searchRequest > dismissedSearch ? closeSearch : null} />;
}

function OpeningChat() {
  const t = useT();
  const words = useAnnouncedText(t("Opening…"));
  return <div className="chat-view"><p className="chat-inline-state" role="status">{words}</p></div>;
}

export function PaneTerminal({
  presentationKey,
  finishEpoch,
  finishId,
  paneId,
  terminalId = null,
  mirrored = false,
  restoreError = null,
  agent = null,
  title = null,
  agentStatus,
  agentSession = null,
  codexTarget = null,
  claudeTarget = null,
  openCodeTarget = null,
  agentSessionLastSeen = false,
  backgroundTasks = 0,
  plan = null,
  backgroundWait = false,
  turnFailed = false,
  cwd = null,
  workspaceLabel = null,
  machineName = "",
  view,
  findRequest = 0,
  searchRequest = 0,
  controls,
  active = true,
  autoSelected = false,
  terminalFontSize,
  terminalLineHeight,
  split = false,
  terminalWheelSpeed,
  terminalFontFamily,
  colors,
  role = "interact",
  deviceWatching = false,
  onOpenTerminal,
  peek: peekProp = null,
  onPeek,
  onEndPeek,
  onOpenHistory,
  onRoleAck,
  onConnectionChange,
  onServerMessage,
}: PaneTerminalProps) {
  const t = useT();
  const activeRef = useRef(active);
  activeRef.current = active;
  const openFile = useContext(OpenFileContext);
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;
  const openWebPage = useContext(WebPanelContext);
  const machineId = useMachineId();
  const machineIdRef = useRef(machineId); machineIdRef.current = machineId;
  const openWebRef = useRef((uri: string, shiftKey: boolean) => openWebPage?.(uri, shiftKey, machineId) ?? false);
  openWebRef.current = (uri, shiftKey) => openWebPage?.(uri, shiftKey, machineId) ?? false;
  const machineSessions = useMachineSessions();
  const sessionRef = useRef<MachineSession | null>(null);
  const submitRetention = useContext(PaneSubmitContext);
  const reportFindBar = useContext(PaneFindContext);
  const presented = useContext(PanePresentedContext);
  const presentedRef = useRef(presented); presentedRef.current = presented;
  const cached = useContext(PaneCachedContext);
  const cachedRef = useRef(cached); cachedRef.current = cached;
  const watched = useContext(PaneWatchedContext);
  const watchedRef = useRef(watched); watchedRef.current = watched;
  // a split tab's pane a phone keeps behind the one it shows sizes nothing: the pty is shared with
  // every device, and a PC drawing the split would see it at the phone's size (#819)
  const shown = useContext(PaneShownContext);
  const shownRef = useRef(shown); shownRef.current = shown;
  const follow = useContext(PaneFollowContext);
  const followRef = useRef(follow); followRef.current = follow;
  const keepWidthRef = useRef(false);
  const sizesPty = (): boolean => presentedRef.current && shownRef.current && !followRef.current && !keepWidthRef.current;
  const { answerPanePrompt, uploadPaneImage } = useMachineApi();
  const uploadFileRef = useRef(uploadPaneImage);
  uploadFileRef.current = uploadPaneImage;
  const attachFilesRef = useRef<(files: File[], still: () => boolean) => void>(() => {});
  const [pasteReview, setPasteReview] = useState<TerminalPasteReview | null>(null);
  const gridPasteRef = useRef<(text: string) => boolean>(() => false);
  const peek = peekProp !== null && peekProp.paneId === paneId && peekProp.machineId === machineId ? peekProp : null;
  const peekRef = useRef(peek); peekRef.current = peek;
  const { chatMounted, gridCovered: chatView } = paneLensFlags(view, peek);
  const chatMountedRef = useRef(chatMounted); chatMountedRef.current = chatMounted;
  const [findOpen, setFindOpen] = useState(false);
  const [terminal, setTerminal] = useState<GhosttyTerminal | null>(null);
  const [searchState, setSearchState] = useState<TerminalSearchState | null>(null);
  const viewportIntent = useMemo(() => new ViewportIntentGate(), [machineId, paneId]);
  const viewportSearching = useSyncExternalStore(viewportIntent.subscribe, viewportIntent.isSearching, viewportIntent.isSearching);
  // A find bar left open under the Terminal lens is not the peek's: the peek opens without it, or it
  // would take the focus, the first Escape (the agent's) and a grid row.
  const [findPeek, setFindPeek] = useState(peek);
  if (findPeek !== peek) {
    setFindPeek(peek);
    if (peek !== null && findOpen) setFindOpen(false);
  }
  const findOpenRef = useRef(findOpen);
  findOpenRef.current = findOpen;
  const lastFindRequest = useRef(findRequest);
  useLayoutEffect(() => { findOpenRef.current = false; setFindOpen(false); }, [paneId]);
  useLayoutEffect(() => {
    if (findRequest !== lastFindRequest.current) {
      lastFindRequest.current = findRequest;
      if (findRequest > 0 && activeRef.current) {
        findOpenRef.current = true;
        setFindOpen(true);
      }
    }
  }, [findRequest]);
  const chatViewRef = useRef(chatView);
  chatViewRef.current = chatView;
  const terminalName = terminalLabel(paneId, title, t);
  const omoQuestion = agent === "omo" && agentStatus === "blocked";
  const wheelStateRef = useRef({ speed: terminalWheelSpeed, omoQuestion: false });
  wheelStateRef.current = { speed: terminalWheelSpeed, omoQuestion };
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pinchBadgeRef = useRef<HTMLSpanElement | null>(null);
  const pinchStatusRef = useRef<HTMLSpanElement | null>(null);
  const baseFontRef = useRef(terminalFontSize);
  const pinchingRef = useRef(false);
  const [firstFont] = useState(() => fontSettled(terminalFontStack(terminalFontFamily), terminalFontSize));
  const fontSettledRef = useRef(firstFont);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const pageScroll = useRef<((direction: -1 | 1) => void) | null>(null);
  const emptyHistoryRef = useRef(false);
  const lineScroll = useRef<((lines: number, source?: "touch") => void) | null>(null);
  const termRef = useRef<GhosttyTerminal | null>(null);
  const fitRef = useRef<GhosttyFit | null>(null);
  /** OSC 8 links this app cannot open are not drawn (#739); its state ends with `term.reset()` */
  const hyperlinksRef = useRef(hyperlinkFilter());
  const retireOutputRef = useRef<() => void>(() => {});
  const socketRef = useRef<HerdrSocket | null>(null);
  const paneRef = useRef<string | null>(paneId);
  const onConnectionChangeRef = useRef(onConnectionChange);
  const onServerMessageRef = useRef(onServerMessage);
  const onRoleAckRef = useRef(onRoleAck);
  const [connected, setConnected] = useState(false);
  const [connectedBefore, setConnectedBefore] = useState(false);
  const historyOffered = useSessionHistoryOffered(connected && onOpenHistory !== undefined);
  const pendingScopeRef = useRef<string | null>(null);
  const pendingEpochRef = useRef(0);
  const [outputReady, setOutputReady] = useState(false);
  const outputTarget = JSON.stringify([paneId, terminalId]);
  const outputTargetRef = useRef(outputTarget); outputTargetRef.current = outputTarget;
  const [parsedTarget, setParsedTarget] = useState<string>();
  const [ended, setEndedState] = useState(false);
  const endedRef = useRef(false);
  const setEnded = useCallback((next: boolean) => {
    endedRef.current = next;
    setEndedState(next);
    if (next && paneRef.current !== null) clearAnswerLeft(paneStorageId(machineIdRef.current, paneRef.current));
  }, []);
  const [inputError, setInputError] = useState<string | null>(null);
  const [inputReady, setInputReady] = useState(false);
  const [outputError, setOutputError] = useState<string | null>(null);
  const stalledRef = useRef(false);
  const [unsupported, setUnsupported] = useState(false);
  const unsupportedRef = useRef(unsupported); unsupportedRef.current = unsupported;
  const [held, setHeldState] = useState(false);
  const heldRef = useRef(false);
  const cancelTouchRef = useRef<() => void>(() => undefined);
  const setHeld = useCallback((next: boolean) => { cancelTouchRef.current(); heldRef.current = next; setHeldState(next); }, []);
  const composingRef = useRef(false);
  const [composing, setComposingState] = useState(false);
  const setComposing = useCallback((active: boolean) => { composingRef.current = active; setComposingState(active); }, []);
  // a composition in the input line keeps the key bar live but blocks the switch to direct typing:
  // unmounting the line mid-composition could drop the word or replay it into the pane
  const lineComposingRef = useRef(false);
  const [lineComposing, setLineComposingState] = useState(false);
  const setLineComposing = useCallback((active: boolean) => { lineComposingRef.current = active; setLineComposingState(active); }, []);
  const lineRef = useRef<TerminalInputHandle | null>(null);
  const [linePasting, setLinePasting] = useState(false);
  const compositionCommitPendingRef = useRef(false);
  // A Safari syllable or dictation phrase still in the editor is text: before a chord, a held
  // modifier or a key-bar key it goes out as an IME commit, or the chord would take its place.
  const commitPendingText = useCallback(() => {
    compositionCommitPendingRef.current = true;
    try { termRef.current?.finishComposition(); } finally { compositionCommitPendingRef.current = false; }
  }, []);
  const barKeyRef = useRef<{ key: string; chord: string | null } | null>(null);
  // the mark (markTyped) of the Stop whose Escape xterm is emitting, null for any other input
  const stopKeyRef = useRef<number | null>(null);
  const modifiersRef = useRef<StickyModifiers>(NO_STICKY_MODIFIERS);
  const lockedRef = useRef<StickyModifiers>(NO_STICKY_MODIFIERS);
  const [modifiers, setModifiers] = useState<StickyModifiers>(NO_STICKY_MODIFIERS);
  const [lockedModifiers, setLockedModifiers] = useState<StickyModifiers>(NO_STICKY_MODIFIERS);
  const setLatch = useCallback((next: ModifierLatch) => {
    modifiersRef.current = next.held;
    lockedRef.current = next.locked;
    setModifiers(next.held);
    setLockedModifiers(next.locked);
  }, []);
  const consumeModifiers = useCallback(() => {
    const latch = { held: modifiersRef.current, locked: lockedRef.current };
    const next = releaseLatched(latch);
    if (next !== latch) setLatch(next);
  }, [setLatch]);
  const clearModifiers = useCallback(() => {
    setLatch(NO_MODIFIER_LATCH);
    barKeyRef.current = null;
  }, [setLatch]);
  useLayoutEffect(clearModifiers, [paneId, chatView, active, clearModifiers]);
  const observeRef = useRef(false);
  const fixedGridRef = useRef(false);
  const mirroredRef = useRef(mirrored); mirroredRef.current = mirrored;
  const sharedGridRef = useRef<{ cols: number; rows: number } | null>(null);
  const reassertIfStaleRef = useRef<() => void>(() => undefined);
  const followCursorRef = useRef<() => void>(() => undefined);
  const syncNativeScrollRef = useRef<() => void>(() => undefined);
  const releasedRef = useRef(false);
  const [released, setReleasedState] = useState(false);
  const setReleased = useCallback((next: boolean) => { cancelTouchRef.current(); releasedRef.current = next; setReleasedState(next); }, []);
  // released, the tab still shows the pane read-only (the server's "watch", herdr's observer), which
  // leaves the pane at the size herdr's own window gives it; false on a server without it: paused
  const watchingRef = useRef(false);
  const [watching, setWatchingState] = useState(false);
  const setWatching = useCallback((next: boolean) => { watchingRef.current = next; setWatchingState(next); }, []);
  const setViewHeld = useCallback((held: boolean) => setWatchingState(held || watchingRef.current), []);
  const deferAttachRef = useRef<(pane: string) => boolean>(() => false);
  const releaseRef = useRef<() => void>(() => {});
  const presentationRef = useRef<() => void>(() => {});
  const cachedReleaseRef = useRef(false);
  const leaveRef = useRef<() => void>(() => {});
  const typeAheadRef = useRef<(pane: string) => void>(() => {});
  const cancelLeaveRef = useRef<() => void>(() => {});
  const reattachRef = useRef<() => void>(() => {});
  const keyboardHoldsRef = useRef<(force: boolean) => boolean>(() => false);
  const fittedRef = useRef<() => void>(() => {});
  const pendingSubmissionsRef = useRef(new Set<{ pane: string; socket: HerdrSocket; epoch: number }>());
  const modifyOtherKeysRef = useRef(0);
  const [observing, setObserving] = useState(role === "observe");
  const viewOnly = observing || role === "observe" || deviceWatching || isDemoWatch();
  // `unchecked`: the PC types the answer without reading its screen first (useTerminalMount showSecret)
  const [secret, setSecret] = useState<{ pane: string; prompt: string; unchecked: boolean } | null>(null);
  const secretRef = useRef<string | null>(null);
  const secretNowRef = useRef<() => string | null>(() => secretRef.current);
  // a commit or paste that lands between a masked prompt's frame and the field React draws for it is not
  // kept in the input row's or the composer's draft (apps/web/src/AGENTS.md, #5285)
  const secretUp = useCallback((): boolean => secretNowRef.current() !== null, []);
  const secretActive = secret !== null && secret.pane === paneId;
  const coarse = useMediaQuery("(pointer: coarse)");
  const coarseRef = useRef(coarse); coarseRef.current = coarse;
  const { update: updateSettings } = useSettingsStore();
  const settings = useSettingsSelector(
    (s) => s,
    (a, b) =>
      a.autoSendQueued === b.autoSendQueued &&
      a.autoTabNames === b.autoTabNames &&
      a.chatKeyRow === b.chatKeyRow &&
      a.codexDrag === b.codexDrag &&
      a.keyBarCustomStyle === b.keyBarCustomStyle &&
      a.keyBarHaptics === b.keyBarHaptics &&
      a.keyBarItems === b.keyBarItems &&
      a.paneClipboard === b.paneClipboard &&
      a.predictiveEcho === b.predictiveEcho &&
      a.predictiveEchoUnderline === b.predictiveEchoUnderline &&
      a.quickReplies === b.quickReplies &&
      a.releasePaneAway === b.releasePaneAway &&
      a.reuseExternalLinkTab === b.reuseExternalLinkTab &&
      a.shortcutOverrides === b.shortcutOverrides &&
      a.terminalAttachButton === b.terminalAttachButton &&
      a.terminalDisplayMode === b.terminalDisplayMode &&
      a.terminalDoubleTapPaste === b.terminalDoubleTapPaste &&
      a.terminalFoldKeyBar === b.terminalFoldKeyBar &&
      a.terminalImages === b.terminalImages &&
      a.terminalInputMode === b.terminalInputMode &&
      a.terminalKeyboardOnRequest === b.terminalKeyboardOnRequest &&
      a.terminalLineHeight === b.terminalLineHeight &&
      a.terminalMirrorWrap === b.terminalMirrorWrap &&
      a.terminalScrollbackMb === b.terminalScrollbackMb &&
      a.terminalSecretField === b.terminalSecretField,
  );
  const mobileTerminal = useMediaQuery(MOBILE_TERMINAL_QUERY);
  const lineHeightScale = terminalLineHeight ?? terminalLineHeightSetting(settings, mobileTerminal);
  // the field stands in for the chat lens's composer and the input line, which a prompt puts away; typing straight
  // into the grid where it is not wanted (a mouse, by default) answers there, its keys out of every draft while
  // secretRef holds the prompt
  const secretField = secretActive && (chatView || settings.terminalInputMode === "line" || secretFieldOn(settings, coarse));
  const reuseExternalLinkTabRef = useRef(settings.reuseExternalLinkTab);
  reuseExternalLinkTabRef.current = settings.reuseExternalLinkTab;
  const availableModifiers = settings.keyBarItems.reduce((mask, item) => item.type === "modifier"
    ? mask | { ctrl: 4, alt: 2, shift: 1 }[item.modifier] : mask, 0);
  useLayoutEffect(() => {
    const current = modifiersRef.current;
    const available = (modifiers: StickyModifiers): StickyModifiers => ({ ctrl: modifiers.ctrl && !!(availableModifiers & 4), alt: modifiers.alt && !!(availableModifiers & 2), shift: modifiers.shift && !!(availableModifiers & 1) });
    const next = available(current);
    if (next.ctrl === current.ctrl && next.alt === current.alt && next.shift === current.shift) return;
    setLatch({ held: next, locked: available(lockedRef.current) });
  }, [availableModifiers, setLatch]);
  const shortcutSettings = useRef(settings.shortcutOverrides);
  shortcutSettings.current = settings.shortcutOverrides;
  const scrollbackBytesRef = useRef(terminalScrollbackBytes(settings));
  scrollbackBytesRef.current = terminalScrollbackBytes(settings);
  const predictiveEchoRef = useRef({ mode: settings.predictiveEcho, underline: settings.predictiveEchoUnderline });
  predictiveEchoRef.current = { mode: settings.predictiveEcho, underline: settings.predictiveEchoUnderline };
  const tRef = useRef(t);
  tRef.current = t;
  const osc52AllowedRef = useRef(settings.paneClipboard);
  osc52AllowedRef.current = settings.paneClipboard;
  const codexDragRef = useRef(settings.codexDrag);
  codexDragRef.current = settings.codexDrag;
  const [terminalHistory, setTerminalHistory] = useState(false);
  useTerminalImages(terminal, settings.terminalImages ?? terminalHistory, coarse);
  const narrowScreen = useMediaQuery(MIRROR_WRAP_QUERY);
  const keepWidth = terminalKeepsWidth(settings);
  keepWidthRef.current = keepWidth;
  const mirrorWrap = terminalWrapsWide(settings, narrowScreen);
  const mirrorWrapRef = useRef(mirrorWrap);
  mirrorWrapRef.current = mirrorWrap;
  useEffect(() => { followCursorRef.current(); }, [mirrorWrap]);
  useEffect(() => { syncNativeScrollRef.current(); }, [omoQuestion, held, observing, mirrored, follow, keepWidth]);
  const releaseAwayRef = useRef(settings.releasePaneAway);
  releaseAwayRef.current = settings.releasePaneAway;
  usePaneLane(stackRef);
  const directTyping = settings.terminalInputMode !== "line";
  const inputLine = !directTyping && !chatView;
  const inputLineRef = useRef(inputLine);
  inputLineRef.current = inputLine;
  const idleReleaseRef = useRef(settings.releasePaneAway && directTyping);
  idleReleaseRef.current = settings.releasePaneAway && directTyping;
  const [idleView, setIdleView] = useState(false);
  const [resumeHeld, setResumeHeld] = useState(false);
  // input typed while disconnected, held for the user to review and send
  const [draftState, setDraftState] = useState<{ owner: string | null; value: InputDraft }>({ owner: null, value: EMPTY_DRAFT });
  const draft = draftState.value;
  const [actedWhileDropped, setActedWhileDropped] = useState(false);
  if (connected && actedWhileDropped) setActedWhileDropped(false);
  const heldWhileUp = useRef(false);
  if (connected) heldWhileUp.current = held;
  const connectionShown = useReconnectGrace(connected, connectedBefore, !draftIsEmpty(draft) || outputError !== null || actedWhileDropped || heldWhileUp.current, socketRef.current?.lostSince ?? null);
  const waitingOnGrace = active && connectionShown && !connected;
  useEffect(() => {
    if (!waitingOnGrace) return;
    const acted = () => setActedWhileDropped(true);
    const actions = ["keydown", "pointerdown", "beforeinput", "compositionstart"] as const;
    for (const action of actions) window.addEventListener(action, acted, true);
    return () => { for (const action of actions) window.removeEventListener(action, acted, true); };
  }, [waitingOnGrace]);
  const onPeekRef = useRef(onPeek); onPeekRef.current = onPeek;
  // App hands a new function on each of its renders, and it renders on every pane's event: read through
  // a ref, the chat's callback keeps its identity, so the conversation is not drawn again for another pane
  const onOpenTerminalRef = useRef(onOpenTerminal); onOpenTerminalRef.current = onOpenTerminal;
  const onEndPeekRef = useRef(onEndPeek); onEndPeekRef.current = onEndPeek;
  const agentRef = useRef(agent); agentRef.current = agent;
  // the agent the pane runs, for reading its screen: herdr's label stays the one shown
  const kindRef = useRef(labelledAgent(agent)); kindRef.current = labelledAgent(agent);
  const frameGateRef = useRef(new FrameGate());
  const inputRowNow = useCallback((): InputRowState | null => {
    const term = termRef.current;
    const current = kindRef.current;
    if (term === null || !readsInputRow(current)) return null;
    if (!frameGateRef.current.current) return "unknown";
    return inputRowState(current, readScreen(frameRows(term), term.cols, term.rows));
  }, []);
  const inputAtRest = useCallback((): boolean => {
    const term = termRef.current;
    if (term === null || agentRef.current !== "claude") return false;
    const lines = readScreenLines(frameRows(term), term.rows);
    return lines !== null && claudeMainAtRest(inputRowNow(), lines);
  }, [inputRowNow]);
  // The row as the send's receipt came, before the peek's own resize: the watch starts from it, since
  // the first frame for a new grid may be herdr's reflow of the old screen (FrameGate reflowing)
  const receiptRowRef = useRef<{ pane: string; text: string; state: InputRowState } | null>(null);
  const peekOutcome = useCallback((text: string) => {
    const open = onPeekRef.current;
    if (open === undefined || heldRef.current || unsupportedRef.current || text === "") { onOpenTerminalRef.current?.(); return; }
    open({ command: outcomeCommand(text), text: null, knownOutcomeIds: null, auto: false, watch: null, inputRowSeen: inputRowNow() === "ready" });
  }, [inputRowNow]);
  const setDraft = useCallback((value: InputDraft | ((previous: InputDraft) => InputDraft)) => {
    const owner = paneRef.current ? paneStorageId(machineId, paneRef.current) : null;
    setDraftState((previous) => ({ owner, value: typeof value === "function" ? value(previous.owner === owner ? previous.value : EMPTY_DRAFT) : value }));
  }, [machineId]);
  const draftPaneRef = useRef<string | null>(null);
  // The pane whose held draft takes all later typing until Send or Discard: keys sent beside it would
  // reach the pty without the start the draft holds (`echo ` held, `rm -rf build` and Enter typed).
  // Set here on each render, and at once by onData when it holds a key, before that render comes.
  const draftHeldForRef = useRef<string | null>(null);
  draftHeldForRef.current = paneId !== null && draftState.owner === paneStorageId(machineId, paneId) && !draftIsEmpty(draft) ? paneId : null;
  // Set only while the key bar's own moves take the focus: the keyboard control's show/hide and the
  // input mode's handoff from the grid to the line. What those moves cause is not the user's:
  // reassertGrid leaves the grid alone, and onData drops the focus report (DECSET
  // 1004's ESC [ I / ESC [ O) xterm fires synchronously from inside that focus() or blur()
  const keyboardToggleFocusRef = useRef(false);
  // A key-bar key, modifier or panel pressed while the keyboard still composes a word (a Korean syllable
  // half typed): the word goes out first, once, then the key. A blur and a focus end the word in the input
  // method too, the keyboard left up; its own end of it then sends nothing (CompositionHelper.commitNow)
  // A word the input method already ended whose send is still deferred goes out first too
  const commitComposing = useCallback(() => {
    commitPendingText();
    const term = termRef.current;
    if (!term) return;
    const composing = composingRef.current;
    // not composing from here: the word is sent as typed, and its mark dates nothing after it
    if (composing) setComposing(false);
    compositionCommitPendingRef.current = true;
    try { term.commitComposition(); } finally { compositionCommitPendingRef.current = false; }
    if (!composing) return;
    keyboardToggleFocusRef.current = true;
    try { term.blur(); term.focus(); } finally { keyboardToggleFocusRef.current = false; }
    // the blur's compositionend marks a commit on its way (useTerminalMount): it was sent just now
    compositionCommitPendingRef.current = false;
  }, [commitPendingText, setComposing]);
  // A key-bar panel (the arrow pad, Quick replies, History) floats over the grid's last rows: while one is open the
  // grid moves up under it, drawn there without a resize, so the cursor's row (an agent's prompt, a menu's
  // pick) stays in sight above the panel
  const [panelTop, setPanelTop] = useState<number | null>(null);
  usePanelLift({ panelTop, paneId, termRef, hostRef });
  const keyboardInstance = useId();
  const keyboardOwner = `${keyboardInstance}:${paneId === null ? "" : paneStorageId(machineId, paneId)}`;
  const keyboardOwnerRef = useRef(keyboardOwner);
  keyboardOwnerRef.current = keyboardOwner;
  // Settings > GhosttyTerminal > Keyboard only from the key bar (#1635): on a touch screen, until the control's
  // Show asks for the keyboard, this pane's fields carry inputmode="none": a tap on the grid, the line,
  // Send or a key still focuses them, and raises no keyboard. The request is the tap's, not the
  // measurement's, which is blind to a floating keyboard or a zoomed page: it ends at Hide, at a
  // keyboard measured going down (the back gesture), or when the focus leaves this pane's fields
  const [keyboardRequested, setKeyboardRequested] = useState(false);
  const keyboardControlUsable = connected && inputReady && !held && !ended && !viewOnly;
  const keyboardHeld = settings.terminalKeyboardOnRequest && coarse && !keyboardRequested && keyboardControlUsable;
  const keyboardControlUsableRef = useRef(keyboardControlUsable);
  keyboardControlUsableRef.current = keyboardControlUsable;
  const toggleKeyboard = useKeyboardRequest({ paneId, active, presented, keyboardOwner, keyboardOwnerRef, setKeyboardRequested, keyboardControlUsableRef, keyboardToggleFocusRef, stackRef, termRef, activeRef, presentedRef, observeRef, heldRef, endedRef, releasedRef, composingRef, lineComposingRef, compositionCommitPendingRef });
  useHeldDraftStore({ paneId, machineId, draftState, draft, setDraft });
  const [clipboardNote, setClipboardNote] = useState<string | null>(null);
  const clipboardTimerRef = useRef<number | null>(null);
  const [pendingCopy, setPendingCopy] = useState<{ id: number; pane: string; text: string } | null>(null);
  const pendingCopySeqRef = useRef(0);
  const pendingCopyTimerRef = useRef<number | null>(null);
  const clearPendingCopy = useCallback(() => {
    if (pendingCopyTimerRef.current !== null) window.clearTimeout(pendingCopyTimerRef.current);
    pendingCopyTimerRef.current = null;
    setPendingCopy(null);
  }, []);
  useLayoutEffect(() => { clearPendingCopy(); }, [machineId, paneId, clearPendingCopy]);
  useEffect(() => clearPendingCopy, [clearPendingCopy]);
  const [dismissedNotices, setDismissedNotices] = useState<DismissedNotices>(NO_DISMISSALS);
  const [selectionQuote, setSelectionQuote] = useState<TerminalSelectionOffer | null>(null);
  const [touchHandles, setTouchHandles] = useState<TouchSelectionHandles | null>(null);
  const touchHandleDragRef = useRef<((edge: "start" | "end", phase: "start" | "move" | "end" | "cancel", point?: { clientX: number; clientY: number }) => void) | null>(null);
  const captureNativeSelectTextRef = useRef<(() => string) | null>(null);
  const [nativeSelectText, setNativeSelectText] = useState<string | null>(null);
  const selectionSheetGeneration = useRef(0);
  useLayoutEffect(() => { setNativeSelectText(null); setTouchHandles(null); }, [paneId, chatView]);
  const [chatRefresh, setChatRefresh] = useState(0);
  const [chatInvalidation, setChatInvalidation] = useState(0);
  const [approvalReflow, setApprovalReflow] = useState({ pane: "", revision: 0, pending: false, promptId: "" });
  const { autoPeek, stillOpen, stillOpenRef, setStillOpen, pendingOpenRef, undecidedOpenRef, chatHistoryRef, stillOpenNotedRef, onInputRowFrameRef, stillOpenNote, showStillOpen } = usePeekReturn({ activeRef, agent, agentRef, agentStatus, chatMounted, coarseRef, compositionCommitPendingRef, composingRef, draftHeldForRef, ended, findOpenRef, frameGateRef, inputRowNow, lineComposingRef, onEndPeekRef, onOpenTerminal, onPeekRef, paneId, paneRef, peek, peekRef, presented, receiptRowRef, stackRef, termRef, terminalId, t, heldRef, unsupportedRef });
  const { conversationPushes, setConversationPushes, onConversationWatch, chatOutputRef, onTerminalOutput, chatDeltaRef, onConversationDelta, chatSent, setChatSent, chatUnsent, setChatUnsent, chatMetadata, redrawGreeting, onChatRead, greetingRoom, setGreetingRoom, greetingRef, chatPrompt, promptRefresh, setPromptRefresh, chatSuggestion, chatRestored, pendingAnswer, setPendingAnswer, promptDock, setPromptDock, onPromptAnswered, clearPendingAnswer, onChatPrompt, onChatMetadata, onChatSuggestion, onChatRestored } = useChatCallbacks({ activeRef, agentStatus, codexTarget, chatHistoryRef, chatViewRef, findOpenRef, machineId, pendingOpenRef, setStillOpen, socketRef, stackRef, stillOpenRef, undecidedOpenRef });
  const finishApprovalReflow = useCallback((pane: string, revision: number) => {
    setApprovalReflow((current) => current.pane === pane && current.revision === revision && current.pending
      ? { ...current, pending: false } : current);
  }, []);
  const [chatLocalSend, setChatLocalSend] = useState({ key: 0, navigationGeneration: 0 });
  const chatNavigation = useRef(0);
  const queueStore = messageQueues;
  const queueOwner = paneId === null ? null : paneStorageId(machineId, paneId);
  const queued = useSyncExternalStore(queueStore.subscribe, () => queueStore.read(queueOwner ?? ""));
  const pending = useSyncExternalStore(pendingMessages.subscribe, () => pendingMessages.read(queueOwner ?? ""));
  const agyBackground = useAgyBackgroundTask(paneId, machineId, agent, agentStatus === "working", backgroundTasks, pending.some((message) => message.state === "queued"));
  useEffect(() => {
    if (!paneId || !queueOwner || !submitRetention) return;
    let release: (() => void) | undefined;
    const retainPending = (): void => {
      const scope = sessionRef.current?.scope ?? null;
      const waits = pendingMessages.read(queueOwner).some((message) => pendingMessages.isOwned(queueOwner, message.id, scope)
        && (message.state === "queued" || message.state === "sending"));
      if (waits) release ??= submitRetention.retain(paneId);
      else { release?.(); release = undefined; }
    };
    // Transfer retention before the submit promise releases its receipt claim. A React
    // render/effect after that release would let navigation unmount the pane in between.
    const off = pendingMessages.subscribe(retainPending);
    retainPending();
    return () => { off(); release?.(); };
  }, [paneId, queueOwner, submitRetention]);
  const sendingRef = useRef(false);
  const [queueSending, setQueueSending] = useState<string | null>(null);
  // a refused Send now's note outlives this mount: a pane left for another workspace unmounts, and
  // the note must still be there when the user comes back (it is never a retry, only the words)
  const [queueError, setQueueErrorState] = useState<{ owner: string; id: string; text: string } | null>(() => (queueOwner === null ? null : heldRowNotes.get(queueOwner) ?? null));
  // the note is kept at once, not in the state update: a Send now answered after this pane
  // unmounted (the user went to another workspace) runs no update here, and the note must stay
  const setQueueError = useCallback((note: { owner: string; id: string; text: string } | null): void => {
    if (note) heldRowNotes.set(note.owner, note);
    setQueueErrorState(note);
  }, []);

  paneRef.current = paneId;
  onConnectionChangeRef.current = onConnectionChange;
  onServerMessageRef.current = (message) => {
    onServerMessage?.(message);
    if (message.type !== "pane-geometry" || message.pane_id !== paneId || !chatView
      || chatPrompt?.pane !== paneId || chatPrompt.value.agent !== "claude" || chatPrompt.value.kind !== "approval") return;
    const grid = sharedGridRef.current;
    // An attach announces the grid before any resize: a mirror's fixed one, and the grid a chat lens or an observer keeps.
    if ((message.fixed && grid === null) || socketRef.current?.announced(message)) return;
    if (grid?.cols === message.cols && grid.rows === message.rows) return;
    const promptId = chatPrompt.value.id;
    setApprovalReflow((current) => ({ pane: message.pane_id, revision: current.revision + 1, pending: true, promptId }));
  };
  onRoleAckRef.current = onRoleAck;

  useEffect(() => {
    if (connected && socketRef.current !== null) connectedSockets.add(socketRef.current);
    if (connected && !connectedBefore) setConnectedBefore(true);
    if (active) onConnectionChangeRef.current?.(connectionShown, connectedBefore || connected);
  }, [connected, connectionShown, connectedBefore, active]);

  const observingMount = useRef(Symbol("pane-terminal")).current;
  useEffect(() => {
    if (paneId === null) return;
    const key = paneStorageId(machineId, paneId);
    paneObserving.set(key, observingMount, mountRole({ observing: viewOnly, inputReady }));
    return () => paneObserving.set(key, observingMount, null);
  }, [machineId, paneId, viewOnly, inputReady, observingMount]);

  useEffect(() => {
    if (active) onRoleAckRef.current?.(observing ? "observe" : "interact");
    else {
      termRef.current?.blur();
      if (stackRef.current?.contains(document.activeElement) && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
  }, [active, observing]);

  const noteClipboard = useCallback((note: string) => {
    if (clipboardTimerRef.current !== null) window.clearTimeout(clipboardTimerRef.current);
    setClipboardNote(note);
    clipboardTimerRef.current = window.setTimeout(() => {
      clipboardTimerRef.current = null;
      setClipboardNote(null);
    }, 2500);
  }, []);

  const offerClipboardCopy = useCallback((pane: string, text: string) => {
    if (pendingCopyTimerRef.current !== null) window.clearTimeout(pendingCopyTimerRef.current);
    const id = ++pendingCopySeqRef.current;
    setPendingCopy({ id, pane, text });
    pendingCopyTimerRef.current = window.setTimeout(() => {
      pendingCopyTimerRef.current = null;
      setPendingCopy((current) => (current?.id === id ? null : current));
    }, 15_000);
  }, []);

  const confirmPendingCopy = useCallback(() => {
    const offer = pendingCopy;
    if (offer === null) return;
    // Keep the button mounted while copyText runs so its focus-stability guard does not skip
    // the execCommand("copy") fallback when the Clipboard API is unavailable or denied.
    void copyText(offer.text).then((copied) => {
      if (copied) {
        if (pendingCopyTimerRef.current !== null) window.clearTimeout(pendingCopyTimerRef.current);
        pendingCopyTimerRef.current = null;
        setPendingCopy((current) => (current === offer ? null : current));
      }
      if (paneRef.current === offer.pane) noteClipboard(copied ? "copied to clipboard" : "clipboard write blocked by the browser");
    });
  }, [pendingCopy, noteClipboard]);

  const activePendingCopy = pendingCopy !== null && pendingCopy.pane === paneId
    ? { id: pendingCopy.id, copy: confirmPendingCopy, dismiss: clearPendingCopy }
    : null;

  const readTarget = coarse && active && presented && shown && !follow && !chatMounted && !viewOnly && paneId !== null && !ended
    ? JSON.stringify([machineId, outputTarget]) : null;
  const [readingPane, setReadingPane] = useState<string | null>(null);
  if (readingPane !== null && readingPane !== readTarget) setReadingPane(null);
  const reading = readingPane !== null && readingPane === readTarget;
  const [snapshotFor, setSnapshotFor] = useState<string | null>(null);
  const canReadSnapshot = reading && !terminalHistory && !secretActive && connected && outputReady && !unsupported && !held && !released;
  if (snapshotFor !== null && (!canReadSnapshot || snapshotFor !== readTarget)) setSnapshotFor(null);
  const canPaste = !reading && active && presented && shown && keyboardControlUsable && !follow && !unsupported
    && !released && !secretActive && !linePasting && !lineComposing && nativeSelectText === null;
  const canReviewPaste = canPaste && coarse && !chatView;
  useLayoutEffect(() => { setPasteReview(null); }, [machineId, outputTarget, canReviewPaste, directTyping]);
  const reviewPaste = useCallback((review: TerminalPasteReview) => {
    setPasteReview((previous) => previous ?? review);
  }, []);
  useTerminalMount({ reviewPaste, setTerminalHistory, scrollbackBytesRef, predictiveEchoRef, typeAheadRef, activeRef, agentRef, barKeyRef, baseFontRef, pinchingRef, cachedRef, watchedRef, cachedReleaseRef, cancelLeaveRef, cancelTouchRef, chatMountedRef, chatOutputRef, chatDeltaRef, chatViewRef, clearModifiers, clipboardTimerRef, coarseRef, commitPendingText, composingRef, compositionCommitPendingRef, consumeModifiers, deferAttachRef, draftHeldForRef, draftPaneRef, endedRef, findOpenRef, fitRef, fittedRef, fixedGridRef, followCursorRef, followRef, keepWidthRef, frameGateRef, heldRef, hostRef, hyperlinksRef, keyboardHoldsRef, keyboardToggleFocusRef, leaveRef, lineScroll, emptyHistoryRef, machineId, machineSessions, mirroredRef, mirrorWrapRef, modifiersRef, modifyOtherKeysRef, noteClipboard, offerClipboardCopy, observeRef, onChatSuggestion, onInputRowFrameRef, onRoleAckRef, onServerMessageRef, openFileRef, openWebRef, reuseExternalLinkTabRef, osc52AllowedRef, codexDragRef, outputTargetRef, colors, paneRef, pendingEpochRef, pendingScopeRef, pendingSubmissionsRef, pinchBadgeRef, pinchStatusRef, presentationRef, presentedRef, reassertIfStaleRef, reattachRef, redrawGreeting, releaseAwayRef, idleReleaseRef, setIdleView, setResumeHeld, releaseRef, releasedRef, retireOutputRef, secretRef, secretNowRef, sessionRef, setChatInvalidation, setChatRefresh, setChatSent, setComposing, setConnected, setConnectedBefore, setConversationPushes, setDraft, setEnded, setHeld, setInputError, setInputReady, setObserving, setOutputError, setOutputReady, setParsedTarget, setReleased, setSecret, setSelectionQuote, setTouchHandles, touchHandleDragRef, captureNativeSelectTextRef, setTerminal, setUnsupported, setViewHeld, setWatching, sharedGridRef, shortcutSettings, shownRef, sizesPty, socketRef, stackRef, stalledRef, stopKeyRef, submitRetention, syncNativeScrollRef, t, tRef, termRef, terminalFontFamily, terminalFontSize, terminalLineHeight: lineHeightScale, updateSettings, uploadFileRef, attachFilesRef, gridPasteRef, watchingRef, wheelStateRef });

  useTerminalRefits({ activeRef, autoSelected, baseFontRef, pinchingRef, fontSettledRef, chatView, chatViewRef, coarseRef, findOpenRef, fitRef, fittedRef, fixedGridRef, follow, keepWidth, keepWidthRef, reattachRef, retireOutputRef, followCursorRef, keyboardHoldsRef, observeRef, colors, paneRef, peekRef, releasedRef, sharedGridRef, shown, sizesPty, socketRef, termRef, terminalFontFamily, terminalFontSize, terminalLineHeight: lineHeightScale });

  usePaneAttach({ typeAheadRef, activeRef, autoSelected, cached, watched, coarseRef, deferAttachRef, fontSettledRef, draftPaneRef, findOpenRef, fitRef, fittedRef, fixedGridRef, frameGateRef, hyperlinksRef, hostRef, machineId, mirrored, modifyOtherKeysRef, observeRef, paneId, pending, presented, presentationRef, releaseRef, releasedRef, retireOutputRef, secretRef, setDraft, setComposing, setEnded, setHeld, setInputError, setInputReady, setOutputError, setOutputReady, setReleased, setSecret, setUnsupported, setWatching, sharedGridRef, socketRef, stalledRef, terminalId, termRef, chatViewRef, cancelLeaveRef, cachedRef, watchingRef, keyboardHoldsRef, followRef, keepWidthRef, followCursorRef, leaveRef, shownRef, scrollbackBytesRef });

  useEffect(() => {
    if (active && !autoSelected && !chatViewRef.current && !coarseRef.current && !modalOpen() && !findOpenRef.current && !typeAheadFocused()) termRef.current?.focus();
  }, [active, autoSelected]);

  const autoSelectedRef = useRef(autoSelected);
  useEffect(() => {
    const wasAuto = autoSelectedRef.current;
    autoSelectedRef.current = autoSelected;
    if (activeRef.current && wasAuto && !autoSelected && !chatViewRef.current && !coarseRef.current && !modalOpen() && !findOpenRef.current && !typeAheadFocused()) termRef.current?.focus();
  }, [autoSelected]);

  // ask the server for the role change; the role-ack handler applies the local
  // consequences (stdin gate, grid adoption or reclamation) once it is confirmed.
  // The initial default is skipped: the server already treats fresh connections as interact.
  const lastSentRole = useRef<ClientRole>("interact");
  useEffect(() => {
    if (role === lastSentRole.current) return;
    lastSentRole.current = role;
    socketRef.current?.setMode(role);
  }, [role]);

  const { pressKey, toggleModifier, abortTurn, dropSecondEscape } = useTypedKeys({ agent, agentStatus, barKeyRef, coarseRef, commitPendingText: commitComposing, compositionCommitPendingRef, composingRef, inputLineRef, modifiersRef, lockedRef, setLatch, consumeModifiers, paneId, reassertIfStaleRef, setInputError, socketRef, stopKeyRef, tRef, termRef });
  const { sendDraft, discardDraft, submitComposerMessage, sendComposerText, sendTerminalLine, insertTerminalText, reassertGrid, pressEnter, toggleDirect } = useTerminalSends({ activeRef, agent, cancelTouchRef, chatView, coarse, composingRef, directTyping, draft, draftHeldForRef, followCursorRef, heldRef, hostRef, inputLine, keyboardHeld, keyboardOwnerRef, keyboardToggleFocusRef, lineFocus: lineRef, lineComposingRef, machineId, modifiersRef, consumeModifiers, onChatSuggestion, onImmediateSubmit: dropSecondEscape, paneId, paneRef, pendingEpochRef, pendingSubmissionsRef, reassertIfStaleRef, redrawGreeting, releaseRef, secretRef, sessionRef, setChatRefresh, setChatSent, setChatUnsent, setDraft, socketRef, stillOpenNote, stillOpenRef, submitRetention, tRef, termRef, updateSettings });

  const { pasteTarget, attachTarget, sendReply, floatingBar, sendLine, insertLine, pasteFromBar, sentLines, putInLine, typeText } = useKeyBarInput({ machineId, settings, updateSettings, coarse, directTyping, secretActive, t, socketRef, paneRef, stackRef, lineRef, activeRef, presentedRef, secretRef, observeRef, heldRef, endedRef, releasedRef, inputLineRef, selectionSheetGeneration, attachFilesRef, gridPasteRef, noteClipboard, setInputError, commitComposing, sendTerminalLine, insertTerminalText, toggleDirect });
  const startReading = () => {
    if (composingRef.current || lineComposingRef.current || compositionCommitPendingRef.current || linePasting || secretUp() || terminal?.unsentComposition()) return;
    selectionSheetGeneration.current++;
    clearModifiers();
    dropSecondEscape();
    cancelTouchRef.current();
    setKeyboardRequested(false);
    setReadingPane(readTarget);
  };
  useLayoutEffect(() => {
    const field = terminal?.textarea;
    if (!reading || !field) return;
    keyboardToggleFocusRef.current = true;
    try { field.disabled = true; } finally { keyboardToggleFocusRef.current = false; }
    return () => { field.disabled = false; };
  }, [reading, terminal]);
  const doubleTapPaste = coarse && settings.terminalDoubleTapPaste && !chatView && !reading;
  useDoubleTapPaste({ hostRef, doubleTapPaste, pasteFromBar, machineId });
  const keyboardShown = useSyncExternalStore(keyboardControl.subscribe, keyboardUp, () => false);

  // While the agent runs, append to its held messages. Each requires an explicit send.
  // a question in Codex's queue leaves the composer alone: Codex keeps working, and a
  // message ("stop, don't touch prod") must reach it, not become the answer; its card answers it
  // a fallback card is answered with its own buttons: what the user types still goes to the agent
  const answering = chatView && chatPrompt !== null && chatPrompt.pane === paneId && !chatPrompt.value.queued && !chatPrompt.value.fallback ? chatPrompt.value : null;
  const refreshingApproval = approvalReflow.pane === paneId && approvalReflow.pending;
  const answerPending = answering !== null && (chatPrompt?.answered === true || refreshingApproval);
  // ...and while it is open in the terminal it holds the input: nothing is sent into it
  const heldByOpenQueue = chatView && chatPrompt !== null && chatPrompt.pane === paneId && chatPrompt.value.queued === "open";
  const readyForQueue = isAgentAtRest(agentStatus);
  const shortPhone = useMediaQuery(SHORT_PHONE_QUERY);
  const heldFold = heldRowsFold({ promptOpen: chatView && chatPrompt !== null && chatPrompt.pane === paneId, shortPhone, ready: readyForQueue });
  const heldListRef = useRef<HTMLOListElement | null>(null);
  const heldToggleRef = useRef<HTMLButtonElement | null>(null);
  const [heldOpened, setHeldOpened] = useState(false);
  const heldAny = queued.length > 0;
  const [heldSeen, setHeldSeen] = useState({ owner: queueOwner, fold: heldFold, any: heldAny });
  if (heldSeen.owner !== queueOwner || heldSeen.fold !== heldFold || heldSeen.any !== heldAny) {
    setHeldSeen({ owner: queueOwner, fold: heldFold, any: heldAny });
    setHeldOpened(heldOpenAtFold({
      fold: heldFold && heldAny,
      sameOwner: heldSeen.owner === queueOwner,
      focusInRows: heldListRef.current?.contains(document.activeElement) === true,
    }));
  }
  const heldRowFailed = heldRowError(queueError, queueOwner, queued.map((message) => message.id));
  const heldHidden = heldRowsHidden(heldFold, heldOpened, heldRowFailed);
  const heldToggle = heldToggleShown(heldFold, heldRowFailed);
  // React detaches the button's ref just before it removes the node, while focus is still on it:
  // that is read in the commit, never in a render React may discard.
  const heldRefocusRef = useRef<string | null>(null);
  const setHeldToggle = useCallback((node: HTMLButtonElement | null) => {
    if (node === null && heldToggleRef.current !== null && document.activeElement === heldToggleRef.current) heldRefocusRef.current = heldToggleRef.current.getAttribute("aria-controls");
    heldToggleRef.current = node;
  }, []);
  useLayoutEffect(() => {
    const left = heldRefocusRef.current;
    if (left === null) return;
    heldRefocusRef.current = null;
    if (heldRefocusDue(left, heldListRef.current?.id ?? null)) heldListRef.current?.focus({ preventScroll: true });
  });
  const folder = greetingFolder(cwd);
  const [claims, setClaims] = useState(0);
  const onSendClaim = useCallback((delta: 1 | -1) => setClaims((current) => current + delta), []);
  const readOnly = useChatReadOnly(machineId, paneId, agent, connected);
  const composerPlace = chatComposerMounted({ presented, paneId, chatMounted, secretActive: secretActive && !readOnly, observing, ended });
  const composerMounted = composerPlace && !readOnly;
  const chatAgent = agent ?? null;
  const recapShown = presented && shown && chatView && chatPrompt?.pane !== paneId && agentStatus !== "working";
  const recapTerminal = connected && outputReady && parsedTarget === outputTarget && !outputError && !unsupported
    && !secretActive && !held && !released && !ended ? terminal : null;
  const chatSession = codexTarget ?? agentSession;
  const recap = useAgentRecap(recapTerminal, outputTarget, chatAgent, chatSession, recapShown);
  const greetingDue = presented && chatView && paneId !== null && agent !== null && !readOnly && !secretActive && !observing && !ended && claims === 0
    && showsGreeting({ memory: greetingMemory(paneStorageId(machineId, paneId)), agentStatus, queued: queued.length + pending.length, folder });
  const greeted = greetingDue && greetingRoom;
  const sending = claims > 0 || pending.length > 0 || (paneId !== null && greetingMemory(paneStorageId(machineId, paneId)).pending > 0);
  useLayoutEffect(() => {
    const stack = stackRef.current;
    const greeting = greetingRef.current;
    const composer = greeting?.parentElement;
    if (!greetingDue || !stack || !greeting || !composer) return;
    const place = (): void => {
      const lift = composerLift(stack.clientHeight, composer.offsetHeight, greeting.offsetHeight);
      const card = composer.querySelector(".composer-surface");
      const cardOffset = card === null ? 0 : card.getBoundingClientRect().top - composer.getBoundingClientRect().top;
      stack.style.setProperty("--composer-lift", `${lift}px`);
      stack.style.setProperty("--composer-room", `${roomOverComposer(stack.clientHeight, composer.offsetHeight, lift, cardOffset)}px`);
      setGreetingRoom(greetingFits(stack.clientHeight, composer.offsetHeight, greeting.offsetHeight));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(stack); observer.observe(composer); observer.observe(greeting);
    return () => { observer.disconnect(); stack.style.removeProperty("--composer-lift"); stack.style.removeProperty("--composer-room"); setGreetingRoom(true); };
  }, [greetingDue, paneId]);

  const openHere = (pane: string): void => {
    const socket = socketRef.current;
    if (socket) socket.takeOver(pane, !keepWidthRef.current && socket.offersWindowsFit(pane) ? fitRef.current?.proposeDimensions() : undefined);
  };
  // a refused answer whose text may have been typed (PromptCard, or a typed answer from the composer): stored at page
  // lifetime by PC and pane so late refusals, warnings and dismissals survive machine switches and tab-cache eviction
  const answerLeftOwner = paneId === null ? null : paneStorageId(machineId, paneId);
  const answerLeftAt = useSyncExternalStore(
    subscribeAnswerLeft,
    () => answerLeftFor(answerLeftOwner),
    () => answerLeftFor(answerLeftOwner),
  );
  const answerLeft = answerLeftOwner !== null && answerLeftAt !== null ? { owner: answerLeftOwner, at: answerLeftAt } : null;
  const noticesDocked = presented && paneId !== null && chatView && !secretActive && !observing && !ended;
  const canTakeOver = socketRef.current?.canTakeOver() === true;
  const noticeItems = paneNoticeItems({ paneId, machineId, observing, canTakeOver, onOpenHere: openHere, held, outputError, ended, connected, draft: readOnly ? EMPTY_DRAFT : draft, secretActive, sendDraft, discardDraft, clipboardNote, pendingCopy: activePendingCopy, stillOpen, showStillOpen, answerLeft, t });
  const settledNotices = settleDismissed(dismissedNotices, noticeItems);
  if (settledNotices !== dismissedNotices) setDismissedNotices(settledNotices);
  const shownNotices = noticesDocked ? arrangeNotices(noticeItems, settledNotices) : [];
  const composerNotices = shownNotices.length > 0
    ? <ComposerNotices notices={shownNotices} onDismiss={(notice) => {
      if (notice.id.endsWith(":still-open")) { setStillOpen(null); return; }
      if (notice.id.endsWith(":answer-left")) { clearAnswerLeft(notice.id.slice(0, -":answer-left".length)); return; }
      if (notice.id.endsWith(":pending-copy")) { clearPendingCopy(); return; }
      setDismissedNotices((dismissed) => dismissNotice(dismissed, notice));
    }} />
    : null;

  const autoTabNamesRef = useRef(settings.autoTabNames);
  autoTabNamesRef.current = settings.autoTabNames;
  const noteSent = useCallback((pane: string, text: string) => {
    const counted = AGENT_SEND_COUNTERS[agentRef.current ?? ""];
    if (counted) tally(() => usageCounters.paneUse(counted, machineIdRef.current));
    if (autoTabNamesRef.current) learnFromSend(machineIdRef.current, pane, agentRef.current, text);
  }, []);
  const { composerSend, actOnPending, waitingAnswer } = useComposerSends({ onAnswerMayRemain: noteAnswerLeft, agent, agentStatus, codexTarget, claudeTarget, openCodeTarget, answerPanePrompt, answering, answerPending, draftHeldForRef, dropSecondEscape, ended, heldByOpenQueue, heldRef, inputAtRest, observeRef, paneId, paneRef, pendingAnswer, pendingScopeRef, queueOwner, queueStore, machineId, secretRef, setPendingAnswer, setPromptRefresh, settings, noteSent, socketRef, stillOpenNote, stillOpenNotedRef, stillOpenRef, submitComposerMessage, submitRetention, t, chatNavigation, setChatLocalSend, sessionRef });

  // Capture the owner's pane for the entire upload batch, even across a pane switch.
  const uploadImage = useCallback(async (file: Blob) => {
    const path = await uploadPaneImage(paneId ?? "", file);
    // the turn that mentions it draws this copy, not a fetch of the file (lib/uploadedImages.ts)
    rememberUploadedImage(machineId, paneId ?? "", path, file);
    return path;
  }, [paneId, machineId, uploadPaneImage]);

  const { sendApplicationPage, sendApplicationWheel } = usePanePaging({ active, paneId, controls, pageScroll, shortcutSettings, paneRef, socketRef, termRef, stackRef, agentRef, mirroredRef, activeRef, presentedRef, chatViewRef, observeRef, heldRef, endedRef, releasedRef, secretRef, composingRef, compositionCommitPendingRef, cancelTouchRef });

  const secretInput = presented && paneId !== null && !reading && secretField && !(chatView && readOnly) && !observing && !ended && connected && outputReady ? <SecretInput
    key={`${paneId}:${secret.prompt}`} prompt={secret.prompt} active={active} unchecked={secret.unchecked}
    onSend={(value) => {
      const sent = socketRef.current?.sendSecret(paneId, secret.prompt, value, () => secretRef.current === secret.prompt) ?? null;
      if (sent !== null) { tally(() => usageCounters.paneUse("terminal_password_field", machineId)); termRef.current?.scrollToBottom(); followCursorRef.current(); }
      return sent;
    }}
    onCancel={() => { if (socketRef.current?.connected) { cancelTouchRef.current(); if (socketRef.current.sendInput(paneId, "\u0003")) { termRef.current?.scrollToBottom(); followCursorRef.current(); } } }}
  /> : null;
  const lineSlot = presented && paneId !== null && !viewOnly && !ended && !reading && inputLine;
  const [inputSlot, setInputSlot] = useState<HTMLDivElement | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const foldKeys = coarse && settings.terminalFoldKeyBar && lineSlot && !secretField;
  const lineLast = foldKeys && !keysOpen;
  const [lineAtScreenBottom, setLineAtScreenBottom] = useState(false);
  useInputSlotLayout({ stackRef, inputSlot, foldKeys, keysOpen, setKeysOpen, clearModifiers, lineLast, setLineAtScreenBottom });

  const quotes = !readOnly || selectionQuote?.action === "copy";
  const selectionRow = paneId !== null && !chatView && selectionQuote?.pane === paneId && (quotes || touchHandles !== null) &&
    <TerminalSelectionRow quotes={quotes} paneId={paneId} machineId={machineId} title={title} selectionQuote={selectionQuote} touchHandles={touchHandles} paneRef={paneRef} chatViewRef={chatViewRef}
      termRef={termRef} cancelTouchRef={cancelTouchRef} captureNativeSelectTextRef={captureNativeSelectTextRef} selectionSheetGeneration={selectionSheetGeneration} noteClipboard={noteClipboard} setNativeSelectText={setNativeSelectText}
      paste={canPaste ? { target: inputLine ? t("Input line") : t("Terminal"), run: pasteFromBar } : undefined} />;

  const findBarShown = presented && findOpen && !chatView && paneId !== null;
  const terminalKeyBarShown = presented && paneId !== null && !reading && !secretField && !observing && !chatView && (!foldKeys || keysOpen);
  const chatKeyBarShown = presented && paneId !== null && !readOnly && !secretField && !observing && chatView && coarse && settings.chatKeyRow && keyboardShown;
  const hasKeyBar = terminalKeyBarShown || chatKeyBarShown;
  useShownCount("recap", shown && chatView && recap !== null, machineId);
  useShownCount("letta_pane", shown && AGENT_SEND_COUNTERS[agent ?? ""] === "letta_send", machineId);
  useShownCount("chat_key_row", shown && chatKeyBarShown, machineId);
  useShownCount("terminal_password_field", shown && secretInput !== null, machineId);
  const countAttach = (): void => tally(() => usageCounters.paneUse("terminal_attach", machineId));
  const blockWhileReading = reading ? (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  } : undefined;

  usePaneHostClasses({ stackRef, paneId, findBarShown, reportFindBar, composerMounted: composerPlace, hasKeyBar });

  return (
    // A press on the peek's dimmed, inert composer lands on the stack itself: it keeps the keyboard
    // in the grid, so Escape still reaches the agent, instead of handing focus to the pane frame
    <div ref={stackRef} className={`terminal-stack${chatMounted ? " is-chat" : ""}${peek !== null ? " is-peek" : ""}${greeted ? " is-greeted" : ""}`} data-pane-owner={paneId === null ? undefined : paneStorageId(machineId, paneId)} data-direct-typing={coarse && directTyping && !chatView ? "" : undefined}
      onMouseDown={peek !== null && !coarse ? (event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        termRef.current?.focus();
      } : undefined}
      data-pane-content={!chatView && paneId !== null && active && presented && shown && connected && outputReady && parsedTarget === outputTarget && !held && !ended && !released && !unsupported && !outputError ? presentationKey : undefined}>
      {canReviewPaste && pasteReview && <ConfirmDialog
        title={t("Paste text with line breaks?")}
        body={t("Each line break can run a command in this terminal.")}
        confirmLabel={t("Paste")} onClose={() => setPasteReview(null)}
        onConfirm={async () => { setPasteReview(null); pasteReview.confirm(); }}>
        <pre className="mt-2 max-h-[30dvh] overflow-auto whitespace-pre-wrap break-all font-mono text-sm" dir="auto">{pasteReview.text.replace(/\r\n?|\n/g, "↵\n")}</pre>
      </ConfirmDialog>}
      {paneId === null && <PanePlaceholder restoreError={restoreError} />}
      <PaneTerminalBanners paneId={paneId} chatView={chatView} presented={presented} shown={shown} noticesDocked={noticesDocked} held={held} observing={observing} viewOnly={viewOnly} canTakeOver={canTakeOver} onOpenHere={openHere}
        unsupported={unsupported} outputError={outputError} reattachRef={reattachRef} inputError={inputError} setInputError={setInputError} connected={connected} connectedBefore={connectedBefore} connectionShown={connectionShown}
        inputReady={inputReady} ended={ended} released={released} watching={watching} idleView={idleView} resumeHeld={resumeHeld} draft={reading ? EMPTY_DRAFT : draft} sendDraft={sendDraft} discardDraft={discardDraft} secretActive={secretActive}
        peek={peek} autoPeek={autoPeek} onEndPeek={onEndPeek} onOpenTerminal={onOpenTerminal} clipboardNote={clipboardNote} pendingCopy={activePendingCopy}
        selectionRow={touchHandles === null && selectionRow}>
        {findBarShown && (
          <FindBar key={JSON.stringify([paneId, terminalId, terminalHistory])} paneId={paneId} localTerminal={terminalHistory ? terminal : undefined} viewportIntent={viewportIntent} onResult={setSearchState} activePane={active} focusRequest={findRequest} disabled={!connected || held || ended || released || !outputReady}
            onClose={() => { setFindOpen(false); if (activeRef.current && !coarse) termRef.current?.focus(); }} />
        )}
      </PaneTerminalBanners>
      <div className="terminal-surface">
        {/* xterm hides its rendered rows from assistive technology, so the region around the
            visible grid carries the pane's name: a screen reader announces which pane
            this is. No tabIndex: xterm's helper textarea takes the keyboard here on attach, so a
            stop on the wrapper would only be an empty one ahead of it. */}
        <div className={`pane-terminal${paneId === null ? " is-idle" : ""}`} ref={hostRef} data-reading={reading ? "" : undefined}
          onPasteCapture={blockWhileReading} onDropCapture={blockWhileReading} onMouseDownCapture={blockWhileReading}
          role={chatView ? undefined : "region"} aria-roledescription={chatView ? undefined : t("Terminal")} aria-label={chatView ? undefined : terminalName} />
        {touchHandles !== null && selectionRow}
        {paneId !== null && !chatView && touchHandles !== null && <TerminalSelectionHandles touchHandles={touchHandles} touchHandleDragRef={touchHandleDragRef} />}
        {paneId !== null && !chatView && (
          <TerminalSelectOverlay
            open={nativeSelectText !== null}
            text={nativeSelectText ?? ""}
            fontFamily={termRef.current?.options.fontFamily ?? "var(--font-mono)"}
            fontSize={terminalFontSize}
            onClose={() => setNativeSelectText(null)}
            onCopied={(copied) => noteClipboard(copied ? "copied to clipboard" : "clipboard write blocked by the browser")}
          />
        )}
        <span className="terminal-font-size" ref={pinchBadgeRef} hidden aria-hidden="true" />
        <span className="visually-hidden" ref={pinchStatusRef} aria-live="polite" />
        {paneId !== null && <TerminalViewportTools key={paneId} viewportIntent={viewportIntent} terminal={terminal} paneId={paneId}
          localHistory={terminalHistory} pageScroll={chatView ? undefined : pageScroll}
          lineScroll={chatView ? undefined : lineScroll} emptyHistoryRef={emptyHistoryRef}
          {...(!reading && { onApplicationPage: sendApplicationPage, onApplicationWheel: sendApplicationWheel })}
          enabled={presented && connected && outputReady && !chatView && !held && !ended && !released && !unsupported}
          interactive={!viewOnly && !secretActive && !viewportSearching} search={searchState} onError={setInputError} />}
        {paneId !== null && chatMounted && (
          <RenderBoundary resetKey={paneId} fallback={(retry, error) => (
            <div className="chat-view"><div className="chat-empty" role="alert">
              <p>{t("The chat can't be shown. The terminal still works.")}</p>
              {error instanceof ChatViewLoadError
                ? onOpenTerminal && <button type="button" className="btn" onClick={onOpenTerminal}>{t("Open Terminal")}</button>
                : <button type="button" className="btn" onClick={retry}>{t("Try again")}</button>}
            </div></div>
          )}>
          {/* A confirmed Codex selection owns the transcript and cards. Legacy session hints can
              change without a conversation switch, so those chats still follow history_id. */}
          <ChatView
            presentationKey={presentationKey}
            finishEpoch={finishEpoch}
            finishId={finishId}
            key={codexTarget ?? paneId}
            paneId={paneId}
            active={active}
            visible={presented && shown}
            pageScroll={pageScroll}
            refreshKey={chatRefresh}
            invalidationKey={chatInvalidation}
            onAnswerMayRemain={noteAnswerLeft}
            onConversationWatch={onConversationWatch}
            onConversationDelta={onConversationDelta}
            conversationPushes={conversationPushes && !released && chatView}
            onTerminalOutput={onTerminalOutput}
            sentKey={chatSent}
            unsentKey={chatUnsent}
            pendingRows={pending}
            localSend={chatLocalSend}
            navigation={chatNavigation}
            connected={connected}
            ended={ended}
            agent={chatAgent}
            recap={recap}
            agentStatus={agentStatus}
            backgroundWait={backgroundWait}
            backgroundWaitLine={!composerMounted}
            agentSession={chatSession}
            agentSessionLastSeen={agentSessionLastSeen}
            onMetadata={onChatMetadata}
            onRead={onChatRead}
            greeted={greeted || sending}
            onPrompt={onChatPrompt}
            onSuggestion={onChatSuggestion}
            onRestored={onChatRestored}
            promptRefreshKey={promptRefresh}
            approvalReflowRevision={approvalReflow.pane === paneId ? approvalReflow.revision : 0}
            approvalReflowPromptId={approvalReflow.pane === paneId ? approvalReflow.promptId : undefined}
            refreshingApproval={refreshingApproval}
            onApprovalReflowRead={finishApprovalReflow}
            pendingAnswer={pendingAnswer !== null && pendingAnswer.pane === paneId ? pendingAnswer : null}
            onPendingAnswerDone={clearPendingAnswer}
            promptDock={promptDock}
            onPromptAnswered={onPromptAnswered}
            title={title}
            onOpenTerminal={onOpenTerminal ? peekOutcome : undefined}
            covered={peek !== null}
            interactive={!viewOnly && role === "interact"}
            watching={deviceWatching}
            quotable={!secretActive}
            readOnly={readOnly}
            cwd={cwd}
            promptContext={[agentDisplayLabel(agent), workspaceLabel, cwd, machineName].filter((part): part is string => part !== null && part !== "").join(" · ")}
            searchRequest={searchRequest}
          />
          </RenderBoundary>
        )}
      </div>
      {/* the queue is the composer's, so it shows under the chat lens only: there alone is an open
          Codex question known (heldByOpenQueue), and Send now must not type into one */}
      {presented && paneId !== null && chatMounted && !viewOnly && !ended && queueOwner !== null && queued.length > 0 && <HeldQueue queueOwner={queueOwner} queued={queued} readOnly={readOnly} inert={peek !== null} readyForQueue={readyForQueue}
        heldFold={heldFold} heldHidden={heldHidden} heldToggle={heldToggle} setHeldToggle={setHeldToggle} setHeldOpened={setHeldOpened} heldListRef={heldListRef} connected={connected} held={held} secretActive={secretActive}
        heldByOpenQueue={heldByOpenQueue} queueSending={queueSending} setQueueSending={setQueueSending} sendingRef={sendingRef} queueError={queueError} setQueueError={setQueueError} sendComposerText={sendComposerText} />}
      {presented && paneId !== null && chatMounted && !viewOnly && queueOwner !== null && pending.length > 0 && <PendingMessages
        key={`pending-${queueOwner}`}
        readOnly={readOnly}
        active={active}
        inert={peek !== null}
        messages={pending.map((message) => !message.serverOwned || pendingMessages.isOwned(queueOwner, message.id, pendingScopeRef.current)
          ? message : { ...message, serverOwned: false, state: "uncertain" as const })}
        connected={connected}
        agent={agent}
        agentStatus={agentStatus}
        agyBackground={agyBackground}
        blocked={held || secretActive || ended || heldByOpenQueue || answering !== null}
        unsaved={pendingMessages.isUnsaved(queueOwner)}
        isBusy={(id) => pendingMessages.isBusy(queueOwner, id)}
        onSendNow={(id) => actOnPending(id, "steer")}
        onEdit={(id) => actOnPending(id, "edit")}
        onDiscard={(id, displayOnly) => actOnPending(id, displayOnly ? "dismiss" : "discard")}
      />}
      {presented && paneId !== null && chatMounted && <div className="prompt-dock" ref={setPromptDock} aria-live="polite" inert={peek !== null || undefined} />}
      {composerPlace && readOnly && <ReadOnlyComposer inert={peek !== null} notices={composerNotices} onOpenTerminal={onOpenTerminal} />}
      {composerMounted && paneId !== null && (
        <PaneTerminalContext value={active && shown && !viewOnly && !follow && !held && peek === null ? onOpenTerminal : undefined}>
        <Composer
          key={paneId}
          paneId={paneId}
          inert={peek !== null}
          autoFocus={active && !autoSelected && !coarse}
          active={active}
          agent={chatAgent}
          agentStatus={agentStatus}
          codexTarget={codexTarget}
          conversation={agentSession === null ? null : keyedConversation(agentSession)}
          backgroundTasks={backgroundTasks}
          plan={plan}
          backgroundWait={backgroundWait}
          turnFailed={turnFailed}
          metadata={chatMetadata?.pane === paneId ? chatMetadata.value : null}
          connected={connected && !held}
          connectedBefore={connectedBefore}
          answerHint={viewOnly ? t("View only") : answering === null ? null
            : pendingAnswer?.promptId === answering.id ? t("Confirm your answer in the card above, or type another…") : answerHint(answering)}
          card={answering === null ? null : { id: answering.id, refusal: answerRefusal(answering) }}
          suggestion={chatPrompt?.pane !== paneId && chatSuggestion?.pane === paneId ? chatSuggestion.value : null}
          restored={chatPrompt?.pane !== paneId && chatRestored?.pane === paneId ? chatRestored.value : null}
          notices={composerNotices}
          // a device that only watches: the composer locks what writes from this role alone, in its own
          // render. Its lists (background tasks, side conversations) only read, so their rows stay usable
          role={viewOnly ? "observe" : role}
          onOpenHistory={historyOffered ? onOpenHistory : undefined}
          greeting={greetingDue ? (
            <div className={`${COMPOSER_GREETING_BASE_CLS}${greeted ? "" : " is-out invisible"}`} ref={greetingRef} aria-hidden={greeted ? undefined : true}>
              <p className="composer-greeting-title m-0 text-text-strong text-display font-semibold tracking-[var(--tracking-display)] leading-[var(--lh-tight)]">{t("What should {agent} do in {folder}?", { agent: agentDisplayLabel(agent), folder })}</p>
              <p className="composer-greeting-where mt-[var(--space-2)] mb-0 text-text-dim text-sm">{machineName && <bdi>{machineName}</bdi>}{machineName && cwd ? " · " : ""}{cwd && <bdi>{cwd}</bdi>}</p>
            </div>
          ) : null}
          waitingAnswer={waitingAnswer}
          onSend={composerSend}
          onClaim={onSendClaim}
          onAbort={abortTurn}
          onUploadImage={uploadImage}
          secretUp={secretUp}
        />
        </PaneTerminalContext>
      )}
      {/* In the terminal lens the input line and the masked input float over the grid's last rows
          from a slot that keeps one row's height in flow: a line that grows while it is typed, a
          note under it or the masked input taking its place would otherwise take rows from the
          grid, and each change of its height resizes the shared pty. The masked input sits in this
          slot in the chat lens too (a box-less slot there, TerminalInput.css), so switching lenses
          keeps it mounted: a remount would drop what was typed and a send still on its way */}
      {((!chatView && lineSlot) || secretInput) && <div ref={setInputSlot} className={`terminal-input-slot${!chatView && lineSlot ? "" : " is-empty"}${lineLast && lineAtScreenBottom ? " is-at-screen-bottom" : ""}`}>
        {secretInput ?? (!chatView && lineSlot && !secretActive && <TerminalInput key={paneId} ref={lineRef} owner={paneStorageId(machineId, paneId)} onComposing={setLineComposing} secretUp={secretUp} connected={connected && !held} onSend={sendLine} onEnter={pressEnter} onInsert={insertLine} pasteTarget={pasteTarget} onPasting={setLinePasting} uploadFile={uploadImage} attach={settings.terminalAttachButton} onAttach={countAttach} onFocus={reassertGrid} keyboardHeld={keyboardHeld}
          {...(foldKeys ? { keyControls: <LineKeysButton open={keysOpen} onToggle={() => setKeysOpen((open) => !open)} /> } : {})} />)}
      </div>}
      {snapshotFor !== null && canReadSnapshot && paneId !== null &&
        <TerminalHistorySnapshot key={snapshotFor} paneId={paneId} onClose={() => setSnapshotFor(null)} />}
      {reading && <div className="flex shrink-0 justify-center gap-2 bg-panel border-t border-border p-[var(--space-1)] pb-[max(var(--space-1),env(safe-area-inset-bottom))]">
        {canReadSnapshot && <button type="button" className="btn min-h-[var(--touch-target)]" onClick={() => setSnapshotFor(readTarget)}>{t("Read a copy")}</button>}
        <button type="button" className="btn min-h-[var(--touch-target)]" onClick={() => setReadingPane(null)}>{t("Exit reading mode")}</button>
      </div>}
      {terminalKeyBarShown && <KeyBar {...(readTarget !== null && !secretActive && { onRead: startReading })} disabled={nativeSelectText !== null || !connected || !inputReady || held || ended || viewOnly} onKey={pressKey}
        holdScope={`${paneStorageId(machineId, paneId)}:${view}`}
        onKeyHoldEnd={consumeModifiers}
        modifiers={modifiers} lockedModifiers={lockedModifiers} onToggleModifier={toggleModifier} items={settings.keyBarItems}
        {...(coarse ? { directTyping, onToggleDirect: () => { commitComposing(); toggleDirect(); }, directDisabled: lineComposing || viewOnly, onPaste: pasteFromBar, pasteDisabled: linePasting || viewOnly,
          onToggleKeyboard: toggleKeyboard, keyboardOwner, keyboardDisabled: !connected || !inputReady || held || ended || viewOnly, keyboardRefused: composing || lineComposing || linePasting } : {})}
        {...(coarse && directTyping ? { onSend: () => pressKey({ type: "key", key: "Enter" }, false) } : {})}
        {...(coarse && directTyping && settings.terminalAttachButton ? { onAttach: () => { const target = attachTarget(); if (target !== null) countAttach(); return target; } } : {})}
        replies={quickReplyButtons(settings)} onReply={sendReply} history={sentLines} onRecall={(line) => { tally(() => usageCounters.paneUse("sent_message_pick", machineId)); putInLine(line); }} onClearHistory={() => clearSentHistory(machineId)} onText={typeText} onUse={(own) => { if (own) tally(() => usageCounters.paneUse("key_bar_own_key", machineId)); }}
        haptics={coarse && settings.keyBarHaptics} floating={floatingBar} active={active} onPanelTop={setPanelTop} />}
      {chatKeyBarShown && <KeyBar
        disabled={!connected || !inputReady || held || ended || viewOnly} onKey={pressKey} onUse={() => tally(() => usageCounters.paneUse("chat_key_row", machineId))} holdScope={`${paneStorageId(machineId, paneId)}:chat`}
        modifiers={NO_STICKY_MODIFIERS} onToggleModifier={toggleModifier} items={CHAT_KEY_ROW} haptics={settings.keyBarHaptics} active={active} />}
    </div>
  );
}
