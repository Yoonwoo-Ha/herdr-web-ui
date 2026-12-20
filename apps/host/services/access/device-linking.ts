import { randomBytes } from "node:crypto";
import type { PcAccountState } from "../../account/pc-binding.ts";
import type { AccountPairingTurnedAway, PairedDevice } from "../../../../packages/protocol/protocol.ts";
import type { DeviceEnrollment } from "./device-enrollment.ts";
import { hash } from "./device-matching.ts";
import { PAIRING_LINK_MS } from "./device-pairing.ts";
import type { AccountTombstone, StoredDevice } from "./device-registry.ts";
import type { DeviceStoreState, LinkArrival, ProvisionalRow, WaitingRows } from "./devices.ts";

/** The links one waiting row may send; the next turns it away. */
const WAITING_LINKS = 5;

/** A link would replace a key approved on this PC's screen, from an app that did not ask to (T7): nothing changed. */
export class ReplacementNeedsAppError extends Error {
  constructor() { super("Replacing a key approved on this PC's screen needs an app that shows the replacement's fingerprint"); }
}

/** What the linking group asks of the DeviceStore it belongs to: read at each call, so a spy on the store still binds. */
export interface LinkingPorts {
  /** this PC's account state (DeviceStore.pc), a field the store sets once as it is made */
  pc(): Pick<PcAccountState, "account" | "admit" | "bind" | "first" | "setOthersEver" | "unwritten"> | null;
  account(): string | null;
  /** the admission guard (DeviceStore.admits), asked again right before a link is written */
  admits(key: string | undefined, options?: { pairingHere?: boolean }): boolean;
  assertAccountWritable(): void;
  removedByAccount(key: string): boolean;
  tombstones(): readonly AccountTombstone[];
  /** a pairing made on this PC lets a key it removed back in: written after the row */
  clearTombstone(key: string): void;
  stale(device: StoredDevice): boolean;
  /** the code made for a PC in no account that is alive now (DeviceStore.pinnedCode) */
  pinnedCode(): object | null;
  /** the row `id` as GET /api/devices lists it (DeviceStore.list), or null */
  listed(id: string): PairedDevice | null;
  save(devices: StoredDevice[]): void;
  enroll(...args: Parameters<DeviceEnrollment["enroll"]>): boolean;
  endNoAccountCode(): void;
  closeAccountSessions(id: string): void;
  dropProvisional(waiting: WaitingRows, row: ProvisionalRow, why: AccountPairingTurnedAway["why"], account?: string): void;
}

/**
 * The linking group of DeviceStore (P22, T7, T13): the rows that wait to link under a code made for a PC in
 * no account and the link that makes one a member, a link from a row on disk, and the pairings a new link renews.
 * It owns who hears a link (relinks); the store's public methods delegate here, and it works on the store's own state object.
 */
export class DeviceLinking {
  private readonly relinks = new Map<string, Set<(sessionId: string) => void>>();

  constructor(private readonly state: Pick<DeviceStoreState, "clock" | "devices" | "pending">, private readonly ports: LinkingPorts) {}

  onLinked(id: string, listener: (sessionId: string) => void): () => void {
    const listeners = this.relinks.get(id) ?? new Set<(sessionId: string) => void>();
    listeners.add(listener);
    this.relinks.set(id, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.relinks.delete(id);
    };
  }

  /**
   * The row `id` that waits to link, by the clock read now: one whose PAIRING_LINK_MS are over is gone at the first
   * look, whether or not its timer has run.
   */
  provisional(id: string): ProvisionalRow | undefined {
    const waiting = this.state.pending?.waiting;
    const row = waiting?.rows.get(id);
    if (!waiting || !row) return undefined;
    if (this.state.clock.now() - row.pairedAt < PAIRING_LINK_MS) return row;
    this.ports.dropProvisional(waiting, row, "link_timeout");
    return undefined;
  }

  /** Whether the row `id` still waits to link: its code is the one pending, and its PAIRING_LINK_MS are not over by the clock read now. */
  provisionalStands(id: string): boolean {
    return this.provisional(id) !== undefined;
  }

  /**
   * A row that waits to link is turned away: its link named another account than the one this PC is for
   * (`account_mismatch`, with the account it named), or the account service did not vouch for its key (`unverified`).
   * It goes at once, as when its time runs out. Its use of the code stays spent, and the code stays.
   */
  turnAway(id: string, why: "account_mismatch" | "unverified", account?: string): void {
    const row = this.provisional(id);
    const waiting = this.state.pending?.waiting;
    if (row && waiting) this.ports.dropProvisional(waiting, row, why, account);
  }

  /**
   * A link came from the row `id` (POST /api/account/link), before its signature is checked: whether the row is one
   * that waits to link. `wasProvisional`: its relay session said so when the request began, so a row that went
   * since is never taken for a device. A waiting row sends WAITING_LINKS links; the next turns it away, and null
   * says so.
   */
  linkArrived(id: string, wasProvisional = false, counted = true): LinkArrival | null {
    const row = this.provisional(id);
    const waiting = this.state.pending?.waiting;
    // `counted` false: the row asks again where it stands after it named its account's list (listNamedBy), which is no
    // new try of anything: only its first naming is one of its few
    if (row && waiting && counted) {
      row.links += 1;
      if (row.links > WAITING_LINKS) { this.ports.dropProvisional(waiting, row, "link_refused"); return null; }
    }
    return { provisional: wasProvisional || row !== undefined, pinned: this.ports.pinnedCode() };
  }

  /**
   * The account that the code a waiting row paired with was made for (startAccountPairing), also once that code's ten
   * minutes are over: the row is held to it until it links or goes. Null for the relay tab's code, and for a row that
   * does not wait to link.
   */
  waitingFor(id: string): string | null {
    return this.state.pending?.waiting?.rows.has(id) === true ? this.state.pending.named?.account ?? null : null;
  }

  /**
   * The link of a row that waits (linkAccountKey): the row becomes a device and a member of `link.account` in one
   * write of devices.json. First the check again, right before anything is written: the row still waits and still
   * names the key the link starts from, the PC is still in no account, and no account removed the key the row would
   * hold. Null when one of them fails, and nothing is written; a write that throws leaves the row waiting. Once the
   * row is written the code it paired with has done what it was for: it ends, every other row that waited goes, the
   * row's other sessions end (`auth_changed`), and the device is announced. Last, the tombstone of a key the row
   * kept is cleared. It is this PC's own removal of that key (Revoke, Revoke all), and it stood when the row paired:
   * one made since would have taken the row (dropWaiting). That write's failure is logged and changes nothing of the
   * above; the next start clears it.
   */
  private promote(id: string, link: { oldKey: string; key: string; account: string }, sessionId: string, vouched: boolean): PairedDevice | null {
    const row = this.provisional(id);
    const waiting = this.state.pending?.waiting;
    if (!row || !waiting || row.key !== link.oldKey || this.ports.account() !== null || this.ports.removedByAccount(link.key)) return null;
    if (waiting.confirmedId !== undefined && waiting.confirmedId !== row.id) return null;
    const renewed = link.key === link.oldKey ? this.pairingsRenewedBy(link.key) : [];
    if (renewed === null) return null;
    const path = { pairingHere: this.state.pending?.atPc === true && vouched && link.key === link.oldKey };
    if (!this.ports.admits(link.key, path)) return null;
    const now = Date.now();
    // a link that moves the key its PAIR named admits a key nobody here approved
    if (this.ports.pc() !== null && link.key !== link.oldKey) throw new ReplacementNeedsAppError();
    const at = new Date(now).toISOString();
    // the removal of a key the row keeps, by this PC (removedByAccount refused the account's above)
    const removedAt = link.key === link.oldKey ? this.ports.tombstones().find((t) => t.key === link.key)?.removed_at : undefined;
    const device: StoredDevice = {
      id: row.id, label: row.label, role: "drive", ...(row.kind === undefined ? {} : { kind: row.kind }), token_hash: hash(randomBytes(32).toString("hex")), relay_public_key: link.key,
      // made at this write, not at its pairing, and after that removal even on a wall clock set back since: the row
      // is newer than the removal, so a stop before the tombstone is cleared leaves a row that the next start keeps
      // (finishInterruptedWrites)
      created_at: removedAt !== undefined && removedAt >= at ? new Date(Date.parse(removedAt) + 1).toISOString() : at, last_seen_at: at, account: link.account, linked_at: at, link_moved_key: link.key !== link.oldKey, joined_by: vouched ? "service" : "code",
    };
    // no waiting row from here on: the end of its code, which this write brings, takes the rows that still wait
    waiting.rows.delete(row.id);
    // the end of its code, which this write brings, names the device it brought in
    waiting.joined = { device_id: row.id, label: row.label };
    let enrolled: boolean;
    try {
      enrolled = this.bindingWith(link.account, link.key, () => this.ports.enroll(device, now, [], false, { ...path, renews: renewed }));
    } catch (error) {
      waiting.rows.set(row.id, row);
      delete waiting.joined;
      throw error;
    }
    row.cancel();
    if (!enrolled) return null;
    this.retireRenewed(renewed);
    for (const listener of [...this.relinks.get(id) ?? []]) listener(sessionId);
    if (link.key === link.oldKey) {
      try { this.ports.clearTombstone(link.key); }
      catch (error) { console.error(`[devices] the tombstone of a key that paired again could not be cleared; the next start clears it: ${error instanceof Error ? error.message : String(error)}`); }
    }
    return this.ports.listed(id);
  }

  /**
   * The rows of `key` that the link of a row waiting with that same key takes the place of (promote): the pairings this
   * PC already has of a device that paired again with a code made for a PC in no account. The link is signed with the
   * key, so its sender is the device those rows are for, and a device new to this PC would be taken with the same code.
   * Null when one of them is no pairing a new one may stand in for: it only watches, is in an account, or is kept out.
   */
  pairingsRenewedBy(key: string): readonly StoredDevice[] | null {
    const rows = this.state.devices.filter(row => row.relay_public_key === key);
    return rows.every(row => row.role === "drive" && row.account === undefined && !this.ports.stale(row)) ? rows : null;
  }

  /**
   * The rows a new pairing of their key took the place of are out of devices.json already (enroll). Their sessions
   * end as a row's do when its link changes it, so a page still open with one signs in again with the record its
   * device holds now, and no removal is announced: nobody removed the device.
   */
  private retireRenewed(rows: readonly StoredDevice[]): void {
    for (const row of rows) {
      for (const listener of [...this.relinks.get(row.id) ?? []]) listener("");
      this.ports.closeAccountSessions(row.id);
    }
  }

  /**
   * Writes `write` (the row of a link) with the binding of a PC in no account in the same turn, binding first: a row
   * that is not written takes its binding back (T13, T59).
   */
  private bindingWith<T>(account: string, key: string, write: () => T): T {
    if (this.ports.pc() === null) return write();
    if (this.ports.pc()!.account() !== null) {
      const result = write();
      // a key other than the one that bound the PC joined it: the PC has had other devices, for good (T67, H2)
      if (this.ports.pc()!.first()?.key !== key) this.ports.pc()!.setOthersEver();
      return result;
    }
    const { commit, takeBack } = this.ports.pc()!.bind(account, key);
    const onDisk = () => this.state.devices.some((d) => d.relay_public_key === key && d.account === account);
    let result: T;
    try { result = write(); } catch (error) {
      // a failure after the row reached the disk takes nothing back: the admission is durable (T13)
      if (!onDisk()) {
        try { takeBack(); } catch (left) { console.error(`[devices] the binding of a link that was not written could not be taken back: ${left instanceof Error ? left.message : String(left)}`); }
        throw error;
      }
      this.commitBinding(commit);
      throw error;
    }
    this.commitBinding(commit);
    return result;
  }

  /** The binding of a first link whose row is on disk stands; one that cannot be marked so leaves the PC strict (S19). */
  private commitBinding(commit: () => void): void {
    // the row is on disk but its binding cannot be made to stand: the PC fails closed and the link is no success; the
    // next start finds the binding pending beside its row and makes it stand (settlePending)
    try { commit(); } catch (error) { this.ports.pc()?.unwritten(error); throw error; }
  }

  private replaceDevice(row: StoredDevice, updated: StoredDevice): void {
    const next = this.state.devices.map((d) => d === row ? updated : d);
    this.ports.save(next);
    this.state.devices = next;
  }

  /**
   * A `link` the device `deviceId` sent over its own session `sessionId`: its row takes `key` and joins
   * `account` in one write. The row's other sessions signed in with a key it no longer has, so they end
   * (`auth_changed`); the linking one goes on until it signs in again with the new key. A row that waits to link
   * is no device yet: its link makes it one (promote).
   */
  linkAccountKey(deviceId: string, oldKey: string, key: string, account: string, sessionId = "", vouched = false): PairedDevice | null {
    this.ports.assertAccountWritable();
    const device = this.state.devices.find((d) => d.id === deviceId && d.relay_public_key === oldKey);
    if (!device) return this.promote(deviceId, { oldKey, key, account }, sessionId, vouched);
    if (device.before_move?.listed) return null;
    if (this.ports.pc() !== null && device.untrusted_created_at === device.created_at) return null;
    const moved = key !== oldKey || device.link_moved_key === true;
    // the link that takes a row from no account into one is on the device's own word unless a member of that same
    // account approved its pairing: a code started by a device outside the account names its starter in `added_by` and
    // approves nothing, and an approval for another account does not carry over
    const ownWord = device.account === undefined && device.member_approved_in !== account;
    if (this.ports.pc() !== null && key !== oldKey && device.origin?.from === "pc") throw new ReplacementNeedsAppError();
    const { before_move: _beforeMove, ...pairing } = device;
    const linked: StoredDevice = { ...pairing, relay_public_key: key, account, linked_at: new Date().toISOString(), link_moved_key: moved, ...(ownWord ? { joined_by: vouched ? "service" as const : "word" as const } : {}) };
    // Linking widens membership even if it keeps the key (G3); flag-off links retain the moved-key-only check.
    if (key !== oldKey && !this.ports.admits(key)) return null;
    // the new key has no age of the key before it, flag on or off, until this PC numbers it (P22)
    const { origin: _oldKeys, ...movedKey } = linked;
    if (this.ports.pc()?.account() === account && (device.account !== account || oldKey !== key)) this.ports.pc()!.setOthersEver();
    if (!this.bindingWith(account, key, () => {
      if (key !== oldKey) {
        return this.enrollNewKey(movedKey, Date.now(), { replaces: device });
      } else {
        this.replaceDevice(device, linked);
        return true;
      }
    })) return null;
    this.ports.endNoAccountCode();
    for (const listener of [...this.relinks.get(deviceId) ?? []]) listener(sessionId);
    return this.ports.listed(deviceId);
  }

  /**
   * enroll()'s write of a row that takes a new key. It refuses only after that write, when the PC fails closed: the row
   * holds the new key by then, so every session of the row ends here, before the link's binding commits (which can fail
   * and throw in turn), and the caller tells no link and relinks nothing.
   */
  private enrollNewKey(row: StoredDevice, now: number, path: { replaces: StoredDevice }): boolean {
    const enrolled = this.ports.enroll(row, now, [], false, path);
    if (!enrolled) this.ports.closeAccountSessions(row.id);
    return enrolled;
  }
}
