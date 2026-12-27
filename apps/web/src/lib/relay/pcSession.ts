import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { otherPcServer } from "../../../../../next/bridge/lib/relay/otherPc.ts";

/**
 * A PC this host reaches up right now by its own address registration: another route than a relay open the page may have
 * kept a failure of (pcRow `otherRouteUp`). Never from the host's roster kept after carrier loss (rosterLive).
 */
export function addressRouteUp(machine: Pick<Machine, "id" | "state"> & Partial<Pick<Machine, "kind">>, carrierLost: boolean): boolean {
  return machine.kind === "address" && machineOnline(machine) && rosterLive(machine, carrierLost);
}

/** The host roster is stale after carrier loss; viewer-opened trees have independent connections. */
function rosterLive(machine: Pick<Machine, "id">, carrierLost: boolean): boolean {
  return !carrierLost || otherPcServer(machine.id) !== null;
}

/** Remote entries of the live roster, including trees opened on this device independently of the host. */
export function isRemoteRosterPc(machine: Machine): boolean {
  return machine.kind !== "local";
}
export function machineOnline(machine: Pick<Machine, "state">): boolean {
  return machine.state === "connected";
}

/** No active session to supply panes or accept a pane-menu operation. */
export function machineSessionEnded(machine: Pick<Machine, "state">): boolean {
  return machine.state === "disconnected" || machine.state === "error";
}

export interface PcSession {
  readonly resting: boolean;
  readonly errorState: boolean;
  readonly state: Machine["state"];
  /** the PC refused this saved pairing's key, and that ended the session (Machine.pairing_refused) */
  readonly pairingRefused?: true;
}

export function pcSession(machine: Pick<Machine, "id" | "state"> & Partial<Pick<Machine, "pairing_refused">>): PcSession {
  // An intentionally closed session has no observation about whether the PC itself is off.
  const resting = machine.state === "disconnected" && otherPcServer(machine.id) !== null;
  const errorState = machine.state === "error";
  return { resting, errorState, state: machine.state,
    ...(errorState && machine.pairing_refused === true ? { pairingRefused: true as const } : {}) };
}

/** Each PC's session that is up now, by server ID, of the live roster only (rosterLive). */
export function connectedPcSessions(machines: readonly Machine[], carrierLost: boolean): ReadonlyMap<string, ReturnType<typeof pcSession>> {
  const live = new Map<string, ReturnType<typeof pcSession>>();
  for (const machine of machines) {
    const id = machine.relay?.server_id ?? machine.server_id;
    if (!id || !machineOnline(machine) || !rosterLive(machine, carrierLost)) continue;
    live.set(id, pcSession(machine));
  }
  return live;
}
