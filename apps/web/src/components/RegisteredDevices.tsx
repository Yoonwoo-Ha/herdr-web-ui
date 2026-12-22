import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ACCOUNT_OS_NAMES } from "../../../../packages/protocol/account-asker.ts";
import { newRecordId, signAccountRecord } from "../../../../packages/crypto/account-records.ts";
import { keepAddPcWaiting } from "../lib/account/addThisPc.ts";
import { desktopAccount } from "../lib/account/desktop.ts";
import { shellAccountActions } from "../lib/account/hostedSignIn.ts";
import { accountDeviceDay, type RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import { registeredDeviceLastUse, registeredDeviceName } from "../lib/account/deviceWords.ts";
import { usePageLinksRead } from "../lib/relay/pcLinksReach.ts";
import type { PairedDevice } from "../../../../packages/protocol/protocol.ts";
import { SIGNED_OUT } from "../lib/account/accountList.ts";
import { accountLists, DEVICES_FRESH_MS, useAccountList } from "../lib/account/accountLists.ts";
import { refreshConnectedPcs, removableInAccount } from "../lib/account/removeDevice.ts";
import { indexedAccountService } from "../../../../packages/account/service.ts";
import { AccountServiceError, sameSignIn, SignedOutError } from "../../../../packages/account/service-wire.ts";
import { indexedAccountStore, type AccountSession } from "../../../../packages/account/store.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { currentLocale, useT } from "../lib/i18n.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { availableFrom } from "../lib/account/methodSettling.ts";
import { signInOfAccount } from "./AccountPcs.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";
import { blockInAccount, useSignInAgainToRemove } from "./useSignInAgainToRemove.ts";

/** How often My devices, while shown in a visible window, reads the account's devices again, as the PC lists do (#5511). */
export const DEVICES_REREAD_MS = 60_000;

export function RegisteredDevices({ account, pcHere, settling, legacy, onSignedOut, leaveButton, revokePairings, otherPairings, hostDevices = [] }: {
  account: string; pcHere: boolean; settling: boolean; legacy: ReactNode; onSignedOut?: (() => void) | undefined;
  /** this PC's rows of devices (GET /api/devices), whose days word a device as the map does (accountDeviceDay) */
  hostDevices?: readonly PairedDevice[];
  leaveButton?: ReactNode;
  revokePairings?: (key: string, session: AccountSession) => Promise<void>;
  otherPairings?: (managedKeys: readonly string[]) => ReactNode;
}) {
  const t = useT();
  const { deviceDays } = usePageLinksRead();
  const devices = accountLists().devices;
  const shown = useAccountList(devices, account);
  // a read that failed keeps the list read last, and an open Remove with it
  const list = shown === null ? "loading" : shown.value ?? "failed";
  const [asked, setAsked] = useState<{ row: RegisteredDevice; session: AccountSession } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const signInToRemove = useSignInAgainToRemove();
  const shell = shellAccountActions();
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  const read = useCallback(() => devices.read(), [devices]);
  // this sign-in ended (this device was removed from the account, or signed out elsewhere): the page says so
  const ended = shown === SIGNED_OUT;
  useEffect(() => { if (ended) signedOut.current?.(); }, [ended]);
  const visible = usePageVisible();
  useEffect(() => {
    if (!visible) return;
    // read as the list opens and each time the page shows again; a list left open follows the account, so a device
    // removed from another one leaves it within a minute
    void read();
    const timer = setInterval(() => { void read(); }, DEVICES_REREAD_MS);
    return () => clearInterval(timer);
  }, [read, visible]);
  useEffect(() => {
    const focus = () => { void devices.readAfter(DEVICES_FRESH_MS); };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [devices]);
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);
  if (list === "legacy" || (pcHere && list === "failed")) return <>{legacy}</>;
  const name = (row: RegisteredDevice) => registeredDeviceName(row, t);
  const remove = async (row: RegisteredDevice, session: AccountSession) => {
    // called off when the list goes or the dialog closes, from the first read on
    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    let stored: AccountSession;
    try { stored = await signInOfAccount(indexedAccountService, account); }
    catch (error) {
      if (controller.signal.aborted) return;
      // this sign-in ended meanwhile: the page says so, as a read of the list does, never the service's own words
      if (error instanceof SignedOutError) { setAsked(null); if (onSignedOut) onSignedOut(); else await read(); return; }
      throw new Error(t("{name} could not be removed. Try again.", { name: name(row) }));
    }
    if (controller.signal.aborted) return;
    // this device's own leave signs with the sign-in the list was read with; another device goes with the sign-in stored
    // now, which a sign-in again before (or during) this removal may have replaced
    if (row.current ? !sameSignIn(stored, session) : stored.account !== account) { setAsked(null); await read(); return; }
    const signInFailed = new Error(t("The sign-in did not finish. Try again."));
    try {
      if (row.current) {
        const key = await indexedAccountStore.get("signin_key");
        if (!key || key.account !== account || key.sign_in_id !== session.sign_in_id || key.no === null || key.key.public_spki !== row.key) { setAsked(null); await read(); return; }
        const record = await signAccountRecord({ v: 1, kind: "remove", account, key: row.key, signer: row.key,
          id: newRecordId(), issued_at: new Date().toISOString() }, key.key.private_key);
        if (await indexedAccountService.forSignIn(session).removeRegisteredDevice(record)) keepAddPcWaiting(null);
        if (pcHere) void refreshConnectedPcs();
        if (onSignedOut) onSignedOut(); else await read();
      } else {
        const outcome = await blockInAccount(account, row, { signInAgain: signInToRemove, signal: controller.signal, blocked: setLink }).finally(() => setLink(null));
        // the list went meanwhile: the account's removal stands, and nothing more is started for it
        if (outcome === "cancelled" || controller.signal.aborted) return;
        if (outcome === "left") { setAsked(null); return; }
        if (outcome === "signed-out") { setAsked(null); await read(); return; }
        if (outcome === "sign-in-failed") throw signInFailed;
        if (pcHere) void refreshConnectedPcs();
        if (revokePairings) {
          // the account let it go: a sign-in that ended since only leaves this device's pairings outside the account be,
          // never turns the removal into a failure
          const current = await signInOfAccount(indexedAccountService, account).catch(() => null);
          if (controller.signal.aborted) return;
          if (current !== null) await revokePairings(row.key, current);
        }
      }
      setAsked(null);
      if (!row.current) await read();
    } catch (error) {
      if (error === signInFailed) throw error;
      if (error instanceof AccountServiceError) {
        if (error.code === "reauth_required" || error.code === "session_not_fresh") throw new Error(t("To remove an older device, sign in again on this device."));
        if (error.code === "older_device_removal_disabled") throw error;
        if (error.code === "two_step_required") throw new Error(t("Use a Google sign-in that confirms two-step verification to remove an older device."));
        if (error.code === "method_settling" && error.until !== null) throw new Error(availableFrom(t, currentLocale(), error.until));
        if (error.code === "target_removed" || error.code === "session_has_key") { setAsked(null); await read(); return; }
      }
      throw new Error(t("{name} could not be removed. Try again.", { name: name(row) }));
    }
  };
  const canManage = !!shell || desktopAccount() !== null;
  const canRemove = (row: RegisteredDevice) => typeof list === "object" && list.signerNo !== null &&
    (row.current || removableInAccount(row, list, canManage, settling));
  return <><section className="account-manage-part" aria-label={t("My devices")}>
    <UiFrame>
      <h3 className="account-manage-h m-0 px-[var(--space-2)] py-[var(--space-1)] text-meta font-semibold text-text-dim">{t("My devices")}</h3>
      <UiFramePanel className="overflow-hidden">
        <ul className="account-manage-list m-0 list-none divide-y divide-border-hairline p-0" data-testid="account-devices">
          {leaveButton && !(typeof list === "object" && list.rows.some(row => row.current)) && <li className="account-manage-row flex min-h-[var(--pointer-target)] items-center gap-2 px-[var(--space-3)] py-[var(--space-2)]">
            <span className="account-manage-name min-w-0 flex-auto truncate">{t("This device")}</span>{leaveButton}
          </li>}
          {list === "loading" ? <li className="px-[var(--space-3)] py-[var(--space-2)] text-text-dim" role="status">{t("Loading…")}</li> : list === "failed"
            ? <li className="px-[var(--space-3)] py-[var(--space-2)]" role="alert">{t("Devices could not be loaded.")} <button type="button" className="btn" onClick={() => void read()}>{t("Try again")}</button></li>
            : list.rows.length === 0 && !leaveButton ? <li className="account-manage-dim px-[var(--space-3)] py-[var(--space-2)] text-text-dim">{t("No registered devices.")}</li>
            : list.rows.map((row) => <li key={row.key} className="account-manage-row flex min-h-[var(--pointer-target)] items-center gap-2 px-[var(--space-3)] py-[var(--space-2)]">
              <span className="account-manage-name min-w-0 flex-auto truncate">{name(row)}{row.current && <> · {t("This device")}</>}
                <small className="account-device-meta block text-meta text-text-dim">{[row.os && ACCOUNT_OS_NAMES[row.os], registeredDeviceLastUse({ ...row, lastUse: accountDeviceDay(row, hostDevices, deviceDays) }, t)].filter(Boolean).join(" · ")}</small>
              </span>
              {row.current && leaveButton ? leaveButton : canRemove(row) && <button type="button" className="btn account-head-btn h-auto min-h-[var(--pointer-target)] px-2 py-1 text-xs" onClick={() => setAsked({ row, session: list.session })}>{t("Remove")}</button>}
            </li>)}
        </ul>
      </UiFramePanel>
    </UiFrame>
    {asked && <ConfirmDialog title={t("Remove {name} from your account?", { name: name(asked.row) })}
      body={t("This signs the device out. Pairings outside the account stay.")} confirmLabel={t("Remove")}
      onClose={() => { attempt.current?.abort(); setAsked(null); }} onConfirm={() => remove(asked.row, asked.session)}>
      {link && <ExternalLink kind="sign-in" href={link}>{t("Open the sign-in page")}</ExternalLink>}
    </ConfirmDialog>}
  </section>{typeof list === "object" && otherPairings?.(list.rows.filter(canRemove).map(row => row.key))}</>;
}
