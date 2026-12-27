import { accountDevice } from "../../../../../next/bridge/lib/account/accountDevice.ts";
import type { MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";
import type { SignInKey } from "../../../../../packages/account/store.ts";
import type { Transport } from "../../../../../next/bridge/lib/transport.ts";
import type { RelayDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import { pairingTakesOver } from "../../../../../next/bridge/lib/relay/pcHub.ts";
import { pcOpenability } from "../../../../../next/bridge/lib/relay/pcOpenability.ts";
import { DISCONNECT_STATUS } from "../account/removeDevice.ts";

/** Reuse existing sessions. Other eligible account PCs can be reached by the same
 * authenticated ways as their pages, without starting a pairing or navigating there. */
export async function refreshAccountPeers(pcs: readonly MyPc[], here: {
  devices: readonly RelayDevice[]; key: SignInKey | null;
  live: (serverId: string) => Pick<Transport, "fetch"> | Promise<Pick<Transport, "fetch"> | undefined> | null | undefined;
  mayOpen: (serverId: string) => Promise<boolean>;
  open: (device: RelayDevice, accountOpensAll: boolean, signal: AbortSignal) => Promise<Pick<Transport, "fetch"> & { close(): void }>;
}): Promise<void> {
  const signal = AbortSignal.timeout(8_000);
  const path = `/api/${DISCONNECT_STATUS}`;
  await Promise.allSettled(pcs.filter(pc => pc.listed).map(async pc => {
    const live = await here.live(pc.server_id);
    if (live) { await live.fetch(path, { signal }); return; }
    if (!await here.mayOpen(pc.server_id) || signal.aborted) return;
    const saved = here.devices.find(d => d.server_id === pc.server_id && d.device_id !== null);
    const way = pcOpenability(pc, { keyed: here.key !== null });
    const open = async () => {
      if (way.open && here.key !== null) {
        try { return await here.open(accountDevice({ v: 1, ...way.target }, here.key.key), true, signal); }
        catch (error) { if (!saved || !pairingTakesOver(error)) throw error; }
      }
      if (saved && !signal.aborted) return here.open(saved, false, signal);
      return null;
    };
    const peer = await open();
    if (peer) try { await peer.fetch(path, { signal }); } finally { peer.close(); }
  }));
}
