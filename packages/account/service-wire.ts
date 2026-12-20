import { accountLabel, accountOsOf, type AccountAsker } from "../protocol/account-asker.ts";
import type { AccountLimits } from "../protocol/protocol.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { isIsoTime, newRecordId } from "../crypto/account-records.ts";
import { isWssOrigin } from "../mux/relay-offer.ts";
import { GLOBAL_APP } from "../protocol/relay-regions.ts";
import { ACCOUNT_PROVIDERS, type AccountLock, type AccountProvider, type AccountSession, type AccountStore, type Doorbell } from "./store.ts";

/** How long a PC added to the account counts as new: its invitation lasts as long (myPcs.ts invitationEndsAt). */
export const NEW_PC_MS = 10 * 60_000;

/**
 * The account service this page signs in with, from `<meta name="ovis-account-service">`: an https
 * origin, or http on loopback for a local test. None, or one that is neither, and the page offers
 * no sign-in at all, so a build is never left with buttons for a service it cannot reach.
 */
export function accountServiceOf(document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null }): string | null {
  const content = document.querySelector('meta[name="ovis-account-service"]')?.getAttribute("content");
  if (!content) return null;
  let url: URL;
  try { url = new URL(content); } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  return url.protocol === "https:" || (url.protocol === "http:" && loopback) ? url.origin : null;
}

/**
 * The account service the hosted shell signs in with: the page's (accountServiceOf), but in a browser
 * only on app.ovis.sh. The service sends a browser back to `<origin>/` for that origin alone, so a
 * copy served anywhere else (the regional app beside a relay, a preview, a local test run) offers
 * no sign-in rather than one the service refuses; the phone app comes back through its own scheme.
 */
export function shellAccountServiceOf(document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null }, origin: string, nativeApp: boolean): string | null {
  return nativeApp || origin === GLOBAL_APP ? accountServiceOf(document) : null;
}

/**
 * The account service a PC's own page signs in with (GitHub's device flow, packages/account/deviceSignIn.ts),
 * from `<meta name="ovis-pc-account-service">`, which only the PC's server writes (server/static.ts):
 * an https origin, and only on a secure page, where WebCrypto works and no one on the network could
 * have rewritten the script that holds the sign-in. The hosted shell has its own meta and redirect.
 */
export function pcAccountServiceOf(document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null }, secure: boolean): string | null {
  const content = document.querySelector('meta[name="ovis-pc-account-service"]')?.getAttribute("content");
  if (!secure || !content) return null;
  // new URL in a try: an older WebView has no URL.canParse
  try {
    const url = new URL(content);
    return url.protocol === "https:" ? url.origin : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

export function accountProvidersOf(document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null }): AccountProvider[] {
  const named = new Set((document.querySelector('meta[name="ovis-account-providers"]')?.getAttribute("content") ?? "").split(",").map((name) => name.trim()));
  const offered = ACCOUNT_PROVIDERS.filter((provider) => named.has(provider));
  return offered.length > 0 ? offered : ["github"];
}

/** The refusals a sign-in again on this device answers: too old (more than ten minutes), or not this app's own. */
export const SIGN_IN_AGAIN_CODES: readonly string[] = ["session_not_fresh", "own_sign_in_required"];

export const DEVICE_PROVIDERS = ["github", "google"] as const;
export type DeviceProvider = (typeof DEVICE_PROVIDERS)[number];

export interface OfferedProviders {
  readonly providers: AccountProvider[];
  /** What the service's answer named, none included; null when it gave none to read (`providers` is then the build's) */
  readonly listed: AccountProvider[] | null;
  readonly device: DeviceProvider[];
  readonly page: DeviceProvider[];
  /** the service links a new sign-in that asks it by its verified email: only then does a device or link page start send `link` */
  readonly emailLink?: true;
}

export async function offeredProviders(service: string, fallback: readonly AccountProvider[], options: { fetch?: Fetch } = {}): Promise<OfferedProviders> {
  const before: OfferedProviders = { providers: [...fallback], listed: null, device: ["github"], page: [] };
  let body: unknown;
  try {
    const response = await (options.fetch ?? fetch)(new URL("/v1/providers", service));
    if (!response.ok) return before;
    body = await response.json();
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError) return before;
    throw error;
  }
  if (!isRecord(body) || !Array.isArray(body.providers) || !Array.isArray(body.device)) return before;
  const named = new Set<unknown>(body.providers);
  const providers = ACCOUNT_PROVIDERS.filter((provider) => named.has(provider));
  if (providers.length === 0) return { ...before, listed: [] };
  const device = new Set<unknown>(body.device);
  const page = new Set<unknown>(Array.isArray(body.device_page) ? body.device_page : []);
  return {
    providers,
    listed: providers,
    device: DEVICE_PROVIDERS.filter((provider) => device.has(provider) && named.has(provider)),
    page: DEVICE_PROVIDERS.filter((provider) => page.has(provider) && named.has(provider)),
    ...(body.email_link === true ? { emailLink: true } : {}),
  };
}

/** A refresh this long before the access token runs out, so a request never leaves with one about to. */
export const REFRESH_EARLY_MS = 60_000;

/**
 * The account service adds a PC for a sign-in from its last ten minutes, or an older one with a key proof (docs/relay.md,
 * "A PC with no screen"). Past this, under those ten minutes, an add proves this sign-in's key, so a press near the edge never
 * crosses it on its way, and neither does this device's clock running a little apart from the service's.
 */
export const PC_ADD_FRESH_MS = 9 * 60_000;

/** `key_proof` of an add: a challenge of POST /v1/pcs/challenge and this sign-in's key's signature (raw r then s, base64url). */
export interface PcAddProof { readonly challenge_id: string; readonly signature: string }

/**
 * `retryAfterMs`: the wait the answer's `retry-after` named (a 429's), or null without one. `reason`: the one word the
 * refusal adds to its code, where it has one, never its message.
 */
export class AccountServiceError extends Error {
  /** When a `403 method_settling` ends (ISO): the way in this sign-in used was just added, and may then reshape the account. */
  until: string | null = null;
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfterMs: number | null = null, readonly reason: string | null = null) {
    super(message);
    this.name = "AccountServiceError";
  }
}

/** The listing a request named is no longer the one waiting for it (account#57, #67): nothing was written, and the PCs are read again. */
export const listingChanged = (error: unknown): boolean => error instanceof AccountServiceError && error.status === 409 && error.code === "listing_changed";

/**
 * The access token's refresh failed before the request it was for went out: the service has not answered that
 * request, so its error is no refusal of it (a refused refresh that ends the sign-in is a SignedOutError instead).
 */
export class AccountRefreshError extends AccountServiceError {
  constructor(from: AccountServiceError) {
    super(from.status, from.code, from.message, from.retryAfterMs);
    this.name = "AccountRefreshError";
  }
}

/**
 * A request to the account service got no answer at all: the connection dropped under it, or the network was down or
 * changed. Any HTTP answer is an AccountServiceError (or a sign-out) instead. Still a TypeError, as fetch's own failure is.
 */
export class AccountServiceUnreachableError extends TypeError {
  constructor(options: { readonly cause: unknown }) {
    super("The account service could not be reached", options);
    this.name = "AccountServiceUnreachableError";
  }
}

/**
 * How a request is sent again (relay/networkRetry.ts): `sends` HTTP sends in all, the first included; `before` runs
 * immediately before each (its number, from 1), after any token refresh, and ends the request by throwing; `wait` runs
 * after a send that got no answer or a 429, and says whether the next goes.
 */
export interface SendAgain {
  readonly sends: number;
  readonly before: (send: number) => Promise<void>;
  readonly wait: (error: AccountServiceError | AccountServiceUnreachableError, sent: number) => Promise<boolean>;
}

/** The sign-in is gone (revoked, expired past refresh, or never made): the client is signed out. */
export class SignedOutError extends Error {
  readonly code = "signed_out";
  constructor() {
    super("Sign in to your account again");
    this.name = "SignedOutError";
  }
}

export const UNNAMED_DEVICE = "Device";

export interface JoinedAccount {
  readonly how: "email" | "fold";
  readonly at: string;
  readonly settlesAt: string;
  readonly methods: readonly AccountProvider[];
  readonly emailHint: string | null;
}

export interface Admission extends AccountAsker { readonly key: string; readonly label: string; readonly server_id: string; readonly at: string }

export interface DirectoryPc {
  readonly server_id: string;
  readonly label: string;
  readonly added_at: string;
  /** absent from an old service, which has no refresh route; null when the service sent one that is unusable */
  readonly listing_id?: string | null;
  /**
   * When the PC said it is bound by this listing's add (account#57, POST /v1/pc/complete): null while it is only listed or
   * admitted; absent from an older service, which does not tell.
   */
  readonly completed_at?: string | null;
  readonly invited_at?: string;
  readonly last_seen_at: string | null;
  /** the PC's relay key (X25519, 64 hex) and relay address for a device to open it. Older entries can omit both. */
  readonly public_key: string | null;
  readonly relay: string | null;
  /** When the PC was added in one press, or null. */
  readonly admitted_at: string | null;
  /**
   * PCL-1: listed by a device code (a PC's own sign-in), which anyone can type for any PC, and not confirmed by an app's own
   * sign-in since: only `listUnconfirmedPcs` returns such a row, and nothing opens or lists it as the account's.
   */
  readonly unconfirmed?: true;
  /**
   * On an unconfirmed PC, who asks (docs/relay.md, "A PC with no screen"): the system its listing said it runs and where
   * the account service saw that listing come from, each null when unknown. Absent from a service that does not say.
   */
  readonly asking?: AccountAsker;
  /** Until when an unconfirmed PC may be let in, by the account service's clock; null when no window applies; absent from a service that does not say. */
  readonly asking_until?: string | null;
}

export type Fetch = (input: Request | string | URL, init?: RequestInit) => Promise<Response>;

const SERVER_ID = /^[0-9a-f]{32}$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The service's error code only: its message is the service's text, which could echo a token, so it is never kept. */
export async function failure(response: Response): Promise<AccountServiceError> {
  let code = "http_error";
  let reason: string | null = null;
  let until: string | null = null;
  try {
    const body: unknown = await response.json();
    const error = isRecord(body) && isRecord(body.error) ? body.error : null;
    if (typeof error?.code === "string" && /^[a-z_]{1,40}$/.test(error.code)) code = error.code;
    if (typeof error?.reason === "string" && /^[a-z_]{1,40}$/.test(error.reason)) reason = error.reason;
    if (typeof error?.until === "string" && isIsoTime(error.until)) until = error.until;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const failed = new AccountServiceError(response.status, code, `The account service answered ${response.status} (${code})`, retryAfterMs(response.headers.get("retry-after")), reason);
  failed.until = until;
  return failed;
}

/** A `retry-after` in delay-seconds or as an HTTP date, in ms from now; null without one either reads. */
function retryAfterMs(header: string | null): number | null {
  if (header === null || header.trim() === "") return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : null;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

export function parseAccountLimits(value: unknown): AccountLimits | null {
  if (!isRecord(value)) return null;
  const { plan, pcs_max, pcs_used, data_cap_bytes, data_used_bytes, data_metering, until } = value;
  if (typeof plan !== "string" || plan.trim() === "") return null;
  if (typeof pcs_max !== "number" || !Number.isSafeInteger(pcs_max) || pcs_max < 0) return null;
  if (pcs_used !== undefined && pcs_used !== null && (typeof pcs_used !== "number" || !Number.isSafeInteger(pcs_used) || pcs_used < 0)) return null;
  if (data_cap_bytes !== undefined && data_cap_bytes !== null && (typeof data_cap_bytes !== "number" || !Number.isSafeInteger(data_cap_bytes) || data_cap_bytes < 0)) return null;
  if (data_used_bytes !== undefined && data_used_bytes !== null && (typeof data_used_bytes !== "number" || !Number.isSafeInteger(data_used_bytes) || data_used_bytes < 0)) return null;
  if (until !== undefined && until !== null && (typeof until !== "number" || !Number.isFinite(until))) return null;
  const metered = data_metering === undefined || data_metering === "on";
  return {
    plan: plan.trim().length > 32 ? `${plan.trim().slice(0, 31)}…` : plan.trim(),
    pcs_max,
    ...(typeof pcs_used === "number" ? { pcs_used } : {}),
    ...(typeof data_cap_bytes === "number" ? { data_cap_bytes } : {}),
    ...(metered && typeof data_used_bytes === "number" ? { data_used_bytes } : {}),
    ...(until !== undefined ? { until: until ?? null } : {}),
  };
}

export function parsePc(value: unknown): DirectoryPc | null {
  if (!isRecord(value) || typeof value.server_id !== "string" || !SERVER_ID.test(value.server_id)) return null;
  if (typeof value.label !== "string" || typeof value.added_at !== "string") return null;
  if (value.last_seen_at !== null && typeof value.last_seen_at !== "string") return null;
  const public_key = typeof value.public_key === "string" && /^[0-9a-f]{64}$/.test(value.public_key) ? value.public_key : null;
  const relay = typeof value.relay === "string" && isWssOrigin(value.relay) ? value.relay : null;
  const admitted_at = typeof value.admitted_at === "string" && !Number.isNaN(Date.parse(value.admitted_at)) ? value.admitted_at : null;
  const listing_id = "listing_id" in value ? (typeof value.listing_id === "string" && SERVER_ID.test(value.listing_id) ? value.listing_id : null) : undefined;
  const invited_at = typeof value.invited_at === "string" && !Number.isNaN(Date.parse(value.invited_at)) ? value.invited_at : undefined;
  const completed_at = "completed_at" in value ? (isIsoTime(value.completed_at) ? value.completed_at : null) : undefined;
  const asking_until = "asking_until" in value ? (typeof value.asking_until === "string" && !Number.isNaN(Date.parse(value.asking_until)) ? value.asking_until : null) : undefined;
  const last_seen_at = isIsoTime(value.last_seen_at) ? value.last_seen_at : null;
  return { server_id: value.server_id, label: value.label, added_at: value.added_at, last_seen_at, public_key, relay, admitted_at,
    ...(listing_id === undefined ? {} : { listing_id }), ...(completed_at === undefined ? {} : { completed_at }), ...(invited_at === undefined ? {} : { invited_at }),
    ...(value.unconfirmed === true ? { unconfirmed: true as const } : {}),
    ...(asking_until === undefined ? {} : { asking_until }), ...(askerOf(value) ?? {}) };
}

/** Who asks, as an unconfirmed PC's row names it: one plain line for a city, and only with a country; undefined when the row says nothing of it. */
function askerOf(value: Record<string, unknown>): { readonly asking: AccountAsker } | undefined {
  if (!("asking_os" in value || "asking_country" in value || "asking_city" in value)) return undefined;
  const country = typeof value.asking_country === "string" && /^[A-Z]{2}$/.test(value.asking_country) ? value.asking_country : null;
  const city = country !== null && typeof value.asking_city === "string" ? accountLabel(value.asking_city) : "";
  return { asking: { os: accountOsOf(value.asking_os), country, city: city === "" ? null : city } };
}

export function sessionOf(body: unknown, service: string, now: number): AccountSession {
  if (!isRecord(body)) throw new AccountServiceError(502, "invalid_answer", "The account service sent no sign-in");
  const { access_token, refresh_token, expires_in, account, provider } = body;
  if (typeof access_token !== "string" || access_token === "" || typeof refresh_token !== "string" || refresh_token === ""
    || typeof expires_in !== "number" || !(expires_in > 0) || typeof account !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(account)
    || !ACCOUNT_PROVIDERS.includes(provider as AccountProvider)) {
    throw new AccountServiceError(502, "invalid_answer", "The account service sent an incomplete sign-in");
  }
  return { service, account, provider: provider as AccountProvider, access_token, refresh_token, expires_at: now + expires_in * 1000, sign_in_id: newRecordId(), signed_in_at: now };
}

/** The id of a sign-in saved without one: a digest of the refresh token it was saved with, the same in every tab. */
export function signInIdOf(session: AccountSession): string {
  return session.sign_in_id ?? `saved-${bytesToHex(sha256(utf8ToBytes(session.refresh_token)).subarray(0, 16))}`;
}

export function sameSignIn(a: AccountSession, b: AccountSession): boolean {
  return a.refresh_token === b.refresh_token || (a.sign_in_id !== undefined && a.sign_in_id === b.sign_in_id);
}

/**
 * Whether `doorbell` is what this device put, or is putting, for `session`'s sign-in (account/doorbell.ts). Every write
 * that ends or replaces a stored sign-in takes it in the same write and removes it at the service with that sign-in's
 * token: the service keeps a subscription after its sign-in ends, and would ring the phone for it.
 */
export function holdsDoorbell(doorbell: Doorbell | undefined, session: AccountSession): boolean {
  return doorbell !== undefined && doorbell.sign_in_id === (signInIdOf(session));
}

/** DELETE /v1/push with `session`'s token: best effort, as its failure does not keep a sign-in. */
export async function deleteDoorbell(session: AccountSession, send: Fetch): Promise<void> {
  await send(new URL("/v1/push", session.service), { method: "DELETE", headers: { authorization: `Bearer ${session.access_token}` }, redirect: "error" }).catch(() => undefined);
}

/** `POST /v1/token`: a code, a refresh token or a native Apple token for a session; `bearer` redeems a linking sign-in. */
export async function requestToken(service: string, grant: Record<string, string>, options: { fetch?: Fetch | undefined; now?: () => number; bearer?: string } = {}): Promise<AccountSession> {
  const now = options.now ?? Date.now;
  const response = await (options.fetch ?? fetch)(new URL("/v1/token", service), {
    // a redirect target's answer is never this grant's (see AccountService's fetch)
    redirect: "error",
    method: "POST", headers: { "content-type": "application/json", ...(options.bearer === undefined ? {} : { authorization: `Bearer ${options.bearer}` }) }, body: JSON.stringify(grant),
  });
  if (!response.ok) throw await failure(response);
  return sessionOf(await response.json(), service, now());
}

export interface AccountServiceOptions {
  readonly store: AccountStore;
  readonly fetch?: Fetch | undefined;
  readonly now?: () => number;
  readonly lock?: AccountLock;
  readonly signIn?: AccountSession;
}

export interface SignInSnapshot {
  readonly generation: string;
  readonly session: AccountSession;
}
