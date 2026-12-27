/**
 * A PC that cannot tell who its devices are, and a phone nobody removed. The page deletes its key for good on
 * `auth_failed` and `auth_revoked` (forgetsDevice in next/bridge/lib/relay/shellState.ts), so neither may be the
 * answer. Nobody gets in meanwhile.
 */
import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBunRelay } from "../../relay/bun.ts";
import { pairingTakesOver } from "../../../next/bridge/lib/relay/pcHub.ts";
import { failureOf, forgetsDevice } from "../../../next/bridge/lib/relay/shellState.ts";
import { openRelayTransport } from "../../../next/bridge/lib/relay/transport.ts";
import { ACCOUNT_OPENS_ALL_FEATURE, MuxProtocolError } from "../../../packages/mux/relay-mux.ts";
import { accountDeviceId } from "../../../packages/crypto/account-records.ts";
import { FakeAccountService } from "../../../packages/mux/account-service-fake.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import { decodeOffer } from "../../../packages/mux/relay-offer.ts";
import { ACCOUNT, createListedPc, pressInto } from "../account/listed-pc.test-helpers.ts";
import { createServer } from "../index.ts";
import { privateStateFs } from "../platform/private-state.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { RelayService } from "./service.ts";
import { bounded, deferred, relayConnection, relayDevice, relayFixture } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

class Store implements RelayDeviceStore {
  private readonly rows = new Map<string, RelayDevice>();
  async get(id: string) { return this.rows.get(id); }
  async update(id: string, change: (current: RelayDevice | undefined) => RelayDevice) { const next = change(this.rows.get(id)); this.rows.set(id, next); return next; }
  async list() { return [...this.rows.values()]; }
  async remove(id: string) { this.rows.delete(id); }
}

type Pc = ReturnType<typeof relayFixture>;
type Phone = Awaited<ReturnType<typeof relayDevice>>;

function pcWithStep2(): Pc {
  const pc = relayFixture(false, { accountOpensAll: true });
  cleanup.push(() => pc.close());
  return pc;
}

/** The store as a PC that fails closed has it, until the returned call. */
function failClosed(devices: DeviceStore): () => void {
  Object.defineProperty(devices, "failsClosed", { configurable: true, get: () => true });
  return () => { Reflect.deleteProperty(devices, "failsClosed"); };
}

async function signIn(pc: Pc, phone: Phone): Promise<string> {
  const link = await relayConnection(pc);
  return await link.auth(phone).then(() => "admitted", () => bounded(link.serverError));
}

it("a PC that cannot read devices.json does not tell a paired phone that it was removed, and lets it in again once the file is back", async () => {
  const relay = startBunRelay({ port: 0 });
  cleanup.push(() => relay.stop());
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-unreadable-"));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const local = (url: string) => { const target = new URL(url); return `ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`; };
  const start = async () => {
    const synced = deferred<void>();
    const service = new RelayService({
      stateDir, relay: `wss://127.0.0.1:${relay.port}`,
      connect: (url) => {
        const socket = new WebSocket(local(url));
        socket.addEventListener("message", (event) => { if (typeof event.data === "string" && JSON.parse(event.data).type === "sync") synced.resolve(); });
        return socket;
      },
    });
    const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, accountOpensAll: false });
    let ended = false;
    const stop = async () => { if (ended) return; ended = true; await service.shutdown(); await app.stop(); };
    cleanup.push(stop);
    const base = `http://127.0.0.1:${app.port}`;
    const post = (path: string) => fetch(`${base}/api/relay${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
    return { app, synced: synced.promise, post, stop };
  };
  const store = new Store();
  const open = (offer: NonNullable<ReturnType<typeof decodeOffer>>) => bounded(openRelayTransport(offer, { store, label: "phone", socket: (url) => new WebSocket(local(url)) as never }));

  let pc = await start();
  expect((await pc.post("/start")).status).toBe(200);
  await bounded(pc.synced);
  const offer = decodeOffer(((await (await pc.post("/offer")).json()) as { url: string }).url)!;
  (await open(offer)).close();
  const { code: _, ...saved } = offer;
  (await open(saved)).close();
  await pc.stop();

  const registry = join(stateDir, "devices.json");
  const intact = readFileSync(registry, "utf8");
  writeFileSync(registry, "not JSON", { mode: 0o600 });
  pc = await start();
  await bounded(pc.synced);
  expect(pc.app.context.services.devices.error).not.toBeNull();
  const refused = await open(saved).then((transport) => { transport.close(); return null; }, (error: unknown) => error);
  expect(refused).toBeInstanceOf(MuxProtocolError);
  const failure = failureOf(refused, { code: false, paired: true });
  expect({ failure, forgets: forgetsDevice(failure) }).toEqual({ failure: "pc-offline", forgets: false });
  expect(readFileSync(registry, "utf8")).toBe("not JSON");
  await pc.stop();

  writeFileSync(registry, intact, { mode: 0o600 });
  pc = await start();
  await bounded(pc.synced);
  (await open(saved)).close();
});

it("a removal the disk did not take: the other phones are kept out without a word against their keys, live or signing in", async () => {
  const { fixture: pc, member } = await listedPc();
  const { devices } = pc.app.context.services;
  const phone = await relayDevice(pc);
  const [live, named] = [await relayConnection(pc), await relayConnection(pc)];
  await live.auth(phone);
  await named.auth(member);
  const fault = (() => {
    const rename = privateStateFs.renameSync;
    return spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
      if (String(to).endsWith("account-tombstones.json")) throw new Error("disk full");
      rename(from, to);
    });
  })();
  try { expect(() => devices.revoke(member.id)).toThrow("disk full"); } finally { fault.mockRestore(); }
  expect(devices.failsClosed).toBe(true);
  // nothing of the removal is on disk: the phone it named is out, and keeps its key until a removal is saved
  expect(await bounded(named.serverError)).toBe("auth_changed");
  expect(await signIn(pc, member)).toBe("internal_error");

  const request = live.open("/api/health");
  const answer = request.response.then(() => "answered", () => "refused");
  expect(await bounded(live.serverError)).toBe("internal_error");
  expect(await answer).toBe("refused");
  expect(await signIn(pc, phone)).toBe("internal_error");

  devices.revoke(member.id);
  expect(devices.failsClosed).toBe(false);
  expect(await signIn(pc, phone)).toBe("admitted");
  expect(await signIn(pc, member)).toBe("auth_failed");
});

it("every id hears the same while the PC fails closed, so the answer tells nobody which ids have a row", async () => {
  const pc = pcWithStep2();
  const phone = await relayDevice(pc);
  const stranger = { ...await relayDevice(pc), id: "0000000000000000" };
  failClosed(pc.app.context.services.devices);
  expect([await signIn(pc, phone), await signIn(pc, stranger), await signIn(pc, { ...stranger, id: phone.id })]).toEqual(["internal_error", "internal_error", "internal_error"]);
});

it("a PC that can tell again before the sign-in ends still says nothing against the key it did not look up", async () => {
  const pc = pcWithStep2();
  const { devices } = pc.app.context.services;
  const phone = await relayDevice(pc);
  const opens = failClosed(devices);
  const asAccountRow = devices.matchAccountRelay.bind(devices);
  using _ = spyOn(devices, "matchAccountRelay").mockImplementation((...args) => { opens(); return asAccountRow(...args); });
  expect(await signIn(pc, phone)).toBe("internal_error");
  expect(devices.failsClosed).toBe(false);
  expect(await signIn(pc, phone)).toBe("admitted");
});

it("a PC that fails closed between the proof and AUTH_OK ends the sign-in without a word against the key", async () => {
  const pc = pcWithStep2();
  const { devices } = pc.app.context.services;
  const phone = await relayDevice(pc);
  const row = devices.sessionRow.bind(devices);
  let looks = 0;
  using _ = spyOn(devices, "sessionRow").mockImplementation((id) => {
    const found = row(id);
    if (++looks === 1) failClosed(devices);
    return found;
  });
  expect(await signIn(pc, phone)).toBe("internal_error");
});

it("a PC that fails closed while it asks whether its account still lists it says nothing against the key", async () => {
  const { fixture: pc, device, serverId } = await createListedPc((close) => cleanup.push(close));
  const { devices, accountMailbox } = pc.app.context.services;
  using _ = spyOn(accountMailbox, "confirmsListing").mockImplementation(async () => { failClosed(devices); return "confirmed"; });
  const link = await relayConnection(pc, { serverId });
  expect(await link.auth(device).then(() => "admitted", () => bounded(link.serverError))).toBe("internal_error");
});

type Listed = Awaited<ReturnType<typeof createListedPc>>;
/** A refused sign-in makes the PC read the account again, at most every 4 seconds; these tests read it themselves. */
function readsWhenTold(pc: Pc): Pc {
  spyOn(pc.app.context.services.accountMailbox, "pullForRefusedSignIn").mockImplementation(async () => {});
  return pc;
}

async function listedPc(): Promise<Listed> {
  const listed = await createListedPc((close) => cleanup.push(close));
  readsWhenTold(listed.fixture);
  return listed;
}

async function listAnother(service: FakeAccountService, serverId: string, label: string): Promise<Phone> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("spki", keys.publicKey)).toString("base64url");
  service.registerDevice(ACCOUNT, publicKey, label);
  return { keys, publicKey, id: accountDeviceId(serverId, publicKey) };
}

/** The PC starts again, with `devices.json` damaged unless it is said to be sound. */
async function startAgain({ fixture, service }: Pick<Listed, "fixture" | "service">, damaged = true): Promise<Pc> {
  await fixture.app.stop();
  if (damaged) writeFileSync(join(fixture.stateDir, "devices.json"), "not JSON", { mode: 0o600 });
  const pc = relayFixture(false, { stateDir: fixture.stateDir, accountOpensAll: true, accountService: { url: "https://account.test", fetch: (request) => service.fetch(request) } });
  cleanup.push(() => pc.app.stop());
  expect(pc.app.context.services.devices.error !== null).toBe(damaged);
  return readsWhenTold(pc);
}

/** `features`: what the app names in its HELLO; an open by the account's key names ACCOUNT_OPENS_ALL_FEATURE. */
async function signInAt(pc: Pc, serverId: string, phone: Phone, features: readonly string[] = []): Promise<string> {
  const link = await relayConnection(pc, { serverId });
  return await link.auth(phone, features).then(() => "admitted", () => bounded(link.serverError));
}

it("while devices.json cannot be read the account's own device gets in, one removed on this PC does not, and only a proved key hears a difference", async () => {
  const listed = await listedPc();
  const { fixture, device, service, serverId } = listed;
  const lost = await listAnother(service, serverId, "Lost phone");
  expect(await fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(await signInAt(fixture, serverId, lost)).toBe("admitted");
  expect(fixture.app.context.services.devices.revoke(lost.id)).toBe(true);

  const pc = await startAgain(listed);
  expect(await signInAt(pc, serverId, lost)).toBe("internal_error");
  // the account still lists both: its word brings back no key removed here
  expect(await pc.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  const stranger: Phone = { ...lost, id: "0000000000000000" };
  expect([await signInAt(pc, serverId, device), await signInAt(pc, serverId, lost), await signInAt(pc, serverId, stranger), await signInAt(pc, serverId, { ...stranger, id: device.id })])
    .toEqual(["admitted", "internal_error", "internal_error", "internal_error"]);
});

it("while devices.json cannot be read nothing that Revoke all cut gets in", async () => {
  const listed = await listedPc();
  const { fixture, member, device, serverId } = listed;
  fixture.app.context.services.devices.revokeAll();
  const pc = await startAgain(listed);
  await pc.app.context.services.accountMailbox.readSnapshot();
  expect([await signInAt(pc, serverId, device), await signInAt(pc, serverId, member)]).toEqual(["internal_error", "internal_error"]);
});

it("a Revoke all that stopped half way lets nothing in while devices.json cannot be read, and is finished once it can", async () => {
  const listed = await listedPc();
  const { fixture, device, serverId } = listed;
  const { devices } = fixture.app.context.services;
  const intact = readFileSync(join(fixture.stateDir, "devices.json"), "utf8");
  // its first write is on disk, no later one is
  const rename = privateStateFs.renameSync;
  const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (!String(to).endsWith("revoke-all.json")) throw new Error("disk full");
    rename(from, to);
  });
  try { expect(() => devices.revokeAll()).toThrow(); } finally { fault.mockRestore(); }
  const intent = join(fixture.stateDir, "revoke-all.json");
  expect(existsSync(intent)).toBe(true);

  const pc = await startAgain(listed);
  expect(await signInAt(pc, serverId, device)).toBe("internal_error");
  // no read of the account may empty the list whose devices are still to be kept out for good
  const list = readFileSync(join(fixture.stateDir, "account-devices.json"), "utf8");
  expect(list).toContain(device.publicKey);
  await pc.app.context.services.accountMailbox.readSnapshot();
  await pc.app.context.services.accountMailbox.pull();
  expect(readFileSync(join(fixture.stateDir, "account-devices.json"), "utf8")).toBe(list);
  expect(await signInAt(pc, serverId, device)).toBe("internal_error");
  expect(existsSync(intent)).toBe(true);
  await pc.app.stop();

  writeFileSync(join(fixture.stateDir, "devices.json"), intact, { mode: 0o600 });
  const repaired = await startAgain({ fixture: pc, service: listed.service }, false);
  expect(existsSync(intent)).toBe(false);
  expect(await signInAt(repaired, serverId, device)).toBe("auth_failed");
  // the account still lists it when its owner adds the PC again: it stays out
  await pressInto(listed.service, repaired.app.context.services);
  expect(await repaired.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(repaired.app.context.services.devices.isTombstoned(device.publicKey)).toBe(true);
  expect(await signInAt(repaired, serverId, device)).toBe("auth_failed");
});

it("a read of the account while a removal is not saved takes no other device out", async () => {
  const { fixture: pc, member, device, serverId } = await listedPc();
  const { devices, accountMailbox } = pc.app.context.services;
  const rename = privateStateFs.renameSync;
  const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (String(to).endsWith("account-tombstones.json")) throw new Error("disk full");
    rename(from, to);
  });
  try { expect(() => devices.revoke(member.id)).toThrow("disk full"); } finally { fault.mockRestore(); }
  await accountMailbox.readSnapshot();
  devices.revoke(member.id);
  await accountMailbox.readSnapshot();
  expect(await signInAt(pc, serverId, device)).toBe("admitted");
});

it.skipIf(process.platform === "win32")("while the other state folder could not be merged, an account key turned down still hands over to the pairing saved beside it", async () => {
  const listed = await listedPc();
  const { fixture, device, service, serverId } = listed;
  const phone = await relayDevice(fixture);
  expect(fixture.app.context.services.devices.revoke(device.id)).toBe(true);
  const unlisted = await listAnother(new FakeAccountService(), serverId, "Not read yet");
  await fixture.app.stop();
  const siblingStateDir = mkdtempSync(join(tmpdir(), "ovis-unmerged-"));
  cleanup.push(() => rmSync(siblingStateDir, { recursive: true, force: true }));
  writeFileSync(join(siblingStateDir, "devices.json"), "false", { mode: 0o600 });
  const pc = readsWhenTold(relayFixture(false, { stateDir: fixture.stateDir, siblingStateDir, accountOpensAll: true, accountService: { url: "https://account.test", fetch: (request) => service.fetch(request) } }));
  cleanup.push(() => pc.app.stop());
  const { devices } = pc.app.context.services;
  expect({ blocked: devices.error !== null, closed: devices.failsClosed }).toEqual({ blocked: true, closed: false });

  for (const key of [device, unlisted]) {
    const code = await signInAt(pc, serverId, key, [ACCOUNT_OPENS_ALL_FEATURE]);
    expect({ code, pairing: pairingTakesOver(new MuxProtocolError(code as "auth_failed", code)) }).toEqual({ code: "auth_failed", pairing: true });
  }
  expect(await signInAt(pc, serverId, phone)).toBe("admitted");
  // a pairing this folder lacks may stand in the other one: nothing is said against it
  expect(await signInAt(pc, serverId, { ...phone, id: "0000000000000000" })).toBe("internal_error");
});

it("a device the account removes meanwhile goes, and the damaged devices.json stays as it is for the repair", async () => {
  const listed = await listedPc();
  const { device, service, serverId } = listed;
  const pc = await startAgain(listed);
  expect(await signInAt(pc, serverId, device)).toBe("admitted");
  service.removeDevice(ACCOUNT, device.publicKey);
  await pc.app.context.services.accountMailbox.readSnapshot();
  expect(await signInAt(pc, serverId, device)).toBe("internal_error");
  expect(readFileSync(join(pc.stateDir, "devices.json"), "utf8")).toBe("not JSON");
});

it("a removal that did not reach devices.json: the removed phone hears it, no other phone does, and the next start finishes it", async () => {
  const listed = await listedPc();
  const { fixture: pc, member, serverId } = listed;
  const { devices } = pc.app.context.services;
  const phone = await relayDevice(pc);
  const [gone, other] = [await relayConnection(pc, { serverId }), await relayConnection(pc, { serverId })];
  await gone.auth(member);
  await other.auth(phone);
  const rename = privateStateFs.renameSync;
  const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (String(to).endsWith("devices.json")) throw new Error("disk full");
    rename(from, to);
  });
  try { expect(() => devices.revoke(member.id)).toThrow("disk full"); } finally { fault.mockRestore(); }
  expect(await bounded(gone.serverError)).toBe("auth_revoked");
  // the removal itself is on disk: only the row is still in devices.json
  expect(readFileSync(join(pc.stateDir, "account-tombstones.json"), "utf8")).toContain(member.publicKey);
  expect(readFileSync(join(pc.stateDir, "devices.json"), "utf8")).toContain(member.publicKey);

  const request = other.open("/api/health");
  const answer = request.response.then(() => "answered", () => "refused");
  expect(await bounded(other.serverError)).toBe("internal_error");
  expect(await answer).toBe("refused");
  expect([await signInAt(pc, serverId, phone), await signInAt(pc, serverId, member)]).toEqual(["internal_error", "internal_error"]);

  const again = await startAgain(listed, false);
  expect([await signInAt(again, serverId, phone), await signInAt(again, serverId, member)]).toEqual(["admitted", "auth_failed"]);
});
