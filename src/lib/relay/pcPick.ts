/** Which saved PCs the hosted shell opens by itself (shell.tsx): a launch, and a move off a PC that went away. */
import type { MyPc } from "../account/myPcs.ts";
import type { RelayDevice } from "./device.ts";
import type { AccountOtherPc } from "./otherPcs.ts";
import { accountLaunchOff, type PcOpenHere } from "./pcOpenability.ts";
import { pcRow } from "./pcRow.ts";
export { accountOpenablePcs } from "./pcHub.ts";
export { pcOpenability, type AccountTarget, type PcOpenReason, type PcOpenability } from "./pcOpenability.ts";

/**
 * The saved PCs this device opens without a press: a finished pairing (a row with no device id would ask to pair again)
 * made on this device by hand. Never one an account introduction alone saved (introduced_at): security-triage
 * condition 3, nothing this device did not choose opens by itself.
 */
export function openablePcs(devices: readonly RelayDevice[]): RelayDevice[] {
  return devices.filter((device) => device.device_id !== null && device.introduced_at === undefined);
}

/**
 * The account's PCs a list shows beside this device's own pairings (OtherPcs): each that finished joining the account,
 * with a key and relay its id vouches for, and that no pairing here lists already. `open` and `reason` are
 * pcOpenability's: a row that does not open says why. A pairing here that never finished lists nothing of its own, so its
 * PC is listed here, and the account key opens it (change 8).
 */
export function accountOtherRows(pcs: readonly MyPc[], here: PcOpenHere): AccountOtherPc[] {
  return pcs.flatMap((pc): AccountOtherPc[] => {
    if (pc.joined !== true || pc.join === undefined) return [];
    // a pairing here lists it already (this device's own rows), an introduced one too
    const saved = here.devices.find((device) => device.server_id === pc.server_id);
    if (pc.paired || (saved !== undefined && saved.device_id !== null)) return [];
    const { open: openability } = pcRow({ pc, here });
    const row = { server_id: pc.server_id, name: pc.name, relay: pc.join.relay, server_public_key: pc.join.server_public_key, off: accountLaunchOff(pc) };
    return [openability.open ? { ...row, open: true } : { ...row, open: false, reason: openability.reason }];
  });
}

export function lastFirst<T extends { readonly server_id: string }>(devices: readonly T[], last: string | null): T[] {
  return [...devices.filter((device) => device.server_id === last), ...devices.filter((device) => device.server_id !== last)];
}
