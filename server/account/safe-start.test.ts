import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey } from "../../shared/account-records.ts";
import { DeviceStore, readDeviceRegistry } from "../devices.ts";
import { relayConnection, relayDevice, relayFixture } from "../relay/test-helpers.ts";
import { loadRelayIdentity, savedServerId } from "../relay/identity.ts";
import { DeviceJournal } from "./device-journal.ts";
import { PcAccountState } from "./pc-binding.ts";
import { RemovalEvidence } from "./removal-evidence.ts";
import { SafetyLog } from "./safety-log.ts";

const ACCOUNT = "acct_1";
const SERVER_ID = "0123456789abcdef0123456789abcdef";
const dirs: string[] = [];
const fixtures: ReturnType<typeof relayFixture>[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-safe-start-"));
  dirs.push(dir);
  return dir;
}

interface Key { keys: CryptoKeyPair; spki: string }
async function key(): Promise<Key> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { keys, spki: await exportAccountKey(keys.publicKey) };
}

function store(dir: string): DeviceStore {
  const log = SafetyLog.open(dir);
  return new DeviceStore(dir, null, null, { safety: log, pc: PcAccountState.open(dir), removals: RemovalEvidence.open(dir, log), journal: DeviceJournal.open(dir, () => log.ensureFile()) });
}

async function member(devices: DeviceStore): Promise<Key & { id: string }> {
  const k = await key();
  const id = devices.pairRelay(devices.startPairing().code, "Phone", k.spki)!.device.id;
  devices.linkAccountKey(id, k.spki, k.spki, ACCOUNT);
  return { ...k, id };
}


async function signIn(devices: DeviceStore, row: Key & { id: string }) {
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const message = Buffer.concat([Buffer.from("ovis-relay-auth/1"), nonce, Buffer.from(SERVER_ID)]);
  const signature = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, row.keys.privateKey, message)).toString("base64url");
  return devices.matchRelay(row.id, nonce, signature, SERVER_ID);
}

const rowOrigin = (dir: string, id: string) => (JSON.parse(readFileSync(join(dir, "devices.json"), "utf8")) as { devices: { id: string; origin?: { admit_no: number } }[] }).devices.find((d) => d.id === id)?.origin;
const rowIds = (dir: string) => {
  const registry = readDeviceRegistry(join(dir, "devices.json"));
  return registry.kind === "ok" ? registry.devices.map((row) => row.id).sort() : [];
};

describe("a safe PC state before any listener (T41, T48)", () => {
  test("T41: reconcile persistent denies before HTTP, WS, relay, mailbox or recovery can serve", async () => {
    const dir = stateDir();
    const devices = store(dir);
    const [kept, revoked] = [await member(devices), await member(devices)];
    const before = readFileSync(join(dir, "devices.json"), "utf8");
    devices.revoke(revoked.id);
    // a stop between the Revoke's deny and its registry write: the old registry is back on disk
    writeFileSync(join(dir, "devices.json"), before, { mode: 0o600 });
    const f = relayFixture(false, { stateDir: dir, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(dir), 1);
    const served = f.app.context.services.devices;
    // by the time the server answers anything, every durable deny holds
    expect(served.has(revoked.id)).toBe(false);
    expect(rowIds(dir)).not.toContain(revoked.id);
    // a row nothing denies is untouched
    expect(await signIn(served, kept)).not.toBeNull();
  });

  test("T31: restart discards pending redemptions and recovery releases", async () => {
    const dir = stateDir();
    const first = store(dir);
    await member(first);
    first.clearAccountBinding("unlisted", "account");
    // a code started, and a device that redeemed a code made for a PC in no account and waits to link
    const pending = first.startPairing();
    const waitingKey = await key();
    const waiting = first.pairRelay(first.pairingForNoAccount().code, "Waiting", waitingKey.spki)!;
    expect(first.sessionRow(waiting.device.id)?.provisional).toBe(true);
    // a restart: nothing of either survives, and nothing of them was written
    const second = store(dir);
    expect(second.activePairing()).toBeNull();
    expect(second.sessionRow(waiting.device.id)).toBeNull();
    expect(second.pairRelay(pending.code, "Late", (await key()).spki)).toBeNull();
    expect(rowIds(dir)).not.toContain(waiting.device.id);
  });


  test("P12, T48: a clear the sibling holds ends this folder's binding for good: the store reads the merged file, and a later write keeps it", async () => {
    const [active, sibling] = [stateDir(), stateDir()];
    const own = store(active);
    await member(own);
    const bound = (JSON.parse(readFileSync(join(active, "account-pc.json"), "utf8")) as { binding: { bind_id: string } }).binding;
    // the sibling holds the same binding, cleared there
    writeFileSync(join(sibling, "account-pc.json"), JSON.stringify({ v: 1, next_admit: 1, binding: null, clears: [{ bind_id: bound.bind_id, reason: "left_on_pc", by: "pc" }], first: null, others_ever: true, gen: 1 }), { mode: 0o600 });
    const f = relayFixture(false, { stateDir: active, siblingStateDir: sibling, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(active), 1);
    const devices = f.app.context.services.devices;
    expect(devices.account()).toBeNull();
    // a write after the start (an admission takes a number) does not bring the cleared binding back
    devices.pairRelay(devices.startPairing().code, "Next", (await key()).spki);
    const pcFile = JSON.parse(readFileSync(join(active, "account-pc.json"), "utf8")) as { binding: unknown; clears: unknown[] };
    expect(pcFile.binding).toBeNull();
    expect(pcFile.clears).toHaveLength(1);
  });

  test("P12, T48: a folder with no account file keeps the sibling's clears and its own count", async () => {
    const [active, sibling] = [stateDir(), stateDir()];
    writeFileSync(join(sibling, "account-pc.json"), JSON.stringify({ v: 1, next_admit: 7, binding: null, clears: [{ bind_id: "c".repeat(32), reason: "left_on_pc", by: "pc" }], first: null, others_ever: true, gen: 1 }), { mode: 0o600 });
    const f = relayFixture(false, { stateDir: active, siblingStateDir: sibling, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(active), 1);
    const devices = f.app.context.services.devices;
    const id = devices.pairRelay(devices.startPairing().code, "First", (await key()).spki)!.device.id;
    const pcFile = JSON.parse(readFileSync(join(active, "account-pc.json"), "utf8")) as { clears: unknown[]; next_admit: number };
    expect(pcFile.clears).toHaveLength(1);
    expect(rowOrigin(active, id)?.admit_no).toBe(1);
  });

  test("T27: conflicting keys or origins cannot gain authority from a sibling", async () => {
    const [active, sibling] = [stateDir(), stateDir()];
    const own = store(active);
    const row = await member(own);
    // the sibling's copy of the same row holds another key, and claims to be the oldest row of this PC
    const registry = JSON.parse(readFileSync(join(active, "devices.json"), "utf8")) as { gate_closed_at: string; devices: Record<string, unknown>[] };
    const other = (await key()).spki;
    const forged = registry.devices.map((device) => ({ ...device, relay_public_key: other, origin: { from: "legacy", how: "legacy", by: null, admit_no: 0, at: device["created_at"] } }));
    writeFileSync(join(sibling, "devices.json"), JSON.stringify({ ...registry, devices: forged }), { mode: 0o600 });
    const f = relayFixture(false, { stateDir: active, siblingStateDir: sibling, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(active), 1);
    // a row whose key differs between the copies is dropped: neither key gets it, in either folder, and it is journalled
    expect(f.app.context.services.devices.has(row.id)).toBe(false);
    expect(rowIds(active)).not.toContain(row.id);
    expect(rowIds(sibling)).not.toContain(row.id);

  });


  test("P24, T46: a removal the journal holds but devices.json never got ends at the next start, before anything is served", async () => {
    const dir = stateDir();
    const devices = store(dir);
    const row = await member(devices);
    const kept = readFileSync(join(dir, "devices.json"));
    // the lock's drop is journalled, then the stop comes before devices.json is written
    devices.endUnlockedRows();
    writeFileSync(join(dir, "devices.json"), kept, { mode: 0o600 });
    const reopened = store(dir);
    expect(reopened.has(row.id)).toBe(false);
    expect(rowIds(dir)).not.toContain(row.id);
    // nothing written by the finisher is journalled twice
    const journal = JSON.parse(readFileSync(join(dir, "device-journal.json"), "utf8")) as { entries: { kind: string; row: string | null }[] };
    expect(journal.entries.filter((entry) => entry.kind === "remove" && entry.row === row.id)).toHaveLength(1);
  });

  test("P24, T46: with the start blocked, a row the journal removed is refused at relay sign-in though it is still in devices.json", async () => {
    const dir = stateDir();
    const first = relayFixture(false, { stateDir: dir, accountOpensAll: true });
    const device = await relayDevice(first);
    const kept = readFileSync(join(dir, "devices.json"));
    first.app.stop();
    // A previous release persisted the local removal before its registry replacement.
    DeviceJournal.open(dir).append({ kind: "remove", how: "revoke", row: device.id, key: device.publicKey,
      account: null, no: null, label: "Phone", by: null });
    writeFileSync(join(dir, "devices.json"), kept, { mode: 0o600 });
    // a sibling whose registry will not parse: the start is blocked and the finisher cannot write
    const sibling = stateDir();
    writeFileSync(join(sibling, "devices.json"), "not json", { mode: 0o600 });
    const f = relayFixture(false, { stateDir: dir, siblingStateDir: sibling, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(dir), 1);
    const link = await relayConnection(f);
    expect(await link.auth(device).then(() => "in", () => "refused")).toBe("refused");
  });


  test("T46, S2-18 B2: a lock whose removals never ran ends its rows at the next open, journalled, and they stay out after an unlock", async () => {
    const dir = stateDir();
    const devices = store(dir);
    const row = await member(devices);
    const lock = SafetyLog.open(dir).appendLock({ account: ACCOUNT });
    // the stop: the lock is on disk, its removals are not
    const reopened = store(dir);
    expect(reopened.has(row.id)).toBe(false);
    expect(rowIds(dir)).not.toContain(row.id);
    expect(reopened.pendingLockRemovals()).toEqual([]);
    SafetyLog.open(dir).appendUnlock(lock.id, { account: ACCOUNT });
    expect(store(dir).has(row.id)).toBe(false);
  });




  test("T48: a sibling folder of another relay identity merges none of its rows into this PC", async () => {
    const [dir, sibling] = [stateDir(), stateDir()];
    // two PCs: each folder holds its own saved relay identity
    loadRelayIdentity(dir);
    loadRelayIdentity(sibling);
    expect(savedServerId(dir)).not.toBe(savedServerId(sibling));
    const own = relayFixture(false, { stateDir: dir, accountOpensAll: true });
    own.app.stop();
    const other = relayFixture(false, { stateDir: sibling, accountOpensAll: true });
    const foreign = await relayDevice(other);
    other.app.stop();
    const f = relayFixture(false, { stateDir: dir, siblingStateDir: sibling, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(dir), 1);
    expect(f.app.context.services.devices.has(foreign.id)).toBe(false);
  });

});
