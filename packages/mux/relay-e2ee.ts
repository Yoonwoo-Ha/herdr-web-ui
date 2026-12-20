import {
  openClientSecureChannel as openClient, openDaemonSecureChannel as openDaemon,
  PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, PROTECTED_RECORD_FAILED_CLOSE_CODE,
} from "../crypto/vendor/paseo-e2ee/e2ee.ts";
import type {
  ClientSecureChannelOptions as ClientOptions, DaemonSecureChannelOptions as DaemonOptions, Transport,
  TransportMessage,
} from "../crypto/vendor/paseo-e2ee/e2ee.ts";
import { protectedRecordByteLength } from "../crypto/vendor/paseo-e2ee/protected-records.ts";
import { importPublicKey as importKey } from "../crypto/vendor/paseo-e2ee/e2ee.ts";
import type { SecureChannel as Channel } from "../crypto/vendor/paseo-e2ee/e2ee.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { toBase64Url } from "../crypto/base64url.ts";
import { MAX_FRAME_BYTES } from "./relay-mux.ts";
import type { ResumeTrafficKeys } from "../crypto/resume-keys.ts";

export type ClientSecureChannelOptions = Omit<ClientOptions, "minimumMode">;
export type DaemonSecureChannelOptions = Omit<DaemonOptions, "minimumMode" | "hybrid"> & {
  /**
   * The suites this PC accepts, strongest first (apps/host/relay/suites.ts): read once per connection, as its hello
   * arrives, and that one reading decides whether suite 2 is answered and is what `acceptedSuites` returns. [1] without it.
   */
  readonly suites?: () => readonly number[];
};

export const MAX_CARRIER_BINARY_BYTES = protectedRecordByteLength(MAX_FRAME_BYTES);
export const MAX_CARRIER_TEXT_BYTES = 4 * Math.ceil(MAX_CARRIER_BINARY_BYTES / 3);
export const MAX_PRE_OPEN_SENDS = 200;
export const MAX_PRE_OPEN_SEND_BYTES = 1 << 20;
export const MAX_HANDSHAKE_INBOUND_MESSAGES = 256;
export const MAX_HANDSHAKE_INBOUND_BYTES = 2 << 20;
export const MAX_HANDSHAKE_INBOUND_BYTES_TOTAL = 16 << 20;
/** Charged per queued message on top of its data, so empty messages cannot escape the byte budgets. */
export const HANDSHAKE_MESSAGE_OVERHEAD_BYTES = 64;
const DAEMON_RECORD_FAILURE_CLOSE_CODE = 1011;

let handshakeInboundBytes = 0;

const BINDING_DOMAIN = utf8ToBytes("ovis-relay-channel-binding/1");
const HYBRID_BINDING_DOMAIN = utf8ToBytes("ovis-relay-channel-binding/2");
const CLASSICAL_SUITES: readonly number[] = [1];

/**
 * The two Noise handshake messages one end of a channel sent and accepted, as the carrier saw them.
 * Both ends of one handshake hold the same pair; a relay that runs a handshake of its own with each
 * end (with its own key toward the phone) leaves each end a different pair, since it cannot make
 * the PC's first message's DH with the PC's secret key.
 */
interface HandshakeRecord {
  hello?: string;
  /** the hello's exact bytes, taken once as it passed the wrapper, before anything parsed it: what `helloDigest` hashes */
  helloBytes?: Uint8Array | undefined;
  ready?: string | undefined;
  /** the client's latest inbound handshake text: the ready the vendor accepts is the one that opens it */
  latest?: string;
  /** a PC's one reading of the suites it accepts, taken as the hello arrived */
  suites?: readonly number[];
}
const bindings = new WeakMap<Channel, { record: HandshakeRecord; serverPublicKey: Uint8Array }>();

const carrierText = (data: string | ArrayBuffer): string => typeof data === "string" ? data : new TextDecoder().decode(data);

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The exact bytes of a text message taken as a hello: a string's UTF-8 encoding, or the bytes a text message arrived
 * as. Undefined for byte-backed text that starts with a byte order mark or is not UTF-8: `carrierText` would strip or
 * repair it into the string of another hello, and nothing here strips or repairs.
 */
function helloBytes(data: string | ArrayBuffer): Uint8Array | undefined {
  if (typeof data === "string") return utf8ToBytes(data);
  const bytes = new Uint8Array(data.slice(0));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return;
  try { strictUtf8.decode(bytes); } catch { return; }
  return bytes;
}

/** The protected Noise message of a hello or ready envelope (shared/vendor/paseo-e2ee/secure-channel.ts). */
function handshakeMessage(text: string | undefined): Uint8Array | undefined {
  if (text === undefined) return;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || !("protected" in value)) return;
    const envelope = value.protected;
    if (typeof envelope !== "object" || envelope === null || !("message" in envelope) || typeof envelope.message !== "string") return;
    return Uint8Array.from(atob(envelope.message), (c) => c.charCodeAt(0));
  } catch { return; }
}

const lengthPrefixed = (bytes: Uint8Array): Uint8Array => {
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length);
  out.set(bytes, 4);
  return out;
};

/**
 * 32 bytes both ends of one protected handshake agree on and nobody else can make them share. Suite 1: SHA-256 over a
 * domain, the PC's static key and the two handshake messages, unchanged so an older peer agrees. Suite 2: SHA-256 over
 * another domain, the PC's static key and the handshake hash, which covers both messages and the prologue. The pairing
 * by comparing digits (shared/relay-pair-sas.ts) is bound to it.
 */
export function channelBinding(channel: Channel): Uint8Array | undefined {
  const entry = bindings.get(channel);
  if (!entry || !channel.isOpen() || channel.securityMode() !== "protected") return;
  if (channel.suite() === 2) {
    const hash = channel.handshakeHash();
    return hash && sha256(concatBytes(HYBRID_BINDING_DOMAIN, entry.serverPublicKey, hash));
  }
  const hello = handshakeMessage(entry.record.hello);
  const ready = handshakeMessage(entry.record.ready);
  if (!hello || !ready) return;
  return sha256(concatBytes(BINDING_DOMAIN, entry.serverPublicKey, lengthPrefixed(hello), lengthPrefixed(ready)));
}

/**
 * base64url(SHA-256(hello bytes)), 43 characters: the digest of the one hello this end sent (a client) or accepted and
 * answered (a PC) on this channel, over the bytes captured before parsing. A PC states it in its final WELCOME and the
 * client compares it with its own, so a hello changed on the way shows inside the channel.
 */
export function helloDigest(channel: Channel): string | undefined {
  const bytes = bindings.get(channel)?.record.helloBytes;
  return bytes && toBase64Url(sha256(bytes));
}

/** The suites a PC's channel accepted, read once as its hello arrived: what the suite record it sends must list. */
export function acceptedSuites(channel: Channel): readonly number[] {
  return bindings.get(channel)?.record.suites ?? CLASSICAL_SUITES;
}

interface CarrierGuard {
  readonly transport: Transport;
  readonly endHandshake: () => void;
  readonly isClosed: () => boolean;
  /**
   * The channel over this carrier, once it exists: a refused message closes the carrier through it, so its cipher
   * states are cleared before the real socket closes.
   */
  readonly bind: (channel: { close(code?: number, reason?: string): void }) => void;
}

/**
 * Sits between the carrier and the vendored channel, which decodes and allocates a whole
 * message before any mux limit applies: an oversized message closes the carrier undecoded.
 * With `budget`, messages that arrive before the handshake completes count against the
 * per-connection and process-wide handshake limits, and the carrier closes past them.
 */
function guardCarrier(real: Transport, closeCode: () => number, budget: boolean,
  record: (direction: "in" | "out", data: string | ArrayBuffer) => boolean): CarrierGuard {
  let closed = false;
  const closing = Promise.withResolvers<never>();
  closing.promise.catch(() => {});
  let counting = budget;
  let messages = 0;
  let bytes = 0;
  const endHandshake = () => {
    if (!counting) return;
    counting = false;
    handshakeInboundBytes -= bytes;
  };
  const markClosed = () => {
    endHandshake();
    closed = true;
    closing.reject(new Error("Carrier closed"));
  };
  let owner: { close(code?: number, reason?: string): void } | undefined;
  const refuse = (code: number, reason: string) => {
    if (closed) return;
    // the channel clears its keys and then closes this guard's transport, which closes the real one
    if (owner) { owner.close(code, reason); return; }
    markClosed();
    real.close(code, reason);
  };
  const transport: Transport = {
    // Only a handshake send needs the race; afterwards each send would keep a reaction until close.
    send: (data) => { record("out", data); return sendGuarded(data); },
    close: (code, reason) => {
      markClosed();
      real.close(code, reason);
    },
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  const sendGuarded = (data: string | ArrayBuffer) => closed ? Promise.reject(new Error("Carrier closed"))
      : counting ? Promise.race([new Promise<void>((resolve) => resolve(real.send(data))), closing.promise])
      : real.send(data);
  real.onmessage = (message: TransportMessage) => {
    if (closed) return;
    const { data, isBinary } = message;
    const size = typeof data === "string" ? data.length : data.byteLength;
    // The vendor reads a text frame as base64 even when its data arrives as an ArrayBuffer.
    if (isBinary ? size > MAX_CARRIER_BINARY_BYTES
      : size > MAX_CARRIER_TEXT_BYTES || base64Bytes(data) > MAX_CARRIER_BINARY_BYTES) {
      refuse(closeCode(), "Carrier message too large");
      return;
    }
    // taken before the vendor parses it; a hello whose bytes cannot be kept as they came is refused as broken
    if (!isBinary && !record("in", data)) {
      refuse(closeCode(), "Invalid hello message");
      return;
    }
    if (counting) {
      const charge = (typeof data === "string" ? new TextEncoder().encode(data).byteLength : size)
        + HANDSHAKE_MESSAGE_OVERHEAD_BYTES;
      messages += 1;
      bytes += charge;
      handshakeInboundBytes += charge;
      if (messages > MAX_HANDSHAKE_INBOUND_MESSAGES || bytes > MAX_HANDSHAKE_INBOUND_BYTES
        || handshakeInboundBytes > MAX_HANDSHAKE_INBOUND_BYTES_TOTAL) {
        refuse(PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, "Too much handshake traffic");
        return;
      }
    }
    return transport.onmessage?.(message);
  };
  real.onclose = (code, reason) => {
    markClosed();
    transport.onclose?.(code, reason);
  };
  real.onerror = (error) => transport.onerror?.(error);
  return { transport, endHandshake, isClosed: () => closed, bind: (channel) => { owner = channel; } };
}

function base64Bytes(text: string | ArrayBuffer): number {
  const length = typeof text === "string" ? text.length : text.byteLength;
  const code = typeof text === "string" ? (at: number) => text.charCodeAt(at) : (at: number) => new Uint8Array(text, at, 1)[0];
  const padding = length > 0 && code(length - 1) === 61 ? (length > 1 && code(length - 2) === 61 ? 2 : 1) : 0;
  return Math.floor((length - padding) * 3 / 4);
}

const byteLength = (data: string | ArrayBuffer, limit: number) =>
  typeof data !== "string" ? data.byteLength
    : data.length > limit ? data.length : new TextEncoder().encode(data).byteLength;

export async function openClientSecureChannel(transport: Transport, options: ClientSecureChannelOptions) {
  // Never put application sends into the vendor's separate pre-open queue: it can
  // be overtaken by onopen sends. One chain waits for the handshake, then sends all.
  const ready = Promise.withResolvers<void>();
  let handshaking = true;
  let pending = 0;
  let pendingBytes = 0;
  let closeError: Error | undefined;
  const outstanding = new Set<(error: Error) => void>();
  const rejectSends = () => {
    closeError ??= new Error("Secure channel closed");
    ready.resolve();
    for (const reject of outstanding) reject(closeError);
    outstanding.clear();
  };
  const record: HandshakeRecord = {};
  const guard = guardCarrier(transport,
    () => handshaking ? PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE : PROTECTED_RECORD_FAILED_CLOSE_CODE, false,
    (direction, data) => {
      if (!handshaking || typeof data !== "string" && !(data instanceof ArrayBuffer)) return true;
      if (direction === "in") record.latest = carrierText(data);
      else if (record.hello === undefined) {
        record.hello = carrierText(data);
        record.helloBytes = helloBytes(data);
      }
      return true;
    });
  const channel = await openClient(guard.transport, {
    ...options, minimumMode: "protected",
    events: {
      ...options.events,
      onopen: () => {
        handshaking = false;
        record.ready = record.latest;
        ready.resolve();
        options.events?.onopen?.();
      },
      onclose: (code, reason) => {
        handshaking = false;
        rejectSends();
        options.events?.onclose?.(code, reason);
      },
    },
  });
  guard.bind(channel);
  bindings.set(channel, { record, serverPublicKey: importKey(options.daemonPublicKeyB64) });
  channel.onClose(rejectSends);
  const send = channel.send.bind(channel);
  let chain = ready.promise;
  channel.send = (data) => {
    if (closeError) return Promise.reject(closeError);
    if (handshaking) {
      if (pending >= MAX_PRE_OPEN_SENDS) return Promise.reject(new RangeError("Too many pre-open sends"));
      const size = byteLength(data, MAX_PRE_OPEN_SEND_BYTES);
      if (pendingBytes + size > MAX_PRE_OPEN_SEND_BYTES) return Promise.reject(new RangeError("Too many pre-open bytes"));
      pending += 1;
      pendingBytes += size;
    }
    const result = Promise.withResolvers<void>();
    outstanding.add(result.reject);
    chain = chain.then(() => {
      if (closeError) throw closeError;
      return send(data);
    });
    void chain.then(() => {
      outstanding.delete(result.reject);
      result.resolve();
    }, (error: unknown) => {
      outstanding.delete(result.reject);
      result.reject(error);
    });
    return result.promise;
  };
  return channel;
}

export function openDaemonSecureChannel(transport: Transport, options: DaemonSecureChannelOptions) {
  let handshaking = true;
  // the daemon answers the first message it gets, which must be the hello, with its first send
  const record: HandshakeRecord = {};
  const guard = guardCarrier(transport,
    () => handshaking ? PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE : DAEMON_RECORD_FAILURE_CLOSE_CODE, true,
    (direction, data) => {
      if (typeof data !== "string" && !(data instanceof ArrayBuffer)) return true;
      if (direction === "out") { record.ready ??= carrierText(data); return true; }
      // byte-backed text is held to the hello's rule every time: the vendor tells a repeated hello by its decoded text,
      // which a default decoder could make equal to the first one
      if (record.hello !== undefined && typeof data === "string") return true;
      const bytes = helloBytes(data);
      if (!bytes) return false;
      if (record.hello === undefined) {
        record.hello = carrierText(data);
        record.helloBytes = bytes;
        record.suites = options.suites?.() ?? CLASSICAL_SUITES;
      }
      return true;
    });
  const { suites: _suites, ...vendorOptions } = options;
  const opening = openDaemon(guard.transport, {
    ...vendorOptions, minimumMode: "protected", hybrid: () => (record.suites ?? CLASSICAL_SUITES).includes(2),
    events: {
      ...options.events,
      // The vendor may finish a handshake whose carrier already closed; that channel never opens.
      onopen: () => {
        handshaking = false;
        guard.endHandshake();
        if (!guard.isClosed()) options.events?.onopen?.();
      },
      // The vendor replays its queued messages right after onopen, past the guard.
      onmessage: (data) => {
        if (!guard.isClosed()) options.events?.onmessage?.(data);
      },
    },
  });
  // A refused handshake keeps counting until its carrier closes: the vendor may still queue.
  return opening.then((channel) => {
    if (guard.isClosed()) throw new Error("Connection closed during handshake");
    guard.bind(channel);
    bindings.set(channel, { record, serverPublicKey: options.daemonKeyPair.publicKey });
    return channel;
  });
}

/**
 * Why this end ends one of its carriers itself (a deadline, a full room, a stop, the relay's notice, a dropped send, a
 * failed socket). It reaches the carrier's owner through the transport's `onerror`: the channel of its handshake, or
 * the resume table for a resumed carrier, which takes the carrier out of what it holds, clears its keys and then closes
 * its socket with this code and reason.
 */
export class CarrierRetired extends Error {
  constructor(readonly code: number | undefined, readonly reason: string) {
    super(reason);
    this.name = "CarrierRetired";
  }
}

/**
 * The one way this end ends a carrier itself: its owner first, then the socket, which the owner's close has normally
 * reached already and which closes here only for a carrier no owner holds yet (a handshake under way).
 */
export function retireCarrier(transport: Transport, closeSocket: (code?: number, reason?: string) => void,
  code: number | undefined, reason: string): void {
  transport.onerror?.(new CarrierRetired(code, reason));
  closeSocket(code, reason);
}

/** The close an owner gives a carrier on `error`: a retirement's own code and reason, or `code` and `reason`. */
export function retiredClose(error: unknown, code: number, reason: string): [number | undefined, string] {
  return error instanceof CarrierRetired ? [error.code, error.reason] : [code, reason];
}

/** The longest first message read as an `e2ee_resume`: a request is about 250 bytes. */
const RESUME_REQUEST_BYTES = 1024;

function resumeRequestText(message: TransportMessage): string | undefined {
  if (message.isBinary) return;
  const size = typeof message.data === "string" ? message.data.length : message.data.byteLength;
  if (size > RESUME_REQUEST_BYTES) return;
  const text = carrierText(message.data);
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && "type" in value && value.type === "e2ee_resume" ? text : undefined;
  } catch { return; }
}

/**
 * The PC's side of a new carrier: its first message decides. An `e2ee_resume` goes to `onResume`, which takes the
 * carrier, and the promise resolves with null; anything else goes to the protected hello handler as before.
 */
export function openDaemonCarrier(transport: Transport,
  options: DaemonSecureChannelOptions & { readonly onResume?: (text: string) => void }): Promise<Channel | null> {
  const { onResume, onResumeKey, ...rest } = options;
  // the split's resume key stays here until the channel is handed over: a handshake that fails after the split zeroes it
  let exported: Uint8Array | undefined;
  const zeroKey = (): void => {
    exported?.fill(0);
    exported = undefined;
  };
  const daemon: DaemonSecureChannelOptions = onResumeKey ? { ...rest, onResumeKey: (key) => { exported = key; } } : rest;
  // the vendor's handoff rule, at the real handoff: the hook owns the key once it returns, and returns nothing
  const handOver = (channel: Channel | null): Channel | null => {
    const key = exported;
    exported = undefined;
    if (!key || !channel || !onResumeKey) {
      key?.fill(0);
      return channel;
    }
    let returned: unknown;
    try {
      returned = onResumeKey(key);
      if (returned !== undefined) throw new TypeError("onResumeKey must take the key synchronously and return nothing");
    } catch (error) {
      // the hook did not take the key: it is zeroed, and the channel no caller will hold closes, its keys cleared first
      key.fill(0);
      try {
        channel.close();
      } catch {
        // the socket may be closing already; the hook's failure is the one this open reports
      }
      // An async hook's promise is never awaited. Only now, with all three keys gone, is it observed (its own `then` is
      // the hook's code), in this same turn so its rejection is not left unhandled.
      if (returned !== undefined) {
        try {
          void Promise.resolve(returned).catch(() => undefined);
        } catch {
          // a value whose promise machinery throws is refused all the same; the handoff failure is the one reported
        }
      }
      throw error;
    }
    return channel;
  };
  const wipe = (error: unknown): never => {
    zeroKey();
    throw error;
  };
  // The opener's end of the carrier. Every close the opener asks for before the channel is handed over ends this open,
  // so the resume key nobody took is zeroed before the socket is: after the handover there is none left to zero.
  const hello: Transport = {
    send: (data) => transport.send(data),
    close: (code, reason) => {
      zeroKey();
      transport.close(code, reason);
    },
    onmessage: null, onclose: null, onerror: null,
  };
  let first = true;
  let resumed = false;
  const taken = Promise.withResolvers<null>();
  transport.onmessage = (message) => {
    if (resumed) return;
    if (first && onResume) {
      first = false;
      const text = resumeRequestText(message);
      if (text !== undefined) {
        resumed = true;
        // the hello handler never saw a byte: told the carrier is not its own, it lets go
        hello.onclose?.(4000, "resumed");
        // the carrier is the hook's once it returns; a hook that throws fails this open, never the carrier's message
        try {
          onResume(text);
        } catch (error) {
          taken.reject(error);
          return;
        }
        taken.resolve(null);
        return;
      }
    }
    return hello.onmessage?.(message);
  };
  transport.onclose = (code, reason) => { if (!resumed) hello.onclose?.(code, reason); };
  transport.onerror = (error) => { if (!resumed) hello.onerror?.(error); };
  // a resumed carrier settles as its hook did, whichever of the two the race reads first
  const opening = openDaemonSecureChannel(hello, daemon).catch((error: unknown) => {
    if (resumed) return taken.promise;
    throw error;
  });
  return Promise.race([opening, taken.promise]).then(handOver, wipe);
}

/**
 * A protected channel from the two keys of a resume, open at once on `transport`, behind the same size guard as a
 * channel from a handshake. A text message on it goes to `onText` and never reaches the record parser: the repeats of
 * a request or an answer that a resumed carrier may see. `binaryCiphertext` is what every client that offers resume
 * asks for and every PC selects (the vendor's protected hello).
 */
export function openKeyedChannel(transport: Transport, options: {
  readonly role: "client" | "daemon";
  /** The resume's key handle: opened once here, its keys move into the channel's cipher states. */
  readonly keys: ResumeTrafficKeys;
  readonly events: NonNullable<ClientSecureChannelOptions["events"]>;
  readonly onText: (text: string) => void;
}): Channel {
  const closeCode = options.role === "client" ? PROTECTED_RECORD_FAILED_CLOSE_CODE : DAEMON_RECORD_FAILURE_CLOSE_CODE;
  const guard = guardCarrier(transport, () => closeCode, false, () => true);
  const records: Transport = {
    send: (data) => guard.transport.send(data), close: (code, reason) => guard.transport.close(code, reason),
    onmessage: null, onclose: null, onerror: null,
  };
  guard.transport.onmessage = (message) => {
    if (!message.isBinary) { options.onText(carrierText(message.data)); return; }
    return records.onmessage?.(message);
  };
  guard.transport.onclose = (code, reason) => records.onclose?.(code, reason);
  guard.transport.onerror = (error) => records.onerror?.(error);
  const channel = options.keys.open(records, { role: options.role, binaryCiphertext: true, events: options.events });
  guard.bind(channel);
  return channel;
}

export {
  generateKeyPair, exportPublicKey, importPublicKey, exportSecretKey, importSecretKey,
  SecureChannelRejectedError, PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE,
  PROTECTED_MODE_REQUIRED_CLOSE_CODE, PROTECTED_MODE_REQUIRED_CLOSE_REASON,
  PROTECTED_RECORD_FAILED_CLOSE_CODE,
} from "../crypto/vendor/paseo-e2ee/e2ee.ts";
export type {
  SecureChannel,
  SecureChannelEvents, SecurityMode, Transport, TransportMessage, KeyPair, SharedKey,
} from "../crypto/vendor/paseo-e2ee/e2ee.ts";
