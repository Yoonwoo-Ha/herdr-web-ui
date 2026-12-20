import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientMessage, ServerMessage } from "../../../packages/protocol/protocol.ts";
import { deriveServerId } from "../../../packages/crypto/relay-server-proof.ts";
import { openRelayChannel } from "../../../packages/mux/relay-channel.ts";
import type { RelayChannelOptions, RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import type { RelayOffer } from "../../../packages/mux/relay-offer.ts";
import {
  exportPublicKey, generateKeyPair, openClientSecureChannel, openDaemonSecureChannel,
} from "../../../packages/mux/relay-e2ee.ts";
import type { KeyPair, SecureChannel, Transport } from "../../../packages/mux/relay-e2ee.ts";
import { MuxEngine } from "../../../packages/mux/relay-mux-engine.ts";
import type { HttpRequest, MuxClock, SessionFrame } from "../../../packages/mux/relay-mux-engine.ts";
import { decodeFrame, FrameType } from "../../../packages/mux/relay-mux.ts";
import type { MuxFrame, SessionError } from "../../../packages/mux/relay-mux.ts";
import { createServer } from "../index.ts";
import { RelaySession } from "./session.ts";
import { relayClock } from "./clock.ts";
import type { RelaySessionOptions } from "./session-options.ts";

export function deferred<T>() {
  let resolve = (_value: T): void => { throw new Error("Uninitialized barrier"); };
  let reject = (_error: unknown): void => { throw new Error("Uninitialized barrier"); };
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** `what` names the event in the timeout's message, so a run that times out says which wait it was. */
export async function bounded<T>(promise: Promise<T>, milliseconds = 10_000, what?: string | (() => string)): Promise<T> {
  const failure = deferred<T>();
  const timer = setTimeout(() => failure.reject(new Error(what === undefined ? "Relay test event timed out" : `Relay test event timed out: ${typeof what === "function" ? what() : what}`)), milliseconds);
  try { return await Promise.race([promise, failure.promise]); }
  finally { clearTimeout(timer); }
}

export class TestClock implements MuxClock {
  private time = 0;
  private next = 0;
  readonly tasks = new Map<number, { at: number; callback: () => void }>();
  now(): number { return this.time; }
  setTimeout(callback: () => void, ms: number): () => void {
    const id = ++this.next;
    this.tasks.set(id, { at: this.time + ms, callback });
    return () => { this.tasks.delete(id); };
  }
  advance(ms: number): void {
    const target = this.time + ms;
    for (;;) {
      const next = [...this.tasks].filter(([, task]) => task.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.tasks.delete(next[0]);
      this.time = next[1].at;
      next[1].callback();
    }
    this.time = target;
  }
}

export async function relayPhone(transport: Transport, serverPublicKey: string) {
  const welcome = deferred<Extract<SessionFrame, { type: typeof FrameType.WELCOME }>>();
  const admitted = deferred<{ device_id: string }>();
  const error = deferred<SessionError>();
  let mux: MuxEngine | undefined;
  const channel = await bounded(openClientSecureChannel(transport, {
    daemonPublicKeyB64: serverPublicKey,
    events: {
      onmessage: (data) => {
        if (typeof data === "string") throw new Error("Unencrypted application message");
        const frame = decodeFrame(new Uint8Array(data));
        if (frame.type === FrameType.SESSION_ERROR) error.resolve(frame.payload.code);
        mux?.receive(new Uint8Array(data));
      },
      onclose: () => mux?.carrierLost(),
    },
  }));
  mux = new MuxEngine({
    role: "client", clock: relayClock, send: (bytes) => channel.send(bytes.slice().buffer),
    close: (code) => channel.close(code), outboundWireByteLength: (bytes) => channel.outboundWireByteLength(bytes.slice().buffer),
    routingOverhead: 0, maxWireMessageBytes: 64 * 1024,
    onSession: (frame) => {
      if (frame.type === FrameType.WELCOME) welcome.resolve(frame);
      if (frame.type === FrameType.AUTH_OK) { mux?.authenticate(frame.payload.device_id); admitted.resolve(frame.payload); }
    },
  });
  const engine = mux;
  engine.sendSession({ type: FrameType.HELLO, flags: 0, stream_id: 0, payload: { protocol: "ovis-mux", versions: [1], features: [], required_features: [] } });
  const greeting = (await bounded(welcome.promise)).payload;
  return {
    admitted: admitted.promise, error: error.promise,
    async pair(code: string, keys: CryptoKeyPair) {
      engine.sendSession({ type: FrameType.PAIR, flags: 0, stream_id: 0,
        payload: { code, label: "New phone", public_key: Buffer.from(await crypto.subtle.exportKey("spki", keys.publicKey)).toString("base64url") } });
    },
    async auth(device: { id: string; keys: CryptoKeyPair }, serverId: string) {
      const signature = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, device.keys.privateKey,
        Buffer.concat([Buffer.from("ovis-relay-auth/1"), Buffer.from(greeting.nonce, "base64url"), Buffer.from(serverId)]))).toString("base64url");
      engine.sendSession({ type: FrameType.AUTH, flags: 0, stream_id: 0, payload: { scheme: "device-key", device_id: device.id, signature } });
    },
  };
}

class DuplexTransport implements Transport {
  onmessage: Transport["onmessage"] = null;
  onclose: Transport["onclose"] = null;
  onerror: Transport["onerror"] = null;
  peer: DuplexTransport | undefined;
  closed = false;
  pendingBytes = 0;
  observe = () => {};
  async send(data: string | ArrayBuffer): Promise<void> {
    if (this.closed || !this.peer) throw new Error("Closed test transport");
    const bytes = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
    this.pendingBytes += bytes;
    this.observe();
    try { this.peer.onmessage?.({ data, isBinary: typeof data !== "string" }); }
    finally { this.pendingBytes -= bytes; }
  }
  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.(code, reason);
    this.peer?.close(code, reason);
  }
}

interface RelayFixture {
  stateDir: string;
  app: ReturnType<typeof createServer>;
  closes: (() => void)[];
  close(): void | Promise<void>;
}

export function relayFixture(serveOnly = false, options: NonNullable<Parameters<typeof createServer>[0]> = {}): RelayFixture {
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), "ovis-relay-session-"));
  const app = createServer({ port: 0, hostname: "127.0.0.1", token: "", tailscaleOwner: null, sidecar: false, tailscaleServeOnly: serveOnly, ...options, stateDir });
  const closes: (() => void)[] = [];
  return {
    stateDir, app, closes,
    async close() {
      for (const close of closes) close();
      const stopped = app.stop();
      // Some fixtures reuse this path immediately; remove the old state before yielding.
      try { rmSync(stateDir, { recursive: true, force: true }); }
      finally { await stopped; }
    },
  };
}

export async function relayAccountFixture(role: "drive" | "watch" = "drive", account = "acct_1",
  { prepare, origin, ...options }: NonNullable<Parameters<typeof createServer>[0]> & {
    prepare?: (stateDir: string) => void; origin?: (createdAt: string) => import("../account/admission-order.ts").RowOrigin;
  } = {}) {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("spki", keys.publicKey)).toString("base64url");
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-relay-account-"));
  const member = { id: randomBytes(8).toString("hex"), label: "Account phone", role, token_hash: randomBytes(32).toString("hex"),
    relay_public_key: publicKey, account, created_at: new Date(Date.now()).toISOString(), last_seen_at: null };
  const row = origin === undefined ? member : { ...member, origin: origin(member.created_at) };
  writeFileSync(join(stateDir, "devices.json"), JSON.stringify({ gate_closed_at: member.created_at, devices: [row] }), { mode: 0o600 });
  prepare?.(stateDir);
  const fixture = relayFixture(false, { ...options, stateDir });
  return { fixture, member: { keys, publicKey, id: member.id } };
}

export async function relayDevice(fixture: ReturnType<typeof relayFixture>, role: "drive" | "watch" = "drive") {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("spki", keys.publicKey)).toString("base64url");
  const store = fixture.app.context.services.devices;
  const paired = store.pairRelay(store.startPairing().code, "Relay test", publicKey);
  if (!paired) throw new Error("Pairing failed");
  if (role === "watch") store.update(paired.device.id, { role });
  return { keys, publicKey, id: paired.device.id };
}

export interface TapClose { readonly by: "phone" | "pc"; readonly code: number }

/**
 * The relay between the phone's socket and the PC's carrier, in memory: the relay's `assigned` as soon as the phone
 * listens, then every frame straight across, the text frames kept as the relay saw them. `edit.hello` rewrites the first
 * text the phone sends, the Noise hello, on its way to the PC; `edit.ready` the first text the PC sends, its ready. An
 * end that closes is told nothing back; the other end hears the relay's close (1001 to the PC, 1012 to the phone). A
 * drop by the relay itself (`relayCloses`) is heard by both ends.
 */
export function relayTap(edit: { readonly hello?: (text: string) => string; readonly ready?: (text: string) => string } = {}) {
  const texts: { readonly from: "phone" | "pc"; readonly text: string }[] = [];
  /** the records (binary frames) the phone tried to send, counted before anything else looks at them */
  let phoneRecords = 0;
  const closed = deferred<TapClose>();
  let first: TapClose | undefined;
  let listener: RelaySocket["onmessage"] = null;
  let assigned = false;
  const end = (close: TapClose, byRelay = false): void => {
    if (first) return;
    first = close;
    closed.resolve(close);
    if (byRelay || close.by === "phone") pc.onclose?.(1001, "client gone");
    if (byRelay || close.by === "pc") phone.onclose?.(new CloseEvent("close", { code: 1012, reason: "server gone" }));
  };
  const carry = (from: "phone" | "pc", data: string | ArrayBuffer): string | ArrayBuffer => {
    if (typeof data !== "string") return data;
    const change = from === "phone" ? edit.hello : edit.ready;
    const sent = change && !texts.some((text) => text.from === from) ? change(data) : data;
    texts.push({ from, text: sent });
    return sent;
  };
  const phone: RelaySocket = {
    binaryType: "arraybuffer",
    get readyState() { return first ? 3 : 1; },
    send: (data) => {
      if (typeof data !== "string") phoneRecords += 1;
      if (first) return;
      const sent = carry("phone", data);
      void pc.onmessage?.({ data: sent, isBinary: typeof sent !== "string" });
    },
    close: (code = 1000) => end({ by: "phone", code }),
    get onmessage() { return listener; },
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
    send: (data) => {
      if (first) return;
      phone.onmessage?.(new MessageEvent("message", { data: carry("pc", data) }));
    },
    close: (code = 1000) => end({ by: "pc", code }),
    onmessage: null, onclose: null, onerror: null,
  };
  return {
    phone, pc, closed: closed.promise, texts,
    get ended(): TapClose | undefined { return first; },
    get hello(): string | undefined { return texts.find((text) => text.from === "phone")?.text; },
    get ready(): string | undefined { return texts.find((text) => text.from === "pc")?.text; },
    get phoneRecords(): number { return phoneRecords; },
    /** the relay drops the connection: the phone hears 1012 and the PC 1001, unless an end closed first */
    relayCloses(): void { end({ by: "pc", code: 1001 }, true); },
  };
}

/**
 * Rewrites the JSON of the PC's WELCOME past the PC's own encoder, which refuses what some tests send. The
 * channel itself keeps its place, so the PC still reads the digest of the hello it kept for it.
 */
function rewriteFinalWelcome(daemon: SecureChannel, rewrite: (welcome: Record<string, unknown>) => Record<string, unknown>): void {
  const send = daemon.send.bind(daemon);
  daemon.send = (data) => {
    if (typeof data === "string" || new Uint8Array(data)[1] !== FrameType.WELCOME) return send(data);
    const bytes = new Uint8Array(data);
    const welcome = JSON.parse(new TextDecoder().decode(bytes.subarray(8))) as Record<string, unknown>;
    const body = new TextEncoder().encode(JSON.stringify(rewrite(welcome)));
    const changed = new Uint8Array(8 + body.byteLength);
    changed.set(bytes.subarray(0, 8));
    changed.set(body, 8);
    return send(changed.buffer);
  };
}

export interface TappedPc { readonly keys: KeyPair; readonly serverId: string }

/**
 * A paired phone signing in to a real host session through `relayTap`, with an in-memory device store: the phone's real
 * channel (openRelayChannel) and the PC's real protected channel and RelaySession. `pcSuites` is what the PC reads as the
 * suites it accepts (suite 1 alone without it); `noHybrid` leaves suite 2 out of the phone's hello; `keys` is the PC's
 * identity, a new one by default, and the same one across calls is the same PC. `cleanup` gets the steps that end what
 * this made.
 */
export async function tappedConnection(cleanup: (() => unknown)[], {
  editHello, editReady, editWelcome, pcSuites, noHybrid, keys = generateKeyPair(), channel,
  holdFinalWelcome, afterFinalWelcome, holdAuthOk, on, device: given, store: givenStore,
}: {
  readonly editHello?: (text: string) => string;
  readonly editReady?: (text: string) => string;
  readonly editWelcome?: (welcome: Record<string, unknown>) => Record<string, unknown>;
  readonly pcSuites?: readonly number[] | (() => readonly number[]);
  readonly noHybrid?: boolean;
  readonly keys?: KeyPair;
  readonly channel?: Partial<RelayChannelOptions>;
  /** the PC's host, its device and the phone's store, when the test makes them: a reconnect reuses them */
  readonly on?: ReturnType<typeof relayFixture>;
  readonly device?: Awaited<ReturnType<typeof relayDevice>>;
  readonly store?: RelayDeviceStore;
  /** the PC sends its WELCOME only once this settles */
  readonly holdFinalWelcome?: Promise<unknown>;
  /** the PC sends AUTH_OK only once `until` settles; `held` is told when it was ready to */
  readonly holdAuthOk?: { readonly held: () => void; readonly until: Promise<unknown> };
  /** run once the PC's WELCOME reached the phone */
  readonly afterFinalWelcome?: (tap: ReturnType<typeof relayTap>) => void;
} = {}) {
  const fixture = on ?? relayFixture();
  if (!on) cleanup.push(() => fixture.close());
  const device = given ?? await relayDevice(fixture);
  const pc: TappedPc = { keys, serverId: deriveServerId(keys.publicKey) };
  const offer: RelayOffer = { v: 1, server_id: pc.serverId, server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.ovis.example" };
  let saved: RelayDevice | undefined = { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey,
    public_spki: device.publicKey, label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay };
  let writes = 0;
  const store: RelayDeviceStore = givenStore ?? {
    get: async () => saved, update: async (_id, change) => { writes += 1; return (saved = change(saved)); },
    list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; },
  };
  const tap = relayTap({ ...(editHello ? { hello: editHello } : {}), ...(editReady ? { ready: editReady } : {}) });
  // owned from here: an open that fails before opened() still drops both ends, so neither opener is left waiting
  cleanup.push(() => tap.relayCloses());
  // what the PC's session read, by frame type: the phone's HELLO may come before the session exists, and is held for it
  const read: number[] = [];
  const early: (string | ArrayBuffer)[] = [];
  let session: RelaySession | undefined;
  const accepted = typeof pcSuites === "function" ? pcSuites : pcSuites && (() => pcSuites);
  const daemonOpening = openDaemonSecureChannel(tap.pc, { daemonKeyPair: keys, ...(accepted ? { suites: accepted } : {}), events: { onmessage: (data) => {
    if (typeof data !== "string") read.push(decodeFrame(new Uint8Array(data)).type);
    if (session) session.receive(data); else early.push(data);
  } } });
  const opening = openRelayChannel(offer, { ...(noHybrid ? { noHybrid } : {}), ...channel, store, socket: () => tap.phone });
  // a refused open is read by its test, after this returns
  opening.catch(() => {});
  const daemon = await bounded(daemonOpening, 10_000, "the PC's protected channel");
  // the edit goes on first, inside the gate below: the gate reads the WELCOME as the PC wrote it, and sends it edited
  if (editWelcome) rewriteFinalWelcome(daemon, editWelcome);
  if (holdFinalWelcome || afterFinalWelcome || holdAuthOk) {
    const send = daemon.send.bind(daemon);
    daemon.send = async (data) => {
      const frame = typeof data === "string" ? undefined : decodeFrame(new Uint8Array(data));
      const final = frame?.type === FrameType.WELCOME;
      if (holdAuthOk && frame?.type === FrameType.AUTH_OK) { holdAuthOk.held(); await holdAuthOk.until; }
      if (final && holdFinalWelcome) await bounded(Promise.resolve(holdFinalWelcome), 10_000, "the gate before the PC's WELCOME");
      await send(data);
      if (final) afterFinalWelcome?.(tap);
    };
  }
  session = new RelaySession({
    channel: daemon, services: fixture.app.context.services, port: fixture.app.port,
    serverId: offer.server_id, serverVersion: "0.5.17", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 256 * 1024,
  });
  for (const data of early.splice(0)) session.receive(data);
  return {
    tap, daemon, pc, opening, read, fixture,
    get saved(): RelayDevice | undefined { return saved; },
    get writes(): number { return writes; },
    async opened() {
      const channel = await bounded(opening, 10_000, "the phone's channel");
      cleanup.push(() => channel.close());
      return channel;
    },
  };
}

export async function relayConnection(fixture: ReturnType<typeof relayFixture>,
  options: Partial<Omit<RelaySessionOptions, "channel" | "services">> = {}, Session = RelaySession) {
  const clientTransport = new DuplexTransport();
  const daemonTransport = new DuplexTransport();
  clientTransport.peer = daemonTransport;
  daemonTransport.peer = clientTransport;
  fixture.closes.push(() => clientTransport.close());
  const keys = generateKeyPair();
  let session: RelaySession | undefined;
  let client: MuxEngine | undefined;
  let peakBuffered = 0;
  const observe = () => {
    peakBuffered = Math.max(peakBuffered, (session?.bufferedBytes ?? 0) + (client?.stats.bufferedBytes ?? 0)
      + clientTransport.pendingBytes + daemonTransport.pendingBytes);
  };
  clientTransport.observe = daemonTransport.observe = observe;
  const serverError = deferred<SessionError>();
  const closed = deferred<void>();
  const welcome = deferred<Extract<SessionFrame, { type: typeof FrameType.WELCOME }>>();
  const authenticated = deferred<Extract<SessionFrame, { type: typeof FrameType.AUTH_OK }>>();
  const frames: { type: number; id: number; bytes: number }[] = [];
  let onFrame: ((frame: MuxFrame) => void) | undefined;
  let transform: ((bytes: Uint8Array) => Uint8Array) | undefined;
  const daemonOpening = openDaemonSecureChannel(daemonTransport, {
    daemonKeyPair: keys,
    events: { onmessage: (data) => { session?.receive(data); observe(); } },
  });
  const channel = await openClientSecureChannel(clientTransport, {
    daemonPublicKeyB64: exportPublicKey(keys.publicKey),
    events: {
      onmessage: (data) => {
        if (typeof data === "string") throw new Error("Unexpected plaintext string");
        const bytes = new Uint8Array(data);
        const frame = decodeFrame(bytes);
        frames.push({ type: frame.type, id: frame.stream_id, bytes: bytes.length });
        if (frame.type === FrameType.SESSION_ERROR) serverError.resolve(frame.payload.code);
        onFrame?.(frame);
        client?.receive(bytes);
        observe();
      },
      onclose: () => { client?.carrierLost(); closed.resolve(); },
    },
  });
  const daemon = await daemonOpening;
  session = new Session({
    channel: daemon, services: fixture.app.context.services, port: fixture.app.port,
    serverId: "0123456789abcdef0123456789abcdef", serverVersion: "0.4.20", minSupportedClient: "0.4.20",
    routingOverhead: 0, maxWireMessageBytes: 256 * 1024, ...options,
  });
  client = new MuxEngine({
    role: "client", clock: relayClock, send: (bytes) => channel.send((transform?.(bytes) ?? bytes).slice().buffer),
    close: (code) => channel.close(code), outboundWireByteLength: (bytes) => channel.outboundWireByteLength(bytes.slice().buffer),
    routingOverhead: 0, maxWireMessageBytes: 256 * 1024,
    onSession: (frame) => {
      if (frame.type === FrameType.WELCOME) welcome.resolve(frame);
      if (frame.type === FrameType.AUTH_OK) { client?.authenticate(frame.payload.device_id); authenticated.resolve(frame); }
    },
  });
  const mux = client;
  const beforeClose = <T>(event: Promise<T>): Promise<T> => Promise.race([
    event,
    closed.promise.then(() => { throw new Error("Relay closed before admission"); }),
  ]);
  return {
    session, mux, channel, daemon, frames, serverError: serverError.promise, closed: closed.promise, welcome: welcome.promise,
    get peakBuffered() { observe(); return peakBuffered; },
    set onFrame(listener: ((frame: MuxFrame) => void) | undefined) { onFrame = listener; },
    set transformClientFrame(change: ((bytes: Uint8Array) => Uint8Array) | undefined) { transform = change; },
    async hello(features: readonly string[] = [], required: readonly string[] = []) {
      mux.sendSession({ type: FrameType.HELLO, flags: 0, stream_id: 0,
        payload: { protocol: "ovis-mux", versions: [1], features, required_features: required } });
      return (await bounded(beforeClose(welcome.promise))).payload;
    },
    async auth(device: Awaited<ReturnType<typeof relayDevice>>, features: readonly string[] = [], required: readonly string[] = []) {
      const greeting = await this.hello(features, required);
      const signature = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, device.keys.privateKey,
        Buffer.concat([Buffer.from("ovis-relay-auth/1"), Buffer.from(greeting.nonce, "base64url"),
          Buffer.from(options.serverId ?? "0123456789abcdef0123456789abcdef")]))).toString("base64url");
      mux.sendSession({ type: FrameType.AUTH, flags: 0, stream_id: 0,
        payload: { scheme: "device-key", device_id: device.id, signature } });
      return (await bounded(beforeClose(authenticated.promise))).payload;
    },
    async pair(code: string, publicKey: string) {
      await this.hello();
      mux.sendSession({ type: FrameType.PAIR, flags: 0, stream_id: 0, payload: { code, label: "New phone", public_key: publicKey } });
      return (await bounded(beforeClose(authenticated.promise))).payload;
    },
    async flush() {
      let budget = 10_000;
      do {
        if (--budget === 0) throw new Error("Relay senders did not quiesce");
        await bounded(Promise.all([mux.flush(), session.mux.flush()]));
      } while (!mux.senderIdle || !session.mux.senderIdle);
    },
    open(target: string, init: Partial<Omit<HttpRequest, "target" | "device_id">> = {}) {
      const stream = mux.openHttp({ target, method: "GET", headers: [], body: "none", ...init });
      const response = deferred<Response>();
      stream.onHeaders = ({ status, headers }) => {
        if (status >= 200) response.resolve(new Response(stream.noBody ? null : stream.body, { status, headers: headers.map(([k, v]) => [k, v]) }));
      };
      stream.onDispose = (error) => { if (error) response.reject(error); };
      return { stream, response: bounded(response.promise) };
    },
    openSocket(target = "/ws") {
      const stream = mux.openWs({ target, headers: [], protocols: [] });
      const opened = deferred<void>();
      const closed = deferred<{ code: number; reason: string; clean: boolean }>();
      const messages: ServerMessage[] = [];
      const listeners = new Set<(message: ServerMessage) => void>();
      stream.onAccept = () => opened.resolve();
      stream.onClose = (event) => { closed.resolve(event); opened.reject(new Error(`Socket closed: ${event.code}`)); };
      stream.onMessage = (raw) => {
        const message: ServerMessage = JSON.parse(String(raw));
        messages.push(message);
        for (const listener of listeners) listener(message);
      };
      return {
        stream, opened: bounded(opened.promise), closed: closed.promise, messages, listeners,
        send(message: ClientMessage) { stream.send(JSON.stringify(message)); },
        async until(check: (message: ServerMessage) => boolean) {
          const previous = messages.find(check);
          if (previous) return previous;
          const found = deferred<ServerMessage>();
          const listener = (message: ServerMessage) => { if (check(message)) found.resolve(message); };
          listeners.add(listener);
          try {
            return await bounded(Promise.race([found.promise, closed.promise.then((event) => {
              throw new Error(`Socket closed before message: ${event.code}`);
            })]));
          } finally { listeners.delete(listener); }
        },
      };
    },
    stop() { clientTransport.close(); },
  };
}
