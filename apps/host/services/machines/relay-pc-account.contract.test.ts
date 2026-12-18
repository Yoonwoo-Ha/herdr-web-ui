import { afterEach, expect, it, spyOn } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bytesToHex } from "@noble/hashes/utils.js";
import { startBunRelay } from "../../../relay/bun.ts";
import { FakeAccountService } from "../../../../packages/mux/account-service-fake.ts";
import { phone } from "../../account/pairing.test-helpers.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import { memoryAccountStore } from "../../../../packages/account/store.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { importPublicKey } from "../../../../packages/mux/relay-e2ee.ts";
import { FrameType, PAIR_INTENT_VOUCHED } from "../../../../packages/mux/relay-mux.ts";
import { decodeOffer } from "../../../../packages/mux/relay-offer.ts";
import type { SessionFrame } from "../../../../packages/mux/relay-mux-engine.ts";
import { startFakePushService } from "../notify/push.fake.ts";
import { readDeviceRegistry } from "../access/device-registry.ts";
import { createServer } from "../../index.ts";
import { RelayService } from "../../relay/service.ts";
import { RelaySession } from "../../relay/session.ts";
import { pressInto } from "../../account/listed-pc.test-helpers.ts";
import { rotateRelayIdentity } from "../../relay/identity.ts";
import type { RelayPcKey } from "./relay-pc.ts";
import { bounded, deferred } from "../../relay/test-helpers.ts";

// Add a connection → Ovis relay → Add, between two real servers on a local relay (docs/remote-pcs.md, "Through the
// relay"): PC A's server pairs with PC B of the same account, vouched for by an admission its page posted, and
// B lets it in on that admission alone, with nothing to approve, as it lets in a device of the account.

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-relay-account-pc-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const ACCOUNT = "acct_1";

async function accountPcs(options: { clock?: () => number; accountOpensAll?: boolean; onePress?: boolean } = {}) {
  const relay = startBunRelay({ port: 0, limiters: {
    perAddress: { async limit() { return { success: true }; } },
    global: { async limit() { return { success: true }; } },
  } });
  cleanup.push(() => relay.stop());
  const synced = deferred<void>();
  const local = (url: string): WebSocket => {
    const target = new URL(url);
    const socket = new WebSocket(`ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`);
    if (target.searchParams.get("role") === "server" && !target.searchParams.has("connection_id")) {
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string" && JSON.parse(event.data).type === "sync") synced.resolve();
      });
    }
    return socket;
  };
  const service = new FakeAccountService(options.clock ?? Date.now);
  const accountOpensAll = options.accountOpensAll ?? true;
  service.opensAll = accountOpensAll;
  const token = service.issueToken(ACCOUNT);
  const bState = stateDir();
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const memberKey = Buffer.from(await crypto.subtle.exportKey("spki", keys.publicKey)).toString("base64url");
  if (accountOpensAll) service.registerDevice(ACCOUNT, memberKey, "Owner's phone");
  const member = { id: randomBytes(8).toString("hex"), label: "Owner's phone", role: "drive", token_hash: randomBytes(32).toString("hex"),
    relay_public_key: memberKey, account: ACCOUNT, created_at: new Date().toISOString(), last_seen_at: null };
  if (!options.onePress) writeFileSync(join(bState, "devices.json"), JSON.stringify({ gate_closed_at: member.created_at, devices: [member] }), { mode: 0o600 });
  const relayService = new RelayService({ stateDir: bState, relay: `wss://127.0.0.1:${relay.port}`, connect: local });
  const b = createServer({ port: 0, hostname: "127.0.0.1", stateDir: bState, token: "", tailscaleOwner: null, sidecar: false, registerBridge: false, relay: relayService, accountOpensAll, platform: "linux", pushLoopbackHttp: true,
    accountService: { url: "https://account.test", fetch: service.fetch } });
  let bStopped = false;
  /** B stops as a PC does, its relay first; once, whoever asks */
  const stopB = async () => { if (bStopped) return; bStopped = true; await relayService.shutdown(); await b.stop(); };
  cleanup.push(stopB);
  const bBase = `http://127.0.0.1:${b.port}`;
  expect((await fetch(`${bBase}/api/relay/start`, { method: "POST", headers: { origin: bBase, "x-herdr-update": "1" } })).status).toBe(200);
  await bounded(synced.promise);
  const offered = await fetch(`${bBase}/api/relay/offer`, { method: "POST", headers: { origin: bBase, "x-herdr-update": "1" } });
  const { code: _code, ...offer } = decodeOffer((await offered.json() as { url: string }).url)!;
  if (options.onePress) await pressInto(service, b.context.services);
  else await service.fetch(new Request(`https://account.test/v1/pcs/${offer.server_id}`, { method: "PUT", headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ label: "Desk", public_key: bytesToHex(importPublicKey(offer.server_public_key)), relay: offer.relay }) }));
  if (accountOpensAll) expect(await b.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  const aState = stateDir();
  const aRelayIdentity = rotateRelayIdentity(aState);
  // A is a PC of the account as a real one is: the device whose link put it there listed it, and a PC its account
  // does not list leaves the account at its first read
  await service.fetch(new Request(`https://account.test/v1/pcs/${aRelayIdentity.server_id}`, { method: "PUT", headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ label: "Source PC", public_key: bytesToHex(importPublicKey(aRelayIdentity.public_key)), relay: offer.relay }) }));
  writeFileSync(join(aState, "devices.json"), JSON.stringify({ gate_closed_at: member.created_at, devices: [{ ...member, id: randomBytes(8).toString("hex") }] }), { mode: 0o600 });
  /** A's server on its folder, as it starts again after a stop */
  const startA = () => createServer({ port: 0, hostname: "127.0.0.1", stateDir: aState, token: "", tailscaleOwner: null, sidecar: false, registerBridge: false, relayPcSocket: local, accountOpensAll, platform: "linux", accountService: { url: "https://account.test", fetch: service.fetch } });
  const a = startA();
  cleanup.push(() => a.stop());
  const aBase = `http://127.0.0.1:${a.port}`;
  /** what A's page would post: an admission naming `key` at B, under this account's sign-in */
  const admit = (key: string, serverId = offer.server_id) => service.fetch(new Request("https://account.test/v1/admissions", {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ server_id: serverId, label: "Ovis on A", key }),
  }));
  const pc = { server_id: offer.server_id, server_public_key: offer.server_public_key, relay: offer.relay, name: "Desk" };
  return { a, aBase, startA, aState, aRelayIdentity, b, bState, stopB, member, service, token, pc, admit };
}

const machineHeaders = (base: string) => ({ origin: base, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" });

function post(base: string, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(`${base}/api/machines/relay/account/${path}`, { method: "POST", headers: machineHeaders(base), body: JSON.stringify(body), ...(signal ? { signal } : {}) });
}

function lines(response: Response) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return async (): Promise<{ waiting?: true; digits?: string; machine?: Machine; error?: { code: string } }> => {
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); return JSON.parse(line); }
      const chunk = await bounded(reader.read(), 30_000);
      if (chunk.done) throw new Error("The pair answer ended");
      buffer += chunk.value;
    }
  };
}

/**
 * Holds B's first check of an admission: an Add stays under way there, at a point the test knows it reached. `refuse`
 * answers that the account holds none, so that join takes no slot on B; `release` gives the account's real answer.
 * Later checks are real.
 */
function holdAdmission(b: ReturnType<typeof createServer>) {
  const mailbox = b.context.services.accountMailbox;
  const real = mailbox.admitted.bind(mailbox);
  const reached = deferred<string>();
  const answer = deferred<boolean>();
  let checks = 0;
  mailbox.admitted = (key: string) => {
    checks += 1;
    if (checks > 1) return real(key);
    reached.resolve(key);
    return answer.promise;
  };
  cleanup.push(() => answer.resolve(false));
  return {
    reached: () => bounded(reached.promise, 30_000),
    refuse: () => answer.resolve(false),
    release: async () => answer.resolve(await real(await reached.promise)),
    checks: () => checks,
  };
}

/** The Add of `serverId` under way on A ends: its comparison is over, whatever it came to. */
function addEnded(a: ReturnType<typeof createServer>, serverId: string): Promise<void> {
  const held = (a.context.services.core.machines as unknown as { accountPcs: Map<string, { running?: { done: Promise<void> } }> }).accountPcs.get(serverId);
  if (held?.running === undefined) throw new Error("No Add of that PC is under way on A");
  return bounded(held.running.done, 30_000);
}

/**
 * Resolves once a session of B's ends, from the next one that does (endPairing, which a close on either side and a
 * lost carrier both reach): the comparison A started there is over on B too.
 */
function bSessionEnded(): Promise<void> {
  const ended = deferred<void>();
  const proto = RelaySession.prototype as unknown as { endPairing: (this: RelaySession, counted: boolean) => void };
  const endPairing = proto.endPairing;
  Object.defineProperty(proto, "endPairing", { configurable: true, writable: true, value(this: RelaySession, counted: boolean) {
    endPairing.call(this, counted);
    ended.resolve();
  } });
  cleanup.push(() => { Object.defineProperty(proto, "endPairing", { configurable: true, writable: true, value: endPairing }); });
  return bounded(ended.promise, 30_000);
}

/** The tunnel `server` holds to the PC `id` once it is connected: a fresh sign-in, with the key its row on that PC holds. */
function tunnelWhenConnected(server: ReturnType<typeof createServer>, id: string): Promise<{ url: string; token: string }> {
  const machines = server.context.services.core.machines!;
  const runtimes = (machines as unknown as { machines: Map<string, { machine: Machine; endpoint?: { url: string; token: string } }> }).machines;
  const found = deferred<{ url: string; token: string }>();
  const check = (): void => { const runtime = runtimes.get(id); if (runtime?.machine.state === "connected" && runtime.endpoint) found.resolve(runtime.endpoint); };
  const stop = machines.subscribe(check, { internal: true });
  check();
  return bounded(found.promise, 30_000).finally(stop);
}

const relayKeys = (aState: string): string[] => existsSync(join(aState, "relay-pcs")) ? readdirSync(join(aState, "relay-pcs")) : [];

async function start(base: string, pc: unknown) {
  const response = await post(base, "start", { pc });
  return { status: response.status, body: await response.json() as { ticket: string; key: string; label: string; error?: { code: string } } };
}

it("adds a PC of the account with nothing to approve, announces its watch row nobody added, and persists after restart", async () => {
  const accountOpensAll = true;
  const { a, aBase, aState, aRelayIdentity, b, bState, member, service, pc, admit } = await accountPcs({ accountOpensAll });
  const checked = await post(aBase, "check", { pcs: [pc] });
  expect(await checked.json()).toEqual({ pcs: [{ server_id: pc.server_id, state: "ready" }] });
  const started = await start(aBase, pc);
  expect(started.status).toBe(200);
  // a key in memory only, until B admits it
  expect(relayKeys(aState)).toEqual([]);
  const store = memoryAccountStore();
  const token = service.issueToken(ACCOUNT);
  await store.set("session", { account: ACCOUNT, service: "https://account.test", provider: "github", access_token: token, refresh_token: "fixture", expires_at: Date.now() + 3_600_000 });
  const account = new AccountService({ store, fetch: service.fetch });
  await account.putPc(aRelayIdentity.server_id, { label: "Source PC", public_key: bytesToHex(importPublicKey(aRelayIdentity.public_key)), relay: pc.relay });
  await a.context.services.accountMailbox.pull(); // A proves its own identity to confirm this listing, independently of its proof to B.
  const pendingBefore = readFileSync(join(aState, "account-pending.json"), "utf8");
  expect((await service.fetch(new Request("https://account.test/v1/push", { method: "PUT", headers: { authorization: "Bearer " + token }, body: JSON.stringify({ endpoint: "https://push.test/member", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } }) }))).status).toBe(204);
  expect((await admit(started.body.key)).status).toBe(200);
  expect(service.rings().map(ring => ring.endpoint)).toEqual(["https://push.test/member"]);
  const push = await startFakePushService();
  cleanup.push(() => push.stop());
  b.context.services.core.push.subscribe(push.subscription, undefined, member.id);
  // B lets A in on the account's admission alone: nothing is shown to anyone there, on B's own window or on a member's device
  let shown = false;
  const approvals = b.context.services.relay.approvals;
  const stopRemote = approvals.subscribeRemote((list) => { if (list.length > 0) shown = true; });
  const stopOwn = approvals.subscribe((list) => { if (list.length > 0) shown = true; });
  cleanup.push(() => { stopRemote(); stopOwn(); });
  const next = lines(await post(aBase, "pair", { ticket: started.body.ticket }));
  expect(await next()).toEqual({ waiting: true });
  const { machine } = await next();
  expect(shown).toBe(false);
  expect(approvals.ownJoins()).toEqual([]);
  expect(machine).toMatchObject({ kind: "relay", name: "Desk", relay: { server_id: pc.server_id } });

  const registry = readDeviceRegistry(join(bState, "devices.json"));
  const row = registry.kind === "ok" ? registry.devices.find((device) => device.relay_public_key === started.body.key) : undefined;
  expect(row).toMatchObject({ label: started.body.label, role: "watch", added_by: "account" });
  if (!row) throw new Error("Missing vouched WATCH row");
  const ring = await push.waitFor(({ payload }) => payload.body === `New device paired: ${started.body.label}`, "member enrollment notification", 5_000);
  expect(ring.vapidValid).toBe(true);
  expect(row).not.toHaveProperty("account");
  expect(row).not.toHaveProperty("account_add");
  // Nothing was signed for the account: B gets no add, and A’s existing mailbox state did not change.
  expect(service.mailbox(pc.server_id, ACCOUNT)).toEqual([]);
  expect(readFileSync(join(aState, "account-pending.json"), "utf8")).toBe(pendingBefore);

  expect(readFileSync(join(aState, "relay-pcs.json"), "utf8")).toContain(machine!.id);
  expect(relayKeys(aState)).toEqual([`${machine!.id}.json`]);
  const listed = await (await fetch(`${aBase}/api/machines`, { headers: { origin: aBase } })).json() as { machines: Machine[] };
  expect(listed.machines.some((m) => m.id === machine!.id && m.kind === "relay")).toBe(true);
  expect((await start(aBase, pc)).body.error?.code).toBe("account_pc_added");
  await a.stop();
  const again = createServer({ port: 0, hostname: "127.0.0.1", stateDir: aState, token: "", tailscaleOwner: null, sidecar: false, registerBridge: false, accountOpensAll });
  cleanup.push(() => again.stop());
  const restarted = await (await fetch(`http://127.0.0.1:${again.port}/api/machines`, { headers: { origin: `http://127.0.0.1:${again.port}` } })).json() as { machines: Machine[] };
  expect(restarted.machines.some((m) => m.id === machine!.id && m.kind === "relay")).toBe(true);
}, 60_000);

it("keeps a PC added on the account's word the account's: it shares usage, stays after B restarts, B stays listed, and it goes when B leaves the account", async () => {
  const { a, aBase, startA, b, bState, stopB, service, token, pc, admit } = await accountPcs();
  const started = await start(aBase, pc);
  await admit(started.body.key);
  const next = lines(await post(aBase, "pair", { ticket: started.body.ticket }));
  expect(await next()).toEqual({ waiting: true });
  const { machine } = await next();
  // usage is shared with B as A's usage exchange does it (usage-peer.ts postSync): through the relay tunnel A holds to B,
  // signed in afresh, after a restart of A, with the key of the row this Add wrote
  await a.stop();
  const aAgain = startA();
  cleanup.push(() => aAgain.stop());
  const endpoint = await tunnelWhenConnected(aAgain, machine!.id);
  const usage = await fetch(`${endpoint.url}/api/usage/peer`, { method: "POST", headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json", "x-herdr-machine": "1" },
    body: JSON.stringify({ pc: "A", accounts: [] }) });
  expect(usage.status).toBe(200);
  // on disk: a computer that watches, in the account that admitted it, approved by no device
  const rowOf = (dir: string) => { const registry = readDeviceRegistry(join(dir, "devices.json")); return registry.kind === "ok" ? registry.devices.find((device) => device.relay_public_key === started.body.key) : undefined; };
  expect(rowOf(bState)).toMatchObject({ role: "watch", kind: "computer", member_approved_in: ACCOUNT, added_by: "account" });
  // B is still a PC of the account, listed there
  await b.context.services.accountMailbox.pull();
  expect(b.context.services.devices.account()).toBe(ACCOUNT);
  const listing = await service.fetch(new Request("https://account.test/v1/pcs?include=unconfirmed", { headers: { authorization: `Bearer ${token}` } }));
  expect(((await listing.json()) as { pcs: { server_id: string }[] }).pcs.map((listed) => listed.server_id)).toContain(pc.server_id);
  // B restarts: the row is read back as the account's
  await stopB();
  const again = createServer({ port: 0, hostname: "127.0.0.1", stateDir: bState, token: "", tailscaleOwner: null, sidecar: false, registerBridge: false, accountOpensAll: true, platform: "linux",
    accountService: { url: "https://account.test", fetch: service.fetch } });
  cleanup.push(() => again.stop());
  const devices = again.context.services.devices;
  const row = rowOf(bState)!;
  expect(devices.hasKey(started.body.key)).toBe(true);
  expect(devices.isVouchedPeerPcSession(row.id, started.body.key)).toBe(true);
  // the account takes B off its list: B leaves it, and the PC its word let in leaves with it
  expect((await service.fetch(new Request(`https://account.test/v1/pcs/${pc.server_id}`, { method: "DELETE", headers: { authorization: `Bearer ${service.issueToken(ACCOUNT)}` } }))).status).toBe(204);
  await again.context.services.accountMailbox.pull();
  expect(devices.account()).toBeNull();
  expect(devices.hasKey(started.body.key)).toBe(false);
  expect(rowOf(bState)).toBeUndefined();
}, 60_000);

it("admits the PC's server there as a device that only watches: reads pass through it, writes and adding PCs there are refused", async () => {
  const { aBase, bState, pc, admit } = await accountPcs();
  const started = await start(aBase, pc);
  await admit(started.body.key);
  const next = lines(await post(aBase, "pair", { ticket: started.body.ticket }));
  expect(await next()).toEqual({ waiting: true });
  const { machine } = await next();
  // one row there for every device of A: a Revoke or block of one of them on B could not reach it through A
  const registry = readDeviceRegistry(join(bState, "devices.json"));
  expect(registry.kind === "ok" ? registry.devices.find((device) => device.relay_public_key === started.body.key)?.role : registry.kind).toBe("watch");
  // A reads B as any PC it lists, connected, and says it only watches there, so a device on A is not offered writes B refuses
  expect(machine).toMatchObject({ kind: "relay", state: "connected", error: null });
  const roster = await (await fetch(`${aBase}/api/machines`, { headers: { origin: aBase } })).json() as { machines: Machine[] };
  expect(roster.machines.find((m) => m.id === machine!.id)?.view_only).toBe(true);
  const onB = (method: string, path: string, body?: unknown) => fetch(`${aBase}/api/machines/${machine!.id}/${path}`,
    { method, headers: machineHeaders(aBase), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  expect((await onB("GET", "session")).status).toBe(200);
  expect((await onB("GET", "system")).status).toBe(200);
  // B refuses every write that comes through A, adding a PC of the account there included
  for (const [path, body] of [["pane/input", { pane_id: "w1:p1", text: "x" }], ["machines/relay/account/check", { pcs: [] }], ["machines/relay/account/start", { pc }]] as const) {
    const refused = await onB("POST", path, body);
    expect([path, refused.status, ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([path, 403, "read_only"]);
  }
}, 60_000);

it("adds a one-press PC for viewing when its only driver signed in through the account", async () => {
  const { aBase, b, pc, admit } = await accountPcs({ onePress: true });
  const { devices } = b.context.services;
  const [driver] = devices.listAccountJoined(null);
  expect(driver?.role).toBe("drive");
  expect(devices.hasAccountApprover()).toBe(false);
  const checked = await post(aBase, "check", { pcs: [pc] });
  expect(await checked.json()).toEqual({ pcs: [{ server_id: pc.server_id, state: "ready" }] });
  const started = await start(aBase, pc);
  expect((await admit(started.body.key)).status).toBe(200);
  const next = lines(await post(aBase, "pair", { ticket: started.body.ticket }));
  expect(await next()).toEqual({ waiting: true });
  const { machine } = await next();
  expect(machine).toMatchObject({ kind: "relay", state: "connected", view_only: true });
  expect((await fetch(`${aBase}/api/machines/${machine!.id}/session`, { headers: machineHeaders(aBase) })).status).toBe(200);
  expect(devices.list(null)).toMatchObject([{ role: "watch" }]);
  expect(devices.hasAccountApprover()).toBe(false);
  expect(devices.canHoldCode(driver!.id)).toBe(false);
}, 60_000);

it("keeps Add retryable on the same listing if the last driver leaves during confirmation", async () => {
  const { aBase, aState, b, pc, service, admit } = await accountPcs({ onePress: true });
  const { devices, relay, accountMailbox } = b.context.services;
  const [driver] = devices.listAccountJoined(null);
  const hold = relay.approvals.hold.bind(relay.approvals);
  using place = spyOn(relay.approvals, "hold").mockImplementationOnce(() => {
    const release = hold();
    devices.revoke(driver!.id);
    return release;
  });
  const add = async () => {
    const started = await start(aBase, pc);
    expect((await admit(started.body.key)).status).toBe(200);
    const next = lines(await post(aBase, "pair", { ticket: started.body.ticket }));
    expect(await next()).toEqual({ waiting: true });
    return next();
  };
  expect((await add()).error?.code).toBe("account_pc_refused");
  expect(place).toHaveBeenCalledTimes(1);
  expect(relayKeys(aState)).toEqual([]);
  service.registerDevice(ACCOUNT, (await phone()).spki, "Laptop");
  expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect((await add()).machine).toMatchObject({ state: "connected", view_only: true });
}, 60_000);

it("defers a peer at the account join limit without recording a refusal", async () => {
  const { aBase, aState, b, pc, admit } = await accountPcs({ onePress: true });
  for (let i = 0; i < 5; i++) expect(b.context.services.relay.approvals.takeAccountJoin()).toBe(true);
  const started = await start(aBase, pc);
  expect((await admit(started.body.key)).status).toBe(200);
  const next = lines(await post(aBase, "pair", { ticket: started.body.ticket }));
  expect(await next()).toEqual({ waiting: true });
  expect((await next()).error?.code).toBe("account_pc_throttled");
  expect(relayKeys(aState)).toEqual([]);
  expect(b.context.services.devices.hasKey(started.body.key)).toBe(false);
}, 60_000);

it("refuses a peer even with a fresh admission after the one-press PC revoked its only driver", async () => {
  const { aBase, aState, b, pc, admit } = await accountPcs({ onePress: true });
  const { devices } = b.context.services;
  const [driver] = devices.listAccountJoined(null);
  expect(devices.revoke(driver!.id)).toBe(true);
  expect(devices.account()).toBe(ACCOUNT);
  const started = await start(aBase, pc);
  expect((await admit(started.body.key)).status).toBe(200);
  const answer = await lines(await post(aBase, "pair", { ticket: started.body.ticket }))();
  expect(answer.error?.code).toBe("account_pc_refused");
  expect(relayKeys(aState)).toEqual([]);
  expect(devices.hasKey(started.body.key)).toBe(false);
}, 60_000);

it("is refused without an admission, with a stale one, or with one for another key, and nothing is added on either PC", async () => {
  for (const kind of ["none", "stale", "other key"] as const) {
    const late = kind === "stale";
    const { aBase, aState, b, pc, admit } = await accountPcs(late ? { clock: () => Date.now() - 11 * 60_000 } : {});
    const started = await start(aBase, pc);
    if (kind === "stale") await admit(started.body.key);
    if (kind === "other key") {
      const other = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      await admit(Buffer.from(await crypto.subtle.exportKey("spki", other.publicKey)).toString("base64url"));
    }
    let prompted = false;
    const stop = b.context.services.relay.approvals.subscribeRemote((list) => { if (list.length > 0) prompted = true; });
    const answer = await lines(await post(aBase, "pair", { ticket: started.body.ticket }))();
    stop();
    expect([kind, answer.error?.code, answer.digits]).toEqual([kind, "account_pc_refused", undefined]);
    expect(prompted).toBe(false);
    expect(relayKeys(aState)).toEqual([]);
    expect(existsSync(join(aState, "relay-pcs.json"))).toBe(false);
    expect(b.context.services.devices.hasKey(started.body.key)).toBe(false);
    // no person was asked: nothing counted against B's pairings by these PCs
    expect(() => b.context.services.devices.assertRelayPairing("vouched")).not.toThrow();
  }
}, 120_000);

it("cancelling while it is under way ends the comparison and keeps nothing on either PC", async () => {
  const { a, aBase, aState, b, pc, admit } = await accountPcs();
  const started = await start(aBase, pc);
  await admit(started.body.key);
  const held = holdAdmission(b);
  const onB = bSessionEnded();
  const abort = new AbortController();
  const pairing = post(aBase, "pair", { ticket: started.body.ticket }, abort.signal).catch(() => {});
  await held.reached();
  const ended = addEnded(a, pc.server_id);
  abort.abort();
  await ended;
  await pairing;
  // the comparison is over on B as well; only then does the account answer, and its answer is a valid admission
  await onB;
  await held.release();
  expect(b.context.services.devices.hasKey(started.body.key)).toBe(false);
  const listed = await (await fetch(`${aBase}/api/machines`, { headers: { origin: aBase } })).json() as { machines: Machine[] };
  expect(listed.machines.some((machine) => machine.kind === "relay")).toBe(false);
  expect(relayKeys(aState)).toEqual([]);
  // a ticket is good for one comparison
  expect((await lines(await post(aBase, "pair", { ticket: started.body.ticket }))()).error?.code).toBe("account_pc_gone");
}, 60_000);

it("adds a PC on an Add right after a cancelled one: the key that PC was asked for, still admitted there, is asked for again", async () => {
  const { a, aBase, aState, b, pc, admit } = await accountPcs();
  const first = await start(aBase, pc);
  await admit(first.body.key);
  const held = holdAdmission(b);
  const abort = new AbortController();
  const cancelled = post(aBase, "pair", { ticket: first.body.ticket }, abort.signal).catch(() => {});
  await held.reached();
  const ended = addEnded(a, pc.server_id);
  abort.abort();
  await ended;
  await cancelled;
  held.refuse();
  // at once: well within the 10 s that PC waits between two reads of the account's admissions
  const again = await start(aBase, pc);
  expect(again.status).toBe(200);
  expect((await admit(again.body.key)).status).toBe(200);
  const next = lines(await post(aBase, "pair", { ticket: again.body.ticket }));
  expect(await next()).toEqual({ waiting: true });
  const { machine } = await next();
  expect(machine).toMatchObject({ kind: "relay", relay: { server_id: pc.server_id } });
  // the same key, under a ticket of its own: the first ticket was spent on the cancelled comparison
  expect(again.body.key).toBe(first.body.key);
  expect(again.body.ticket).not.toBe(first.body.ticket);
  expect(relayKeys(aState)).toEqual([`${machine!.id}.json`]);
}, 60_000);

it("asks a PC once when two windows add it together: the second is told it is being added", async () => {
  const { aBase, b, pc, admit } = await accountPcs();
  const one = await start(aBase, pc);
  const two = await start(aBase, pc);
  await admit(one.body.key);
  await admit(two.body.key);
  const held = holdAdmission(b);
  const first = post(aBase, "pair", { ticket: one.body.ticket }).catch(() => {});
  await held.reached();
  expect((await lines(await post(aBase, "pair", { ticket: two.body.ticket }))()).error?.code).toBe("account_pc_busy");
  expect(held.checks()).toBe(1);
  held.refuse();
  await first;
}, 60_000);

function olderB(): number[] {
  const admit = Object.getOwnPropertyDescriptor(RelaySession.prototype, "admit")!.value as (this: RelaySession, frame: SessionFrame) => Promise<void>;
  const asked: number[] = [];
  Object.defineProperty(RelaySession.prototype, "admit", { configurable: true, writable: true, value(this: RelaySession, frame: SessionFrame) {
    asked.push(frame.type);
    if (frame.type !== FrameType.HELLO) return admit.call(this, frame);
    return admit.call(this, { ...frame, payload: { ...frame.payload, features: frame.payload.features.filter((feature) => feature !== PAIR_INTENT_VOUCHED) } });
  } });
  cleanup.push(() => { Object.defineProperty(RelaySession.prototype, "admit", { configurable: true, writable: true, value: admit }); });
  return asked;
}

it("reports an older PC as outdated and sends it nothing to pair", async () => {
  const { aBase, aState, b, pc } = await accountPcs();
  const asked = olderB();
  expect(await (await post(aBase, "check", { pcs: [pc] })).json()).toEqual({ pcs: [{ server_id: pc.server_id, state: "outdated" }] });
  const started = await start(aBase, pc);
  expect([started.status, started.body.error?.code]).toEqual([409, "account_pc_outdated"]);
  expect(asked).not.toContain(FrameType.PAIR_REQUEST);
  expect(asked).not.toContain(FrameType.PAIR);
  expect(b.context.services.relay.approvals.remoteList()).toEqual([]);
  expect(relayKeys(aState)).toEqual([]);
}, 60_000);

it("refuses a PC whose ID is not the one its key gives, or whose relay is not a wss: origin", async () => {
  const { aBase, pc } = await accountPcs();
  expect((await start(aBase, { ...pc, server_id: "0".repeat(32) })).body.error?.code).toBe("account_pc_invalid");
  expect((await post(aBase, "check", { pcs: [{ ...pc, relay: "https://relay.example" }] })).status).toBe(400);
}, 60_000);

it("sends nothing to pair to a PC that runs an older Ovis by the time it is asked, even after it took the start", async () => {
  const { aBase, aState, b, pc, admit } = await accountPcs();
  const started = await start(aBase, pc);
  expect(started.status).toBe(200);
  await admit(started.body.key);
  const asked = olderB();
  expect((await lines(await post(aBase, "pair", { ticket: started.body.ticket }))()).error?.code).toBe("account_pc_outdated");
  expect(asked).toContain(FrameType.HELLO);
  expect(asked).not.toContain(FrameType.PAIR_REQUEST);
  expect(b.context.services.relay.approvals.list()).toEqual([]);
  expect(b.context.services.relay.approvals.remoteList()).toEqual([]);
  expect(relayKeys(aState)).toEqual([]);
}, 60_000);

it("takes a ticket for ten minutes only", async () => {
  const { aBase, b, pc, admit } = await accountPcs();
  const started = await start(aBase, pc);
  await admit(started.body.key);
  const now = performance.now.bind(performance);
  const later = spyOn(performance, "now").mockImplementation(() => now() + 11 * 60_000);
  let answer: Awaited<ReturnType<ReturnType<typeof lines>>>;
  try { answer = await lines(await post(aBase, "pair", { ticket: started.body.ticket }))(); }
  finally { later.mockRestore(); }
  expect(answer.error?.code).toBe("account_pc_gone");
  expect(b.context.services.relay.approvals.remoteList()).toEqual([]);
}, 60_000);

it("writes the key it made for a PC only while that PC's comparison runs, or once that PC is added", async () => {
  const { a, aBase, aState, pc } = await accountPcs();
  const started = await start(aBase, pc);
  const held = (a.context.services.core.machines as unknown as { accountPcTickets: Map<string, { key: RelayPcKey }> }).accountPcTickets.get(started.body.ticket)!;
  // admitted, as far as the key can tell, by no comparison of this PC's: it must not reach the disk
  await expect(held.key.update(pc.server_id, (current) => ({ ...(current ?? { server_id: pc.server_id, server_public_key: pc.server_public_key, relay: pc.relay, label: "x", public_spki: started.body.key, private_key: undefined as unknown as CryptoKey, device_id: null }), device_id: "0011223344556677" }))).rejects.toThrow("removed");
  expect(relayKeys(aState)).toEqual([]);
}, 60_000);

it("refuses to pair this PC with itself", async () => {
  const { aBase, aRelayIdentity, pc } = await accountPcs();
  const self = { ...pc, server_id: aRelayIdentity!.server_id, server_public_key: aRelayIdentity!.public_key, name: "This PC" };
  const started = await start(aBase, self);
  expect([started.status, started.body.error?.code]).toEqual([409, "account_pc_self"]);
}, 60_000);
