import { useCallback } from "react";

export const VISIBLE_ANIMATION_VAR = "--visible-animation-state";

type PlayState = "running" | "paused";

interface Entry {
  intersecting: boolean;
  state: PlayState | null;
  count: number;
  onResume?: (element: HTMLElement) => void;
}

const entries = new Map<HTMLElement, Entry>();
let observer: IntersectionObserver | null = null;
let activeDoc: Document | null = null;
let pageVisible = true;

function applyState(element: HTMLElement, entry: Entry): void {
  const next: PlayState = pageVisible && entry.intersecting ? "running" : "paused";
  if (entry.state === next) return;
  const resumed = entry.state === "paused" && next === "running";
  entry.state = next;
  element.style.setProperty(VISIBLE_ANIMATION_VAR, next);
  if (resumed) entry.onResume?.(element);
}

function syncAll(): void {
  for (const [element, entry] of entries) applyState(element, entry);
}

function onVisibilityChange(): void {
  pageVisible = activeDoc === null || activeDoc.visibilityState !== "hidden";
  syncAll();
}

function onIntersect(ioEntries: IntersectionObserverEntry[]): void {
  for (const ioEntry of ioEntries) {
    const target = ioEntry.target as HTMLElement;
    const entry = entries.get(target);
    if (!entry) continue;
    entry.intersecting = ioEntry.isIntersecting;
    applyState(target, entry);
  }
}

function attachGlobals(doc: Document | null): void {
  activeDoc = doc;
  pageVisible = doc === null || doc.visibilityState !== "hidden";
  doc?.addEventListener("visibilitychange", onVisibilityChange);

  const win = typeof window !== "undefined" ? window : doc?.defaultView ?? null;
  const IO = typeof IntersectionObserver === "function"
    ? IntersectionObserver
    : (win as (Window & { IntersectionObserver?: typeof IntersectionObserver }) | null)?.IntersectionObserver;
  if (typeof IO === "function") {
    observer = new IO(onIntersect);
  } else {
    observer = null;
  }
}

function detachGlobals(): void {
  observer?.disconnect();
  observer = null;
  activeDoc?.removeEventListener("visibilitychange", onVisibilityChange);
  activeDoc = null;
  pageVisible = true;
}

/**
 * Registers an element on a shared IntersectionObserver and visibilitychange
 * tracker that sets `--visible-animation-state` to `running` or `paused`, so off-viewport and
 * background-tab CSS animations draw zero compositor frames.
 */
export function observeVisibleAnimation(element: HTMLElement, onResume?: (element: HTMLElement) => void): () => void {
  const existing = entries.get(element);
  if (existing) {
    existing.count += 1;
  } else {
    const doc = typeof document !== "undefined" ? document : element.ownerDocument;
    if (entries.size === 0) {
      attachGlobals(doc);
    }
    const entry: Entry = { intersecting: true, state: null, count: 1, onResume };
    entries.set(element, entry);
    applyState(element, entry);
    observer?.observe(element);
  }

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = entries.get(element);
    if (!current) return;
    current.count -= 1;
    if (current.count > 0) return;
    entries.delete(element);
    observer?.unobserve(element);
    element.style.removeProperty(VISIBLE_ANIMATION_VAR);
    if (entries.size === 0) detachGlobals();
  };
}

/** React ref callback that tracks an element while `active` is true and cleans up when false or unmounted. */
export function useVisibleAnimation(active = true, onResume?: (element: HTMLElement) => void): (node: HTMLElement | null) => (() => void) | void {
  return useCallback((node: HTMLElement | null) => {
    if (!active || node === null) return;
    return observeVisibleAnimation(node, onResume);
  }, [active, onResume]);
}
