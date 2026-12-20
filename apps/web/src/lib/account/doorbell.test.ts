import { afterEach, describe, expect, it } from "bun:test";
import { FakeAccountService } from "../../../../../packages/mux/account-service-fake.ts";
import { newRecordId, signAccountRecord } from "../../../../../packages/crypto/account-records.ts";
const PAIR_APPROVAL_MS = 90_000;
import { generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { answerAccountRing, syncAccountDoorbell } from "./doorbell.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { sameSignIn } from "../../../../../packages/account/service-wire.ts";
import { memoryAccountStore, memoryLock, newKey, type AccountStore } from "../../../../../packages/account/store.ts";

const SERVICE = "https://account.example";
const ACCOUNT = "acct_doorbell";
const ENDPOINT = "https://push.ovis.sh/v1/push/phone";
const KEYS = { p256dh: `B${"A".repeat(86)}`, auth: "A".repeat(22) };
const PUSH_METHODS = ["checkPermissions", "requestPermissions", "subscribe", "getSubscription", "unsubscribe", "subscribeAccount", "unsubscribeAccount", "takeRing"];

/** The phone app around the page: its OvisPush plugin, with the permission the phone holds and one ring tapped or not. */
function phoneApp({ permission = "granted", methods = PUSH_METHODS }: { permission?: string; methods?: readonly string[] } = {}) {
  const calls: { method: string; options: Record<string, unknown> | undefined }[] = [];
  let ring = false;
  Object.defineProperty(globalThis, "Capacitor", {
    configurable: true,
    value: {
      isNativePlatform: () => true,
      getPlatform: () => "ios",
      PluginHeaders: [{ name: "OvisPush", methods: methods.map((name) => ({ name })) }],
      nativePromise: async (_plugin: string, method: string, options?: Record<string, unknown>) => {
        calls.push({ method, options });
        if (method === "checkPermissions" || method === "requestPermissions") return { notifications: permission };
        if (method === "subscribeAccount") return { subscription: { endpoint: ENDPOINT, expirationTime: null, keys: KEYS } };
        if (method === "takeRing") { const taken = ring; if (options?.keep !== true) ring = false; return { ring: taken }; }
        return {};
      },
    },
  });
  return { methods: () => calls.map(({ method }) => method), calls, tap: () => { ring = true; }, ringing: () => ring };
}

afterEach(() => { Reflect.deleteProperty(globalThis, "Capacitor"); });

async function until(holds: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let turn = 0; turn < 10_000; turn++) { if (await holds()) return; }
  throw new Error(`gave up waiting for ${what}`);
}

async function signedInStore(fake: FakeAccountService, name: string): Promise<AccountStore> {
  const store = memoryAccountStore();
  await store.set("session", { service: SERVICE, account: ACCOUNT, provider: "github", access_token: fake.issueToken(ACCOUNT), refresh_token: `r-${name}`, expires_at: Date.now() + 3_600_000 });
  return store;
}

async function signedIn(fake: FakeAccountService, name: string): Promise<AccountService> {
  return new AccountService({ store: await signedInStore(fake, name), fetch: fake.fetch, lock: memoryLock() });
}

async function listedPc(service: AccountService, label: string): Promise<string> {
  const key = generateKeyPair().publicKey;
  const serverId = deriveServerId(key);
  await service.putPc(serverId, { label, public_key: Array.from(key, (byte) => byte.toString(16).padStart(2, "0")).join(""), relay: "wss://relay.example" });
  return serverId;
}

describe("the account's doorbell on a phone", () => {
  it("rings a signed-in phone with alerts allowed when another device asks to join, until it signs out", async () => {
    const app = phoneApp();
    const fake = new FakeAccountService();
    const phone = await signedIn(fake, "phone");
    const laptop = await signedIn(fake, "laptop");
    const pc = await listedPc(laptop, "p620");

    await syncAccountDoorbell(phone);
    // subscribed for the account service's own key, never asking for the permission
    expect(app.calls.find(({ method }) => method === "subscribeAccount")?.options).toEqual({ applicationServerKey: "BFakeVapidPublicKeyForTests" });
    expect(app.methods()).not.toContain("requestPermissions");
    await laptop.postAdmission(pc, "Tablet", (await newKey()).public_spki);
    expect(fake.rings().map(({ endpoint }) => endpoint)).toEqual([ENDPOINT]);

    // the same subscription is not put again
    await syncAccountDoorbell(phone);
    expect(fake.requests.filter((request) => request === "PUT /v1/push")).toHaveLength(1);

    await phone.signOut();
    expect(fake.requests).toContain("DELETE /v1/push");
    await syncAccountDoorbell(phone);
    expect(app.methods()).toContain("unsubscribeAccount");
    await laptop.postAdmission(pc, "Other tablet", (await newKey()).public_spki);
    expect(fake.rings()).toHaveLength(1);
  });

  it("goes with a sign-in that another takes the place of, so the phone is rung once and not after it signs out", async () => {
    phoneApp();
    // adding a way in (installMethodLink), whose sign-in replaces the one that asked and ends it at the service; and
    // the phone app's sign-in again in place (installSignInAgain), whose old sign-in is only forgotten here
    for (const replace of ["link", "again"] as const) {
      const fake = new FakeAccountService();
      const store = await signedInStore(fake, "phone");
      const phone = new AccountService({ store, fetch: fake.fetch, lock: memoryLock() });
      const laptop = await signedIn(fake, "laptop");
      const pc = await listedPc(laptop, "p620");
      await syncAccountDoorbell(phone);
      const before = (await store.get("session"))!;
      const generation = (await store.get("generation"))!;
      const after = { ...before, access_token: fake.issueToken(ACCOUNT), refresh_token: `r-phone-${replace}`, sign_in_id: replace, sign_in_generation: generation };
      if (replace === "link") await phone.installMethodLink({ generation, session: before }, after);
      else expect(await AccountService.storeSignIn(store, after, { wanted: (current) => current !== undefined && sameSignIn(current, before), replacing: before, fetch: fake.fetch })).toBe(true);
      await syncAccountDoorbell(phone);
      await laptop.postAdmission(pc, "Tablet", (await newKey()).public_spki);
      expect([replace, fake.rings().length]).toEqual([replace, 1]);

      await phone.signOut();
      await laptop.postAdmission(pc, "Other tablet", (await newKey()).public_spki);
      expect([replace, fake.rings().length]).toEqual([replace, 1]);
    }
  });

  it("is removed before Sign out every device ends this sign-in, while its token still can", async () => {
    phoneApp();
    const fake = new FakeAccountService();
    const store = await signedInStore(fake, "phone");
    const phone = new AccountService({ store, fetch: fake.fetch, lock: memoryLock() });
    await syncAccountDoorbell(phone);
    const generation = await store.get("generation");
    await phone.signOutEverywhere();
    expect(fake.requests.filter((request) => request.endsWith("/v1/push") || request.endsWith("/v1/signout/all"))).toEqual(["PUT /v1/push", "DELETE /v1/push", "POST /v1/signout/all"]);
    expect(await store.get("session")).toBeUndefined();
    expect(await store.get("doorbell")).toBeUndefined();
    expect(await store.get("generation")).not.toBe(generation);
  });

  it("removing this device waits for its outstanding PUT and deletes the subscription before accepting a matching removal receipt", async () => {
    phoneApp();
    const fake = new FakeAccountService();
    const store = await signedInStore(fake, "phone");
    const putArrived = Promise.withResolvers<void>(), releasePut = Promise.withResolvers<void>();
    const calls: string[] = [];
    const key = await newKey();
    const record = await signAccountRecord({ v: 1, kind: "remove", key: key.public_spki, signer: key.public_spki, account: ACCOUNT, issued_at: new Date().toISOString(), id: newRecordId() }, key.private_key);
    const phone = new AccountService({ store, fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === "/v1/push" && init?.method === "PUT") { putArrived.resolve(); await releasePut.promise; }
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path === "/v1/devices/remove") return Response.json({ id: record.id });
      return fake.fetch(input, init);
    } });
    const syncing = syncAccountDoorbell(phone);
    await putArrived.promise;
    const removing = phone.removeRegisteredDevice(record);
    // Once the marker has been taken, the service still has not seen DELETE or removal.
    try {
      await until(async () => await store.get("doorbell") === undefined, "the pending doorbell to be taken");
      expect(calls).toEqual(["GET /v1/push/key"]);
    } finally {
      releasePut.resolve();
      await Promise.all([syncing, removing]);
    }
    expect(calls.slice(1)).toEqual(["PUT /v1/push", "DELETE /v1/push", "POST /v1/devices/remove"]);
    expect(await store.get("session")).toBeUndefined();
    expect(await store.get("doorbell")).toBeUndefined();
  });

  it("a refused subscription deletion leaves this sign-in and retries DELETE before self-removal", async () => {
    phoneApp();
    const fake = new FakeAccountService();
    const store = await signedInStore(fake, "phone");
    const key = await newKey();
    const record = await signAccountRecord({ v: 1, kind: "remove", key: key.public_spki, signer: key.public_spki, account: ACCOUNT, issued_at: new Date().toISOString(), id: newRecordId() }, key.private_key);
    const writes: string[] = [];
    const phone = new AccountService({ store, fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (init?.method === "DELETE" || path === "/v1/devices/remove") writes.push(path);
      if (path === "/v1/push" && init?.method === "DELETE" && writes.length === 1) return Response.json({}, { status: 503 });
      if (path === "/v1/devices/remove") return Response.json({ id: record.id });
      return fake.fetch(input, init);
    } });
    await syncAccountDoorbell(phone);
    await expect(phone.removeRegisteredDevice(record)).rejects.toMatchObject({ status: 503 });
    expect(await phone.session()).toMatchObject({ account: ACCOUNT });
    expect(await store.get("doorbell")).toMatchObject({ endpoint: ENDPOINT, confirmed: false });
    await phone.removeRegisteredDevice(record);
    expect(writes).toEqual(["/v1/push", "/v1/push", "/v1/devices/remove"]);
    expect(await store.get("session")).toBeUndefined();
  });

  it("is removed by a sign-out that lands while it is being put", async () => {
    phoneApp();
    const fake = new FakeAccountService();
    const answered = Promise.withResolvers<void>();
    let landed = false;
    // the service took the PUT, and its answer is still on the way back
    const send: typeof fake.fetch = async (input, init) => {
      const response = await fake.fetch(input, init);
      if (init?.method === "PUT" && new URL(String(input)).pathname === "/v1/push") { landed = true; await answered.promise; }
      return response;
    };
    const phone = new AccountService({ store: await signedInStore(fake, "phone"), fetch: send, lock: memoryLock() });
    const laptop = await signedIn(fake, "laptop");
    const pc = await listedPc(laptop, "p620");

    const syncing = syncAccountDoorbell(phone);
    await until(() => landed, "the PUT at the service");
    const out = phone.signOut();
    answered.resolve();
    // the put answers for a sign-in that has ended: the sync fails, as its watcher expects (watchAccountDoorbell)
    await Promise.all([syncing.catch(() => undefined), out]);
    expect(fake.requests.filter((request) => request.endsWith("/v1/push") || request.endsWith("/v1/signout"))).toEqual(["PUT /v1/push", "DELETE /v1/push", "POST /v1/signout"]);
    await laptop.postAdmission(pc, "Tablet", (await newKey()).public_spki);
    expect(fake.rings()).toEqual([]);
  });

  it("subscribes nothing while the phone has not allowed notifications, and asks for nothing", async () => {
    const app = phoneApp({ permission: "prompt" });
    const fake = new FakeAccountService();
    await syncAccountDoorbell(await signedIn(fake, "phone"));
    expect(app.methods()).not.toContain("subscribeAccount");
    expect(app.methods()).not.toContain("requestPermissions");
    expect(fake.requests).not.toContain("PUT /v1/push");
  });
});

describe("a tapped ring", () => {
  it("opens the PC this device can open where a join waits, and nothing for an old one or one already on screen", async () => {
    const app = phoneApp();
    let clock = Date.now();
    const fake = new FakeAccountService(() => clock);
    const phone = await signedIn(fake, "phone");
    const laptop = await signedIn(fake, "laptop");
    const paired = await listedPc(laptop, "p620");
    const elsewhere = await listedPc(laptop, "office");
    await laptop.postAdmission(paired, "Tablet", (await newKey()).public_spki);
    clock += 1_000;
    // a join at a PC this phone has no pairing with: it could not approve it there
    await laptop.postAdmission(elsewhere, "Tablet", (await newKey()).public_spki);
    const opened: string[] = [];
    const answer = (here: string | null) => answerAccountRing({ service: phone, devices: async () => [{ server_id: paired }], here: () => here, open: (serverId) => opened.push(serverId), now: () => clock });

    await answer(null);
    expect(opened).toEqual([]);
    app.tap();
    await answer(null);
    expect(opened).toEqual([paired]);

    app.tap();
    await answer(paired);
    expect(opened).toEqual([paired]);

    clock += PAIR_APPROVAL_MS;
    app.tap();
    await answer(null);
    expect(opened).toEqual([paired]);
  });

  it("stays the phone's until its answer is decided, and tells the page at once that a ring is being answered", async () => {
    const app = phoneApp();
    const fake = new FakeAccountService();
    const phone = await signedIn(fake, "phone");
    const laptop = await signedIn(fake, "laptop");
    const paired = await listedPc(laptop, "p620");
    await laptop.postAdmission(paired, "Tablet", (await newKey()).public_spki);
    const devices = Promise.withResolvers<readonly { server_id: string }[]>();
    let read = false, told = 0;
    const opened: string[] = [];
    app.tap();
    const answering = answerAccountRing({ service: phone, devices: () => { read = true; return devices.promise; }, here: () => null, open: (serverId) => opened.push(serverId), ringing: () => { told++; } });
    await until(() => read, "the read of this device's PCs");
    // a page that goes now (the launch's own PC, a reload) leaves the ring to the next page
    expect(app.ringing()).toBe(true);
    expect(told).toBe(1);
    devices.resolve([{ server_id: paired }]);
    await answering;
    expect(opened).toEqual([paired]);
    expect(app.ringing()).toBe(false);
  });

  it("is kept for another try when the read of joins or of this device's PCs fails, and taken by one that read nothing waiting", async () => {
    const app = phoneApp();
    const fake = new FakeAccountService();
    const phone = await signedIn(fake, "phone");
    const laptop = await signedIn(fake, "laptop");
    const paired = await listedPc(laptop, "p620");
    await laptop.postAdmission(paired, "Tablet", (await newKey()).public_spki);
    const opened: string[] = [];
    let reachable = false;
    const answer = () => answerAccountRing({ service: phone, devices: async () => { if (!reachable) throw new Error("the device store did not answer"); return [{ server_id: paired }]; }, here: () => null, open: (serverId) => opened.push(serverId) });
    app.tap();
    await expect(answer()).rejects.toThrow("the device store did not answer");
    expect(app.ringing()).toBe(true);
    reachable = true;
    await answer();
    expect(opened).toEqual([paired]);
    expect(app.ringing()).toBe(false);

    // read, and nothing this device can open waits: the ring is answered all the same
    app.tap();
    await answerAccountRing({ service: phone, devices: async () => [], here: () => null, open: (serverId) => opened.push(serverId) });
    expect(opened).toEqual([paired]);
    expect(app.ringing()).toBe(false);
  });
});
