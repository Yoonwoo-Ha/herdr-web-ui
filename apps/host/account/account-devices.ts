/** The last complete account device list for one relay identity. */
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { accountDeviceId } from "../../../packages/crypto/account-records.ts";
import { accountLabel } from "../../../packages/protocol/account-asker.ts";
import type { SnapshotDevice, UsedReport } from "../../../packages/protocol/account-snapshot.ts";
import { writeAbsentPrivateState, writePrivateState } from "../platform/private-state.ts";
import { CLEARED, loadAccountDevices, type DevicesFile, type AccountRow, type AccountRowPorts, type AccountRowSource, type AccessAnswer, type DropReason, type ListCommit } from "./account-device-state.ts";
export type { AccountRow, AccountRowPorts, AccountRowSource, AccessAnswer, DropReason, ListCommit } from "./account-device-state.ts";

export const ACCOUNT_DEVICES_FILE = "account-devices.json";

const iso = (at: number): string => new Date(at).toISOString();
const dayOf = (at: number): string => iso(at).slice(0, 10);

export class AccountDeviceStore implements AccountRowSource {
  readonly error: string | null;
  private readonly path: string;
  private file: DevicesFile;
  private legacy: boolean;
  /**
   * The day any PC of the account last used each key, as the newest whole read gave it: shown, never trusted, and kept
   * in memory only (account-devices.json holds no such field, which an older Ovis reading the file would refuse), so
   * after a start it waits for the first read.
   */
  private accountDays = new Map<string, string>();
  constructor(stateDir: string, private readonly serverId: string, private readonly ports: AccountRowPorts) {
    this.path = join(stateDir, ACCOUNT_DEVICES_FILE);
    const { file, error, foreign, legacy } = loadAccountDevices(this.path, serverId);
    this.legacy = legacy === true;
    this.file = foreign ? CLEARED : { ...file, devices: file.devices.filter(row => !ports.heldByDevicesJson(row.key)) };
    this.error = error;
    if (this.error === null && (foreign || this.file.devices.length !== file.devices.length)) this.write(this.file);

  }

  blocked(): string | null { return this.error; }

  missing(): boolean { return !existsSync(this.path); }

  startOver(): boolean {
    if (this.error !== null || !this.missing()) return false;
    try { this.write(this.file, false, writeAbsentPrivateState); }
    catch (error) {
      // one put back while the new list was written stays, and is read at the next start
      if (this.missing()) throw error;
      return false;
    }
    return true;
  }

  account(): string | null { return this.file.account; }

  observedRemoval(key: string): string | undefined {
    const entry = this.file.removed?.find(row => row.key === key);
    return entry ? `${this.file.account}:${entry.no}` : undefined;
  }

  rememberRemoved(list: ListCommit): void {
    if (this.file.account === list.account && list.removed.length) this.write({ ...this.file, removed: this.removalsThrough(list) });
  }

  private removalsThrough(list: ListCommit): ListCommit["removed"] {
    const seen = new Map((this.file.account === list.account ? this.file.removed : [])?.map(row => [row.key, row]));
    for (const row of list.removed) if ((seen.get(row.key)?.no ?? 0) < row.no) seen.set(row.key, row);
    return [...seen.values()];
  }

  accountUsedDay(key: string): string | null { return this.accountDays.get(key) ?? null; }

  lastVersion(account: string | null): number | null { return account !== null && this.file.account === account ? this.file.version : null; }

  rows(): readonly AccountRow[] { return this.error === null ? this.file.devices : []; }

  row(id: string): AccountRow | null {
    return this.rows().find((row) => row.id === id) ?? null;
  }

  rename(id: string, label: string): AccountRow | null {
    const row = this.row(id);
    if (!row) return null;
    const renamed = { ...row, label: accountLabel(label) || "Device" };
    this.write({ ...this.file, devices: this.file.devices.map(candidate => candidate === row ? renamed : candidate) });
    return renamed;
  }

  rowsByKey(key: string): readonly AccountRow[] {
    return this.rows().filter((row) => row.key === key);
  }

  standing(id: string): boolean {
    return this.row(id)?.state === "live";
  }

  removeRows(ids: readonly string[], reason: DropReason, close?: (id: string) => void, durableDeny?: true): void {
    this.usable();
    this.persistDrops(this.file.devices.filter(row => ids.includes(row.id)), reason, close, durableDeny);
  }

  live(id: string): boolean {
    return this.rows().some((row) => row.id === id && row.state === "live");
  }

  /** Only a committed list grants this credential. Its age is not a denial. */
  access(id: string): AccessAnswer {
    return this.standing(id) ? { ok: true } : { refused: "not_listed" };
  }

  /** Authenticated use of row `id` on this PC (a proved sign-in, or a request on its open session), at most once a day. */
  seen(id: string): void {
    const today = dayOf(this.ports.now());
    const row = this.rows().find((candidate) => candidate.id === id && candidate.state === "live");
    if (!row || row.last_signin_day === today) return;
    this.write({ ...this.file, devices: this.file.devices.map((candidate) => candidate.id === id ? { ...candidate, last_signin_day: today } : candidate) });
  }

  /** P9: the days this PC saw each row used, for page 0 of the next read; an admission alone is no use. */
  usedReport(): UsedReport {
    return this.rows().flatMap((row) => row.state !== "expired" && row.last_signin_day !== null ? [{ key: row.key, day: row.last_signin_day }] : []);
  }

  /**
   * Applies a whole read's list: drops what it no longer names, then admits what it newly names and the guards let in.
   */
  commitList(list: ListCommit): { admitted: string[]; dropped: string[] } {
    this.usable();
    this.accountDays = new Map(list.devices.flatMap(entry => entry.last_used_day === undefined ? [] : [[entry.key, entry.last_used_day] as const]));
    const removed = new Set(list.removed.map(entry => entry.key));
    const eligible = list.devices.filter(entry => entry.eligible && !removed.has(entry.key)
      && !this.ports.heldByDevicesJson(entry.key) && this.ports.admits(entry.key, list.account));
    const keys = new Set(eligible.map(entry => entry.key));
    const leaving = this.file.devices.filter(row => this.file.account !== list.account || !keys.has(row.key));
    const dropped = this.persistDrops(leaving, "list", this.ports.closeSessions);
    const retained = this.file.devices.map(row => {
      if (row.state === "live") return row;
      const { approval: _approval, ...rest } = row;
      return { ...rest, state: "live" as const, hold_until: null };
    });
    const present = new Set(retained.map(row => row.key));
    // A mailbox remove may already have cut a row from this version. Re-reading identical service state cannot restore it.
    const unchangedVersion = !this.legacy && this.file.account === list.account && this.file.snapshot !== null && this.file.version === list.version;
    const added = unchangedVersion ? [] : eligible.filter(entry => !present.has(entry.key));
    const rows = added.map(entry => this.newRow(entry));
    const devices = [...retained, ...rows];
    this.write({ account: list.account, version: list.version, snapshot: list.snapshot, devices, removed: this.removalsThrough(list) }, true);
    this.legacy = false;
    return { admitted: added.map(entry => entry.key), dropped };
  }

  /** The PC's account was cleared or its relay identity reset (T44): every account-joined row goes. */
  clear(reason: Exclude<DropReason, "list">): void {
    this.usable();
    this.persistDrops(this.file.devices, reason, this.ports.closeSessions);
    this.write({ ...CLEARED });
  }

  private newRow(entry: SnapshotDevice): AccountRow {
    const origin = this.ports.admitOrigin(this.ports.now());
    const id = accountDeviceId(this.serverId, entry.key);
    return { id, key: entry.key, no: entry.no, label: entry.label,
      origin, confirmed_at: origin.at, last_signin_day: null, state: "live", hold_until: null };
  }

  /** A restart can only recover the narrowed cache. If replacement fails, invalidate the stale file. */
  private persistDrops(rows: readonly AccountRow[], reason: DropReason, close?: AccountRowPorts["closeSessions"], durableDeny?: true): string[] {
    if (!rows.length) return [];
    const ids = new Set(rows.map(row => row.id));
    try { this.write({ ...this.file, devices: this.file.devices.filter(row => !ids.has(row.id)) }); }
    catch (error) {
      // Revoke/revoke-all and signed removals have their own durable deny. Their recovery needs the old row IDs.
      try { if (!durableDeny && existsSync(this.path)) unlinkSync(this.path); }
      finally { this.detach(rows, reason, close); }
      throw error;
    }
    return this.detach(rows, reason, close);
  }

  private detach(rows: readonly AccountRow[], reason: DropReason, close?: AccountRowPorts["closeSessions"]): string[] {
    if (rows.length === 0) return [];
    const ids = new Set(rows.map(row => row.id));
    this.file = { ...this.file, devices: this.file.devices.filter(row => !ids.has(row.id)) };
    for (const row of rows) close?.(row.id, reason);
    return rows.map(row => row.key);
  }

  private usable(): void {
    if (this.error !== null) throw new Error(this.error);
  }

  private write(next: DevicesFile, complete = false, save: typeof writePrivateState = writePrivateState): void {
    // A pre-upgrade hold or expired row is not evidence of current eligibility. Keep its state until a whole read replaces it.
    if ((this.legacy && !complete) || next.devices.some(row => row.state !== "live")) save(this.path, { v: 1, server_id: this.serverId, ...next });
    else save(this.path, { v: 2, server_id: this.serverId, ...next,
      devices: next.devices.map(({ state: _state, hold_until: _until, approval: _approval, ...row }) => row) });
    this.file = next;
  }
}
