import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey, newRecordId, signAccountRecord, signSafetyRecord, type BlockRecord, type SafetyRecord } from "../../shared/account-records.ts";
import { DeviceStore } from "../devices.ts";
import { loadRelayIdentity } from "../relay/identity.ts";
import { DeviceJournal } from "./device-journal.ts";
import { AccountHolds } from "./holds.ts";
import { AccountMailbox } from "./mailbox.ts";
import { PcAccountState } from "./pc-binding.ts";
import { ADMISSION_FILE } from "./admission-order.ts";
import { applyAccountRecords, applyEnrollment } from "./records.ts";
import { RemovalEvidence } from "./removal-evidence.ts";
import { pcRecordId, SAFETY_LOG_FILE, SafetyLog } from "./safety-log.ts";

const ACCOUNT = "acct_1";
const SERVER = "0123456789abcdef0123456789abcdef";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Key { keys: CryptoKeyPair; spki: string }
async function key(): Promise<Key> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { keys, spki: await exportAccountKey(keys.publicKey) };
}

function open(dir: string) {
  const log = SafetyLog.open(dir);
  return { log, devices: new DeviceStore(dir, null, null, { safety: log, pc: PcAccountState.open(dir), removals: RemovalEvidence.open(dir, log), journal: DeviceJournal.open(dir, () => log.ensureFile()) }) };
}
function pc() {
  const dir = mkdtempSync(join(tmpdir(), "ovis-block-signer-"));
  dirs.push(dir);
  return { dir, ...open(dir) };
}

async function paired(devices: DeviceStore): Promise<Key & { id: string }> {
  const k = await key();
  const pairing = devices.pairRelay(devices.startPairing().code, "Phone", k.spki);
  if (pairing === null) throw new Error("Fixture pairing was refused");
  return { ...k, id: pairing.device.id };
}

async function member(devices: DeviceStore): Promise<Key & { id: string }> {
  const k = await paired(devices);
  devices.linkAccountKey(k.id, k.spki, k.spki, ACCOUNT);
  return k;
}

const block = (target: string, by: Key): Promise<BlockRecord> =>
  signSafetyRecord({ v: 1, kind: "block", account: ACCOUNT, target, target_no: 9, signer: by.spki, signer_no: 1, signed_at: new Date().toISOString(), nonce: newRecordId() }, by.keys.privateKey) as Promise<BlockRecord>;
const lift = (blockId: string, by: Key): Promise<SafetyRecord> =>
  signSafetyRecord({ v: 1, kind: "lift", account: ACCOUNT, target: blockId, signer: by.spki, signer_no: 1, signed_at: new Date().toISOString() }, by.keys.privateKey);

const remove = (target: string, by: Key) =>
  signAccountRecord({ v: 1, kind: "remove", account: ACCOUNT, key: target, issued_at: new Date().toISOString(), id: newRecordId(), signer: by.spki }, by.keys.privateKey);


describe("a block holds only while its signer is a member here (P16, P19, T73)", () => {
  test("T17: only an authorized waiting remove can hold a key and a full queue cannot gate the list", async () => {
    const { dir, devices } = pc();
    await member(devices);
    const [k, own, stranger] = [await key(), await key(), await key()];
    // a remove of another key from a signer that is no member here, and one a key signed of itself, both waiting
    writeFileSync(join(dir, "account-pending.json"), JSON.stringify([await remove(k.spki, stranger), await remove(own.spki, own)]), { mode: 0o600 });
    const holds = new AccountHolds({ heldPath: join(dir, "account-held.json") });
    const mailbox = new AccountMailbox({ devices, identity: () => undefined, service: "https://account.test", pendingPath: join(dir, "account-pending.json"), holds });
    expect(mailbox.gates().held(k.spki)).toBe(false);
    expect(mailbox.gates().held(own.spki)).toBe(true);
    // a queue that overflowed holds every add back, but never the account's list
    holds.overflow();
    expect(mailbox.gates().held(k.spki)).toBe(true);
    expect(mailbox.listHeld(k.spki)).toBe(false);
    expect(mailbox.listHeld(own.spki)).toBe(true);
  });

  test("P19, T36: a waiting removal survives an unrelated Revoke and applies when its signer joins", async () => {
    const { dir, devices } = pc();
    const signer = await paired(devices);
    const target = await member(devices);
    const unrelated = await member(devices);
    const identity = loadRelayIdentity(dir);
    const mailbox = new AccountMailbox({ devices, identity: () => identity, service: "https://account.test", pendingPath: join(dir, "account-pending.json") });
    const removal = await remove(target.spki, signer);
    expect(await applyAccountRecords(devices, [removal], identity.server_id, Date.now(), mailbox.gates(), (record) => mailbox.wait(record)))
      .toEqual([{ id: removal.id, outcome: "refused", code: "signer_not_member" }]);
    expect(devices.revoke(unrelated.id)).toBe(true);

    expect(devices.linkAccountKey(signer.id, signer.spki, signer.spki, ACCOUNT)).not.toBeNull();
    expect(await mailbox.settle()).toBe(1);
    expect(devices.has(target.id)).toBe(false);
  });

  test("P21, T36: a waiting removal whose signer joins after its target is refused, not kept", async () => {
    const { dir, devices } = pc();
    const target = await member(devices);
    const signer = await key();
    const identity = loadRelayIdentity(dir);
    const pendingPath = join(dir, "account-pending.json");
    const mailbox = new AccountMailbox({ devices, identity: () => identity, service: "https://account.test", pendingPath });
    const removal = await remove(target.spki, signer);
    expect(await applyAccountRecords(devices, [removal], identity.server_id, Date.now(), mailbox.gates(), (record) => mailbox.wait(record)))
      .toEqual([{ id: removal.id, outcome: "refused", code: "signer_not_member" }]);

    const pairing = devices.pairRelay(devices.startPairing().code, "Signer", signer.spki);
    if (pairing === null) throw new Error("Fixture pairing was refused");
    expect(devices.linkAccountKey(pairing.device.id, signer.spki, signer.spki, ACCOUNT)).not.toBeNull();
    expect(mailbox.waitingRemoveKeys()).toEqual([target.spki]);
    expect(await applyAccountRecords(devices, [removal], identity.server_id, Date.now(), mailbox.gates()))
      .toEqual([{ id: removal.id, outcome: "refused", code: "older_device" }]);

    expect(await mailbox.settle()).toBe(0);
    expect(devices.has(target.id)).toBe(true);
    expect(mailbox.waitingRemoveKeys()).toEqual([]);
    expect(JSON.parse(readFileSync(pendingPath, "utf8"))).toEqual([]);
  });

  test("P19, T36: revoking the signer discards its pending removal (T18)", async () => {
    const { dir, devices } = pc();
    const signer = await member(devices);
    const k = await key();
    const pendingPath = join(dir, "account-pending.json");
    const mailbox = new AccountMailbox({ devices, identity: () => undefined, service: "https://account.test", pendingPath });
    expect(mailbox.wait(await remove(k.spki, signer))).toBe(true);
    expect(mailbox.listHeld(k.spki)).toBe(true);
    expect(devices.revoke(signer.id)).toBe(true);
    expect(mailbox.listHeld(k.spki)).toBe(false);
    expect(mailbox.waitingRemoveKeys()).toEqual([]);
    expect(JSON.parse(readFileSync(pendingPath, "utf8"))).toEqual([]);
  });

  test("P19, T36: removing the signer during retry discards its draining removal only", async () => {
    const { dir, devices } = pc();
    const revoker = await member(devices);
    const signer = await member(devices);
    const target = await member(devices);
    const absent = await key();
    const identity = loadRelayIdentity(dir);
    const pendingPath = join(dir, "account-pending.json");
    const mailbox = new AccountMailbox({ devices, identity: () => identity, service: "https://account.test", pendingPath });
    const unrelated = await remove(target.spki, absent);
    expect(mailbox.wait(await remove(signer.spki, revoker))).toBe(true);
    expect(mailbox.wait(await remove(target.spki, signer))).toBe(true);
    expect(mailbox.wait(unrelated)).toBe(true);

    expect(await mailbox.settle()).toBe(1);
    expect(devices.has(signer.id)).toBe(false);
    expect(devices.has(target.id)).toBe(true);
    expect(JSON.parse(readFileSync(pendingPath, "utf8"))).toEqual([unrelated]);
  });

  test("a PC whose account state cannot be trusted keeps no signed add for later: it is undecided, and nothing is written", async () => {
    const { dir, devices } = pc();
    const signer = await member(devices);
    // an older Ovis that followed the account's signed list wrote this PC's account file
    const path = join(dir, ADMISSION_FILE);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")) as object, v: 2 }), { mode: 0o600 });
    const strict = open(dir).devices;
    expect(strict.accountError).toContain("signed list");
    const identity = loadRelayIdentity(dir);
    const pendingPath = join(dir, "account-pending.json");
    const mailbox = new AccountMailbox({ devices: strict, identity: () => identity, service: "https://account.test", pendingPath });
    const add = await signAccountRecord({ v: 1, kind: "add", account: ACCOUNT, key: (await key()).spki, label: "Tablet", role: "drive", issued_at: new Date().toISOString(), id: newRecordId(), signer: signer.spki }, signer.keys.privateKey);
    const undecided = [{ id: add.id, outcome: "refused" as const, code: "account_unavailable" as const }];
    // as POST /api/account/records and /api/account/enroll hand it over (routes.ts)
    expect(await applyAccountRecords(strict, [add], identity.server_id, Date.now(), { ...mailbox.gates(), deferAdd: (record) => mailbox.wait(record) }, (record) => mailbox.wait(record))).toEqual(undecided);
    expect(await applyEnrollment(strict, [add], identity.server_id, { gates: mailbox.gates(), wait: (record) => mailbox.wait(record), settle: () => mailbox.settle() })).toEqual(undecided);
    expect(existsSync(pendingPath)).toBe(false);
  });

  test("T73: local signer removal preserves existing local Revokes and locks", async () => {
    const { devices, log } = pc();
    const [signer, revoked] = [await member(devices), await member(devices)];
    devices.revoke(revoked.id);
    const lock = { v: 1, id: pcRecordId(), kind: "lock", account: ACCOUNT, target: null, signer: "pc", signed_at: new Date().toISOString(), signature: "" } as SafetyRecord;
    log.append({ record: lock, got: "pc" });
    devices.revoke(signer.id);
    expect(devices.isTombstoned(revoked.spki)).toBe(true);
    expect(log.state().locked).toBe(true);
  });

  test("T73: a signed account removal applies to the named key", async () => {
    const { devices } = pc();
    const signer = await member(devices);
    const removal = await signAccountRecord({ v: 1, kind: "remove", account: ACCOUNT, key: signer.spki, id: newRecordId(), issued_at: new Date().toISOString(), signer: signer.spki }, signer.keys.privateKey);
    expect(await applyAccountRecords(devices, [removal], SERVER)).toEqual([{ id: removal.id, outcome: "applied" }]);
  });

  test("P23: Revoke all ends the local signer row", async () => {
    const { devices } = pc();
    const signer = await member(devices);
    expect(devices.revokeAll()).toContain(signer.id);
  });

  test("P23: a lift gives no authority when this PC has no admission number for its signer or its target", async () => {
    const { devices, log } = pc();
    const [signer, target] = [await member(devices), await member(devices)];
    // a block whose target has no number here (joined unknown): no lift ends it
    const unknownTarget = await block(target.spki, signer);
    log.append({ record: unknownTarget, got: "handed", asof: { signer_no: null, target_no: null, after: null, joined: null, signer_removed: false } });
    expect(await devices.liftAuthority(await lift(unknownTarget.id, signer))).toBe(false);
    // a signer whose row has no origin here, however old its row is
    const other = pc();
    const [s2, t2] = [await member(other.devices), await member(other.devices)];
    const record = await block(t2.spki, s2);
    await other.devices.applyBlock(record, "handed");
    (other.devices as unknown as { devices: { id: string; origin?: unknown }[] }).devices.find((row) => row.id === s2.id)!.origin = undefined;
    expect(await other.devices.liftAuthority(await lift(record.id, s2))).toBe(false);
  });

  test("P23: a lift from a key with no member row here, of a block whose target has no number here, lifts nothing", async () => {
    const { devices, log } = pc();
    const [stranger, target] = [await key(), await key()];
    const record = await block(target.spki, stranger);
    log.append({ record, got: "handed", asof: { signer_no: null, target_no: null, after: null, joined: null, signer_removed: false } });
    expect(await devices.liftAuthority(await lift(record.id, stranger))).toBe(false);
  });

  test("T51, seam for S2-25: a failed list write propagates", () => {
    const { devices } = pc();
    expect(() => devices.admitListedRows(() => { throw new Error("list write failed"); })).toThrow("list write failed");
  });

  test("an overflow mark an older Ovis left beside the log, or in it, no longer closes the PC", async () => {
    const { dir, log } = pc();
    log.ensureFile();
    log.close();
    writeFileSync(join(dir, "account-log-overflowed.json"), "{}", { mode: 0o600 });
    const marked = JSON.parse(readFileSync(join(dir, SAFETY_LOG_FILE), "utf8"));
    writeFileSync(join(dir, SAFETY_LOG_FILE), JSON.stringify({ ...marked, overflowed: true }), { mode: 0o600 });
    const reopened = open(dir);
    try { expect([reopened.log.strict, reopened.devices.failsClosed]).toEqual([null, false]); } finally { reopened.log.close(); }
  });

});
