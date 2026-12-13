import type { OvisEventSourceLike, OvisSocketMessageEvent } from "./transport.ts";

export const STREAM_REOPEN_MS = 2_000;
export const STREAM_REOPEN_MAX_MS = 60_000;
const CLOSED = 2;

export interface OvisEventSourceHandlers<E extends OvisSocketMessageEvent = OvisSocketMessageEvent> {
  opened(): void;
  /** The source lost its connection and is reconnecting by itself. */
  lost(): void;
  /** The source gave up. A replacement will open after a wait. */
  closed(): void;
  message(event: E): void;
}

type Source<E> = Omit<OvisEventSourceLike, "onmessage"> & {
  onmessage: ((event: E) => void) | null;
};

/**
 * Keep a single SSE subscription alive. A proxy can refuse a reconnect, leaving
 * the source permanently closed. Only then reopen it, backing off until it opens.
 */
export function keepEventSource<E extends OvisSocketMessageEvent>(
  path: string,
  handlers: OvisEventSourceHandlers<E>,
  open: (path: string) => Source<E>,
): () => void {
  let current: Source<E> | undefined;
  let reopen: ReturnType<typeof setTimeout> | undefined;
  let wait = STREAM_REOPEN_MS;
  const detach = () => {
    if (!current) return;
    current.onopen = current.onerror = current.onmessage = null;
    current = undefined;
  };
  const subscribe = () => {
    detach();
    const source = open(path);
    current = source;
    source.onopen = () => {
      if (source !== current) return;
      clearTimeout(reopen);
      wait = STREAM_REOPEN_MS;
      handlers.opened();
    };
    source.onerror = () => {
      if (source !== current) return;
      if (source.readyState !== CLOSED) { handlers.lost(); return; }
      clearTimeout(reopen);
      reopen = setTimeout(subscribe, wait);
      wait = Math.min(wait * 2, STREAM_REOPEN_MAX_MS);
      handlers.closed();
    };
    source.onmessage = event => { if (source === current) handlers.message(event); };
  };
  subscribe();
  return () => {
    clearTimeout(reopen);
    const source = current;
    detach();
    source?.close();
  };
}
