// Ovis fork of getpaseo/paseo@1aef1ec6 packages/relay/src/secure-channel.ts (Apache-2.0), modified by Ovis: enableRekey() and epochs() on the channel, strict transport cipher states, a failing protected channel clears its cipher states and then closes its transport with the failure's code before its close callbacks run, the split's resume key handed to onResumeKey (or zeroed, with the split's keys, when the hook throws or returns anything), never handed over once the daemon's opener rejected, a client or daemon its hook closed stays closed, an abandoned client or daemon handshake destroyed, every client end committed (closed, handshake destroyed, retry stopped) before outside code runs, a daemon opener cancelled by a close requested through its transport, openKeyedSecureChannel() for a protected channel from given keys, a protected channel whose transport refuses its callbacks clears both states and stays closed, close() closes the transport even when a close callback throws, a keyed channel drops records undecrypted once its owner cancels it, and the hybrid suite 2 (NKhfs) beside NK: the dual offer under `ovis`, its selection and refusals, payload version 2, suite() and handshakeHash() on the channel, and handshake secrets wiped on every path, a failed construction or send included, and a `prologue` option that replaces the classical handshake's prologue on both ends; and the legacy mode removed with encrypted-channel.ts: Transport, TransportMessage and the events type live here, a hello still carries the routing `key` older peers read, and a legacy-only peer is always refused, the daemon with PROTECTED_MODE_REQUIRED_CLOSE_CODE; and hot-path allocation fixes: shared TextEncoder/TextDecoder instances, exact-fit zero-copy toArrayBuffer fast path, and ArrayBufferView support in outboundWireByteLength.
/// <reference lib="dom" />
/**
 * Endpoint security for relay-carried daemon sessions.
 *
 * This is the one entrypoint both endpoints use to secure a transport. It owns
 * the handshake, record protection, counters, retries, termination, and the
 * negotiated security mode. Relay adapters own routing and physical I/O;
 * daemon admission owns credentials and authorization.
 *
 * The one mode is "protected": conforming Noise_NK_25519_ChaChaPoly_SHA256
 * bound to the daemon's static key, with authenticated record framing.
 * Handshake messages travel byte-exact (base64) inside the existing
 * `e2ee_hello` / `e2ee_ready` JSON envelopes under `protected`.
 *
 * Ovis: upstream's "legacy" mode (the ephemeral-static box construction of
 * `encrypted-channel.ts`, with no replay protection) is removed. A peer that
 * omits `protected` (an older peer) is refused whatever `minimumMode` says,
 * and a present but invalid `protected` field fails the handshake. The hello
 * still carries a fresh X25519 public key under `key`, as older peers expect.
 *
 * Ovis: beside `protected`, a client may offer suite 2, Noise_NKhfs_25519+MLKEM768_ChaChaPoly_SHA256, under
 * `ovis` (`{ v: 2, suites, m2 }`), and a daemon that runs it answers `ovis` (`{ v: 2, suite: 2, m2 }`) instead of
 * `protected`. Its prologue binds the offered suite ids and the classical message 1 of the same hello. A well-formed
 * suite 2 offer whose handshake fails, at any step, fails the handshake: it is never answered with `protected`, and a
 * client whose suite 2 handshake failed never retries with the classical offer alone. The client closes with 4002 a
 * failure it detects itself while its carrier is open; a failure on the daemon's side closes the carrier, and reaches
 * the client as a closed transport, never as a diagnosis a relay could forge.
 *
 * See docs/relay-endpoint-security.md for the byte-level mapping.
 */

import {
  exportPublicKey,
  generateKeyPair,
  importPublicKey,
  type KeyPair,
} from "./crypto.js";
import { arrayBufferToBase64, base64ToArrayBuffer } from "./base64.js";
import {
  CipherState,
  createNoiseInitiator,
  createNoiseResponder,
  DH_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  NOISE_TAG_BYTES,
  NoiseProtocolError,
  type NoiseHandshake,
} from "./noise/index.js";
import {
  decodeProtectedRecord,
  encodeProtectedRecord,
  protectedRecordByteLength,
} from "./protected-records.js";

export interface Transport {
  send(data: string | ArrayBuffer): void | Promise<void>;
  close(code?: number, reason?: string): void;
  onmessage: ((message: TransportMessage) => void) | null;
  onclose: ((code: number, reason: string) => void) | null;
  onerror: ((error: Error) => void) | null;
}

export interface TransportMessage {
  data: string | ArrayBuffer;
  isBinary: boolean;
}

export interface SecureChannelEvents {
  onopen?: () => void;
  onmessage?: (data: string | ArrayBuffer) => void;
  onclose?: (code: number, reason: string) => void;
  onerror?: (error: Error) => void;
}

/** Upstream's name for {@link SecureChannelEvents}, from the removed legacy channel. */
export type EncryptedChannelEvents = SecureChannelEvents;

/** A channel only ever opens "protected"; "legacy" remains as a `minimumMode` value, which refuses the same peers. */
export type SecurityMode = "legacy" | "protected";

export interface SecureChannel {
  send(data: string | ArrayBuffer): Promise<void>;
  close(code?: number, reason?: string): void;
  isOpen(): boolean;
  securityMode(): SecurityMode;
  /** Bytes the transport will carry for `data`, including protection overhead. */
  outboundWireByteLength(data: string | ArrayBuffer | ArrayBufferView): number;
  /**
   * Protected mode only: rekey both directions every `every` records (Noise spec 11.3), from now on, for good.
   * Throws, and closes the channel with {@link PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE}, when a counter is already at or
   * past `every`: the peer would have switched at a record this end has already handled.
   */
  enableRekey(every: number): void;
  /** Rekeys done in each direction. */
  epochs(): { send: number; receive: number };
  /**
   * The Noise suite of a protected channel: 1 for NK, 2 for NKhfs. Undefined before open, and on a keyed channel, which
   * ran no handshake.
   */
  suite(): number | undefined;
  /** A copy of the Noise handshake hash of a protected channel. Undefined where {@link suite} is. */
  handshakeHash(): Uint8Array | undefined;
  onTransitionToOpen(cb: () => void): void;
  onClose(cb: () => void): void;
}

export interface ClientSecureChannelOptions {
  daemonPublicKeyB64: string;
  /** Ovis: no effect. Legacy endpoint security is removed, so a daemon that only offers it is always refused. */
  minimumMode?: SecurityMode;
  /** Offer suite 2 beside the classical message (`ovis`). Off by default: the hello is then upstream's. */
  hybrid?: boolean;
  events?: SecureChannelEvents;
  /** See {@link DaemonSecureChannelOptions.onResumeKey}. A client the callback closes is not opened. */
  onResumeKey?: (key: Uint8Array) => undefined;
  /** See {@link DaemonSecureChannelOptions.prologue}. */
  prologue?: Uint8Array;
}

export interface DaemonSecureChannelOptions {
  daemonKeyPair: KeyPair;
  /**
   * Ovis: no effect. Legacy endpoint security is removed, so a client that only offers it is always refused with
   * {@link PROTECTED_MODE_REQUIRED_CLOSE_CODE}, and a function given here is never called.
   */
  minimumMode?: SecurityMode | (() => SecurityMode);
  /**
   * Answer a well-formed suite 2 offer with suite 2. A function is read at most once per connection, when a hello
   * that offers suite 2 arrives. Off by default.
   */
  hybrid?: boolean | (() => boolean);
  events?: SecureChannelEvents;
  /**
   * Protected mode only, either suite: receives the split's resume key (output 3 of its HKDF, 32 bytes), once, before the channel
   * opens. A synchronous call: once it returns, the callback owns the array and zeroes it when done. When it throws or
   * returns anything (a promise from an async callback included), the key and both transport states are zeroed and the
   * handshake fails. Without a callback the key is zeroed at the split. It is not called once the opener rejected.
   */
  onResumeKey?: (key: Uint8Array) => undefined;
  /**
   * Ovis: the classical handshake's prologue in place of upstream's `paseo-relay-e2ee/1`, binding the channel to one use: a
   * peer that expects another prologue never completes the handshake, even with the same static key. Both ends must name
   * the same one. Suite 2 keeps its own prologue.
   */
  prologue?: Uint8Array;
}

/** A protected channel made from keys a resume derived, with no handshake on its transport. */
export interface KeyedSecureChannelOptions {
  /** The end this is: it picks the close code a failed record sends, as for a channel from a handshake. */
  role: "client" | "daemon";
  /** Key of the records this end sends. The channel's new cipher state owns it from the call on, and zeroes it. */
  sendKey: Uint8Array;
  /** Key of the records this end receives, owned the same way. */
  receiveKey: Uint8Array;
  /** What the session's first handshake negotiated. */
  binaryCiphertext: boolean;
  events?: SecureChannelEvents;
  /**
   * Asked before each inbound record is decrypted, binding time included: once it says true, records are dropped
   * undecrypted and nothing reaches `events`. Lets the key's owner cancel a channel that is still being built.
   */
  cancelled?: () => boolean;
}

/** Thrown by {@link openDaemonSecureChannel} when the handshake is refused; carries the close to send. */
export class SecureChannelRejectedError extends Error {
  constructor(
    message: string,
    readonly closeCode: number,
    readonly closeReason: string,
  ) {
    super(message);
    this.name = "SecureChannelRejectedError";
  }
}

export const PROTECTED_MODE_REQUIRED_CLOSE_CODE = 1008;
export const PROTECTED_MODE_REQUIRED_CLOSE_REASON = "protected endpoint security required";
/** Client-side close when a protected handshake fails. Browser-safe (4000-4999). */
export const PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE = 4002;
/**
 * Client-side close when an inbound record fails authentication or framing.
 * Browser WebSocket.close accepts only 1000 or 3000-4999, so a client must
 * never try to send a 1011.
 */
export const PROTECTED_RECORD_FAILED_CLOSE_CODE = 4003;
/** Daemon-side close for the same failures; the daemon runs on Node's ws. */
const DAEMON_RECORD_FAILURE_CLOSE_CODE = 1011;
const REHANDSHAKE_REJECTION_CODE = 1008;
const REHANDSHAKE_MISMATCH_CLOSE_REASON = "E2EE re-handshake transcript mismatch";

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

const NOISE_PROLOGUE = TEXT_ENCODER.encode("paseo-relay-e2ee/1");
const PROTECTED_ENVELOPE_VERSION = 1;
const PARAMS_VERSION = 0x01;
const PARAM_FLAG_BINARY_CIPHERTEXT = 0x01;
const PARAM_FLAGS_KNOWN = PARAM_FLAG_BINARY_CIPHERTEXT;
const HANDSHAKE_RETRY_MS = 1000;
const MAX_PENDING_SENDS = 200;

const SUITE_NK = 1;
const SUITE_NKHFS = 2;
/** Stays 2 for good: a later suite is a new id in `suites` with a message field of its own, never a new `v`. */
const OVIS_ENVELOPE_VERSION = 2;
const OVIS_SUITES_MAX = 8;
const OVIS_SUITE_ID_MAX = 255;
const HYBRID_PROLOGUE_LABEL = TEXT_ENCODER.encode("ovis-relay-e2ee/2");
const PARAMS_VERSION_HYBRID = 0x02;
/** Suite 2's message 1: `e`, the sealed KEM public key, the sealed two-byte payload. */
const HYBRID_MESSAGE_1_BYTES = DH_BYTES + KEM_PUBLIC_KEY_BYTES + NOISE_TAG_BYTES + 2 + NOISE_TAG_BYTES;

interface ProtectedEnvelope {
  v: number;
  message: string;
}

/** A well-formed suite 2 offer: `m2`, its message 1 decoded, is there whenever `suites` lists 2. */
interface OvisOffer {
  suites: number[];
  m2?: Uint8Array;
}

interface OvisAnswer {
  v: number;
  suite: number;
  m2: string;
}

interface HelloEnvelope {
  type: "e2ee_hello";
  key: string;
  capabilities?: { binaryCiphertext?: boolean };
  protected?: ProtectedEnvelope;
  /** Judged by {@link ovisOffer}: an unknown `v` reads as absent, a malformed `v` 2 is refused. */
  ovis?: unknown;
}

interface ReadyEnvelope {
  type: "e2ee_ready";
  capabilities?: { binaryCiphertext?: boolean };
  protected?: ProtectedEnvelope;
  ovis?: OvisAnswer;
}

interface NegotiatedParams {
  binaryCiphertext: boolean;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/**
 * Secures a transport as the initiator. Resolves once the hello has been sent;
 * `events.onopen` fires when the channel is usable. Sends queued before open
 * are flushed in order after the handshake, capped at {@link MAX_PENDING_SENDS}.
 */
export async function openClientSecureChannel(
  transport: Transport,
  options: ClientSecureChannelOptions,
): Promise<SecureChannel> {
  const events = options.events ?? {};
  const daemonPublicKey = importPublicKey(options.daemonPublicKeyB64);

  const { channel, helloText } = startClient(
    transport,
    events,
    options.hybrid === true,
    daemonPublicKey,
    options.onResumeKey,
    options.prologue ?? NOISE_PROLOGUE,
  );

  const emitSendError = (error: unknown) => {
    events.onerror?.(error instanceof Error ? error : new Error(String(error)));
  };
  const sendHello = () => {
    try {
      const result = transport.send(helloText);
      if (result) void result.catch(emitSendError);
    } catch (error) {
      // Daemon restarts move the socket through CLOSING/CLOSED; report, never throw from timers.
      emitSendError(error);
    }
  };
  sendHello();
  // The client may already have ended during that send; it then arms no retry.
  channel.keepSendingHello(sendHello);

  return channel;
}

/**
 * Ovis: the client's hello, with NK's first message and, with `hybrid`, suite 2's, which runs in a handshake state and
 * with ephemeral keys of its own, bound to the classical message beside it; and the channel that takes those states
 * over. Until that channel exists one scope owns every secret made here, and a throw at any step wipes them all; from
 * then on the channel ends them.
 */
function startClient(
  transport: Transport,
  events: SecureChannelEvents,
  hybrid: boolean,
  daemonPublicKey: Uint8Array,
  onResumeKey: ((key: Uint8Array) => undefined) | undefined,
  prologue: Uint8Array,
): { channel: ClientSecureChannel; helloText: string } {
  const offered: NegotiatedParams = { binaryCiphertext: true };
  const suites = [SUITE_NKHFS, SUITE_NK];
  let noise: NoiseHandshake | null = null;
  let hybridNoise: NoiseHandshake | null = null;
  let legacySecret: Uint8Array | null = null;
  try {
    noise = createNoiseInitiator({ remoteStatic: daemonPublicKey, prologue });
    const msg1 = noise.writeMessage(encodeParams(offered));
    hybridNoise = hybrid
      ? createNoiseInitiator({ remoteStatic: daemonPublicKey, prologue: hybridPrologue(suites, msg1), pattern: "NKhfs" })
      : null;
    const hybridMsg1 = hybridNoise?.writeMessage(encodeParams(offered, PARAMS_VERSION_HYBRID));
    // Separate ephemeral keys per protocol: the hello's `key` is routing and
    // compatibility input only; the Noise ephemeral lives inside the handshake.
    // Ovis: nothing derives from it since the legacy mode went, and no client keeps its secret half.
    const legacyKeyPair = generateKeyPair();
    legacySecret = legacyKeyPair.secretKey;
    const hello: HelloEnvelope = {
      type: "e2ee_hello",
      key: exportPublicKey(legacyKeyPair.publicKey),
      capabilities: { binaryCiphertext: true },
      protected: { v: PROTECTED_ENVELOPE_VERSION, message: arrayBufferToBase64(toArrayBuffer(msg1)) },
      ...(hybridMsg1
        ? { ovis: { v: OVIS_ENVELOPE_VERSION, suites, m2: arrayBufferToBase64(toArrayBuffer(hybridMsg1)) } }
        : {}),
    };
    const helloText = JSON.stringify(hello);
    const channel = new ClientSecureChannel(transport, events, {
      noise,
      hybrid: hybridNoise,
      offered,
      onResumeKey,
    });
    return { channel, helloText };
  } catch (error) {
    noise?.destroy();
    hybridNoise?.destroy();
    throw error;
  } finally {
    legacySecret?.fill(0);
  }
}

interface ClientHandshakeState {
  noise: NoiseHandshake;
  /** Suite 2's handshake, when this client offered it. */
  hybrid: NoiseHandshake | null;
  offered: NegotiatedParams;
  onResumeKey: ((key: Uint8Array) => undefined) | undefined;
}

/**
 * Client channel: waits for the daemon's ready, selects the suite, then
 * delegates records to the protected channel.
 */
class ClientSecureChannel implements SecureChannel {
  private state: "handshaking" | "open" | "closed" = "handshaking";
  private closeNotified = false;
  private inner: InnerChannel | null = null;
  private pendingSends: Array<string | ArrayBuffer> = [];
  private readonly onOpenCallbacks: Array<() => void> = [];
  private readonly onCloseCallbacks: Array<() => void> = [];
  private handshake: ClientHandshakeState | null;
  private retry: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly transport: Transport,
    private readonly events: SecureChannelEvents,
    handshake: ClientHandshakeState,
  ) {
    this.handshake = handshake;
    Object.assign(transport, {
      onmessage: (message: TransportMessage) => this.handleHandshakeMessage(message),
      onclose: (code: number, reason: string) => this.handleTransportClose(code, reason),
      onerror: (error: Error) => this.handleTransportError(error),
    });
  }

  private handleHandshakeMessage(message: TransportMessage): void {
    if (this.state !== "handshaking" || !this.handshake) return;
    let parsed: unknown;
    try {
      if (message.isBinary) return;
      parsed = JSON.parse(decodeTransportText(message.data));
    } catch {
      return; // not handshake traffic; ignore while handshaking
    }
    if (!isRecord(parsed) || parsed.type !== "e2ee_ready") return;

    try {
      // A ready the daemon recognizably sent but that fails validation is a
      // broken or tampered handshake, never unrelated traffic to wait past.
      if (!isReadyEnvelope(parsed)) throw new NoiseProtocolError("malformed ready envelope");
      const ready: ReadyEnvelope = parsed;
      if (ready.protected !== undefined && ready.ovis !== undefined) {
        throw new NoiseProtocolError("ready answers two suites");
      }
      if (ready.ovis !== undefined) {
        this.openHybrid(ready.ovis);
      } else if (ready.protected !== undefined) {
        this.openProtected(ready.protected);
      } else {
        // Ovis: a ready without either is a daemon that only offers legacy, which no client accepts any more.
        throw new Error("daemon offered only legacy endpoint security");
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.fail(PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, err.message, err);
    }
  }

  private openProtected(envelope: ProtectedEnvelope): void {
    const handshake = this.handshake!;
    if (envelope.v !== PROTECTED_ENVELOPE_VERSION) {
      throw new NoiseProtocolError("unsupported protected envelope version");
    }
    handshake.hybrid?.destroy();
    const msg2 = new Uint8Array(base64ToArrayBuffer(envelope.message));
    this.openNoise(handshake.noise, decodeParams(handshake.noise.readMessage(msg2)), SUITE_NK);
  }

  private openHybrid(envelope: OvisAnswer): void {
    const handshake = this.handshake!;
    if (envelope.v !== OVIS_ENVELOPE_VERSION) throw new NoiseProtocolError("unsupported ovis envelope version");
    if (envelope.suite !== SUITE_NKHFS || !handshake.hybrid) {
      throw new NoiseProtocolError("daemon selected an unoffered suite");
    }
    handshake.noise.destroy();
    const msg2 = new Uint8Array(base64ToArrayBuffer(envelope.m2));
    const payload = handshake.hybrid.readMessage(msg2);
    this.openNoise(handshake.hybrid, decodeParams(payload, PARAMS_VERSION_HYBRID), SUITE_NKHFS);
  }

  private openNoise(noise: NoiseHandshake, selected: NegotiatedParams, suite: number): void {
    const handshake = this.handshake!;
    if (selected.binaryCiphertext && !handshake.offered.binaryCiphertext) {
      throw new NoiseProtocolError("daemon selected an unoffered parameter");
    }
    const handshakeHash = noise.handshakeHash();
    const keys = splitHandingOver(noise, handshake.onResumeKey);
    // The callback is the caller's and may close this client: a closed client is never opened, and the keys it would
    // have used are cleared.
    if (this.state !== "handshaking") {
      keys.send.clear();
      keys.receive.clear();
      return;
    }
    this.becomeOpen(
      new ProtectedChannel(this.transport, this.events, keys.send, keys.receive, selected, {
        retry: null,
        failureCloseCode: PROTECTED_RECORD_FAILED_CLOSE_CODE,
      }, { suite, handshakeHash }),
    );
  }

  // Every way this client ends or opens follows one rule: its own state is committed first (closed or open, the
  // handshake destroyed, the hello retry stopped), and only then does outside code run (event handlers, callbacks,
  // the transport), each call through runAll so that a throw cannot skip the rest.

  private becomeOpen(inner: InnerChannel): void {
    this.endHandshake();
    this.stopRetry();
    this.inner = inner;
    this.state = "open";
    // The mode implementation now owns the transport callbacks; mirror its close.
    inner.onClose(() => this.notifyClosed());
    const pending = this.pendingSends;
    this.pendingSends = [];
    const flush = async (): Promise<void> => {
      try {
        for (const item of pending) await inner.send(item);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.fail(PROTECTED_RECORD_FAILED_CLOSE_CODE, err.message, err);
      }
    };
    runAll([() => this.events.onopen?.(), ...this.onOpenCallbacks, () => void flush()]);
  }

  /** Transport closed while this wrapper still owned its callbacks (handshaking). */
  private handleTransportClose(code: number, reason: string): void {
    this.notifyClosed(() => this.events.onclose?.(code, reason));
  }

  /**
   * The transport failed while this wrapper still owned its callbacks (handshaking): this client ends as at a close, the
   * error is reported, and the close callbacks run then, once, since no transport promises a close after its error. The
   * transport's own close, if one comes, still reaches `events.onclose`. A hello whose send failed is only reported (see
   * `sendHello`): a daemon restart moves the socket through CLOSING/CLOSED and the retry goes on.
   */
  private handleTransportError(error: Error): void {
    this.notifyClosed(() => this.events.onerror?.(error));
  }

  /** The transport or the open channel closed: this client's end is committed, then `tell` and the close callbacks run. */
  private notifyClosed(tell?: () => void): void {
    this.commitEnd();
    const callbacks = this.closeNotified ? [] : this.onCloseCallbacks;
    this.closeNotified = true;
    runAll([tell, ...callbacks]);
  }

  private fail(code: number, reason: string, error?: Error): void {
    if (this.state === "closed") return;
    this.commitEnd();
    runAll([
      error ? () => this.events.onerror?.(error) : undefined,
      () => {
        try {
          this.transport.close(code, reason);
        } catch {
          // The transport may be closing already; this client has ended either way.
        }
      },
    ]);
  }

  /** This client's end, committed before any outside code runs: closed, the handshake destroyed, no hello retry. */
  private commitEnd(): void {
    this.state = "closed";
    this.endHandshake();
    this.stopRetry();
  }

  /** Resends the hello every {@link HANDSHAKE_RETRY_MS} while handshaking; a client that already ended arms nothing. */
  keepSendingHello(send: () => void): void {
    if (this.state !== "handshaking") return;
    this.retry = setInterval(send, HANDSHAKE_RETRY_MS);
    unref(this.retry);
  }

  private stopRetry(): void {
    if (this.retry) clearInterval(this.retry);
    this.retry = null;
  }

  async send(data: string | ArrayBuffer): Promise<void> {
    if (this.state === "handshaking") {
      if (this.pendingSends.length >= MAX_PENDING_SENDS) this.pendingSends.shift();
      this.pendingSends.push(data);
      return;
    }
    if (this.state !== "open" || !this.inner) throw new Error("Channel not open");
    await this.inner.send(data);
  }

  close(code = 1000, reason = "Normal closure"): void {
    const inner = this.inner;
    this.commitEnd();
    if (inner) {
      inner.close(code, reason);
    } else {
      this.transport.close(code, reason);
    }
  }

  /**
   * Ends the handshake however it ends: a bad ready, a transport close or error, a callback that throws, a close, or
   * the open. Both Noise states are destroyed, so this side's ephemeral and KEM secrets, chaining keys and handshake
   * ciphers are zeroed and nothing can split them any more (after a split this changes nothing for that suite).
   */
  private endHandshake(): void {
    this.handshake?.noise.destroy();
    this.handshake?.hybrid?.destroy();
    this.handshake = null;
  }

  isOpen(): boolean {
    return this.state === "open" && this.inner?.isOpen() === true;
  }

  suite(): number | undefined {
    return this.inner?.suite();
  }

  handshakeHash(): Uint8Array | undefined {
    return this.inner?.handshakeHash();
  }

  securityMode(): SecurityMode {
    if (!this.inner) throw new Error("security mode is unknown until the channel opens");
    return this.inner.mode;
  }

  enableRekey(every: number): void {
    if (!this.inner) throw new Error("rekey needs an open channel");
    this.inner.enableRekey(every);
  }

  epochs(): { send: number; receive: number } {
    return this.inner?.epochs() ?? { send: 0, receive: 0 };
  }

  outboundWireByteLength(data: string | ArrayBuffer | ArrayBufferView): number {
    if (this.inner) return this.inner.outboundWireByteLength(data);
    // Parameters unknown while handshaking: report the base64 text record, the larger form, so callers stay within limits.
    const plaintextBytes = typeof data === "string" ? utf8ByteLength(data) : data.byteLength;
    return 4 * Math.ceil(protectedRecordByteLength(plaintextBytes) / 3);
  }

  onTransitionToOpen(cb: () => void): void {
    this.onOpenCallbacks.push(cb);
  }

  /** A callback added once this client told its close (an error during the hello's own send, say) runs at once. */
  onClose(cb: () => void): void {
    if (this.closeNotified) {
      cb();
      return;
    }
    this.onCloseCallbacks.push(cb);
  }
}

// ---------------------------------------------------------------------------
// Daemon
// ---------------------------------------------------------------------------

/**
 * Secures a transport as the responder. Resolves once the peer's hello has
 * been accepted and the ready sent. Rejects with
 * {@link SecureChannelRejectedError} when policy refuses the peer, and with a
 * plain error for malformed or failed handshakes; the caller closes the socket.
 */
export async function openDaemonSecureChannel(
  transport: Transport,
  options: DaemonSecureChannelOptions,
): Promise<SecureChannel> {
  const events = options.events ?? {};
  return new Promise((resolve, reject) => {
    const buffered: TransportMessage[] = [];
    // The opener is cancelled once its transport reported a close or an error, or once a close was requested through
    // it (by the resume-key hook, say): a carrier need not report its close at once, so the request itself counts. A
    // cancelled opener first destroys the handshake it holds, then tells anyone; it splits, installs and opens nothing.
    let cancelled = false;
    const held: { noise: NoiseHandshake | null } = { noise: null };
    const stop = (): void => {
      cancelled = true;
      held.noise?.destroy();
    };
    const requestClose = transport.close;
    const ownClose = Object.prototype.hasOwnProperty.call(transport, "close");
    transport.close = (code?: number, reason?: string): void => {
      stop();
      requestClose.call(transport, code, reason);
    };
    const restoreClose = (): void => {
      if (ownClose) transport.close = requestClose;
      else Reflect.deleteProperty(transport, "close");
    };
    const fail = (error: Error): void => {
      stop();
      restoreClose();
      reject(error);
    };

    const handleHello = async (message: TransportMessage): Promise<void> => {
      // Set once the accept built it: from then on a throw closes it, so no caller is left to clear its keys.
      let channel: SecureChannel | undefined;
      try {
        if (message.isBinary) throw new Error("Invalid hello message (binary frame)");
        const helloText = decodeTransportText(message.data);
        let parsed: unknown;
        try {
          parsed = JSON.parse(helloText);
        } catch {
          throw new Error(`Invalid hello message: ${preview(helloText)}`);
        }
        if (!isHelloEnvelope(parsed))
          throw new Error(`Invalid hello message: ${preview(helloText)}`);
        const ovis = ovisOffer(parsed);
        // suite 2's prologue binds the classical message 1: an offer without it is broken, never legacy
        if (ovis && parsed.protected === undefined) {
          throw new NoiseProtocolError("ovis offer without the classical message");
        }

        // Buffer traffic that arrives while the ready is in flight so an early
        // record is not mistaken for a second hello.
        Object.assign(transport, { onmessage: (next: TransportMessage) => buffered.push(next) });

        const opener: Opener = { cancelled: () => cancelled, hold: (noise) => { held.noise = noise; } };
        const runHybrid =
          ovis?.suites.includes(SUITE_NKHFS) === true &&
          (typeof options.hybrid === "function" ? options.hybrid() : options.hybrid === true);
        channel =
          parsed.protected !== undefined
            ? runHybrid
              ? await acceptHybridHello(
                  transport,
                  events,
                  options.daemonKeyPair,
                  parsed,
                  ovis!,
                  helloText,
                  options.onResumeKey,
                  opener,
                )
              : await acceptProtectedHello(
                  transport,
                  events,
                  options.daemonKeyPair,
                  parsed,
                  helloText,
                  options.onResumeKey,
                  opener,
                  options.prologue ?? NOISE_PROLOGUE,
                )
            : refuseLegacyHello();

        // A close requested or reported while the channel was awaited: it is closed, never opened.
        if (cancelled) throw new Error("handshake ended before the channel opened");
        restoreClose();
        events.onopen?.();
        // The channel now owns the transport: buffered records are decoded and a
        // buffered hello retry gets the same exact-transcript answer as a live one.
        for (const next of buffered) transport.onmessage?.(next);
        resolve(channel);
      } catch (error) {
        restoreClose();
        reject(error);
        // A channel that is not handed over (cancelled, or its onopen threw) closes here, its keys cleared first.
        try {
          channel?.close();
        } catch {
          // The transport may be closing already; the open has failed either way.
        }
      }
    };

    Object.assign(transport, {
      onmessage: handleHello,
      onerror: (error: Error) => fail(error),
      onclose: (code: number, reason: string) =>
        fail(new Error(`Connection closed during handshake: ${code} ${reason}`)),
    });
  });
}

/** The daemon's opener, as its accept sees it: whether it was cancelled, and where it holds the handshake to destroy. */
interface Opener {
  cancelled: () => boolean;
  hold: (noise: NoiseHandshake) => void;
}

async function acceptProtectedHello(
  transport: Transport,
  events: SecureChannelEvents,
  daemonKeyPair: KeyPair,
  hello: HelloEnvelope,
  helloText: string,
  onResumeKey: ((key: Uint8Array) => undefined) | undefined,
  opener: Opener,
  prologue: Uint8Array,
): Promise<SecureChannel> {
  const envelope = hello.protected!;
  if (envelope.v !== PROTECTED_ENVELOPE_VERSION) {
    throw new NoiseProtocolError("unsupported protected envelope version");
  }
  const noise = createNoiseResponder({ localStatic: daemonKeyPair, prologue });
  const message1 = (): Uint8Array => new Uint8Array(base64ToArrayBuffer(envelope.message));
  return await answerHello(transport, events, noise, message1, SUITE_NK, helloText, onResumeKey, opener);
}

/**
 * Answers a suite 2 offer with suite 2. Any failure, from a malformed message to a KEM public key that fails the
 * modulus check, throws: the caller closes the carrier, and nothing here answers with `protected` in its place.
 */
async function acceptHybridHello(
  transport: Transport,
  events: SecureChannelEvents,
  daemonKeyPair: KeyPair,
  hello: HelloEnvelope,
  offer: OvisOffer,
  helloText: string,
  onResumeKey: ((key: Uint8Array) => undefined) | undefined,
  opener: Opener,
): Promise<SecureChannel> {
  const nkMessage1 = new Uint8Array(base64ToArrayBuffer(hello.protected!.message));
  const noise = createNoiseResponder({
    localStatic: daemonKeyPair,
    prologue: hybridPrologue(offer.suites, nkMessage1),
    pattern: "NKhfs",
  });
  return await answerHello(transport, events, noise, () => offer.m2!, SUITE_NKHFS, helloText, onResumeKey, opener);
}

/**
 * The daemon's answer in `suite`, on a responder the opener holds from the start: reads message 1, sends the ready
 * (`protected` for suite 1, `ovis` for suite 2), splits and hands the resume key over. A failure or a cancel at any
 * step destroys the handshake, so none of its secrets stay behind.
 */
async function answerHello(
  transport: Transport,
  events: SecureChannelEvents,
  noise: NoiseHandshake,
  message1: () => Uint8Array,
  suite: number,
  helloText: string,
  onResumeKey: ((key: Uint8Array) => undefined) | undefined,
  opener: Opener,
): Promise<SecureChannel> {
  opener.hold(noise);
  const version = suite === SUITE_NKHFS ? PARAMS_VERSION_HYBRID : PARAMS_VERSION;
  let keys: { send: CipherState; receive: CipherState };
  let selected: NegotiatedParams;
  let readyText: string;
  let handshakeHash: Uint8Array;
  try {
    const offered = decodeParams(noise.readMessage(message1()), version);
    selected = { binaryCiphertext: offered.binaryCiphertext };
    const msg2 = arrayBufferToBase64(toArrayBuffer(noise.writeMessage(encodeParams(selected, version))));
    const ready: ReadyEnvelope =
      suite === SUITE_NKHFS
        ? { type: "e2ee_ready", ovis: { v: OVIS_ENVELOPE_VERSION, suite, m2: msg2 } }
        : { type: "e2ee_ready", protected: { v: PROTECTED_ENVELOPE_VERSION, message: msg2 } };
    readyText = JSON.stringify(ready);
    await transport.send(readyText);
    if (opener.cancelled()) throw new Error("handshake ended while its ready was sent");
    handshakeHash = noise.handshakeHash();
    keys = splitHandingOver(noise, onResumeKey);
  } catch (error) {
    // An abandoned handshake leaves none of its secrets behind; after a split this changes nothing.
    noise.destroy();
    throw error;
  }
  // The callback is the caller's and may close the transport, which cancels this opener: nothing is installed then.
  if (opener.cancelled()) {
    keys.send.clear();
    keys.receive.clear();
    throw new Error("handshake ended while its resume key was handed over");
  }
  return new ProtectedChannel(transport, events, keys.send, keys.receive, selected, {
    retry: { helloText, readyText },
    failureCloseCode: DAEMON_RECORD_FAILURE_CLOSE_CODE,
  }, { suite, handshakeHash });
}

/**
 * Splits, and hands the resume key to `take`, which owns it once it returns. Without `take` the key is zeroed; when
 * `take` throws or returns anything (an async callback's promise), the key and both transport states are, since
 * nothing will install them.
 */
function splitHandingOver(noise: NoiseHandshake, take: ((key: Uint8Array) => undefined) | undefined): { send: CipherState; receive: CipherState } {
  const keys = noise.split();
  if (!take) {
    keys.resume.fill(0);
    return keys;
  }
  try {
    const returned: unknown = take(keys.resume);
    if (returned !== undefined) {
      // An async callback's promise is never awaited: it is observed, so its rejection is not left unhandled, and refused.
      void Promise.resolve(returned).catch(() => undefined);
      throw new TypeError("onResumeKey must take the key synchronously and return nothing");
    }
  } catch (error) {
    keys.resume.fill(0);
    keys.send.clear();
    keys.receive.clear();
    throw error;
  }
  return keys;
}

/**
 * A protected channel that is open at once over `transport`, from two keys given by the caller instead of a
 * handshake. Every option is read first; from then on each key belongs to a new strict cipher state at nonce 0, and
 * when the channel cannot be built both keys are zeroed before this throws. The transport carries no hello or ready,
 * and a hello on it is never answered.
 */
export function openKeyedSecureChannel(transport: Transport, options: KeyedSecureChannelOptions): SecureChannel {
  const { role, sendKey, receiveKey, binaryCiphertext, cancelled } = options;
  const events = options.events ?? {};
  const failureCloseCode = role === "client" ? PROTECTED_RECORD_FAILED_CLOSE_CODE : DAEMON_RECORD_FAILURE_CLOSE_CODE;
  const sender = new CipherState();
  const receiver = new CipherState();
  sender.initializeKey(sendKey);
  receiver.initializeKey(receiveKey);
  return new ProtectedChannel(transport, events, sender, receiver, { binaryCiphertext }, { retry: null, failureCloseCode, cancelled });
}

/** Ovis: a hello without `protected` only offers legacy endpoint security, which is removed: it is always refused. */
function refuseLegacyHello(): never {
  throw new SecureChannelRejectedError(
    "client offered only legacy endpoint security",
    PROTECTED_MODE_REQUIRED_CLOSE_CODE,
    PROTECTED_MODE_REQUIRED_CLOSE_REASON,
  );
}

// ---------------------------------------------------------------------------
// Mode implementations
// ---------------------------------------------------------------------------

interface InnerChannel extends SecureChannel {
  readonly mode: SecurityMode;
}

interface DaemonRetryTranscript {
  helloText: string;
  readyText: string;
}

/**
 * Protected records over an open transport. Every inbound record is
 * authenticated and framing-checked before delivery; any failure closes the
 * channel and clears the keys.
 */
class ProtectedChannel implements InnerChannel {
  readonly mode = "protected" as const;
  private state: "open" | "closed" = "open";
  private closeNotified = false;
  private readonly onCloseCallbacks: Array<() => void> = [];

  constructor(
    private readonly transport: Transport,
    private readonly events: SecureChannelEvents,
    private readonly sender: CipherState,
    private readonly receiver: CipherState,
    private readonly params: NegotiatedParams,
    private readonly role: {
      /** Daemon side only: exact transcript used to answer identical retries. */
      retry: DaemonRetryTranscript | null;
      failureCloseCode: number;
      /** Keyed channels only: see {@link KeyedSecureChannelOptions.cancelled}. */
      cancelled?: (() => boolean) | undefined;
    },
    /** The handshake this channel came from; a keyed channel ran none. */
    private readonly handshake?: { suite: number; handshakeHash: Uint8Array },
  ) {
    // A cleared state must never pass a record through in the clear.
    sender.strict();
    receiver.strict();
    try {
      Object.assign(transport, {
        onmessage: (message: TransportMessage) => this.handleMessage(message),
        onclose: (code: number, reason: string) => {
          this.markClosed();
          this.events.onclose?.(code, reason);
        },
        onerror: (error: Error) => this.events.onerror?.(error),
      });
    } catch (error) {
      // A transport that refused some callbacks may hold the others: this channel is closed and its keys are gone.
      this.state = "closed";
      sender.clear();
      receiver.clear();
      throw error;
    }
  }

  private async handleMessage(message: TransportMessage): Promise<void> {
    if (this.state !== "open" || this.role.cancelled?.()) return;
    try {
      const handshake = !message.isBinary ? parseHandshakeEnvelope(message.data) : null;
      if (handshake) {
        await this.handleHandshakeTraffic(handshake);
        return;
      }
      const record = message.isBinary
        ? new Uint8Array(requireArrayBuffer(message.data))
        : new Uint8Array(base64ToArrayBuffer(decodeTransportText(message.data)));
      const frame = decodeProtectedRecord(record, this.receiver);
      const plaintext =
        frame.kind === "text"
          ? UTF8_FATAL_DECODER.decode(frame.data)
          : toArrayBuffer(frame.data);
      this.events.onmessage?.(plaintext);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.fail(this.role.failureCloseCode, err.message);
    }
  }

  private async handleHandshakeTraffic(
    handshake: { kind: "hello"; text: string } | { kind: "ready" },
  ): Promise<void> {
    if (handshake.kind === "ready") return; // client ignores duplicate ready after open
    if (!this.role.retry) return; // a client never answers hellos
    if (handshake.text === this.role.retry.helloText) {
      await this.transport.send(this.role.retry.readyText);
      return;
    }
    this.fail(REHANDSHAKE_REJECTION_CODE, REHANDSHAKE_MISMATCH_CLOSE_REASON);
  }

  async send(data: string | ArrayBuffer): Promise<void> {
    if (this.state !== "open") throw new Error("Channel not open");
    const kind = typeof data === "string" ? "text" : "binary";
    const frame = typeof data === "string" ? TEXT_ENCODER.encode(data) : new Uint8Array(data);
    let wire: Uint8Array;
    try {
      // Synchronous up to here: the nonce is reserved before any await.
      wire = encodeProtectedRecord(kind, frame, this.sender);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.fail(this.role.failureCloseCode, err.message);
      throw err;
    }
    if (this.params.binaryCiphertext && kind === "binary") {
      await this.transport.send(toArrayBuffer(wire));
      return;
    }
    await this.transport.send(arrayBufferToBase64(toArrayBuffer(wire)));
  }

  enableRekey(every: number): void {
    try {
      if (this.state !== "open") throw new Error("Channel not open");
      if (!Number.isSafeInteger(every) || every < 1) throw new NoiseProtocolError("invalid rekey interval");
      const interval = BigInt(every);
      // Checked for both before either switches, so a refusal leaves neither direction half on.
      if (this.sender.nonce() >= interval || this.receiver.nonce() >= interval) {
        throw new NoiseProtocolError("rekey enabled past its first boundary");
      }
      this.sender.rekeyEvery(interval);
      this.receiver.rekeyEvery(interval);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.fail(PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, err.message);
      throw err;
    }
  }

  epochs(): { send: number; receive: number } {
    return { send: Number(this.sender.epoch()), receive: Number(this.receiver.epoch()) };
  }

  suite(): number | undefined {
    return this.handshake?.suite;
  }

  handshakeHash(): Uint8Array | undefined {
    return this.handshake?.handshakeHash.slice();
  }

  outboundWireByteLength(data: string | ArrayBuffer | ArrayBufferView): number {
    const plaintextBytes = typeof data === "string" ? utf8ByteLength(data) : data.byteLength;
    const wireBytes = protectedRecordByteLength(plaintextBytes);
    if (this.params.binaryCiphertext && typeof data !== "string") return wireBytes;
    return 4 * Math.ceil(wireBytes / 3);
  }

  close(code = 1000, reason = "Normal closure"): void {
    try {
      this.markClosed();
    } finally {
      // A close callback that throws must not keep the transport open.
      this.transport.close(code, reason);
    }
  }

  private fail(code: number, reason: string): void {
    if (this.state !== "open") return;
    // This channel's end (closed, its keys gone) is committed before anything outside it runs, the transport's close
    // among them.
    this.commitClosed();
    // The close callbacks may close the transport themselves (a session ending with 4000): the failure's code goes first.
    runAll([
      () => {
        try {
          this.transport.close(code, reason);
        } catch {
          // The transport may be closing already; this channel has ended either way.
        }
      },
      () => this.notifyClosed(),
    ]);
  }

  private markClosed(): void {
    this.commitClosed();
    this.notifyClosed();
  }

  private commitClosed(): void {
    this.state = "closed";
    this.sender.clear();
    this.receiver.clear();
  }

  /** Runs the close callbacks once, each one even when another throws. */
  private notifyClosed(): void {
    if (this.closeNotified) return;
    this.closeNotified = true;
    runAll(this.onCloseCallbacks);
  }

  isOpen(): boolean {
    return this.state === "open";
  }

  securityMode(): SecurityMode {
    return this.mode;
  }

  onTransitionToOpen(cb: () => void): void {
    cb();
  }

  onClose(cb: () => void): void {
    this.onCloseCallbacks.push(cb);
  }
}

// ---------------------------------------------------------------------------
// Envelope parsing and parameter encoding
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCapabilities(value: unknown): value is { binaryCiphertext?: boolean } {
  return (
    value === undefined ||
    (isRecord(value) &&
      (value.binaryCiphertext === undefined || typeof value.binaryCiphertext === "boolean"))
  );
}

function isProtectedEnvelope(value: unknown): value is ProtectedEnvelope {
  return (
    isRecord(value) &&
    typeof value.v === "number" &&
    typeof value.message === "string" &&
    value.message.length > 0
  );
}

function isHelloEnvelope(value: unknown): value is HelloEnvelope {
  return (
    isRecord(value) &&
    value.type === "e2ee_hello" &&
    typeof value.key === "string" &&
    value.key.trim().length > 0 &&
    isCapabilities(value.capabilities) &&
    (value.protected === undefined || isProtectedEnvelope(value.protected))
  );
}

function isOvisAnswer(value: unknown): value is OvisAnswer {
  return (
    isRecord(value) &&
    typeof value.v === "number" &&
    typeof value.suite === "number" &&
    typeof value.m2 === "string" &&
    value.m2.length > 0
  );
}

function isReadyEnvelope(value: unknown): value is ReadyEnvelope {
  return (
    isRecord(value) &&
    value.type === "e2ee_ready" &&
    isCapabilities(value.capabilities) &&
    (value.protected === undefined || isProtectedEnvelope(value.protected)) &&
    (value.ovis === undefined || isOvisAnswer(value.ovis))
  );
}

/**
 * The suite 2 offer of a hello. Undefined when there is none or its `v` is not 2, which reads as an older or later
 * client: the daemon answers classical. A `v` 2 offer that is malformed throws, so it is refused, never downgraded,
 * whether or not this daemon runs suite 2: `suites` holds 1 to 8 distinct ids from 1 to 255 (unknown ids are ignored),
 * and when it lists 2, `m2` is canonical base64 of exactly the size of suite 2's message 1.
 */
function ovisOffer(hello: HelloEnvelope): OvisOffer | undefined {
  const ovis = hello.ovis;
  if (!isRecord(ovis) || ovis.v !== OVIS_ENVELOPE_VERSION) return undefined;
  const suites = ovis.suites;
  const valid =
    Array.isArray(suites) &&
    suites.length >= 1 &&
    suites.length <= OVIS_SUITES_MAX &&
    suites.every((id) => Number.isInteger(id) && id >= 1 && id <= OVIS_SUITE_ID_MAX) &&
    new Set(suites).size === suites.length;
  if (!valid) throw new NoiseProtocolError("malformed ovis offer");
  const list = suites as number[];
  if (!list.includes(SUITE_NKHFS)) return { suites: list };
  const m2 = typeof ovis.m2 === "string" ? canonicalBase64(ovis.m2, HYBRID_MESSAGE_1_BYTES) : undefined;
  if (!m2) throw new NoiseProtocolError("malformed ovis offer");
  return { suites: list, m2 };
}

/** The bytes of `text` when it is canonical padded base64 of exactly `length` bytes. */
function canonicalBase64(text: string, length: number): Uint8Array | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  const bytes = new Uint8Array(base64ToArrayBuffer(text));
  return bytes.byteLength === length && arrayBufferToBase64(toArrayBuffer(bytes)) === text ? bytes : undefined;
}

/** Suite 2's prologue: "ovis-relay-e2ee/2" || 0x00 || u8(count) || suite ids || u32be(length) || NK message 1. */
function hybridPrologue(suites: readonly number[], nkMessage1: Uint8Array): Uint8Array {
  const head = HYBRID_PROLOGUE_LABEL.byteLength;
  const out = new Uint8Array(head + 2 + suites.length + 4 + nkMessage1.byteLength);
  out.set(HYBRID_PROLOGUE_LABEL);
  out[head] = 0x00;
  out[head + 1] = suites.length;
  out.set(suites, head + 2);
  new DataView(out.buffer).setUint32(head + 2 + suites.length, nkMessage1.byteLength);
  out.set(nkMessage1, head + 6 + suites.length);
  return out;
}

/** Classifies plaintext handshake traffic seen on an open channel; null for anything else. */
function parseHandshakeEnvelope(
  data: string | ArrayBuffer,
): { kind: "hello"; text: string } | { kind: "ready" } | null {
  let text: string;
  try {
    text = decodeTransportText(data);
  } catch {
    return null;
  }
  if (!text.trim().startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Received plaintext frame on encrypted channel");
  }
  if (isRecord(parsed) && parsed.type === "e2ee_hello") return { kind: "hello", text };
  if (isRecord(parsed) && parsed.type === "e2ee_ready") return { kind: "ready" };
  // Any other JSON is plaintext app traffic: the peer is not encrypting.
  throw new Error("Received plaintext frame on encrypted channel");
}

/** `version` is 1 for suite 1 and 2 for suite 2; the flags mean the same in both. */
function encodeParams(params: NegotiatedParams, version = PARAMS_VERSION): Uint8Array {
  return new Uint8Array([
    version,
    params.binaryCiphertext ? PARAM_FLAG_BINARY_CIPHERTEXT : 0,
  ]);
}

function decodeParams(payload: Uint8Array, version = PARAMS_VERSION): NegotiatedParams {
  if (payload.byteLength !== 2) throw new NoiseProtocolError("invalid parameter payload");
  if (payload[0] !== version) throw new NoiseProtocolError("unsupported parameter version");
  if ((payload[1] & ~PARAM_FLAGS_KNOWN) !== 0)
    throw new NoiseProtocolError("reserved parameter flag set");
  return { binaryCiphertext: (payload[1] & PARAM_FLAG_BINARY_CIPHERTEXT) !== 0 };
}

function preview(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(compact.length > 160 ? `${compact.slice(0, 157)}...` : compact);
}

function decodeTransportText(data: string | ArrayBuffer): string {
  return typeof data === "string" ? data : TEXT_DECODER.decode(data);
}

function requireArrayBuffer(data: string | ArrayBuffer): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  throw new Error("Binary WebSocket frame did not contain bytes");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes.buffer;
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function utf8ByteLength(text: string): number {
  return TEXT_ENCODER.encode(text).byteLength;
}

function unref(timer: unknown): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref: () => void }).unref();
  }
}

/** Runs every call in order, even when one throws; once all ran, the first error is thrown. */
function runAll(calls: ReadonlyArray<(() => void) | undefined>): void {
  let failure: { error: unknown } | null = null;
  for (const call of calls) {
    try {
      call?.();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}
