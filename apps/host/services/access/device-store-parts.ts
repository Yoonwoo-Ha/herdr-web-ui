/**
 * DeviceStore's types, constants and small helpers (devices.ts): the store's state shape, the pending code and its
 * waiting rows, browser stream keys, and the tombstone and legacy-pairing reads the store makes.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { RevokeAllIntent } from "../../account/revoke-all-intent.ts";
import { isIsoTime } from "../../../../packages/crypto/account-records.ts";
import type { DeviceKind } from "../../../../packages/protocol/access.ts";
import { type AccountPairingState, type AccountPairingTurnedAway, type DeviceRole, STREAM_COOKIE_PREFIX } from "../../../../packages/protocol/protocol.ts";
import type { MuxClock } from "../../../../packages/mux/relay-mux-engine.ts";
import { COOKIE_MAX_AGE_SECONDS, parseCookies } from "./auth.ts";
import { type AccountTombstone, type BeforeMove, type JoinedBy, parseTombstones, type StoredDevice } from "./device-registry.ts";

/** A clock that only moves forward, never the PC's wall clock: what a waiting row's time is counted on (DeviceStore.useClock). */
export const MONOTONIC: MuxClock = {
  now: () => performance.now(),
  setTimeout: (callback, milliseconds) => {
    const timer = setTimeout(callback, milliseconds);
    // a bound that is still running never keeps a stopping server alive
    timer.unref();
    return () => clearTimeout(timer);
  },
};

export type KeptOut = "closed" | "untrusted" | "account_hold" | "revoked";
export type KeyRemovedCause = "revoke" | "remove" | "block" | "revoke_all";

/** The marks of a member something other than the device itself vouched for: every other mark is its own word. */
export const VOUCHED: ReadonlySet<unknown> = new Set<JoinedBy>(["code", "service"]);

/** Relay pairing failures are counted per path; LAN HTTPS codes are counted apart so LAN guessing cannot pause relay pairing. */
export type PairingPath = "code";
export type PairingFailurePath = PairingPath | "lan";

interface UnconfirmedFirstPair {
  device: StoredDevice;
  expires: number;
  origin: readonly string[];
}

/** The DeviceStore's mutable state, one object the store owns and hands to its collaborators (device-revocations.ts). */
export interface DeviceStoreState {
  devices: StoredDevice[];
  /** when the first device was paired: from then on, only this PC, the owner's login, a device or the token get in */
  gateClosedAt: string | null;
  /** First-pair cookies are not devices, and do not close the gate, until one returns. */
  unconfirmedFirstPairs: UnconfirmedFirstPair[];
  readonly revocations: Map<string, Set<(waiting?: true) => void>>;
  readonly revokeAllListeners: Set<() => void>;
  /** Keys whose deny could not be written this run: their rows stay on disk, out of every session here (P8). */
  readonly failedDenies: Set<string>;
  /** Rows, keyed or not (cookie rows), whose removal was not written this run: out until their own removal lands (P8). */
  readonly failedRows: Set<string>;
  /** A deny that could not reach the disk (P8 step 1): only this PC itself gets in until one is written. */
  denyProblem: string | null;
  /** A restored file is not part of this process's view until the next open. */
  waitingForListedRestore: boolean;
  revokeAllIntent: RevokeAllIntent | null;
  /** The code pending (PendingCode), or null. */
  pending: PendingCode | null;
  readonly pairingEndedListeners: Set<(codeId: string) => void>;
  /** How the latest codes made for an account ended, newest last: ENDED_ACCOUNT_CODES at most, in memory only. */
  endedAccountCodes: Extract<AccountPairingState, { state: "ended" }>[];
  /** What a row that waits to link, and the redemption of a code, is bounded on (useClock). */
  clock: MuxClock;
  codeIssues: number[];
  readonly relayFailures: Record<PairingFailurePath, { at: number[]; blockedUntil: number }>;
  readonly codeStarts: Set<() => void>;
}

/**
 * `remote`: started through the relay, so it never lets a removed key back in; `startedBy`: the account
 * member that started it there, whose addition the new device then is; `holders`: the paired devices that
 * started it or were handed it, on any transport. It ends when one of them is revoked (`revoke`).
 * `open`: started by a request the open LAN alone let in (access.ts `via: "open"`), so it ends when the gate closes;
 * `noAccountOnly`: made to put this PC in an account (pairingForNoAccount), so it ends when the PC is in one;
 * `waiting`: what such a code holds, the devices that paired with it through the relay and have not linked;
 * `id`: names the code to a caller that ends or reads it (endPairing, accountPairingState);
 * `named`: such a code made for one account (startAccountPairing), whose waiting devices are taken into it alone;
 * `expires`: the wall-clock end of its ten minutes, which its `expires_at` shows; `deadline`: the same end on the
 * store's clock, which only moves forward; `over`: set the first time either says its ten minutes are over (codeOver)
 */
export interface PendingCode { code: string; id: string; expires: number; deadline: number; over?: true; attempts: number; lanAttempts?: number; remote: boolean; startedBy: string | null; approvedIn?: string; memberRequired: boolean; ownPc?: boolean; open?: boolean; noAccountOnly?: boolean; atPc?: true; holders: Set<string>; waiting?: WaitingRows; named?: { readonly account: string }; issuedUnder?: string; cancelExpiry?: (() => void) | undefined }

/**
 * A browser's stream keys (shared/protocol.ts, "Browser stream keys"): HttpOnly cookies named
 * `ovis_stream_<32 hex>` with the value `1`. They grant nothing. The key is in the NAME, so
 * two answers that each issue one (two tabs opening at once, before either had a key) add two
 * cookies instead of the second overwriting the first: every later request of that browser,
 * the pairing included, carries every key any of its streams was opened with.
 */
const STREAM_KEYS_MAX = 8;
const STREAM_KEY = /^[0-9a-f]{32}$/;

/** Malformed names or values are ignored, never refused. */
export function streamKeys(request: Request): string[] {
  const keys: string[] = [];
  for (const [name, value] of parseCookies(request.headers.get("cookie"))) {
    if (!name.startsWith(STREAM_COOKIE_PREFIX) || value !== "1") continue;
    const key = name.slice(STREAM_COOKIE_PREFIX.length);
    if (STREAM_KEY.test(key) && !keys.includes(key)) keys.push(key);
    if (keys.length === STREAM_KEYS_MAX) break;
  }
  return keys;
}

export function newStreamKey(): string {
  return randomBytes(16).toString("hex");
}

export function streamCookie(key: string, secure: boolean): string {
  return `${STREAM_COOKIE_PREFIX}${key}=1; Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
}

export function sameBrowser(a: readonly string[], b: readonly string[]): boolean {
  return a.some((key) => b.includes(key));
}

export interface PairingCode {
  code: string;
  expires_at: string;
}

export interface DeviceMatch {
  id: string;
  label: string;
  role: DeviceRole;
  /**
   * Set by the relay session on one request, never kept: the row waited to link when that request began
   * (apps/host/relay/session.ts), so the request is one of its two calls.
   */
  provisional?: true;
}

/** What stood when a link arrived (DeviceStore.linkArrived): its checks are held to it. */
export interface LinkArrival {
  /** whether the row had paired with a code made for a PC in no account and not linked */
  readonly provisional: boolean;
  /**
   * the code made for a PC in no account that was alive (DeviceStore.pinnedCode), or null: while one is, every link
   * is held to its account and needs the account service's word. Compared only with what is alive later
   */
  readonly pinned: object | null;
}

export function tombstoneApplies(tombstone: AccountTombstone, before?: BeforeMove): boolean {
  return before === undefined || tombstone.record_id === "local" || tombstone.account === before.account;
}

/** Null for a file that exists and will not parse; an absent file holds no tombstones. */
export function readTombstones(path: string): AccountTombstone[] | null {
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
  return parseTombstones(parsed);
}

/**
 * A device that paired with a code made for a PC in no account and has not linked: in memory only, never in
 * devices.json, and shown to its own relay session alone (DeviceStore.sessionRow).
 */
export interface ProvisionalRow {
  readonly id: string;
  readonly label: string;
  readonly kind?: DeviceKind;
  /** the key its PAIR named; only an AUTH proves it */
  readonly key: string;
  /** on the store's clock */
  readonly pairedAt: number;
  /** the links it sent */
  links: number;
  /** what its last link is waiting for, or got: the account service's word, or no answer from it */
  link?: "asked" | "service_unreachable";
  /** ends its link window: set again while a replacement of its key waits on the screen */
  cancel: () => void;
}

/** What a code made for a PC in no account holds besides its six digits: the pairings it still takes, and the rows that wait to link. */
export interface WaitingRows {
  usesLeft: number;
  readonly rows: Map<string, ProvisionalRow>;
  /** Once confirmed, only this row can use the code to join; its link window stays open. */
  confirmedId?: string;
  /** set while the link of one of its rows is written (promote): the device the code's end names */
  joined?: { readonly device_id: string; readonly label: string };
  /** every row of this code that went without becoming a member, oldest first */
  readonly turnedAway: AccountPairingTurnedAway[];
}

/** An unstamped Step-1 registry row, including a pairing written during rollback. */
export function unnumberedPairing(row: StoredDevice): boolean {
  return row.origin === undefined && !row.imported && !row.invalid_origin && row.held === undefined
    && row.carried_notice === undefined && row.paired_over === undefined && isIsoTime(row.created_at);
}

export function futureLegacyPairing(row: StoredDevice, now: number): boolean {
  return !row.imported && (row.origin?.from === "legacy" || unnumberedPairing(row)) && isIsoTime(row.created_at) && Date.parse(row.created_at) > now + DAY_MS;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const tailnetNodesOf = (rows: readonly StoredDevice[]): string[] => [...new Set(rows.flatMap((d) => d.tailnet_nodes ?? []))];
