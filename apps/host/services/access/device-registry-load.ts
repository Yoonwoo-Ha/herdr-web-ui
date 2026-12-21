/**
 * What a DeviceStore does with the registry it reads as it opens a state dir (devices.ts constructor): a removal or a
 * pairing cut off between its two writes is finished, a legacy pairing time ahead of the clock is quarantined, and a PC
 * from before the upgrade is migrated once (T50); and the store's one sequence of times (nextStamp, T26, P13).
 */
import { legacyOrigin } from "../../account/admission-order.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import { futureLegacyPairing, tombstoneApplies, unnumberedPairing } from "./device-store-parts.ts";
import type { DeviceStoreState } from "./devices.ts";

/**
 * The registry load group of DeviceStore: the passes its constructor runs over the rows it read, in the order it runs
 * them, and the store's sequence of times.
 */
export class DeviceRegistryLoad {
  constructor(private readonly state: Pick<DeviceStoreState, "devices" | "gateClosedAt">, private readonly core: DeviceStoreCore) {}

  /** The times this PC wrote itself: rows' making, its own tombstones and Revokes; never a time a record carries (P13). */
  private ownTimes(): string[] {
    return [...this.state.devices.filter(row => !row.imported && row.untrusted_created_at !== row.created_at).map(row => row.created_at), ...(this.core.joinedRows?.rows() ?? []).map(row => row.confirmed_at)];
  }

  quarantineLegacyClock(now: number): void {
    const marked = this.state.devices.map(row => {
      return futureLegacyPairing(row, now) && row.untrusted_created_at !== row.created_at
        ? { ...row, untrusted_created_at: row.created_at } : row;
    });
    const bad = marked.find(row => row.untrusted_created_at === row.created_at);
    if (!bad) return;
    if (marked.every((row, index) => row === this.state.devices[index])) return;
    this.state.devices = marked;
    try { this.core.save(marked); }
    catch (error) {
      if (!(error instanceof Error)) throw error;
      this.core.accountProblem ??= `Cannot record an untrusted pairing time: ${error.message}`;
    }
  }

  /**
   * The store's one sequence of times (T26, P13): never before `now`, and always after every time this store has
   * ordered (a row's making, a Revoke, an unrevoke, a tombstone), so what is made after something is always later.
   */
  nextStamp(now: number): string {
    const times = this.ownTimes();
    const last = Math.max(Number.NEGATIVE_INFINITY, ...times.map((t) => Date.parse(t)).filter((t) => Number.isFinite(t)));
    return new Date(Math.max(now, last + 1)).toISOString();
  }

  /**
   * A stop between the two writes of a removal leaves a row and the tombstone of its key; one between
   * the two writes of a pairing on this PC does too. Their times tell them apart: a row made after the
   * key's removal is the pairing's, and the tombstone goes; one made before it is the removal's, and
   * the row goes (`stale`, which nothing admits meanwhile).
   */
  finishInterruptedWrites(): void {
    const tombstones = this.core.tombstones.filter((t) => !this.state.devices.some((d) => d.relay_public_key === t.key
      && tombstoneApplies(t, d.before_move) && !this.core.stale(d)));
    if (tombstones.length !== this.core.tombstones.length) this.core.replaceTombstones(tombstones);
    const revoked = this.core.joinedRows?.rows().filter(row => this.core.isTombstoned(row.key)) ?? [];
    if (revoked.length) this.core.joinedRows?.removeRows(revoked.map(row => row.id), "revoke", undefined, true);
    const devices = this.state.devices.filter((d) => !this.core.stale(d));
    if (devices.length !== this.state.devices.length) {
      const gate = this.state.gateClosedAt ?? this.state.devices[0]?.created_at ?? null;
      this.core.save(devices, gate);
      this.state.devices = devices;
      this.state.gateClosedAt = gate;
    }
  }

  /**
   * The one-time migration of a PC from before the upgrade (T50): the rows' one account becomes the binding, and every
   * row gets `legacy`. The rows go to disk before the account file that ends the migration, so a stop between the two
   * runs it again on the next start and never stamps a row admitted since. Rows of two accounts fail closed first.
   */
  migrate(): void {
    const { pc } = this.core;
    if (pc === null || this.core.error !== null) return;
    const rows = this.state.devices;
    const numbered = this.state.devices.flatMap((d) => d.origin === undefined || d.origin.from === "legacy" ? [] : [d.origin.admit_no]);
    try { pc.settlePending(rows); }
    catch (error) { pc.unwritten(error); return; }
    if (!pc.migrating) {
      pc.checkAbove(numbered);
      if (pc.strict !== null) return;
      try {
        for (const { moved } of pc.clears()) {
          if (moved && moved.from !== pc.account()) this.core.settleMovedRows(moved);
        }
      } catch (error) { pc.unwritten(error, "Could not settle rows from a previous account"); return; }
      const members = [...new Set(this.state.devices.flatMap(d => d.account === undefined ? [] : [d.account]))];
      pc.checkMembers(members);
      return;
    }
    // a PC that ever had a device, its rows revoked since, is no first-device PC (T67): its gate stayed closed
    const hadDevices = this.state.devices.length > 0 || this.state.gateClosedAt !== null;
    // S2-03's counter file: the rows are numbered already, and only the binding is migrated (T50)
    if (pc.upgrading) {
      pc.checkAbove(numbered);
      const account = pc.migrationAccount(rows);
      if (pc.strict !== null) return;
      try { pc.migrate(account, hadDevices); } catch (error) { pc.unwritten(error); }
      return;
    }
    // a row numbered here means this folder had an account file: its loss is damage, and nothing is stamped (P21)
    if (numbered.length > 0) { pc.missingBeside(); return; }
    const account = pc.migrationAccount(rows);
    if (pc.strict !== null) return;
    if (!this.stampLegacyRows()) return;
    try { pc.migrate(account, hadDevices); } catch (error) { pc.unwritten(error); }
  }

  private stampLegacyRows(): boolean {
    const next = this.state.devices.map(row => unnumberedPairing(row) ? { ...row, origin: legacyOrigin(row.created_at) } : row);
    if (next.every((row, i) => row === this.state.devices[i])) return true;
    try { this.core.save(next); } catch (error) { this.core.pc?.unwritten(error); return false; }
    this.state.devices = next;
    return true;
  }
}
