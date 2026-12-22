import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type Dispatch, type RefObject, type SetStateAction } from "react";

import { fieldText, MAX_COMPOSER_CHARS, removeMention, type PlacedMention } from "../lib/compose.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { formatChars, pasteOverflow } from "../lib/composerLength.ts";
import { countPasteLines, createPastedTextFile, keptOfInsertion, shouldAttachLongPaste } from "../lib/composerLongPaste.ts";
import { useT } from "../lib/i18n.ts";
import { trackAcceptSwipe, type SwipeMove, type SwipeVerdict } from "../lib/swipeAccept.ts";
import type { Attachment, ComposerNote, PastedAttachmentNote, UploadWaitNote } from "./ComposerAttachments.tsx";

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

/** What Send was pressed on while its files upload. `text` follows the paths those uploads put in, and nothing else. */
export interface UploadWait {
  text: string;
  readonly draftKey: string;
  /** composerDrafts.replacements: a write from elsewhere, though of the same text, took the files out of it */
  readonly replacements: number;
  readonly pressedOn: number;
  /** the question card open then, which the message answers; one opened or answered since would make it another message */
  readonly card: string | null;
  readonly comments: string;
  readonly attachments: readonly number[];
  readonly uploads: readonly number[];
  readonly now: boolean;
  readonly hold: boolean;
}

export const isUploadWaitNote = (note: ComposerNote | null): note is UploadWaitNote =>
  note !== null && typeof note === "object" && "sendsAfterUpload" in note;

export interface UploadWaitInput {
  wait: RefObject<UploadWait | null>;
  text: string;
  draftKey: string;
  replacements: number;
  drops: RefObject<number>;
  connected: boolean;
  card: string | null;
  comments: string;
  attachments: readonly Attachment[];
  note: ComposerNote | null;
  sendRef: RefObject<(clearDraft?: string, sendAnyway?: boolean, now?: boolean, hold?: boolean) => boolean>;
  setNote: Dispatch<SetStateAction<ComposerNote | null>>;
}

/** Send pressed while files upload: the message goes once, when they are all in, and only as it was pressed. */
export function useUploadWait({ wait, text, draftKey, replacements, drops, connected, card, comments, attachments, note, sendRef, setNote }: UploadWaitInput) {
  const t = useT();
  const end = useCallback((next: (note: UploadWaitNote) => ComposerNote | null) => {
    wait.current = null;
    setNote((note) => isUploadWaitNote(note) ? next(note) : note);
  }, [setNote, wait]);
  const cancelUploadWait = useCallback(() => end((note) => note.before), [end]);
  // every render: the text, the files, the connection and the Codex conversation can each end the wait
  useEffect(() => {
    const pressed = wait.current;
    if (pressed === null) return;
    if (pressed.draftKey !== draftKey) { end(() => null); return; }
    if (!connected) { end(() => t("Not sent: the terminal is disconnected.")); return; }
    const uploads = attachments.filter(({ id }) => pressed.uploads.includes(id));
    // the failed upload's own note, or the count of characters over, says why
    if (uploads.some(({ state }) => state === "error" || state === "no-room")) { end(() => null); return; }
    if (pressed.pressedOn !== drops.current || pressed.text !== text || pressed.replacements !== replacements || pressed.card !== card || pressed.comments !== comments
      || attachments.length !== pressed.attachments.length || !attachments.every(({ id }) => pressed.attachments.includes(id))) {
      end(() => t("Not sent. Send it again."));
      return;
    }
    if (attachments.some(({ state }) => state === "uploading")) return;
    end(() => null);
    // a note from before this send says nothing of it; one the send itself set does
    if (!sendRef.current(undefined, false, pressed.now, pressed.hold)) setNote((current) => current === null || current === note ? t("Not sent. Send it again.") : current);
  });
  return cancelUploadWait;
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
  composingPrefix: RefObject<string>;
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

/**
 * A long text a phone keyboard put in at once (its clipboard panel or the chip over its keys), which no paste
 * event announces: the native insertText whose data is the whole text, read before the box clips it to its length.
 * Where that insertion could not be cancelled, the change it made is taken back on the next input, if it is that one.
 */
interface KeyboardInsert { data: string; start: number; end: number; before: string }

/** A paste into the box: files are attached, a long text as a file when Settings asks, and what the box cuts is said. */
export function useComposerPaste({
  textRef, textareaRef, composingRef, composingPrefix, compositionStart, places, placed, pastedTexts, pasteCutNote, syncPlaces, removeAttachment,
  uploadImages, placeHere, readSelection, drafted, setTextAndCaret, setNote, attachLongPaste, viewOnly, secretUp,
}: ComposerPasteInput) {
  const t = useT();

  const pastedTextCount = useRef(0);
  const keyboardInsert = useRef<KeyboardInsert | null>(null);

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

  const attachesLong = useCallback((text: string) => attachLongPaste && !viewOnly && !secretUp?.() && shouldAttachLongPaste(text),
    [attachLongPaste, secretUp, viewOnly]);

  /** `text` attached as a file where the draft's `start`..`end` stood (that selection dropped), with Paste as text */
  const attachLongText = useCallback((text: string, start: number, end: number) => {
    if (end > start) {
      const current = textRef.current;
      setTextAndCaret(current.slice(0, start) + current.slice(end), start);
    }
    const file = createPastedTextFile(text, ++pastedTextCount.current);
    const [attached] = uploadImages([file], start);
    if (!attached) return;
    const entry: PastedAttachmentNote = { pastedAttachment: attached, text, place: start, lines: countPasteLines(text), chars: text.length };
    pastedTexts.current.set(attached.id, entry);
    setNote(entry);
  }, [setNote, setTextAndCaret, uploadImages]);

  /**
   * The box's native beforeinput. Only an insertText outside a composition counts: a paste, a drop, autocorrect,
   * undo and redo come with their own inputType, Korean and dictation compose, and the composer's own fills (a restored
   * draft, a dictation it writes, Paste as text) send no input event at all.
   */
  const onBeforeInput = useCallback((event: InputEvent) => {
    keyboardInsert.current = null;
    if (event.inputType !== "insertText" || event.isComposing || composingRef.current || event.data === null || !attachesLong(event.data)) return;
    const box = event.currentTarget as HTMLTextAreaElement;
    const { start, end } = readSelection();
    if (event.cancelable) event.preventDefault();
    // a box with no room keeps none of it and sends no input event after: nothing to take back, attached now
    const kept = box.maxLength < 0 ? event.data : keptOfInsertion(fieldText(event.data), box.maxLength - (box.value.length - (box.selectionEnd - box.selectionStart)));
    if (event.cancelable || kept === "") {
      attachLongText(event.data, start, end);
      return;
    }
    keyboardInsert.current = { data: event.data, start, end, before: textRef.current };
  }, [attachLongText, attachesLong, readSelection]);

  /**
   * The input after an insertText that could not be cancelled. Where the box changed by exactly that text, whole
   * or as the box keeps it in the room its length left (keptOfInsertion), the change is taken back and the whole text
   * attached, as onBeforeInput would have; any other change is left to the box. Taken by the next input whatever it is,
   * so it never waits for a later one: the input and change events of one edit attach it once.
   */
  const takeKeyboardInsert = useCallback((element: HTMLTextAreaElement): boolean => {
    const insert = keyboardInsert.current;
    keyboardInsert.current = null;
    if (insert === null || textRef.current !== insert.before) return false;
    const head = fieldText(insert.before.slice(0, insert.start));
    const tail = fieldText(insert.before.slice(insert.end));
    const whole = fieldText(insert.data);
    const { value } = element;
    if (value.length <= head.length + tail.length || !value.startsWith(head) || !value.endsWith(tail)) return false;
    const put = value.slice(head.length, value.length - tail.length);
    if (put !== whole && (element.maxLength < 0 || put !== keptOfInsertion(whole, element.maxLength - head.length - tail.length))) return false;
    element.value = fieldText(insert.before);
    element.setSelectionRange(head.length, head.length + fieldText(insert.before.slice(insert.start, insert.end)).length);
    attachLongText(insert.data, insert.start, insert.end);
    return true;
  }, [attachLongText]);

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
      keyboardInsert.current = null;
      const pasted = event.clipboardData.getData("text");
      if (attachesLong(pasted)) {
        event.preventDefault();
        const selected = readSelection();
        const start = composingRef.current ? compositionStart.current : selected.start;
        attachLongText(pasted, start, composingRef.current ? start : selected.end);
        return;
      }
      const prefix = composingPrefix.current;
      const hasPrefix = prefix.length > 0 && box.value.startsWith(prefix);
      const pasteValue = hasPrefix ? box.value.slice(prefix.length) : box.value;
      const pasteStart = hasPrefix ? Math.max(0, box.selectionStart - prefix.length) : box.selectionStart;
      const pasteEnd = hasPrefix ? Math.max(0, box.selectionEnd - prefix.length) : box.selectionEnd;
      const over = pasteOverflow(pasteValue, pasteStart, pasteEnd, pasted, MAX_COMPOSER_CHARS);
      if (over > 0) {
        // the box cuts the paste itself; the change event it fires would clear a note, so this one is kept for it
        const cut = t("{count} characters of the paste did not fit: a message holds {max}.", { count: formatChars(over), max: formatChars(MAX_COMPOSER_CHARS) });
        pasteCutNote.current = cut;
        setNote(cut);
        setTimeout(() => { pasteCutNote.current = null; }, 0);
      }
    },
    [attachLongText, attachesLong, placeHere, readSelection, t, uploadImages],
  );

  return { pasteAttachmentAsText, onPaste, onBeforeInput, takeKeyboardInsert };
}
