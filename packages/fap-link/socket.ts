/**
 * The /ws/fap socket: the host's mediated subset of the Link, one JSON-RPC 2.0 object per websocket text message. A
 * browser sends hello (first, once), call, subscribe, credit and cancel; the host answers each request, sends event and
 * end, and refuses a frame itself with an error reply. Closing the socket closes the browser's link. Types only.
 */
import type { EndNotification, EventNotification, Hello, JsonObject, Result, SubscribeParams } from "./link.ts";

export type FapSocketPath = "/ws/fap";
/** This subset's version: a change a client cannot ignore raises it. */
export type FapWire = 1;

/** Why this PC has no agent link to offer right now. */
export type Unavailable = "bad_command" | "not_installed" | "runtime_missing" | "start_failed" | "link_serve_missing" | "hello_failed" | "link_version";

/**
 * 3: no shared link version (`data.versions`), the socket then closes. 101: no agent link here (`data.reason`), the
 * socket then closes. 102: a field or an op the socket does not take (`data.field` or `data.op`). 103: too many calls
 * or streams in flight (`data.limit`). 104: an answer larger than a frame may be (`data.bytes`).
 */
export type SocketErrorCode = 3 | 101 | 102 | 103 | 104;

/** The child's hello as this socket offers it: `ops` cut to the offered ones, `access` at most "operate" ("read" or "operate"). */
export interface SocketHello extends Omit<Hello, "access"> {
  readonly access: "read" | "operate";
  readonly wire: FapWire;
  readonly secrets?: boolean;
}

export interface SocketHelloRequest { readonly jsonrpc: "2.0"; readonly id: number; readonly method: "hello"; readonly params: { readonly versions: readonly [number, ...number[]] } }
export interface SocketCallRequest { readonly jsonrpc: "2.0"; readonly id: number; readonly method: "call"; readonly params: { readonly op: string; readonly params: JsonObject } }
export interface SocketSubscribeRequest { readonly jsonrpc: "2.0"; readonly id: number; readonly method: "subscribe"; readonly params: Omit<SubscribeParams, "signal" | "all_scope"> }

export interface SocketErrorData {
  readonly reason?: Unavailable;
  readonly field?: "env" | "env_given" | "all_scope";
  readonly op?: string;
  readonly limit?: "pending" | "subscriptions" | "bytes";
  readonly bytes?: number;
  readonly versions?: readonly number[];
  readonly detail?: string;
}

export type SocketReply =
  | { readonly jsonrpc: "2.0"; readonly id: number; readonly result: SocketHello | Result | { readonly sub: number }; readonly error?: never }
  | { readonly jsonrpc: "2.0"; readonly id: number; readonly error: { readonly code: SocketErrorCode; readonly message: string; readonly data?: SocketErrorData }; readonly result?: never };

export type HostSocketFrame = SocketReply | EventNotification | EndNotification;
