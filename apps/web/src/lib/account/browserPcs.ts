import { useEffect, useLayoutEffect, useRef } from "react";
import { ACCOUNT_SIGN_OUT_EVENT } from "../../../../../packages/account/service.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, watchAccountWrites } from "../../../../../packages/account/store.ts";
import { fromBase64Url } from "../../../../../packages/crypto/base64url.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { apiFetch } from "../../../../../next/bridge/lib/host.ts";
import { usePageVisible } from "../visibility.ts";
import { OtherPcs } from "../relay/otherPcs.ts";
import { notifySavedDeviceWrite, type ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import { PC_RECHECK_MS } from "../../../../../next/bridge/lib/relay/pcHub.ts";
import type { PcRemoval } from "../../../../../next/bridge/lib/relay/removedPcs.ts";
import { useSavedPairings } from "../relay/useSavedPairings.ts";
import { browserCandidates, browserPcOpen } from "../../../../../next/bridge/lib/account/browserPcOpen.ts";
import type { usePageAccountCheck } from "./useAccountPcs.ts";
export { browserCandidates, browserPcOpen } from "../../../../../next/bridge/lib/account/browserPcOpen.ts";

interface LegacyRelayPcWire {
  readonly id: string;
  readonly name: string;
  readonly server_id: string;
  readonly server_public_key: string;
  readonly relay: string;
  readonly device_id: string;
  readonly label: string;
  readonly public_spki: string;
  readonly private_pkcs8: string;
  readonly direct?: readonly string[];
}

const LEGACY_CLEANUP_PENDING_KEY = "ovis:legacy-relay-cleanup-pending";
let legacyMigrationStarted = false;

interface PendingLegacyCleanup {
  readonly server_id: string;
  readonly device_id: string;
  readonly public_spki: string;
}

const pendingCleanupMemory = new Map<string, PendingLegacyCleanup>();

function readPendingCleanups(): Map<string, PendingLegacyCleanup> {
  const entries = new Map(pendingCleanupMemory);
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(LEGACY_CLEANUP_PENDING_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        for (const [id, value] of Object.entries(parsed)) {
          if (value && typeof value === "object") {
            const { server_id, device_id, public_spki } = value as Partial<PendingLegacyCleanup>;
            if (typeof server_id === "string" && typeof device_id === "string" && typeof public_spki === "string") {
              entries.set(id, { server_id, device_id, public_spki });
            }
          }
        }
      }
    }
  } catch { /* storage unavailable; fall back to in-memory map */ }
  return entries;
}

function writePendingCleanups(entries: ReadonlyMap<string, PendingLegacyCleanup>): void {
  pendingCleanupMemory.clear();
  for (const [id, value] of entries) pendingCleanupMemory.set(id, value);
  try {
    if (typeof localStorage === "undefined") return;
    if (entries.size === 0) localStorage.removeItem(LEGACY_CLEANUP_PENDING_KEY);
    else localStorage.setItem(LEGACY_CLEANUP_PENDING_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* storage unavailable; in-memory map still tracks pending cleanups */ }
}

/** Resets the once-per-page migration guard and pending cleanup markers (tests only). */
export function resetLegacyRelayMigration(): void {
  legacyMigrationStarted = false;
  writePendingCleanups(new Map());
}

/**
 * Migrates any legacy host-stored relay PCs (`GET /api/machines/legacy-relay`, strictly local owner window)
 * into this browser's IndexedDB device store with non-extractable ECDSA P-256 keys, then deletes each migrated
 * entry from disk (`DELETE /api/machines/legacy-relay/:id`).
 */
export async function migrateLegacyRelayPcs(
  deviceStore?: ShellDeviceStore,
  fetcher: typeof apiFetch = apiFetch,
): Promise<number> {
  let response: Response;
  try { response = await fetcher("/api/machines/legacy-relay"); }
  catch { legacyMigrationStarted = false; return 0; }
  if (!response.ok) {
    if (response.status >= 500) legacyMigrationStarted = false;
    return 0;
  }
  let body: { pcs?: unknown; complete?: unknown };
  try { body = await response.json() as { pcs?: unknown; complete?: unknown }; }
  catch { legacyMigrationStarted = false; return 0; }
  const complete = body?.complete === true;
  const pendingCleanups = readPendingCleanups();
  if (!Array.isArray(body?.pcs) || body.pcs.length === 0) {
    // Only clear pending cleanup markers when the host authoritatively confirmed a complete directory scan
    // (no unreadable legacy index/directory/key files). Otherwise retain markers and allow a later retry.
    if (complete && pendingCleanups.size > 0) writePendingCleanups(new Map());
    else if (body?.complete === false || pendingCleanups.size > 0) legacyMigrationStarted = false;
    return 0;
  }
  const activeIds = new Set<string>();
  const store = deviceStore ?? (await import("../../../../../next/bridge/lib/relay/device.ts")).indexedDeviceStore;
  let migrated = 0;
  let stored = false;
  let cleanupFailed = false;
  for (const item of body.pcs as LegacyRelayPcWire[]) {
    if (typeof item?.id !== "string" || typeof item.server_id !== "string" || typeof item.server_public_key !== "string"
      || typeof item.relay !== "string" || typeof item.device_id !== "string" || typeof item.label !== "string"
      || typeof item.public_spki !== "string" || typeof item.private_pkcs8 !== "string") continue;
    activeIds.add(item.id);
    try {
      const pending = pendingCleanups.get(item.id);
      const alreadyImported = pending !== undefined
        && pending.server_id === item.server_id
        && pending.device_id === item.device_id
        && pending.public_spki === item.public_spki;
      let committed = alreadyImported;
      if (!alreadyImported) {
        const pkcs8 = new Uint8Array(fromBase64Url(item.private_pkcs8));
        const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
        const direct = Array.isArray(item.direct) ? item.direct.filter((entry): entry is string => typeof entry === "string") : [];
        let wroteNew = false;
        await store.update(item.server_id, (current) => {
          if (current !== undefined) {
            // Only delete the legacy disk copy when IndexedDB already holds this exact migrated credential;
            // preserve a conflicting legacy credential on disk rather than deleting it unimported.
            committed = current.device_id === item.device_id && current.public_spki === item.public_spki;
            return current;
          }
          committed = true;
          wroteNew = true;
          return {
            server_id: item.server_id,
            server_public_key: item.server_public_key,
            relay: item.relay,
            name: item.name,
            device_id: item.device_id,
            label: item.label,
            private_key: privateKey,
            public_spki: item.public_spki,
            ...(direct.length > 0 ? { direct } : {}),
          };
        });
        if (wroteNew) stored = true;
        if (committed) {
          pendingCleanups.set(item.id, { server_id: item.server_id, device_id: item.device_id, public_spki: item.public_spki });
          writePendingCleanups(pendingCleanups);
        }
      }
      if (!committed) continue;
      const cleanup = await fetcher(`/api/machines/legacy-relay/${encodeURIComponent(item.id)}`, {
        method: "DELETE",
        headers: { "x-herdr-machine": "1", "x-herdr-update": "1" },
      });
      const cleanupBody = cleanup.ok ? await cleanup.json().catch(() => null) as { failed?: unknown } | null : null;
      if (!cleanup.ok || cleanupBody?.failed === true) {
        cleanupFailed = true;
        console.warn("Ovis: migrated legacy relay PC could not be removed from disk", cleanup.status);
        continue;
      }
      pendingCleanups.delete(item.id);
      writePendingCleanups(pendingCleanups);
      migrated++;
    } catch { cleanupFailed = true; /* leave unmigrated credential on disk for a later retry */ }
  }
  if (complete) {
    let pruned = false;
    for (const id of [...pendingCleanups.keys()]) {
      if (!activeIds.has(id)) { pendingCleanups.delete(id); pruned = true; }
    }
    if (pruned) writePendingCleanups(pendingCleanups);
  }
  if (cleanupFailed || body?.complete === false || (pendingCleanups.size > 0 && !complete)) legacyMigrationStarted = false;
  if (migrated > 0 || stored) notifySavedDeviceWrite();
  return migrated;
}

export function browserOtherPcs(): OtherPcs {
  return new OtherPcs({ ...pagePcDeps(), open: browserPcOpen() });
}

type AccountCheck = ReturnType<typeof usePageAccountCheck>["accountCheck"];

/**
 * Feeds verified directory candidates and browser-saved pairings (including migrated legacy host relay PCs)
 * directly to `OtherPcs`. Works with or without an account.
 */
export function useBrowserTrees(
  others: OtherPcs | null,
  check: AccountCheck,
  machines: readonly Machine[],
  ownId: string | null,
  removals: readonly PcRemoval[],
  shown: boolean,
  refresh: () => void,
): void {
  const account = check?.account;
  const store = check?.source.store ?? indexedAccountStore;
  const signInId = check?.pcs.browserSignInId ?? undefined;
  const directory = check?.pcs.directory;
  const savedDevices = useSavedPairings(others !== null);
  const savedRef = useRef(savedDevices);
  savedRef.current = savedDevices;
  useEffect(() => others ? watchAccountWrites() : undefined, [others]);
  // Clearing the rows changes the roster, which itself reruns the effect. An ended listing stays
  // ineligible until the account reader returns a fresh directory for the current sign-in.
  const endedDirectory = useRef<typeof directory>(undefined);
  useLayoutEffect(() => {
    if (others === null) return;
    const activeDirectory = directory && directory !== endedDirectory.current && account && signInId ? directory : [];
    others.setCandidates(browserCandidates(activeDirectory, machines, ownId ?? "", account ?? "", signInId ?? "", removals, savedDevices));
  }, [others, directory, machines, ownId, account, signInId, removals, savedDevices]);
  useLayoutEffect(() => {
    if (others === null) return;
    return () => others.setCandidates([]);
  }, [others]);
  useEffect(() => {
    if (!others || !signInId) return;
    let live = true;
    const ended = () => {
      endedDirectory.current = directory;
      others.setCandidates(browserCandidates([], machines, ownId ?? "", "", "", removals, savedRef.current));
    };
    const checkSession = () => {
      void store.get("session").then(session => {
        if (live && (session?.account !== account || session?.sign_in_id !== signInId)) ended();
      }, () => { if (live) ended(); });
    };
    window.addEventListener(ACCOUNT_SIGN_OUT_EVENT, ended);
    window.addEventListener(ACCOUNT_SESSION_EVENT, checkSession);
    window.addEventListener("focus", checkSession);
    return () => {
      live = false;
      window.removeEventListener(ACCOUNT_SIGN_OUT_EVENT, ended);
      window.removeEventListener(ACCOUNT_SESSION_EVENT, checkSession);
      window.removeEventListener("focus", checkSession);
    };
  }, [others, store, account, signInId, directory, machines, ownId, removals]);
  const visible = usePageVisible();
  useEffect(() => {
    if (!others || !visible || legacyMigrationStarted) return;
    let live = true;
    legacyMigrationStarted = true;
    void migrateLegacyRelayPcs().then((count) => {
      if (live && count > 0) notifySavedDeviceWrite();
    });
    return () => { live = false; };
  }, [others, visible]);
  useEffect(() => {
    if (!others || !shown || !visible || !account) return;
    const timer = setInterval(refresh, PC_RECHECK_MS);
    return () => clearInterval(timer);
  }, [others, shown, visible, account, refresh]);
}
