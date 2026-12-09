import type { Machine } from "../../../shared/machines.ts";
import { otherPcServer } from "./otherPcs.ts";
import { sshFailure } from "../userError.ts";
import { NO_ROSTER_MS } from "./pcHub.ts";

type SessionMachine = Pick<Machine, "state"> & Partial<Pick<Machine, "kind" | "enabled" | "error" | "action_required" | "updating" | "herdr_profile_id" | "failing_ms" | "pairing_refused">>;

// ssh's own lines that it could not connect (its address, name or key did not get it in), never this app's words after it
const SSH_DID_NOT_CONNECT = /connect to host|Could not resolve hostname|Permission denied \(/i;

// the server's words for a relay PC's failed connection (shared/relay-channel.ts, server/relay-pc.ts)
const RELAY_UNREACHABLE = /^(The relay (could not be reached|connection failed|closed the connection|did not answer)|Relay carrier lost during admission)/;
const RELAY_PC_SILENT = /^The PC did not answer through the relay/;
// the PC answered and its herdr did not (server/machines.ts refresh): a session read the server keeps trying
const RELAY_HERDR_AWAY = /^Remote herdr unavailable/;

/**
 * The server is trying a relay PC again after it answered with its herdr away (hung, its socket gone). One such read says
 * nothing yet (a herdr restarting): only a wait as long as a new open's no-roster deadline makes it the PC's failure.
 */
export function herdrAwayOnServer(machine: Partial<Pick<Machine, "state" | "error">> | undefined): boolean {
  return machine?.state === "reconnecting" && typeof machine.error === "string" && RELAY_HERDR_AWAY.test(machine.error);
}

export type MachineAway = "off" | "unreachable" | "refused" | "unresponsive";

export function relayAwayOnServer(machine: Pick<Machine, "state"> & Partial<Pick<Machine, "error">>): MachineAway | null {
  if (machine.state !== "reconnecting" || !machine.error) return null;
  if (machine.error.startsWith("The relay turned this device away")) return "refused";
  if (machine.error.startsWith("The PC did not finish the connection")) return "unresponsive";
  if (RELAY_UNREACHABLE.test(machine.error)) return "unreachable";
  return RELAY_PC_SILENT.test(machine.error) ? "off" : null;
}

/**
 * Whether a PC this server added keeps failing to connect for a reason a later try may clear (it retries on its
 * own: `reconnecting` with the last failure), and which: the relay had nobody for it (`off`, as #4230's PCs list
 * says it), the relay or ssh could not reach it (`unreachable`: ssh's refusal, silence, unknown name or refused key
 * does not prove it off), the relay turned this server away (`refused`), or it answered and did not finish connecting
 * (`unresponsive`: for an SSH PC, any other failure once its tries have failed in a row as long as a relay PC's open may
 * take to bring its roster, NO_ROSTER_MS, so a herdr restarting is waited out on either; Machine.failing_ms).
 * Null for a failure that does not say which (a lost connection, until tries after it fail for that long), what waits
 * on a person (a sign-in, a setup, an update), and a PC herdr or herdr-core manages.
 */
export function machineAway(machine: SessionMachine): MachineAway | null {
  if (!machine.enabled || machine.state !== "reconnecting" || machine.error == null || machine.action_required || machine.updating || machine.herdr_profile_id) return null;
  if (machine.kind === "relay") return relayAwayOnServer(machine);
  if (machine.kind !== "ssh") return null;
  if (SSH_DID_NOT_CONNECT.test(machine.error) && sshFailure(machine.error) !== null) return "unreachable";
  // ssh got in and what came after it kept failing: the PC answered and did not finish connecting
  return (machine.failing_ms ?? 0) >= NO_ROSTER_MS ? "unresponsive" : null;
}

/** Remote entries of the live roster, including trees this hosted page opens but cannot manage on its PC. */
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
  readonly away: MachineAway | null;
  readonly update: boolean;
  /** its login waits on the person's approval (Tailscale SSH in check mode): no failure, and no try fixes it but theirs */
  readonly approval?: boolean;
  /** the PC refused this saved pairing's key, and that ended the session (Machine.pairing_refused) */
  readonly pairingRefused?: true;
}

export function pcSession(machine: SessionMachine & Pick<Machine, "id">): PcSession {
  // An intentionally closed session has no observation about whether the PC itself is off.
  const resting = machine.state === "disconnected" && otherPcServer(machine.id) !== null;
  const errorState = machine.state === "error";
  return { resting, errorState, state: machine.state, away: machineAway(machine), update: machine.action_required === "update_bridge",
    approval: machine.enabled !== false && machine.action_required === "tailscale_check",
    ...(errorState && machine.pairing_refused === true ? { pairingRefused: true as const } : {}) };
}

/** The host roster is stale after carrier loss; viewer-opened trees have independent connections. */
export function connectedPcSessions(machines: readonly Machine[], carrierLost: boolean): ReadonlyMap<string, ReturnType<typeof pcSession>> {
  const live = new Map<string, ReturnType<typeof pcSession>>();
  for (const machine of machines) {
    const id = machine.relay?.server_id ?? machine.server_id;
    if (!id || !machineOnline(machine) || (carrierLost && otherPcServer(machine.id) === null)) continue;
    // A second healthy route to the same PC does not clear the first route's outstanding bridge update.
    if (!live.get(id)?.update) live.set(id, pcSession(machine));
  }
  return live;
}
