import { FileText, TriangleAlert } from "lucide-react";

import { formatChars } from "../lib/composerLength.ts";
import { useT } from "../lib/i18n.ts";
import { failureReason, offersRetry } from "../lib/userError.ts";
import type { Attachment, ComposerNote, PastedAttachmentNote } from "./ComposerAttachments.tsx";
import { COMPOSER_NOTE_ACTION_CLS, COMPOSER_NOTE_BASE_CLS } from "./composerClasses.ts";
import { isUploadWaitNote } from "./composerTaps.ts";

export interface ComposerNoteLineProps {
  note: ComposerNote | null;
  attachments: readonly Attachment[];
  connected: boolean;
  sending: boolean;
  /** Send is off for the message in the box: what disables Send anyway and Clear it and send */
  cannotSend: boolean;
  onRetry: (attachment: Attachment) => void;
  onPasteAsText: (entry: PastedAttachmentNote) => void;
  onSendDraft: (draft: string) => void;
  /** `clearDraft` and `sendAnyway` as Composer's send takes them */
  onSendOver: (clearDraft?: string, sendAnyway?: boolean) => void;
  /** Send it on a withheld note: Enter, only while Claude Code's box holds exactly the message */
  onSendWithheld: (message: string) => void;
  /** Take it back on a withheld note: Claude Code's box cleared, the message kept here */
  onTakeBack: (message: string) => void;
  onCancelUploadWait: () => void;
}

/** Why the message in the box did not go: on the box's top edge, read with it, its one way on beside it. */
export function ComposerNoteLine({ note, attachments, connected, sending, cannotSend, onRetry, onPasteAsText, onSendDraft, onSendOver, onSendWithheld, onTakeBack, onCancelUploadWait }: ComposerNoteLineProps) {
  const t = useT();
  const failed = note !== null && typeof note === "object" && "failure" in note ? note : null;
  const pastedNote = note !== null && typeof note === "object" && "pastedAttachment" in note ? note : null;
  const pastedTile = pastedNote === null ? undefined : attachments.find(({ id }) => id === pastedNote.pastedAttachment.id);
  const pastedFallback = failed?.pastedFallback;
  const failedReason = failed === null ? null : failureReason(failed.failure);
  const shownDetail = failed === null ? null
    : failed.failure.cause !== null || (failed.failure.detail !== null && failedReason !== failed.failure.detail)
      ? failed.failure.detail
      : null;
  const noteLine = note === null ? null : typeof note === "string" ? note : isUploadWaitNote(note) ? t("Sends when the upload finishes.") : "failure" in note
    ? [failedReason === null ? t("{name} could not be attached", { name: note.attachment.file.name }) : t("{name} could not be attached: {reason}", { name: note.attachment.file.name, reason: failedReason }), note.attachment.leftOut].filter((part) => part !== null).join(" ")
    : "message" in note ? note.message
    : "pastedAttachment" in note
      ? pastedTile === undefined ? null
        : pastedTile.state === "uploading" ? t("Uploading file…")
        : note.lines === 1
          ? t("Attached 1 line ({chars} chars) as {name}.", { chars: formatChars(note.chars), name: pastedTile.file.name })
          : t("Attached {lines} lines ({chars} chars) as {name}.", { lines: formatChars(note.lines), chars: formatChars(note.chars), name: pastedTile.file.name })
    : note.note;
  if (note === null || noteLine === null) return null;
  const isInfo = pastedNote !== null || isUploadWaitNote(note);
  const iconCls = `composer-note-icon flex-none w-[var(--icon-size-md)] h-[var(--icon-size-md)] ${isInfo ? "text-accent" : "text-status-blocked"}`;
  return (
    <div
      className={`${COMPOSER_NOTE_BASE_CLS} ${isInfo ? "is-info bg-surface-frame-panel border [border-width:var(--hairline)] border-border-hairline shadow-highlight" : "bg-danger-tint border [border-width:var(--hairline)] border-[color-mix(in_srgb,var(--status-blocked)_35%,transparent)]"}`}
      role={isInfo ? "status" : "alert"}
    >
      {isInfo ? <FileText className={iconCls} aria-hidden="true" /> : <TriangleAlert className={iconCls} aria-hidden="true" />}
      <div className="composer-note-text flex-[1_1_12rem] min-w-0 [overflow-wrap:anywhere] whitespace-pre-line">
        {noteLine}
        {failed !== null && (failed.failure.advice !== null || shownDetail !== null) && <details className="composer-note-details whitespace-normal mt-[var(--space-1)] text-text-dim text-xs">
          <summary className="relative inline-block cursor-pointer">{t("Details")}</summary>
          {failed.failure.advice !== null && <p className="mt-[var(--space-1)] mb-0">{failed.failure.advice}</p>}
          {shownDetail !== null && <code className="block mt-[var(--space-1)]">{shownDetail}</code>}
        </details>}
      </div>
      {/* the draft named above, never what has replaced it since: the server checks; a box it could
          not tell empty, sent over only in the same Claude terminal the refusal was for */}
      {typeof note === "object" && (isUploadWaitNote(note)
        ? <button type="button" className={COMPOSER_NOTE_ACTION_CLS} onClick={onCancelUploadWait}>{t("Cancel")}</button>
        : "failure" in note
        ? (offersRetry(note.failure) || pastedFallback !== undefined) && <div className="composer-note-actions flex gap-[var(--space-2)] ml-auto">
          {offersRetry(note.failure) && <button type="button" className={COMPOSER_NOTE_ACTION_CLS} disabled={!connected} onClick={() => onRetry(note.attachment)}>{t("Try again")}</button>}
          {pastedFallback !== undefined && <button type="button" className={COMPOSER_NOTE_ACTION_CLS} onClick={() => onPasteAsText(pastedFallback)}>{t("Paste as text")}</button>}
        </div>
        : "message" in note
          ? <button type="button" className={COMPOSER_NOTE_ACTION_CLS} onClick={() => onPasteAsText(note.pastedFallback)}>{t("Paste as text")}</button>
        : "pastedAttachment" in note
          ? <button type="button" className={COMPOSER_NOTE_ACTION_CLS} onClick={() => onPasteAsText(note)}>{t("Paste as text")}</button>
        : "withheld" in note
          ? <div className="composer-note-actions flex gap-[var(--space-2)] ml-auto">
            <button type="button" className={COMPOSER_NOTE_ACTION_CLS} disabled={!connected || sending} onClick={() => onSendWithheld(note.withheld)}>{t("Send it")}</button>
            <button type="button" className={COMPOSER_NOTE_ACTION_CLS} disabled={!connected || sending} onClick={() => onTakeBack(note.withheld)}>{t("Take it back")}</button>
          </div>
        : <div className="composer-note-actions flex gap-[var(--space-2)] ml-auto">
          {"draft" in note && <button type="button" className={COMPOSER_NOTE_ACTION_CLS} disabled={!connected || sending} onClick={() => onSendDraft(note.draft)}>{t("Send it")}</button>}
          <button type="button" className={COMPOSER_NOTE_ACTION_CLS} disabled={cannotSend}
            onClick={() => "draft" in note ? onSendOver(note.draft) : onSendOver(undefined, true)}>{"draft" in note ? t("Clear it and send") : t("Send anyway")}</button>
        </div>)}
    </div>
  );
}
