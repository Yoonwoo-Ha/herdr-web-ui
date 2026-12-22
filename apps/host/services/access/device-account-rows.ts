import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type AccountBinding, type AccountClear, PcAccountState } from "../../account/pc-binding.ts";
import type { AccessAnswer, AccountRow } from "../../account/account-devices.ts";
import { accountDeviceId } from "../../../../packages/crypto/account-records.ts";
import { verifyRelayProof } from "../../relay/auth-proof.ts";
import { logAccess, type ClearReason } from "../../platform/connection-diagnostics.ts";
import { inferDeviceKind } from "../../../../packages/protocol/access.ts";
import type { PairedDevice } from "../../../../packages/protocol/protocol.ts";
import { writePrivateState } from "../../platform/private-state.ts";
import { keepsPairingOnUnlist, type BeforeMove, type StoredDevice } from "./device-registry.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import type { DeviceStoreState } from "./devices.ts";

/** The row as a plain pairing of this PC: every field that made it a member of an account goes. */
export function withoutMembership(row: StoredDevice): StoredDevice {
  const { account: _account, linked_at: _linked, member_approved_in: _approval, account_add: _add, joined_by: _joined, ...paired } = row;
  return paired;
}

/**
 * The membership strips a state folder owes its sibling's copies (#4418): written beside the rows a PC that leaves its
 * account keeps, before that leave commits, and carried out by the next start's merge (state-merge.ts), which then
 * removes the file. A copy owes one while it holds the same id, key and credential and is still in that account.
 */
export const OWED_STRIPS_FILE = "account-sibling-strips.json";
export interface OwedStrip { readonly account: string; readonly id: string; readonly relay_public_key?: string; readonly token_hash: string }

const isOwedStrip = (value: unknown): value is OwedStrip => typeof value === "object" && value !== null
  && typeof (value as OwedStrip).account === "string" && typeof (value as OwedStrip).id === "string"
  && typeof (value as OwedStrip).token_hash === "string"
  && ((value as OwedStrip).relay_public_key === undefined || typeof (value as OwedStrip).relay_public_key === "string");

/** The strips `dir`'s sibling's copies owe; a file that will not read is never read as none. */
export function readOwedStrips(dir: string): OwedStrip[] {
  const path = join(dir, OWED_STRIPS_FILE);
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const strips = (JSON.parse(text) as { strips?: unknown } | null)?.strips;
  if (!Array.isArray(strips) || !strips.every(isOwedStrip)) throw new Error(`${path} is not a list of owed membership strips`);
  return strips;
}

/** Whether `copy` still holds a membership one of `strips` takes away. */
export function owesStrip(copy: StoredDevice, strips: readonly OwedStrip[]): boolean {
  return strips.some(strip => strip.id === copy.id && strip.relay_public_key === copy.relay_public_key && strip.token_hash === copy.token_hash
    && (copy.account === strip.account || copy.member_approved_in === strip.account));
}

export function markBeforeMove(row: StoredDevice, mark: BeforeMove): StoredDevice {
  if (row.account !== mark.account && row.member_approved_in !== mark.account) return row;
  return { ...withoutMembership(row), before_move: mark };
}

/**
 * The account-row group of DeviceStore (P12, T44): this PC's binding to an account and how it ends or moves, and the
 * account's rows on this PC, which GET /api/devices lists.
 */
export class DeviceAccountRows {
  /** The binding a move made, by id, until the rows of the account it left are carried (rebindAccount). */
  private movingInto: string | null = null;
  private unbindingSessions: number | null = null;

  constructor(private readonly state: Pick<DeviceStoreState, "devices" | "failedDenies" | "failedRows" | "revocations">, private readonly core: DeviceStoreCore) {}

  /** Unbound PCs pair as in Step 1. Unreadable account state is never proof of being unbound. */
  accountPolicyActive(): boolean { return this.core.opensAll() && (this.core.account() !== null || this.core.accountError !== null); }

  /**
   * One press (docs/account.md): binds this PC, in no account, to `account` on the account service's word for it. Only
   * with the release flag on; a PC already in an account is refused here as at the route.
   */
  bindByService(account: string, listingId?: string): void {
    this.core.assertWritable();
    const pc = this.core.pc;
    if (pc === null) throw new Error("One press needs OVIS_ACCOUNT_OPENS_ALL");
    if (this.core.account() !== null) throw new Error("This PC is already in an account");
    pc.bindByService(account, listingId);
  }

  standingAccountBinding(): AccountBinding | null { const pc = this.core.pc; pc?.refresh(); return pc?.binding() ?? null; }
  accountClears(): readonly AccountClear[] { return this.core.pc?.clears() ?? []; }

  /** Only while the binding the move made stands: a PC that left it, by any way, has no read of that account to hold back. */
  accountRowsMoving(): boolean { return this.movingInto !== null && this.core.pc?.binding()?.bind_id === this.movingInto; }

  rebindAccount(fromBindId: string, next: Parameters<PcAccountState["rebind"]>[1]): void {
    this.core.assertWritable();
    const pc = this.core.pc;
    if (pc === null) throw new Error("An account move needs OVIS_ACCOUNT_OPENS_ALL");
    // Until the old rows are saved as local pairings, a target snapshot must not replace their only copy.
    pc.rebind(fromBindId, next);
    this.movingInto = pc.binding()?.bind_id ?? null;
  }

  /** The id of this PC's binding when it stands on the account service's word alone (bindByService), else null. */
  serviceBinding(): string | null { const binding = this.core.pc?.binding(); return binding?.service === true ? binding.bind_id : null; }

  serviceListing(): string | undefined { return this.core.pc?.binding()?.listing_id; }
  pinServiceListing(binding: string, listing: string): void { this.core.pc?.pinListing(binding, listing); }
  /** PcAccountState.awaitsFirstListing. */
  awaitsFirstListing(): boolean { return this.core.pc?.awaitsFirstListing() === true; }
  /** The id of this PC's binding when a device's link (or the rows it was upgraded from) made it, else null. */
  linkBinding(): string | null { const binding = this.core.pc?.binding(); return binding && binding.service !== true && binding.pending !== true ? binding.bind_id : null; }

  /** Whether `proof` is by a key this PC knew as the account's when it left: the one peer told why it left (relay/session.ts). */
  async provedFormerAccountKey(deviceId: string, proof: { nonce: Uint8Array; signature: string; serverId: string }): Promise<boolean> {
    if (proof.nonce.byteLength !== 32 || !/^[A-Za-z0-9_-]{86}$/.test(proof.signature)) return false;
    const key = this.formerAccountKey(proof.serverId, deviceId);
    return key !== undefined && await verifyRelayProof(key, proof);
  }

  /**
   * The key the row `deviceId` held for the account this PC left: a key a whole read numbered, for the row the
   * account's list would have made of it, or the key of a devices.json row that left with the account. Never a key
   * removed here or by the account.
   */
  private formerAccountKey(serverId: string, deviceId: string): string | undefined {
    const clear = this.core.pc?.clears().at(-1);
    const key = clear?.reason === "unlisted" ? clear.former?.find(row => row.id === deviceId || accountDeviceId(serverId, row.key) === deviceId)?.key : undefined;
    return key !== undefined && !this.core.isTombstoned(key) ? key : undefined;
  }

  accountOnly(id: string): boolean {
    const member = this.state.devices.find(row => row.id === id);
    return member ? (member.account !== undefined || member.member_approved_in !== undefined) && !keepsPairingOnUnlist(member) : this.isAccountRow(id);
  }

  noteRelayRevoked(): void {
    if (this.unbindingSessions !== null) this.unbindingSessions++;
  }

  /** The PC leaves its account, for one of the named reasons (P12); nothing else clears the binding. */
  clearAccountBinding(reason: ClearReason, by: string, expectedBinding?: string): boolean {
    const pc = this.core.pc ?? (existsSync(join(this.core.stateDir, "account-pc.json")) ? PcAccountState.open(this.core.stateDir) : null);
    // what another Ovis server on this folder wrote after this one read the file is asked of it, before a row is ended
    // for a clear that will not be written
    pc?.refresh();
    if (reason !== "revoke_all") this.core.revocations.resumeRevokeAll();
    const binding = pc?.binding();
    if (!pc || !binding || pc.strict !== null) return false;
    if (expectedBinding !== undefined && binding.bind_id !== expectedBinding) return false;
    try {
      // The binding clear is the commit point: after it reaches disk no row can still name the old account.
      this.core.assertWritable();
      this.unbindingSessions = 0;
      const former = reason === "unlisted" ? [
        ...(this.core.joinedRows?.rows() ?? []).map(({ id, key }) => ({ id, key })),
        ...this.state.devices.flatMap(row => row.relay_public_key && (row.account === binding.account || row.member_approved_in === binding.account)
          ? [{ id: row.id, key: row.relay_public_key }] : []),
      ] : undefined;
      this.endAccountRows(reason);
      this.settleMemberRows(binding.account);
      return pc.clear(reason, by, former);
    } catch (error) {
      pc.unwritten(error, "This PC could not finish clearing its account");
      throw error;
    } finally {
      if (this.unbindingSessions !== null) logAccess({ event: "account.sessions.closed", count: this.unbindingSessions });
      this.unbindingSessions = null;
    }
  }

  private settleMemberRows(account: string): void {
    const members = this.state.devices.filter(row => row.account === account || row.member_approved_in === account);
    if (!members.length) return;
    const gone = members.filter(row => !keepsPairingOnUnlist(row));
    if (gone.length) this.core.removals.drop(gone, "pc");
    if (gone.length === members.length) return;
    // the sibling folder's copies of the kept rows lose the membership too, or once this PC is in that account again the
    // next start's merge gives a kept row its old link back (#4418): owed on this folder's disk before the leave commits,
    // whether or not this start merged, and carried out by the next start that does
    const kept = members.filter(row => !gone.includes(row));
    const owed = readOwedStrips(this.core.stateDir);
    writePrivateState(join(this.core.stateDir, OWED_STRIPS_FILE), { v: 1, strips: [...owed, ...kept.filter(row => !owesStrip(row, owed)).map(row =>
      ({ account, id: row.id, ...(row.relay_public_key === undefined ? {} : { relay_public_key: row.relay_public_key }), token_hash: row.token_hash }))] });
    const next = this.state.devices.map(row => row.account !== account && row.member_approved_in !== account ? row : withoutMembership(row));
    this.core.save(next);
    this.state.devices = next;
  }

  /** Save the ordinary pairings before retiring their listed rows; do not close their open sessions. */
  settleMovedRows({ from, at }: { readonly from: string; readonly at: string }): void {
    this.core.assertWritable();
    const mark = { account: from, at };
    const next = this.state.devices.map(row => markBeforeMove(row, mark));
    const ids: string[] = [];
    // The listed file, not the new binding, says which account admitted these rows.
    // Every row the source account let in is carried, whatever its state here: one on its join hold keeps that hold
    // (a promoted hold, as a pairing over a listed row keeps it), and one that expired or is denied stays so
    // the source is asked again after its account(): what that call attached is the source whose rows are carried
    if (this.core.joinedRows?.account?.() === from) for (const row of this.core.joinedRows.rows()) {
      // A pending approval is for the old account's admission, not a pairing to carry.
      if (row.state !== "live" || row.approval) { ids.push(row.id); continue; }
      const held = next.find(device => device.id === row.id || device.relay_public_key === row.key);
      if (held) {
        if (held.relay_public_key === row.key) ids.push(row.id);
        continue;
      }
      next.push({ id: row.id, label: row.label, role: "drive", relay_public_key: row.key,
        created_at: row.confirmed_at, last_seen_at: null, origin: row.origin, token_hash: randomBytes(32).toString("hex"),
        before_move: { ...mark, listed: true, origin_day: row.origin.at.slice(0, 10), last_signin_day: row.last_signin_day } });
      ids.push(row.id);
    }
    if (next.length !== this.state.devices.length || next.some((row, index) => row !== this.state.devices[index])) {
      this.core.save(next);
      this.state.devices = next;
    }
    if (ids.length) this.core.joinedRows?.removeRows(ids, "promoted");
    this.movingInto = null;
  }

  /** Every account-joined row ends: its sessions close first, then it leaves account-devices.json (T44, P8 order). */
  endAccountRows(reason: ClearReason): void {
    const ids = (this.core.joinedRows?.rows() ?? []).map((row) => row.id);
    // an account that stopped listing this PC removed it, as a removal of each of its rows would
    if (ids.length) this.core.joinedRows?.removeRows(ids, reason === "unlisted" ? "remove" : reason, id => this.closeAccountSessions(id));
    this.core.joinedRows?.forgetBinding?.();
  }

  /**
   * The account-joined rows GET /api/devices shows after `list`, which stays devices.json alone for its other callers.
   * A row is shown while it stands as admitted here (AccountRowSource.standing), in its hold or the wait after a start
   * too. One that can no longer sign in here is left out: expired (by its state or the clock), refused by the admission
   * guard as its hold ended, or stale (accountRowStale: a tombstone, a failed deny, unreadable account state). A key
   * devices.json holds is listed once, as its row there. Reading it changes no row: no hold ends, nothing expires.
   * `withKeys`: add each row's account device key, for a caller that may drive (GET /api/devices).
   */
  listAccountJoined(currentId: string | null, withKeys = false): PairedDevice[] {
    return (this.core.joinedRows?.rows() ?? []).filter((row) => this.listsJoined(row))
      .map((row) => withKeys ? { ...this.joinedAsPaired(row, currentId), account_device_key: row.key } : this.joinedAsPaired(row, currentId));
  }

  /** Whether GET /api/devices lists the account row `id` (listAccountJoined). */
  listsAccountRow(id: string): boolean {
    const row = this.core.joinedRows?.row(id) ?? null;
    return row !== null && this.listsJoined(row);
  }

  private listsJoined(row: AccountRow): boolean {
    return this.core.joinedRows?.standing(row.id) === true && !this.accountRowStale(row)
      && !this.state.devices.some((d) => d.id === row.id || d.relay_public_key === row.key);
  }

  /**
   * An account-joined row as GET /api/devices and PATCH /api/devices/:id answer it: last seen on the later of the day this
   * PC keeps and the day any PC of the account last used it, as the account's newest read said.
   */
  joinedAsPaired(row: AccountRow, currentId: string | null): PairedDevice {
    const kind = inferDeviceKind(row.label);
    const day = [row.last_signin_day, this.core.joinedRows?.accountUsedDay?.(row.key) ?? null].filter((each): each is string => each !== null).sort().at(-1);
    return { id: row.id, label: row.label, role: "drive", ...(kind === undefined ? {} : { kind }), created_at: row.confirmed_at,
      last_seen_at: day === undefined ? null : `${day}T00:00:00.000Z`,
      current: row.id === currentId, via_relay: true, through_account: true };
  }

  accountRowStale(row: AccountRow, account = this.core.account()): boolean {
    if (account === null || (this.core.joinedRows?.account && this.core.joinedRows.account() !== account)) return true;
    return this.core.accountError !== null || this.state.failedRows.has(row.id) || this.state.failedDenies.has(row.key)
      || this.core.isTombstoned(row.key);
  }

  /** One standing verdict for a proved list sign-in and its HTTP and WebSocket sessions. */
  listedAccess(row: AccountRow): AccessAnswer | null {
    return this.accountRowStale(row) ? null : this.core.joinedRows?.access(row.id) ?? null;
  }

  /** A durable safety change can end a stream without a new request from its owner. */
  recheckListedSessions(): void {
    for (const row of this.core.joinedRows?.rows() ?? []) {
      if (this.accountRowStale(row)) this.closeAccountSessions(row.id);
    }
    this.core.listeners.listedChanged();
  }

  /** Whether `id` is an account-joined row (S2-26): it has a paired device's rights while it is listed (dispatch.ts). */
  isAccountRow(id: string): boolean { return !this.state.devices.some((d) => d.id === id) && (this.core.joinedRows?.row(id) ?? null) !== null; }

  /** The account rows' store ends the sessions of a row it dropped (P8 step 3 for a list drop, T35). */
  closeAccountSessions(id: string): void {
    const listeners = this.state.revocations.get(id);
    this.state.revocations.delete(id);
    for (const close of listeners ?? []) close();
  }
}
