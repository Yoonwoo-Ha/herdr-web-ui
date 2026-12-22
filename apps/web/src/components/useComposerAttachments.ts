import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";

import { AttachmentTooLargeError } from "../lib/api.ts";
import { followMention, followPlace, imageMention, insertMentionAt, mentionPlace, mentionWhole, placedMention, removeMention, type PlacedMention, type TextEdit } from "../lib/compose.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { normalizeComposerImageFile } from "../lib/composerImageMime.ts";
import { useT } from "../lib/i18n.ts";
import { imageLabel, labelsUpload, type BoxEdit, type ImageLabels } from "../lib/imageLabels.ts";
import { uploadFailure } from "../lib/userError.ts";
import type { Attachment, ComposerNote, PastedAttachmentNote } from "./ComposerAttachments.tsx";
import type { UploadWait } from "./composerTaps.ts";

const UPLOADS_AT_ONCE = 3;
const ATTACH_LIMIT = 100;
const PREVIEW_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"] as const;

let attachmentSequence = 0;

export function fieldOffset(text: string, offset: number): number {
  return text.slice(0, offset).replace(/\r\n/g, "\n").length;
}

/** What the attachments read and write of the composer that owns the box: its draft, its text and caret, its notes. */
export interface ComposerAttachmentsInput {
  machineId: string;
  draftKey: string;
  images: RefObject<{ key: string; labels: ImageLabels }>;
  drafted: (value: string, from?: string, how?: BoxEdit) => string;
  setText: (value: string | ((previous: string) => string), how?: BoxEdit) => void;
  textRef: RefObject<string>;
  caretRef: RefObject<number>;
  setCaret: (caret: number) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  composingRef: RefObject<boolean>;
  mounted: RefObject<boolean>;
  announce: (text: string) => void;
  setNote: Dispatch<SetStateAction<ComposerNote | null>>;
  readSelection: () => { start: number; end: number; direction?: "forward" | "backward" | "none" };
  onUploadImage: (file: File) => Promise<string>;
  uploadWait: RefObject<UploadWait | null>;
}

/**
 * The message's attached files: their uploads, a few at a time, and the place in the text each one's path goes to,
 * followed through every edit of the box so a tile never claims a path that is gone.
 */
export function useComposerAttachments({
  machineId, draftKey, images, drafted, setText, textRef, caretRef, setCaret, textareaRef, composingRef, mounted, announce, setNote,
  readSelection, onUploadImage, uploadWait,
}: ComposerAttachmentsInput) {
  const t = useT();

  const attachmentsRef = useRef<Attachment[]>([]);
  const attachmentPreviews = useRef(new Map<number, string>());
  const removedAttachments = useRef(new Set<number>());
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const pastedTexts = useRef(new Map<number, PastedAttachmentNote>());

  attachmentsRef.current = attachments;
  /** where each file's path goes, by attachment id (#3216): places in `placesText`, moved with each edit this composer makes */
  const places = useRef(new Map<number, number>());
  const placesText = useRef(textRef.current);
  /** Places from our own untouched restored fill: they hold only while the cleared box stays empty. */
  const orphans = useRef(new Set<number>());
  /** the draft's replacement count (composerDrafts.replacements) the places were last checked against */
  const replacements = composerDrafts.replacements(draftKey);
  const seenReplacements = useRef(replacements);
  /** each placed path, by attachment id: where it is, followed through every edit, so its tile never claims a path that is gone */
  const placed = useRef(new Map<number, PlacedMention>());
  /** the box's selection as last seen: what the next edit typed or pasted over */
  const selection = useRef({ start: caretRef.current, end: caretRef.current });
  /** where an IME composition began: a file pasted or picked during one goes before the syllable being composed */
  const compositionStart = useRef(0);
  /** files detached by an edit in the box, by attachment id: the tile, its path as it was in `before`, the text before that edit, and what is left of the path */
  const erased = useRef(new Map<number, { attachment: Attachment; mention: PlacedMention; before: string; remains: PlacedMention | null }>());
  const releasePreview = useCallback((id: number) => {
    const url = attachmentPreviews.current.get(id);
    if (url) URL.revokeObjectURL(url);
    attachmentPreviews.current.delete(id);
  }, []);
  const forgetErased = useCallback(() => {
    for (const id of erased.current.keys()) releasePreview(id);
    erased.current.clear();
  }, [releasePreview]);
  /** one line for assistive tech per file detached from the message: the tile going is what the screen shows */
  const announceDetached = useCallback((gone: readonly Attachment[]) => {
    if (gone.length > 0) announce(gone.map((item) => t("{name} detached from the message", { name: item.file.name })).join(" "));
  }, [announce, t]);
  /**
   * Files detached because a draft written from elsewhere replaced the one they were picked in
   * (#3216): the file is only detached from this message, and goes into no other draft; with no edit
   * here to undo, it is picked again if wanted
   */
  const takeOut = useCallback((ids: readonly number[]) => {
    if (ids.length === 0) return;
    const gone = attachmentsRef.current.filter((item) => ids.includes(item.id));
    for (const id of ids) {
      placed.current.delete(id);
      places.current.delete(id);
      pastedTexts.current.delete(id);
      removedAttachments.current.add(id);
      releasePreview(id);
    }
    setAttachments((current) => current.filter((item) => !ids.includes(item.id)));
    announceDetached(gone);
  }, [announceDetached, releasePreview]);
  /** an orphaned place lasts only while the box is empty: anything written there is a new draft */
  const settleOrphans = useCallback((next: string) => {
    if (next === "") return;
    for (const id of orphans.current) places.current.delete(id);
    orphans.current.clear();
  }, []);
  /**
   * The box's own edit: the places and placed paths move with it. A path it breaks or takes detaches
   * its file (what is left of the path stays as the user's text, untouched); an edit that brings the
   * text back to what it was (an undo), or the path typed whole again, brings the tile back with it.
   */
  const movePlaces = useCallback((edit: TextEdit, next: string, undo = false) => {
    const labels = images.current.labels;
    const before = placesText.current;
    for (const [id, at] of places.current) places.current.set(id, followPlace(at, edit, next));
    const back: { attachment: Attachment; mention: PlacedMention }[] = [];
    for (const [id, out] of erased.current) {
      const remains = out.remains && followMention(out.remains, edit);
      // an image's label typed again by hand is text: only an undo or redo to a text that showed it (lib/imageLabels.ts) brings the image back
      const path = out.attachment.path ?? "";
      const label = labelsUpload(machineId, path) ? (undo && labels.label(next, path)) || null : undefined;
      // where that text showed it, removed with the spaces the box put around it
      if (label) back.push({ attachment: out.attachment, mention: { ...out.mention, start: label.start, end: label.end } });
      else if (label === null) { erased.current.set(id, { ...out, remains }); continue; }
      else if (next === out.before) back.push({ attachment: out.attachment, mention: out.mention });
      else if (remains && mentionWhole(next, remains)) back.push({ attachment: out.attachment, mention: remains });
      else { erased.current.set(id, { ...out, remains }); continue; }
      erased.current.delete(id);
    }
    const broken: Attachment[] = [];
    for (const [id, mention] of placed.current) {
      const moved = followMention(mention, edit);
      if (moved !== null && mentionWhole(next, moved)) { placed.current.set(id, moved); continue; }
      placed.current.delete(id);
      const attachment = attachmentsRef.current.find((item) => item.id === id);
      if (!attachment) continue;
      erased.current.set(id, { attachment, mention, before, remains: moved });
      broken.push(attachment);
    }
    for (const { attachment, mention } of back) placed.current.set(attachment.id, mention);
    if (broken.length > 0 || back.length > 0) {
      setAttachments((current) => [...current.filter((item) => !broken.includes(item)), ...back.map(({ attachment }) => ({ ...attachment, state: "ready" as const }))].sort((a, b) => a.id - b.id));
    }
    announceDetached(broken);
    if (back.length > 0) announce(back.map(({ attachment }) => t("{name} attached", { name: attachment.file.name })).join(" "));
    settleOrphans(next);
    placesText.current = next;
  }, [announce, announceDetached, machineId, settleOrphans, t]);
  /**
   * The draft replaced by a write that is not this box's own edit (another tab, a restored send): no
   * place or placed path points into it any more. Only withdrawing our own untouched restored fill
   * leaves waiting files at the start, and only until the user begins a new draft.
   */
  const dropPlaces = useCallback((next: string, clearedFill = false) => {
    forgetErased();
    takeOut([...placed.current.keys()]);
    // with nothing left to undo, a label whose image the new draft lacks, typed again, is text
    images.current.labels.keepOnly(drafted(next));
    if (clearedFill) for (const id of places.current.keys()) { places.current.set(id, 0); orphans.current.add(id); }
    else { places.current.clear(); orphans.current.clear(); }
    placesText.current = next;
  }, [drafted, forgetErased, takeOut]);
  /**
   * Brings the places up to `current`, the draft as written: the draft store says by its replacement
   * count whether a write from elsewhere replaced it (composerDrafts.replacements); the only other
   * writes are appends after it (a quote, a recovered message), which leave every place where it is.
   */
  const syncPlaces = useCallback((current: string) => {
    const replaced = composerDrafts.replacements(draftKey);
    if (replaced !== seenReplacements.current) {
      seenReplacements.current = replaced;
      dropPlaces(current);
      return;
    }
    if (current === placesText.current) return;
    settleOrphans(current);
    placesText.current = current;
  }, [draftKey, dropPlaces, settleOrphans]);

  // an upload finishes while the user may be typing: its mention goes where it was pasted, picked or
  // dropped (insertMentionAt), and the caret and selection only move along with the text they sit in,
  // without taking focus; a selection that ends at the place keeps its end before the path, so typing
  // over it never deletes the path
  const insertMention = useCallback((next: { text: string; at: number; length: number }, selected: ReturnType<typeof readSelection>): void => {
    const moved = (position: number) => (position >= next.at ? position + next.length : position);
    const start = moved(selected.start);
    const end = selected.start < selected.end && selected.end === next.at ? selected.end : moved(selected.end);
    if (uploadWait.current?.text === textRef.current) uploadWait.current.text = next.text;
    textRef.current = next.text;
    placesText.current = next.text;
    caretRef.current = start;
    const fieldStart = fieldOffset(next.text, start), fieldEnd = fieldOffset(next.text, end);
    selection.current = { start: fieldStart, end: fieldEnd };
    flushSync(() => {
      setText(next.text);
      setCaret(start);
    });
    textareaRef.current?.setSelectionRange(fieldStart, fieldEnd, selected.direction);
  }, []);

  const uploadQueue = useRef<Attachment[]>([]);
  const uploadsRunning = useRef(0);
  const waitingMentions = useRef<{ id: number; path: string; name: string }[]>([]);
  /** the attachments whose upload has not finished: one picked after them waits, so labels number in pick order */
  const unfinished = useRef(new Set<number>());
  const placeWaitingMentions = useCallback(() => {
    if (waitingMentions.current.length === 0) return;
    syncPlaces(textRef.current);
    // a finished upload whose draft was replaced has no place left: it is detached now, not after
    // whatever the new text waits for (a lone /command, a composition), which would hold Send meanwhile
    const placeless = waitingMentions.current.filter(({ id }) => !places.current.has(id) && !removedAttachments.current.has(id)).map(({ id }) => id);
    if (placeless.length > 0) {
      waitingMentions.current = waitingMentions.current.filter(({ id }) => !placeless.includes(id));
      takeOut(placeless);
    }
    if (composingRef.current || /^\/\S*$/u.test(textRef.current)) return;
    const waiting = waitingMentions.current.sort((a, b) => a.id - b.id);
    waitingMentions.current = [];
    const attached: string[] = [];
    for (const [index, { id, path, name }] of waiting.entries()) {
      if (removedAttachments.current.has(id)) continue;
      // the box shows an image as its label, and the message sends its path (lib/imageLabels.ts); another file goes in as its path
      const labelled = labelsUpload(machineId, path);
      // only a label waits for the uploads picked before it, so labels number in pick order; a path goes in at once
      if (labelled && [...unfinished.current].some((other) => other < id && !removedAttachments.current.has(other))) {
        waitingMentions.current.push(...waiting.slice(index));
        break;
      }
      const place = places.current.get(id);
      const n = labelled ? images.current.labels.next(drafted(textRef.current)) : 0;
      const mention = labelled ? `${imageLabel(n)} ` : imageMention(path);
      /** where this path went in, once it went in */
      let inserted: PlacedMention | undefined;
      // no place: the draft it was pasted in was written over from elsewhere (syncPlaces), and the
      // file stays attached without its path going into the new one
      if (place !== undefined) {
        const selected = readSelection();
        const text = textRef.current;
        const landing = (place: number): number => {
          let at = mentionPlace(text, place);
          if (selected.start < at && at < selected.end) {
            at = selected.start;
            while (at > 0 && /\S/u.test(text[at - 1]!)) at--;
            at = mentionPlace(text, at);
          }
          for (const other of placed.current.values()) if (other.start < at && at < other.end) at = other.start;
          if (selected.start < at && at < selected.end) {
            // The leading /command or an existing path rules out the left edge. Use the right one.
            at = selected.end;
            for (const other of placed.current.values()) if (other.start < at && at < other.end) at = other.end;
            while (/\S/u.test(text[at] ?? " ")) at++;
          }
          return at;
        };
        const next = insertMentionAt(text, mention, landing(place), drafted(text).length - text.length + imageMention(path).length - mention.length);
        // no room for the whole path: this attachment and the ones picked after it stay waiting, in
        // their order, Send stays off, and the next edit of the text tries again (the effect below);
        // a cut path would name a file that is not there, so the tile says how much to cut instead
        if (next.missing !== undefined) {
          const missing = next.missing;
          waitingMentions.current.push(...waiting.slice(index));
          setAttachments((current) => current.map((item) => (item.id === id ? { ...item, state: "no-room", missing } : item)));
          break;
        }
        // the other places move with it; one that lands at the same place (after a leading /command,
        // or at the front of a placed path it is inside) goes after it when picked after it, so a batch
        // keeps its order
        places.current.delete(id);
        orphans.current.delete(id);
        for (const [other, at] of places.current) {
          const lands = landing(at);
          places.current.set(other, lands === next.at ? lands + (other > id ? next.length : 0) : at + (at >= next.at ? next.length : 0));
        }
        const shift: TextEdit = { start: next.at, removed: 0, inserted: next.length };
        for (const [other, earlier] of placed.current) {
          const moved = followMention(earlier, shift);
          if (moved !== null) placed.current.set(other, moved);
        }
        inserted = placedMention(next, mention);
        if (labelled) images.current.labels.place(text, next.text, inserted, path, n);
        insertMention(next, selected);
        placed.current.set(id, inserted);
      }
      // no place: the draft it was picked in was replaced from elsewhere, and it goes into no other one
      if (inserted === undefined) { takeOut([id]); continue; }
      setAttachments((current) => current.map((item) => (item.id === id ? { ...item, path, state: "ready" } : item)));
      attached.push(t("{name} attached", { name }));
    }
    if (attached.length > 0) announce(attached.join(" "));
  }, [announce, drafted, insertMention, machineId, readSelection, syncPlaces, t, takeOut]);

  const pumpUploads = useCallback(() => {
    while (mounted.current && uploadsRunning.current < UPLOADS_AT_ONCE && uploadQueue.current.length > 0) {
      const attachment = uploadQueue.current.shift()!;
      if (removedAttachments.current.has(attachment.id)) continue;
      uploadsRunning.current += 1;
      void normalizeComposerImageFile(attachment.file)
        .then((preview) => {
          if (!mounted.current || removedAttachments.current.has(attachment.id)) return;
          if (preview !== attachment.file && !attachmentPreviews.current.has(attachment.id)) {
            const previewUrl = URL.createObjectURL(preview);
            attachmentPreviews.current.set(attachment.id, previewUrl);
            setAttachments((current) => current.map((item) => item.id === attachment.id ? { ...item, previewUrl } : item));
          }
          // If JPEG preparation fails, it must still have the original file and type.
          return onUploadImage(preview.type === "image/jpeg" ? attachment.file : preview);
        })
        .then(
          (path) => {
            unfinished.current.delete(attachment.id);
            if (path === undefined || !mounted.current || removedAttachments.current.has(attachment.id)) return;
            waitingMentions.current.push({ id: attachment.id, path, name: attachment.file.name });
            placeWaitingMentions();
          },
          (error: unknown) => {
            if (!mounted.current || removedAttachments.current.has(attachment.id)) return;
            setAttachments((current) =>
              current.map((item) => (item.id === attachment.id ? { ...item, state: "error" } : item)),
            );
            const pastedFallback = pastedTexts.current.get(attachment.id);
            if (error instanceof AttachmentTooLargeError) {
              const message = attachment.leftOut ? `${error.message} ${attachment.leftOut}` : error.message;
              setNote(pastedFallback !== undefined ? { attachment, message, pastedFallback } : message);
              return;
            }
            const failure = uploadFailure(error);
            setNote(pastedFallback !== undefined ? { attachment, failure, pastedFallback } : { attachment, failure });
          },
        )
        .finally(() => {
          uploadsRunning.current -= 1;
          // a failed upload holds back no file picked after it
          if (unfinished.current.delete(attachment.id) && mounted.current) placeWaitingMentions();
          pumpUploads();
        });
    }
  }, [onUploadImage, placeWaitingMentions]);

  /** where a paste or pick is made: the caret or the selection's start, or where an IME composition still in progress began */
  const placeHere = useCallback(() => (composingRef.current ? compositionStart.current : readSelection().start), [readSelection]);

  /** `place`: where in the text the paste, pick or drop was made, which its paths go to */
  const uploadImages = useCallback(
    (incoming: readonly File[], place: number): readonly Attachment[] => {
      const images = incoming.slice(0, ATTACH_LIMIT);
      if (images.length === 0) return [];

      const leftOut = images.length < incoming.length
        ? t("Only the first {count} of {total} files were taken.", { count: images.length, total: incoming.length })
        : null;
      const added = images.map<Attachment>((file) => {
        const id = ++attachmentSequence;
        const previewUrl = (PREVIEW_TYPES as readonly string[]).includes(file.type) ? URL.createObjectURL(file) : "";
        if (previewUrl) attachmentPreviews.current.set(id, previewUrl);
        return {
          id,
          file,
          previewUrl,
          path: null,
          state: "uploading",
          leftOut,
        };
      });
      syncPlaces(textRef.current);
      for (const { id } of added) { places.current.set(id, place); unfinished.current.add(id); }
      setAttachments((current) => [...current, ...added]);
      setNote(leftOut);
      uploadQueue.current.push(...added);
      pumpUploads();
      return added;
    },
    [pumpUploads, syncPlaces, t],
  );

  const retryUpload = useCallback((attachment: Attachment) => {
    setNote(pastedTexts.current.get(attachment.id) ?? null);
    setAttachments((current) => current.map((item) => (item.id === attachment.id ? { ...item, state: "uploading" } : item)));
    unfinished.current.add(attachment.id);
    uploadQueue.current.push(attachment);
    pumpUploads();
  }, [pumpUploads]);

  const removeAttachment = useCallback((attachment: Attachment) => {
    syncPlaces(textRef.current);
    // only the path this upload put in, where it is now: a copy the user typed stays
    const inserted = placed.current.get(attachment.id);
    removedAttachments.current.add(attachment.id);
    places.current.delete(attachment.id);
    placed.current.delete(attachment.id);
    pastedTexts.current.delete(attachment.id);
    releasePreview(attachment.id);
    setAttachments((current) => current.filter((item) => item.id !== attachment.id));
    setNote((current) => typeof current === "object" && current !== null
      && ((("failure" in current || "message" in current) && current.attachment.id === attachment.id) || ("pastedAttachment" in current && current.pastedAttachment.id === attachment.id))
      ? null : current);
    if (inserted) {
      setText((current) => {
        const { text: next, edit } = removeMention(current, inserted, [...placed.current.values()]);
        movePlaces(edit, next);
        textRef.current = next;
        caretRef.current = Math.min(caretRef.current, next.length);
        return next;
      });
    } else {
      // removing a path that had no room leaves the text as it was, so the paths waiting behind it
      // would wait for the next edit: try them now
      placeWaitingMentions();
    }
    // its label, typed again, is text: only after the write above, which still reads the draft with it
    const path = attachmentsRef.current.find((item) => item.id === attachment.id)?.path ?? attachment.path;
    if (path !== null) images.current.labels.forget(path);
  }, [movePlaces, placeWaitingMentions, releasePreview, setText, syncPlaces]);

  return {
    attachments, setAttachments, attachmentsRef, attachmentPreviews, pastedTexts,
    places, placesText, placed, erased, selection, compositionStart, replacements, seenReplacements,
    releasePreview, forgetErased, movePlaces, dropPlaces, syncPlaces, uploadQueue, waitingMentions,
    placeWaitingMentions, placeHere, uploadImages, retryUpload, removeAttachment,
  };
}
