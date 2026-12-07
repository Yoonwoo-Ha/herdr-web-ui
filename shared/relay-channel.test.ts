import { expect, it } from "bun:test";
import { openRelayChannel, openRelayChannelWithFallback, orderDirectRoutes, RelayPcOfflineError, type RelayChannel, type RelayChannelOptions, type RelaySocket } from "./relay-channel.ts";
import { exportPublicKey, generateKeyPair, importPublicKey } from "./relay-e2ee.ts";
import { deriveServerId } from "./relay-server-proof.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "./relay-regions.ts";
import type { RelayDevice, RelayDeviceStore } from "./relay-device.ts";

const lan = "ws://192.168.1.20:7319";
const lan2 = "ws://10.0.0.5:7319";
const tailnet = "ws://100.101.102.103:7319";

it.each([
  ["same-network addresses before Tailscale ones, whatever order the PC named them in", [tailnet, lan, lan2], undefined, [lan, lan2, tailnet]],
  ["the carrier that worked last first among its kind", [lan, lan2, tailnet], lan2, [lan2, lan, tailnet]],
  ["a Tailscale carrier that worked last still after the same network's", [lan, tailnet], tailnet, [lan, tailnet]],
] as const)("orders direct routes: %s", (_name, carriers, worked, expected) => {
  expect(orderDirectRoutes(carriers, worked)).toEqual([...expected]);
});

it("includes eligible extraRelays only when stored.relays is absent and the saved relay is Ovis-managed", async () => {
  const key = generateKeyPair().publicKey;
  const server_public_key = exportPublicKey(key);
  const server_id = deriveServerId(importPublicKey(server_public_key));
  const ec = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const makeStore = (device: RelayDevice): RelayDeviceStore => ({
    async get(id) { return id === device.server_id ? device : undefined; },
    async list() { return [device]; },
    async remove() {},
    async update(_id, change) { return change(device); },
  });
  const baseDevice = (relay: string, relays?: readonly string[]): RelayDevice => ({
    server_id, server_public_key, relay, ...(relays ? { relays } : {}),
    device_id: "dev-1", private_key: ec.privateKey, public_spki: "fixture", label: "Phone",
  });
  const fakeSocket = (urls: string[]) => (url: string): RelaySocket => {
    urls.push(url);
    const sock: RelaySocket = {
      binaryType: "arraybuffer",
      readyState: 1,
      send() {},
      close() {},
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    queueMicrotask(() => sock.onclose?.(new CloseEvent("close", { code: 1006 })));
    return sock;
  };

  // 1. Saved global relay without stored.relays + Seoul extraRelays -> races both global and Seoul
  const raced: { candidates?: readonly string[]; urls: string[] } = { urls: [] };
  await openRelayChannel({ v: 1, server_id, server_public_key, relay: GLOBAL_RELAY }, {
    store: makeStore(baseDevice(GLOBAL_RELAY)), label: "Phone", race: true, extraRelays: [SEOUL_RELAY],
    socket: fakeSocket(raced.urls),
    onRelay: (_relay, candidates) => { raced.candidates = candidates; },
  }).catch(() => {});
  expect(raced.candidates).toEqual([GLOBAL_RELAY, SEOUL_RELAY]);
  expect(raced.urls.some((url) => url.startsWith(GLOBAL_RELAY))).toBe(true);
  expect(raced.urls.some((url) => url.startsWith(SEOUL_RELAY))).toBe(true);

  // 2. Saved global relay WITH authenticated stored.relays -> ignores extraRelays
  const authed: { candidates?: readonly string[]; urls: string[] } = { urls: [] };
  await openRelayChannel({ v: 1, server_id, server_public_key, relay: GLOBAL_RELAY }, {
    store: makeStore(baseDevice(GLOBAL_RELAY, [GLOBAL_RELAY])), label: "Phone", race: true, extraRelays: [SEOUL_RELAY],
    socket: fakeSocket(authed.urls),
    onRelay: (_relay, candidates) => { authed.candidates = candidates; },
  }).catch(() => {});
  expect(authed.candidates).toEqual([GLOBAL_RELAY]);
  expect(authed.urls.every((url) => url.startsWith(GLOBAL_RELAY))).toBe(true);

  // 3. Saved self-hosted relay -> never trades for extraRelays
  const selfHosted: { candidates?: readonly string[]; urls: string[] } = { urls: [] };
  await openRelayChannel({ v: 1, server_id, server_public_key, relay: "wss://self-hosted.example" }, {
    store: makeStore(baseDevice("wss://self-hosted.example")), label: "Phone", race: true, extraRelays: [SEOUL_RELAY],
    socket: fakeSocket(selfHosted.urls),
    onRelay: (_relay, candidates) => { selfHosted.candidates = candidates; },
  }).catch(() => {});
  expect(selfHosted.candidates).toEqual(["wss://self-hosted.example"]);
  expect(selfHosted.urls.every((url) => url.startsWith("wss://self-hosted.example"))).toBe(true);

  // 4. openRelayChannelWithFallback falls back from global to Seoul extraRelay when global reports PC offline
  const tried: string[] = [];
  const fakeChannel = { close() {} } as unknown as RelayChannel;
  const opened = await openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "race" | "onRelay" | "extraRelays">>(
    { v: 1, server_id, server_public_key, relay: GLOBAL_RELAY },
    { extraRelays: [SEOUL_RELAY] },
    async (offer, options) => {
      const target = options.carrier ?? offer.relay;
      tried.push(target);
      if (options.race) options.onRelay?.(GLOBAL_RELAY, [GLOBAL_RELAY, SEOUL_RELAY]);
      if (target === GLOBAL_RELAY) throw new RelayPcOfflineError();
      return fakeChannel;
    },
  );
  expect(tried).toEqual([GLOBAL_RELAY, SEOUL_RELAY]);
  expect(opened.relay).toBe(SEOUL_RELAY);

  // 5. Storage timeout before onRelay must NEVER allow extraRelays to override authenticated stored.relays
  let getCalls = 0;
  const flakyStore: RelayDeviceStore = {
    async get(id) {
      getCalls += 1;
      if (getCalls === 1) throw new DOMException("Timed out", "TimeoutError");
      return id === server_id ? baseDevice(GLOBAL_RELAY, [GLOBAL_RELAY]) : undefined;
    },
    async list() { return [baseDevice(GLOBAL_RELAY, [GLOBAL_RELAY])]; },
    async remove() {},
    async update(_id, change) { return change(baseDevice(GLOBAL_RELAY, [GLOBAL_RELAY])); },
  };
  const timeoutUrls: string[] = [];
  await openRelayChannelWithFallback(
    { v: 1, server_id, server_public_key, relay: GLOBAL_RELAY },
    { store: flakyStore, label: "Phone", extraRelays: [SEOUL_RELAY], socket: fakeSocket(timeoutUrls) },
    openRelayChannel,
  ).catch(() => {});
  expect(timeoutUrls.some((url) => url.startsWith(SEOUL_RELAY))).toBe(false);

  // 6. Direct non-racing fallback carrier (race: false) also respects authenticated stored.relays
  const nonRaceUrls: string[] = [];
  await openRelayChannel({ v: 1, server_id, server_public_key, relay: GLOBAL_RELAY }, {
    store: makeStore(baseDevice(GLOBAL_RELAY, [GLOBAL_RELAY])), label: "Phone", race: false, carrier: SEOUL_RELAY,
    socket: fakeSocket(nonRaceUrls),
  }).catch(() => {});
  expect(nonRaceUrls.every((url) => url.startsWith(GLOBAL_RELAY))).toBe(true);

  // 7. When fallback's non-racing attempt revalidates against a narrowed relay list and opens the same carrier as
  //    attempt 1, openRelayChannelWithFallback reports the actual live relay and omits `missed`.
  let fallbackStep = 0;
  const narrowed = await openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "race" | "onRelay" | "extraRelays">>(
    { v: 1, server_id, server_public_key, relay: SEOUL_RELAY },
    {},
    async (_offer, options) => {
      fallbackStep += 1;
      if (fallbackStep === 1) {
        options.onRelay?.(SEOUL_RELAY, [SEOUL_RELAY, GLOBAL_RELAY]);
        throw new RelayPcOfflineError();
      }
      // Carrier requested was GLOBAL_RELAY, but narrowed stored.relays selected SEOUL_RELAY
      options.onRelay?.(SEOUL_RELAY, [SEOUL_RELAY]);
      return fakeChannel;
    },
  );
  expect(narrowed.relay).toBe(SEOUL_RELAY);
  expect(narrowed.missed).toBeUndefined();
});
