/** What the page before any PC (apps/web/bridge/first.ts) needs of the relay and of this device's records. */
import { indexedAccountService } from "../../../../../packages/account/service.ts";
import { type AccountSession, indexedAccountStore } from "../../../../../packages/account/store.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { thisDeviceLabel } from "../phone.ts";
import { indexedDeviceStore, type RelayDevice, type ShellDeviceStore } from "../relay/device.ts";
import { nativeDirectSocket, nativeDirectTailnet } from "../relay/directSocket.ts";
import { markPcRemoved } from "../relay/removedPcs.ts";
import { openRelayTransport } from "../relay/transport.ts";
import { pair, type PairFailure } from "./pair.ts";

export type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";

export function pairHere(offer: RelayOffer, as: AccountSession | null, signal: AbortSignal, spent: () => void, pause: (ms: number) => Promise<void>): Promise<PairFailure | null> {
  const direct = nativeDirectSocket();
  return pair(offer, as, { service: indexedAccountService, accounts: indexedAccountStore, devices: indexedDeviceStore, label: thisDeviceLabel(), pause, open: openRelayTransport, ...direct && { options: { directSocket: direct, directTailnet: nativeDirectTailnet() } } }, signal, spent);
}

/** The very pairing that a PC was opened with: another page may have made a new one since. */
interface Row { readonly deviceId?: string; readonly publicSpki?: string }

/** Where the answer to a change of keys was lost, the PC may know this device by the new one only (link.ts): whether that is tried now. */
export async function takePendingKey(serverId: string, { deviceId, publicSpki }: Row, devices: Pick<ShellDeviceStore, "update"> = indexedDeviceStore): Promise<boolean> {
  let has = false;
  await devices.update(serverId, (now) => {
    const { pending_key: pending, ...rest } = now ?? {} as Partial<RelayDevice>;
    has = pending !== undefined && rest.device_id === deviceId && rest.public_spki === publicSpki;
    if (!has) throw new DOMException("There is no other key", "AbortError");
    return { ...rest as RelayDevice, private_key: pending!.private_key, public_spki: pending!.public_spki };
  }).catch((error: unknown) => { if (has) throw error; });
  return has;
}

/** Somebody forgets a PC here: this device's key for it goes, and the PC lists this device until it is removed there. False where it was paired anew meanwhile, which stays. */
export const forgetHere = (serverId: string, { deviceId, publicSpki }: Row, devices: Pick<ShellDeviceStore, "removeRow"> = indexedDeviceStore): Promise<boolean> => devices.removeRow(serverId, deviceId ?? null, publicSpki);

/** The PC has said that it removed this device: what is kept of that pairing goes, as it would open nothing. False where it is another one by now. */
export async function forgetPairing(serverId: string, { deviceId, publicSpki }: Row, name: string | null, devices: Pick<ShellDeviceStore, "removeRow"> = indexedDeviceStore): Promise<boolean> {
  if (deviceId === undefined || !await devices.removeRow(serverId, deviceId, publicSpki)) return false;
  markPcRemoved({ server_id: serverId, account: null, why: "revoked", at: Date.now(), ...name !== null && { name } });
  return true;
}
