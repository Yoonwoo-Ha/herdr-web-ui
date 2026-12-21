/**
 * The signed records and member rows an account PC shows (/api/account/status, recovery-server.ts): the `add`s kept
 * on its devices.json rows and how an approver's add is kept, the `remove`s behind its tombstones, and its member
 * counts.
 */
import { AccountRecordError, parseAccountRecord, type AddRecord, type RemoveRecord } from "../../../../packages/crypto/account-records.ts";
import type { StoredDevice } from "./device-registry.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import { type DeviceStoreState, VOUCHED } from "./device-store-parts.ts";

/**
 * The account adds group of DeviceStore: reads of the account's records and members over devices.json and the
 * tombstones, and the one write that keeps an approver's add. A stale row (DeviceStoreCore.stale) is left out of each.
 */
export class DeviceAccountAdds {
  constructor(private readonly state: Pick<DeviceStoreState, "devices">, private readonly core: DeviceStoreCore) {}

  accountRows(): { members: number; unlinked: string[]; own_word: string[] } {
    const groups = this.accountGroups();
    return {
      members: this.state.devices.filter((d) => d.account !== undefined).length,
      unlinked: groups.unlinked.map((d) => d.id), own_word: groups.own_word.map((d) => d.id),
    };
  }

  /**
   * The rows the owner is shown apart (/api/account/status, the owner's /api/health, `ovis status`): relay rows in no
   * account, and members whose link was on their own word (`joined_by`). A row is in one of them at most.
   */
  accountGroups(): { unlinked: { id: string; label: string }[]; own_word: { id: string; label: string }[] } {
    const shown = (d: StoredDevice) => ({ id: d.id, label: d.label });
    return {
      unlinked: this.state.devices.filter((d) => d.account === undefined && d.relay_public_key !== undefined).map(shown),
      own_word: this.state.devices.filter((d) => d.account !== undefined && d.joined_by !== undefined && !VOUCHED.has(d.joined_by)).map(shown),
    };
  }

  /** The signed `add`s behind this PC's account rows, as received: what /api/account/status lists. One that no longer parses or names another key is left out. */
  accountAdds(): AddRecord[] {
    const account = this.core.account();
    return this.state.devices.flatMap((d) => {
      if (account === null || d.account_add === undefined || this.core.stale(d)) return [];
      try {
        const record = parseAccountRecord(d.account_add);
        return record.kind === "add" && record.key === d.relay_public_key && record.account === account ? [record] : [];
      } catch (error) {
        if (error instanceof AccountRecordError) return [];
        throw error;
      }
    });
  }

  /**
   * Keeps `record` on the row it is for when that row's approver signed it and none is kept yet: the
   * approver of a remote approval hands its add to this PC too (an `unchanged` add), so the PC can
   * list it for a client to pass on.
   */
  keepAccountAdd(record: AddRecord, signerId: string): void {
    const device = this.state.devices.find((d) => d.relay_public_key === record.key && d.added_by === signerId && (d.account_add === undefined || (d.account_add as { key?: unknown }).key !== d.relay_public_key) && !this.core.stale(d));
    if (!device) return;
    const next = this.state.devices.map((d) => d === device ? { ...d, account_add: record } : d);
    this.core.save(next);
    this.state.devices = next;
  }

  /** The signed `remove`s behind this PC's tombstones for its account, as received: what /api/account/status lists. One that no longer parses is left out. */
  accountRemovals(): RemoveRecord[] {
    const account = this.core.account();
    return this.core.tombstones.flatMap((t) => t.account !== account ? [] : (t.records ?? []).flatMap((value) => {
      try {
        const record = parseAccountRecord(value);
        return record.kind === "remove" && record.key === t.key && record.account === t.account ? [record] : [];
      } catch (error) {
        if (error instanceof AccountRecordError) return [];
        throw error;
      }
    }));
  }
}
