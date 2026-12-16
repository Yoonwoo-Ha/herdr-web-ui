import type { Machine } from "../../../../packages/protocol/machines.ts";
import { isBackgroundRole, ROLE_TOKEN } from "../../../../packages/protocol/pane-tokens.ts";
import { nestHelpers, sidebarAgents, type SidebarAgent } from "../../../../packages/protocol/agent-roster.ts";
import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import { activityOrder } from "./sidebarOrder.ts";
import { knownStatus } from "./status.ts";
import { sidebarPinKey, splitPinnedRows } from "./sidebarPins.ts";
import { nestRows } from "../../../../packages/protocol/attention.ts";

export { nestHelpers } from "../../../../packages/protocol/agent-roster.ts";

export { AGENT_GROUPS, agentGroup, groupAgentRows, type AgentGroup, type AgentGroupOptions } from "../../../../packages/protocol/attention.ts";

export interface AgentRow { machine: Machine; entry: SidebarAgent }

export interface AgentRosterOptions {
  byActivity: boolean;
  /**
   * local patch 25: agents at work first by when they started (HerdrPane.changed_at), then the rest by the time of
   * their last answer (HerdrPane.replied_at), across PCs; reverse: the oldest first within each
   */
  byReply?: boolean;
  /** Activity the other way: an agent that needs you still first, then the oldest change first */
  reverse?: boolean;
  seqs(machineId: string): ReadonlyMap<string, number>;
  /** the change time Activity orders several PCs' rows by (lib/sidebarActivity.tsx keeps a held row's); absent, the pane's own */
  changedAt?: ((machineId: string, pane: SidebarAgent["pane"]) => number | undefined) | undefined;
  pinned: readonly string[];
}

/**
 * Agent rows as the list draws them: pinned first, then herdr's order or Activity. With agents on
 * more than one PC, Activity orders them across PCs by the hub's change times
 * (HerdrPane.changed_at, or the time `changedAt` keeps for a row held at work), never by two PCs' own counters, which
 * count from origins of their own;
 * rows with no time yet keep their PC's Activity order after the dated ones, and helpers stay
 * right under their agent.
 */
export function agentRoster(machines: readonly Machine[], options: AgentRosterOptions): { pinned: AgentRow[]; rest: AgentRow[] } {
  const byActivity = options.reverse ? oldestFirst : activityOrder;
  const rows = machines.flatMap((machine) => {
    const agents = sidebarAgents(machine.snapshot);
    return nestHelpers(options.byActivity ? byActivity(agents, (entry) => entry.pane, options.seqs(machine.id)) : agents).map((entry): AgentRow => ({ machine, entry }));
  });
  const keyOf = ({ machine, entry }: AgentRow): string => sidebarPinKey(machine.id, entry.pane.pane_id);
  if (options.byReply) {
    const ordered = nestRows(replyOrder(rows, ({ entry: { pane } }) => ({ working: pane.agent_status === "working", startedAt: pane.changed_at, repliedAt: pane.replied_at }), options.reverse === true), keyOf,
      ({ machine, entry }) => entry.pane.parent_pane_id === undefined ? undefined : sidebarPinKey(machine.id, entry.pane.parent_pane_id));
    return splitPinnedRows(ordered, options.pinned, keyOf);
  }
  if (!options.byActivity || new Set(rows.map((row) => row.machine.id)).size < 2) return splitPinnedRows(rows, options.pinned, keyOf);
  const timeOf = ({ machine, entry }: AgentRow): number | undefined => options.changedAt ? options.changedAt(machine.id, entry.pane) : entry.pane.changed_at;
  const changedAt = new Map(rows.flatMap((row) => { const at = timeOf(row); return at === undefined ? [] : [[keyOf(row), at] as const]; }));
  const ordered = nestRows(byActivity(rows, (row) => ({ pane_id: keyOf(row), agent_status: row.entry.pane.agent_status }), changedAt),
    keyOf, ({ machine, entry }) => entry.pane.parent_pane_id === undefined ? undefined : sidebarPinKey(machine.id, entry.pane.parent_pane_id));
  return splitPinnedRows(ordered, options.pinned, keyOf);
}

/** local patch 25: what Last reply orders a row by: whether its agent works now (its own status, not its background tasks), since when, and its last answer */
export interface ReplyTimes { working: boolean; startedAt: number | undefined; repliedAt: number | undefined }

/**
 * local patch 25: rows of agents at work first, by when each started (its status's change into `working`), then the
 * rest by the time of their last answer (`repliedAt`), each on one clock for every PC. Latest first, or with `reverse`
 * the oldest first within each group, the working ones still first. Rows with no time stay after the dated ones of
 * their group in the order given, ties too.
 */
export function replyOrder<T>(rows: readonly T[], timesOf: (row: T) => ReplyTimes, reverse = false): T[] {
  const sign = reverse ? 1 : -1;
  return rows
    .map((row, index) => { const times = timesOf(row); return { row, index, working: times.working, at: times.working ? times.startedAt : times.repliedAt }; })
    .sort((a, b) => Number(b.working) - Number(a.working) || (a.at === undefined ? 1 : 0) - (b.at === undefined ? 1 : 0)
      || ((a.at ?? 0) - (b.at ?? 0)) * sign || a.index - b.index)
    .map((entry) => entry.row);
}

/** activityOrder the other way: blocked first, then the oldest change first; a row with no change yet stays after the dated ones, as it does there */
export function oldestFirst<T>(rows: readonly T[], paneOf: (row: T) => Pick<SidebarAgent["pane"], "pane_id" | "agent_status">, seqs: ReadonlyMap<string, number>): T[] {
  return rows
    .map((row, index) => {
      const pane = paneOf(row);
      return { row, index, rank: knownStatus(pane.agent_status) === "blocked" ? 0 : 1, seq: seqs.get(pane.pane_id) };
    })
    .sort((a, b) => a.rank - b.rank || (a.seq === undefined ? 1 : 0) - (b.seq === undefined ? 1 : 0) || (a.seq ?? 0) - (b.seq ?? 0) || a.index - b.index)
    .map((entry) => entry.row);
}

/**
 * Agent rows ordered by the title each draws (`name`), A to Z or Z to A, ties in the order given; a helper stays
 * right under its agent.
 */
export function nameOrder(rows: readonly AgentRow[], name: (row: AgentRow) => string, reverse: boolean): AgentRow[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const sign = reverse ? -1 : 1;
  const sorted = rows.map((row, index) => ({ row, index, name: name(row) }))
    .sort((a, b) => collator.compare(a.name, b.name) * sign || a.index - b.index)
    .map((entry) => entry.row);
  return nestRows(sorted, ({ machine, entry }) => sidebarPinKey(machine.id, entry.pane.pane_id),
    ({ machine, entry }) => entry.pane.parent_pane_id === undefined ? undefined : sidebarPinKey(machine.id, entry.pane.parent_pane_id));
}

/**
 * Whether a launcher tagged the pane as a background agent: `herdr pane report-metadata <pane>
 * --token role=background` (any case, spaces around it ignored).
 */
export function isBackgroundAgent({ pane, agent }: SidebarAgent): boolean {
  return isBackgroundRole((pane.tokens ?? agent?.tokens)?.[ROLE_TOKEN]);
}

export function splitBackgroundRows(rows: readonly AgentRow[], status: (row: AgentRow) => AgentStatus | undefined, all: readonly AgentRow[] = rows): { people: AgentRow[]; background: AgentRow[] } {
  const byKey = new Map(all.map((row) => [sidebarPinKey(row.machine.id, row.entry.pane.pane_id), row]));
  const tagged = (row: AgentRow): boolean => {
    const passed = new Set<AgentRow>();
    for (let up: AgentRow | undefined = row; up && !passed.has(up); up = up.entry.pane.parent_pane_id === undefined ? undefined : byKey.get(sidebarPinKey(up.machine.id, up.entry.pane.parent_pane_id))) {
      if (isBackgroundAgent(up.entry)) return true;
      passed.add(up);
    }
    return false;
  };
  const people: AgentRow[] = [];
  const background: AgentRow[] = [];
  for (const row of rows) (tagged(row) && knownStatus(status(row)) !== "blocked" ? background : people).push(row);
  const keyOf = ({ machine, entry }: AgentRow): string => sidebarPinKey(machine.id, entry.pane.pane_id);
  const nest = (part: AgentRow[]): AgentRow[] => nestRows(part, keyOf, ({ machine, entry }) => entry.pane.parent_pane_id === undefined ? undefined : sidebarPinKey(machine.id, entry.pane.parent_pane_id));
  return { people: nest(people), background: nest(background) };
}

/** Nested rows (an agent, then the helpers under it) cut into families: a row that names an earlier member of the family before it as its parent joins that family. */
export function agentFamilies(rows: readonly AgentRow[]): AgentRow[][] {
  const families: AgentRow[][] = [];
  let members = new Set<string>();
  for (const row of rows) {
    const parent = row.entry.pane.parent_pane_id;
    if (families.length > 0 && parent !== undefined && members.has(sidebarPinKey(row.machine.id, parent))) families.at(-1)!.push(row);
    else { families.push([row]); members = new Set(); }
    members.add(sidebarPinKey(row.machine.id, row.entry.pane.pane_id));
  }
  return families;
}
