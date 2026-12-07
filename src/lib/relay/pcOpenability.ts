import type { MyPc } from "../account/myPcs.ts";
import type { RelayDevice } from "./device.ts";
import type { ProbeTarget } from "./pcStatus.ts";

export interface PcOpenHere {
  readonly devices: readonly RelayDevice[];
  readonly fresh: boolean;
  readonly keyed: boolean;
}

/**
 * A one-press admission has its own lifetime, independent of the pairing-window freshness. The account service sends
 * `new_until` only while its own clock is inside the window (account src/pc-view.ts), so a window it sent is open: this
 * device's clock, which may run fast, never ends one. A list read longer ago holds until it is read again (fails closed).
 */
export function isNewAccountPc(pc: { readonly new_until?: string | null | undefined; readonly new_until_unreadable?: true }): boolean {
  // a window that does not parse may still be open: every caller fails closed (security-triage condition 3)
  return pc.new_until_unreadable === true || pc.new_until != null;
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

/** Keep the launch hint used by older directories: an update observation took precedence over a stale heartbeat. */
export function accountLaunchOff(pc: Pick<MyPc, "offline" | "outdated">): boolean {
  return pc.offline && !pc.outdated;
}

/**
 * THE rule for opening one of the account's PCs by the account key, as a PC's own page does (security-triage t13r,
 * ruling b): every list and launch asks this, never conditions of its own. `fresh`: the rows come from a read of the
 * account that answered; `keyed`: this sign-in has an account key. A PC added before this device joined
 * (`admitted_before_you`) is no exception: no notice is left that could hold it back.
 */
export function pcOpenability(pc: MyPc, here: PcOpenHere): PcOpenability {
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
  return { open: true, target: { server_id: pc.server_id, server_public_key: pc.join.server_public_key, relay: pc.join.relay, name: pc.name, ...(accountLaunchOff(pc) ? { off: true as const } : {}) } };
}
