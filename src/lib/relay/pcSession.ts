import type { Machine } from "../../../shared/machines.ts";
import { otherPcServer } from "./otherPcs.ts";
import { sshFailure } from "../userError.ts";

type SessionMachine = Pick<Machine, "state"> & Partial<Pick<Machine, "kind" | "enabled" | "error" | "action_required" | "updating" | "herdr_profile_id">>;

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
 * says it), the relay or ssh could not reach it (`unreachable`: ssh's refusal or silence does not prove it off),
 * the relay turned this server away (`refused`), or it answered and did not finish connecting (`unresponsive`).
 * Null for a failure that does not say which (a lost connection, until the next try's), anything a later try cannot
 * clear (a refusal for good, a sign-in, a setup, an update), and a PC herdr or herdr-core manages.
 */
export function machineAway(machine: SessionMachine): MachineAway | null {
  if (!machine.enabled || machine.state !== "reconnecting" || machine.error == null || machine.action_required || machine.updating || machine.herdr_profile_id) return null;
  if (machine.kind === "relay") return relayAwayOnServer(machine);
  if (machine.kind !== "ssh" || !/connect to host/i.test(machine.error)) return null;
  const reason = sshFailure(machine.error)?.reason;
  return reason === "refused" || reason === "timeout" || reason === "unreachable" ? "unreachable" : null;
}

export function machineOnline(machine: Pick<Machine, "state">): boolean {
  return machine.state === "connected";
}

/** No active session to supply panes or accept a pane-menu operation. */
export function machineSessionEnded(machine: Pick<Machine, "state">): boolean {
  return machine.state === "disconnected" || machine.state === "error";
}

export function pcSession(machine: SessionMachine & Pick<Machine, "id">) {
  // An intentionally closed session has no observation about whether the PC itself is off.
  const resting = machine.state === "disconnected" && otherPcServer(machine.id) !== null;
  return { resting, errorState: machine.state === "error", state: machine.state, away: machineAway(machine), update: machine.action_required === "update_bridge" };
}
