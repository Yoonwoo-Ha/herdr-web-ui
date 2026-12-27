import { BellOff, X } from "lucide-react";
import { useT, type Translate } from "../lib/i18n.ts";
import { dismissPushNotice, repairFailed, usePushHealth, type PushActionResult } from "../../../../next/bridge/lib/pushHealth.ts";

import "./UpdateControls.css";
import "./PushHealthNotice.css";
import { Button } from "./ui/Button.tsx";

/** Brave's push service is off until its own setting turns it on. */
export function repairFailureText(t: Translate, result: PushActionResult | null): string | null {
  if (!repairFailed(result)) return null;
  if (result === "no-worker") return t("This page's service worker is not running, so it cannot make a push subscription. Reload the page, then try again.");
  if (result === "unregistered") return t("The PC did not take this device's push subscription. Try again.");
  return typeof navigator !== "undefined" && "brave" in navigator
    ? t("Brave would not make a push subscription. Turn on Use Google services for push messaging in Brave's privacy settings, then try again.")
    : t("This device would not make a push subscription. Check that push messaging is allowed in its settings, then try again.");
}

export function PushHealthNotice({ onRepair, onOpen }: { onRepair: () => void; onOpen: () => void }) {
  const t = useT();
  const { health, busy, result, dismissed } = usePushHealth();
  if (health.problem === null || health.problem === "permission" || health.problem === dismissed) return null;
  const failure = repairFailureText(t, result);
  const text = failure
    ?? (health.problem === "gone" ? t("The push service retired this device's subscription. Turn alerts on again to make a new one.")
      : health.problem === "missing" ? t("This device's push subscription is missing. Turn alerts on again.")
      : health.problem === "key-mismatch" ? t("This device's push subscription was made for another server key. Turn alerts on again to make a new one.")
      : t("The push service refused the last alert to this device. Send a test to check whether it still does."));
  const isFailure = failure !== null;
  const actionClass = isFailure
    ? "[@media(max-width:640px)]:[&.btn]:max-w-full [@media(max-width:640px)]:[&.btn]:h-auto [@media(max-width:640px)]:[&.btn]:whitespace-normal pointer-coarse:[&.btn]:min-h-[var(--touch-target)]"
    : "[&.btn]:shrink [&.btn]:h-auto min-h-[var(--control-h)] pointer-coarse:[&.btn]:min-h-[var(--touch-target)] [&.btn]:whitespace-normal text-balance";
  return (
    <div
      className={isFailure ? "update-notice is-line is-alerts is-danger is-failure" : "update-notice is-line is-alerts is-tone-warning"}
      role="status"
      data-testid="push-health-notice"
      data-problem={health.problem}
      data-result={result ?? undefined}
    >
      <BellOff className={isFailure ? "flex-none w-[var(--icon-size)] h-[var(--icon-size)] text-status-blocked" : "flex-none w-[var(--icon-size)] h-[var(--icon-size)] text-notice"} aria-hidden="true" />
      <span
        className={isFailure ? "whitespace-normal overflow-visible [text-overflow:clip] [overflow-wrap:anywhere]" : "basis-0"}
        title={text}
      >{text}</span>
      {health.repair
        ? <Button variant="primary" className={actionClass} disabled={busy !== null} onClick={onRepair}>{busy === "repair" ? t("Turning alerts on…") : t("Turn alerts on again")}</Button>
        : <Button className={actionClass} onClick={onOpen}>{t("Alerts")}</Button>}
      <Button variant="icon" className="update-notice-dismiss pointer-coarse:[&.icon-button]:w-[var(--touch-target)] pointer-coarse:[&.icon-button]:h-[var(--touch-target)]" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={dismissPushNotice}><X /></Button>
    </div>
  );
}
