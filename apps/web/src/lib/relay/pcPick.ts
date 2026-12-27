/** Which saved PCs the hosted shell opens by itself (shell.tsx): a launch, and a move off a PC that went away. */
import type { MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";
import type { RelayDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import type { AccountOtherPc } from "./otherPcs.ts";
import { accountLaunchOff, type PcOpenHere } from "../../../../../next/bridge/lib/relay/pcOpenability.ts";
import { pcRow } from "./pcRow.ts";
export { accountOpenablePcs } from "../../../../../next/bridge/lib/relay/pcHub.ts";
export { pcOpenability, type AccountTarget, type PcOpenReason, type PcOpenability } from "../../../../../next/bridge/lib/relay/pcOpenability.ts";

/** Saved PCs whose pairing has a device id. */
export function openablePcs(devices: readonly RelayDevice[]): RelayDevice[] {
  return devices.filter((device) => device.device_id !== null);
}

/**
 * The account's PCs a list shows beside this device's own pairings (OtherPcs): each that finished joining the account,
 * with a key and relay its id vouches for, and that no pairing here lists already. `open` and `reason` are
 * pcOpenability's: a row that does not open says why. A pairing here that never finished lists nothing of its own, so its
 * PC is listed here, and the account key opens it (change 8).
 */
export function accountOtherRows(pcs: readonly MyPc[], here: PcOpenHere & { readonly devices: readonly RelayDevice[]; readonly unread?: boolean }): AccountOtherPc[] {
  return pcs.flatMap((pc): AccountOtherPc[] => {
    if (pc.joined !== true || pc.join === undefined) return [];
    // a pairing here lists it already (this device's own rows)
    const saved = here.devices.find((device) => device.server_id === pc.server_id);
    if (pc.paired || (saved !== undefined && saved.device_id !== null)) return [];
    const { open: openability } = pcRow({ pc, here });
    const row = { server_id: pc.server_id, name: pc.name, relay: pc.join.relay, server_public_key: pc.join.server_public_key, off: accountLaunchOff(pc),
      ...(here.unread ? {} : { lastSeenAt: pc.last_seen_at }) };
    return [openability.open ? { ...row, open: true } : { ...row, open: false, reason: openability.reason }];
  });
}

export function lastFirst<T extends { readonly server_id: string }>(devices: readonly T[], last: string | null): T[] {
  return [...devices.filter((device) => device.server_id === last), ...devices.filter((device) => device.server_id !== last)];
}
