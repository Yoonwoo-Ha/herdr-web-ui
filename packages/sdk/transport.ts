import { isMachinePath, machinePath, wsEventsPath as socketPath } from "../protocol/machines.ts";
import { SDK_CLIENT_HEADER } from "../protocol/delegation.ts";
import type { SessionSnapshot } from "../protocol/protocol.ts";
import { OvisError, assertKnownKeys, fromHttpError } from "./errors.ts";

/** Bivariant event handler compatible with DOM WebSocket, Bun WebSocket, and custom test fakes. */
type BivariantHandler<E> = { handle(event: E): void }["handle"];

export interface OvisSocketMessageEvent {
  readonly data: unknown;
}

export interface OvisSocketCloseEvent {
  readonly code?: number;
  readonly reason?: string;
}

/** Minimal WebSocket surface required by the portable SDK (compatible with DOM and Bun WebSocket). */
export interface OvisWebSocketLike {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly readyState: number;
  readonly bufferedAmount?: number;
  onopen: BivariantHandler<unknown> | null;
  onmessage: BivariantHandler<OvisSocketMessageEvent> | null;
  onclose: BivariantHandler<OvisSocketCloseEvent> | null;
  onerror: BivariantHandler<unknown> | null;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

/** Minimal EventSource surface for optional SSE consumers. */
export interface OvisEventSourceLike {
  readonly readyState: number;
  onopen: BivariantHandler<unknown> | null;
  onmessage: BivariantHandler<OvisSocketMessageEvent> | null;
  onerror: BivariantHandler<unknown> | null;
  close(): void;
}

/** Pluggable transport abstraction for Ovis HTTP, WebSocket, and optional SSE endpoints. */
export interface OvisTransport {
  readonly baseUrl?: string;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  openSocket(path: string): OvisWebSocketLike;
  openEventSource?(path: string): OvisEventSourceLike;
}

export type OvisWebSocketConstructor = new (url: string, options?: unknown) => OvisWebSocketLike;
export type OvisEventSourceConstructor = new (url: string) => OvisEventSourceLike;

/**
 * How a program names itself to the host it drives: the host's remote action log (docs/remote-audit.md) records the
 * name, and the tool it was running when there is one. A name is 1-64 letters, digits and `._:/@+-`; the host drops
 * anything else. It changes no permission.
 */
export interface OvisCaller {
  readonly name: string;
  readonly tool?: string | undefined;
}

export interface HttpTransportOptions {
  readonly url: string;
  /** sent with each request and socket as `x-ovis-client` (and `x-ovis-tool`); a function is asked at each request */
  readonly client?: string | OvisCaller | (() => OvisCaller | undefined) | undefined;
  readonly token?: string | undefined;
  readonly deviceToken?: string | undefined;
  readonly origin?: string | undefined;
  readonly allowInsecureTransport?: boolean | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly WebSocketImpl?: OvisWebSocketConstructor | undefined;
  readonly EventSourceImpl?: OvisEventSourceConstructor | undefined;
}

const HTTP_TRANSPORT_OPTION_KEYS = [
  "url",
  "client",
  "token",
  "deviceToken",
  "origin",
  "allowInsecureTransport",
  "fetchImpl",
  "WebSocketImpl",
  "EventSourceImpl",
] as const;

const MACHINE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_ERROR_BODY_BYTES = 64 * 1024;

/** Validates that a machine identifier is a single canonical non-dot path segment. */
export function assertValidMachineId(machineId: string): string {
  if (
    typeof machineId !== "string" ||
    machineId.length === 0 ||
    machineId === "." ||
    machineId === ".." ||
    !MACHINE_ID_RE.test(machineId)
  ) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_machine_id",
      message: "Machine id must be a single canonical path segment (1-128 ASCII letters, digits, '.', '_', '-', and not '.' or '..').",
    });
  }
  return machineId;
}

/** An omitted id or `local` is this host; an explicit empty id is invalid, never silently local. */
function normalizeOptionalMachineId(machineId?: string): string | undefined {
  if (machineId === undefined || machineId === "local") return undefined;
  return assertValidMachineId(machineId);
}

/** Returns true iff `hostname` is an explicit loopback host (`127.0.0.1`, `localhost`, or `::1`). */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

function assertTransportSecurity(target: URL, allowInsecureTransport: boolean): void {
  const isPlaintext = target.protocol === "http:" || target.protocol === "ws:";
  if (isPlaintext && !isLoopbackHostname(target.hostname) && !allowInsecureTransport) {
    throw new OvisError({
      kind: "usage",
      code: "insecure_transport",
      message: "Refusing plaintext HTTP/WS transport for a non-loopback host. Use https:// or set allowInsecureTransport: true.",
    });
  }
}

function resolveBaseUrl(rawUrl: string, allowInsecureTransport: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_url",
      message: "Invalid Ovis host URL.",
      hint: "Provide an http:// or https:// URL such as http://127.0.0.1:7317.",
      cause,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_url",
      message: `Unsupported URL protocol "${parsed.protocol}": expected http: or https:.`,
    });
  }
  assertTransportSecurity(parsed, allowInsecureTransport);
  return parsed;
}

function toWebSocketUrl(url: URL): URL {
  const ws = new URL(url.toString());
  ws.protocol = ws.protocol === "https:" ? "wss:" : "ws:";
  return ws;
}

/**
 * Creates a portable HTTP/WebSocket transport targeting an Ovis host.
 * Attaches `Authorization: Bearer <token>` or `Authorization: Device <deviceToken>`,
 * `Origin`, and `X-Herdr-Machine: 1` for `/api/machines` paths only when the resolved URL
 * matches the configured base origin.
 */
export function createHttpTransport(options: HttpTransportOptions): OvisTransport {
  assertKnownKeys(options as unknown as Record<string, unknown>, HTTP_TRANSPORT_OPTION_KEYS, "createHttpTransport");
  if (options.token !== undefined && options.deviceToken !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of token or deviceToken.",
    });
  }

  const allowInsecure = options.allowInsecureTransport === true;
  const base = resolveBaseUrl(options.url, allowInsecure);
  const origin = options.origin ?? base.origin;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const authHeader = options.token !== undefined
    ? `Bearer ${options.token}`
    : options.deviceToken !== undefined
      ? `Device ${options.deviceToken}`
      : undefined;
  const callerHeaders = (): Record<string, string> => {
    const caller = typeof options.client === "function" ? options.client() : typeof options.client === "string" ? { name: options.client } : options.client;
    // the host keeps only plain names, and a header refuses anything outside ASCII: neither may fail the request
    const plain = (label: string | undefined): label is string => label !== undefined && /^[A-Za-z0-9._:/@+-]{1,64}$/.test(label);
    if (caller === undefined || !plain(caller.name)) return {};
    return { "x-ovis-client": caller.name, ...(plain(caller.tool) ? { "x-ovis-tool": caller.tool } : {}) };
  };

  const buildHeaders = (target: URL, sameOrigin: boolean, input?: RequestInit["headers"]): Headers => {
    const headers = new Headers(input);
    if (sameOrigin) for (const [name, value] of Object.entries(callerHeaders())) if (!headers.has(name)) headers.set(name, value);
    if (sameOrigin && authHeader !== undefined && !headers.has("authorization")) {
      headers.set("authorization", authHeader);
    }
    if (sameOrigin && !headers.has("origin")) {
      headers.set("origin", origin);
    }
    // a client that names itself nothing still says it is one (a delegated pane's approvals stay with its person)
    if (sameOrigin && options.client === undefined && !headers.has(SDK_CLIENT_HEADER)) headers.set(SDK_CLIENT_HEADER, "sdk");
    if (sameOrigin && isMachinePath(target.pathname) && !headers.has("x-herdr-machine")) {
      headers.set("x-herdr-machine", "1");
    }
    return headers;
  };

  const resolveTarget = (path: string): URL => {
    let target: URL;
    try {
      target = new URL(path, base);
    } catch (cause) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_url",
        message: "Invalid request target URL.",
        cause,
      });
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      throw new OvisError({
        kind: "usage",
        code: "invalid_url",
        message: `Unsupported URL protocol "${target.protocol}": expected http: or https:.`,
      });
    }
    assertTransportSecurity(target, allowInsecure);
    return target;
  };

  const openSocket = (path: string): OvisWebSocketLike => {
    const WsCtor = options.WebSocketImpl ?? (globalThis.WebSocket as unknown as OvisWebSocketConstructor | undefined);
    if (WsCtor === undefined) {
      throw new OvisError({
        kind: "unsupported",
        code: "websocket_unavailable",
        message: "No WebSocket implementation is available in this runtime.",
        hint: "Pass WebSocketImpl in createHttpTransport options.",
      });
    }
    const target = resolveTarget(path);
    const sameOrigin = target.origin === base.origin;
    const wsTarget = toWebSocketUrl(target);
    assertTransportSecurity(wsTarget, allowInsecure);
    const wsUrl = wsTarget.toString();
    const socketHeaders: Record<string, string> = {};
    if (sameOrigin) {
      socketHeaders["Origin"] = origin;
      if (authHeader !== undefined) socketHeaders["Authorization"] = authHeader;
      Object.assign(socketHeaders, callerHeaders());
    }
    // Browsers interpret the second WebSocket constructor argument as subprotocols, not headers.
    const isBrowserGlobal = options.WebSocketImpl === undefined && typeof globalThis === "object" && "window" in globalThis;
    if (isBrowserGlobal) return new WsCtor(wsUrl);
    return new WsCtor(wsUrl, { headers: socketHeaders });
  };

  const EventSourceCtor = options.EventSourceImpl
    ?? (typeof globalThis === "object" && "EventSource" in globalThis
      ? (globalThis as { EventSource?: OvisEventSourceConstructor }).EventSource
      : undefined);

  const transport: OvisTransport = {
    baseUrl: base.origin,
    fetch(path: string, init?: RequestInit): Promise<Response> {
      const target = resolveTarget(path);
      const sameOrigin = target.origin === base.origin;
      const headers = buildHeaders(target, sameOrigin, init?.headers);
      // judged on what is actually sent: a configured token, one the caller put in the request, or a cookie, and a
      // browser sends its own cookies on any same-origin request unless told to omit them
      const isCredentialed = headers.has("authorization") || headers.has("cookie") || init?.credentials === "include"
        || (sameOrigin && init?.credentials !== "omit");
      if (isCredentialed && !sameOrigin) {
        throw new OvisError({
          kind: "usage",
          code: "credential_cross_origin",
          message: "A request carrying credentials may only go to the configured Ovis host.",
        });
      }
      // an anonymous request off the configured host stays anonymous: no cookie the browser holds for that origin
      return fetchFn(target.toString(), {
        ...init,
        headers,
        ...(isCredentialed ? { redirect: "error" as const } : { credentials: "omit" as const }),
      });
    },
    openSocket,
    ...(EventSourceCtor !== undefined
      ? {
          openEventSource(path: string): OvisEventSourceLike {
            return new EventSourceCtor(resolveTarget(path).toString());
          },
        }
      : {}),
  };

  return transport;
}

/** Returns `/ws` for local or `/ws?machine_id=<id>` for a remote machine. */
export function wsEventsPath(machineId?: string): string {
  return socketPath(normalizeOptionalMachineId(machineId));
}

async function readBoundedErrorBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    try {
      await response.body?.cancel();
    } catch {
      // ignore cancellation failure
    }
    return null;
  }
  if (response.body === null) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      const chunk = step.value;
      total += chunk.byteLength;
      if (total > MAX_ERROR_BODY_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        return null;
      }
      chunks.push(chunk);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(combined));
  } catch {
    return null;
  }
}

/** Executes an HTTP request through `transport`, normalizing network, abort, and HTTP errors into `OvisError`. */
export async function transportFetch(
  transport: OvisTransport,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await transport.fetch(path, init);
  } catch (cause) {
    if (cause instanceof OvisError) throw cause;
    if (init?.signal?.aborted) {
      throw new OvisError({
        kind: "timeout",
        code: "aborted",
        message: "The request was aborted.",
        retryable: true,
        cause,
      });
    }
    throw new OvisError({
      kind: "unreachable",
      code: "network_error",
      message: "Failed to reach the Ovis host.",
      retryable: true,
      upstream: true,
      cause,
    });
  }
  if (!response.ok) {
    const body = await readBoundedErrorBody(response);
    throw fromHttpError(response.status, body);
  }
  return response;
}

/** Fetches and parses a JSON response from `transport`. */
export async function requestJson<T>(
  transport: OvisTransport,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await transportFetch(transport, path, init);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch (cause) {
    throw new OvisError({
      kind: "protocol",
      code: "invalid_json",
      message: "Ovis host returned an invalid JSON response.",
      upstream: true,
      cause,
    });
  }
}

/** Sends a JSON request body (POST/PUT/DELETE/PATCH) and parses the JSON response. */
export function sendJson<T>(
  transport: OvisTransport,
  method: "POST" | "PUT" | "DELETE" | "PATCH",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const init: RequestInit = {
    method,
    ...(body !== undefined
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
    ...(signal !== undefined ? { signal } : {}),
  };
  return requestJson<T>(transport, path, init);
}

export async function readSnapshot(transport: OvisTransport, machineId = "local", options?: { passive?: boolean | undefined; signal?: AbortSignal | undefined }): Promise<SessionSnapshot> {
  const path = machinePath(assertValidMachineId(machineId), options?.passive === false ? "session" : "session/passive");
  const body = await requestJson<{ snapshot: SessionSnapshot }>(transport, path, { method: "GET", ...(options?.signal && { signal: options.signal }) });
  return body.snapshot;
}

export async function sendSessionChange<T>(transport: OvisTransport, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new OvisError({ kind: "timeout", code: "aborted", message: "The request was aborted before submission." });
  try {
    return await sendJson<T>(transport, "POST", path, body, signal);
  } catch (error) {
    // a host failure (5xx, "internal") can come after the change already applied, so it is as unknown as a lost reply
    if (!(error instanceof OvisError) || !["unreachable", "timeout", "protocol", "internal"].includes(error.kind)) throw error;
    throw new OvisError({ kind: "outcome_unknown", code: error.code, message: "The host did not confirm the change. Check the session before retrying.", cause: error });
  }
}
