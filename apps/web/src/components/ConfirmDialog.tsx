/**
 * A yes-or-no question before something that cannot be undone. Cancel takes the focus, so Enter
 * answers no; Escape and the scrim answer no as well, and Tab stays between the two buttons. Without a deed
 * (`onConfirm`) it only tells what cannot be done here, with Close alone.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";

import "./ConfirmDialog.css";

import { ApiError } from "@ovis/sdk/host";
import { useT } from "../lib/i18n.ts";
import { nativeModalOver } from "../lib/useFocusTrap.ts";
import { useSheetSwipe } from "../lib/sheets.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";

interface Props {
  title: string;
  body: string;
  confirmLabel?: string;
  onConfirm?: () => Promise<void>;
  escalation?: { label: string; code: string; run: () => Promise<void> } | undefined;
  onClose: () => void;
  /** what the question also covers, below its body (DevicesPanel: the Tailscale devices a removal keeps out) */
  children?: ReactNode;
}

export function ConfirmDialog({ title, body, confirmLabel, onConfirm, escalation, onClose, children }: Props) {
  const t = useT();
  const surface = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const done = useRef(false);
  const [pending, setPending] = useState(false);
  useSheetSwipe(surface, pending ? null : onClose);
  usePhoneSheetBack(() => { if (pending) return false; onClose(); });
  const [error, setError] = useState<string | null>(null);
  const [escalated, setEscalated] = useState(false);

  // both buttons disable while the deed runs, which would drop the focus into the page: the
  // dialog itself holds it, and Tab stays put until the dialog goes
  useEffect(() => { if (pending) surface.current?.focus(); }, [pending]);

  const confirm = async (): Promise<void> => {
    setPending(true);
    setError(null);
    const deed = escalated && escalation ? escalation.run : onConfirm;
    if (deed === undefined) return;
    try { await deed(); done.current = true; }
    catch (reason: unknown) {
      setError(reason instanceof ApiError ? reason.detail : reason instanceof Error ? reason.message : String(reason));
      if (!escalated && escalation && reason instanceof ApiError && reason.code === escalation.code) setEscalated(true);
      setPending(false);
    }
  };

  return (
    <Dialog.Root
      open
      modal="trap-focus"
      disablePointerDismissal={pending}
      onOpenChange={(open, details) => {
        if (open) return;
        if (pending || nativeModalOver(surface.current)) {
          details.cancel();
          return;
        }
        if (details.reason === "escape-key") details.event.stopPropagation();
        onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Viewport className="modal-scrim">
          <Dialog.Popup
            ref={surface}
            className="modal confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            initialFocus={cancel}
            finalFocus={() => !done.current}
          >
            <header className="modal-header"><Dialog.Title className="modal-title">{title}</Dialog.Title></header>
            <div className="modal-body">
              <Dialog.Description className="confirm-body">{body}</Dialog.Description>
              {children}
              {error && <p className="confirm-error" role="alert">{error}</p>}
            </div>
            <footer className="modal-footer">
              <Dialog.Close ref={cancel} type="button" className="btn" disabled={pending}>{onConfirm === undefined ? t("Close") : t("Cancel")}</Dialog.Close>
              {onConfirm !== undefined && <button type="button" className="btn btn-danger" disabled={pending} onClick={() => void confirm()}>{escalated && escalation ? escalation.label : confirmLabel}</button>}
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
