import { afterEach, describe, expect, it } from "bun:test";
import { deriveServerId } from "../../../packages/crypto/relay-server-proof.ts";
import { openRelayChannel } from "../../../packages/mux/relay-channel.ts";
import type { RelayChannel, RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import { exportPublicKey, generateKeyPair, openDaemonSecureChannel } from "../../../packages/mux/relay-e2ee.ts";
import type { SecureChannel, Transport } from "../../../packages/mux/relay-e2ee.ts";
import type { WsStream } from "../../../packages/mux/relay-mux-engine.ts";
import { decodeFrame, E2EE_REKEY, encodeFrame, FrameType, MuxProtocolError } from "../../../packages/mux/relay-mux.ts";
import type { MuxFrame } from "../../../packages/mux/relay-mux.ts";
import type { RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { RelaySession } from "./session.ts";
import { REKEY_EVERY } from "./session-policy.ts";
import { bounded, deferred, relayConnection, relayDevice, relayFixture } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

const MESSAGES = 200;
type Direction = "toPc" | "toPhone";
interface Close { readonly by: "phone" | "pc"; readonly code: number }

/**
 * The relay between the phone's socket and the PC's carrier, in memory: a frame is delivered before its send returns,
 * records (binary frames) are counted per direction, and `swap` holds record `first` of a direction until the next one
 * went past it. `holding` keeps what the PC sends until `release` hands it all to the phone in one call. An end that closes is told nothing back; the other end hears the relay's close (1001 to the PC, 1012
 * to the phone).
 */
function relayTap() {
  const records: Record<Direction, number> = { toPc: 0, toPhone: 0 };
  const closed = deferred<Close>();
  let first: Close | undefined;
  let swap: { readonly direction: Direction; readonly first: number } | undefined;
  let held: ArrayBuffer | undefined;
  let holding = false;
  const kept: (string | ArrayBuffer)[] = [];
  let assigned = false;
  let listener: RelaySocket["onmessage"] = null;
  const end = (close: Close): void => {
    if (first) return;
    first = close;
    closed.resolve(close);
    if (close.by === "phone") pc.onclose?.(1001, "client gone");
    else phone.onclose?.(new CloseEvent("close", { code: 1012, reason: "server gone" }));
  };
  const deliver = (direction: Direction, data: string | ArrayBuffer): void => {
    if (first) return;
    if (direction === "toPc") void pc.onmessage?.({ data, isBinary: typeof data !== "string" });
    else phone.onmessage?.(new MessageEvent("message", { data }));
  };
  const forward = (direction: Direction, data: string | ArrayBuffer): void => {
    if (holding && direction === "toPhone") {
      if (typeof data !== "string") records.toPhone++;
      kept.push(data);
      return;
    }
    if (typeof data === "string") { deliver(direction, data); return; }
    const index = records[direction]++;
    if (swap?.direction === direction && index === swap.first) { held = data; return; }
    deliver(direction, data);
    if (held && swap?.direction === direction && index === swap.first + 1) deliver(direction, held);
  };
  const phone: RelaySocket = {
    binaryType: "arraybuffer",
    get readyState() { return first ? 3 : 1; },
    send: (data) => forward("toPc", data),
    close: (code = 1000) => end({ by: "phone", code }),
    get onmessage() { return listener; },
    // the relay's assignment comes first, as soon as the channel listens for it
    set onmessage(handler) {
      listener = handler;
      if (!handler || assigned) return;
      assigned = true;
      handler(new MessageEvent("message", { data: JSON.stringify({ type: "assigned", connection_id: "0".repeat(32) }) }));
    },
    onclose: null,
    onerror: null,
  };
  const pc: Transport = {
    send: (data) => forward("toPhone", data),
    close: (code = 1000) => end({ by: "pc", code }),
    onmessage: null, onclose: null, onerror: null,
  };
  return {
    phone, pc, records, closed: closed.promise,
    get ended(): Close | undefined { return first; },
    set swap(value: { readonly direction: Direction; readonly first: number } | undefined) { swap = value; },
    hold(): void { holding = true; },
    release(): void {
      holding = false;
      for (const data of kept.splice(0)) deliver("toPhone", data);
    },
  };
}

function pcChannel(daemon: SecureChannel, change: Partial<Pick<SecureChannel, "send" | "enableRekey">>): SecureChannel {
  return {
    send: change.send ?? ((data) => daemon.send(data)),
    close: (code, reason) => daemon.close(code, reason),
    isOpen: () => daemon.isOpen(),
    securityMode: () => daemon.securityMode(),
    outboundWireByteLength: (data) => daemon.outboundWireByteLength(data),
    enableRekey: change.enableRekey ?? ((every) => daemon.enableRekey(every)),
    epochs: () => daemon.epochs(),
    suite: () => daemon.suite(),
    handshakeHash: () => daemon.handshakeHash(),
    onTransitionToOpen: (cb) => daemon.onTransitionToOpen(cb),
    onClose: (cb) => daemon.onClose(cb),
  };
}

/** Rewrites the JSON of the PC's WELCOME past the PC's own encoder, which refuses what these tests send. */
function rewritingWelcome(rewrite: (json: string) => string) {
  return (daemon: SecureChannel): SecureChannel => pcChannel(daemon, {
    send: (data) => {
      if (typeof data === "string" || new Uint8Array(data)[1] !== FrameType.WELCOME) return daemon.send(data);
      const bytes = new Uint8Array(data);
      const json = rewrite(new TextDecoder().decode(bytes.subarray(8)));
      const body = new TextEncoder().encode(json);
      const changed = new Uint8Array(8 + body.byteLength);
      changed.set(bytes.subarray(0, 8));
      changed.set(body, 8);
      return daemon.send(changed.buffer);
    },
  });
}

const announcing = (announced: number) => rewritingWelcome((json) => json.replace(/"rekey_every":\d+/, `"rekey_every":${announced}`));

/**
 * Sends 70 receipts right behind the final WELCOME that selects rekey, all handed to the phone in the same call, so its
 * channel decrypts records past the first boundary before its mux queue reads that WELCOME.
 */
function crossingInOneTurn(tap: ReturnType<typeof relayTap>, seen: { released?: { toPhone: number; ended: Close | undefined } }) {
  return (daemon: SecureChannel): SecureChannel => pcChannel(daemon, {
    send: (data) => {
      if (typeof data === "string" || seen.released) return daemon.send(data);
      const frame = decodeFrame(new Uint8Array(data));
      if (frame.type !== FrameType.WELCOME || !frame.payload.features.includes(E2EE_REKEY)) return daemon.send(data);
      tap.hold();
      const sent = daemon.send(data);
      const receipt = encodeFrame({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: 1n });
      for (let i = 0; i < 70; i++) void daemon.send(receipt.slice().buffer);
      tap.release();
      seen.released = { toPhone: tap.records.toPhone, ended: tap.ended };
      return sent;
    },
  });
}

function echoingPc(read: string[], done: () => void) {
  return (stream: WsStream): void => {
    stream.onMessage = (message) => {
      const text = typeof message === "string" ? message : new TextDecoder().decode(message);
      read.push(text);
      if (text.startsWith("c")) {
        stream.send(`echo:${text}`);
        stream.send(`p${text.slice(1)}`);
      }
      if (read.filter((entry) => entry.startsWith("echo:p")).length === MESSAGES) done();
    };
    stream.accept();
  };
}

async function connect(rekeyEvery?: number, { patch }: {
  readonly patch?: (daemon: SecureChannel, tap: ReturnType<typeof relayTap>) => SecureChannel;
} = {}) {
  const fixture = relayFixture();
  cleanup.push(() => fixture.close());
  const device = await relayDevice(fixture);
  const keys = generateKeyPair();
  const offer: RelayOffer = { v: 1, server_id: deriveServerId(keys.publicKey), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.ovis.example" };
  let saved: RelayDevice | undefined = { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey,
    public_spki: device.publicKey, label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay };
  const store: RelayDeviceStore = {
    get: async () => saved, update: async (_id, change) => (saved = change(saved)),
    list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; },
  };
  const tap = relayTap();
  const pcRead: string[] = [];
  const pcDone = deferred<void>();
  const pc = { delivered: 0 };
  // the phone's HELLO may come before the session below exists: held for it, as the PC's link hands it on
  const early: (string | ArrayBuffer)[] = [];
  let session: RelaySession | undefined;
  const daemonOpening = openDaemonSecureChannel(tap.pc, { daemonKeyPair: keys,
    events: { onmessage: (data) => { pc.delivered += 1; if (session) session.receive(data); else early.push(data); } } });
  const opening = openRelayChannel(offer, { store, socket: () => tap.phone });
  // a refused open is read by its test, after this returns
  opening.catch(() => {});
  const daemon = await bounded(daemonOpening, 10_000, "the PC's protected channel");
  session = new RelaySession({
    channel: patch?.(daemon, tap) ?? daemon, services: fixture.app.context.services, port: fixture.app.port,
    serverId: offer.server_id, serverVersion: "0.4.20", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 256 * 1024,
    onWs: echoingPc(pcRead, () => pcDone.resolve()), ...(rekeyEvery === undefined ? {} : { rekeyEvery }),
  });
  for (const data of early.splice(0)) session.receive(data);
  const opened = async (): Promise<RelayChannel> => {
    const channel = await bounded(opening, 10_000, "the phone's channel");
    cleanup.push(() => channel.close());
    return channel;
  };
  return { tap, daemon, session, opening, opened, pc, pcRead, pcDone: pcDone.promise };
}

async function talk(channel: RelayChannel, beforeSending?: () => void) {
  const read: string[] = [];
  const done = deferred<void>();
  const accepted = deferred<void>();
  const stream = channel.mux.openWs({ target: "/ws", headers: [], protocols: [] });
  stream.onAccept = () => accepted.resolve();
  stream.onMessage = (message) => {
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    read.push(text);
    if (text.startsWith("p") && stream.live) stream.send(`echo:${text}`);
    if (read.filter((entry) => entry.startsWith("echo:c")).length === MESSAGES) done.resolve();
  };
  await bounded(accepted.promise, 10_000, "the PC accepting the socket");
  beforeSending?.();
  for (let i = 0; i < MESSAGES && stream.live; i++) stream.send(`c${i}`);
  return { read, done: done.promise };
}

function epochsOf(channel: RelayChannel): { send: number; receive: number } {
  if (!channel.epochs) throw new Error("The phone's channel reports no epochs");
  return channel.epochs();
}

const sequence = (prefix: string): string[] => Array.from({ length: MESSAGES }, (_, i) => `${prefix}${i}`);

describe("E-01 periodic rekey, real host session and real phone channel", () => {
  it("rekeys every 64 records on both ends: 200 messages each way arrive equal and in order, three epochs or more", async () => {
    const link = await connect(64);
    const channel = await link.opened();
    expect(channel.server.features).toContain(E2EE_REKEY);
    const phone = await talk(channel);
    await bounded(Promise.all([phone.done, link.pcDone]), 10_000, "the 200th echo on each side");
    for (let budget = 1_000; !channel.mux.senderIdle || !link.session.mux.senderIdle;) {
      if (--budget === 0) throw new Error("Relay senders did not quiesce");
      await bounded(Promise.all([channel.mux.flush(), link.session.mux.flush()]), 10_000, "both senders idle");
    }

    expect(phone.read.filter((text) => text.startsWith("echo:c"))).toEqual(sequence("echo:c"));
    expect(phone.read.filter((text) => text.startsWith("p"))).toEqual(sequence("p"));
    expect(link.pcRead.filter((text) => text.startsWith("c"))).toEqual(sequence("c"));
    expect(link.pcRead.filter((text) => text.startsWith("echo:p"))).toEqual(sequence("echo:p"));
    const phoneEpochs = epochsOf(channel);
    const pcEpochs = link.daemon.epochs();
    for (const epochs of [phoneEpochs, pcEpochs]) {
      expect(epochs.send).toBeGreaterThanOrEqual(3);
      expect(epochs.receive).toBeGreaterThanOrEqual(3);
    }
    expect(phoneEpochs.send).toBe(pcEpochs.receive);
    expect(pcEpochs.send).toBe(phoneEpochs.receive);
  });

  it("ends the channel when the PC announces 64 but switches at 128: the PC refuses the phone's record 64, after exactly 64", async () => {
    const link = await connect(64, { patch: (daemon) => pcChannel(daemon, { enableRekey: () => daemon.enableRekey(128) }) });
    const channel = await link.opened();
    // the relay keeps all the PC sends from here on: only the phone's records go on, so the PC reaches 64 first
    void talk(channel, () => link.tap.hold()).catch(() => {});
    const close = await bounded(link.tap.closed, 10_000, "the carrier's close");
    expect(close).toEqual({ by: "pc", code: 1011 });
    expect(link.pc.delivered).toBe(64);
  });

  it("ends the channel when the relay swaps the phone's records 63 and 64: neither key opens the one out of order", async () => {
    const link = await connect(64);
    link.tap.swap = { direction: "toPc", first: 63 };
    const channel = await link.opened();
    void talk(channel).catch(() => {});
    const close = await bounded(link.tap.closed, 10_000, "the carrier's close");
    expect(close).toEqual({ by: "pc", code: 1011 });
    expect(link.pc.delivered).toBe(63);
  });

  it(`announces rekey_every ${REKEY_EVERY} by default, and nothing new to a device that did not offer it`, async () => {
    const fixture = relayFixture();
    cleanup.push(() => fixture.close());
    const asking = await relayConnection(fixture);
    const welcomes: MuxFrame[] = [];
    asking.onFrame = (frame) => { if (frame.type === FrameType.WELCOME) welcomes.push(frame); };
    await asking.auth(await relayDevice(fixture), [E2EE_REKEY]);
    const final = await asking.welcome;
    expect(final.type === FrameType.WELCOME && final.payload.rekey_every).toBe(65_536);
    expect(final.type === FrameType.WELCOME && final.payload.features).toContain(E2EE_REKEY);

    const old = await relayConnection(fixture);
    const oldWelcomes: MuxFrame[] = [];
    old.onFrame = (frame) => { if (frame.type === FrameType.WELCOME) oldWelcomes.push(frame); };
    await old.auth(await relayDevice(fixture));
    oldWelcomes.unshift(await old.welcome);
    for (const frame of oldWelcomes) {
      expect(frame.type === FrameType.WELCOME && "rekey_every" in frame.payload).toBe(false);
      expect(frame.type === FrameType.WELCOME && frame.payload.features).not.toContain(E2EE_REKEY);
    }
  });

  it.each([64, 2 ** 32])("lets the phone sign in on rekey_every %p", async (every) => {
    const link = await connect(every);
    const channel = await link.opened();
    expect(channel.server.features).toContain(E2EE_REKEY);
    expect(epochsOf(channel)).toEqual({ send: 0, receive: 0 });
  });

  it.each([[63, 64], [2 ** 32 + 1, 2 ** 32]])("closes the phone's carrier with 4002 on rekey_every %p", async (announced, switched) => {
    const link = await connect(switched, { patch: announcing(announced) });
    await expect(bounded(link.opening, 10_000, "the refused open")).rejects.toBeInstanceOf(MuxProtocolError);
    expect(await bounded(link.tap.closed, 10_000, "the carrier's close")).toEqual({ by: "phone", code: 4002 });
  });

  it("closes the phone's carrier with 4002 when the WELCOME selects rekey without rekey_every", async () => {
    const link = await connect(64, { patch: rewritingWelcome((json) => json.replace(/,"rekey_every":\d+/, "")) });
    await expect(bounded(link.opening, 10_000, "the refused open")).rejects.toBeInstanceOf(MuxProtocolError);
    expect(await bounded(link.tap.closed, 10_000, "the carrier's close")).toEqual({ by: "phone", code: 4002 });
  });

  it("switches as the WELCOME is decrypted: records past 64 in the same call open before the mux queue reads it", async () => {
    const seen: Parameters<typeof crossingInOneTurn>[1] = {};
    const link = await connect(64, { patch: (daemon, tap) => crossingInOneTurn(tap, seen)(daemon) });
    const channel = await link.opened();
    expect(seen.released?.toPhone).toBeGreaterThan(64);
    expect(seen.released?.ended).toBeUndefined();
    expect(epochsOf(channel).receive).toBeGreaterThanOrEqual(1);
    expect(link.daemon.epochs().send).toBe(epochsOf(channel).receive);
  });
});
