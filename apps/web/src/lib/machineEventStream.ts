import { isPaneStatusMessage } from "../../../../packages/protocol/pane-status.ts";
import type { Machine, MachineEvent } from "../../../../packages/protocol/machines.ts";
import type { MachineEventsFallback } from "../../../../packages/protocol/protocol.ts";
import { CompactAgentsError, expandMachine, expandMachineEvent, type WireMachineEvent } from "../../../../packages/protocol/compact-agents.ts";
import type { HerdrSocket } from "./ws.ts";
import type { EventStreamHandlers } from "./eventStream.ts";
import { RosterLedger, type RosterAnswer } from "./rosterLedger.ts";

/** The fallback's handlers: a roster it read itself comes with the ticket `ledger` gave that read when it began. */
export type RosterReadHandlers = Omit<EventStreamHandlers, "message"> & {
  message(event: MessageEvent<string>, ticket?: number): void;
  readonly ledger?: RosterLedger;
};

export type MachineEventHandlers = Omit<EventStreamHandlers, "message"> & {
  /** a roster (`machines`) comes with `answer`, what it changes of the rows shown: a roster older than them never comes */
  message(event: MachineEvent, kept: ReadonlySet<string>, answer?: RosterAnswer): void;
  previous(machineId: string): Machine | undefined;
  unreadable(machineIds: readonly string[]): void;
  /** the roster read (GET /api/machines?compact_agents=1): with it, a PC that offers notice tells only the roster's revision */
  read?(): Promise<unknown>;
  /** the order of this feed's rosters, shared with the reads its owner makes itself (rosterLedger.ts) */
  readonly ledger?: RosterLedger;
};

export type MachineEventSocket = Pick<HerdrSocket, "on" | "onDisconnect" | "connect" | "machineEventsAvailable" | "machineEventsNotify" | "outputStopped" | "setMachineEvents">;

export const MACHINE_EVENTS_SETTLE_MS = 5_000;
/** How often a roster is read while its PC's socket and stream do not carry it, and again after a notice's read failed. */
export const ROSTER_POLL_MS = 5_000;

/**
 * `fallback` takes the events once the socket cannot, with what the PC named to use in their place, if it named it
 * (rosterFeed.ts keepStreamOrReads). A PC that named its roster read keeps it for as long as this runs: its socket coming
 * back is no reason to subscribe again, which would only push the roster that overflowed it once more.
 */
export function keepMachineEvents(socket: MachineEventSocket, handlers: MachineEventHandlers,
  fallback: (handlers: RosterReadHandlers, use: MachineEventsFallback | undefined) => () => void,
  wait: (run: () => void, ms: number) => () => void = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); }): () => void {
  const ledger = handlers.ledger ?? new RosterLedger();
  let subscribed = false;
  let stopped = false;
  let endedByServer = false;
  // what the PC named in place of the socket's events when it ended them: for this connection, or, the read, for good
  let use: MachineEventsFallback | undefined;
  let stopFallback: (() => void) | undefined;
  let stopWaiting: (() => void) | undefined;
  const settled = () => { stopWaiting?.(); stopWaiting = undefined; };
  // the subscription asked for notice: each machines-changed is read, one read at a time, and once more for any that came
  // during it; a read from before the subscription ended (`round`) is dropped
  let notifying = false;
  let round = 0;
  let reading = false;
  let readAgain = false;
  // a failed read is tried again: an idle PC may send no further notice, and a row has no other read
  let stopRetry: (() => void) | undefined;
  const cancelRetry = (): void => { stopRetry?.(); stopRetry = undefined; };
  // a roster without a ticket was pushed: it is the newest
  const deliver = (event: WireMachineEvent, ticket?: number) => {
    const kept = new Set<string>();
    const read = <T>(machineId: string, expand: () => T, previous: () => T): T => {
      try { return expand(); } catch (error) {
        if (!(error instanceof CompactAgentsError)) throw error;
        kept.add(machineId);
        return previous();
      }
    };
    if (event.type === "machines") {
      const machines = event.machines.map((machine) => read(machine.id, () => expandMachine(machine), () => ({ ...machine, snapshot: handlers.previous(machine.id)?.snapshot ?? null })));
      const answer = ledger.answer(machines, ticket, kept);
      if (answer === null) return;
      handlers.message({ ...event, machines }, kept, answer);
    } else {
      const payload = read(event.type === "machine-message" ? event.machine_id : "", (): MachineEvent | null => expandMachineEvent(event), () => null);
      if (payload?.type === "machine-message" && payload.message.type === "pane-status") {
        if (!isPaneStatusMessage(payload.message)) return;
        ledger.status(payload.machine_id, payload.message);
      }
      if (payload) handlers.message(payload, kept);
    }
    if (kept.size > 0) handlers.unreadable([...kept]);
  };
  const readRoster = (): void => {
    if (reading) { readAgain = true; return; }
    reading = true; readAgain = false;
    cancelRetry();
    const mine = round;
    const ticket = ledger.begin();
    void handlers.read!().then((machines) => {
      if (stopped || mine !== round) { ledger.end(ticket); return; }
      if (Array.isArray(machines)) { deliver({ type: "machines", machines } as WireMachineEvent, ticket); return; }
      ledger.end(ticket);
      stopRetry = wait(() => { stopRetry = undefined; if (!stopped && subscribed && mine === round) readRoster(); }, ROSTER_POLL_MS);
    }, () => { ledger.end(ticket); }).finally(() => {
      if (mine !== round) return;
      reading = false;
      if (readAgain && !stopped && subscribed) readRoster();
    });
  };
  const openFallback = () => {
    settled();
    if (stopFallback) return;
    stopFallback = fallback({ ...handlers, ledger, message: (event, ticket) => {
      let wire: WireMachineEvent;
      try { wire = JSON.parse(event.data) as WireMachineEvent; } catch { if (ticket !== undefined) ledger.end(ticket); return; }
      deliver(wire, ticket);
    } }, use);
  };
  const choose = () => {
    if (stopped) return;
    const available = socket.machineEventsAvailable;
    if (available && !endedByServer) {
      settled();
      stopFallback?.(); stopFallback = undefined;
      if (subscribed) return;
      subscribed = true;
      notifying = handlers.read !== undefined && socket.machineEventsNotify === true;
      handlers.opened();
      socket.setMachineEvents(true, notifying);
    } else if (available === false || endedByServer || socket.outputStopped) {
      openFallback();
    } else if (!stopFallback && !stopWaiting) {
      stopWaiting = wait(() => { stopWaiting = undefined; if (!stopped) openFallback(); }, MACHINE_EVENTS_SETTLE_MS);
    }
  };
  const lose = () => {
    round += 1; reading = false; readAgain = false; cancelRetry();
    if (subscribed) { subscribed = false; handlers.lost(); }
  };
  const offMessage = socket.on((message) => {
    if (stopped) return;
    if (message.type === "features" || message.type === "snapshot") choose();
    else if (message.type === "machine-event" && subscribed) deliver(message.event);
    else if (message.type === "machines-changed" && subscribed && notifying) readRoster();
    else if (message.type === "machine-events-ended") { endedByServer = true; use = message.use; lose(); choose(); }
    else if (message.type === "error" && message.code === "output_stalled") choose();
  });
  const offDisconnect = socket.onDisconnect(() => {
    if (use !== "poll") { endedByServer = false; use = undefined; }
    lose();
    choose();
  });
  choose();
  socket.connect();
  return () => {
    if (stopped) return;
    stopped = true;
    offMessage(); offDisconnect(); stopFallback?.(); settled(); cancelRetry();
    if (subscribed) socket.setMachineEvents(false);
  };
}
