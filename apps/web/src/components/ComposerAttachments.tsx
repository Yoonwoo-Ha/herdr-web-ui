import { FileText, TriangleAlert, X } from "lucide-react";

import type { DraftRefusal } from "../lib/compose.ts";
import { useT } from "../lib/i18n.ts";
import type { UserFailure } from "../lib/userError.ts";
import { cn } from "./ui/cn.ts";

export type Attachment = {
  id: number;
  file: File;
  previewUrl: string;
  path: string | null;
  state: "uploading" | "ready" | "error" | "no-room";
  missing?: number;
  leftOut: string | null;
};

export type PastedAttachmentNote = { readonly pastedAttachment: Attachment; readonly text: string; readonly place: number; readonly lines: number; readonly chars: number };
export type UploadFailure = { attachment: Attachment; failure: UserFailure; readonly pastedFallback?: PastedAttachmentNote };
export type TooLargePasteNote = { readonly attachment: Attachment; readonly message: string; readonly pastedFallback: PastedAttachmentNote };
/** Send was pressed while files upload; `before` is the note it took the place of */
export type UploadWaitNote = { readonly sendsAfterUpload: true; readonly before: ComposerNote | null };
export type ComposerNote = string | DraftRefusal | UploadFailure | TooLargePasteNote | PastedAttachmentNote | UploadWaitNote;

/** The files attached to the message, one tile each: its preview or name, how its upload stands, and its remove button. */
export function AttachmentTiles({ attachments, onPreview, onRemove }: {
  attachments: readonly Attachment[];
  onPreview: (id: number) => void;
  onRemove: (attachment: Attachment) => void;
}) {
  const t = useT();
  return (
    <div className="composer-attachments [grid-area:attachments] flex items-end gap-[var(--space-2)] pt-[var(--space-3)] px-[var(--space-4)] pb-0 [@media(max-width:480px)]:px-[var(--space-3)] overflow-x-auto" aria-label={t("Attached files")}>
      {attachments.map((attachment) => {
        const ready = attachment.state === "ready";
        const isImage = Boolean(attachment.previewUrl);
        const isFailed = attachment.state === "error" || attachment.state === "no-room";
        const attachedWord = t("Attached");
        return (
          <div
            className={cn(
              `composer-attachment is-${attachment.state}`,
              "relative flex-none overflow-visible rounded-lg bg-elevated transition-[border-color] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none",
              isImage
                ? "[--attachment-image-h:calc(var(--touch-target)+var(--control-h))] [--attachment-image-max:calc(3*var(--touch-target))] w-auto min-w-[var(--attachment-image-h)] max-w-[var(--attachment-image-max)] h-[var(--attachment-image-h)]"
                : "w-[calc(var(--control-h)*2)] h-[calc(var(--control-h)*2)]",
              isFailed
                ? "[border:var(--hairline)_solid_var(--status-blocked)]"
                : cn("[border:var(--hairline)_solid_var(--border)]", isImage && "hover:border-border-strong"),
            )}
            data-kind={isImage ? "image" : "file"}
            key={attachment.id}
          >
            {isImage ? (
              <button
                type="button"
                className="composer-attachment-preview flex items-center justify-center w-full h-full p-0 border-0 [border-radius:inherit] bg-transparent overflow-hidden cursor-zoom-in touch-manipulation focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--space-1))]"
                aria-label={ready
                  ? `${t("Preview {file}", { file: attachment.file.name })} (${attachedWord})`
                  : t("Preview {file}", { file: attachment.file.name })}
                title={ready ? `${attachment.file.name} · ${attachedWord}` : attachment.file.name}
                onClick={() => onPreview(attachment.id)}
              >
                <img
                  className="block w-auto min-w-full max-w-[var(--attachment-image-max)] h-[calc(var(--attachment-image-h)-2*var(--hairline))] [border-radius:inherit] object-cover"
                  src={attachment.previewUrl}
                  alt={attachment.file.name}
                />
              </button>
            ) : (
              <span
                className={`composer-attachment-file w-full h-full flex flex-col items-center justify-center gap-[var(--space-1)] overflow-hidden text-text-dim text-meta leading-[var(--lh-tight)] text-center [&_svg]:flex-none [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] ${
                  ready
                    ? "p-[var(--space-1)]"
                    : "pt-[var(--space-1)] px-[var(--space-1)] pb-[calc(var(--space-1)+var(--fs-meta)*1.5)]"
                }`}
                title={ready ? `${attachment.file.name} · ${attachedWord}` : attachment.file.name}
                aria-label={ready ? `${attachment.file.name} (${attachedWord})` : attachment.file.name}
              >
                <FileText aria-hidden="true" />
                <span className="max-w-full overflow-hidden text-ellipsis whitespace-nowrap">{attachment.file.name}</span>
              </span>
            )}
            {!ready && (
              <span
                className={`composer-attachment-state absolute inset-x-[var(--space-1)] bottom-[var(--space-1)] py-[var(--hairline)] px-[var(--space-1)] overflow-hidden rounded-pill bg-panel text-2xs leading-[var(--lh-tight)] text-center text-ellipsis whitespace-nowrap pointer-events-none ${
                  attachment.state === "error"
                    ? "inline-flex items-center justify-center text-status-blocked [&_svg]:w-[var(--fs-xs)] [&_svg]:h-[var(--fs-xs)]"
                    : attachment.state === "no-room"
                      ? "inline-flex items-center justify-center text-notice [&_svg]:w-[var(--fs-xs)] [&_svg]:h-[var(--fs-xs)]"
                      : "text-text-strong"
                }`}
              >
                {/* a tile that failed or has no room shows the glyph alone: the line above or below the box
                    already says what happened, once */}
                {attachment.state === "no-room" || attachment.state === "error"
                  ? <><TriangleAlert aria-hidden="true" /><span className="visually-hidden">{t(attachment.state === "error" ? "Failed" : "No room")}</span></>
                  : t("Uploading")}
              </span>
            )}
            <button
              type="button"
              className="composer-attachment-remove absolute -top-[var(--space-2)] -right-[var(--space-2)] inline-flex items-center justify-center flex-none w-[var(--chip-h)] h-[var(--chip-h)] p-0 bg-panel [border:var(--hairline)_solid_var(--border-strong)] rounded-pill text-text-strong cursor-pointer touch-manipulation [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] [@media(pointer:coarse)]:-top-[var(--space-3)] [@media(pointer:coarse)]:-right-[var(--space-3)] [@media(pointer:coarse)]:items-start [@media(pointer:coarse)]:justify-end [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:p-[calc(var(--space-1)+(var(--chip-h)-var(--icon-size-xs))/2)] [@media(pointer:coarse)]:bg-transparent [@media(pointer:coarse)]:border-0 [@media(pointer:coarse)]:rounded-none [@media(pointer:coarse)]:isolate"
              aria-label={t("Remove {file}", { file: attachment.file.name })}
              onClick={() => onRemove(attachment)}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
