import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type Dispatch, type RefObject, type SetStateAction } from "react";

import { MAX_COMPOSER_CHARS, removeMention, type PlacedMention } from "../lib/compose.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { formatChars, pasteOverflow } from "../lib/composerLength.ts";
import { countPasteLines, createPastedTextFile, shouldAttachLongPaste } from "../lib/composerLongPaste.ts";
import { useT } from "../lib/i18n.ts";
import { trackAcceptSwipe, type SwipeMove, type SwipeVerdict } from "../lib/swipeAccept.ts";
import type { Attachment, ComposerNote, PastedAttachmentNote } from "./ComposerAttachments.tsx";

const COMMIT_WAIT_MS = 300;

/** The empty box's touch handlers: a forward swipe across it calls `accept`, as Tab takes the suggestion. */
export function useAcceptSwipe(swipeable: boolean, accept: RefObject<() => void>) {


  // a forward swipe across the empty box takes the suggestion, as Tab does; a phone has no Tab.
  // Not while text is selected: the finger is dragging the selection's handles. A finger that
  // comes down anywhere else, even briefly, ends the stroke: the box never sees its events
  const swipe = useRef<((move: SwipeMove) => SwipeVerdict) | null>(null);
  const stopSwipe = useCallback(() => {
    swipe.current = null;
    document.removeEventListener("touchstart", stopSwipe, { capture: true });
  }, []);
  useEffect(() => stopSwipe, [stopSwipe]);
  const swipeAccept = useMemo(() => {
    const follow = (event: React.TouchEvent<HTMLTextAreaElement>, touch: React.Touch | undefined, touches: number) => {
      if (!swipe.current || !touch) return;
      const verdict = swipe.current({ x: touch.clientX, y: touch.clientY, at: event.timeStamp, touches });
      if (verdict === "pending") return;
      stopSwipe();
      if (verdict === "accept" && document.getSelection?.()?.isCollapsed !== false) accept.current();
    };
    return {
      onTouchStart: (event: React.TouchEvent<HTMLTextAreaElement>) => {
        stopSwipe();
        const touch = event.touches[0];
        if (!swipeable || event.touches.length !== 1 || !touch || document.getSelection?.()?.isCollapsed === false) return;
        swipe.current = trackAcceptSwipe({ x: touch.clientX, y: touch.clientY, at: event.timeStamp, viewportWidth: window.innerWidth,
          rtl: window.getComputedStyle?.(event.currentTarget).direction === "rtl" });
        document.addEventListener("touchstart", stopSwipe, { capture: true, passive: true });
      },
      onTouchMove: (event: React.TouchEvent<HTMLTextAreaElement>) => follow(event, event.touches[0], event.touches.length),
      // the lift can carry the stroke's last stretch
      onTouchEnd: (event: React.TouchEvent<HTMLTextAreaElement>) => {
        follow(event, event.changedTouches[0], 1);
        stopSwipe();
      },
      onTouchCancel: stopSwipe,
    };
  }, [swipeable, stopSwipe]);
  return swipeAccept;
}

export interface CommitWaitInput {
  connected: boolean;
  drops: RefObject<number>;
  send: () => boolean;
  sendRef: RefObject<() => boolean>;
  connectedRef: RefObject<boolean>;
  textRef: RefObject<string>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  composingRef: RefObject<boolean>;
  setNote: Dispatch<SetStateAction<ComposerNote | null>>;
}

/** Send tapped while the keyboard still composes a word: the tap waits for the commit, until a deadline. */
export function useCommitWait({ connected, drops, send, sendRef, connectedRef, textRef, textareaRef, composingRef, setNote }: CommitWaitInput) {
  const t = useT();


  // A Send tapped while the keyboard still composes the last word (Gboard composes every word,
  // CJK IMEs an open syllable) finishes that word and sends once it commits. The button keeps
  // focus (above), so nothing in the tap commits the word: a blur does (Chrome ends the
  // composition on a focus change and fires compositionend at once), and the refocus inside the
  // same gesture keeps the keyboard up. A keyboard that still does not commit by the tap's
  // deadline gets the tap withdrawn with a note, so a later commit never sends on its own.
  const commitWait = useRef<{ timer: ReturnType<typeof setTimeout> | null; deadline: number; pressedOn: number } | null>(null);
  const clearCommitWait = useCallback(() => {
    if (commitWait.current?.timer != null) clearTimeout(commitWait.current.timer);
    commitWait.current = null;
  }, []);
  useEffect(() => clearCommitWait, [clearCommitWait]);
  // a drop withdraws the tap: a quick reconnect inside the wait must not send it after all
  useEffect(() => {
    if (connected || commitWait.current === null) return;
    clearCommitWait();
    setNote(t("Not sent: the terminal is disconnected."));
  }, [clearCommitWait, connected, t]);
  const awaitCommit = useCallback((current: { timer: ReturnType<typeof setTimeout> | null; deadline: number }) => {
    if (current.timer !== null) clearTimeout(current.timer);
    current.timer = null;
    const left = current.deadline - Date.now();
    if (left <= 0) { commitWait.current = null; setNote(t("Finish the word, then send.")); return; }
    setNote(t("Finishing the word…"));
    current.timer = setTimeout(() => {
      if (commitWait.current !== current) return;
      commitWait.current = null;
      setNote(t("Finish the word, then send."));
    }, left);
  }, [t]);
  const sendTapped = useCallback(() => {
    // only a tap on a live connection waits for the commit: the wait ends with that connection
    if (!composingRef.current || !connected) { clearCommitWait(); send(); return; }
    clearCommitWait();
    const tapped = { timer: null, deadline: Date.now() + COMMIT_WAIT_MS, pressedOn: drops.current };
    commitWait.current = tapped;
    const element = textareaRef.current;
    if (element !== null && document.activeElement === element) {
      element.blur();
      element.focus({ preventScroll: true });
    }
    // committed inside the tap (Chrome, Gboard): compositionend already queued the send, no note
    if (composingRef.current && commitWait.current === tapped) awaitCommit(tapped);
  }, [awaitCommit, clearCommitWait, connected, drops, send]);
  const sendCommitted = useCallback(() => {
    const current = commitWait.current;
    if (current === null) return;
    if (composingRef.current) { awaitCommit(current); return; }
    clearCommitWait();
    setNote(null);
    if ((current.pressedOn !== drops.current || !sendRef.current()) && textRef.current.trim().length > 0) {
      setNote(connectedRef.current ? t("Not sent. Send it again.") : t("Not sent: the terminal is disconnected."));
    }
  }, [awaitCommit, clearCommitWait, drops, t]);
  return { commitWait, sendTapped, sendCommitted };
}

export interface PasteAndSendInput {
  connected: boolean;
  sending: boolean;
  text: string;
  saved: string;
  draftKey: string;
  draftKeyRef: RefObject<string>;
  send: () => boolean;
  secretUp: (() => boolean) | undefined;
  textRef: RefObject<string>;
  caretRef: RefObject<number>;
  setCaret: (caret: number) => void;
  attachmentsRef: RefObject<readonly unknown[]>;
  composingRef: RefObject<boolean>;
  mounted: RefObject<boolean>;
  drops: RefObject<number>;
  connectedRef: RefObject<boolean>;
  setNote: Dispatch<SetStateAction<ComposerNote | null>>;
}

export function usePasteAndSend({
  connected, sending, text, saved, draftKey, draftKeyRef, send, secretUp, textRef, caretRef, setCaret, attachmentsRef, composingRef,
  mounted, drops, connectedRef, setNote,
}: PasteAndSendInput) {
  const t = useT();


  /**
   * Paste and send (#2493): this device's clipboard is read on the press, never the PC's, and its text goes into the
   * empty box and out through Send, so it is queued, refused or kept exactly as a typed message would be. A read that
   * answers after the pane, the connection or the box changed sends nothing; nothing is cut to fit or retried.
   */
  const [pasteReading, setPasteReading] = useState(false);
  const pasteReadingRef = useRef(false);
  /** each change of the box's text: a read that answers after any edit (typed and cleared too) sends nothing */
  const textEdits = useRef({ text, count: 0 });
  if (textEdits.current.text !== text) textEdits.current = { text, count: textEdits.current.count + 1 };
  const pasted = useRef<{ key: string; text: string; pressedOn: number } | null>(null);
  useEffect(() => {
    const waiting = pasted.current;
    if (waiting === null) return;
    pasted.current = null;
    if (waiting.pressedOn === drops.current && waiting.key === draftKey && waiting.text === saved) send();
  }, [draftKey, drops, saved, send]);
  const pasteAndSend = useCallback(() => {
    if (pasteReadingRef.current || composingRef.current) return;
    if (!connected || sending || textRef.current !== "" || attachmentsRef.current.length > 0) return;
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (typeof clipboard?.readText !== "function") { setNote(t("Paste is not available here. Use the keyboard's own paste in the message box.")); return; }
    const key = draftKey;
    const pressedOn = drops.current;
    const editsAt = textEdits.current.count;
    const here = (): boolean => mounted.current && draftKeyRef.current === key;
    pasteReadingRef.current = true;
    setPasteReading(true);
    setNote(null);
    clipboard.readText().then((clip) => {
      if (!here()) return;
      if (clip.trim().length === 0) { setNote(t("Nothing to paste: the clipboard is empty.")); return; }
      if (clip.length > MAX_COMPOSER_CHARS) { setNote(t("The clipboard holds more than a message's {max} characters. Nothing was sent.", { max: formatChars(MAX_COMPOSER_CHARS) })); return; }
      if (!connectedRef.current || drops.current !== pressedOn || composingRef.current || textRef.current !== ""
        || textEdits.current.count !== editsAt || attachmentsRef.current.length > 0 || secretUp?.()) return;
      composerDrafts.refresh(key);
      const stored = composerDrafts.read(key);
      if (stored.text !== "" || stored.sending) return;
      textRef.current = clip;
      caretRef.current = clip.length;
      pasted.current = { key, text: clip, pressedOn };
      composerDrafts.set(key, clip, "replace");
      setCaret(clip.length);
    }, () => {
      if (here()) setNote(t("The clipboard could not be read. Use the keyboard's own paste in the message box."));
    }).finally(() => {
      pasteReadingRef.current = false;
      if (mounted.current) setPasteReading(false);
    });
  }, [connected, draftKey, secretUp, sending, t]);
  return { pasteReading, pasteAndSend };
}

export interface ComposerPasteInput {
  textRef: RefObject<string>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  composingRef: RefObject<boolean>;
  compositionStart: RefObject<number>;
  places: RefObject<Map<number, number>>;
  placed: RefObject<Map<number, PlacedMention>>;
  pastedTexts: RefObject<Map<number, PastedAttachmentNote>>;
  /** the note a paste the box cut keeps through the change event that cut fires */
  pasteCutNote: RefObject<string | null>;
  syncPlaces: (current: string) => void;
  removeAttachment: (attachment: Attachment) => void;
  uploadImages: (incoming: readonly File[], place: number) => readonly Attachment[];
  placeHere: () => number;
  readSelection: () => { start: number; end: number };
  drafted: (value: string) => string;
  setTextAndCaret: (text: string, caret: number) => void;
  setNote: Dispatch<SetStateAction<ComposerNote | null>>;
  attachLongPaste: boolean;
  viewOnly: boolean;
  secretUp: (() => boolean) | undefined;
}

/** A paste into the box: files are attached, a long text as a file when Settings asks, and what the box cuts is said. */
export function useComposerPaste({
  textRef, textareaRef, composingRef, compositionStart, places, placed, pastedTexts, pasteCutNote, syncPlaces, removeAttachment,
  uploadImages, placeHere, readSelection, drafted, setTextAndCaret, setNote, attachLongPaste, viewOnly, secretUp,
}: ComposerPasteInput) {
  const t = useT();

  const pastedTextCount = useRef(0);

  const pasteAttachmentAsText = useCallback((entry: PastedAttachmentNote) => {
    syncPlaces(textRef.current);
    const placedNow = placed.current.get(entry.pastedAttachment.id);
    const pendingPlace = places.current.get(entry.pastedAttachment.id);
    const insertAt = placedNow === undefined ? pendingPlace ?? entry.place
      : removeMention(textRef.current, placedNow, [...placed.current.values()]).edit.start;
    removeAttachment(entry.pastedAttachment);
    const current = textRef.current;
    const at = Math.min(Math.max(0, insertAt), current.length);
    const budget = Math.max(0, MAX_COMPOSER_CHARS - drafted(current).length);
    const over = Math.max(0, entry.text.length - budget);
    const chunk = entry.text.slice(0, budget);
    const next = current.slice(0, at) + chunk + current.slice(at);
    setTextAndCaret(next, at + chunk.length);
    if (over > 0) {
      setNote(t("{count} characters of the paste did not fit: a message holds {max}.", { count: formatChars(over), max: formatChars(MAX_COMPOSER_CHARS) }));
    } else {
      setNote(null);
    }
    textareaRef.current?.focus();
  }, [drafted, removeAttachment, setTextAndCaret, syncPlaces, t]);

  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const box = event.currentTarget;
      const images = Array.from(event.clipboardData.items)
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (images.length > 0) {
        event.preventDefault();
        void uploadImages(images, placeHere());
        return;
      }
      const pasted = event.clipboardData.getData("text");
      if (attachLongPaste && !viewOnly && !secretUp?.() && shouldAttachLongPaste(pasted)) {
        event.preventDefault();
        const selected = readSelection();
        const start = composingRef.current ? compositionStart.current : selected.start;
        const end = composingRef.current ? start : selected.end;
        if (end > start) {
          const current = textRef.current;
          setTextAndCaret(current.slice(0, start) + current.slice(end), start);
        }
        const file = createPastedTextFile(pasted, ++pastedTextCount.current);
        const [attached] = uploadImages([file], start);
        if (attached) {
          const entry: PastedAttachmentNote = {
            pastedAttachment: attached,
            text: pasted,
            place: start,
            lines: countPasteLines(pasted),
            chars: pasted.length,
          };
          pastedTexts.current.set(attached.id, entry);
          setNote(entry);
        }
        return;
      }
      const over = pasteOverflow(box.value, box.selectionStart, box.selectionEnd, pasted, MAX_COMPOSER_CHARS);
      if (over > 0) {
        // the box cuts the paste itself; the change event it fires would clear a note, so this one is kept for it
        const cut = t("{count} characters of the paste did not fit: a message holds {max}.", { count: formatChars(over), max: formatChars(MAX_COMPOSER_CHARS) });
        pasteCutNote.current = cut;
        setNote(cut);
        setTimeout(() => { pasteCutNote.current = null; }, 0);
      }
    },
    [placeHere, readSelection, secretUp, setTextAndCaret, attachLongPaste, t, uploadImages, viewOnly],
  );

  return { pasteAttachmentAsText, onPaste };
}
