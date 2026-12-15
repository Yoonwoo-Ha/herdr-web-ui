import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey } from "../../../packages/crypto/account-records.ts";
import { DeviceStore } from "../services/access/devices.ts";
import { readDeviceRegistry } from "../services/access/device-registry.ts";
import { relayConnection, relayDevice, relayFixture } from "../relay/test-helpers.ts";
import { loadRelayIdentity, relayIdentityPath, savedServerId } from "../relay/identity.ts";
import { PcAccountState } from "./pc-binding.ts";

const ACCOUNT = "acct_1";
const SERVER_ID = "0123456789abcdef0123456789abcdef";
const dirs: string[] = [];
const fixtures: ReturnType<typeof relayFixture>[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close();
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
  return new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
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


  test("P24, T46: with the start blocked, a row the journal removed is refused at relay sign-in though it is still in devices.json", async () => {
    const dir = stateDir();
    const first = relayFixture(false, { stateDir: dir, accountOpensAll: true });
    const device = await relayDevice(first);
    const kept = readFileSync(join(dir, "devices.json"));
    await first.app.stop();
    // A previous release persisted the local removal in its device journal before its registry replacement.
    writeFileSync(join(dir, "device-journal.json"), JSON.stringify({ v: 1, next_seq: 2, entries: [{ seq: 1, id: "1".repeat(32), at: new Date().toISOString(),
      kind: "remove", how: "revoke", row: device.id, key: device.publicKey, account: null, no: null, label: "Phone", by: null }], seen: {}, open: [], trimmed: 0 }), { mode: 0o600 });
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





  test("T48: a sibling folder of another relay identity merges none of its rows into this PC", async () => {
    const [dir, sibling] = [stateDir(), stateDir()];
    // two PCs: each folder holds its own saved relay identity
    loadRelayIdentity(dir);
    loadRelayIdentity(sibling);
    expect(savedServerId(dir)).not.toBe(savedServerId(sibling));
    const own = relayFixture(false, { stateDir: dir, accountOpensAll: true });
    await own.app.stop();
    const other = relayFixture(false, { stateDir: sibling, accountOpensAll: true });
    const foreign = await relayDevice(other);
    await other.app.stop();
    const f = relayFixture(false, { stateDir: dir, siblingStateDir: sibling, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(dir), 1);
    expect(f.app.context.services.devices.has(foreign.id)).toBe(false);
  });

  test("#6454: a sibling whose relay identity is corrupt is neither migrated nor merged, and keeps paired devices out", async () => {
    const [active, sibling] = [stateDir(), stateDir()];
    loadRelayIdentity(active);
    const own = store(active);
    const ownRow = await member(own);

    const siblingKey = await key();
    const past = "2026-10-25T05:20:00.000Z";
    const siblingDevices = JSON.stringify({
      gate_closed_at: past,
      devices: [{ id: "0123456789abcdef", label: "Foreign Phone", role: "drive", token_hash: "0".repeat(64), relay_public_key: siblingKey.spki, created_at: past, last_seen_at: null }],
    });
    const siblingAccountDevices = JSON.stringify({ v: 1, account: "acct_other", server_id: "b".repeat(32), snapshot: "a".repeat(32), version: 1, devices: [] });
    const siblingLog = JSON.stringify({ v: 1, entries: [] });
    const corruptIdentity = "{not valid json";
    writeFileSync(join(sibling, "devices.json"), siblingDevices, { mode: 0o600 });
    writeFileSync(join(sibling, "account-devices.json"), siblingAccountDevices, { mode: 0o600 });
    writeFileSync(join(sibling, "account-log.json"), siblingLog, { mode: 0o600 });
    mkdirSync(join(sibling, "relay"), { mode: 0o700 });
    writeFileSync(relayIdentityPath(sibling), corruptIdentity, { mode: 0o600 });

    const beforeEntries = readdirSync(sibling).sort();
    const f = relayFixture(false, { stateDir: active, siblingStateDir: sibling, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(active), 1);

    const devices = f.app.context.services.devices;
    expect(devices.has("0123456789abcdef")).toBe(false);
    expect(rowIds(active)).not.toContain("0123456789abcdef");
    expect(devices.sessionRow(ownRow.id)).toBeNull();
    expect(devices.failsClosed).toBe(true);
    expect(devices.accountError).toContain("other state folder");
    expect(devices.accountError).toContain("identity.json");
    // Sibling's files must be untouched (not migrated, not merged, retired files not deleted).
    expect(readdirSync(sibling).sort()).toEqual(beforeEntries);
    expect(readFileSync(join(sibling, "devices.json"), "utf8")).toBe(siblingDevices);
    expect(readFileSync(join(sibling, "account-devices.json"), "utf8")).toBe(siblingAccountDevices);
    expect(readFileSync(join(sibling, "account-log.json"), "utf8")).toBe(siblingLog);
    expect(readFileSync(relayIdentityPath(sibling), "utf8")).toBe(corruptIdentity);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("#6454: a sibling whose relay identity file cannot be read is neither migrated nor merged, and keeps paired devices out", async () => {
    const [active, sibling] = [stateDir(), stateDir()];
    loadRelayIdentity(active);
    const own = store(active);
    const ownRow = await member(own);

    loadRelayIdentity(sibling);
    const siblingKey = await key();
    const past = "2026-10-25T05:20:00.000Z";
    const siblingDevices = JSON.stringify({
      gate_closed_at: past,
      devices: [{ id: "fedcba9876543210", label: "Foreign Phone", role: "drive", token_hash: "1".repeat(64), relay_public_key: siblingKey.spki, created_at: past, last_seen_at: null }],
    });
    const siblingLog = JSON.stringify({ v: 1, entries: [] });
    writeFileSync(join(sibling, "devices.json"), siblingDevices, { mode: 0o600 });
    writeFileSync(join(sibling, "account-log.json"), siblingLog, { mode: 0o600 });
    const idPath = relayIdentityPath(sibling);
    const beforeEntries = readdirSync(sibling).sort();
    chmodSync(idPath, 0o000);
    try {
      const f = relayFixture(false, { stateDir: active, siblingStateDir: sibling, accountOpensAll: true });
      fixtures.push(f);
      dirs.splice(dirs.indexOf(active), 1);

      const devices = f.app.context.services.devices;
      expect(devices.has("fedcba9876543210")).toBe(false);
      expect(rowIds(active)).not.toContain("fedcba9876543210");
      expect(devices.sessionRow(ownRow.id)).toBeNull();
      expect(devices.failsClosed).toBe(true);
      expect(devices.accountError).toContain("other state folder");
      expect(devices.accountError).toContain("identity.json");
      expect(readdirSync(sibling).sort()).toEqual(beforeEntries);
      expect(readFileSync(join(sibling, "devices.json"), "utf8")).toBe(siblingDevices);
      expect(readFileSync(join(sibling, "account-log.json"), "utf8")).toBe(siblingLog);
    } finally {
      chmodSync(idPath, 0o600);
    }
  });

  test("#6454: a corrupt relay identity in this folder does not falsely match a sibling, leaves it untouched, and keeps paired devices out", async () => {
    const [active, sibling] = [stateDir(), stateDir()];
    const own = store(active);
    const ownRow = await member(own);
    mkdirSync(join(active, "relay"), { mode: 0o700 });
    writeFileSync(relayIdentityPath(active), "{corrupt", { mode: 0o600 });

    loadRelayIdentity(sibling);
    const siblingKey = await key();
    const past = "2026-10-25T05:20:00.000Z";
    const siblingDevices = JSON.stringify({
      gate_closed_at: past,
      devices: [{ id: "abcdef0123456789", label: "Foreign Phone", role: "drive", token_hash: "2".repeat(64), relay_public_key: siblingKey.spki, created_at: past, last_seen_at: null }],
    });
    const siblingLog = JSON.stringify({ v: 1, entries: [] });
    writeFileSync(join(sibling, "devices.json"), siblingDevices, { mode: 0o600 });
    writeFileSync(join(sibling, "account-log.json"), siblingLog, { mode: 0o600 });
    const beforeEntries = readdirSync(sibling).sort();

    const f = relayFixture(false, { stateDir: active, siblingStateDir: sibling, accountOpensAll: true });
    fixtures.push(f);
    dirs.splice(dirs.indexOf(active), 1);

    const devices = f.app.context.services.devices;
    expect(devices.has("abcdef0123456789")).toBe(false);
    expect(rowIds(active)).not.toContain("abcdef0123456789");
    expect(devices.sessionRow(ownRow.id)).toBeNull();
    expect(devices.failsClosed).toBe(true);
    expect(devices.accountError).toContain("other state folder");
    expect(devices.accountError).toContain("identity.json");
    expect(readdirSync(sibling).sort()).toEqual(beforeEntries);
    expect(readFileSync(join(sibling, "devices.json"), "utf8")).toBe(siblingDevices);
    expect(readFileSync(join(sibling, "account-log.json"), "utf8")).toBe(siblingLog);
  });

});
