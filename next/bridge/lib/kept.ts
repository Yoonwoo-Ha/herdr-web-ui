import { useSyncExternalStore } from "react";

type Key = string | (() => string);

export interface Kept<T> {
  read(): T;
  set(value: T): void;
  subscribe(listener: () => void): () => void;
  use(): T;
}

/** A small local-storage-backed value with one cache, fallback and subscription rule. */
export function createKept<T>(key: Key, parse: (raw: string | null) => T): Kept<T> {
  const keyOf = typeof key === "function" ? key : () => key;
  const listeners = new Set<() => void>();
  let cache: { key: string; raw: string | null; value: T } = { key: "", raw: null, value: parse(null) };
  let unsaved: T | null = null;

  const read = (): T => {
    if (unsaved !== null) return unsaved;
    const currentKey = keyOf();
    let raw: string | null = null;
    try { raw = window.localStorage.getItem(currentKey); } catch {}
    if (currentKey !== cache.key || raw !== cache.raw) cache = { key: currentKey, raw, value: parse(raw) };
    return cache.value;
  };

  const set = (value: T): void => {
    const currentKey = keyOf();
    try {
      window.localStorage.setItem(currentKey, JSON.stringify(value));
      unsaved = null;
    } catch {
      unsaved = value;
    }
    for (const listener of listeners) listener();
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== keyOf() && event.key !== null) return;
      unsaved = null;
      listener();
    };
    window.addEventListener("storage", onStorage);
    return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
  };

  const use = (): T => useSyncExternalStore(subscribe, read, () => cache.value);

  return { read, set, subscribe, use };
}
