/**
 * The parts of the account mailbox (mailbox.ts) that sit outside AccountMailbox: the account service's refusal, the
 * timings, the service address, and the helpers that read mailbox answers and the records kept on disk.
 */
import { readFileSync } from "node:fs";
import { accountServiceOff, DEFAULT_ACCOUNT_SERVICE } from "../../../packages/protocol/web-policy.ts";
import { isAccountKeyEncoding, isIsoTime } from "../../../packages/crypto/account-records.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import type { RelayIdentity } from "../relay/identity.ts";
import type { UsedReport } from "../../../packages/protocol/account-snapshot.ts";
import type { SnapshotPorts } from "./snapshot-read.ts";
import type { RecordOutcome } from "./records.ts";

/** The account service refused a PC route: its status and error code, when it named one. */
export class AccountServiceRefusal extends Error {
  /**
   * `retryAfter`: the seconds the service asks to wait (its `retry-after`), or null when it names none. `accountGone`: the
   * account named no longer exists (deleted, or folded into another), which a `not_listed` says apart from a removal.
   */
  constructor(readonly status: number, readonly code: string | null, readonly path: string, readonly retryAfter: number | null = null, readonly accountGone = false) {
    super(`The account service answered ${status} to ${path}`);
    this.name = "AccountServiceRefusal";
  }
}

/** A refusal of `path` from the service's JSON problem envelope, including a listed PC's `step2_off` refusal. */
export async function refusalOf(response: Response, path: string): Promise<AccountServiceRefusal> {
  const delayMs = retryAfterDelayMs(response.headers.get("retry-after"));
  const retryAfter = delayMs === null ? null : Math.ceil(delayMs / 1000);
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (error instanceof Error) return new AccountServiceRefusal(response.status, null, path, retryAfter);
    throw error;
  }
  const problem = typeof body === "object" && body !== null && "error" in body && typeof body.error === "object" && body.error !== null ? body.error : null;
  const code = problem !== null && "code" in problem && typeof problem.code === "string" ? problem.code : null;
  return new AccountServiceRefusal(response.status, code, path, retryAfter, problem !== null && "account_gone" in problem && problem.account_gone === true);
}

export const MAILBOX_PULL_MS = 5 * 60_000;
/** How old an admission may be for the PC to take an account join outside the pairing window. */
export const ADMISSION_TTL_MS = 10 * 60_000;
/** The least time between two pulls a join that missed asks for. */
export const ASKED_PULL_MS = 10_000;
/** The least time between pulls for the same refused sign-in ID, once one read the mailbox. */
export const SIGN_IN_PULL_MS = 60_000;
/** Minimum spacing between refused-sign-in reads, regardless of how many unproved IDs ask. */
export const SIGN_IN_PULL_GAP_MS = 4_000;
export const SIGN_IN_WAIT_MS = 5_000;
/** Optional per-ID suppression after a successful read. A full cache never keeps a new ID from sharing a read. */
export const SIGN_IN_IDS_MAX = 128;
/** The least time between two reads of an account's admissions for links (vouch): a 429 may name a longer one. */
export const VOUCH_READ_GAP_MS = ASKED_PULL_MS;
/** How long one such read has for its two calls together. */
export const VOUCH_READ_MS = 5_000;
/**
 * The longest wait a 429 or 503 of the account service holds this PC's reads back, whatever its `Retry-After` names: one
 * answer never shuts QR adds, sign-ins or the periodic pull (and the removals it brings) for long.
 */
export const SERVICE_RETRY_MAX_MS = 60_000;

/**
 * The account service's word on a link's key (AccountMailbox.vouch): whether it holds an admission for it, or that it
 * could not be asked in time, and in how many seconds this PC may ask again.
 */
export type Vouch = { readonly vouched: boolean } | { readonly unavailable: true; readonly retryAfter: number };

export interface VouchWaiter {
  readonly account: string;
  readonly key: string;
  readonly firstLink: boolean;
  readonly arrivedAt: number;
  readonly answer: (vouch: Vouch) => void;
}

export interface SignInBatch {
  readonly account: string;
  until: number;
  readonly done: Promise<void>;
  readonly finish: (read: boolean) => void;
  holdUntil: number;
  cancel?: (() => void) | undefined;
  startedAt?: number;
}

/** `Retry-After` in whole seconds, as the account service sends it; null for none or another form. */
export function retryAfterSeconds(value: string | null): number | null {
  return value !== null && /^\d{1,9}$/.test(value.trim()) ? Number(value.trim()) : null;
}

/**
 * `Retry-After` delay in milliseconds (integer seconds or an HTTP date), capped at `SERVICE_RETRY_MAX_MS`;
 * `null` when absent, unparseable, or not in the future.
 */
export function retryAfterDelayMs(value: string | null, now = Date.now()): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  let ms: number;
  if (/^[+-]?\d+$/.test(trimmed)) {
    if (trimmed.startsWith("-")) return null;
    ms = Number(trimmed) * 1000;
  } else {
    const at = Date.parse(trimmed);
    if (!Number.isFinite(at)) return null;
    ms = at - now;
  }
  if (!(ms > 0)) return null;
  return Math.min(ms, SERVICE_RETRY_MAX_MS);
}

/** The well-formed keys of a list of admissions in a mailbox answer. */
export function admissionKeys(value: unknown): Set<string> {
  const keys = new Set<string>();
  if (!Array.isArray(value)) return keys;
  for (const entry of value) {
    const key = typeof entry === "object" && entry !== null ? (entry as { key?: unknown }).key : undefined;
    if (isAccountKeyEncoding(key)) keys.add(key);
  }
  return keys;
}

export function scope(account: string, serverId: string, key: string): string {
  return `${account}\0${serverId}\0${key}`;
}
export const MAX_PAGES = 20;

export class AccountServiceOff extends Error {
  constructor() {
    super("The account service is turned off (OVIS_ACCOUNT_SERVICE_URL=off)");
    this.name = "AccountServiceOff";
  }
}

export function passAccountService(value?: string): string | Error | undefined {
  try { return accountServiceUrl(value); } catch (error) {
    if (error instanceof AccountServiceOff) return undefined;
    return error instanceof Error ? error : new Error(String(error));
  }
}

export function accountServiceUrl(value = process.env["OVIS_ACCOUNT_SERVICE_URL"] ?? DEFAULT_ACCOUNT_SERVICE): string {
  if (accountServiceOff(value)) throw new AccountServiceOff();
  const url = new URL(value);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new Error("The account service must be https");
  return url.origin;
}

/**
 * Records that wait, across pulls (and restarts), until they apply: a remove whose signer is not a
 * member yet, and an add held back by the enrollment barrier or a waiting remove. At this many every
 * add waits too, and a page that would pass it is not acknowledged.
 */
export const PENDING_MAX = 1000;

const WAITING = new Set(["signer_not_member", "enrolling", "removal_pending"]);

export const waits = (outcome: RecordOutcome | undefined): boolean => outcome?.outcome === "refused" && WAITING.has(outcome.code);

/** Null for a file that exists and will not parse: it is not an empty queue (it may hold the removes that gate adds). */
export function readPending(path: string | undefined): unknown[] | null {
  if (!path) return [];
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
  return Array.isArray(value) ? value.filter(record => removedKey(record) !== null) : null;
}

export function removedKey(record: unknown): string | null {
  if (typeof record !== "object" || record === null) return null;
  const { kind, key } = record as { kind?: unknown; key?: unknown };
  return kind === "remove" && typeof key === "string" ? key : null;
}

export function isAllow(value: unknown): boolean {
  return typeof value === "object" && value !== null && "kind" in value && value.kind === "allow";
}

export const LISTING_ID = /^[0-9a-f]{32}$/;
export type CompletionScope = { readonly account: string; readonly listing_id: string };

/** How long one positive answer for this PC's listing lets its account's devices in without asking again. */
export const LISTING_CONFIRMED_MS = 60_000;
/** The longest a pull skips the whole read while the service's `snapshot_version` stays the same: past it, a pull reads anyway. */
export const SNAPSHOT_RECHECK_MS = 60 * 60_000;
const SNAPSHOT_VERSION = /^[0-9a-f]{32}$/;

/** A mailbox answer's `snapshot_version`; undefined when it names none, as a service from before the field. */
export function snapshotVersion(mailbox: Record<string, unknown>): string | undefined {
  const version = mailbox.snapshot_version;
  return typeof version === "string" && SNAPSHOT_VERSION.test(version) ? version : undefined;
}

/** The listing a mailbox answer names for this PC: null for none the account confirms, undefined when it does not say. */
export function namedListing(mailbox: Record<string, unknown> | null): string | null | undefined {
  const listing = mailbox?.listing_id;
  return typeof listing === "string" && LISTING_ID.test(listing) ? listing : listing === null ? null : undefined;
}

/**
 * Whether a mailbox answer says the listing it names stands on a one-press admission this PC took; undefined when it
 * does not say, as a service from before the field.
 */
export function listingAdmitted(mailbox: Record<string, unknown> | null): boolean | undefined {
  const said = mailbox?.listing_admitted;
  return typeof said === "boolean" ? said : undefined;
}

/** A completion the service took: its answer names when, as the service writes a time. */
export function completed(answer: Record<string, unknown> | null): boolean {
  return isIsoTime(answer?.completed_at);
}

export function listingChanged(error: unknown): boolean {
  return error instanceof AccountServiceRefusal && error.path === "/v1/pc/complete" && error.status === 409 && error.code === "listing_changed";
}

/** The completion receipt kept on disk. What an Ovis that followed a signed list owed for its join by the list is no receipt. */
export function readCompletion(path: string | undefined): CompletionScope | null {
  if (!path) return null;
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as Partial<Record<keyof CompletionScope, unknown>> | null;
    if (kept === null || typeof kept !== "object" || typeof kept.account !== "string") return null;
    return typeof kept.listing_id === "string" && LISTING_ID.test(kept.listing_id) ? { account: kept.account, listing_id: kept.listing_id } : null;
  } catch { return null; }
}

export interface AccountMailboxOptions {
  readonly pendingPath?: string;
  /** where a bound add's completion receipt waits until the account service has it (complete) */
  readonly completionPath?: string;
  readonly devices: DeviceStore;
  readonly identity: () => RelayIdentity | undefined;
  readonly service: string | Error;
  readonly fetch?: (request: Request) => Promise<Response>;
  /**
   * The account's whole snapshot read (Step 2, S2-24), run after each pull: the account it reads and the ports that
   * apply it, or null for none now. The server gives it only while OVIS_ACCOUNT_OPENS_ALL is on.
   */
  readonly snapshot?: { account(): string | null; ports(): SnapshotPorts | null; used?(): UsedReport };
}
