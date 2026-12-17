import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { RelayUsage } from "../../../../packages/protocol/protocol.ts";
import { fetchRelayUsage } from "./api.ts";
import { usePcPoll, type PcPollTiming } from "./pcPoll.ts";
import { machineOnline } from "./relay/pcSession.ts";
import { relayUsed } from "./relayUsage.ts";

/** Asked again a minute after each answer: the sums move slowly, and an ask that reaches its PC through the relay is itself counted there. */
const RELAY_USAGE_TIMING: PcPollTiming = { pollMs: 60_000, staleMs: 5 * 60_000 };

/**
 * What `machine` sent and received through the relay, as that PC counted itself; null while it has nothing to show (it
 * passed nothing through the relay, has not answered, or cannot say). The PC this page talks to answers whatever its
 * herdr does. Another PC that is away is asked nothing (an ask would hurry its reconnect), nor is an hc machine: its
 * server runs on this PC and has no relay of its own.
 */
export function useRelayUsage(machine: Machine): RelayUsage | null {
  const asked = machine.kind === "local" || (machineOnline(machine) && machine.kind !== "hc");
  // the key only says when a PC that could not say is worth asking again: it is never shown
  const { answer } = usePcPoll(fetchRelayUsage, RELAY_USAGE_TIMING, machine.id, asked, `${machine.state}:${machine.source_boot_id ?? ""}`);
  return asked && answer !== null && relayUsed(answer) ? answer : null;
}
