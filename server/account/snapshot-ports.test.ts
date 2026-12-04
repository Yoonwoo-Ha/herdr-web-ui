import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey, newRecordId, signSafetyRecord, type BlockRecord, type DeviceLiftRecord } from "../../shared/account-records.ts";
import type { AccountSnapshotPage } from "../../shared/account-snapshot.ts";
import { DeviceStore } from "../devices.ts";
import { AccountOrder } from "./account-order.ts";
import { DeviceJournal, JOURNAL_FILE, JOURNAL_MAX } from "./device-journal.ts";
import { PcAccountState } from "./pc-binding.ts";
import { RemovalEvidence } from "./removal-evidence.ts";
import { SafetyLog } from "./safety-log.ts";
import { snapshotPorts } from "./snapshot-ports.ts";
import { readSnapshot, type PageAnswer } from "./snapshot-read.ts";

const ACCOUNT = "acct_1";
const SERVER = "0123456789abcdef0123456789abcdef";
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

interface Key { keys: CryptoKeyPair; spki: string }
async function key(): Promise<Key> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { keys, spki: await exportAccountKey(keys.publicKey) };
}

function pc(dir = mkdtempSync(join(tmpdir(), "s2-24-ports-")), serverId = SERVER) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const safetyLog = SafetyLog.open(dir);
  const pcAccount = PcAccountState.open(dir);
  const journal = DeviceJournal.open(dir, () => safetyLog.ensureFile());
  const devices = new DeviceStore(dir, null, null, { safety: safetyLog, pc: pcAccount, removals: RemovalEvidence.open(dir, safetyLog), journal });
  const reads: string[] = [];
  const order = AccountOrder.open(dir);
  devices.attachAccountOrder(order);
  const ports = snapshotPorts({ devices, safetyLog, pc: pcAccount, journal, order, serverId: () => serverId, requestRead: () => { reads.push("read"); } });
  return { dir, devices, safetyLog, journal, ports, reads };
}

/** A drive member of the account here, admitted now: each one joins after the ones before it. */
async function member(devices: DeviceStore): Promise<Key & { id: string }> {
  const k = await key();
  const id = devices.pairRelay(devices.startPairing().code, "Phone", k.spki)!.device.id;
  devices.linkAccountKey(id, k.spki, k.spki, ACCOUNT);
  return { ...k, id };
}

const block = (target: string, by: Key, claims = { target_no: 9, signer_no: 1 }): Promise<BlockRecord> =>
  signSafetyRecord({ v: 1, kind: "block", account: ACCOUNT, target, ...claims, signer: by.spki, signed_at: new Date().toISOString(), nonce: newRecordId() }, by.keys.privateKey) as Promise<BlockRecord>;
const lift = (target: string, by: Key): Promise<DeviceLiftRecord> =>
  signSafetyRecord({ v: 1, kind: "lift", account: ACCOUNT, target, signer: by.spki, signer_no: 1, signed_at: new Date().toISOString() }, by.keys.privateKey) as Promise<DeviceLiftRecord>;

let snapshots = 0;
function page(over: Partial<AccountSnapshotPage>): { page: AccountSnapshotPage } {
  snapshots++;
  return { page: { v: 1, snapshot: snapshots.toString(16).padStart(32, "0"), account: ACCOUNT, server_id: SERVER, version: snapshots, methods_version: 0, page: 0, last: true, devices: [], removed: [], blocks: [], lifts: [], freezes: [], ...over } };
}
const read = (ports: ReturnType<typeof pc>["ports"], answer: PageAnswer) => readSnapshot(async () => answer, ports);

describe("S2-24 a whole read applied to this PC's real state (G1, T15, T52, T58)", () => {
  test("T52: a forged block in a snapshot page is not applied and raises nothing", async () => {
    const { devices, safetyLog, ports } = pc();
    const [older, target] = [await member(devices), await member(devices)];
    const good = await block(target.spki, older);
    const forged = { ...good, signature: (await block(older.spki, target)).signature };
    expect(await read(ports, page({ blocks: [forged] }))).toMatchObject({ committed: true, denials: 1 });
    expect(safetyLog.entries()).toHaveLength(0);
    expect(devices.has(target.id)).toBe(true);
  });

  test("G1, P6: restarting preserves the snapshot watermark for this relay identity only", async () => {
    const first = pc();
    await member(first.devices);
    expect(await read(first.ports, page({ version: 9 }))).toMatchObject({ committed: true });
    const reopened = pc(first.dir);
    expect(reopened.devices.accountError).toBeNull();
    expect(await read(reopened.ports, page({ version: 8 }))).toMatchObject({ committed: false, reason: "stale" });
    const rotated = "a".repeat(32);
    expect(await read(pc(first.dir, rotated).ports, page({ version: 1, server_id: rotated }))).toMatchObject({ committed: true });
  });

  test("P14: a refused block earns no credit for a concurrent independent revoke", async () => {
    const { devices, ports } = pc();
    const older = await member(devices);
    const younger = await member(devices);
    const other = await member(devices);
    const refused = await block(older.spki, younger);
    const pending = ports.deny(refused);
    expect(devices.revoke(other.id)).toBe(true);
    expect(await pending).toBe(false);
  });

  test("T58: an unchanged methods version is not announced after retention and restart", async () => {
    const first = pc();
    await member(first.devices);
    expect(await read(first.ports, page({ methods_version: 5 }))).toMatchObject({ committed: true });
    // fill the journal to its limit in one write (as JOURNAL_MAX appends would leave it), then one real append trims
    // the method entry, as retention does
    const path = join(first.dir, JOURNAL_FILE);
    const doc = JSON.parse(readFileSync(path, "utf8")) as { next_seq: number; entries: unknown[] };
    const fillers = Array.from({ length: JOURNAL_MAX }, (_, i) => ({ kind: "merge", how: "merge", key: null, no: null, row: null, label: "Merge", by: null, account: ACCOUNT, seq: doc.next_seq + i, id: i.toString(16).padStart(32, "0"), at: new Date().toISOString() }));
    writeFileSync(path, JSON.stringify({ ...doc, entries: [...doc.entries, ...fillers].slice(-JOURNAL_MAX), next_seq: doc.next_seq + JOURNAL_MAX }));
    pc(first.dir).journal.append({ kind: "merge", how: "merge", key: null, no: null, row: null, label: "Merge", by: null, account: ACCOUNT });
    const again = pc(first.dir);
    expect(again.journal.entries().some((entry) => entry.kind === "method")).toBe(false);
    expect(await read(again.ports, page({ methods_version: 5 }))).toMatchObject({ committed: true });
    expect(again.journal.entries().filter((entry) => entry.kind === "method")).toHaveLength(0);
    expect(await read(again.ports, page({ methods_version: 6 }))).toMatchObject({ committed: true });
    expect(again.journal.entries().filter((entry) => entry.kind === "method")).toHaveLength(1);
  });

  test("T58: a committed methods version change is journalled once", async () => {
    const { devices, journal, ports } = pc();
    await member(devices);
    const methods = () => journal.entries().filter((entry) => entry.kind === "method").length;
    await read(ports, page({ methods_version: 2 }));
    await read(ports, page({ methods_version: 2 }));
    expect(methods()).toBe(1);
    await read(ports, page({ methods_version: 3 }));
    expect(methods()).toBe(2);
  });

  test("G1: a snapshot older than the last one applied is refused", async () => {
    const { devices, ports } = pc();
    await member(devices);
    const newer = page({});
    const older = page({});
    older.page = { ...older.page, version: 1 };
    newer.page = { ...newer.page, version: 5 };
    expect(await read(ports, newer)).toMatchObject({ committed: true });
    expect(await read(ports, older)).toEqual({ committed: false, reason: "stale", denials: 0 });
  });

  test("P6, P14, T52: a conflict on the second lift leaves neither append and the old watermark on disk", async () => {
    const first = pc();
    const signer = await member(first.devices);
    expect(await read(first.ports, page({ version: 1 }))).toMatchObject({ committed: true });
    const a = await lift("a".repeat(64), signer);
    const b = await lift("b".repeat(64), signer);
    // The log already has different bytes for b's id. This is a refusal at append, not a page parse failure.
    expect(first.safetyLog.append({ got: "snapshot", cause: "snapshot", record: { ...b, signature: a.signature } }).outcome).toBe("applied");
    const snapshot = page({ version: 2, lifts: [a, b] }).page;
    expect(() => first.ports.commit({ snapshot, lifts: snapshot.lifts })).toThrow("conflict");
    const reopened = pc(first.dir);
    expect(reopened.ports.lastVersion()).toBe(1);
    expect(reopened.safetyLog.receipt(a.id)).toBeNull();
    expect(reopened.safetyLog.entries().map(({ record }) => record.signature)).toEqual([a.signature]);
  });

  test("P21, G1: renumbering a pinned key refuses and journals the read without moving its watermark", async () => {
    const { devices, ports, journal } = pc();
    const signer = await member(devices);
    const row = { key: signer.spki, no: 2, eligible: false, label: "Phone" };
    expect(await read(ports, page({ version: 10, devices: [row] }))).toMatchObject({ committed: true });
    expect(await read(ports, page({ version: 11, removed: [{ key: row.key, no: 3 }] }))).toMatchObject({ committed: false });
    expect(ports.lastVersion()).toBe(10);
    expect(journal.entries().at(-1)).toMatchObject({ key: row.key, how: "order_conflict" });
  });

});
