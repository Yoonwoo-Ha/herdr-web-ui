/**
 * Removing another device of the account from the account itself, so every PC of the account lets it go: from My devices
 * (RegisteredDevices.tsx) and from a PC's own device list, where a row the account let in is the same device.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { newRecordId, signSafetyRecord } from "../../../shared/account-records.ts";
import { LOCAL_MACHINE, machinePath } from "../../../shared/machines.ts";
import type { PairedDevice } from "../../../shared/protocol.ts";
import { fetchMachines } from "../api.ts";
import { apiFetch } from "../api-request-id.ts";
import type { RegisteredDevice } from "./registeredDevices.ts";
import { AccountServiceError, indexedAccountService, type AccountService } from "./service.ts";
import { indexedAccountStore, type AccountSession, type AccountStore, type SignInKey } from "./store.ts";

/** The account's devices as this sign-in reads them, and the place in the account's order of the key it signs with. */
export interface AccountDevices {
  readonly session: AccountSession;
  readonly rows: readonly RegisteredDevice[];
  readonly olderRemoval: boolean;
  /** null while this sign-in holds no confirmed key of its own that the list names as this device */
  readonly signerNo: number | null;
}

/** "legacy": a service from before device management, which lists no devices to remove. */
export async function readAccountDevices(session: AccountSession, service: AccountService = indexedAccountService, store: AccountStore = indexedAccountStore): Promise<AccountDevices | "legacy"> {
  const [result, key] = await Promise.all([service.forSignIn(session).registeredDevices(), store.get("signin_key")]);
  if (result === null) return "legacy";
  const hasSigner = key !== undefined && key.sign_in_id === session.sign_in_id && key.account === session.account && key.no !== null
    && result.rows.some(row => row.current && row.no === key.no && row.key === key.key.public_spki);
  return { session, ...result, signerNo: hasSigner ? key.no : null };
}

/**
 * Whether this sign-in may remove another device from the account: as My devices offers it, from an app that manages
 * the account (`canManage`), with a key of its own, and only a newer device unless the service removes older ones too.
 */
export function removableInAccount(row: RegisteredDevice, devices: AccountDevices, canManage: boolean, settling = false): boolean {
  return !row.current && devices.signerNo !== null && canManage && !settling && (row.no > devices.signerNo || devices.olderRemoval);
}

/**
 * A device registered before this sign-in's key: the account removes it only after a fresh sign-in of this device's own
 * (any method, the last ten minutes), which both surfaces ask for in place before the removal ("Sign in again to remove").
 */
export function signsInAgainFirst(row: Pick<RegisteredDevice, "no">, devices: Pick<AccountDevices, "signerNo">): boolean {
  return devices.signerNo !== null && row.no < devices.signerNo;
}

/**
 * Whether the PC whose list this is lets this caller remove `device` from it: a caller with the PC's own authority gets
 * no verdict and may; any other only a device that joined after every row of its own key (server/devices.ts remoteRevoke).
 * A device that only watches removes nothing, verdict or not (a PC without the account's order sends none).
 */
export function revocableHere(device: Pick<PairedDevice, "remote_revoke">, watching: boolean): boolean {
  return !watching && (device.remote_revoke === undefined || device.remote_revoke === "allowed");
}

/** The account's own row for a PC's device row: one the account let in on that PC, by its account device key. */
export function accountRowOf(device: Pick<PairedDevice, "through_account" | "account_device_key">, rows: readonly RegisteredDevice[]): RegisteredDevice | null {
  if (device.through_account !== true || device.account_device_key === undefined) return null;
  return rows.find(row => row.key === device.account_device_key) ?? null;
}

/**
 * The account device keys of a PC's rows the account let in that the account's list as read here does not name: a
 * device that signed in after the list was read. One string for the set, so a page reads the list again once for it.
 */
export function unlistedAccountKeys(devices: readonly Pick<PairedDevice, "through_account" | "account_device_key">[], rows: readonly RegisteredDevice[]): string {
  return devices.flatMap((d) => d.through_account === true && d.account_device_key !== undefined && accountRowOf(d, rows) === null ? [d.account_device_key] : []).sort().join(" ");
}

/**
 * Removes `row` from the account with a block this sign-in's key signs. Every PC of the account drops the key at its next
 * read of the account and closes its sessions. A retry that finds the key already removed is done too.
 */
export async function blockAccountDevice(service: AccountService, account: string, row: Pick<RegisteredDevice, "key" | "no">, key: SignInKey): Promise<void> {
  if (key.no === null) throw new TypeError("This sign-in's key is not confirmed");
  const record = await signSafetyRecord({ v: 1, kind: "block", account, target: row.key, target_no: row.no,
    signer: key.key.public_spki, signer_no: key.no, signed_at: new Date().toISOString(), nonce: newRecordId() }, key.key.private_key);
  try { await service.removeRegisteredDevice(record); }
  catch (error) {
    // A retry can find the target already gone even though its PC pairings still exist.
    if (!(error instanceof AccountServiceError && error.status === 409 && error.code === "target_removed")) throw error;
  }
}

/**
 * Has this PC and the PCs it is connected to read their account state now, so a removal reaches them at once rather
 * than at their next mailbox pull (every five minutes); a PC out of reach reads it then. Each connected PC pulls its
 * own account state: no account key, token or list is sent across those connections, and a reverse-order block is
 * never handed to a PC as a local freeze line.
 */
export async function refreshConnectedPcs(): Promise<void> {
  const signal = AbortSignal.timeout(8_000);
  const pull = (id: string) => apiFetch(machinePath(id, "account/status?fresh=1"), { signal, cache: "no-store" });
  await Promise.allSettled([pull(LOCAL_MACHINE), fetchMachines(signal).then((machines) =>
    Promise.allSettled(machines.filter((pc) => pc.id !== LOCAL_MACHINE && pc.state === "connected" && !pc.view_only).map((pc) => pull(pc.id))))]);
}

/** This browser's sign-in and its account's devices, read now; null when signed out or from before device management. */
async function readSignedInDevices(): Promise<AccountDevices | null> {
  const session = await indexedAccountService.session();
  const read = session === undefined ? "legacy" : await readAccountDevices(session);
  return read === "legacy" ? null : read;
}

/**
 * The account's devices for this browser's sign-in, read when `on` and again on `reread` and when the window comes back
 * after half a minute; null while signed out, before the first read, or when the account cannot be read. `settled`: the
 * read under way, if one is, has landed: a removal asked about before the first read ends would otherwise be told this
 * page manages no account (staging QA: a phone's dialog opened 180 ms before it).
 */
export function useAccountDevices(on: boolean, load: () => Promise<AccountDevices | null> = readSignedInDevices): { readonly devices: AccountDevices | null; readonly reread: () => void; readonly settled: () => Promise<void> } {
  const [devices, setDevices] = useState<AccountDevices | null>(null);
  const reads = useRef(0);
  const lastRead = useRef(0);
  const pending = useRef<Promise<void>>(Promise.resolve());
  const read = useCallback(() => {
    const mine = ++reads.current;
    lastRead.current = Date.now();
    const landing = load().then((read) => { if (reads.current === mine) setDevices(read); }, () => { if (reads.current === mine) setDevices(null); });
    pending.current = landing;
    return landing;
  }, [load]);
  useEffect(() => {
    if (!on) return;
    void read();
    const focus = () => { if (Date.now() - lastRead.current >= 30_000) void read(); };
    window.addEventListener("focus", focus);
    return () => { reads.current++; window.removeEventListener("focus", focus); };
  }, [on, read]);
  return { devices: on ? devices : null, reread: () => { void read(); }, settled: () => pending.current };
}
