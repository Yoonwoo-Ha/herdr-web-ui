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
import { existsSync } from "node:fs";
import type { RowOrigin } from "../../account/admission-order.ts";
import type { AccountBinding, AccountClear, PcAccountState } from "../../account/pc-binding.ts";
import { RevokeAllIntent } from "../../account/revoke-all-intent.ts";
import { writeAbsentPrivateState } from "../../platform/private-state.ts";
import type { AccessAnswer, AccountRowSource, ListCommit } from "../../account/account-devices.ts";
import type { AddRecord, RemoveRecord } from "../../../../packages/crypto/account-records.ts";
import type { ClearReason } from "../../platform/connection-diagnostics.ts";
import type { DeviceKind } from "../../../../packages/protocol/access.ts";
import type { AccountPairing, AccountPairingEnd, AccountPairingState, DevicePairedEvent, DeviceRemovedEvent, DeviceRole, PairedDevice } from "../../../../packages/protocol/protocol.ts";
import type { MuxClock } from "../../../../packages/mux/relay-mux-engine.ts";
import type { Access } from "./access.ts";
import type { TailnetNodes } from "./tailnet-nodes.ts";
import type { DeviceAccountAdds } from "./device-account-adds.ts";
import { type DevicePairing, same } from "./device-pairing.ts";
import { type AccountTombstone, accountVouched, isRelayPublicKey, readDeviceRegistry, type StoredDevice } from "./device-registry.ts";
import { describe } from "./device-removals.ts";
import { DeviceStoreCore } from "./device-store-core.ts";
import { type DeviceMatch, type DeviceStoreState, type KeptOut, type KeyRemovedCause, type LinkArrival, MONOTONIC, type PairingCode, type PairingFailurePath, readTombstones } from "./device-store-parts.ts";
import { listIsLost } from "./kept-list.ts";

export { markBeforeMove, OWED_STRIPS_FILE, owesStrip, readOwedStrips, withoutMembership, type OwedStrip } from "./device-account-rows.ts";
export { TOMBSTONE_RECORDS_MAX } from "./device-removals.ts";
export { AdmissionRefusedError, normalizeLabel } from "./device-enrollment.ts";
export { ReplacementNeedsAppError } from "./device-linking.ts";
export { futureLegacyPairing, newStreamKey, sameBrowser, streamCookie, streamKeys, VOUCHED, type DeviceMatch, type DeviceStoreState, type KeptOut, type KeyRemovedCause, type LinkArrival, type PairingCode, type PairingFailurePath, type PairingPath, type PendingCode, type ProvisionalRow, type WaitingRows } from "./device-store-parts.ts";
export { CODE_TTL_MS, DeviceGoneError, DeviceReadOnlyError, PAIRING_LINK_MS, PAIRING_USES, PairingFinishingError, PairingGoneError, PairingRateLimitedError, PcInAccountError } from "./device-pairing.ts";

export class DeviceStore {
  private readonly state: DeviceStoreState = {
    devices: [], gateClosedAt: null, unconfirmedFirstPairs: [], revocations: new Map(), revokeAllListeners: new Set(),
    failedDenies: new Set(), failedRows: new Set(), unsavedRemovals: [], denyProblem: null, waitingForListedRestore: false, revokeAllIntent: null,
    pending: null, pairingEndedListeners: new Set(), endedAccountCodes: [], clock: MONOTONIC, codeIssues: [],
    relayFailures: { code: { at: [], blockedUntil: 0 }, lan: { at: [], blockedUntil: 0 } },
    codeStarts: new Set(),
  };
  /** What the groups share, and the groups (device-store-core.ts); this class is what the rest of the server may ask. */
  private readonly core: DeviceStoreCore;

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
  constructor(stateDir: string, blocked: string | null = null, accountBlocked: string | null = null, account: { pc?: PcAccountState | null; joinedRows?: AccountRowSource | ((devices: DeviceStore) => AccountRowSource | null) | null; foreignSibling?: boolean; siblingLegacyCredential?: ((row: StoredDevice) => boolean) | undefined } = {}) {
    // the groups are there before the store is handed to anything
    this.core = new DeviceStoreCore(this, this.state, {
      stateDir, pc: account.pc ?? null, foreignSibling: account.foreignSibling === true, siblingLegacyCredential: account.siblingLegacyCredential,
    });
    const { core } = this;
    core.joinedRows = typeof account.joinedRows === "function" ? account.joinedRows(this) : account.joinedRows ?? null;
    // a clear from before the add-at-the-PC rule is dated now, before anything this run admits
    core.pc?.addAtPcSince();
    const tombstones = readTombstones(core.tombstonePath);
    const pendingRead = core.readPendingTombstones();
    const pending = pendingRead ?? [];
    if (accountBlocked !== null) core.accountProblem = accountBlocked;
    if (tombstones === null) {
      core.accountProblem = `Cannot read ${core.tombstonePath}: account records are refused until it is restored or fixed.`;
      core.tombstones = pending;
    } else core.tombstones = [...tombstones, ...pending.filter((t) => !tombstones.some((own) => own.key === t.key))];
    const read = readDeviceRegistry(core.registryPath, this.opensAll());
    core.unread = read.kind === "bad";
    // no list on a PC that kept one is no first installation: the gate it had closed stays closed
    const lost = blocked === null && listIsLost(read.kind, core.pc?.registryWritten === true);
    if (read.kind === "ok") {
      this.state.gateClosedAt = read.gateClosedAt;
      this.state.devices = read.devices;
    } else if (read.kind === "bad") {
      // A damaged registry is not a first installation. Keep it intact for recovery and
      // let the existing local/token/Tailscale routes provide access to the owner.
      core.error = `Cannot read ${core.registryPath}. Restore a valid devices.json or fix its permissions, then restart the server. External access without a token or trusted Tailscale login remains blocked.`;
      console.error(core.error);
    } else if (lost) {
      this.state.gateClosedAt = new Date().toISOString();
      core.loseList();
      console.error(core.error);
    }
    if (blocked !== null && core.error === null) {
      core.error = blocked;
      console.error(core.error);
    }
    // a Revoke all that stopped half way is finished before anything is served, whatever else could not be read (P8, T41)
    this.state.revokeAllIntent = core.pc && core.joinedRows ? new RevokeAllIntent(stateDir, core.revocations.revokeAllRows()) : null;
    // an account registry that will not read is not empty: every intent stays and nothing is written until it reads
    if (core.joinedRows?.blocked()) return;
    // a Revoke all covers every row of a list lost under it, and writes an empty one as it is finished
    if (lost && core.revokeAllPending()) core.foundList();
    if (core.error === null) {
      try {
        core.revocations.resumeRevokeAll();
      } catch {
        // what could not be finished on disk is finished in memory, and the PC fails closed until a start finishes it
        this.state.devices = [];
        this.state.gateClosedAt ??= new Date().toISOString();
      }
    } else if (core.revokeAllPending()) {
      // no start can finish it before devices.json reads again: the account rows it covers stand on disk until then
      this.state.denyProblem = "Revoke all could not be finished while devices.json cannot be read: only this PC itself gets in until it is.";
    }
    if (lost && core.error === null && !existsSync(core.registryPath)) core.loseList();
    this.settle(pending);
    // a list from before this was kept is noted at the first start that reads it
    if (core.error === null && read.kind === "ok" && core.rawGated) core.noteRegistry();
  }

  /** What an earlier run left half written, and the one-time passes, over the rows the store holds as it opens. */
  private settle(pending: readonly AccountTombstone[]): void {
    const { core } = this;
    const now = Date.now();
    // A future legacy creation time cannot make an old credential an approver or put its Revoke ahead of another.
    // Mark that credential only: its local sign-in and unrelated snapshot admissions remain available.
    if (core.error === null && core.accountProblem === null && core.pc && core.pc.strict === null) core.loading.quarantineLegacyClock(now);
    if (core.error === null && core.accountProblem === null && core.pc?.strict == null && !this.state.revokeAllIntent?.strict) {
      if (pending.length) {
        core.writeTombstones(core.tombstones);
        core.removePendingTombstones();
      }
      core.loading.finishInterruptedWrites();
    }
    // the one-time legacy pass asks only whether the registry could be read: nothing is admitted before it (T50)
    if (core.error === null) core.loading.migrate();
  }

  /**
   * A person pairs a device at this PC, or adds it to their account, while its list is gone (DeviceStoreCore.lost): the PC
   * keeps a new one from here, empty and behind the closed gate, and tells the devices of the old one that it does not
   * know them. Nothing is written while a devices.json is there: one put back since is read at the next start. A Revoke all
   * that waits for the account's missing list is over then too (DeviceRevocations.endListedWait). Does nothing in any
   * other state. A machine (the machine profile) starts a new one by itself, as its server starts: nobody
   * is there to pair at, and it lets no stranger in, list or not.
   */
  startOver(): void {
    const { core } = this;
    if (core.error === null) core.revocations.endListedWait();
    if (!core.lost) return;
    try { core.save([], this.state.gateClosedAt, writeAbsentPrivateState); }
    catch (error) {
      if (!existsSync(core.registryPath)) throw error;
      core.error = `${core.registryPath} is back. Restart the server to read it.`;
      return;
    }
    core.foundList();
    console.warn(`${core.registryPath} was gone: this PC started a new device list. Devices paired before must be paired again.`);
    this.settle(core.readPendingTombstones() ?? []);
  }

  /** Why the registry could not be read or merged: nothing in it changes until a start reads it. */
  get error(): string | null { return this.core.error; }

  nextStamp(now: number): string { return this.core.loading.nextStamp(now); }

  get accountError(): string | null { return this.core.accountError; }

  /** The sessions of every row of this PC's own devices that holds `key` end, as for a row that changed under them. */
  closeKeySessions(key: string): void {
    for (const row of [...this.state.devices]) if (row.relay_public_key === key) this.closeAccountSessions(row.id);
  }

  /** A local denial does not need the listed registry; it still needs the rest of the PC's safety state. */
  get revokeAllError(): string | null {
    return this.core.revokeIntegrityError ?? this.state.denyProblem;
  }

  /** No device gets in by a row or a code when the PC cannot trust its account state. */
  get failsClosed(): boolean {
    // one rule (S19): with the flag on, anything that makes account records refused makes only this PC get in
    return this.core.pc !== null && this.core.accountError !== null;
  }

  /** The PC cannot tell who its devices are now: a device it does not find may stand all the same, so its refusal is no word against the key. */
  cannotTell(byAccountKey: boolean): boolean {
    // only the other state folder could not be merged: what may be missing is a pairing made there. An account key is
    // answered as ever, as its app then opens by the pairing saved beside it, which still gets in here
    return this.failsClosed || (byAccountKey ? this.core.unread : this.error !== null);
  }

  /** The admission group's members (device-admission.ts). */
  admits(key: string | undefined, options?: { pairingHere?: boolean; retainId?: string }): boolean { return this.core.admission.admits(key, options); }
  keptOut(key: string, options?: { pairingHere?: boolean }): KeptOut | null { return this.core.admission.keptOut(key, options); }

  /** The pairing-code group's members (device-pairing.ts). */
  onPairingEnded(listener: (codeId: string) => void): () => void { return this.core.pairing.onPairingEnded(listener); }

  /** P14: this PC's denial counter, 0 while the release flag is off; the admission guard compares it (records.ts). */
  gen(): number { return this.core.pc?.gen() ?? 0; }

  admitsFromList(key: string): boolean { return this.core.admission.admitsFromList(key); }

  /** Hears every key a deny takes, in the deny turn, rows or not (Revoke, account remove, block, Revoke all). */
  onKeyRemoved(listener: (key: string, cause: KeyRemovedCause) => void): () => void { return this.core.removals.onKeyRemoved(listener); }

  canRevokeAsPc(access: Access): boolean { return this.core.admission.canRevokeAsPc(access); }
  remoteRevoke(callerId: string | null, targetId: string): "allowed" | "older" | "unorderable" { return this.core.admission.remoteRevoke(callerId, targetId); }

  /** The removal group's members (device-removals.ts). */
  removeRefusal(signer: string, key: string, account: string): "record_invalid" | "older_device" | null { return this.core.removals.removeRefusal(signer, key, account); }

  /** The origin of the row `id` in devices.json (P22), or null for a row this PC holds no origin of. */
  originOf(id: string): RowOrigin | null {
    return this.state.devices.find((d) => d.id === id)?.origin ?? null;
  }

  /** Whether the account-opens-all release flag is on for this store. */
  opensAll(): boolean { return this.core.pc !== null; }

  /** The account-row group's members (device-account-rows.ts). */
  accountPolicyActive(): boolean { return this.core.accountRows.accountPolicyActive(); }
  bindByService(account: string, listingId?: string): void { this.core.accountRows.bindByService(account, listingId); }
  standingAccountBinding(): AccountBinding | null { return this.core.accountRows.standingAccountBinding(); }
  accountClears(): readonly AccountClear[] { return this.core.accountRows.accountClears(); }
  accountRowsMoving(): boolean { return this.core.accountRows.accountRowsMoving(); }
  rebindAccount(fromBindId: string, next: Parameters<PcAccountState["rebind"]>[1]): void { this.core.accountRows.rebindAccount(fromBindId, next); }
  serviceBinding(): string | null { return this.core.accountRows.serviceBinding(); }
  serviceListing(): string | undefined { return this.core.accountRows.serviceListing(); }
  pinServiceListing(binding: string, listing: string): void { this.core.accountRows.pinServiceListing(binding, listing); }
  awaitsFirstListing(): boolean { return this.core.accountRows.awaitsFirstListing(); }
  linkBinding(): string | null { return this.core.accountRows.linkBinding(); }

  /**
   * PcAccountState.addAtPcSince: a link joins this PC to an account only under a code it issued itself (issuedAtPc), or
   * from a device whose digits this PC's own screen approved since it left (approvedHereSince).
   */
  addAtPcRequired(): boolean { return this.core.pc?.addAtPcSince() != null; }

  /** Whether the row `id` was let in by digits approved on this PC's own screen, by no member, after its account stopped listing it. */
  approvedAtPcSinceClear(id: string): boolean {
    const since = this.core.pc?.addAtPcSince();
    const row = this.state.devices.find(device => device.id === id);
    const origin = row?.origin;
    // a PC the account vouched for came in on the account's word, never on digits this PC's screen approved
    return since != null && origin !== undefined && !accountVouched(row!) && origin.admit_no >= since && origin.by === null && (origin.from === "pc" || (origin.from === "remote" && origin.how === "digits"));
  }

  /** Whether the code `pinned` (pinnedCode) was started at this PC itself, by its own window or command, and is still the code pending. */
  issuedAtPc(pinned: object): boolean { return this.state.pending === pinned && this.state.pending.atPc === true; }

  /** Whether a device of the account this PC left is told to add it again (relay/session.ts): while the add at the PC is owed. */
  readdRequired(): boolean { return this.addAtPcRequired(); }

  provedFormerAccountKey(deviceId: string, proof: { nonce: Uint8Array; signature: string; serverId: string }): Promise<boolean> { return this.core.accountRows.provedFormerAccountKey(deviceId, proof); }

  holdsLocalKey(key: string): boolean {
    return this.state.devices.some(row => row.relay_public_key === key && !this.core.admission.snapshotOnlyMember(row) && !this.core.stale(row));
  }

  reconcileSnapshotMembers(list: ListCommit): void { this.core.admission.reconcileSnapshotMembers(list); }

  dropListedRemoved(list: ListCommit): void { this.core.removals.dropListedRemoved(list); }

  accountOnly(id: string): boolean { return this.core.accountRows.accountOnly(id); }

  deviceNumber(id: string): number | null {
    return this.core.joinedRows?.row(id)?.no ?? this.originOf(id)?.admit_no ?? null;
  }

  noteRelayRevoked(): void { this.core.accountRows.noteRelayRevoked(); }
  clearAccountBinding(reason: ClearReason, by: string): boolean { return this.core.accountRows.clearAccountBinding(reason, by); }
  settleMovedRows(moved: { readonly from: string; readonly at: string }): void { this.core.accountRows.settleMovedRows(moved); }

  /**
   * Whether the gate is closed to strangers: it is from the first pairing on, and stays so when
   * every device is revoked (revoking must never reopen the LAN); this PC itself always gets in.
   */
  get gated(): boolean { return this.core.gated; }

  /** The listener group's members (device-listeners.ts). */
  onGateClosed(listener: () => void): () => void { return this.core.listeners.onGateClosed(listener); }
  endWithGate(close: () => void): () => void { return this.core.listeners.endWithGate(close); }
  closeGate(): void { this.core.listeners.closeGate(); }

  /** The linking group's members (device-linking.ts). */
  onLinked(id: string, listener: (sessionId: string) => void): () => void { return this.core.linking.onLinked(id, listener); }

  onRevoke(id: string, close: (waiting?: true) => void): () => void { return this.core.listeners.onRevoke(id, close); }
  onPaired(listener: (event: DevicePairedEvent, origin: readonly string[]) => void): () => void { return this.core.listeners.onPaired(listener); }

  /** `withAccounts`: add the account fields of member rows, for a caller that may drive (GET /api/devices). */
  list(currentId: string | null, withAccounts = false): PairedDevice[] { return this.core.list(currentId, withAccounts); }

  listAccountJoined(currentId: string | null, withKeys = false): PairedDevice[] { return this.core.accountRows.listAccountJoined(currentId, withKeys); }
  listsAccountRow(id: string): boolean { return this.core.accountRows.listsAccountRow(id); }

  /**
   * The rows one whole read let in (AccountRowPorts.admitted). Not announced as a pairing is (onPaired): only this PC's
   * own window is told (server/join-notices.ts).
   */

  /** Hears that an account row may have stopped being listed: after a write of either file, a refusal, a safety change. */
  onListedChange(listener: () => void): () => void { return this.core.listeners.onListedChange(listener); }

  onPairingStarted(listener: () => void): () => void { return this.core.pairing.onPairingStarted(listener); }

  activePairing(now = Date.now()): PairingCode | null { return this.core.pairing.activePairing(now); }

  startPairing(now = Date.now(), from?: Parameters<DevicePairing["startPairing"]>[1]): PairingCode { return this.core.pairing.startPairing(now, from); }

  pairingForNoAccount(by: string | null = null, now = Date.now(), issuedUnder?: string): PairingCode { return this.core.pairing.pairingForNoAccount(by, now, issuedUnder); }

  /**
   * The account named for this PC when the relay tab's code that the row `id` waits under was made (pairingForNoAccount),
   * whatever is named now: its link is taken into that account only. Null for a row that does not wait under such a code.
   */
  issuedUnder(id: string): string | null {
    return this.state.pending?.waiting?.rows.has(id) === true && this.state.pending.named === undefined ? this.state.pending.issuedUnder ?? null : null;
  }

  pairingForAccount(account: string, by: string | null = null, now = Date.now(), want?: string): PairingCode & AccountPairing { return this.core.pairing.pairingForAccount(account, by, now, want); }

  startAccountPairing(account: string, by: string | null = null, now = Date.now()): PairingCode & AccountPairing { return this.core.pairing.startAccountPairing(account, by, now); }

  endNoAccountPairing(): boolean { return this.core.pairing.endNoAccountPairing(); }

  waitingFor(id: string): string | null { return this.core.linking.waitingFor(id); }

  pinnedCode(now = Date.now()): object | null { return this.core.pairing.pinnedCode(now); }

  /** The account a code from pinnedCode was made for (startAccountPairing); null for the relay tab's code, or a code no longer pending. */
  pinnedFor(pinned: object): string | null {
    return this.state.pending === pinned ? this.state.pending.named?.account ?? null : null;
  }

  /** Whether `code` is the six digits of a code that pinnedCode names now: its offer carries the mark (packages/mux/relay-offer.ts `admission`). */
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

  accountPairingState(id: string, now = Date.now()): AccountPairingState { return this.core.pairing.accountPairingState(id, now); }

  pairingForOffer(by: string | null = null, now = Date.now(), want?: string): PairingCode { return this.core.pairing.pairingForOffer(by, now, want); }


  holdPairing(id: string): void { this.core.pairing.holdPairing(id); }



  pairingId(): string | null { return this.core.pairing.pairingId(); }

  endPairing(match?: { readonly code?: string; readonly id?: string }, why: AccountPairingEnd = "cancelled"): boolean { return this.core.pairing.endPairing(match, why); }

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

  /** The matching group's members (device-matching.ts). */
  sessionRow(id: string): { role: DeviceRole; key: string | undefined; provisional: boolean } | null { return this.core.matching.sessionRow(id); }

  /**
   * Step 2 (S2-25): the account-joined rows (server/account/account-devices.ts), set only while Step 2 is on.
   * They never enter devices.json (P1); they sign in by relay AUTH with their registered key and are drive principals
   * once usable, judged by the same Revokes as a devices.json row.
   */
  attachAccountRows(source: AccountRowSource | null): void { this.core.joinedRows = source; }

  /** A durable safety change can end a stream without a new request from its owner. */
  recheckListedSessions(): void { this.core.accountRows.recheckListedSessions(); }

  matchAccountRelay(deviceId: string, nonce: Uint8Array, signature: string, serverId: string): Promise<{ match: DeviceMatch } | { refused: Exclude<AccessAnswer, { ok: true }>; holdUntil: string | null } | null> {
    return this.core.matching.matchAccountRelay(deviceId, nonce, signature, serverId);
  }

  isAccountRow(id: string): boolean { return this.core.accountRows.isAccountRow(id); }

  closeAccountSessions(id: string): void { this.core.accountRows.closeAccountSessions(id); }

  provisionalStands(id: string): boolean { return this.core.linking.provisionalStands(id); }

  turnAway(id: string, why: "account_mismatch" | "unverified", account?: string): void { this.core.linking.turnAway(id, why, account); }

  linkArrived(id: string, wasProvisional = false, counted = true): LinkArrival | null { return this.core.linking.linkArrived(id, wasProvisional, counted); }

  pairingsRenewedBy(key: string): readonly StoredDevice[] | null { return this.core.linking.pairingsRenewedBy(key); }

  pair(code: string, label: string, role: DeviceRole, now = Date.now(), origin: readonly string[] = [], localCodeOnly = false, kind?: DeviceKind): { token: string; device: DeviceMatch } | null {
    return this.core.enrollment.pair(code, label, role, now, origin, localCodeOnly, kind);
  }

  pairByLogin(label: string, now = Date.now(), origin: readonly string[] = [], kind?: DeviceKind): { token: string; device: DeviceMatch } | null {
    return this.core.enrollment.pairByLogin(label, now, origin, kind);
  }


  pairRelay(code: string, label: string, publicKey: string, now = Date.now(), admit?: () => boolean, kind?: DeviceKind): { device: DeviceMatch } | null {
    return this.core.enrollment.pairRelay(code, label, publicKey, now, admit, kind);
  }

  assertRelayPairing(path: PairingFailurePath = "code", now = Date.now()): void { this.core.pairing.assertRelayPairing(path, now); }

  noteRelayFailure(path: PairingFailurePath = "code", now = Date.now()): void { this.core.pairing.noteRelayFailure(path, now); }

  account(): string | null {
    if (this.core.pc !== null) return this.core.pc.account();
    return this.state.devices.find((d) => d.account !== undefined)?.account ?? null;
  }

  /** Whether the row `id`, or another row of its key that a revoke of it would take too (revoke), is a member of `account`. */
  isMemberOf(id: string, account: string): boolean {
    const key = this.relayKeyOf(id);
    return this.state.devices.some((d) => (d.id === id || (key !== undefined && d.relay_public_key === key)) && d.account === account && d.relay_public_key !== undefined);
  }

  isAccountApproverSession(id: string, sessionKey: string): boolean { return this.core.admission.isAccountApproverSession(id, sessionKey); }

  hasAccountApprover(): boolean { return this.core.admission.hasAccountApprover(); }
  isAccountApprover(id: string): boolean { return this.core.admission.isAccountApprover(id); }

  matchRelay(deviceId: string, nonce: Uint8Array, signature: string, serverId: string, now = Date.now()): Promise<DeviceMatch | null> {
    return this.core.matching.matchRelay(deviceId, nonce, signature, serverId, now);
  }

  match(token: string | undefined, now = Date.now()): DeviceMatch | null { return this.core.matching.match(token, now); }

  update(id: string, patch: { label?: string; role?: DeviceRole }): PairedDevice | null {
    this.core.assertWritable();
    const device = this.state.devices.find((d) => d.id === id);
    if (!device) {
      if (patch.label === undefined || patch.role !== undefined) return null;
      const row = this.core.joinedRows?.rename(id, patch.label);
      return row ? this.core.accountRows.joinedAsPaired(row, null) : null;
    }
    const updated = { ...device, ...(patch.label === undefined ? {} : { label: patch.label }), ...(patch.role === undefined ? {} : { role: patch.role }) };
    const next = this.state.devices.map((d) => d === device ? updated : d);
    this.core.save(next);
    this.state.devices = next;
    if (updated.role !== device.role) {
      const listeners = this.state.revocations.get(id);
      this.state.revocations.delete(id);
      for (const close of listeners ?? []) close();
    }
    return { id: updated.id, label: updated.label, role: updated.role, ...(updated.kind === undefined ? {} : { kind: updated.kind }), created_at: updated.created_at, last_seen_at: updated.last_seen_at, current: false, ...(updated.relay_public_key === undefined ? {} : { via_relay: true as const }) };
  }

  onRemoved(listener: (event: DeviceRemovedEvent, key: string | undefined) => void): () => void { return this.core.removals.onRemoved(listener); }

  /** The nodes the owner's tailnet requests are checked against (tailnet-nodes.ts); none on a store that has none. */
  attachTailnetNodes(nodes: TailnetNodes): void { this.core.tailnet = nodes; }

  /** A row's credential arrived from the tailnet node `nodeId`: kept on the row, at its first use and each change. */
  noteTailnetNode(rowId: string, nodeId: string): void {
    const device = this.state.devices.find((d) => d.id === rowId);
    if (this.error !== null || device === undefined || device.tailnet_nodes?.includes(nodeId)) return;
    // every node is kept, none trimmed: each is one its removal must keep out (a phone's node changes only when set up again)
    const updated = { ...device, tailnet_nodes: [...device.tailnet_nodes ?? [], nodeId] };
    const next = this.state.devices.map((d) => d === device ? updated : d);
    try {
      this.core.save(next);
      this.state.devices = next;
    } catch (error) { console.warn(`[devices] the tailnet node of ${rowId} was not saved: ${describe(error)}`); }
  }

  tailnetRowsOf(nodeId: string): string[] {
    return this.state.devices.filter((d) => d.tailnet_nodes?.includes(nodeId)).map((d) => d.id);
  }

  /**
   * Blocks tailnet nodes: a block that cannot be written throws, and the removal it belongs to does not happen.
   */
  keepOutTailnetNodes(nodes: readonly { readonly id: string; readonly hostname?: string }[]): string[] { return this.core.keepOutTailnetNodes(nodes); }

  /** Allow on this PC's own window: the node is let in by its login again. */
  allowTailnetNode(id: string): void {
    const { tailnet } = this.core;
    if (tailnet === null) throw new Error("This PC keeps no Tailscale devices out.");
    tailnet.allow(id);
  }

  revoke(id: string, by?: DeviceRemovedEvent["by"]): boolean { return this.core.revocations.revoke(id, by); }

  /**
   * Called after revokeAll saves the empty registry, so a listener sees the committed removal.
   */
  onRevokeAll(listener: () => void): () => void { return this.core.revocations.onRevokeAll(listener); }

  /**
   * Every paired device loses its access in one durable write, the caller's own included; the
   * ids it returns are for the cleanup that follows (push subscriptions, page media). The write
   * comes first and alone: until it succeeds nothing changes, and if it throws, the registry,
   * every credential and every listener stay as they were. After it, the pending code and every
   * unconfirmed first-pair credential are void as well, and every revoked device's streams close.
   * The gate stays closed, with a timestamp even when nothing was ever confirmed (only first-pair
   * candidates existed): revoking must never reopen the LAN, not even after a restart.
   */
  revokeAll(): string[] { return this.core.revocations.revokeAll().removed; }

  revokeAllForLogout(bindingId: string | null) { return this.core.revocations.revokeAll(bindingId ?? undefined); }

  has(id: string): boolean { return this.core.has(id); }
  removalUnsaved(id: string): boolean { return this.core.revocations.removalUnsaved(id); }

  /** When the row `id` was added here (an account row: when it was confirmed), or undefined for none. */
  addedAt(id: string): string | undefined { return this.core.anyRow(id)?.created_at; }

  /** When the row `id` was paired here, undefined for an imported row or one whose time this store does not trust. */
  pairedAt(id: string): string | undefined {
    const row = this.state.devices.find((device) => device.id === id);
    return row === undefined || row.imported || row.untrusted_created_at === row.created_at ? undefined : row.created_at;
  }

  canDrive(id: string): boolean { return this.core.admission.canDrive(id); }
  canHoldCode(id: string): boolean { return this.core.admission.canHoldCode(id); }

  /** The drive member of `account` whose key is `key`, the only signer whose `add` or `remove` applies. */
  /** The member of `account` holding `key`: a drive one, unless `anyRole` (a device signing its own leave). */
  accountSigner(key: string, account: string, anyRole = false): DeviceMatch | null {
    const device = this.state.devices.find((d) => d.relay_public_key === key && d.account === account && (anyRole || d.role === "drive") && !this.core.stale(d) && this.core.admission.canSpeak(d.id, anyRole));
    if (device) return { id: device.id, label: device.label, role: device.role };
    // an account-joined key signs its own leave, held or not (P5, S25); it signs nothing else here
    const joined = anyRole && account === this.account() ? this.core.joinedRows?.rowsByKey(key)[0] : undefined;
    return joined && this.core.admission.canSpeak(joined.id, true) && !this.core.accountRows.accountRowStale(joined) ? { id: joined.id, label: joined.label, role: "drive" } : null;
  }

  accountRows(): { members: number; unlinked: string[]; own_word: string[] } { return this.core.accountAdds.accountRows(); }

  accountGroups(): ReturnType<DeviceAccountAdds["accountGroups"]> { return this.core.accountAdds.accountGroups(); }

  beforeMoveSigner(key: string, account: string): DeviceMatch | null { return this.core.removals.beforeMoveSigner(key, account); }

  isTombstoned(key: string): boolean { return this.core.isTombstoned(key); }

  /** Whether an account's removal keeps `key` out (the tombstone of a `remove`), not only a revoke made on this PC. */
  removedByAccount(key: string): boolean { return this.core.removals.removedByAccount(key); }

  /** Every key this PC keeps out, signed removal or not (a Revoke here, a record that no longer parses): /api/account/status `blocked`. */
  tombstoneKeys(): string[] { return [...new Set(this.core.tombstones.map((t) => t.key))]; }

  /** The account adds group's members (device-account-adds.ts). */
  accountAdds(): AddRecord[] { return this.core.accountAdds.accountAdds(); }
  accountRemovals(): RemoveRecord[] { return this.core.accountAdds.accountRemovals(); }

  hasKey(key: string): boolean { return this.core.hasKey(key); }

  acceptsRelayKey(key: string): boolean { return isRelayPublicKey(key); }

  keyHeldByOther(key: string, id: string): boolean { return this.state.devices.some((d) => d.relay_public_key === key && d.id !== id); }

  relayKeyOf(id: string): string | undefined { return this.core.relayKeyOf(id); }

  removeAccountKey(key: string, account: string, record: { id: string; issuedAt: string; by?: { device_id: string; label: string }; signed?: RemoveRecord }, now = Date.now()): boolean {
    return this.core.removals.removeAccountKey(key, account, record, now);
  }

  linkAccountKey(deviceId: string, oldKey: string, key: string, account: string, sessionId = "", vouched = false): PairedDevice | null {
    return this.core.linking.linkAccountKey(deviceId, oldKey, key, account, sessionId, vouched);
  }
}
