import { compareAdmission } from "../../account/admission-order.ts";
import type { ListCommit } from "../../account/account-devices.ts";
import { ownerAccess, type Access } from "./access.ts";
import { keepsPairingOnUnlist, type StoredDevice } from "./device-registry.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import type { DeviceStoreState, KeptOut } from "./devices.ts";

/**
 * The admission and sign-in checks of DeviceStore (G3, P22, S19, T67): the admission guard, who may speak for a row
 * and which members still get in, vouched peer PC sessions, who may drive or hold a code, who may revoke whom, a list
 * read's members, the number a row admitted now carries, and the account approvers; a first link's binding is the linking
 * group's (device-linking.ts). It reads and writes the store's own state object, through the one field it names.
 */
export class DeviceAdmission {
  constructor(private readonly state: Pick<DeviceStoreState, "devices">, private readonly core: DeviceStoreCore) {}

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
    if (this.core.failsClosed || (this.core.opensAll() && proof !== "legacy_credential" && this.core.accountError !== null)) return "closed";
    if (!this.core.pc || key === undefined || options?.pairingHere) return null;
    if (this.core.isTombstoned(key)) return "revoked";
    return proof === undefined && this.state.devices.some(row => row.relay_public_key === key && row.untrusted_created_at === row.created_at)
      ? "untrusted" : null;
  }

  /** A list read is not local pairing: it cannot supersede any standing removal. */
  admitsFromList(key: string): boolean {
    return this.admissionVerdict(key, "list") === null && !this.core.isTombstoned(key);
  }

  /** A join hold permits only the row's own leave; a catch-up wait permits no signature. */
  canSpeak(id: string, ownLeave = false): boolean {
    if (this.core.accountError !== null) return false;
    const member = this.state.devices.find(row => row.id === id);
    if (member?.account && !ownLeave && this.core.joinedRows && this.core.pc) {
      if (this.core.joinedRows.account?.() !== member.account) return false;
      if (this.core.accountRows.serviceBinding() !== null && this.core.accountRows.serviceListing() === undefined) return false;
    }
    if (member) return (this.core.pc === null || member.untrusted_created_at !== member.created_at)
      && this.memberAdmitted(member, Date.now(), ownLeave);
    const row = this.core.joinedRows?.row(id);
    const access = row ? this.core.accountRows.listedAccess(row) : null;
    return access !== null && ("ok" in access || (ownLeave && access.refused === "join_hold"));
  }

  memberAdmitted(row: StoredDevice, _now: number, ownLeave = false): boolean {
    if (ownLeave) return true;
    if (row.held !== undefined && !this.listedKey(row.relay_public_key)) return false;
    if (!this.snapshotOnlyMember(row)) return true;
    // Old Ovis releases cached admitted members in devices.json. A complete read supersedes that cache.
    if (!this.core.joinedRows?.account?.()) return row.held === undefined && row.carried_notice === undefined && !row.invalid_origin
      && (!row.imported || this.core.siblingLegacyCredential(row));
    return this.listedKey(row.relay_public_key);
  }

  /** Whether the device may answer a pane's prompt: paired to drive, not to watch. */
  canDrive(id: string): boolean {
    if (!this.core.opensAll()) return this.state.devices.some(row => row.id === id && row.role === "drive" && !Object.hasOwn(row, "held"));
    return this.core.sessionRow(id)?.role === "drive";
  }

  /** Holding a pairing code requires an ordinary paired member, not just a drive session. */
  canHoldCode(id: string): boolean { return (!this.core.opensAll() || this.core.accountError === null) && this.state.devices.some(device => device.id === id) && this.canDrive(id); }

  canRevokeAsPc(access: Access): boolean {
    if (access.level !== "full" || !ownerAccess(access)) return false;
    return access.via === "local" ||
      ((access.via === "tailscale" || access.via === "token") && this.core.accountError === null);
  }

  /** Revoke is key-wide. Rows marked with this PC's account use membership, irrespective of how they were linked. */
  remoteRevoke(callerId: string | null, targetId: string): "allowed" | "older" | "unorderable" {
    if (this.core.accountError !== null) return "unorderable";
    const caller = callerId === null ? undefined : this.core.anyRow(callerId);
    const target = this.core.anyRow(targetId);
    if (caller === undefined || target === undefined || caller.untrusted_created_at === caller.created_at) return "unorderable";
    const rows = target.relay_public_key === undefined ? [target] : this.core.rowsOfKey(target.relay_public_key);
    if (rows.some((row) => row.id === caller.id)) return rows.length === 1 ? "allowed" : "unorderable";
    const account = this.core.account();
    if (account !== null && caller.account === account && rows.every(row => row.account === account)) return "allowed";
    // Ordinary pairings still have the older app's Revoke rules, not account authority.
    const callers = caller.relay_public_key === undefined ? [caller] : this.core.rowsOfKey(caller.relay_public_key);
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
    const firstLink = !row.imported && row.linked_at !== undefined && row.account === this.core.account()
      && row.relay_public_key !== undefined && this.core.pc?.first()?.key === row.relay_public_key;
    return this.core.pc !== null && !peerPc && !firstLink && (row.account !== undefined || row.member_approved_in !== undefined) && !keepsPairingOnUnlist(row);
  }

  listedKey(key: string | undefined): boolean {
    return key !== undefined && this.core.joinedRows?.account?.() === this.core.account()
      && this.core.joinedRows?.rowsByKey(key).some(row => row.state === "live") === true && !this.core.isTombstoned(key);
  }

  reconcileSnapshotMembers(list: ListCommit): void {
    if (list.account !== this.core.account()) return;
    this.core.removals.dropListedRemoved(list);
    const eligible = new Set(list.devices.filter(row => row.eligible).map(row => row.key));
    const gone = this.state.devices.filter(row => row.relay_public_key !== undefined && this.snapshotOnlyMember(row)
      && (row.account === list.account || row.member_approved_in === list.account) && !eligible.has(row.relay_public_key));
    if (!gone.length) return;
    const joined = gone.flatMap(row => row.relay_public_key ? this.core.joinedRows?.rowsByKey(row.relay_public_key).map(item => item.id) ?? [] : []);
    this.core.revocations.dropBeforeWrite(gone, "pc", { ids: joined, reason: "list" });
  }

  /** The origin a row admitted now carries; none while the release flag is off. Every path is `remote` until a key confirm on this PC's screen exists (P22). */
  admitted(device: StoredDevice, now: number, path: { startedBy?: string | null; digits?: boolean } = {}): StoredDevice {
    if (this.core.pc === null || device.origin !== undefined) return device;
    // `by` is the account member who approved it, by its account key, and only a member (P22): the member named on the
    // row, or the one that started the code this pairing redeemed; a link approves nothing
    // a link that moves the key admits a key nobody approved (P22)
    const approverId = device.linked_at !== undefined ? undefined : device.added_by ?? path.startedBy ?? undefined;
    const approver = approverId !== undefined && this.isAccountApprover(approverId) ? this.state.devices.find((d) => d.id === approverId) : undefined;
    const how = device.linked_at !== undefined ? "link" : device.account_add !== undefined ? "add" : approver !== undefined ? "member" : path.digits === true ? "digits" : "code";
    const by = approver?.relay_public_key ?? null;
    // a key this folder numbers is its own here, whatever copy the row came in as (P21)
    const { imported: _copied, ...own } = device;
    return { ...own, origin: this.core.pc.admit("remote", how, by, now) };
  }

  /** A drive account member whose session signed in with the row's current key: a session left from an older key acts as no member. */
  isAccountApproverSession(id: string, sessionKey: string): boolean {
    return sessionKey !== "" && this.core.relayKeyOf(id) === sessionKey && this.isAccountApprover(id);
  }

  hasAccountApprover(): boolean { return this.state.devices.some((d) => this.isAccountApprover(d.id)); }

  /** A drive account member: the only device that may approve a pairing or start a code through the relay on an account PC. */
  isAccountApprover(id: string): boolean {
    const device = this.state.devices.find((d) => d.id === id);
    return device !== undefined && device.role === "drive" && device.account !== undefined && device.account === this.core.account() && device.relay_public_key !== undefined && !this.core.stale(device) && this.canSpeak(id);
  }

  /** The account `id` may approve a pairing for (isAccountApprover), or null. */
  approverAccount(id: string): string | null {
    return this.isAccountApprover(id) ? this.state.devices.find((d) => d.id === id)?.account ?? null : null;
  }
}
