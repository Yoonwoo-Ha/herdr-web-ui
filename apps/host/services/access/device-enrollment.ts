import { randomBytes } from "node:crypto";
import type { AddRecord } from "../../../../packages/crypto/account-records.ts";
import { inferDeviceKind, type DeviceKind } from "../../../../packages/protocol/access.ts";
import type { DeviceRole } from "../../../../packages/protocol/protocol.ts";
import { hash } from "./device-matching.ts";
import { CODE_TTL_MS, PAIRING_LINK_MS } from "./device-pairing.ts";
import { isRelayPublicKey, keepsPairingOnUnlist, pairedHere, type StoredDevice } from "./device-registry.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import type { DeviceMatch, DeviceStoreState, ProvisionalRow, WaitingRows } from "./devices.ts";

const UNCONFIRMED_FIRST_PAIR_LIMIT = 8;
const LABEL_MAX = 48;

/** The final admission guard refused (G3): the PC is locked or closed to the key. Nothing was written. */
export class AdmissionRefusedError extends Error {
  constructor() { super("This PC admits no new device while a lock, a block or a freeze stands"); }
}

export function normalizeLabel(value: unknown, fallback: string): string {
  const label = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, LABEL_MAX) : "";
  return label || fallback;
}

/**
 * The enrollment group of DeviceStore (G3, P22, T67): the rows a pairing makes, by a code (a cookie, a relay key,
 * a row that waits to link under a code made for a PC in no account) and by an account's verified add, each with its
 * role, account, key and number, written once and then told. The approver and sign-in checks are the admission group's.
 */
export class DeviceEnrollment {
  constructor(private readonly state: Pick<DeviceStoreState, "clock" | "devices" | "gateClosedAt" | "pending" | "unconfirmedFirstPairs">, private readonly core: DeviceStoreCore) {}

  pair(code: string, label: string, role: DeviceRole, now = Date.now(), origin: readonly string[] = [], localCodeOnly = false, kind?: DeviceKind): { token: string; device: DeviceMatch } | null {
    if (!this.core.admission.admits(undefined)) return null;
    this.core.assertWritable();
    this.core.pairing.pruneUnconfirmedFirstPairs(now);
    // a code started through the relay is never redeemed on the LAN listener, nor are its guesses spent there:
    // it would make a credential no relay key or account removal reaches
    if (localCodeOnly && this.state.pending?.remote === true) return null;
    // a code made for a PC in no account is redeemed through the relay only, and no try is spent on it here: the
    // device it is for links itself into an account with the key it paired with (pairProvisional), and a device
    // paired here holds a cookie and no key
    if (this.state.pending?.waiting) return null;
    if (!this.core.pairing.checkPairingCode(code, now, localCodeOnly)) return null;
    // a member's code goes with the member here too (pairRelay)
    const startedBy = this.state.pending?.startedBy ?? null;
    if (this.state.pending?.memberRequired && (startedBy === null || !this.core.admission.isAccountApprover(startedBy))) return null;
    const token = randomBytes(32).toString("hex");
    const created_at = new Date(now).toISOString();
    const device: StoredDevice = { id: randomBytes(8).toString("hex"), label, role, ...(kind === undefined ? {} : { kind }), token_hash: hash(token), created_at,
      last_seen_at: null };
    if (!this.core.gated) {
      this.core.pairing.voidPending();
      this.state.unconfirmedFirstPairs.push({ device, expires: now + CODE_TTL_MS, origin });
      if (this.state.unconfirmedFirstPairs.length > UNCONFIRMED_FIRST_PAIR_LIMIT) this.state.unconfirmedFirstPairs.shift();
      return { token, device: { id: device.id, label: device.label, role: device.role } };
    }
    if (!this.enroll(device, now, origin, true, { startedBy })) return null;
    return { token, device: { id: device.id, label: device.label, role: device.role } };
  }

  /** One authorization write precedes every state change and enrollment announcement. */
  enroll(admitting: StoredDevice, now: number, origin: readonly string[], codeSpent = true, path: { startedBy?: string | null; digits?: boolean; pairingHere?: boolean; replaces?: StoredDevice; renews?: readonly StoredDevice[] } = {}): boolean {
    // the final guard, in the commit turn: nothing waits between it and the write
    if (!this.core.admission.admits(admitting.relay_public_key, path)) throw new AdmissionRefusedError();
    const initial = this.knowingRemovals(this.core.admission.admitted(admitting, now, path));
    const rows = initial.relay_public_key ? this.core.joinedRows?.rowsByKey(initial.relay_public_key) ?? [] : [];
    // The list ID is derived from the key and unique on this PC; a pairing may choose a different member ID.
    const joined = rows[0];
    if (joined?.approval && initial.origin?.from !== "pc") throw new AdmissionRefusedError();
    const at = initial.created_at;
    const admitted = { ...initial, created_at: at, ...(joined && initial.origin ? { origin: { ...initial.origin, at } } : {}) };
    const device = admitted;
    // A waiting first link enrolls its own binding row. Every other member enrollment consumes T67.
    if (device.account !== undefined && device.linked_at === undefined) this.core.pc?.setOthersEver();
    const next = path.replaces ? this.state.devices.map(row => row === path.replaces ? device : row) : [...this.state.devices.filter(row => !path.renews?.includes(row)), device];
    const gate = path.replaces && !this.core.opensAll() ? this.state.gateClosedAt : this.state.gateClosedAt ?? device.created_at;
    this.core.save(next, gate);
    this.state.devices = next;
    this.state.gateClosedAt = gate;
    // a PC that fails closed after the write lets the row in no further
    if (this.core.failsClosed || !this.core.has(device.id)) {
      if (codeSpent && !this.core.has(device.id)) this.core.pairing.voidPending();
      return false;
    }
    // Save the replacement before retiring the list row (restart finishes an interrupted transfer).
    // removeRows detaches the old authority and closes its sessions before persisting the removal.
    // A member-approved row still stands on the snapshot, even when it uses the same deterministic ID.
    // Only an independent local pairing replaces the snapshot credential.
    if (rows.length && !this.core.admission.snapshotOnlyMember(device)) this.core.joinedRows?.removeRows(rows.map(row => row.id), "promoted", id => this.core.accountRows.closeAccountSessions(id));
    // A link changes an existing pairing. It neither spends a code nor announces another pairing.
    if (path.replaces) return true;
    if (codeSpent) this.core.pairing.voidPending();
    if (device.account !== undefined) this.core.pairing.endNoAccountCode();
    // A relay enrollment closes the gate immediately, invalidating every first-cookie candidate.
    if (device.relay_public_key !== undefined) this.state.unconfirmedFirstPairs = [];
    this.core.listeners.announce(device, now, origin);
    return true;
  }

  /** A pairing of a key on this PC names the account removals it knew (`paired_over`), and stands over them (P13, T23). */
  private knowingRemovals(device: StoredDevice): StoredDevice {
    if (device.relay_public_key === undefined || !pairedHere(device)) return device;
    const marker = this.core.joinedRows?.observedRemoval?.(device.relay_public_key);
    return marker && keepsPairingOnUnlist(device) ? { ...device, paired_over: [marker] } : device;
  }

  /**
   * No cookie is issued: even the first relay pairing is durable and closes the gate at once. `admit` is asked once
   * the code holds and nothing else refuses the key, before any device is made: false makes none, spends no code and
   * counts no failure (server/relay/session.ts, a relay pass that allows no new sessions). It is asked only for a
   * key new to this PC (isNewKey).
   */
  pairRelay(code: string, label: string, publicKey: string, now = Date.now(), admit?: () => boolean, kind?: DeviceKind): { device: DeviceMatch } | null {
    // On an ordinary accountless PC a driving phone may start a new pairing over this PC's local Revoke.
    // This is not a screen confirmation: it never overrides a lock, an account removal, or a freeze.
    const starter = this.state.pending?.startedBy;
    const pairingHere = this.state.pending?.remote === false || (this.state.pending?.remote === true && this.state.pending.waiting === undefined &&
      starter != null && !this.core.accountPolicyActive() && this.core.admission.canHoldCode(starter) && this.core.isTombstoned(publicKey));
    if (!this.core.admission.admits(publicKey, { pairingHere })) return null;
    this.core.pairing.assertRelayPairing("code", now);
    // a code made for a PC in no account makes no device: the one that pairs with it waits to link
    const waiting = this.state.pending?.waiting;
    if (waiting) return this.pairProvisional(waiting, code, label, publicKey, now, admit, kind);
    if (!this.core.pairing.checkPairingCode(code, now) || !isRelayPublicKey(publicKey)) {
      this.core.pairing.noteRelayFailure("code", now);
      return null;
    }
    // a code started through the relay is not a pairing made on this PC (docs/account.md, rule 5)
    const remote = this.state.pending?.remote ?? false;
    const startedBy = this.state.pending?.startedBy ?? null;
    // a code started through the relay is not a pairing made on this PC; a member's code goes with the member.
    // On a PC in no account such a code may bring back a key this PC revoked itself, as before account linking;
    // never one the account removed
    const accountless = this.core.account() === null;
    const refusedKey = accountless ? this.core.removals.removedByAccount(publicKey) : this.core.isTombstoned(publicKey);
    if ((remote && (this.core.accountError !== null || refusedKey)) || (this.state.pending?.memberRequired && (startedBy === null || !this.core.admission.isAccountApprover(startedBy)))) {
      this.core.pairing.noteRelayFailure("code", now);
      return null;
    }
    // a device let in by a code started through the relay is its starter's addition, not a pairing made on this PC (removeAccountKey);
    // one that brings back a key this PC revoked itself (on a PC in no account) undoes that revoke, and is the PC's own
    // pairing, so a tombstone that comes back (a sibling dir, a stop before it is cleared) takes it only if newer
    const undoesRevoke = remote && accountless && this.core.isTombstoned(publicKey);
    if (admit && this.isNewKey(publicKey) && !admit()) return null;
    // the starter's approval stands only while it is still a member of the account it approved for
    const approvedIn = startedBy !== null && this.state.pending?.approvedIn !== undefined && this.core.admission.approverAccount(startedBy) === this.state.pending.approvedIn ? this.state.pending.approvedIn : undefined;
    const paired = this.enrollRelay(label, publicKey, now, true, undoesRevoke ? { pairingHere, kind } : { addedBy: startedBy ?? undefined, approvedIn, pairingHere, kind });
    if (paired === null) return null;
    if (!remote || accountless) this.core.clearTombstone(publicKey);
    return paired;
  }

  /**
   * PAIR with a code made for a PC in no account: no device yet. The row it makes is in memory and in no list, and
   * has PAIRING_LINK_MS to link itself into an account (promote); until then its answer names the role with the
   * fewest rights. It spends one of the code's uses and does not end the code. A right code with no use left makes
   * nothing and counts neither as a wrong try nor as a failed pairing; a wrong one counts as ever. Nothing is
   * written, and a removed key is not judged here: the link is (records.ts applyLink, promote).
   */
  private pairProvisional(waiting: WaitingRows, code: string, label: string, publicKey: string, now: number, admit?: () => boolean, kind?: DeviceKind): { device: DeviceMatch } | null {
    if (waiting.confirmedId !== undefined) return null;
    if (!this.core.pairing.checkPairingCode(code, now) || !isRelayPublicKey(publicKey)) {
      this.core.pairing.noteRelayFailure("code", now);
      return null;
    }
    if (waiting.usesLeft === 0) return null;
    // asked last, as for any pairing: a relay pass that takes no new device makes no row and spends no use
    if (admit && this.isNewKey(publicKey) && !admit()) return null;
    return { device: this.waitToLink(waiting, label, publicKey, now, kind) };
  }

  /** A row in memory that has PAIRING_LINK_MS to link itself into an account. */
  private waitToLink(waiting: WaitingRows, label: string, publicKey: string, _now: number, kind?: DeviceKind): DeviceMatch {
    let id = randomBytes(8).toString("hex");
    while (this.core.has(id) || waiting.rows.has(id)) id = randomBytes(8).toString("hex");
    const row: ProvisionalRow = {
      id, label: normalizeLabel(label, "Device"), ...(kind === undefined ? {} : { kind }), key: publicKey, pairedAt: this.state.clock.now(), links: 0,
      cancel: this.state.clock.setTimeout(() => this.core.removals.dropProvisional(waiting, row, "link_timeout"), PAIRING_LINK_MS),
    };
    waiting.usesLeft -= 1;
    waiting.rows.set(id, row);
    return { id, label: row.label, role: "watch" };
  }

  /**
   * Whether a pairing with `key` makes a device new to this PC, which `admit` may refuse (pairRelay). A key a row
   * here already holds does not: a paired phone that opens the pairing QR again, or one that forgot this PC and pairs
   * again with the key its account gave it, is the device this PC knows, and refusing it would cut off someone the
   * limit never meant. The trade-off: PAIR does not prove the key, so someone holding a pairing that would succeed
   * (the owner's code, or digits the owner confirmed) who also names a paired device's public key gets the session
   * that pairing opens past the limit. They cannot sign in with it afterwards (AUTH needs the private key), so each
   * further session takes another pairing that succeeds; on a PC in no account a driving session may start that code
   * itself (devices routes, pair/start). It takes a client changed to name another device's key, on a limit a
   * changed PC could skip anyway.
   */
  private isNewKey(key: string): boolean { return !this.core.hasKey(key); }

  private enrollRelay(label: string, publicKey: string, now: number, codeSpent: boolean, { addedBy, approvedIn, digits, pairingHere, role = "drive", kind }: { addedBy?: string | undefined; approvedIn?: string | undefined; digits?: boolean; pairingHere: boolean; role?: DeviceRole; kind?: DeviceKind | undefined }, id = randomBytes(8).toString("hex")): { device: DeviceMatch } | null {
    const device: StoredDevice = {
      id, label: normalizeLabel(label, "Device"), role, ...(kind === undefined ? {} : { kind }),
      token_hash: hash(randomBytes(32).toString("hex")), relay_public_key: publicKey,
      // PAIR authenticates this relay session too, so the device is seen as it pairs.
      created_at: new Date(now).toISOString(), last_seen_at: new Date(now).toISOString(),
      ...(addedBy === undefined ? {} : { added_by: addedBy }),
      // what a later link reads to tell a member's approval from a code a device outside the account started; on a PC the
      // account vouched for, with no member named, it is the account's word alone (device-registry.ts pairedHere)
      ...(approvedIn !== undefined ? { member_approved_in: approvedIn } : {}),
    };
    const enrolled = this.enroll(device, now, [], codeSpent, { ...(digits === undefined ? {} : { digits }), pairingHere });
    if (!enrolled) return null;
    return { device: { id: device.id, label: device.label, role: device.role } };
  }

  /** An `add` that verified: a new member row, announced like any other enrollment. Never for a tombstoned key. */
  addAccountDevice(entry: { id: string; key: string; label: string; kind?: DeviceKind; role: DeviceRole; account: string; addedBy: string; record?: AddRecord }, now = Date.now()): DeviceMatch {
    this.core.assertAccountWritable();
    if (this.core.isTombstoned(entry.key)) throw new Error("tombstoned key");
    // an id another row holds would merge two devices' authority; a derived id collides only for the same key
    if (!this.canAddAt(entry.id, entry.key)) throw new Error("device id in use");
    const label = normalizeLabel(entry.label, "Device");
    const kind = entry.kind ?? inferDeviceKind(label);
    const device: StoredDevice = {
      id: entry.id, label, role: entry.role, ...(kind === undefined ? {} : { kind }),
      token_hash: hash(randomBytes(32).toString("hex")), relay_public_key: entry.key,
      created_at: new Date(now).toISOString(), last_seen_at: null, account: entry.account, added_by: entry.addedBy,
      ...(entry.record === undefined ? {} : { account_add: entry.record }),
    };
    if (!this.enrollApproved(device, entry.record?.signer, now)) throw new AdmissionRefusedError();
    // another key joined the account: the PC has had other devices, for good (T67, H2)
    if (this.core.pc !== null && this.core.pc.first()?.key !== entry.key) this.core.pc.setOthersEver();
    return { id: device.id, label: device.label, role: device.role };
  }

  /** Only the list row for this very key may transfer its ID to a member. */
  private canAddAt(id: string, key: string): boolean {
    const joined = this.core.joinedRows?.row(id);
    return !this.state.devices.some((row) => row.id === id) && (!joined || joined.key === key);
  }

  /** Signed add and member digits have different membership metadata, but transfer the same listing and hold. */
  private enrollApproved(device: StoredDevice, signerKey: string | undefined, now: number): boolean {
    const listed = device.relay_public_key && this.core.joinedRows?.rowsByKey(device.relay_public_key).length;
    const approved = listed && this.core.pc ? { ...device, origin: this.core.pc.admit("remote", "promoted", signerKey ?? null, now) } : device;
    return this.enroll(approved, now, [], false);
  }
}
