import type { Machine } from "../../shared/machines.ts";
import { pcRow, type PcRow } from "../lib/relay/pcRow.ts";
import { pcSession } from "../lib/relay/pcSession.ts";
import { asksChoice } from "./FoundHerdrChoices.tsx";
import type { StatusDotState } from "./StatusDot.tsx";

export function asksWhatToConnect(machine: Machine): boolean {
  return machine.action_required === "choose_herdr" && asksChoice(machine.error, machine.found_herdr_sessions ?? [], machine.found_ovis ?? []);
}

/** Setup and failures belong to the session. A closed session alone is not evidence that the account PC is off. */
export function machineStatusDot(machine: Machine, row = pcRow({ session: pcSession(machine) }), directory?: ReadonlyMap<string, { readonly row: PcRow }>): StatusDotState | null {
  if (machine.action_required === "setup" || asksWhatToConnect(machine)) return "needs-you";
  const id = machine.relay?.server_id ?? machine.server_id;
  const account = id === undefined ? undefined : directory?.get(id);
  if (account && (row.dot === undefined || (row.word === "disconnected" && account.row.dot === undefined))) return null;
  // a newly joined PC no check of runs yet (pcRow's idle Checking…) waits for one: never drawn as an off PC
  return row.dot ?? (row.word === "checking" ? "checking" : "offline");
}
