import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { AccountSnapshotError, parseAccountDevicesFile, type AccountJoinedRow, type AccountSnapshot, type AdmissionOrigin } from "../../../packages/protocol/account-snapshot.ts";
import { isJsonObject } from "../platform/http.ts";

export type DropReason = "list" | "revoke_all" | "identity_reset" | "remove" | "block" | "revoke" | "expired" | "catching_up" | "promoted";

/**
 * What Track A's deny path (DeviceStore.attachAccountRows, set only while Step 2 is on) asks of the
 * account-joined rows: they are target and signer candidates of blocks, removes and Revokes like devices.json rows.
 * Removal detaches the whole batch before notifying session owners (P8 step 3).
 */
export interface AccountRowSource {
  /** Why `account-devices.json` cannot be used. A file that will not read is never empty (S19, T41). */
  blocked(): string | null;
  /** No `account-devices.json` on disk: no listed row is known here, which is not proof that none was. */
  missing(): boolean;
  /** Writes the list this PC holds now, where its file is gone: from here it is the one there is. */
  /** Starts a new, empty list where the file is gone: false where one is there, which stays as it is. */
  startOver?(): boolean;
  /** The account of the rows on disk, which can be the previous binding during a move. */
  account?(): string | null;
  observedRemoval?(key: string): string | undefined;
  rememberRemoved?(list: ListCommit): void;
  /** The day any PC of the account last used `key`, as the newest whole read said; null when it named none. */
  accountUsedDay?(key: string): string | null;
  rows(): readonly AccountRow[];
  /** Reset the cursor when the PC leaves its binding; a later add starts a new snapshot history. */
  forgetBinding?(): void;
  row(id: string): AccountRow | null;
  rename(id: string, label: string): AccountRow | null;
  rowsByKey(key: string): readonly AccountRow[];
  /** Whether row `id` stands as admitted here, read only: not expired, and out of its hold only through the admission guard. */
  standing(id: string): boolean;
  access(id: string): AccessAnswer;
  removeRows(ids: readonly string[], reason: DropReason, close?: (id: string) => void, durableDeny?: true): void;
  /** Authenticated use of the row on this PC (P9): a proved sign-in, or a request of its session. */
  seen(id: string): void;
}

export type AccountRow = AccountJoinedRow;

/** A whole read's list, as S2-24's commit hands it over. */
export type ListCommit = Pick<AccountSnapshot, "account" | "snapshot" | "version" | "devices" | "removed">;

export type AccessAnswer = { readonly ok: true } | { readonly refused: "join_hold"; readonly seconds: number | null } | { readonly refused: "admission" | "not_listed" | "expired" | "catching_up" };

export interface AccountRowPorts {
  closeSessions(rowId: string, reason: DropReason): void;
  /** P2: a key a devices.json row holds stays there. */
  heldByDevicesJson(key: string): boolean;
  /** Standing guards apply both to a new row and to release of an existing hold. */
  admits(key: string, account: string): boolean;
  now(): number;
  /**
   * Numbers one admission on this PC and returns its origin (PcAccountState.admit in pc-binding.ts, P12, P22): its
   * `admit_no` is the age every PC decision compares.
   */
  admitOrigin(at: number): AdmissionOrigin;
}

/** The file in memory: `account` and `snapshot` are null only in the cleared state, which holds no rows. */
export interface DevicesFile {
  account: string | null;
  snapshot: string | null;
  version: number;
  devices: AccountRow[];
  removed?: ListCommit["removed"] | undefined;
}

export const CLEARED: DevicesFile = { account: null, snapshot: null, version: 1, devices: [] };

export function parseAccountDevicesForIdentity(value: unknown, serverId: string) {
  const foreign = isJsonObject(value) && value.server_id !== serverId;
  // Still validate a foreign file: normal startup only clears a valid registry.
  return { file: parseAccountDevicesFile(value), foreign };
}

export function loadAccountDevices(path: string, serverId: string): { file: DevicesFile; error: string | null; foreign?: true; legacy?: true } {
  let value: unknown;
  try {
    if (!lstatSync(path).isFile()) throw new Error("Not a regular cache file");
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!fstatSync(fd).isFile()) throw new Error("Not a regular cache file");
      value = JSON.parse(readFileSync(fd, "utf8"));
    } finally { closeSync(fd); }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if ("code" in error && error.code === "ENOENT") return { file: CLEARED, error: null };
    return { file: CLEARED, error: `Cannot read ${path}: account-joined devices are refused until it is restored or fixed.` };
  }
  try {
    const { file, foreign } = parseAccountDevicesForIdentity(value, serverId);
    // rows admitted under another relay identity name another PC: none of them is a row here
    return { file: { account: file.account, snapshot: file.snapshot, version: file.version, removed: file.removed, devices: [...file.devices] }, error: null,
      ...(foreign ? { foreign: true } : {}), ...(file.v === 1 ? { legacy: true } : {}) };
  } catch (error) {
    if (!(error instanceof AccountSnapshotError)) throw error;
    return { file: CLEARED, error: `${path} is not an account devices file (${error.message}): account-joined devices are refused until it is fixed.` };
  }
}
