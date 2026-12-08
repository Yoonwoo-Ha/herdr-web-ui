/**
 * PCs this device keeps out of its own list's opens: ones the person removed here ("Remove PC…" on a PC the desktop
 * window opened by the account key: `here`) and ones that turned this device away as removed (a revoked pairing:
 * `revoked`). Neither is a cache of something a server holds: the first is the person's decision on this device, the
 * second a fact the PC told this device and only an open tells again. So they are kept across loads and updates, and
 * every row of such a PC says Removed (pcRow, through PagePcs.usePagePcRow). A revoked pairing's keys are forgotten (they
 * open nothing any more), so its removal keeps the PC's name: the PC's row on every list is built from it, and the PC
 * never vanishes from them (relayTabPcs, useShellPcs).
 *
 * A removal only words the row and keeps the page from opening the PC by itself. It grants and refuses nothing: the
 * PC's own admission rules (its 24 h hold, introduced_only, the local_only gate) and E2EE are untouched, and Check
 * again, a new pairing or Add still try the PC as before. An entry ends when this device opens the PC again, pairs
 * with it again or adds it, or when the account lists it as admitted after the removal (`supersededBy`): the newer
 * fact wins.
 *
 * Kept in a key of its own (docs/development.md, "Stored-format changes"). The front page's older record
 * (`ovis-removed-pcs`, shellState.removedPcs, which its page still writes) is read as revoked entries; only its
 * `removed` marks end here, its `hidden` ones (a Forget) are left to it.
 */
import { useSyncExternalStore } from "react";

export const REMOVED_PCS_KEY = "ovis:removed-pcs";
const OLDER_KEY = "ovis-removed-pcs";
export const REMOVED_PCS_MAX = 64;

export interface PcRemoval {
  readonly server_id: string;
  /** the account the desktop window opened it by (`here`); null for a pairing's PC, which is no one account's */
  readonly account: string | null;
  readonly why: "here" | "revoked";
  /** when, in the account service's time (accountNow) */
  readonly at: number;
  /** the PC's name, which a revoked pairing's row is drawn with once the pairing is forgotten */
  readonly name?: string | undefined;
}

const storage = (): Storage | undefined => globalThis.localStorage ?? globalThis.window?.localStorage;

function older(): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(storage()?.getItem(OLDER_KEY) ?? "{}"); } catch { return {}; }
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function storedEntries(): unknown[] | null {
  let value: unknown;
  try { value = JSON.parse(storage()?.getItem(REMOVED_PCS_KEY) ?? "[]"); } catch { return null; }
  return Array.isArray(value) ? value : null;
}

function own(entries = storedEntries()): PcRemoval[] {
  return (entries ?? []).flatMap((entry): PcRemoval[] => {
    if (entry === null || typeof entry !== "object") return [];
    const { server_id: id, account, why, at, name } = entry as Record<string, unknown>;
    if (typeof id !== "string" || id.length === 0 || id.length > 200) return [];
    if (account !== null && (typeof account !== "string" || account.length > 200)) return [];
    if ((why !== "here" && why !== "revoked") || typeof at !== "number" || !Number.isFinite(at)) return [];
    const named = typeof name === "string" && name.length > 0 && name.length <= 200 ? { name } : {};
    return [{ server_id: id, account, why, at, ...named }];
  });
}

const listeners = new Set<() => void>();
let snapshot: { key: string; list: readonly PcRemoval[] } = { key: "", list: [] };

/** Import each older revoked pairing once. Keep the old marks for older pages and their separate Forget action. */
export function readRemovals(): readonly PcRemoval[] {
  const entries = storedEntries(), kept = own(entries);
  const marked = Object.entries(older()).flatMap(([id, mark]): PcRemoval[] =>
    mark === "removed" && /^[0-9a-f]{32}$/.test(id) && !kept.some((entry) => entry.server_id === id && entry.account === null)
      ? [{ server_id: id, account: null, why: "revoked", at: 0 }] : []);
  if (entries !== null && entries.length < REMOVED_PCS_MAX && marked.length > 0) {
    // Append without rewriting unknown fields or evicting another removal. When full or unreadable
    // the old marks still apply through the merged view.
    try { storage()?.setItem(REMOVED_PCS_KEY, JSON.stringify([...entries, ...marked.slice(0, REMOVED_PCS_MAX - entries.length)])); } catch { /* read the old marks below */ }
  }
  const list = [...kept, ...marked];
  const key = JSON.stringify(list);
  if (key !== snapshot.key) snapshot = { key, list };
  return snapshot.list;
}

function write(list: readonly PcRemoval[]): void {
  try { storage()?.setItem(REMOVED_PCS_KEY, JSON.stringify(list.slice(-REMOVED_PCS_MAX))); } catch { /* not kept past this page */ }
  for (const listener of listeners) listener();
}

/** Keeps a removal, in place of an earlier one of that PC for the same account. */
export function markPcRemoved(removal: PcRemoval): void {
  write([...own().filter((entry) => !(entry.server_id === removal.server_id && entry.account === removal.account)), removal]);
}

/** Ends every removal of the PC (this device opened, paired with or added it again), the older record's mark included. */
export function clearPcRemoved(serverId: string): void {
  const marks = older();
  // the older record keeps its Forget (`hidden`): only its removed mark ends here
  if (marks[serverId] === "removed") {
    delete marks[serverId];
    try { storage()?.setItem(OLDER_KEY, JSON.stringify(marks)); } catch { /* not kept past this page */ }
  }
  write(own().filter((entry) => entry.server_id !== serverId));
}

/** The removal that stands for the PC as `account` sees it: a pairing's (account null) holds for any. */
export function pcRemoval(list: readonly PcRemoval[], serverId: string, account: string | null | undefined): PcRemoval | undefined {
  return list.find((entry) => entry.server_id === serverId && (entry.account === null || entry.account === account));
}

/** Whether the account lists the PC as admitted (added, invited, or taken in again) after the removal: the newer fact wins. */
export function supersededBy(removal: PcRemoval, pc: { readonly added_at?: string | null | undefined; readonly invited_at?: string | undefined }): boolean {
  return [pc.added_at, pc.invited_at].some((at) => {
    const time = Date.parse(at ?? "");
    return Number.isFinite(time) && time > removal.at;
  });
}

/**
 * The PCs that turned this device's own pairing away and have no row of their own any more: a revoked removal (account
 * null), of a PC none of `listed` is and that the front page's Forget did not leave out (the
 * older record's `hidden`). Each list draws them as rows that say Removed.
 */
export function removedPairingPcs(list: readonly PcRemoval[], listed: (serverId: string) => boolean): { readonly server_id: string; readonly name: string }[] {
  const marks = older();
  return list.flatMap((entry) => entry.why === "revoked" && entry.account === null && marks[entry.server_id] !== "hidden" && !listed(entry.server_id)
    ? [{ server_id: entry.server_id, name: entry.name ?? entry.server_id.slice(0, 8) }] : []);
}

export function subscribeRemovals(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === REMOVED_PCS_KEY || event.key === OLDER_KEY || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}

export function useRemovals(): readonly PcRemoval[] {
  return useSyncExternalStore(subscribeRemovals, readRemovals, () => snapshot.list);
}
