import { ACCOUNT_FEATURE } from "../../../../../packages/mux/relay-mux.ts";
import { importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import { newRecordId } from "../../../../../packages/crypto/account-records.ts";
import type { AccountService } from "../../../../../packages/account/service.ts";
import { AccountServiceError, AccountServiceUnreachableError, sameSignIn, SignedOutError } from "../../../../../packages/account/service-wire.ts";
import type { AccountStore } from "../../../../../packages/account/store.ts";
import { AccountPcError, enrollOnPc, keepRemovals, PEER_STATUS_MS, linkThisDevice, needsLink, pcAccountStatus, planEnroll } from "../account/join.ts";
import { deviceOs } from "../../../../../next/bridge/lib/phone.ts";
import { DEVICES_CHANGED_EVENT } from "../useRelay.ts";
import type { SavedDevice, EnrollmentState, RelayDevice, RelayDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import { offerOf } from "../../../../../next/bridge/lib/relay/shellState.ts";
import type { EnrollmentCompletion } from "../../../../../next/bridge/lib/relay/shellState.ts";
import { AdmissionRefusedError, firstLinkRefusal } from "./firstLink.ts";
import type { openRelayTransport, RelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";
import { sendAgainWhenBack } from "./networkRetry.ts";
import type { EnrollOptions } from "./accountController.ts";

/** How long a pairing waits for the account service to answer its admission: one that never answers must not hold it. */
export const ADMISSION_WAIT_MS = 8_000;
/** A row's links in all, the first included, and the longest wait between two after a 503. */
const LINK_SENDS = 5;
export const LINK_RETRY_MAX_MS = 15_000;
/** Waits `ms`, or less when `signal` aborts, which it then throws. */
const wait = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  signal?.throwIfAborted();
  const stop = (): void => { clearTimeout(timer); reject(signal?.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});
/**
 * What an enrollment reads and writes of the account controller that runs it (accountController.ts, createAccountController),
 * which keeps every piece of that state: `forgotten` and `vouched` are its maps, `leaving` reads its flag as it is now,
 * and `redraw` and `refresh` draw its view again.
 */
export interface EnrollPorts {
  readonly store: RelayDeviceStore;
  readonly accountStore: AccountStore;
  readonly account: AccountService;
  /** an account service is configured */
  readonly enabled: boolean;
  readonly open: typeof openRelayTransport;
  readonly label: string;
  /** a Forget's count by PC: an enrollment that began under another count no longer owns its pairing */
  readonly forgotten: ReadonlyMap<string, number>;
  /** the account key a pairing's admission named, by PC: taken once by the enrollment that links it */
  readonly vouched: Map<string, string>;
  readonly leaving: () => boolean;
  readonly redraw: () => Promise<void>;
  readonly refresh: () => Promise<void>;
}

/** Brings a pairing just made, or opened again, into the account its sign-in is for; "local" when it stays this device's own. */
export async function enrollOwned(ports: EnrollPorts, opened: RelayTransport, serverId: string, fresh: boolean, { consent, settled, signal }: EnrollOptions): Promise<"local" | EnrollmentCompletion> {
  const { store, accountStore, account, open, label, forgotten, vouched, redraw, refresh } = ports;
  signal?.throwIfAborted();
  const epoch = forgotten.get(serverId);
  if (ports.leaving() || !ports.enabled || consent === null || !opened.server?.features?.includes(ACCOUNT_FEATURE)) return "local";
  const session = await account.session();
  if (session === undefined) return "local";
  // the pairing was confirmed for another sign-in's account: this one's gets nothing from it
  if (consent !== undefined && !sameSignIn(consent, session)) return "local";
  const saved = await store.get(serverId);
  if (saved === undefined || saved.device_id === null) return "local";
  let pairing = saved;
  const assertPairing = (current: RelayDevice | undefined): RelayDevice => {
    signal?.throwIfAborted();
    if (epoch !== forgotten.get(serverId) || current === undefined || current.device_id !== pairing.device_id || current.public_spki !== pairing.public_spki || current.server_public_key !== pairing.server_public_key) throw new DOMException("The pairing was forgotten or replaced", "AbortError");
    return current;
  };
  const owned = async (): Promise<void> => { assertPairing(await store.get(serverId)); };
  // the last checks before a request to the account service goes: its pairing, then the sign-in the enrollment began
  // with, whose token the request carries (a Forget meanwhile aborts `signal`, which the request checks last)
  const sending = async (): Promise<void> => {
    await owned();
    const now = await account.session();
    if (now === undefined || !sameSignIn(now, session)) throw new SignedOutError();
  };
  // the account service gave this enrollment no answer: a token refresh whose answer was lost may have spent the
  // stored refresh token, so nothing more of this enrollment reads from it (record)
  let unanswered = false;
  // Every enrollment writer, including linking and introductions, loses ownership on Forget.
  const enrollmentStore: RelayDeviceStore = {
    ...store,
    update: async (id, change) => {
      assertPairing(await store.get(serverId));
      return store.update(id, (current) => {
        // Introductions write another id, but still belong to the source enrollment's epoch.
        assertPairing(id === serverId ? current : pairing);
        if (id === serverId) { pairing = change(current); return pairing; }
        return change(current);
      }, id === serverId ? undefined : { serverId, assert: assertPairing });
    },
  };
  /**
   * Once the account service gave this enrollment no answer (`unanswered`), the rows are drawn again from what was read
   * before, and nothing goes to it: a token refresh whose answer was lost has spent the stored refresh token, and a read
   * now would send it again, which ends the sign-in.
   */
  const record = async (state: EnrollmentState): Promise<void> => {
    await enrollmentStore.update(serverId, (current) => ({ ...assertPairing(current), account_enrollment: { account: session.account, state } } satisfies SavedDevice));
    await (unanswered ? redraw() : refresh());
  };
  signal?.throwIfAborted();
  if (fresh) await record("pending");
  // a session that just paired has not proved its key to the PC, which then refuses a link and
  // keeps an introduction from it: the account's steps take a connection of their own, signed in
  let own: RelayTransport | null = null;
  let admitted: number | undefined;
  try {
    const key = await accountStore.key();
    const posted = vouched.get(serverId);
    vouched.delete(serverId);
    let device = await store.get(serverId);
    if (device === undefined || device.device_id === null) return "local";
    if (fresh) own = await open(offerOf(device), { store: enrollmentStore, label });
    const through = own ?? opened;
    const fetch = async (path: string, init?: RequestInit) => {
      assertPairing(await store.get(serverId));
      const response = await through.fetch(path, init);
      assertPairing(await store.get(serverId));
      return response;
    };
    const status = await pcAccountStatus(fetch);
    signal?.throwIfAborted();
    /**
     * The pairing stays this device's own, with nothing said of an account at its row. `refusedPendingKey`: the key
     * this enrollment itself staged before its link was refused, so only that pending key is removed and any recovery
     * key staged concurrently by another tab is preserved.
     */
    const keptOwn = async (refusedPendingKey?: string): Promise<"local"> => {
      await enrollmentStore.update(serverId, (current) => {
        const { account: _left, account_enrollment: _steps, ...own } = assertPairing(current) as SavedDevice;
        if (refusedPendingKey === undefined || own.pending_key?.public_spki !== refusedPendingKey) return own;
        const { pending_key: _refused, ...kept } = own;
        return kept;
      });
      return "local";
    };
    // The account stopped listing this PC, and it waits for an add made at the PC itself. The pairing this device
    // kept still opens it, as a device of its own: no link goes out and nothing is listed. A new pairing sends its
    // link as ever, since only the PC knows whether a code it issued itself was used
    if (!fresh && status.account === null && status.pcAddRequired === true) return await keptOwn();
    // An existing independent local pairing (made with its own key) on a PC already in this account stays local:
    // signing in must not overwrite its key with the legacy account key, which is not in the account's device list.
    // Do not strip pending_key here: this enrollment sent no link, so another tab's concurrently staged recovery key must stand.
    if (!fresh && status.account === session.account && device.public_spki !== key.public_spki) return await keptOwn();
    const linking = needsLink(status, device, session.account);
    // a PC this link brings into the account, or one still waiting for the member that linked it (who may be gone),
    // gets this client's enrollment: the account's removals first, read from its other PCs
    signal?.throwIfAborted();
    if (linking && (status.account === null || status.enrolling === true)) await planEnroll(accountStore, serverId, session.account);
    let needsListingForNewKey = false;
    if (linking) {
      // the admission named another key than this link does: the key it names now is posted first, once. A post that
      // fails sends no link, which the PC would refuse and spend a use on
      if (posted !== undefined && posted !== key.public_spki) {
        signal?.throwIfAborted();
        try {
          await account.forSignIn(session).postAdmission(serverId, label.slice(0, 48), key.public_spki, deviceOs(navigator.userAgent, navigator.maxTouchPoints ?? 0), signal ? AbortSignal.any([signal, AbortSignal.timeout(ADMISSION_WAIT_MS)]) : AbortSignal.timeout(ADMISSION_WAIT_MS), { quiet: true });
        } catch (error) {
          signal?.throwIfAborted();
          console.warn("Ovis: the account service did not take the admission of the new key", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
          throw new AdmissionRefusedError("new-key");
        }
      }
      // in one transaction with a leave's mark (leave.ts): a link recorded here is in that leave's snapshot, and
      // none goes out once a leave of this key has begun, in any tab, or for a sign-in that has ended
      const link = newRecordId();
      let recorded = false;
      await accountStore.updateMany(["session", "leaving", "linking"], (current) => {
        recorded = current.session !== undefined && sameSignIn(current.session, session) && !Object.values(current.leaving ?? {}).includes(key.public_spki);
        return recorded ? { ...current, linking: { ...current.linking, [link]: serverId } } : current;
      });
      if (!recorded) throw new DOMException("This device is leaving the account", "AbortError");
      // a PC that could not ask the account service in time keeps the row: the same link goes again after the wait it
      // named, on this session, and nothing is paired again
      const unlinked = device;
      // only a marked pairing, or a PC that named its wait, sends the link again: any other link is answered once, as before
      const marked = posted !== undefined;
      const sendLink = async (sent: number): Promise<RelayDevice> => {
        // the same sign-in, and no leave of this key begun meanwhile, or the link goes no more
        const current = await accountStore.get("session"), leaving = await accountStore.get("leaving");
        if (current === undefined || !sameSignIn(current, session) || Object.values(leaving ?? {}).includes(key.public_spki)) throw new DOMException("The sign-in changed while the link waited", "AbortError");
        try { return await linkThisDevice({ fetch, device: unlinked, key, account: session.account, store: enrollmentStore }); } catch (error) {
          if (!(error instanceof AccountPcError && error.code === "account_unavailable" && (marked || error.retryAfterMs !== null)) || sent >= LINK_SENDS) throw error;
          // fixed wait: the time the PC named before it asks the account service again (retry-after), bounded
          await wait(Math.min(error.retryAfterMs ?? 3_000, LINK_RETRY_MAX_MS), signal);
          return sendLink(sent + 1);
        }
      };
      let listAlone = false;
      try {
        // An unlisted PC cannot verify an account-only key until the directory PUT. Renew the local pairing
        // before replacing its key, so Forget during that renewal still cancels registration.
        if (status.account === null && unlinked.public_spki !== key.public_spki) {
          const pcs = await account.forSignIn(session).listPcs(signal, sendAgainWhenBack({ before: sending, signal }));
          needsListingForNewKey = !pcs.some(pc => pc.server_id === serverId);
          if (needsListingForNewKey) { await opened.renew(); await owned(); }
        }
        device = await sendLink(1);
      } catch (error) {
        // the PC lets its account's devices in by the account's signed list alone, and wrote nothing: the pairing made
        // at it is whole as it is, and the way into the account there is a member's Allow
        if (error instanceof AccountPcError && (error.code === "list_followed" || (!fresh && error.code === "replacement_needs_app"))) listAlone = true;
        // a marked pairing's link the PC turned away, ending its new row: the code ended, the account did not confirm
        // the device, or, on a PC that was in no account, the link named another account than the one named for it.
        // Any other refusal, and every refusal of an unmarked pairing, goes as before: the device keeps what it paired
        else if (marked && error instanceof AccountPcError && firstLinkRefusal(error.code, status.account)) throw new AccountPcError(error.status, error.code, error.retryAfterMs, true);
        else throw error;
      } finally {
        await accountStore.update("linking", (current) => {
          const { [link]: _settled, ...rest } = current ?? {};
          return Object.keys(rest).length > 0 ? rest : undefined;
        });
      }
      if (listAlone) {
        settled?.();
        return await keptOwn(key.public_spki);
      }
    }
    // a PC of another account is not this account's to list or introduce from
    if (device.public_spki !== key.public_spki || (!linking && status.account !== session.account)) throw new AccountPcError(409, "enrolling");
    // the account's removals this PC holds, checked and kept as signed, for a PC this client enrolls later (#2956)
    if (!linking) await keepRemovals({ store: accountStore, account: session.account, removals: status.removals });
    // the PC lists this row as a member: only now does it count as in the account here
    if (!linking && device.account !== session.account && device.device_id !== null && !status.unlinked.includes(device.device_id)) {
      device = await enrollmentStore.update(serverId, (current) => ({ ...assertPairing(current), account: session.account }));
    }
    const publicKey = Array.from(importPublicKey(device.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
    assertPairing(await store.get(serverId));
    // the directory of the sign-in this enrollment began with: one stored meanwhile (another tab) is another account's.
    // A send the connection dropped under goes again once it is back, while this enrollment still owns the pairing
    // Only the enrollment that brings a PC into the account lists it. Opening a PC that is in the account writes
    // nothing to the directory: the account may have removed it a moment ago, and this would put it back
    const registering = (await accountStore.get("enrolls"))?.[serverId] !== undefined;
    const renew = async () => {
      await opened.renew();
      await owned();
      if (linking) window.dispatchEvent(new Event(DEVICES_CHANGED_EVENT));
    };
    if ((linking || fresh) && !needsListingForNewKey) await renew();
    if (registering) {
      const listing = { label: (device.name ?? serverId.slice(0, 8)).slice(0, 48), public_key: publicKey, relay: device.relay };
      const again = sendAgainWhenBack({ before: sending, signal });
      await owned();
      await account.forSignIn(session).putPc(serverId, listing, signal, again, { prove: fresh && consent != null });
    }
    if (needsListingForNewKey) await renew();
    settled?.();
    if (registering) {
      const again = sendAgainWhenBack({ before: sending, signal });
      // the PC takes an enrollment only from a session that signed in with the account key, which the ones above did not
      let signedIn = opened;
      // the account's other PCs this device is in, read first for what they keep out
      const peers: RelayTransport[] = [];
      try {
        if (linking || fresh) signedIn = await open(offerOf(device), { store: enrollmentStore, label });
        const others = (await store.list()).filter((other) => other.server_id !== serverId && other.device_id !== null && other.account === session.account && other.public_spki === key.public_spki);
        const reached = await Promise.allSettled(others.map(async (other) => {
          const controller = new AbortController();
          // fixed wait: a PC that does not open within the deadline counts as not checked, as one that does not answer
          const timer = setTimeout(() => controller.abort(), PEER_STATUS_MS);
          const peer = await open(offerOf(other), { store, label, signal: controller.signal }).finally(() => clearTimeout(timer));
          peers.push(peer);
          return { serverId: other.server_id, assertOwned: owned, fetch: async (path: string, init?: RequestInit) => {
            assertPairing(await store.get(serverId));
            const response = await peer.fetch(path, init);
            assertPairing(await store.get(serverId));
            return response;
          } };
        }));
        // PCs the directory lists that this device cannot read: their removals are unknown here
        // the directory unread counts as one more PC this device cannot read
        // a read this enrollment stopped (a Forget, a cancel) ends it, rather than count as a PC not read
        const listed = await account.forSignIn(session).listPcs(signal, again).then((pcs) => pcs.filter((entry) => entry.server_id !== serverId).length, (error: unknown) => {
          if (signal?.aborted === true || (error instanceof DOMException && error.name === "AbortError")) throw error;
          if (error instanceof AccountServiceUnreachableError) unanswered = true;
          return 1;
        });
        const enrollment = await enrollOnPc({
          fetch: async (path, init) => {
            assertPairing(await store.get(serverId));
            const response = await signedIn.fetch(path, init);
            assertPairing(await store.get(serverId));
            return response;
          }, store: accountStore, account: session.account, serverId, listed, assertOwned: owned,
          others: reached.map((result) => result.status === "fulfilled" ? result.value : { serverId: "", fetch: () => Promise.reject(result.reason) }),
        });
        if (enrollment?.finished !== true) throw new AccountPcError(409, "enrolling");
        admitted = new Set(enrollment.admitted).size;
      } finally {
        if (signedIn !== opened) signedIn.close();
        for (const peer of peers) peer.close();
      }
    }
    await record("complete");
    return { state: "complete", ...(admitted === undefined ? {} : { admitted }) };
  } catch (error) {
    assertPairing(await store.get(serverId));
    if (error instanceof AccountServiceUnreachableError) unanswered = true;
    await record("failed");
    throw error;
  } finally {
    own?.close();
  }
}
