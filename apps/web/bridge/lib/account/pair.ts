/**
 * Pairs this device with the PC of a link or a QR code, once somebody has said yes to that very one. A usual code makes a
 * pairing of this device alone. One with the mark (`admission`) is for a PC that is in no account yet: it takes the
 * device only as one of an account, whose service has to hold that beforehand (docs/relay.md, "Who gets in").
 */
import { importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import type { AccountService } from "../../../../../packages/account/service.ts";
import { AccountServiceError, sameSignIn, SignedOutError } from "../../../../../packages/account/service-wire.ts";
import type { AccountSession, AccountStore } from "../../../../../packages/account/store.ts";
import { deviceOs } from "../../../../../packages/protocol/account-asker.ts";
import type { RelayDevice, ShellDeviceStore } from "../relay/device.ts";
import { clearPcRemoved } from "../relay/removedPcs.ts";
import { failureOf, forgedOffer, offerOf, type RelayFailure } from "../relay/shellState.ts";
import { SecurityOfferChangedError } from "../relay/channel.ts";
import type { openRelayTransport } from "../relay/transport.ts";
import { AccountPcError, linkThisDevice, PairedAnewError } from "./link.ts";

/** `sign_in`: it wants an account, or a newer sign-in; `account`: the account's service did not take it; `link`: the PC did not take this device into the account; `blocked`: something on that way changed what the two agree on for their security. */
export type PairFailure = RelayFailure | `blocked-${"relay" | "network"}` | "forged" | "sign_in" | "account" | "link";
interface With {
  readonly service: AccountService; readonly accounts: AccountStore; readonly devices: ShellDeviceStore; readonly label: string; readonly pause: (ms: number) => Promise<void>;
  readonly open: typeof openRelayTransport; readonly options?: Pick<NonNullable<Parameters<typeof openRelayTransport>[1]>, "directSocket" | "directTailnet">;
}
/** The PC asks the account's service itself, which may take a while, and gives the device thirty seconds. */
const LINKS = 3, LINK_MS = 3_000, LINK_MOST_MS = 10_000, SERVICE_MS = 15_000;

const whyNot = (error: unknown, how: Parameters<typeof failureOf>[1]): PairFailure => error instanceof SecurityOfferChangedError ? `blocked-${error.path}` : failureOf(error, how);

/** `as` is whoever was signed in as they said yes: under another sign-in nothing goes out. `spent` is told as soon as the PC took the code. Null once it is paired. */
export async function pair(offer: RelayOffer, as: AccountSession | null, { service, accounts, devices, label, pause, open, options }: With, signal: AbortSignal, spent: () => void = () => {}): Promise<PairFailure | null> {
  if (forgedOffer(offer)) return "forged";
  const marked = offer.admission === 1, isStill = async (): Promise<boolean> => { const now = await accounts.get("session"); return now !== undefined && as !== null && sameSignIn(now, as); };
  if (marked) {
    if (!as || !await isStill()) return "sign_in";
    const directory = service.forSignIn(as), wait = (): AbortSignal => AbortSignal.any([signal, AbortSignal.timeout(SERVICE_MS)]), { public_spki } = await accounts.key();
    try {
      if (!(await directory.listPcs(wait())).some((pc) => pc.server_id === offer.server_id)) await directory.putPc(offer.server_id, {
        label: (offer.name ?? offer.server_id.slice(0, 8)).slice(0, 48), public_key: Array.from(importPublicKey(offer.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join(""), relay: offer.relay,
      }, wait(), undefined, { prove: true });
      await directory.postAdmission(offer.server_id, label.slice(0, 48), public_spki, deviceOs(navigator.userAgent, navigator.maxTouchPoints), wait(), { quiet: true });
    } catch (error) {
      signal.throwIfAborted();
      return error instanceof SignedOutError || (error instanceof AccountServiceError && (error.code === "session_not_fresh" || error.code === "own_sign_in_required")) ? "sign_in" : "account";
    }
    // somebody signed out meanwhile, or in to another account: the code is not used under that
    if (!await isStill()) return "sign_in";
  }
  const accountKey = marked ? await accounts.key() : undefined, id = offer.server_id;
  // the id is made from that key, so another one was never this PC's
  const known = await devices.get(id);
  if (known && known.server_public_key !== offer.server_public_key) return "forged";
  let saved: RelayDevice | undefined, made: Promise<RelayDevice> | undefined;
  /**
   * The records as the connection that pairs sees them. It writes there what the PC admitted before anybody else hears of
   * it, and the line may break right then: from that write on the code is spent. For an account it pairs by the account's
   * key, also where this device has a pairing of its own with that PC: the PC lets no link change a key (device-linking.ts).
   */
  const records: ShellDeviceStore = {
    ...devices,
    get: async (of) => marked && !made && of === id ? undefined : devices.get(of),
    update: (of, change, source) => {
      if (made || of !== id) return devices.update(of, change, source);
      spent();
      return made = devices.update(of, (now) => { saved = now; return change(marked ? undefined : now); }, source);
    },
  };
  /** What this pairing has written goes, and one that opened the PC before is there again. What another page has written since stays. */
  const takeBack = async ({ device_id: row, public_spki: key }: Pick<RelayDevice, "device_id" | "public_spki">): Promise<void> => {
    const before = saved;
    if (!before?.device_id) { await devices.removeRow(id, row, key); return; }
    let isOther = false;
    await devices.update(id, (now) => {
      isOther = now?.device_id !== row || now.public_spki !== key;
      if (isOther) throw new DOMException("Paired anew meanwhile", "AbortError");
      return before;
    }).catch((error: unknown) => { if (!isOther) throw error; });
  };
  let transport: Awaited<ReturnType<typeof openRelayTransport>>;
  try { transport = await open(offer, { ...options, store: records, label, signal, ...accountKey && { accountKey } }); }
  catch (error) {
    // the PC may have admitted this device though: without its account that opens nothing
    const row = await made?.catch(() => undefined);
    if (row && marked) await takeBack(row);
    signal.throwIfAborted();
    return whyNot(error, { code: true, paired: false });
  }
  const { deviceId: row, deviceKey: key } = transport, undo = async (): Promise<void> => { if (row !== undefined && key !== undefined) await takeBack({ device_id: row, public_spki: key }); };
  let own: typeof transport | undefined;
  try {
    clearPcRemoved(offer.server_id);
    if (!accountKey) return null;
    const device = await devices.get(id);
    if (!device || device.device_id !== row || device.public_spki !== key) return "link";
    // the connection that paired has not proven the key: the PC takes the link only on one that has. It goes by the ways of the code, as the PC names none to a device that waits
    try { own = await open({ ...offerOf(device), ...offer.direct && { direct: offer.direct } }, { ...options, store: devices, label, signal }); }
    catch (error) { await undo(); signal.throwIfAborted(); return whyNot(error, { code: false, paired: true }); }
    const proven = own;
    for (let sent = 1; ; sent += 1) {
      if (!await isStill()) { await undo(); return "sign_in"; }
      try { await linkThisDevice({ fetch: (path, init) => proven.fetch(path, init), device, key: accountKey, account: as!.account, store: devices }); return null; }
      catch (error) {
        if (error instanceof AccountPcError && error.code === "account_unavailable" && sent < LINKS) {
          await pause(Math.min(error.retryAfterMs ?? LINK_MS, LINK_MOST_MS));
          continue;
        }
        if (error instanceof PairedAnewError) return "link";
        // where the answer was lost the PC may have taken it: what is kept then has both keys, and the next opening tries them
        if (error instanceof AccountPcError || saved?.device_id) await undo();
        return error instanceof AccountPcError ? "link" : "pc-offline";
      }
    }
  } finally { own?.close(); transport.close(); }
}
