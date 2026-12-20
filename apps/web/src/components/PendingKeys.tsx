import { useState } from "react";
import { X } from "lucide-react";

import "./PendingKeys.css";

import type { PendingKey } from "../../../../packages/protocol/machines.ts";
import { useT } from "../lib/i18n.ts";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

/**
 * Keys that redeemed a code and wait for this PC's screen (device table T71, T72): each shows the fingerprint its
 * device shows too, and the name is the device's own claim. One key is declined at a time; approving happens only
 * in the confirmation on this PC's screen, never from here.
 */
export function PendingKeys({ pending, onDecline }: { pending: readonly PendingKey[]; onDecline: (id: string) => void }) {
  const t = useT();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  if (pending.every((key) => hidden.has(key.id))) return null;
  return (
    <div className="pending-keys">
      <UiFrame>
        <div className="pending-keys-heading flex items-center justify-between gap-2 px-[var(--space-2)] py-[var(--space-1)] [overflow-wrap:anywhere]">
          <p className="settings-hint m-0">{t("Waiting for this PC's screen. Approve only a key whose fingerprint your device shows too.")}</p>
          <button type="button" className="icon-button update-notice-dismiss flex-none" aria-label={t("Dismiss")} title={t("Dismiss")}
            onClick={() => setHidden((previous) => new Set([...previous, ...pending.map((key) => key.id)]))}><X /></button>
        </div>
        <UiFramePanel className="overflow-hidden">
          <ul className="connect-found-list m-0 flex flex-col divide-y divide-border-hairline p-0 list-none">
            {pending.map((key) => (
              <li key={key.id} className="connect-found-row flex items-center gap-3 min-h-[var(--row-h)] px-[var(--space-3)] max-[480px]:flex-wrap max-[480px]:gap-y-0 max-[480px]:py-1">
                <span className="connect-found-name flex-1 min-w-0 text-text-strong font-medium">{t("Says it is {name}", { name: key.label })}</span>
                <span className="connect-found-detail pending-key-fingerprint flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-sm tabular-nums tracking-[var(--tracking-code)] text-text-strong max-[480px]:order-1 max-[480px]:basis-full">{key.fingerprint}</span>
                <button type="button" className="btn max-[480px]:ms-auto" onClick={() => onDecline(key.id)}>{t("Decline")}</button>
              </li>
            ))}
          </ul>
        </UiFramePanel>
      </UiFrame>
    </div>
  );
}

/**
 * The device's side while its key waits (T71): the fingerprint this device computed itself from its own pairing
 * target, the PC's challenge and its own key; never a value a PC or relay sent. Null where the PC has no screen
 * proof (macOS, Windows): then there is nothing true to compare, and the device only says to approve on the PC.
 */
export function KeyFingerprintWait({ pc, fingerprint }: { pc: string; fingerprint: string | null }) {
  const t = useT();
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="pending-keys" role="status">
      <div className="pending-keys-heading flex items-center justify-between gap-2 [overflow-wrap:anywhere]">
        <p>{t("Approve this device on {pc}'s screen", { pc })}</p>
        <button type="button" className="icon-button update-notice-dismiss flex-none" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={() => setHidden(true)}><X /></button>
      </div>
      {fingerprint !== null && <p className="pending-key-fingerprint font-mono tabular-nums tracking-[var(--tracking-code)] text-text-strong">{fingerprint}</p>}
      {fingerprint !== null && <p className="settings-hint">{t("The PC shows the same code.")}</p>}
    </div>
  );
}
