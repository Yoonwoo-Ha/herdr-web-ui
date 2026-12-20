// E-04: suite 2, Noise_NKhfs_25519+MLKEM768_ChaChaPoly_SHA256, on the wire between a real phone channel and a real host
// session (DESIGN 2.4). New and new negotiate suite 2; the Noise messages have the sizes 2.4 gives; pairing by digits
// binds to suite 2's handshake; and no failure of suite 2 ever ends in a classical session.
import { afterAll, afterEach, describe, expect, it, mock } from "bun:test";
import * as mlKem from "@noble/post-quantum/ml-kem.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { deriveServerId } from "../../../packages/crypto/relay-server-proof.ts";
import { createNoiseInitiator, generateNoiseKeyPair, NOISE_NKHFS_PROTOCOL_NAME } from "../../../packages/crypto/vendor/paseo-e2ee/noise/index.ts";
import { concat, SymmetricState } from "../../../packages/crypto/vendor/paseo-e2ee/noise/symmetric-state.ts";
import { memoryDeviceStore, relayCarrier, relayPc } from "../../../packages/mux/relay-carrier.test-helpers.ts";
import { openRelayChannel, openRelayChannelWithFallback } from "../../../packages/mux/relay-channel.ts";
import type { RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import {
  exportPublicKey, generateKeyPair, importPublicKey, openDaemonSecureChannel, PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE,
} from "../../../packages/mux/relay-e2ee.ts";
import type { RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { DirectCarrier } from "./direct.ts";
import { loadRelayIdentity } from "./identity.ts";
import { RelaySession } from "./session.ts";
import { bounded, deferred, relayDevice, relayFixture, relayTap, tappedConnection } from "./test-helpers.ts";

// Copied before mocking: Bun swaps a mocked module's exports in place. Only "the PC's encapsulation made to throw" turns
// `failEncapsulate` on; every other call goes to the real ML-KEM-768.
const realKem = { ...mlKem };
let failEncapsulate = false;
await mock.module("@noble/post-quantum/ml-kem.js", () => ({
  ...realKem,
  ml_kem768: {
    ...realKem.ml_kem768,
    encapsulate: (...args: Parameters<typeof realKem.ml_kem768.encapsulate>) => {
      if (failEncapsulate) throw new Error("encapsulation made to fail");
      return realKem.ml_kem768.encapsulate(...args);
    },
  },
}));
// The test run shares one module registry: put the real module back for every file that runs after this one.
afterAll(() => mock.module("@noble/post-quantum/ml-kem.js", () => realKem));

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  failEncapsulate = false;
  for (const step of cleanup.splice(0).reverse()) await step();
});

const envelope = (text: string | undefined): Record<string, unknown> => JSON.parse(text ?? "null") as Record<string, unknown>;
const decoded = (base64: unknown): Uint8Array => Uint8Array.from(Buffer.from(String(base64), "base64"));
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const isReady = (text: string): boolean => envelope(text).type === "e2ee_ready";
const settled = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (error: unknown) => error);

/** The hello with its `ovis` field changed by `change`, as a relay on the way would write it. */
const editOvis = (change: (ovis: Record<string, unknown>) => Record<string, unknown>) => (text: string): string => {
  const hello = envelope(text);
  return JSON.stringify({ ...hello, ovis: change(hello.ovis as Record<string, unknown>) });
};

/** The ready with `change` applied to it, as a relay on the way would write it. */
const editReady = (change: (ready: Record<string, unknown>) => Record<string, unknown>) => (text: string): string => JSON.stringify(change(envelope(text)));

/**
 * A phone's real channel to a PC with suite 2 on, through `relayTap` with `ready` edited on the way, expected to refuse
 * that ready: its open rejects for `reason`, it closes the carrier with 4002, and it writes nothing to its device store.
 */
async function refusesReady(ready: (text: string) => string, reason: string, noHybrid = false): Promise<void> {
  const tap = relayTap({ ready });
  const keys = generateKeyPair();
  const offer: RelayOffer = { v: 1, server_id: deriveServerId(keys.publicKey), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.ovis.example" };
  const devices = memoryDeviceStore();
  let writes = 0;
  const store: RelayDeviceStore = { ...devices, update: (id, change) => { writes += 1; return devices.update(id, change); } };
  // the phone's refusal closes the carrier while the PC is still in its handshake
  void openDaemonSecureChannel(tap.pc, { daemonKeyPair: keys, suites: () => [2, 1] }).catch(() => {});
  const opening = openRelayChannel(offer, { store, socket: () => tap.phone, noHybrid });
  const refusal = await bounded(opening.then(() => undefined, (error: unknown) => error), 10_000, "the refused open");
  expect(refusal).toBeInstanceOf(Error);
  expect((refusal as Error).message).toBe(reason);
  expect(await bounded(tap.closed, 10_000, "the carrier's close")).toEqual({ by: "phone", code: PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE });
  expect(Object.hasOwn(envelope(tap.hello), "ovis")).toBe(!noHybrid);
  expect(writes).toBe(0);
}

/**
 * A real WebSocket to the PC's direct carrier as a RelaySocket that keeps every text frame as it went, in either
 * direction. `editHello` rewrites the first text the phone sends on its way out; `closed` says which end closed first.
 */
function recordedSocket(url: string, editHello?: (text: string) => string) {
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  const texts: { readonly from: "phone" | "pc"; readonly text: string }[] = [];
  const closed = deferred<{ readonly by: "phone" | "pc"; readonly code: number }>();
  let phoneClosed = false;
  ws.addEventListener("message", (event) => { if (typeof event.data === "string") texts.push({ from: "pc", text: event.data }); });
  ws.addEventListener("close", (event) => closed.resolve({ by: phoneClosed ? "phone" : "pc", code: event.code }));
  const socket: RelaySocket = {
    get binaryType() { return ws.binaryType; },
    set binaryType(type) { ws.binaryType = type; },
    get readyState() { return ws.readyState; },
    send: (data) => {
      let sent = data;
      if (typeof data === "string") {
        if (editHello && !texts.some((text) => text.from === "phone")) sent = editHello(data);
        texts.push({ from: "phone", text: sent as string });
      }
      ws.send(sent);
    },
    close: (code, reason) => { phoneClosed = true; ws.close(code, reason); },
    get onmessage() { return ws.onmessage; },
    set onmessage(handler) { ws.onmessage = handler; },
    get onclose() { return ws.onclose; },
    set onclose(handler) { ws.onclose = handler; },
    get onerror() { return ws.onerror; },
    set onerror(handler) { ws.onerror = handler; },
  };
  cleanup.push(() => ws.close());
  return { socket, texts, closed: closed.promise, readies: () => texts.filter((text) => text.from === "pc" && isReady(text.text)) };
}

/** This PC's direct carrier with suite 2 on, as RelayService starts it, and a phone paired to it. */
async function directPc() {
  const fixture = relayFixture();
  cleanup.push(() => fixture.close());
  const identity = loadRelayIdentity(fixture.stateDir);
  const direct = new DirectCarrier({ identity, services: fixture.app.context.services, port: fixture.app.port, addresses: () => ["127.0.0.1"],
    preferredPort: 0, peerAllowed: () => true, suites: () => [2, 1] });
  // stopped before the host, even when start fails
  cleanup.push(() => direct.stop());
  await direct.start();
  const device = await relayDevice(fixture);
  const offer: RelayOffer = { v: 1, server_id: identity.server_id, server_public_key: identity.public_key, relay: "wss://relay.ovis.example" };
  let saved: RelayDevice | undefined = { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey,
    public_spki: device.publicKey, label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay };
  const store: RelayDeviceStore = {
    get: async () => saved, update: async (_id, change) => (saved = change(saved)),
    list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; },
  };
  return { url: `ws://127.0.0.1:${direct.port}/v1/ws?v=1`, offer, store, publicKey: importPublicKey(identity.public_key) };
}

/** A phone of the real channel through a recorded socket to `pc`: what it sent and got, and how its open ended. */
function phoneTo(pc: Awaited<ReturnType<typeof directPc>>, editHello?: (text: string) => string) {
  const recorded = recordedSocket(pc.url, editHello);
  const opening = openRelayChannel(pc.offer, { store: pc.store, socket: () => recorded.socket });
  return { ...recorded, settled: bounded(opening.then(() => undefined, (error: unknown) => error), 10_000, "the phone's refused open") };
}

/** Suite 2's prologue, read from DESIGN 2.4: "ovis-relay-e2ee/2" || 0x00 || u8(count) || ids || u32be(length) || NK message 1. */
function suite2Prologue(suites: readonly number[], nkMessage1: Uint8Array): Uint8Array {
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, nkMessage1.byteLength);
  return concat(new TextEncoder().encode("ovis-relay-e2ee/2"), Uint8Array.of(0, suites.length), Uint8Array.from(suites), length, nkMessage1);
}

describe("E-04 contract: suite 2 between a new phone and a new PC", () => {
  it("negotiates suite 2, with Noise messages of 1250 and 1154 bytes on the tap before base64", async () => {
    const link = await tappedConnection(cleanup, { pcSuites: [2, 1] });
    const channel = await link.opened();
    const hello = envelope(link.tap.hello);
    const ready = envelope(link.tap.ready);
    expect(hello).toMatchObject({ type: "e2ee_hello", protected: { v: 1 }, ovis: { v: 2, suites: [2, 1] } });
    expect(ready).toEqual({ type: "e2ee_ready", ovis: { v: 2, suite: 2, m2: expect.any(String) } });
    const [m1, m2] = [(hello.ovis as Record<string, unknown>).m2, (ready.ovis as Record<string, unknown>).m2];
    expect([decoded(m1).byteLength, decoded(m2).byteLength]).toEqual([1250, 1154]);
    expect([String(m1).length, String(m2).length]).toEqual([1668, 1540]);
    expect(channel.security).toEqual({ suite: 2 });
    expect(link.daemon.suite()).toBe(2);
    expect(link.daemon.securityMode()).toBe("protected");
  });

  it("pairs with a six-digit code on suite 2: the channel opens on suite 2 and stores the device", async () => {
    const fixture = relayFixture(false, { accountOpensAll: false });
    cleanup.push(() => fixture.close());
    const { code } = fixture.app.context.services.devices.startPairing();
    const keys = generateKeyPair();
    const serverId = deriveServerId(keys.publicKey);
    const offer: RelayOffer = { v: 1, server_id: serverId, server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.ovis.example", code };
    const carrier = relayCarrier();
    cleanup.push(() => carrier.close());
    const pc = relayPc((deliver) => openDaemonSecureChannel(carrier.pc, { daemonKeyPair: keys, suites: () => [2, 1], events: { onmessage: deliver } }),
      (channel) => new RelaySession({ channel, services: fixture.app.context.services, port: fixture.app.port, serverId, serverVersion: "0.5.17",
        minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024 }));
    const channel = await bounded(openRelayChannel(offer, { store: memoryDeviceStore(), socket: () => carrier.socket }), 10_000, "the paired channel");
    cleanup.push(() => channel.close());
    expect((await bounded(pc, 10_000, "the PC's channel")).channel.suite()).toBe(2);
    expect(carrier.ready).toMatchObject({ ovis: { suite: 2 } });
    expect(channel.security).toEqual({ suite: 2 });
    expect(channel.device.device_id).not.toBeNull();
  });
});

describe("E-04 never down: a failure of suite 2 is an error, never a classical session", () => {
  it("closes the carrier on a well-formed offer whose KEM public key fails the modulus check, and never answers protected", async () => {
    const pc = await directPc();
    const nk = createNoiseInitiator({ remoteStatic: pc.publicKey, prologue: new TextEncoder().encode("paseo-relay-e2ee/1") });
    const nkMessage1 = nk.writeMessage(Uint8Array.of(1, 1));
    // message 1 of suite 2 written by hand, step by step, with an encapsulation key whose first coefficient is 4095 >= q
    const state = new SymmetricState(NOISE_NKHFS_PROTOCOL_NAME);
    state.mixHash(suite2Prologue([2, 1], nkMessage1));
    state.mixHash(pc.publicKey);
    const e = generateNoiseKeyPair();
    state.mixHash(e.publicKey);
    state.mixKey(x25519.getSharedSecret(e.secretKey, pc.publicKey));
    const badKey = realKem.ml_kem768.keygen().publicKey;
    badKey[0] = 0xff;
    badKey[1]! |= 0x0f;
    expect(() => realKem.ml_kem768.encapsulate(badKey)).toThrow();
    const m2 = concat(e.publicKey, state.encryptAndHash(badKey), state.encryptAndHash(Uint8Array.of(2, 1)));
    const hello = JSON.stringify({ type: "e2ee_hello", key: exportPublicKey(generateKeyPair().publicKey), capabilities: { binaryCiphertext: true },
      protected: { v: 1, message: base64(nkMessage1) }, ovis: { v: 2, suites: [2, 1], m2: base64(m2) } });
    const raw = recordedSocket(pc.url);
    raw.socket.onmessage = () => { if (raw.texts.filter((text) => text.from === "phone").length === 0) raw.socket.send(hello); };
    expect((await bounded(raw.closed, 10_000, "the PC's close")).by).toBe("pc");
    expect(raw.readies()).toEqual([]);
  });

  it("closes the carrier when the PC's encapsulation throws, and never answers protected", async () => {
    const pc = await directPc();
    failEncapsulate = true;
    const phone = phoneTo(pc);
    expect(await phone.settled).toBeInstanceOf(Error);
    expect((await bounded(phone.closed, 10_000, "the carrier's close")).by).toBe("pc");
    expect(envelope(phone.texts.find((text) => text.from === "phone")?.text)).toHaveProperty("ovis.suites", [2, 1]);
    expect(phone.readies()).toEqual([]);
  });

  it("rejects the open on a flipped bit in the KEM ciphertext with a 4002, opens nothing classical after it, and offers suite 2 again to the same PC", async () => {
    const flip = editReady((ready) => {
      const ovis = ready.ovis as Record<string, unknown>;
      const m2 = decoded(ovis.m2);
      m2[32 + 100]! ^= 0x01;
      return { ...ready, ovis: { ...ovis, m2: base64(m2) } };
    });
    // one PC on both relays a phone may race for it (Seoul and its global fallback, so a second relay is always there to
    // fall back to), one device store, one caller (the fallback the apps open through); every relay socket is recorded
    const fixture = relayFixture();
    cleanup.push(() => fixture.close());
    const services = fixture.app.context.services;
    const device = await relayDevice(fixture);
    const keys = generateKeyPair();
    const serverId = deriveServerId(keys.publicKey);
    const offer: RelayOffer = { v: 1, server_id: serverId, server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay-ap.ovis.sh" };
    const devices = memoryDeviceStore();
    await devices.update(serverId, () => ({ server_id: serverId, device_id: device.id, private_key: device.keys.privateKey, public_spki: device.publicKey,
      label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay }));
    let writes = 0;
    const store: RelayDeviceStore = { ...devices, update: (id, change) => { writes += 1; return devices.update(id, change); } };
    let tampering = true;
    const relays = new Set<string>();
    const taps: ReturnType<typeof relayTap>[] = [];
    const socket = (url: string): RelaySocket => {
      relays.add(new URL(url).host);
      const tap = relayTap({ ready: (text) => tampering ? flip(text) : text });
      taps.push(tap);
      void relayPc((deliver) => openDaemonSecureChannel(tap.pc, { daemonKeyPair: keys, suites: () => [2, 1], events: { onmessage: deliver } }),
        (channel) => new RelaySession({ channel, services, port: fixture.app.port, serverId, serverVersion: "0.5.17", minSupportedClient: "0.4.20",
          routingOverhead: 0, maxWireMessageBytes: 64 * 1024 })).catch(() => {});
      return tap.phone;
    };
    // every Noise hello the phone sent, on any relay and at any point of its socket, not only the first text of each
    const hellos = (): string[] => taps.flatMap((tap) => tap.texts.filter((text) => text.from === "phone" && envelope(text.text).type === "e2ee_hello"))
      .map((text) => text.text);
    const tapped = (): number => taps.filter((tap) => tap.hello !== undefined).length;
    const open = () => openRelayChannelWithFallback(offer, { store, socket }, openRelayChannel);
    expect(await bounded(open().then(() => undefined, (error: unknown) => error), 10_000, "the refused open")).toBeInstanceOf(Error);
    expect([...relays]).toEqual(["relay-ap.ovis.sh"]);
    const refused = taps.find((tap) => tap.hello !== undefined)!;
    expect(await bounded(refused.closed, 10_000, "the carrier's close")).toEqual({ by: "phone", code: PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE });
    // one Noise hello in the whole attempt (a retransmission of it at most), with suite 2 in it: no relay, the alternate
    // included, saw a classical retry
    expect(tapped()).toBe(1);
    expect(Object.hasOwn(envelope(refused.hello), "ovis")).toBe(true);
    expect([...new Set(hellos())]).toEqual([refused.hello!]);
    expect(writes).toBe(0);
    tampering = false;
    const { channel } = await bounded(open(), 10_000, "the next open");
    cleanup.push(() => channel.close());
    expect(tapped()).toBe(2);
    expect(hellos().every((text) => Object.hasOwn(envelope(text), "ovis"))).toBe(true);
    expect(channel.security).toEqual({ suite: 2 });
  });

  it("refuses a structurally broken suite 2 offer even on a PC with suite 2 off: no ready of either suite", async () => {
    const tap = relayTap({ hello: editOvis((ovis) => ({ ...ovis, m2: base64(Uint8Array.of(1)) })) });
    const keys = generateKeyPair();
    const pc = settled(openDaemonSecureChannel(tap.pc, { daemonKeyPair: keys, suites: () => [1] }));
    const offer: RelayOffer = { v: 1, server_id: deriveServerId(keys.publicKey), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.ovis.example" };
    const opening = openRelayChannel(offer, { store: memoryDeviceStore(), socket: () => tap.phone });
    opening.catch(() => {});
    expect(await bounded(pc, 10_000, "the PC's refused handshake")).toBeInstanceOf(Error);
    expect(tap.ready).toBeUndefined();
  });

  it.each([
    ["answers both suites", false, "ready answers two suites",
      editReady((ready) => ({ ...ready, protected: { v: 1, message: base64(new Uint8Array(50)) } }))],
    ["names a suite that was not offered", false, "daemon selected an unoffered suite",
      editReady((ready) => ({ ...ready, ovis: { ...(ready.ovis as object), suite: 3 } }))],
    ["answers suite 2 to a phone that left it out", true, "daemon selected an unoffered suite",
      editReady(() => ({ type: "e2ee_ready", ovis: { v: 2, suite: 2, m2: base64(new Uint8Array(1154)) } }))],
  ] as const)("refuses a ready that %s with a 4002", async (_, noHybrid, reason, edit) => {
    await refusesReady(edit, reason, noHybrid);
  });
});

describe("E-04 the prologue binds the offer", () => {
  it.each([
    ["drops suite 1 from ovis.suites", () => editOvis((ovis) => ({ ...ovis, suites: [2] }))],
    ["adds an unknown suite to ovis.suites", () => editOvis((ovis) => ({ ...ovis, suites: [2, 1, 9] }))],
    ["swaps the classical message for another one to the same PC", (pcKey: Uint8Array) => (text: string): string => {
      const nk = createNoiseInitiator({ remoteStatic: pcKey, prologue: new TextEncoder().encode("paseo-relay-e2ee/1") });
      return JSON.stringify({ ...envelope(text), protected: { v: 1, message: base64(nk.writeMessage(Uint8Array.of(1, 1))) } });
    }],
  ] as const)("leaves the PC unable to read message 1 when the relay %s: no ready of either suite, the PC closes", async (_, edit) => {
    const pc = await directPc();
    const phone = phoneTo(pc, edit(pc.publicKey));
    expect(await phone.settled).toBeInstanceOf(Error);
    expect((await bounded(phone.closed, 10_000, "the carrier's close")).by).toBe("pc");
    expect(phone.readies()).toEqual([]);
  });
});
