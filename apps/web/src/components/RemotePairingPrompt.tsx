/**
 * A trusted device can approve a device waiting at its PC by picking the number that device shows. It is only
 * another way: Not now leaves the request for the PC's own screen or `ovis approve`. A wrong pick ends the request
 * on the PC, so its card goes and a line among the device notices says which device was turned away, and why.
 */
import { useId, useRef, useState } from "react";
import { Smartphone, X } from "lucide-react";

import type { RemotePairingRequest } from "../../../../packages/protocol/machines.ts";
import { decideRelayPairing } from "../lib/api.ts";
import { ApiError } from "@ovis/sdk/host";
import { useT } from "../lib/i18n.ts";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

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
        <div
          key={device.id}
          className="update-notice is-paired remote-pairing-refused [&>svg]:flex-none [&>svg]:w-[var(--icon-size)] [&>svg]:h-[var(--icon-size)] [&>svg]:text-accent [&>span]:[text-wrap:balance]"
          role="status"
          data-testid="remote-pairing-refused"
        >
          <Smartphone aria-hidden="true" />
          <span>{t("{device} was turned away: the number you picked is not the one it shows.", { device: device.label })}</span>
          <div className="device-paired-actions flex flex-none items-center gap-2 ms-auto">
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
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <UiDialog
      open
      onClose={onLater}
      busy={busy}
      disablePointerDismissal
      role="alertdialog"
      zIndex="z-[var(--z-palette)]"
      initialFocus={later}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      className="remote-pairing w-[min(100%,var(--relay-step-w))] max-[640px]:w-full focus:outline-none"
    >
      <UiDialogHeader>
        <UiDialogTitle id={`${id}-title`}>{t("Approve {device} on {pc}?", { device: request.label, pc: pcName ?? t("This PC") })}</UiDialogTitle>
      </UiDialogHeader>
      <UiDialogBody>
        <p className="remote-pairing-body m-0 mb-3 text-text-strong text-sm [overflow-wrap:anywhere]" id={`${id}-body`}>{t("Pick the number {device} shows. A wrong pick turns it away.", { device: request.label })}</p>
        <div
          className="remote-pairing-choices grid gap-2 [@media(max-height:480px)_and_(min-width:480px)]:grid-cols-3"
          role="group"
          aria-labelledby={`${id}-body`}
        >
          {request.choices.map((choice) => (
            <button
              key={choice}
              type="button"
              className="remote-pairing-choice min-h-[calc(var(--touch-target)+var(--space-3))] border border-border-strong rounded-md bg-input text-text-strong font-mono text-xl tabular-nums tracking-[var(--tracking-code)] aria-pressed:border-accent aria-pressed:shadow-[0_0_0_var(--hairline)_var(--accent)]"
              aria-pressed={picked === choice}
              aria-label={choice.split("").join(" ")}
              disabled={busy}
              onClick={() => setPicked(choice)}
            >
              {`${choice.slice(0, 3)} ${choice.slice(3)}`}
            </button>
          ))}
        </div>
        {error !== null && <p className="remote-pairing-error mt-3 mb-0 text-danger-text text-sm [overflow-wrap:anywhere]" role="alert">{error}</p>}
      </UiDialogBody>
      <UiDialogFooter>
        <button ref={later} type="button" className="btn" disabled={busy} onClick={onLater}>{t("Not now")}</button>
        <button type="button" className="btn btn-primary" disabled={busy || picked === null} onClick={() => void approve()}>{t("Approve")}</button>
      </UiDialogFooter>
    </UiDialog>
  );
}
