import { afterEach, expect, test } from "bun:test";
import { DEFAULT_RELAY_LIMITS, memoryLimiters, relayFlags, relayLimits, relayLimitsFromArgs, relayPassFromArgs, relayPublicOriginFromArgs, relayTrustedProxiesFromArgs } from "./bun-limits.ts";
import { parsePublicOrigin, parseTrustedProxies } from "./address.ts";
import { startBunRelay } from "./bun.ts";
import { admit, CLOSE, MAX_PENDING } from "./core.ts";
import { Peer, newServer, relayUrls } from "./relay-test-client.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });
const upgrade = { headers: { upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } };
const request = () => new Request(relayUrls("http://relay.test", newServer()).client, upgrade);
const status = async (response: Awaited<ReturnType<typeof admit>>) => response instanceof Response ? response.status : 101;

test("default token buckets enforce 120 per address and refill without sleeps", async () => {
  let now = 0;
  const limiters = memoryLimiters(relayLimits(), () => now);
  const req = request();
  for (let i = 0; i < 120; i++) expect(await status(await admit(req, "a", limiters))).toBe(101);
  expect(await status(await admit(req, "a", limiters))).toBe(429);
  now = 499;
  expect(await status(await admit(req, "a", limiters))).toBe(429);
  now = 500;
  expect(await status(await admit(req, "a", limiters))).toBe(101);
  expect(await status(await admit(req, "a", limiters))).toBe(429);
});

test("global default stops the 601st connection across addresses", async () => {
  const limiters = memoryLimiters(relayLimits(), () => 0);
  const req = request();
  for (let i = 0; i < 600; i++) expect(await status(await admit(req, `ip-${i}`, limiters))).toBe(101);
  const refused = await admit(req, "another", limiters);
  expect(await status(refused)).toBe(429);
  if (refused instanceof Response) expect(refused.headers.get("retry-after")).toBe("60");
});

test("address bookkeeping fails closed at its cap and reclaims only idle buckets", async () => {
  let now = 0;
  const limits = memoryLimiters(relayLimits({ maxAddresses: 2, perAddressPerMinute: 1 }), () => now);
  expect(await limits.perAddress.limit({ key: "a" })).toEqual({ success: true });
  expect(await limits.perAddress.limit({ key: "b" })).toEqual({ success: true });
  expect(await limits.perAddress.limit({ key: "c" })).toEqual({ success: false });
  expect(await limits.perAddress.limit({ key: "a" })).toEqual({ success: false });
  now = 60_000;
  expect(await limits.perAddress.limit({ key: "c" })).toEqual({ success: true });
});

test("flags override environment values and invalid budgets fail startup", () => {
  const limits = relayLimitsFromArgs(["--max-sockets", "9", "--per-address-per-minute", "7", "--max-sockets-per-address", "5", "--max-backpressure-bytes", "65536"], {
    RELAY_MAX_SOCKETS: "8", RELAY_PER_ADDRESS_PER_MINUTE: "6", RELAY_MAX_ROOMS: "3",
    RELAY_GLOBAL_PER_MINUTE: "17", RELAY_MAX_ADDRESSES: "11", RELAY_MAX_SOCKETS_PER_ADDRESS: "4",
    RELAY_MAX_QUEUED_BYTES: "2097152", RELAY_MAX_QUEUED_PER_ADDRESS_BYTES: "524288",
  });
  expect(limits).toEqual({
    maxSockets: 9, perAddressPerMinute: 7, maxRooms: 3, maxPairRooms: 256, globalPerMinute: 17, maxAddresses: 11, maxSocketsPerAddress: 5,
    maxBackpressureBytes: 65536, maxQueuedBytes: 2097152, maxQueuedPerAddressBytes: 524288,
  });
  expect(relayLimitsFromArgs([], { RELAY_MAX_SOCKETS_PER_ADDRESS: "4" }).maxSocketsPerAddress).toBe(4);
  for (const value of ["0", "-1", "NaN", "1.5", "Infinity", "", "9007199254740992"]) {
    expect(() => relayLimitsFromArgs(["--max-sockets", value], {})).toThrow();
    expect(() => relayLimitsFromArgs([], { RELAY_MAX_ROOMS: value })).toThrow();
    expect(() => relayLimitsFromArgs(["--max-sockets-per-address", value], {})).toThrow();
    expect(() => relayLimitsFromArgs(["--max-backpressure-bytes", value], {})).toThrow();
    expect(() => relayLimitsFromArgs([], { RELAY_MAX_QUEUED_BYTES: value })).toThrow();
    expect(() => relayLimitsFromArgs(["--max-queued-per-address-bytes", value], {})).toThrow();
  }
  expect(() => relayLimitsFromArgs(["--max-rooms"], {})).toThrow();
});

test("flags take --flag value or --flag=value, and an unknown flag, a stray word or a flag without its value fails startup", () => {
  expect(relayLimitsFromArgs(["--max-sockets=9", "--max-rooms", "3"], {})).toMatchObject({ maxSockets: 9, maxRooms: 3 });
  expect(relayPassFromArgs(["--pass-mode=enforce", "--pass-keys=0badc0de:00"], {})).toMatchObject({ RELAY_PASS_MODE: "enforce", RELAY_PASS_KEYS: "0badc0de:00" });
  expect(relayTrustedProxiesFromArgs(["--trusted-proxy=127.0.0.1"], {})).toHaveLength(1);
  expect(relayPublicOriginFromArgs(["--public-origin=https://relay-ap.ovis.sh"], {})?.host).toBe("relay-ap.ovis.sh");
  // the first of a flag given twice, as before
  expect(relayFlags(["--port=1", "--hostname", "h", "--port", "2"])).toEqual({ port: "1", hostname: "h" });
  // a value starting with a dash is still the flag's value, and fails its own check
  expect(relayFlags(["--max-sockets", "-1"])).toEqual({ "max-sockets": "-1" });
  for (const [args, message] of [
    [["--max-socket", "9"], 'Unknown relay argument "--max-socket"'],
    [["--max-sockets=9", "stray"], 'Unknown relay argument "stray"'],
    [["-p", "1"], 'Unknown relay argument "-p"'],
    [["--", "--port", "1"], 'Unknown relay argument "--"'],
    [["--port"], "--port needs a value"],
    [["--hostname", "h", "--meter-state"], "--meter-state needs a value"],
  ] as const) {
    expect(() => relayFlags(args)).toThrow(message);
    expect(() => relayLimitsFromArgs(args, {})).toThrow(message);
  }
});

test("Bun starts with default rate limiting and ignores spoofed forwarding addresses", async () => {
  const relay = startBunRelay({ port: 0, limiters: memoryLimiters(relayLimits(), () => 0) });
  cleanup.push(() => relay.stop());
  const base = `http://127.0.0.1:${relay.port}`;
  const headers = { ...upgrade.headers, "sec-websocket-key": "invalid" };
  for (let i = 0; i < 120; i++) {
    expect((await fetch(relayUrls(base, newServer()).client, { headers })).status).toBe(426);
  }
  const refused = await fetch(relayUrls(base, newServer()).client, {
    headers: { ...headers, "x-forwarded-for": "203.0.113.123" },
  });
  expect(refused.status).toBe(429);
  expect(refused.headers.get("retry-after")).toBe("60");
  expect((await fetch(`${base}/health`)).status).toBe(200);
});

test.each(["rooms", "sockets"] as const)("Bun reserves the %s cap across concurrent upgrades and releases it on close", async (cap) => {
  const relay = startBunRelay({ port: 0, limits: { maxRooms: cap === "rooms" ? 1 : 10, maxSockets: cap === "sockets" ? 1 : 10 } });
  cleanup.push(() => relay.stop());
  const base = `ws://127.0.0.1:${relay.port}`;
  const one = new Peer(new WebSocket(relayUrls(base, newServer()).client));
  const two = new Peer(new WebSocket(relayUrls(base, newServer()).client));
  await Promise.all([one.ready, two.ready]);
  const live = one.socket.readyState === WebSocket.OPEN ? one : two;
  const refused = live === one ? two : one;
  await refused.closeCode();
  expect((await live.json())["type"]).toBe("assigned");
  const response = await fetch(relayUrls(base.replace("ws:", "http:"), newServer()).client, upgrade);
  expect(response.status).toBe(503);
  live.socket.close();
  await live.closeCode();
  const next = await Peer.open(relayUrls(base, newServer()).client);
  expect((await next.json())["type"]).toBe("assigned");
});

test("failed upgrades release room and socket reservations", async () => {
  const relay = startBunRelay({ port: 0, limits: { maxRooms: 1, maxSockets: 1 } });
  cleanup.push(() => relay.stop());
  const base = `ws://127.0.0.1:${relay.port}`;
  const response = await fetch(relayUrls(base.replace("ws:", "http:"), newServer()).client, {
    headers: { ...upgrade.headers, "sec-websocket-key": "invalid" },
  });
  expect(response.status).toBe(426);
  const peer = await Peer.open(relayUrls(base, newServer()).client);
  expect((await peer.json())["type"]).toBe("assigned");
});

test("one address cannot hold more than its share of open sockets, waiting or connected, and gets its place back on close", async () => {
  const relay = startBunRelay({ port: 0, limits: { perAddressPerMinute: 10_000, globalPerMinute: 10_000 } });
  cleanup.push(() => relay.stop());
  const base = `ws://127.0.0.1:${relay.port}`;
  const held: Peer[] = [];
  for (let i = 0; i < DEFAULT_RELAY_LIMITS.maxSocketsPerAddress; i++) {
    const peer = await Peer.open(relayUrls(base, newServer()).client);
    expect((await peer.json())["type"]).toBe("assigned");
    held.push(peer);
  }
  const refused = await fetch(relayUrls(base.replace("ws:", "http:"), newServer()).client, upgrade);
  expect(refused.status).toBe(429);
  expect(refused.headers.get("retry-after")).toBe("60");
  expect(await refused.text()).toBe("too many open connections from this address");
  expect(held.every((peer) => peer.socket.readyState === WebSocket.OPEN)).toBe(true);
  held[0]!.socket.close();
  await held[0]!.closeCode();
  const next = await Peer.open(relayUrls(base, newServer()).client);
  expect((await next.json())["type"]).toBe("assigned");
});

test("a failed upgrade gives the address its place back", async () => {
  const relay = startBunRelay({ port: 0, limits: { maxSocketsPerAddress: 1 } });
  cleanup.push(() => relay.stop());
  const base = `ws://127.0.0.1:${relay.port}`;
  const response = await fetch(relayUrls(base.replace("ws:", "http:"), newServer()).client, {
    headers: { ...upgrade.headers, "sec-websocket-key": "invalid" },
  });
  expect(response.status).toBe(426);
  const peer = await Peer.open(relayUrls(base, newServer()).client);
  expect((await peer.json())["type"]).toBe("assigned");
});

test.each([["rooms", 256], ["sockets", 1024]] as const)("Bun enforces the default %s capacity", async (cap, capacity) => {
  const relay = startBunRelay({ port: 0, limits: {
    perAddressPerMinute: 10_000, globalPerMinute: 10_000, maxSocketsPerAddress: 2048,
    ...(cap === "sockets" ? { maxRooms: 2048 } : {}),
  } });
  cleanup.push(() => relay.stop());
  const base = `ws://127.0.0.1:${relay.port}`;
  for (let i = 0; i < capacity; i++) {
    const peer = await Peer.open(relayUrls(base, newServer()).client);
    expect((await peer.json())["type"]).toBe("assigned");
  }
  const response = await fetch(relayUrls(base.replace("ws:", "http:"), newServer()).client, upgrade);
  expect(response.status).toBe(503);
});

test("Bun extracts real client IPs behind --trusted-proxy (bucketing IPv6 by /64) and keeps untrusted spoofing isolated", async () => {
  const relay = startBunRelay({
    port: 0,
    trustedProxies: parseTrustedProxies("127.0.0.1,::1"),
    limits: { perAddressPerMinute: 2, globalPerMinute: 100, maxSocketsPerAddress: 10 },
  });
  cleanup.push(() => relay.stop());
  const base = `http://127.0.0.1:${relay.port}`;
  const headers = { ...upgrade.headers, "sec-websocket-key": "invalid" };
  // Client A uses its 2/min budget behind the trusted proxy.
  for (let i = 0; i < 2; i++) {
    expect((await fetch(relayUrls(base, newServer()).client, { headers: { ...headers, "x-forwarded-for": "198.51.100.1" } })).status).toBe(426);
  }
  expect((await fetch(relayUrls(base, newServer()).client, { headers: { ...headers, "x-forwarded-for": "198.51.100.1" } })).status).toBe(429);
  // Client B behind the same proxy still gets its own budget.
  expect((await fetch(relayUrls(base, newServer()).client, { headers: { ...headers, "x-forwarded-for": "203.0.113.2" } })).status).toBe(426);
  // IPv6 clients rotating interface IDs within the same /64 share one bucket.
  expect((await fetch(relayUrls(base, newServer()).client, { headers: { ...headers, "x-forwarded-for": "2001:db8:aaaa:bbbb::1" } })).status).toBe(426);
  expect((await fetch(relayUrls(base, newServer()).client, { headers: { ...headers, "x-forwarded-for": "2001:db8:aaaa:bbbb::2" } })).status).toBe(426);
  expect((await fetch(relayUrls(base, newServer()).client, { headers: { ...headers, "x-forwarded-for": "2001:db8:aaaa:bbbb::3" } })).status).toBe(429);
});

test("Bun enforces --public-origin with 421 Misdirected Request on WS routes while keeping /health reachable", async () => {
  const relay = startBunRelay({ port: 0, publicOrigin: parsePublicOrigin("https://relay-ap.ovis.sh") });
  cleanup.push(() => relay.stop());
  const base = `http://127.0.0.1:${relay.port}`;
  expect((await fetch(`${base}/health`)).status).toBe(200);
  // Wrong Host (127.0.0.1:port) is rejected 421 pre-upgrade.
  expect((await fetch(relayUrls(base, newServer()).client, upgrade)).status).toBe(421);
  // Matching Host passes through to normal WS validation (426 for invalid key).
  expect((await fetch(relayUrls(base, newServer()).client, {
    headers: { ...upgrade.headers, "sec-websocket-key": "invalid", host: "relay-ap.ovis.sh" },
  })).status).toBe(426);
  expect(relayTrustedProxiesFromArgs(["--trusted-proxy", "127.0.0.1"], {})).toHaveLength(1);
  expect(relayPublicOriginFromArgs(["--public-origin", "https://relay-ap.ovis.sh"], {})?.host).toBe("relay-ap.ovis.sh");
});

test("Bun applies source-fair pending eviction so a flooding IP behind a trusted proxy cannot evict an honest client", async () => {
  const relay = startBunRelay({
    port: 0,
    trustedProxies: parseTrustedProxies("127.0.0.1,::1"),
    limits: { perAddressPerMinute: 1000, globalPerMinute: 1000, maxSocketsPerAddress: 64 },
  });
  cleanup.push(() => relay.stop());
  const id = newServer();
  const base = `ws://127.0.0.1:${relay.port}`;
  const openWithIp = async (ip: string) => {
    const ws = new WebSocket(relayUrls(base, id).client, { headers: { "x-forwarded-for": ip } } as unknown as string[]);
    const peer = new Peer(ws);
    await peer.ready;
    expect((await peer.json())["type"]).toBe("assigned");
    return peer;
  };
  const honest = await openWithIp("203.0.113.10");
  const flood: Peer[] = [];
  for (let i = 0; i < MAX_PENDING + 1; i++) flood.push(await openWithIp("198.51.100.7"));
  expect(await flood[0]!.closeCode()).toBe(CLOSE.TRY_AGAIN);
  expect(await flood[1]!.closeCode()).toBe(CLOSE.TRY_AGAIN);
  expect(honest.socket.readyState).toBe(WebSocket.OPEN);
  honest.socket.close();
  for (const peer of flood) peer.socket.close();
});
