import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unitHerdrOnly } from "../../../scripts/test-herdr.ts";
import { startBunRelay } from "../../../relay/bun.ts";
import { PcAccountState } from "../../../server/account/pc-binding.ts";
import { createServer } from "../../../server/index.ts";
import { RelayService } from "../../../server/relay/service.ts";
import { bounded, deferred, TestClock } from "../../../server/relay/test-helpers.ts";
import { openRelayChannel, RelayOverCapError, RelayUnreachableError } from "./channel.ts";
import { DirectCarrierUnusableError, probeDirect } from "../../../shared/relay-channel.ts";
import { exportPublicKey, generateKeyPair } from "../../../shared/relay-e2ee.ts";
import type { RelayChannel, RelayChannelOptions } from "./channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../shared/relay-device.ts";
import { MuxProtocolError } from "../../../shared/relay-mux.ts";
import { decodeOffer } from "../../../shared/relay-offer.ts";
import type { RelayOffer } from "../../../shared/relay-offer.ts";
import { clearRelayWinners, DIRECT_BUDGET_MS, DIRECT_HEAD_START_MS, NETWORK_REPROBE_MIN_MS, nextDirectProbeAt, openRelayTransport } from "./transport.ts";
import type { RelayTransport } from "./transport.ts";

let restoreHerdr: (() => void) | undefined;
beforeAll(() => { restoreHerdr = unitHerdrOnly(); });
afterAll(() => { restoreHerdr?.(); restoreHerdr = undefined; });

const cleanup: (() => unknown)[] = [];
afterEach(async () => { clearRelayWinners(); for (const step of cleanup.splice(0).reverse()) await step(); });

const LAN = "10.0.0.7";

class MemoryStore implements RelayDeviceStore {
  saved: RelayDevice | undefined;
  async get() { return this.saved; }
  async update(_id: string, change: (current: RelayDevice | undefined) => RelayDevice) { return (this.saved = change(this.saved)); }
  async list() { return this.saved ? [this.saved] : []; }
  async remove() { this.saved = undefined; }
}

/** A PC whose screen approves each key a code pairing proves (Linux, in an account): what it asks, and its answers. */
function screenOwner() {
  const told: { pending: { id: string; action: { kind: string } }[] }[] = [];
  let push: (line: string) => void = () => {};
  const input = new ReadableStream<Uint8Array>({ start(controller) { push = (line) => controller.enqueue(new TextEncoder().encode(line)); } });
  const asked = deferred<string>();
  const write = (line: string): void => {
    told.push(JSON.parse(line));
    const prompt = told.at(-1)?.pending.find((entry) => entry.action.kind === "approve_key");
    if (prompt) asked.resolve(prompt.id);
  };
  return { desktopOwner: { input, write }, asked: asked.promise, approve: (id: string) => push(`${JSON.stringify({ approve: id })}\n`) };
}

async function pcFixture(extraCarriers: readonly string[] = [], screen?: ReturnType<typeof screenOwner>) {
  const relay = startBunRelay({ port: 0 });
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-direct-transport-"));
  if (screen) PcAccountState.open(stateDir).migrate("acct_proof", true);
  const synced = deferred<void>();
  const toRelay = (url: string): WebSocket => {
    const target = new URL(url);
    return new WebSocket(`ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`);
  };
  const service = new RelayService({
    stateDir, relay: "wss://relay.test",
    connect: (url) => {
      const socket = toRelay(url);
      socket.addEventListener("message", (event) => { if (typeof event.data === "string" && JSON.parse(event.data).type === "sync") synced.resolve(); });
      return socket;
    },
    direct: { addresses: () => ["127.0.0.1"], peerAllowed: () => true, preferredPort: 0, advertise: (port) => [...extraCarriers, `ws://${LAN}:${port}`] },
  });
  const previous = process.env["OVIS_ACCOUNT_OPENS_ALL"];
  process.env["OVIS_ACCOUNT_OPENS_ALL"] = "0";
  let app: ReturnType<typeof createServer>;
  try { app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, ...(screen ? { platform: "linux" as const, desktopOwner: screen.desktopOwner } : {}) }); }
  finally {
    if (previous === undefined) delete process.env["OVIS_ACCOUNT_OPENS_ALL"];
    else process.env["OVIS_ACCOUNT_OPENS_ALL"] = previous;
  }
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }), () => relay.stop(), async () => { await service.shutdown(); await app.stop(); });
  const base = `http://127.0.0.1:${app.port}`;
  await fetch(`${base}/api/relay/start`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
  await bounded(synced.promise);
  // direct connections are off until the PC's owner turns them on
  expect((await fetch(`${base}/api/relay/direct`, { method: "POST", headers: { origin: base, "x-herdr-update": "1", "content-type": "application/json" }, body: '{"on":true}' })).status).toBe(200);
  const offer = decodeOffer(((await (await fetch(`${base}/api/relay/offer`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } })).json()) as { url: string }).url)!;
  const direct: string[] = [];
  const directSocket = (url: string): WebSocket => {
    direct.push(url);
    return new WebSocket(url.replace(`ws://${LAN}:`, "ws://127.0.0.1:"));
  };
  const channels: RelayChannel[] = [];
  const next: ((channel: RelayChannel) => void)[] = [];
  const openChannel = async (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
    const channel = await openRelayChannel(channelOffer, { ...options, ...(options?.direct === undefined ? { socket: toRelay } : {}) });
    channels.push(channel);
    next.shift()?.(channel);
    return channel;
  };
  const opened = (): Promise<RelayChannel> => bounded(new Promise((resolve) => next.push(resolve)));
  return { app, service, offer, direct, directSocket, channels, openChannel, opened };
}

function routeBecomes(transport: RelayTransport, route: RelayTransport["route"]): Promise<void> {
  return bounded(new Promise<void>((resolve) => {
    const stop = transport.onRouteChange(() => { if (transport.route === route) { stop(); resolve(); } });
    if (transport.route === route) { stop(); resolve(); }
  }));
}

async function transportFor(pc: Awaited<ReturnType<typeof pcFixture>>, store: MemoryStore, offer: RelayOffer, extra: Partial<Parameters<typeof openRelayTransport>[1]> = {}): Promise<RelayTransport> {
  const transport = await openRelayTransport(offer, { store, openChannel: pc.openChannel, directSocket: pc.directSocket, ...extra });
  cleanup.push(() => transport.close());
  return transport;
}

const withoutDirect = ({ direct: _direct, ...rest }: RelayOffer): RelayOffer => rest;

describe("direct carriers in the relay transport", () => {
  it("pairs through the relay when an offer carries no direct hints, then moves to the PC's direct carrier on its own", async () => {
    const pc = await pcFixture();
    const store = new MemoryStore();
    const moved = pc.opened().then(() => pc.opened());
    const transport = await transportFor(pc, store, withoutDirect(pc.offer));
    expect(pc.channels[0]!.direct).toBeUndefined();
    expect(store.saved?.direct).toEqual([`ws://${LAN}:${pc.service.status().direct!.carriers[0]!.split(":").at(-1)}`]);
    const direct = await moved;
    expect(direct.direct).toBe(store.saved!.direct![0]);
    expect(direct.device.device_id).toBe(pc.channels[0]!.device.device_id);
    await routeBecomes(transport, "direct");
  });

  it("pairs directly on the first attempt when the offer carries direct hints, even if the relay is unreachable", async () => {
    const pc = await pcFixture();
    const store = new MemoryStore();
    expect(pc.offer.direct).toEqual([`ws://${LAN}:${pc.service.status().direct!.carriers[0]!.split(":").at(-1)}`]);
    let relayAttempts = 0;
    const openChannel = (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) {
        relayAttempts++;
        return Promise.reject(new RelayUnreachableError(null, true));
      }
      return pc.openChannel(channelOffer, options);
    };
    const transport = await transportFor(pc, store, pc.offer, { openChannel });
    expect(transport.route).toBe("direct");
    expect(relayAttempts).toBe(0);
    expect(pc.channels[0]!.direct).toBe(pc.offer.direct![0]);
    expect(store.saved?.device_id).toBeTruthy();
    expect(store.saved?.direct).toEqual(pc.offer.direct);
  });

  it("keeps a direct code pairing the PC's screen approves after the direct budget, with the relay unreachable", async () => {
    const screen = screenOwner();
    const pc = await pcFixture([], screen);
    const store = new MemoryStore();
    const openChannel = (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> =>
      options?.direct === undefined ? Promise.reject(new RelayUnreachableError(null, true)) : pc.openChannel(channelOffer, options);
    const shown = deferred<string>();
    const opening = openRelayTransport(pc.offer, { store, openChannel, directSocket: pc.directSocket, keyProof: (fingerprint) => shown.resolve(fingerprint) });
    opening.then((transport) => cleanup.push(() => transport.close()), () => {});
    const prompt = await bounded(screen.asked);
    await bounded(shown.promise);
    // the person takes longer than the direct race's whole budget to press Allow: the pairing is still waiting then
    const outcome = await Promise.race([opening.then(() => "opened", () => "ended"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), DIRECT_BUDGET_MS + 300))]);
    expect(outcome).toBe("waiting");
    screen.approve(prompt);
    const transport = await bounded(opening);
    expect(transport.route).toBe("direct");
    expect(store.saved?.device_id).toBeTruthy();
  });

  it("does not race the relay against a direct code pairing the PC holds for its screen", async () => {
    const screen = screenOwner();
    const pc = await pcFixture([], screen);
    const store = new MemoryStore();
    const timers = new TestClock();
    let relayStarts = 0;
    const openChannel = (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) relayStarts++;
      return pc.openChannel(channelOffer, options);
    };
    const shown = deferred<string>();
    const opening = openRelayTransport(pc.offer, { store, openChannel, directSocket: pc.directSocket, clock: timers, keyProof: (fingerprint) => shown.resolve(fingerprint) });
    opening.then((transport) => cleanup.push(() => transport.close()), () => {});
    const prompt = await bounded(screen.asked);
    await bounded(shown.promise);
    timers.advance(DIRECT_HEAD_START_MS);
    expect(relayStarts).toBe(0);
    screen.approve(prompt);
    expect((await bounded(opening)).route).toBe("direct");
    expect(relayStarts).toBe(0);
  });

  it("opens directly first next time, without the relay", async () => {
    const pc = await pcFixture();
    const store = new MemoryStore();
    const first = await transportFor(pc, store, pc.offer);
    first.close();
    const { code: _code, ...saved } = pc.offer;
    const before = pc.channels.length;
    const transport = await transportFor(pc, store, saved);
    expect(pc.channels[before]!.direct).toBe(store.saved!.direct![0]);
    expect(transport.route).toBe("direct");
  });

  it("is told the PC's Tailscale carrier only once the app's socket says it opens one", async () => {
    const pc = await pcFixture(["ws://100.64.0.7:7319"]);
    const store = new MemoryStore();
    let tailnet = false;
    const lan = (): string => `ws://${LAN}:${pc.service.status().direct!.carriers.at(-1)!.split(":").at(-1)}`;
    const first = await transportFor(pc, store, pc.offer, { directTailnet: () => tailnet });
    expect(store.saved?.direct).toEqual([lan()]);
    first.close();
    tailnet = true;
    const { code: _code, ...saved } = pc.offer;
    await transportFor(pc, store, saved, { directTailnet: () => tailnet });
    expect(store.saved?.direct).toEqual(["ws://100.64.0.7:7319", lan()]);
  });

  it("goes through the relay when the direct carrier does not answer", async () => {
    const pc = await pcFixture();
    const store = new MemoryStore();
    (await transportFor(pc, store, pc.offer)).close();
    const { code: _code, ...saved } = pc.offer;
    const transport = await transportFor(pc, store, saved, { directSocket: () => new WebSocket("ws://127.0.0.1:1/v1/ws?v=1") });
    expect(transport.route).toBe("relay");
  });

  it("stays refused when the PC removed the device, rather than falling back", async () => {
    const pc = await pcFixture();
    const store = new MemoryStore();
    (await transportFor(pc, store, pc.offer)).close();
    const afterPair = pc.channels.length;
    pc.app.context.services.devices.revoke(store.saved!.device_id!);
    const { code: _code, ...saved } = pc.offer;
    const error = await openRelayTransport(saved, { store, openChannel: pc.openChannel, directSocket: pc.directSocket }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MuxProtocolError);
    expect((error as MuxProtocolError).code).toBe("auth_failed");
    expect(pc.channels).toHaveLength(afterPair);
  });

  it("never opens a direct carrier without the app's socket for it", async () => {
    const pc = await pcFixture();
    const store = new MemoryStore();
    const transport = await openRelayTransport(pc.offer, { store, openChannel: pc.openChannel });
    cleanup.push(() => transport.close());
    expect(store.saved?.direct).toBeUndefined();
    expect(transport.route).toBe("relay");
    expect(pc.direct).toEqual([]);
  });
});

describe("racing the relay at the start", () => {
  async function paired() {
    const pc = await pcFixture();
    const store = new MemoryStore();
    (await transportFor(pc, store, pc.offer)).close();
    const { code: _code, ...saved } = pc.offer;
    return { pc, store, saved };
  }

  it("lets a direct attempt under way finish when the relay reports its byte cap", async () => {
    const { pc, store, saved } = await paired();
    const timers = new TestClock();
    const directAsked = deferred<void>();
    const letDirect = deferred<void>();
    const relayRefused = deferred<void>();
    const openChannel = async (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) { relayRefused.resolve(); throw new RelayOverCapError(); }
      directAsked.resolve();
      await letDirect.promise;
      return pc.openChannel(channelOffer, options);
    };
    const opening = openRelayTransport(saved, { store, openChannel, directSocket: pc.directSocket, clock: timers });
    opening.then((transport) => cleanup.push(() => transport.close()), () => {});
    await bounded(directAsked.promise);
    timers.advance(DIRECT_HEAD_START_MS);
    await bounded(relayRefused.promise);
    letDirect.resolve();
    expect((await bounded(opening)).route).toBe("direct");
  });

  it("opens the relay too while the saved direct carrier stays silent, before giving up on it", async () => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const { pc, store, saved } = await paired();
    const order: string[] = [];
    const openChannel = (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) order.push("relay");
      else options.signal?.addEventListener("abort", () => order.push("direct given up"), { once: true });
      return pc.openChannel(channelOffer, options);
    };
    const transport = await transportFor(pc, store, saved, { openChannel, directSocket: () => new WebSocket(`ws://127.0.0.1:${silent.port}/v1/ws?v=1`) });
    expect(order[0]).toBe("relay");
    expect(transport.route).toBe("relay");
  });

  it("keeps a direct carrier that is up first after the relay started, and never reports the relay channel it drops", async () => {
    const { pc, store, saved } = await paired();
    const relayStarted = deferred<void>();
    const directUp = deferred<void>();
    const late = deferred<RelayChannel>();
    const openChannel = async (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct !== undefined) {
        await relayStarted.promise;
        const channel = await pc.openChannel(channelOffer, options);
        directUp.resolve();
        return channel;
      }
      relayStarted.resolve();
      await directUp.promise;
      const { signal: _signal, ...rest } = options ?? {};
      const channel = await pc.openChannel(channelOffer, rest);
      late.resolve(channel);
      return channel;
    };
    const losses: Error[] = [];
    const transport = await transportFor(pc, store, saved, { openChannel, onClose: (error) => losses.push(error) });
    expect(transport.route).toBe("direct");
    const dropped = await bounded(late.promise);
    await bounded(new Promise<void>((resolve) => { const check = (): void => { if (!dropped.mux.active) resolve(); else queueMicrotask(check); }; check(); }));
    expect(losses).toEqual([]);
    expect(transport.route).toBe("direct");
  });

  it("races the PC's Tailscale carrier too when a saved LAN address stays silent", async () => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const { pc, store, saved } = await paired();
    const port = pc.service.status().direct!.carriers.at(-1)!.split(":").at(-1);
    const tailscale = `ws://100.64.0.7:${port}`;
    store.saved = { ...store.saved!, direct: [`ws://${LAN}:9`, tailscale] };
    const socketFor = (url: string): WebSocket => new WebSocket(url.startsWith(tailscale) ? url.replace("ws://100.64.0.7:", "ws://127.0.0.1:") : `ws://127.0.0.1:${silent.port}/v1/ws?v=1`);
    const transport = await transportFor(pc, store, saved, { directTailnet: () => true, directSocket: socketFor });
    expect(transport.route).toBe("direct");
    expect(pc.channels.at(-1)!.direct).toBe(tailscale);
  });

  it("keeps a native socket for the PC's Tailscale carrier behind two silent LAN addresses", async () => {
    // Given a phone away from home whose plugin opens two sockets at most (OvisDirectPlugin MAX_SOCKETS), and a PC
    // that names two LAN addresses, silent from here, before its Tailscale one
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const { pc, store, saved } = await paired();
    const port = pc.service.status().direct!.carriers.at(-1)!.split(":").at(-1);
    const tailscale = `ws://100.64.0.7:${port}`;
    store.saved = { ...store.saved!, direct: [`ws://${LAN}:9`, "ws://10.0.0.8:9", tailscale] };
    let open = 0;
    const refused: string[] = [];
    const socketFor = (url: string): WebSocket => {
      if (open >= 2) { refused.push(url); return new WebSocket("ws://127.0.0.1:1/v1/ws?v=1"); }
      open++;
      const socket = new WebSocket(url.startsWith(tailscale) ? url.replace("ws://100.64.0.7:", "ws://127.0.0.1:") : `ws://127.0.0.1:${silent.port}/v1/ws?v=1`);
      socket.addEventListener("close", () => { open--; }, { once: true });
      return socket;
    };
    const transport = await transportFor(pc, store, saved, { directTailnet: () => true, directSocket: socketFor });
    expect(refused).toEqual([]);
    expect(transport.route).toBe("direct");
    expect(pc.channels.at(-1)!.direct).toBe(tailscale);
  });

  it("gives the PC's Tailscale carrier its whole budget while LAN carriers queue in the other socket", async () => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const { pc, store, saved } = await paired();
    const port = pc.service.status().direct!.carriers.at(-1)!.split(":").at(-1);
    const tailscale = `ws://100.64.0.7:${port}`;
    store.saved = { ...store.saved!, direct: ["ws://10.0.0.8:9", "ws://10.0.0.9:9", tailscale] };
    const secondLan = deferred<void>();
    const openChannel = async (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) throw new RelayUnreachableError(null, true);
      if (options.direct === "ws://10.0.0.9:9") secondLan.resolve();
      if (options.direct === tailscale) await secondLan.promise;
      return pc.openChannel(channelOffer, options);
    };
    const socketFor = (url: string): WebSocket => new WebSocket(url.startsWith(tailscale) ? url.replace("ws://100.64.0.7:", "ws://127.0.0.1:") : `ws://127.0.0.1:${silent.port}/v1/ws?v=1`);
    const transport = await transportFor(pc, store, saved, { openChannel, directTailnet: () => true, directSocket: socketFor });
    expect(transport.route).toBe("direct");
    expect(pc.channels.at(-1)!.direct).toBe(tailscale);
  });

  it("gives the carrier a probe proved its whole budget on the switch, past two silent LAN addresses", async () => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const pc = await pcFixture(["ws://10.0.0.8:9", "ws://10.0.0.9:9"]);
    const lan = `ws://${LAN}:${pc.service.status().direct!.carriers.at(-1)!.split(":").at(-1)}`;
    const socketFor = (url: string): WebSocket => url.startsWith(lan) ? pc.directSocket(url) : new WebSocket(`ws://127.0.0.1:${silent.port}/v1/ws?v=1`);
    let paired = false;
    const third = deferred<void>();
    const openChannel = async (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (paired && options?.direct === "ws://10.0.0.9:9") third.resolve();
      if (paired && options?.direct === lan) await third.promise;
      return pc.openChannel(channelOffer, options);
    };
    const transport = await transportFor(pc, new MemoryStore(), withoutDirect(pc.offer), { openChannel, directSocket: socketFor });
    paired = true;
    await routeBecomes(transport, "direct");
    expect(pc.channels.at(-1)!.direct).toBe(lan);
  }, 20_000);

  it("still tries a third LAN carrier behind two silent ones within the budget", async () => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const { pc, store, saved } = await paired();
    const reachable = store.saved!.direct!.at(-1)!;
    store.saved = { ...store.saved!, direct: ["ws://10.0.0.8:9", "ws://10.0.0.9:9", reachable] };
    const openChannel = (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> =>
      options?.direct === undefined ? Promise.reject(new RelayUnreachableError(null, true)) : pc.openChannel(channelOffer, options);
    // the plugin's count, as iOS keeps it: a socket holds its place until its close event, and a third at once is refused
    let open = 0;
    const refused: string[] = [];
    const socketFor = (url: string): WebSocket => {
      if (open >= 2) { refused.push(url); return new WebSocket("ws://127.0.0.1:1/v1/ws?v=1"); }
      open++;
      const socket = url.startsWith(reachable) ? pc.directSocket(url) : new WebSocket(`ws://127.0.0.1:${silent.port}/v1/ws?v=1`);
      socket.addEventListener("close", () => { open--; }, { once: true });
      return socket;
    };
    const transport = await transportFor(pc, store, saved, { openChannel, directSocket: socketFor });
    expect(refused).toEqual([]);
    expect(transport.route).toBe("direct");
    expect(pc.channels.at(-1)!.direct).toBe(reachable);
  });

  it("gives a switch a probe just earned the direct carriers' whole budget, without racing the relay again", async () => {
    const pc = await pcFixture();
    const clock = new TestClock();
    let paired = false;
    let relayAfterPairing = 0;
    const directAsked = deferred<void>();
    const gate = deferred<void>();
    const openChannel = async (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined && paired) relayAfterPairing++;
      if (options?.direct !== undefined) { directAsked.resolve(); await gate.promise; }
      return pc.openChannel(channelOffer, options);
    };
    const transport = await transportFor(pc, new MemoryStore(), withoutDirect(pc.offer), { openChannel, clock });
    paired = true;
    await bounded(directAsked.promise, 15_000);
    clock.advance(DIRECT_HEAD_START_MS);
    gate.resolve();
    await routeBecomes(transport, "direct");
    expect(relayAfterPairing).toBe(0);
  });

  it("gives direct a 100 ms head start, drops it to 0 ms after the relay wins, and restores it after direct wins or the network returns", async () => {
    expect(DIRECT_HEAD_START_MS).toBe(100);
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const { pc, store, saved } = await paired();
    const winners = new Set<string>();
    const silentSocket = (): WebSocket => new WebSocket(`ws://127.0.0.1:${silent.port}/v1/ws?v=1`);

    // 1. First race: direct gets a 100 ms head start before the relay is started.
    const clock1 = new TestClock();
    let relayStarts1 = 0;
    const directStarted1 = deferred<void>();
    const open1 = (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) relayStarts1++;
      else directStarted1.resolve();
      return pc.openChannel(channelOffer, options);
    };
    const connecting1 = openRelayTransport(saved, { store, openChannel: open1, directSocket: silentSocket, clock: clock1, relayWinners: winners });
    await bounded(directStarted1.promise);
    clock1.advance(DIRECT_HEAD_START_MS - 1);
    expect(relayStarts1).toBe(0);
    clock1.advance(1);
    const first = await bounded(connecting1);
    cleanup.push(() => first.close());
    expect(relayStarts1).toBe(1);
    expect(first.route).toBe("relay");
    expect(winners.has(saved.server_id)).toBe(true);
    first.close();

    // 2. Second race for the same PC: relay won the last race, so relay starts at 0 ms (simultaneously).
    const clock2 = new TestClock();
    let relayStarts2 = 0;
    const open2 = (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) relayStarts2++;
      return pc.openChannel(channelOffer, options);
    };
    const second = await bounded(openRelayTransport(saved, { store, openChannel: open2, directSocket: silentSocket, clock: clock2, relayWinners: winners }));
    cleanup.push(() => second.close());
    expect(relayStarts2).toBe(1);
    expect(clock2.now()).toBe(0);
    expect(second.route).toBe("relay");

    // 3. Network returns (`online`): cache is cleared so direct gets its 100 ms head start again.
    globalThis.dispatchEvent(new Event("online"));
    expect(winners.has(saved.server_id)).toBe(false);
    second.close();

    // 4. Direct wins a simultaneous 0 ms race: cache is cleared, and subsequent race waits 100 ms before starting the relay.
    winners.add(saved.server_id);
    const holdRelay = deferred<void>();
    const open4 = async (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) await holdRelay.promise;
      return pc.openChannel(channelOffer, options);
    };
    const directWinner = await bounded(openRelayTransport(saved, { store, openChannel: open4, directSocket: pc.directSocket, relayWinners: winners }));
    cleanup.push(() => { holdRelay.resolve(); directWinner.close(); });
    expect(directWinner.route).toBe("direct");
    expect(winners.has(saved.server_id)).toBe(false);
    holdRelay.resolve();
    directWinner.close();

    const clock3 = new TestClock();
    let relayStarts3 = 0;
    const directStarted3 = deferred<void>();
    const open3 = (channelOffer: RelayOffer, options?: RelayChannelOptions): Promise<RelayChannel> => {
      if (options?.direct === undefined) relayStarts3++;
      else directStarted3.resolve();
      return pc.openChannel(channelOffer, options);
    };
    const connecting3 = openRelayTransport(saved, { store, openChannel: open3, directSocket: silentSocket, clock: clock3, relayWinners: winners });
    await bounded(directStarted3.promise);
    clock3.advance(DIRECT_HEAD_START_MS - 1);
    expect(relayStarts3).toBe(0);
    clock3.advance(1);
    const third = await bounded(connecting3);
    cleanup.push(() => third.close());
    expect(relayStarts3).toBe(1);
  });
});

describe("direct carriers that do not all answer", () => {
  it("comes back on the carrier that proved to be the PC, past one that stays silent", async () => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const pc = await pcFixture([`ws://10.0.0.8:${silent.port}`]);
    const store = new MemoryStore();
    const socketFor = (url: string): WebSocket => new WebSocket(url.replace(`ws://${LAN}:`, "ws://127.0.0.1:").replace("ws://10.0.0.8:", "ws://127.0.0.1:"));
    const moved = pc.opened().then(() => pc.opened());
    const transport = await transportFor(pc, store, withoutDirect(pc.offer), { directSocket: socketFor });
    const direct = await bounded(moved, 15_000);
    expect(direct.direct).toBe(`ws://${LAN}:${pc.service.status().direct!.carriers.at(-1)!.split(":").at(-1)}`);
    expect(transport.route).toBe("direct");
  });
});

describe("probing again", () => {
  it("still probes five minutes on after a relay reconnect came in between", async () => {
    const pc = await pcFixture();
    const store = new MemoryStore();
    const clock = new TestClock();
    let reachable = false;
    const socketFor = (url: string): WebSocket => new WebSocket(reachable ? url.replace(`ws://${LAN}:`, "ws://127.0.0.1:") : "ws://127.0.0.1:1/v1/ws?v=1");
    const reconnected = pc.opened().then(() => pc.opened());
    const transport = await transportFor(pc, store, pc.offer, { directSocket: socketFor, clock });
    pc.channels[0]!.close();
    clock.advance(1_000);
    expect((await reconnected).direct).toBeUndefined();
    reachable = true;
    const moved = pc.opened();
    clock.advance(5 * 60_000);
    expect((await moved).direct).toBeDefined();
    await routeBecomes(transport, "direct");
  });
});

describe("a change of network type", () => {
  it("probes the direct carriers again at once when the phone joins a Wi-Fi, then at most every NETWORK_REPROBE_MIN_MS", async () => {
    // Android's WebView and Chrome tell the network's type; walking onto the PC's Wi-Fi with the app open fires no `online`
    const network = Object.assign(new EventTarget(), { type: "cellular" });
    Object.defineProperty(globalThis.navigator, "connection", { value: network, configurable: true });
    cleanup.push(() => { Reflect.deleteProperty(globalThis.navigator, "connection"); });
    const pc = await pcFixture();
    const clock = new TestClock();
    let reachable = false;
    let sockets = 0;
    let probed = deferred<void>();
    const socketFor = (url: string): WebSocket => {
      sockets++;
      const socket = new WebSocket(reachable ? url.replace(`ws://${LAN}:`, "ws://127.0.0.1:") : "ws://127.0.0.1:1/v1/ws?v=1");
      socket.addEventListener("close", () => probed.resolve());
      return socket;
    };
    const transport = await transportFor(pc, new MemoryStore(), pc.offer, { directSocket: socketFor, clock });
    // the probe after connecting found no direct carrier: the relay carries it, and the next timed probe is 5 min away
    await bounded(probed.promise);
    expect(transport.route).toBe("relay");
    const settle = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
    const change = (type: string): void => { network.type = type; network.dispatchEvent(new Event("change")); };
    // an estimate that changed on the same network is no change
    let before = sockets;
    network.dispatchEvent(new Event("change"));
    await settle();
    expect(sockets).toBe(before);
    // joined a Wi-Fi: probed at once (this one is not the PC's)
    probed = deferred<void>();
    change("wifi");
    await bounded(probed.promise);
    expect(sockets).toBeGreaterThan(before);
    // the wake also probed the relay carrier: its PONG (a probe out is shared) is in before the clock moves on
    await bounded((transport as unknown as { channel: RelayChannel }).channel.mux.measure());
    // left it and joined the PC's within the wait: no probe yet, one when the wait ends, which moves to the direct carrier
    reachable = true;
    before = sockets;
    change("cellular");
    change("wifi");
    await settle();
    expect(sockets).toBe(before);
    const moved = pc.opened();
    clock.advance(NETWORK_REPROBE_MIN_MS);
    expect((await bounded(moved)).direct).toBeDefined();
    await routeBecomes(transport, "direct");
  });
});

describe("a handover that ends the direct carrier", () => {
  it("moves back off the relay within seconds once the PC's direct carrier answers again, not at the next five-minute probe", async () => {
    // on Tailscale over LTE, the phone joins the PC's Wi-Fi: Android ends the direct socket, and for a few seconds
    // neither of the PC's carriers answers while the new network settles, so the reconnect lands on the relay
    const network = Object.assign(new EventTarget(), { type: "cellular" });
    Object.defineProperty(globalThis.navigator, "connection", { value: network, configurable: true });
    cleanup.push(() => { Reflect.deleteProperty(globalThis.navigator, "connection"); });
    const pc = await pcFixture();
    const clock = new TestClock();
    let reachable = true;
    let transport: RelayTransport | undefined;
    const probedOnRelay = deferred<void>();
    const socketFor = (url: string): WebSocket => {
      const onRelay = transport?.route === "relay";
      const socket = new WebSocket(reachable ? url.replace(`ws://${LAN}:`, "ws://127.0.0.1:") : "ws://127.0.0.1:1/v1/ws?v=1");
      socket.addEventListener("close", () => { if (onRelay) probedOnRelay.resolve(); });
      return socket;
    };
    transport = await transportFor(pc, new MemoryStore(), pc.offer, { directSocket: socketFor, clock });
    expect(transport.route).toBe("direct");
    reachable = false;
    const reconnected = pc.opened();
    network.type = "wifi";
    network.dispatchEvent(new Event("change"));
    pc.channels.at(-1)!.close();
    clock.advance(1_000);
    // losing the direct carrier falls back to the relay at once
    expect((await reconnected).direct).toBeUndefined();
    await routeBecomes(transport, "relay");
    // the probe the relay carrier starts with still finds nothing: the network has not settled yet
    await bounded(probedOnRelay.promise);
    reachable = true;
    const moved = pc.opened();
    clock.advance(30_000);
    expect((await bounded(moved)).direct).toBeDefined();
    await routeBecomes(transport, "direct");
  });

  it("keeps the settle window's probe times whatever probes run out of turn or start before it", () => {
    const fiveMinutes = 5 * 60_000;
    // the page shown again probed at 40 s, between the 37 s and 67 s probes: the 67 s one still comes
    expect(nextDirectProbeAt(40_000, 0, 1)).toBe(67_000);
    // the window began while a probe was running (a network change on a hidden page): its 2 s probe still comes
    expect(nextDirectProbeAt(-500, 0, 1)).toBe(2_000);
    // past the window, and outside any, every five minutes times the backoff
    expect(nextDirectProbeAt(127_500, 0, 2)).toBe(127_500 + 2 * fiveMinutes);
    expect(nextDirectProbeAt(1_000, -Infinity, 1)).toBe(1_000 + fiveMinutes);
  });

  it("keeps probing at the settle pace when the relay drops while its first probe runs", async () => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const pc = await pcFixture();
    const clock = new TestClock();
    let reachable = true;
    let transport: RelayTransport | undefined;
    const probing = deferred<void>();
    const probedAgain = deferred<void>();
    let relayProbes = 0;
    // while the network settles a reconnect's direct attempt is refused; the first relay carrier's probe gets no answer
    // (it is still waiting when that carrier drops), and a later one is refused
    const socketFor = (url: string): WebSocket => {
      if (reachable) return new WebSocket(url.replace(`ws://${LAN}:`, "ws://127.0.0.1:"));
      if (transport?.route !== "relay") return new WebSocket("ws://127.0.0.1:1/v1/ws?v=1");
      if (relayProbes++ === 0) {
        probing.resolve();
        return new WebSocket(`ws://127.0.0.1:${silent.port}/v1/ws?v=1`);
      }
      const refused = new WebSocket("ws://127.0.0.1:1/v1/ws?v=1");
      refused.addEventListener("close", () => probedAgain.resolve());
      return refused;
    };
    const settle = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
    transport = await transportFor(pc, new MemoryStore(), pc.offer, { directSocket: socketFor, clock });
    expect(transport.route).toBe("direct");
    reachable = false;
    const onRelay = pc.opened();
    pc.channels.at(-1)!.close();
    clock.advance(1_000);
    expect((await onRelay).direct).toBeUndefined();
    await bounded(probing.promise);
    // the relay carrier drops while that probe still waits: the next relay carrier keeps the settle pace
    const againOnRelay = pc.opened();
    pc.channels.at(-1)!.close();
    clock.advance(1_000);
    expect((await againOnRelay).direct).toBeUndefined();
    await routeBecomes(transport, "relay");
    // its 2 s settle probe is due already and finds nothing yet
    await bounded(probedAgain.promise);
    await settle();
    reachable = true;
    const moved = pc.opened();
    clock.advance(30_000);
    expect((await bounded(moved)).direct).toBeDefined();
    await routeBecomes(transport, "direct");
  });
});

describe("a planned switch", () => {
  it("is not reported as a lost carrier, a real loss is", async () => {
    const pc = await pcFixture();
    const losses: Error[] = [];
    const moved = pc.opened().then(() => pc.opened());
    await transportFor(pc, new MemoryStore(), withoutDirect(pc.offer), { onClose: (error) => losses.push(error) });
    const direct = await moved;
    expect(direct.direct).toBeDefined();
    expect(losses).toEqual([]);
    const back = pc.opened();
    direct.close();
    await back;
    expect(losses).toHaveLength(1);
  });

  it("waits until no WebSocket sent anything for three seconds", async () => {
    const pc = await pcFixture();
    const clock = new TestClock();
    let reachable = false;
    let probed = deferred<void>();
    const socketFor = (url: string): WebSocket => {
      const socket = new WebSocket(reachable ? url.replace(`ws://${LAN}:`, "ws://127.0.0.1:") : "ws://127.0.0.1:1/v1/ws?v=1");
      socket.addEventListener("close", () => probed.resolve());
      return socket;
    };
    const transport = await transportFor(pc, new MemoryStore(), pc.offer, { directSocket: socketFor, clock });
    await probed.promise;
    const terminal = transport.openSocket("/ws");
    cleanup.push(() => terminal.close());
    await bounded(new Promise<void>((resolve, reject) => { terminal.onopen = () => resolve(); terminal.onclose = () => reject(new Error("closed")); }));
    reachable = true;
    probed = deferred<void>();
    terminal.send(JSON.stringify({ type: "ping" }));
    const before = pc.channels.length;
    const moved = pc.opened();
    globalThis.dispatchEvent(new Event("online"));
    await bounded(probed.promise);
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(pc.channels.length).toBe(before);
    clock.advance(5_000);
    expect((await moved).direct).toBeDefined();
  });
});

describe("what holds a switch back", () => {
  it("counts a request that only mentions event streams in its Accept header", async () => {
    const pc = await pcFixture();
    const transport = await openRelayTransport(pc.offer, { store: new MemoryStore(), openChannel: pc.openChannel });
    cleanup.push(() => transport.close());
    const open = (): number => (transport as unknown as { openHttp: number }).openHttp;
    const abort = new AbortController();
    cleanup.push(() => abort.abort());
    const response = await transport.fetch("/api/machines/events", { signal: abort.signal, headers: { accept: "application/json, text/event-stream;q=0" } });
    expect(open()).toBe(1);
    abort.abort();
    await response.body?.cancel().catch(() => {});
  });
});

describe("probing a direct carrier", () => {
  it("proves the PC and makes no session; another key is not the PC", async () => {
    const pc = await pcFixture();
    const carrier = `ws://${LAN}:${pc.service.status().direct!.carriers[0]!.split(":").at(-1)}`;
    expect(await probeDirect(pc.offer, carrier, pc.directSocket, 2_000)).toBe(true);
    expect(await probeDirect({ ...pc.offer, server_public_key: exportPublicKey(generateKeyPair().publicKey) }, carrier, pc.directSocket, 2_000)).toBe(false);
    expect(pc.service.status().sessions).toBe(0);
  });

  it("leaves nothing running after a host that is not the PC never answers the handshake", async () => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 426 }),
      websocket: { open: (socket) => { socket.send(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })); }, message() {} } });
    cleanup.push(() => silent.stop(true));
    const live = new Set<unknown>();
    const { setInterval: realSet, clearInterval: realClear } = globalThis;
    globalThis.setInterval = ((callback: () => void, ms?: number) => { const id = realSet(callback, ms); live.add(id); return id; }) as typeof setInterval;
    globalThis.clearInterval = ((id: Parameters<typeof clearInterval>[0]) => { live.delete(id); realClear(id); }) as typeof clearInterval;
    cleanup.push(() => { globalThis.setInterval = realSet; globalThis.clearInterval = realClear; for (const id of live) realClear(id as never); });
    const offer: RelayOffer = { v: 1, server_id: "0123456789abcdef0123456789abcdef", server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.test" };
    const proven = await probeDirect(offer, `ws://${LAN}:${silent.port}`, (url) => new WebSocket(url.replace(`ws://${LAN}:`, "ws://127.0.0.1:")), 300);
    expect(proven).toBe(false);
    expect(live.size).toBe(0);
  });

  it("leaves nothing running when the socket refuses the handshake's first send", async () => {
    const live = new Set<unknown>();
    const { setInterval: realSet, clearInterval: realClear } = globalThis;
    globalThis.setInterval = ((callback: () => void, ms?: number) => { const id = realSet(callback, ms); live.add(id); return id; }) as typeof setInterval;
    globalThis.clearInterval = ((id: Parameters<typeof clearInterval>[0]) => { live.delete(id); realClear(id); }) as typeof clearInterval;
    cleanup.push(() => { globalThis.setInterval = realSet; globalThis.clearInterval = realClear; for (const id of live) realClear(id as never); });
    const offer: RelayOffer = { v: 1, server_id: "0123456789abcdef0123456789abcdef", server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.test" };
    const socket = { binaryType: "arraybuffer" as BinaryType, readyState: 1, onmessage: null as ((event: MessageEvent) => void) | null, onclose: null, onerror: null,
      send() { throw new Error("socket refused the send"); }, close() {} };
    const probing = probeDirect(offer, `ws://${LAN}:7319`, () => socket, 2_000);
    socket.onmessage?.({ data: JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) }) } as MessageEvent);
    expect(await probing).toBe(false);
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(live.size).toBe(0);
  });

  it("pairs with a six-digit code directly, and still refuses codeless pairing without a saved device", async () => {
    const pc = await pcFixture();
    const carrier = `ws://${LAN}:${pc.service.status().direct!.carriers[0]!.split(":").at(-1)}`;
    const { code: _code, ...codeless } = pc.offer;
    const error = await openRelayChannel(codeless, { store: new MemoryStore(), direct: carrier, socket: pc.directSocket }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DirectCarrierUnusableError);
    expect(pc.direct).toEqual([]);
    const channel = await openRelayChannel(pc.offer, { store: new MemoryStore(), direct: carrier, socket: pc.directSocket });
    cleanup.push(() => channel.close());
    expect(channel.direct).toBe(carrier);
    expect(channel.device.device_id).toBeTruthy();
  });
});
