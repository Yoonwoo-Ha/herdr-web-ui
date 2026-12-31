import type { Cdp } from "./chrome-cdp.ts";

/** A page whose address somebody gave has so long to load. */
export const LOAD_WAIT_MS = 30_000;

/** The page's own events for one load: resolves at its `load`, rejects when it did not load. */
export function loaded(cdp: Cdp, sessionId: string, signal?: AbortSignal): { promise: Promise<void>; stop(): void } {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => reject(new Error("the page did not finish loading")), LOAD_WAIT_MS);
  const off = cdp.on("Page.loadEventFired", () => resolve(), sessionId);
  const abort = (): void => reject(new Error("the wait for the page was stopped"));
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const stop = (): void => { clearTimeout(timer); off(); signal?.removeEventListener("abort", abort); };
  void promise.then(stop, stop);
  return { promise, stop };
}
