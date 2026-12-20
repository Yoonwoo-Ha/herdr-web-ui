import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { PaneStatusMessage as PaneStatus } from "../../../../packages/protocol/pane-status.ts";
import { machineWithPaneStatuses } from "./snapshot.ts";

/**
 * What a roster changes: `over` the rows shown now gives the rows to show; `rows` are the PCs' rows it gave, with the
 * statuses replayed on them, and `taken` names those PCs.
 */
export interface RosterAnswer {
  readonly over: (current: readonly Machine[]) => Machine[];
  readonly rows: readonly Machine[];
  readonly taken: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The order of one PC feed's rosters, which come by several ways at once: pushed over the socket or the stream, read
 * on a notice (#5580), read by the page's backstop, read in full to recover a row a compact roster could not give.
 * Every roster reaches the rows through `answer`, and it holds two rules:
 * - An answer is applied only if no newer answer or push has been applied: a read takes a ticket when it begins, a
 *   pushed roster one when it comes (so it is the newest), and a PC's row keeps the ticket of the roster it came from.
 *   A read answered after a newer roster gave that row leaves it; a row a newer roster removed is not listed again.
 * - The pane statuses heard after a read began are replayed on top of its answer: the PC may have read its roster
 *   before them, and they reach the rows only once.
 * The ticket is the order in which the client asked: two connections the PC answers out of its own order are #5586.
 */
export class RosterLedger {
  private issued = 0;
  private readonly open = new Set<number>();
  /** the ticket of the roster each PC's row came from */
  private readonly applied = new Map<string, number>();
  /** Last accepted immutable roster for each PC, for checking frames held across a read. */
  private readonly snapshots = new Map<string, NonNullable<Machine["snapshot"]>>();
  /** the ticket of the roster that removed a PC's row: an older roster never lists it again */
  private readonly removed = new Map<string, number>();
  /** the pane statuses heard while a read was out, each with the newest ticket then */
  private heard: { at: number; machineId: string; message: PaneStatus }[] = [];

  begin(): number {
    this.issued += 1;
    this.open.add(this.issued);
    return this.issued;
  }

  /** A read that brought no roster (failed, refused, or dropped). */
  end(ticket: number): void {
    this.open.delete(ticket);
    this.prune();
  }

  /** A pane status told now: kept for the reads that are out. */
  status(machineId: string, message: PaneStatus): void {
    if (this.open.size > 0) this.heard.push({ at: this.issued, machineId, message });
  }

  /**
   * A roster from the read that took `ticket`, or pushed (no ticket: it is the newest). `kept` names the PCs whose row
   * the roster could not give (a compact snapshot that cannot be read): their rows stay as they are. Null when it is
   * older than every row it would change: nothing of it is shown.
   */
  answer(machines: readonly Machine[], ticket = this.begin(), kept: ReadonlySet<string> = NONE): RosterAnswer | null {
    this.open.delete(ticket);
    const newer = new Set<string>();
    for (const marks of [this.applied, this.removed]) for (const [id, at] of marks) if (at > ticket) newer.add(id);
    const after = new Map<string, PaneStatus[]>();
    for (const told of this.heard) {
      if (told.at < ticket) continue;
      const batch = after.get(told.machineId);
      if (batch) batch.push(told.message);
      else after.set(told.machineId, [told.message]);
    }
    const listed = new Set(machines.map((machine) => machine.id));
    const rows = new Map<string, Machine>();
    for (const machine of machines) {
      if (kept.has(machine.id) || newer.has(machine.id)) continue;
      const row = machineWithPaneStatuses(machine, after.get(machine.id) ?? [], this.snapshots.get(machine.id));
      if (row.snapshot) this.snapshots.set(machine.id, row.snapshot);
      rows.set(machine.id, row);
      this.applied.set(machine.id, ticket);
      this.removed.delete(machine.id);
    }
    const gone = [...this.applied.keys()].filter((id) => !listed.has(id) && !newer.has(id));
    for (const id of gone) { this.applied.delete(id); this.snapshots.delete(id); this.removed.set(id, ticket); }
    this.prune();
    // an empty roster is a roster: only one with rows, all of them older than the shown ones, changes nothing
    if (rows.size === 0 && gone.length === 0 && kept.size === 0 && machines.length > 0) return null;
    return {
      rows: [...rows.values()],
      taken: new Set(rows.keys()),
      over: (current) => {
        const byId = new Map(current.map((machine) => [machine.id, machine]));
        const shown = machines.flatMap((machine) => {
          const row = rows.get(machine.id) ?? byId.get(machine.id);
          if (row !== undefined) return [row];
          return newer.has(machine.id) ? [] : [machine];
        });
        for (const machine of current) if (!listed.has(machine.id) && newer.has(machine.id)) shown.push(machine);
        return shown;
      },
    };
  }

  private prune(): void {
    if (this.open.size === 0) { this.heard = []; return; }
    const oldest = Math.min(...this.open);
    this.heard = this.heard.filter((told) => told.at >= oldest);
  }
}
