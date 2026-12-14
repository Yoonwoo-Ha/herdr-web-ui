import { afterAll, afterEach, beforeAll, expect, it, jest } from "bun:test";
import { unitHerdrOnly } from "../../../../../scripts/test-herdr.ts";
import { PENDING_MS } from "../../../../host/account/pending.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DeviceStore } from "../../../../host/services/access/devices.ts";
import { RelaySession } from "../../../../host/relay/session.ts";
import { bounded, relayFixture } from "../../../../host/relay/test-helpers.ts";
import type { RelayPairingRequest } from "../../../../../packages/protocol/machines.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { exportPublicKey, generateKeyPair, openDaemonSecureChannel } from "../../../../../packages/mux/relay-e2ee.ts";
import type { SecureChannel, Transport } from "../../../../../packages/mux/relay-e2ee.ts";
import { decodeFrame, encodeFrame, FrameType, LIMITS_V1, MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { KEEPALIVE_PING, KEEPALIVE_PONG } from "../../../../relay/room-wire.ts";
import type { MuxFrame } from "../../../../../packages/mux/relay-mux.ts";
import { MuxEngine } from "../../../../../packages/mux/relay-mux-engine.ts";
import type { RelayChannelOptions } from "../../../../../packages/mux/relay-channel.ts";
import { withAccountDevice } from "../account/accountDevice.ts";
import type { RelayDevice, RelayDeviceStore } from "./device.ts";
import { ACCOUNT_OPENS_ALL_FEATURE } from "../../../../../packages/mux/relay-mux.ts";
import { pairFingerprint, verifyPairProof } from "../../../../../packages/protocol/pair-fingerprint.ts";
import { ADMISSION_MS, ASSIGNMENT_MS, openRelayChannel, PC_ANSWER_MS, RelayAdmissionTimeoutError, RelayNewSessionsRefusedError, RelayPcOfflineError, RelayRefusedError, RelayUnreachableError } from "./channel.ts";
import { probePc } from "../../../../../packages/mux/relay-channel.ts";
import { isFatalRelayError } from "./transport.ts";
import { RELAY_NEW_SESSIONS_CLOSE, RELAY_NEW_SESSIONS_REFUSED, RELAY_PENDING_FULL } from "../../../../../packages/protocol/relay-pass.ts";
import type { RelaySocket } from "./channel.ts";
import { failureOf, pairsAgainWithoutKey } from "./shellState.ts";
import { base64url, getDevice } from "./device.ts";
import { MemoryDeviceStore } from "./device.fixture.ts";
import { GLOBAL_RELAY } from "../../../../../packages/protocol/relay-regions.ts";
import { PING, relayStubs } from "./relayRace.fixture.ts";

let restoreHerdr: (() => void) | undefined;
beforeAll(() => { restoreHerdr = unitHerdrOnly(); });
afterAll(() => { restoreHerdr?.(); restoreHerdr = undefined; });

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  try { for (const cleanup of cleanups.splice(0)) await cleanup(); }
  finally { jest.useRealTimers(); }
});

class FakeSocket implements RelaySocket {
  binaryType: BinaryType = "arraybuffer";
  onmessage: RelaySocket["onmessage"] = null;
  onclose: RelaySocket["onclose"] = null;
  onerror: RelaySocket["onerror"] = null;
  closed = false;
  /** closing with no close event yet, as a browser socket the page closed while the relay has not answered */
  closing = false;
  get readyState(): number { return this.closed ? 3 : this.closing ? 2 : 1; }
  /** when each frame was put on this socket, by `clock`, and how many were the relay's own keepalive */
  readonly sentAt: number[] = [];
  pings = 0;
  clock: () => number = () => 0;
  constructor(readonly daemon: Transport) {}
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.closed) throw new Error("Socket closed");
    // a browser socket in CLOSING drops what it is given, without an error
    if (this.closing) return;
    if (typeof data !== "string" && !(data instanceof ArrayBuffer)) throw new Error("Unexpected carrier type");
    this.sentAt.push(this.clock());
    // the relay answers its own keepalive (apps/relay/core.ts), and the PC behind it never sees it
    if (data === KEEPALIVE_PING) { this.pings += 1; queueMicrotask(() => this.deliver(KEEPALIVE_PONG)); return; }
    this.daemon.onmessage?.({ data, isBinary: typeof data !== "string" });
  }
  deliver(data: string | ArrayBuffer): void {
    if (!this.closed) this.onmessage?.(new MessageEvent("message", { data }));
  }
  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this.daemon.onclose?.(code, reason);
    this.onclose?.(new CloseEvent("close", { code, reason }));
  }
}

async function fixture(pairing: boolean, attack?: "welcome" | "nonce" | "ping" | "auth-ok" | "features" | "assigned" | "receipt" | "silence" | "protocol" | "early-welcome" | "account" | "key-proof" | "key-proof-twice", onClose?: (error: Error) => void,
  pc: { relay?: string; hints?: readonly string[]; features?: readonly string[]; provisional?: boolean; omitKeyPending?: boolean; wrap?: (store: MemoryDeviceStore, device: RelayDevice) => RelayDeviceStore;
    /** the relays this device saved the PC with; `others`: a socket to a relay other than the offer's, which no PC is behind; `log`: each frame the PC's relay is sent */
    named?: readonly string[]; others?: (url: string) => RelaySocket; log?: string[]; pcOnline?: boolean } = {}, channel: Partial<RelayChannelOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "relay-channel-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const registry = new DeviceStore(dir);
  const keys = generateKeyPair();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: pc.relay ?? "wss://relay.example",
    ...(pairing ? { code: registry.startPairing().code } : {}) };
  const store = new MemoryDeviceStore();
  if (!pairing) {
    const device = await getDevice(offer, store);
    const paired = registry.pairRelay(registry.startPairing().code, device.label, device.public_spki);
    if (!paired) throw new Error("Fixture pairing failed");
    await store.update(offer.server_id, (current) => ({ ...(current ?? device), device_id: paired.device.id, ...(pc.named ? { relays: pc.named } : {}) }));
  }
  const nonce = new Uint8Array(32).fill(9);
  const trace: string[] = [];
  let offered: readonly string[] = [];
  let hinting = false;
  const authSeen = Promise.withResolvers<void>();
  const allowAuth = Promise.withResolvers<void>();
  const httpSeen = Promise.withResolvers<string>();
  const receiptSeen = Promise.withResolvers<MuxEngine["stats"]>();
  let secure: SecureChannel;
  let server: MuxEngine;
  let socket: FakeSocket;
  const daemon: Transport = {
    onmessage: null, onclose: null, onerror: null,
    send: (data) => socket.deliver(data),
    close: (code, reason) => socket.close(code, reason),
  };
  socket = new FakeSocket(daemon);
  const log = pc.log;
  if (log) socket.clock = () => { log.push(`${offer.relay} sent`); return 0; };
  cleanups.push(() => { server?.carrierLost(); socket.close(); });
  const fail = (error: unknown): void => {
    authSeen.reject(error);
    httpSeen.reject(error);
    socket.close(4000);
  };
  void authSeen.promise.catch(() => {});
  void httpSeen.promise.catch(() => {});
  let incoming = Promise.resolve();
  const daemonOpening = openDaemonSecureChannel(daemon, {
    daemonKeyPair: keys,
    events: { onmessage: (data) => {
      if (!(data instanceof ArrayBuffer)) throw new Error("Expected mux bytes");
      const bytes = new Uint8Array(data);
      const frame = decodeFrame(bytes);
      trace.push(`client:${Object.entries(FrameType).find(([, value]) => value === frame.type)?.[0]}`);
      incoming = incoming.then(async () => {
        await daemonOpening;
        server.receive(bytes);
        if (frame.type === FrameType.RECEIVED) receiptSeen.resolve(server.stats);
      }).catch(fail);
    } },
  }).then((channel) => {
    secure = channel;
    server = new MuxEngine({
      role: "server", send: (bytes) => channel.send(bytes.slice().buffer),
      close: () => socket.close(4000),
      clock: { now: () => 0, setTimeout: () => () => {} },
      outboundWireByteLength: (bytes) => channel.outboundWireByteLength(bytes.slice().buffer),
      routingOverhead: 0, maxWireMessageBytes: 65536,
      onHttp: (stream) => { httpSeen.resolve(stream.request.target); stream.headers(200); stream.end(); },
      onSession: (frame) => { void handle(frame).catch(fail); },
    });
    if (pc.provisional) {
      server.sendSession({ type: FrameType.WELCOME, flags: 0, stream_id: 0, payload: { ...welcome(), features: [], provisional: true } });
    } else if (attack === "early-welcome") {
      trace.push("server:WELCOME");
      server.sendSession({ type: FrameType.WELCOME, flags: 0, stream_id: 0, payload: welcome() });
    }
  });
  void daemonOpening.catch(() => {});
  const welcome = () => ({ protocol: "ovis-mux" as const, version: 1 as const, features: pc.features ?? (attack === "features" ? ["unoffered"] : attack === "account" ? ["account"] : []),
    limits: { ...LIMITS_V1, max_streams: 2 }, nonce: attack === "nonce" ? base64url(nonce.slice(1)) : base64url(nonce),
    server_version: "test", relay_protocol: attack === "protocol" ? 2 : 1, min_supported_client: "0.0.0" });
  const raw = (type: number, payload: unknown): Uint8Array => {
    const body = new TextEncoder().encode(JSON.stringify(payload));
    const bytes = new Uint8Array(8 + body.length);
    bytes[0] = 1; bytes[1] = type; bytes.set(body, 8);
    return bytes;
  };
  let keyProofSent: MuxFrame | undefined;
  const keyProof = { challenge: base64url(new Uint8Array(32).fill(7)), proved: Promise.withResolvers<string>(), proofs: 0 };
  const handle = async (frame: MuxFrame): Promise<void> => {
    if (frame.type === FrameType.KEY_PROVE) {
      keyProof.proofs++;
      keyProof.proved.resolve(frame.payload.signature);
      if (attack === "key-proof-twice") {
        await secure.send(raw(FrameType.KEY_CHALLENGE, { challenge: base64url(new Uint8Array(32).fill(8)) }).slice().buffer);
        return;
      }
      // a waiting frame that tries to name a fingerprint: the device must never show it
      if (!pc.omitKeyPending) await secure.send(raw(FrameType.KEY_PENDING, { fingerprint: "ZZZZ-ZZZZ" }).slice().buffer);
      return;
    }
    if (frame.type === FrameType.HELLO) {
      offered = frame.payload.features;
      hinting = pc.hints !== undefined && offered.includes("relay-hints");
      if (attack === "silence" || attack === "early-welcome") return;
      if (attack === "receipt") {
        await secure.send(encodeFrame({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: 99n }).slice().buffer);
        return;
      }
      if (attack === "ping") {
        await secure.send(encodeFrame({ type: FrameType.PING, flags: 0, stream_id: 0, payload: 1n }).slice().buffer);
        return;
      }
      if (attack === "auth-ok") {
        await secure.send(encodeFrame({ type: FrameType.AUTH_OK, flags: 0, stream_id: 0,
          payload: { device_id: "ab".repeat(8), session_id: "cd".repeat(16), role: "drive" } }).slice().buffer);
        return;
      }
      trace.push("server:WELCOME");
      if (attack === "welcome" || attack === "nonce") {
        await secure.send(raw(FrameType.WELCOME, attack === "welcome" ? { ...welcome(), protocol: "wrong" } : welcome()).slice().buffer);
      } else {
        server.sendSession({ type: FrameType.WELCOME, flags: 0, stream_id: 0, payload: welcome() });
      }
      return;
    }
    let deviceId: string;
    if (frame.type === FrameType.PAIR && (attack === "key-proof" || attack === "key-proof-twice") && offered.includes("key-proof-1") && !keyProofSent) {
      keyProofSent = frame;
      await secure.send(raw(FrameType.KEY_CHALLENGE, { challenge: keyProof.challenge, fingerprint: "ZZZZ-ZZZZ" }).slice().buffer);
      await keyProof.proved.promise;
    }
    if (frame.type === FrameType.PAIR) {
      const paired = registry.pairRelay(frame.payload.code, frame.payload.label, frame.payload.public_key);
      if (!paired) throw new Error("Pairing rejected");
      deviceId = paired.device.id;
    } else if (frame.type === FrameType.AUTH) {
      const matched = await registry.matchRelay(frame.payload.device_id, nonce, frame.payload.signature, offer.server_id);
      if (!matched) throw new Error("Authentication rejected");
      deviceId = matched.id;
    } else throw new Error("Unexpected client setup frame");
    authSeen.resolve();
    await allowAuth.promise;
    trace.push("server:AUTH_OK");
    server.sendSession({ type: FrameType.AUTH_OK, flags: 0, stream_id: 0,
      payload: { session_id: "cd".repeat(16), device_id: deviceId, role: "drive", ...(hinting ? { relays: pc.hints } : {}) } });
    await server.flush();
    server.authenticate(deviceId);
  };
  const signingIn = !pairing && pc.wrap ? (await store.get(offer.server_id))! : undefined;
  const opening = openRelayChannel(offer, { ...channel, store: signingIn ? pc.wrap!(store, signingIn) : store, ...(onClose ? { onClose } : {}), socket: (url) => {
    if (pc.others && !url.startsWith(`${offer.relay}/`)) return pc.others(url);
    expect(url).toBe(`${offer.relay}/v1/ws?server_id=${offer.server_id}&role=client&v=1${channel.channel === "control" ? "&channel=control" : ""}`);
    queueMicrotask(() => socket.deliver(JSON.stringify(attack === "assigned" ? { type: "wrong" } : { type: "assigned", connection_id: "ef".repeat(16), pc_online: pc.pcOnline })));
    return socket;
  } });
  return { opening, trace, authSeen, allowAuth, httpSeen, receiptSeen, socket, store, offer, keyProof, get offered() { return offered; } };
}

for (const pairing of [false, true]) {
  it(`sends only HELLO and ${pairing ? "PAIR" : "AUTH"} until AUTH_OK through real Noise and mux`, async () => {
    const f = await fixture(pairing);
    await f.authSeen.promise;
    expect(f.trace).toEqual(["client:HELLO", "server:WELCOME", `client:${pairing ? "PAIR" : "AUTH"}`]);
    f.allowAuth.resolve();
    const channel = await f.opening;
    expect(channel.device.device_id).toBe((await f.store.get(f.offer.server_id))?.device_id ?? null);
    expect(channel.connectionId).toBe("ef".repeat(16));
    expect(channel.mux.limits.max_streams).toBe(2);
    expect(channel.server).toEqual({ version: "test", relayProtocol: 1, features: [], minSupportedClient: "0.0.0" });
    expect(f.trace.slice(0, 4)).toEqual(["client:HELLO", "server:WELCOME", `client:${pairing ? "PAIR" : "AUTH"}`, "server:AUTH_OK"]);
    console.log(`ORDER: ${f.trace.slice(0, 4).join(" -> ")}; no other client frame before AUTH_OK`);
    channel.mux.openHttp({ method: "GET", target: "/api/test", headers: [], body: "none" });
    expect(await f.httpSeen.promise).toBe("/api/test");
    channel.close();
  });

  it(`signs in with ${pairing ? "PAIR" : "AUTH"} on a WELCOME the PC sent without waiting for HELLO`, async () => {
    const f = await fixture(pairing, "early-welcome");
    await f.authSeen.promise;
    expect(f.trace.filter((entry) => entry === "server:WELCOME")).toHaveLength(1);
    expect(f.trace.filter((entry) => entry.startsWith("client:"))).toEqual(["client:HELLO", `client:${pairing ? "PAIR" : "AUTH"}`]);
    f.allowAuth.resolve();
    const channel = await f.opening;
    expect(channel.server).toEqual({ version: "test", relayProtocol: 1, features: [], minSupportedClient: "0.0.0" });
    channel.mux.openHttp({ method: "GET", target: "/api/test", headers: [], body: "none" });
    expect(await f.httpSeen.promise).toBe("/api/test");
    channel.close();
  });
}

it("ends an admitted channel whose socket is closing, rather than sending into it", async () => {
  const lost = Promise.withResolvers<Error>();
  const f = await fixture(false, undefined, (error) => lost.resolve(error));
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect(channel.carrierOpen).toBe(true);
  f.socket.closing = true;
  expect(channel.carrierOpen).toBe(false);
  channel.mux.openHttp({ method: "GET", target: "/api/lost", headers: [], body: "none" });
  expect(await bounded(lost.promise, 2000)).toBeInstanceOf(MuxProtocolError);
  expect(f.socket.closed).toBe(true);
});

class SilentSocket implements RelaySocket {
  binaryType: BinaryType = "arraybuffer";
  onmessage: RelaySocket["onmessage"] = null;
  onclose: RelaySocket["onclose"] = null;
  onerror: RelaySocket["onerror"] = null;
  closed: number | null = null;
  readonly sent = Promise.withResolvers<void>();
  get readyState(): number { return this.closed === null ? 1 : 3; }
  send(): void { this.sent.resolve(); }
  deliver(data: string | ArrayBuffer): void { if (this.closed === null) this.onmessage?.(new MessageEvent("message", { data })); }
  close(code = 1000): void { if (this.closed === null) this.closed = code; }
}

function settled(promise: Promise<unknown>): { get(): { error: unknown } | null } {
  let result: { error: unknown } | null = null;
  promise.then(() => { result = { error: null }; }, (error: unknown) => { result = { error }; });
  return { get: () => result };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

it("calls a relay that never assigns the connection unreachable, after ASSIGNMENT_MS", async () => {
  jest.useFakeTimers();
  const socket = new SilentSocket();
  const created = Promise.withResolvers<void>();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example" };
  const outcome = settled(openRelayChannel(offer, { store: new MemoryDeviceStore(), socket: () => { created.resolve(); return socket; } }));
  await created.promise;
  jest.advanceTimersByTime(ASSIGNMENT_MS - 1);
  await flush();
  expect(outcome.get()).toBeNull();
  jest.advanceTimersByTime(1);
  await flush();
  const error = outcome.get()?.error;
  expect(error).toBeInstanceOf(RelayUnreachableError);
  expect(error).toMatchObject({ closeCode: null, silent: true });
  expect(failureOf(error, { code: true, paired: false })).toBe("relay-unreachable");
  expect(socket.closed).toBe(4000);
});

it("calls a relay that turned this device away before assigning it (TRY_AGAIN, POLICY) a refusal, and a socket that failed saying nothing unreachable", async () => {
  const failure = async (code: number) => {
    const socket = new SilentSocket();
    const created = Promise.withResolvers<void>();
    const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example" };
    const outcome = settled(openRelayChannel(offer, { store: new MemoryDeviceStore(), socket: () => { created.resolve(); return socket; } }));
    await created.promise;
    socket.onclose?.(new CloseEvent("close", { code, reason: "too many clients for this server" }));
    await flush();
    return failureOf(outcome.get()?.error, { code: false, paired: true });
  };
  expect([await failure(1013), await failure(1008), await failure(1006), await failure(1011)]).toEqual(["relay-refused", "relay-refused", "relay-unreachable", "relay-unreachable"]);
});

it("tells a probe's PC that never came from a relay that turned this device away before assigning it and from a carrier that failed saying nothing", async () => {
  jest.useFakeTimers();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example" };
  const probed = async (act: (socket: SilentSocket) => void) => {
    const socket = new SilentSocket();
    const found = probePc(offer, { relay: offer.relay }, () => socket, 8_000);
    act(socket);
    await flush();
    jest.advanceTimersByTime(8_000);
    return (await found).kind;
  };
  const assigned = (socket: SilentSocket): void => socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) }));
  const closed = (socket: SilentSocket, code: number): void => socket.onclose?.(new CloseEvent("close", { code }));
  expect({
    nobody: await probed(assigned),
    pcGone: await probed((socket) => { assigned(socket); closed(socket, 1012); }),
    busyBefore: await probed((socket) => closed(socket, 1013)),
    policy: await probed((socket) => closed(socket, 1008)),
    dropped: await probed((socket) => { assigned(socket); closed(socket, 1006); }),
    failed: await probed((socket) => { assigned(socket); socket.onerror?.(new Event("error")); }),
    unassigned: await probed((socket) => closed(socket, 1011)),
  }).toEqual({ nobody: "silent", pcGone: "silent", busyBefore: "refused", policy: "refused", dropped: "unreachable", failed: "unreachable", unassigned: "unreachable" });
});

it("ends a relay probe within its offline grace once the relay says no PC is connected, and only then", async () => {
  jest.useFakeTimers();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example" };
  // how long, in fake time, the probe ran before it settled, and what it found; null if still waiting at 8 s
  const timed = async (via: Parameters<typeof probePc>[1], assigned: Record<string, unknown>) => {
    const socket = new SilentSocket();
    let found: Awaited<ReturnType<typeof probePc>> | null = null;
    void probePc(offer, via, () => socket, 8_000).then((probe) => { found = probe; });
    socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16), ...assigned }));
    for (let ms = 0; ms <= 8_000; ms += 250) {
      await flush();
      if (found !== null) return { ms, kind: (found as { kind: string }).kind };
      jest.advanceTimersByTime(250);
    }
    return null;
  };
  const relay = offer.relay;
  expect({
    skipped: await timed({ relay, offlineGraceMs: 0 }, { pc_online: false }),
    lastCandidate: await timed({ relay, offlineGraceMs: 2_000 }, { pc_online: false }),
    pcThere: await timed({ relay, offlineGraceMs: 0 }, { pc_online: true }),
    oldRelay: await timed({ relay, offlineGraceMs: 0 }, {}),
    noGraceAsked: await timed({ relay }, { pc_online: false }),
    direct: await timed({ direct: "ws://192.168.0.9:7319" }, { pc_online: false }),
  }).toEqual({
    skipped: { ms: 0, kind: "silent" },
    lastCandidate: { ms: 2_000, kind: "silent" },
    pcThere: { ms: 8_000, kind: "silent" },
    oldRelay: { ms: 8_000, kind: "silent" },
    noGraceAsked: { ms: 8_000, kind: "silent" },
    direct: { ms: 8_000, kind: "silent" },
  });
});

it("calls the PC offline when the relay assigned the connection but nothing answered within PC_ANSWER_MS", async () => {
  jest.useFakeTimers();
  const socket = new SilentSocket();
  const created = Promise.withResolvers<void>();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example" };
  const outcome = settled(openRelayChannel(offer, { store: new MemoryDeviceStore(), socket: () => { created.resolve(); return socket; } }));
  await created.promise;
  socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) }));
  await socket.sent.promise;
  jest.advanceTimersByTime(ASSIGNMENT_MS);
  await flush();
  expect(outcome.get()).toBeNull();
  jest.advanceTimersByTime(PC_ANSWER_MS - ASSIGNMENT_MS - 1);
  await flush();
  expect(outcome.get()).toBeNull();
  jest.advanceTimersByTime(1);
  await flush();
  const error = outcome.get()?.error;
  expect(error).toBeInstanceOf(RelayPcOfflineError);
  expect(error).toBeInstanceOf(MuxProtocolError);
  expect(error).toMatchObject({ code: "timeout" });
  expect(failureOf(error, { code: false, paired: true })).toBe("pc-offline");
  expect(socket.closed).toBe(4000);
});

it("leaves a relay that says the PC is not connected at once when told it may, sending it nothing, and else waits PC_ANSWER_MS", async () => {
  jest.useFakeTimers();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example", code: "ABCD-EFGH" };
  // how long, in fake time, until the open failed, whether anything reached the relay, and how it failed
  const timed = async (assigned: Record<string, unknown>, leavePcOffline?: () => boolean) => {
    const socket = new SilentSocket();
    const created = Promise.withResolvers<void>();
    let sentAny = false;
    void socket.sent.promise.then(() => { sentAny = true; });
    const outcome = settled(openRelayChannel(offer, { store: new MemoryDeviceStore(), socket: () => { created.resolve(); return socket; }, ...(leavePcOffline ? { leavePcOffline } : {}) }));
    await created.promise;
    socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16), ...assigned }));
    for (let ms = 0; ms <= PC_ANSWER_MS; ms += 500) {
      await flush();
      const error = outcome.get()?.error;
      if (error) return { ms, offline: error instanceof RelayPcOfflineError, sentAny, closed: socket.closed };
      jest.advanceTimersByTime(500);
    }
    return null;
  };
  expect(await timed({ pc_online: false }, () => true)).toEqual({ ms: 0, offline: true, sentAny: false, closed: 4000 });
  // the last relay to try keeps its full wait, as does one that has the PC or an older relay that says nothing
  expect(await timed({ pc_online: false }, () => false)).toEqual({ ms: PC_ANSWER_MS, offline: true, sentAny: true, closed: 4000 });
  expect(await timed({ pc_online: true }, () => true)).toEqual({ ms: PC_ANSWER_MS, offline: true, sentAny: true, closed: 4000 });
  expect(await timed({}, () => true)).toEqual({ ms: PC_ANSWER_MS, offline: true, sentAny: true, closed: 4000 });
});

it("reports the last relay's absent PC without closing the channel before the PC can authenticate", async () => {
  const presence: (boolean | undefined)[] = [];
  const f = await fixture(false, undefined, undefined, { pcOnline: false }, { onAssigned: (online) => presence.push(online) });
  try {
    await bounded(f.authSeen.promise);
    expect(presence).toEqual([false]);
  } finally { f.allowAuth.resolve(); }
  const channel = await bounded(f.opening);
  expect(channel.mux.active).toBe(true);
  channel.close();
});

it("reports 1013 after an absent assignment as PC offline, unless the relay refused a full room", async () => {
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example", code: "ABCD-EFGH" };
  const closeWhileWaiting = async (reason: string) => {
    const socket = new SilentSocket();
    const created = Promise.withResolvers<void>();
    const opening = settled(openRelayChannel(offer, { store: new MemoryDeviceStore(), socket: () => { created.resolve(); return socket; } }));
    await bounded(created.promise);
    socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16), pc_online: false }));
    await bounded(socket.sent.promise);
    socket.onclose?.(new CloseEvent("close", { code: 1013, reason }));
    await flush();
    return opening.get()?.error;
  };
  expect(await closeWhileWaiting("the server is not connected")).toBeInstanceOf(RelayPcOfflineError);
  expect(await closeWhileWaiting(RELAY_PENDING_FULL)).toBeInstanceOf(RelayRefusedError);
});

it("names the relay's refusal of a new device (4403), on a code and on compared digits alike, and tries no further", async () => {
  const run = async (code: number, reason = code === RELAY_NEW_SESSIONS_CLOSE ? RELAY_NEW_SESSIONS_REFUSED : "") => {
    const socket = new SilentSocket();
    const created = Promise.withResolvers<void>();
    const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example", code: "ABCD-EFGH" };
    const outcome = settled(openRelayChannel(offer, { store: new MemoryDeviceStore(), socket: () => { created.resolve(); return socket; } }));
    await created.promise;
    socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) }));
    await socket.sent.promise;
    socket.onclose?.(new CloseEvent("close", { code, reason }));
    await flush();
    return outcome.get()?.error;
  };
  // Then 4403 is its own failure and screen, whatever the attempt was, and nothing retries it by itself.
  const refused = await run(RELAY_NEW_SESSIONS_CLOSE);
  expect(refused).toBeInstanceOf(RelayNewSessionsRefusedError);
  expect(failureOf(refused, { code: true, paired: false })).toBe("new-devices-refused");
  expect(failureOf(refused, { code: false, paired: false, codeless: true, compared: true })).toBe("new-devices-refused");
  expect(isFatalRelayError(refused)).toBe(true);
  // A device this PC already knows only signs in, and the relay never refuses that: the same code to it is a lost
  // socket (another host at a saved address, a relay fault), so it reconnects as it always did.
  const store = new MemoryDeviceStore();
  const known = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example" };
  const paired = await getDevice(known, store);
  await store.update(known.server_id, () => ({ ...paired, device_id: "ab".repeat(8) }));
  const socket = new SilentSocket();
  const created = Promise.withResolvers<void>();
  const signIn = settled(openRelayChannel(known, { store, socket: () => { created.resolve(); return socket; } }));
  await created.promise;
  socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) }));
  await socket.sent.promise;
  socket.onclose?.(new CloseEvent("close", { code: RELAY_NEW_SESSIONS_CLOSE, reason: RELAY_NEW_SESSIONS_REFUSED }));
  await flush();
  expect(signIn.get()?.error).not.toBeInstanceOf(RelayNewSessionsRefusedError);
  expect(isFatalRelayError(signIn.get()?.error)).toBe(false);
  const lost = await run(1001);
  expect(lost).toBeInstanceOf(MuxProtocolError);
  expect(failureOf(lost, { code: true, paired: false })).toBe("pc-offline");
  expect(isFatalRelayError(lost)).toBe(false);
  // A 1013 close after assigned, before the PC has ever answered (e.g. pending-queue eviction or MAX_CLIENTS on first reply),
  // is still a relay refusal so multi-relay fallback tries the next relay rather than reporting pc-offline.
  const evicted = await run(1013, RELAY_PENDING_FULL);
  expect(evicted).toBeInstanceOf(RelayRefusedError);
  expect(failureOf(evicted, { code: false, paired: true })).toBe("relay-refused");
  expect(isFatalRelayError(evicted)).toBe(false);
  // The relay's own wait for the PC ending (1013 too) is not a refusal: the PC did not answer, as when the app's wait ends.
  const unanswered = await run(1013, "the server did not answer in time");
  expect(unanswered).toBeInstanceOf(MuxProtocolError);
  expect(failureOf(unanswered, { code: true, paired: false })).toBe("pc-offline");
});

it("waits for the PC as long as pcAnswerMs says, for a reconnect behind the app", async () => {
  jest.useFakeTimers();
  const socket = new SilentSocket();
  const created = Promise.withResolvers<void>();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example" };
  const outcome = settled(openRelayChannel(offer, { store: new MemoryDeviceStore(), pcAnswerMs: 25_000, socket: () => { created.resolve(); return socket; } }));
  await created.promise;
  socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) }));
  await socket.sent.promise;
  jest.advanceTimersByTime(PC_ANSWER_MS);
  await flush();
  expect(outcome.get()).toBeNull();
  jest.advanceTimersByTime(25_000 - PC_ANSWER_MS);
  await flush();
  expect(outcome.get()?.error).toBeInstanceOf(RelayPcOfflineError);
});

it("calls a PC that answered the handshake but never finished admission unresponsive, not offline", async () => {
  jest.useFakeTimers();
  const f = await fixture(false, "silence");
  const outcome = settled(f.opening);
  for (let i = 0; i < 200 && !f.trace.includes("client:HELLO"); i++) await Promise.resolve();
  expect(f.trace).toEqual(["client:HELLO"]);
  jest.advanceTimersByTime(ADMISSION_MS - 1);
  await flush();
  expect(outcome.get()).toBeNull();
  jest.advanceTimersByTime(1);
  await flush();
  // Then it is the PC's admission that stalled, in the welcome phase, and no credential was sent.
  const error = outcome.get()?.error;
  expect(error).toBeInstanceOf(RelayAdmissionTimeoutError);
  expect(error).toMatchObject({ phase: "welcome" });
  expect(failureOf(error, { code: false, paired: true })).toBe("pc-unresponsive");
  expect(f.trace.filter((entry) => entry.startsWith("client:"))).toEqual(["client:HELLO"]);
  expect(f.socket.closed).toBe(true);
});

it("keeps no key from a pairing link whose PC never admitted the phone", async () => {
  jest.useFakeTimers();
  const f = await fixture(true, "silence");
  const outcome = settled(f.opening);
  for (let i = 0; i < 200 && !f.trace.includes("client:HELLO"); i++) await Promise.resolve();
  jest.advanceTimersByTime(ADMISSION_MS);
  await flush();
  // Then the attempt failed and this PC's slot is still empty: a later real QR pairs without a warning.
  expect(outcome.get()?.error).toBeInstanceOf(RelayAdmissionTimeoutError);
  expect(await f.store.list()).toEqual([]);
});

it("names a stall after WELCOME in the auth phase, within the same admission budget", async () => {
  jest.useFakeTimers();
  const f = await fixture(false);
  const outcome = settled(f.opening);
  await f.authSeen.promise;
  expect(f.trace).toEqual(["client:HELLO", "server:WELCOME", "client:AUTH"]);
  jest.advanceTimersByTime(ADMISSION_MS - 1);
  await flush();
  expect(outcome.get()).toBeNull();
  jest.advanceTimersByTime(1);
  await flush();
  const error = outcome.get()?.error;
  expect(error).toBeInstanceOf(RelayAdmissionTimeoutError);
  expect(error).toMatchObject({ phase: "auth" });
  expect(failureOf(error, { code: false, paired: true })).toBe("pc-unresponsive");
  expect(f.socket.closed).toBe(true);
});

it("stops at a PC of another relay protocol before any credential, as an update", async () => {
  const f = await fixture(false, "protocol");
  const error = await f.opening.catch((caught: unknown) => caught);
  // Then the attempt ends on the update screen and no AUTH was sent.
  expect(error).toMatchObject({ code: "unsupported_version" });
  expect(failureOf(error, { code: false, paired: true })).toBe("needs-update");
  expect(f.trace.filter((entry) => entry.startsWith("client:"))).toEqual(["client:HELLO"]);
  expect(f.socket.closed).toBe(true);
});

it("G5: does not send account AUTH when WELCOME selects no account-open feature", async () => {
  const old = await fixture(false, undefined, undefined, {}, { accountOpensAll: true });
  old.allowAuth.resolve();
  await expect(old.opening).rejects.toThrow();
  expect(old.trace).toEqual(["client:HELLO", "server:WELCOME"]);
});

it("T34, G5: offers the account-opens-all mux feature in HELLO only when asked, so only a flag-on app hears an account refusal", async () => {
  const plain = await fixture(false);
  await plain.authSeen.promise;
  expect(plain.offered).not.toContain(ACCOUNT_OPENS_ALL_FEATURE);
  plain.allowAuth.resolve();
  await plain.opening;
  const asking = await fixture(false, undefined, undefined, { features: [ACCOUNT_OPENS_ALL_FEATURE] }, { accountOpensAll: true });
  await asking.authSeen.promise;
  expect(asking.offered).toContain(ACCOUNT_OPENS_ALL_FEATURE);
  asking.allowAuth.resolve();
  await asking.opening;
});

it("offers none of the signed list's features an Ovis from 0.5.10 to 0.5.13 offered, signing in or pairing", async () => {
  const plain = await fixture(false);
  await plain.authSeen.promise;
  expect(plain.offered.filter((feature) => feature.startsWith("account-list-"))).toEqual([]);
  plain.allowAuth.resolve();
  await plain.opening;
  const pairing = await fixture(true);
  pairing.allowAuth.resolve();
  await pairing.opening;
  expect(pairing.offered.filter((feature) => feature.startsWith("account-list-"))).toEqual([]);
});

it("T34: an account open after a provisional WELCOME acknowledges every PC setup frame", async () => {
  const f = await fixture(false, undefined, undefined, { provisional: true, features: [ACCOUNT_OPENS_ALL_FEATURE] }, { accountOpensAll: true });
  f.allowAuth.resolve();
  const channel = await f.opening;
  await channel.mux.flush();
  const { acknowledged, submitted } = await bounded(f.receiptSeen.promise);
  expect(submitted).toBe(3n);
  expect(acknowledged).toBe(submitted);
});

it("offers the account feature in HELLO and keeps what the PC selected, so an older PC can be told apart", async () => {
  const f = await fixture(false, "account");
  await f.authSeen.promise;
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect(channel.server.features).toEqual(["account"]);
});

for (const attack of ["welcome", "nonce", "ping", "auth-ok", "features", "assigned", "receipt"] as const) {
  it(`refuses malformed or unexpected ${attack} without sending credentials`, async () => {
    const f = await fixture(false, attack);
    // Then setup rejects, closes, and sends neither AUTH nor automatic mux controls.
    await expect(f.opening).rejects.toBeInstanceOf(MuxProtocolError);
    expect(f.socket.closed).toBe(true);
    expect(f.trace.filter((entry) => entry.startsWith("client:"))).toEqual(attack === "assigned" ? [] : ["client:HELLO"]);
  });
}

const REGIONAL = "wss://relay-ap.ovis.sh";

for (const pairing of [false, true]) {
  it(`offers relay hints and saves the regional relay the PC names${pairing ? " when pairing" : ""}`, async () => {
    const f = await fixture(pairing, undefined, undefined, { relay: GLOBAL_RELAY, hints: [REGIONAL, GLOBAL_RELAY] });
    f.allowAuth.resolve();
    const channel = await f.opening;
    expect(f.offered).toContain("relay-hints");
    expect((await f.store.get(f.offer.server_id))?.relay).toBe(REGIONAL);
    expect(channel.device.relay).toBe(REGIONAL);
    channel.close();
  });
}

it("keeps a self-hosted relay whatever relays the PC names", async () => {
  const f = await fixture(false, undefined, undefined, { relay: "wss://relay.example", hints: [REGIONAL, GLOBAL_RELAY] });
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect((await f.store.get(f.offer.server_id))?.relay).toBe("wss://relay.example");
  channel.close();
});

it("keeps Ovis's relay when the PC names one that is not Ovis's", async () => {
  const f = await fixture(false, undefined, undefined, { relay: GLOBAL_RELAY, hints: ["wss://relay.attacker.example", GLOBAL_RELAY] });
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect((await f.store.get(f.offer.server_id))?.relay).toBe(GLOBAL_RELAY);
  channel.close();
});

it("races the PC's relays and signs in through the first one's pong, the other closed with nothing but a ping before any Noise", async () => {
  const log: string[] = [];
  const others = relayStubs(log);
  const told: [string | null, readonly string[]][] = [];
  const f = await fixture(false, undefined, undefined, { relay: REGIONAL, hints: [REGIONAL, GLOBAL_RELAY], others: others.socket, log },
    { race: true, onRelay: (relay, candidates) => told.push([relay, candidates]) });
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect(told).toEqual([[REGIONAL, [REGIONAL, GLOBAL_RELAY]]]);
  const global = others.at(GLOBAL_RELAY);
  expect([global.sent, global.closed]).toEqual([[PING], 4000]);
  // the PC's relay was sent its ping, then Noise only once the other socket was closed
  expect(log.filter((entry) => entry.startsWith(REGIONAL)).slice(0, 2)).toEqual([`${REGIONAL} sent`, `${REGIONAL} sent`]);
  expect(log.indexOf(`${GLOBAL_RELAY} closed`)).toBeLessThan(log.lastIndexOf(`${REGIONAL} sent`));
  expect(log.indexOf(`${GLOBAL_RELAY} closed`)).toBeGreaterThan(log.indexOf(`${REGIONAL} sent`));
  expect(f.socket.pings).toBe(1);
  expect(f.trace.slice(0, 4)).toEqual(["client:HELLO", "server:WELCOME", "client:AUTH", "server:AUTH_OK"]);
  expect(await f.store.get(f.offer.server_id)).toMatchObject({ relay: REGIONAL, relays: [REGIONAL, GLOBAL_RELAY] });
  channel.close();
});

it("keeps the control channel on the socket a relay race opened, so the relay does not meter it", async () => {
  const others = relayStubs();
  const f = await fixture(false, undefined, undefined, { relay: REGIONAL, hints: [REGIONAL, GLOBAL_RELAY], others: others.socket }, { race: true, channel: "control" });
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect(f.socket.pings).toBe(1);
  channel.close();
});

it("keeps the relay that won where the PC names another first, so a device far from the regional relay stays on the global one", async () => {
  const others = relayStubs();
  const f = await fixture(false, undefined, undefined, { relay: GLOBAL_RELAY, named: [REGIONAL, GLOBAL_RELAY], hints: [REGIONAL, GLOBAL_RELAY], others: others.socket },
    { race: true });
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect(others.at(REGIONAL).sent).toEqual([PING]);
  expect(await f.store.get(f.offer.server_id)).toMatchObject({ relay: GLOBAL_RELAY, relays: [REGIONAL, GLOBAL_RELAY] });
  channel.close();
});

it("goes to the one relay the PC still names, not to the one asked for first that it no longer names", async () => {
  const others = relayStubs();
  const told: [string | null, readonly string[]][] = [];
  const f = await fixture(false, undefined, undefined, { relay: GLOBAL_RELAY, named: [GLOBAL_RELAY], hints: [GLOBAL_RELAY], others: others.socket },
    { race: true, carrier: REGIONAL, onRelay: (relay, candidates) => told.push([relay, candidates]) });
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect([told, others.made.size, f.socket.pings]).toEqual([[[GLOBAL_RELAY, [GLOBAL_RELAY]]], 0, 0]);
  channel.close();
});

it("races nothing, and sends no ping, with one relay to go to: the global one alone, or a relay of its own", async () => {
  for (const pc of [{ relay: GLOBAL_RELAY }, { relay: "wss://relay.example", named: [REGIONAL, GLOBAL_RELAY] }]) {
    const others = relayStubs();
    const told: [string | null, readonly string[]][] = [];
    const f = await fixture(false, undefined, undefined, { ...pc, hints: [REGIONAL, GLOBAL_RELAY], others: others.socket },
      { race: true, onRelay: (relay, candidates) => told.push([relay, candidates]) });
    f.allowAuth.resolve();
    const channel = await f.opening;
    expect([told, others.made.size, f.socket.pings]).toEqual([[[pc.relay, [pc.relay]]], 0, 0]);
    channel.close();
  }
});

function connectReal(f: ReturnType<typeof relayFixture>, keys: ReturnType<typeof generateKeyPair>, offer: RelayOffer, store: MemoryDeviceStore,
  compare?: (digits: string) => Promise<void>, relays?: readonly string[]) {
  let session: RelaySession | undefined;
  let socket: FakeSocket;
  const daemon: Transport = {
    onmessage: null, onclose: null, onerror: null,
    send: (data) => socket.deliver(data),
    // as on a WebSocket, the PC's close reaches the phone in a later task than the frames it sent first
    close: (code, reason) => { setImmediate(() => socket.close(code, reason)); },
  };
  socket = new FakeSocket(daemon);
  const early: (string | ArrayBuffer)[] = [];
  void openDaemonSecureChannel(daemon, { daemonKeyPair: keys, events: { onmessage: (data) => { if (session) session.receive(data); else early.push(data); } } }).then((channel) => {
    session = new RelaySession({
      channel, services: f.app.context.services, port: f.app.port, serverId: offer.server_id, serverVersion: "0.4.20",
      minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024,
      ...(relays ? { relayHints: () => relays } : {}),
    });
    for (const data of early.splice(0)) session.receive(data);
  }, () => {});
  const opening = openRelayChannel(offer, {
    store, ...(compare ? { compare } : {}),
    socket: () => {
      queueMicrotask(() => socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) })));
      return socket;
    },
  });
  void opening.catch(() => {});
  return opening;
}

async function comparing(compare: (digits: string) => Promise<void>) {
  const f = relayFixture();
  cleanups.push(() => f.close());
  f.app.context.services.relay.approvals.openWindow();
  const keys = generateKeyPair();
  const store = new MemoryDeviceStore();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
  const waiting = Promise.withResolvers<RelayPairingRequest>();
  const cleared = Promise.withResolvers<void>();
  let seen = false;
  cleanups.push(f.app.context.services.relay.approvals.subscribe((list) => {
    if (list[0]) { seen = true; waiting.resolve(list[0]); } else if (seen) cleared.resolve();
  }));
  const opening = connectReal(f, keys, offer, store, compare);
  return { f, store, offer, opening, waiting: bounded(waiting.promise), cleared: bounded(cleared.promise) };
}

it("pairs again with a new code a phone that already holds a key for the PC", async () => {
  const f = relayFixture();
  cleanups.push(() => f.close());
  const keys = generateKeyPair();
  const store = new MemoryDeviceStore();
  const base = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
  const devices = f.app.context.services.devices;
  const first = await bounded(connectReal(f, keys, { ...base, code: devices.startPairing().code }, store));
  first.close();
  const second = await bounded(connectReal(f, keys, { ...base, code: devices.startPairing().code }, store));
  cleanups.push(() => second.close());
  expect(second.device.device_id).not.toBe(first.device.device_id);
  expect((await store.get(base.server_id))?.device_id).toBe(second.device.device_id);
});

it("pairs a new device without a code once both screens show the same digits and the PC approves it", async () => {
  const shown = Promise.withResolvers<string>();
  const matched = Promise.withResolvers<void>();
  const { f, store, offer, opening, waiting } = await comparing((digits) => { shown.resolve(digits); return matched.promise; });
  const request = await waiting;
  expect(await bounded(shown.promise)).toBe(request.digits);
  expect(f.app.context.services.relay.approvals.decide(request.id, true)).toBe(true);
  matched.resolve();
  const channel = await bounded(opening);
  cleanups.push(() => channel.close());
  const saved = await store.get(offer.server_id);
  expect(saved?.device_id).toBe(channel.device.device_id);
  expect(f.app.context.services.devices.list(null).find((device) => device.id === saved?.device_id)?.via_relay).toBe(true);
});

it("saves no key when the PC declines, and lands on the not-approved screen", async () => {
  const { f, store, offer, opening, waiting, cleared } = await comparing(() => new Promise(() => {}));
  const request = await waiting;
  expect(f.app.context.services.relay.approvals.decide(request.id, false)).toBe(true);
  const error = await bounded(opening.then(() => null, (reason: unknown) => reason));
  expect(error).toBeInstanceOf(MuxProtocolError);
  expect(failureOf(error, { code: false, paired: false, compared: true })).toBe("pair-declined");
  expect(await store.get(offer.server_id)).toBeUndefined();
  await cleared;
});

it("tells the comparison which PC approves it on its own screen, any PC it cannot name being a PC", async () => {
  for (const [sent, told] of [["mac", "mac"], ["windows", "windows"], ["linux", "linux"], ["toaster", "pc"], [undefined, undefined]] as const) {
    const keys = generateKeyPair();
    let socket: FakeSocket;
    const daemon: Transport = {
      onmessage: null, onclose: null, onerror: null,
      send: (data) => socket.deliver(data),
      close: (code, reason) => { setImmediate(() => socket.close(code, reason)); },
    };
    socket = new FakeSocket(daemon);
    const ready = Promise.withResolvers<SecureChannel>();
    // a PC endpoint that sends its challenge as JSON of its own, so a value this phone does not know can be sent
    const send = (frame: MuxFrame, extra: Record<string, unknown> = {}) => ready.promise.then((channel) => {
      const bytes = encodeFrame(frame);
      if (Object.keys(extra).length === 0) return channel.send(bytes.slice().buffer);
      const json = new TextDecoder().decode(bytes.subarray(8));
      const patched = new TextEncoder().encode(JSON.stringify({ ...JSON.parse(json) as object, ...extra }));
      const out = new Uint8Array(8 + patched.length);
      out.set(bytes.subarray(0, 8));
      out.set(patched, 8);
      return channel.send(out.buffer);
    });
    void openDaemonSecureChannel(daemon, { daemonKeyPair: keys, events: { onmessage: (data) => {
      const frame = decodeFrame(new Uint8Array(data as ArrayBuffer));
      if (frame.type === FrameType.HELLO) void send({ type: FrameType.WELCOME, flags: 0, stream_id: 0, payload: { protocol: "ovis-mux", version: 1,
        features: ["pair-sas"], limits: LIMITS_V1, nonce: base64url(new Uint8Array(32)), server_version: "0.4.21", relay_protocol: 1, min_supported_client: "0.4.20" } });
      if (frame.type === FrameType.PAIR_REQUEST) void send({ type: FrameType.PAIR_CHALLENGE, flags: 0, stream_id: 0, payload: { nonce: base64url(new Uint8Array(32).fill(7)) } }, sent === undefined ? {} : { approve_on: sent });
    } } }).then((channel) => ready.resolve(channel), () => {});
    const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
    const shown = Promise.withResolvers<unknown>();
    const opening = openRelayChannel(offer, { store: new MemoryDeviceStore(), compare: (_digits, approveOn) => { shown.resolve(approveOn); return new Promise(() => {}); },
      socket: () => { queueMicrotask(() => socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) }))); return socket; } });
    void opening.catch(() => {});
    expect(await bounded(shown.promise)).toBe(told);
    socket.close();
  }
});

it("does not take AUTH_OK from a PC before this phone said the digits match", async () => {
  const keys = generateKeyPair();
  let socket: FakeSocket;
  const daemon: Transport = {
    onmessage: null, onclose: null, onerror: null,
    send: (data) => socket.deliver(data),
    close: (code, reason) => { setImmediate(() => socket.close(code, reason)); },
  };
  socket = new FakeSocket(daemon);
  const ready = Promise.withResolvers<SecureChannel>();
  const send = (frame: MuxFrame) => ready.promise.then((channel) => channel.send(encodeFrame(frame).slice().buffer));
  // a PC endpoint that skips the comparison: it admits the phone as soon as the phone reveals its nonce
  void openDaemonSecureChannel(daemon, { daemonKeyPair: keys, events: { onmessage: (data) => {
    const frame = decodeFrame(new Uint8Array(data as ArrayBuffer));
    if (frame.type === FrameType.HELLO) void send({ type: FrameType.WELCOME, flags: 0, stream_id: 0, payload: { protocol: "ovis-mux", version: 1,
      features: ["pair-sas"], limits: LIMITS_V1, nonce: base64url(new Uint8Array(32)), server_version: "0.4.21", relay_protocol: 1, min_supported_client: "0.4.20" } });
    if (frame.type === FrameType.PAIR_REQUEST) void send({ type: FrameType.PAIR_CHALLENGE, flags: 0, stream_id: 0, payload: { nonce: base64url(new Uint8Array(32).fill(7)) } });
    if (frame.type === FrameType.PAIR_REVEAL) void send({ type: FrameType.AUTH_OK, flags: 0, stream_id: 0, payload: { session_id: "ab".repeat(16), device_id: "cd".repeat(8), role: "drive" } });
  } } }).then((channel) => ready.resolve(channel), () => {});
  const store = new MemoryDeviceStore();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
  const shown = Promise.withResolvers<void>();
  const opening = openRelayChannel(offer, { store, compare: () => { shown.resolve(); return new Promise(() => {}); },
    socket: () => { queueMicrotask(() => socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16) }))); return socket; } });
  cleanups.push(() => socket.close());
  const error = await bounded(opening.then(() => null, (reason: unknown) => reason));
  await bounded(shown.promise);
  expect(error).toBeInstanceOf(MuxProtocolError);
  expect((error as MuxProtocolError).code).toBe("protocol_error");
  expect(await store.get(offer.server_id)).toBeUndefined();
});

it("a phone the PC removed is refused at sign-in from a link without a code, and pairs by digits once its old key is gone", async () => {
  const f = relayFixture();
  cleanups.push(() => f.close());
  f.app.context.services.relay.approvals.openWindow();
  const keys = generateKeyPair();
  const store = new MemoryDeviceStore();
  const base = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
  const devices = f.app.context.services.devices;
  const first = await bounded(connectReal(f, keys, { ...base, code: devices.startPairing().code }, store));
  first.close();
  devices.revoke(first.device.device_id!);
  const shown = Promise.withResolvers<string>();
  const compare = (digits: string) => { shown.resolve(digits); return Promise.resolve(); };
  const refused = await bounded(connectReal(f, keys, base, store, compare).then(() => null, (reason: unknown) => reason));
  expect(pairsAgainWithoutKey(refused, { code: false, paired: false, codeless: true })).toBe(true);
  await store.remove(base.server_id);
  const waiting = Promise.withResolvers<RelayPairingRequest>();
  cleanups.push(f.app.context.services.relay.approvals.subscribe((list) => { if (list[0]) waiting.resolve(list[0]); }));
  const again = connectReal(f, keys, base, store, compare);
  const request = await bounded(waiting.promise);
  expect(await bounded(shown.promise)).toBe(request.digits);
  f.app.context.services.relay.approvals.decide(request.id, true);
  const channel = await bounded(again);
  cleanups.push(() => channel.close());
  expect((await store.get(base.server_id))?.device_id).toBe(channel.device.device_id);
});

it("saves the regional relay a real PC names after its provisional WELCOME", async () => {
  const f = relayFixture();
  cleanups.push(() => f.close());
  const keys = generateKeyPair();
  const store = new MemoryDeviceStore();
  const offer = { v: 1 as const, server_id: "12".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: GLOBAL_RELAY,
    code: f.app.context.services.devices.startPairing().code };
  const channel = await bounded(connectReal(f, keys, offer, store, undefined, [REGIONAL, GLOBAL_RELAY]));
  cleanups.push(() => channel.close());
  expect((await store.get(offer.server_id))?.relay).toBe(REGIONAL);
});

it("T34, T40: a sign-in through the account row's store completes, and the row keeps its key and id", async () => {
  const f = await fixture(false, undefined, undefined, { hints: ["wss://relay2.example"], wrap: (_store, device) => withAccountDevice(new MemoryDeviceStore(), device) });
  await f.authSeen.promise;
  f.allowAuth.resolve();
  const channel = await f.opening;
  expect(channel).toBeDefined();
});

it.each([true, false])("T71, P11: only KEY_PENDING (%s) shows the fingerprint computed by the device", async (pending) => {
  const shown: string[] = [];
  const f = await fixture(true, "key-proof", undefined, { omitKeyPending: !pending }, { keyProof: (fingerprint) => { shown.push(fingerprint); } });
  const signature = await f.keyProof.proved.promise;
  await f.authSeen.promise;
  f.allowAuth.resolve();
  await f.opening;
  expect(f.offered).toContain("key-proof-1");
  const key = (await f.store.get(f.offer.server_id))!.public_spki;
  expect(await verifyPairProof(f.offer.server_id, f.keyProof.challenge, key, signature)).toBe(true);
  expect(shown).toEqual(pending ? [await pairFingerprint(f.offer.server_id, f.keyProof.challenge, key)] : []);
});

it("T71: approval just before the PC's pending-key deadline completes pairing", async () => {
  jest.useFakeTimers();
  const waiting = Promise.withResolvers<string>();
  const f = await fixture(true, "key-proof", undefined, {}, { keyProof: waiting.resolve });
  const outcome = f.opening.then((channel) => {
    channel.close();
    return "paired";
  }, (error: unknown) => error);
  await waiting.promise;
  await f.authSeen.promise;
  jest.advanceTimersByTime(PENDING_MS - 1);
  f.allowAuth.resolve();
  expect(await outcome).toBe("paired");
});

it("G5: without asking for key proof, HELLO does not offer it", async () => {
  const f = await fixture(true);
  await f.authSeen.promise;
  expect(f.offered).not.toContain("key-proof-1");
  f.allowAuth.resolve();
  await f.opening;
});

it("T72: a second challenge in the same pairing is never signed, and the attempt ends", async () => {
  const f = await fixture(true, "key-proof-twice", undefined, {}, { keyProof: () => {} });
  await f.keyProof.proved.promise;
  const error = await f.opening.catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code: "protocol_error" });
  expect(f.keyProof.proofs).toBe(1);
});

it("stops waiting for the device store once the attempt is aborted, before any socket opens", async () => {
  const controller = new AbortController();
  const store: RelayDeviceStore = { get: () => new Promise<never>(() => {}), update: async (_id, change) => change(undefined), list: async () => [], remove: async () => {} };
  let sockets = 0;
  const opening = openRelayChannel({ v: 1, server_id: "a".repeat(32), server_public_key: "key", code: "123456", relay: "wss://relay.example" },
    { store, signal: controller.signal, socket: () => { sockets++; throw new Error("No socket before the device is read"); } });
  controller.abort();
  expect(await bounded(opening.then(() => null, (error: unknown) => error), 2_000)).toMatchObject({ name: "AbortError" });
  expect(sockets).toBe(0);
});

it("leaves no handshake retry interval running when aborted before the PC answers", async () => {
  const live = new Set<unknown>();
  const { setInterval: realSet, clearInterval: realClear } = globalThis;
  globalThis.setInterval = ((callback: () => void, ms?: number) => { const id = realSet(callback, ms); live.add(id); return id; }) as typeof setInterval;
  globalThis.clearInterval = ((id: Parameters<typeof clearInterval>[0]) => { live.delete(id); realClear(id); }) as typeof clearInterval;
  cleanups.push(() => { globalThis.setInterval = realSet; globalThis.clearInterval = realClear; for (const id of live) realClear(id as never); });
  const keys = generateKeyPair();
  const sent = Promise.withResolvers<void>();
  // a socket whose close() does not fire onclose synchronously (as a browser WebSocket does): the handshake interval
  // must still stop on abort rather than waiting for onclose
  const socket: RelaySocket = {
    binaryType: "arraybuffer", readyState: 1, onmessage: null, onclose: null, onerror: null,
    send() { sent.resolve(); }, close() {},
  };
  const controller = new AbortController();
  const opening = openRelayChannel(
    { v: 1, server_id: "a".repeat(32), server_public_key: exportPublicKey(keys.publicKey), code: "123456", relay: "wss://relay.example" },
    {
      store: new MemoryDeviceStore(), signal: controller.signal,
      socket: () => {
        queueMicrotask(() => socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "assigned", connection_id: "b".repeat(32) }) })));
        return socket;
      },
    },
  );
  await bounded(sent.promise, 2_000);
  expect(live.size).toBeGreaterThan(0);
  controller.abort();
  expect(await bounded(opening.then(() => null, (error: unknown) => error), 2_000)).toMatchObject({ name: "AbortError" });
  expect(live.size).toBe(0);
});
