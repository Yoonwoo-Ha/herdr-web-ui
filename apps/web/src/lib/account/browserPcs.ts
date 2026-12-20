import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ACCOUNT_SIGN_OUT_EVENT } from "../../../../../packages/account/service.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, watchAccountWrites, type AccountStore } from "../../../../../packages/account/store.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { fromBase64Url } from "../../../../../packages/crypto/base64url.ts";
import { pcServerId, type Machine } from "../../../../../packages/protocol/machines.ts";
import { apiFetch } from "../host.ts";
import { thisDeviceLabel } from "../phone.ts";
import { usePageVisible } from "../visibility.ts";
import { OtherPcs, otherPcServer, type OtherPcCandidate, type OtherPcsDeps } from "../relay/otherPcs.ts";
import { notifySavedDeviceWrite, SAVED_PCS_CHANGED_EVENT, watchSavedDeviceWrites, type RelayDevice, type ShellDeviceStore } from "../relay/device.ts";
import { offerOf } from "../relay/shellState.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import { pcOpenability } from "../relay/pcOpenability.ts";
import { PC_RECHECK_MS, pairingTakesOver } from "../relay/pcHub.ts";
import { pcRemoval, type PcRemoval } from "../relay/removedPcs.ts";
import type { openRelayTransport } from "../relay/transport.ts";
import { accountDevice, withAccountDevice } from "./accountDevice.ts";
import type { ListedAccountPc, usePageAccountCheck } from "./useAccountPcs.ts";

export { SAVED_PCS_CHANGED_EVENT };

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

const NO_SAVED: readonly RelayDevice[] = [];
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
  const store = deviceStore ?? (await import("../relay/device.ts")).indexedDeviceStore;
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

/** Opens another PC directly from the browser using the registered sign-in key, falling back to a browser-saved pairing if refused. */
export function browserPcOpen(store: AccountStore = indexedAccountStore, open?: typeof openRelayTransport, deviceStore?: ShellDeviceStore): OtherPcsDeps["open"] {
  return async (serverId, signal, fatal, pc) => {
    if (pc.server_id !== serverId) throw new SignedOutError();
    const [devices, connect] = await Promise.all([
      deviceStore ? Promise.resolve(deviceStore) : import("../relay/device.ts").then(module => module.indexedDeviceStore),
      open ?? import("../relay/transport.ts").then(module => module.openRelayTransport),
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
        onFatal: fatal,
      });
    } catch (error) {
      if (!signal.aborted && pc.saved !== undefined && pairingTakesOver(error)) return openSaved();
      throw error;
    }
  };
}

export function browserOtherPcs(): OtherPcs {
  return new OtherPcs({ ...pagePcDeps(), open: browserPcOpen() });
}

/** Keep a working server route (SSH or address PC). Skip this PC itself when its server_id is known. */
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

type AccountCheck = ReturnType<typeof usePageAccountCheck>["accountCheck"];

function sameSavedDevices(a: readonly RelayDevice[], b: readonly RelayDevice[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const left = a[index]!;
    const right = b[index]!;
    if (left.server_id !== right.server_id
      || left.device_id !== right.device_id
      || left.public_spki !== right.public_spki
      || left.relay !== right.relay
      || left.server_public_key !== right.server_public_key
      || left.name !== right.name) return false;
    const ld = left.direct ?? [];
    const rd = right.direct ?? [];
    if (ld.length !== rd.length || ld.some((carrier, i) => carrier !== rd[i])) return false;
  }
  return true;
}

/**
 * Feeds verified directory candidates and browser-saved pairings (including migrated legacy host relay PCs)
 * directly to `OtherPcs`. Works in both Electron desktop and regular browsers, with or without an account.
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
  const [savedDevices, setSavedDevices] = useState<readonly RelayDevice[]>(NO_SAVED);
  const savedRef = useRef(savedDevices);
  savedRef.current = savedDevices;
  useEffect(() => others ? watchAccountWrites() : undefined, [others]);
  useEffect(() => others ? watchSavedDeviceWrites() : undefined, [others]);
  useEffect(() => {
    if (!others) return;
    let live = true;
    let seq = 0;
    const loadSaved = (): void => {
      const mine = ++seq;
      void import("../relay/device.ts")
        .then(({ indexedDeviceStore }) => indexedDeviceStore.list())
        .then((rows) => {
          if (!live || mine !== seq) return;
          const paired = rows.filter((row) => row.device_id !== null);
          setSavedDevices((prev) => sameSavedDevices(prev, paired) ? prev : paired);
        })
        .catch(() => { /* IndexedDB unavailable */ });
    };
    const onVisibility = (): void => { if (typeof document === "undefined" || !document.hidden) loadSaved(); };
    loadSaved();
    window.addEventListener(SAVED_PCS_CHANGED_EVENT, loadSaved);
    window.addEventListener("focus", loadSaved);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      live = false;
      window.removeEventListener(SAVED_PCS_CHANGED_EVENT, loadSaved);
      window.removeEventListener("focus", loadSaved);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [others]);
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
