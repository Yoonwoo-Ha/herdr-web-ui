import { signInIdOf } from "../account/service.ts";
import type { PendingConsent, RelayDeviceStore, SavedDevice, ShellDeviceStore } from "./device.ts";
import type { AccountStore, PairingHandoff, AccountSession } from "../account/store.ts";
import type { RelayOffer } from "../../../shared/relay-offer.ts";
import { offerDigest } from "./shellState.ts";
import { setShellRoute, shellRoute } from "./shellRoute.ts";

export type { PairingHandoff } from "../account/store.ts";

const HANDOFF_MS = 60_000;

export async function prepareHandoff(store: AccountStore, offer: RelayOffer, data: Omit<PairingHandoff, "digest" | "sent">): Promise<string> {
  const id = crypto.randomUUID(), sent = Date.now();
  const session = data.confirmed && data.owner === undefined ? await store.get("session") : undefined;
  const owner = data.owner !== undefined ? data.owner : session ? { account: session.account, sign_in_id: signInIdOf(session) } : null;
  const handoff = { ...data, ...(data.confirmed ? { owner } : {}), digest: offerDigest(offer), sent };
  await store.update("pairing_handoffs", (current) => ({
    ...Object.fromEntries(Object.entries(current ?? {}).filter(([, row]) => row.sent <= sent && sent - row.sent <= HANDOFF_MS)),
    [id]: handoff,
  }));
  return id;
}

/** Consume even a mismatched/expired offer. A copied link, another tab, or Back cannot replay a press. */
export async function takeHandoff(store: AccountStore, offer: RelayOffer | null): Promise<PairingHandoff | undefined> {
  const id = shellRoute().handoff;
  if (!id) return undefined;
  setShellRoute({ handoff: undefined });
  let found: PairingHandoff | undefined;
  await store.update("pairing_handoffs", (current) => {
    if (!current?.[id]) return current;
    const { [id]: row, ...remaining } = current;
    found = row;
    return remaining;
  });
  if (!found || offer === null || found.digest !== offerDigest(offer)) return undefined;
  if (Date.now() < found.sent || Date.now() - found.sent > HANDOFF_MS) {
    return found.back ? { ...found, back: { ...found.back, at: 0 } } : undefined;
  }
  return found;
}

/** Carry a pre-upgrade restriction. New confirmations are part of the admitted pairing row. */
export async function keepPairingSubject(store: AccountStore, serverId: string, signIn: string | null): Promise<void> {
  const id = crypto.randomUUID();
  await store.update("pairing_subjects", (all) => ({ ...all, [id]: { server_id: serverId, sign_in_id: signIn } }));
  setShellRoute({ subject: { id, serverId } });
}

/** AUTH_OK writes the pairing and the exact consent in the same transaction. A reconnect of
 * that transport uses the committed row rather than reinstalling a consumed choice. */
export function withPairingConsent(store: ShellDeviceStore, consent: PendingConsent | undefined): RelayDeviceStore {
  let first = true;
  return { ...store, update: async (id, change, source) => {
    const saved = await store.update(id, (current) => {
      const row: SavedDevice = change(current);
      if (!first) return row;
      // A new admission supersedes the previous one, including a sheet join with no consent to keep.
      const { pending_consent: _previous, ...admitted } = row;
      return consent ? { ...admitted, pending_consent: consent } : admitted;
    }, source);
    first = false;
    return saved;
  } };
}

/** undefined: no unfinished choice; null: restrict to the pairing's own key. */
export async function pairingSubject(store: AccountStore, serverId: string, session: () => Promise<AccountSession | undefined>): Promise<AccountSession | null | undefined> {
  const ref = shellRoute().subject;
  try {
    const all = await store.get("pairing_subjects");
    const records = Object.entries(all ?? {}).filter(([, subject]) => subject.server_id === serverId);
    if (records.length === 0) return ref?.serverId === serverId ? null : undefined;
    if (records.length !== 1) return null;
    const [id, subject] = records[0]!;
    const local = ref?.id === id && ref.serverId === serverId;
    if (ref?.serverId === serverId && !local) return null;
    // Old records predate offer binding. A detached legacy record can only restrict.
    if (!local) { setShellRoute({ subject: { id, serverId } }); return null; }
    if (!subject.sign_in_id) return null;
    const active = await session();
    return active?.sign_in_id === subject.sign_in_id ? active : null;
  } catch { return null; }
}

export function endPairingSubject(store: AccountStore, serverId: string): void {
  const ref = shellRoute().subject;
  if (ref?.serverId !== serverId) return;
  setShellRoute({ subject: undefined });
  void store.update("pairing_subjects", (all) => {
    if (!all?.[ref.id]) return all;
    const { [ref.id]: _done, ...others } = all;
    return others;
  }).catch(() => undefined);
}
