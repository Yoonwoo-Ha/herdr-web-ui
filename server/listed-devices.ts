import type { PairedDevice } from "../shared/protocol.ts";
import type { Access } from "./access.ts";
import type { DeviceConnections, DeviceStore } from "./devices.ts";

export const managesDevices = (access: Access): boolean => access.level === "full" && access.role === "drive" && access.via !== "portal";

/** /api/devices and smaller projections use the same rows and the same disclosure of live connections. */
export function listedDevices(store: DeviceStore, access: Access, connections?: DeviceConnections["list"]): PairedDevice[] {
  const caller = access.level === "full" ? access.device?.id ?? null : null;
  const manager = managesDevices(access);
  const live = manager ? connections?.() : undefined;
  return [...store.list(caller, access.level === "full" && access.role === "drive"), ...store.listAccountJoined(caller, manager)]
    .map(row => { const connection = live?.get(row.id); return connection ? { ...row, connection } : row; });
}
