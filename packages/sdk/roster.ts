import { CompactAgentsError, expandMachine, type WireMachine } from "../protocol/compact-agents.ts";
import { MACHINE_ACTIONS_QUERY, type MachineRoster } from "../protocol/machines.ts";

interface RosterOptions {
  compact?: boolean | undefined;
  verifySourceBoot?: string | undefined;
  actions?: boolean;
  /** an event stream that takes `browser-panels` events (packages/protocol/socket-frames.ts) */
  browserPanels?: boolean;
  signal?: AbortSignal | undefined;
}

export function rosterPath(options: RosterOptions, events = false): string {
  const params = [];
  if (options.verifySourceBoot !== undefined) params.push(`verify_source_boot=${encodeURIComponent(options.verifySourceBoot)}`);
  if (options.compact) params.push("compact_agents=1");
  if (options.actions) params.push(MACHINE_ACTIONS_QUERY);
  if (options.browserPanels) params.push("browser_panels=1");
  return `/api/machines${events ? "/events" : ""}${params.length ? "?" + params.join("&") : ""}`;
}

type WireRoster = Omit<MachineRoster, "machines"> & { machines: WireMachine[] };

/** An old bridge can ignore compaction. Retry an unreadable compact answer once with all fields. */
export async function readMachineRoster(
  read: (path: string, init: RequestInit) => Promise<WireRoster>,
  options: RosterOptions,
): Promise<MachineRoster> {
  const init: RequestInit = { method: "GET", ...(options.signal && { signal: options.signal }) };
  if (options.compact) {
    const body = await read(rosterPath(options), init);
    try {
      return { ...body, machines: body.machines.map(expandMachine) };
    } catch (error) {
      // Boot verification may reconnect a machine. Never repeat it automatically.
      if (!(error instanceof CompactAgentsError) || options.verifySourceBoot !== undefined) throw error;
    }
  }

  return await read(rosterPath({ ...options, compact: false }), init) as MachineRoster;
}
