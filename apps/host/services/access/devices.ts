/**
 * Paired devices: the per-device credential a phone (or anyone the owner lets in) uses
 * instead of the shared token. The owner starts a pairing on the PC and gets a short code
 * that lives ten minutes; the device sends the code once and receives a token of its own
 * in an HttpOnly cookie. Only a hash of that token is stored, so devices.json in the state
 * dir (0600, written whole, and flushed before it replaces the old list whenever access
 * changes: private-state.ts) reveals nothing if read. Revocation also closes that device's
 * active streams; revoking all is one write of an empty, gated registry, after which every
 * credential (paired, pending or unconfirmed) is void. A device is either allowed to drive
 * (type, answer, manage) or only to watch. A durable enrollment is announced (`onPaired`) once
 * its write succeeded, so every other session can hear of a device it did not pair.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { RowOrigin } from "../../account/admission-order.ts";
import type { AccountBinding, AccountClear, PcAccountState } from "../../account/pc-binding.ts";
import { saveLocalRevokes } from "../../account/legacy-state.ts";
import { RevokeAllIntent } from "../../account/revoke-all-intent.ts";
import type { AccessAnswer, AccountRow, AccountRowSource, ListCommit } from "../../account/account-devices.ts";
import type { AddRecord, RemoveRecord } from "../../../../packages/crypto/account-records.ts";
import type { ClearReason } from "../../platform/connection-diagnostics.ts";
import type { DeviceKind } from "../../../../packages/protocol/access.ts";
import type { AccountPairing, AccountPairingEnd, AccountPairingState, DevicePairedEvent, DeviceRemovedEvent, DeviceRole, PairedDevice } from "../../../../packages/protocol/protocol.ts";
import type { MuxClock } from "../../../../packages/mux/relay-mux-engine.ts";
import type { Access } from "./access.ts";
import { writePrivateState } from "../../platform/private-state.ts";
import type { TailnetNodes } from "./tailnet-nodes.ts";
import { DeviceRevocations, type RevocationPorts } from "./device-revocations.ts";
import { type AccountRowsPorts, DeviceAccountRows } from "./device-account-rows.ts";
import { DevicePairing, same, type PairingPorts } from "./device-pairing.ts";
import { readDeviceRegistry, type AccountTombstone, type StoredDevice, isRelayPublicKey, keepsPairingOnUnlist, pairedHere, accountVouched, addedByMember, storedDevice } from "./device-registry.ts";
import { DeviceRemovals, describe, type RemovalPorts } from "./device-removals.ts";
import { DeviceMatching, type MatchingPorts } from "./device-matching.ts";
import { DeviceEnrollment, type EnrollmentPorts } from "./device-enrollment.ts";
import { type AdmissionPorts, DeviceAdmission } from "./device-admission.ts";
import { DeviceLinking, type LinkingPorts } from "./device-linking.ts";
import { DeviceRegistryLoad, type RegistryLoadPorts } from "./device-registry-load.ts";
import { type AccountAddsPorts, DeviceAccountAdds } from "./device-account-adds.ts";
import { DeviceListeners, type ListenerPorts } from "./device-listeners.ts";
import { type ConfirmProof, type DeviceMatch, type DeviceStoreState, type KeptOut, type KeyRemovedCause, type LinkArrival, MONOTONIC, type PairingCode, type PairingFailurePath, type PairingPath, type ProvisionalRow, readTombstones, tailnetNodesOf, tombstoneApplies, VOUCHED } from "./device-store-parts.ts";

export { markBeforeMove, OWED_STRIPS_FILE, owesStrip, readOwedStrips, withoutMembership, type OwedStrip } from "./device-account-rows.ts";
export { TOMBSTONE_RECORDS_MAX } from "./device-removals.ts";
export { AdmissionRefusedError, normalizeLabel } from "./device-enrollment.ts";
export { PENDING_PER_CODE, ReplacementNeedsAppError } from "./device-linking.ts";
export { futureLegacyPairing, newStreamKey, sameBrowser, streamCookie, streamKeys, VOUCHED, type ConfirmProof, type DeviceMatch, type DeviceStoreState, type KeptOut, type KeyRemovedCause, type LinkArrival, type PairingCode, type PairingFailurePath, type PairingPath, type PendingCode, type ProvisionalRow, type WaitingRows } from "./device-store-parts.ts";
export { CODE_TTL_MS, DeviceGoneError, DeviceReadOnlyError, PAIRING_LINK_MS, PAIRING_USES, PairingFinishingError, PairingGoneError, PairingRateLimitedError, PcInAccountError } from "./device-pairing.ts";

export class DeviceStore {
  private readonly state: DeviceStoreState = {
    devices: [], gateClosedAt: null, unconfirmedFirstPairs: [], revocations: new Map(), revokeAllListeners: new Set(),
    failedDenies: new Set(), failedRows: new Set(), denyProblem: null, waitingForListedRestore: false, revokeAllIntent: null,
    pending: null, pairingEndedListeners: new Set(), endedAccountCodes: [], clock: MONOTONIC, codeIssues: [],
    relayFailures: { code: { at: [], blockedUntil: 0 }, account: { at: [], blockedUntil: 0 }, vouched: { at: [], blockedUntil: 0 }, lan: { at: [], blockedUntil: 0 } },
    codeStarts: new Set(),
  };
  /** The pairing-code group (device-pairing.ts), made with the state: usable before the constructor hands this store to anything. */
  private readonly pairing = new DevicePairing(this.state, this.pairingPorts());
  private readonly revoking = new DeviceRevocations(this.state, this.revocationPorts());
  /** The account-row group (device-account-rows.ts), made with the state like the two above. */
  private readonly accountGroup = new DeviceAccountRows(this.state, this.accountRowPorts());
  /** The removal group (device-removals.ts), made with the state like the three above. */
  private readonly removing = new DeviceRemovals(this.state, this.removalPorts());
  /** The matching group (device-matching.ts), made with the state like the four above. */
  private readonly matching = new DeviceMatching(this.state, this.matchingPorts());
  /** The enrollment group (device-enrollment.ts), made with the state like the five above. */
  private readonly enrolling = new DeviceEnrollment(this.state, this.enrollmentPorts());
  /** The admission and sign-in checks (device-admission.ts), made with the state like the six above. */
  private readonly admission = new DeviceAdmission(this.state, this.admissionPorts());
  /** The linking group (device-linking.ts), made with the state like the seven above. */
  private readonly linking = new DeviceLinking(this.state, this.linkingPorts());
  /** The registry load group (device-registry-load.ts), made with the state like the eight above: the constructor runs it. */
  private readonly loading = new DeviceRegistryLoad(this.state, this.registryLoadPorts());
  /** The account adds group (device-account-adds.ts), made with the state like the nine above. */
  private readonly accountAdding = new DeviceAccountAdds(this.state, this.accountAddsPorts());
  /** The listener group (device-listeners.ts), made with the state like the ten above: it owns the gate's and the enrollments' listeners. */
  private readonly listeners = new DeviceListeners(this.state, this.listenerPorts());
  private readonly path: string;
  private readonly tombstonePath: string;
  private readonly pendingTombstonePath: string;
  /** Keys removed through the account (docs/account.md, rule 5); only a pairing on this PC clears one. */
  private tombstones: AccountTombstone[] = [];
  /** Why account records cannot be applied: a tombstone file that will not parse is not an empty one. */
  private accountProblem: string | null = null;
  readonly error: string | null = null;

  /**
   * `blocked`: why the registry may lack devices that must stay paired (state-merge.ts could not
   * take over the other state dir's): the store then stays gated and changes nothing, as for a
   * damaged registry, while the devices it holds still get in.
   */
  /** `accountBlocked`: why account records cannot be trusted here (a sibling dir's tombstones that could not be merged). */
  /**
   * `account`: the account-opens-all state, with OVIS_ACCOUNT_OPENS_ALL on. `pc`, this PC's account state
   * (server/account/pc-binding.ts): while it fails closed no device signs in or pairs and account records are refused,
   * so only this PC itself gets in. With `pc`, every row admitted gets its origin and the PC's account is its binding,
   * not its rows.
   */
  private joinedRows: AccountRowSource | null = null;
  private readonly pc: PcAccountState | null;
  private readonly foreignSibling: boolean;
  private readonly siblingLegacyCredential?: ((row: StoredDevice) => boolean) | undefined;
  private readonly listedChanges = new Set<() => void>();
  private readonly revokeAllPath: string;
  private readonly stateDirPath: string;
  constructor(stateDir: string, blocked: string | null = null, accountBlocked: string | null = null, account: { pc?: PcAccountState | null; joinedRows?: AccountRowSource | ((devices: DeviceStore) => AccountRowSource | null) | null; foreignSibling?: boolean; siblingLegacyCredential?: ((row: StoredDevice) => boolean) | undefined } = {}) {
    this.joinedRows = typeof account.joinedRows === "function" ? account.joinedRows(this) : account.joinedRows ?? null;
    this.pc = account.pc ?? null;
    // a clear from before the add-at-the-PC rule is dated now, before anything this run admits
    this.pc?.addAtPcSince();
    this.stateDirPath = stateDir;
    this.revokeAllPath = join(stateDir, "revoke-all.json");
    this.foreignSibling = account.foreignSibling === true;
    this.siblingLegacyCredential = account.siblingLegacyCredential;
    this.path = join(stateDir, "devices.json");
    this.tombstonePath = join(stateDir, "account-tombstones.json");
    this.pendingTombstonePath = join(stateDir, "account-tombstones.pending.json");
    const tombstones = readTombstones(this.tombstonePath);
    const pendingRead = readTombstones(this.pendingTombstonePath);
    const pending = pendingRead ?? [];
    if (accountBlocked !== null) this.accountProblem = accountBlocked;
    if (tombstones === null) {
      this.accountProblem = `Cannot read ${this.tombstonePath}: account records are refused until it is restored or fixed.`;
      this.tombstones = pending;
    } else this.tombstones = [...tombstones, ...pending.filter((t) => !tombstones.some((own) => own.key === t.key))];
    const read = readDeviceRegistry(this.path, this.opensAll());
    if (read.kind === "ok") {
      this.state.gateClosedAt = read.gateClosedAt;
      this.state.devices = read.devices;
    } else if (read.kind === "bad") {
      // A damaged registry is not a first installation. Keep it intact for recovery and
      // let the existing local/token/Tailscale routes provide access to the owner.
      this.error = `Cannot read ${this.path}. Restore a valid devices.json or fix its permissions, then restart the server. External access without a token or trusted Tailscale login remains blocked.`;
      console.error(this.error);
    }
    if (blocked !== null && this.error === null) {
      this.error = blocked;
      console.error(this.error);
    }
    // a Revoke all that stopped half way is finished before anything is served, whatever else could not be read (P8, T41)
    this.state.revokeAllIntent = this.pc && this.joinedRows ? new RevokeAllIntent(stateDir, this.revoking.revokeAllRows()) : null;
    // an account registry that will not read is not empty: every intent stays and nothing is written until it reads
    if (this.joinedRows?.blocked()) return;
    if (this.error === null) {
      try {
        this.revoking.resumeRevokeAll();
      } catch {
        // what could not be finished on disk is finished in memory, and the PC fails closed until a start finishes it
        this.state.devices = [];
        this.state.gateClosedAt ??= new Date().toISOString();
      }
    }
    const now = Date.now();
    // A future legacy creation time cannot make an old credential an approver or put its Revoke ahead of another.
    // Mark that credential only: its local sign-in and unrelated snapshot admissions remain available.
    if (this.error === null && this.accountProblem === null && this.pc && this.pc.strict === null) this.loading.quarantineLegacyClock(now);
    if (this.error === null && this.accountProblem === null && this.pc?.strict == null && !this.state.revokeAllIntent?.strict) {
      if (pending.length) {
        this.writeTombstones(this.tombstones);
        rmSync(this.pendingTombstonePath, { force: true });
      }
      this.loading.finishInterruptedWrites();
    }
    // the one-time legacy pass asks only whether the registry could be read: nothing is admitted before it (T50)
    if (this.error === null) this.loading.migrate();
  }

  /** Whether time `a` is after (or with `orSame`, not before) time `b`, in main's own string order, whatever the files hold. */
  private later(a: string, b: string, orSame = false): boolean {
    return orSame ? a >= b : a > b;
  }

  nextStamp(now: number): string { return this.loading.nextStamp(now); }

  /** Whether this row has expired or is denied, even if its own removal write has not happened yet. */
  private stale(device: StoredDevice): boolean {
    const before = device.before_move;
    // A copy of a different PC's browser credential is not a pairing here. Keep twins witnessed before an identity reset.
    if (this.foreignSibling && device.imported && device.relay_public_key === undefined && !this.siblingLegacyCredential?.(device)) return true;
    if (this.pc !== null && this.tombstones.some(t => t.record_id === "local" && t.key === device.relay_public_key)) return true;
    if (this.state.failedRows.has(device.id) || (device.relay_public_key !== undefined && this.state.failedDenies.has(device.relay_public_key))) return true;
    // a tombstone of this PC keeps its key out (P13, rule 1)
    const tombstoned = device.relay_public_key !== undefined
      && this.tombstones.some((t) => t.key === device.relay_public_key
        && tombstoneApplies(t, before)
        && (device.untrusted_created_at === device.created_at || !pairedHere(device) || this.later(t.removed_at, device.created_at, true)));
    return tombstoned;
  }

  get accountError(): string | null {
    return this.accountIntegrityError;
  }

  /** The sessions of every row of this PC's own devices that holds `key` end, as for a row that changed under them. */
  closeKeySessions(key: string): void {
    for (const row of [...this.state.devices]) if (row.relay_public_key === key) this.closeAccountSessions(row.id);
  }

  /** A local denial does not need the listed registry; it still needs the rest of the PC's safety state. */
  get revokeAllError(): string | null {
    return this.revokeIntegrityError ?? this.state.denyProblem;
  }

  private get revokeIntegrityError(): string | null {
    return this.pc?.strict ?? this.accountProblem;
  }

  private get accountIntegrityError(): string | null {
    return this.revokeIntegrityError ?? this.state.denyProblem ?? this.state.revokeAllIntent?.strict ?? this.joinedRows?.blocked() ?? null;
  }

  /** No device gets in by a row or a code when the PC cannot trust its account state. */
  get failsClosed(): boolean {
    // one rule (S19): with the flag on, anything that makes account records refused makes only this PC get in
    return this.pc !== null && this.accountIntegrityError !== null;
  }

  /** The admission group's members (device-admission.ts). */
  admits(key: string | undefined, confirm?: ConfirmProof, options?: { pairingHere?: boolean; retainId?: string }): boolean { return this.admission.admits(key, confirm, options); }
  keptOut(key: string, options?: { pairingHere?: boolean }): KeptOut | null { return this.admission.keptOut(key, options); }

  /** The pairing-code group's members (device-pairing.ts). */
  onPairingEnded(listener: (codeId: string) => void): () => void { return this.pairing.onPairingEnded(listener); }

  /** P14: this PC's denial counter, 0 while the release flag is off; the admission guard compares it (records.ts). */
  gen(): number { return this.pc?.gen() ?? 0; }

  admitsFromList(key: string): boolean { return this.admission.admitsFromList(key); }

  /** Hears every key a deny takes, in the deny turn, rows or not (Revoke, account remove, block, Revoke all). */
  onKeyRemoved(listener: (key: string, cause: KeyRemovedCause) => void): () => void { return this.removing.onKeyRemoved(listener); }

  redeemCode(code: string, how: "code" | "qr", key: string, now = Date.now()): ReturnType<DeviceLinking["redeemCode"]> { return this.linking.redeemCode(code, how, key, now); }

  releaseRedemption(codeId: string, key: string): void { this.linking.releaseRedemption(codeId, key); }

  /** The enrollment group's members (device-enrollment.ts). */
  admitConfirmed(confirm: { codeId: string; key: string; label: string; kind?: DeviceKind; source: "screen" | "recover" }, now = Date.now()): DeviceMatch | null { return this.enrolling.admitConfirmed(confirm, now); }

  private canSpeak(id: string, ownLeave = false): boolean { return this.admission.canSpeak(id, ownLeave); }
  private memberAdmitted(row: StoredDevice, now: number): boolean { return this.admission.memberAdmitted(row, now); }
  canRevokeAsPc(access: Access): boolean { return this.admission.canRevokeAsPc(access); }
  remoteRevoke(callerId: string | null, targetId: string): "allowed" | "older" | "unorderable" { return this.admission.remoteRevoke(callerId, targetId); }

  /** The removal group's members (device-removals.ts). */
  removeRefusal(signer: string, key: string, account: string): "record_invalid" | "older_device" | null { return this.removing.removeRefusal(signer, key, account); }

  /** The origin of the row `id` in devices.json (P22), or null for a row this PC holds no origin of. */
  originOf(id: string): RowOrigin | null {
    return this.state.devices.find((d) => d.id === id)?.origin ?? null;
  }

  /** Whether the account-opens-all release flag is on for this store. */
  opensAll(): boolean { return this.pc !== null; }

  /** The account-row group's members (device-account-rows.ts). */
  accountPolicyActive(): boolean { return this.accountGroup.accountPolicyActive(); }
  bindByService(account: string, listingId?: string): void { this.accountGroup.bindByService(account, listingId); }
  standingAccountBinding(): AccountBinding | null { return this.accountGroup.standingAccountBinding(); }
  accountClears(): readonly AccountClear[] { return this.accountGroup.accountClears(); }
  accountRowsMoving(): boolean { return this.accountGroup.accountRowsMoving(); }
  rebindAccount(fromBindId: string, next: Parameters<PcAccountState["rebind"]>[1]): void { this.accountGroup.rebindAccount(fromBindId, next); }
  serviceBinding(): string | null { return this.accountGroup.serviceBinding(); }
  serviceListing(): string | undefined { return this.accountGroup.serviceListing(); }
  pinServiceListing(binding: string, listing: string): void { this.accountGroup.pinServiceListing(binding, listing); }
  awaitsFirstListing(): boolean { return this.accountGroup.awaitsFirstListing(); }
  linkBinding(): string | null { return this.accountGroup.linkBinding(); }

  /**
   * PcAccountState.addAtPcSince: a link joins this PC to an account only under a code it issued itself (issuedAtPc), or
   * from a device whose digits this PC's own screen approved since it left (approvedHereSince).
   */
  addAtPcRequired(): boolean { return this.pc?.addAtPcSince() != null; }

  /** Whether the row `id` was let in by digits approved on this PC's own screen, by no member, after its account stopped listing it. */
  approvedAtPcSinceClear(id: string): boolean {
    const since = this.pc?.addAtPcSince();
    const row = this.state.devices.find(device => device.id === id);
    const origin = row?.origin;
    // a PC the account vouched for came in on the account's word, never on digits this PC's screen approved
    return since != null && origin !== undefined && !accountVouched(row!) && origin.admit_no >= since && origin.by === null && (origin.from === "pc" || (origin.from === "remote" && origin.how === "digits"));
  }

  /** Whether the code `pinned` (pinnedCode) was started at this PC itself, by its own window or command, and is still the code pending. */
  issuedAtPc(pinned: object): boolean { return this.state.pending === pinned && this.state.pending.atPc === true; }

  /** Whether a device of the account this PC left is told to add it again (relay/session.ts): while the add at the PC is owed. */
  readdRequired(): boolean { return this.addAtPcRequired(); }

  provedFormerAccountKey(deviceId: string, proof: { nonce: Uint8Array; signature: string; serverId: string }): Promise<boolean> { return this.accountGroup.provedFormerAccountKey(deviceId, proof); }

  private snapshotOnlyMember(row: StoredDevice): boolean { return this.admission.snapshotOnlyMember(row); }

  holdsLocalKey(key: string): boolean {
    return this.state.devices.some(row => row.relay_public_key === key && !this.snapshotOnlyMember(row) && !this.stale(row));
  }

  private listedKey(key: string | undefined): boolean { return this.admission.listedKey(key); }
  reconcileSnapshotMembers(list: ListCommit): void { this.admission.reconcileSnapshotMembers(list); }

  dropListedRemoved(list: ListCommit): void { this.removing.dropListedRemoved(list); }

  accountOnly(id: string): boolean { return this.accountGroup.accountOnly(id); }

  deviceNumber(id: string): number | null {
    return this.joinedRows?.row(id)?.no ?? this.originOf(id)?.admit_no ?? null;
  }

  noteRelayRevoked(): void { this.accountGroup.noteRelayRevoked(); }
  clearAccountBinding(reason: ClearReason, by: string): boolean { return this.accountGroup.clearAccountBinding(reason, by); }
  settleMovedRows(moved: { readonly from: string; readonly at: string }): void { this.accountGroup.settleMovedRows(moved); }

  private admitted(device: StoredDevice, now: number, path: { startedBy?: string | null; digits?: boolean } = {}): StoredDevice { return this.admission.admitted(device, now, path); }

  /**
   * Whether the gate is closed to strangers: it is from the first pairing on, and stays so when
   * every device is revoked (revoking must never reopen the LAN); this PC itself always gets in.
   */
  get gated(): boolean {
    // what access reads: a PC that fails closed is closed to strangers, paired or not (S19)
    return this.failsClosed || this.rawGated;
  }

  /** The gate as the registry holds it, for what is persisted and announced (closeGate, save); access reads gated. */
  private get rawGated(): boolean {
    return this.error !== null || this.state.gateClosedAt !== null || this.state.devices.length > 0;
  }

  /** The listener group's members (device-listeners.ts). */
  onGateClosed(listener: () => void): () => void { return this.listeners.onGateClosed(listener); }
  endWithGate(close: () => void): () => void { return this.listeners.endWithGate(close); }
  closeGate(): void { this.listeners.closeGate(); }

  /** The linking group's members (device-linking.ts). */
  onLinked(id: string, listener: (sessionId: string) => void): () => void { return this.linking.onLinked(id, listener); }

  onRevoke(id: string, close: (waiting?: true) => void): () => void { return this.listeners.onRevoke(id, close); }
  onPaired(listener: (event: DevicePairedEvent, origin: readonly string[]) => void): () => void { return this.listeners.onPaired(listener); }

  private assertWritable(): void {
    if (this.error !== null) throw new Error(this.error);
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

  listAccountJoined(currentId: string | null, withKeys = false): PairedDevice[] { return this.accountGroup.listAccountJoined(currentId, withKeys); }
  listsAccountRow(id: string): boolean { return this.accountGroup.listsAccountRow(id); }

  /**
   * The rows one whole read let in (AccountRowPorts.admitted). Not announced as a pairing is (onPaired): only this PC's
   * own window is told (server/join-notices.ts).
   */

  /** Hears that an account row may have stopped being listed: after a write of either file, a refusal, a safety change. */
  onListedChange(listener: () => void): () => void {
    this.listedChanges.add(listener);
    return () => { this.listedChanges.delete(listener); };
  }

  private listedChanged(): void {
    for (const listener of [...this.listedChanges]) {
      try { listener(); } catch (error) { console.warn(`[devices] a listed-row listener failed: ${describe(error)}`); }
    }
  }

  onPairingStarted(listener: () => void): () => void { return this.pairing.onPairingStarted(listener); }

  codeLive(codeId: string, now = Date.now()): boolean { return this.pairing.codeLive(codeId, now); }

  activePairing(now = Date.now()): PairingCode | null { return this.pairing.activePairing(now); }

  startPairing(now = Date.now(), from?: Parameters<DevicePairing["startPairing"]>[1]): PairingCode { return this.pairing.startPairing(now, from); }

  pairingForNoAccount(by: string | null = null, now = Date.now(), issuedUnder?: string): PairingCode { return this.pairing.pairingForNoAccount(by, now, issuedUnder); }

  /**
   * The account named for this PC when the relay tab's code that the row `id` waits under was made (pairingForNoAccount),
   * whatever is named now: its link is taken into that account only. Null for a row that does not wait under such a code.
   */
  issuedUnder(id: string): string | null {
    return this.state.pending?.waiting?.rows.has(id) === true && this.state.pending.named === undefined ? this.state.pending.issuedUnder ?? null : null;
  }

  pairingForAccount(account: string, by: string | null = null, now = Date.now(), want?: string): PairingCode & AccountPairing { return this.pairing.pairingForAccount(account, by, now, want); }

  startAccountPairing(account: string, by: string | null = null, now = Date.now()): PairingCode & AccountPairing { return this.pairing.startAccountPairing(account, by, now); }

  endNoAccountPairing(): boolean { return this.pairing.endNoAccountPairing(); }

  waitingFor(id: string): string | null { return this.linking.waitingFor(id); }

  /**
   * The code made for a PC in no account that is alive now (pairingForNoAccount, startAccountPairing): the code pending
   * and the PC still in no account, within its ten minutes or, past them, while a device that paired with it in time
   * still waits to link (expirePending; it pairs no new device then). Null for none. What it returns names that code
   * and no later one, so a link holds it from its arrival to its write (LinkArrival).
   */
  pinnedCode(now = Date.now()): object | null {
    if (this.state.pending?.noAccountOnly === true && this.pairing.codeOver(this.state.pending, now)) this.pairing.expirePending();
    const pending = this.state.pending;
    return pending?.noAccountOnly === true && this.account() === null && (!this.pairing.codeOver(pending, now) || (pending.waiting?.rows.size ?? 0) > 0) ? pending : null;
  }

  /** The account a code from pinnedCode was made for (startAccountPairing); null for the relay tab's code, or a code no longer pending. */
  pinnedFor(pinned: object): string | null {
    return this.state.pending === pinned ? this.state.pending.named?.account ?? null : null;
  }

  /** Whether `code` is the six digits of a code that pinnedCode names now: its offer carries the mark (shared/relay-offer.ts `admission`). */
  isPinnedCode(code: string): boolean {
    return this.pinnedCode() !== null && this.state.pending !== null && same(code, this.state.pending.code);
  }

  /** What the last link of the row `id` that waits to link waits for or got (records.ts applyLink); the keep shows it. */
  noteLink(id: string, link: "asked" | "service_unreachable"): void {
    const row = this.state.pending?.waiting?.rows.get(id);
    if (row) row.link = link;
  }

  /** The clock a row that waits to link is bounded on (useClock): the wait of its link for the account service is too. */
  waitClock(): MuxClock {
    return this.state.clock;
  }

  accountPairingState(id: string, now = Date.now()): AccountPairingState { return this.pairing.accountPairingState(id, now); }

  pairingForOffer(by: string | null = null, now = Date.now(), want?: string): PairingCode { return this.pairing.pairingForOffer(by, now, want); }


  holdPairing(id: string): void { this.pairing.holdPairing(id); }



  pairingId(): string | null { return this.pairing.pairingId(); }

  endPairing(match?: { readonly code?: string; readonly id?: string }, why: AccountPairingEnd = "cancelled"): boolean { return this.pairing.endPairing(match, why); }

  /**
   * The clock a row that waits to link is bounded on, and a code's redemption with it (codeOver). It only moves
   * forward (performance.now by default), so a PC's wall clock set back extends none of those bounds. A test hands in
   * one it moves by hand.
   */
  useClock(clock: MuxClock): void {
    this.state.clock = clock;
  }

  /** Cancels in-memory expiry timers without changing saved state or notifying listeners: for server shutdown. */
  stop(): void {
    this.state.pending?.cancelExpiry?.();
    if (this.state.pending) this.state.pending.cancelExpiry = undefined;
    for (const row of this.state.pending?.waiting?.rows.values() ?? []) row.cancel();
  }



  private provisional(id: string): ProvisionalRow | undefined { return this.linking.provisional(id); }

  /** The matching group's members (device-matching.ts). */
  sessionRow(id: string): { role: DeviceRole; key: string | undefined; provisional: boolean } | null { return this.matching.sessionRow(id); }

  /**
   * Step 2 (S2-25): the account-joined rows (server/account/account-devices.ts), set only while Step 2 is on.
   * They never enter devices.json (P1); they sign in by relay AUTH with their registered key and are drive principals
   * once usable, judged by the same Revokes as a devices.json row.
   */
  attachAccountRows(source: AccountRowSource | null): void { this.joinedRows = source; }

  /** An account row as the order and Revoke checks see a row: its key, this PC's account, its admission order. */
  private joinedAsStored(row: AccountRow): StoredDevice {
    return { id: row.id, label: row.label, role: "drive", token_hash: "", relay_public_key: row.key, created_at: row.confirmed_at, last_seen_at: null, account: this.account() ?? undefined, origin: row.origin };
  }

  /** One standing verdict for a proved list sign-in and its HTTP and WebSocket sessions. */
  private listedAccess(row: AccountRow): AccessAnswer | null {
    return this.accountGroup.accountRowStale(row) ? null : this.joinedRows?.access(row.id) ?? null;
  }

  /** A durable safety change can end a stream without a new request from its owner. */
  recheckListedSessions(): void {
    for (const row of this.joinedRows?.rows() ?? []) {
      if (this.accountGroup.accountRowStale(row)) this.closeAccountSessions(row.id);
    }
    this.listedChanged();
  }

  /** A row of either store by id, an account row as the order checks see it. */
  private anyRow(id: string): StoredDevice | undefined {
    const row = this.joinedRows?.row(id) ?? null;
    return this.state.devices.find((d) => d.id === id) ?? (row === null ? undefined : this.joinedAsStored(row));
  }

  /** Every row of `key` in either store, the account rows as the order checks see them. */
  private rowsOfKey(key: string): StoredDevice[] {
    return [...this.state.devices.filter((d) => d.relay_public_key === key), ...(this.joinedRows?.rowsByKey(key) ?? []).map((row) => this.joinedAsStored(row))];
  }

  matchAccountRelay(deviceId: string, nonce: Uint8Array, signature: string, serverId: string): Promise<{ match: DeviceMatch } | { refused: Exclude<AccessAnswer, { ok: true }>; holdUntil: string | null } | null> {
    return this.matching.matchAccountRelay(deviceId, nonce, signature, serverId);
  }

  isAccountRow(id: string): boolean { return this.accountGroup.isAccountRow(id); }

  isVouchedPeerPcSession(id: string, sessionKey: string): boolean { return this.admission.isVouchedPeerPcSession(id, sessionKey); }

  closeAccountSessions(id: string): void { this.accountGroup.closeAccountSessions(id); }

  provisionalStands(id: string): boolean { return this.linking.provisionalStands(id); }

  turnAway(id: string, why: "account_mismatch" | "unverified", account?: string): void { this.linking.turnAway(id, why, account); }

  linkArrived(id: string, wasProvisional = false, counted = true): LinkArrival | null { return this.linking.linkArrived(id, wasProvisional, counted); }

  pairingsRenewedBy(key: string): readonly StoredDevice[] | null { return this.linking.pairingsRenewedBy(key); }

  pair(code: string, label: string, role: DeviceRole, now = Date.now(), origin: readonly string[] = [], localCodeOnly = false, kind?: DeviceKind): { token: string; device: DeviceMatch } | null {
    return this.enrolling.pair(code, label, role, now, origin, localCodeOnly, kind);
  }


  pairRelay(code: string, label: string, publicKey: string, now = Date.now(), admit?: () => boolean, kind?: DeviceKind): { device: DeviceMatch } | null {
    return this.enrolling.pairRelay(code, label, publicKey, now, admit, kind);
  }

  assertRelayPairing(path: PairingFailurePath = "code", now = Date.now()): void { this.pairing.assertRelayPairing(path, now); }

  noteRelayFailure(path: PairingFailurePath = "code", now = Date.now()): void { this.pairing.noteRelayFailure(path, now); }

  pairRelayApproved(label: string, publicKey: string, approval: { path: PairingPath; addedBy?: string; vouchedIn?: string; id?: string; kind?: DeviceKind }, now = Date.now(), admit?: () => boolean): { device: DeviceMatch } | null {
    return this.enrolling.pairRelayApproved(label, publicKey, approval, now, admit);
  }

  account(): string | null {
    if (this.pc !== null) return this.pc.account();
    return this.state.devices.find((d) => d.account !== undefined)?.account ?? null;
  }

  /** Whether the row `id`, or another row of its key that a revoke of it would take too (revoke), is a member of `account`. */
  isMemberOf(id: string, account: string): boolean {
    const key = this.relayKeyOf(id);
    return this.state.devices.some((d) => (d.id === id || (key !== undefined && d.relay_public_key === key)) && d.account === account && d.relay_public_key !== undefined);
  }

  isAccountApproverSession(id: string, sessionKey: string): boolean { return this.admission.isAccountApproverSession(id, sessionKey); }

  /** On a PC without an account, reuse the paired device's right to hold a pairing code, for this PC only. */
  private isPcPairingApprover(id: string): boolean {
    const device = this.state.devices.find((row) => row.id === id);
    return this.account() === null && device?.relay_public_key !== undefined && !this.stale(device)
      && this.canHoldCode(id) && this.canSpeak(id);
  }

  relayPairingApprovalScope(id: string, sessionKey: string): "account" | "pc" | null {
    if (this.account() !== null) return this.isAccountApproverSession(id, sessionKey) ? "account" : null;
    // A fresh pairing owns this PC session's row, not proof of its signing key.
    if (sessionKey !== "" && this.relayKeyOf(id) !== sessionKey) return null;
    return this.isPcPairingApprover(id) ? "pc" : null;
  }

  /** A signed-in device can drive this PC without a local pairing. It counts for a vouched PC join only. */
  hasAccountPcDriver(held: (key: string) => boolean): boolean {
    if (this.hasAccountApprover()) return true;
    const binding = this.pc?.binding();
    const rows = this.joinedRows;
    if (!binding || binding.pending || (binding.service && binding.listing_id === undefined)) return false;
    if (!rows || rows.missing() || rows.account?.() !== binding.account) return false;
    return rows.rows().some(row => this.listsAccountRow(row.id) && this.canSpeak(row.id) && !held(row.key));
  }

  hasAccountApprover(): boolean { return this.admission.hasAccountApprover(); }
  isAccountApprover(id: string): boolean { return this.admission.isAccountApprover(id); }
  private approverAccount(id: string): string | null { return this.admission.approverAccount(id); }

  matchRelay(deviceId: string, nonce: Uint8Array, signature: string, serverId: string, now = Date.now()): Promise<DeviceMatch | null> {
    return this.matching.matchRelay(deviceId, nonce, signature, serverId, now);
  }

  match(token: string | undefined, now = Date.now()): DeviceMatch | null { return this.matching.match(token, now); }

  update(id: string, patch: { label?: string; role?: DeviceRole }): PairedDevice | null {
    this.assertWritable();
    const device = this.state.devices.find((d) => d.id === id);
    if (!device) {
      if (patch.label === undefined || patch.role !== undefined) return null;
      const row = this.joinedRows?.rename(id, patch.label);
      return row ? this.accountGroup.joinedAsPaired(row, null) : null;
    }
    const updated = { ...device, ...(patch.label === undefined ? {} : { label: patch.label }), ...(patch.role === undefined ? {} : { role: patch.role }) };
    const next = this.state.devices.map((d) => d === device ? updated : d);
    this.save(next);
    this.state.devices = next;
    if (updated.role !== device.role) {
      const listeners = this.state.revocations.get(id);
      this.state.revocations.delete(id);
      for (const close of listeners ?? []) close();
    }
    return { id: updated.id, label: updated.label, role: updated.role, ...(updated.kind === undefined ? {} : { kind: updated.kind }), created_at: updated.created_at, last_seen_at: updated.last_seen_at, current: false, ...(updated.relay_public_key === undefined ? {} : { via_relay: true as const }) };
  }

  onRemoved(listener: (event: DeviceRemovedEvent, key: string | undefined) => void): () => void { return this.removing.onRemoved(listener); }

  /** The nodes the owner's tailnet requests are checked against (tailnet-nodes.ts); none on a store that has none. */
  attachTailnetNodes(nodes: TailnetNodes): void {
    this.tailnet = nodes;
  }
  private tailnet: TailnetNodes | null = null;

  /** A row's credential arrived from the tailnet node `nodeId`: kept on the row, at its first use and each change. */
  noteTailnetNode(rowId: string, nodeId: string): void {
    const device = this.state.devices.find((d) => d.id === rowId);
    if (this.error !== null || device === undefined || device.tailnet_nodes?.includes(nodeId)) return;
    // every node is kept, none trimmed: each is one its removal must keep out (a phone's node changes only when set up again)
    const updated = { ...device, tailnet_nodes: [...device.tailnet_nodes ?? [], nodeId] };
    const next = this.state.devices.map((d) => d === device ? updated : d);
    try {
      this.save(next);
      this.state.devices = next;
    } catch (error) { console.warn(`[devices] the tailnet node of ${rowId} was not saved: ${describe(error)}`); }
  }

  tailnetRowsOf(nodeId: string): string[] {
    return this.state.devices.filter((d) => d.tailnet_nodes?.includes(nodeId)).map((d) => d.id);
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

  /** Allow on this PC's own window: the node is let in by its login again. */
  allowTailnetNode(id: string): void {
    const tailnet = this.tailnet;
    if (tailnet === null) throw new Error("This PC keeps no Tailscale devices out.");
    tailnet.allow(id);
  }

  private keepOutNodesOf(rows: readonly StoredDevice[]): void {
    this.keepOutTailnetNodes(tailnetNodesOf(rows).map((id) => ({ id })));
  }

  revoke(id: string, by: DeviceRemovedEvent["by"] = "pc"): boolean { return this.revoking.revoke(id, by); }

  /**
   * Told on every revokeAll, after the empty registry is saved: a relay pairing by comparing digits
   * that is still under way (server/relay/session.ts) ends there, approved or not, so no device is
   * made from a comparison the owner's "revoke all" came after.
   */
  onRevokeAll(listener: () => void): () => void { return this.revoking.onRevokeAll(listener); }

  /**
   * Every paired device loses its access in one durable write, the caller's own included; the
   * ids it returns are for the cleanup that follows (push subscriptions, page media). The write
   * comes first and alone: until it succeeds nothing changes, and if it throws, the registry,
   * every credential and every listener stay as they were. After it, the pending code and every
   * unconfirmed first-pair credential are void as well, and every revoked device's streams close.
   * The gate stays closed, with a timestamp even when nothing was ever confirmed (only first-pair
   * candidates existed): revoking must never reopen the LAN, not even after a restart.
   */
  revokeAll(): string[] { return this.revoking.revokeAll().removed; }

  revokeAllForLogout(bindingId: string | null) { return this.revoking.revokeAll(bindingId ?? undefined); }

  private revocationPorts(): RevocationPorts {
    return {
      pc: () => this.pc, revokeAllPath: () => this.revokeAllPath, joinedRows: () => this.joinedRows, seenNodeIds: () => this.tailnet?.seenIds(), rawGated: () => this.rawGated, failsClosed: () => this.failsClosed,
      holdsCode: id => this.state.pending?.holders.has(id) === true, assertWritable: () => this.assertWritable(), anyRow: id => this.anyRow(id),
      stale: device => this.stale(device), nextStamp: now => this.nextStamp(now), keepOutNodesOf: rows => this.keepOutNodesOf(rows),
      keepOutTailnetNodes: nodes => this.keepOutTailnetNodes(nodes), tombstone: (rows, now) => this.tombstone(rows, now), drop: (gone, by) => this.removing.drop(gone, by),
      dropWaiting: keys => this.removing.dropWaiting(keys), closeAccountSessions: id => this.closeAccountSessions(id),
      endPairing: (match, why) => this.endPairing(match, why), voidPending: why => this.pairing.voidPending(why),
      save: (devices, gateClosedAt) => this.save(devices, gateClosedAt), announceRemoval: (device, by) => this.removing.announceRemoval(device, by),
      clearAccountBinding: (reason, by, expectedBinding) => this.accountGroup.clearAccountBinding(reason, by, expectedBinding), endAccountRows: reason => this.accountGroup.endAccountRows(reason),
      tellGateClosed: () => this.listeners.tellGateClosed(), recheckListedSessions: () => this.recheckListedSessions(), joinedAsStored: row => this.joinedAsStored(row),
    };
  }

  private pairingPorts(): PairingPorts {
    return {
      assertWritable: () => this.assertWritable(), has: id => this.has(id), canHoldCode: id => this.canHoldCode(id), approverAccount: id => this.approverAccount(id),
      account: () => this.account(), opensAll: () => this.opensAll(), dropIfLinkTimeOver: id => { this.provisional(id); },
      dropProvisional: (waiting, row, why) => this.removing.dropProvisional(waiting, row, why),
    };
  }

  private accountRowPorts(): AccountRowsPorts {
    return {
      pc: () => this.pc, stateDir: () => this.stateDirPath, joinedRows: () => this.joinedRows, account: () => this.account(), accountError: () => this.accountError,
      opensAll: () => this.opensAll(), assertWritable: () => this.assertWritable(), isTombstoned: key => this.isTombstoned(key),
      resumeRevokeAll: () => this.revoking.resumeRevokeAll(), drop: (gone, by) => this.removing.drop(gone, by), save: devices => this.save(devices),
    };
  }

  private removalPorts(): RemovalPorts {
    return {
      opensAll: () => this.opensAll(), account: () => this.account(), joinedRows: () => this.joinedRows, assertAccountWritable: () => this.assertAccountWritable(),
      resumeRevokeAll: () => this.revoking.resumeRevokeAll(), deny: (keys, write) => this.revoking.deny(keys, write), keepOut: rows => this.revoking.keepOut(rows),
      dropBeforeWrite: (gone, by, joined) => this.revoking.dropBeforeWrite(gone, by, joined), closeAccountSessions: id => this.closeAccountSessions(id),
      keepOutNodesOf: rows => this.keepOutNodesOf(rows), save: (devices, gateClosedAt) => this.save(devices, gateClosedAt), endPairing: (match, why) => this.endPairing(match, why),
      codeOver: (pending, now) => this.pairing.codeOver(pending, now), revoke: (id, by) => this.revoke(id, by), rowsOfKey: key => this.rowsOfKey(key), later: (a, b) => this.later(a, b),
      tombstones: () => this.tombstones, isTombstoned: key => this.isTombstoned(key), writeTombstones: next => this.writeTombstones(next),
      readPendingTombstones: () => readTombstones(this.pendingTombstonePath),
      writePendingTombstones: tombstones => writePrivateState(this.pendingTombstonePath, { v: 1, tombstones }),
      removePendingTombstones: () => rmSync(this.pendingTombstonePath, { force: true }),
    };
  }

  private matchingPorts(): MatchingPorts {
    return {
      error: () => this.error, failsClosed: () => this.failsClosed, accountError: () => this.accountError, refreshPc: () => { this.pc?.refresh(); },
      joinedRows: () => this.joinedRows, stale: device => this.stale(device), memberAdmitted: (device, now) => this.memberAdmitted(device, now),
      accountRowStale: row => this.accountGroup.accountRowStale(row), listedAccess: row => this.listedAccess(row), provisional: id => this.provisional(id),
      pruneUnconfirmedFirstPairs: now => this.pairing.pruneUnconfirmedFirstPairs(now), admitsFirstPair: () => this.admits(undefined),
      admitted: (device, now) => this.admitted(device, now), save: (devices, gateClosedAt) => this.save(devices, gateClosedAt),
      endPairing: () => this.endPairing(), announce: (device, enrolledAt, origin) => this.listeners.announce(device, enrolledAt, origin),
    };
  }

  private enrollmentPorts(): EnrollmentPorts {
    return {
      pc: () => this.pc, joinedRows: () => this.joinedRows, admits: (key, confirm, options) => this.admits(key, confirm, options),
      assertWritable: () => this.assertWritable(), assertAccountWritable: () => this.assertAccountWritable(), gated: () => this.gated, failsClosed: () => this.failsClosed,
      accountError: () => this.accountError, account: () => this.account(), opensAll: () => this.opensAll(), accountPolicyActive: () => this.accountPolicyActive(),
      isAccountApprover: id => this.isAccountApprover(id), approverAccount: id => this.approverAccount(id), isPcPairingApprover: id => this.isPcPairingApprover(id),
      canHoldCode: id => this.canHoldCode(id), isTombstoned: key => this.isTombstoned(key), removedByAccount: key => this.removedByAccount(key),
      clearTombstone: key => this.clearTombstone(key), listedKey: key => this.listedKey(key), snapshotOnlyMember: row => this.snapshotOnlyMember(row), stale: device => this.stale(device),
      has: id => this.has(id), hasKey: key => this.hasKey(key), canAddAt: (id, key) => this.canAddAt(id, key), keyHeldByOther: (key, id) => this.keyHeldByOther(key, id),
      relayKeyOf: id => this.relayKeyOf(id), knowingRemovals: device => this.knowingRemovals(device), admitted: (device, now, path) => this.admitted(device, now, path),
      announce: (device, enrolledAt, origin) => this.listeners.announce(device, enrolledAt, origin), save: (devices, gateClosedAt) => this.save(devices, gateClosedAt),
      closeAccountSessions: id => this.closeAccountSessions(id), pruneUnconfirmedFirstPairs: now => this.pairing.pruneUnconfirmedFirstPairs(now),
      checkPairingCode: (code, now, lan) => this.pairing.checkPairingCode(code, now, lan), codeOver: (pending, now) => this.pairing.codeOver(pending, now),
      voidPending: () => this.pairing.voidPending(), endNoAccountCode: () => this.pairing.endNoAccountCode(),
      assertRelayPairing: (path, now) => this.assertRelayPairing(path, now), noteRelayFailure: (path, now) => this.noteRelayFailure(path, now),
      dropProvisional: (waiting, row, why) => this.removing.dropProvisional(waiting, row, why),
    };
  }

  private admissionPorts(): AdmissionPorts {
    return {
      pc: () => this.pc, joinedRows: () => this.joinedRows, accountError: () => this.accountError, failsClosed: () => this.failsClosed, opensAll: () => this.opensAll(),
      account: () => this.account(), serviceBinding: () => this.serviceBinding(), serviceListing: () => this.serviceListing(), listedAccess: row => this.listedAccess(row),
      isTombstoned: key => this.isTombstoned(key), siblingLegacyCredential: row => this.siblingLegacyCredential?.(row) === true, stale: device => this.stale(device),
      relayKeyOf: id => this.relayKeyOf(id), anyRow: id => this.anyRow(id), rowsOfKey: key => this.rowsOfKey(key), dropListedRemoved: list => this.dropListedRemoved(list),
      dropBeforeWrite: (gone, by, joined) => this.revoking.dropBeforeWrite(gone, by, joined),
    };
  }

  private linkingPorts(): LinkingPorts {
    return {
      pc: () => this.pc, account: () => this.account(), opensAll: () => this.opensAll(), admits: (key, confirm, options) => this.admits(key, confirm, options),
      assertAccountWritable: () => this.assertAccountWritable(), removedByAccount: key => this.removedByAccount(key), tombstones: () => this.tombstones,
      clearTombstone: key => this.clearTombstone(key), stale: device => this.stale(device), pinnedCode: () => this.pinnedCode(),
      listed: id => this.list(null).find((d) => d.id === id) ?? null, save: devices => this.save(devices),
      enroll: (device, now, origin, codeSpent, path) => this.enrolling.enroll(device, now, origin, codeSpent, path), endNoAccountCode: () => this.pairing.endNoAccountCode(),
      closeAccountSessions: id => this.closeAccountSessions(id), dropProvisional: (waiting, row, why, account) => this.removing.dropProvisional(waiting, row, why, account),
      checkPairingCode: (code, now) => this.pairing.checkPairingCode(code, now), assertRelayPairing: (path, now) => this.assertRelayPairing(path, now),
      noteRelayFailure: (path, now) => this.noteRelayFailure(path, now),
    };
  }

  private listenerPorts(): ListenerPorts {
    return {
      rawGated: () => this.rawGated, assertWritable: () => this.assertWritable(), save: (devices, gateClosedAt) => this.save(devices, gateClosedAt),
      voidPending: () => this.pairing.voidPending(), joinedRows: () => this.joinedRows,
    };
  }

  private registryLoadPorts(): RegistryLoadPorts {
    return {
      pc: () => this.pc, error: () => this.error, joinedRows: () => this.joinedRows, tombstones: () => this.tombstones,
      replaceTombstones: next => { writePrivateState(this.tombstonePath, { v: 1, tombstones: next }); this.tombstones = next; },
      isTombstoned: key => this.isTombstoned(key), stale: device => this.stale(device),
      noteAccountProblem: message => { this.accountProblem ??= message; }, save: (devices, gateClosedAt) => this.save(devices, gateClosedAt),
      settleMovedRows: moved => this.settleMovedRows(moved),
    };
  }

  private accountAddsPorts(): AccountAddsPorts {
    return {
      account: () => this.account(), tombstones: () => this.tombstones, stale: device => this.stale(device),
      accountGroups: () => this.accountGroups(), save: devices => this.save(devices),
    };
  }

  has(id: string): boolean { return this.state.devices.some((device) => device.id === id) || (this.joinedRows?.row(id) ?? null) !== null; }

  /** When the row `id` was added here (an account row: when it was confirmed), or undefined for none. */
  addedAt(id: string): string | undefined { return this.anyRow(id)?.created_at; }

  /** When the row `id` was paired here, undefined for an imported row or one whose time this store does not trust. */
  pairedAt(id: string): string | undefined {
    const row = this.state.devices.find((device) => device.id === id);
    return row === undefined || row.imported || row.untrusted_created_at === row.created_at ? undefined : row.created_at;
  }

  /** Whether the device may answer a pane's prompt: paired to drive, not to watch. */
  canDrive(id: string): boolean {
    if (!this.opensAll()) return this.state.devices.some(row => row.id === id && row.role === "drive" && !Object.hasOwn(row, "held"));
    return this.sessionRow(id)?.role === "drive";
  }

  /** Holding a pairing code requires an ordinary paired member, not just a drive session. */
  canHoldCode(id: string): boolean { return (!this.opensAll() || this.accountError === null) && this.state.devices.some(device => device.id === id) && this.canDrive(id); }


  private save(devices = this.state.devices, gateClosedAt = this.state.gateClosedAt): void {
    const closes = !this.rawGated && (gateClosedAt !== null || devices.length > 0);
    writePrivateState(this.path, { gate_closed_at: gateClosedAt, devices: devices.map(storedDevice) });
    // while the account rows are on disk, every write may change who is listed: its listeners hear it (onListedChange)
    if (this.joinedRows && !this.joinedRows.blocked() && !this.joinedRows.missing()) this.listedChanged();
    // The write that closes the gate: onGateClosed. Told once the caller has set the store's own fields, which each
    // does right after this returns, and before anything else of this process runs (no frame of a connection is
    // read in between). Each on its own: one that throws ends neither the others nor the pairing that closed the gate.
    if (closes) this.listeners.tellGateClosed();
  }

  /** The drive member of `account` whose key is `key`, the only signer whose `add` or `remove` applies. */
  /** The member of `account` holding `key`: a drive one, unless `anyRole` (a device signing its own leave). */
  accountSigner(key: string, account: string, anyRole = false): DeviceMatch | null {
    const device = this.state.devices.find((d) => d.relay_public_key === key && d.account === account && (anyRole || d.role === "drive") && !this.stale(d) && this.canSpeak(d.id, anyRole));
    if (device) return { id: device.id, label: device.label, role: device.role };
    // an account-joined key signs its own leave, held or not (P5, S25); it signs nothing else here
    const joined = anyRole && account === this.account() ? this.joinedRows?.rowsByKey(key)[0] : undefined;
    return joined && this.canSpeak(joined.id, true) && !this.accountGroup.accountRowStale(joined) ? { id: joined.id, label: joined.label, role: "drive" } : null;
  }

  accountRows(): { members: number; unlinked: string[]; own_word: string[] } { return this.accountAdding.accountRows(); }

  /**
   * The rows the owner is shown apart (/api/account/status, the owner's /api/health, `ovis status`): relay rows in no
   * account, and members whose link was on their own word (`joined_by`). A row is in one of them at most.
   */
  accountGroups(): { unlinked: { id: string; label: string }[]; own_word: { id: string; label: string }[] } {
    const shown = (d: StoredDevice) => ({ id: d.id, label: d.label });
    return {
      unlinked: this.state.devices.filter((d) => d.account === undefined && d.relay_public_key !== undefined).map(shown),
      own_word: this.state.devices.filter((d) => d.account !== undefined && d.joined_by !== undefined && !VOUCHED.has(d.joined_by)).map(shown),
    };
  }

  beforeMoveSigner(key: string, account: string): DeviceMatch | null { return this.removing.beforeMoveSigner(key, account); }

  isTombstoned(key: string): boolean { return this.tombstones.some((t) => t.key === key); }

  /** Whether an account's removal keeps `key` out (the tombstone of a `remove`), not only a revoke made on this PC. */
  removedByAccount(key: string): boolean { return this.removing.removedByAccount(key); }

  /** Every key this PC keeps out, signed removal or not (a Revoke here, a record that no longer parses): /api/account/status `blocked`. */
  tombstoneKeys(): string[] { return [...new Set(this.tombstones.map((t) => t.key))]; }

  /** The account adds group's members (device-account-adds.ts). */
  accountAdds(): AddRecord[] { return this.accountAdding.accountAdds(); }
  keepAccountAdd(record: AddRecord, signerId: string): void { this.accountAdding.keepAccountAdd(record, signerId); }
  accountRemovals(): RemoveRecord[] { return this.accountAdding.accountRemovals(); }

  hasKey(key: string): boolean { return this.state.devices.some((d) => d.relay_public_key === key && !this.stale(d)); }

  acceptsRelayKey(key: string): boolean { return isRelayPublicKey(key); }

  wasAddedByMember(key: string): boolean { return this.state.devices.some((d) => d.relay_public_key === key && addedByMember(d) && !this.stale(d)); }

  keyHeldByOther(key: string, id: string): boolean { return this.state.devices.some((d) => d.relay_public_key === key && d.id !== id); }

  relayKeyOf(id: string): string | undefined { return this.state.devices.find((d) => d.id === id)?.relay_public_key; }

  /** Only the list row for this very key may transfer its ID to a member. */
  canAddAt(id: string, key: string): boolean {
    const joined = this.joinedRows?.row(id);
    return !this.state.devices.some((row) => row.id === id) && (!joined || joined.key === key);
  }

  addAccountDevice(entry: { id: string; key: string; label: string; kind?: DeviceKind; role: DeviceRole; account: string; addedBy: string; record?: AddRecord }, now = Date.now()): DeviceMatch {
    return this.enrolling.addAccountDevice(entry, now);
  }

  removeAccountKey(key: string, account: string, record: { id: string; issuedAt: string; by?: { device_id: string; label: string }; signed?: RemoveRecord }, now = Date.now()): boolean {
    return this.removing.removeAccountKey(key, account, record, now);
  }

  linkAccountKey(deviceId: string, oldKey: string, key: string, account: string, sessionId = "", vouched = false, replacement = false): PairedDevice | null {
    return this.linking.linkAccountKey(deviceId, oldKey, key, account, sessionId, vouched, replacement);
  }

  pendingReplacement(id: string, now = Date.now()): ReturnType<DeviceLinking["pendingReplacement"]> { return this.linking.pendingReplacement(id, now); }

  declineReplacement(id: string): void { this.linking.declineReplacement(id); }

  replaceConfirmed(confirm: { row: string; key: string; source: "screen" }, now = Date.now()): DeviceMatch | null { return this.linking.replaceConfirmed(confirm, now); }

  /** A pairing of a key on this PC names the account removals it knew (`paired_over`), and stands over them (P13, T23). */
  private knowingRemovals(device: StoredDevice): StoredDevice {
    if (device.relay_public_key === undefined || !pairedHere(device)) return device;
    const marker = this.joinedRows?.observedRemoval?.(device.relay_public_key);
    return marker && keepsPairingOnUnlist(device) ? { ...device, paired_over: [marker] } : device;
  }

  /** A pairing made on this PC (a code, or a comparison approved here) lets a removed key back in. */
  private clearTombstone(key: string): void {
    if (this.accountError !== null || !this.isTombstoned(key)) return;
    const next = this.tombstones.filter(t => t.key !== key);
    if (this.pc) { saveLocalRevokes(this.stateDirPath, next, key); this.tombstones = next; }
    else this.writeTombstones(next);
  }

  /**
   * Tombstones for the relay keys of rows this PC revokes, written before the revoke itself. The rows that wait to
   * link with one of those keys go next, before the revoke as well (dropWaiting).
   */
  private tombstone(rows: readonly StoredDevice[], now: number): void {
    // a Revoke is stamped after every row this store holds, whatever the wall clock says (P13)
    if (this.pc !== null) now = Date.parse(this.nextStamp(now));
    const keys = [...new Set(rows.flatMap((d) => d.relay_public_key === undefined || this.tombstones.some(t => t.key === d.relay_public_key && t.record_id === "local") ? [] : [d.relay_public_key]))];
    const removedAt = new Date(now).toISOString();
    const next = [...this.tombstones,
      ...keys.map((key) => ({ key, account: rows.find((d) => d.relay_public_key === key)?.account ?? "", record_id: "local", removed_at: removedAt }))];
    if (keys.length) {
      // with the main file unreadable the revoke still wins: its tombstone waits beside it
      if (this.accountProblem !== null) {
        const previous = readTombstones(this.pendingTombstonePath);
        if (previous === null) throw new Error("Cannot append a local Revoke to an unreadable pending file");
        const retained = previous.filter(row => !next.some(other => other.key === row.key && other.record_id === row.record_id));
        writePrivateState(this.pendingTombstonePath, { v: 1, tombstones: [...retained, ...next] });
        this.tombstones = next;
      } else this.writeTombstones(next);
    }
    this.removing.dropWaiting(rows.flatMap((d) => d.relay_public_key ?? []), "revoke");
  }

  private writeTombstones(next: AccountTombstone[]): void {
    if (this.pc) saveLocalRevokes(this.stateDirPath, next);
    else writePrivateState(this.tombstonePath, { v: 1, tombstones: next });
    this.tombstones = next;
  }

  private assertAccountWritable(): void {
    this.assertWritable();
    if (this.accountError !== null) throw new Error(this.accountError);
  }
}
