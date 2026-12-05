import { afterEach, describe, expect, it } from "bun:test";
import { loadRelayIdentity } from "../server/relay/identity.ts";
import { RelayLink } from "../server/relay/link.ts";
import { RelaySession } from "../server/relay/session.ts";
import { bounded, deferred, relayDevice, relayFixture, TestClock } from "../server/relay/test-helpers.ts";
import { importPublicKey, importSecretKey, openDaemonSecureChannel } from "../shared/relay-e2ee.ts";
import type { Transport } from "../shared/relay-e2ee.ts";
import type { RelayDevice, RelayDeviceStore } from "../shared/relay-device.ts";
import type { RelayOffer } from "../shared/relay-offer.ts";
import { openRelayChannel } from "../shared/relay-channel.ts";
import { clearRelayWinners, DIRECT_HEAD_START_MS, openRelayTransport } from "../src/lib/relay/transport.ts";
import { NETSIM_PROFILES, percentile, SimLink, SimRelay, type NetProfile, type SimSocket } from "./netsim.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  clearRelayWinners();
  for (const stop of cleanups.splice(0).reverse()) await stop();
});

function deviceStore(offer: RelayOffer, device: Awaited<ReturnType<typeof relayDevice>>, direct: readonly string[] = []): RelayDeviceStore {
  let saved: RelayDevice | undefined = {
    server_id: offer.server_id, server_public_key: offer.server_public_key, relay: offer.relay,
    device_id: device.id, private_key: device.keys.privateKey, public_spki: device.publicKey,
    label: "NetSim Phone", ...(direct.length ? { direct } : {}),
  };
  return {
    get: async () => saved,
    update: async (_id, change) => (saved = change(saved)),
    list: async () => saved ? [saved] : [],
    remove: async () => { saved = undefined; },
  };
}

/** Attaches a simulated direct listener speaking the same Noise + Ovis Mux v1 protocol as DirectCarrier. */
function makeDirectSim(fixture: ReturnType<typeof relayFixture>, identity: ReturnType<typeof loadRelayIdentity>, profile: NetProfile) {
  const links: SimLink[] = [];
  cleanups.push(() => { for (const link of links) link.dispose(); });
  return (): SimSocket => {
    const link = new SimLink(profile);
    links.push(link);
    const { client, server } = link.pair();
    server.onopen = () => {
      server.send(JSON.stringify({ type: "assigned", connection_id: "aa".repeat(16) }));
      const transport: Transport = {
        onmessage: null, onclose: null, onerror: null,
        send: (data) => server.send(data),
        close: (code, reason) => server.close(code, reason),
      };
      server.onmessage = (event) => transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== "string" });
      server.onclose = (event) => transport.onclose?.(event.code, event.reason);
      void openDaemonSecureChannel(transport, {
        daemonKeyPair: {
          publicKey: importPublicKey(identity.public_key),
          secretKey: importSecretKey(identity.secret_key),
        },
        events: { onmessage: (data) => session?.receive(data) },
      }).then((channel) => {
        session = new RelaySession({
          channel, services: fixture.app.context.services, port: fixture.app.port, serverId: identity.server_id,
          serverVersion: "0.5.16", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024, noSasPairing: true,
        });
      }).catch(() => server.close());
      let session: RelaySession | undefined;
    };
    return client;
  };
}

async function setupRelayPc(profile: NetProfile, enableWarm = true, clock?: TestClock, wallNow?: () => number) {
  const fixture = relayFixture();
  cleanups.push(() => fixture.close());
  const identity = loadRelayIdentity(fixture.stateDir);
  const device = await relayDevice(fixture);
  const simRelay = new SimRelay(enableWarm);
  cleanups.push(() => simRelay.stop());
  const pcLinks: SimLink[] = [];
  const online = deferred<void>();
  const warmReady = deferred<void>();
  let warmCount = 0;
  const link = new RelayLink({
    relay: "wss://relay.netsim", identity, services: fixture.app.context.services, port: fixture.app.port,
    ...(clock ? { clock } : {}), ...(wallNow ? { now: wallNow } : {}),
    connect: (url) => {
      const { socket, link: netLink } = simRelay.connect(url, profile);
      pcLinks.push(netLink);
      if (new URL(url).searchParams.has("warm")) {
        warmCount++;
        socket.addEventListener("open", () => { setTimeout(() => warmReady.resolve(), profile.oneWayMs * 3 + 20); });
      }
      return socket as unknown as WebSocket;
    },
    onState: (phase) => { if (phase === "online") online.resolve(); },
  });
  cleanups.push(() => link.stop());
  link.start();
  await bounded(online.promise);
  if (enableWarm && warmCount > 0) await bounded(warmReady.promise);
  const offer: RelayOffer = { v: 1, server_id: identity.server_id, server_public_key: identity.public_key, relay: "wss://relay.netsim" };
  return { fixture, identity, device, simRelay, link, offer, pcLinks };
}

describe("netsim mobile and WAN transport profiles", () => {
  it("LAN profile: direct carrier wins quickly with zero relay connections opened", async () => {
    const pc = await setupRelayPc(NETSIM_PROFILES.good5g);
    const directUrl = "ws://10.0.0.7:7319";
    const store = deviceStore(pc.offer, pc.device, [directUrl]);
    let relayDials = 0;
    const directSocket = makeDirectSim(pc.fixture, pc.identity, NETSIM_PROFILES.lan);
    const started = performance.now();
    const transport = await bounded(openRelayTransport(pc.offer, {
      store,
      directSocket,
      socket: (url) => { relayDials++; return pc.simRelay.connect(url, NETSIM_PROFILES.good5g).socket; },
    }));
    const elapsed = performance.now() - started;
    cleanups.push(() => transport.close());
    expect(transport.route).toBe("direct");
    expect(relayDials).toBe(0);
    expect(elapsed).toBeLessThan(DIRECT_HEAD_START_MS);
  });

  it("good 5G profile: a warm socket eliminates data-socket setup RTTs compared to a cold non-warm relay", async () => {
    const cold = await setupRelayPc(NETSIM_PROFILES.good5g, false);
    const warm = await setupRelayPc(NETSIM_PROFILES.good5g, true);

    const coldStart = performance.now();
    const coldCh = await bounded(openRelayChannel(cold.offer, {
      store: deviceStore(cold.offer, cold.device),
      socket: (url) => cold.simRelay.connect(url, NETSIM_PROFILES.good5g, 1).socket,
    }));
    const coldMs = performance.now() - coldStart;
    cleanups.push(() => coldCh.close());

    const warmStart = performance.now();
    const warmCh = await bounded(openRelayChannel(warm.offer, {
      store: deviceStore(warm.offer, warm.device),
      socket: (url) => warm.simRelay.connect(url, NETSIM_PROFILES.good5g, 1).socket,
    }));
    const warmMs = performance.now() - warmStart;
    cleanups.push(() => warmCh.close());

    // At 40 ms RTT, avoiding control-notify + data-connect + server-proof saves at least ~2 RTTs (~80 ms).
    expect(warmMs).toBeLessThan(coldMs - 40);
  });

  it("lossy 4G profile: interactive WebSocket echoes stay responsive during a concurrent bulk HTTP download", async () => {
    const bulkBytes = new Uint8Array(256 * 1024).fill(0x41);
    const fixture = relayFixture();
    cleanups.push(() => fixture.close());
    const identity = loadRelayIdentity(fixture.stateDir);
    const device = await relayDevice(fixture);
    const simRelay = new SimRelay(true);
    cleanups.push(() => simRelay.stop());
    const offer: RelayOffer = { v: 1, server_id: identity.server_id, server_public_key: identity.public_key, relay: "wss://relay.netsim" };

    // Wire a direct-to-session simulated lossy 4G link so we exercise real Noise + MuxEngine 4:1 scheduling.
    const netLink = new SimLink(NETSIM_PROFILES.lossy4g, 42);
    cleanups.push(() => netLink.dispose());
    const { client, server } = netLink.pair();
    server.onopen = () => {
      server.send(JSON.stringify({ type: "assigned", connection_id: "bb".repeat(16) }));
      const transport: Transport = {
        onmessage: null, onclose: null, onerror: null,
        send: (data) => server.send(data),
        close: (code, reason) => server.close(code, reason),
      };
      server.onmessage = (ev) => transport.onmessage?.({ data: ev.data, isBinary: typeof ev.data !== "string" });
      server.onclose = (ev) => transport.onclose?.(ev.code, ev.reason);
      void openDaemonSecureChannel(transport, {
        daemonKeyPair: { publicKey: importPublicKey(identity.public_key), secretKey: importSecretKey(identity.secret_key) },
        events: { onmessage: (data) => session?.receive(data) },
      }).then((channel) => {
        session = new RelaySession({
          channel, services: fixture.app.context.services, port: fixture.app.port, serverId: identity.server_id,
          serverVersion: "0.5.16", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024,
          dispatch: async () => new Response(bulkBytes),
          onWs: (stream) => {
            stream.accept();
            stream.onMessage = (msg) => { stream.send(msg); };
          },
        });
      });
      let session: RelaySession | undefined;
    };

    const transport = await bounded(openRelayTransport(offer, {
      store: deviceStore(offer, device),
      socket: () => client,
    }));
    cleanups.push(() => transport.close());

    const ws = transport.openSocket("/ws");
    await bounded(new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onclose = () => reject(new Error("ws closed")); }));

    // Launch a 256 KiB HTTP bulk download while measuring 6 interactive WS echo round trips.
    const bulkPromise = transport.fetch("/api/bulk").then((r) => r.arrayBuffer());
    const echoes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const t0 = performance.now();
      const reply = new Promise<void>((resolve) => { ws.onmessage = () => resolve(); });
      ws.send(`ping-${i}`);
      await bounded(reply);
      echoes.push(performance.now() - t0);
    }
    const downloaded = await bounded(bulkPromise);
    expect(downloaded.byteLength).toBe(bulkBytes.byteLength);
    // Even under 5 Mbps lossy 4G bulk transfer, 4:1 interactive scheduling keeps p95 echo well under 1.2 s.
    expect(percentile(echoes, 95)).toBeLessThan(1_200);
    ws.close();
  });

  it("blackhole handoff profile: OS sleep/wake jump recovers immediately after a silent link blackhole", async () => {
    const clock = new TestClock();
    let wall = 10_000_000;
    const pc = await setupRelayPc(NETSIM_PROFILES.good5g, false, clock, () => wall);

    // Silently blackhole the active PC control link (simulating Wi-Fi -> 5G drop with no TCP RST/FIN).
    for (const netLink of pc.pcLinks) netLink.setBlackhole(true);
    const linksBefore = pc.pcLinks.length;

    // Trigger OS sleep/wake clock jump: RelayLink immediately redials without waiting 30 s for ping timeout.
    wall += 60_000;
    clock.advance(5_000);
    expect(pc.pcLinks.length).toBeGreaterThan(linksBefore);

    // New phone connects cleanly through the fresh control link.
    const ch = await bounded(openRelayChannel(pc.offer, {
      store: deviceStore(pc.offer, pc.device),
      socket: (url) => pc.simRelay.connect(url, NETSIM_PROFILES.good5g).socket,
    }));
    cleanups.push(() => ch.close());
    expect(ch.mux.active).toBe(true);
  });

  it("blackhole handoff without sleep: online event probes and replaces a silent half-open client carrier", async () => {
    const pc = await setupRelayPc(NETSIM_PROFILES.good5g, true);
    const clock = new TestClock();
    const clientLinks: SimLink[] = [];
    const transport = await bounded(openRelayTransport(pc.offer, {
      store: deviceStore(pc.offer, pc.device),
      clock,
      socket: (url) => {
        const connected = pc.simRelay.connect(url, NETSIM_PROFILES.good5g);
        clientLinks.push(connected.link);
        return connected.socket;
      },
    }));
    cleanups.push(() => transport.close());
    expect((await bounded(transport.fetch("/api/devices"))).status).toBe(200);
    expect(clientLinks).toHaveLength(1);

    const carrierDown = deferred<void>();
    const carrierBack = deferred<void>();
    cleanups.push(transport.onRouteChange(() => {
      if (transport.route === undefined) carrierDown.resolve();
      else if (clientLinks.length >= 2 && transport.route === "relay") carrierBack.resolve();
    }));

    // Wi-Fi -> 5G handoff with no OS sleep jump: active link silently blackholes while TCP stays OPEN.
    clientLinks[0]!.setBlackhole(true);
    globalThis.dispatchEvent(new Event("online"));
    clock.advance(3_000);
    // the carrier going down has scheduled its immediate redial on the test clock
    await bounded(carrierDown.promise);
    clock.advance(0);
    await bounded(carrierBack.promise);

    expect(clientLinks.length).toBeGreaterThanOrEqual(2);
    expect((await bounded(transport.fetch("/api/devices"))).status).toBe(200);
  });

  it("CGNAT relay-only profile: adaptive relay-winner cache removes the 100 ms direct head start on subsequent opens", async () => {
    const pc = await setupRelayPc(NETSIM_PROFILES.cgnatRelayOnly, true);
    const directUrl = "ws://10.0.0.7:7319";
    const store = deviceStore(pc.offer, pc.device, [directUrl]);
    const winners = new Set<string>();
    const blackholeDirect = makeDirectSim(pc.fixture, pc.identity, { ...NETSIM_PROFILES.lan, blackhole: true });

    // 1. First open: direct is blackholed behind CGNAT, so relay starts after DIRECT_HEAD_START_MS (100 ms).
    const t1 = performance.now();
    const first = await bounded(openRelayTransport(pc.offer, {
      store, directSocket: blackholeDirect, relayWinners: winners,
      socket: (url) => pc.simRelay.connect(url, NETSIM_PROFILES.cgnatRelayOnly, 7).socket,
    }));
    const firstMs = performance.now() - t1;
    expect(first.route).toBe("relay");
    expect(winners.has(pc.offer.server_id)).toBe(true);
    first.close();

    // Wait briefly for the warm socket replacement to settle on the simulated relay.
    await new Promise((r) => setTimeout(r, 120));

    // 2. Second open: relay starts at 0 ms simultaneously alongside blackholed direct, saving ~100 ms.
    const t2 = performance.now();
    const second = await bounded(openRelayTransport(pc.offer, {
      store, directSocket: blackholeDirect, relayWinners: winners,
      socket: (url) => pc.simRelay.connect(url, NETSIM_PROFILES.cgnatRelayOnly, 7).socket,
    }));
    const secondMs = performance.now() - t2;
    cleanups.push(() => second.close());
    expect(second.route).toBe("relay");
    expect(secondMs).toBeLessThan(firstMs - 60);
  });
});
