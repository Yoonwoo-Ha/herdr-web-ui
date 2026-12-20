import type { Access } from "../services/access/access.ts";
import { sameBrowser } from "../services/access/devices.ts";
import type { ServerContext } from "./dispatch.ts";
import type { MachineEventDocument } from "../services/machines/machine-events.ts";
import type { DevicePairedEvent } from "../../../packages/protocol/protocol.ts";
import { shownTo, type JoinViewer } from "../services/access/join-notices.ts";

/** Pairing events visible to this browser's authorized machine-event document. */
export function machinePairingEvents(ctx: ServerContext, access: Access, keys: readonly string[], viewer: JoinViewer): NonNullable<MachineEventDocument["pairings"]> {
  const { services, peer } = ctx;
  const { devices, joins } = services;
  const deviceId = access.level === "full" ? access.device?.id : undefined;
  const openAccess = access.level === "full" && access.via === "open";
  const driving = access.level === "full" && access.role === "drive" && access.via !== "open";
  return { subscribe(listener) {
    // An enrollment excludes its own device (by row, and by key: another row of the same key is that device too) and
    // asking browser. The enrollment closes the gate on the open LAN; this PC's own window is local, never open.
    const ownKey = peer.kind === "relay" ? peer.key : undefined;
    const tells = (event: DevicePairedEvent, origin: readonly string[]) => !openAccess && event.device_id !== deviceId
      && !(ownKey !== undefined && devices.relayKeyOf(event.device_id) === ownKey) && !sameBrowser(origin, keys);
    const stopPaired = devices.onPaired((event, origin) => { if (tells(event, origin)) listener(event); });
    // the devices the account's list let in: this PC's own window alone, as their notice waits for it (shownTo)
    // a join nobody has seen yet waits on the PC for the next window to open, until one window marks it seen for all: this
    // PC's own window, or a device that was here before the join (shownTo)
    for (const join of joins.waiting()) if (shownTo(join, viewer) && tells(join.event, join.origin)) listener(join.event);
    const stopSeen = openAccess ? undefined : joins.onSeen((eventId) => listener({ type: "device-paired-seen", event_id: eventId }));
    const stopRemoved = driving ? devices.onRemoved(listener) : undefined;
    return () => { stopPaired(); stopSeen?.(); stopRemoved?.(); };
  } };
}
