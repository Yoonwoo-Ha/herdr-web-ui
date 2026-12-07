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
 * Why this device may not open one of the account's PCs by the account key, first that holds in this order. A pairing
 * saved here is no reason (change 8): the account key opens the account's PCs first, and a finished pairing is only the
 * fallback for a PC that does not take the account's way (an old PC: AccountOpenUnsupportedError).
 * - `introduced_only`: only an account introduction saved it here (security-triage condition 3: nothing this device did
 *   not choose opens by itself);
 * - `no_key`: this sign-in has no account key registered;
 * - `stale_read`: the account's last read failed, so these are the rows kept from before: none opens by them;
 * - `not_trusted`: the PC does not take the account's device list for this key (`accountOpen`), or no key its id names;
 * - `unconfirmed`: the PC has no authenticated mailbox pull (`last_seen_at`); for a press on a new PC, its proved
 *   add completion also confirms it. A directory listing or an admission alone is neither proof;
 * - `new_pc`: inside its 24 hours in the account, as the account service says (`new_until`), or a window that does not
 *   parse (fails closed).
 */
export type PcOpenReason = "introduced_only" | "no_key" | "stale_read" | "not_trusted" | "unconfirmed" | "new_pc";

export type PcOpenability = { readonly open: true; readonly target: AccountTarget } | { readonly open: false; readonly reason: PcOpenReason };

export type AccountOpenIntent = "automatic" | "new_pc_press";

/** Keep the launch hint used by older directories: an update observation took precedence over a stale heartbeat. */
export function accountLaunchOff(pc: Pick<MyPc, "offline" | "outdated">): boolean {
  return pc.offline && !pc.outdated;
}

function trustedAccountRoute(pc: MyPc): MyPc["join"] {
  return pc.accountOpen === true ? pc.join ?? pc.accountRoute : undefined;
}

/** A launch offers a sheet instead of sending a join for a new PC with an account-key route.
 * This only chooses the sheet; the press still goes through pcOpenability with the current read and saved row. */
export function newPcLaunchNeedsPress(pc: MyPc, keyed: boolean): boolean {
  return keyed && isNewAccountPc(pc) && trustedAccountRoute(pc) !== undefined;
}

/**
 * THE rule for opening one of the account's PCs by the account key, as a PC's own page does (security-triage t13r,
 * ruling b): every list and launch asks this, never conditions of its own. `fresh`: the rows come from a read of the
 * account that answered; `keyed`: this sign-in has an account key. A PC added before this device joined
 * (`admitted_before_you`) is no exception: no notice is left that could hold it back. A press on the new PC's own
 * sheet can override only `new_pc`; it is not an account-key shortcut on an ordinary PC's join sheet.
 */
export function pcOpenability(pc: MyPc, here: PcOpenHere): PcOpenability;
export function pcOpenability(pc: MyPc, here: PcOpenHere, intent: AccountOpenIntent): PcOpenability | null;
export function pcOpenability(pc: MyPc, here: PcOpenHere, intent: AccountOpenIntent = "automatic"): PcOpenability | null {
  const saved = here.devices.find((device) => device.server_id === pc.server_id);
  if (saved !== undefined && saved.introduced_at !== undefined) return { open: false, reason: "introduced_only" };
  if (!here.keyed) return { open: false, reason: "no_key" };
  if (!here.fresh) return { open: false, reason: "stale_read" };
  // a PC this device is not paired with carries its route as `join`, one it is paired with as `accountRoute` (myPcs)
  const route = trustedAccountRoute(pc);
  if (route === undefined) return { open: false, reason: "not_trusted" };
  const newPc = isNewAccountPc(pc);
  // A PC can prove its add complete before its first mailbox pull. Only a press in its new window uses that proof.
  const completedNewPcPress = intent === "new_pc_press" && newPc && pc.joined === true;
  if (pc.last_seen_at === null && !completedNewPcPress) return { open: false, reason: "unconfirmed" };
  if (newPc) {
    if (intent !== "new_pc_press") return { open: false, reason: "new_pc" };
  } else if (intent === "new_pc_press") return null;
  // checked by the key and relay its row carries, which myPcs kept only when the key is the one its id names
  return { open: true, target: { server_id: pc.server_id, server_public_key: route.server_public_key, relay: route.relay, name: pc.name, ...(accountLaunchOff(pc) ? { off: true as const } : {}) } };
}
