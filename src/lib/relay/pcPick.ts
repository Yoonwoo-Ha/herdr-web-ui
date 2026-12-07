/** Which saved PCs the hosted shell opens by itself (shell.tsx): a launch, and a move off a PC that went away. */
import { isNewAccountPc, type MyPc } from "../account/myPcs.ts";
import type { RelayDevice } from "./device.ts";
import type { AccountOtherPc } from "./otherPcs.ts";
import type { ProbeTarget } from "./pcStatus.ts";

/**
 * The saved PCs this device opens without a press: a finished pairing (a row with no device id would ask to pair again)
 * made on this device by hand. Never one an account introduction alone saved (introduced_at): security-triage
 * condition 3, nothing this device did not choose opens by itself.
 */
export function openablePcs(devices: readonly RelayDevice[]): RelayDevice[] {
  return devices.filter((device) => device.device_id !== null && device.introduced_at === undefined);
}

/** `off`: the account has not heard from it lately (myPcs `offline`), so it is off until a check answers */
export type AccountTarget = ProbeTarget & { readonly off?: true };

/**
 * Why this device may not open one of the account's PCs by the account key, first that holds in this order:
 * - `paired_here`: a finished pairing here opens it, its own way;
 * - `unfinished_pairing`: a pairing here never finished (no device id): finish it, or forget it, before the account opens it;
 * - `introduced_only`: only an account introduction saved it here (security-triage condition 3: nothing this device did
 *   not choose opens by itself);
 * - `no_key`: this sign-in has no account key registered;
 * - `stale_read`: the account's last read failed, so these are the rows kept from before: none opens by them;
 * - `not_trusted`: the PC does not take the account's device list for this key (`accountOpen`), or no key its id names;
 * - `unconfirmed`: the PC never pulled this account's mailbox with its server proof (`last_seen_at`), since anyone can
 *   list any PC in their directory;
 * - `new_pc`: inside its 24 hours in the account, as the account service says (`new_until`), or a window that does not
 *   parse (fails closed).
 */
export type PcOpenReason = "paired_here" | "unfinished_pairing" | "introduced_only" | "no_key" | "stale_read" | "not_trusted" | "unconfirmed" | "new_pc";

export type PcOpenability = { readonly open: true; readonly target: AccountTarget } | { readonly open: false; readonly reason: PcOpenReason };

/**
 * THE rule for opening one of the account's PCs by the account key, as a PC's own page does (security-triage t13r,
 * ruling b): every list and launch asks this, never conditions of its own. `fresh`: the rows come from a read of the
 * account that answered; `keyed`: this sign-in has an account key. A PC added before this device joined
 * (`admitted_before_you`) is no exception: no notice is left that could hold it back.
 */
export function pcOpenability(pc: MyPc, here: { readonly devices: readonly RelayDevice[]; readonly fresh: boolean; readonly keyed: boolean }): PcOpenability {
  const saved = here.devices.find((device) => device.server_id === pc.server_id);
  if (pc.paired || (saved !== undefined && saved.device_id !== null && saved.introduced_at === undefined)) return { open: false, reason: "paired_here" };
  if (saved !== undefined && saved.device_id === null) return { open: false, reason: "unfinished_pairing" };
  if (saved !== undefined) return { open: false, reason: "introduced_only" };
  if (!here.keyed) return { open: false, reason: "no_key" };
  if (!here.fresh) return { open: false, reason: "stale_read" };
  if (pc.join === undefined || pc.accountOpen !== true) return { open: false, reason: "not_trusted" };
  if (pc.last_seen_at === null) return { open: false, reason: "unconfirmed" };
  if (isNewAccountPc(pc)) return { open: false, reason: "new_pc" };
  // checked by the key and relay its row carries, which myPcs kept only when the key is the one its id names
  return { open: true, target: { server_id: pc.server_id, server_public_key: pc.join.server_public_key, relay: pc.join.relay, name: pc.name, ...(pc.state === "offline" ? { off: true as const } : {}) } };
}

/** The account's PCs this device may open by itself through the account key (pcOpenability), for a sign-in with a key. */
export function accountOpenablePcs(pcs: readonly MyPc[], here: { readonly account: string; readonly devices: readonly RelayDevice[]; readonly fresh: boolean }): AccountTarget[] {
  return pcs.flatMap((pc) => {
    const openability = pcOpenability(pc, { devices: here.devices, fresh: here.fresh, keyed: true });
    return openability.open ? [openability.target] : [];
  });
}

/**
 * The account's PCs a list shows beside this device's own pairings (OtherPcs): each that finished joining the account,
 * with a key and relay its id vouches for, and that no pairing here lists already. `open` and `reason` are
 * pcOpenability's: a row that does not open says why (a pairing here that never finished among them, which no longer
 * hides that the account's way is held back).
 */
export function accountOtherRows(pcs: readonly MyPc[], here: { readonly devices: readonly RelayDevice[]; readonly fresh: boolean; readonly keyed: boolean }): AccountOtherPc[] {
  return pcs.flatMap((pc): AccountOtherPc[] => {
    if (pc.joined !== true || pc.join === undefined) return [];
    const openability = pcOpenability(pc, here);
    // a pairing here lists it already (this device's own rows), an introduced one too
    if (!openability.open && (openability.reason === "paired_here" || openability.reason === "introduced_only")) return [];
    const row = { server_id: pc.server_id, name: pc.name, relay: pc.join.relay, server_public_key: pc.join.server_public_key, off: pc.state === "offline" };
    return [openability.open ? { ...row, open: true } : { ...row, open: false, reason: openability.reason }];
  });
}

export function lastFirst<T extends { readonly server_id: string }>(devices: readonly T[], last: string | null): T[] {
  return [...devices.filter((device) => device.server_id === last), ...devices.filter((device) => device.server_id !== last)];
}

/**
 * The PCs a launch opened in this tab that turned out off on their own page: the launch goes on with the others, and
 * never back to one of these, so it ends once every saved PC was tried.
 */
const LAUNCH_TRIED = "ovis-launch-tried";

export function launchTried(): string[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(LAUNCH_TRIED) ?? "[]");
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}

export function keepLaunchTried(serverIds: readonly string[]): void {
  try {
    if (serverIds.length === 0) sessionStorage.removeItem(LAUNCH_TRIED);
    else sessionStorage.setItem(LAUNCH_TRIED, JSON.stringify([...new Set(serverIds)]));
  } catch { /* no storage: a launch that goes on may try a PC found off again, once per page */ }
}
