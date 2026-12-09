import { afterEach, expect, spyOn, test } from "bun:test";
import { accountDeviceId, exportAccountKey } from "../../shared/account-records.ts";
import { FakeAccountService } from "../../shared/account-service-fake.ts";
import type { PairedDevice } from "../../shared/protocol.ts";
import { windowPcId } from "../../shared/machines.ts";
import { ACCOUNT_OPENS_ALL_FEATURE } from "../../shared/relay-mux.ts";
import { accountRowOf, blockAccountDevice, DISCONNECT_STATUS, readAccountDevices, refreshConnectedPcs, removableInAccount } from "../../src/lib/account/removeDevice.ts";
import { handleMachineRequest } from "../machine-api.ts";
import type { MachineManager } from "../machines.ts";
import { AccountService } from "../../src/lib/account/service.ts";
import { memoryAccountStore, memoryLock } from "../../src/lib/account/store.ts";
import { bounded, relayAccountFixture, relayConnection, relayDevice, TestClock } from "../relay/test-helpers.ts";
import { ACCOUNT, registerSnapshotPc } from "./listed-pc.test-helpers.ts";
import { AccountMailbox } from "./mailbox.ts";
import { keepShellAccount } from "../../src/lib/account/hostedSignIn.ts";
import { myPcs } from "../../src/lib/account/myPcs.ts";
import { refreshAccountPeers } from "../../src/lib/relay/removalRefresh.ts";
import { pcAccountStatus } from "../../src/lib/account/join.ts";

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

test("a removal from the account list ends both account-key sessions without a timer pull", async () => {
  const service = new FakeAccountService();
  service.opensAll = service.deviceRemoval = true;
  const periodic = spyOn(AccountMailbox.prototype, "start").mockImplementation(() => {});
  closes.push(() => periodic.mockRestore());
  const token = service.issueToken(ACCOUNT, { twoStep: true });
  const signer = await accountKey(), target = await accountKey();
  const no = service.registerSessionKey(token, signer.spki, "Phone");
  const targetNo = service.registerDevice(ACCOUNT, target.spki, "Lost browser");
  const pcs = await Promise.all([pcIn(service), pcIn(service)] as const);
  const sessions = await Promise.all(pcs.map(async ({ fixture, serverId }) => {
    await fixture.app.context.services.accountMailbox.pull();
    const signIn = async (device: typeof target) => {
      const id = accountDeviceId(serverId, device.spki);
      const link = await relayConnection(fixture, { serverId });
      expect(await link.auth({ keys: device.keys, publicKey: device.spki, id }, [ACCOUNT_OPENS_ALL_FEATURE])).toMatchObject({ device_id: id });
      return link;
    };
    return { serverId, signIn, removed: await signIn(target) };
  }));
  const store = memoryAccountStore();
  await store.set("session", { service: SERVICE, account: ACCOUNT, provider: "google", access_token: token, refresh_token: "r", expires_at: Date.now() + 3_600_000, sign_in_id: "phone" });
  const client = new AccountService({ store, fetch: service.fetch, lock: memoryLock() });
  const key = { account: ACCOUNT, sign_in_id: "phone", no, key: { private_key: signer.keys.privateKey, public_spki: signer.spki } };
  const listed = myPcs(await client.listPcs(), [], { now: Date.now(), account: ACCOUNT, registered: true });
  const first = sessions[0]!, second = sessions[1]!;
  const live = await first.signIn(signer);
  let oldReads = 0;
  const shell = {
    signOut() {}, leave: async () => ({ left: true, message: null }), deleteAccount: async () => null, signOutEverywhere: async () => null,
    refreshPcs: () => refreshAccountPeers([...listed, { ...listed[0]!, server_id: "old" }], { key, devices: [],
      mayOpen: async id => id === second.serverId,
      live: id => id === first.serverId ? { fetch: path => live.open(String(path)).response }
        : id === "old" ? { fetch: async () => { oldReads++; return new Response(null, { status: 404 }); } } : null,
      open: async device => {
        if (device.server_id !== second.serverId) throw new Error("Unexpected connection");
        const link = await relayConnection(pcs[1].fixture, { serverId: second.serverId });
        await link.auth({ id: device.device_id!, publicKey: device.public_spki, keys: { ...signer.keys, privateKey: device.private_key } }, [ACCOUNT_OPENS_ALL_FEATURE]);
        return { fetch: path => link.open(String(path)).response, close: () => link.stop() };
      },
    }),
  };
  keepShellAccount(shell);
  try {
    await blockAccountDevice(client, ACCOUNT, { key: target.spki, no: targetNo }, key);
    const ends = await Promise.all(sessions.map(({ removed }) => bounded(removed.serverError, 3_000).catch(() => "still open")));
    expect(ends).toEqual(["auth_revoked", "auth_revoked"]);
    expect(oldReads).toBe(1);
  } finally { keepShellAccount(null); }
});

// the desktop has no hosted shell: its Disconnect reaches another PC only through its own server's PC routes, and only
// the PCs its own window drives; that PC ends the device's session at once, not at its five-minute read
test("a Disconnect on the desktop ends the device's session on a PC its own server holds, without a timer pull", async () => {
  const service = new FakeAccountService();
  service.opensAll = service.deviceRemoval = true;
  const periodic = spyOn(AccountMailbox.prototype, "start").mockImplementation(() => {});
  closes.push(() => periodic.mockRestore());
  const token = service.issueToken(ACCOUNT, { twoStep: true });
  const signer = await accountKey(), target = await accountKey();
  const no = service.registerSessionKey(token, signer.spki, "Ovis Desktop");
  const targetNo = service.registerDevice(ACCOUNT, target.spki, "Lost phone");
  const other = await pcIn(service);
  await other.fixture.app.context.services.accountMailbox.pull();
  const removed = await relayConnection(other.fixture, { serverId: other.serverId });
  const id = accountDeviceId(other.serverId, target.spki);
  expect(await removed.auth({ keys: target.keys, publicKey: target.spki, id }, [ACCOUNT_OPENS_ALL_FEATURE])).toMatchObject({ device_id: id });
  const store = memoryAccountStore();
  await store.set("session", { service: SERVICE, account: ACCOUNT, provider: "google", access_token: token, refresh_token: "r", expires_at: Date.now() + 3_600_000, sign_in_id: "desktop" });
  const client = new AccountService({ store, fetch: service.fetch, lock: memoryLock() });
  await blockAccountDevice(client, ACCOUNT, { key: target.spki, no: targetNo },
    { account: ACCOUNT, sign_in_id: "desktop", no, key: { private_key: signer.keys.privateKey, public_spki: signer.spki } });
  // the desktop window's own server: it holds the other PC as a connected PC and passes its routes on (machine-api.ts)
  // that PC as the own window's roster lists it: opened with the window's sign-in key, so watched by everyone else
  // (server/machines.ts), and a PC this window only watches, which is asked nothing
  const driven = windowPcId(other.serverId);
  const roster = [{ id: driven, kind: "relay", name: "Other PC", state: "connected", view_only: true, own_window_drives: true },
    { id: "watched", kind: "relay", name: "Watched PC", state: "connected", view_only: true }];
  const manager = { endpoint: (pc: string) => pc === driven ? { url: `http://127.0.0.1:${other.fixture.app.port}`, token: "" } : undefined,
    trackTerminal: () => () => undefined } as unknown as MachineManager;
  const passed: string[] = [];
  const real = globalThis.fetch;
  const page = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (!path.startsWith("/")) return real(input, init);
    passed.push(path);
    if (path.startsWith("/api/machines?")) return Response.json({ machines: roster });
    if (path.startsWith("/api/machines/")) return handleMachineRequest(new Request(`http://127.0.0.1${path}`, init), manager);
    return Response.json({ account: ACCOUNT });
  }, { preconnect: real.preconnect }));
  try { await refreshConnectedPcs(); } finally { page.mockRestore(); }
  expect(passed.filter(path => path.startsWith("/api/machines/"))).toEqual([`/api/machines/${driven}/${DISCONNECT_STATUS}`]);
  expect(await bounded(removed.serverError, 3_000).catch(() => "still open")).toBe("auth_revoked");
});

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

test("a newer signed-in managing device can disconnect an older device", async () => {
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
  expect(removableInAccount(row, devices, true)).toBe(true);
  // a page that manages no account (a plain browser on the PC's address) removes it from that PC alone
  expect(removableInAccount(row, devices, false)).toBe(false);
});

test("an enrollment peer check reads again after a Disconnect without waiting for the hint cooldown", async () => {
  const service = new FakeAccountService();
  service.opensAll = true;
  const pc = await pcIn(service);
  const { devices } = pc.fixture.app.context.services;
  devices.useClock(new TestClock());
  const local = (path: string) => fetch(`http://127.0.0.1:${pc.fixture.app.port}${path}`);
  const first = await local("/api/account/status?fresh=1&reason=disconnect");
  expect(await first.json()).toMatchObject({ fresh: true });
  const target = await accountKey();
  service.registerDevice(ACCOUNT, target.spki, "New device");
  // Keep the hint clock frozen. Enrollment needs a read after its request, not the hint's older answer.
  expect(await bounded(pcAccountStatus(local, { fresh: true }), 1_000).catch(() => null)).toMatchObject({ fresh: true });
  expect(devices.has(accountDeviceId(pc.serverId, target.spki))).toBe(true);
});

test("a driving pairing outside the account shares one trailing Disconnect read and cannot revoke a listed key", async () => {
  const service = new FakeAccountService();
  service.opensAll = true;
  const pc = await pcIn(service);
  const target = await accountKey();
  service.registerDevice(ACCOUNT, target.spki, "Phone");
  const removed = await accountKey();
  service.registerDevice(ACCOUNT, removed.spki, "Removed");
  const { devices, accountMailbox } = pc.fixture.app.context.services;
  const clock = new TestClock();
  devices.useClock(clock);
  const outside = await relayDevice(pc.fixture, "drive");
  const link = await relayConnection(pc.fixture, { serverId: pc.serverId });
  await link.auth(outside);
  const hint = () => link.open("/api/account/status?fresh=1&reason=disconnect").response.then(r => r.json());
  expect(await hint()).toMatchObject({ fresh: true });
  const id = accountDeviceId(pc.serverId, target.spki);
  expect(devices.has(id)).toBe(true);
  const retired = accountDeviceId(pc.serverId, removed.spki);
  expect(devices.has(retired)).toBe(true);
  service.removeDevice(ACCOUNT, removed.spki);
  const pulls = spyOn(accountMailbox, "pull");
  const queued = Promise.withResolvers<void>();
  const freshen = accountMailbox.freshen.bind(accountMailbox);
  let arrivals = 0;
  const arrival = spyOn(accountMailbox, "freshen").mockImplementation(reason => {
    const read = freshen(reason);
    if (++arrivals === 4) queued.resolve();
    return read;
  });
  try {
    const reads = Array.from({ length: 4 }, hint);
    await bounded(queued.promise, 1_000);
    expect(pulls).not.toHaveBeenCalled();
    clock.advance(4_000);
    for (const response of await bounded(Promise.all(reads), 1_000)) expect(response).toMatchObject({ fresh: true });
    expect(devices.has(id)).toBe(true);
    expect(devices.has(retired)).toBe(false);
    expect(pulls).toHaveBeenCalledTimes(1);
  } finally { pulls.mockRestore(); arrival.mockRestore(); }
});
