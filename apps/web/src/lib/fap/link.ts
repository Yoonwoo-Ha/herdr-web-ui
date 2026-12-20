import type { FapSocketPath } from "../../../../../packages/fap-link/socket.ts";
import {
  createAgentsApi,
  type AgentsApi,
  type CancelEntityKind,
  type ThreadHandle,
} from "../../../../../packages/sdk/agents.ts";
import { createOvisClient, type OvisClient } from "../../../../../packages/sdk/client.ts";
import { OvisError, isOvisError } from "../../../../../packages/sdk/errors.ts";
import {
  LinkUnavailableError,
  StreamEndedError,
  createFapLink,
  fapSocketPath,
  type CreateFapLinkOptions,
  type FapLink,
  type LinkUnavailable,
} from "../../../../../packages/sdk/fap-client.ts";
import type { LiveSession } from "../../../../../packages/sdk/sessions.ts";
import type { OvisTransport } from "../../../../../packages/sdk/transport.ts";
import { createWebOvisTransport } from "../api-request-id.ts";
import { getTransport, type Transport, type WebSocketLike } from "../transport.ts";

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
  LiveSession,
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
