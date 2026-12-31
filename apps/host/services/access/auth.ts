/**
 * Optional shared-token gate for Ovis.
 *
 * There is no user database here: the token is the whole authorization decision,
 * and whoever holds it can type into live terminals. Hence constant-time compares
 * (a length-leaking `===` is enough to guess a token over a LAN), an HttpOnly +
 * SameSite=Strict cookie so page JavaScript can never read it back, and a `Secure`
 * flag whenever the request arrived over TLS or through a TLS-terminating proxy.
 *
 * An empty token disables this gate; server/access.ts then decides by where a request comes
 * from, what Tailscale says about it, and whether it holds a paired device's cookie (the
 * helpers for that cookie live here too), and index.ts warns when a public bind address is
 * combined with neither.
 */
import { remember } from "../../platform/remember.ts";
import { timingSafeEqual } from "node:crypto";
import type { AccessRefusal } from "../../../../packages/protocol/access.ts";
import { EXTENSION_PATH } from "../../../../packages/protocol/browser-control.ts";

import { isLoopbackAddress } from "./access.ts";
import { PAGE_MEDIA_ROUTE } from "../files/file-view.ts";
import { badRequest, jsonResponse } from "../../platform/http.ts";

export const TOKEN_COOKIE = "ovis_token";
/** a paired device's own credential; the same flags as the token cookie */
export const DEVICE_COOKIE = "ovis_device";

/** So many values of the token cookie are compared: a request counts as one guess (presentedToken), so it may not bring many. */
const TOKEN_COOKIES_MAX = 8;

/** The first values of the token cookie a request carries (cookieValues). */
export function tokenCookies(request: Request): string[] {
  return cookieValues(request, TOKEN_COOKIE).slice(0, TOKEN_COOKIES_MAX);
}

/** The values of the paired device's cookie a request carries (cookieValues). */
export function deviceCookies(request: Request): string[] {
  return cookieValues(request, DEVICE_COOKIE);
}

function clearCookie(name: string): string {
  return `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

export const COOKIE_MAX_AGE_SECONDS = 31536000;

/**
 * Guessing budgets, per client address. A token is meant to be a long random string, but an
 * owner who picked a short one would otherwise be guessable without bound, so a run of wrong
 * tokens costs the address a wait that doubles with every further failure. The comparison
 * itself stays constant-time; this only makes it expensive to keep asking.
 *
 * There are two budgets per address: one for POST /api/auth (the sign-in form) and one for a
 * token presented with any other request (`Authorization: Bearer` or the token cookie). Every
 * page load and poll of a browser holding a stale cookie spends the second; keeping them apart
 * means that never stops its owner from signing in with the right token, and a right sign-in
 * spends both waits.
 */
const AUTH_FAILURE_BUDGET = 5;
const AUTH_BACKOFF_MS = 1_000;
const AUTH_BACKOFF_MAX_MS = 60_000;
export const AUTH_CLIENTS_MAX = 1024;
const authAttempts = new Map<string, { failures: number; until: number }>();
const BEARER_PREFIX = "bearer ";
const DEVICE_PREFIX = "device ";
const encoder = new TextEncoder();

/** Malformed pairs are skipped: a junk cookie from another app must not deny the user. */
export function parseCookies(header: string | null): [name: string, value: string][] {
  const cookies: [string, string][] = [];
  if (!header) return cookies;
  for (const pair of header.split(";")) {
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    if (!name) continue;
    try {
      cookies.push([name, decodeURIComponent(pair.slice(separator + 1).trim())]);
    } catch (error) {
      if (error instanceof URIError) continue;
      throw error;
    }
  }
  return cookies;
}

/**
 * Every value a request carries under one cookie name. A page on another port of this host, or on a sibling subdomain,
 * cannot read or replace this app's cookie, but it can set one of the same name with a `Domain`, and the browser sends
 * both. One that is not ours must not hide ours, so a credential is looked for in all of them.
 */
export function cookieValues(request: Request, name: string): string[] {
  return parseCookies(request.headers.get("cookie")).flatMap(([own, value]) => own === name ? [value] : []);
}

function matches(candidate: string, token: string): boolean {
  const left = encoder.encode(candidate);
  const right = encoder.encode(token);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function isAuthenticated(request: Request, token: string): boolean {
  if (token === "") return true;
  if (tokenCookies(request).some((cookie) => matches(cookie, token))) return true;
  return bearerMatches(request, token);
}

/**
 * A paired device's own token sent as `Authorization: Device <token>`, in place of its cookie: a
 * script that paired for its token in JSON (#2744). Matched exactly as the cookie is, so the same
 * role, last-seen and revocation hold; it is never the shared token.
 */
export function deviceAuthorizationValue(request: Request): string | undefined {
  const authorization = request.headers.get("authorization") ?? "";
  if (authorization.slice(0, DEVICE_PREFIX.length).toLowerCase() !== DEVICE_PREFIX) return undefined;
  return authorization.slice(DEVICE_PREFIX.length) || undefined;
}

/** The token came in an `Authorization` header: a proxy or a script sends it with every request, so signing out cannot take it away. */
export function bearerMatches(request: Request, token: string): boolean {
  if (token === "") return false;
  const authorization = request.headers.get("authorization") ?? "";
  if (authorization.slice(0, BEARER_PREFIX.length).toLowerCase() !== BEARER_PREFIX) return false;
  return matches(authorization.slice(BEARER_PREFIX.length), token);
}

/** The path in the new Ovis's own API (next/), of this PC or, behind `/pc/:id`, of another one it passes requests on to. null: none of it. */
export const nextPath = (pathname: string): string | null => /^(?:\/pc\/[^/]+)?(\/v1\/.*)$/.exec(pathname)?.[1] ?? null;

/** No caller reaches it without signing in. */
export const isNextApi = (pathname: string): boolean => nextPath(pathname) !== null;

/** /api/health, /api/auth and /api/devices/pair stay open so a client can discover the gate and pass it. */
export function requiresAuth(pathname: string): boolean {
  if (pathname === "/ws") return true;
  if (!pathname.startsWith("/api/")) return isNextApi(pathname);
  // a rendered page's media address is its own credential, kept to the client that rendered it for a fixed time
  // (file-page.ts): the page has no origin and sends no cookie
  if (PAGE_MEDIA_ROUTE.test(pathname)) return false;
  // a Chrome that a person has connected shows a key of its own there, and gets nothing of this PC (own-bridge.ts)
  return pathname !== "/api/health" && pathname !== "/api/auth" && pathname !== "/api/devices/pair" && pathname !== EXTENSION_PATH;
}

/** `why`: with `strict`, what this PC cannot read, said to its own window alone (it may name a folder of this PC). */
export function unauthorizedJson(reason: AccessRefusal = "token_required", why?: string | null): Response {
  if (reason === "other_user") return jsonResponse({ error: { code: "other_user", message: "this PC belongs to another Tailscale user" } }, 403);
  if (reason === "locked") return jsonResponse({ error: { code: "locked", message: "This PC is locked: only devices approved on its own screen can open it" } }, 403);
  if (reason === "strict") return jsonResponse({ error: { code: "strict", message: "This PC cannot read its safety log: open it on its own screen, or run ovis recover there", ...(why ? { reason: why } : {}) } }, 403);
  return jsonResponse({ error: { code: "unauthorized", message: reason === "pairing_required" ? "pair this device, or use the token" : "token required" } }, 401);
}

export function isSecureRequest(request: Request): boolean {
  if (request.headers.get("x-forwarded-proto") === "https") return true;
  return new URL(request.url).protocol === "https:";
}

function sessionCookie(token: string, secure: boolean): string {
  const attributes = `Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE_SECONDS}`;
  return `${TOKEN_COOKIE}=${encodeURIComponent(token)}; ${attributes}${secure ? "; Secure" : ""}`;
}

export function deviceCookie(token: string, secure: boolean): string {
  return `${DEVICE_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
}

/** The Set-Cookie that drops a browser's device cookie: signing out, or revoking every device (its own included). */
export const DEVICE_COOKIE_CLEARED = clearCookie(DEVICE_COOKIE);

export function noContent(...setCookies: string[]): Response {
  const headers = new Headers();
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 204, headers });
}

/**
 * How long `client` still has to wait, in whole seconds, or 0. An address with no address
 * to remember (a unix socket, a proxy that hid it) is never held back: the budget is there
 * to make guessing expensive, not to lock anyone out.
 */
function authWaitLeft(key: string): number {
  const entry = authAttempts.get(key);
  const left = entry === undefined ? 0 : entry.until - Date.now();
  return left <= 0 ? 0 : Math.ceil(left / 1000);
}

/**
 * The address a budget is kept for. A proxy on this PC (`tailscale serve`, a local reverse
 * proxy) is the peer of every request it forwards, so without this every visitor would share
 * the one 127.0.0.1 budget and five wrong tries from anyone would lock the owner out. Such a
 * proxy appends the address it saw to X-Forwarded-For, so the last entry is its word; earlier
 * entries are whatever the client sent. A peer that is not loopback is never taken on its word.
 * A forwarded address is named `<address> via <peer>`: see `budgets`.
 */
export function authClient(peer: string | null, headers: Headers): string | null {
  if (peer === null || !isLoopbackAddress(peer)) return peer;
  const forwarded = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded ? `${forwarded} via ${peer}` : peer;
}

type Channel = "sign-in" | "presented";

/**
 * What every visitor through one proxy shares: at most SHARED_FAILURES wrong tokens in any
 * SHARED_WINDOW_MS, so a client that writes its own X-Forwarded-For (a direct local connection,
 * a plain TCP tunnel) gets a fresh own budget per guess but no fresh share. It is a window, not
 * a run: a browser left polling with an old cookie (one failure a minute once its own wait is at
 * its cap) never fills it, and it empties on its own. Full, it holds back only addresses that
 * have not got in lately (`admitted`), so the owner's devices keep working through an attack.
 */
const SHARED_FAILURES = AUTH_FAILURE_BUDGET * 10;
const SHARED_WINDOW_MS = 10 * 60_000;
const sharedFailures = new Map<string, number[]>();
export function sharedFailuresSize(): number {
  return sharedFailures.size;
}
/** addresses that presented the right token, and when: the shared hold passes them */
const ADMITTED_FOR_MS = 30 * 24 * 60 * 60_000;
const admitted = new Map<string, number>();

/**
 * The proxy a forwarded address came through. The forwarded part is whatever the client wrote,
 * ` via ` included, so the peer is read from the end: it is this socket's address, which never
 * holds a space.
 */
function sharedKey(channel: Channel, client: string | null): string | null {
  const via = client?.lastIndexOf(" via ") ?? -1;
  return client === null || via < 0 ? null : `${channel} via ${client.slice(via + " via ".length)}`;
}

function sharedWaitLeft(channel: Channel, client: string | null): number {
  const key = sharedKey(channel, client);
  if (key === null) return 0;
  const at = admitted.get(client!);
  if (at !== undefined && Date.now() - at < ADMITTED_FOR_MS) return 0;
  const recent = (sharedFailures.get(key) ?? []).filter((time) => Date.now() - time < SHARED_WINDOW_MS);
  if (recent.length < SHARED_FAILURES) return 0;
  return Math.ceil((recent[recent.length - SHARED_FAILURES]! + SHARED_WINDOW_MS - Date.now()) / 1000);
}

/** An unknown address (a unix socket) has no budget: it is there to make guessing expensive, not to lock anyone out. */
function waitLeft(channel: Channel, client: string | null): number {
  if (client === null) return 0;
  return Math.max(authWaitLeft(`${channel} ${client}`), sharedWaitLeft(channel, client));
}

function recordFailure(channel: Channel, client: string | null): void {
  if (client === null) return;
  recordAuthFailure(`${channel} ${client}`, AUTH_FAILURE_BUDGET);
  const key = sharedKey(channel, client);
  if (key === null) return;
  const recent = (sharedFailures.get(key) ?? []).filter((time) => Date.now() - time < SHARED_WINDOW_MS);
  recent.push(Date.now());
  // re-inserted, so a full map evicts the proxy that failed longest ago, never one failing now
  sharedFailures.delete(key);
  sharedFailures.set(key, recent.slice(-SHARED_FAILURES));
  trimSharedFailures();
}

/** The shared proxy budgets cannot retain more distinct addresses than the per-client budgets. */
function trimSharedFailures(): void {
  for (const [address, failures] of sharedFailures) {
    if (failures.every((time) => Date.now() - time >= SHARED_WINDOW_MS)) sharedFailures.delete(address);
  }
  if (sharedFailures.size <= AUTH_CLIENTS_MAX) return;
  while (sharedFailures.size > AUTH_CLIENTS_MAX) sharedFailures.delete(sharedFailures.keys().next().value!);
}

/** The right token from `client`: its own waits are spent, and the shared hold passes it from now on. */
function admit(client: string | null): void {
  if (client === null) return;
  for (const channel of ["sign-in", "presented"] as const) authAttempts.delete(`${channel} ${client}`);
  remember(admitted, client, Date.now(), AUTH_CLIENTS_MAX);
}

/**
 * What the token presented with a request (Bearer or cookie) says: nothing presented, the
 * right token, a wrong one, or `held` while the address is inside its wait, when it is not
 * compared at all, so a guess made during the wait learns nothing.
 */
export function presentedToken(request: Request, token: string, client: string | null): "none" | "match" | "wrong" | "held" {
  if (token === "") return "none";
  const authorization = request.headers.get("authorization") ?? "";
  const bearer = authorization.slice(0, BEARER_PREFIX.length).toLowerCase() === BEARER_PREFIX;
  if (!bearer && tokenCookies(request).length === 0) return "none";
  if (waitLeft("presented", client) > 0) return "held";
  if (!isAuthenticated(request, token)) return "wrong";
  admit(client);
  return "match";
}

/**
 * Counts a wrong token presented with a request. Call it in the same synchronous step as
 * `presentedToken`: an await between them lets concurrent guesses all pass the check.
 */
export function recordPresentedTokenFailure(client: string | null): void {
  recordFailure("presented", client);
}

/** The answer to a request whose Bearer token was not compared because its address is waiting. */
export function presentedTokenHeld(client: string | null): Response {
  return tooManyAttempts(waitLeft("presented", client));
}

function tooManyAttempts(wait: number): Response {
  return jsonResponse({ error: { code: "too_many_attempts", message: `too many wrong tokens: wait ${wait}s` } }, 429, { "retry-after": String(wait) });
}

function recordAuthFailure(client: string, budget: number): void {
  const failures = (authAttempts.get(client)?.failures ?? 0) + 1;
  // the budget is spent first: the failures under it cost nothing but the answer they got
  const wait = failures < budget ? 0 : Math.min(AUTH_BACKOFF_MS * 2 ** (failures - budget), AUTH_BACKOFF_MAX_MS);
  authAttempts.set(client, { failures, until: wait === 0 ? 0 : Date.now() + wait });
  if (authAttempts.size <= AUTH_CLIENTS_MAX) return;
  for (const [address, entry] of authAttempts) {
    if (authAttempts.size <= AUTH_CLIENTS_MAX / 2) return;
    if (entry.until !== 0 && entry.until > Date.now()) continue;
    authAttempts.delete(address);
  }
  while (authAttempts.size > AUTH_CLIENTS_MAX) authAttempts.delete(authAttempts.keys().next().value!);
}

export function forgetAuthAttempts(): void {
  authAttempts.clear();
  sharedFailures.clear();
  admitted.clear();
}

export async function handleAuthRequest(request: Request, token: string, client: string | null = null): Promise<Response> {
  if (request.method === "DELETE") {
    // signing out drops both credentials this browser may hold
    return noContent(clearCookie(TOKEN_COOKIE), clearCookie(DEVICE_COOKIE));
  }
  if (request.method !== "POST") return badRequest("method_not_allowed", "use POST or DELETE");
  if (token === "") return noContent();
  const wait = waitLeft("sign-in", client);
  if (wait > 0) return tooManyAttempts(wait);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return badRequest("invalid_json", "request body must be JSON");
  }
  if (typeof payload !== "object" || payload === null || !("token" in payload)) {
    return badRequest("missing_token", "token is required");
  }
  const offered = payload.token;
  if (typeof offered !== "string") return badRequest("missing_token", "token is required");
  // read again after the await: concurrent guesses all passed the check above before any failed
  const waitNow = waitLeft("sign-in", client);
  if (waitNow > 0) return tooManyAttempts(waitNow);
  if (!matches(offered, token)) {
    recordFailure("sign-in", client);
    return jsonResponse({ error: { code: "invalid_token", message: "token does not match" } }, 401);
  }
  // the right token, typed in: both waits are spent, a stale cookie's included
  admit(client);
  return noContent(sessionCookie(token, isSecureRequest(request)));
}
