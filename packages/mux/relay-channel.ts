/**
 * A relay client's side of a connection to a PC: Noise NK to its key, then Ovis Mux v1 admission with a device key
 * (docs/relay.md).
 */
import type { DeviceKind } from "../protocol/access.ts";
import { fromBase64Url } from "../crypto/base64url.ts";
import { channelBinding, helloDigest, openClientSecureChannel, openKeyedChannel, PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, PROTECTED_RECORD_FAILED_CLOSE_CODE } from "./relay-e2ee.ts";
import { parseResumeRefusal, ResumeClient } from "../crypto/resume-keys.ts";
import type { ResumeAnswer, ResumeRefusalCode } from "../crypto/resume-keys.ts";
import { ClientResume, isReceipt, ResumeAdapter } from "./relay-resume.ts";
import type { ClientResumeAttempt } from "./relay-resume.ts";
import { elapsedClock } from "./relay-wake.ts";
import type { SecureChannel, Transport } from "./relay-e2ee.ts";
import {
  ACCOUNT_FEATURE, ACCOUNT_LISTING_ERRORS, ACCOUNT_OPENS_ALL_FEATURE, decodeFrame, DIRECT_CARRIER,
  DIRECT_TAILNET, E2EE_REKEY, E2EE_RESUME, E2EE_SUITE, FrameType, isDirectCarrier, isTailnetCarrier,
  KEY_PROOF_FEATURE, LARGE_WS_MESSAGES, LIMITS_V1, MuxProtocolError, RELAY_PROTOCOL, SERVER_TIME_HEADER,
} from "./relay-mux.ts";
import { pairFingerprint, PENDING_MS, signPairProof } from "../protocol/pair-fingerprint.ts";
import { MuxEngine, MUX_SETUP_MS } from "./relay-mux-engine.ts";
import type { MuxClock, MuxOptions, SessionFrame } from "./relay-mux-engine.ts";
import { isWssOrigin, SERVER_ID_PATTERN } from "./relay-offer.ts";
import type { RelayOffer } from "./relay-offer.ts";
import { relayFallbacks } from "../protocol/relay-regions.ts";
import { searchRelays } from "./relay-search.ts";
import type { RelayLaneEnd } from "./relay-search.ts";
import { getDevice, sign } from "./relay-device.ts";
import { RELAY_CLIENTS_FULL, RELAY_NEW_SESSIONS_CLOSE, RELAY_PENDING_FULL } from "../protocol/relay-pass.ts";
import type { RelayDevice, RelayDeviceStore } from "./relay-device.ts";

export class AccountOpenUnsupportedError extends Error {
  constructor() {
    super("The PC did not negotiate account open");
    this.name = "AccountOpenUnsupportedError";
  }
}

const heardFrom = new WeakMap<Error, RelayServerInfo>();

/** What the PC said of itself (its WELCOME) before an open failed with `error`; undefined when it named no version. */
export function serverOf(error: unknown): RelayServerInfo | undefined {
  return error instanceof Error ? heardFrom.get(error) : undefined;
}

/** Keeps with `error` what the PC said of itself, for whoever words the failure (serverOf). */
export function withServer<E extends Error>(error: E, server: RelayServerInfo): E {
  heardFrom.set(error, server);
  return error;
}

export class UnsafeRelayDestinationError extends Error {
  readonly code = "unsafe_relay_destination";
  constructor(readonly field: "relay" | "server_id") {
    super(`Invalid relay destination: ${field}`);
    this.name = "UnsafeRelayDestinationError";
  }
}

export class RelayUnreachableError extends Error {
  readonly code = "relay_unreachable";
  constructor(readonly closeCode: number | null, readonly silent = false) {
    super(silent ? "The relay did not answer" : closeCode === null ? "The relay could not be reached"
      // 1006 is the browser's word for a connection that failed or dropped without a close frame
      : closeCode === 1006 ? "The relay connection failed (1006)" : `The relay closed the connection (${closeCode})`);
    this.name = "RelayUnreachableError";
  }
}

/**
 * The relay's closes that turn a client away (apps/relay/core.ts CLOSE): TRY_AGAIN (busy: too many clients for the PC) and
 * POLICY. Only before the relay assigns a socket are they read as its refusal; a close after it is read as any other,
 * but for a full room (roomFull).
 */
const RELAY_REFUSALS: ReadonlySet<number> = new Set([1008, 1013]);
/** The relay's close for a PC with too many clients, whenever it comes; its other 1013 closes say the PC did not answer. */
const roomFull = (event: { readonly code: number; readonly reason: string }): boolean =>
  event.code === 1013 && (event.reason === RELAY_PENDING_FULL || event.reason === RELAY_CLIENTS_FULL);

/**
 * The relay reached and turned this device away before assigning it (busy, or a policy): nothing is known of the PC, but
 * for `pcFull`, when every connection the PC may have at the relay is open: one of them has to close.
 */
export class RelayRefusedError extends RelayUnreachableError {
  readonly pcFull: boolean;
  constructor(closeCode: number, reason = "") {
    super(closeCode);
    this.pcFull = closeCode === 1013 && reason === RELAY_CLIENTS_FULL;
    this.message = `The relay turned this device away (${closeCode})`;
    this.name = "RelayRefusedError";
  }
}

/**
 * The relay closed this client RELAY_NEW_SESSIONS_CLOSE: the PC named it as a device new to it while its relay pass
 * allows no new sessions (apps/relay/README.md, "New sessions"). Only a device that was pairing hears it; ones the PC
 * knows still sign in.
 */
export class RelayNewSessionsRefusedError extends Error {
  readonly code = "new_sessions_refused";
  constructor() {
    super("The relay takes no new devices for this PC");
    this.name = "RelayNewSessionsRefusedError";
  }
}

export class RelayAdmissionTimeoutError extends Error {
  readonly code = "admission_timeout";
  constructor(readonly phase: "handshake" | "welcome" | "auth") {
    super(`The PC did not finish the connection (${phase})`);
    this.name = "RelayAdmissionTimeoutError";
  }
}

/** The close a client sends when the PC's `hello_sha256` is not the digest of the hello it sent: the offer was changed on the way. */
export const OFFER_CHANGED_CLOSE = 4012;

/**
 * The PC answered another hello than the one this client sent: something on the way changed the security offer. Final,
 * never retried: its code is one the transport already ends an attempt on.
 */
export class SecurityOfferChangedError extends MuxProtocolError {
  /** `path`: the carrier it came on, a relay's or one of the PC's direct carriers on the network */
  constructor(readonly path: "relay" | "network") {
    super("unsupported_transport", "The connection changed the security offer on its way to the PC");
    this.name = "SecurityOfferChangedError";
  }
}

/** The PC refused a resume on this lane (`e2ee_resume_refused`): 4010 for an authenticated old request, 4011 for anything else. */
export class RelayResumeRefusedError extends Error {
  readonly code = "resume_refused";
  constructor(readonly refusal: ResumeRefusalCode) {
    super(`The PC refused the resume (${refusal})`);
    this.name = "RelayResumeRefusedError";
  }
}

/** A resume lane ended without the PC's proof: closed, out of time, an answer that did not hold, or another lane won. */
export class RelayResumeMissedError extends Error {
  readonly code = "resume_missed";
  constructor() {
    super("The resume did not complete on this lane");
    this.name = "RelayResumeMissedError";
  }
}

export class RelayPcOfflineError extends MuxProtocolError {
  constructor() {
    super("timeout", "The PC did not answer through the relay");
    this.name = "RelayPcOfflineError";
  }
}

/** WebSocket.OPEN, so an injected socket need not be a WebSocket */
const OPEN = 1;

export const ASSIGNMENT_MS = 10_000;
export const PC_ANSWER_MS = 15_000;
export const ADMISSION_MS = MUX_SETUP_MS;
/** How long a deliberate close waits for its GOAWAY to be handed to the carrier before the socket closes anyway. */
export const CLOSE_DRAIN_MS = 2_000;

export interface RelaySocket {
  binaryType: WebSocket["binaryType"];
  /** a WebSocket's: 1 while open; 2 once it is closing, before any close event */
  readonly readyState: number;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  /**
   * Bun types a WebSocket's error as an ErrorEvent, a browser fires a plain Event, and the channel reads
   * neither: a method's parameter, so both sockets fit while a socket of our own still fires an Event.
   */
  onerror: { handle(event: Event): void }["handle"] | null;
  /** A direct socket the app named (its plugin answered `open`): set by a socket that can tell, apart from readyState. */
  readonly named?: boolean | undefined;
}
export interface RelayChannelOptions {
  readonly store: RelayDeviceStore;
  readonly socket?: (url: string) => RelaySocket;
  readonly label?: string;
  readonly kind?: DeviceKind;
  readonly signal?: AbortSignal;
  readonly onClose?: ((error: Error) => void) | undefined;
  readonly pcAnswerMs?: number;
  /** The relay took the socket the channel will keep. Older relays do not report whether the PC is there. */
  readonly onAssigned?: ((pcOnline?: boolean) => void) | undefined;
  readonly carrier?: string;
  readonly requestTimeoutMs?: MuxOptions["requestTimeoutMs"];
  /**
   * A signed-in client's account key: a new pairing signs in with it instead of a key of its own
   * for this PC, so the row it gets is the account's to link (docs/account.md, rule 2).
   */
  readonly accountKey?: { readonly private_key: CryptoKey; readonly public_spki: string };
  /**
   * Open the channel on one of the PC's direct carriers (`ws://<private IPv4>:<port>`, docs/relay.md
   * "Direct on the same network") instead of through the relay: signed-in sessions and six-digit code
   * pairing are allowed.
   */
  readonly direct?: string;
  /**
   * Offer ACCOUNT_OPENS_ALL_FEATURE in HELLO (device table T34, G5): a client signing in with its registered sign-in
   * key, so a PC with the release on may answer held, not_listed or admission instead of a bare auth failure.
   */
  readonly accountOpensAll?: boolean;
  /** Offer DIRECT_CARRIER, so the PC names its direct carriers in AUTH_OK: only a client that can open them. */
  readonly offerDirect?: boolean;
  /** With offerDirect, also offer DIRECT_TAILNET: only a client that can open a carrier on a Tailscale address. */
  readonly offerTailnet?: boolean;
  /**
   * Told once the PC was heard on this channel's socket: a direct carrier's `assigned`, which the PC sends itself, or the
   * first frame after a relay's, which only the PC sends. Nothing of it is authenticated yet.
   */
  readonly onPcHeard?: (() => void) | undefined;
  /**
   * Told as the relay this open reaches answers: its `assigned`, with what it said of the PC, or its refusal before it
   * assigned (undefined: nothing of the PC). A close is no answer.
   */
  readonly onRelayHeard?: ((pcOnline: boolean | undefined) => void) | undefined;
  /**
   * Offer E2EE_RESUME on a sign-in (docs/relay.md "Resume"): a channel the PC makes resumable outlives its carrier
   * (`onCarrierLost`) for the PC's window. Only a client with a suspend and resume loop offers it.
   */
  readonly resumable?: boolean;
  /** A resumable channel lost its carrier and was kept: its `resume` session makes the attempts. */
  readonly onCarrierLost?: () => void;
  /**
   * Open this as a lane of a resume attempt of an existing channel (ClientResume.attempt) instead of a new channel: the
   * same socket selection, an `e2ee_resume` in place of the hello, and the channel the attempt belongs to once the PC's
   * proof arrived. Rejects with RelayResumeRefusedError or RelayResumeMissedError.
   */
  readonly resume?: ClientResumeAttempt;
  /**
   * Client interoperability with released v0.5.17 Linux hosts requiring on-screen key proof (`key-proof-1`):
   * called once the PC sends KEY_PENDING with the fingerprint this device computed itself over the challenge.
   */
  readonly keyProof?: (fingerprint: string) => void;
  /** The clock of the channel's engine and of its resume attempts; the page's monotonic clock by default. */
  readonly clock?: MuxClock;
  /**
   * The wall clock: Date.now by default, none with a `clock` of the caller's. A resumable session's clock counts time
   * it moved and `clock` did not (relay-wake.ts elapsedClock), so its deadlines and window hold across a sleep.
   */
  readonly now?: () => number;
  /**
   * Leave suite 2 (hybrid X25519 + ML-KEM-768) out of the hello: only the classical suite 1 is offered. A PC that would
   * run suite 2 then connects on suite 1 with no refusal.
   */
  readonly noHybrid?: boolean;
}
export interface RelayChannel {
  readonly mux: MuxEngine;
  readonly device: RelayDevice;
  readonly connectionId: string;
  readonly sessionId: string;
  readonly role: "drive" | "watch";
  readonly server: RelayServerInfo;
  /**
   * False once the relay socket has left OPEN, possibly with no close event yet: a socket closed
   * under the page waits for the relay's answer to its close, and a browser drops what is sent meanwhile.
   * False too from close() on: the carrier only drains the GOAWAY, and takes no new work.
   */
  readonly carrierOpen: boolean;
  readonly directCarriers?: readonly string[];
  readonly direct?: string;
  /**
   * The protected channel's rekeys in each direction, none unless the PC selected E2EE_REKEY: for diagnostics. Every
   * channel openRelayChannel makes has it; a stand-in a caller makes may not.
   */
  readonly epochs?: () => { send: number; receive: number };
  /**
   * The Noise suite this channel runs (1 for classical NK, 2 for hybrid NKhfs). Every channel openRelayChannel makes
   * has it; a stand-in may not.
   */
  readonly security?: { readonly suite: 1 | 2 };
  /** The PC selected E2EE_RESUME and admitted this channel by AUTH: it is kept through a lost carrier until its session ends. */
  readonly resumable?: boolean;
  /** The resumable session, for its attempts (ClientResume.attempt) and the facts the attempt rule reads. */
  readonly resume?: ClientResume | undefined;
  /** Lets go of the carrier as if it were lost: a resumable channel is kept, any other ends. */
  suspend?(): void;
  /** Ends the channel: a resumable one says GOAWAY first, so the PC does not hold its session for the window. */
  close(): void;
}

export class DirectCarrierUnusableError extends Error {
  readonly code = "direct_unusable";
  constructor() {
    super("Direct connections only sign a paired device in");
    this.name = "DirectCarrierUnusableError";
  }
}
export interface RelayServerInfo {
  readonly version: string;
  readonly relayProtocol: number;
  readonly features?: readonly string[];
  /** WELCOME's `min_supported_client`: the oldest client this PC supports (apps/host/relay/client-floor.ts) */
  readonly minSupportedClient?: string;
}

/**
 * Waits for what must be read before the socket opens (the device, from a store that may never answer): an abort ends
 * the wait as it ends the socket, and it lasts no longer than the relay has to assign the socket.
 */
function beforeSocket<T>(read: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => { done(); reject(new DOMException("Relay connection aborted", "AbortError")); };
    const timer = setTimeout(() => { done(); reject(new RelayUnreachableError(null, true)); }, ASSIGNMENT_MS);
    const done = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", aborted); };
    signal?.addEventListener("abort", aborted, { once: true });
    read.then((value) => { done(); resolve(value); }, (error: unknown) => { done(); reject(error); });
  });
}

/** Resolves only after protected Noise, WELCOME and device admission all succeeded. Never retries. */
export async function openRelayChannel(offer: RelayOffer, options: RelayChannelOptions): Promise<RelayChannel> {
  // a lane takes its place in the attempt now, before anything is awaited: no other lane's end can close the attempt first
  if (options.resume) return openResumeLane(offer, options, options.resume);
  if (typeof offer.relay !== "string" || !isWssOrigin(offer.relay)) throw new UnsafeRelayDestinationError("relay");
  if (options.carrier !== undefined && !isWssOrigin(options.carrier)) throw new UnsafeRelayDestinationError("relay");
  if (typeof offer.server_id !== "string" || !SERVER_ID_PATTERN.test(offer.server_id)) throw new UnsafeRelayDestinationError("server_id");
  const direct = options.direct;
  if (direct !== undefined && !isDirectCarrier(direct)) throw new DirectCarrierUnusableError();
  options.signal?.throwIfAborted();
  const store = options.store;
  const device = await beforeSocket(getDevice(offer, store, options.label, options.accountKey), options.signal);
  if (direct !== undefined && device.device_id === null && offer.code === undefined) throw new DirectCarrierUnusableError();
  options.signal?.throwIfAborted();
  const socketFor = options.socket ?? ((address: string) => new WebSocket(address));
  const relay = options.carrier ?? offer.relay;
  // the live carrier's socket: the first one, then the one each proven resume adopted
  let socket: RelaySocket = socketFor(direct === undefined ? clientUrl(relay, offer.server_id) : new URL("/v1/ws?v=1", direct).href);
  const firstSocket = socket;
  socket.binaryType = "arraybuffer";
  return new Promise<RelayChannel>((resolve, reject) => {
    let phase: "assigned" | "handshake" | "welcome" | "auth" | "ready" | "closed" = "assigned";
    // only a sign-in offers resume: a pairing signs in with AUTH on its next connection
    const offerResume = options.resumable === true && offer.code === undefined;
    const opensAll = options.accountOpensAll === true;
    // rekey and strip check are offered on every attempt
    const offered: readonly string[] = [
      E2EE_REKEY,
      E2EE_SUITE,
      ACCOUNT_FEATURE,
      ...offerResume ? [E2EE_RESUME] : [],
      ...opensAll ? [ACCOUNT_OPENS_ALL_FEATURE] : [],
      ...offer.code === undefined ? [ACCOUNT_LISTING_ERRORS] : [],
      ...offer.code !== undefined && options.keyProof !== undefined ? [KEY_PROOF_FEATURE] : [],
    ];
    const directFeatures: readonly string[] = options.offerDirect ? [DIRECT_CARRIER, ...options.offerTailnet ? [DIRECT_TAILNET] : []] : [];
    let secure: SecureChannel | undefined;
    let mux: MuxEngine | undefined;
    let connectionId = "";
    const limits = { ...LIMITS_V1 };
    let welcome: Uint8Array | undefined;
    let passed: Uint8Array | undefined;
    let answered: Uint8Array | undefined;
    let provisionalNonce: string | undefined;
    let keyProof: { readonly fingerprint: string; shown: boolean } | undefined;
    let server: RelayServerInfo = { version: "", relayProtocol: RELAY_PROTOCOL };
    let receipt: Uint8Array | undefined;
    let incoming = Promise.resolve();
    const baseClock: MuxClock = options.clock ?? pageClock;
    const adapter = new ResumeAdapter({
      now: () => baseClock.now(),
      setTimeout: (callback, ms) => baseClock.setTimeout(() => {
        if (phase === "ready") callback();
        else stop(new RelayAdmissionTimeoutError(phase === "auth" ? "auth" : "welcome"));
      }, ms),
    // a write the live carrier failed is that carrier's loss: held or ended by its owner, its keys cleared, before its socket closes
    }, offerResume, () => stop(new MuxProtocolError("internal_error", "Relay carrier send failed"), 4000, socket), () => wipeResume());
    /** The session can no longer be resumed: its secrets go now, and a live carrier carries on until it is lost. */
    const wipeResume = (): void => {
      if (core) core.retire();
      else { resumeKeys?.end(); resumeKeys = undefined; }
    };
    /**
     * WELCOME decides resume: one that did not select it, or named no window, rules it out, and the credentials go
     * then, before anything outside this channel runs (the signer, the device store).
     */
    const settleResume = (): void => {
      if (!server.features?.includes(E2EE_RESUME) || resumeWindow === undefined) wipeResume();
    };
    let ask: Uint8Array | undefined;
    let resumeKeys: ResumeClient | undefined;
    let resumeWindow: number | undefined;
    /** the adapter's count when the AUTH_OK record decrypted: the engine must have seen as many once the setup frames are in */
    let countAtAuthOk: bigint | undefined;
    let core: ClientResume | undefined;
    /** close() started: the channel is no longer resumable, whatever happens to its carrier. */
    let closing = false;
    /** Cancels the bound on a deliberate close's GOAWAY drain. */
    let cancelDrain: (() => void) | undefined;
    /** `from` is the carrier the channel speaks on now: its current socket, not held for a resume. */
    const attached = (from: RelaySocket): boolean => from === socket && core?.state !== "suspended";
    const isClosed = (): boolean => phase === "closed";
    /**
     * Ends the channel, or, for an event of a carrier (`from` its socket), only that carrier: a resumable session keeps
     * its engine for a resume, and an event of a socket that is not the live one changes nothing.
     */
    const stop = (error: Error, code = 4000, from?: RelaySocket): void => {
      if (phase === "closed") return;
      // ownership first: an event of a socket that is not the attached carrier changes nothing, whatever the credentials
      if (from !== undefined && phase === "ready" && !attached(from)) return;
      // only then the choice: a live resumable session is held for a resume, anything else ends here
      if (from !== undefined && phase === "ready" && core?.state === "live" && !closing) {
        if (core.lose()) {
          secure?.close(code, "relay carrier lost");
          from.close(code, "relay carrier lost");
          options.onCarrierLost?.();
          return;
        }
      }
      const admitted = phase === "ready";
      phase = "closed";
      clearTimeout(deadline);
      cancelDrain?.();
      options.signal?.removeEventListener("abort", aborted);
      ask?.fill(0);
      if (core) core.end();
      else resumeKeys?.end();
      adapter.end();
      mux?.carrierLost();
      secure?.close(code, "relay channel closed");
      // a handshake that never finished keeps retrying until its carrier says it closed
      transport.onclose?.(code, "relay channel closed");
      socket.close(code, "relay channel closed");
      if (admitted) options.onClose?.(error);
      else reject(server.version === "" ? error : withServer(error, server));
    };
    // a deliberate close that is draining its GOAWAY ends by itself, within CLOSE_DRAIN_MS: an abort then must not cut it short
    const aborted = (): void => { if (!closing) stop(new DOMException("Relay connection aborted", "AbortError")); };
    let deadline = setTimeout(() => stop(new RelayUnreachableError(null, true)), ASSIGNMENT_MS);
    let heardPc = false;
    let relayReportedAbsent = false;
    const expect = (ms: number, failure: () => Error): void => {
      clearTimeout(deadline);
      deadline = setTimeout(() => stop(failure()), ms);
    };
    options.signal?.addEventListener("abort", aborted, { once: true });
    const transport: Transport = {
      // a closing socket would drop the frame without an error: fail it, so the mux and its streams end
      send: (data) => {
        if (socket.readyState !== OPEN) throw new MuxProtocolError("internal_error", "Relay socket is not open");
        socket.send(data);
      },
      close: (code = 4000, reason = "") => socket.close(code, reason),
      onmessage: null, onclose: null, onerror: null,
    };
    const send = (frame: SessionFrame): Promise<void> => {
      if (!mux || phase === "closed") throw new MuxProtocolError("protocol_error", "Relay channel is closed");
      mux.sendSession(frame);
      return mux.flush();
    };
    /**
     * The first thing done with WELCOME, as it is decrypted (onWelcome), before its version or features are
     * read or anything is sent on it. The decoder already refused a `hello_sha256` that is not the canonical spelling
     * of 32 bytes; a WELCOME that selects the check without one is an inconsistent answer from the authenticated PC:
     * both are protocol errors, never a changed offer. Only a well-formed digest is compared, and another one than this
     * client's means its hello was changed on the way. No digest and no selection: a PC from before the check, never a strip.
     */
    const checkOffer = (payload: { readonly features: readonly string[]; readonly hello_sha256?: string }): void => {
      if (payload.hello_sha256 === undefined) {
        if (payload.features.includes(E2EE_SUITE)) throw new MuxProtocolError("protocol_error", "The PC selected the strip check without hello_sha256");
        return;
      }
      if (!secure || payload.hello_sha256 !== helloDigest(secure)) throw new SecurityOfferChangedError(direct === undefined ? "relay" : "network");
    };
    const receive = async (data: string | ArrayBuffer): Promise<void> => {
      if (phase === "closed") return;
      if (typeof data === "string") throw new MuxProtocolError("protocol_error", "Expected binary mux frame");
      const bytes = new Uint8Array(data);
      if (phase === "ready") { adapter.creditReceipt(bytes); mux?.receive(bytes); return; }
      const frame = decodeFrame(bytes);
      if (opensAll && phase === "welcome" && frame.type === FrameType.SESSION_ERROR && frame.payload.code === "unsupported_extension") throw new AccountOpenUnsupportedError();
      if (frame.type === FrameType.SESSION_ERROR) throw new MuxProtocolError(frame.payload.code, frame.payload.message, frame.payload.hold);
      if (frame.type === FrameType.RECEIVED) {
        if (!mux || frame.payload > mux.stats.submitted) throw new MuxProtocolError("protocol_error", "Receipt exceeds submitted frames");
        receipt = bytes;
        return;
      }
      if (phase === "welcome" && frame.type === FrameType.WELCOME) {
        if (!frame.payload.provisional) resumeWindow = frame.payload.resume_window_ms;
        server = { version: frame.payload.server_version, relayProtocol: frame.payload.relay_protocol, features: frame.payload.features, minSupportedClient: frame.payload.min_supported_client };
        // before any credential: a PC of another relay generation is an update, not a pairing
        if (frame.payload.relay_protocol !== RELAY_PROTOCOL) throw new MuxProtocolError("unsupported_version", `The PC speaks relay protocol ${frame.payload.relay_protocol}`);
        if (frame.payload.features.some((feature) => !offered.includes(feature))) throw new MuxProtocolError("unsupported_extension", "Server selected unoffered features");
        if (!frame.payload.provisional) settleResume();
        if (opensAll) {
          // Released v0.5.17 hosts send a provisional WELCOME before HELLO: wait for the final negotiated WELCOME before sending account AUTH.
          if (frame.payload.provisional) {
            if (passed !== undefined) throw new MuxProtocolError("protocol_error", "Duplicate provisional WELCOME");
            passed = bytes;
            provisionalNonce = frame.payload.nonce;
            return;
          }
          if (provisionalNonce !== undefined && provisionalNonce !== frame.payload.nonce) throw new MuxProtocolError("protocol_error", "The PC's answer to HELLO changed its WELCOME");
          if (!frame.payload.features.includes(ACCOUNT_OPENS_ALL_FEATURE)) throw new AccountOpenUnsupportedError();
        }
        phase = "auth";
        Object.assign(limits, frame.payload.limits);
        welcome = bytes;
        provisionalNonce = frame.payload.provisional ? frame.payload.nonce : undefined;
        if (offer.code !== undefined) {
          await send({ type: FrameType.PAIR, flags: 0, stream_id: 0,
            payload: { code: offer.code, label: device.label, public_key: device.public_spki, ...(options.kind === undefined ? {} : { kind: options.kind }) } });
        } else {
          if (device.device_id === null) throw new MuxProtocolError("auth_failed", "Pair this device first");
          const nonce = fromBase64Url(frame.payload.nonce);
          const signature = await sign(device, nonce, offer.server_id);
          options.signal?.throwIfAborted();
          await send({ type: FrameType.AUTH, flags: 0, stream_id: 0,
            payload: { scheme: "device-key", device_id: device.device_id, signature } });
        }
        return;
      }
      // Client interoperability with released v0.5.17 Linux hosts requiring key-proof-1 on QR pairing:
      // one challenge per pairing; a second challenge or one without offering key-proof-1 fails.
      if (phase === "auth" && frame.type === FrameType.KEY_CHALLENGE && offer.code !== undefined && options.keyProof !== undefined && keyProof === undefined) {
        const fingerprint = await pairFingerprint(offer.server_id, frame.payload.challenge, device.public_spki);
        const signature = await signPairProof(offer.server_id, frame.payload.challenge, device.public_spki, device.private_key);
        options.signal?.throwIfAborted();
        expect(PENDING_MS + 10_000, () => new RelayAdmissionTimeoutError("auth"));
        mux?.extendSetup(PENDING_MS + 10_000);
        await send({ type: FrameType.KEY_PROVE, flags: 0, stream_id: 0, payload: { signature } });
        keyProof = { fingerprint, shown: false };
        return;
      }
      if (phase === "auth" && frame.type === FrameType.KEY_PENDING && keyProof !== undefined) {
        if (!keyProof.shown) {
          expect(PENDING_MS + 10_000, () => new RelayAdmissionTimeoutError("auth"));
          mux?.extendSetup(PENDING_MS + 10_000);
          options.keyProof?.(keyProof.fingerprint);
        }
        keyProof = { ...keyProof, shown: true };
        return;
      }
      // Released v0.5.17 hosts answer HELLO with a final WELCOME after the provisional WELCOME this client signed in on.
      if (phase === "auth" && frame.type === FrameType.WELCOME && !frame.payload.provisional && provisionalNonce !== undefined && !answered) {
        if (frame.payload.nonce !== provisionalNonce || frame.payload.relay_protocol !== RELAY_PROTOCOL) throw new MuxProtocolError("protocol_error", "The PC's answer to HELLO changed its WELCOME");
        if (frame.payload.features.some((feature) => !offered.includes(feature))) throw new MuxProtocolError("unsupported_extension", "Server selected unoffered features");
        server = { version: frame.payload.server_version, relayProtocol: frame.payload.relay_protocol, features: frame.payload.features, minSupportedClient: frame.payload.min_supported_client };
        resumeWindow = frame.payload.resume_window_ms;
        settleResume();
        answered = bytes;
        return;
      }
      if (phase !== "auth" || frame.type !== FrameType.AUTH_OK) {
        throw new MuxProtocolError("protocol_error", "Unexpected frame before AUTH_OK");
      }
      // a sign-in names this phone's own device; a pairing is given a new one
      if (offer.code === undefined && frame.payload.device_id !== device.device_id) {
        throw new MuxProtocolError("auth_failed", "AUTH_OK named a different device");
      }
      // a host that sent only a provisional WELCOME settles resume here, before updating the device store
      settleResume();
      const suite: 1 | 2 = secure?.suite() === 2 ? 2 : 1;
      security = { suite };
      const admitted = await store.update(offer.server_id, (current) => {
        // a first pairing's key is saved only now that the PC has admitted it (device.ts getDevice)
        const kept = current ?? (device.device_id === null ? device : undefined);
        if (!kept || kept.server_public_key !== device.server_public_key || kept.public_spki !== device.public_spki) {
          throw new MuxProtocolError("auth_changed", "Stored relay identity changed during authentication");
        }
        const discoveredRelay = direct === undefined && options.carrier !== undefined && relayFallbacks(kept.relay).includes(options.carrier)
          ? options.carrier : undefined;
        return {
          ...kept,
          device_id: frame.payload.device_id,
          ...(discoveredRelay === undefined ? {} : { relay: discoveredRelay }),
          ...(options.offerDirect ? { direct: frame.payload.direct ?? [] } : {}),
        };
      });
      if (options.signal?.aborted || !secure?.isOpen() || !mux || !welcome) return;
      if (passed) mux.receive(passed);
      mux.receive(welcome);
      if (answered) mux.receive(answered);
      mux.receive(bytes);
      if (receipt) { adapter.creditReceipt(receipt); mux.receive(receipt); }
      mux.authenticate(admitted.device_id ?? frame.payload.device_id);
      phase = "ready";
      clearTimeout(deadline);
      // resumable: selected with its window, signed in by AUTH, and the engine saw every frame that decrypted; else RS and RID go now
      if (resumeKeys && adapter.resumable && resumeWindow !== undefined && server.features?.includes(E2EE_RESUME) && countAtAuthOk === mux.stats.receivedFrames) {
        const wallNow = options.now ?? (options.clock === undefined ? Date.now : undefined);
        core = new ClientResume(resumeKeys, adapter, wallNow ? elapsedClock(baseClock, wallNow) : baseClock, resumeWindow);
      } else {
        if (offerResume && server.features?.includes(E2EE_RESUME)) console.warn("Ovis: this relay channel is not resumable: the engine did not see every frame of its setup");
        resumeKeys?.end();
        resumeKeys = undefined;
        adapter.stopKeeping();
      }
      const engine = mux;
      const channel: RelayChannel = { mux: engine, device: admitted, connectionId, sessionId: frame.payload.session_id, role: frame.payload.role, server,
        directCarriers: options.offerDirect ? frame.payload.direct ?? [] : [],
        ...(direct === undefined ? {} : { direct }),
        // a retired session (no longer resumable) carries on over its live carrier: only a held or closing one reads down
        get carrierOpen() { return phase === "ready" && !closing && core?.state !== "suspended" && socket.readyState === OPEN; },
        epochs: () => secure?.epochs() ?? { send: 0, receive: 0 },
        get security() { return security; },
        get resumable() { return core !== undefined && core.state !== "ended"; },
        get resume() { return core?.state === "ended" ? undefined : core; },
        suspend: () => { stop(new MuxProtocolError("internal_error", "Relay carrier suspended"), 4000, socket); },
        close: () => {
          if (closing) return;
          const closed = new MuxProtocolError("internal_error", "Relay channel closed");
          // from here the channel ends: a carrier lost while the GOAWAY drains ends it too, and is never resumed
          closing = true;
          // an attached carrier says GOAWAY first, retired or not, so a PC still holding the session does not park it;
          // a carrier that is already detached (held for a resume) has no one to tell
          if (core === undefined || !attached(socket) || !engine.active) { stop(closed); return; }
          // the session can no longer be resumed: its secret, RID and MAC keys go now, before anything is queued or sent;
          // only the live carrier's traffic cipher stays, for the drain
          wipeResume();
          // said before the socket closes: the PC ends the session instead of holding it for the window
          // the socket closes once the GOAWAY was handed to it, not when the engine is first idle: behind a full control
          // flight the engine idles with the GOAWAY still queued. A GOAWAY that never gets its turn is given CLOSE_DRAIN_MS.
          cancelDrain = baseClock.setTimeout(() => stop(closed), CLOSE_DRAIN_MS);
          // nothing new opens behind it: the carrier only drains what it already carries, and the GOAWAY
          engine.stopOpening();
          engine.enqueueControl({ type: FrameType.GOAWAY, flags: 0, stream_id: 0, payload: { code: "shutdown", last_open_id: engine.stats.lastOpenId, drain_ms: 0 } },
            undefined, () => { void engine.flush().then(() => stop(closed)); });
        } };
      if (core) laneHosts.set(core, {
        channel, adapter, rekeyEvery: rekeyInterval,
        record: (data) => carried(data),
        adopt: (next, carrier, peer, proof) => {
          // the proof and the PC's replay, which its counts name, before either reaches the engine
          adapter.grantReplay(peer.submitted);
          adapter.acknowledge(peer.received);
          carried(proof);
          socket = next;
          secure = carrier;
          adapter.resume({ send: (data) => carrier.send(data) }, peer.received);
        },
        lost: (from) => stop(new MuxProtocolError("internal_error", "Relay socket closed"), 4000, from),
      });
      resolve(channel);
    };
    /** A record of the live carrier: counted as it decrypted, then handed on in order. */
    const carried = (data: string | ArrayBuffer): void => {
      adapter.inbound(data);
      if (core) core.lastRecordAt = core.clock.now();
      incoming = incoming.then(() => receive(data)).catch(failed);
    };
    // the negotiated suite is set at AUTH_OK; nothing reads this before the channel is handed over
    let security: { readonly suite: 1 | 2 } = { suite: 1 };
    const failed = (error: unknown): void => stop(error instanceof Error ? error : new Error(String(error)));
    let handledWelcome = false;
    /** The interval the PC selected: every resumed carrier of this session rekeys at it too. */
    let rekeyInterval: number | undefined;
    /**
     * Handles WELCOME as it is decrypted, not in the queue `receive` reads it from, for two things that cannot
     * wait there. The strip check: a close handled before the queue runs would end the attempt as a lost socket that
     * the transport tries again, where a changed offer is final. And rekey: the records behind this WELCOME are
     * decrypted before that queue gets to it, and the PC switched before it sent it. A changed offer closes with 4012;
     * a WELCOME that cannot be read, that selects the check without a digest, or names no interval for rekey closes
     * with the protected setup's code.
     */
    const onWelcome = (data: string | ArrayBuffer): void => {
      if (handledWelcome || phase === "ready" || phase === "closed" || typeof data === "string" || !secure) return;
      const bytes = new Uint8Array(data);
      if (bytes[1] !== FrameType.WELCOME) return;
      try {
        const frame = decodeFrame(bytes);
        if (frame.type !== FrameType.WELCOME || frame.payload.provisional) return;
        handledWelcome = true;
        checkOffer(frame.payload);
        if (!frame.payload.features.includes(E2EE_REKEY)) return;
        if (frame.payload.rekey_every === undefined) throw new MuxProtocolError("protocol_error", "The PC selected rekey without an interval");
        rekeyInterval = frame.payload.rekey_every;
        secure.enableRekey(frame.payload.rekey_every);
      } catch (error) {
        stop(error instanceof Error ? error : new Error(String(error)),
          error instanceof SecurityOfferChangedError ? OFFER_CHANGED_CLOSE : PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE);
      }
    };
    /**
     * An event of the first socket that no longer speaks for the channel: the carrier was lost and the session is held
     * for a resume, or a resumed carrier replaced it. Its close codes, errors and frames change nothing then.
     */
    const firstStale = (): boolean => phase === "ready" && !attached(firstSocket);
    socket.onclose = (event) => {
      if (firstStale()) return;
      // said first: the secure channel's own close below would report a plain lost socket. Only the relay says it,
      // and only to a device that is pairing: the same code from a direct carrier's address (another host there, where
      // 4403 often means "forbidden") or to a sign-in is a lost socket like any other, so the race goes on to the relay
      const pairing = offer.code !== undefined || device.device_id === null;
      if (event.code === RELAY_NEW_SESSIONS_CLOSE && direct === undefined && pairing) stop(new RelayNewSessionsRefusedError());
      // a 1013 close after assigned, before the PC has ever answered, for a full room (pending eviction or MAX_CLIENTS on
      // the PC's first frame) is still the relay turning this device away: said before transport.onclose so the secure
      // channel does not report a plain lost socket and suppress fallback.
      if (roomFull(event) && direct === undefined && phase !== "assigned" && !heardPc) stop(new RelayRefusedError(event.code, event.reason));
      // The relay can end its wait before our timer fires. Its explicit absence is still the answer, not an AUTH error.
      if (event.code === 1013 && relayReportedAbsent && !heardPc) stop(new RelayPcOfflineError());
      if (phase === "assigned" && direct === undefined && RELAY_REFUSALS.has(event.code)) options.onRelayHeard?.(undefined);
      transport.onclose?.(event.code, event.reason);
      stop(phase !== "assigned" ? new MuxProtocolError("internal_error", "Relay socket closed")
        : direct === undefined && RELAY_REFUSALS.has(event.code) ? new RelayRefusedError(event.code, event.reason) : new RelayUnreachableError(event.code), 4000, firstSocket);
    };
    socket.onerror = () => {
      if (firstStale()) return;
      const error = phase === "assigned" ? new RelayUnreachableError(null) : new MuxProtocolError("internal_error", "Relay socket failed");
      transport.onerror?.(error);
      stop(error, 4000, firstSocket);
    };
    socket.onmessage = (event) => {
      if (phase === "closed" || firstStale()) return;
      if (phase !== "assigned") {
        if (typeof event.data !== "string" && !(event.data instanceof ArrayBuffer)) {
          stop(new MuxProtocolError("protocol_error", "Invalid relay carrier frame"));
          return;
        }
        if (!heardPc) {
          heardPc = true;
          options.onPcHeard?.();
          expect(ADMISSION_MS, () => new RelayAdmissionTimeoutError(phase === "auth" ? "auth" : phase === "welcome" ? "welcome" : "handshake"));
        }
        transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== "string" });
        return;
      }
      phase = "handshake";
      incoming = incoming.then(async () => {
        if (options.signal?.aborted) return;
        const assigned: unknown = typeof event.data === "string" ? JSON.parse(event.data) : null;
        if (!assigned || typeof assigned !== "object" || !("type" in assigned) || assigned.type !== "assigned"
          || !("connection_id" in assigned) || typeof assigned.connection_id !== "string"
          || !/^[0-9a-f]{32}$/.test(assigned.connection_id)) {
          throw new MuxProtocolError("protocol_error", "Invalid relay assignment");
        }
        connectionId = assigned.connection_id;
        const pcOnline = "pc_online" in assigned && typeof assigned.pc_online === "boolean" ? assigned.pc_online : undefined;
        if (direct === undefined) options.onRelayHeard?.(pcOnline);
        relayReportedAbsent = direct === undefined && pcOnline === false;
        phase = "welcome";
        if (direct !== undefined) options.onPcHeard?.();
        if (!heardPc) {
          if (direct === undefined) options.onAssigned?.(pcOnline);
          expect(options.pcAnswerMs ?? PC_ANSWER_MS, () => new RelayPcOfflineError());
        }
        const opened = Promise.withResolvers<void>();
        // stop() can close the carrier before `await opened.promise` is reached, rejecting `opened` synchronously
        opened.promise.catch(() => {});
        const channel = await openClientSecureChannel(transport, {
          daemonPublicKeyB64: offer.server_public_key, hybrid: options.noHybrid !== true,
          ...offerResume ? { onResumeKey: (key: Uint8Array) => { ask = key; } } : {},
          events: {
            onopen: () => opened.resolve(),
            onmessage: (data) => {
              onWelcome(data);
              if (phase !== "ready" && typeof data !== "string" && new Uint8Array(data)[1] === FrameType.AUTH_OK) countAtAuthOk = adapter.received + 1n;
              carried(data);
            },
            // a failed protected handshake ends with its own close, 4002, which the vendor sends only after reporting it
            onerror: (error) => { opened.reject(error); stop(error, secure?.isOpen() ? 4000 : PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, firstSocket); },
            onclose: () => { const error = new MuxProtocolError("internal_error", "Secure relay channel closed"); opened.reject(error); stop(error, 4000, firstSocket); },
          },
        });
        secure = channel;
        if (isClosed()) {
          channel.close(4000, "relay channel closed");
          transport.onclose?.(4000, "relay channel closed");
          return;
        }
        await opened.promise;
        if (!secure.isOpen()) return;
        const carrier = secure;
        if (ask) {
          const binding = channelBinding(carrier);
          if (binding) resumeKeys = ResumeClient.fromHandshake(ask, binding);
          else ask.fill(0);
          ask = undefined;
        }
        mux = new MuxEngine({
          role: "client", send: adapter.send,
          // Mux shutdown calls close before onClose(error). The latter closes the carrier with the actual reason.
          close: () => {},
          clock: adapter.clock,
          outboundWireByteLength: (bytes) => carrier.outboundWireByteLength(bytes),
          routingOverhead: 0, maxWireMessageBytes: 65536, limits, requestTimeoutMs: options.requestTimeoutMs,
          // an engine that fails or shuts down on its own: the resume secrets go before any stream's cleanup, and an
          // engine held with no carrier cannot send its SESSION_ERROR or run its timer on a stopped clock: its parked
          // send is released, so it finishes here
          onEnding: () => {
            wipeResume();
            if (!adapter.live) adapter.end();
          },
          // a missed PONG on a live resumable session is its carrier's loss, as a close is: held for a resume, whatever
          // order a wake's check and this deadline ran in, and its probe waits on (DESIGN 2.5, the clock answer)
          onProbeExpired: () => {
            const held = core;
            if (closing || phase !== "ready" || held?.state !== "live" || !held.adapter.resumable) return false;
            stop(new MuxProtocolError("timeout", "PONG timed out"), 4000, socket);
            return core?.state === "suspended";
          },
          onClose: (error) => stop(error),
        });
        adapter.bind(mux, { send: (data) => carrier.send(data) });
        mux.receiveLargeMessages();
        await send({ type: FrameType.HELLO, flags: 0, stream_id: 0,
          payload: { protocol: "ovis-mux", versions: [1], features: [...directFeatures, LARGE_WS_MESSAGES, SERVER_TIME_HEADER, ...offered], required_features: opensAll ? [ACCOUNT_OPENS_ALL_FEATURE] : [] } });
      }).catch(failed);
    };
  });
}

/** The page's monotonic clock. */
const pageClock: MuxClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

/** What a resume lane needs of the channel its attempt belongs to. */
interface LaneHost {
  readonly channel: RelayChannel;
  readonly adapter: ResumeAdapter;
  /** The session's rekey interval, for each resumed carrier from its first record. */
  readonly rekeyEvery: number | undefined;
  /** A record of the live carrier, once a lane's carrier is adopted. */
  record(data: string | ArrayBuffer): void;
  /** The proof arrived in time on `socket`: its carrier becomes the channel's live one (client step 7). */
  adopt(socket: RelaySocket, carrier: SecureChannel, peer: ResumeAnswer, proof: string | ArrayBuffer): void;
  /** The live carrier on `from` went. */
  lost(from: RelaySocket): void;
}
const laneHosts = new WeakMap<ClientResume, LaneHost>();

/** A relay's or a direct carrier's `assigned`, and what it said of the PC; null for anything else. */
function assignment(data: unknown): { readonly pcOnline?: boolean } | null {
  let value: unknown;
  try { value = typeof data === "string" ? JSON.parse(data) : null; } catch { return null; }
  if (typeof value !== "object" || value === null || !("type" in value) || value.type !== "assigned"
    || !("connection_id" in value) || typeof value.connection_id !== "string" || !/^[0-9a-f]{32}$/.test(value.connection_id)) return null;
  return "pc_online" in value && typeof value.pc_online === "boolean" ? { pcOnline: value.pc_online } : {};
}

/**
 * One lane of a resume attempt (2.5 "What each end does", the client's steps): the socket the options name, its
 * `assigned` read first, the attempt's request sent only then, and on the lane's answer the keys installed and the
 * receipt sent. The attempt (relay-resume.ts) decides every step; this only moves bytes. Resolves with the attempt's
 * channel once the PC's first record proved the resume on this lane.
 */
function openResumeLane(offer: RelayOffer, options: RelayChannelOptions, attempt: ClientResumeAttempt): Promise<RelayChannel> {
  const host = laneHosts.get(attempt.session);
  const direct = options.direct;
  const lane = host ? attempt.lane(direct === undefined ? "relay" : "direct") : null;
  if (!host || !lane) return Promise.reject(new RelayResumeMissedError());
  const refuse = (error: Error): Promise<RelayChannel> => { lane.closed(); return Promise.reject(error); };
  // a caller that already gave up gets no socket, no request and no answer
  if (options.signal?.aborted) return refuse(new DOMException("Relay connection aborted", "AbortError"));
  if (direct !== undefined && !isDirectCarrier(direct)) return refuse(new DirectCarrierUnusableError());
  if (typeof offer.relay !== "string" || !isWssOrigin(offer.relay) || options.carrier !== undefined && !isWssOrigin(options.carrier)) return refuse(new UnsafeRelayDestinationError("relay"));
  const socketFor = options.socket ?? ((address: string) => new WebSocket(address));
  const relay = options.carrier ?? offer.relay;
  return new Promise<RelayChannel>((resolve, reject) => {
    let settled = false;
    let proven = false;
    // the caller's signal owns the whole pending lane, through its assignment, its answer and its proof: an
    // abort ends the lane, so nothing of it signs, sends or installs afterwards, and then closes its socket. Its promise
    // is settled as aborted just before: ending the attempt's only lane ends the attempt, whose hook would call it a miss,
    // and settling runs nothing outside this function.
    const cancelled = (): void => {
      done(new DOMException("Relay connection aborted", "AbortError"));
      lane.closed();
    };
    options.signal?.addEventListener("abort", cancelled, { once: true });
    const done = (outcome: RelayChannel | Error): void => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", cancelled);
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    // the lane whose record proved the attempt settles itself
    attempt.onOver(() => {
      if (proven || attempt.proven && attempt.taken?.lane === lane) return;
      const code = lane.refusedWith;
      done(code === undefined ? new RelayResumeMissedError() : new RelayResumeRefusedError(code));
    });
    const serve = (socket: RelaySocket): void => {
      socket.binaryType = "arraybuffer";
      if (direct === undefined) lane.relay = relay;
      let keyed: SecureChannel | undefined;
      let answer: string | undefined;
      let firstFrame = true;
      lane.bind({
        get readyState() { return socket.readyState; },
        get named() { return socket.named; },
        close: () => {
          keyed?.close(4000, "resume lane done");
          socket.close(4000, "resume lane done");
          // the lane left its attempt: whoever opened it need not wait for a dead socket's close to come
          if (!proven) done(lane.refusedWith === undefined ? new RelayResumeMissedError() : new RelayResumeRefusedError(lane.refusedWith));
        },
      });
      const transport: Transport = {
        send: (data) => {
          if (socket.readyState !== OPEN) throw new MuxProtocolError("internal_error", "Relay socket is not open");
          socket.send(data);
        },
        close: (code = 4000, reason = "") => socket.close(code, reason),
        onmessage: null, onclose: null, onerror: null,
      };
      const ended = (error: Error = new RelayResumeMissedError()): void => {
        if (proven) { host.lost(socket); return; }
        done(error);
        lane.closed();
      };
      // a relay's socket that goes before any answer says nothing of the session: another relay may still have the PC
      const dropped = (code: number | null): Error | undefined => direct !== undefined ? undefined
        : code !== null && RELAY_REFUSALS.has(code) ? new RelayRefusedError(code) : new RelayUnreachableError(code);
      socket.onclose = (event) => { transport.onclose?.(event.code, event.reason); if (!keyed) ended(dropped(event.code)); };
      socket.onerror = () => { transport.onerror?.(new Error("Relay socket failed")); if (!keyed) ended(dropped(null)); };
      socket.onmessage = (event) => {
        if (keyed) { transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== "string" }); return; }
        if (firstFrame) {
          firstFrame = false;
          const assigned = assignment(event.data);
          // an observer reads this one frame and goes, whatever it is
          if (lane.role === "observer") { lane.observed(assigned !== null); done(new RelayResumeMissedError()); return; }
          if (assigned === null) { done(new MuxProtocolError("protocol_error", "Invalid relay assignment")); lane.invalid(); return; }
          const request = lane.assigned(direct === undefined ? assigned.pcOnline : undefined);
          if (request === null) { socket.close(4000, "resume lane done"); done(new RelayResumeMissedError()); return; }
          try { socket.send(request); } catch { ended(dropped(null)); return; }
          if (direct === undefined) options.onRelayHeard?.(assigned.pcOnline);
          return;
        }
        if (lane.role === "observer") { lane.observed(false); done(new RelayResumeMissedError()); return; }
        if (typeof event.data !== "string") { ended(); return; }
        const refusal = parseResumeRefusal(event.data);
        if (refusal !== null) {
          if (lane.refused(refusal)) done(new RelayResumeRefusedError(refusal));
          else { socket.close(4000, "resume lane done"); done(new RelayResumeMissedError()); }
          return;
        }
        const taken = lane.answer(event.data);
        if (taken.kind === "end") { done(new RelayResumeMissedError()); return; }
        if (taken.kind === "ignored") return;
        answer = event.data;
        const carrier = openKeyedChannel(transport, {
          role: "client", keys: taken.keys,
          events: {
            onmessage: (data) => {
              if (proven) { host.record(data); return; }
              // the gate of client step 7: whose record it is, then the deadline, before it is counted or handed on;
              // only the PC's RECEIVED frame is its proof, and anything else ends the lane
              if (!isReceipt(data)) { lane.closed(); return; }
              if (!lane.firstRecord()) return;
              proven = true;
              host.adopt(socket, carrier, taken.peer, data);
              done(host.channel);
            },
            onclose: () => ended(),
            onerror: () => ended(),
          },
          // the same answer again is a repeat on a carrier whose keys are installed; other text closes that carrier
          onText: (text) => { if (text !== answer) carrier.close(PROTECTED_RECORD_FAILED_CLOSE_CODE, "Unexpected text message"); },
        });
        if (host.rekeyEvery !== undefined) carrier.enableRekey(host.rekeyEvery);
        keyed = carrier;
        // the receipt: the first record under these keys, and all this lane sends before the PC's proof
        void carrier.send(host.adapter.ownReceipt().slice().buffer).catch(() => {});
      };
    };
    let socket: RelaySocket;
    try { socket = socketFor(direct === undefined ? clientUrl(relay, offer.server_id) : new URL("/v1/ws?v=1", direct).href); }
    catch { lane.closed(); done(new RelayUnreachableError(null)); return; }
    serve(socket);
  });
}

function clientUrl(relay: string, serverId: string): string {
  const url = new URL("/v1/ws", relay);
  url.searchParams.set("server_id", serverId);
  url.searchParams.set("role", "client");
  url.searchParams.set("v", "1");
  return url.href;
}

/**
 * Whether the PC answers on a direct carrier, proven and nothing more: the socket is opened, the PC
 * assigns it, and the Noise handshake to the key the offer pins completes; then it is closed before
 * HELLO, so the PC holds no session for it. False for anything else within `ms`, a host at the
 * address that is not the PC included.
 */
export async function probeDirect(offer: RelayOffer, direct: string, socketFor: (url: string) => RelaySocket, ms: number, signal?: AbortSignal): Promise<boolean> {
  return (await probePc(offer, { direct }, socketFor, ms, signal)).kind === "answered";
}

/**
 * What a probe of the PC found: it `answered` (the Noise handshake to its pinned key completed, `ms`
 * from the carrier's `assigned` frame, so one round trip to the PC and back), the carrier assigned the
 * connection and no PC answered in time (`silent`: offline, for a relay), the relay turned this device away
 * (`refused`: a close of RELAY_REFUSALS before it assigned the connection, or a full room's after it), or the carrier failed with nothing said (`unreachable`: no assignment,
 * an error or a dropped socket; a relay's HTTP 429 before the upgrade looks the same to a browser).
 * `offlineGraceMs` (relays only): once the relay's `assigned` says no PC is connected (`pc_online: false`), the probe
 * waits only this long more for one before it is `silent`; one that says nothing of the PC gets the full `ms`.
 * `pcOnline`: the relay has it connected.
 */
export type PcProbe = { readonly kind: "answered"; readonly ms: number } | { readonly kind: "silent"; readonly pcOnline?: true } | { readonly kind: "refused" } | { readonly kind: "unreachable" };

export function probePc(offer: RelayOffer, via: { readonly direct: string } | { readonly relay: string; readonly offlineGraceMs?: number }, socketFor: (url: string) => RelaySocket, ms: number, signal?: AbortSignal): Promise<PcProbe> {
  const unreachable: PcProbe = { kind: "unreachable" };
  if (signal?.aborted) return Promise.resolve(unreachable);
  if ("direct" in via ? !isDirectCarrier(via.direct) : !isWssOrigin(via.relay) || typeof offer.server_id !== "string" || !SERVER_ID_PATTERN.test(offer.server_id)) return Promise.resolve(unreachable);
  return new Promise<PcProbe>((resolve) => {
    const url = new URL("/v1/ws", "direct" in via ? via.direct : via.relay);
    if ("relay" in via) {
      url.searchParams.set("server_id", offer.server_id);
      url.searchParams.set("role", "client");
    }
    url.searchParams.set("v", "1");
    let socket: RelaySocket;
    try { socket = socketFor(url.href); } catch { resolve(unreachable); return; }
    socket.binaryType = "arraybuffer";
    let secure: SecureChannel | undefined;
    let settled = false;
    let assignedAt: number | undefined;
    let silent: PcProbe = { kind: "silent" };
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const settle = (answer: PcProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      signal?.removeEventListener("abort", aborted);
      secure?.close(4000, "probe done");
      // a handshake that never finished keeps retrying until its carrier says it closed
      transport.onclose?.(4000, "probe done");
      socket.close(4000, "probe done");
      resolve(answer);
    };
    const failed = (): void => settle(assignedAt === undefined ? unreachable : silent);
    const timer = setTimeout(failed, ms);
    const aborted = (): void => settle(unreachable);
    signal?.addEventListener("abort", aborted, { once: true });
    const transport: Transport = {
      // a send that throws ends the probe from a later turn, once the handshake's retry exists to be stopped
      send: (data) => {
        if (socket.readyState !== OPEN) return;
        try { socket.send(data); } catch { queueMicrotask(failed); }
      },
      close: failed,
      onmessage: null, onclose: null, onerror: null,
    };
    let assigned = false;
    socket.onerror = () => settle(unreachable);
    socket.onclose = (event) => {
      if ("relay" in via && (assigned ? roomFull(event) : RELAY_REFUSALS.has(event.code))) settle({ kind: "refused" });
      else if (event.code === 1006) settle(unreachable);
      else failed();
    };
    socket.onmessage = (event) => {
      if (settled) return;
      if (assigned) { transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== "string" }); return; }
      assigned = true;
      let value: unknown;
      try { value = typeof event.data === "string" ? JSON.parse(event.data) : null; } catch { value = null; }
      if (typeof value !== "object" || value === null || !("type" in value) || value.type !== "assigned") { settle(unreachable); return; }
      const started = performance.now();
      assignedAt = started;
      if ("pc_online" in value && value.pc_online === true) silent = { kind: "silent", pcOnline: true };
      if ("relay" in via && via.offlineGraceMs !== undefined && "pc_online" in value && value.pc_online === false) {
        if (via.offlineGraceMs <= 0) { failed(); return; }
        graceTimer = setTimeout(failed, via.offlineGraceMs);
      }
      // a handshake to another key is no answer from the PC: nothing is known of it
      void openClientSecureChannel(transport, {
        daemonPublicKeyB64: offer.server_public_key,
        events: { onopen: () => settle({ kind: "answered", ms: Math.round(performance.now() - started) }), onmessage: () => {}, onerror: () => settle(unreachable), onclose: failed },
      }).then((channel) => { secure = channel; if (settled) channel.close(4000, "probe done"); }, () => settle(unreachable));
    };
  });
}

export function orderDirectRoutes(carriers: readonly string[], worked?: string): string[] {
  const rank = (carrier: string): number => isTailnetCarrier(carrier) ? 1 : 0;
  return carriers.map((carrier, index) => ({ carrier, index }))
    .sort((a, b) => rank(a.carrier) - rank(b.carrier) || Number(b.carrier === worked) - Number(a.carrier === worked) || a.index - b.index)
    .map(({ carrier }) => carrier);
}

/**
 * Opens a channel, or one resume attempt's lanes (`options.resume`), through whichever of the PC's relays has it: `first`
 * (`offer.relay` by default) is asked first, then the remaining Ovis-owned relays (`relayFallbacks`) beside it, as
 * searchRelays says. A pairing code is still used once: only the lane the PC was heard on goes on, and a code is sent
 * after that. Self-hosted relays never fall back.
 */
export async function openRelayChannelWithFallback<O extends Pick<RelayChannelOptions, "carrier" | "signal" | "resume" | "clock" | "onAssigned" | "onRelayHeard" | "onPcHeard">>(
  offer: RelayOffer, options: O, open: (offer: RelayOffer, options: O) => Promise<RelayChannel>, first = offer.relay,
  mayFallBack: () => boolean = () => true,
): Promise<{ channel: RelayChannel; relay: string }> {
  const fallbacks = relayFallbacks(offer.relay);
  const start = first === offer.relay || fallbacks.includes(first) ? first : offer.relay;
  const { resume } = options;
  // a resume attempt is not over while a relay is still to be asked for it
  const release = resume?.reserve();
  try {
    const { opened, relay } = await searchRelays<RelayChannel>({
      relays: [...new Set([start, offer.relay, ...fallbacks])],
      open: (relay, lane) => open(offer, {
        ...options,
        ...(relay === offer.relay ? {} : { carrier: relay }),
        signal: options.signal ? AbortSignal.any([options.signal, lane.signal]) : lane.signal,
        // a relay without the PC is told of once no other one has it either (onAway)
        onAssigned: (pcOnline?: boolean) => { if (pcOnline !== false) options.onAssigned?.(pcOnline); },
        onRelayHeard: (pcOnline: boolean | undefined) => {
          options.onRelayHeard?.(pcOnline);
          if (pcOnline === false) lane.absent();
        },
        onPcHeard: () => { lane.reached(); options.onPcHeard?.(); },
      }),
      endOf: relayLaneEnd,
      // the PC's word on one lane of a resume attempt holds for every relay
      mayAsk: () => mayFallBack() && (resume === undefined || resume.current && !resume.pcAnswered),
      onAway: () => options.onAssigned?.(false),
      drop: (channel) => channel.close(),
      clock: options.clock ?? pageClock,
    });
    return { channel: opened, relay };
  } finally { release?.(); }
}

function relayLaneEnd(error: unknown): RelayLaneEnd {
  if (error instanceof RelayPcOfflineError) return "away";
  if (error instanceof RelayRefusedError || error instanceof RelayResumeMissedError || error instanceof RelayResumeRefusedError) return "done";
  // internal_error: the relay's socket went while the lane waited for the PC
  return error instanceof RelayUnreachableError || error instanceof MuxProtocolError && error.code === "internal_error" ? "again" : "final";
}
