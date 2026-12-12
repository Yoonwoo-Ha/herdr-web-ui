import type {
  Delivered,
  EventVocabulary,
  FapError,
  Json,
  JsonObject,
  Link,
  PresetCeiling,
  Result,
  StopSignal,
  SubscribeParams,
} from "../fap-link/link.ts";
import { AGENT_HELLO_MS } from "../protocol/agent-link.ts";
import type {
  FapSocketPath,
  SocketErrorCode,
  SocketErrorData,
  SocketHello,
  Unavailable,
} from "../fap-link/socket.ts";
import { OvisError } from "./errors.ts";
import { assertValidMachineId, type OvisWebSocketLike } from "./transport.ts";

export type FapLinkMode = "operate" | "read";
export type FapOperateSocketPath = FapSocketPath;
export type FapReadSocketPath = "/ws/fap?mode=read";
export type FapAnySocketPath = FapOperateSocketPath | FapReadSocketPath;

/** Returns `/ws/fap` (or `/ws/fap?mode=read` in read mode) for the local host; refuses non-local `machineId`. */
export function fapSocketPath(machineId?: string, mode?: "operate"): FapOperateSocketPath;
export function fapSocketPath(machineId: string | undefined, mode: "read"): FapReadSocketPath;
export function fapSocketPath(machineId?: string, mode?: FapLinkMode): FapAnySocketPath;
export function fapSocketPath(machineId?: string, mode: FapLinkMode = "operate"): FapAnySocketPath {
  const normalized = machineId === undefined || machineId === "local" ? undefined : assertValidMachineId(machineId);
  if (normalized !== undefined) {
    throw new OvisError({
      kind: "unsupported",
      code: "remote_fap_unsupported",
      message: `Remote FAP agent links are not supported for machine "${normalized}"; FAP is local-only.`,
      hint: "Connect directly to the target host or target the local machine for FAP agent operations.",
      retryable: false,
      details: { machineId: normalized },
    });
  }
  return mode === "read" ? "/ws/fap?mode=read" : "/ws/fap";
}

/** Initial credit window and top-up threshold per the FAP link specification (64 / 32). */
const WINDOW = 64;
const TOP_UP_AT = 32;

/** Supported `/ws/fap` subset wire version; a higher wire version from the host indicates this client is outdated. */
export const FAP_WIRE = 1;

/** Why the FAP agent link is unavailable on this host. */
export type LinkUnavailable =
  | { readonly reason: "not_offered" | "app_outdated" | "link_version" | "lost" | "closed" }
  | { readonly reason: Unavailable; readonly detail?: string };

function asFapError(why: LinkUnavailable): FapError {
  const reason = why.reason === "closed" ? "link_closed" : why.reason;
  const code = why.reason === "app_outdated" || why.reason === "link_version" || why.reason === "link_serve_missing"
    ? "unsupported"
    : "device_unavailable";
  return {
    code,
    message: `The agent link is not available here (${reason}).`,
    details: { reason, ...("detail" in why && why.detail !== undefined ? { detail: why.detail } : {}) },
  };
}

export class LinkUnavailableError extends Error {
  readonly error: FapError;
  constructor(readonly why: LinkUnavailable) {
    const error = asFapError(why);
    super(error.message);
    this.name = "LinkUnavailableError";
    this.error = error;
  }
}

/** Raised when an active FAP stream terminates with an error, retaining the full `FapError` for cursor recovery. */
export class StreamEndedError extends Error {
  constructor(readonly error: FapError) {
    super(error.message);
    this.name = "StreamEndedError";
  }
}

/** Bivariant socket opener compatible with both `FapSocketPath` (operate-only) and `FapAnySocketPath` (operate + read). */
export type FapSocketOpen = {
  open(path: FapAnySocketPath): OvisWebSocketLike;
}["open"];

export interface FapLink extends Link, AsyncDisposable {
  readonly mode: FapLinkMode;
  readonly ended: Promise<LinkUnavailable>;
  opened(): boolean;
  hello(signal?: StopSignal): Promise<SocketHello>;
  /** Sends a JSON-RPC `cancel` notification for an in-flight request or subscription id. */
  cancel(id: number): void;
}

export interface CreateFapLinkOptions {
  readonly machineId?: string | undefined;
  readonly mode?: FapLinkMode | undefined;
  readonly fapMode?: FapLinkMode | undefined;
  /** How long the socket may take to open and greet before the link counts as lost (default `FAP_HELLO_TIMEOUT_MS`). */
  readonly helloTimeoutMs?: number | undefined;
}

/** The host's whole wait for its agent's hello, plus time to open the socket and deliver the answer. */
export const FAP_HELLO_TIMEOUT_MS = AGENT_HELLO_MS + 15_000;

const PRESET_CEILINGS: ReadonlySet<PresetCeiling> = new Set(["read-only", "accept-edits", "auto", "full-access"]);

export type FapLinkOptions = CreateFapLinkOptions;

type Reply = {
  id: number;
  result?: JsonObject;
  error?: { code: SocketErrorCode; message: string; data?: SocketErrorData };
};

const localError = (
  reason: string,
  phase: "not_reached" | "unanswered",
  message: string,
  code: FapError["code"] = "device_unavailable",
): Result => ({
  kind: "error",
  error: { code, message, details: { reason, link: { phase, route: "socket" } } },
});

const SUBSCRIBE_KEYS = ["thread", "from_seq", "from_turn", "replay", "until_idle", "vocabulary"] as const;

/** An application close code: a browser WebSocket accepts only 1000 and 3000-4999 from script, never 1002. */
const PROTOCOL_ERROR_CLOSE = 4002;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A reply carries exactly one of an object `result` or an `error` with a numeric code. */
function isReplyEnvelope(frame: Record<string, unknown>): boolean {
  const hasResult = Object.hasOwn(frame, "result");
  const hasError = Object.hasOwn(frame, "error");
  if (hasResult === hasError) return false;
  if (hasResult) return isRecord(frame["result"]);
  const error = frame["error"];
  return isRecord(error) && typeof error["code"] === "number";
}

/** The hello fields this client relies on, with their wire types; `access` must say which mode was granted. */
function isSocketHello(value: unknown): value is SocketHello {
  if (!isRecord(value)) return false;
  // link version 1 is the only one this client speaks
  if (typeof value["wire"] !== "number" || value["link"] !== 1) return false;
  if (!PRESET_CEILINGS.has(value["preset_ceiling"] as PresetCeiling)) return false;
  if (value["access"] !== "read" && value["access"] !== "operate") return false;
  const ops = value["ops"];
  if (!Array.isArray(ops) || !ops.every((op) => typeof op === "string")) return false;
  const vocabularies = value["vocabularies"];
  return vocabularies === undefined || (Array.isArray(vocabularies) && vocabularies.every((v) => typeof v === "number"));
}

function preferredVocabulary(offered: SocketHello, requested: EventVocabulary | undefined): EventVocabulary | undefined {
  if (requested !== undefined) return requested;
  // Prefer vocabulary 2 when advertised by the host; otherwise omit so V1-only hosts stay on V1.
  if (offered.vocabularies?.includes(2)) return 2;
  return undefined;
}

function resolveRequestedMode(options?: CreateFapLinkOptions): FapLinkMode {
  if (options?.mode !== undefined && options?.fapMode !== undefined && options.mode !== options.fapMode) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_fap_mode",
      message: "Specify matching mode and fapMode values (or only one).",
    });
  }
  const mode = options?.mode ?? options?.fapMode ?? "operate";
  if (mode !== "operate" && mode !== "read") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_fap_mode",
      message: `Invalid FAP mode "${String(mode)}": expected "operate" or "read".`,
    });
  }
  return mode;
}

/**
 * Portable local `/ws/fap` JSON-RPC 2.0 client implementing the FAP `Link` contract.
 * Refuses non-local `machineId` cleanly with an `unsupported` `OvisError`, and supports
 * read-only mode negotiation (`/ws/fap?mode=read`) with fail-closed enforcement,
 * 64/32 stream credit flow control, V2 vocabulary preference with V1 fallback,
 * request/stream cancellation, abortable handshake, and `Symbol.asyncDispose`.
 */
export function createFapLink(
  open: FapSocketOpen,
  options?: CreateFapLinkOptions,
): FapLink {
  const requestedMode = resolveRequestedMode(options);
  const socketPath = fapSocketPath(options?.machineId, requestedMode);
  let socket: OvisWebSocketLike | undefined;
  let wasOpen = false;
  let nextId = 1;
  let greeting: Promise<SocketHello> | undefined;
  let helloSettled = false;
  let finished: LinkUnavailable | undefined;
  let protocolFailure: string | undefined;
  let markEnded: (why: LinkUnavailable) => void = () => undefined;
  const ended = new Promise<LinkUnavailable>((resolve) => {
    markEnded = resolve;
  });
  const waiting = new Map<number, (reply: Reply | undefined) => void>();
  const sent = new Set<number>();
  let opening: (() => void)[] = [];
  const release = () => {
    const waiters = opening;
    opening = [];
    for (const resolve of waiters) resolve();
  };
  const streams = new Map<number, { push(event: Delivered): void; end(error?: FapError): void }>();

  const finish = (why: LinkUnavailable, streamError?: FapError) => {
    if (finished !== undefined) return;
    finished = why;
    for (const settle of waiting.values()) settle(undefined);
    waiting.clear();
    const endError: FapError = streamError ?? {
      code: "device_unavailable",
      message: "The link to this PC ended.",
      details: { reason: "link_lost" },
    };
    for (const stream of streams.values()) {
      stream.end(endError);
    }
    streams.clear();
    markEnded(why);
    release();
  };

  const failProtocol = (message: string) => {
    if (protocolFailure === undefined) protocolFailure = message;
    const live = finished === undefined;
    finish(
      { reason: "lost" },
      {
        code: "device_unavailable",
        message,
        details: { reason: "protocol_error", link: { phase: "unanswered", route: "socket" } },
      },
    );
    if (live) socket?.close(PROTOCOL_ERROR_CLOSE, "Protocol error");
  };

  const send = (frame: object) => {
    if (socket !== undefined && socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(frame));
    }
  };

  const connected = (): Promise<void> =>
    new Promise((resolve) => {
      if (wasOpen || finished !== undefined) {
        resolve();
        return;
      }
      opening.push(resolve);
      if (socket !== undefined) return;
      let ws: OvisWebSocketLike;
      try {
        ws = open(socketPath);
      } catch {
        finish({ reason: "lost" });
        return;
      }
      socket = ws;
      ws.onopen = () => {
        wasOpen = true;
        release();
      };
      ws.onmessage = (event) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          failProtocol("Malformed JSON frame received on FAP socket.");
          return;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          failProtocol("Non-object JSON frame received on FAP socket.");
          return;
        }
        const frame = parsed as Record<string, unknown>;
        if (Object.hasOwn(frame, "id")) {
          const id = frame["id"];
          // a reply that cannot be read fails the link, settling every wait, rather than leaving one hanging
          if (typeof id !== "number" || !isReplyEnvelope(frame)) {
            failProtocol("Malformed reply received on FAP socket.");
            return;
          }
          const settle = waiting.get(id);
          waiting.delete(id);
          settle?.(frame as unknown as Reply);
          return;
        }
        if (typeof frame["method"] !== "string") {
          failProtocol("Frame with neither an id nor a method received on FAP socket.");
          return;
        }
        // the socket's only notifications: `event` (a stream's next event) and `end` (a stream's last word)
        const rawParams = frame["params"];
        const params = isRecord(rawParams) ? (rawParams as { sub?: unknown; event?: unknown; error?: FapError }) : undefined;
        // a subscription is named by its request id, which counts from 1: any other value names none, now or late
        const sub = params?.sub;
        const named = typeof sub === "number" && Number.isInteger(sub) && sub >= 1;
        if (frame["method"] === "event" && named && isRecord(params?.event)) {
          streams.get(sub)?.push(params.event as unknown as Delivered);
        } else if (frame["method"] === "end" && named) {
          const stream = streams.get(sub);
          streams.delete(sub);
          stream?.end(params?.error);
        } else {
          failProtocol("Malformed notification received on FAP socket.");
        }
      };
      ws.onclose = () => {
        finish({ reason: "lost" });
      };
      ws.onerror = () => undefined;
      // Handle sockets that are already OPEN synchronously upon construction.
      if (ws.readyState === ws.OPEN) {
        wasOpen = true;
        release();
      }
    });

  const request = (method: string, params: object): { id: number; answer: Promise<Reply | undefined> } => {
    const id = nextId++;
    const answer = new Promise<Reply | undefined>((resolve) => {
      waiting.set(id, resolve);
      void connected()
        .then(() => {
          if (finished !== undefined) {
            waiting.delete(id);
            resolve(undefined);
            return;
          }
          if (waiting.has(id)) {
            sent.add(id);
            send({ jsonrpc: "2.0", id, method, params });
          }
        })
        .catch(() => {
          waiting.delete(id);
          resolve(undefined);
        });
    });
    return { id, answer };
  };

  const cancel = (id: number): void => {
    if (finished !== undefined) return;
    if (sent.has(id)) {
      send({ jsonrpc: "2.0", method: "cancel", params: { id } });
    }
    const settle = waiting.get(id);
    if (settle !== undefined) {
      waiting.delete(id);
      settle(undefined);
    }
    const stream = streams.get(id);
    if (stream !== undefined) {
      streams.delete(id);
      stream.end();
    }
  };

  const close = async (): Promise<void> => {
    if (finished?.reason === "closed") return;
    const live = finished === undefined;
    finished = undefined;
    finish({ reason: "closed" });
    if (live) socket?.close(1000, "Closed");
  };

  const hello = (signal?: StopSignal): Promise<SocketHello> => {
    // a caller that stopped is refused even after a greeting; only a handshake still in progress is closed with it
    if (signal?.aborted) {
      if (!helloSettled) void close();
      return Promise.reject(new LinkUnavailableError({ reason: "closed" }));
    }
    if (finished?.reason === "closed") return Promise.reject(new LinkUnavailableError({ reason: "closed" }));
    greeting ??= (async () => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        // a socket that opens but never greets (or never opens) ends the link, settling every wait on it
        const answered = await Promise.race([
          request("hello", { versions: [1] }).answer,
          new Promise<"timeout">((resolve) => {
            deadline = setTimeout(() => resolve("timeout"), options?.helloTimeoutMs ?? FAP_HELLO_TIMEOUT_MS);
          }),
        ]);
        if (answered === "timeout") {
          const live = finished === undefined;
          finish({ reason: "lost" });
          if (live) socket?.close(PROTOCOL_ERROR_CLOSE, "No greeting");
          throw new LinkUnavailableError({ reason: "lost" });
        }
        const reply = answered;
        if (finished?.reason === "closed") {
          throw new LinkUnavailableError({ reason: "closed" });
        }
        if (protocolFailure !== undefined) {
          throw new OvisError({
            kind: "protocol",
            code: "protocol_error",
            message: protocolFailure,
          });
        }
        if (reply?.result !== undefined) {
          if (!isSocketHello(reply.result)) {
            failProtocol("Invalid hello result received on FAP socket.");
            throw new OvisError({
              kind: "protocol",
              code: "protocol_error",
              message: "Invalid hello result received on FAP socket.",
            });
          }
          const answered = reply.result as unknown as SocketHello;
          if (answered.wire > FAP_WIRE) throw new LinkUnavailableError({ reason: "app_outdated" });
          if (requestedMode === "read" && answered.access !== "read") {
            await close();
            throw new OvisError({
              kind: "forbidden",
              code: "read_mode_required",
              message: "Host did not negotiate a read-only agent link.",
              details: { expectedAccess: "read", actualAccess: answered.access },
            });
          }
          return answered;
        }
        if (reply?.error?.code === 101 && reply.error.data?.reason !== undefined) {
          throw new LinkUnavailableError(
            reply.error.data.detail === undefined
              ? { reason: reply.error.data.reason }
              : { reason: reply.error.data.reason, detail: reply.error.data.detail },
          );
        }
        if (reply?.error?.code === 3) throw new LinkUnavailableError({ reason: "app_outdated" });
        throw new LinkUnavailableError(finished ?? { reason: "lost" });
      } finally {
        clearTimeout(deadline);
        helloSettled = true;
      }
    })();

    if (signal === undefined || helloSettled) {
      return greeting;
    }

    return new Promise<SocketHello>((resolve, reject) => {
      const onAbort = () => {
        if (!helloSettled) {
          void close();
        }
      };
      if (signal.aborted) {
        onAbort();
        reject(new LinkUnavailableError({ reason: "closed" }));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      greeting!.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          if (signal.aborted) {
            void close();
            reject(new LinkUnavailableError({ reason: "closed" }));
            return;
          }
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  };

  const call = async (op: string, params: Json, limits?: { readonly signal?: StopSignal }): Promise<Result> => {
    if (finished !== undefined) {
      return localError(
        finished.reason === "closed" ? "link_closed" : "link_lost",
        "not_reached",
        "This link is closed.",
      );
    }
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      return localError("params_not_object", "not_reached", "A call's params are an object.", "invalid_arguments");
    }
    let snapshot: JsonObject;
    try {
      snapshot = JSON.parse(JSON.stringify(params)) as JsonObject;
    } catch {
      return localError("params_not_json", "not_reached", "A call's params must be plain JSON.", "invalid_arguments");
    }
    const stopped = () => localError("aborted", "not_reached", "The call was stopped before it was sent.");
    if (limits?.signal?.aborted) return stopped();

    let offered: SocketHello | "aborted";
    let onWaitAbort: (() => void) | undefined;
    try {
      offered = await Promise.race([
        hello(),
        new Promise<"aborted">((resolve) => {
          onWaitAbort = () => resolve("aborted");
          limits?.signal?.addEventListener("abort", onWaitAbort, { once: true });
        }),
      ]);
    } catch (error) {
      if (error instanceof OvisError) {
        if (error.kind === "forbidden") {
          return localError(error.code, "not_reached", error.message, "scope_denied");
        }
        if (error.kind === "protocol") {
          return localError("protocol_error", "unanswered", error.message);
        }
        return localError(error.code, "not_reached", error.message, "unsupported");
      }
      return localError(
        error instanceof LinkUnavailableError ? error.why.reason : "hello_failed",
        "not_reached",
        "The agent link is not available here.",
      );
    } finally {
      if (onWaitAbort !== undefined) limits?.signal?.removeEventListener("abort", onWaitAbort);
    }
    if (offered === "aborted" || limits?.signal?.aborted) return stopped();
    if (op === "" || !offered.ops.includes(op)) {
      return localError(
        "op_not_offered",
        "not_reached",
        `This PC's agent link does not offer ${op || "an empty op"}.`,
        "unsupported",
      );
    }

    const { id, answer } = request("call", { op, params: snapshot });
    const onAbort = () => {
      cancel(id);
    };
    limits?.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const reply = await answer;
      if (reply?.result !== undefined) return reply.result as unknown as Result;
      if (reply?.error !== undefined) {
        const reason = reply.error.code === 103 ? "busy" : reply.error.code === 104 ? "too_large" : "refused";
        return {
          kind: "error",
          error: {
            code: reply.error.code === 102 ? "unsupported" : "device_unavailable",
            message: reply.error.message,
            details: { ...(reply.error.data ?? {}), reason },
          },
        };
      }
      if (protocolFailure !== undefined) {
        return localError("protocol_error", "unanswered", protocolFailure);
      }
      return limits?.signal?.aborted
        ? localError("aborted", "unanswered", "The call was stopped after it was sent: read the thread before calling again.")
        : localError("link_lost", "unanswered", "The link to this PC ended before this call was answered.");
    } finally {
      limits?.signal?.removeEventListener("abort", onAbort);
    }
  };

  function subscribe({ signal, ...params }: SubscribeParams): AsyncIterable<Delivered> {
    const requestedWire: Record<string, unknown> = {};
    for (const key of SUBSCRIBE_KEYS) {
      if (params[key] !== undefined) requestedWire[key] = params[key];
    }

    return {
      [Symbol.asyncIterator](): AsyncIterator<Delivered> {
        const queue: Delivered[] = [];
        const waiters: { resolve: (r: IteratorResult<Delivered>) => void; reject: (e: unknown) => void }[] = [];
        let over: { error?: FapError } | undefined;
        let sub: number | undefined;
        let done = false;
        let granted = WINDOW;
        let consumed = 0;

        const settle = () => {
          while (waiters.length > 0) {
            const value = queue.shift();
            if (value !== undefined) {
              consumed += 1;
              if (granted - consumed <= TOP_UP_AT && sub !== undefined && !done) {
                const n = WINDOW - (granted - consumed);
                granted += n;
                send({ jsonrpc: "2.0", method: "credit", params: { sub, n } });
              }
              waiters.shift()?.resolve({ done: false, value });
              continue;
            }
            if (over === undefined) return;
            done = true;
            signal?.removeEventListener("abort", stop);
            for (const waiter of waiters.splice(0)) {
              if (over.error !== undefined) waiter.reject(new StreamEndedError(over.error));
              else waiter.resolve({ done: true, value: undefined });
            }
            return;
          }
        };

        const stop = () => {
          if (done) return;
          done = true;
          queue.length = 0;
          if (sub !== undefined) {
            streams.delete(sub);
            if (sent.has(sub)) {
              if (over === undefined) send({ jsonrpc: "2.0", method: "cancel", params: { id: sub } });
            } else {
              const resolveWaiting = waiting.get(sub);
              waiting.delete(sub);
              resolveWaiting?.(undefined);
            }
          }
          signal?.removeEventListener("abort", stop);
          for (const waiter of waiters.splice(0)) waiter.resolve({ done: true, value: undefined });
        };

        if (finished?.reason === "closed") {
          over = { error: { code: "device_unavailable", message: "This link is closed.", details: { reason: "link_closed" } } };
        } else if (signal?.aborted) {
          done = true;
        } else {
          signal?.addEventListener("abort", stop, { once: true });
        }

        if (!done && over === undefined) {
          void (async () => {
            let offered: SocketHello;
            try {
              offered = await hello();
            } catch (error) {
              if (error instanceof OvisError) {
                over = {
                  error: {
                    code: error.kind === "forbidden" ? "scope_denied" : "device_unavailable",
                    message: error.message,
                    details: { reason: error.kind === "protocol" ? "protocol_error" : error.code },
                  },
                };
              } else {
                const reason = error instanceof LinkUnavailableError ? error.why.reason : "hello_failed";
                over = {
                  error: {
                    code: "device_unavailable",
                    message: error instanceof Error ? error.message : String(error),
                    details: { reason: reason === "closed" ? "link_closed" : reason },
                  },
                };
              }
              settle();
              return;
            }
            if (done) return;
            if (finished !== undefined) {
              over = {
                error: {
                  code: "device_unavailable",
                  message: "This link is closed.",
                  details: { reason: finished.reason === "closed" ? "link_closed" : "link_lost" },
                },
              };
              settle();
              return;
            }
            const wire: Record<string, unknown> = { ...requestedWire };
            const vocabulary = preferredVocabulary(offered, params.vocabulary);
            if (vocabulary !== undefined) wire["vocabulary"] = vocabulary;

            const { id, answer } = request("subscribe", wire);
            sub = id;
            streams.set(id, {
              push: (event) => {
                queue.push(event);
                settle();
              },
              end: (error) => {
                over = error === undefined ? {} : { error };
                settle();
              },
            });
            void connected().then(() => {
              if (!done && sent.has(id)) {
                send({ jsonrpc: "2.0", method: "credit", params: { sub: id, n: WINDOW } });
              }
            });
            const reply = await answer;
            if (reply?.error !== undefined && !done) {
              streams.delete(id);
              over = {
                error: {
                  code: "device_unavailable",
                  message: reply.error.message,
                  details: { ...(reply.error.data ?? {}), reason: reply.error.code === 103 ? "busy" : "refused" },
                },
              };
              settle();
            }
          })();
        }

        return {
          next: () =>
            done && queue.length === 0
              ? Promise.resolve({ done: true, value: undefined })
              : new Promise((resolve, reject) => {
                  waiters.push({ resolve, reject });
                  settle();
                }),
          return: () => {
            stop();
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
  }

  return {
    mode: requestedMode,
    ended,
    opened: () => wasOpen,
    hello,
    call,
    subscribe,
    cancel,
    close,
    [Symbol.asyncDispose]: close,
  };
}

export interface FapSupportConnectOptions {
  readonly signal?: StopSignal | undefined;
}

export interface FapSupport {
  connect(
    bootId: string,
    options?: FapSupportConnectOptions,
  ): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }>;
  reset(bootId?: string): void;
}

/**
 * Per-`bootId` FAP compatibility detector. Remembers `not_offered` only while `isConnected()` holds
 * so a host upgrade (new `bootId`) or transport reconnect re-probes cleanly.
 */
export function createFapSupport(
  open: FapSocketOpen,
  probe: (signal?: StopSignal) => Promise<number>,
  isConnected: () => boolean,
  options?: CreateFapLinkOptions,
): FapSupport {
  const notOffered = new Set<string>();
  /** One compatibility probe per boot at a time, shared by every connect that needs it. */
  const probing = new Map<string, Promise<LinkUnavailable>>();

  const sharedProbe = (bootId: string): Promise<LinkUnavailable> => {
    let running = probing.get(bootId);
    if (running === undefined) {
      running = Promise.resolve()
        .then(() => probe())
        .then(
          (status): LinkUnavailable => (status === 200 && isConnected() ? { reason: "not_offered" } : { reason: "lost" }),
          (): LinkUnavailable => ({ reason: "lost" }),
        )
        .finally(() => probing.delete(bootId));
      probing.set(bootId, running);
    }
    return running;
  };

  // A waiter's own stop ends only its wait: the shared probe runs on for the others.
  const whyNotOpened = async (bootId: string, signal?: StopSignal): Promise<LinkUnavailable> => {
    if (signal?.aborted) return { reason: "closed" };
    // another connect may have learned the verdict while this one waited for its own socket to be refused
    if (notOffered.has(bootId) && isConnected()) return { reason: "not_offered" };
    let onAbort: (() => void) | undefined;
    let why: LinkUnavailable;
    try {
      why = signal === undefined
        ? await sharedProbe(bootId)
        : await Promise.race<LinkUnavailable>([
            sharedProbe(bootId),
            new Promise<LinkUnavailable>((resolve) => {
              onAbort = () => resolve({ reason: "closed" });
              signal.addEventListener("abort", onAbort, { once: true });
            }),
          ]);
    } finally {
      if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    }
    return why;
  };

  return {
    async connect(
      bootId: string,
      connectOptions?: FapSupportConnectOptions,
    ): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }> {
      const signal = connectOptions?.signal;
      if (signal?.aborted) {
        return { unavailable: { reason: "closed" } };
      }

      if (notOffered.has(bootId)) {
        if (isConnected()) return { unavailable: { reason: "not_offered" } };
        notOffered.delete(bootId);
      }

      const link = createFapLink(open, options);
      try {
        await link.hello(signal);
        if (signal?.aborted) {
          await link.close();
          return { unavailable: { reason: "closed" } };
        }
        return { link };
      } catch (error) {
        if (signal?.aborted || (error instanceof LinkUnavailableError && error.why.reason === "closed")) {
          await link.close();
          return { unavailable: { reason: "closed" } };
        }
        if (error instanceof OvisError) {
          await link.close();
          throw error;
        }
        const said: LinkUnavailable = error instanceof LinkUnavailableError ? error.why : { reason: "lost" };
        const why = link.opened() ? said : await whyNotOpened(bootId, signal);
        await link.close();
        if (signal?.aborted) return { unavailable: { reason: "closed" } };
        // the verdict is kept only by the connect that returns it, with no wait in between: a probe every waiter
        // stopped waiting on decides nothing
        if (why.reason === "not_offered") notOffered.add(bootId);
        return { unavailable: why };
      }
    },
    reset(bootId?: string): void {
      if (bootId === undefined) {
        notOffered.clear();
        return;
      }
      notOffered.delete(bootId);
    },
  };
}
