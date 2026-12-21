import { randomBytes } from "node:crypto";
import { compareAdmission } from "../../account/admission-order.ts";
import type { ListCommit } from "../../account/account-devices.ts";
import type { RemoveRecord } from "../../../../packages/crypto/account-records.ts";
import type { AccountPairingTurnedAway, DeviceRemovedEvent } from "../../../../packages/protocol/protocol.ts";
import { isJsonObject } from "../../platform/http.ts";
import { type AccountTombstone, keepsPairingOnUnlist, pairedAfterRemoval, pairedHere, type StoredDevice } from "./device-registry.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import type { DeviceMatch, DeviceStoreState, KeyRemovedCause, ProvisionalRow, WaitingRows } from "./devices.ts";

/** Signed removals kept per tombstone: one per signer, so a PC where only a later signer is a member can still apply one. */
export const TOMBSTONE_RECORDS_MAX = 8;

function withRecords(records: readonly unknown[] | undefined, more: readonly unknown[]): unknown[] | undefined {
  const signer = (record: unknown) => isJsonObject(record) ? record.signer : undefined;
  const kept = [...records ?? []];
  for (const record of more) {
    if (kept.length >= TOMBSTONE_RECORDS_MAX || kept.some((own) => signer(own) === signer(record))) continue;
    kept.push(record);
  }
  return kept.length ? kept : undefined;
}

/** What a thrown value says, for a log line; a value that cannot be told says so. */
export function describe(error: unknown): string {
  try { return error instanceof Error ? error.message : String(error); } catch { return "an error that cannot be described"; }
}

/**
 * The removal group of DeviceStore (P8, P13, T8): rows dropped from the registry and their removals told, an account's
 * signed removal of a key and who may sign it, a list's removals, and the rows that wait to link going with their key.
 */
export class DeviceRemovals {
  private readonly removals = new Set<(event: DeviceRemovedEvent, key: string | undefined) => void>();
  private readonly keyRemovedListeners = new Set<(key: string, cause: KeyRemovedCause) => void>();

  constructor(private readonly state: Pick<DeviceStoreState, "devices" | "gateClosedAt" | "pending" | "revocations">, private readonly core: DeviceStoreCore) {}

  /** Hears every key a deny takes, in the deny turn, rows or not (Revoke, account remove, block, Revoke all). */
  onKeyRemoved(listener: (key: string, cause: KeyRemovedCause) => void): () => void {
    this.keyRemovedListeners.add(listener);
    return () => { this.keyRemovedListeners.delete(listener); };
  }

  /** Hears of every device that lost its access, after the write that took it (DeviceRemovedEvent). */
  onRemoved(listener: (event: DeviceRemovedEvent, key: string | undefined) => void): () => void {
    this.removals.add(listener);
    return () => { this.removals.delete(listener); };
  }

  announceRemoval(device: StoredDevice, by: DeviceRemovedEvent["by"]): void {
    const event: DeviceRemovedEvent = { type: "device-removed", event_id: randomBytes(8).toString("hex"), device_id: device.id, label: device.label, removed_at: new Date().toISOString(), ...(by === undefined ? {} : { by }) };
    for (const listener of [...this.removals]) listener(event, device.relay_public_key);
  }

  /** The drive member rows of `key` in `account` that stand here: what a signer of the account is on this PC. */
  private memberRows(key: string, account: string): StoredDevice[] {
    return this.core.rowsOfKey(key).filter((d) => d.role === "drive" && d.account === account && d.origin !== undefined);
  }

  /**
   * Legacy signed removes need a known target. The account members that could already sign them
   * can target any other member of that account without comparing their ages.
   */
  removeRefusal(signer: string, key: string, account: string): "record_invalid" | "older_device" | null {
    if (signer === key) return null;
    // an account-joined key signs only its own remove (P5, ruling 1): only devices.json member rows count here
    if (!this.memberRows(signer, account).some((row) => this.state.devices.includes(row))) return "record_invalid";
    const targets = this.core.rowsOfKey(key);
    if (targets.length === 0) return "record_invalid";
    if (targets.every(target => target.account === account)) return null;
    // Outside the same-account case, keep the legacy signed-remove policy for paired rows.
    const signers = this.core.rowsOfKey(signer);
    const verdicts = targets.flatMap(target => signers.map(row => compareAdmission(row, target)));
    if (verdicts.length > 0 && verdicts.every(verdict => verdict === "older")) return null;
    return targets.every(target => target.account === undefined) && verdicts.includes("newer") ? "older_device" : "record_invalid";
  }

  /** The account's listed rows whose keys a whole snapshot names as removed go, their sessions closed: what a read that widens nothing still does. */
  dropListedRemoved(list: ListCommit): void {
    if (list.account !== this.core.account() || !list.removed.length) return;
    const removed = new Map(list.removed.map(row => [row.key, row.no]));
    const prefix = `${list.account}:`;
    const gone = this.state.devices.filter(row => {
      const marker = row.relay_public_key && removed.get(row.relay_public_key);
      return marker && !(keepsPairingOnUnlist(row) && row.paired_over?.some(id => id.startsWith(prefix) && Number(id.slice(prefix.length)) >= marker));
    });
    const ids = (this.core.joinedRows?.rows() ?? []).filter(row => removed.has(row.key)).map(row => row.id);
    this.keepOutNodesOfRecordDrop(gone);
    this.core.revocations.dropBeforeWrite(gone, "pc", { ids, reason: "remove" });
    this.core.joinedRows?.rememberRemoved?.(list);
  }

  /**
   * A row that waits to link goes: its sessions end `auth_revoked`, and a later sign-in with its id fails. Nothing
   * was written for it, so nothing is unwritten and no tombstone is left. Its use stays spent; a code with no use
   * left, or past its ten minutes (expirePending), ends as the last row that waited under it goes. `why`, with the
   * account its link named when that was the reason, goes into the code's history (accountPairingState).
   */
  dropProvisional(waiting: WaitingRows, row: ProvisionalRow, why: AccountPairingTurnedAway["why"], account?: string): void {
    if (!waiting.rows.delete(row.id)) return;
    row.cancel();
    waiting.turnedAway.push({ n: waiting.turnedAway.length + 1, id: row.id, label: row.label, why, link: row.link ?? (row.links > 0 ? "sent" : "not_sent"), ...(account === undefined ? {} : { account }) });
    const listeners = this.state.revocations.get(row.id);
    this.state.revocations.delete(row.id);
    for (const close of listeners ?? []) close(true);
    if (this.state.pending?.waiting !== waiting || waiting.rows.size > 0) return;
    if (waiting.usesLeft === 0) this.core.pairing.endPairing(undefined, "overused");
    else if (this.core.pairing.codeOver(this.state.pending, Date.now())) this.core.pairing.endPairing(undefined, "expired");
  }

  /**
   * `keys` were removed on this PC in this turn (a revoke, a revoke of all, an account's removal): every row that
   * waits to link with one of them goes with it, once the removal is written and before anything else is. Such a
   * row paired before the removal, and its link would take it back (promote clears the tombstone of a key its row
   * kept). So a tombstone that stands when a waiting row links stood when that row paired.
   */
  dropWaiting(keys: readonly string[], cause: KeyRemovedCause = "remove"): boolean {
    for (const key of keys) {
      for (const listener of [...this.keyRemovedListeners]) {
        try { listener(key, cause); } catch (error) { console.warn(`[devices] a key removal listener failed: ${error instanceof Error ? error.message : String(error)}`); }
      }
    }
    const waiting = this.state.pending?.waiting;
    if (!waiting) return false;
    const removed = [...waiting.rows.values()].filter(row => keys.includes(row.key));
    for (const row of removed) this.dropProvisional(waiting, row, "removed");
    return removed.length > 0;
  }

  /**
   * An account record's drop (a member's remove, or a list that no longer names the row) keeps the dropped rows' nodes
   * out with it. A node block that fails here leaves the list closed for this run; the drop goes on.
   */
  private keepOutNodesOfRecordDrop(rows: readonly StoredDevice[]): void {
    try { this.core.keepOutNodesOf(rows); }
    catch (error) { console.error(`[devices] the Tailscale devices of a dropped row could not be kept out: ${describe(error)}`); }
  }

  /** The rows `gone` lose their access in one write; their sessions close and each removal is announced. */
  drop(gone: readonly StoredDevice[], by: DeviceRemovedEvent["by"]): void {
    const next = this.state.devices.filter((d) => !gone.includes(d));
    // A valid older/manual registry can have devices without a gate timestamp. Removing its
    // last device must still leave durable evidence that this store was once gated.
    const gate = this.state.gateClosedAt ?? this.state.devices[0]?.created_at ?? null;
    this.core.save(next, gate);
    this.state.devices = next;
    this.state.gateClosedAt = gate;
    // A code the device started or was handed goes with it. Whoever it passed the code to would otherwise pair after
    // it was removed, on a PC in no account with nobody approving (a member's code already needs its member)
    if (gone.some((d) => this.state.pending?.holders.has(d.id))) this.core.pairing.endPairing(undefined, "revoked");
    for (const device of gone) {
      const listeners = this.state.revocations.get(device.id);
      this.state.revocations.delete(device.id);
      for (const close of listeners ?? []) close();
    }
    for (const device of gone) this.announceRemoval(device, by);
  }

  beforeMoveSigner(key: string, account: string): DeviceMatch | null {
    const row = this.state.devices.find(device => device.relay_public_key === key && device.before_move?.account === account);
    return row === undefined ? null : { id: row.id, label: row.label, role: row.role };
  }

  /** Whether an account's removal keeps `key` out (the tombstone of a `remove`), not only a revoke made on this PC. */
  removedByAccount(key: string): boolean { return this.core.tombstones.some((t) => t.key === key && t.record_id !== "local"); }

  /**
   * A `remove` that verified: the tombstone is written first, so a crash between the two writes
   * leaves the key refused; then the rows that wait to link with the key go (dropWaiting), and every
   * row holding the key is revoked, closing its sessions.
   */
  removeAccountKey(key: string, account: string, record: { id: string; issuedAt: string; by?: { device_id: string; label: string }; signed?: RemoveRecord }, now: number): boolean {
    if (this.core.opensAll()) {
      this.core.revocations.resumeRevokeAll();
      this.core.assertAccountWritable();
      const matches = this.state.devices.filter(row => row.relay_public_key === key && (row.before_move?.account ?? row.account ?? this.core.account()) === account);
      const gone = matches.filter(row => !pairedAfterRemoval(row, record.issuedAt));
      // A listed copy can share the exact credential ID of a newer local pairing. Its snapshot
      // confirmation time alone is not pairing evidence; an unrelated listed credential still goes.
      // the list is read again after its account() is asked: that call may attach another list (attachAccountRows)
      const listed = this.core.joinedRows?.account?.() === account ? this.core.joinedRows.rowsByKey(key)
        .filter(row => !matches.some(pair => pair.id === row.id && pairedAfterRemoval(pair, record.issuedAt))) : [];
      if (matches.length && !gone.length && !listed.length) return false;
      const pending = this.core.readPendingTombstones();
      if (pending === null) throw new Error("Cannot read pending device removals");
      const marker = { key, account, record_id: record.id, removed_at: new Date(now).toISOString(), ...(record.signed ? { records: [record.signed] } : {}) };
      const denied = this.core.revocations.deny([key], () => this.core.writePendingTombstones([...pending, marker]));
      const waiting = this.dropWaiting([key]);
      if (denied !== null) { this.core.revocations.keepOut(gone); for (const row of listed) this.core.accountRows.closeAccountSessions(row.id); throw denied; }
      this.keepOutNodesOfRecordDrop(gone);
      this.core.revocations.dropBeforeWrite(gone, record.by, { ids: listed.map(row => row.id), reason: "remove", durableDeny: true });
      if (pending.length) this.core.writePendingTombstones(pending);
      else this.core.removePendingTombstones();
      return gone.length > 0 || listed.length > 0 || waiting;
    }
    const targets = this.state.devices.filter(d => d.relay_public_key === key && (d.before_move === undefined || d.before_move.account === account));
    this.core.assertAccountWritable();
    // a pairing of this key made on this PC after the removal was signed wins: a replayed or late remove
    // leaves it and its key be, and takes only the key's other rows. Any other row goes, however late the remove
    // arrives (pairedHere).
    const newer = (d: StoredDevice) => d.before_move === undefined && pairedHere(d) && this.core.later(d.created_at, record.issuedAt);
    if (targets.some(newer)) {
      const gone = targets.filter(d => !newer(d));
      // no denial goes to disk before this drop: its nodes' block does, and one that fails drops nothing
      this.core.keepOutNodesOf(gone);
      if (gone.length) this.drop(gone, record.by);
      return gone.length > 0;
    }
    const recordId = record.id;
    const fresh = !this.core.isTombstoned(key);
    const removal: AccountTombstone = { key, account, record_id: recordId, removed_at: new Date(now).toISOString(), ...(record.signed ? { records: [record.signed] } : {}) };
    const kept = this.core.tombstones.find((t) => t.key === key);
    if (fresh) this.core.writeTombstones([...this.core.tombstones, removal]);
    // a key this PC revoked first becomes the account's removal, so a code started through the relay cannot bring it back
    else if (kept?.record_id === "local") this.core.writeTombstones(this.core.tombstones.map((t) => t.key === key ? removal : t));
    // another signer's removal of a removed key is kept beside the first, for a PC where only that signer is a member (#2956)
    else if (kept && record.signed && kept.account === account) {
      const records = withRecords(kept.records, [record.signed]);
      if ((records?.length ?? 0) !== (kept.records?.length ?? 0)) this.core.writeTombstones(this.core.tombstones.map((t) => t === kept ? { ...t, ...(records ? { records } : {}) } : t));
    }
    this.dropWaiting([key]);
    const ids = targets.map(d => d.id);
    for (const id of ids) this.core.revocations.revoke(id, record.by);
    return fresh || ids.length > 0;
  }
}
