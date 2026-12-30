import { afterEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accountDeviceId, newRecordId, signAccountRecord } from "../../../packages/crypto/account-records.ts";
import { parseAccountDevicesFile } from "../../../packages/protocol/account-snapshot.ts";
import { privateStateFs, writePrivateState } from "../platform/private-state.ts";
import { bounded, relayConnection, relayFixture } from "../relay/test-helpers.ts";
import { ACCOUNT_DEVICES_FILE } from "./account-devices.ts";
import { keyOf } from "./account-devices.test-helpers.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";
import { PcAccountState } from "./pc-binding.ts";
import { applyAccountRecords } from "./records.ts";
import { askRecovery } from "./recovery.ts";

/** Where an older release kept its removal evidence (legacy-state.ts reads it once). */
const REMOVAL_FILE = "account-removed.json";
/** Where an older release kept its device journal. */
const JOURNAL_FILE = "device-journal.json";

const closes: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); });
const listedPc = () => createListedPc(close => closes.push(close));
const rows = (dir: string) => parseAccountDevicesFile(JSON.parse(readFileSync(join(dir, ACCOUNT_DEVICES_FILE), "utf8"))).devices;

function failReplacement(path: string, containing?: string) {
  const rename = privateStateFs.renameSync;
  return spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (to === path && (containing === undefined || readFileSync(from, "utf8").includes(containing))) throw new Error("replacement failed");
    rename(from, to);
  });
}

async function leave({ fixture, device, serverId }: Awaited<ReturnType<typeof listedPc>>) {
  const record = await signAccountRecord({ v: 1, kind: "remove", account: ACCOUNT, signer: device.publicKey,
    key: device.publicKey, id: newRecordId(), issued_at: new Date().toISOString() }, device.keys.privateKey);
  return applyAccountRecords(fixture.app.context.services.devices, [record], serverId);
}

const startOffline = (dir: string) => relayFixture(false, { stateDir: dir, accountOpensAll: true, accountService: { url: "off" } });
async function restartOffline(dir: string) {
  const restarted = startOffline(dir);
  await restarted.app.stop();
  return restarted.app.context.services.devices;
}

const RECOVERY_FILES = ["account-pc.json", REMOVAL_FILE, JOURNAL_FILE, "devices.json", "revoke-all.json", "account-tombstones.json"] as const;
const recoveryFiles = (dir: string) => Object.fromEntries(RECOVERY_FILES.map(name => {
  const path = join(dir, name);
  return [name, existsSync(path) ? readFileSync(path, "utf8") : null];
}));

test("an interrupted Revoke all covers a listed device another server admitted before the revoke", async () => {
  const { fixture, device, serverId } = await listedPc();
  const dir = fixture.stateDir;
  const key = keyOf("tablet-before-revoke");
  const writer = Bun.spawnSync([process.execPath, "-e", `
    import { AccountDeviceStore } from "./account-devices.ts";
    import { PcAccountState } from "./pc-binding.ts";
    const [dir, serverId, key] = process.argv.slice(1);
    const pc = PcAccountState.open(dir);
    const listed = new AccountDeviceStore(dir, serverId, {
      now: Date.now, closeSessions() {}, heldByDevicesJson: () => false, admits: () => true,
      admitOrigin: at => pc.admit("remote", "list", null, at),
    });
    const devices = listed.rows().map(({ key, no, label }) => ({ key, no, label, eligible: true }));
    listed.commitList({ account: pc.account(), snapshot: "a".repeat(32), version: listed.lastVersion(pc.account()) + 1,
      removed: [], devices: [...devices, { key, no: 1234, label: "Tablet", eligible: true }] });
  `, dir, serverId, key], { cwd: import.meta.dir });
  expect(writer.exitCode, writer.stderr.toString()).toBe(0);
  expect(rows(dir).map(row => row.key)).toContain(key);
  const { devices } = fixture.app.context.services;
  devices.onRevokeAll(() => { throw new Error("interrupted after intent"); });
  expect(() => devices.revokeAll()).toThrow("interrupted after intent");
  await fixture.app.stop();
  const recovered = await restartOffline(dir);
  expect(recovered.isTombstoned(device.publicKey)).toBe(true);
  expect(recovered.isTombstoned(key)).toBe(true);
  expect(rows(dir)).toEqual([]);
});

test("resuming an interrupted Revoke all keeps a later account move and finishes the device denials", async () => {
  const { fixture, device } = await listedPc();
  const dir = fixture.stateDir;
  const devices = fixture.app.context.services.devices;
  const fault = failReplacement(join(dir, "devices.json"));
  try { expect(() => devices.revokeAll()).toThrow("replacement failed"); } finally { fault.mockRestore(); }
  expect(existsSync(join(dir, "revoke-all.json"))).toBe(true);
  await fixture.app.stop();
  const writer = PcAccountState.open(dir);
  writer.rebind(writer.binding()!.bind_id, { account: "acct_other", listing_id: "b".repeat(32), at: new Date().toISOString() });
  const moved = writer.binding();
  expect(moved?.account).toBe("acct_other");
  const recovered = await restartOffline(dir);
  expect(recovered.isTombstoned(device.publicKey)).toBe(true);
  expect(existsSync(join(dir, "revoke-all.json"))).toBe(false);
  expect(recovered.standingAccountBinding()).toEqual(moved);
  expect(PcAccountState.open(dir).binding()).toEqual(moved);
});

test("a damaged binding ID cannot turn a scoped Revoke all into an unconditional account clear", async () => {
  const { fixture } = await listedPc();
  const dir = fixture.stateDir;
  await fixture.app.stop();
  const original = PcAccountState.open(dir).binding();
  expect(original).not.toBeNull();
  writePrivateState(join(dir, "revoke-all.json"), {
    id: "fixture", by: "pc", at: new Date().toISOString(), rows: [], listed: 1, before: null, bind_id: 42,
  });
  const recovered = await restartOffline(dir);
  expect(recovered.standingAccountBinding()).toEqual(original);
});

test("P8: an invalid listed count cannot finish recovery with a missing registry", async () => {
  const { fixture } = await listedPc();
  const dir = fixture.stateDir;
  await fixture.app.stop();
  rmSync(join(dir, ACCOUNT_DEVICES_FILE));
  const intent = join(dir, "revoke-all.json");
  writePrivateState(intent, { id: "fixture", by: "pc", at: new Date().toISOString(), rows: [], listed: "1" });
  const devices = await restartOffline(dir);
  expect(existsSync(intent)).toBe(true);
  expect(devices.failsClosed).toBe(true);
});

/** A live listed row, a Revoke-all stopped before its receipt, then one start that cannot read the listed registry. */
async function revokeAllAcrossUnreadableRows() {
  const { fixture, device, serverId } = await listedPc();
  const dir = fixture.stateDir;
  const path = join(dir, ACCOUNT_DEVICES_FILE);
  await fixture.app.stop();
  const file = parseAccountDevicesFile(JSON.parse(readFileSync(path, "utf8")));
  expect(file.devices.map(row => row.state)).toEqual(["live"]);
  const live = startOffline(dir).app;
  const fault = failReplacement(join(dir, "account-tombstones.json"), device.publicKey);
  try { expect(() => live.context.services.devices.revokeAll()).toThrow("replacement failed"); } finally { fault.mockRestore(); await live.stop(); }
  const before = recoveryFiles(dir);
  chmodSync(path, 0o000);
  try {
    const unreadable = startOffline(dir).app;
    const strict = unreadable.context.services.devices.failsClosed;
    await unreadable.stop();
    return { dir, device, serverId, unreadable: { strict, files: recoveryFiles(dir) }, before };
  } finally { chmodSync(path, 0o600); }
}

test("T41/S19/P8/P10: an unreadable listed registry during Revoke-all recovery: the revoked row cannot sign in afterwards", async () => {
  const { dir, device, serverId } = await revokeAllAcrossUnreadableRows();
  const restarted = startOffline(dir);
  closes.push(() => restarted.close());
  const link = await relayConnection(restarted, { serverId });
  const outcome = await link.auth(device).then(() => "auth_ok", async () => await bounded(link.serverError));
  expect(outcome).toBe("auth_failed");
});

test("T41/S19/P8/P10: an unreadable listed registry during Revoke-all recovery: the Revoke and drop are recorded and the intent kept until durable", async () => {
  const { dir, device, unreadable, before } = await revokeAllAcrossUnreadableRows();
  expect(unreadable).toEqual({ strict: true, files: before });
  await restartOffline(dir);
  const recovered = await restartOffline(dir);
  expect(recovered.isTombstoned(device.publicKey)).toBe(true);
  expect(rows(dir)).toEqual([]);
  expect(existsSync(join(dir, "revoke-all.json"))).toBe(false);
});

test("T41/S19/P8/P10: a missing listed registry during Revoke-all recovery: the revoked row cannot sign in once the file is restored", async () => {
  const { fixture, device, serverId } = await listedPc();
  const dir = fixture.stateDir;
  const path = join(dir, ACCOUNT_DEVICES_FILE);
  await fixture.app.stop();
  const file = parseAccountDevicesFile(JSON.parse(readFileSync(path, "utf8")));
  expect(file.devices.map(row => row.state)).toEqual(["live"]);
  const live = startOffline(dir).app;
  const fault = failReplacement(join(dir, "account-tombstones.json"), device.publicKey);
  try { expect(() => live.context.services.devices.revokeAll()).toThrow("replacement failed"); } finally { fault.mockRestore(); await live.stop(); }
  const saved = readFileSync(path, "utf8");
  rmSync(path);
  await restartOffline(dir);
  writeFileSync(path, saved, { mode: 0o600 });
  const restarted = startOffline(dir);
  closes.push(() => restarted.close());
  const link = await relayConnection(restarted, { serverId });
  const outcome = await link.auth(device).then(() => "auth_ok", async () => await bounded(link.serverError));
  expect(outcome).toBe("auth_failed");
});

test("T41/S19/P8/P10: a new Revoke-all while the listed registry will not parse ends known rows, keeps its intent, and the listed row cannot sign in once the file is restored", async () => {
  const { fixture, device, member, serverId } = await listedPc();
  const dir = fixture.stateDir;
  const path = join(dir, ACCOUNT_DEVICES_FILE);
  const intent = join(dir, "revoke-all.json");
  await fixture.app.stop();
  const file = parseAccountDevicesFile(JSON.parse(readFileSync(path, "utf8")));
  expect(file.devices.map(row => row.state)).toEqual(["live"]);
  const original = readFileSync(path, "utf8");
  expect(existsSync(intent)).toBe(false);
  writeFileSync(path, "{");
  const broken = startOffline(dir).app;
  try {
    expect(broken.context.services.devices.failsClosed).toBe(true);
    if (process.platform === "win32") expect(broken.context.services.devices.revokeAll()).toEqual([member.id]);
    else expect(await askRecovery(dir, { act: "revoke_all", account: ACCOUNT, server_id: serverId })).toEqual({ revoked: 1, closed: expect.stringContaining("Invalid JSON in account-devices.json") });
    expect(broken.context.services.devices.list(null)).toEqual([]);
    expect(existsSync(intent)).toBe(true);
  } finally {
    await broken.stop();
  }
  writeFileSync(path, original, { mode: 0o600 });
  const restarted = startOffline(dir);
  closes.push(() => restarted.close());
  expect(restarted.app.context.services.devices.isTombstoned(device.publicKey)).toBe(true);
  const link = await relayConnection(restarted, { serverId });
  const outcome = await link.auth(device).then(() => "auth_ok", async () => await bounded(link.serverError));
  expect(outcome).toBe("auth_failed");
});

test("T41/S19/P8/P10: a new Revoke-all on a bound PC whose listed registry is missing keeps its intent, and the listed row cannot sign in once the file is restored", async () => {
  const { fixture, device, member, serverId } = await listedPc();
  const dir = fixture.stateDir;
  const path = join(dir, ACCOUNT_DEVICES_FILE);
  const intent = join(dir, "revoke-all.json");
  await fixture.app.stop();
  const file = parseAccountDevicesFile(JSON.parse(readFileSync(path, "utf8")));
  expect(file.devices.map(row => row.state)).toEqual(["live"]);
  const saved = readFileSync(path, "utf8");
  rmSync(path);
  const missing = startOffline(dir).app;
  try {
    expect(missing.context.services.devices.revokeAll()).toEqual([member.id]);
    expect(missing.context.services.devices.list(null)).toEqual([]);
    expect(missing.context.services.devices.failsClosed).toBe(true);
    expect(existsSync(intent)).toBe(true);
    // The file reappears before restart. This store has not read it, so retrying cannot finish its listed denial.
    writeFileSync(path, saved, { mode: 0o600 });
    expect(missing.context.services.devices.revokeAll()).toEqual([]);
    expect(existsSync(intent)).toBe(true);
  } finally {
    await missing.stop();
  }
  const restarted = startOffline(dir);
  closes.push(() => restarted.close());
  const link = await relayConnection(restarted, { serverId });
  const outcome = await link.auth(device).then(() => "auth_ok", async () => await bounded(link.serverError));
  expect(outcome).toBe("auth_failed");
});

test.each(["available", "missing"])("T70: replay preserves a later admission when the original registry was %s", async registry => {
  const { fixture, service, device, serverId } = await listedPc();
  const dir = fixture.stateDir;
  const path = join(dir, ACCOUNT_DEVICES_FILE);
  const intent = join(dir, "revoke-all.json");
  await fixture.app.stop();
  const old = readFileSync(path, "utf8");
  if (registry === "missing") rmSync(path);
  const offline = startOffline(dir).app;
  let deferred = "";
  try {
    const { devices } = offline.context.services;
    devices.onRevokeAll(() => { deferred = readFileSync(intent, "utf8"); });
    devices.revokeAll();
    if (registry === "missing") deferred = readFileSync(intent, "utf8");
  } finally {
    await offline.stop();
  }

  if (registry === "missing") writeFileSync(path, old);
  const online = relayFixture(false, { stateDir: dir, accountOpensAll: true, accountService: { url: "https://account.test", fetch: service.fetch } });
  const newer = keyOf("later-listed");
  const id = accountDeviceId(serverId, newer);
  try {
    const { devices, accountMailbox } = online.app.context.services;
    const owner = keyOf("later-owner");
    const paired = devices.pairRelay(devices.startPairing().code, "Owner", owner);
    if (!paired) throw new Error("Owner did not pair");
    devices.linkAccountKey(paired.device.id, owner, owner, ACCOUNT);
    service.registerDevice(ACCOUNT, newer, "New tablet");
    expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(rows(dir).map(row => row.id)).toEqual([id]);
  } finally {
    await online.app.stop();
  }

  // Replay the retained intent against the registry a later whole read actually produced.
  writeFileSync(intent, deferred);
  const recovered = await restartOffline(dir);
  expect(recovered.account()).toBe(ACCOUNT);
  expect(rows(dir).map(row => row.id)).toEqual([id]);
  expect(recovered.isTombstoned(newer)).toBe(false);
  expect(recovered.isTombstoned(device.publicKey)).toBe(true);
});

test.each(["identity reset", "local Revoke"] as const)("P8/T41/P10: pending Revoke-all owns the listed row before %s", async action => {
  const { fixture, device } = await listedPc();
  const dir = fixture.stateDir;
  const { devices, relay } = fixture.app.context.services;
  const fault = failReplacement(join(dir, "account-tombstones.json"), device.publicKey);
  try { expect(() => devices.revokeAll()).toThrow("replacement failed"); } finally { fault.mockRestore(); }
  expect(existsSync(join(dir, "revoke-all.json"))).toBe(true);
  expect(rows(dir).map(row => row.id)).toEqual([device.id]);
  expect(existsSync(join(dir, REMOVAL_FILE))).toBe(false);
  if (action === "identity reset") await relay.resetIdentity();
  else devices.revoke(device.id);
  await fixture.app.stop();
  await restartOffline(dir);
  await restartOffline(dir);
  const recovered = await restartOffline(dir);
  expect(recovered.isTombstoned(device.publicKey)).toBe(true);
  expect(rows(dir)).toEqual([]);
  expect(existsSync(join(dir, "revoke-all.json"))).toBe(false);
});

test("P8/T41/P10/T44: identity reset preserves a signed leave's pending drop", async () => {
  const pc = await listedPc();
  const { fixture, device } = pc;
  const dir = fixture.stateDir;
  const fault = failReplacement(join(dir, ACCOUNT_DEVICES_FILE));
  try { await expect(leave(pc)).rejects.toThrow("replacement failed"); } finally { fault.mockRestore(); }
  expect(rows(dir).map(row => row.id)).toEqual([device.id]);
  expect(existsSync(join(dir, JOURNAL_FILE))).toBe(false);
  await fixture.app.context.services.relay.resetIdentity();
  await fixture.app.stop();
  await restartOffline(dir);
  await restartOffline(dir);
  const recovered = await restartOffline(dir);
  expect(recovered.isTombstoned(device.publicKey)).toBe(false);
  expect(rows(dir)).toEqual([]);
});

test.each(["last listed row", "still-listed sibling"] as const)("P8/T41/P10: leave then Revoke-all during one outage (%s)", async scenario => {
  const pc = await listedPc();
  const { fixture, device, serverId, service } = pc;
  const { accountMailbox, devices } = fixture.app.context.services;
  const dir = fixture.stateDir;
  const siblingKey = keyOf("sibling");
  const sibling = accountDeviceId(serverId, siblingKey);
  const expected = [{ kind: "drop" as const, how: "remove", key: device.publicKey, row: device.id, account: ACCOUNT }];
  if (scenario === "still-listed sibling") {
    service.registerDevice(ACCOUNT, siblingKey, "Sibling");
    expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expected.push({ kind: "drop", how: "revoke_all", key: siblingKey, row: sibling, account: ACCOUNT });
  }
  const fault = failReplacement(join(dir, ACCOUNT_DEVICES_FILE));
  try {
    await expect(leave(pc)).rejects.toThrow("replacement failed");
    try { devices.revokeAll(); } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("replacement failed")) throw error;
    }
    expect(rows(dir).map(row => row.id)).toEqual(expected.map(entry => entry.row));
    expect(existsSync(join(dir, JOURNAL_FILE))).toBe(false);
  } finally { fault.mockRestore(); }
  await fixture.app.stop();
  await restartOffline(dir);
  await restartOffline(dir);
  const recovered = await restartOffline(dir);
  expect(recovered.isTombstoned(device.publicKey)).toBe(false);
  expect(recovered.isTombstoned(siblingKey)).toBe(scenario === "still-listed sibling");
  expect(rows(dir)).toEqual([]);
});

test("P8/T41/P10: a journalled Revoke-all after a pending leave keeps the leave's own reason", async () => {
  const pc = await listedPc();
  const { fixture, device } = pc;
  const { devices } = fixture.app.context.services;
  const dir = fixture.stateDir;
  const fault = failReplacement(join(dir, ACCOUNT_DEVICES_FILE));
  try { await expect(leave(pc)).rejects.toThrow("replacement failed"); } finally { fault.mockRestore(); }
  expect(existsSync(join(dir, JOURNAL_FILE))).toBe(false);
  devices.revokeAll();
  await fixture.app.stop();
  await restartOffline(dir);
  const recovered = await restartOffline(dir);
  expect(recovered.isTombstoned(device.publicKey)).toBe(false);
  expect(rows(dir)).toEqual([]);
});

test("offline restart completes a failed row write without losing the local Revoke", async () => {
  const { fixture, device } = await listedPc();
  const dir = fixture.stateDir;
  const fault = failReplacement(join(dir, ACCOUNT_DEVICES_FILE));
  try { expect(() => fixture.app.context.services.devices.revoke(device.id)).toThrow("replacement failed"); }
  finally { fault.mockRestore(); }
  expect(rows(dir).map(row => row.id)).toEqual([device.id]);
  await fixture.app.stop();
  const recovered = await restartOffline(dir);
  expect(recovered.isTombstoned(device.publicKey)).toBe(true);
  const reopened = await restartOffline(dir);
  expect(reopened.has(device.id)).toBe(false);
});
