/** The device registry as it is stored (devices.json): its rows, tombstones and the rules that read them, without the live store. */
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { isRowOrigin, type RowOrigin } from "../../account/admission-order.ts";
import { accountOpensAll, OVIS_ACCOUNT_OPENS_ALL } from "../../../../packages/protocol/account-devices-api.ts";
import { isAccountId, isIsoTime } from "../../../../packages/crypto/account-records.ts";
import { isDeviceKind, type DeviceKind } from "../../../../packages/protocol/access.ts";
import type { DeviceRole } from "../../../../packages/protocol/protocol.ts";
import { isJsonObject } from "../../platform/http.ts";
import { privateStateRefusal } from "../../platform/private-state.ts";
import { STABLE_NODE_ID } from "./tailscale.ts";

/** Canonical base64url SPKI containing a public P-256 key, never private key material. */
export function isRelayPublicKey(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) return false;
  try {
    const key = createPublicKey({ key: bytes, format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1"
      && key.export({ format: "der", type: "spki" }).equals(bytes);
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
}

export interface BeforeMove {
  readonly account: string;
  readonly at: string;
  readonly listed?: true;
  readonly origin_day?: string;
  readonly last_signin_day?: string | null;
}

export interface StoredDevice {
  id: string;
  label: string;
  role: DeviceRole;
  kind?: DeviceKind;
  token_hash: string;
  relay_public_key?: string;
  created_at: string;
  last_seen_at: string | null;
  account?: string | undefined;
  before_move?: BeforeMove;
  /** The approving member's device ID, or "account" for a peer PC admitted on the account's word. */
  added_by?: string;
  linked_at?: string;
  /**
   * whether a `link` gave the row a key other than the one it was paired with here; false when every link kept
   * the paired key (the usual link, which only joins the account). Absent on a row never linked, and on one linked
   * before this was recorded: that one counts as kept, as it did then.
   */
  link_moved_key?: boolean;
  /** the signed `add` that let this row in, as received: /api/account/status lists it for a client to hand on */
  account_add?: unknown;
  /**
   * The account that admitted the peer PC or whose member approved the pairing that made the row, as it stood then:
   * a remote approval, or a code a member started (and still was a member of that account when the code was used).
   * Absent when `added_by` names a starter that was no member then, and on every other row. Only a link into this same
   * account counts as the member's (linkAccountKey): any other is on the device's own word.
   */
  member_approved_in?: string;
  /**
   * how a `link` made the row a member: set once, by the link that took it from
   * no account into one, and kept by every later link. Absent on a row that became a member before this was recorded,
   * and on one an account member's signature (`add`) or approval (`member_approved_in`, for that account) stands behind. A value this PC does
   * not know is kept as it is and counts as `word`.
   */
  joined_by?: JoinedBy;
  /** where this PC admitted the row from, and its place in this PC's own order (server/account/admission-order.ts) */
  origin?: RowOrigin;
  /** A clock-ahead legacy stamp has no authority, even after the clock catches up. */
  untrusted_created_at?: string;
  /** Stamped by an older Ovis on a cookie paired during the service opt-out: still checked so such a row loads, and read by nothing. */
  off_pair_binding?: string;
  /** Service lines in force when the owner recovered this key here; never covers a later freeze. */
  recovered_over?: readonly string[];
  invalid_origin?: true;
  /** a copy a sibling merge brought into this dir with the release flag on: no row of this dir's own, never legacy (T50) */
  imported?: true;
  /** A promoted list admission keeps the original notice ID until its hold ends. */
  held?: string;
  /** A promoted admission's open notice when the member no longer carries a hold. */
  carried_notice?: string;
  /** the account removals of its key that its pairing on this PC knew, and stands over (P13) */
  paired_over?: string[];
  /** the Tailscale StableNodeIDs its own credential arrived from, oldest first: removing the row keeps them out (tailnet-nodes.ts) */
  tailnet_nodes?: string[];
}

function isBeforeMove(value: unknown): value is BeforeMove {
  const day = (value: unknown): boolean => typeof value === "string" && isIsoTime(`${value}T00:00:00.000Z`);
  return isJsonObject(value) && typeof value.account === "string" && isAccountId(value.account)
    && isIsoTime(value.at) && (value.listed === undefined || value.listed === true)
    && (value.origin_day === undefined || day(value.origin_day))
    && (value.last_signin_day == null || day(value.last_signin_day));
}

/**
 * `code`: the row paired with a code made for a PC in no account and linked into the account that code held it to, on
 * a PC from before such a link needed the account's word; `service`: such a code was alive and the account service
 * vouched for the key the row took (records.ts applyLink);
 * `word`: any other link, on the device's own word.
 */
export type JoinedBy = "code" | "service" | "word";

export function isDeviceRole(value: unknown): value is DeviceRole {
  return value === "drive" || value === "watch";
}

/**
 * `placeholder`: written only to close the gate where there was no registry (state-merge.ts); it says
 * nothing about which devices were revoked. The store's next save drops the mark.
 */
export type DeviceRegistry = { kind: "missing" } | { kind: "ok"; gateClosedAt: string | null; devices: StoredDevice[]; placeholder: boolean } | { kind: "bad" };

export function readDeviceRegistry(path: string, opensAll = accountOpensAll(process.env[OVIS_ACCOUNT_OPENS_ALL])): DeviceRegistry {
  // one another account could write is as unreadable as a damaged one: the gate stays closed
  const refused = privateStateRefusal(path);
  if (refused !== null) {
    console.error(`devices.json is not trusted: ${refused}`);
    return { kind: "bad" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "missing" } : { kind: "bad" };
  }
  return parseDeviceRegistry(parsed, opensAll);
}

export function parseDeviceRegistry(parsed: unknown, opensAll: boolean): Exclude<DeviceRegistry, { kind: "missing" }> {
  if (!isJsonObject(parsed) || !Array.isArray(parsed.devices)
    || !(parsed.gate_closed_at === null || typeof parsed.gate_closed_at === "string")
    || !parsed.devices.every((d) => isJsonObject(d) && typeof d.id === "string"
      && typeof d.token_hash === "string" && isDeviceRole(d.role)
      && (d.relay_public_key === undefined || isRelayPublicKey(d.relay_public_key))
      && typeof d.label === "string" && typeof d.created_at === "string"
      && (d.last_seen_at === null || typeof d.last_seen_at === "string")
      && (d.account === undefined || typeof d.account === "string")
      && (d.before_move === undefined || (d.account === undefined && isBeforeMove(d.before_move)))
      && (d.added_by === undefined || typeof d.added_by === "string")
      && (d.linked_at === undefined || typeof d.linked_at === "string")
      && (d.link_moved_key === undefined || typeof d.link_moved_key === "boolean")
      && (d.imported === undefined || d.imported === true)
      && (d.invalid_origin === undefined || d.invalid_origin === true)
      && (d.off_pair_binding === undefined || (typeof d.off_pair_binding === "string" && /^[0-9a-f]{32}$/.test(d.off_pair_binding)))
      && (d.recovered_over === undefined || Array.isArray(d.recovered_over) && d.recovered_over.every(id => typeof id === "string" && /^(?:f:)?[0-9a-f]{64}$/.test(id)))
      && (d.untrusted_created_at === undefined || typeof d.untrusted_created_at === "string")
      && (d.account_add === undefined || isJsonObject(d.account_add))
      && (!opensAll || (d.held === undefined || (typeof d.held === "string" && /^[0-9a-f]{32}$/.test(d.held)))
        && (d.carried_notice === undefined || (typeof d.carried_notice === "string" && /^[0-9a-f]{32}$/.test(d.carried_notice))))
      && (d.paired_over === undefined || (Array.isArray(d.paired_over) && d.paired_over.every((id) => typeof id === "string")))
      && (d.tailnet_nodes === undefined || (Array.isArray(d.tailnet_nodes) && d.tailnet_nodes.every((id) => typeof id === "string" && STABLE_NODE_ID.test(id))))
      )) return { kind: "bad" };
  // an origin that cannot be read is no age (P22): the row stays, without it
  const devices = (parsed.devices as StoredDevice[]).map((d) => d.origin === undefined || isRowOrigin(d.origin) ? d
    : (({ origin: _unreadable, ...rest }) => ({ ...rest, invalid_origin: true as const }))(d))
    // a kind only labels the row (a later version may add one): an unknown one is dropped, never a reason to close the gate
    .map((d) => d.kind === undefined || isDeviceKind(d.kind) ? d : (({ kind: _unknown, ...rest }) => rest)(d));
  return { kind: "ok", gateClosedAt: parsed.gate_closed_at, devices, placeholder: parsed.placeholder === true && parsed.devices.length === 0 };
}

/**
 * A key removed through the account, kept in `account-tombstones.json` beside devices.json; `records`
 * are the signed `remove`s that removed it, as received, one per signer (at most
 * TOMBSTONE_RECORDS_MAX), which a client relays to a PC it enrolls (#2956).
 */
export interface AccountTombstone { key: string; account: string; record_id: string; removed_at: string; records?: unknown[] }

/** The same file shape for startup recovery, without opening a DeviceStore. */
export function parseTombstones(value: unknown): AccountTombstone[] | null {
  if (!isJsonObject(value) || (value.v !== 1 && value.v !== 2) || !Array.isArray(value.tombstones)
    || !value.tombstones.every((t) => isJsonObject(t) && typeof t.key === "string" && typeof t.account === "string"
      && typeof t.record_id === "string" && typeof t.removed_at === "string" && (t.records === undefined || Array.isArray(t.records)))) return null;
  return value.tombstones as AccountTombstone[];
}

/**
 * Whether the row is a pairing of its current key made on this PC (a code, or a comparison approved here): not a
 * row an account record or a remote approval made (`added_by`), not another PC of the account let in on its
 * admission (accountVouched), and not one a `link` moved onto the key from the key it was paired with, which never
 * paired this key here. A link that kept the paired key changes nothing.
 */
export function pairedHere(device: StoredDevice): boolean {
  return !addedByMember(device) && !accountVouched(device) && device.link_moved_key !== true;
}

/**
 * Another PC of the account let in on the account's admission with nothing to approve (session.ts, a vouched join):
 * the account it joined in (`member_approved_in`), its comparison (`digits`), and no member named, since nobody was
 * asked. It is the account's, as a member's approval is: it goes when this PC leaves that account.
 */
export function accountVouched(device: StoredDevice): boolean {
  return !addedByMember(device) && device.member_approved_in !== undefined
    && device.origin?.from === "remote" && device.origin.how === "digits";
}

// v0.5.16 keeps digits without added_by as a local pairing on unlist. "account" cannot be a device ID.
// Older preview rows gain the marker on the next registry write. A sibling copy keeps it even without an origin.
export function storedDevice(row: StoredDevice): StoredDevice {
  return row.added_by === undefined && accountVouched(row) ? { ...row, added_by: "account" } : row;
}

export function addedByMember(row: StoredDevice): row is StoredDevice & { added_by: string } {
  return row.added_by !== undefined && row.added_by !== "account";
}

/**
 * A row a first-link code of this PC paired, whose link kept the key that code admitted: it was numbered as it linked
 * (`link`), by no member, and its key never moved. The credential is this PC's own; its membership is the account's.
 */
function keptFirstLinkKey(row: StoredDevice): boolean {
  const origin = row.origin;
  return origin?.from === "remote" && origin.how === "link" && origin.by === null && row.link_moved_key === false;
}

export function keepsPairingOnUnlist(row: StoredDevice): boolean {
  const origin = row.origin;
  return !row.imported && !row.invalid_origin && (origin?.from === "pc" || (pairedHere(row) && row.account_add === undefined &&
    (origin?.from === "legacy" || (origin?.from === "remote" && (origin.how === "code" || origin.how === "digits") && origin.by === null) || keptFirstLinkKey(row))));
}

/** An account removal signed before this independent local pairing cannot revoke the replacement credential. */
export function pairedAfterRemoval(row: StoredDevice, issuedAt: string): boolean {
  return row.before_move === undefined && keepsPairingOnUnlist(row) && row.untrusted_created_at !== row.created_at
    && Date.parse(row.created_at) > Date.parse(issuedAt);
}
