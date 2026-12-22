import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import "./Composer.css";

import type { AgentStatus, ClientRole, ConversationMetadata, PlanSummary, SlashCommand } from "../../../../packages/protocol/protocol.ts";
import { AttachmentTiles, type ComposerNote } from "./ComposerAttachments.tsx";
import {
  COMPOSER_MEASURE_CLS,
  COMPOSER_SURFACE_BASE_CLS,
  COMPOSER_SURFACE_DRAGGING_CLS,
  COMPOSER_SURFACE_IDLE_CLS,
  COMPOSER_TEXT_CLS,
} from "./composerClasses.ts";
import { ComposerLeftControls, ComposerQuickRows, ComposerSendStop } from "./ComposerControls.tsx";
import { ComposerMenus } from "./ComposerMenu.tsx";
import { ComposerNoteLine } from "./ComposerNoteLine.tsx";
import { ComposerStatusRow, useComposerUsage } from "./ComposerStatus.tsx";
import { useComposerFit } from "./useComposerFit.ts";
import { fieldOffset, useComposerAttachments } from "./useComposerAttachments.ts";
import { isUploadWaitNote, type UploadWait, useAcceptSwipe, useCommitWait, useComposerPaste, usePasteAndSend, useUploadWait } from "./composerTaps.ts";
import { skillSyntax } from "../../../../packages/protocol/skill-syntax.ts";
import { labelledAgent } from "../../../../packages/protocol/supported-agents.ts";
import { useWindowPaused } from "../lib/headerConnection.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { composerDraftKey, composerDrafts, underSendLock } from "../lib/composerDraft.ts";
import { currentCodexThread } from "../lib/liveSessions.ts";
import { tally, usageCounters, useShownCount } from "../lib/usageCounters.ts";
import { onQuoted } from "../lib/chatQuote.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { commentsWait, holdsQuoteLine, messageWithComments, replyComments, replyCommentsKey, type ReplyComment } from "../lib/replyComments.ts";
import { ReplyCommentsChip, useReplyComments } from "./ReplyComments.tsx";
import { LOCAL_MACHINE, paneStorageId } from "../../../../packages/protocol/machines.ts";
import {
  agentDisplayLabel,
  atSkillCommands,
  atSkillReplacement,
  COMMAND_GROUPS,
  commandGroup,
  commandListed,
  commandsForTrigger,
  composerSendShown,
  composerStatusCompact,
  composerStatusHint,
  type DraftRefusal,
  draftSendNote,
  editBetween,
  fieldText,
  MAX_COMPOSER_CHARS,
  namesHiddenCommand,
  type PlacedMention,
  rankSlashCommands,
  sendsBarePick,
  slashCommandReplacement,
  submitNote,
} from "../lib/compose.ts";
import { composerFull, formatChars } from "../lib/composerLength.ts";
import { ImageLabels, type BoxEdit } from "../lib/imageLabels.ts";
import { paneStatus } from "../lib/status.ts";
import { offersPart } from "../lib/paneModel.ts";
import { usePaneModel } from "../lib/usePaneModel.ts";
import { activeTrigger, applyCompletion, type ActiveTrigger } from "../lib/mentions.ts";
import { resolveComposerMenuActiveItemId } from "../lib/composerMenuHighlight.ts";
import { enterSendsOn, quickReplyButtons } from "../lib/settings.ts";
import { useResolvedLanguage, useSettingsSelector } from "../lib/settingsSelectors.ts";
import { matchesUsageSource, planForPane, useUsageMachines, useUsagePc } from "../lib/usage.ts";
import { ImageLightbox } from "./ImageLightbox.tsx";
import { SideQuestions } from "./lazySurfaces.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";
import { sideQuestionOf, sideQuestions } from "../lib/sideQuestions.ts";
import { VoiceRecordingPill, useDictation } from "./VoiceInput.tsx";
import { usePaneCommands } from "../lib/usePaneCommands.ts";
import { isImeComposingKey } from "../lib/ime.ts";
import { useT } from "../lib/i18n.ts";
import { modalOpen } from "../lib/focus.ts";

export interface ComposerProps {
  connected: boolean;
  connectedBefore?: boolean;
  paneId: string;
  /** false: appearing must not take the keyboard (App switched to this pane on its own) */
  autoFocus?: boolean;
  active?: boolean;
  agent: string | null;
  agentStatus?: AgentStatus | undefined;
  codexTarget?: string | null;
  backgroundTasks?: number;
  plan?: PlanSummary | null;
  backgroundWait?: boolean;
  turnFailed?: boolean;
  metadata?: ConversationMetadata | null;
  answerHint?: string | null;
  /** the question card open now: its prompt's id, and the refusal a send gets for a reply that is none of its options, which goes with it */
  card?: { id: string; refusal: string } | null;
  waitingAnswer?: { confirm(): Promise<boolean | string>; cancel(): void } | null;
  /** what the agent suggests typing next (the grey text in Claude's, gjc's or omp's empty input): the placeholder, taken with Tab */
  suggestion?: string | null;
  restored?: string | null;
  greeting?: ReactNode;
  notices?: ReactNode;
  /** the connection's confirmed role; "observe" also for a device that may only watch (PaneTerminal): the composer takes no input */
  role?: ClientRole;
  inert?: boolean;
  onOpenHistory?: (() => void) | undefined;
  onSend: (text: string, clearDraft?: string, sendAnyway?: boolean, agentOnly?: boolean, now?: boolean, hold?: boolean, withheld?: "send" | "take_back") => boolean | string | DraftRefusal | Promise<boolean | string | DraftRefusal>;
  onClaim?: (delta: 1 | -1) => void;
  onAbort: () => void;
  onUploadImage: (file: File) => Promise<string>;
  /** a masked prompt is on screen now, read at once: what the keyboard commits, a paste or a dictation then is not
   * written to the draft, though React has not taken the composer away yet (apps/web/src/AGENTS.md) */
  secretUp?: () => boolean;
}

const SLASH_USAGE_KEY = "ovis:slash-usage";

/** The browser's undo or redo that made the box's input, if one did. */
function undone(event: Event): BoxEdit["history"] {
  const type = "inputType" in event ? event.inputType : undefined;
  return type === "historyUndo" ? "undo" : type === "historyRedo" ? "redo" : undefined;
}

/** The textarea counts each CRLF as one character; upload places index the unmodified draft. */
function draftOffset(text: string, offset: number): number {
  for (let cr = text.indexOf("\r\n"); cr !== -1 && cr < offset; cr = text.indexOf("\r\n", cr + 2)) offset++;
  return offset;
}


function readSlashUsage(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SLASH_USAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === "number"),
    );
  } catch {
    return {};
  }
}

export function Composer({
  connected,
  connectedBefore = false,
  paneId,
  autoFocus = true,
  active = true,
  agent,
  agentStatus,
  codexTarget = null,
  backgroundTasks = 0,
  plan = null,
  backgroundWait = false,
  turnFailed = false,
  metadata,
  answerHint = null,
  card = null,
  waitingAnswer = null,
  suggestion = null,
  restored = null,
  greeting = null,
  notices = null,
  role = "interact",
  inert = false,
  onOpenHistory,
  onSend,
  onClaim,
  onAbort,
  onUploadImage,
  secretUp,
}: ComposerProps) {
  const t = useT();
  const activeRef = useRef(active);
  activeRef.current = active;
  const machineId = useMachineId();
  const { fetchPaneFiles, askSideQuestion, closeSideQuestion } = useMachineApi();
  const resolvedLanguage = useResolvedLanguage();
  const settings = useSettingsSelector(
    (s) => s,
    (a, b) =>
      a.chatFontFamily === b.chatFontFamily &&
      a.chatFontSize === b.chatFontSize &&
      a.composerAttachLongPaste === b.composerAttachLongPaste &&
      a.composerPasteSend === b.composerPasteSend &&
      a.density === b.density &&
      a.enterSends === b.enterSends &&
      a.quickReplies === b.quickReplies &&
      a.shortcutOverrides === b.shortcutOverrides &&
      a.showQuickReplies === b.showQuickReplies &&
      a.showUsage === b.showUsage &&
      a.suggestionChip === b.suggestionChip &&
      a.uiFontFamily === b.uiFontFamily &&
      a.uiFontSize === b.uiFontSize &&
      a.usageCount === b.usageCount &&
      a.usageGlance === b.usageGlance &&
      a.usageHidden === b.usageHidden &&
      a.usageOrder === b.usageOrder &&
      a.usageSort === b.usageSort &&
      a.usageSource === b.usageSource &&
      a.voicePolishChat === b.voicePolishChat,
  );
  const mobile = useMediaQuery("(max-width: 640px), (pointer: coarse)");
  const viewOnly = role === "observe";
  const enterSends = enterSendsOn(settings, useMediaQuery("(pointer: coarse)"));
  const holdShortcutEnabled = settings.shortcutOverrides["hold-message"] !== null;
  // the agent the pane runs, for every decision of its kind; herdr's label is the one shown
  const kind = labelledAgent(agent);
  const usagePc = useUsagePc();
  const usageMachines = useUsageMachines();
  const usageEnabled = settings.showUsage && !mobile && matchesUsageSource(settings.usageSource, machineId, usagePc, usageMachines) && planForPane(kind, metadata?.provider) !== null;
  const usageMeter = useComposerUsage(usageEnabled, kind, metadata?.provider, settings, resolvedLanguage, machineId !== LOCAL_MACHINE, metadata?.usage_key);
  const { usage, usageCaption } = usageMeter;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const measurementRef = useRef<HTMLTextAreaElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const statusRef = useRef<HTMLDivElement | null>(null);
  const hintRef = useRef<HTMLSpanElement | null>(null);
  const [cardWidth, setCardWidth] = useState(0);
  const composingRef = useRef(false);
  // Chrome cancels an active composition without compositionend if the textarea is rewritten.
  // A receipt removes the sent prefix from the saved draft immediately, but leaves it in the
  // field until the IME commits. Only the suffix can enter the draft or the next send.
  const composingPrefix = useRef("");
  useEffect(() => {
    if (autoFocus && !modalOpen()) textareaRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  const fileRequest = useRef(0);
  const draftKey = composerDraftKey(paneStorageId(machineId, paneId));
  const subscribeDraft = useCallback(
    (listener: () => void) => composerDrafts.subscribe(draftKey, listener),
    [draftKey],
  );
  const { text: saved, sending, codexThread: origin } = useSyncExternalStore(subscribeDraft, () => composerDrafts.read(draftKey));
  const thread = currentCodexThread(paneId, machineId);
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  /** the draft's images as `[Image #n]` labels (lib/imageLabels.ts): the box shows the label, the saved draft and the send hold the path */
  const images = useRef({ key: draftKey, labels: new ImageLabels(machineId) });
  if (images.current.key !== draftKey) {
    images.current = { key: draftKey, labels: new ImageLabels(machineId) };
    composingPrefix.current = "";
  }
  const boxed = useCallback((draft: string) => images.current.labels.box(draft), []);
  /** `from`: the box's text this one was edited from, which with `how` says where its labels went */
  const drafted = useCallback((value: string, from?: string, how?: BoxEdit) => images.current.labels.draft(value, from, how), []);
  const text = useMemo(() => boxed(saved), [boxed, saved, draftKey]);
  // what Send checks against the cap: each image's label goes out as its longer path
  const outgoing = useMemo(() => drafted(text), [drafted, text, saved, draftKey]);
  // A delayed tap belongs to the connection and Codex selection it was pressed on.
  const drops = useRef(0);
  const wasConnected = useRef(connected);
  const lastTarget = useRef(codexTarget);
  if (lastTarget.current !== codexTarget) { drops.current++; lastTarget.current = codexTarget; }
  if (wasConnected.current !== connected) { if (!connected) drops.current++; wasConnected.current = connected; }
  // the box's own writes: its upload places (below) move with them, so they are no replacement
  const setText = useCallback((value: string | ((previous: string) => string), how?: BoxEdit) => composerDrafts.set(draftKey, (previous) => {
    // a field's text has the field's LF lines, and so has its edit: its labels are followed in them
    const from = boxed(typeof value === "string" ? fieldText(previous) : previous);
    return drafted(typeof value === "string" ? value : value(from), from, how);
  }, "box", thread ?? null), [boxed, draftKey, drafted, thread]);
  const commentsKey = replyCommentsKey(paneStorageId(machineId, paneId));
  const storedComments = useReplyComments(commentsKey);
  const comments = useMemo(() => storedComments.filter(item => item.codexThread === undefined || item.codexThread === thread), [storedComments, thread]);
  const commentsHeld = comments.length > 0 && commentsWait(text, answerHint !== null);
  const reservation = useSyncExternalStore(replyComments.subscribe, replyComments.reservation);
  const free = useMemo(() => replyComments.unreserved(comments), [comments, reservation]);
  const carried: readonly ReplyComment[] = commentsHeld ? [] : free;
  const carriedIds = carried.map(({ id }) => id).join(" ");
  const mounted = useRef(true);
  const openClaims = useRef(new Set<() => void>());
  const [caret, setCaret] = useState(text.length);
  const textRef = useRef(text);
  const caretRef = useRef(caret);
  const [announcement, setAnnouncement] = useState<{ id: number; text: string } | null>(null);
  const announce = useCallback((text: string) => setAnnouncement((previous) => ({ id: (previous?.id ?? 0) + 1, text })), []);
  const [note, setNote] = useState<ComposerNote | null>(null);
  const uploadWait = useRef<UploadWait | null>(null);
  const withheldDraft = useRef<{ key: string; replacements: number } | null>(null);

  /** the box's selection, or the caret where the box does not hold this text yet */
  const readSelection = useCallback((): { start: number; end: number; direction?: "forward" | "backward" | "none" } => {
    const element = textareaRef.current;
    const draft = textRef.current;
    const prefix = composingPrefix.current;
    if (!element || element.value !== prefix + fieldText(draft)) return { start: caretRef.current, end: caretRef.current };
    return {
      start: draftOffset(draft, Math.max(0, element.selectionStart - prefix.length)),
      end: draftOffset(draft, Math.max(0, element.selectionEnd - prefix.length)),
      direction: element.selectionDirection,
    };
  }, []);
  const {
    attachments, setAttachments, attachmentsRef, attachmentPreviews, pastedTexts,
    places, placesText, placed, erased, selection, compositionStart, replacements, seenReplacements,
    releasePreview, forgetErased, movePlaces, dropPlaces, syncPlaces, uploadQueue, waitingMentions,
    placeWaitingMentions, placeHere, uploadImages, retryUpload, removeAttachment,
  } = useComposerAttachments({
    machineId, draftKey, images, drafted, setText, textRef, caretRef, setCaret, textareaRef, composingRef, mounted, announce, setNote,
    readSelection, onUploadImage, uploadWait,
  });
  /** the box's text replaced whole by this composer: a restored send's fill of a blank box, and the clear of that fill untouched */
  /** `saved`: the draft to keep, when `next` shows its images as labels the box has no edit history for */
  const replaceText = useCallback((next: string, saved?: string) => {
    syncPlaces(textRef.current);
    dropPlaces(next, next === "");
    if (saved === undefined) setText(next);
    else composerDrafts.set(draftKey, saved, "box");
    textRef.current = next;
  }, [draftKey, dropPlaces, setText, syncPlaces]);
  /** the restored text the box was filled with: only that fill is ever cleared, never the user's own typing */
  const filledFrom = useRef<string | null>(null);
  const commands = usePaneCommands(paneId, agent);
  const paneModel = usePaneModel(paneId, agent, metadata, !viewOnly && agent !== null, agentStatus, codexTarget);
  const { state: modelState, opener: openModelSwitch } = paneModel;
  const [files, setFiles] = useState<string[]>([]);
  /** the file list could not be read: said in the menu, never drawn as "no matches" */
  const [filesFailed, setFilesFailed] = useState(false);
  const [slashUsage, setSlashUsage] = useState<Record<string, number>>(readSlashUsage);
  const [, redrawMenu] = useState(0);
  const highlightedItemId = useRef<string | null>(null);
  const highlightedSearchKey = useRef<string | null>(null);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [previewAttachmentId, setPreviewAttachmentId] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  // the card's own refusal (a reply that is none of its options) is about that card: it goes once the card is answered
  // or another takes its place, and one that comes back after that is not shown. Any other note stays
  const openCard = useRef(card);
  const cardNote = useRef<{ note: string; card: string } | null>(null);
  /** whether a send's answer is shown: `askedOf` is the card open when it was sent */
  const showsAnswer = (result: string, askedOf: typeof card): boolean => {
    const open = openCard.current;
    // its refusal as it was sent, or as the card says it now (the page's language changed while the send waited)
    if (askedOf === null || (result !== askedOf.refusal && !(open?.id === askedOf.id && result === open.refusal))) return true;
    if (open?.id !== askedOf.id) return false;
    cardNote.current = { note: result, card: askedOf.id };
    return true;
  };
  // as it is now: its refusal is in the language the page shows now
  useEffect(() => { openCard.current = card; });
  useEffect(() => {
    const kept = cardNote.current;
    if (kept === null || kept.card === card?.id) return;
    cardNote.current = null;
    setNote((current) => current === kept.note ? null : current);
  }, [card?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a card is its id
  const quickOpen = settings.showQuickReplies;
  const quickReplies = quickReplyButtons(settings);
  textRef.current = text;
  caretRef.current = caret;
  const syntax = skillSyntax(kind);
  /** the pane's `@` skills (OpenCode v2), listed with the files; a pane without them keeps the file menu alone */
  const atSkills = useMemo(() => atSkillCommands(commands), [commands]);
  const trigger = useMemo(() => activeTrigger(text, caret, { skills: syntax.skillTriggers.includes("$"), namespaced: syntax.namespaced, atSkills: atSkills.length > 0 }), [atSkills, syntax, caret, text]);
  const uploading = attachments.some((attachment) => attachment.state === "uploading");
  const roomless = attachments.find((attachment) => attachment.state === "no-room");
  const previewAttachments = useMemo(
    () => attachments.filter((attachment) => attachment.previewUrl !== ""),
    [attachments],
  );
  const previewGallery = useMemo<GalleryImage[]>(
    () => previewAttachments.map((attachment) => ({
      src: attachment.previewUrl,
      name: attachment.file.name,
      file: attachment.file.name,
    })),
    [previewAttachments],
  );
  const previewIndex = previewAttachmentId === null
    ? -1
    : previewAttachments.findIndex((attachment) => attachment.id === previewAttachmentId);
  useEffect(() => {
    if (previewAttachmentId !== null && previewIndex < 0) setPreviewAttachmentId(null);
  }, [previewAttachmentId, previewIndex]);
  const agentLabel = agentDisplayLabel(agent);
  const offered = connected && answerHint === null && suggestion !== null ? suggestion : null;
  const paused = useWindowPaused(machineId);
  const offlineSentence = t(paused ? "Open in too many windows" : connectedBefore ? "Reconnecting…" : "Connecting…");
  const placeholder = !connected
    ? offlineSentence
    : viewOnly
      ? t("View only")
      : answerHint ?? offered ?? t("Message {agent}…", { agent: agentLabel });

  // A cancelled send the agent put back in its input box fills an empty box again — without
  // focus, which would raise a phone's keyboard. When it is gone, only the untouched fill is
  // cleared: text the user typed or edited over it is their own and stays.
  useEffect(() => {
    if (restored !== null) {
      if (restored === filledFrom.current || textRef.current.trim() !== "" || sending) return;
      if (holdsQuoteLine(restored)) composerDrafts.markAgentOnly(draftKey);
      const fill = boxed(restored);
      replaceText(fill, restored);
      caretRef.current = fill.length;
      setCaret(fill.length);
      filledFrom.current = restored;
      return;
    }
    if (filledFrom.current === null) return;
    if (drafted(textRef.current) === filledFrom.current) {
      replaceText("");
      caretRef.current = 0;
      setCaret(0);
    }
    filledFrom.current = null;
  }, [restored]);

  useEffect(() => {
    const request = ++fileRequest.current;
    if (trigger?.kind !== "file") {
      setFiles([]);
      setFilesFailed(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void fetchPaneFiles(paneId, trigger.query, 20)
        .then((next) => {
          if (request === fileRequest.current) { setFiles(next); setFilesFailed(false); }
        })
        .catch(() => {
          if (request === fileRequest.current) { setFiles([]); setFilesFailed(true); }
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [paneId, trigger?.kind, trigger?.query]);

  const searchKey = trigger === null ? null : `${trigger.kind}:${trigger.prefix ?? ""}:${trigger.query}`;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const release of [...openClaims.current]) release();
      uploadQueue.current = [];
      waitingMentions.current = [];
      forgetErased();
      for (const url of attachmentPreviews.current.values()) URL.revokeObjectURL(url);
      attachmentPreviews.current.clear();
    };
  }, [forgetErased]);
  const { facesLoaded, fitStatus } = useComposerFit({ textareaRef, measurementRef, surfaceRef, statusRef, hintRef, text, placeholder, settings, resolvedLanguage, setCardWidth });

  const triggerCommands = useMemo(() => (trigger?.kind === "slash" ? commandsForTrigger(commands, kind, trigger) : []), [kind, commands, trigger]);
  const filteredCommands = useMemo(
    () => (trigger?.kind === "slash"
      ? rankSlashCommands(triggerCommands, trigger.query, slashUsage, trigger.start > 0 && text[trigger.start - 1] !== "\n")
      : []),
    [slashUsage, text, trigger, triggerCommands],
  );
  const groupedBySource = trigger?.kind === "slash" && trigger.query === "";
  const orderedCommands = useMemo(
    () => groupedBySource ? COMMAND_GROUPS.flatMap((group) => filteredCommands.filter((command) => commandGroup(command) === group)) : filteredCommands,
    [filteredCommands, groupedBySource],
  );
  const atChoices = useMemo(
    () => (trigger?.kind === "file" ? rankSlashCommands(atSkills, trigger.query, slashUsage, true) : []),
    [atSkills, slashUsage, trigger],
  );
  const choices: readonly (SlashCommand | string)[] = trigger?.kind === "slash" ? orderedCommands : [...atChoices, ...files];
  const menuOpen = !menuDismissed && trigger !== null && choices.length > 0;
  const filesFailedShown = !menuDismissed && trigger?.kind === "file" && filesFailed && files.length === 0 && !menuOpen;
  const slashUnmatched = !menuDismissed && trigger?.kind === "slash" && trigger.query !== "" && choices.length === 0 && triggerCommands.length > 0
    && !namesHiddenCommand(commands, trigger.query, trigger.prefix ?? "/");
  // clamped as the list is drawn, not by an effect after it: a Tab or Enter typed before that
  // effect's render found no row at the old index and did nothing
  const choiceIds = choices.map((choice) => typeof choice === "string" ? `file:${choice}` : `${choice.source}:${choice.name}`);
  const activeItemId = resolveComposerMenuActiveItemId({
    items: choiceIds.map((id) => ({ id })),
    highlightedItemId: searchKey === null ? null : highlightedItemId.current,
    currentSearchKey: searchKey,
    highlightedSearchKey: highlightedSearchKey.current,
  });
  const selectedIndex = activeItemId === null ? 0 : choiceIds.indexOf(activeItemId);
  if (activeItemId !== null && searchKey !== null) {
    highlightedItemId.current = activeItemId;
    highlightedSearchKey.current = searchKey;
  } else {
    highlightedItemId.current = null;
    highlightedSearchKey.current = searchKey;
  }

  const dictation = useDictation({
    mode: "chat",
    // a watch-only composer takes no dictation either: its shortcut would write into the draft
    active: active && !inert && !viewOnly,
    connected,
    phone: mobile,
    polish: settings.voicePolishChat,
    keywords: () => [...(agent ? [agentLabel] : []), ...commands.map((command) => command.name)],
    box: textareaRef,
    read: () => textRef.current,
    // a dictation that does not fit is refused whole: cutting would drop the draft after the caret
    maxLength: MAX_COMPOSER_CHARS,
    write: (value, at) => {
      if (secretUp?.()) return;
      syncPlaces(textRef.current);
      movePlaces(editBetween(placesText.current, value, { caret: at }), value);
      textRef.current = value;
      caretRef.current = at;
      setText(value);
      setCaret(at);
      requestAnimationFrame(() => {
        const element = textareaRef.current;
        if (element) element.selectionStart = element.selectionEnd = at;
      });
    },
    onNote: setNote,
  });

  const pasteCutNote = useRef<string | null>(null);

  const clearComposingPrefix = useCallback((element: HTMLTextAreaElement | null = textareaRef.current): void => {
    if (!composingPrefix.current) return;
    composingPrefix.current = "";
    if (element) element.maxLength = MAX_COMPOSER_CHARS;
  }, []);

  /** `history`: the browser's undo or redo that made the edit */
  const syncTextarea = (element: HTMLTextAreaElement, history?: BoxEdit["history"]): void => {
    if (viewOnly) return;
    let prefix = composingPrefix.current;
    if (prefix && !element.value.startsWith(prefix)) {
      // A native edit (e.g. select-all paste, cut, or undo) crossed or removed the retained prefix:
      // drop the synthetic prefix so DOM and saved draft stay synchronized.
      clearComposingPrefix(element);
      prefix = "";
    }
    const value = element.value.slice(prefix.length);
    const selectionStart = Math.max(0, element.selectionStart - prefix.length);
    const selectionEnd = Math.max(0, element.selectionEnd - prefix.length);
    const draftField = fieldText(boxed(composerDrafts.read(draftKey).text));
    // the composer still shows while the masked field is not drawn: what was typed or committed there goes nowhere
    if (secretUp?.()) {
      if (value !== draftField) {
        clearComposingPrefix(element);
        element.value = draftField;
      }
      return;
    }
    // a long text a phone keyboard put in at once goes in as a file, as a paste does (useComposerPaste): also one the
    // box clipped back to the very text its selection held, which leaves the value as it was
    if (takeKeyboardInsert(element)) return;
    // a textarea reports CRLF and CR as LF: a draft that holds them (a pasted clipboard) is not edited by that
    if (value === draftField) return;
    barePick.current = null;
    syncPlaces(textRef.current);
    // The first actual input adopts the field's line endings. Translate the tracked ranges
    // before following the user's edit: normalizing a newline did not replace any prose.
    const raw = placesText.current;
    if (raw.includes("\r")) {
      const range = (mention: PlacedMention, text: string) => ({
        ...mention, start: fieldOffset(text, mention.start), end: fieldOffset(text, mention.end),
      });
      for (const [id, at] of places.current) places.current.set(id, fieldOffset(raw, at));
      for (const [id, mention] of placed.current) placed.current.set(id, range(mention, raw));
      for (const [id, out] of erased.current) erased.current.set(id, {
        ...out, before: fieldText(out.before), mention: range(out.mention, out.before), remains: out.remains && range(out.remains, raw),
      });
      compositionStart.current = fieldOffset(raw, compositionStart.current);
      placesText.current = fieldText(raw);
    }
    const edit = editBetween(placesText.current, value, { caret: selectionStart, selected: selection.current });
    // the labels first: an undo or redo brings back the images of the text it went to
    setText(value, { edit, history });
    movePlaces(edit, value, history !== undefined);
    selection.current = { start: selectionStart, end: selectionEnd };
    textRef.current = value;
    setCaret(selectionStart);
    setMenuDismissed(false);
    // a withheld message stays in Claude Code's box whatever is typed here, and so does its way out
    setNote((current) => typeof current === "object" && current !== null && ("failure" in current || "withheld" in current) ? current : pasteCutNote.current);
  };

  // the box clamps at its cap without a word: the cap is said once, as it is reached, through the
  // polite region (the status line shows it; a line that appears with its words is not announced)
  const wasFull = useRef(false);
  useEffect(() => {
    const full = composerFull(outgoing.length, MAX_COMPOSER_CHARS);
    if (full && !wasFull.current) announce(t("{max}-character limit", { max: formatChars(MAX_COMPOSER_CHARS) }));
    wasFull.current = full;
  }, [announce, t, outgoing]);

  const setTextAndCaret = useCallback((nextText: string, nextCaret: number) => {
    const limitedText = nextText.slice(0, MAX_COMPOSER_CHARS);
    const clampedCaret = Math.min(nextCaret, MAX_COMPOSER_CHARS);
    syncPlaces(textRef.current);
    const edit = editBetween(placesText.current, limitedText, { caret: clampedCaret });
    movePlaces(edit, limitedText);
    textRef.current = limitedText;
    caretRef.current = clampedCaret;
    // committed now and the caret placed in the same task: a placement deferred to the next frame
    // would land on whatever was typed or selected meanwhile, behind a key typed right after a completion
    flushSync(() => {
      setText(limitedText, { edit });
      setCaret(clampedCaret);
      setMenuDismissed(false);
    });
    const element = textareaRef.current;
    if (!element) return;
    element.selectionStart = element.selectionEnd = composingPrefix.current.length + clampedCaret;
    if (activeRef.current) element.focus();
  }, []);
  const swipeable = offered !== null && text === "" && !viewOnly;

  const acceptSuggestion = useCallback(() => {
    if (viewOnly || offered === null || textRef.current !== "" || composingRef.current) return;
    if (offered.length > MAX_COMPOSER_CHARS) {
      setNote(t("{max}-character limit · {count} over", { max: formatChars(MAX_COMPOSER_CHARS), count: formatChars(offered.length - MAX_COMPOSER_CHARS) }));
      return;
    }
    setTextAndCaret(offered, offered.length);
  }, [offered, setTextAndCaret, viewOnly]);
  const acceptSuggestionRef = useRef(acceptSuggestion);
  acceptSuggestionRef.current = acceptSuggestion;
  const swipeAccept = useAcceptSwipe(swipeable, acceptSuggestionRef);

  useEffect(() => onQuoted(paneStorageId(machineId, paneId), () => {
    const element = textareaRef.current;
    element?.focus({ preventScroll: true });
    const quoted = boxed(composerDrafts.read(draftKey).text);
    setTextAndCaret(quoted, quoted.length);
    if (element) element.scrollTop = element.scrollHeight;
  }), [boxed, draftKey, machineId, paneId, setTextAndCaret]);
  const barePick = useRef<string | null>(null);

  useEffect(() => {
    if (waitingMentions.current.length === 0) return;
    const frame = requestAnimationFrame(placeWaitingMentions);
    return () => cancelAnimationFrame(frame);
  }, [placeWaitingMentions, replacements, text]);

  useEffect(() => syncPlaces(text), [replacements, syncPlaces, text]);

  const selectCompletion = useCallback(
    (choice: SlashCommand | string, currentTrigger: ActiveTrigger) => {
      // Replacing a composing word can make Chrome drop compositionend. Commit it first,
      // then setTextAndCaret restores focus in the same gesture.
      if (composingRef.current) textareaRef.current?.blur();
      clearComposingPrefix();
      const replacement = typeof choice === "string" ? `@${choice} `
        : currentTrigger.kind === "slash" ? slashCommandReplacement(choice, kind, currentTrigger) : atSkillReplacement(choice);
      const completed = applyCompletion(text, currentTrigger, replacement);
      barePick.current = typeof choice !== "string" && currentTrigger.kind === "slash" && sendsBarePick(choice, kind) ? completed.text : null;
      setTextAndCaret(completed.text, completed.caret);
      setMenuDismissed(true);
      if (typeof choice !== "string") {
        if (currentTrigger.kind === "slash") tally(() => usageCounters.paneUse("composer_slash", machineId));
        if (choice.source === "builtin" && choice.name === "resume") onOpenHistory?.();
        const name = choice.name;
        setSlashUsage((current) => {
          const next = { ...current, [name]: (current[name] ?? 0) + 1 };
          try {
            window.localStorage.setItem(SLASH_USAGE_KEY, JSON.stringify(next));
          } catch {
          }
          return next;
        });
      }
    },
    [clearComposingPrefix, kind, machineId, onOpenHistory, setTextAndCaret, text],
  );

  /** `clearDraft`: the terminal draft a DraftRefusal named, which the user asked to clear and send over;
   * `sendAnyway`: the user saw the box a DraftRefusal showed and sends over it; `now`: Ctrl+Enter; `hold`: Alt+Enter. */
  const send = useCallback((clearDraft?: string, sendAnyway = false, now = false, hold = false): boolean => {
    if (composingRef.current) return false;
    if (viewOnly || !connected || roomless || sending) return false;
    if (uploading) {
      // a lone /command takes no path until it is typed on, which ends the wait: nothing to wait for
      if (clearDraft !== undefined || sendAnyway || /^\/\S*$/u.test(text)) return false;
      uploadWait.current = {
        text, draftKey, replacements, pressedOn: drops.current, card: card?.id ?? null, comments: carriedIds, now, hold,
        attachments: attachments.map(({ id }) => id), uploads: attachments.filter(({ state }) => state === "uploading").map(({ id }) => id),
      };
      setNote((current) => isUploadWaitNote(current) ? current : { sendsAfterUpload: true, before: current });
      return true;
    }
    if (text.trim().length === 0 && carried.length === 0) return false;
    if (origin !== undefined && origin !== thread) {
      setNote(t("This draft belongs to another Codex conversation. Switch back or edit it to send it here."));
      return false;
    }
    if (/^\/resume$/iu.test(text.trim()) && onOpenHistory && commands.some((row) => commandListed(row) && (row.trigger ?? "/") === "/" && row.source === "builtin" && row.name === "resume")) { setMenuDismissed(true); onOpenHistory(); return true; }
    // `/model` or `/effort` alone, where the pane's model switch has that to choose: the switch opens in place of the
    // agent's own picker in its terminal. Anywhere else the command is sent as typed
    const part = carried.length > 0 || attachments.length > 0 ? undefined
      : commands.find((row) => commandListed(row) && (row.trigger ?? "/") === "/" && row.source === "builtin" && text.trim().toLowerCase() === `/${row.name}`)?.picker;
    if (part !== undefined && offersPart(modelState, part) && openModelSwitch.current !== null) {
      // a change still out keeps the switch closed: the command stays in the box, never sent beside that change
      if (!openModelSwitch.current(part)) return false;
      setMenuDismissed(true);
      replaceText("");
      setCaret(0);
      caretRef.current = 0;
      setNote(null);
      return true;
    }
    // `/btw <question>` asks beside the conversation and never enters it; OMP answers its own /btw in its terminal
    const side = agent !== null && kind !== "omp" ? sideQuestionOf(text) : null;
    if (side !== null) {
      if (carried.length > 0 || attachments.length > 0) { setNote(t("A side question can't carry files or comments.")); return false; }
      if (!side) { setNote(t("Write your question after /btw.")); return false; }
      sideQuestions.ask(paneStorageId(machineId, paneId), side, (question, signal, thread) => askSideQuestion(paneId, question, signal, thread),
        (thread) => { closeSideQuestion(thread).catch((error: unknown) => console.error("side question close", error)); });
      replaceText("");
      setCaret(0);
      caretRef.current = 0;
      setNote(null);
      return true;
    }
    // the pick alone, unchanged: its space only closed the menu here, and OpenCode would send `/new ` as a prompt
    const picked = carried.length === 0 && text === barePick.current && /^\/\S+ $/u.test(text);
    // the draft as saved, each image's label as its path: what the agent and the transcript read
    const draft = drafted(text);
    const message = carried.length > 0 ? messageWithComments(carried, draft) : picked ? draft.trimEnd() : draft;
    if (message.length > MAX_COMPOSER_CHARS) {
      setNote(carried.length > 0 ? t("Too long with the comments: remove a comment or shorten the message.")
        : t("{max}-character limit · {count} over", { max: formatChars(MAX_COMPOSER_CHARS), count: formatChars(message.length - MAX_COMPOSER_CHARS) }));
      return false;
    }
    const sentComments = carried;
    /** what the box showed, which the acknowledgement takes out of it; `draft` is the same text as saved */
    const sent = text;
    const sentAttachments = attachments;
    let sendId: number | undefined;
    const askedOf = openCard.current;
    const settle = (result: boolean | string | DraftRefusal): void => {
      if (result === true) {
        try {
          usageCounters.paneUse("chat_send", machineId);
          if (hold) tally(() => usageCounters.paneUse("composer_hold", machineId));
        } catch (error) { console.error("usage counts", error); }
      }
      // a send for a pane another herdr has replaced since leaves the new pane's box alone (#1608)
      // the places as they are now: the acknowledgement below is this box's own edit, and moves them
      if (result === true && mounted.current) syncPlaces(textRef.current);
      const acknowledged = result === true ? composerDrafts.settle(draftKey, draft, sendId) : null;
      if (result === true && sentComments.length > 0) replyComments.removeSent(commentsKey, sentComments);
      if (!mounted.current) return;
      if (typeof result === "string" && !showsAnswer(result, askedOf)) return;
      if (typeof result === "object" && "withheld" in result) {
        if (sentComments.length || sentAttachments.length || message !== sent) {
          setNote(submitNote("submit_partial", result.note));
          return;
        }
        withheldDraft.current = { key: draftKey, replacements };
      }
      if (typeof result !== "boolean") setNote(result);
      if (acknowledged === null) return;
      const { text: left, edited } = acknowledged;
      // a sent image's label typed again is text
      if (!edited) images.current.labels.keepOnly(left);
      const rest = boxed(left);
      if (!edited && sent && composingRef.current && draftKeyRef.current === draftKey
        && textareaRef.current?.value === fieldText(sent + rest)) {
        composingPrefix.current = fieldText(sent);
        compositionStart.current = Math.max(0, compositionStart.current - sent.length);
      }
      // the sent prefix left the box: the places after it move back with the rest (unless another tab
      // wrote the draft meanwhile, which syncPlaces counts as a replacement); an edited draft stays as it was
      if (composerDrafts.replacements(draftKey) !== seenReplacements.current) syncPlaces(rest);
      if (!edited) {
        const sentIds = new Set(sentAttachments.map(({ id }) => id));
        for (const id of sentIds) {
          releasePreview(id);
          places.current.delete(id);
          placed.current.delete(id);
          pastedTexts.current.delete(id);
        }
        forgetErased();
        movePlaces({ start: 0, removed: sent.length, inserted: 0 }, rest);
        setAttachments((current) => current.filter(({ id }) => !sentIds.has(id)));
      }
      setCaret(rest.length);
      textRef.current = rest;
      caretRef.current = rest.length;
      setNote(edited ? t("Sent as it was. Your changes made while it was sending stayed here and were not sent.") : null);
    };
    const ended = (): void => { composerDrafts.end(draftKey, sendId); replyComments.release(sentComments); };
    const pressedOn = drops.current;
    const claim = (): boolean => {
      if (!mounted.current || !connectedRef.current || drops.current !== pressedOn || draftKeyRef.current !== draftKey) return false;
      const waiting = new Set(replyComments.read(commentsKey).map((item) => item.id));
      if (!sentComments.every((item) => waiting.has(item.id)) || !composerDrafts.claim(draftKey, draft)) return false;
      sendId = composerDrafts.sendOf(draftKey);
      replyComments.reserve(sentComments);
      dictation.forget();
      try {
        // a message with comments goes only to an agent: a shell would read `> quote` as a redirect
        const agentOnly = sentComments.length > 0 || composerDrafts.isAgentOnly(draftKey);
        const result = now ? onSend(message, clearDraft, sendAnyway, agentOnly, true)
          : hold ? onSend(message, clearDraft, sendAnyway, agentOnly, false, true)
          : agentOnly ? onSend(message, clearDraft, sendAnyway, true) : onSend(message, clearDraft, sendAnyway);
        if (!(result instanceof Promise)) { settle(result); ended(); return true; }
        void result.then(settle).catch(() => { if (mounted.current) setNote(t("Not confirmed. Check the terminal before sending again.")); }).finally(ended);
      } catch {
        ended();
        if (mounted.current) setNote(t("Not confirmed. Check the terminal before sending again."));
      }
      return true;
    };
    onClaim?.(1);
    const release = (): void => {
      if (!openClaims.current.delete(release)) return;
      onClaim?.(-1);
    };
    openClaims.current.add(release);
    return underSendLock(draftKey, () => {
      try { return claim(); } finally { release(); }
    });
  }, [agent, askSideQuestion, attachments, boxed, card?.id, carriedIds, closeSideQuestion, carried, commands, commentsKey, connected, dictation.forget, draftKey, drafted, forgetErased, kind, machineId, modelState, movePlaces, onClaim, onOpenHistory, onSend, openModelSwitch, origin, paneId, releasePreview, replaceText, replacements, roomless, sending, syncPlaces, t, text, thread, uploading, viewOnly]);
  /** a side question's answer put in the box, quoted, after what is there: the person sends it, or not */
  const addToMessage = useCallback((quoted: string) => {
    const current = textRef.current.trimEnd();
    const next = current ? `${current}\n\n${quoted}` : quoted;
    // never cut: a side conversation that does not fit whole leaves the box as it was
    if (next.length > MAX_COMPOSER_CHARS) { setNote(t("The side conversation does not fit in the box")); return; }
    setTextAndCaret(next, next.length);
    // quoted lines go to an agent only: a shell would read `> quote` as a redirect
    composerDrafts.markAgentOnly(draftKey);
    textareaRef.current?.focus({ preventScroll: true });
  }, [draftKey, setTextAndCaret, t]);
  const sendRef = useRef(send);
  sendRef.current = send;
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const cancelUploadWait = useUploadWait({ wait: uploadWait, text, draftKey, replacements, drops, connected, card: card?.id ?? null, comments: carriedIds, attachments, note, sendRef, setNote });
  const { commitWait, sendTapped, sendCommitted } = useCommitWait({ connected, drops, send, sendRef, connectedRef, textRef, textareaRef, composingRef, setNote });

  /** `sent`: what to do here once the PC confirms the delivery */
  const sendBeside = useCallback((deliver: () => ReturnType<typeof onSend>, draft?: string, sent?: () => void) => {
    if (!connected || sending) return;
    if (draft === undefined) setNote(null);
    const askedOf = openCard.current;
    const settle = (result: boolean | string | DraftRefusal): void => {
      if (!mounted.current) return;
      if (!sent) withheldDraft.current = null;
      if (result === true) sent?.();
      if (draft !== undefined) { if (result === true) setNote(null); else if (result !== false) setNote(draftSendNote(result, draft)); return; }
      if (typeof result === "string" && !showsAnswer(result, askedOf)) return;
      if (typeof result !== "boolean") setNote(typeof result === "string" || "withheld" in result ? result : "plain" in result && result.plain === true ? result.note : submitNote("input_draft", result.note));
    };
    const unconfirmed = (): void => {
      const note = t("Not confirmed. Check the terminal before sending again.");
      if (mounted.current) setNote(draft === undefined ? note : draftSendNote(note, draft));
    };
    const pressedOn = drops.current;
    underSendLock(draftKey, () => {
      if (!mounted.current || !connectedRef.current || drops.current !== pressedOn || draftKeyRef.current !== draftKey) return;
      if (!composerDrafts.begin(draftKey)) return;
      const sendId = composerDrafts.sendOf(draftKey);
      try {
        const result = deliver();
        if (!(result instanceof Promise)) { settle(result); composerDrafts.end(draftKey, sendId); return; }
        void result.then(settle).catch(unconfirmed).finally(() => composerDrafts.end(draftKey, sendId));
      } catch {
        composerDrafts.end(draftKey, sendId);
        unconfirmed();
      }
    });
  }, [connected, draftKey, sending]);
  const sendQuick = useCallback((reply: string) => sendBeside(() => onSend(reply)), [onSend, sendBeside]);
  const sendDraft = useCallback((draft: string) => sendBeside(() => onSend(draft, draft), draft), [onSend, sendBeside]);
  // Send it and Take it back act on the message Claude Code's box holds, which the PC checks, never on what this box holds
  // now: it may have been edited, or a quick reply never put the message here
  const sendWithheld = useCallback((message: string) => sendBeside(() => onSend(message, undefined, false, false, false, false, "send"), undefined, () => {
    const source = withheldDraft.current;
    if (source?.key !== draftKey || source.replacements !== composerDrafts.replacements(draftKey) || textRef.current !== message) return;
    replaceText("");
    setCaret(0);
    caretRef.current = 0;
  }), [draftKey, onSend, sendBeside, replaceText]);
  const takeBack = useCallback((message: string) => sendBeside(() => onSend(message, undefined, false, false, false, false, "take_back"), undefined, () => {
    if (textRef.current === message) return;
    if (textRef.current.trim() !== "") { setNote(t("Taken back from Claude Code's input box: “{message}”", { message })); return; }
    replaceText(message);
    setCaret(message.length);
    caretRef.current = message.length;
  }), [onSend, sendBeside, replaceText]);
  const { pasteReading, pasteAndSend } = usePasteAndSend({
    connected, sending, text, saved, draftKey, draftKeyRef, send, secretUp, textRef, caretRef, setCaret, attachmentsRef, composingRef,
    mounted, drops, connectedRef, setNote,
  });

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      // an IME keeps its keys; WebKit can send the committing Enter after compositionend, as key code 229
      if (isImeComposingKey(event)) return;
      if (menuOpen && trigger) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const direction = event.key === "ArrowDown" ? 1 : -1;
          const nextIndex = (selectedIndex + direction + choices.length) % choices.length;
          redrawMenu((count) => count + 1);
          highlightedItemId.current = choiceIds[nextIndex] ?? null;
          highlightedSearchKey.current = searchKey;
          return;
        }
        // AltGr (Ctrl+Alt on Windows) or Cmd+Option with Enter picks nothing: the box keeps the key, as it sends nothing (#3460)
        const altModEnter = event.key === "Enter" && event.altKey && (event.ctrlKey || event.metaKey);
        if ((event.key === "Enter" && !altModEnter) || (event.key === "Tab" && !event.shiftKey)) {
          event.preventDefault();
          const choice = choices[selectedIndex];
          if (choice !== undefined) selectCompletion(choice, trigger);
          return;
        }
        if (event.key === "Tab" && event.shiftKey) {
          setMenuDismissed(true);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          setMenuDismissed(true);
          return;
        }
      }
      if (event.key === "Escape" && trigger && !menuDismissed) {
        setMenuDismissed(true);
        return;
      }
      if (event.key === "Escape" && uploadWait.current !== null) {
        event.preventDefault();
        cancelUploadWait();
        return;
      }
      if (event.key === "Escape" && connected && agentStatus === "working" && (textRef.current.trim().length > 0 || carried.length > 0)) {
        event.preventDefault();
        onAbort();
        return;
      }
      // a bare → takes it too, as in Claude Code's terminal; with a modifier or text it stays the box's caret key
      const bareRight = event.key === "ArrowRight" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
      if ((bareRight || (event.key === "Tab" && !event.shiftKey)) && offered !== null && textRef.current === "") {
        event.preventDefault();
        acceptSuggestion();
        return;
      }
      const altEnter = event.key === "Enter" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
      const hold = altEnter && !mobile && holdShortcutEnabled;
      const shouldSend = !altEnter && event.key === "Enter" && (enterSends
        ? !event.shiftKey && !event.metaKey && !event.ctrlKey
        // not with Alt: Windows reports AltGr as Ctrl+Alt, and Cmd+Option is no send either (#3460)
        : (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey);
      if (waitingAnswer !== null && textRef.current === "") {
        if (event.key === "Escape") {
          event.preventDefault();
          waitingAnswer.cancel();
          return;
        }
        if (shouldSend) {
          event.preventDefault();
          if (!event.repeat) sendBeside(waitingAnswer.confirm);
          return;
        }
      }
      // Claude Code's own key for this during a turn: Ctrl+Enter sends now. Not Cmd on a Mac, and only while
      // Enter sends: with it off, Mod+Enter is the plain send (#2596)
      const sendNow = enterSends && event.key === "Enter" && event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
      if (!shouldSend && !sendNow && !hold) return;
      event.preventDefault();
      if (!event.repeat) send(undefined, false, sendNow, hold);
    },
    [acceptSuggestion, agentStatus, cancelUploadWait, carried.length, choices, connected, holdShortcutEnabled, menuDismissed, menuOpen, mobile, offered, onAbort, selectCompletion, selectedIndex, send, sendBeside, setTextAndCaret, enterSends, trigger, waitingAnswer],
  );

  const { pasteAttachmentAsText, onPaste, onBeforeInput, takeKeyboardInsert } = useComposerPaste({
    textRef, textareaRef, composingRef, composingPrefix, compositionStart, places, placed, pastedTexts, pasteCutNote, syncPlaces, removeAttachment,
    uploadImages, placeHere, readSelection, drafted, setTextAndCaret, setNote, attachLongPaste: settings.composerAttachLongPaste, viewOnly, secretUp,
  });
  // React's onBeforeInput is not the native event: its inputType tells a keyboard's insertion from a paste or a composition
  useEffect(() => {
    const box = textareaRef.current;
    if (!box) return;
    box.addEventListener("beforeinput", onBeforeInput);
    return () => box.removeEventListener("beforeinput", onBeforeInput);
  }, [onBeforeInput]);

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragging(false);
      // a drop names no place in the text: its paths go to the start, and follow the edits made meanwhile as a paste's do
      void uploadImages(Array.from(event.dataTransfer.files), 0);
    },
    [uploadImages],
  );

  const isWorking = agentStatus === "working";
  const shownStatus = paneStatus({ agent_status: agentStatus, background_wait: backgroundWait || undefined, turn_failed: turnFailed || undefined });
  const statusCompact = composerStatusCompact(cardWidth);
  const sendShown = sending || carried.length > 0 || composerSendShown({ working: isWorking, text });
  useShownCount("composer", true, machineId);
  useShownCount("composer_stop", !sendShown, machineId);
  useShownCount("composer_voice", dictation.shown, machineId);
  useShownCount("composer_paste_send", settings.composerPasteSend && !viewOnly, machineId);
  useShownCount("composer_quick_reply", quickOpen && quickReplies.length > 0, machineId);
  useShownCount("composer_suggestion", settings.suggestionChip && offered !== null && text === "", machineId);
  const dictating = dictation.voice.state === "starting" || dictation.voice.state === "recording";
  useEffect(() => { if (dictating) tally(() => usageCounters.paneUse("composer_voice", machineId)); }, [dictating, machineId]);
  const hint = composerStatusHint({ uploading, connected, text: outgoing, noRoom: roomless !== undefined });
  const hintText = hint === null ? null
    : hint === "no-room" ? t("{max}-character limit · {count} over", { max: formatChars(MAX_COMPOSER_CHARS), count: formatChars(roomless?.missing ?? 0) })
    : hint === "near-limit" ? composerFull(outgoing.length, MAX_COMPOSER_CHARS) ? t("{max}-character limit", { max: formatChars(MAX_COMPOSER_CHARS) }) : t("{count} characters left", { count: MAX_COMPOSER_CHARS - outgoing.length })
    : hint === "uploading" ? t("Uploading file…") : offlineSentence;
  useLayoutEffect(fitStatus, [fitStatus, agent, paneModel.shown.model, paneModel.shown.effort, paneModel.state, paneModel.trouble, metadata?.permission_mode,
    metadata?.context?.window, mobile, usageCaption, usage?.problem, hintText, dictation.shown, backgroundTasks,
    plan?.done, plan?.total, plan?.current, statusCompact, facesLoaded, t]);
  const menuId = `composer-menu-${paneId}`;
  // the arrow keys move the selection, not the focus (it stays in the box), so the browser does not scroll to it
  useEffect(() => {
    if (menuOpen) document.getElementById(`${menuId}-${selectedIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [menuOpen, menuId, selectedIndex, choices]);

  const sideQuestionsKey = paneStorageId(machineId, paneId);
  const hasSideQuestions = useSyncExternalStore(
    (listener) => sideQuestions.subscribe(listener),
    () => sideQuestions.read(sideQuestionsKey).length > 0,
    () => false,
  );

  return (
    <div className={`composer${notices ? " has-notices" : ""}`} role="group" aria-label={t("Message composer")} data-dictating={dictation.voice.state !== "idle" ? "" : undefined} inert={inert || undefined}>
      {greeting}
      {notices}
      <ComposerQuickRows
        suggestion={settings.suggestionChip && offered !== null && text === "" ? offered : null}
        onSuggestion={() => { tally(() => usageCounters.paneUse("composer_suggestion", machineId)); acceptSuggestion(); }}
        replies={quickOpen ? quickReplies : []} repliesDisabled={viewOnly || !connected || sending}
        onReply={(reply) => { tally(() => usageCounters.paneUse("composer_quick_reply", machineId)); sendQuick(reply); }} />

      <ReplyCommentsChip comments={comments} storageKey={commentsKey} waiting={commentsHeld} />

      {/* why the message in the box did not go: on the box's top edge, read with it, its one way on beside it */}
      <ComposerNoteLine note={note} attachments={attachments} connected={connected} sending={sending}
        cannotSend={!connected || uploading || roomless !== undefined || sending || (text.trim().length === 0 && carried.length === 0)}
        onRetry={retryUpload} onPasteAsText={pasteAttachmentAsText} onSendDraft={sendDraft}
        onSendOver={(clearDraft, sendAnyway) => send(clearDraft, sendAnyway)}
        onSendWithheld={sendWithheld} onTakeBack={takeBack} onCancelUploadWait={cancelUploadWait} />

      {hasSideQuestions && (
        <Suspense fallback={null}>
          <SideQuestions paneId={paneId} readOnly={viewOnly} onAddToMessage={addToMessage} />
        </Suspense>
      )}

      <div
        ref={surfaceRef}
        className={`${COMPOSER_SURFACE_BASE_CLS} ${dragging ? COMPOSER_SURFACE_DRAGGING_CLS : COMPOSER_SURFACE_IDLE_CLS}`}
        data-compact={statusCompact ? "" : undefined}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <ComposerMenus menuId={menuId} trigger={trigger} menuOpen={menuOpen} filesFailedShown={filesFailedShown} slashUnmatched={slashUnmatched}
          selectedIndex={selectedIndex} atChoices={atChoices} hasAtSkills={atSkills.length > 0} files={files} filesFailed={filesFailed}
          orderedCommands={orderedCommands} groupedBySource={groupedBySource} skillTriggers={syntax.skillTriggers} onPick={selectCompletion}
          onClose={(event) => { setMenuDismissed(true); if (event.detail === 0) textareaRef.current?.focus({ preventScroll: true }); }} />

        {/* mounted before anything settles: a live region that appears with its text is not read */}
        <p className="visually-hidden" role="alert">{filesFailedShown ? t("Couldn't load suggestions. Keep typing to try again.") : null}</p>
        <p className="visually-hidden" aria-live="polite">{announcement && <span key={announcement.id}>{announcement.text}</span>}</p>

        {attachments.length > 0 && <AttachmentTiles attachments={attachments} onPreview={setPreviewAttachmentId} onRemove={removeAttachment} />}

        <textarea
          ref={textareaRef}
          onCompositionStart={() => {
            composingRef.current = true;
            compositionStart.current = readSelection().start;
          }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            // Some commits change the DOM value without delivering an input event.
            syncTextarea(event.currentTarget);
            const prefix = composingPrefix.current;
            if (prefix) {
              clearComposingPrefix(event.currentTarget);
              const field = event.currentTarget;
              if (field.value.startsWith(prefix)) field.setRangeText("", 0, prefix.length, "preserve");
            }
            const waiting = commitWait.current;
            if (waiting !== null) {
              if (waiting.timer !== null) clearTimeout(waiting.timer);
              waiting.timer = null;
              // WebKit updates the value with an input event after compositionend: send the committed word
              setTimeout(sendCommitted);
            }
            // after the input that commits the candidate, which WebKit sends after compositionend, and
            // in a frame, after the caret of dictation held through the composition has landed
            setTimeout(() => requestAnimationFrame(() => { if (mounted.current) placeWaitingMentions(); }), 0);
          }}
          className={COMPOSER_TEXT_CLS}
          rows={1}
          maxLength={MAX_COMPOSER_CHARS + composingPrefix.current.length}
          value={composingPrefix.current + fieldText(text)}
          placeholder={placeholder}
          aria-label={t("Message")}
          aria-controls={menuOpen ? menuId : undefined}
          aria-expanded={menuOpen}
          aria-activedescendant={menuOpen ? `${menuId}-${selectedIndex}` : undefined}
          spellCheck
          autoCapitalize="sentences"
          autoCorrect="on"
          disabled={viewOnly || undefined}
          // stays editable while the socket reconnects (sending waits for it): a phone's
          // dictation keyboard opens its own app and comes back, the socket may drop meanwhile,
          // and a disabled box would lose its focus and the dictated text with it
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          {...swipeAccept}
          onClick={(event) => {
            setCaret(Math.max(0, event.currentTarget.selectionStart - composingPrefix.current.length));
            setMenuDismissed(false);
          }}
          onKeyUp={(event) => setCaret(Math.max(0, event.currentTarget.selectionStart - composingPrefix.current.length))}
          onSelect={(event) => {
            const offset = composingPrefix.current.length;
            selection.current = { start: Math.max(0, event.currentTarget.selectionStart - offset), end: Math.max(0, event.currentTarget.selectionEnd - offset) };
          }}
          // React's onChange can omit an input whose value its tracker already saw.
          onInput={(event) => syncTextarea(event.currentTarget, undone(event.nativeEvent))}
          onChange={(event) => syncTextarea(event.currentTarget, undone(event.nativeEvent))}
        />
        <textarea
          ref={measurementRef}
          className={COMPOSER_MEASURE_CLS}
          rows={1}
          value={text}
          placeholder={placeholder}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
        />

        <ComposerLeftControls viewOnly={viewOnly} connected={connected} uploading={uploading}
          onPick={(picked) => void uploadImages(picked, placeHere())}
          onAttach={(openPicker) => { tally(() => usageCounters.paneUse("composer_attach", machineId)); openPicker(); }}
          pasteSendShown={settings.composerPasteSend && !viewOnly} pasteReading={pasteReading}
          pasteSendDisabled={!connected || sending || uploading || pasteReading || text !== "" || attachments.length > 0}
          onPasteSend={() => { tally(() => usageCounters.paneUse("composer_paste_send", machineId)); pasteAndSend(); }}
          dictation={dictation} paneId={paneId} agent={agent} kind={kind} backgroundTasks={backgroundTasks} plan={plan} agentStatus={agentStatus}
          backgroundWait={backgroundWait} />
        <ComposerStatusRow statusRef={statusRef} hintRef={hintRef} active={active} connected={connected} shownStatus={shownStatus}
          hint={hint} hintText={hintText} agent={agent} agentLabel={agentLabel} paneModel={paneModel}
          metadata={metadata} mobile={mobile} usage={usageMeter} backgroundTasks={backgroundTasks} />
        <ComposerSendStop sendShown={sendShown} sending={sending} stopDisabled={viewOnly || !connected}
          sendDisabled={viewOnly || !connected || roomless !== undefined || sending || (uploading ? isUploadWaitNote(note) : text.trim().length === 0 && carried.length === 0)}
          onStop={() => { tally(() => usageCounters.paneUse("composer_stop", machineId)); onAbort(); }} onSend={sendTapped} />
      </div>
      {/* above the whole composer: inside the surface it would cover the text being dictated */}
      {dictation.shown && <VoiceRecordingPill dictation={dictation} align="start" />}
      {previewIndex >= 0 && (
        <ImageLightbox
          images={previewGallery}
          index={previewIndex}
          filmstrip
          onClose={() => setPreviewAttachmentId(null)}
        />
      )}
    </div>
  );
}
