import { soon } from "./soon.ts";

/**
 * What this device keeps of the new Ovis: what each PC showed last, chats, drafts and what is not handed over yet. One
 * IndexedDB store, told to the other tabs. Where a browser gives none, nothing outlives the page and all else works.
 */
const tabs = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ovis-next");

/** Nobody waits for this without a limit: Safari has left such a request without any answer. But a store that opens late is used from then on. */
const opened = (): Promise<IDBDatabase | null> => new Promise((resolve) => {
  try {
    const asked = indexedDB.open("ovis-next", 1);
    asked.onupgradeneeded = () => { asked.result.createObjectStore("kept"); };
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => resolve(null);
  } catch { resolve(null); }
});
let store = opened();

/**
 * Safari freezes a page that is left as it stands, with what it has open in the store, and no page after it could read or
 * write. So what waits for an answer then is given up and asked again once somebody comes back, and none of it is begun.
 * Nor is anything begun behind a thing that is not over: Safari has the page hear first that its turn has come, and a frozen
 * one never does, though it had ended it. The store would not have done it any sooner.
 */
const going = new Set<IDBTransaction>();
/** `nr`: which one it was to begin with. What was given up is asked again in its old place, or it would go over what was written after it. */
interface Turn { nr: number; mode: IDBTransactionMode; isWhole: boolean; begins: () => void }
const waits: Turn[] = [], begun = new Set<Turn>();
/**
 * `hurries`: the page may end without another word, so what somebody wrote waits for nothing: it is worth more than that another page need not wait.
 * `closes`: it does end, and stands in nobody's way: the store does by itself what was begun.
 */
let isLeft = false, hurries = false, closes = false, turns = 0;
/** How often the page was left to be come back to: another one may have written since. */
let leavings = 0;
function next(): void {
  const ahead = [...begun];
  for (const turn of [...waits]) {
    if (isLeft && !turn.isWhole) continue;
    const isFree = closes || (hurries && turn.isWhole) || !ahead.some(({ mode }) => mode === "readwrite" || turn.mode === "readwrite");
    ahead.push(turn);
    if (!isFree) continue;
    waits.splice(waits.indexOf(turn), 1);
    begun.add(turn);
    turn.begins();
  }
}
/** Once those before it are done. What it gives says that this one is. One that the store never answers holds up nobody for longer than that. */
const inTurn = (nr: number, mode: IDBTransactionMode, isWhole: boolean): Promise<() => void> => new Promise((resolve) => {
  const turn: Turn = { nr, mode, isWhole, begins: () => {
    const over = (): void => { clearTimeout(late); if (begun.delete(turn)) next(); }, late = setTimeout(over, STORE_MS);
    resolve(over);
  } };
  const after = waits.findIndex((other) => other.nr > nr);
  waits.splice(after < 0 ? waits.length : after, 0, turn);
  next();
});
globalThis.addEventListener?.("pagehide", (event) => {
  hurries = true;
  closes = !(event as PageTransitionEvent).persisted;
  next();
  if (closes) return;
  isLeft = true;
  leavings += 1;
  for (const all of going) try { all.abort(); going.delete(all); } catch { /* it has its commit, and is done without the page */ }
});
globalThis.addEventListener?.("pageshow", () => { isLeft = hurries = closes = false; next(); });
globalThis.document?.addEventListener("visibilitychange", () => { hurries = isLeft || closes || document.hidden; next(); });

/** One thing after the other, also where several windows ask. undefined where the browser keeps nothing. `isWhole`: it asks for nothing and commits, so a page that is left can still do it, and it is never given up: done later, it would go over what another tab wrote since. */
export async function run<T>(mode: IDBTransactionMode, ask: (kept: IDBObjectStore) => Pick<IDBRequest<T>, "result">, isWhole = false, nr = ++turns): Promise<T | undefined> {
  const over = await inTurn(nr, mode, isWhole), had = store, open = await had;
  // it was left while the store opened
  if (isLeft && !isWhole) { const again = run(mode, ask, isWhole, nr); over(); return again; }
  let all: IDBTransaction | undefined;
  try { all = open?.transaction("kept", mode); } catch {
    // Safari closes a database under a page that slept, and then refuses at once
    if (store === had) store = opened();
    try { all = (await store)?.transaction("kept", mode); } catch (error) { over(); throw error; }
  }
  if (!all) { over(); return undefined; }
  if (!isWhole) going.add(all);
  return new Promise((resolve) => {
    const asked = ask(all.objectStore("kept"));
    all.oncomplete = () => { going.delete(all); over(); resolve(asked.result); };
    // it stands in its place again before the next one may begin
    all.onabort = () => { if (isWhole || going.delete(all)) { console.warn(all.error); resolve(undefined); } else resolve(run(mode, ask, isWhole, nr)); over(); };
  });
}

/** Ends a write without waiting for the page (Safari 14 has no commit). */
export const commit = (all: IDBObjectStore): void => (all.transaction as Partial<IDBTransaction>).commit?.();

/** So long somebody waits for the store who can go on without it. What it says later still counts. */
export const STORE_MS = 3_000;
export const kept = <T>(key: string): Promise<T | undefined> => run("readonly", (all) => all.get(key));

/** Asks for everything whose key begins with `prefix`: in one transaction, or another tab could write between the keys and their values. */
const under = (all: IDBObjectStore, prefix: string): { keys: IDBRequest<IDBValidKey[]>; values: IDBRequest<unknown[]> } => {
  const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
  return { keys: all.getAllKeys(range), values: all.getAll(range) };
};
/** Everything whose key begins with `prefix`, by the rest of its key. */
export async function keptUnder<T>(prefix: string): Promise<Map<string, T>> {
  const found = await run("readonly", (all) => {
    const { keys, values } = under(all, prefix);
    return { get result() { return keys.result.map((key, i) => [(key as string).slice(prefix.length), values.result[i] as T] as const); } };
  });
  return new Map(found);
}

/** How many writes took longer: the store does one after the other, so until they are done nobody waits for another. */
let late = 0, slow: Promise<unknown> = Promise.resolve();
export const isLate = (): boolean => late > 0;
/** Once those are done. */
export const caughtUp = (): Promise<unknown> => slow;

/** What `writes` gives, undefined where that takes long: the store has it later, in its turn. */
export async function inTime(writes: Promise<boolean>): Promise<boolean | undefined> {
  if (late > 0) return undefined;
  const done = await soon(writes, STORE_MS, "store");
  if (done === undefined) { late++; slow = Promise.all([slow, writes.then(() => { late--; })]); }
  return done;
}
/** `write` for who does not wait longer than that. */
export const keep = (key: string, value: unknown, over?: (now: unknown) => boolean): Promise<boolean | undefined> => inTime(write(key, value, over));
/** Keeps `value`, or forgets the key where there is none, and tells the other tabs. What cannot be kept gives false. `over`: only where it holds for what is there now. */
export async function write(key: string, value: unknown, over?: (now: unknown) => boolean): Promise<boolean> {
  if (!await store) return false;
  let stands = true;
  const put = (all: IDBObjectStore): void => {
    // a private window of Safari takes no file, and calls that done after a commit
    if (value === undefined) all.delete(key); else all.put(value, key).onerror = () => { stands = false; };
    commit(all);
  };
  try {
    const done = await run<true>("readwrite", (all) => {
      stands = true;
      if (over) { const now: IDBRequest<unknown> = all.get(key); now.onsuccess = () => { if (over(now.result)) put(all); }; } else put(all);
      return { result: true };
    }, !over);
    if (!done || !stands) return false;
  } catch (error) { console.warn(error); return false; }
  tabs?.postMessage(key);
  return true;
}

/**
 * Keeps all of `now`, or forgets those without a value, in one go. A page that is left does it once somebody is back, or it would hold up the next one;
 * and then only where `over` holds for what is there, as another page may have written since. Where that fails, as for want of room, each is tried by itself.
 */
export async function writeAll(now: ReadonlyMap<string, unknown>, over: (key: string, kept: unknown) => boolean): Promise<boolean> {
  if (now.size === 0) return true;
  if (!await store) return false;
  const stood = isLeft ? undefined : leavings;
  const done = await run<true>("readwrite", (all) => {
    const put = (key: string): void => { const value = now.get(key); if (value === undefined) all.delete(key); else all.put(value, key); }, keys = [...now.keys()];
    // a page that is hidden or closed may not live to hear an answer
    if (stood === leavings) { keys.forEach(put); commit(all); }
    else keys.forEach((key, i) => { const asked: IDBRequest<unknown> = all.get(key); asked.onsuccess = () => { if (over(key, asked.result)) put(key); if (i === keys.length - 1) commit(all); }; });
    return { result: true };
  }).catch((error: unknown) => { console.warn(error); });
  if (!done) return (await Promise.all([...now].map(([key, value]) => write(key, value, (kept) => over(key, kept))))).every(Boolean);
  for (const key of now.keys()) tabs?.postMessage(key);
  return true;
}

/** Writes what `act` makes of all whose keys begin with `prefixes`, by their keys, and forgets what it gives nothing for. No other tab reads or writes between the two, nor sees a part of it. */
export async function atOnce(prefixes: readonly string[], act: (now: ReadonlyMap<string, unknown>) => ReadonlyMap<string, unknown>): Promise<boolean> {
  if (!await store) return false;
  let changes: ReadonlyMap<string, unknown> = new Map(), stands = true;
  try {
    const done = await run<true>("readwrite", (all) => {
      stands = true;
      const parts = prefixes.map((prefix) => under(all, prefix));
      // the last one is answered last
      parts.at(-1)!.values.onsuccess = () => {
        changes = act(new Map(parts.flatMap(({ keys, values }) => keys.result.map((key, i) => [key as string, values.result[i]] as const))));
        for (const [key, value] of changes) if (value === undefined) all.delete(key); else all.put(value, key).onerror = () => { stands = false; };
        commit(all);
      };
      return { result: true };
    });
    if (!done || !stands) return false;
  } catch (error) { console.warn(error); return false; }
  for (const key of changes.keys()) tabs?.postMessage(key);
  return true;
}

/** Calls `changed` with the key when another tab kept something, where this one can read it, until what it gives back is called. */
export function onKept(changed: (key: string) => void): () => void {
  const told = ({ data }: MessageEvent): void => void store.then((open) => { if (open) changed(String(data)); });
  tabs?.addEventListener("message", told);
  return () => tabs?.removeEventListener("message", told);
}
