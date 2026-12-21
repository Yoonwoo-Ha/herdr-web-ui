/**
 * What the groups of a DeviceStore (device-*.ts) share, one per store, which keeps it to itself (devices.ts): the PC's
 * account state and the account rows the store was given, why its files cannot be trusted, the tombstones, the reads of
 * a row that more than one group makes, and every write of devices.json and the tombstone files. The groups reach each
 * other through it.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { saveLocalRevokes } from "../../account/legacy-state.ts";
import type { AccountRow, AccountRowSource } from "../../account/account-devices.ts";
import type { PcAccountState } from "../../account/pc-binding.ts";
import type { PairedDevice } from "../../../../packages/protocol/protocol.ts";
import { writePrivateState } from "../../platform/private-state.ts";
import type { TailnetNodes } from "./tailnet-nodes.ts";
import { DeviceAccountAdds } from "./device-account-adds.ts";
import { DeviceAccountRows } from "./device-account-rows.ts";
import { DeviceAdmission } from "./device-admission.ts";
import { DeviceEnrollment } from "./device-enrollment.ts";
import { DeviceLinking } from "./device-linking.ts";
import { DeviceListeners } from "./device-listeners.ts";
import { DeviceMatching } from "./device-matching.ts";
import { DevicePairing } from "./device-pairing.ts";
import { type AccountTombstone, addedByMember, pairedHere, type StoredDevice, storedDevice } from "./device-registry.ts";
import { DeviceRegistryLoad } from "./device-registry-load.ts";
import { describe, DeviceRemovals } from "./device-removals.ts";
import { DeviceRevocations } from "./device-revocations.ts";
import { type DeviceStoreState, readTombstones, tailnetNodesOf, tombstoneApplies } from "./device-store-parts.ts";
import type { DeviceStore } from "./devices.ts";

/** The public members of a DeviceStore that tests replace on it, by a spy or a getter of their own. */
type ReplaceableMembers = Pick<DeviceStore, "account" | "accountPolicyActive" | "failsClosed" | "opensAll" | "sessionRow" | "settleMovedRows">;

export interface DeviceStoreCoreOptions {
  readonly stateDir: string;
  /** this PC's account state (server/account/pc-binding.ts), or null while the release flag is off */
  readonly pc: PcAccountState | null;
  /** the registry was copied from another PC's folder (stale) */
  readonly foreignSibling: boolean;
  /** whether a sibling merge verified a copied row as a credential of this PC's own */
  readonly siblingLegacyCredential?: ((row: StoredDevice) => boolean) | undefined;
}

export class DeviceStoreCore {
  readonly pairing: DevicePairing;
  readonly revocations: DeviceRevocations;
  readonly accountRows: DeviceAccountRows;
  readonly removals: DeviceRemovals;
  readonly matching: DeviceMatching;
  readonly enrollment: DeviceEnrollment;
  readonly admission: DeviceAdmission;
  readonly linking: DeviceLinking;
  readonly loading: DeviceRegistryLoad;
  readonly accountAdds: DeviceAccountAdds;
  readonly listeners: DeviceListeners;

  readonly pc: PcAccountState | null;
  /** The account-joined rows (DeviceStore.attachAccountRows). Another source may be attached at any call: read it each time. */
  joinedRows: AccountRowSource | null = null;
  tailnet: TailnetNodes | null = null;
  /** Why the registry could not be read or merged: the store then changes nothing (assertWritable). */
  error: string | null = null;
  /** Why account records cannot be applied: a tombstone file that will not parse is not an empty one. */
  accountProblem: string | null = null;
  /** Keys removed through the account (docs/account.md, rule 5); only a pairing on this PC clears one. */
  tombstones: readonly AccountTombstone[] = [];
  readonly stateDir: string;
  readonly revokeAllPath: string;
  readonly registryPath: string;
  readonly tombstonePath: string;
  private readonly pendingTombstonePath: string;
  private readonly foreignSibling: boolean;
  private readonly legacyCredential: DeviceStoreCoreOptions["siblingLegacyCredential"];

  constructor(private readonly store: ReplaceableMembers, private readonly state: DeviceStoreState, options: DeviceStoreCoreOptions) {
    this.pc = options.pc;
    this.stateDir = options.stateDir;
    this.revokeAllPath = join(options.stateDir, "revoke-all.json");
    this.registryPath = join(options.stateDir, "devices.json");
    this.tombstonePath = join(options.stateDir, "account-tombstones.json");
    this.pendingTombstonePath = join(options.stateDir, "account-tombstones.pending.json");
    this.foreignSibling = options.foreignSibling;
    this.legacyCredential = options.siblingLegacyCredential;
    this.pairing = new DevicePairing(state, this);
    this.revocations = new DeviceRevocations(state, this);
    this.accountRows = new DeviceAccountRows(state, this);
    this.removals = new DeviceRemovals(state, this);
    this.matching = new DeviceMatching(state, this);
    this.enrollment = new DeviceEnrollment(state, this);
    this.admission = new DeviceAdmission(state, this);
    this.linking = new DeviceLinking(state, this);
    this.loading = new DeviceRegistryLoad(state, this);
    this.accountAdds = new DeviceAccountAdds(state, this);
    this.listeners = new DeviceListeners(state, this);
  }

  // Asked on the store at each call, never answered here, so that a replaced member answers every group too.
  account(): string | null { return this.store.account(); }
  opensAll(): boolean { return this.store.opensAll(); }
  get failsClosed(): boolean { return this.store.failsClosed; }
  accountPolicyActive(): boolean { return this.store.accountPolicyActive(); }
  sessionRow(id: string): ReturnType<DeviceStore["sessionRow"]> { return this.store.sessionRow(id); }
  settleMovedRows(moved: Parameters<DeviceStore["settleMovedRows"]>[0]): void { this.store.settleMovedRows(moved); }

  get revokeIntegrityError(): string | null {
    return this.pc?.strict ?? this.accountProblem;
  }

  get accountError(): string | null {
    return this.revokeIntegrityError ?? this.state.denyProblem ?? this.state.revokeAllIntent?.strict ?? this.joinedRows?.blocked() ?? null;
  }

  get gated(): boolean {
    // what access reads: a PC that fails closed is closed to strangers, paired or not (S19)
    return this.failsClosed || this.rawGated;
  }

  /** The gate as the registry holds it, for what is persisted and announced (closeGate, save); access reads gated. */
  get rawGated(): boolean {
    return this.error !== null || this.state.gateClosedAt !== null || this.state.devices.length > 0;
  }

  assertWritable(): void {
    if (this.error !== null) throw new Error(this.error);
  }

  assertAccountWritable(): void {
    this.assertWritable();
    if (this.accountError !== null) throw new Error(this.accountError);
  }

  /** Whether time `a` is after (or with `orSame`, not before) time `b`, in main's own string order, whatever the files hold. */
  later(a: string, b: string, orSame = false): boolean {
    return orSame ? a >= b : a > b;
  }

  siblingLegacyCredential(row: StoredDevice): boolean { return this.legacyCredential?.(row) === true; }

  /** Whether this row has expired or is denied, even if its own removal write has not happened yet. */
  stale(device: StoredDevice): boolean {
    const before = device.before_move;
    // A copy of a different PC's browser credential is not a pairing here. Keep twins witnessed before an identity reset.
    if (this.foreignSibling && device.imported && device.relay_public_key === undefined && !this.siblingLegacyCredential(device)) return true;
    if (this.pc !== null && this.tombstones.some(t => t.record_id === "local" && t.key === device.relay_public_key)) return true;
    if (this.state.failedRows.has(device.id) || (device.relay_public_key !== undefined && this.state.failedDenies.has(device.relay_public_key))) return true;
    // a tombstone of this PC keeps its key out (P13, rule 1)
    const tombstoned = device.relay_public_key !== undefined
      && this.tombstones.some((t) => t.key === device.relay_public_key
        && tombstoneApplies(t, before)
        && (device.untrusted_created_at === device.created_at || !pairedHere(device) || this.later(t.removed_at, device.created_at, true)));
    return tombstoned;
  }

  /** `withAccounts`: add the account fields of member rows, for a caller that may drive (GET /api/devices). */
  list(currentId: string | null, withAccounts = false): PairedDevice[] {
    return this.state.devices.map((d) => ({
      id: d.id, label: d.label, role: d.role, ...(d.kind === undefined ? {} : { kind: d.kind }), created_at: d.created_at, last_seen_at: d.last_seen_at, current: d.id === currentId,
      ...(d.relay_public_key === undefined ? {} : { via_relay: true as const }),
      ...(withAccounts && d.account !== undefined && d.relay_public_key !== undefined
        ? { account: d.account, account_key: d.relay_public_key, ...(addedByMember(d) ? { added_by: d.added_by } : {}) } : {}),
    }));
  }

  has(id: string): boolean { return this.state.devices.some((device) => device.id === id) || (this.joinedRows?.row(id) ?? null) !== null; }

  hasKey(key: string): boolean { return this.state.devices.some((d) => d.relay_public_key === key && !this.stale(d)); }

  relayKeyOf(id: string): string | undefined { return this.state.devices.find((d) => d.id === id)?.relay_public_key; }

  /** An account row as the order and Revoke checks see a row: its key, this PC's account, its admission order. */
  joinedAsStored(row: AccountRow): StoredDevice {
    return { id: row.id, label: row.label, role: "drive", token_hash: "", relay_public_key: row.key, created_at: row.confirmed_at, last_seen_at: null, account: this.account() ?? undefined, origin: row.origin };
  }

  /** A row of either store by id, an account row as the order checks see it. */
  anyRow(id: string): StoredDevice | undefined {
    const row = this.joinedRows?.row(id) ?? null;
    return this.state.devices.find((d) => d.id === id) ?? (row === null ? undefined : this.joinedAsStored(row));
  }

  /** Every row of `key` in either store, the account rows as the order checks see them. */
  rowsOfKey(key: string): StoredDevice[] {
    return [...this.state.devices.filter((d) => d.relay_public_key === key), ...(this.joinedRows?.rowsByKey(key) ?? []).map((row) => this.joinedAsStored(row))];
  }

  /**
   * Blocks tailnet nodes: a block that cannot be written throws, and the removal it belongs to does not happen.
   */
  keepOutTailnetNodes(nodes: readonly { readonly id: string; readonly hostname?: string }[]): string[] {
    const tailnet = this.tailnet;
    if (tailnet === null) return [];
    // only a saved block lets the removal go on: the fail-closed state after a failed write ends with this run
    if (nodes.length === 0) return [];
    try {
      // the nodes already blocked are blocked again with this removal's time (TailnetNodes.block)
      return tailnet.block(nodes);
    } catch (error) {
      // a block that did not land keeps every node out for this run: the removal it belongs to may already stand
      tailnet.failClosed(`A Tailscale device could not be kept out (${describe(error)}): no Tailscale login is let in until this PC restarts.`);
      throw error;
    }
  }

  keepOutNodesOf(rows: readonly StoredDevice[]): void {
    this.keepOutTailnetNodes(tailnetNodesOf(rows).map((id) => ({ id })));
  }

  save(devices = this.state.devices, gateClosedAt = this.state.gateClosedAt): void {
    const closes = !this.rawGated && (gateClosedAt !== null || devices.length > 0);
    writePrivateState(this.registryPath, { gate_closed_at: gateClosedAt, devices: devices.map(storedDevice) });
    // while the account rows are on disk, every write may change who is listed: its listeners hear it (onListedChange)
    if (this.joinedRows && !this.joinedRows.blocked() && !this.joinedRows.missing()) this.listeners.listedChanged();
    // The write that closes the gate: onGateClosed. Told once the caller has set the store's own fields, which each
    // does right after this returns, and before anything else of this process runs (no frame of a connection is
    // read in between). Each on its own: one that throws ends neither the others nor the pairing that closed the gate.
    if (closes) this.listeners.tellGateClosed();
  }

  isTombstoned(key: string): boolean { return this.tombstones.some((t) => t.key === key); }

  /** A pairing made on this PC (a code, or a comparison approved here) lets a removed key back in. */
  clearTombstone(key: string): void {
    if (this.accountError !== null || !this.isTombstoned(key)) return;
    const next = this.tombstones.filter(t => t.key !== key);
    if (this.pc) { saveLocalRevokes(this.stateDir, next, key); this.tombstones = next; }
    else this.writeTombstones(next);
  }

  /**
   * Tombstones for the relay keys of rows this PC revokes, written before the revoke itself. The rows that wait to
   * link with one of those keys go next, before the revoke as well (dropWaiting).
   */
  tombstone(rows: readonly StoredDevice[], now: number): void {
    // a Revoke is stamped after every row this store holds, whatever the wall clock says (P13)
    if (this.pc !== null) now = Date.parse(this.loading.nextStamp(now));
    const keys = [...new Set(rows.flatMap((d) => d.relay_public_key === undefined || this.tombstones.some(t => t.key === d.relay_public_key && t.record_id === "local") ? [] : [d.relay_public_key]))];
    const removedAt = new Date(now).toISOString();
    const next = [...this.tombstones,
      ...keys.map((key) => ({ key, account: rows.find((d) => d.relay_public_key === key)?.account ?? "", record_id: "local", removed_at: removedAt }))];
    if (keys.length) {
      // with the main file unreadable the revoke still wins: its tombstone waits beside it
      if (this.accountProblem !== null) {
        const previous = this.readPendingTombstones();
        if (previous === null) throw new Error("Cannot append a local Revoke to an unreadable pending file");
        const retained = previous.filter(row => !next.some(other => other.key === row.key && other.record_id === row.record_id));
        this.writePendingTombstones([...retained, ...next]);
        this.tombstones = next;
      } else this.writeTombstones(next);
    }
    this.removals.dropWaiting(rows.flatMap((d) => d.relay_public_key ?? []), "revoke");
  }

  writeTombstones(next: readonly AccountTombstone[]): void {
    if (this.pc) { saveLocalRevokes(this.stateDir, next); this.tombstones = next; }
    else this.replaceTombstones(next);
  }

  /** Writes account-tombstones.json as a v1 file, then holds `next`. */
  replaceTombstones(next: readonly AccountTombstone[]): void {
    writePrivateState(this.tombstonePath, { v: 1, tombstones: next });
    this.tombstones = next;
  }

  /** account-tombstones.pending.json: null for a file that exists and will not parse. */
  readPendingTombstones(): AccountTombstone[] | null { return readTombstones(this.pendingTombstonePath); }
  writePendingTombstones(tombstones: readonly AccountTombstone[]): void { writePrivateState(this.pendingTombstonePath, { v: 1, tombstones }); }
  removePendingTombstones(): void { rmSync(this.pendingTombstonePath, { force: true }); }
}
