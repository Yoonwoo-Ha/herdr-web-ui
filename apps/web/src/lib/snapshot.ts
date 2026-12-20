import { differentStatusOwner } from "../../../../packages/protocol/agent-status.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { PaneFinishCounters, snapshotAfterStatuses, type PaneStatusMessage } from "../../../../packages/protocol/pane-status.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

/** Time the PC already waited for herdr, as told by both the roster and the terminal socket. */
export function snapshotTimeoutMs(error: string | null | undefined): number {
  return Number(/^herdr session\.snapshot timed out after (\d+)ms$/.exec(error ?? "")?.[1] ?? 0);
}

/** A PC's roster row with a pushed status applied, retaining identity on a repeated frame. */
export function machineWithPaneStatus(machine: Machine, message: PaneStatusMessage): Machine {
  return machineWithPaneStatuses(machine, [message]);
}

/**
 * A held frame names only a pane. A replacement bridge's own epoch identifies
 * its frames. Within an epoch, a confirmed handoff makes the old frames
 * ambiguous for that pane alone. A more precise source for the same session
 * still describes the original conversation.
 */
function replayable(before: SessionSnapshot, next: SessionSnapshot, messages: readonly PaneStatusMessage[]) {
  if (next.finish_epoch && before.finish_epoch && next.finish_epoch !== before.finish_epoch) {
    return messages.filter(frame => frame.finish_epoch === next.finish_epoch);
  }
  if (before.herdr_lifetime && next.herdr_lifetime && before.herdr_lifetime !== next.herdr_lifetime) return [];
  const previous = new Map(before.panes.map(pane => [pane.pane_id, pane]));
  const replaced = new Set<string>();
  for (const pane of next.panes) {
    const old = previous.get(pane.pane_id);
    if (old && differentStatusOwner(old, pane)) replaced.add(pane.pane_id);
  }
  return replaced.size ? messages.filter(frame => !replaced.has(frame.pane_id)) : messages;
}

export function machineWithPaneStatuses(machine: Machine, messages: readonly PaneStatusMessage[], before?: SessionSnapshot | null): Machine {
  if (!machine.snapshot || !messages.length) return machine;
  const current = before && before !== machine.snapshot ? replayable(before, machine.snapshot, messages) : messages;
  const snapshot = snapshotAfterStatuses(machine.snapshot, current);
  return snapshot === machine.snapshot ? machine : { ...machine, snapshot };
}

/**
 * Alerts are immediate, rendering waits for the next paint. Track only the
 * counters of this PC's current burst so both consumers reject the same late
 * frames. The full reducer still applies the messages to the latest roster.
 */
export class PaneStatusBuffer {
  readonly messages: PaneStatusMessage[] = [];
  private readonly counters: PaneFinishCounters;

  constructor(private readonly snapshot: Machine["snapshot"]) {
    this.counters = new PaneFinishCounters(snapshot);
  }

  apply(machine: Machine): Machine {
    return machineWithPaneStatuses(machine, this.messages, this.snapshot);
  }

  add(message: PaneStatusMessage): boolean {
    if (!this.counters.accept(message)) return false;
    this.messages.push(message);
    return true;
  }
}
