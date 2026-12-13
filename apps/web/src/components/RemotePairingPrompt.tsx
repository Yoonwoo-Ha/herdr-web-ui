/**
 * A trusted device can approve a device waiting at its PC by picking the number that device shows. It is only
 * another way: Not now leaves the request for the PC's own screen or `ovis approve`. A wrong pick ends the request
 * on the PC, so its card goes and a line among the device notices says which device was turned away, and why.
 */
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Smartphone, X } from "lucide-react";

import "./DevicePairedNotice.css";
import "./RemotePairingPrompt.css";

import type { RemotePairingRequest } from "../../../../packages/protocol/machines.ts";
import { decideRelayPairing } from "../lib/api.ts";
import { ApiError } from "@ovis/sdk/host";
import { useT } from "../lib/i18n.ts";
import { nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";

/** `wrong_digits`: what the PC answers a pick that is not the new device's number (apps/host/relay/routes.ts). */
const wrongPick = (reason: unknown): boolean => reason instanceof ApiError && reason.code === "wrong_digits";

export function RemotePairingPrompt({ pairings, pcName }: { readonly pairings: readonly RemotePairingRequest[]; readonly pcName?: string | undefined }) {
  const t = useT();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [refused, setRefused] = useState<readonly Pick<RemotePairingRequest, "id" | "label">[]>([]);
  const hide = (id: string): void => setHidden((ids) => new Set([...ids, id]));
  const request = pairings.find((pairing) => pairing.choices.length === 3 && !hidden.has(pairing.id));
  return (
    <>
      {refused.map((device) => (
        <div key={device.id} className="update-notice is-paired remote-pairing-refused" role="status" data-testid="remote-pairing-refused">
          <Smartphone aria-hidden="true" />
          <span>{t("{device} was turned away: the number you picked is not the one it shows.", { device: device.label })}</span>
          <div className="device-paired-actions">
            <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={() => setRefused((list) => list.filter((item) => item.id !== device.id))}><X /></button>
          </div>
        </div>
      ))}
      {request !== undefined && (
        <RemotePairingCard key={request.id} request={request} pcName={pcName} onLater={() => hide(request.id)}
          // the same device let in on its next try: what was said of its wrong pick is over. Its name is what stays the same:
          // each Try again on the new device makes a new key
          onApproved={() => setRefused((list) => list.filter((item) => item.label !== request.label))}
          onRefused={() => { hide(request.id); setRefused((list) => [...list.filter((item) => item.id !== request.id), { id: request.id, label: request.label }]); }} />
      )}
    </>
  );
}

function RemotePairingCard({ request, pcName, onLater, onApproved, onRefused }: {
  readonly request: RemotePairingRequest; readonly pcName?: string | undefined;
  readonly onLater: () => void; readonly onApproved: () => void; readonly onRefused: () => void;
}) {
  const t = useT();
  const id = useId();
  const later = useRef<HTMLButtonElement>(null);
  const surface = useFocusTrap<HTMLDivElement>(true, { initialFocus: later });
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  usePhoneSheetBack(() => { if (busy) return false; onLater(); });
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || busy || nativeModalOver(surface.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onLater();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, onLater, surface]);

  const approve = async (): Promise<void> => {
    if (picked === null) return;
    setBusy(true);
    setError(null);
    try {
      await decideRelayPairing(request.id, "approve", picked);
      onApproved();
    } catch (reason: unknown) {
      if (wrongPick(reason)) { onRefused(); return; }
      setError(reason instanceof ApiError ? reason.detail : t("Could not approve. Try again."));
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-scrim">
      <div ref={surface} className="modal remote-pairing" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`} tabIndex={-1}>
        <header className="modal-header">
          <h2 className="modal-title" id={`${id}-title`}>{t("Approve {device} on {pc}?", { device: request.label, pc: pcName ?? t("This PC") })}</h2>
        </header>
        <div className="modal-body">
          <p className="remote-pairing-body" id={`${id}-body`}>{t("Pick the number {device} shows. A wrong pick turns it away.", { device: request.label })}</p>
          <div className="remote-pairing-choices" role="group" aria-labelledby={`${id}-body`}>
            {request.choices.map((choice) => (
              <button key={choice} type="button" className="remote-pairing-choice" aria-pressed={picked === choice} aria-label={choice.split("").join(" ")} disabled={busy} onClick={() => setPicked(choice)}>
                {`${choice.slice(0, 3)} ${choice.slice(3)}`}
              </button>
            ))}
          </div>
          {error !== null && <p className="remote-pairing-error" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer">
          <button ref={later} type="button" className="btn" disabled={busy} onClick={onLater}>{t("Not now")}</button>
          <button type="button" className="btn btn-primary" disabled={busy || picked === null} onClick={() => void approve()}>{t("Approve")}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
