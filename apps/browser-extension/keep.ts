/**
 * What this extension keeps. The Ovises that this Chrome is connected to stand on the disk, and so does its key for each: of that one
 * nobody can read the secret half, not even this extension. That an agent may work here is kept nowhere: the person says it in Ovis.
 */
import * as z from "zod/mini";
import { toBase64Url } from "../../packages/crypto/base64url.ts";
import type { Known } from "./ovis.ts";
import type { Standing } from "./tabs.ts";

const Kept = z.array(z.object({ at: z.string(), key: z.string(), name: z.string(), as: z.string(), relay: z.exactOptional(z.object({ at: z.string(), id: z.string() })) }));
const Tabs = z.array(z.object({ id: z.number(), group: z.optional(z.number()), keeps: z.optional(z.literal(true)) }));
const OVISES = "ovises", TABS = "tabs", KEYS = "keys";

export async function ovises(): Promise<Known[]> { return Kept.safeParse((await chrome.storage.local.get(OVISES))[OVISES]).data ?? []; }
export const keeps = (all: readonly Known[]): Promise<void> => chrome.storage.local.set({ [OVISES]: all });

/** The tabs of Ovis's that are open by now, and those that an earlier worker has left. */
export const has = (tabs: readonly Standing[]): Promise<void> => chrome.storage.session.set({ [TABS]: tabs });
export async function left(): Promise<Standing[]> { return Tabs.safeParse((await chrome.storage.session.get(TABS))[TABS]).data ?? []; }

const over = <T>(asks: IDBRequest<T>): Promise<T> => new Promise((is, fails) => {
  asks.onsuccess = () => { is(asks.result); };
  asks.onerror = () => { fails(asks.error ?? new Error("Chrome keeps no keys")); };
});
async function stored<T>(mode: IDBTransactionMode, does: (keys: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const opens = indexedDB.open("ovis", 1);
  opens.onupgradeneeded = () => { opens.result.createObjectStore(KEYS); };
  const all = await over(opens), one = all.transaction(KEYS, mode);
  // it is there once all of it is over: what was asked may have been done, and still not be kept
  const kept = new Promise<void>((is, fails) => {
    one.oncomplete = () => { is(); };
    one.onabort = () => { fails(one.error ?? new Error("Chrome keeps no keys")); };
  });
  try { return (await Promise.all([over(does(one.objectStore(KEYS))), kept]))[0]; } finally { all.close(); }
}
export interface Key { readonly own: CryptoKey; /** the half that the other side knows */ readonly key: string }
const last = new Map<string, Promise<unknown>>();
/**
 * What is asked of the key for one Ovis goes one after the other: two that asked together would have two of them, and one that is
 * forgotten while it is still being made would come back.
 */
function inTurn<T>(ovis: string, does: () => Promise<T>): Promise<T> {
  const its = (last.get(ovis) ?? Promise.resolve()).then(does, does);
  last.set(ovis, its);
  return its;
}
/** The key by which the Ovis of that key knows this Chrome. */
export const keyFor = (ovis: string): Promise<Key> => inTurn(ovis, async () => {
  const before = await stored<Key | undefined>("readonly", (keys) => keys.get(ovis) as IDBRequest<Key | undefined>);
  if (before) return before;
  const { privateKey: own, publicKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]), key = { own, key: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", publicKey))) };
  await stored("readwrite", (keys) => keys.put(key, ovis));
  return key;
});
export const forgetsKey = (ovis: string): Promise<void> => inTurn(ovis, () => stored("readwrite", (keys) => keys.delete(ovis)));
