import type { RelayChannel } from "../../../../packages/mux/relay-channel.ts";

export interface WebSocketLike {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly readyState: number;
  readonly bufferedAmount: number;
  binaryType: BinaryType;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void, options?: boolean | AddEventListenerOptions): void;
  removeEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void, options?: boolean | EventListenerOptions): void;
}

export interface EventSourceLike {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  addEventListener<K extends keyof EventSourceEventMap>(type: K, listener: (event: EventSourceEventMap[K]) => void, options?: boolean | AddEventListenerOptions): void;
  close(): void;
}

export interface Transport {
  readonly kind: "native" | "relay";
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  openSocket(url: string): WebSocketLike;
  openEventSource(url: string): EventSourceLike;
  resourceUrl(path: string, signal?: AbortSignal): string | Promise<string>;
  /** A PC-served page may route only some of its resources over device sessions. */
  usesRelay?(path: string): boolean;
  /** The carrier a relay transport has up now; undefined while it reconnects. */
  readonly route?: "relay" | "direct" | undefined;
  /** While a relay transport reconnects: `pc`, the relay has nobody for the PC; `relay`, no relay was reached. */
  readonly unreached?: "pc" | "relay" | undefined;
  /**
   * The suite a relay transport's carrier runs now, with `notice` when it is weaker than the strongest this device had with
   * the PC (DESIGN 2.3, "What the user sees"); undefined while it reconnects. One value per carrier, so a new one is told.
   */
  readonly security?: RelayChannel["security"] | undefined;
  /**
   * The banner drew `security`'s notice on a visible page: a one-time notice of that very carrier is no longer owed
   * (DESIGN 2.3, Q13). Nothing else uses one up: this app passes no onSecurityNotice.
   */
  acknowledgeNotice?(security: RelayChannel["security"]): void;
  /** Calls `listener` each time the carrier goes up, down or changes, and when `unreached` changes. */
  onRouteChange?(listener: () => void): () => void;
  /**
   * Checks whether an open relay carrier still answers when a stream timed out without a close, tearing it down to
   * reconnect if half-open. A transport that resumes says what it found: `lost`, its session is held for a resume.
   */
  probeCarrier?(): Promise<"alive" | "lost"> | void;
  /** The session up now resumes a lost carrier, so a stream over it outlives the carrier (DESIGN 2.5). */
  readonly resumable?: boolean;
  /** Tells `listener` when a resume's carrier turns provisional, is proven, or is given up (Q23). */
  onResumeNotice?(listener: (notice: ResumeNotice) => void): () => void;
  /** `check` says its owner holds nothing the PC has not confirmed: a resume after a gap past LATE_INPUT_MS needs every one to. */
  onResumeCheck?(check: () => boolean): () => void;
  /** Reopen the page's own lost carrier now, without waiting for its automatic retry. */
  reconnectNow?(): void;
  /**
   * The transport that opens a socket to `url` and carries it, whose resume, notices and probes are that socket's: a
   * router names the PC it routes `url` to. This transport itself when absent.
   */
  carrierFor?(url: string): Transport;
}

/**
 * A resume's carrier (DESIGN 2.5, Q23, Sol4 M3): provisional, with its attempt and that attempt's deadline on the resume
 * session's clock, which counts the time a sleep took (`now` reads it); proven; or given up. Each names its attempt.
 */
export type ResumeNotice =
  | { readonly state: "provisional"; readonly attempt: number; readonly deadline: number; readonly now: () => number }
  | { readonly state: "proven" | "given-up"; readonly attempt: number };

/**
 * A request the relay transport could not carry because its carrier is down while it reconnects: the PC never
 * saw it, so it says nothing about the PC. Still a TypeError, as a failed fetch is.
 */
export class CarrierDownError extends TypeError {
  constructor() { super("Relay carrier is disconnected"); }
}

const nativeReads = new Map<AbortController, string>();

function readMachine(pathname: string): string {
  const remote = /^\/api\/machines\/([^/]+)\//.exec(pathname);
  return remote ? decodeURIComponent(remote[1]!) : "local";
}

function nativeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
  const target = new URL(input instanceof Request ? input.url : String(input), origin);
  const api = target.origin === origin && target.pathname.startsWith("/api/");
  // this server's API, a PC's through it included, never redirects: a redirect target's answer is no answer (S32-1)
  if (api) init = { ...init, redirect: "error" };
  // only this server's reads: a write is never given up for the caller (the server may have done it),
  // and another host's connections were not found dead
  if ((method !== "GET" && method !== "HEAD") || !api) return fetch(input, init);
  const own = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const read = new AbortController();
  let signal = read.signal;
  if (own && typeof AbortSignal.any === "function") signal = AbortSignal.any([own, read.signal]);
  else if (own?.aborted) read.abort(own.reason);
  else own?.addEventListener("abort", () => read.abort(own.reason), { once: true });
  nativeReads.set(read, readMachine(target.pathname));
  return fetch(input, { ...init, signal }).finally(() => { nativeReads.delete(read); });
}

/**
 * The connection to the server was found dead without a close (an unanswered probe): a read sent on
 * one of the browser's connections lost with it never answers, and holds one of the few connections
 * the browser keeps to a host, so every later request, the chat's reads too, waits behind it until
 * the browser gives that connection up, often a minute later. The reads still waiting are given up:
 * all of them for this server's own connection (its loss is the browser's path to the server), only
 * that PC's for another PC's, whose loss may be the server's own way to it.
 */
export function abandonNativeReads(machineId = "local"): void {
  for (const [read, machine] of nativeReads) {
    if (machineId !== "local" && machine !== machineId) continue;
    read.abort(new DOMException("The connection to the server was lost.", "AbortError"));
    nativeReads.delete(read);
  }
}

export const nativeTransport: Transport = {
  kind: "native",
  fetch: nativeFetch,
  openSocket: (url) => new WebSocket(url),
  openEventSource: (url) => new EventSource(url),
  resourceUrl: (path) => path,
};

let current: Transport = nativeTransport;

export function getTransport(): Transport {
  return current;
}

export function setTransport(transport: Transport): void {
  current = transport;
}

export function serverResourceUrl(path: string, transport: Transport = current, signal?: AbortSignal): string | Promise<string> {
  return path.startsWith("/api/") ? transport.resourceUrl(path, signal) : path;
}

export function usesRelay(path: string, transport: Transport = current): boolean {
  return transport.kind === "relay" || transport.usesRelay?.(path) === true;
}
