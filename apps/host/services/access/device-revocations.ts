import { existsSync, readFileSync } from "node:fs";
import type { AccountRow, AccountRowSource } from "../../account/account-devices.ts";
import type { PcAccountState } from "../../account/pc-binding.ts";
import type { RevokeAllIntent } from "../../account/revoke-all-intent.ts";
import type { ClearReason } from "../../platform/connection-diagnostics.ts";
import type { AccountPairingEnd, DeviceRemovedEvent } from "../../../../packages/protocol/protocol.ts";
import type { StoredDevice } from "./device-registry.ts";
import type { DeviceStoreState } from "./devices.ts";

/** What the revoke group asks of the DeviceStore it belongs to: read at each call, so a spy on the store still binds. */
export interface RevocationPorts {
  pc(): Pick<PcAccountState, "binding" | "clear" | "refresh" | "nextAdmission" | "raiseGen" | "strict" | "unwritten"> | null;
  revokeAllPath(): string;
  joinedRows(): Pick<AccountRowSource, "blocked" | "missing" | "removeRows" | "rows" | "rowsByKey"> | null;
  seenNodeIds(): string[] | undefined;
  rawGated(): boolean;
  failsClosed(): boolean;
  holdsCode(id: string): boolean;
  assertWritable(): void;
  anyRow(id: string): StoredDevice | undefined;
  stale(device: StoredDevice): boolean;
  nextStamp(now: number): string;
  keepOutNodesOf(rows: readonly StoredDevice[]): void;
  keepOutTailnetNodes(nodes: readonly { readonly id: string; readonly hostname?: string }[]): string[];
  tombstone(rows: readonly StoredDevice[], now: number): void;
  drop(gone: readonly StoredDevice[], by: DeviceRemovedEvent["by"]): void;
  dropWaiting(keys: readonly string[]): boolean;
  closeAccountSessions(id: string): void;
  endPairing(match: undefined, why: AccountPairingEnd): boolean;
  voidPending(why: AccountPairingEnd): void;
  save(devices: StoredDevice[], gateClosedAt: string | null): void;
  announceRemoval(device: StoredDevice, by: DeviceRemovedEvent["by"]): void;
  clearAccountBinding(reason: ClearReason, by: string, expectedBinding?: string): boolean;
  endAccountRows(reason: ClearReason): void;
  tellGateClosed(): void;
  recheckListedSessions(): void;
  joinedAsStored(row: AccountRow): StoredDevice;
}

export interface RevokeAllResult {
  readonly removed: string[];
  readonly cleared: boolean;
}

/**
 * The revoke group of DeviceStore (P8, S19, T20): a Revoke, a Revoke all and its intent's recovery, the denies that
 * could not be written and the fail-closed state they leave. It works on the store's own state object; the store's
 * public methods delegate here.
 */
export class DeviceRevocations {
  constructor(private readonly state: DeviceStoreState, private readonly ports: RevocationPorts) {}

  revoke(id: string, by: DeviceRemovedEvent["by"]): boolean {
    this.ports.assertWritable();
    this.resumeRevokeAll();
    const target = this.ports.anyRow(id);
    if (!target) return false;
    // the nodes its credential came from are kept out before the row goes: a block not written removes nothing
    this.ports.keepOutNodesOf(this.state.devices.filter((d) => d.id === id || (target.relay_public_key !== undefined && d.relay_public_key === target.relay_public_key)));
    if (!this.ports.pc()) {
      this.ports.tombstone([target], Date.now());
      const key = target.relay_public_key;
      this.ports.drop(this.state.devices.filter(d => d === target || (key !== undefined && d.relay_public_key === key && this.ports.stale(d))), by);
      return true;
    }
    const key = target.relay_public_key;
    const rows = this.state.devices.filter((d) => d === target || (key !== undefined && d.relay_public_key === key));
    const denied = this.deny(key === undefined ? [] : [key], () => this.ports.tombstone([target], Date.now()));
    if (key !== undefined) this.ports.dropWaiting([key]);
    const joined = key === undefined ? [] : this.ports.joinedRows()?.rowsByKey(key) ?? [];
    if (denied !== null) {
      this.keepOut(rows);
      for (const row of joined) this.ports.closeAccountSessions(row.id);
      throw denied;
    }
    this.dropBeforeWrite(rows, by, { ids: joined.map(row => row.id), reason: "revoke", durableDeny: true });
    return true;
  }

  onRevokeAll(listener: () => void): () => void {
    this.state.revokeAllListeners.add(listener);
    return () => { this.state.revokeAllListeners.delete(listener); };
  }

  revokeAll(confirmedBinding?: string): RevokeAllResult {
    this.ports.assertWritable();
    // every tailnet node seen so far, and every one a row's credential came from, stays out with them
    const nodes = new Set([...this.ports.seenNodeIds() ?? [], ...this.state.devices.flatMap((d) => d.tailnet_nodes ?? [])]);
    this.ports.keepOutTailnetNodes([...nodes].map((id) => ({ id })));
    this.ports.pc()?.refresh();
    // Before the first credential or binding, there are no admitted rows to recover across files.
    // The registry write itself commits the gate closure; if it fails, pending first-pair cookies and codes survive.
    if (this.state.revokeAllIntent !== null && (this.ports.rawGated() || this.ports.pc()?.binding() || this.ports.joinedRows()?.rows().length || existsSync(this.ports.revokeAllPath()))) {
      return this.revokeAllInOrder(this.state.revokeAllIntent, confirmedBinding);
    }
    this.ports.endAccountRows("revoke_all");
    this.ports.tombstone(this.state.devices, Date.now());
    const gate = this.state.gateClosedAt ?? this.state.devices[0]?.created_at ?? new Date().toISOString();
    this.ports.save([], gate);
    const gone = this.state.devices;
    const revoked = this.state.devices.map((device) => device.id);
    this.state.devices = [];
    this.state.gateClosedAt = gate;
    this.ports.voidPending("revoked");
    this.state.unconfirmedFirstPairs = [];
    // the PC leaves its account with every row (P8, P12); one that could not be written keeps the PC bound, never less
    let unbound: unknown = null;
    let cleared = false;
    try { cleared = this.ports.clearAccountBinding("revoke_all", "pc", confirmedBinding); }
    catch (error) {
      // the PC fails closed until its account state is written: Revoke all is not reported done (S19)
      unbound = error;
      this.ports.pc()?.unwritten(error);
      console.error(`[devices] Revoke all could not clear this PC's account: ${error instanceof Error ? error.message : String(error)}`);
    }
    const listeners = [...this.state.revocations.values()];
    this.state.revocations.clear();
    for (const closes of listeners) for (const close of closes) close();
    for (const listener of [...this.state.revokeAllListeners]) listener();
    for (const device of gone) this.ports.announceRemoval(device, "pc");
    if (unbound !== null) throw unbound;
    return { removed: revoked, cleared };
  }

  /**
   * P8 step 1, the deny on disk with `gen` raised. One that cannot be written still lets the caller close what it
   * removes, and makes this PC fail closed until a later deny is written; returned, never acknowledged.
   */
  deny(keys: readonly string[], write: () => void, { genFirst = false } = {}): Error | null {
    try {
      if (genFirst) this.ports.pc()?.raiseGen();
      write();
      if (!genFirst) this.ports.pc()?.raiseGen();
      // only the deny of the very key that failed ends its closing, and never while a Revoke all is unfinished on disk
      for (const key of keys) this.state.failedDenies.delete(key);
      this.settleDenies();
      return null;
    } catch (error) {
      const failed = error instanceof Error ? error : new Error(String(error));
      for (const key of keys) this.state.failedDenies.add(key);
      this.state.denyProblem = `A removal could not be written (${failed.message}): only this PC itself gets in until one is.`;
      return failed;
    }
  }

  /** The PC opens again only when no failed key, no failed row and no unfinished Revoke all is left (P8, S19). */
  settleDenies(): void {
    if (this.state.failedDenies.size === 0 && this.state.failedRows.size === 0 && !existsSync(this.ports.revokeAllPath())) this.state.denyProblem = null;
  }

  /** A deny that did not land: its rows' sessions end and the rows are out for this run; nothing is written (P8). */
  keepOut(rows: readonly StoredDevice[]): void {
    if (this.ports.failsClosed()) this.ports.recheckListedSessions();
    for (const device of rows) {
      this.state.failedRows.add(device.id);
      const listeners = this.state.revocations.get(device.id);
      this.state.revocations.delete(device.id);
      for (const close of listeners ?? []) close();
    }
  }

  /**
   * P8 steps 2 to 5 for rows the deny already covers: the gate in memory, the rows out of memory, their sessions and
   * codes ended, each removal told; then the registry write, whose failure is thrown only after all of that.
   */
  dropBeforeWrite(gone: readonly StoredDevice[], by: DeviceRemovedEvent["by"], joined?: { ids: string[]; reason: "remove" | "revoke" | "list"; durableDeny?: true }): void {
    if (gone.length === 0 && !joined?.ids.length) return;
    const next = this.state.devices.filter((d) => !gone.includes(d));
    const gate = this.state.gateClosedAt ?? this.state.devices[0]?.created_at ?? new Date().toISOString();
    this.state.devices = next;
    this.state.gateClosedAt = gate;
    if (gone.some((d) => this.ports.holdsCode(d.id))) this.ports.endPairing(undefined, "revoked");
    if (joined?.ids.length) this.ports.joinedRows()?.removeRows(joined.ids, joined.reason, id => this.ports.closeAccountSessions(id), joined.durableDeny);
    for (const device of gone) this.ports.closeAccountSessions(device.id);
    // the registry write is these rows' own deny when they hold no key (cookie rows): one that fails keeps them out for
    // this run and the PC closed until a write lands (P8, S19); a removal is told once the write is tried (P8 step 5)
    try { this.ports.save(next, gate); } catch (error) {
      for (const device of gone) this.state.failedRows.add(device.id);
      this.state.denyProblem = `A removal could not be written (${error instanceof Error ? error.message : String(error)}): only this PC itself gets in until one is.`;
      throw error;
    }
    // the removal is on disk: those rows' own failures end, and only now is it told (P8 step 5)
    for (const device of gone) this.state.failedRows.delete(device.id);
    this.settleDenies();
    for (const device of gone) this.ports.announceRemoval(device, by);
  }

  /**
   * Revoke all in P8's order: `revoke-all.json` first, then the gate, the codes, the candidates and every row out of
   * memory with its sessions, then the tombstones, the empty registry and the PC's account. A write that fails is thrown
   * after the closing; the file stays, and the next start finishes the work before serving (T20).
   */
  revokeAllInOrder(intent: RevokeAllIntent, confirmedBinding?: string): RevokeAllResult {
    const unavailable = this.state.waitingForListedRestore || this.ports.joinedRows()?.blocked() || this.ports.joinedRows()?.missing();
    if (intent.remainingListedOnly && unavailable && !this.state.devices.length) return { removed: [], cleared: false };
    if (!unavailable) this.resumeRevokeAll();
    const bindingId = confirmedBinding ?? this.ports.pc()?.binding()?.bind_id ?? null;
    const now = this.ports.nextStamp(Date.now());
    // the file names every row it covers, a pending one's too, so it is finished from itself and never from less (T20)
    const gone = this.revokeAllRows();
    const gateWasOpen = !this.ports.rawGated();
    // a registry that will not read, or is missing on a PC in an account, may hold listed rows: count it as some, so
    // the intent outlives it. A PC never bound has none
    const unknown = this.state.waitingForListedRestore || this.ports.joinedRows()?.blocked() || (this.ports.joinedRows()?.missing() && (this.ports.pc()?.binding() || intent.listed > 0));
    const listed = unknown ? 1 : this.ports.joinedRows()?.rows().length ?? 0;
    const admissionCutoff = this.ports.pc()?.nextAdmission() ?? null;
    const denied = this.deny(gone.flatMap((row) => row.relay_public_key ?? []), () => intent.begin(gone, now, listed, admissionCutoff, bindingId));
    const gate = this.state.gateClosedAt ?? this.state.devices[0]?.created_at ?? now;
    // a file that could not be written holds nothing: the rows stay where the next Revoke all finds them, out of every
    // session meanwhile, and the PC closed (P8, T20)
    if (denied !== null) {
      this.keepOut(gone);
      this.state.gateClosedAt = gate;
      this.ports.voidPending("revoked");
      this.state.unconfirmedFirstPairs = [];
      if (gateWasOpen) this.ports.tellGateClosed();
      throw denied;
    }
    this.state.devices = [];
    this.state.gateClosedAt = gate;
    this.ports.voidPending("revoked");
    this.state.unconfirmedFirstPairs = [];
    const listeners = [...this.state.revocations.values()];
    this.state.revocations.clear();
    for (const closes of listeners) for (const close of closes) close();
    for (const listener of [...this.state.revokeAllListeners]) listener();
    // a gate that was open closes here, whatever the writes below do: what the open LAN let in ends (T3)
    if (gateWasOpen) this.ports.tellGateClosed();
    // its intent is on disk: the removals told, then the writes; any that fails leaves the PC closed until a start
    // finishes it (P8, T20)
    let cleared = false;
    try {
      for (const device of gone) this.ports.announceRemoval(device, "pc");
      if (unknown) {
        this.state.waitingForListedRestore = true;
        this.ports.tombstone(gone, Date.parse(now));
        this.ports.save([], gate);
        const pc = this.ports.pc();
        pc?.refresh();
        if (pc && pc.binding()?.bind_id === intent.bindingId) cleared = pc.clear("revoke_all", "pc");
        intent.awaitListed();
      } else {
        intent.finish(rows => { cleared = this.completeRevokeAll(intent, rows, gate); });
        this.settleDenies();
      }
    } catch (error) {
      this.state.denyProblem = `Revoke all could not be finished (${error instanceof Error ? error.message : String(error)}): only this PC itself gets in until it is.`;
      throw error;
    }
    return { removed: gone.map(device => device.id), cleared };
  }

  resumeRevokeAll(): void {
    const intent = this.state.revokeAllIntent;
    if (intent?.finish(rows => {
      this.ports.pc()?.raiseGen();
      this.completeRevokeAll(intent, rows, this.state.gateClosedAt ?? new Date().toISOString());
    })) this.settleDenies();
  }

  /**
   * The one finisher of a Revoke all, new or resumed: only while the listed registry can show every row the intent
   * covers. One that will not read, or is gone while the intent covered listed rows, keeps the intent (S19, T41).
   */
  completeRevokeAll(intent: RevokeAllIntent, rows: readonly StoredDevice[], gate: string): boolean {
    this.ports.assertWritable();
    const blocked = this.ports.joinedRows()?.blocked();
    if (blocked) throw new Error(blocked);
    if (this.state.waitingForListedRestore || (intent.listed > 0 && this.ports.joinedRows()?.missing())) {
      this.state.waitingForListedRestore = true;
      throw new Error("account-devices.json is missing while Revoke all covers listed rows: only this PC itself gets in until it is restored.");
    }
    const joined = this.ports.joinedRows()?.rows().filter(row => intent.covers(row.origin.admit_no)) ?? [];
    this.ports.tombstone([...rows, ...joined.map((row) => this.ports.joinedAsStored(row))], Date.now());
    if (joined.length) this.ports.joinedRows()?.removeRows(joined.map(row => row.id), "revoke_all", id => this.ports.closeAccountSessions(id), true);
    if (intent.remainingListedOnly) return false;
    this.ports.save([], gate);
    this.state.devices = [];
    this.state.gateClosedAt = gate;
    // the file goes only once the PC has left its account: a binding that cannot be read keeps it (P12)
    const pc = this.ports.pc();
    if (pc?.strict != null) throw new Error(pc.strict);
    let cleared: boolean;
    try { cleared = intent.bindingId !== null && this.ports.clearAccountBinding("revoke_all", "pc", intent.bindingId); } catch (error) {
      this.ports.pc()?.unwritten(error, "Revoke all could not clear this PC's account");
      throw error;
    }
    // every row and key it covered is revoked on disk now: their earlier failures end
    for (const row of rows) {
      this.state.failedRows.delete(row.id);
      if (row.relay_public_key !== undefined) this.state.failedDenies.delete(row.relay_public_key);
    }
    return cleared;
  }

  /** The rows a Revoke all covers: those its pending file names, and every row this store holds now (T20). */
  revokeAllRows(): StoredDevice[] {
    let named: StoredDevice[] = [];
    try {
      const doc = JSON.parse(readFileSync(this.ports.revokeAllPath(), "utf8")) as { rows?: unknown };
      if (Array.isArray(doc.rows)) named = doc.rows.filter((row): row is StoredDevice => typeof row === "object" && row !== null && typeof (row as { id?: unknown }).id === "string");
    } catch { /* no pending file, or one that names no rows: the rows held now */ }
    return [...named.filter((row) => !this.state.devices.some((d) => d.id === row.id)), ...this.state.devices];
  }
}
