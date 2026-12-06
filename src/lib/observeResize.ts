import { flushSync } from "react-dom";

export type ResizeCallback = (entry: ResizeObserverEntry) => void;

interface Listener {
  readonly callback: ResizeCallback;
}

const listenersByTarget = new Map<Element, Set<Listener>>();
let sharedObserver: ResizeObserver | null = null;

function handleEntries(entries: ResizeObserverEntry[]): void {
  const latestByTarget = new Map<Element, ResizeObserverEntry>();
  for (const entry of entries) latestByTarget.set(entry.target, entry);

  const batch: Array<{ entry: ResizeObserverEntry; listener: Listener; target: Element }> = [];

  for (const [target, entry] of latestByTarget) {
    const set = listenersByTarget.get(target);
    if (!set) continue;
    for (const listener of set) batch.push({ entry, listener, target });
  }

  if (batch.length > 0) {
    flushSync(() => {
      for (const { entry, listener, target } of batch) {
        if (listenersByTarget.get(target)?.has(listener)) listener.callback(entry);
      }
    });
  }
}

function ensureObserver(): ResizeObserver | null {
  if (typeof ResizeObserver !== "function") return null;
  return sharedObserver ??= new ResizeObserver(handleEntries);
}

/**
 * Observes `element` via a single shared `ResizeObserver`.
 * All callbacks in a notification run inside one `flushSync` pass.
 */
export function observeResize(
  element: Element,
  callback: ResizeCallback,
): () => void {
  const observer = ensureObserver();
  if (observer === null) return () => {};

  const listener: Listener = { callback };
  let set = listenersByTarget.get(element);
  if (!set) {
    set = new Set();
    listenersByTarget.set(element, set);
    observer.observe(element);
  }
  set.add(listener);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = listenersByTarget.get(element);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByTarget.delete(element);
      sharedObserver?.unobserve(element);
      if (listenersByTarget.size === 0) {
        sharedObserver?.disconnect();
        sharedObserver = null;
      }
    }
  };
}
