import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeAccountService } from "../../../packages/mux/account-service-fake.ts";
import { accountDeviceId, exportAccountKey } from "../../../packages/crypto/account-records.ts";
import { privateStateFs } from "../platform/private-state.ts";
import { rotateRelayIdentity } from "../relay/identity.ts";
import { relayConnection, relayFixture } from "../relay/test-helpers.ts";
import { ACCOUNT_DEVICES_FILE } from "./account-devices.ts";
import { ACCOUNT, createListedPc, pressInto } from "./listed-pc.test-helpers.ts";
import { askRecovery } from "./recovery.ts";

const closes: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); });

/** A PC in an account whose folder has no list of the account's devices, as one the account does not list never gets one. */
async function unlistedPc() {
  const listed = await createListedPc(close => closes.push(close));
  const dir = listed.fixture.stateDir;
  await listed.fixture.app.stop();
  const saved = readFileSync(join(dir, ACCOUNT_DEVICES_FILE), "utf8");
  rmSync(join(dir, ACCOUNT_DEVICES_FILE));
  let answers = false;
  const restarted = relayFixture(false, { stateDir: dir, accountOpensAll: true, accountService: { url: "https://account.test",
    fetch: async request => answers ? listed.service.fetch(request) : new Response("{}", { status: 503 }) } });
  closes.push(() => restarted.close());
  return { ...listed, dir, saved, restarted, answer: () => { answers = true; } };
}

/** The PC's `ovis logout`, and what its Revoke all left behind. */
async function logOut(dir: string) {
  const { account, server_id } = await askRecovery(dir, { act: "account_status" }) as { account: string; server_id: string };
  return askRecovery(dir, { act: "revoke_all", account, server_id });
}
const intent = (dir: string) => existsSync(join(dir, "revoke-all.json"));

test("a logout on a PC with no list of its account's devices says it waits, and the next login ends the wait without a restart", async () => {
  const { dir, restarted, service, device, serverId, member, answer } = await unlistedPc();
  const { services } = restarted.app.context, { devices } = services;
  expect(await logOut(dir)).toEqual({ revoked: 1, closed: expect.stringContaining("this PC is added to an account again") });
  expect([devices.account(), devices.failsClosed, intent(dir)]).toEqual([null, true, true]);
  answer();
  await pressInto(service, services);
  expect([devices.account(), devices.accountError, intent(dir)]).toEqual([ACCOUNT, null, false]);
  expect(await services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  const link = await relayConnection(restarted, { serverId });
  await link.auth(device);
  // the device the logout revoked by name stays out
  expect(devices.isTombstoned(member.publicKey)).toBe(true);
});

test("pairing a device at the PC ends the wait too", async () => {
  const { dir, restarted } = await unlistedPc();
  const { devices } = restarted.app.context.services;
  await logOut(dir);
  devices.startOver();
  expect([devices.failsClosed, intent(dir), devices.gated]).toEqual([false, false, true]);
});

test("a list put back while the logout waits is not written over: its devices stay out, at the next start too", async () => {
  const { dir, restarted, device, saved } = await unlistedPc();
  const { devices } = restarted.app.context.services;
  await logOut(dir);
  writeFileSync(join(dir, ACCOUNT_DEVICES_FILE), saved, { mode: 0o600 });
  devices.startOver();
  expect([devices.failsClosed, intent(dir), readFileSync(join(dir, ACCOUNT_DEVICES_FILE), "utf8")]).toEqual([true, true, saved]);
  await restarted.app.stop();
  const again = relayFixture(false, { stateDir: dir, accountOpensAll: true, accountService: { url: "off" } });
  closes.push(() => again.close());
  expect(again.app.context.services.devices.isTombstoned(device.publicKey)).toBe(true);
  expect(intent(dir)).toBe(false);
});

test("a list put back while the new one is on its way to the disk stays too", async () => {
  const { dir, restarted, saved } = await unlistedPc();
  const { devices } = restarted.app.context.services, path = join(dir, ACCOUNT_DEVICES_FILE), flush = privateStateFs.fsyncSync;
  await logOut(dir);
  const during = spyOn(privateStateFs, "fsyncSync").mockImplementation((fd) => { flush(fd); if (!existsSync(path)) writeFileSync(path, saved, { mode: 0o600 }); });
  try { devices.startOver(); } finally { during.mockRestore(); }
  expect([readFileSync(path, "utf8"), devices.failsClosed, intent(dir)]).toEqual([saved, true, true]);
});

test("a list restored between the last check and publication stays too", async () => {
  const { dir, restarted, saved } = await unlistedPc();
  const { devices } = restarted.app.context.services, path = join(dir, ACCOUNT_DEVICES_FILE), link = privateStateFs.linkSync;
  await logOut(dir);
  const raced = spyOn(privateStateFs, "linkSync").mockImplementation((from, to) => {
    writeFileSync(path, saved, { mode: 0o600 });
    link(from, to);
  });
  try { devices.startOver(); } finally { raced.mockRestore(); }
  expect([readFileSync(path, "utf8"), devices.failsClosed, intent(dir)]).toEqual([saved, true, true]);
});

test("where the disk takes the new list but not the end of the logout, the next pairing at the PC ends it", async () => {
  const { dir, restarted } = await unlistedPc();
  const { devices } = restarted.app.context.services, rename = privateStateFs.renameSync;
  await logOut(dir);
  const fails = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => { if (!String(to).endsWith(ACCOUNT_DEVICES_FILE)) throw new Error("planted write failure"); rename(from, to); });
  try { expect(() => { devices.startOver(); }).toThrow("planted write failure"); } finally { fails.mockRestore(); }
  expect([existsSync(join(dir, ACCOUNT_DEVICES_FILE)), devices.failsClosed, intent(dir)]).toEqual([true, true, true]);
  devices.startOver();
  expect([devices.failsClosed, intent(dir), devices.startPairing().code.length > 0]).toEqual([false, false, true]);
});

test("an account device is counted, stays out after a logout and a new add, and comes back by a new sign-in of its own", async () => {
  const service = new FakeAccountService();
  const fixture = relayFixture(false, { accountOpensAll: true, accountService: { url: "https://account.test", fetch: request => service.fetch(request) } });
  closes.push(() => fixture.close());
  const { stateDir } = fixture, serverId = rotateRelayIdentity(stateDir).server_id, { services } = fixture.app.context, { devices } = services;
  const signIn = async () => {
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]), publicKey = await exportAccountKey(keys.publicKey);
    service.registerDevice(ACCOUNT, publicKey, "Phone");
    return { keys, publicKey, id: accountDeviceId(serverId, publicKey) };
  };
  const before = await signIn();
  await pressInto(service, services);
  expect(devices.accountRows().members).toBe(1);
  await logOut(stateDir);
  expect(devices.accountRows().members).toBe(0);
  await pressInto(service, services);
  expect([devices.isTombstoned(before.publicKey), devices.accountRows().members]).toEqual([true, 0]);
  await expect((await relayConnection(fixture, { serverId })).auth(before)).rejects.toThrow();
  const after = await signIn();
  await services.accountMailbox.readSnapshot();
  expect(devices.accountRows().members).toBe(1);
  await (await relayConnection(fixture, { serverId })).auth(after);
});
