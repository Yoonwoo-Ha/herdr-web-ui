import { afterEach, expect, test } from "bun:test";
import { accountDeviceId, exportAccountKey } from "../../shared/account-records.ts";
import { FakeAccountService } from "../../shared/account-service-fake.ts";
import type { PairedDevice } from "../../shared/protocol.ts";
import { ACCOUNT_OPENS_ALL_FEATURE } from "../../shared/relay-mux.ts";
import { accountRowOf, blockAccountDevice, readAccountDevices, removableInAccount } from "../../src/lib/account/removeDevice.ts";
import { AccountService } from "../../src/lib/account/service.ts";
import { memoryAccountStore, memoryLock } from "../../src/lib/account/store.ts";
import { bounded, relayAccountFixture, relayConnection } from "../relay/test-helpers.ts";
import { ACCOUNT, registerSnapshotPc } from "./listed-pc.test-helpers.ts";

const SERVICE = "https://account.test";
const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });

async function accountKey() {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { keys, spki: await exportAccountKey(keys.publicKey) };
}

async function pcIn(service: FakeAccountService) {
  const { fixture } = await relayAccountFixture("drive", ACCOUNT, { accountOpensAll: true, accountService: { url: SERVICE, fetch: service.fetch } });
  closes.push(() => fixture.close());
  return { fixture, serverId: await registerSnapshotPc(service, fixture) };
}

// the staging run of pc-list-sync: the trash on PC A's row of a phone the account let in removed it from A alone, and
// PC B kept letting the same phone in at 0, 60 and 360 seconds
test("a phone removed from PC A's device list leaves the account, and PC B lets it go at its next read", async () => {
  const service = new FakeAccountService();
  service.opensAll = true;
  service.deviceRemoval = true;
  const a = await pcIn(service);
  const b = await pcIn(service);
  // this browser's sign-in registered its key first; the phone signed in after it
  const token = service.issueToken(ACCOUNT, { twoStep: true });
  const signer = await accountKey();
  const signerNo = service.registerSessionKey(token, signer.spki, "Ovis Desktop");
  const phone = await accountKey();
  service.registerDevice(ACCOUNT, phone.spki, "Ovis app (Android)");
  for (const pc of [a, b]) expect(await pc.fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });

  const onB = { keys: phone.keys, publicKey: phone.spki, id: accountDeviceId(b.serverId, phone.spki) };
  const link = await relayConnection(b.fixture, { serverId: b.serverId });
  expect(await bounded(Promise.race([link.auth(onB, [ACCOUNT_OPENS_ALL_FEATURE]), link.serverError]))).toMatchObject({ device_id: onB.id });

  // PC A's own window reads its list: the phone's row carries the key the account let in
  const listed = await fetch(`http://127.0.0.1:${a.fixture.app.port}/api/devices`);
  const rowOnA = (await listed.json() as { devices: PairedDevice[] }).devices.find((device) => device.id === accountDeviceId(a.serverId, phone.spki));
  expect(rowOnA).toMatchObject({ through_account: true, account_device_key: phone.spki });

  const store = memoryAccountStore();
  await store.set("session", { service: SERVICE, account: ACCOUNT, provider: "google", access_token: token, refresh_token: "r-desktop", expires_at: Date.now() + 3_600_000, sign_in_id: "desktop" });
  const key = { account: ACCOUNT, sign_in_id: "desktop", key: { private_key: signer.keys.privateKey, public_spki: signer.spki }, no: signerNo };
  await store.set("signin_key", key);
  const client = new AccountService({ store, fetch: service.fetch, lock: memoryLock() });
  const session = await client.session();
  if (session === undefined) throw new Error("The client is not signed in");
  const devices = await readAccountDevices(session, client, store);
  if (devices === "legacy") throw new Error("The account lists no devices to remove");
  const row = accountRowOf(rowOnA!, devices.rows);
  expect(row?.key).toBe(phone.spki);
  expect(removableInAccount(row!, devices, true)).toBe(true);
  await blockAccountDevice(client.forSignIn(session), ACCOUNT, row!, key);

  // B never heard of A's list: the account's word reaches it at its next read, and the phone's session there ends
  expect(await b.fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(await bounded(link.serverError)).toBe("auth_revoked");
  expect(b.fixture.app.context.services.devices.has(onB.id)).toBe(false);
  const again = await relayConnection(b.fixture, { serverId: b.serverId });
  expect(await bounded(Promise.race([again.auth(onB, [ACCOUNT_OPENS_ALL_FEATURE]).then(() => "let in", () => "refused"), again.serverError.then(() => "refused")]))).toBe("refused");
});

test("a device older than this sign-in's key is not offered for removal from the account", async () => {
  const service = new FakeAccountService();
  service.opensAll = true;
  service.deviceRemoval = true;
  const phone = await accountKey();
  service.registerDevice(ACCOUNT, phone.spki, "Ovis app (Android)");
  const token = service.issueToken(ACCOUNT, { twoStep: true });
  const signer = await accountKey();
  const signerNo = service.registerSessionKey(token, signer.spki, "Ovis Desktop");
  const store = memoryAccountStore();
  await store.set("session", { service: SERVICE, account: ACCOUNT, provider: "google", access_token: token, refresh_token: "r-desktop", expires_at: Date.now() + 3_600_000, sign_in_id: "desktop" });
  await store.set("signin_key", { account: ACCOUNT, sign_in_id: "desktop", key: { private_key: signer.keys.privateKey, public_spki: signer.spki }, no: signerNo });
  const client = new AccountService({ store, fetch: service.fetch, lock: memoryLock() });
  const devices = await readAccountDevices((await client.session())!, client, store);
  if (devices === "legacy") throw new Error("The account lists no devices to remove");
  const row = accountRowOf({ through_account: true, account_device_key: phone.spki }, devices.rows)!;
  expect(removableInAccount(row, devices, true)).toBe(false);
  expect(removableInAccount(row, { ...devices, olderRemoval: true }, true)).toBe(true);
  // a page that manages no account (a plain browser on the PC's address) removes it from that PC alone
  expect(removableInAccount(row, { ...devices, olderRemoval: true }, false)).toBe(false);
});
