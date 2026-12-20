import type { HeaderList } from "../../../packages/mux/relay-mux.ts";
import { REQUEST_HEADERS } from "../../../packages/mux/relay-mux.ts";
import { jsonResponse } from "../platform/http.ts";
import { RELAY_ORIGIN } from "./clock.ts";

/** How long a sign-in waits for the account service's word on this PC's listing: with a refused sign-in's pull before it, still inside the device's ADMISSION_MS. */
export const LISTING_WAIT_MS = 4_000;
/** Records per direction under one key, for a device that offered E2EE_REKEY. */
export const REKEY_EVERY = 65_536;
export const SOURCE_LIMIT = 3 * 1024 * 1024;
export const SESSION_LIMIT = 32 * 1024 * 1024;

/** Shared by HTTP and the WebSocket adapter; client identity headers never become Request headers. */
export function relayHeaders(list: HeaderList): Headers {
  const headers = new Headers();
  const allowed: readonly string[] = REQUEST_HEADERS;
  for (const [name, value] of list) if (allowed.includes(name)) headers.append(name, value);
  headers.set("origin", RELAY_ORIGIN);
  headers.set("sec-fetch-site", "same-origin");
  headers.set("accept-encoding", "identity");
  return headers;
}

/**
 * The calls a device may make while it waits to link (it paired with a code made for a PC in no account and
 * has not linked; docs/account.md): reading its own account status and sending its link. This is the whole list.
 * Whatever is not one of the two is refused before any route runs, a path that exists nowhere included.
 */
export function linkStep(request: Request): boolean {
  const { pathname } = new URL(request.url);
  return (request.method === "GET" && pathname === "/api/account/status") || (request.method === "POST" && pathname === "/api/account/link");
}

/**
 * How long a session waits for the answers already on their way once its device went before it linked
 * (RelaySession.leave); after that it ends without them.
 */
export const LEAVING_MS = 5_000;

/** What a device that waits to link is answered for everything else. */
export function linkRequired(): Response {
  return jsonResponse({ error: { code: "link_required", message: "This device paired with a code that adds this PC to an Ovis account. It gets nothing here until it has linked itself into an account: sign in on it, then scan the code again." } }, 403, { "cache-control": "no-store" });
}
