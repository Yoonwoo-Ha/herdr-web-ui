import type { DeviceStore } from "../devices.ts";
import { accountRowsFor } from "./account-devices.ts";
import type { PcAccountState } from "./pc-binding.ts";

export function deviceStoreRows(state: { stateDir: string; serverId(): string | null; pc: PcAccountState },
  devices: DeviceStore, removing: (key: string) => boolean) {
  return accountRowsFor(state.stateDir, state.serverId, {
    closeSessions: id => devices.closeAccountSessions(id),
    heldByDevicesJson: key => devices.holdsLocalKey(key),
    admits: (key, account) => devices.admitsFromList(key, account) && !removing(key),
    now: Date.now,
    admitOrigin: at => state.pc.admit("remote", "list", null, Date.parse(devices.nextStamp(at))),
  });
}
