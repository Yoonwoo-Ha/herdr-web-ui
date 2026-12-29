import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { getDevice as getSharedDevice, type RelayDevice, type RelayDeviceStore as SharedRelayDeviceStore } from "../../../../../packages/mux/relay-device.ts";

export { base64url, ServerIdentityChangedError, sign } from "../../../../../packages/mux/relay-device.ts";
export type { RelayDevice } from "../../../../../packages/mux/relay-device.ts";

export interface ObservedVersion { readonly version: string; readonly outdated: boolean }
export type EnrollmentState = "pending" | "complete" | "failed";
/** Confirmation for this exact admission, until its app first opens. No code or token. */
export interface PendingConsent {
  /** Exact offer digest and a nonce: even two admissions with the same offer are distinct. */
  readonly id: string;
  readonly owner: { readonly account: string; readonly sign_in_id: string } | null;
}
export type SavedDevice = RelayDevice & { readonly pending_consent?: PendingConsent; readonly observed_version?: ObservedVersion; readonly account_enrollment?: { readonly account: string; readonly state: EnrollmentState } };

export interface RelayDeviceStore extends SharedRelayDeviceStore {
  /** Reads and checks `source` in the target's write transaction before applying `change`. */
  update(serverId: string, change: (current: RelayDevice | undefined) => RelayDevice, source?: { readonly serverId: string; readonly assert: (current: RelayDevice | undefined) => void }): Promise<RelayDevice>;
}

/** The store the hosted shell keeps its pairings in. */
export interface ShellDeviceStore extends RelayDeviceStore {
  get(serverId: string): Promise<SavedDevice | undefined>;
  /**
   * Forgets a PC only while its saved record is still the row `deviceId` (and, when given, still holds `publicSpki`),
   * read and deleted in one write transaction: a Forget, pending-key promotion, or newer pairing made since stands.
   * `null` for `deviceId`: a pairing that never finished, and only while it still has not. True when it forgot it.
   */
  removeRow(serverId: string, deviceId: string | null, publicSpki?: string | null): Promise<boolean>;
}

export interface PendingPush {
  readonly server_id: string;
  readonly subscription: PushSubscriptionJSON;
  readonly old_endpoint: string | null;
}

export interface PendingPushStore {
  get(serverId: string): Promise<PendingPush | undefined>;
  clear(serverId: string, endpoint: string): Promise<void>;
}

export function enrollmentOf(device: RelayDevice, account?: string): EnrollmentState | undefined {
  if (!("account_enrollment" in device)) return undefined;
  const value: unknown = device.account_enrollment;
  if (typeof value !== "object" || value === null || !("account" in value) || !("state" in value)) return undefined;
  if (typeof value.account !== "string" || (account !== undefined && account !== value.account)) return undefined;
  return value.state === "pending" || value.state === "complete" || value.state === "failed" ? value.state : undefined;
}

export function observedVersionOf(device: RelayDevice): ObservedVersion | undefined {
  if (!("observed_version" in device)) return undefined;
  const value: unknown = device.observed_version;
  if (typeof value !== "object" || value === null || !("version" in value) || !("outdated" in value)) return undefined;
  return typeof value.version === "string" && typeof value.outdated === "boolean" ? { version: value.version, outdated: value.outdated } : undefined;
}

/** Dispatched when browser-saved relay pairings (including migrated legacy host relay PCs) change. */
export const SAVED_PCS_CHANGED_EVENT = "ovis:saved-pcs-changed";
const SAVED_PCS_CHANNEL = "ovis:device-store";
const deviceChannels = new WeakMap<Window, { readonly channel: BroadcastChannel; listeners: number }>();

function dispatchSavedEvent(target: Window): void {
  const EventCtor = (target as Window & { readonly Event?: typeof Event }).Event ?? Event;
  target.dispatchEvent(new EventCtor(SAVED_PCS_CHANGED_EVENT));
}

/**
 * Watches committed saved-pairing writes from other same-origin windows and dispatches
 * `SAVED_PCS_CHANGED_EVENT` on `target` so visible windows reread IndexedDB immediately.
 * No key or pairing data crosses the channel.
 */
export function watchSavedDeviceWrites(target: Window | undefined = typeof window === "undefined" ? undefined : window): () => void {
  if (!target || typeof BroadcastChannel === "undefined") return () => {};
  let entry = deviceChannels.get(target);
  if (!entry) {
    let channel: BroadcastChannel;
    try { channel = new BroadcastChannel(SAVED_PCS_CHANNEL); } catch { return () => {}; }
    channel.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === SAVED_PCS_CHANGED_EVENT) dispatchSavedEvent(target);
    };
    entry = { channel, listeners: 0 };
    deviceChannels.set(target, entry);
  }
  entry.listeners++;
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const current = deviceChannels.get(target);
    if (!current) return;
    if (--current.listeners === 0) {
      current.channel.close();
      deviceChannels.delete(target);
    }
  };
}

/** Notifies this window and other same-origin windows that saved relay pairings changed in IndexedDB. */
export function notifySavedDeviceWrite(target: Window | undefined = typeof window === "undefined" ? undefined : window): void {
  if (target) dispatchSavedEvent(target);
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const existing = target ? deviceChannels.get(target)?.channel : undefined;
    const sender = existing ?? new BroadcastChannel(SAVED_PCS_CHANNEL);
    sender.postMessage(SAVED_PCS_CHANGED_EVENT);
    if (sender !== existing) sender.close();
  } catch { /* Other windows also reread on focus and visibility return. */ }
}

function sameDirectCarriers(a?: readonly string[], b?: readonly string[]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

/** Whether what a saved pairing opens its PC with, or the name it is listed by, is another now. */
export function savedPairingChanged(previous: RelayDevice | undefined, next: RelayDevice): boolean {
  if (previous === undefined) return next.device_id !== null;
  return previous.device_id !== next.device_id
    || previous.public_spki !== next.public_spki
    || previous.relay !== next.relay
    || previous.server_public_key !== next.server_public_key
    || previous.name !== next.name
    || !sameDirectCarriers(previous.direct, next.direct);
}

export const indexedDeviceStore: ShellDeviceStore = {
  async get(serverId) {
    const db = await openDatabase();
    try {
      return await new Promise<SavedDevice | undefined>((resolve, reject) => {
        const tx = db.transaction("devices", "readonly");
        const request: IDBRequest<SavedDevice | undefined> = tx.objectStore("devices").get(serverId);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  },
  async list() {
    const db = await openDatabase();
    try {
      return await new Promise<RelayDevice[]>((resolve, reject) => {
        const tx = db.transaction("devices", "readonly");
        const request: IDBRequest<RelayDevice[]> = tx.objectStore("devices").getAll();
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  },
  async remove(serverId) {
    const db = await openDatabase();
    let removed = false;
    try {
      removed = await new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(["devices", "pending-push"], "readwrite");
        const devices = tx.objectStore("devices");
        let existed = false;
        const request: IDBRequest<RelayDevice | undefined> = devices.get(serverId);
        request.onsuccess = () => {
          existed = request.result !== undefined;
          devices.delete(serverId);
          tx.objectStore("pending-push").delete(serverId);
        };
        tx.oncomplete = () => resolve(existed);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
    if (removed) notifySavedDeviceWrite();
  },
  async removeRow(serverId, deviceId, publicSpki) {
    const db = await openDatabase();
    let removed = false;
    try {
      removed = await new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(["devices", "pending-push"], "readwrite");
        const devices = tx.objectStore("devices");
        let deleted = false;
        const request: IDBRequest<RelayDevice | undefined> = devices.get(serverId);
        request.onsuccess = () => {
          if (request.result?.device_id !== deviceId) return;
          if (publicSpki != null && request.result.public_spki !== publicSpki) return;
          devices.delete(serverId);
          tx.objectStore("pending-push").delete(serverId);
          deleted = true;
        };
        tx.oncomplete = () => resolve(deleted);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
    if (removed) notifySavedDeviceWrite();
    return removed;
  },
  async update(serverId, change, source) {
    const db = await openDatabase();
    let changed = false;
    let updated!: RelayDevice;
    try {
      updated = await new Promise<RelayDevice>((resolve, reject) => {
        const tx = db.transaction("devices", "readwrite");
        const store = tx.objectStore("devices");
        const request: IDBRequest<RelayDevice | undefined> = store.get(serverId);
        const sourceRequest: IDBRequest<RelayDevice | undefined> | undefined = source === undefined ? undefined : store.get(source.serverId);
        let result: RelayDevice;
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(tx.error);
        const apply = (): void => {
          try {
            if (source !== undefined && sourceRequest !== undefined) source.assert(sourceRequest.result);
            const previous = request.result;
            result = change(previous);
            changed = savedPairingChanged(previous, result);
            store.put(result);
          } catch (error) {
            tx.abort();
            reject(error);
          }
        };
        // Requests execute in order; the final read's callback keeps the transaction active.
        if (sourceRequest === undefined) request.onsuccess = apply;
        else sourceRequest.onsuccess = apply;
      });
    } finally { db.close(); }
    if (changed) notifySavedDeviceWrite();
    return updated;
  },
};

export const indexedPendingPush: PendingPushStore = {
  async get(serverId) {
    const db = await openDatabase();
    try {
      return await new Promise<PendingPush | undefined>((resolve, reject) => {
        const tx = db.transaction("pending-push", "readonly");
        const request: IDBRequest<PendingPush | undefined> = tx.objectStore("pending-push").get(serverId);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  },
  async clear(serverId, endpoint) {
    const db = await openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("pending-push", "readwrite");
        const store = tx.objectStore("pending-push");
        const request: IDBRequest<PendingPush | undefined> = store.get(serverId);
        request.onsuccess = () => { if (request.result?.subscription.endpoint === endpoint) store.delete(serverId); };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  },
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("ovis-relay", 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("devices")) db.createObjectStore("devices", { keyPath: "server_id" });
      if (!db.objectStoreNames.contains("pending-push")) db.createObjectStore("pending-push", { keyPath: "server_id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The saved key for the offer's PC in this browser (IndexedDB unless another store is given), or a new unsaved one. */
export function getDevice(offer: RelayOffer, store: RelayDeviceStore = indexedDeviceStore, label?: string): Promise<RelayDevice> {
  return getSharedDevice(offer, store, label);
}
