import type { AccountSnapshot } from "../../../packages/protocol/account-snapshot.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import type { PcAccountState } from "./pc-binding.ts";
import { SnapshotWriteRefused, type SnapshotPorts } from "./snapshot-read.ts";

/** One read belongs to one account binding and relay identity, including across asynchronous page requests. */
export function snapshotPorts(deps: {
  readonly devices: DeviceStore;
  readonly pc: PcAccountState;
  serverId(): string | null;
  lastVersion(): number | null;
  commitList(snapshot: AccountSnapshot): void;
  step2Off?(): void;
}): SnapshotPorts {
  const bindId = deps.pc.binding()?.bind_id;
  const identity = deps.serverId();
  return {
    scope() {
      deps.pc.refresh();
      const binding = deps.pc.binding();
      const serverId = deps.serverId();
      // while the PC fails closed it lets in no key, so a read would empty the list: an unfinished Revoke all still
      // takes from it the keys to keep out for good
      return !binding || binding.pending || !serverId || deps.devices.accountError !== null ? null
        : { account: binding.account, binding: binding.bind_id, serverId, gen: deps.devices.gen() };
    },
    lastVersion: deps.lastVersion,
    commit(snapshot) {
      try { deps.commitList(snapshot); } catch (error) {
        if (!(error instanceof Error)) throw error;
        throw new SnapshotWriteRefused(error.message, { cause: error });
      }
    },
    step2Off() {
      if (bindId !== undefined && deps.pc.binding()?.bind_id === bindId && deps.serverId() === identity) deps.step2Off?.();
    },
  };
}
