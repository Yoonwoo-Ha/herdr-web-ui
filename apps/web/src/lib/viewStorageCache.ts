import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { PaneView } from "./actions.ts";
import { paneLifetimes } from "./paneLifetime.ts";

const VIEW_PREFIX = "ovis:view:";
const storageCaches = new WeakMap<Storage, Map<string, PaneView | null>>();
const fallbackCache = new Map<string, PaneView | null>();
const storageListeners = new WeakSet<Window>();

function currentStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function cacheFor(storage: Storage | null): Map<string, PaneView | null> {
  if (storage === null) return fallbackCache;
  let cache = storageCaches.get(storage);
  if (cache === undefined) {
    cache = new Map();
    storageCaches.set(storage, cache);
  }
  return cache;
}

function watchStorage(): void {
  if (typeof window === "undefined" || storageListeners.has(window)) return;
  storageListeners.add(window);
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith(VIEW_PREFIX) || event.key.startsWith("ovis:pane-lifetime:")) {
      clearViewStorageCache();
    }
  });
}

export function clearViewStorageCache(): void {
  const storage = currentStorage();
  if (storage !== null) storageCaches.get(storage)?.clear();
  fallbackCache.clear();
}

paneLifetimes.subscribe(clearViewStorageCache);
paneLifetimes.onRetire(() => clearViewStorageCache());

function cacheKey(machineId: string, paneId: string): string {
  const lifetime = paneLifetimes.generation(machineId) ?? "";
  return `${lifetime}\u0000${paneStorageId(machineId, paneId)}`;
}

export function readStoredView(machineId: string, paneId: string): PaneView | null {
  watchStorage();
  const storage = currentStorage();
  const cache = cacheFor(storage);
  const key = cacheKey(machineId, paneId);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let value: PaneView | null = null;
  try {
    const stored = paneLifetimes.paneStorage.getItem(`${VIEW_PREFIX}${paneStorageId(machineId, paneId)}`);
    if (stored === "chat" || stored === "terminal") value = stored;
  } catch {
  }
  cache.set(key, value);
  return value;
}

export function writeStoredView(machineId: string, paneId: string, next: PaneView): void {
  watchStorage();
  const storage = currentStorage();
  const cache = cacheFor(storage);
  cache.set(cacheKey(machineId, paneId), next);
  try {
    paneLifetimes.paneStorage.setItem(`${VIEW_PREFIX}${paneStorageId(machineId, paneId)}`, next);
  } catch {
  }
}
