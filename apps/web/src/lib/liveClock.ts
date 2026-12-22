import { useCallback, useLayoutEffect, useState } from "react";
import { usePageVisible } from "./visibility.ts";

type ClockListener = (now: number) => void;

const listeners = new Set<ClockListener>();
let timer: ReturnType<typeof setInterval> | null = null;
let activeDoc: Document | null = null;

function notify(): void {
  const now = Date.now();
  for (const listener of [...listeners]) {
    if (listeners.has(listener)) listener(now);
  }
}

function stopTimer(): void {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}

function syncTimer(): void {
  if (activeDoc?.visibilityState === "hidden") {
    stopTimer();
  } else if (timer === null) {
    timer = setInterval(notify, 1000);
  }
}

function onVisibilityChange(): void {
  syncTimer();
  if (timer !== null) notify();
}

/** One timer for all mounted elapsed labels; hidden documents stop ticking and catch up on return. */
export function subscribeLiveClock(doc: Document, listener: ClockListener): () => void {
  listeners.add(listener);
  if (activeDoc === null) {
    activeDoc = doc;
    activeDoc.addEventListener("visibilitychange", onVisibilityChange);
    syncTimer();
  }
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    stopTimer();
    activeDoc?.removeEventListener("visibilitychange", onVisibilityChange);
    activeDoc = null;
  };
}

/** Updates this label without rerendering its work row or transcript on each tick. */
export function useLiveElapsedRef(startMs: number, format: (ms: number) => string): (node: HTMLSpanElement | null) => (() => void) | void {
  return useCallback((node: HTMLSpanElement | null) => {
    if (node === null) return;
    const write = (now: number) => {
      const next = format(Math.max(0, now - startMs));
      if (node.textContent !== next) node.textContent = next;
    };
    write(Date.now());
    return subscribeLiveClock(node.ownerDocument, write);
  }, [startMs, format]);
}

/**
 * The time, for a component that draws from it: right as it mounts, then every `everyMs` while `ticking` and the page
 * shows. It is read again before the next paint when the page shows again and when `again` changes.
 */
export function useNow(everyMs: number, ticking = true, again?: unknown): number {
  const [now, setNow] = useState(() => Date.now());
  const running = usePageVisible() && ticking;
  useLayoutEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(tick);
  }, [running, everyMs, again]);
  return now;
}
