import { Smartphone } from "lucide-react";
import { useEffect, useReducer, useState } from "react";
import { ACCOUNT_OS_NAMES, placeName } from "../../shared/account-asker.ts";
import type { DeviceSignin } from "../lib/account/deviceSignins.ts";
import { ACCOUNT_RING_EVENT } from "../lib/account/doorbell.ts";
import { closePcNotice, pcNoticeClosed } from "../lib/account/newPcNotice.ts";
import { ACCOUNT_SIGN_OUT_EVENT, indexedAccountService, sameSignIn, SignedOutError } from "../lib/account/service.ts";
import { blockSignin, canBlockSignin, type ConnectedFleet } from "../lib/account/signinBlock.ts";
import { SIGN_IN_KEY_REGISTERED_EVENT } from "../lib/account/signInKey.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, type AccountSession, type SignInKey } from "../lib/account/store.ts";
import { postKept, refusalShown, unsentBlocks } from "../lib/account/unsentBlocks.ts";
import { useLocale, useT } from "../lib/i18n.ts";
import { inDesktopApp, inNativeApp } from "../lib/nativeApp.ts";
import { PROVIDER_NAMES } from "./AccountPcs.tsx";
import { useTouchPhone } from "./SettingsControls.tsx";

import "./DevicePairedNotice.css";
import "./UpdateControls.css";

export interface DeviceSigninFeed { session: AccountSession; own: SignInKey | undefined; rows: readonly DeviceSignin[] }
const closedKey = (session: AccountSession, no: number) => `ovis:device-signin:${JSON.stringify([session.service, session.account, no])}`;
export const signinNoticeClosed = (session: AccountSession, no: number) => pcNoticeClosed(closedKey(session, no));

export function useDeviceSignins() {
  const [feed, setFeed] = useState<DeviceSigninFeed | null | undefined>(null);
  useEffect(() => {
    let version = 0;
    let active = false;
    const read = async () => {
      const mine = ++version;
      let session: AccountSession | undefined;
      try {
        session = await indexedAccountStore.get("session");
        if (mine !== version) return;
        active = session !== undefined;
        if (!session) { setFeed(undefined); return; }
        const here = session;
        setFeed(prior => {
          if (!prior || prior.session.service !== here.service || prior.session.account !== here.account) return null;
          return sameSignIn(prior.session, here) ? prior : { ...prior, session: here, own: undefined };
        });
        const [rows, own] = await Promise.all([indexedAccountService.forSignIn(session).deviceSignins(AbortSignal.timeout(5000)), indexedAccountStore.get("signin_key")]);
        if (mine === version && rows !== null) setFeed(rows === undefined ? undefined : { session, rows, own });
      } catch (error) {
        if (mine !== version) return;
        if (!session || error instanceof SignedOutError) setFeed(null);
        if (!(error instanceof SignedOutError)) console.warn("Ovis: could not read device sign-ins", error instanceof Error ? error.name : error);
      }
    };
    const visible = () => { if (document.visibilityState === "visible") void read(); };
    const changed = () => { void read(); };
    changed();
    const timer = window.setInterval(() => { if (active) visible(); }, 5 * 60_000);
    const events = [ACCOUNT_RING_EVENT, ACCOUNT_SESSION_EVENT, ACCOUNT_SIGN_OUT_EVENT, SIGN_IN_KEY_REGISTERED_EVENT];
    for (const name of events) window.addEventListener(name, changed);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      version++;
      window.clearInterval(timer);
      for (const name of events) window.removeEventListener(name, changed);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  return feed;
}

type ConfirmSignin = (session: AccountSession, key: string) => Promise<void>;
function SigninCard({ row, feed, close, fleet, onConfirm }: { row: DeviceSignin; feed: DeviceSigninFeed; close: () => void; fleet?: ConnectedFleet; onConfirm?: ConfirmSignin }) {
  const t = useT();
  const locale = useLocale();
  const [state, setState] = useState<"idle" | "sending" | "failed">("idle");
  const [refusal, setRefusal] = useState<string | null>(null);
  // the PCs that refused the block by their own admission order: the device may still use them
  const [refusedBy, setRefusedBy] = useState<readonly string[]>([]);
  const block = async () => {
    setState("sending");
    try {
      const result = await blockSignin(row, feed.session, fleet);
      setRefusedBy(result.refusedBy);
      if (result.delivery === "sent" || result.delivery === "done") { if (result.refusedBy.length === 0) close(); else setState("idle"); return; }
      if (result.delivery === "refused") setRefusal(result.id);
    } catch (error) {
      console.warn("Ovis: could not block the new device", error instanceof Error ? error.name : error);
    }
    setState("failed");
  };
  const details = [row.label ?? t("Device {n}", { n: row.no }), row.os && ACCOUNT_OS_NAMES[row.os], placeName(locale, row),
    new Date(row.at).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    row.provider && t("{method} sign-in", { method: PROVIDER_NAMES[row.provider] })];
  return <div className="update-notice is-paired device-notice" data-device-signin={row.no} role="status">
    <Smartphone aria-hidden="true" />
    <span className="device-notice-text"><strong>{t("A new device signed in")}</strong>
      <span className="settings-hint">{details.filter(Boolean).join(" · ")}</span>
      {refusedBy.length > 0 && <span role="alert">{t("{pcs} did not take this block and may still let that device in. Block it there, or use Sign out every device.", { pcs: refusedBy.join(", ") })}</span>}
      {state === "failed" && refusedBy.length === 0 && <span role="alert">{refusal === null ? t("The block did not go through yet.") :
        t("The account service did not take this block, so a PC that was off may still let that device in. Block it from an older device, or use Sign out every device.")}</span>}
    </span>
    <div className="device-paired-actions">
      {refusedBy.length > 0 && state !== "sending" ? <button type="button" className="btn" onClick={close}>{t("OK")}</button>
        : refusal !== null ? <button type="button" className="btn" onClick={() => void refusalShown(indexedAccountStore, feed.session.account, [refusal]).then(close)}>{t("OK")}</button> : <>
        <button type="button" className="btn" disabled={state === "sending"} onClick={() => {
          close();
          void onConfirm?.(feed.session, row.key).catch((error: unknown) => console.warn("Ovis: could not confirm the PC admission", error instanceof Error ? error.name : error));
        }}>{t("That was me")}</button>
        {canBlockSignin(row, feed.own, feed.session) && <button type="button" className="btn" disabled={state === "sending"} onClick={() => void block()}>{state === "failed" ? t("Try again") : t("Not me")}</button>}
      </>}
    </div>
  </div>;
}

/**
 * Whether this device tells of a new device's sign-in: desktop only. On the phone apps and a phone-size touch screen a
 * one-tap Not me was too easy to press by accident, so neither the account's card nor a PC's prompt for an account
 * sign-in shows there; My devices in Settings still lists the new device. The desktop app keeps them on a touch screen
 * in a small window.
 */
export function useSigninNoticesShown(): boolean {
  const phone = useTouchPhone();
  return !inNativeApp() && (!phone || inDesktopApp());
}

export function DeviceSigninNotice({ feed, fleet, onConfirm }: { feed: DeviceSigninFeed | null | undefined; fleet?: ConnectedFleet; onConfirm?: ConfirmSignin }) {
  const shownHere = useSigninNoticesShown();
  const [, redraw] = useReducer(n => n + 1, 0);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key?.startsWith("ovis:device-signin:")) redraw(); };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  if (!feed || !shownHere) return null;
  const row = feed.rows.find(item => !item.revoked && item.key !== feed.own?.key.public_spki &&
    !closed.has(closedKey(feed.session, item.no)) && !pcNoticeClosed(closedKey(feed.session, item.no)));
  if (!row) return null;
  const key = closedKey(feed.session, row.no);
  return <SigninCard key={`${key}:${feed.session.sign_in_id}`} row={row} feed={feed} fleet={fleet} onConfirm={onConfirm} close={() => {
    closePcNotice(key);
    setClosed(prior => new Set([...prior, key]));
  }} />;
}

export function ShellDeviceSigninNotice() {
  useEffect(() => {
    let live = true;
    const resend = async () => {
      const session = await indexedAccountService.session();
      if (!live || !session) return;
      const service = indexedAccountService.forSignIn(session);
      for (const entry of await unsentBlocks(indexedAccountStore, session)) {
        if (!live) return;
        if (entry.refused) continue;
        try { await postKept(indexedAccountStore, session, entry.records, record => service.postSafetyRecord(record)); }
        catch (error) {
          if (error instanceof SignedOutError) return;
          console.warn("Ovis: the account did not confirm the saved block", error instanceof Error ? error.name : error);
        }
      }
    };
    void resend().catch((error: unknown) => console.warn("Ovis: could not resend the account block", error instanceof Error ? error.name : error));
    return () => { live = false; };
  }, []);
  return <DeviceSigninNotice feed={useDeviceSignins()} />;
}
