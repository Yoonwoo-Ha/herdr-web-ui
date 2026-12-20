import { useState } from "react";
import { X } from "lucide-react";

import type { AccountSession, LinkSignIn } from "../../../../packages/account/store.ts";
import { useT } from "../lib/i18n.ts";
import { useSignInAgainHere } from "./useSignInAgainHere.ts";
import { pcRemovalReason } from "./relayPcState.tsx";

const closedKey = (signIn: LinkSignIn | AccountSession): string => `ovis:desktop-sign-in-again:${signIn.account}:${signIn.sign_in_id ?? ""}`;

/**
 * The desktop app's one notice to sign in again, said once per sign-in (Dismiss keeps it closed). `session`: the app
 * signed in before it registered keys of its own (lib/account/browserPcs.ts), and signing in again here registers one. `removed`:
 * the account service said this sign-in was removed, so there is no sign-in left to renew; the button opens the
 * account's own sign-in (`onSignIn`).
 */
export function DesktopSignInAgain(props: { session: AccountSession } | { removed: LinkSignIn; onSignIn: () => void }) {
  const t = useT();
  const signInAgain = useSignInAgainHere();
  const signIn = "session" in props ? props.session : props.removed;
  const [closed, setClosed] = useState(() => { try { return localStorage.getItem(closedKey(signIn)) !== null; } catch { return false; } });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (closed || ("session" in props && signInAgain === undefined)) return null;
  const close = (): void => {
    try { localStorage.setItem(closedKey(signIn), "1"); } catch { /* shown again on the next load */ }
    setClosed(true);
  };
  const run = (): void => {
    if (!("session" in props)) { props.onSignIn(); return; }
    if (signInAgain === undefined) return;
    setBusy(true);
    setFailed(false);
    signInAgain(props.session, { signal: new AbortController().signal, wanted: () => true, blocked: () => undefined })
      .then((again) => { if (again === null) setFailed(true); }, () => setFailed(true))
      .finally(() => setBusy(false));
  };
  const words = "session" in props ? t("Sign in again to connect to your other PCs.") : pcRemovalReason({ removedBy: "account" }, t);
  return <div className="update-notice" role="status">
    <span>{failed ? t("The sign-in did not finish. Try again.") : words}</span>
    <button type="button" className="btn" disabled={busy} onClick={run}>{t("Sign in again")}</button>
    <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={close}><X /></button>
  </div>;
}
