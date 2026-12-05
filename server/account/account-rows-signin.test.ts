import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey, newRecordId } from "../../shared/account-records.ts";
import { DeviceStore } from "../devices.ts";
import { applyAccountRecords } from "./records.ts";
import { accountDeviceId, signAccountRecord } from "../../shared/account-records.ts";
import { ACCOUNT_DEVICES_FILE } from "./account-devices.ts";
import { readFileSync } from "node:fs";
import { AccountDeviceStore } from "./account-devices.ts";
import { DeviceJournal } from "./device-journal.ts";
import { listNotices } from "./list-notices.ts";
import { JOIN_HOLD_MS } from "./join-hold.ts";
import { PcAccountState } from "./pc-binding.ts";
import { RemovalEvidence } from "./removal-evidence.ts";
import { SafetyLog } from "./safety-log.ts";

const ACCOUNT = "acct_1";
const SERVER = "0123456789abcdef0123456789abcdef";
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

interface Key { keys: CryptoKeyPair; spki: string }
async function key(): Promise<Key> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { keys, spki: await exportAccountKey(keys.publicKey) };
}

/** A PC in ACCOUNT with its real log, binding and journal, and the account rows attached to its device store. */
function pc(dir = mkdtempSync(join(tmpdir(), "s2-25-signin-")), admits?: (key: string, account: string) => boolean) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const safety = SafetyLog.open(dir);
  const binding = PcAccountState.open(dir);
  const journal = DeviceJournal.open(dir, () => safety.ensureFile());
  const evidence = RemovalEvidence.open(dir, safety);
  const devices = new DeviceStore(dir, null, null, { safety, pc: binding, removals: evidence, journal });
  const clock = { now: Date.now() };
  const rows = new AccountDeviceStore(dir, SERVER, {
    evidence,
    ...listNotices(journal, evidence, (entry) => devices.publish(entry)),
    closeSessions: (id) => { devices.closeAccountSessions(id); },
    heldByDevicesJson: (candidate) => devices.hasKey(candidate),
    admits: admits ?? ((key, account) => devices.admitsFromList(key, account)),
    now: () => clock.now,
    admitOrigin: (at) => binding.admit("remote", "list", null, at),
    publish: entry => journal.openListedRows([entry.row]),
    firstDevice: { othersEver: () => binding.othersEver(), setOthersEver: () => binding.setOthersEver(), listKey: () => binding.first()?.list_key ?? null, otherRows: () => devices.list(null).length > 1 },
    admitListedRows: write => devices.admitListedRows(write),
  });
  devices.attachAccountRows(rows);
  return { devices, rows, clock, dir, evidence, journal, binding };
}

async function member(devices: DeviceStore): Promise<Key & { id: string }> {
  const k = await key();
  const id = devices.pairRelay(devices.startPairing().code, "Phone", k.spki)!.device.id;
  devices.linkAccountKey(id, k.spki, k.spki, ACCOUNT);
  return { ...k, id };
}

function listed(...keys: Key[]) {
  return { account: ACCOUNT, snapshot: "1".padStart(32, "0"), version: 1, devices: keys.map((k, index) => ({ key: k.spki, no: index + 10, label: `Device ${index}`, eligible: true })), removed: [] };
}

async function signIn(devices: DeviceStore, id: string, signer: Key, serverId = SERVER) {
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const message = Buffer.concat([Buffer.from("ovis-relay-auth/1"), nonce, Buffer.from(serverId)]);
  const signature = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer.keys.privateKey, message)).toString("base64url");
  return devices.matchAccountRelay(id, nonce, signature, serverId);
}

test("T34: a list admission durably records its registering sign-in claims", async () => {
  const { devices, rows, dir } = pc();
  await member(devices);
  const phone = await key();
  const list = listed(phone);
  rows.commitList({ ...list, devices: list.devices.map((device) => ({ ...device, provider: "google", two_step: "set" } as const)) });
  const entry = DeviceJournal.open(dir).entries().find((record) => record.kind === "admit" && record.key === phone.spki);
  expect(entry).toMatchObject({ how: "list", provider: "google", two_step: "set" });
});

describe("S2-25 an account-joined row signs in by relay AUTH (S21, S25, T35)", () => {
  test("a proved listed key signs in immediately, and a wrong key learns nothing", async () => {
    const { devices, rows } = pc();
    await member(devices);
    const phone = await key();
    rows.commitList(listed(phone));
    const [row] = rows.rows();
    expect(await signIn(devices, row!.id, phone)).toMatchObject({ match: { id: row!.id } });
    expect(await signIn(devices, row!.id, await key())).toBeNull();
    expect(devices.sessionRow(row!.id)?.key).toBe(phone.spki);
    expect(devices.has(row!.id)).toBe(true);
  });

  test("T34, G6: standing evidence alone keeps a key off the list before its tombstone is materialized", async () => {
    const { devices, rows, evidence } = pc();
    await member(devices);
    const phone = await key();
    evidence.addRemoval(phone.spki, ACCOUNT, { id: newRecordId(), at: "2026-11-01T00:00:00.000Z" });
    expect(devices.isTombstoned(phone.spki)).toBe(false);
    expect(rows.commitList(listed(phone)).admitted).toEqual([]);
    expect(rows.rowsByKey(phone.spki)).toEqual([]);
  });

  test("T35: a list drop reaches the row's revoke listeners through the device store, and the row is gone", async () => {
    const { devices, rows } = pc();
    await member(devices);
    const phone = await key();
    rows.commitList(listed(phone));
    const [row] = rows.rows();
    const closed: string[] = [];
    devices.onRevoke(row!.id, () => { closed.push(row!.id); });
    expect(closed).toEqual([]);
    rows.commitList({ ...listed(), snapshot: "2".padStart(32, "0"), version: 2 });
    expect(closed).toEqual([row!.id]);
    expect(devices.has(row!.id)).toBe(false);
    expect(await signIn(devices, row!.id, phone)).toBeNull();
  });

  test("a previously admitted listed signer keeps its own credential after restart", async () => {
    const { devices, rows, clock, dir } = pc();
    await member(devices);
    const [signer, target] = [await key(), await key()];
    rows.commitList(listed(signer, target));
    expect(rows.rowsByKey(target.spki)).toHaveLength(1);
    clock.now += JOIN_HOLD_MS;
    expect(rows.access(accountDeviceId(SERVER, signer.spki))).toEqual({ ok: true });
    const restarted = pc(dir);
    expect(restarted.devices.accountSigner(signer.spki, ACCOUNT, true)?.id).toBe(accountDeviceId(SERVER, signer.spki));
  });

  test("T36, P5: an account-joined key signs no remove of another key, newer or not; a devices.json member still may", async () => {
    const { devices, rows } = pc();
    const older = await member(devices);
    const [joined, newer] = [await key(), await key()];
    rows.commitList(listed(joined, newer));
    expect(devices.removeAuthority(joined.spki, newer.spki, ACCOUNT)).toBe(false);
    expect(devices.removeAuthority(joined.spki, joined.spki, ACCOUNT)).toBe(true);
    expect(devices.removeAuthority(older.spki, newer.spki, ACCOUNT)).toBe(true);
  });

  for (const [name, leave] of [
    ["binding clear", (devices: DeviceStore) => { devices.clearAccountBinding("unlisted", "account"); }],
    ["Revoke all", (devices: DeviceStore) => { devices.revokeAll(); }],
  ] as const) {
    test(`T44: ${name} ends every account row: its session closes and it is gone from the file, also after a restart`, async () => {
      const { devices, rows, dir } = pc();
      await member(devices);
      const phone = await key();
      rows.commitList(listed(phone));
      const [row] = rows.rows();
      const closed: string[] = [];
      devices.onRevoke(row!.id, () => { closed.push(row!.id); });
      leave(devices);
      expect(closed).toEqual([row!.id]);
      expect(rows.rows()).toEqual([]);
      expect((JSON.parse(readFileSync(join(dir, ACCOUNT_DEVICES_FILE), "utf8")) as { devices: unknown[] }).devices).toEqual([]);
    });
  }

  test("a listed key can apply its own signed leave", async () => {
    const { devices, rows, dir } = pc();
    await member(devices);
    const phone = await key();
    rows.commitList(listed(phone));
    const [row] = rows.rows();
    expect(rows.access(row!.id)).toEqual({ ok: true });
    const leave = await signAccountRecord({ v: 1, kind: "remove", account: ACCOUNT, key: phone.spki, issued_at: new Date().toISOString(), id: newRecordId(), signer: phone.spki }, phone.keys.privateKey);
    const [outcome] = await applyAccountRecords(devices, [leave], SERVER);
    expect(outcome).toMatchObject({ outcome: "applied" });
    expect(devices.isTombstoned(phone.spki)).toBe(true);
    expect(rows.rows()).toEqual([]);
    expect((JSON.parse(readFileSync(join(dir, ACCOUNT_DEVICES_FILE), "utf8")) as { devices: unknown[] }).devices).toEqual([]);
  });

  test("Rule B, T19, T36: every target row must have joined after every row of the caller's or signer's key", async () => {
    const { devices } = pc();
    const caller = await member(devices);
    const target = await member(devices);
    // a second row of the caller's key that joined after the target
    const later = devices.pairRelay(devices.startPairing().code, "Later", caller.spki);
    expect(later).not.toBeNull();
    expect(devices.remoteRevoke(caller.id, target.id)).toBe("older");
    expect(devices.removeAuthority(caller.spki, target.spki, ACCOUNT)).toBe(false);
  });

  test("T53: once its hold is over, the row signs in as a drive principal", async () => {
    const { devices, rows, clock } = pc();
    await member(devices);
    const phone = await key();
    rows.commitList(listed(phone));
    const [row] = rows.rows();
    clock.now += JOIN_HOLD_MS;
    expect(await signIn(devices, row!.id, phone)).toEqual({ match: { id: row!.id, label: "Device 0", role: "drive" } });
    expect(devices.sessionRow(row!.id)).toEqual({ role: "drive", key: phone.spki, provisional: false });
  });



  test("T54: a proved sign-in and each request of the row's session are the use this PC sees, written once a day", async () => {
    const { devices, rows, clock } = pc();
    await member(devices);
    const phone = await key();
    rows.commitList(listed(phone));
    clock.now += JOIN_HOLD_MS;
    const [row] = rows.rows();
    expect(rows.usedReport()).toEqual([]);
    expect(await signIn(devices, row!.id, phone)).toMatchObject({ match: { id: row!.id } });
    expect(rows.usedReport()).toEqual([{ key: phone.spki, day: new Date(clock.now).toISOString().slice(0, 10) }]);
    clock.now += 2 * 24 * 60 * 60_000;
    expect(devices.sessionRow(row!.id)).not.toBeNull();
    expect(rows.usedReport()).toEqual([{ key: phone.spki, day: new Date(clock.now).toISOString().slice(0, 10) }]);
  });


  test("T39: a screen-approved admission of the same key replaces its account row, with no second row", async () => {
    const { devices, rows } = pc();
    await member(devices);
    const phone = await key();
    rows.commitList(listed(phone));
    const [row] = rows.rows();
    const closed: string[] = [];
    devices.onRevoke(row!.id, () => { closed.push(row!.id); });
    const redeemed = devices.redeemCode(devices.startPairing().code, "code", phone.spki);
    expect(redeemed).toMatchObject({ ok: true });
    const admitted = devices.admitConfirmed({ codeId: (redeemed as { codeId: string }).codeId, key: phone.spki, label: "Phone", source: "screen" });
    expect(admitted).not.toBeNull();
    expect(rows.rowsByKey(phone.spki)).toEqual([]);
    expect(closed).toEqual([row!.id]);
    expect(devices.sessionRow(admitted!.id)).toMatchObject({ key: phone.spki });
  });

  test("pairing a listed key replaces its account row without changing the key", async () => {
    const { devices, rows } = pc();
    await member(devices);
    const phone = await key();
    rows.commitList(listed(phone));
    const [row] = rows.rows();
    const promoted = devices.pairRelay(devices.startPairing().code, "Phone", phone.spki);
    expect(promoted).not.toBeNull();
    expect(rows.rowsByKey(phone.spki)).toEqual([]);
    expect(devices.has(row!.id)).toBe(false);
    expect(devices.sessionRow(promoted!.device.id)?.key).toBe(phone.spki);
  });
});
