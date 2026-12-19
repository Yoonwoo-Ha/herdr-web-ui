/** One-time transition from the PC's old account policy to a snapshot cache plus local Revokes. */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseAccountDevicesFile } from "../../../packages/protocol/account-snapshot.ts";
import { isAccountKeyEncoding, isIsoTime } from "../../../packages/crypto/account-records.ts";
import { pairedAfterRemoval, parseTombstones, readDeviceRegistry, type AccountTombstone } from "../services/access/device-registry.ts";
import { isJsonObject } from "../platform/http.ts";
import { privateStateRefusal, writePrivateState } from "../platform/private-state.ts";
import { realStateDirectory } from "../platform/state-folder.ts";

// Keep this conversion until a release after 0.5.16 is the floor every updater passes through: a 0.5.7-0.5.15 PC jumps to the newest tag and must keep its local Revokes.
const RETIRED = ["account-log.json", "account-log-overflowed.json", "account-order.json", "account-held.json",
  "account-enrolling.json", "account-removed.json", "device-journal.json", "account-handed-lifts.json", "account-approval.json", "restamp.json", "restamp-rollback.json",
  "restamp-participant.json", "restamp-folder-id.json", "restamp-done.json", "restamp-refused.json"];

/** A row drop an older release recorded in `account-removed.json`: the admission of the row it ended, and why. */
interface RowDrop { readonly row: string; readonly admit_no: number; readonly how: "remove" | "block" | "revoke" | "revoke_all"; readonly journalled?: number }

function isRowDrop(value: unknown): value is RowDrop {
  return typeof value === "object" && value !== null &&
    "row" in value && typeof value.row === "string" &&
    "admit_no" in value && typeof value.admit_no === "number" && Number.isSafeInteger(value.admit_no) && value.admit_no > 0 &&
    "how" in value && (value.how === "remove" || value.how === "block" || value.how === "revoke" || value.how === "revoke_all") &&
    (!("journalled" in value) || (typeof value.journalled === "number" && Number.isSafeInteger(value.journalled) && value.journalled > 0));
}

/** Removals an older release kept per marker of `account-removed.json`, before it cut the rest off. */
const MARKER_REMOVALS_MAX = 8;

interface Removal { readonly id: string; readonly over: readonly string[]; readonly tomb: string; readonly at: string; readonly records?: readonly unknown[]; readonly tailnet_nodes?: readonly string[] }
interface Marker { readonly key: string; readonly account: string; readonly removals: readonly Removal[] }
interface Revoke { readonly id: string; readonly key: string; readonly account: string | null; readonly at: string; readonly untrusted_time?: true; readonly legacy_time?: true }
interface Unrevoke { readonly id: string; readonly revoke: string; readonly at: string; readonly by: string }
/** An older release's `account-removed.json`: account removals by (key, account), and this PC's Revokes apart. */
interface RemovalEvidence { v: 1; markers: Marker[]; revokes: Revoke[]; unrevokes: Unrevoke[]; row_drops?: readonly RowDrop[] }

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** The removal evidence `value` holds, or null when it is not an older release's form of it. */
function parseEvidence(value: unknown): RemovalEvidence | null {
  if (typeof value !== "object" || value === null) return null;
  const doc = value as Partial<RemovalEvidence>;
  if (doc.v !== 1 || !Array.isArray(doc.markers) || !Array.isArray(doc.revokes) || !Array.isArray(doc.unrevokes)) return null;
  if (doc.row_drops !== undefined && !(Array.isArray(doc.row_drops) && doc.row_drops.every(isRowDrop))) return null;
  const removalOk = (r: Removal) => typeof r === "object" && r !== null && typeof r.id === "string" && isStrings(r.over) && typeof r.tomb === "string" && typeof r.at === "string" && (r.records === undefined || Array.isArray(r.records)) && (r.tailnet_nodes === undefined || isStrings(r.tailnet_nodes));
  if (!doc.markers.every((m) => typeof m === "object" && m !== null && typeof m.key === "string" && typeof m.account === "string" && Array.isArray(m.removals) && m.removals.every(removalOk))) return null;
  if (!doc.revokes.every((r) => typeof r === "object" && r !== null && typeof r.id === "string" && typeof r.key === "string" && (r.account === null || typeof r.account === "string") && typeof r.at === "string" && (r.untrusted_time === undefined || (r.untrusted_time === true && isIsoTime(r.at))) && (r.legacy_time === undefined || r.legacy_time === true))) return null;
  if (!doc.unrevokes.every((u) => typeof u === "object" && u !== null && typeof u.id === "string" && typeof u.revoke === "string" && typeof u.at === "string" && typeof u.by === "string")) return null;
  return doc as RemovalEvidence;
}

/**
 * Whether a removal or tombstone was made by blocks ("Not me") alone: every record it carries is a block. One that also
 * carries a signed `remove`, none at all, or as many as an older Ovis kept before cutting the rest off (one cut off may
 * have been a remove), is an account removal and still stands.
 */
export function blockMade(records: readonly unknown[] | undefined): boolean {
  return records !== undefined && records.length > 0 && records.length < MARKER_REMOVALS_MAX
    && records.every(record => typeof record === "object" && record !== null && "kind" in record && record.kind === "block");
}

/** The id of a local Revoke, the same whether it is made here or read back from a tombstone (P13). */
export function localRevokeId(key: string, account: string, at: string): string {
  return createHash("sha256").update(`${key}\n${account}\n${at}`).digest("hex").slice(0, 32);
}

function regular(dir: string, name: string): boolean {
  if (!realStateDirectory(dir)) throw new Error(`Not a real state directory: ${dir}`);
  const entry = lstatSync(join(dir, name), { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isFile()) throw new Error(`Not a regular state file: ${name}`);
  return true;
}

function saved(dir: string, name: string): unknown {
  const path = join(dir, name);
  if (!regular(dir, name)) return undefined;
  const unsafe = privateStateRefusal(path, process.platform, process.getuid?.(), false);
  if (unsafe !== null) throw new Error(unsafe);
  const text = readFileSync(path, "utf8");
  try { return JSON.parse(text); }
  catch (error) { throw new SyntaxError(`Invalid JSON in ${name}`, { cause: error }); }
}

function previousJournal(dir: string): unknown {
  try { return saved(dir, "device-journal.json"); }
  catch { return undefined; } // A retired activity log is not an admission store.
}

function tombs(doc: unknown, name = "account-tombstones.json"): AccountTombstone[] {
  if (doc === undefined) return [];
  const rows = parseTombstones(doc);
  if (rows === null || rows.some(row => row.record_id === "local" && !isAccountKeyEncoding(row.key))) throw new Error(`Cannot migrate this PC's local Revokes: cannot read ${name}`);
  return rows;
}

function restored(doc: unknown): Set<string> {
  if (!isJsonObject(doc) || doc.restored === undefined) return new Set();
  if (!Array.isArray(doc.restored) || !doc.restored.every(id => typeof id === "string" && /^[0-9a-f]{32}$/.test(id))) throw new Error("Cannot read the PC's re-pairing history");
  return new Set(doc.restored);
}

const stamp = (row: AccountTombstone) => localRevokeId(row.key, row.account, row.removed_at);

/** Forget only the exact Revokes that a re-pair on this PC observed, not a new Revoke in its sibling. */
export function saveLocalRevokes(dir: string, rows: readonly AccountTombstone[], repaired?: string): void {
  const prev = saved(dir, "account-tombstones.json");
  const ended = restored(prev);
  if (repaired !== undefined) for (const row of tombs(prev)) if (row.key === repaired && row.record_id === "local") ended.add(stamp(row));
  writePrivateState(join(dir, "account-tombstones.json"), { v: 2, tombstones: rows, restored: [...ended] });
}

/** This is independent of devices.json: even a damaged sibling registry must not mask a sound local Revoke. */
export function mergeLocalRevokes(active: string, sibling: string, { migrationDeferred }: { migrationDeferred: boolean }): string | null {
  try {
    const mine = saved(active, "account-tombstones.json"), other = saved(sibling, "account-tombstones.json");
    const ended = new Set([...restored(mine), ...restored(other)]);
    const rows = new Map<string, AccountTombstone>();
    const own = tombs(mine);
    for (const row of [...own, ...tombs(other)]) {
      if (row.record_id !== "local") continue;
      const id = stamp(row);
      if (!ended.has(id)) rows.set(id, row);
    }
    if (rows.size || ended.size) {
      // Version 2 marks legacy cleanup complete. Keep its inputs and leave the marker unset until
      // the counter is repaired, even if this folder has never written a tombstone file before.
      const legacy = migrationDeferred && !(isJsonObject(mine) && mine.v === 2);
      const pending = legacy ? own.filter(row => row.record_id !== "local") : [];
      writePrivateState(join(active, "account-tombstones.json"), { v: legacy ? 1 : 2, tombstones: [...pending, ...rows.values()], restored: [...ended] });
    }
    return null;
  } catch (error) { return `Cannot merge local Revokes: ${error instanceof Error ? error.message : String(error)}`; }
}

function cleanup(dir: string, preserveEvidence = false): void {
  for (const name of RETIRED) {
    if (preserveEvidence && name === "account-removed.json") continue;
    try { if (regular(dir, name)) rmSync(join(dir, name)); } catch { /* The running server never reads retired files. */ }
  }
}

/** Never delete the sole copy of a local revocation. On failure the caller can start, but not grant from this folder. */
export function migrateAccountState(dir: string): string | null {
  try {
    if (!realStateDirectory(dir)) throw new Error(`Not a real state directory: ${dir}`);
    if (!["account-tombstones.json", "account-tombstones.pending.json", "account-devices.json", ...RETIRED].some(name => existsSync(join(dir, name)))) return null;
    const canonical = saved(dir, "account-tombstones.json");
    const migrated = isJsonObject(canonical) && canonical.v === 2;
    const pending = saved(dir, "account-tombstones.pending.json");
    if (migrated && pending === undefined && !existsSync(join(dir, "account-removed.json"))
      && tombs(canonical).every(row => row.record_id !== "local" || isIsoTime(row.removed_at))) {
      cleanup(dir); return null;
    }
    const projected = [...tombs(canonical), ...tombs(pending, "account-tombstones.pending.json")];
    let old: unknown;
    let preserveEvidence = false;
    try { old = saved(dir, "account-removed.json"); }
    catch (error) {
      // Do not consume a corrupt or nonregular rollback file. The current, validated local deny store is authoritative.
      // Without a converted deny store we cannot establish which local Revokes the old file held.
      if (!migrated) throw error;
      preserveEvidence = true;
    }
    const evidence = old === undefined ? undefined : parseEvidence(old);
    const localHistory = isJsonObject(old) && (old.revokes !== undefined || old.unrevokes !== undefined)
      ? parseEvidence({ v: 1, markers: [], revokes: old.revokes, unrevokes: old.unrevokes }) : undefined;
    // A malformed policy file with *local revocation entries* must not be discarded without converting them.
    if (localHistory === null) {
      throw new Error("Cannot read the previous local Revoke records");
    }
    const ended = new Set([...restored(canonical), ...(localHistory?.unrevokes.map(entry => entry.revoke) ?? [])]);
    const local = new Map<string, AccountTombstone>();
    const removed = new Map<string, Set<string>>();
    const remove = (account: string, key: string) => { const keys = removed.get(account) ?? new Set<string>(); keys.add(key); removed.set(account, keys); };
    for (const item of projected) {
      if (item.record_id === "local") {
        if (!ended.has(localRevokeId(item.key, item.account, item.removed_at))) local.set(item.key, isIsoTime(item.removed_at) ? item : { ...item, removed_at: new Date().toISOString() });
      } else if (!blockMade(item.records)) remove(item.account, item.key);
    }
    // An account tombstone shadowed the PC's local one. The latter still stands until a re-pair names that Revoke.
    for (const record of localHistory?.revokes ?? []) if (!ended.has(record.id)) {
      if (!isAccountKeyEncoding(record.key)) throw new Error("Cannot identify a key revoked on this PC");
      local.set(record.key, { key: record.key, account: record.account ?? "", record_id: "local", removed_at: isIsoTime(record.at) ? record.at : new Date().toISOString() });
    }
    for (const marker of evidence?.markers ?? []) if (marker.removals.some(item => !blockMade(item.records))) remove(marker.account, marker.key);
    // A damaged old journal cannot confer account access. Its terminal row removals are only relevant to old paired rows.
    const journal = migrated ? undefined : previousJournal(dir);
    const last = new Map<string, string>();
    if (isJsonObject(journal) && Array.isArray(journal.entries)) for (const entry of journal.entries) {
      if (isJsonObject(entry) && typeof entry.row === "string" && typeof entry.kind === "string") last.set(entry.row, entry.kind);
    }
    const endedRow = (id: string) => last.get(id) === "remove" || last.get(id) === "drop";
    regular(dir, "devices.json");
    const registry = readDeviceRegistry(join(dir, "devices.json"), false);
    if (registry.kind === "bad" && [...last.values()].some(kind => kind === "remove" || kind === "drop")) {
      throw new Error("Cannot finish a journalled local removal until devices.json is readable");
    }
    if (registry.kind === "ok") {
      const devices = registry.devices.filter(row => {
        if (endedRow(row.id)) return false;
        const key = row.relay_public_key;
        if (!key) return true;
        if (local.has(key)) return false;
        if (!row.account || !removed.get(row.account)?.has(key)) return true;
        const entries = projected.filter(entry => entry.account === row.account && entry.key === key && entry.record_id !== "local");
        return entries.length > 0 && entries.every(entry => entry.records?.length && entry.records.every(record =>
          isJsonObject(record) && record.kind === "remove" && record.key === key && record.account === row.account
          && typeof record.issued_at === "string" && pairedAfterRemoval(row, record.issued_at)));
      });
      if (devices.length !== registry.devices.length) writePrivateState(join(dir, "devices.json"), {
        gate_closed_at: registry.gateClosedAt ?? registry.devices[0]?.created_at ?? new Date().toISOString(), devices,
        ...(registry.placeholder ? { placeholder: true } : {}),
      });
    }
    const cache = saved(dir, "account-devices.json");
    if (cache !== undefined) {
      const file = parseAccountDevicesFile(cache);
      const devices = file.devices.filter(row => row.state === "live" && !endedRow(row.id) && !local.has(row.key)
        && !(file.account && removed.get(file.account)?.has(row.key)));
      const awaiting = file.devices.some(row => row.state !== "live");
      // An incomplete Revoke all still needs the original identifiers, even for an old held/expired row.
      if (existsSync(join(dir, "revoke-all.json"))) {
        // A signed remove is written before the cache replacement. A later Revoke all did not include that detached key.
        const prior = new Set(tombs(pending).filter(row => row.record_id !== "local" && row.account === file.account).map(row => row.key));
        if (file.devices.some(row => prior.has(row.key))) writePrivateState(join(dir, "account-devices.json"), { ...file, v: 1,
          devices: file.devices.filter(row => !prior.has(row.key)) });
      } else {
        if (file.v === 1 || awaiting || devices.length !== file.devices.length) {
          // Do not turn a legacy held row into an offline credential. A complete read of the same service version may grant it.
          writePrivateState(join(dir, "account-devices.json"), { ...file, v: 1,
            devices: file.devices.filter(row => !endedRow(row.id) && !local.has(row.key) && !(file.account && removed.get(file.account)?.has(row.key))) });
        } else writePrivateState(join(dir, "account-devices.json"), { ...file, v: 2,
          devices: devices.map(({ state: _s, hold_until: _h, approval: _a, ...row }) => row) });
      }
    }
    // Last durable write is the migration marker. Undeletable legacy evidence cannot recreate a cleared Revoke later.
    writePrivateState(join(dir, "account-tombstones.json"), { v: 2, tombstones: [...local.values()], restored: [...new Set([...ended, ...restored(canonical)])] });
    if (pending !== undefined) rmSync(join(dir, "account-tombstones.pending.json"), { force: true });
    cleanup(dir, preserveEvidence);
    return null;
  } catch (error) {
    return `Local Revoke migration in ${dir} did not finish: ${error instanceof Error ? error.message : String(error)}`;
  }
}
