import { readFileSync } from "node:fs";
import type { RevokeAllIntent } from "../../account/revoke-all-intent.ts";
import type { DeviceRemovedEvent } from "../../../../packages/protocol/protocol.ts";
import type { StoredDevice } from "./device-registry.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import type { DeviceStoreState } from "./devices.ts";

export interface RevokeAllResult {
  readonly removed: string[];
  readonly cleared: boolean;
}

/**
 * The revoke group of DeviceStore (P8, S19, T20): a Revoke, a Revoke all and its intent's recovery, the denies that
 * could not be written and the fail-closed state they leave.
 */
export class DeviceRevocations {
  /** endListedWait has started a new list, and the Revoke all that waited for it is not finished yet. */
  private listStarted = false;

  constructor(private readonly state: DeviceStoreState, private readonly core: DeviceStoreCore) {}

  /** `by`: who removed it; nobody named is this PC itself. */
  revoke(id: string, by: DeviceRemovedEvent["by"] = "pc"): boolean {
    this.core.assertWritable();
    this.resumeRevokeAll();
    const target = this.core.anyRow(id);
    if (!target) return this.saveAgain(id);
    // the nodes its credential came from are kept out before the row goes: a block not written removes nothing
    this.core.keepOutNodesOf(this.state.devices.filter((d) => d.id === id || (target.relay_public_key !== undefined && d.relay_public_key === target.relay_public_key)));
    if (!this.core.pc) {
      this.core.tombstone([target], Date.now());
      const key = target.relay_public_key;
      this.core.removals.drop(this.state.devices.filter(d => d === target || (key !== undefined && d.relay_public_key === key && this.core.stale(d))), by);
      return true;
    }
    const key = target.relay_public_key;
    const rows = this.state.devices.filter((d) => d === target || (key !== undefined && d.relay_public_key === key));
    const denied = this.deny(key === undefined ? [] : [key], () => this.core.tombstone([target], Date.now()));
    if (key !== undefined) this.core.removals.dropWaiting([key]);
    const joined = key === undefined ? [] : this.core.joinedRows?.rowsByKey(key) ?? [];
    if (denied !== null) {
      this.keepOut(rows);
      for (const row of joined) this.core.accountRows.closeAccountSessions(row.id);
      throw denied;
    }
    this.dropBeforeWrite(rows, by, { ids: joined.map(row => row.id), reason: "revoke", durableDeny: true });
    return true;
  }

  /** Whether `id` was removed and devices.json did not take it: such a device is no row of the store any more (DeviceStore.has). */
  removalUnsaved(id: string): boolean { return this.state.unsavedRemovals.some(({ ids }) => ids.includes(id)); }

  /** Tries again to write the list without `id`, whose removal devices.json did not take; false for any other id. */
  private saveAgain(id: string): boolean {
    if (!this.removalUnsaved(id)) return false;
    this.core.save();
    this.listLanded();
    return true;
  }

  /** The list just written holds no row of a removal that failed before: those removals are done, and only now told (P8 step 5). */
  private listLanded(): void {
    const landed = this.state.unsavedRemovals.splice(0);
    for (const { ids } of landed) for (const id of ids) this.state.failedRows.delete(id);
    this.settleDenies();
    for (const { gone, by } of landed) for (const device of gone) this.core.removals.announceRemoval(device, by);
  }

  onRevokeAll(listener: () => void): () => void {
    this.state.revokeAllListeners.add(listener);
    return () => { this.state.revokeAllListeners.delete(listener); };
  }

  revokeAll(confirmedBinding?: string): RevokeAllResult {
    this.core.assertWritable();
    // every tailnet node seen so far, and every one a row's credential came from, stays out with them
    const nodes = new Set([...this.core.tailnet?.seenIds() ?? [], ...this.state.devices.flatMap((d) => d.tailnet_nodes ?? [])]);
    this.core.keepOutTailnetNodes([...nodes].map((id) => ({ id })));
    this.core.pc?.refresh();
    // Before the first credential or binding, there are no admitted rows to recover across files.
    // The registry write itself commits the gate closure; if it fails, pending first-pair cookies and codes survive.
    if (this.state.revokeAllIntent !== null && (this.core.rawGated || this.core.pc?.binding() || this.core.joinedRows?.rows().length || this.core.revokeAllPending())) {
      return this.revokeAllInOrder(this.state.revokeAllIntent, confirmedBinding);
    }
    this.core.accountRows.endAccountRows("revoke_all");
    this.core.tombstone(this.state.devices, Date.now());
    const gate = this.state.gateClosedAt ?? this.state.devices[0]?.created_at ?? new Date().toISOString();
    this.core.save([], gate);
    const gone = this.state.devices;
    const revoked = this.state.devices.map((device) => device.id);
    this.state.devices = [];
    this.state.gateClosedAt = gate;
    this.listLanded();
    this.core.pairing.voidPending("revoked");
    this.state.unconfirmedFirstPairs = [];
    // the PC leaves its account with every row (P8, P12); one that could not be written keeps the PC bound, never less
    let unbound: unknown = null;
    let cleared = false;
    try { cleared = this.core.accountRows.clearAccountBinding("revoke_all", "pc", confirmedBinding); }
    catch (error) {
      // the PC fails closed until its account state is written: Revoke all is not reported done (S19)
      unbound = error;
      this.core.pc?.unwritten(error);
      console.error(`[devices] Revoke all could not clear this PC's account: ${error instanceof Error ? error.message : String(error)}`);
    }
    const listeners = [...this.state.revocations.values()];
    this.state.revocations.clear();
    for (const closes of listeners) for (const close of closes) close();
    for (const listener of [...this.state.revokeAllListeners]) listener();
    for (const device of gone) this.core.removals.announceRemoval(device, "pc");
    if (unbound !== null) throw unbound;
    return { removed: revoked, cleared };
  }

  /**
   * P8 step 1, the deny on disk with `gen` raised. One that cannot be written still lets the caller close what it
   * removes, and makes this PC fail closed until a later deny is written; returned, never acknowledged.
   */
  deny(keys: readonly string[], write: () => void, { genFirst = false } = {}): Error | null {
    try {
      if (genFirst) this.core.pc?.raiseGen();
      write();
      if (!genFirst) this.core.pc?.raiseGen();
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
    if (this.state.failedDenies.size === 0 && this.state.failedRows.size === 0 && !this.core.revokeAllPending()) this.state.denyProblem = null;
  }

  /** A deny that did not land: its rows' sessions end and the rows are out for this run; nothing is written (P8). */
  keepOut(rows: readonly StoredDevice[]): void {
    if (this.core.failsClosed) this.core.accountRows.recheckListedSessions();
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
    // read while the account's file still holds them
    const shown = joined?.ids.length ? this.core.accountRows.shownJoined(joined.ids) : [];
    this.state.devices = next;
    this.state.gateClosedAt = gate;
    if (gone.some((d) => this.state.pending?.holders.has(d.id))) this.core.pairing.endPairing(undefined, "revoked");
    if (joined?.ids.length) this.core.joinedRows?.removeRows(joined.ids, joined.reason, id => this.core.accountRows.closeAccountSessions(id), joined.durableDeny);
    for (const device of gone) this.core.accountRows.closeAccountSessions(device.id);
    // the registry write is these rows' own deny when they hold no key (cookie rows): one that fails keeps them out for
    // this run and the PC closed until a list without them lands (P8, S19); a removal is told once it has (P8 step 5)
    // only account rows went: a devices.json that cannot be read is kept for the repair, never written over
    const written = this.core.error === null || gone.length > 0;
    try {
      if (written) this.core.save(next, gate);
      else this.core.listeners.listedChanged();
    } catch (error) {
      const ids = [...gone.map((device) => device.id), ...joined?.ids ?? []];
      for (const id of ids) this.state.failedRows.add(id);
      this.state.unsavedRemovals.push({ gone, ids, by, joined: shown });
      this.state.denyProblem = `A removal could not be written (${error instanceof Error ? error.message : String(error)}): only this PC itself gets in until one is.`;
      throw error;
    }
    // the removal is on disk: those rows' own failures end, and only now is it told (P8 step 5)
    for (const device of gone) this.state.failedRows.delete(device.id);
    if (written) this.listLanded();
    else this.settleDenies();
    for (const device of gone) this.core.removals.announceRemoval(device, by);
  }

  /**
   * Revoke all in P8's order: `revoke-all.json` first, then the gate, the codes, the candidates and every row out of
   * memory with its sessions, then the tombstones, the empty registry and the PC's account. A write that fails is thrown
   * after the closing; the file stays, and the next start finishes the work before serving (T20).
   */
  revokeAllInOrder(intent: RevokeAllIntent, confirmedBinding?: string): RevokeAllResult {
    const unavailable = this.state.waitingForListedRestore || this.core.joinedRows?.blocked() || this.core.joinedRows?.missing();
    if (intent.remainingListedOnly && unavailable && !this.state.devices.length) return { removed: [], cleared: false };
    if (!unavailable) this.resumeRevokeAll();
    const bindingId = confirmedBinding ?? this.core.pc?.binding()?.bind_id ?? null;
    const now = this.core.loading.nextStamp(Date.now());
    // the file names every row it covers, a pending one's too, so it is finished from itself and never from less (T20)
    const gone = this.revokeAllRows();
    const gateWasOpen = !this.core.rawGated;
    // a registry that will not read, or is missing on a PC in an account, may hold listed rows: count it as some, so
    // the intent outlives it. A PC never bound has none
    const unknown = this.state.waitingForListedRestore || this.core.joinedRows?.blocked() || (this.core.joinedRows?.missing() && (this.core.pc?.binding() || intent.listed > 0));
    const listed = unknown ? 1 : this.core.joinedRows?.rows().length ?? 0;
    const admissionCutoff = this.core.pc?.nextAdmission() ?? null;
    const denied = this.deny(gone.flatMap((row) => row.relay_public_key ?? []), () => intent.begin(gone, now, listed, admissionCutoff, bindingId));
    const gate = this.state.gateClosedAt ?? this.state.devices[0]?.created_at ?? now;
    // a file that could not be written holds nothing: the rows stay where the next Revoke all finds them, out of every
    // session meanwhile, and the PC closed (P8, T20)
    if (denied !== null) {
      this.keepOut(gone);
      this.state.gateClosedAt = gate;
      this.core.pairing.voidPending("revoked");
      this.state.unconfirmedFirstPairs = [];
      if (gateWasOpen) this.core.listeners.tellGateClosed();
      throw denied;
    }
    this.state.devices = [];
    this.state.gateClosedAt = gate;
    this.core.pairing.voidPending("revoked");
    this.state.unconfirmedFirstPairs = [];
    const listeners = [...this.state.revocations.values()];
    this.state.revocations.clear();
    for (const closes of listeners) for (const close of closes) close();
    for (const listener of [...this.state.revokeAllListeners]) listener();
    // a gate that was open closes here, whatever the writes below do: what the open LAN let in ends (T3)
    if (gateWasOpen) this.core.listeners.tellGateClosed();
    // its intent is on disk: the removals told, then the writes; any that fails leaves the PC closed until a start
    // finishes it (P8, T20)
    let cleared = false;
    try {
      for (const device of gone) this.core.removals.announceRemoval(device, "pc");
      if (unknown) {
        this.state.waitingForListedRestore = true;
        this.core.tombstone(gone, Date.parse(now));
        this.core.save([], gate);
        this.listLanded();
        const pc = this.core.pc;
        pc?.refresh();
        if (pc && pc.binding()?.bind_id === intent.bindingId) cleared = pc.clear("revoke_all", "pc");
        intent.awaitListed(this.core.joinedRows?.missing() === true);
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
      this.core.pc?.raiseGen();
      this.completeRevokeAll(intent, rows, this.state.gateClosedAt ?? new Date().toISOString());
    })) this.settleDenies();
  }

  /**
   * Finishes a Revoke all that waits for a missing `account-devices.json`, as a person at this PC adds it to an account or
   * pairs a device (DeviceStore.startOver): a PC its account never listed has had none, so none would ever come back. The
   * PC starts a new list, and whatever the old one held stays out. A file put back since is read at the next start.
   * Where the finish fails, the next such press tries it again.
   */
  endListedWait(): void {
    if (this.state.waitingForListedRestore && this.core.joinedRows?.startOver?.()) {
      this.state.waitingForListedRestore = false;
      this.listStarted = true;
    }
    if (!this.listStarted) return;
    this.resumeRevokeAll();
    this.listStarted = false;
  }

  /**
   * The one finisher of a Revoke all, new or resumed: only while the listed registry can show every row the intent
   * covers. One that will not read, or is gone while the intent covered listed rows, keeps the intent (S19, T41).
   */
  completeRevokeAll(intent: RevokeAllIntent, rows: readonly StoredDevice[], gate: string): boolean {
    this.core.assertWritable();
    const blocked = this.core.joinedRows?.blocked();
    if (blocked) throw new Error(blocked);
    if (this.state.waitingForListedRestore || (intent.listed > 0 && this.core.joinedRows?.missing())) {
      this.state.waitingForListedRestore = true;
      throw new Error("account-devices.json is missing while Revoke all covers listed rows: only this PC itself gets in until it is restored.");
    }
    const joined = this.core.joinedRows?.rows().filter(row => intent.covers(row.origin.admit_no)) ?? [];
    this.core.tombstone([...rows, ...joined.map((row) => this.core.joinedAsStored(row))], Date.now());
    if (joined.length) this.core.joinedRows?.removeRows(joined.map(row => row.id), "revoke_all", id => this.core.accountRows.closeAccountSessions(id), true);
    if (intent.remainingListedOnly) return false;
    this.core.save([], gate);
    this.state.devices = [];
    this.state.gateClosedAt = gate;
    // the file goes only once the PC has left its account: a binding that cannot be read keeps it (P12)
    const pc = this.core.pc;
    if (pc?.strict != null) throw new Error(pc.strict);
    let cleared: boolean;
    try { cleared = intent.bindingId !== null && this.core.accountRows.clearAccountBinding("revoke_all", "pc", intent.bindingId); } catch (error) {
      this.core.pc?.unwritten(error, "Revoke all could not clear this PC's account");
      throw error;
    }
    // every row and key it covered is revoked on disk now: their earlier failures end
    for (const row of rows) {
      this.state.failedRows.delete(row.id);
      if (row.relay_public_key !== undefined) this.state.failedDenies.delete(row.relay_public_key);
    }
    this.listLanded();
    return cleared;
  }

  /** The rows a Revoke all covers: those its pending file names, and every row this store holds now (T20). */
  revokeAllRows(): StoredDevice[] {
    let named: StoredDevice[] = [];
    try {
      const doc = JSON.parse(readFileSync(this.core.revokeAllPath, "utf8")) as { rows?: unknown };
      if (Array.isArray(doc.rows)) named = doc.rows.filter((row): row is StoredDevice => typeof row === "object" && row !== null && typeof (row as { id?: unknown }).id === "string");
    } catch { /* no pending file, or one that names no rows: the rows held now */ }
    return [...named.filter((row) => !this.state.devices.some((d) => d.id === row.id)), ...this.state.devices];
  }
}
