/** Which saved PCs the hosted shell opens by itself (shell.tsx): a launch, and a move off a PC that went away. */
import type { MyPc } from "../account/myPcs.ts";
import type { RelayDevice } from "./device.ts";
import type { AccountOtherPc } from "./otherPcs.ts";
import { accountLaunchOff, pcOpenability, type AccountTarget, type PcOpenHere } from "./pcOpenability.ts";
import { pcRow } from "./pcRow.ts";
export { pcOpenability, type AccountTarget, type PcOpenReason, type PcOpenability } from "./pcOpenability.ts";

/**
 * The saved PCs this device opens without a press: a finished pairing (a row with no device id would ask to pair again)
 * made on this device by hand. Never one an account introduction alone saved (introduced_at): security-triage
 * condition 3, nothing this device did not choose opens by itself.
 */
export function openablePcs(devices: readonly RelayDevice[]): RelayDevice[] {
  return devices.filter((device) => device.device_id !== null && device.introduced_at === undefined);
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
export function accountOtherRows(pcs: readonly MyPc[], here: PcOpenHere): AccountOtherPc[] {
  return pcs.flatMap((pc): AccountOtherPc[] => {
    if (pc.joined !== true || pc.join === undefined) return [];
    const { open: openability } = pcRow({ pc, here });
    // a pairing here lists it already (this device's own rows), an introduced one too
    if (!openability.open && (openability.reason === "paired_here" || openability.reason === "introduced_only")) return [];
    const row = { server_id: pc.server_id, name: pc.name, relay: pc.join.relay, server_public_key: pc.join.server_public_key, off: accountLaunchOff(pc) };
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
