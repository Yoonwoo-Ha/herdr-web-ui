/**
 * A trusted device can approve a device waiting at its PC by picking the number that device shows. It is only
 * another way: Not now leaves the request for the PC's own screen or `ovis approve`.
 */
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import "./RemotePairingPrompt.css";

import type { RemotePairingRequest } from "../../shared/machines.ts";
import { decideRelayPairing, ApiError } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";

export function RemotePairingPrompt({ pairings, pcName }: { readonly pairings: readonly RemotePairingRequest[]; readonly pcName?: string | undefined }) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const request = pairings.find((pairing) => pairing.choices.length === 3 && !hidden.has(pairing.id));
  if (request === undefined) return null;
  return <RemotePairingCard key={request.id} request={request} pcName={pcName} onLater={() => setHidden((ids) => new Set([...ids, request.id]))} />;
}

function RemotePairingCard({ request, pcName, onLater }: { readonly request: RemotePairingRequest; readonly pcName?: string | undefined; readonly onLater: () => void }) {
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
    try { await decideRelayPairing(request.id, "approve", picked); }
    catch (reason: unknown) {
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
