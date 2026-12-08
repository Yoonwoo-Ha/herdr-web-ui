import { readSeenPcs, SEEN_PCS_MAX } from "../account/seenPcs.ts";
import type { AccountStore } from "../account/store.ts";
import { keepPairingSubject } from "./pairingHandoff.ts";
import { setShellRoute } from "./shellRoute.ts";

export async function migratePageRestriction(store: AccountStore, pc: string): Promise<void> {
  let own: boolean, raw: string | null;
  try {
    if (sessionStorage.getItem("ovis-launch-join") === pc) {
      setShellRoute({ join: pc });
      sessionStorage.removeItem("ovis-launch-join");
    }
    own = sessionStorage.getItem("ovis-device-only-pc") === pc;
    raw = sessionStorage.getItem("ovis-confirmed-sign-in");
  } catch { return; }
  let named = false;
  if (raw !== null) {
    try { named = JSON.parse(raw)?.server_id === pc; } catch { named = true; }
  }
  if (own || named) {
    await keepPairingSubject(store, pc, null);
    if (own) sessionStorage.removeItem("ovis-device-only-pc");
    if (named) sessionStorage.removeItem("ovis-confirmed-sign-in");
  }
}

/** Keep old admitted endpoints as restrictions. Scan all accounts at startup; at a bare refusal,
 * read that account again in case a still-open old tab has since recorded a session. */
export async function importAdmissions(store: AccountStore, onlyAccount?: string): Promise<void> {
  const accounts: string[] = [];
  if (onlyAccount !== undefined) accounts.push(onlyAccount);
  else {
    const prefix = "ovis:seen-pcs:";
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) accounts.push(key.slice(prefix.length));
      }
    } catch { /* blocked legacy storage: the account-store admission history still applies */ }
  }
  const old = accounts.flatMap((account) => {
    const peers = Object.entries(readSeenPcs(account).pcs).filter(([, row]) => row.since !== undefined).map(([endpoint]) => endpoint);
    return peers.length ? [{ account, peers: new Set(peers.slice(-SEEN_PCS_MAX)) }] : [];
  });
  if (!old.length) return;
  const merge = (current: Readonly<Record<string, readonly string[]>> | undefined) => {
    let merged = current;
    for (const { account, peers } of old) {
      const kept = current && Object.hasOwn(current, account) ? current[account] ?? [] : [];
      if (kept.length <= SEEN_PCS_MAX && [...peers].every((peer) => kept.includes(peer))) continue;
      // Keep this import together: evicting one of its peers would re-import it on every refusal.
      merged = { ...merged, [account]: [...kept.filter((peer) => !peers.has(peer)), ...peers].slice(-SEEN_PCS_MAX) };
    }
    return merged;
  };
  const current = await store.get("admitted_pcs");
  // Start no write transaction on a repeat; merge again inside the write so a concurrent admission survives.
  if (merge(current) !== current) await store.update("admitted_pcs", merge);
}
