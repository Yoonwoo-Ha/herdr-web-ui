import { compareAdmission } from "../../account/admission-order.ts";
import type { AccessAnswer, AccountRow, AccountRowSource, ListCommit } from "../../account/account-devices.ts";
import type { PcAccountState } from "../../account/pc-binding.ts";
import type { DeviceRemovedEvent } from "../../../../packages/protocol/protocol.ts";
import { ownerAccess, type Access } from "./access.ts";
import { keepsPairingOnUnlist, type StoredDevice } from "./device-registry.ts";
import type { DeviceStoreState, KeptOut } from "./devices.ts";

/** What the admission group asks of the DeviceStore it belongs to: read at each call, so a spy on the store still binds. */
export interface AdmissionPorts {
  /** this PC's account state (DeviceStore.pc), a field the store sets once as it is made */
  pc(): Pick<PcAccountState, "admit" | "first"> | null;
  joinedRows(): Pick<AccountRowSource, "account" | "row" | "rowsByKey"> | null;
  accountError(): string | null;
  failsClosed(): boolean;
  opensAll(): boolean;
  account(): string | null;
  serviceBinding(): string | null;
  serviceListing(): string | undefined;
  listedAccess(row: AccountRow): AccessAnswer | null;
  isTombstoned(key: string): boolean;
  /** whether a sibling merge verified this copied row as a credential of this PC's own (DeviceStore.siblingLegacyCredential) */
  siblingLegacyCredential(row: StoredDevice): boolean;
  stale(device: StoredDevice): boolean;
  relayKeyOf(id: string): string | undefined;
  /** a row of either store by id, an account row as the order checks see it */
  anyRow(id: string): StoredDevice | undefined;
  rowsOfKey(key: string): StoredDevice[];
  dropListedRemoved(list: ListCommit): void;
  dropBeforeWrite(gone: readonly StoredDevice[], by: DeviceRemovedEvent["by"], joined: { ids: string[]; reason: "list" }): void;
}

/**
 * The admission and sign-in checks of DeviceStore (G3, P22, S19, T67): the admission guard, who may speak for a row
 * and which members still get in, vouched peer PC sessions, who may revoke whom, a list read's members, the number a
 * row admitted now carries, and the account approvers; a first link's binding is the linking group's (device-linking.ts).
 * It reads and writes the store's own state object, through the one field it names; the store's members delegate here.
 */
export class DeviceAdmission {
  constructor(private readonly state: Pick<DeviceStoreState, "devices">, private readonly ports: AdmissionPorts) {}

  /**
   * Recheck the PC's current state in the admission turn. A local Revoke ends only when the
   * key is paired again on this PC, never because the service lists that key.
   */
  admits(key: string | undefined, options?: { pairingHere?: boolean; retainId?: string }): boolean {
    if (options?.retainId !== undefined) {
      const row = this.state.devices.find(device => device.id === options.retainId);
      return row !== undefined && row.relay_public_key === key && this.admissionVerdict(key, undefined) === null;
    }
    return this.admissionVerdict(key, undefined, options) === null;
  }

  /**
   * Why admits() would refuse a pairing of `key`, read and nothing written; null when it would let it
   * in. `pairingHere`: approved on this PC itself, which a Revoke here does not keep out.
   */
  keptOut(key: string, options?: { pairingHere?: boolean }): KeptOut | null {
    return this.admissionVerdict(key, undefined, options);
  }

  /** The admission guard itself: what keeps `key` out, in the order it is asked, or null when nothing does. */
  private admissionVerdict(key: string | undefined, proof: "list" | "legacy_credential" | undefined, options?: { pairingHere?: boolean }): KeptOut | null {
    if (this.ports.failsClosed() || (this.ports.opensAll() && proof !== "legacy_credential" && this.ports.accountError() !== null)) return "closed";
    if (!this.ports.pc() || key === undefined || options?.pairingHere) return null;
    if (this.ports.isTombstoned(key)) return "revoked";
    return proof === undefined && this.state.devices.some(row => row.relay_public_key === key && row.untrusted_created_at === row.created_at)
      ? "untrusted" : null;
  }

  /** A list read is not local pairing: it cannot supersede any standing removal. */
  admitsFromList(key: string): boolean {
    return this.admissionVerdict(key, "list") === null && !this.ports.isTombstoned(key);
  }

  /** A join hold permits only the row's own leave; a catch-up wait permits no signature. */
  canSpeak(id: string, ownLeave = false): boolean {
    if (this.ports.accountError() !== null) return false;
    const member = this.state.devices.find(row => row.id === id);
    if (member?.account && !ownLeave && this.ports.joinedRows() && this.ports.pc()) {
      if (this.ports.joinedRows()!.account?.() !== member.account) return false;
      if (this.ports.serviceBinding() !== null && this.ports.serviceListing() === undefined) return false;
    }
    if (member) return (this.ports.pc() === null || member.untrusted_created_at !== member.created_at)
      && this.memberAdmitted(member, Date.now(), ownLeave);
    const row = this.ports.joinedRows()?.row(id);
    const access = row ? this.ports.listedAccess(row) : null;
    return access !== null && ("ok" in access || (ownLeave && access.refused === "join_hold"));
  }

  memberAdmitted(row: StoredDevice, _now: number, ownLeave = false): boolean {
    if (ownLeave) return true;
    if (row.held !== undefined && !this.listedKey(row.relay_public_key)) return false;
    if (!this.snapshotOnlyMember(row)) return true;
    // Old Ovis releases cached admitted members in devices.json. A complete read supersedes that cache.
    if (!this.ports.joinedRows()?.account?.()) return row.held === undefined && row.carried_notice === undefined && !row.invalid_origin
      && (!row.imported || this.ports.siblingLegacyCredential(row));
    return this.listedKey(row.relay_public_key);
  }

  canRevokeAsPc(access: Access): boolean {
    if (access.level !== "full" || !ownerAccess(access)) return false;
    return access.via === "local" ||
      ((access.via === "tailscale" || access.via === "token") && this.ports.accountError() === null);
  }

  /** Revoke is key-wide. Rows marked with this PC's account use membership, irrespective of how they were linked. */
  remoteRevoke(callerId: string | null, targetId: string): "allowed" | "older" | "unorderable" {
    if (this.ports.accountError() !== null) return "unorderable";
    const caller = callerId === null ? undefined : this.ports.anyRow(callerId);
    const target = this.ports.anyRow(targetId);
    if (caller === undefined || target === undefined || caller.untrusted_created_at === caller.created_at) return "unorderable";
    const rows = target.relay_public_key === undefined ? [target] : this.ports.rowsOfKey(target.relay_public_key);
    if (rows.some((row) => row.id === caller.id)) return rows.length === 1 ? "allowed" : "unorderable";
    const account = this.ports.account();
    if (account !== null && caller.account === account && rows.every(row => row.account === account)) return "allowed";
    // Ordinary pairings still have the older app's Revoke rules, not account authority.
    const callers = caller.relay_public_key === undefined ? [caller] : this.ports.rowsOfKey(caller.relay_public_key);
    const verdicts = rows.flatMap((row) => callers.map((from) => compareAdmission(from, row)));
    if (verdicts.every((verdict) => verdict === "older")) return "allowed";
    return verdicts.includes("newer") ? "older" : "unorderable";
  }

  /** Legacy member-approved rows have no independent local pairing. A cached snapshot must still name their key. */
  snapshotOnlyMember(row: StoredDevice): boolean {
    // A vouched PC is a proved server identity, not a device credential in the snapshot.
    const peerPc = row.role === "watch" && row.member_approved_in !== undefined && row.origin?.how === "digits" && row.account_add === undefined;
    // The local pairing that first linked this PC can use a legacy account key distinct from the service's
    // registered sign-in key. Its AUTH still checks the PC listing; explicit removal still revokes it.
    const firstLink = !row.imported && row.linked_at !== undefined && row.account === this.ports.account()
      && row.relay_public_key !== undefined && this.ports.pc()?.first()?.key === row.relay_public_key;
    return this.ports.pc() !== null && !peerPc && !firstLink && (row.account !== undefined || row.member_approved_in !== undefined) && !keepsPairingOnUnlist(row);
  }

  listedKey(key: string | undefined): boolean {
    return key !== undefined && this.ports.joinedRows()?.account?.() === this.ports.account()
      && this.ports.joinedRows()?.rowsByKey(key).some(row => row.state === "live") === true && !this.ports.isTombstoned(key);
  }

  reconcileSnapshotMembers(list: ListCommit): void {
    if (list.account !== this.ports.account()) return;
    this.ports.dropListedRemoved(list);
    const eligible = new Set(list.devices.filter(row => row.eligible).map(row => row.key));
    const gone = this.state.devices.filter(row => row.relay_public_key !== undefined && this.snapshotOnlyMember(row)
      && (row.account === list.account || row.member_approved_in === list.account) && !eligible.has(row.relay_public_key));
    if (!gone.length) return;
    const joined = gone.flatMap(row => row.relay_public_key ? this.ports.joinedRows()?.rowsByKey(row.relay_public_key).map(item => item.id) ?? [] : []);
    this.ports.dropBeforeWrite(gone, "pc", { ids: joined, reason: "list" });
  }

  /** The origin a row admitted now carries; none while the release flag is off. Every path is `remote` until a key confirm on this PC's screen exists (P22). */
  admitted(device: StoredDevice, now: number, path: { startedBy?: string | null; digits?: boolean } = {}): StoredDevice {
    if (this.ports.pc() === null || device.origin !== undefined) return device;
    // `by` is the account member who approved it, by its account key, and only a member (P22): the member named on the
    // row, or the one that started the code this pairing redeemed; a link approves nothing
    // a link that moves the key admits a key nobody approved (P22)
    const approverId = device.linked_at !== undefined ? undefined : device.added_by ?? path.startedBy ?? undefined;
    const approver = approverId !== undefined && this.isAccountApprover(approverId) ? this.state.devices.find((d) => d.id === approverId) : undefined;
    const how = device.linked_at !== undefined ? "link" : device.account_add !== undefined ? "add" : approver !== undefined ? "member" : path.digits === true ? "digits" : "code";
    const by = approver?.relay_public_key ?? null;
    // a key this folder numbers is its own here, whatever copy the row came in as (P21)
    const { imported: _copied, ...own } = device;
    return { ...own, origin: this.ports.pc()!.admit("remote", how, by, now) };
  }

  /** A drive account member whose session signed in with the row's current key: a session left from an older key acts as no member. */
  isAccountApproverSession(id: string, sessionKey: string): boolean {
    return sessionKey !== "" && this.ports.relayKeyOf(id) === sessionKey && this.isAccountApprover(id);
  }

  hasAccountApprover(): boolean { return this.state.devices.some((d) => this.isAccountApprover(d.id)); }

  /** A drive account member: the only device that may approve a pairing or start a code through the relay on an account PC. */
  isAccountApprover(id: string): boolean {
    const device = this.state.devices.find((d) => d.id === id);
    return device !== undefined && device.role === "drive" && device.account !== undefined && device.account === this.ports.account() && device.relay_public_key !== undefined && !this.ports.stale(device) && this.canSpeak(id);
  }

  /** The account `id` may approve a pairing for (isAccountApprover), or null. */
  approverAccount(id: string): string | null {
    return this.isAccountApprover(id) ? this.state.devices.find((d) => d.id === id)?.account ?? null : null;
  }
}
