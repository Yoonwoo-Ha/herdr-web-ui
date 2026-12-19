/** Per-PC approval for a signed-in browser that cannot register an account-wide device key. */
import { newKey, type AccountStore, type BrowserPair, type LinkSignIn } from "../../../../../packages/account/store.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { MuxProtocolError, PAIR_INTENT_ACCOUNT } from "../../../../../packages/mux/relay-mux.ts";
import { openRelayChannelWithFallback } from "../../../../../packages/mux/relay-channel.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { openRelayChannel, type RelayChannelOptions } from "../relay/channel.ts";
import { indexedDeviceStore, type RelayDevice, type RelayDeviceStore } from "../relay/device.ts";
import { pcRefusal } from "../relay/pcRefusals.ts";
import { deviceOs, thisDeviceLabel } from "../phone.ts";
import { matchesDirectoryTarget } from "./myPcs.ts";
import type { ListedAccountPc } from "./useAccountPcs.ts";

export interface BrowserPairTarget {
  readonly offer: RelayOffer;
  readonly addedAt: string;
}

export type BrowserApproval = Pick<BrowserPair, "added_at" | "device_id">;

/** A late refusal from an old transport must never remove a replacement key, even for the same listing. */
export async function forgetBrowserPair(store: AccountStore, owner: LinkSignIn, id: string, pair: BrowserPair): Promise<void> {
  await store.updateMany(["session", "browser_pairs"], current => {
    const pairs = current.browser_pairs;
    if (current.session?.account !== owner.account || current.session.sign_in_id !== owner.sign_in_id
      || pairs?.account !== owner.account || pairs.sign_in_id !== owner.sign_in_id) return current;
    const saved = pairs.devices[id];
    if (saved?.device_id !== pair.device_id || saved.key.public_spki !== pair.key.public_spki
      || saved.server_public_key !== pair.server_public_key || saved.added_at !== pair.added_at) return current;
    const { [id]: _removed, ...devices } = pairs.devices;
    return { ...current, browser_pairs: Object.keys(devices).length ? { ...pairs, devices } : undefined };
  });
}

/** Only completed joins with a verified directory route can offer the approval button. */
export function browserPairTarget(pc: ListedAccountPc): BrowserPairTarget | undefined {
  if (!("joined" in pc) || !pc.joined || !pc.join || !pc.added_at) return undefined;
  return { offer: { v: 1, server_id: pc.server_id, name: pc.name, ...pc.join }, addedAt: pc.added_at };
}

export function samePairTarget(a: BrowserPairTarget, b: BrowserPairTarget): boolean {
  return a.offer.server_id === b.offer.server_id && a.offer.server_public_key === b.offer.server_public_key
    && a.offer.relay === b.offer.relay && a.addedAt === b.addedAt;
}

export function pairMatches(pair: BrowserPair | undefined, target: BrowserPairTarget): boolean {
  return pair !== undefined && pair.server_public_key === target.offer.server_public_key && pair.added_at === target.addedAt;
}

/** Keep only a completed pairing under the sign-in that asked. The browser's general pairing store is untouched. */
export async function requestBrowserPair(target: BrowserPairTarget, owner: LinkSignIn, store: AccountStore,
  signal: AbortSignal, show: (digits: string) => void, service = new AccountService({ store }), open = openRelayChannel): Promise<void> {
  const { offer, addedAt } = target;
  const id = offer.server_id;
  const check = async () => {
    signal.throwIfAborted();
    const session = await store.get("session");
    if (session?.account !== owner.account || session.sign_in_id !== owner.sign_in_id) throw new SignedOutError();
    if (pcRefusal(id)) throw new Error("Connection blocked");
    signal.throwIfAborted();
    return session;
  };
  const account = service.forSignIn(await check());
  const listed = async () => {
    const rows = await account.listPcs(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
    const row = rows.find(pc => matchesDirectoryTarget(pc, offer));
    if (!row || row.added_at !== addedAt || (row.completed_at == null && row.last_seen_at === null)) throw new Error("PC listing changed");
    return row.listing_id;
  };
  const listing = await listed();
  const key = await newKey();
  const label = thisDeviceLabel().slice(0, 48);
  await check();
  await account.postAdmission(id, label, key.public_spki, deviceOs(navigator.userAgent, navigator.maxTouchPoints ?? 0),
    AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
  await check();

  // While comparing digits the key lives only in this attempt. Keep the normal per-PC security history.
  let device: RelayDevice | undefined;
  const temporary: RelayDeviceStore = {
    ...(indexedDeviceStore.suites ? { suites: indexedDeviceStore.suites } : {}),
    get: async () => device, list: async () => device ? [device] : [], remove: async () => { device = undefined; },
    update: async (serverId, change) => {
      if (serverId !== id) throw new Error("PC changed");
      signal.throwIfAborted();
      device = change(device);
      return device;
    },
  };
  let compared = false;
  const options: RelayChannelOptions = {
    store: temporary, label, intent: "account", accountKey: key, signal,
    beforeRequest: server => {
      if (!server.features?.includes(PAIR_INTENT_ACCOUNT)) throw new Error("PC does not accept account pairing");
    },
    // As on the hosted PC page, the person confirms the displayed digits at the destination.
    compare: async digits => { compared = true; await check(); show(digits); },
  };
  const connect = () => openRelayChannelWithFallback(offer, options, open, offer.relay, () => !compared);
  const { channel } = await connect().catch(async (error: unknown) => {
    // A PC pulls for a missing admission at most once per ten seconds (mailbox.ts). A second click
    // after Cancel can reach it during that gap. Reuse the one admission, never repeat a comparison.
    if (compared || !(error instanceof MuxProtocolError) || error.code !== "auth_failed") throw error;
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const stop = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, 10_000);
      signal.addEventListener("abort", stop, { once: true });
    });
    await check();
    if (await listed() !== listing) throw new Error("PC listing changed");
    return connect();
  });
  const admitted = channel.device;
  channel.close();
  if (!compared || admitted.server_id !== id || admitted.server_public_key !== offer.server_public_key
    || admitted.public_spki !== key.public_spki || !admitted.device_id) throw new Error("PC did not approve this device");
  await check();
  if (await listed() !== listing) throw new Error("PC listing changed");
  const pair: BrowserPair = { key, server_public_key: offer.server_public_key, added_at: addedAt, device_id: admitted.device_id };
  let saved = false;
  await store.updateMany(["session", "browser_pairs"], current => {
    if (signal.aborted || current.session?.account !== owner.account || current.session.sign_in_id !== owner.sign_in_id) return current;
    const prior = current.browser_pairs;
    const devices = prior?.account === owner.account && prior.sign_in_id === owner.sign_in_id ? prior.devices : {};
    saved = true;
    return { ...current, browser_pairs: { ...owner, devices: { ...devices, [id]: pair } } };
  });
  if (!saved) throw new SignedOutError();
}
