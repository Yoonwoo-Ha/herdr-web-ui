import type { FapSocketPath } from "../../../../../packages/fap-link/socket.ts";
import {
  FAP_WIRE,
  LinkUnavailableError,
  OvisError,
  StreamEndedError,
  createAgentsApi,
  createFapLink,
  createOvisClient,
  fapSocketPath,
  isOvisError,
  type AgentsApi,
  type CancelEntityKind,
  type CreateFapLinkOptions,
  type FapLink,
  type LinkUnavailable,
  type OvisClient,
  type OvisTransport,
  type ThreadHandle,
} from "../../../../../packages/sdk/index.ts";
import { createWebOvisTransport } from "../api-request-id.ts";
import { getTransport, type Transport, type WebSocketLike } from "../transport.ts";

/** This app's version of the /ws/fap subset; a host that answers a higher one asks for an app update. */
export const WIRE = FAP_WIRE;

export {
  LinkUnavailableError,
  OvisError,
  StreamEndedError,
  createAgentsApi,
  createFapLink,
  createOvisClient,
  fapSocketPath,
  isOvisError,
};

export type {
  AgentsApi,
  CancelEntityKind,
  CreateFapLinkOptions,
  FapLink,
  FapSocketPath,
  LinkUnavailable,
  OvisClient,
  OvisTransport,
  ThreadHandle,
};

/**
 * The agent link over one local `/ws/fap` socket, opened by `open` (the page's transport, so it rides the relay when
 * the page does). Delegates to `@ovis/sdk`'s `createFapLink`, implementing the `packages/fap-link` contract with
 * 64/32 stream credit flow control, abortable `hello(signal)`, and V2 vocabulary preference.
 */
export function socketLink(
  open: (path: FapSocketPath) => WebSocketLike,
  options?: CreateFapLinkOptions,
): FapLink {
  return createFapLink(open, options);
}

/**
 * Creates a portable `@ovis/sdk` `OvisClient` backed by the browser page's active `Transport`.
 */
export function createWebOvisClient(transport: Transport = getTransport()): OvisClient {
  return createOvisClient({ transport: createWebOvisTransport(transport) });
}
