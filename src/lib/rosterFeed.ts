import { MACHINE_ACTIONS_QUERY } from "../../shared/machines.ts";
import type { MachineEventsFallback } from "../../shared/protocol.ts";
import { keepEventStream } from "./eventStream.ts";
import { keepMachineEvents, ROSTER_POLL_MS, type MachineEventHandlers, type MachineEventSocket, type RosterReadHandlers } from "./machineEventStream.ts";

export { ROSTER_POLL_MS };
import type { Transport } from "./transport.ts";


/** Where a roster's stream and its reads go: the page's own transport, or another PC's session. */
export type RosterSource = Pick<Transport, "fetch" | "openEventSource">;

/** The roster read (compact): its rows, or undefined when it failed or was refused. */
export async function readRoster(source: RosterSource): Promise<unknown> {
  try {
    const response = await source.fetch(`/api/machines?compact_agents=1&${MACHINE_ACTIONS_QUERY}`);
    return response.ok ? ((await response.json()) as { machines?: unknown }).machines : undefined;
  } catch { return undefined; }
}

/** The timers a feed runs on: the page's window's, so a test can run them. */
export interface RosterFeedTimers {
  readonly schedule?: (run: () => void, ms: number) => () => void;
  readonly wait?: (run: () => void, ms: number) => () => void;
  /** a page that pauses its reads while hidden, and reads at once when shown (keepStreamOrReads) */
  readonly pause?: RosterReadPause;
}

/** When the reads wait: while `hidden` says so; `onShown` tells when to read again at once. */
export interface RosterReadPause {
  hidden(): boolean;
  onShown(run: () => void): () => void;
}

/**
 * One roster feed, for the page's own PC and for each other PC's row alike: the PC's events over its socket, then its
 * event stream, then its roster read every ROSTER_POLL_MS, each taking over when the one before it cannot carry the
 * roster (keepMachineEvents, keepStreamOrReads). `handlers.polling` hears when the reads carry it.
 */
export function keepRosterFeed(socket: MachineEventSocket, source: RosterSource, handlers: MachineEventHandlers & { polling?(on: boolean): void },
  timers: RosterFeedTimers = {}): () => void {
  return keepMachineEvents(socket, { read: () => readRoster(source), ...handlers },
    (callbacks, use) => keepStreamOrReads(source, { ...callbacks, ...(handlers.polling ? { polling: handlers.polling } : {}) }, use, ROSTER_POLL_MS, timers.schedule, timers.pause),
    timers.wait);
}

/**
 * The roster's stream, or its read in its place, once a PC's socket no longer carries its events: a PC ends them once its
 * roster outgrows what it queues for a slow carrier, and a PC from before account devices had a paired device's rights
 * refuses the stream to a device the account let in (local_only), whose one roster read there is GET /api/machines. From the stream's first failure
 * until it opens, that read is made every ROSTER_POLL_MS and told as the stream's roster. A PC that named that read when it
 * ended the events (`use: "poll"`) is never asked for the stream: the reads begin at once. `polling` is told each time the
 * reads start or stop standing in for the stream, so a header can say the roster is read, not pushed.
 */
export function keepStreamOrReads(source: RosterSource, handlers: RosterReadHandlers & { polling?(on: boolean): void },
  // never optional: a caller that drops what the PC named would knock on the refused stream again
  use: MachineEventsFallback | undefined, every = ROSTER_POLL_MS, schedule = (run: () => void, ms: number): (() => void) => { const timer = setInterval(run, ms); return () => clearInterval(timer); },
  pause?: RosterReadPause): () => void {
  let stopped = false;
  let stopPoll: (() => void) | undefined;
  // each run of reads, from a refusal of the stream to its opening or the end: a read answered after its run is dropped
  let round = 0;
  let reading: number | undefined;
  // the reads stand in for the stream: what they found is what the row is told, not each failed retry of the stream
  let read = false;
  const reads = (on: boolean): void => { if (read === on) return; read = on; handlers.polling?.(on); };
  const poll = async (): Promise<void> => {
    // a hidden page reads nothing; it reads at once when shown (onShown below)
    if (pause?.hidden() === true) return;
    const mine = round;
    if (reading === mine) return;
    reading = mine;
    const ticket = handlers.ledger?.begin();
    const machines = await readRoster(source);
    if (reading === mine) reading = undefined;
    if (mine !== round || !Array.isArray(machines)) {
      if (ticket !== undefined) handlers.ledger?.end(ticket);
      if (mine === round && read) { reads(false); handlers.lost(); }
      return;
    }
    if (!read) { reads(true); handlers.opened(); }
    handlers.message(new MessageEvent("message", { data: JSON.stringify({ type: "machines", machines }) }), ticket);
  };
  const endPoll = (): void => { stopPoll?.(); stopPoll = undefined; reads(false); round += 1; };
  // shown again while the reads stand in for the stream: one at once, as the page's own poll does
  const stopShown = pause?.onShown(() => { if (stopPoll) void poll(); });
  if (use === "poll") {
    stopPoll = schedule(() => { void poll(); }, every);
    void poll();
    return () => { stopped = true; endPoll(); stopShown?.(); };
  }
  const stopStream = keepEventStream(`/api/machines/events?compact_agents=1&${MACHINE_ACTIONS_QUERY}`, {
    ...handlers,
    opened: () => { endPoll(); handlers.opened(); },
    lost: () => { if (!read) handlers.lost(); },
    closed: () => {
      if (!read) handlers.closed();
      if (stopPoll || stopped) return;
      stopPoll = schedule(() => { void poll(); }, every);
      void poll();
    },
  }, (url) => source.openEventSource(url));
  return () => { stopped = true; endPoll(); stopStream(); stopShown?.(); };
}
