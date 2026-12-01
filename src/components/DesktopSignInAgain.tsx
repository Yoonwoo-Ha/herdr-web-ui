import { useState } from "react";
import { X } from "lucide-react";

import type { AccountSession } from "../lib/account/store.ts";
import { useT } from "../lib/i18n.ts";
import { useSignInAgainHere } from "./AccountSection.tsx";

const closedKey = (session: AccountSession): string => `ovis:desktop-sign-in-again:${session.account}:${session.sign_in_id ?? ""}`;

/**
 * The desktop app signed in before it registered keys of its own (desktopPcs.ts): the account's PCs open from this
 * window only once it signs in again, which registers one. Said once per sign-in: Dismiss keeps it closed.
 */
export function DesktopSignInAgain({ session }: { session: AccountSession }) {
  const t = useT();
  const signInAgain = useSignInAgainHere();
  const [closed, setClosed] = useState(() => { try { return localStorage.getItem(closedKey(session)) !== null; } catch { return false; } });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (closed || signInAgain === undefined) return null;
  const close = (): void => {
    try { localStorage.setItem(closedKey(session), "1"); } catch { /* shown again on the next load */ }
    setClosed(true);
  };
  const run = (): void => {
    setBusy(true);
    setFailed(false);
    signInAgain(session, { signal: new AbortController().signal, wanted: () => true, blocked: () => undefined })
      .then((again) => { if (again === null) setFailed(true); }, () => setFailed(true))
      .finally(() => setBusy(false));
  };
  return <div className="update-notice" role="status">
    <span>{failed ? t("The sign-in did not finish. Try again.") : t("Sign in again to connect to your other PCs.")}</span>
    <button type="button" className="btn" disabled={busy} onClick={run}>{t("Sign in again")}</button>
    <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={close}><X /></button>
  </div>;
}
