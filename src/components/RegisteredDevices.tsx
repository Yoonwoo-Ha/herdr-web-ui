import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ACCOUNT_OS_NAMES } from "../../shared/account-asker.ts";
import { newRecordId, signAccountRecord, signSafetyRecord } from "../../shared/account-records.ts";
import { LOCAL_MACHINE, machinePath } from "../../shared/machines.ts";
import { keepAddPcWaiting } from "../lib/account/addThisPc.ts";
import { desktopAccount } from "../lib/account/desktop.ts";
import { shellAccountActions } from "../lib/account/hostedSignIn.ts";
import type { RegisteredDevice } from "../lib/account/registeredDevices.ts";
import { AccountServiceError, indexedAccountService, sameSignIn } from "../lib/account/service.ts";
import { signInKey } from "../lib/account/signInKey.ts";
import { indexedAccountStore, type AccountSession } from "../lib/account/store.ts";
import { fetchMachines } from "../lib/api.ts";
import { apiFetch } from "../lib/api-request-id.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { currentLocale, useT } from "../lib/i18n.ts";
import { thisDeviceLabel } from "../lib/phone.ts";
import { availableFrom } from "../lib/account/methodSettling.ts";
import { signInOfAccount } from "./AccountPcs.tsx";
import { useSignInAgainHere } from "./AccountSection.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

type List = "loading" | "failed" | "legacy" | { session: AccountSession; rows: readonly RegisteredDevice[]; signerNo: number | null; olderRemoval: boolean };

/** Each connected PC pulls its own account state. In particular a reverse-order block is never handed
 * to a PC as a local freeze line. No account key, token or list is sent across those connections. */
async function refreshConnectedPcs(): Promise<void> {
  const signal = AbortSignal.timeout(8_000);
  const pull = (id: string) => apiFetch(machinePath(id, "account/status?fresh=1"), { signal, cache: "no-store" });
  await Promise.allSettled([pull(LOCAL_MACHINE), fetchMachines(signal).then((machines) =>
    Promise.allSettled(machines.filter((pc) => pc.id !== LOCAL_MACHINE && pc.state === "connected" && !pc.view_only).map((pc) => pull(pc.id))))]);
}

export function RegisteredDevices({ account, pcHere, settling, legacy, onSignedOut, leaveButton, revokePairings, otherPairings }: {
  account: string; pcHere: boolean; settling: boolean; legacy: ReactNode; onSignedOut?: (() => void) | undefined;
  leaveButton?: ReactNode;
  revokePairings?: (key: string, session: AccountSession) => Promise<void>;
  otherPairings?: (managedKeys: readonly string[]) => ReactNode;
}) {
  const t = useT();
  const [list, setList] = useState<List>("loading");
  const [asked, setAsked] = useState<{ row: RegisteredDevice; session: AccountSession } | null>(null);
  const [again, setAgain] = useState<AccountSession | null>(null);
  const [signing, setSigning] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const reads = useRef(0);
  const lastRead = useRef(0);
  const signInHere = useSignInAgainHere();
  const shell = shellAccountActions();
  const read = useCallback(async () => {
    const mine = ++reads.current;
    lastRead.current = Date.now();
    try {
      const session = await signInOfAccount(indexedAccountService, account);
      const [result, key] = await Promise.all([indexedAccountService.forSignIn(session).registeredDevices(), indexedAccountStore.get("signin_key")]);
      const hasSigner = key !== undefined && key.sign_in_id === session.sign_in_id && key.account === account && key.no !== null
        && result?.rows.some(row => row.current && row.no === key.no && row.key === key.key.public_spki) === true;
      if (reads.current === mine) setList(result === null ? "legacy" : { session, ...result, signerNo: hasSigner ? key.no : null });
    } catch { if (reads.current === mine) setList("failed"); }
  }, [account]);
  useEffect(() => {
    void read();
    const focus = () => { if (Date.now() - lastRead.current >= 30_000) void read(); };
    window.addEventListener("focus", focus);
    return () => { reads.current++; window.removeEventListener("focus", focus); };
  }, [read]);
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);
  if (list === "legacy" || (pcHere && list === "failed")) return <>{legacy}</>;
  const name = (row: RegisteredDevice) => row.label || t("Device {number}", { number: row.no });
  const remove = async (row: RegisteredDevice, session: AccountSession) => {
    const stored = await signInOfAccount(indexedAccountService, account);
    if (!sameSignIn(stored, session)) { setAsked(null); await read(); return; }
    const service = indexedAccountService.forSignIn(session);
    try {
      const key = await indexedAccountStore.get("signin_key");
      if (!key || key.account !== account || key.sign_in_id !== session.sign_in_id || key.no === null ||
          row.current !== (key.key.public_spki === row.key)) { setAsked(null); await read(); return; }
      if (row.current) {
        const record = await signAccountRecord({ v: 1, kind: "remove", account, key: row.key, signer: row.key,
          id: newRecordId(), issued_at: new Date().toISOString() }, key.key.private_key);
        if (await service.removeRegisteredDevice(record)) keepAddPcWaiting(null);
        if (onSignedOut) onSignedOut(); else await read();
      } else {
        const record = await signSafetyRecord({ v: 1, kind: "block", account, target: row.key, target_no: row.no,
          signer: key.key.public_spki, signer_no: key.no, signed_at: new Date().toISOString(), nonce: newRecordId() }, key.key.private_key);
        try { await service.removeRegisteredDevice(record); }
        catch (error) {
          // A retry can find the target already gone even though its PC pairings still exist.
          if (!(error instanceof AccountServiceError && error.status === 409 && error.code === "target_removed")) throw error;
        }
        await revokePairings?.(row.key, session);
      }
      if (pcHere) void refreshConnectedPcs();
      setAgain(null);
      setAsked(null);
      if (!row.current) await read();
    } catch (error) {
      if (error instanceof AccountServiceError) {
        if (error.code === "reauth_required" || error.code === "session_not_fresh") { setAgain(session); setAsked(null); return; }
        if (error.code === "two_step_required") throw new Error(t("Use a Google sign-in that confirms two-step verification to remove an older device."));
        if (error.code === "method_settling" && error.until !== null) throw new Error(availableFrom(t, currentLocale(), error.until));
        if (error.code === "target_removed" || error.code === "session_has_key" || error.code === "older_device_removal_disabled") { setAsked(null); await read(); return; }
      }
      throw new Error(t("{name} could not be removed. Try again.", { name: name(row) }));
    }
  };
  const signIn = async (session: AccountSession) => {
    if (!shell?.freshSignIn && !signInHere) { shell?.signInAgain?.(session.provider, "remove-older-device"); return; }
    const controller = new AbortController();
    attempt.current = controller;
    setSigning(true);
    setFailed(false);
    try {
      const fresh = shell?.freshSignIn ? await shell.freshSignIn(session, setLink, "remove-older-device") :
        await signInHere?.(session, { signal: controller.signal, wanted: () => !controller.signal.aborted, blocked: setLink, purpose: "remove-older-device" });
      if (!fresh || fresh.account !== account) { setFailed(true); return; }
      await signInKey(indexedAccountStore, indexedAccountService, fresh, thisDeviceLabel());
      setAgain(null);
      await read();
    } catch { setFailed(true); }
    finally { setSigning(false); setLink(null); }
  };
  const canManage = !!shell || desktopAccount() !== null;
  const canRemove = (row: RegisteredDevice) => typeof list === "object" && list.signerNo !== null &&
    (row.current || (canManage && !settling && (row.no > list.signerNo || list.olderRemoval)));
  return <><section className="account-manage-part" aria-label={t("My devices")}>
    <h3 className="account-manage-h">{t("My devices")}</h3>
    <ul className="account-manage-list" data-testid="account-devices">
      {leaveButton && !(typeof list === "object" && list.rows.some(row => row.current)) && <li className="account-manage-row">
        <span className="account-manage-name">{t("This device")}</span>{leaveButton}
      </li>}
      {list === "loading" ? <li role="status">{t("Loading…")}</li> : list === "failed"
        ? <li role="alert">{t("Devices could not be loaded.")} <button type="button" className="btn" onClick={() => void read()}>{t("Try again")}</button></li>
        : list.rows.length === 0 && !leaveButton ? <li className="account-manage-dim">{t("No registered devices.")}</li>
        : list.rows.map((row) => <li key={row.key} className="account-manage-row">
          <span className="account-manage-name">{name(row)}{row.current && <> · {t("This device")}</>}
            <small className="account-device-meta">{[row.os && ACCOUNT_OS_NAMES[row.os], row.lastUse ? t("Last used {date}", { date: row.lastUse }) : t("Last use unknown")].filter(Boolean).join(" · ")}</small>
          </span>
          {row.current && leaveButton ? leaveButton : canRemove(row) && <button type="button" className="btn account-head-btn" onClick={() => { setAgain(null); setAsked({ row, session: list.session }); }}>{t("Remove")}</button>}
        </li>)}
    </ul>
    {asked && <ConfirmDialog title={t("Remove {name} from your account?", { name: name(asked.row) })}
      body={t("This signs the device out. Pairings outside the account stay.")} confirmLabel={t("Remove")}
      onClose={() => setAsked(null)} onConfirm={() => remove(asked.row, asked.session)} />}
    {again && <div className="pc-removal-sign-in" role="status">
      {failed ? t("The sign-in did not finish. Try again.") : signing ? t("Finish signing in in your browser.") : t("To remove an older device, sign in again with two-step verification.")}
      {!signing && (shell?.freshSignIn || shell?.signInAgain || signInHere) && <button className="btn" type="button" onClick={() => void signIn(again)}>{t("Sign in again")}</button>}
      {link && <ExternalLink kind="sign-in" href={link}>{t("Open the sign-in page")}</ExternalLink>}
    </div>}
  </section>{typeof list === "object" && otherPairings?.(list.rows.filter(canRemove).map(row => row.key))}</>;
}
