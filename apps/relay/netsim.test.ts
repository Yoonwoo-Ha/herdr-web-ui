import { afterEach, describe, expect, it } from "bun:test";
import { loadRelayIdentity } from "../host/relay/identity.ts";
import { RelayLink } from "../host/relay/link.ts";
import { RelaySession } from "../host/relay/session.ts";
import { bounded, deferred, relayDevice, relayFixture, TestClock } from "../host/relay/test-helpers.ts";
import { importPublicKey, importSecretKey, openDaemonSecureChannel } from "../../packages/mux/relay-e2ee.ts";
import type { Transport } from "../../packages/mux/relay-e2ee.ts";
import type { RelayDevice, RelayDeviceStore } from "../../packages/mux/relay-device.ts";
import type { RelayOffer } from "../../packages/mux/relay-offer.ts";
import { openRelayChannel } from "../../packages/mux/relay-channel.ts";
import { decodeFrame, FrameType } from "../../packages/mux/relay-mux.ts";
import { DIRECT_HEAD_START_MS, isFatalRelayError, openRelayTransport } from "../../next/bridge/lib/relay/transport.ts";
import type { RelayChannelOptions } from "../../next/bridge/lib/relay/channel.ts";
import { NETSIM_PROFILES, SimLink, SimRelay, type NetProfile, type SimSocket } from "./netsim.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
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
          serverVersion: "0.5.16", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024,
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
  const warmReady = deferred<void>();
  const simRelay = new SimRelay(enableWarm, warmReady.resolve);
  cleanups.push(() => simRelay.stop());
  const pcLinks: SimLink[] = [];
  const online = deferred<void>();
  let dataDials = 0;
  const link = new RelayLink({
    relay: "wss://relay.netsim", identity, services: fixture.app.context.services, port: fixture.app.port,
    ...(clock ? { clock } : {}), ...(wallNow ? { now: wallNow } : {}),
    connect: (url) => {
      const { socket, link: netLink } = simRelay.connect(url, profile);
      pcLinks.push(netLink);
      if (new URL(url).searchParams.has("connection_id")) dataDials++;
      return socket as unknown as WebSocket;
    },
    onState: (phase) => { if (phase === "online") online.resolve(); },
  });
  cleanups.push(() => link.stop());
  link.start();
  await bounded(online.promise);
  if (enableWarm) await bounded(warmReady.promise);
  const offer: RelayOffer = { v: 1, server_id: identity.server_id, server_public_key: identity.public_key, relay: "wss://relay.netsim" };
  return { fixture, identity, device, simRelay, link, offer, pcLinks, get dataDials() { return dataDials; } };
}

describe("netsim mobile and WAN transport profiles", () => {
  it("LAN profile: direct carrier wins without opening a relay connection", async () => {
    const pc = await setupRelayPc(NETSIM_PROFILES.good5g);
    const directUrl = "ws://10.0.0.7:7319";
    const store = deviceStore(pc.offer, pc.device, [directUrl]);
    let relayDials = 0;
    const directSocket = makeDirectSim(pc.fixture, pc.identity, NETSIM_PROFILES.lan);
    const clock = new TestClock();
    const transport = await bounded(openRelayTransport(pc.offer, {
      store,
      directSocket,
      clock,
      socket: (url) => { relayDials++; return pc.simRelay.connect(url, NETSIM_PROFILES.good5g).socket; },
    }));
    cleanups.push(() => transport.close());
    expect(transport.route).toBe("direct");
    // Let the simulated LAN handshake finish before expiring the head start.
    clock.advance(DIRECT_HEAD_START_MS);
    expect(relayDials).toBe(0);
  });

  it("good 5G profile: a warm socket eliminates data-socket setup RTTs compared to a cold non-warm relay", async () => {
    const cold = await setupRelayPc(NETSIM_PROFILES.good5g, false);
    const warm = await setupRelayPc(NETSIM_PROFILES.good5g, true);

    const coldCh = await bounded(openRelayChannel(cold.offer, {
      store: deviceStore(cold.offer, cold.device),
      socket: (url) => cold.simRelay.connect(url, NETSIM_PROFILES.good5g, 1).socket,
    }));
    cleanups.push(() => coldCh.close());

    const warmCh = await bounded(openRelayChannel(warm.offer, {
      store: deviceStore(warm.offer, warm.device),
      socket: (url) => warm.simRelay.connect(url, NETSIM_PROFILES.good5g, 1).socket,
    }));
    cleanups.push(() => warmCh.close());

    // A fresh data dial costs a socket open and server proof before it can carry the session.
    expect(cold.dataDials).toBe(1);
    expect(warm.dataDials).toBe(0);
  });

  it("lossy 4G profile: interactive WebSocket echoes stay responsive during a concurrent bulk HTTP download", async () => {
    const bulkBytes = new Uint8Array(256 * 1024).fill(0x41);
    const pings = Array.from({ length: 6 }, (_, i) => `ping-${i}`);
    const bulkStarted = deferred<void>();
    const echoesQueued = deferred<void>();
    let queuedEchoes = 0;
    let bulkFrames = 0;
    const bulkFramesAhead: number[] = [];
    const fixture = relayFixture();
    cleanups.push(() => fixture.close());
    const identity = loadRelayIdentity(fixture.stateDir);
    const device = await relayDevice(fixture);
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
        const send = channel.send.bind(channel);
        channel.send = async (data) => {
          const type = typeof data === "string" ? undefined : decodeFrame(new Uint8Array(data)).type;
          if (type === FrameType.HTTP_DATA && ++bulkFrames === 1) {
            // Hold one in-flight frame so the replies and the remaining download contend in the mux.
            bulkStarted.resolve();
            await echoesQueued.promise;
          }
          if (type === FrameType.WS_DATA) bulkFramesAhead.push(bulkFrames);
          await send(data);
        };
        session = new RelaySession({
          channel, services: fixture.app.context.services, port: fixture.app.port, serverId: identity.server_id,
          serverVersion: "0.5.16", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024,
          dispatch: async () => new Response(bulkBytes),
          onWs: (stream) => {
            stream.accept();
            stream.onMessage = (msg) => {
              stream.send(msg);
              if (++queuedEchoes === pings.length) echoesQueued.resolve();
            };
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

    const replies = deferred<void>();
    const echoes: string[] = [];
    ws.onmessage = (event) => {
      echoes.push(String(event.data));
      if (echoes.length === pings.length) replies.resolve();
    };
    const [downloaded] = await bounded(Promise.all([
      transport.fetch("/api/bulk").then((r) => r.arrayBuffer()),
      bulkStarted.promise.then(() => {
        for (const ping of pings) ws.send(ping);
        return replies.promise;
      }),
    ]));
    expect(downloaded.byteLength).toBe(bulkBytes.byteLength);
    expect(echoes).toEqual(pings);
    // One frame was already in flight; 4:1 scheduling allows at most two more bulk frames ahead of six replies.
    expect(bulkFramesAhead).toHaveLength(pings.length);
    expect(Math.max(...bulkFramesAhead)).toBeLessThanOrEqual(3);
    ws.close();
  });

  it("blackhole handoff profile: OS sleep/wake jump recovers immediately after a silent link blackhole", async () => {
    const clock = new TestClock();
    let wall = 10_000_000;
    const pc = await setupRelayPc(NETSIM_PROFILES.good5g, false, clock, () => wall);

    // Silently blackhole the active PC control link (simulating Wi-Fi -> 5G drop with no TCP RST/FIN).
    for (const netLink of pc.pcLinks) netLink.setBlackhole(true);
    const linksBefore = pc.pcLinks.length;

    // Trigger OS sleep/wake clock jump: RelayLink probes the open control link and redials after the 3 s wake probe timeout (instead of waiting 30 s for ping timeout).
    wall += 60_000;
    clock.advance(5_000);
    clock.advance(3_000);
    expect(pc.pcLinks.length).toBeGreaterThan(linksBefore);

    // New phone connects cleanly through the fresh control link.
    const ch = await bounded(openRelayChannel(pc.offer, {
      store: deviceStore(pc.offer, pc.device),
      socket: (url) => pc.simRelay.connect(url, NETSIM_PROFILES.good5g).socket,
    }));
    cleanups.push(() => ch.close());
    expect(ch.mux.active).toBe(true);
  });

  it("a phone that took the warm socket of a PC whose network just moved starts again as soon as the PC is back", async () => {
    const clock = new TestClock();
    let wall = 10_000_000;
    const pc = await setupRelayPc(NETSIM_PROFILES.good5g, true, clock, () => wall);
    for (const netLink of pc.pcLinks) netLink.setBlackhole(true);

    const open = (options: Partial<RelayChannelOptions> = {}) => openRelayChannel(pc.offer, {
      store: deviceStore(pc.offer, pc.device),
      socket: (url) => pc.simRelay.connect(url, NETSIM_PROFILES.good5g).socket,
      ...options,
    });
    const assigned = deferred<boolean | undefined>();
    const first = open({ onAssigned: assigned.resolve }).then(() => "opened", (error: unknown) => error);
    // the relay still counts the old control socket, and hands the phone the old warm one
    expect(await bounded(assigned.promise)).toBe(true);

    wall += 60_000;
    clock.advance(5_000);
    clock.advance(3_000);
    // at once, not after the relay's 15 s for a PC that does not answer; and an error the phone tries again on
    const lost = await bounded(first);
    expect(lost).toMatchObject({ code: "internal_error" });
    expect(isFatalRelayError(lost)).toBe(false);
    const channel = await bounded(open());
    cleanups.push(() => channel.close());
    expect(channel.mux.active).toBe(true);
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

  it("CGNAT relay-only profile: blackholed direct falls back to relay after the fixed direct head start", async () => {
    const pc = await setupRelayPc(NETSIM_PROFILES.cgnatRelayOnly, false);
    const directUrl = "ws://10.0.0.7:7319";
    const blackholeDirect = makeDirectSim(pc.fixture, pc.identity, { ...NETSIM_PROFILES.lan, blackhole: true });

    const connect = async () => {
      // The simulated PC advertises no direct hints; keep the same saved candidate in both races.
      const store = deviceStore(pc.offer, pc.device, [directUrl]);
      const clock = new TestClock();
      const directStarted = deferred<void>();
      const relayStarts: number[] = [];
      const opening = openRelayTransport(pc.offer, {
        store, clock,
        directSocket: () => {
          const socket = blackholeDirect();
          directStarted.resolve();
          return socket;
        },
        openChannel: (offer, optionsGiven?: RelayChannelOptions) => { const options = optionsGiven ?? {};
          if (options.direct === undefined) relayStarts.push(clock.now());
          return openRelayChannel(offer, { ...options, store });
        },
        socket: (url) => pc.simRelay.connect(url, NETSIM_PROFILES.cgnatRelayOnly, 7).socket,
      });
      // Give the race enough virtual time to expire the direct head start, then check when the relay started.
      const transport = await bounded(Promise.all([
        opening,
        directStarted.promise.then(() => clock.advance(DIRECT_HEAD_START_MS)),
      ]).then(([connected]) => connected));
      cleanups.push(() => transport.close());
      expect(transport.route).toBe("relay");
      transport.close();
      return relayStarts;
    };

    expect(await connect()).toEqual([DIRECT_HEAD_START_MS]);
    expect(await connect()).toEqual([DIRECT_HEAD_START_MS]);
  });
});
