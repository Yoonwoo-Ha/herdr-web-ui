/**
 * A PC that paired before and whose devices.json is gone, and a removal devices.json did not take: over HTTP and a relay
 * of the test's own, with the client the app uses. A PC that never paired stays as open as it was.
 */
import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBunRelay } from "../../relay/bun.ts";
import { failureOf, forgetsDevice } from "../../../next/bridge/lib/relay/shellState.ts";
import { openRelayTransport } from "../../../next/bridge/lib/relay/transport.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import { decodeOffer } from "../../../packages/mux/relay-offer.ts";
import { PcAccountState } from "../account/pc-binding.ts";
import { createServer } from "../index.ts";
import { DeviceStore } from "../services/access/devices.ts";
import { privateStateFs } from "../platform/private-state.ts";
import { RelayService } from "./service.ts";
import { bounded, deferred } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

class Store implements RelayDeviceStore {
  private readonly rows = new Map<string, RelayDevice>();
  async get(id: string) { return this.rows.get(id); }
  async update(id: string, change: (current: RelayDevice | undefined) => RelayDevice) { const next = change(this.rows.get(id)); this.rows.set(id, next); return next; }
  async list() { return [...this.rows.values()]; }
  async remove(id: string) { this.rows.delete(id); }
}

type Offer = NonNullable<ReturnType<typeof decodeOffer>>;

/** A PC folder and a relay; `start` runs an Ovis on them, `open` signs a phone in, `heard` is what a refused one makes of it. */
function rig() {
  const relay = startBunRelay({ port: 0 });
  cleanup.push(() => relay.stop());
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-lost-"));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const local = (url: string) => { const target = new URL(url); return `ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`; };
  const start = async (options: Pick<NonNullable<Parameters<typeof createServer>[0]>, "token" | "tailscaleOwner" | "accountService"> = {}) => {
    const synced = deferred<void>();
    const service = new RelayService({
      stateDir, relay: `wss://127.0.0.1:${relay.port}`,
      connect: (url) => {
        const socket = new WebSocket(local(url));
        socket.addEventListener("message", (event) => { if (typeof event.data === "string" && JSON.parse(event.data).type === "sync") synced.resolve(); });
        return socket;
      },
    });
    const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, accountService: { url: "off" }, ...options });
    let ended = false;
    const stop = async () => { if (ended) return; ended = true; await service.shutdown(); await app.stop(); };
    cleanup.push(stop);
    const base = `http://127.0.0.1:${app.port}`;
    const send = (method: string, path: string, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, { method, headers: { origin: base, "x-herdr-update": "1", "x-herdr-machine": "1", ...headers } });
    const offer = async (headers: Record<string, string> = {}) => {
      const answer = await send("POST", "/api/relay/offer", headers);
      expect(answer.status).toBe(200);
      return decodeOffer(((await answer.json()) as { url: string }).url)!;
    };
    return { app, base, synced: synced.promise, send, offer, stop };
  };
  const phone = () => {
    const store = new Store();
    const open = (offer: Offer) => bounded(openRelayTransport(offer, { store, label: "phone", socket: (url) => new WebSocket(local(url)) as never }));
    const heard = async (offer: Offer) => {
      const error = await open(offer).then((transport) => { transport.close(); return null; }, (reason: unknown) => reason);
      if (error === null) return "admitted";
      const failure = failureOf(error, { code: false, paired: true });
      return { failure, forgets: forgetsDevice(failure) };
    };
    return { open, heard };
  };
  return { stateDir, registry: join(stateDir, "devices.json"), start, phone };
}

function withoutCode(offer: Offer): Offer {
  const { code: _, ...saved } = offer;
  return saved;
}
/** somebody on the network, let in only while the gate is open */
const visitor = { "x-forwarded-for": "192.168.0.20" };

it("a PC that paired before and lost devices.json opens to nobody, tells no phone it was removed, and takes the file back", async () => {
  const pc = rig(), phone = pc.phone();
  let run = await pc.start();
  expect((await run.send("POST", "/api/relay/start")).status).toBe(200);
  await bounded(run.synced);
  const offer = await run.offer();
  (await phone.open(offer)).close();
  await run.stop();

  const kept = `${pc.registry}.kept`;
  renameSync(pc.registry, kept);
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => said.mockRestore());
  run = await pc.start();
  await bounded(run.synced);
  expect(await phone.heard(withoutCode(offer))).toEqual({ failure: "pc-offline", forgets: false });
  expect((await run.send("GET", "/api/preferences", visitor)).status).toBe(401);
  // the PC itself still gets in, and is told what happened and what to do
  expect((await run.send("GET", "/api/preferences")).status).toBe(200);
  const devices = await run.send("GET", "/api/devices");
  expect(devices.status).toBe(503);
  const { error } = await devices.json() as { error: { code: string; message: string } };
  expect(error.code).toBe("device_store_unavailable");
  expect(error.message).toContain("devices.json is gone");
  expect(error.message).toContain("pair a device again at this PC");
  expect(said.mock.calls.flat().join("\n")).toContain("devices.json is gone");
  // nothing was written in its place
  expect(existsSync(pc.registry)).toBe(false);
  await run.stop();

  renameSync(kept, pc.registry);
  run = await pc.start();
  await bounded(run.synced);
  expect(await phone.heard(withoutCode(offer))).toBe("admitted");
});

it("without a copy of the list, pairing a device again at the PC itself starts a new one, behind a closed gate", async () => {
  const pc = rig(), phone = pc.phone();
  let run = await pc.start();
  expect((await run.send("POST", "/api/relay/start")).status).toBe(200);
  await bounded(run.synced);
  (await phone.open(await run.offer())).close();
  await run.stop();
  rmSync(pc.registry);
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => said.mockRestore());
  run = await pc.start();
  await bounded(run.synced);
  // a visitor starts none
  expect((await run.send("POST", "/api/devices/pair/start", visitor)).ok).toBe(false);
  expect(existsSync(pc.registry)).toBe(false);
  (await phone.open(await run.offer({ "x-ovis-pairing": "new" }))).close();
  expect(JSON.parse(readFileSync(pc.registry, "utf8"))).toMatchObject({ gate_closed_at: expect.any(String), devices: [{ label: "phone" }] });
  expect((await run.send("GET", "/api/devices")).status).toBe(200);
  expect((await run.send("GET", "/api/preferences", visitor)).status).toBe(401);
});

it("without the relay too: a PC that paired a browser and lost devices.json does not open to its network again", async () => {
  const pc = rig();
  let run = await pc.start();
  const enters = async (headers: Record<string, string>) => (await run.send("GET", "/api/preferences", headers)).status;
  expect(await enters(visitor)).toBe(200);
  const { code } = await (await run.send("POST", "/api/devices/pair/start")).json() as { code: string };
  const paired = await fetch(`${run.base}/api/devices/pair`, { method: "POST", headers: { ...visitor, "content-type": "application/json" }, body: JSON.stringify({ code, label: "Laptop" }) });
  const cookie = { ...visitor, cookie: paired.headers.get("set-cookie")!.split(";")[0]! };
  expect([await enters(cookie), await enters(visitor)]).toEqual([200, 401]);
  await run.stop();
  rmSync(pc.registry);
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => said.mockRestore());
  for (let starts = 0; starts < 2; starts += 1) {
    run = await pc.start();
    expect([await enters(cookie), await enters(visitor), await enters({})]).toEqual([401, 401, 200]);
    await run.stop();
  }
});

it("a PC that never paired starts as before", async () => {
  const pc = rig();
  for (let starts = 0; starts < 2; starts += 1) {
    const run = await pc.start();
    expect((await run.send("GET", "/api/devices")).status).toBe(200);
    expect((await run.send("GET", "/api/preferences", visitor)).status).toBe(200);
    expect(existsSync(pc.registry)).toBe(false);
    await run.stop();
  }
});

it("a removal devices.json did not take stays in force and in the list, and a second Remove finishes it", async () => {
  const pc = rig(), lost = pc.phone(), kept = pc.phone();
  const run = await pc.start();
  expect((await run.send("POST", "/api/relay/start")).status).toBe(200);
  await bounded(run.synced);
  const first = await run.offer();
  (await lost.open(first)).close();
  const second = await run.offer();
  (await kept.open(second)).close();
  const listed = async () => ((await (await run.send("GET", "/api/devices")).json()) as { devices: { id: string }[] }).devices.map((device) => device.id);
  const [target] = await listed();
  const rename = privateStateFs.renameSync;
  const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (String(to).endsWith("devices.json")) throw new Error("disk full");
    rename(from, to);
  });
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => { fault.mockRestore(); said.mockRestore(); });
  for (let tries = 0; tries < 2; tries += 1) {
    expect((await run.send("DELETE", `/api/devices/${target}`)).status).toBe(500);
    expect(await listed()).toContain(target!);
    expect(await lost.heard(withoutCode(first))).not.toBe("admitted");
    expect(await kept.heard(withoutCode(second))).not.toBe("admitted");
  }
  fault.mockRestore();
  expect((await run.send("DELETE", `/api/devices/${target}`)).status).toBe(204);
  expect(await listed()).toHaveLength(1);
  expect(await kept.heard(withoutCode(second))).toBe("admitted");
  expect(await lost.heard(withoutCode(first))).not.toBe("admitted");
  expect((await run.send("DELETE", `/api/devices/${target}`)).status).toBe(404);
});

const OWNER_TOKEN = "lost-list-owner-token-0001";
it.each([
  ["the token from another address", { token: OWNER_TOKEN }, { authorization: `Bearer ${OWNER_TOKEN}` }, { "x-forwarded-for": "203.0.113.9" }],
  ["the owner's Tailscale login", { tailscaleOwner: "owner@example.com" }, {}, { "tailscale-user-login": "owner@example.com", "x-forwarded-for": "100.64.0.9" }],
] as const)("a removal devices.json did not take is finished at this PC, not with %s", async (_caller, options, credential, away) => {
  const pc = rig(), run = await pc.start(options);
  const pair = async (label: string) => {
    const { code } = await (await run.send("POST", "/api/devices/pair/start", credential)).json() as { code: string };
    const answer = await fetch(`${run.base}/api/devices/pair`, { method: "POST", headers: { ...visitor, "content-type": "application/json" }, body: JSON.stringify({ code, label }) });
    const cookie = { ...visitor, cookie: answer.headers.get("set-cookie")!.split(";")[0]! };
    expect((await run.send("GET", "/api/preferences", cookie)).status).toBe(200);
    return cookie;
  };
  await pair("Lost");
  const kept = await pair("Kept");
  const { devices } = await (await run.send("GET", "/api/devices", credential)).json() as { devices: { id: string; label: string }[] };
  const lost = devices.find((device) => device.label === "Lost")!.id;
  const rename = privateStateFs.renameSync;
  const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (String(to).endsWith("devices.json")) throw new Error("disk full");
    rename(from, to);
  });
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => { fault.mockRestore(); said.mockRestore(); });
  expect((await run.send("DELETE", `/api/devices/${lost}`, credential)).status).toBe(500);
  fault.mockRestore();
  const refused = await run.send("DELETE", `/api/devices/${lost}`, { ...credential, ...away });
  expect([refused.status, await refused.json()]).toMatchObject([403, { error: { code: "local_required" } }]);
  // nor by another change that writes the list: a rename from there opens nothing
  const other = devices.find((device) => device.label === "Kept")!.id;
  expect((await fetch(`${run.base}/api/devices/${other}`, { method: "PATCH", headers: { origin: run.base, "x-herdr-machine": "1", "content-type": "application/json", ...credential, ...away }, body: JSON.stringify({ label: "Renamed" }) })).status).toBe(200);
  expect((JSON.parse(readFileSync(pc.registry, "utf8")) as { devices: { label: string }[] }).devices.map((device) => device.label)).toEqual(["Renamed"]);
  expect((await run.send("GET", "/api/preferences", kept)).status).toBe(401);
  expect((await run.send("DELETE", `/api/devices/${lost}`, credential)).status).toBe(204);
  expect((await run.send("GET", "/api/preferences", kept)).status).toBe(200);
});

const OWN_WINDOW = {}, COMMAND_LINE = { origin: "" };
it.each([
  ["in an account", "the window's six-digit code", "/api/devices/pair/start", OWN_WINDOW],
  ["in an account", "`ovis pair`", "/api/devices/pair/start", COMMAND_LINE],
  ["in an account", "`ovis pair --relay`", "/api/relay/offer", { "x-ovis-pairing": "new" }],
  ["in no account", "the window's six-digit code", "/api/devices/pair/start", OWN_WINDOW],
  ["in no account", "`ovis pair`", "/api/devices/pair/start", COMMAND_LINE],
  ["in no account", "`ovis pair --relay`", "/api/relay/offer", { "x-ovis-pairing": "new" }],
  ["in no account", "a code for the account named for it", "/api/relay/offer", { "x-ovis-expect-account": "acct_1" }],
] as const)("a PC %s that lost its list starts a new one by %s", async (where, _way, path, headers) => {
  const pc = rig(), inAccount = where === "in an account";
  const state = PcAccountState.open(pc.stateDir);
  new DeviceStore(pc.stateDir, null, null, { pc: state }).closeGate();
  if (inAccount) state.bindByService("acct_1", "1".repeat(32));
  rmSync(pc.registry);
  const said = [spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "warn").mockImplementation(() => {})];
  cleanup.push(() => { for (const spy of said) spy.mockRestore(); });
  const run = await pc.start("x-ovis-expect-account" in headers ? { accountService: { url: "https://account.test", fetch: () => Promise.resolve(new Response(null, { status: 503 })) } } : {});
  // it names only ways that work where the person sits: a PC in an account cannot be added to it there
  const { devices } = run.app.context.services;
  expect([devices.error!.includes("pair a device again at this PC"), devices.error!.includes("add this PC to your account")]).toEqual([true, !inAccount]);
  if (path === "/api/relay/offer") {
    expect((await run.send("POST", "/api/relay/start")).status).toBe(200);
    await bounded(run.synced);
  }
  expect((await run.send("POST", path, { ...headers })).status).toBe(200);
  expect([devices.error, devices.account()]).toEqual([null, inAccount ? "acct_1" : null]);
  expect(JSON.parse(readFileSync(pc.registry, "utf8"))).toEqual({ gate_closed_at: expect.any(String), devices: [] });
});

it.each([
  ["in an account", "the QR code a page asks for as it opens", {}],
  ["in no account", "the QR code a page asks for as it opens", {}],
  ["in no account", "the QR code that puts it in the account named for it", { "x-ovis-no-account-only": "1" }],
] as const)("a PC %s that lost its list writes none for %s", async (where, _what, headers) => {
  const pc = rig(), state = PcAccountState.open(pc.stateDir);
  new DeviceStore(pc.stateDir, null, null, { pc: state }).closeGate();
  if (where === "in an account") state.bindByService("acct_1", "1".repeat(32));
  rmSync(pc.registry);
  const said = [spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "warn").mockImplementation(() => {})];
  cleanup.push(() => { for (const spy of said) spy.mockRestore(); });
  const named = "x-ovis-no-account-only" in headers;
  if (named) { mkdirSync(join(pc.stateDir, "relay"), { recursive: true }); writeFileSync(join(pc.stateDir, "relay", "account.json"), JSON.stringify({ account: "acct_1" }), { mode: 0o600 }); }
  const run = await pc.start(named ? { accountService: { url: "https://account.test", fetch: () => Promise.resolve(new Response(null, { status: 503 })) } } : {});
  expect((await run.send("POST", "/api/relay/start")).status).toBe(200);
  await bounded(run.synced);
  const answer = await run.send("POST", "/api/relay/offer", { ...headers });
  expect([answer.status, await answer.json()]).toEqual([503, { error: { code: "device_store_unavailable", message: expect.stringContaining("devices.json is gone") } }]);
  expect(existsSync(pc.registry)).toBe(false);
});

it("a browser whose removal devices.json did not take is in the list again after a restart, to be removed then", async () => {
  const pc = rig();
  let run = await pc.start();
  const { code } = await (await run.send("POST", "/api/devices/pair/start")).json() as { code: string };
  const paired = await fetch(`${run.base}/api/devices/pair`, { method: "POST", headers: { ...visitor, "content-type": "application/json" }, body: JSON.stringify({ code, label: "Laptop" }) });
  const cookie = { ...visitor, cookie: paired.headers.get("set-cookie")!.split(";")[0]! };
  const enters = async () => (await run.send("GET", "/api/preferences", cookie)).status;
  const listed = async () => ((await (await run.send("GET", "/api/devices")).json()) as { devices: { id: string; label: string }[] }).devices;
  expect(await enters()).toBe(200);
  const [laptop] = await listed();
  const rename = privateStateFs.renameSync;
  const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
    if (String(to).endsWith("devices.json")) throw new Error("disk full");
    rename(from, to);
  });
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => { fault.mockRestore(); said.mockRestore(); });
  // the person is told that it failed
  expect((await run.send("DELETE", `/api/devices/${laptop!.id}`)).status).toBe(500);
  expect(await enters()).toBe(401);
  await run.stop();
  fault.mockRestore();
  run = await pc.start();
  expect([await listed(), await enters()]).toMatchObject([[{ id: laptop!.id, label: "Laptop" }], 200]);
  expect((await run.send("DELETE", `/api/devices/${laptop!.id}`)).status).toBe(204);
  expect([await listed(), await enters()]).toEqual([[], 401]);
});
