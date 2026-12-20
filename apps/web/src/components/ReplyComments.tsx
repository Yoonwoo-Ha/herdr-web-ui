import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import { MessageSquarePlus, MessageSquareQuote, Quote, X } from "lucide-react";
import { useT } from "../lib/i18n.ts";
import { quoteFits, quoteIntoComposer } from "../lib/chatQuote.ts";
import { composerDraftKey, composerDrafts } from "../lib/composerDraft.ts";
import { chatMathRangeText, chatSelectionClipboardPayload } from "../lib/markdownClipboard.ts";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import { addedReplyComments, replyComments, type ReplyComment } from "../lib/replyComments.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useSettingsSelector } from "../lib/settingsSelectors.ts";
import { formatKeys, isMacPlatform, isRecordingShortcut, matchShortcut, modalOpenBesides, shortcutDisplayKeys } from "../lib/shortcuts.ts";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";

const REPLY_COMMENT_QUOTE_CLASS =
  "reply-comment-quote line-clamp-3 m-0 pl-[var(--space-2)] border-l border-border-strong text-text-dim text-sm whitespace-pre-wrap [overflow-wrap:anywhere] [@media(pointer:coarse),(max-width:640px)]:text-lg";

/**
 * Where a selection running past a reply's last word into nothing more is read up to: a triple-click
 * ends at the start of what follows the words (the copy row, a work block), a drag past the last
 * word at the reply's end, over its copy row and time.
 */
function wordsEnd(range: Range, turn: Element): { range: Range; cut: string[] } | null {
  const words = [...turn.children].filter((child) => child.classList.contains("markdown") && range.intersectsNode(child)).at(-1);
  if (words === undefined || range.comparePoint(words, words.childNodes.length) !== 0) return null;
  const tail = document.createRange();
  tail.setStart(words, words.childNodes.length);
  tail.setEnd(range.endContainer, range.endOffset);
  if (tail.collapsed) return null;
  const meta = turn.querySelector(":scope > .chat-turn-meta");
  const atEnd = range.endContainer === turn && range.endOffset >= turn.childNodes.length;
  const cut: string[] = [];
  let last: Node = words;
  while (last.lastChild !== null) last = last.lastChild;
  const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT);
  walker.currentNode = last;
  for (let node = walker.nextNode() as Text | null; node !== null && tail.comparePoint(node, 0) <= 0; node = walker.nextNode() as Text | null) {
    const taken = node.data.slice(0, node === tail.endContainer ? tail.endOffset : node.length);
    if (taken.trim() === "") continue;
    const copyRow = meta?.contains(node) === true && (atEnd || node.parentElement?.closest("button, [role=button]") != null);
    if (!copyRow) return null;
    if (selectable(node.parentElement) && drawn(node.parentElement)) cut.push(taken);
  }
  const trimmed = range.cloneRange();
  trimmed.setEnd(words, words.childNodes.length);
  return { range: trimmed, cut };
}

/** Drawn on the page: a copy of the selection leaves out what is not (`display: none`, hidden). */
function drawn(element: Element | null): boolean {
  return element !== null && element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
}

/** `user-select: none` is not inherited as a computed value (a label inside a button reads `auto`): each ancestor is asked. */
function selectable(element: Element | null): boolean {
  for (let at = element; at !== null; at = at.parentElement) if (getComputedStyle(at).userSelect === "none") return false;
  return true;
}

export function replySelectionText(selection: Selection | null, root: Element): string | null {
  if (selection === null || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const selected = selection.getRangeAt(0);
  const element = (node: Node): Element | null => node instanceof Element ? node : node.parentElement;
  const start = element(selected.startContainer), end = element(selected.endContainer);
  if (start === null || end === null || !root.contains(start) || !root.contains(end)) return null;
  if (start.closest("input, textarea, [contenteditable=true]") !== null) return null;
  const turn = start.closest(".chat-turn-agent");
  if (turn === null || turn !== end.closest(".chat-turn-agent")) return null;
  const past = wordsEnd(selected, turn);
  const range = past?.range ?? selected;
  for (const child of turn.children) if (range.intersectsNode(child) && !child.classList.contains("markdown")) return null;
  const mathText = chatMathRangeText(range, root);
  let text = mathText ?? chatSelectionClipboardPayload(selection, root)?.text ?? selection.toString();
  if (mathText === null) {
    for (const piece of (past?.cut ?? []).reverse()) {
      text = text.trimEnd();
      if (!text.endsWith(piece.trim())) break;
      text = text.slice(0, text.length - piece.trim().length);
    }
  }
  return text.trim() === "" ? null : text;
}

const EDGE = 8;
/** below a touch selection: clear of its handles, while the system's own menu stands above it */
const HANDLE_ROOM = 28;
const OFFER_W = 148;
const OFFER_H = 36;
const FORM_W = 360;
const DOCK_BELOW = 560;

interface Placed { quote: string; left: number; top: number }

const REPLY_COMMENT_DRAFT_PREFIX = "ovis:reply-comment-draft:";
/** What holds a draft: the comment form of one mounted ReplyCommentAction, and the quote it is open on. */
interface ReplyCommentDraftHolder { openOn: string | null }
/**
 * Words typed into comment forms and not saved yet, by quote and by the form that holds them. A pane drawn twice (two
 * split halves showing one tab) has two forms. While both are open on one quote, each holds the words typed in it, and
 * the other's typing, Cancel or Save takes none of them. Words whose form is put away are the quote's: the next form to
 * open it takes them up, as when the page kept one draft for a quote. A quote's last entry is its newest.
 */
const replyCommentDrafts = new Map<string, Map<ReplyCommentDraftHolder, string>>();
const replyCommentSaved = new Set<(key: string, words: string) => void>();

function replyCommentDraftKey(storageKey: string, quote: string): string {
  return `${storageKey}\n${quote}`;
}

function replyCommentDraftsOf(key: string): Map<ReplyCommentDraftHolder, string> {
  let drafts = replyCommentDrafts.get(key);
  if (drafts === undefined) {
    drafts = new Map();
    // typed before a reload: the tab kept them, and no form holds them yet
    try {
      const kept = window.sessionStorage?.getItem(REPLY_COMMENT_DRAFT_PREFIX + key);
      if (kept) drafts.set({ openOn: null }, kept);
    } catch {}
    replyCommentDrafts.set(key, drafts);
  }
  return drafts;
}

/**
 * A quote's newest words are kept for a reload in this tab alone (sessionStorage), where no other tab's form writes
 * over them; a page whose storage refuses them still has them until it goes.
 */
function keepReplyCommentDraft(key: string): void {
  const newest = [...replyCommentDraftsOf(key).values()].at(-1);
  if (newest === undefined) replyCommentDrafts.delete(key);
  try {
    // removed first: a write the storage refuses leaves no older words to come back
    window.sessionStorage?.removeItem(REPLY_COMMENT_DRAFT_PREFIX + key);
    if (newest !== undefined) window.sessionStorage?.setItem(REPLY_COMMENT_DRAFT_PREFIX + key, newest);
  } catch {}
}

/** `copied`: the words the form only showed until now, when it was a copy. Put away since, they went on here. */
function writeReplyCommentDraft(form: ReplyCommentDraftHolder, key: string, words: string, copied: string | null = null): void {
  const drafts = replyCommentDraftsOf(key);
  if (copied !== null) for (const [holder, held] of drafts) if (held === copied && holder.openOn !== key) drafts.delete(holder);
  drafts.delete(form);
  if (words !== "") drafts.set(form, words);
  keepReplyCommentDraft(key);
}

/**
 * What a form opens with: its own words; else the quote's newest. Those are a copy while their form is open on the
 * quote, and stay that form's; put away, or typed before a reload, they become this form's own.
 */
function openReplyCommentDraft(form: ReplyCommentDraftHolder, key: string): { words: string; copy: boolean } {
  const drafts = replyCommentDraftsOf(key);
  form.openOn = key;
  const mine = drafts.get(form);
  if (mine !== undefined) return { words: mine, copy: false };
  const newest = [...drafts].at(-1);
  if (newest === undefined) return { words: "", copy: false };
  const [holder, words] = newest;
  if (holder.openOn === key) return { words, copy: true };
  drafts.delete(holder);
  drafts.set(form, words);
  return { words, copy: false };
}

/**
 * A comment was saved on a quote, in this window or in another: a draft of the same words is that comment, and goes,
 * and the forms open on the quote are told. Other words stay where they are. Two forms that typed the same words count
 * as one comment.
 */
function replyCommentWasSaved(key: string, words: string): void {
  const drafts = replyCommentDraftsOf(key);
  for (const [form, draft] of drafts) if (draft.trim() === words.trim()) drafts.delete(form);
  keepReplyCommentDraft(key);
  for (const told of replyCommentSaved) told(key, words);
}

export function ReplyCommentAction({ scroller, storageKey, paneKey }: { scroller: RefObject<HTMLDivElement | null>; storageKey: string; paneKey: string | null }) {
  const t = useT();
  const shortcutOverrides = useSettingsSelector((settings) => settings.shortcutOverrides);
  const quoteKeys = formatKeys(shortcutDisplayKeys("quote-chat", shortcutOverrides)).join("+");
  const layer = useRef<HTMLDivElement>(null);
  const [offer, setOffer] = useState<Placed | null>(null);
  const [form, setForm] = useState<(Placed & { docked: boolean }) | null>(null);
  const [comment, setComment] = useState("");
  const pointer = useRef<{ x: number; y: number; touch: boolean } | null>(null);
  const dragging = useRef(false);
  // a press on the action: a touch that clears the selection on its way down still comments on it
  const pressing = useRef(false);
  const quoteNote = useId();
  const formOpen = useRef(false);
  formOpen.current = form !== null;
  const currentComment = useRef("");
  currentComment.current = comment;
  const [self] = useState<ReplyCommentDraftHolder>(() => ({ openOn: null }));
  // true while the form only shows the words of another open form: nothing was typed in it
  const copy = useRef(false);
  const dismissForm = useCallback(() => {
    formOpen.current = false;
    self.openOn = null;
    setForm(null);
    setComment("");
  }, [self]);

  const place = useCallback(() => {
    if (formOpen.current) return;
    const root = scroller.current, host = layer.current;
    const selection = getSelection();
    const quote = root === null || host === null ? null : replySelectionText(selection, root);
    if (quote === null || selection === null || host === null || dragging.current) {
      if (!pressing.current) setOffer(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 || rect.height > 0);
    const last = rects.at(-1) ?? range.getBoundingClientRect();
    const first = rects[0] ?? last;
    const box = host.getBoundingClientRect();
    const touch = pointer.current?.touch ?? matchMedia("(pointer: coarse)").matches;
    const mouse = !touch && pointer.current !== null ? pointer.current : null;
    const composer = host.closest(".pane-frame")?.querySelector(".composer")?.getBoundingClientRect();
    const bottom = composer !== undefined && composer.height > 0 ? Math.min(box.bottom, composer.top) : box.bottom;
    const height = Math.max(OFFER_H, host.querySelector<HTMLElement>(".selection-offer")?.offsetHeight ?? 0);
    let top = mouse !== null ? mouse.y + EDGE : last.bottom + (touch ? HANDLE_ROOM : EDGE);
    if (top + height > bottom - EDGE) top = first.top - height - (touch ? HANDLE_ROOM : EDGE);
    const x = mouse !== null ? mouse.x : last.right;
    const left = Math.min(Math.max(x - box.left - OFFER_W / 2, EDGE), Math.max(box.width - OFFER_W - EDGE, EDGE));
    setOffer({ quote, left, top: Math.min(Math.max(top - box.top, EDGE), Math.max(bottom - box.top - height - EDGE, EDGE)) });
  }, [scroller]);
  const offerShown = offer !== null;
  useLayoutEffect(() => { if (offerShown) place(); }, [offerShown, place]);

  useEffect(() => {
    const inChat = (target: EventTarget | null): boolean => target instanceof Node && scroller.current?.contains(target) === true;
    const down = (event: PointerEvent) => {
      if (!inChat(event.target)) return;
      dragging.current = event.pointerType === "mouse" && event.button === 0;
      pointer.current = null;
    };
    const up = (event: PointerEvent) => {
      pointer.current = { x: event.clientX, y: event.clientY, touch: event.pointerType !== "mouse" };
      if (!dragging.current) return;
      dragging.current = false;
      // the selection a click leaves is settled only after the up: read it then
      requestAnimationFrame(place);
    };
    // scroll does not bubble: caught on its way down, only the chat's own
    const scrolled = (event: Event) => { if (event.target === scroller.current) place(); };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up);
    document.addEventListener("selectionchange", place);
    document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("selectionchange", place);
      document.removeEventListener("scroll", scrolled, { capture: true });
    };
  }, [scroller, place]);

  useEffect(() => {
    // a copy, or a form holding the saved words, would save the comment a second time: it closes. A form with other
    // words typed in it stays
    const saved = (key: string, words: string) => {
      if (self.openOn === key && (copy.current || currentComment.current.trim() === words.trim())) dismissForm();
    };
    // another window's save reaches this one as a change of the pane's stored list, and as nothing else: no window
    // reads or writes another's draft
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      for (const item of addedReplyComments(event.oldValue, event.newValue)) replyCommentWasSaved(replyCommentDraftKey(storageKey, item.quote), item.comment);
    };
    replyCommentSaved.add(saved);
    window.addEventListener("storage", onStorage);
    return () => {
      // a form that goes while open leaves its words to the quote
      self.openOn = null;
      replyCommentSaved.delete(saved);
      window.removeEventListener("storage", onStorage);
    };
  }, [self, storageKey, dismissForm]);

  const open = (placed: Placed) => {
    pressing.current = false;
    const host = layer.current;
    const width = host?.clientWidth ?? 0;
    const height = host?.clientHeight ?? 0;
    const docked = width < DOCK_BELOW;
    const left = docked ? EDGE : Math.min(placed.left, Math.max(width - FORM_W - EDGE, EDGE));
    const draft = openReplyCommentDraft(self, replyCommentDraftKey(storageKey, placed.quote));
    copy.current = draft.copy;
    setOffer(null);
    setComment(draft.words);
    setForm({ ...placed, left, top: Math.min(placed.top, Math.max(height - 220, EDGE)), docked });
  };
  const quote = useCallback((placed: Placed) => {
    pressing.current = false;
    if (paneKey === null || !quoteFits(composerDrafts.read(composerDraftKey(paneKey)).text, placed.quote)) return;
    setOffer(null);
    // cleared before the composer takes the keyboard: clearing after would take its caret too
    getSelection()?.removeAllRanges();
    quoteIntoComposer(paneKey, placed.quote);
  }, [paneKey]);
  const draft = useSyncExternalStore(composerDrafts.subscribe, () => paneKey === null ? "" : composerDrafts.read(composerDraftKey(paneKey)).text);
  // a secret prompt stands in the composer's place (paneKey null): Comment alone, which waits for the next message
  const fits = offer !== null && paneKey !== null && quoteFits(draft, offer.quote);
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isRecordingShortcut() || modalOpenBesides(null)
        || matchShortcut(event, isMacPlatform(), shortcutOverrides) !== "quote-chat") return;
      const target = event.target;
      if (target instanceof Element && (target.closest("input, textarea, [contenteditable]:not([contenteditable='false'])") !== null)) return;
      const root = scroller.current;
      if (!fits || offer === null || formOpen.current || dragging.current || root === null || root.getClientRects().length === 0
        || replySelectionText(getSelection(), root) !== offer.quote) return;
      event.preventDefault();
      quote(offer);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fits, offer, quote, scroller, shortcutOverrides]);
  const updateComment = (value: string) => {
    if (form !== null) writeReplyCommentDraft(self, replyCommentDraftKey(storageKey, form.quote), value, copy.current ? comment : null);
    copy.current = false;
    setComment(value);
  };
  const close = () => {
    dismissForm();
    requestAnimationFrame(() => {
      place();
      layer.current?.querySelector<HTMLElement>(".reply-comment-offer")?.focus({ preventScroll: true });
    });
  };
  const save = () => {
    if (form === null || comment.trim() === "") return;
    const key = replyCommentDraftKey(storageKey, form.quote);
    if (!replyComments.add(storageKey, form.quote, comment)) return;
    writeReplyCommentDraft(self, key, "");
    dismissForm();
    replyCommentWasSaved(key, comment);
    getSelection()?.removeAllRanges();
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); save(); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
  };

  return <div className="reply-comment-layer absolute inset-0 z-[var(--z-popover)] pointer-events-none" ref={layer}>
    {offer !== null && form === null && paneKey !== null && !fits && (
      <p
        id={quoteNote}
        className={cn(
          "selection-note pointer-events-none absolute inset-x-[var(--space-2)] m-0 px-[var(--space-3)] py-[var(--space-2)] border [border-width:var(--hairline)] border-border-hairline-active rounded-xl bg-surface-overlay shadow-menu text-text-strong text-sm text-center",
          offer.top < (layer.current?.clientHeight ?? 0) / 2
            ? "is-below top-auto bottom-[calc(var(--composer-over,0px)+var(--touch-target)+2*var(--space-2))]"
            : "top-[var(--space-2)]",
        )}
        role="status"
      >
        {t("Too long to quote: shorten the message or the selection.")}
      </p>
    )}
    {offer !== null && form === null && (
      <div
        className="selection-offer pointer-events-auto absolute inline-flex items-stretch min-h-[var(--control-h)] overflow-hidden border [border-width:var(--hairline)] border-border-hairline-active rounded-pill bg-surface-overlay shadow-menu select-none [-webkit-touch-callout:none]"
        role="group"
        aria-label={t("Selection")}
        style={{ left: offer.left, top: offer.top }}
        // a mouse press keeps the selection; a touch's is read from the offer it showed
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={() => { pressing.current = true; }}
        onPointerCancel={() => { pressing.current = false; }}
      >
        {paneKey !== null && (
          <button
            type="button"
            className={cn(
              "selection-quote inline-flex items-center gap-[var(--space-1)] border-0 bg-transparent px-[var(--space-3)] text-sm whitespace-nowrap touch-manipulation [@media(pointer:coarse),(max-width:640px)]:min-h-[var(--touch-target)] focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] [&_svg]:flex-none [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)]",
              fits ? "text-text-strong cursor-pointer hover:bg-hover hover:text-text-strong" : "text-text-dim cursor-not-allowed",
            )}
            aria-disabled={!fits || undefined}
            aria-describedby={fits ? undefined : quoteNote}
            title={fits ? `${t("Quote it in your message")}${quoteKeys ? ` (${quoteKeys})` : ""}` : undefined}
            onClick={() => quote(offer)}
          >
            <Quote aria-hidden="true" />{t("Quote")}
          </button>
        )}
        <button
          type="button"
          className={cn(
            "reply-comment-offer inline-flex items-center justify-center gap-[var(--space-1)] min-w-[var(--control-h)] border-y-0 border-r-0 border-border-hairline bg-transparent px-[var(--space-2)] text-text-dim text-sm whitespace-nowrap cursor-pointer touch-manipulation hover:bg-hover hover:text-text-strong [@media(pointer:coarse),(max-width:640px)]:min-h-[var(--touch-target)] [@media(pointer:coarse),(max-width:640px)]:min-w-[var(--touch-target)] focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] [&_svg]:flex-none [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)]",
            paneKey !== null ? "border-l" : "border-l-0",
          )}
          aria-label={t("Comment")}
          title={t("Comment")}
          onClick={() => open(offer)}
        >
          <MessageSquarePlus aria-hidden="true" />
        </button>
      </div>
    )}
    {form !== null && <ReplyCommentForm form={form} comment={comment} onComment={updateComment} onKeyDown={keyDown} onSave={save} onCancel={close} />}
  </div>;
}

function ReplyCommentForm({ form, comment, onComment, onKeyDown, onSave, onCancel }: {
  form: Placed & { docked: boolean }; comment: string; onComment: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void; onSave: () => void; onCancel: () => void;
}) {
  const t = useT();
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { field.current?.focus({ preventScroll: true }); }, []);
  return <form
    className={cn(
      "reply-comment-form pointer-events-auto absolute grid gap-[var(--space-2)] p-[var(--space-3)] border [border-width:var(--hairline)] border-border-hairline-active rounded-xl bg-surface-overlay shadow-menu",
      form.docked
        ? "is-docked inset-x-[var(--space-2)] bottom-[calc(var(--space-2)+var(--composer-over,0px))] w-auto"
        : "w-[min(var(--popover-w),calc(100%-2*var(--space-2)))]",
    )}
    style={form.docked ? undefined : { left: form.left, top: form.top }}
    aria-label={t("Comment on the reply")}
    onSubmit={(event) => { event.preventDefault(); onSave(); }}
  >
    <blockquote className={REPLY_COMMENT_QUOTE_CLASS}>{form.quote}</blockquote>
    <textarea
      ref={field}
      className="reply-comment-field min-h-[calc(var(--control-h)*2)] p-[var(--space-2)] resize-y border border-border rounded-md bg-input text-text text-[length:var(--fs-input)] focus:[&:not(:focus-visible)]:border-accent focus:[&:not(:focus-visible)]:outline-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]"
      rows={2}
      value={comment}
      placeholder={t("Add a comment")}
      aria-label={t("Comment")}
      onChange={(event) => onComment(event.target.value)}
      onKeyDown={onKeyDown}
    />
    <div className="reply-comment-actions flex justify-end gap-[var(--space-2)] [@media(pointer:coarse),(max-width:640px)]:[&_.btn]:min-h-[var(--touch-target)]">
      <button type="button" className="btn" onClick={onCancel}>{t("Cancel")}</button>
      <button type="submit" className="btn btn-primary" disabled={comment.trim() === ""}>{t("Save")}</button>
    </div>
  </form>;
}

export function ReplyCommentsChip({ comments, storageKey, waiting }: { comments: readonly ReplyComment[]; storageKey: string; waiting: boolean }) {
  const t = useT();
  const shown = useContext(PaneShownContext);
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLDivElement>(null);
  const listed = comments.length > 0;
  const activeOpen = open && listed && shown;
  usePhoneSheetBack(() => setOpen(false), activeOpen);
  useEffect(() => { if (!listed || !shown) setOpen(false); }, [listed, shown]);
  if (comments.length === 0) return null;
  const count = comments.length;
  const onReply = comments.every((item) => item.source === undefined);
  const label = waiting
    ? count === 1 ? t("1 comment waiting") : t("{count} comments waiting", { count })
    : !onReply ? count === 1 ? t("1 comment") : t("{count} comments", { count })
    : count === 1 ? t("1 comment on the reply") : t("{count} comments on the reply", { count });
  return <div className="composer-quick reply-comments relative overflow-visible">
    <UiPopover
      open={activeOpen}
      manageBack={false}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && details.reason === "escape-key") details.event.stopPropagation();
        setOpen(nextOpen);
      }}
    >
      <div
        ref={chipRef}
        className={cn(
          "reply-comments-chip",
          badgeClasses(
            "max-w-full [&.reply-comments-chip]:min-h-[var(--control-h)] [&.reply-comments-chip]:px-0 [&.reply-comments-chip]:gap-0 [&.reply-comments-chip]:text-sm [@media(pointer:coarse),(max-width:640px)]:[&.reply-comments-chip]:min-h-[var(--touch-target)] [&.reply-comments-chip_svg]:w-[var(--icon-size-sm)] [&.reply-comments-chip_svg]:h-[var(--icon-size-sm)]",
            { tone: waiting ? "neutral" : "accent" },
          ),
          waiting ? "is-waiting" : "[&.reply-comments-chip]:text-text-strong",
        )}
      >
        <UiPopoverTrigger
          className="reply-comments-open inline-flex items-center gap-[var(--space-1)] min-w-0 min-h-[var(--control-h)] pl-[var(--space-3)] pr-[var(--space-1)] border-0 bg-transparent text-inherit cursor-pointer touch-manipulation [@media(pointer:coarse),(max-width:640px)]:min-h-[var(--touch-target)] [&_svg]:flex-none [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]"
          title={waiting ? t("They go with your next message, not with this one") : t("They go first in your next message, each as a quote")}
        >
          <MessageSquareQuote aria-hidden="true" /><span className="overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>
        </UiPopoverTrigger>
        <button
          type="button"
          className="reply-comments-clear inline-flex items-center justify-center gap-[var(--space-1)] min-w-[var(--control-h)] min-h-[var(--control-h)] border-0 bg-transparent text-text-dim cursor-pointer touch-manipulation hover-fine:hover:text-text-strong [@media(pointer:coarse),(max-width:640px)]:min-h-[var(--touch-target)] [@media(pointer:coarse),(max-width:640px)]:min-w-[var(--touch-target)] [&_svg]:flex-none [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]"
          aria-label={t("Remove all comments")}
          title={t("Remove all comments")}
          onClick={() => { setOpen(false); replyComments.removeSent(storageKey, comments); }}
        >
          <X aria-hidden="true" />
        </button>
      </div>
      <UiPopoverContent
        anchor={chipRef}
        side="top"
        align="start"
        sideOffset={4}
        role="dialog"
        aria-label={t("Comments on the reply")}
        positionerClassName="z-[var(--z-popover)]"
        className="reply-comments-list w-[min(var(--menu-w-wide),calc(100vw-2*var(--space-3)))] max-h-[min(50dvh,var(--menu-w-wide))] overflow-y-auto border [border-width:var(--hairline)] border-border-hairline-active [&.reply-comments-list]:rounded-lg [&.reply-comments-list]:bg-surface-overlay shadow-menu"
      >
        <ol className="m-0 p-0 list-none">
          {comments.map((item) => (
            <li key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-[var(--space-2)] gap-y-[var(--space-1)] p-[var(--space-3)] [&+li]:border-t [&+li]:border-border-hairline">
              <blockquote className={cn(REPLY_COMMENT_QUOTE_CLASS, "col-start-1")}>{item.quote}</blockquote>
              <p className="col-start-1 m-0 text-text text-sm whitespace-pre-wrap [overflow-wrap:anywhere] [@media(pointer:coarse),(max-width:640px)]:text-lg">{item.comment}</p>
              <button
                type="button"
                className="reply-comments-remove row-[1/span_2] col-start-2 self-start inline-flex items-center justify-center gap-[var(--space-1)] min-w-[var(--control-h)] min-h-[var(--control-h)] border-0 bg-transparent text-text-dim cursor-pointer touch-manipulation hover:text-text-strong [@media(pointer:coarse),(max-width:640px)]:min-h-[var(--touch-target)] [@media(pointer:coarse),(max-width:640px)]:min-w-[var(--touch-target)] [&_svg]:flex-none [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)]"
                aria-label={t("Remove comment")}
                title={t("Remove comment")}
                onClick={() => replyComments.remove(storageKey, item.id)}
              >
                <X aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      </UiPopoverContent>
    </UiPopover>
  </div>;
}

export function useReplyComments(storageKey: string): readonly ReplyComment[] {
  return useSyncExternalStore(replyComments.subscribe, () => replyComments.read(storageKey));
}
