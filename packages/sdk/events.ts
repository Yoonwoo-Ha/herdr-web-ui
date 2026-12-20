import { paneSessionKey } from "../protocol/live-session.ts";
import { isPaneStatusMessage, PaneFinishCounters, predatesFinish } from "../protocol/pane-status.ts";
import type { HerdrPane, SessionSnapshot } from "../protocol/protocol.ts";
import type { ClientRole, ServerFeature, ServerMessage } from "../protocol/socket-frames.ts";
import { OvisChannel } from "./channel.ts";
import { OvisError, assertKnownKeys, toOvisError } from "./errors.ts";
import {
  type OvisTransport,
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
  readonly ended?: Promise<void>;
  close(): Promise<void>;
}

export type TrackEventStream = (stream: OvisEventStream) => OvisEventStream;

export function eventScope(parent?: TrackEventStream) {
  const active = new Set<OvisEventStream>();
  let closed = false;
  const track: TrackEventStream = (stream) => {
    if (closed) {
      void stream.close();
      return stream;
    }
    const owned = parent ? parent(stream) : stream;
    active.add(owned);
    void stream.ended?.then(() => active.delete(owned));
    return owned;
  };
  return {
    track,
    async close() {
      closed = true;
      await Promise.allSettled(Array.from(active, stream => stream.close()));
      active.clear();
    },
  };
}

const SESSION_FRAMES = [
  "pane-status", "pane-exited", "conversation-changed", "conversation-delta", "prompt-changed", "pending-messages", "task-receipt", "error",
] as const satisfies readonly ServerMessage["type"][];
type SessionFrame = Extract<ServerMessage, { type: (typeof SESSION_FRAMES)[number] }> & { pane_id: string };
const sessionFrames: ReadonlySet<string> = new Set(SESSION_FRAMES);

export type SessionEvent =
  | { readonly kind: "snapshot"; readonly pane: HerdrPane | null; readonly features?: readonly ServerFeature[]; readonly connection?: string }
  | { readonly kind: "frame"; readonly frame: SessionFrame }
  | { readonly kind: "missed"; readonly dropped: number };

export interface SessionEventStream extends AsyncIterable<SessionEvent>, AsyncDisposable {
  close(): Promise<void>;
}

function isSessionFrame(frame: ServerMessage, paneId: string): frame is SessionFrame {
  return sessionFrames.has(frame.type) && "pane_id" in frame && frame.pane_id === paneId;
}

export function openSessionEvents(
  transport: OvisTransport,
  machineId: string | undefined,
  paneId: string,
  options?: OvisEventsOptions,
  track?: TrackEventStream,
): SessionEventStream {
  const events = openEvents(transport, machineId, options, paneId);
  const stream = track ? track(events) : events;
  const close = () => stream.close();
  return {
    close,
    [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator]() {
      const inner = stream[Symbol.asyncIterator]();
      return {
        async next(): Promise<IteratorResult<SessionEvent>> {
          const step = await inner.next();
          if (step.done) return { done: true, value: undefined };
          const event = step.value;
          if (event.kind === "snapshot") {
            const { snapshot, ...metadata } = event;
            const pane = snapshot.panes.find(row => row.pane_id === paneId) ?? null;
            return { done: false, value: { ...metadata, pane } };
          }
          if (event.kind === "missed") return { done: false, value: event };
          return { done: false, value: { kind: "frame", frame: event.frame as SessionFrame } };
        },
        async return(): Promise<IteratorResult<SessionEvent>> {
          await close();
          return { done: true, value: undefined };
        },
      };
    },
  };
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
  return openEvents(transport, machineId, options);
}

function openEvents(
  transport: OvisTransport,
  machineId: string | undefined,
  options: OvisEventsOptions | undefined,
  paneId?: string,
): OvisEventStream {
  const path = wsEventsPath(machineId);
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
  let finish!: () => void;
  const ended = new Promise<void>((resolve) => { finish = resolve; });
  const waiters: { resolve: (result: IteratorResult<OvisEvent>) => void; reject: (error: OvisError) => void }[] = [];
  /** Why the stream ended, given once to the next read after the queued events. */
  let failure: OvisError | undefined;
  let channel: OvisChannel | undefined;
  let closed = false;
  let started = false;
  let initialSnapshotSeen = false;
  let finishes: PaneFinishCounters | undefined;
  let paneSelection: string | undefined;
  let pendingFeatures: readonly ServerFeature[] | undefined;
  let pendingConnection: string | undefined;
  let openingSnapshot: Extract<OvisEvent, { kind: "snapshot" }> | undefined;
  const deferred: ServerMessage[] = [];
  let lost = 0;
  let resyncController: AbortController | undefined;
  let refreshAgain = false;

  const flush = (): void => {
    while (waiters.length > 0 && (openingSnapshot || queue.length > 0)) {
      const next = openingSnapshot ?? queue.shift()!;
      openingSnapshot = undefined;
      waiters.shift()!.resolve({ done: false, value: next });
    }
    if (closed && !openingSnapshot && queue.length === 0) {
      for (const waiter of waiters.splice(0)) {
        const ended = failure;
        failure = undefined;
        if (ended !== undefined) waiter.reject(ended);
        else waiter.resolve({ done: true, value: undefined });
      }
    }
  };

  const refresh = (): void => {
    if (resyncController || !initialSnapshotSeen) {
      refreshAgain = true;
      return;
    }
    refreshAgain = false;
    resyncController = new AbortController();
    const { signal } = resyncController;
    void readSnapshot(transport, machineId, { passive: paneId !== undefined || role === "observe", signal })
      .then((snapshot) => {
        if (signal.aborted) return;
        if (!Array.isArray(snapshot?.panes)) throw new OvisError({ kind: "protocol", code: "invalid_snapshot", message: "Missing session snapshot." });
        resyncController = undefined;
        if (refreshAgain) return refresh();
        publishSnapshot({ kind: "snapshot", snapshot });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        failure = new OvisError({
          kind: error instanceof OvisError ? error.kind : "unreachable",
          code: "resync_failed",
          message: "Could not refresh the session snapshot. Reopen the stream.",
          cause: error,
        });
        closeSync();
      });
  };

  const overflow = (dropped: number): void => {
    for (const item of queue) dropped += item.kind === "missed" ? item.dropped : 1;
    queue.length = 0;
    queue.push({ kind: "missed", dropped });
    flush();
    refresh();
  };

  const enqueue = (event: OvisEvent): void => {
    if (queue.length >= maxQueue) return overflow(1);
    queue.push(event);
    flush();
  };

  const acceptFrame = (frame: ServerMessage): void => {
    if (!initialSnapshotSeen || resyncController) {
      if (deferred.length < maxQueue) deferred.push(frame);
      else lost++;
      return;
    }
    if (frame.type === "pane-status" && finishes && !finishes.accept(frame)) return;
    enqueue({ kind: "frame", frame });
  };

  const publishSnapshot = (event: Extract<OvisEvent, { kind: "snapshot" }>): void => {
    const opening = !initialSnapshotSeen;
    finishes = new PaneFinishCounters(event.snapshot);
    const replay = deferred.splice(0);
    const dropped = lost > 0 ? replay.length + lost : 0;
    lost = 0;
    const selected = paneId === undefined ? undefined : event.snapshot.panes.find(pane => pane.pane_id === paneId);
    // Some older hosts send a row with only a pane id and a label. Such a
    // row cannot establish an identity that a subsequent omission revokes.
    const selection = selected && (event.snapshot.herdr_lifetime || selected.terminal_id || selected.agent || selected.agent_session)
      ? JSON.stringify([event.snapshot.herdr_lifetime, paneSessionKey(selected)]) : undefined;
    // Deferred frames name only a pane. A runtime, terminal or thread change
    // invalidates them, including on older hosts without selection tokens.
    const changed = !opening && selection !== paneSelection;
    paneSelection = selection;
    let ambiguous = changed && !dropped ? replay.length : 0;
    // The HTTP read and socket broadcasts race. Both timestamps come from the same
    // host. An older status is superseded, and an undated or tied one has no safe order.
    const newer = dropped || changed ? [] : replay.filter(frame => {
      if (frame.type !== "pane-status") return true;
      if (predatesFinish(event.snapshot, frame)) return false;
      if (event.snapshot.finish_epoch && frame.finish_epoch && event.snapshot.finish_epoch !== frame.finish_epoch) {
        ambiguous++;
        return false;
      }
      const at = event.snapshot.panes.find(pane => pane.pane_id === frame.pane_id)?.changed_at;
      if (typeof at === "number" && typeof frame.changed_at === "number" && frame.changed_at !== at) return frame.changed_at > at;
      ambiguous++;
      return false;
    });
    if (opening) {
      initialSnapshotSeen = true;
      openingSnapshot = event;
      flush();
      if (ambiguous) {
        enqueue({ kind: "missed", dropped: ambiguous });
        refresh();
      }
    } else {
      if (ambiguous) enqueue({ kind: "missed", dropped: ambiguous });
      enqueue(event);
    }
    if (dropped) return overflow(dropped);
    for (const frame of newer) acceptFrame(frame);
  };

  const send = (write: (channel: OvisChannel) => void): void => {
    if (!channel) return;
    try {
      write(channel);
    } catch (error) {
      failure = toOvisError(error, "unreachable", "socket_error");
      closeSync();
    }
  };

  const handleMessage = (frame: ServerMessage): void => {
    if (frame.type === "pane-status" && !isPaneStatusMessage(frame)) return;
    if (!initialSnapshotSeen && frame.type === "features") {
      pendingFeatures = frame.features;
      pendingConnection = frame.connection;
      return;
    }
    if (!initialSnapshotSeen && frame.type === "error" && frame.operation === "session.snapshot") {
      failure = new OvisError({ kind: "unreachable", code: "snapshot_failed", message: "Could not open the session snapshot." });
      closeSync();
      return;
    }
    if (frame.type === "snapshot") {
      if (!Array.isArray(frame.snapshot?.panes)) return;
      resyncController?.abort();
      resyncController = undefined;
      const opening = !initialSnapshotSeen;
      const refreshAfterOpening = opening && refreshAgain;
      refreshAgain = false;
      const features = frame.features ?? (opening ? pendingFeatures : undefined);
      const connection = frame.connection ?? (opening ? pendingConnection : undefined);
      publishSnapshot({
        kind: "snapshot", snapshot: frame.snapshot,
        ...(features !== undefined ? { features } : {}),
        ...(connection !== undefined ? { connection } : {}),
      });
      if (refreshAfterOpening && !resyncController) refresh();
      if (opening && paneId !== undefined && Array.isArray(features)) {
        send(socket => {
          if (features.includes("conversation-watch-detached")) socket.send({ type: "conversation-watch", pane_id: paneId, enabled: true, detached: true });
          if (features.includes("prompt-watch")) socket.send({ type: "prompt-watch", pane_id: paneId, enabled: true });
        });
      }
      return;
    }
    if (paneId !== undefined) {
      if (frame.type === "error" && frame.pane_id === paneId && frame.code === "prompt_watch_ended") {
        failure = new OvisError({
          kind: "conflict", code: frame.code,
          message: "Prompt updates stopped. Reselect the session, reopen its stream and read the current prompt.",
        });
        closeSync();
        return;
      }
      if (frame.type === "terminals-lost" || frame.type === "session-changed" ||
          (frame.type === "pane-moved" && (frame.from === paneId || frame.to === paneId))) {
        if (deferred.length || lost) {
          const dropped = deferred.length + lost;
          deferred.length = 0;
          if (!initialSnapshotSeen) {
            lost = dropped;
            return;
          }
          lost = 0;
          overflow(dropped);
        } else refresh();
        return;
      }
      if (!isSessionFrame(frame, paneId)) return;
    }
    acceptFrame(frame);
  };

  const closeSync = (): void => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", onAbort);
    resyncController?.abort();
    resyncController = undefined;
    deferred.length = 0;
    finish();
    channel?.dispose(1000, "Closed");
    channel = undefined;
    flush();
  };

  const onAbort = (): void => {
    openingSnapshot = undefined;
    queue.length = 0;
    closeSync();
  };

  if (signal?.aborted) closeSync();
  else signal?.addEventListener("abort", onAbort, { once: true });

  const start = (): void => {
    if (started || closed) return;
    started = true;

    try {
      channel = new OvisChannel(transport, path);
    } catch (error) {
      failure = toOvisError(error, "unreachable", "socket_open_failed");
      closeSync();
      return;
    }
    // A transport can synchronously abort its caller while opening the socket.
    if (closed) {
      channel.dispose(1000, "Closed");
      channel = undefined;
      return;
    }
    channel.subscribe({
      opened: () => {
        if (role === "observe") send(socket => socket.setRole(role));
      },
      frame: handleMessage,
      closed: () => {
        // Deferred frames cannot be applied without the replacement snapshot.
        if (!initialSnapshotSeen) {
          failure = new OvisError({
            kind: "unreachable", code: "snapshot_failed",
            message: "The socket closed before the initial snapshot. Reopen the stream.",
          });
        } else if (resyncController) {
          failure = new OvisError({
            kind: "unreachable", code: "resync_failed",
            message: "The session socket closed before the snapshot refreshed. Reopen the stream.",
          });
        }
        closeSync();
      },
      error: () => {
        failure = new OvisError({ kind: "unreachable", code: "socket_error", message: "The session socket failed." });
        closeSync();
      },
    });
  };

  const close = async (): Promise<void> => {
    onAbort();
  };

  return {
    ended,
    close,
    [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator](): AsyncIterator<OvisEvent> {
      start();
      return {
        next(): Promise<IteratorResult<OvisEvent>> {
          return new Promise<IteratorResult<OvisEvent>>((resolve, reject) => {
            waiters.push({ resolve, reject });
            flush();
          });
        },
        return(): Promise<IteratorResult<OvisEvent>> {
          onAbort();
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
}
