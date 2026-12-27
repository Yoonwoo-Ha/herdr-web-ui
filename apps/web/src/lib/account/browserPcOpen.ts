import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { indexedAccountStore, type AccountStore } from "../../../../../packages/account/store.ts";
import { pcServerId, type Machine } from "../../../../../packages/protocol/machines.ts";
import { thisDeviceLabel } from "../../../../../next/bridge/lib/phone.ts";
import type { RelayDevice, ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import { type OpenOtherPc, type OtherPcCandidate, otherPcServer } from "../../../../../next/bridge/lib/relay/otherPc.ts";
import { pairingTakesOver } from "../../../../../next/bridge/lib/relay/pcHub.ts";
import { pcOpenability } from "../../../../../next/bridge/lib/relay/pcOpenability.ts";
import { askRefusingPcVersion } from "../../../../../next/bridge/lib/relay/pcVersion.ts";
import { pcRemoval, type PcRemoval } from "../../../../../next/bridge/lib/relay/removedPcs.ts";
import { accountKeyFailure, offerOf } from "../../../../../next/bridge/lib/relay/shellState.ts";
import type { openRelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";
import { accountDevice, withAccountDevice } from "./accountDevice.ts";
import type { ListedAccountPc } from "./accountListing.ts";

const NO_SAVED: readonly RelayDevice[] = [];

/** Opens another PC directly from the browser using the registered sign-in key, falling back to a browser-saved pairing if refused. */
export function browserPcOpen(store: AccountStore = indexedAccountStore, open?: typeof openRelayTransport, deviceStore?: ShellDeviceStore): OpenOtherPc {
  return async (serverId, signal, fatal, pc) => {
    if (pc.server_id !== serverId) throw new SignedOutError();
    const [devices, connect] = await Promise.all([
      deviceStore ? Promise.resolve(deviceStore) : import("../../../../../next/bridge/lib/relay/device.ts").then(module => module.indexedDeviceStore),
      open ?? import("../../../../../next/bridge/lib/relay/transport.ts").then(module => module.openRelayTransport),
    ]);
    const openSaved = async () => {
      const saved = await devices.get(serverId);
      signal.throwIfAborted();
      if (!saved || saved.device_id === null) throw new Error("not paired on this device");
      if (pc.saved?.deviceId !== undefined && saved.device_id !== pc.saved.deviceId) throw new Error("saved pairing changed");
      if (pc.saved?.publicSpki !== undefined && saved.public_spki !== pc.saved.publicSpki) throw new Error("saved pairing changed");
      return connect(offerOf(saved), {
        store: devices,
        label: saved.label || thisDeviceLabel(),
        signal,
        onFatal: fatal,
      });
    };
    const bound = pc.browser;
    if (!bound) {
      if (pc.saved !== undefined) return openSaved();
      throw new SignedOutError();
    }
    const [session, key] = await Promise.all([store.get("session"), store.get("signin_key")]);
    signal.throwIfAborted();
    if (session?.account !== bound.account || session.sign_in_id !== bound.signInId) throw new SignedOutError();
    if (key?.account !== bound.account || key.sign_in_id !== bound.signInId || key.no === null) throw new SignedOutError();
    const offer = { v: 1 as const, server_id: serverId, relay: pc.relay, server_public_key: bound.serverPublicKey, ...(pc.name ? { name: pc.name } : {}) };
    try {
      return await connect(offer, {
        store: withAccountDevice(devices, accountDevice(offer, key.key)),
        accountOpensAll: true,
        label: thisDeviceLabel(),
        signal,
        onFatal: (error) => { fatal(accountKeyFailure(error, true)); },
      });
    } catch (error) {
      if (!signal.aborted && pc.saved !== undefined && pairingTakesOver(error)) return openSaved();
      await askRefusingPcVersion(error, offer, connect, signal);
      throw accountKeyFailure(error, false);
    }
  };
}

/** Keep a working server route (an address PC). Skip this PC itself when its server_id is known. */
export function browserCandidates(
  directory: readonly ListedAccountPc[],
  machines: readonly Machine[],
  ownId: string,
  account: string,
  signInId: string,
  removals: readonly PcRemoval[],
  savedDevices: readonly RelayDevice[] = NO_SAVED,
): OtherPcCandidate[] {
  const listed = new Set(ownId ? [ownId] : []);
  for (const machine of machines) {
    const id = pcServerId(machine);
    if (id && otherPcServer(machine.id) === null && (machine.id === "local" || !machine.view_only)) listed.add(id);
  }
  const savedByServer = new Map<string, RelayDevice>();
  for (const device of savedDevices) {
    if (device.device_id !== null && !pcRemoval(removals, device.server_id, null)) savedByServer.set(device.server_id, device);
  }
  const fromAccount: OtherPcCandidate[] = account && signInId ? directory.flatMap((pc): OtherPcCandidate[] => {
    if (!pc.joined || listed.has(pc.server_id) || pcRemoval(removals, pc.server_id, account)) return [];
    const way = pcOpenability(pc, { keyed: true });
    if (!way.open) return [];
    listed.add(pc.server_id);
    const fallback = savedByServer.get(pc.server_id);
    return [{
      server_id: pc.server_id,
      name: pc.name,
      relay: way.target.relay,
      browser: { account, signInId, serverPublicKey: way.target.server_public_key },
      ...(fallback === undefined || fallback.device_id === null ? {} : {
        saved: {
          deviceId: fallback.device_id,
          publicSpki: fallback.public_spki,
          relay: fallback.relay,
          serverPublicKey: fallback.server_public_key,
          ...(fallback.direct?.length ? { direct: fallback.direct } : {}),
        },
      }),
    }];
  }) : [];
  const fromSaved: OtherPcCandidate[] = savedDevices.flatMap((device): OtherPcCandidate[] => {
    if (device.device_id === null || listed.has(device.server_id) || pcRemoval(removals, device.server_id, null)) return [];
    listed.add(device.server_id);
    return [{
      server_id: device.server_id,
      name: device.name ?? null,
      relay: device.relay,
      saved: {
        deviceId: device.device_id,
        publicSpki: device.public_spki,
        relay: device.relay,
        serverPublicKey: device.server_public_key,
        ...(device.direct?.length ? { direct: device.direct } : {}),
      },
    }];
  });
  return [...fromAccount, ...fromSaved];
}
