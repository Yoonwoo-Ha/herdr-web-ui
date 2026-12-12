import type { SessionSnapshot } from "../protocol/protocol.ts";
import type { ClientRole, ServerFeature, ServerMessage } from "../protocol/socket-frames.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import {
  type OvisTransport,
  type OvisWebSocketLike,
  readSnapshot,
  wsEventsPath,
} from "./transport.ts";

export type OvisEvent =
  | {
      readonly kind: "snapshot";
      readonly snapshot: SessionSnapshot;
      readonly features?: readonly ServerFeature[];
      readonly connection?: string;
    }
  | { readonly kind: "frame"; readonly frame: ServerMessage }
  | { readonly kind: "missed"; readonly dropped: number };

export interface OvisEventsOptions {
  /** Maximum buffered events before collapsing backlog to `{ kind: "missed" }` and resyncing (default: 256). */
  readonly maxQueue?: number | undefined;
  /** Role requested on connect (default: `"observe"` so reading events never resizes terminals). */
  readonly role?: ClientRole | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface OvisEventStream extends AsyncIterable<OvisEvent>, AsyncDisposable {
  close(): Promise<void>;
}

const EVENTS_OPTION_KEYS = ["maxQueue", "role", "signal"] as const;
const DEFAULT_MAX_QUEUE = 256;

/**
 * Opens a snapshot-first Ovis event stream over `/ws` (or `/ws?machine_id=<id>`).
 * Guarantees the initial yielded event is `{ kind: "snapshot" }`, bounds queued events by
 * collapsing overflows into `{ kind: "missed", dropped }` followed by a resync snapshot,
 * and tears down cleanly on `AbortSignal`, `close()`, or `await using`.
 */
export function openOvisEvents(
  transport: OvisTransport,
  machineId?: string,
  options?: OvisEventsOptions,
): OvisEventStream {
  if (options !== undefined) {
    assertKnownKeys(options as unknown as Record<string, unknown>, EVENTS_OPTION_KEYS, "openOvisEvents");
  }
  const maxQueue = options?.maxQueue ?? DEFAULT_MAX_QUEUE;
  if (!Number.isInteger(maxQueue) || maxQueue < 2) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_max_queue",
      message: `maxQueue must be an integer >= 2 (got ${String(maxQueue)}).`,
    });
  }
  const role: ClientRole = options?.role ?? "observe";
  const signal = options?.signal;

  const queue: OvisEvent[] = [];
  const waiters: { resolve: (result: IteratorResult<OvisEvent>) => void; reject: (error: OvisError) => void }[] = [];
  /** Why the stream ended, given once to the next read after the queued events. */
  let failure: OvisError | undefined;
  let ws: OvisWebSocketLike | undefined;
  let closed = false;
  let started = false;
  let initialSnapshotSeen = false;
  let pendingFeatures: readonly ServerFeature[] | undefined;
  let pendingConnection: string | undefined;
  let preSnapshotFrames: ServerMessage[] = [];
  let resyncing = false;
  let resyncController: AbortController | undefined;

  const flush = (): void => {
    while (waiters.length > 0 && queue.length > 0) {
      const next = queue.shift()!;
      waiters.shift()!.resolve({ done: false, value: next });
    }
    if (closed && queue.length === 0) {
      for (const waiter of waiters.splice(0)) {
        const ended = failure;
        failure = undefined;
        if (ended !== undefined) waiter.reject(ended);
        else waiter.resolve({ done: true, value: undefined });
      }
    }
  };

  const triggerResync = (): void => {
    if (resyncing || closed) return;
    resyncing = true;
    resyncController = new AbortController();
    const resyncSignal = resyncController.signal;
    void readSnapshot(transport, machineId, { passive: role === "observe", signal: resyncSignal })
      .then((snapshot) => {
        resyncing = false;
        if (closed) return;
        const snapshotEvent: OvisEvent = { kind: "snapshot", snapshot };
        if (queue.length >= maxQueue) {
          // Keep any trailing missed marker and replace stale backlog with the fresh snapshot.
          const last = queue[queue.length - 1];
          queue.length = 0;
          if (last?.kind === "missed") queue.push(last);
        }
        queue.push(snapshotEvent);
        flush();
      })
      .catch((error: unknown) => {
        resyncing = false;
        if (closed) return;
        // The reader was told events were missed and promised a snapshot: without one the stream cannot continue
        // consistently (an older host has no passive roster route), so it ends with the reason, fetching nothing more.
        failure = new OvisError({
          kind: error instanceof OvisError ? error.kind : "unreachable",
          code: "resync_failed",
          message: "Events were missed and the session snapshot could not be read again; reopen the stream.",
          cause: error,
        });
        closeSync();
      });
  };

  const enqueue = (event: OvisEvent): void => {
    if (closed) return;
    if (waiters.length > 0 && queue.length === 0) {
      waiters.shift()!.resolve({ done: false, value: event });
      return;
    }
    if (queue.length >= maxQueue) {
      let dropped = 1;
      for (const item of queue) {
        if (item.kind === "missed") dropped += item.dropped;
        else dropped += 1;
      }
      queue.length = 0;
      queue.push({ kind: "missed", dropped });
      triggerResync();
      flush();
      return;
    }
    queue.push(event);
    flush();
  };

  const handleMessage = (raw: unknown): void => {
    if (closed) return;
    let frame: ServerMessage;
    try {
      frame = JSON.parse(String(raw)) as ServerMessage;
    } catch {
      return;
    }
    if (typeof frame !== "object" || frame === null || typeof frame.type !== "string") return;

    if (!initialSnapshotSeen) {
      if (frame.type === "features") {
        pendingFeatures = frame.features;
        pendingConnection = frame.connection;
        return;
      }
      if (frame.type === "snapshot") {
        initialSnapshotSeen = true;
        const features = frame.features ?? pendingFeatures;
        const connection = frame.connection ?? pendingConnection;
        enqueue({
          kind: "snapshot",
          snapshot: frame.snapshot,
          ...(features !== undefined ? { features } : {}),
          ...(connection !== undefined ? { connection } : {}),
        });
        const deferred = preSnapshotFrames;
        preSnapshotFrames = [];
        for (const buffered of deferred) enqueue({ kind: "frame", frame: buffered });
        return;
      }
      if (preSnapshotFrames.length < maxQueue) {
        preSnapshotFrames.push(frame);
      }
      return;
    }

    if (frame.type === "snapshot") {
      enqueue({
        kind: "snapshot",
        snapshot: frame.snapshot,
        ...(frame.features !== undefined ? { features: frame.features } : {}),
        ...(frame.connection !== undefined ? { connection: frame.connection } : {}),
      });
      return;
    }
    enqueue({ kind: "frame", frame });
  };

  const closeSync = (): void => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", onAbort);
    resyncController?.abort();
    resyncController = undefined;
    preSnapshotFrames.length = 0;
    const active = ws;
    ws = undefined;
    if (active !== undefined) {
      active.onopen = null;
      active.onmessage = null;
      active.onclose = null;
      active.onerror = null;
      if (active.readyState === active.CONNECTING || active.readyState === active.OPEN) {
        try {
          active.close(1000, "Closed");
        } catch {
          // Ignore close errors during teardown.
        }
      }
    }
    flush();
  };

  const onAbort = (): void => {
    closeSync();
  };

  const start = (): void => {
    if (started || closed) return;
    started = true;
    if (signal?.aborted) {
      closeSync();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    let socket: OvisWebSocketLike;
    try {
      socket = transport.openSocket(wsEventsPath(machineId));
    } catch {
      closeSync();
      return;
    }
    ws = socket;
    const sendRole = () => {
      if (closed || socket.readyState !== socket.OPEN) return;
      if (role === "observe") {
        socket.send(JSON.stringify({ type: "role", mode: "observe" }));
      }
    };
    socket.onopen = sendRole;
    socket.onmessage = (event) => handleMessage(event.data);
    socket.onclose = () => closeSync();
    socket.onerror = () => undefined;
    if (socket.readyState === socket.OPEN) sendRole();
  };

  const close = async (): Promise<void> => {
    closeSync();
  };

  return {
    close,
    [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator](): AsyncIterator<OvisEvent> {
      start();
      return {
        next(): Promise<IteratorResult<OvisEvent>> {
          if (queue.length > 0) {
            return Promise.resolve({ done: false, value: queue.shift()! });
          }
          if (closed) {
            const ended = failure;
            failure = undefined;
            return ended !== undefined ? Promise.reject(ended) : Promise.resolve({ done: true, value: undefined });
          }
          return new Promise<IteratorResult<OvisEvent>>((resolve, reject) => {
            waiters.push({ resolve, reject });
          });
        },
        return(): Promise<IteratorResult<OvisEvent>> {
          closeSync();
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
}
