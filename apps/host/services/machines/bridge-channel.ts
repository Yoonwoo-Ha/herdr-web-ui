/**
 * The protected channel to a PC's bridge over SSH (MachineManager.tunnel). Every connection the app makes to the bridge is
 * a Noise NK handshake with the bridge's static key, which the app reads from the bridge's registration over the SSH
 * session it already authenticated (bridge.ts BridgeDescriptor `bridge_key`), then the connection's bytes, the bridge
 * token's request included, as protected records. Whatever answers the app's end of the SSH forward without that key, a
 * program that took the port first among them, can at most carry records it cannot read; one that answers itself fails
 * the handshake. The records run over plain TCP, so Windows' own OpenSSH, which says nothing of its forwards, is enough.
 *
 * The bridge carries each connection to a listener its server binds for the channel alone (index.ts), whose requests
 * only a bearer token admits. The app reaches the channel through a listener of its own on 127.0.0.1 (bridgeAdapter),
 * bound before anyone is told of it; a caller gets in there only with that adapter's own secret, which the adapter
 * replaces with the bridge's token inside the channel. HTTP and WebSocket run through both ends otherwise unchanged.
 */
import type { Socket } from "bun";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { openClientSecureChannel, openDaemonSecureChannel } from "../../../../packages/mux/relay-e2ee.ts";
import { exportPublicKey, generateKeyPair, type KeyPair, type SecureChannel, type Transport } from "../../../../packages/crypto/vendor/paseo-e2ee/e2ee.ts";
import { type ChannelHandlers, SpareChannels } from "./spare-channels.ts";

/** the plaintext one record carries: under the relay carrier's record cap (packages/mux/relay-e2ee.ts MAX_CARRIER_BINARY_BYTES) */
const RECORD_BYTES = 16_000;
/** the largest frame the transport takes: a record, or a handshake message (suite 2's hello is under 4 KiB in base64) */
const MAX_FRAME_BYTES = 64 * 1024;
/** bytes queued on one side of a pipe, its socket's backlog and what is on its way into it, past which its feeder is paused */
const HIGH_WATER = 1024 * 1024;
/** where a paused feeder is let go again */
const LOW_WATER = HIGH_WATER / 4;
/**
 * The byte limits, read at each use (a test lowers them to reach them with little data):
 * - `held`: what one connection may hold before its channel opens (adapter) or its bridge is reached (bridge), its first
 *   request's head and body included. Neither reads on meanwhile, so this is only ever a chunk or so; past it, closed.
 * - `total`: every byte this process's channels hold, all connections together: what waits in a socket's queue, what
 *   waits to be encrypted into the channel, what is held before a channel opens, a request head being read. A connection
 *   that would take the total past it is closed.
 */
export const channelLimits = { held: 1024 * 1024, total: 64 * 1024 * 1024 };
let queuedTotal = 0;
/** what this process's channels hold right now, all connections together */
export function channelQueuedBytes(): number { return queuedTotal; }
/** takes `bytes` from the process's total; false, and nothing taken, where that would go past it */
function charge(bytes: number): boolean {
  if (queuedTotal + bytes > channelLimits.total) return false;
  queuedTotal += bytes;
  return true;
}
function refund(bytes: number): void { queuedTotal -= bytes; }
const TEXT = 0, BINARY = 1;
/**
 * The bridge channel's own Noise prologue: it binds each handshake to this use, so a bridge channel's handshake never
 * completes another Noise exchange of this app's (the relay's) nor one of those completes it
 */
export const BRIDGE_PROLOGUE = new TextEncoder().encode("ovis-bridge-channel/1");
/** the longest request head the adapter reads before it decides on a caller */
export const HEAD_BYTES = 32 * 1024;

/** A bridge's channel key: its public half as its registration names it, the pair only the bridge holds. */
export function newBridgeKey(): { keyPair: KeyPair; publicKey: string } {
  const keyPair = generateKeyPair();
  return { keyPair, publicKey: exportPublicKey(keyPair.publicKey) };
}

/**
 * Writes in order to a Bun socket, holding what it could not take until it drains: within the process's total, past which
 * `overflow` ends its connection. `onLow` hears when what it holds falls back to LOW_WATER.
 */
export class Writer {
  /** each chunk in a buffer of its own (owned), counted whole until all of it is written; `at`: how much of it is */
  private queue: { bytes: Uint8Array; at: number }[] = [];
  private queued = 0;
  private ending = false;
  onLow: (() => void) | undefined;
  constructor(private readonly socket: Socket<unknown>, private readonly overflow: () => void) {}
  get backlog(): number { return this.queued; }
  write(bytes: Uint8Array): void {
    if (this.queue.length === 0) {
      const written = Math.max(this.socket.write(bytes), 0);
      if (written === bytes.byteLength) return;
      bytes = bytes.subarray(written);
    }
    const kept = owned(bytes);
    if (!charge(kept.byteLength)) { this.overflow(); return; }
    this.queue.push({ bytes: kept, at: 0 });
    this.queued += kept.byteLength;
  }
  drain(): void {
    while (this.queue.length) {
      const head = this.queue[0]!;
      const written = Math.max(this.socket.write(head.bytes.subarray(head.at)), 0);
      this.queued -= written;
      head.at += written;
      if (head.at < head.bytes.byteLength) return;
      this.queue.shift();
      refund(head.bytes.byteLength);
    }
    if (this.ending) this.socket.end();
    if (this.queued <= LOW_WATER) this.onLow?.();
  }
  end(): void {
    this.ending = true;
    if (this.queue.length === 0) this.socket.end();
  }
  /** its connection ended: what it held is let go */
  discard(): void {
    for (const { bytes } of this.queue) refund(bytes.byteLength);
    this.queued = 0;
    this.queue = [];
  }
}

/**
 * `bytes` in a buffer of their own: a part of a larger buffer (a socket's chunk, what follows a head in it) is copied, so
 * what is held keeps alive exactly the bytes counted for it, not the whole buffer behind them.
 */
function owned(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : new Uint8Array(bytes);
}

/** The secure channel's transport over one TCP connection: each message a frame of u32 length, a kind byte and its bytes. */
class FramedTransport implements Transport {
  onmessage: Transport["onmessage"] = null;
  onclose: Transport["onclose"] = null;
  onerror: Transport["onerror"] = null;
  private buffered = new Uint8Array(0);
  private closed = false;
  /** whether the other end sent anything at all */
  answered = false;
  readonly writer: Writer;
  constructor(private readonly socket: Socket<unknown>) { this.writer = new Writer(socket, () => this.fail()); }
  pauseReading(): void { this.socket.pause(); }
  resumeReading(): void { this.socket.resume(); }
  send(data: string | ArrayBuffer): void {
    if (this.closed) return;
    const payload = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
    const frame = new Uint8Array(5 + payload.byteLength);
    new DataView(frame.buffer).setUint32(0, payload.byteLength + 1);
    frame[4] = typeof data === "string" ? TEXT : BINARY;
    frame.set(payload, 5);
    this.writer.write(frame);
  }
  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this.dropPartial();
    this.writer.end();
    this.onclose?.(code, reason);
  }
  /**
   * The socket's bytes; a frame past the cap or of an unknown kind ends the connection. What is left of a frame not yet
   * whole is held within the process's total (charge), and let go when the frame is taken, refused, or the connection ends.
   */
  feed(chunk: Uint8Array): void {
    if (this.closed) return;
    if (chunk.byteLength > 0) this.answered = true;
    const joined = new Uint8Array(this.buffered.byteLength + chunk.byteLength);
    joined.set(this.buffered);
    joined.set(chunk, this.buffered.byteLength);
    this.dropPartial();
    let at = 0;
    while (joined.byteLength - at >= 4) {
      const length = new DataView(joined.buffer, joined.byteOffset + at, 4).getUint32(0);
      if (length < 1 || length > MAX_FRAME_BYTES + 1) { this.fail(); return; }
      if (joined.byteLength - at - 4 < length) break;
      const kind = joined[at + 4];
      const payload = joined.slice(at + 5, at + 4 + length);
      at += 4 + length;
      if (kind === TEXT) this.onmessage?.({ data: new TextDecoder().decode(payload), isBinary: false });
      else if (kind === BINARY) this.onmessage?.({ data: payload.buffer, isBinary: true });
      else { this.fail(); return; }
      if (this.closed) return;
    }
    const partial = joined.slice(at);
    if (!charge(partial.byteLength)) { this.fail(); return; }
    this.buffered = partial;
  }
  /** what is held of a frame not yet whole, let go */
  private dropPartial(): void {
    refund(this.buffered.byteLength);
    this.buffered = new Uint8Array(0);
  }
  ended(): void {
    this.dropPartial();
    this.writer.discard();
    if (this.closed) return;
    this.closed = true;
    this.onclose?.(1006, "connection closed");
  }
  private fail(): void {
    if (this.closed) return;
    this.closed = true;
    this.dropPartial();
    this.writer.discard();
    this.socket.terminate();
    this.onclose?.(1002, "malformed frame");
  }
}

/**
 * Carries one connection's bytes both ways through an open channel over `transport`: the channel's messages to `peer`, the
 * peer's bytes into the channel in records. Each side is held to HIGH_WATER by its socket's real backlog: a peer that reads
 * slowly pauses the reading of the channel's connection, a channel that cannot send fast enough pauses the peer. Either
 * end's close ends the other.
 */
class ChannelPipe {
  private pending = 0;
  private peerPaused = false;
  private readingPaused = false;
  private ended = false;
  private closing = false;
  readonly toPeer: Writer;
  constructor(private readonly channel: SecureChannel, private readonly peer: Socket<unknown>, private readonly transport: FramedTransport) {
    this.toPeer = new Writer(peer, () => this.close());
    this.toPeer.onLow = () => { if (this.readingPaused) { this.readingPaused = false; transport.resumeReading(); } };
    transport.writer.onLow = () => this.letPeerGo();
  }
  fromChannel(data: string | ArrayBuffer | Uint8Array): void {
    if (this.ended) return;
    this.toPeer.write(typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data));
    if (this.toPeer.backlog > HIGH_WATER && !this.readingPaused) { this.readingPaused = true; this.transport.pauseReading(); }
  }
  fromPeer(chunk: Uint8Array): void {
    if (this.ended) return;
    for (let at = 0; at < chunk.byteLength; at += RECORD_BYTES) {
      // a copy: a socket's chunk may be a view into a larger buffer the socket reuses
      const record = new Uint8Array(chunk.subarray(at, at + RECORD_BYTES));
      // what waits to be encrypted counts toward the process's total until the channel has taken it
      if (!charge(record.byteLength)) { this.close(); return; }
      this.pending += record.byteLength;
      void this.channel.send(record.buffer).then(() => this.settle(record.byteLength), () => { this.pending -= record.byteLength; refund(record.byteLength); this.close(); });
    }
    if (this.transport.writer.backlog + this.pending > HIGH_WATER && !this.peerPaused) { this.peerPaused = true; this.peer.pause(); }
  }
  private letPeerGo(): void {
    if (this.peerPaused && this.transport.writer.backlog + this.pending <= LOW_WATER) { this.peerPaused = false; this.peer.resume(); }
  }
  private settle(bytes: number): void {
    this.pending -= bytes;
    refund(bytes);
    this.letPeerGo();
    if (this.closing && this.pending === 0) this.channel.close(1000, "done");
  }
  /** the peer left: the channel goes once every record it sent is on the wire */
  peerEnded(): void {
    this.toPeer.discard();
    if (this.ended) return;
    this.ended = true;
    this.closing = true;
    if (this.pending === 0) this.channel.close(1000, "done");
  }
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.toPeer.end();
    this.channel.close(1000, "done");
  }
}

/** the transport each channel this process opened runs on, for the pipe that carries it */
const transports = new WeakMap<SecureChannel, FramedTransport>();

/** the header the bridge's end puts on the first request it carries out of a channel, with that end's secret */
export const CHANNEL_HEADER = "x-ovis-bridge-channel";

/** Whether `request` carries the channel's `secret`, which only the channel's own end puts in (serveBridgeChannel). */
export function cameThroughChannel(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get(CHANNEL_HEADER) ?? "");
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** a request head as it leaves the channel: whatever header of the channel's it brought taken out, the channel's secret put in */
function channelHead(head: Uint8Array, secret: string): Uint8Array {
  const [line, ...fields] = Buffer.from(head).toString("latin1").split("\r\n");
  const kept = fields.filter((field) => field.slice(0, Math.max(field.indexOf(":"), 0)).trim().toLowerCase() !== CHANNEL_HEADER);
  return Buffer.from(`${[line, ...kept, `${CHANNEL_HEADER}: ${secret}`].join("\r\n")}\r\n\r\n`, "latin1");
}

interface Held { held: Uint8Array[]; heldBytes: number }
interface BridgeSide extends Held { transport?: FramedTransport; pipe?: ChannelPipe; target?: Socket<unknown>; head?: Held | undefined }

/**
 * The bridge's end: a listener on the PC's 127.0.0.1 that takes the app's handshake with `keyPair` on each connection, then
 * carries its bytes to and from the bridge's own HTTP listener at `127.0.0.1:target`. With `secret`, the first request
 * head out of each channel is marked with it (CHANNEL_HEADER), whatever the caller sent there: the listener behind lets in
 * only requests that carry it (cameThroughChannel), so another program on this PC that reaches that listener directly
 * cannot pass for the channel.
 */
export function serveBridgeChannel(keyPair: KeyPair, target: number | (() => number), options: { port?: number; secret?: string } = {}): { port: number; stop(): void } {
  const listener = Bun.listen<BridgeSide>({
    hostname: "127.0.0.1", port: options.port ?? 0,
    socket: {
      open(socket) {
        socket.data = { held: [], heldBytes: 0, ...(options.secret ? { head: { held: [], heldBytes: 0 } } : {}) };
        const transport = new FramedTransport(socket as Socket<unknown>);
        socket.data.transport = transport;
        // the handshake may finish before its opener hands the channel over: the bridge is reached once both are there
        let channel: SecureChannel | undefined;
        let handshaken = false, reaching = false;
        const reach = () => {
          if (!channel || !handshaken || reaching) return;
          reaching = true;
          const opened = channel;
          void Bun.connect<{ pipe?: ChannelPipe }>({ hostname: "127.0.0.1", port: typeof target === "number" ? target : target(), socket: {
                open(inner) {
                  const pipe = new ChannelPipe(opened, inner as Socket<unknown>, transport);
                  inner.data = { pipe };
                  socket.data.pipe = pipe;
                  socket.data.target = inner as Socket<unknown>;
                  for (const held of release(socket.data)) pipe.fromChannel(held);
                  transport.resumeReading();
                },
                data(inner, chunk) { inner.data.pipe?.fromPeer(chunk); },
                drain(inner) { inner.data.pipe?.toPeer.drain(); },
                close(inner) { inner.data.pipe?.peerEnded(); },
                error(inner) { inner.data.pipe?.peerEnded(); },
              } }).catch(() => { release(socket.data); opened.close(1011, "bridge unreachable"); });
        };
        void openDaemonSecureChannel(transport, {
          daemonKeyPair: keyPair, prologue: BRIDGE_PROLOGUE,
          events: {
            // reading stops until the bridge is reached: only what was already on its way is held
            onopen: () => { handshaken = true; transport.pauseReading(); reach(); },
            onmessage: (data) => {
              let bytes: Uint8Array = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
              const head = socket.data.head;
              if (head) {
                // the first request head is read whole, within the limits, then marked as the channel's
                if (hold(head, bytes)) { release(head); socket.end(); return; }
                const joined = Buffer.concat(head.held);
                const end = headEnd(joined);
                if (headPastLimit(joined, end)) { release(head); socket.end(); return; }
                if (end < 0) return;
                release(head);
                socket.data.head = undefined;
                bytes = Buffer.concat([channelHead(joined.subarray(0, end), options.secret!), joined.subarray(end + 4)]);
              }
              const pipe = socket.data.pipe;
              if (pipe) { pipe.fromChannel(bytes); return; }
              if (hold(socket.data, bytes)) socket.end();
            },
            // the transport ends the connection itself, once the frames still queued for a slow reader are out: a raw end here
            // would cut them off
            onclose: () => { release(socket.data); if (socket.data.head) release(socket.data.head); socket.data.pipe?.close(); socket.data.target?.end(); },
          },
        }).then((opened) => { channel = opened; reach(); }, () => socket.end());
      },
      data(socket, chunk) { socket.data.transport?.feed(chunk); },
      drain(socket) { socket.data.transport?.writer.drain(); },
      close(socket) { socket.data.transport?.ended(); socket.data.target?.end(); },
      error(socket) { socket.data.transport?.ended(); socket.data.target?.end(); },
    },
  });
  return { port: listener.port, stop: () => listener.stop(true) };
}

/**
 * Why a channel to the bridge did not open. `answered`: what took the connection sent something that was no handshake with
 * the bridge's key; otherwise nothing answered at all (no listener, a forward ssh could not carry, silence).
 */
export class BridgeChannelRefused extends Error {
  constructor(readonly answered: boolean, message: string, cause?: unknown) { super(message, cause === undefined ? {} : { cause }); this.name = "BridgeChannelRefused"; }
}

interface ClientSide { transport?: FramedTransport; onTransportMessage?: (data: string | ArrayBuffer) => void }

/**
 * One channel to the bridge whose key is `bridgeKey`, through `127.0.0.1:port` (the app's end of the SSH forward): resolves
 * once the handshake with that key is done. `onMessage` takes what the bridge sends, `onClose` the end.
 */
export function openBridgeChannel(port: number, bridgeKey: string, signal: AbortSignal,
  handlers: Partial<ChannelHandlers> = {}): Promise<SecureChannel> {
  const { promise, resolve, reject } = Promise.withResolvers<SecureChannel>();
  let opened = false;
  let outer: Socket<ClientSide> | undefined;
  const answered = () => outer?.data.transport?.answered ?? false;
  const refuse = (error: BridgeChannelRefused) => { if (!opened) { opened = true; outer?.terminate(); reject(error); } };
  const aborted = () => refuse(new BridgeChannelRefused(answered(), "The bridge's protected connection did not open in time", signal.reason));
  if (signal.aborted) { aborted(); return promise; }
  signal.addEventListener("abort", aborted, { once: true });
  void Bun.connect<ClientSide>({ hostname: "127.0.0.1", port, socket: {
    open(socket) {
      socket.data = {};
      // the deadline refused this attempt while its connect was still on its way: nothing will close what opens now
      if (opened) { socket.terminate(); return; }
      outer = socket;
      const transport = new FramedTransport(socket as Socket<unknown>);
      socket.data.transport = transport;
      // as on the bridge: the channel is handed out once its opener returned it and its handshake finished, in either order
      let channel: SecureChannel | undefined;
      let handshaken = false;
      const ready = () => {
        if (!channel || !handshaken || opened) return;
        opened = true;
        signal.removeEventListener("abort", aborted);
        resolve(channel);
      };
      void openClientSecureChannel(transport, {
        daemonPublicKeyB64: bridgeKey, prologue: BRIDGE_PROLOGUE,
        events: {
          onopen: () => { handshaken = true; ready(); },
          onmessage: (data) => handlers.onMessage?.(data),
          onclose: () => {
            if (!opened) refuse(new BridgeChannelRefused(answered(), "What answered the forward gave no handshake with the bridge's key"));
            else handlers.onClose?.();
          },
        },
      }).then((made) => { channel = made; transports.set(made, transport); ready(); }, () => refuse(new BridgeChannelRefused(answered(), "What answered the forward gave no handshake with the bridge's key")));
    },
    data(socket, chunk) { socket.data.transport?.feed(chunk); },
    drain(socket) { socket.data.transport?.writer.drain(); },
    close(socket) { socket.data.transport?.ended(); },
    error(socket) { socket.data.transport?.ended(); },
  } }).catch(() => refuse(new BridgeChannelRefused(false, "Nothing answered the SSH forward")));
  return promise;
}

/**
 * A caller's first request head, if it carries the adapter's `secret`: rewritten for the bridge, with the bridge's `token` in
 * its place and, but for a WebSocket's upgrade, `connection: close`, so this connection carries that one request alone and
 * no later one goes by unread. Null for any other head.
 */
function admitted(head: Uint8Array, secret: string, token: string): Uint8Array | null {
  const lines = Buffer.from(head).toString("latin1").split("\r\n");
  const expected = Buffer.from(`Bearer ${secret}`);
  let allowed = false, upgrade = false;
  const kept = [lines[0]!];
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    const name = colon < 0 ? "" : line.slice(0, colon).trim().toLowerCase();
    const value = colon < 0 ? "" : line.slice(colon + 1).trim();
    if (name === "authorization") {
      const given = Buffer.from(value);
      allowed = given.length === expected.length && timingSafeEqual(given, expected);
      continue;
    }
    if (name === "upgrade") upgrade = true;
    if (name === "connection" || name === "keep-alive") { if (upgrade || /upgrade/i.test(value)) kept.push(line); continue; }
    kept.push(line);
  }
  if (!allowed) return null;
  kept.push(`authorization: Bearer ${token}`);
  if (!upgrade) kept.push("connection: close");
  return Buffer.from(`${kept.join("\r\n")}\r\n\r\n`, "latin1");
}

/** What the adapter does with the bridge's answer read so far (readAnswer). */
type AnswerRead =
  /** no whole head yet, and none past its limit: hold the bytes */
  | { kind: "wait" }
  /** a head past HEAD_BYTES, or one with a folded line (RFC 9112 5.2 obs-fold), which it would not rewrite safely */
  | { kind: "end" }
  /** hand `out` on; `rest`, after an interim (1xx) head, is read again for the next head, null once the final one is out */
  | { kind: "on"; out: Uint8Array; rest: Uint8Array | null };

const ANSWER_START = Buffer.from("HTTP/");

/**
 * The bridge's answer to an admitted request, as the adapter hands it to its caller: the final head ends the connection
 * (`connection: close`), as the connection carries that one request alone (admitted), so the caller sends no next request
 * on it that the adapter's close would reset. An interim head (100 Continue, 103 Early Hints) is handed on as it is and
 * the final one read after it; a WebSocket's switch (101) and what does not begin as an HTTP answer are handed on as they
 * are, with all that follows. A head is judged by where it ends, whatever parts it came in.
 */
export function readAnswer(bytes: Buffer): AnswerRead {
  const start = bytes.subarray(0, ANSWER_START.length);
  if (!ANSWER_START.subarray(0, start.length).equals(start)) return { kind: "on", out: bytes, rest: null };
  const end = headEnd(bytes);
  if (headPastLimit(bytes, end)) return { kind: "end" };
  if (end < 0) return { kind: "wait" };
  const [status, ...fields] = bytes.subarray(0, end).toString("latin1").split("\r\n");
  if (fields.some((line) => line.startsWith(" ") || line.startsWith("\t"))) return { kind: "end" };
  const code = /^HTTP\/1\.[01] (\d{3})(?: |$)/.exec(status!)?.[1];
  if (code === "101") return { kind: "on", out: bytes, rest: null };
  if (code?.startsWith("1")) return { kind: "on", out: bytes.subarray(0, end + 4), rest: bytes.subarray(end + 4) };
  const kept = fields.filter((line) => !/^(connection|keep-alive)\s*:/i.test(line));
  return { kind: "on", out: Buffer.concat([Buffer.from(`${[status, ...kept, "connection: close"].join("\r\n")}\r\n\r\n`, "latin1"), bytes.subarray(end + 4)]), rest: null };
}

/**
 * Whether a head read so far, `bytes` with its terminator at `end` (-1: none yet), is past HEAD_BYTES, by one rule whatever
 * parts it came in: a whole head by where it ends; one not yet whole only once no terminator could still start within the
 * limit (at HEAD_BYTES at the latest, its 3 bytes after it still on their way).
 */
function headPastLimit(bytes: Uint8Array, end: number): boolean {
  return end < 0 ? bytes.byteLength > HEAD_BYTES + 3 : end > HEAD_BYTES;
}

/** where `\r\n\r\n` starts in `bytes`, or -1 */
function headEnd(bytes: Uint8Array): number {
  for (let at = 0; at + 3 < bytes.length; at++) if (bytes[at] === 13 && bytes[at + 1] === 10 && bytes[at + 2] === 13 && bytes[at + 3] === 10) return at;
  return -1;
}

const refusal = (status: number, words: string) => Buffer.from(`HTTP/1.1 ${status} ${words}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`, "latin1");

interface AdapterSide { pipe?: ChannelPipe; held: Uint8Array[]; heldBytes: number; admitted: boolean; closed: boolean }

/** what a connection holds until its channel opens, counted in the process's total */
/**
 * Holds `bytes` for a connection until its channel opens, within the connection's `held` limit and the process's total;
 * otherwise, and nothing held, the limit it would pass: the caller closes the connection.
 */
export function hold(side: Held, bytes: Uint8Array): "held" | "total" | null {
  if (side.heldBytes + bytes.byteLength > channelLimits.held) return "held";
  if (!charge(bytes.byteLength)) return "total";
  side.held.push(owned(bytes));
  side.heldBytes += bytes.byteLength;
  return null;
}
/** the answer to a caller refused at a limit */
const pastLimit = (limit: "held" | "total"): [number, string] => limit === "held" ? [413, "Content Too Large"] : [503, "Service Unavailable"];
export function release(side: Held): Uint8Array[] {
  const held = side.held;
  refund(side.heldBytes);
  side.held = [];
  side.heldBytes = 0;
  return held;
}

/**
 * The app's own way into the channel: a listener on 127.0.0.1 this process binds itself (so no other program can have taken
 * its port), each connection to it carried through a channel of its own to the bridge behind `forwardPort`. A connection
 * whose first request does not carry `secret`, this adapter's own, is refused before any channel opens: another program
 * here can neither use the bridge through it nor learn the bridge's `token`, which only the adapter holds. With `spares`,
 * channels are kept open for the requests to come (spare-channels.ts).
 */
export function bridgeAdapter(forwardPort: number, bridgeKey: string, token: string, openMs: number, options: { spares?: boolean } = {}): { port: number; secret: string; stop(): void } {
  const secret = randomBytes(32).toString("hex");
  const spares = options.spares ? new SpareChannels<SecureChannel>((handlers) => {
    const abandoned = new AbortController();
    return { channel: openBridgeChannel(forwardPort, bridgeKey, abandoned.signal, handlers), cancel: () => abandoned.abort() };
  }) : null;
  const listener = Bun.listen<AdapterSide>({
    hostname: "127.0.0.1", port: 0,
    socket: {
      open(local) { local.data = { held: [], heldBytes: 0, admitted: false, closed: false }; },
      data(local, chunk) {
        const side = local.data;
        if (side.pipe) { side.pipe.fromPeer(chunk); return; }
        const refuse = (status?: [number, string]) => { side.closed = true; release(side); local.end(status ? refusal(...status) : undefined); };
        if (side.admitted) {
          // reading stops until the channel opens: only what was already on its way is held, within the limits
          if (hold(side, new Uint8Array(chunk))) refuse();
          return;
        }
        // the head being read is held too, the body bytes that came with it included, within both limits
        const past = hold(side, new Uint8Array(chunk));
        if (past) { refuse(pastLimit(past)); return; }
        const head = Buffer.concat(side.held);
        const end = headEnd(head);
        if (headPastLimit(head, end)) { refuse([431, "Request Header Fields Too Large"]); return; }
        if (end < 0) return;
        release(side);
        const rewritten = admitted(head.subarray(0, end), secret, token);
        if (!rewritten) { refuse([401, "Unauthorized"]); return; }
        side.admitted = true;
        // the head as sent on and the first body bytes that came with it, within the limits like any others
        const over = hold(side, rewritten) ?? hold(side, head.slice(end + 4));
        if (over) { refuse(pastLimit(over)); return; }
        local.pause();
        let pipe: ChannelPipe | undefined;
        // the answer's heads are read whole, within the limits like any held bytes, until its final one (readAnswer); the
        // rest as it comes
        let answerHead: Held | null = { held: [], heldBytes: 0 };
        const answered = (data: string | ArrayBuffer | Uint8Array) => {
          const head = answerHead;
          if (!head) { pipe?.fromChannel(data); return; }
          let bytes: Uint8Array = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
          for (;;) {
            if (bytes.byteLength && hold(head, bytes)) { release(head); answerHead = null; pipe?.close(); return; }
            const read = readAnswer(Buffer.concat(head.held));
            switch (read.kind) {
              case "wait": return;
              case "end": release(head); answerHead = null; pipe?.close(); return;
              case "on":
                release(head);
                pipe?.fromChannel(read.out);
                if (read.rest === null) { answerHead = null; return; }
                // an interim head is out: what came after it is read again, for the next head
                bytes = read.rest;
                break;
              default: { const unread: never = read; throw new Error(`unread answer ${JSON.stringify(unread)}`); }
            }
          }
        };
        const handlers: ChannelHandlers = {
          onMessage: answered,
          // the bridge ended before what it sent could be judged: that is handed on as it came
          onClose: () => { if (answerHead) { const held = release(answerHead); answerHead = null; if (held.length) pipe?.fromChannel(Buffer.concat(held)); } pipe?.close(); },
        };
        const carry = (channel: SecureChannel) => {
          if (side.closed) { channel.close(); return; }
          pipe = new ChannelPipe(channel, local as Socket<unknown>, transports.get(channel)!);
          side.pipe = pipe;
          const held = release(side);
          for (const bytes of held) if (bytes.length) pipe.fromPeer(bytes);
          local.resume();
        };
        // at once: nothing can end the spare between its taking and the request's first bytes
        const spare = spares?.take(handlers);
        if (spare) carry(spare);
        else void openBridgeChannel(forwardPort, bridgeKey, AbortSignal.timeout(openMs), handlers).then(carry, () => { release(side); local.end(); });
      },
      drain(local) { local.data.pipe?.toPeer.drain(); },
      close(local) { local.data.closed = true; release(local.data); local.data.pipe?.peerEnded(); },
      error(local) { local.data.closed = true; release(local.data); local.data.pipe?.peerEnded(); },
    },
  });
  return { port: listener.port, secret, stop: () => { spares?.stop(); listener.stop(true); } };
}
