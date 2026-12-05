import type { OmoStatus } from "./omo-status.ts";

/** What the status hub asks of one agent whose status is read from its own record (an OmoStatus, however configured). */
export type OwnStatus = Pick<OmoStatus, "runs" | "tracks" | "apply" | "ended" | "start" | "backgroundOf">;

export interface OwnStatusKind {
  /** the name `apply` gives its panes */
  readonly agent: string;
  readonly status: OwnStatus;
  /**
   * It runs another agent's program in the pane, and herdr names that program (OmO its claude or pi child, GJC its
   * provider's): the hub asks `wraps` where a rule it keeps for that other agent must not read such a pane. An agent
   * herdr names as itself (Letta) wraps none.
   */
  readonly wraps: boolean;
}

/**
 * The agents that tell their own status, as the hub asks them together: one entry here is what a new one costs the hub,
 * not a name at each place it asks. Their order is the order a snapshot is given to them (`apply`: where two found a
 * pane, the later one names it there) and the order the wrappers are asked in (`wrapper`: the first that found it).
 */
export function ownStatuses(kinds: readonly OwnStatusKind[]) {
  const wrappers = kinds.filter((kind) => kind.wraps);
  const wrapper = (paneId: string): OwnStatusKind | null => wrappers.find((kind) => kind.status.runs(paneId)) ?? null;
  return {
    /** the agent that runs another's program in the pane, found there whether or not its record is read yet */
    wrapper,
    wraps: (paneId: string): boolean => wrapper(paneId) !== null,
    /** one of them reads the pane's status from its record: herdr's reading of the pane is not its status */
    tracks: (paneId: string): boolean => kinds.some((kind) => kind.status.tracks(paneId)),
    apply: <T extends Parameters<OwnStatus["apply"]>[0]>(snapshot: T): T => kinds.reduce((applied, kind) => kind.status.apply(applied), snapshot),
    ended: (paneId: string): void => { for (const kind of kinds) kind.status.ended(paneId); },
    start: (): void => { for (const kind of kinds) kind.status.start(); },
  };
}
