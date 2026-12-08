/**
 * A relay client's side of a connection to a PC: Noise NK to its key, then Ovis Mux v1 admission with a device key
 * (docs/relay.md).
 */
import type { DeviceKind } from "./access.ts";
import { PENDING_MS, pairFingerprint, signPairProof } from "./pair-fingerprint.ts";
import { ACCOUNT_APPROVAL } from "./relay-mux.ts";
import { channelBinding, openClientSecureChannel } from "./relay-e2ee.ts";
import { fromBase64Url, PAIR_APPROVAL_MS, pairCommitment, pairDigits, randomPairNonce, toBase64Url } from "./relay-pair-sas.ts";
import type { SecureChannel, Transport } from "./relay-e2ee.ts";
import { ACCOUNT_FEATURE, ACCOUNT_LISTING_ERRORS, ACCOUNT_OPENS_ALL_FEATURE, decodeFrame, DIRECT_CARRIER, DIRECT_TAILNET, FrameType, isDirectCarrier, isTailnetCarrier, KEY_PROOF_FEATURE, LARGE_WS_MESSAGES, LIMITS_V1, MuxProtocolError, PAIR_INTENT_ACCOUNT, PAIR_INTENT_PC, PAIR_INTENT_VOUCHED, PAIR_PC_PROOF, PAIR_SAS_FEATURE, PC_CODE_ACCOUNT_ONLY, RELAY_HINTS, RELAY_PROTOCOL, SERVER_TIME_HEADER } from "./relay-mux.ts";
import { hintedRelay, hintedRelays, relayCandidates } from "./relay-regions.ts";
import { MuxEngine, MUX_SETUP_MS } from "./relay-mux-engine.ts";
import type { MuxOptions, SessionFrame } from "./relay-mux-engine.ts";
import type { PairApprover } from "./relay-mux.ts";
import { isWssOrigin, SERVER_ID_PATTERN } from "./relay-offer.ts";
import type { RelayOffer } from "./relay-offer.ts";
import { relayFallback } from "./relay-regions.ts";
import { getDevice, sign } from "./relay-device.ts";
import { accountDeviceId } from "./account-records.ts";
import { RELAY_CLIENTS_FULL, RELAY_NEW_SESSIONS_CLOSE, RELAY_OVER_CAP_CLOSE, RELAY_PENDING_FULL } from "./relay-pass.ts";
import type { RelayDevice, RelayDeviceStore } from "./relay-device.ts";

export class AccountOpenUnsupportedError extends Error {
  constructor() {
    super("The PC did not negotiate account open");
    this.name = "AccountOpenUnsupportedError";
  }
}

export class UnsafeRelayDestinationError extends Error {
  readonly code = "unsafe_relay_destination";
  constructor(readonly field: "relay" | "server_id") {
    super(`Invalid relay destination: ${field}`);
    this.name = "UnsafeRelayDestinationError";
  }
}

export class TargetAccountPcError extends Error {
  constructor() { super("That PC is in an account. Add it from that account."); }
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
 * The relay's closes that turn a client away (relay/core.ts CLOSE): TRY_AGAIN (busy: too many clients for the PC) and
 * POLICY. Only before the relay assigns a socket are they read as its refusal; a close after it is read as any other.
 */
const RELAY_REFUSALS: ReadonlySet<number> = new Set([1008, 1013]);

/** The relay reached and turned this device away before assigning it (busy, or a policy): nothing is known of the PC. */
export class RelayRefusedError extends RelayUnreachableError {
  constructor(closeCode: number) {
    super(closeCode);
    this.message = `The relay turned this device away (${closeCode})`;
    this.name = "RelayRefusedError";
  }
}

/**
 * The relay closed this client RELAY_NEW_SESSIONS_CLOSE: the PC named it as a device new to it while its relay pass
 * allows no new sessions (relay/README.md, "New sessions"). Only a device that was pairing hears it; ones the PC
 * knows still sign in.
 */
export class RelayNewSessionsRefusedError extends Error {
  readonly code = "new_sessions_refused";
  constructor() {
    super("The relay takes no new devices for this PC");
    this.name = "RelayNewSessionsRefusedError";
  }
}

/**
 * The relay closed this metered client session RELAY_OVER_CAP_CLOSE (4430) because the PC reached
 * the relay's monthly byte cap; control-channel sessions (`?channel=control`) remain open.
 */
export class RelayOverCapError extends Error {
  readonly code = "relay_over_cap";
  constructor() {
    super("The relay reached its data limit for this PC");
    this.name = "RelayOverCapError";
  }
}

export class RelayAdmissionTimeoutError extends Error {
  readonly code = "admission_timeout";
  constructor(readonly phase: "handshake" | "welcome" | "auth") {
    super(`The PC did not finish the connection (${phase})`);
    this.name = "RelayAdmissionTimeoutError";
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
/**
 * How long a window that signs AUTH for this side (`signAuth`) has to answer. The PC ends its setup MUX_SETUP_MS after it
 * accepted the connection and does not wait longer for a signature, so the signature must come well inside that.
 */
export const WINDOW_SIGN_MS = 7_000;
const PAIR_APPROVAL_GRACE_MS = 5_000;

export interface RelaySocket {
  binaryType: BinaryType;
  /** a WebSocket's: 1 while open; 2 once it is closing, before any close event */
  readonly readyState: number;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
}
export interface RelayChannelOptions {
  readonly store: RelayDeviceStore;
  readonly socket?: (url: string) => RelaySocket;
  readonly label?: string;
  readonly kind?: DeviceKind;
  readonly signal?: AbortSignal;
  readonly onClose?: (error: Error) => void;
  readonly pcAnswerMs?: number;
  /** The relay took the socket the channel will keep. Older relays do not report whether the PC is there. */
  readonly onAssigned?: (pcOnline?: boolean) => void;
  /**
   * Asked when the relay's `assigned` says no PC is connected to it (`pc_online: false`): true fails the open at once as
   * the PC away (RelayPcOfflineError), before any Noise message, instead of waiting `pcAnswerMs` for it. Only an attempt
   * that has another relay left to try says true (openRelayChannelWithFallback); an older relay says nothing of the PC.
   */
  readonly leavePcOffline?: () => boolean;
  readonly carrier?: string;
  readonly requestTimeoutMs?: MuxOptions["requestTimeoutMs"];
  /**
   * A new device with no pairing code pairs by comparing digits (shared/relay-pair-sas.ts): this
   * shows them, and resolves once the person says the PC shows the same. Without it such a device
   * cannot pair. The PC's owner still has to approve it there. `approveOn`: the PC itself approves it on its own screen
   * (a first join), named by its system; absent when a device of the account may.
   */
  readonly compare?: (digits: string, approveOn?: PairApprover) => Promise<void>;
  /**
   * A signed-in client's account key: a new pairing signs in with it instead of a key of its own
   * for this PC, so the row it gets is the account's to link (docs/account.md, rule 2).
   */
  readonly accountKey?: { readonly private_key: CryptoKey; readonly public_spki: string };
  /**
   * What a comparison asks for, shown in the approval prompt: this PC only, or the account; `pc` by default.
   * `vouched`: a PC's server pairing with another PC of its account (PAIR_INTENT_VOUCHED).
   */
  readonly intent?: "pc" | "account" | "vouched";
  readonly pcProof?: { readonly publicKey: string; answer(frame: string, binding: string): string | null; waiting(): void };
  readonly pcCodeAdd?: boolean;
  /**
   * A comparison only: told what the PC selected in its answer to HELLO, before PAIR_REQUEST goes out. A throw
   * ends the attempt there with that error, and nothing is sent to pair.
   */
  readonly beforeRequest?: (server: RelayServerInfo) => void;
  /**
   * Open the channel on one of the PC's direct carriers (`ws://<private IPv4>:<port>`, docs/relay.md
   * "Direct on the same network") instead of through the relay: signed-in sessions and six-digit code
   * pairing are allowed; codeless digit-comparison pairing stays on the relay.
   */
  readonly direct?: string;
  /**
   * Offer ACCOUNT_OPENS_ALL_FEATURE in HELLO (device table T34, G5): a client signing in with its registered sign-in
   * key, so a PC with the release on may answer held, not_listed or admission instead of a bare auth failure.
   */
  readonly accountOpensAll?: boolean;
  /** Sign account AUTH outside this client, without giving it the sign-in key. */
  readonly signAuth?: (nonce: Uint8Array, serverId: string) => Promise<string>;
  /**
   * Offer KEY_PROOF_FEATURE (device table T71, T72): a pairing by code proves its key over the PC's KEY_CHALLENGE and
   * on KEY_PENDING reports the fingerprint it computed from this offer's server_id, that challenge and its own key.
   * Nothing the PC or the relay sends is shown as a fingerprint.
   */
  readonly keyProof?: (fingerprint: string) => void;
  /** Offer DIRECT_CARRIER, so the PC names its direct carriers in AUTH_OK: only a client that can open them. */
  readonly offerDirect?: boolean;
  /** With offerDirect, also offer DIRECT_TAILNET: only a client that can open a carrier on a Tailscale address. */
  readonly offerTailnet?: boolean;
  /**
   * Race the relays this PC can be reached on (`relayCandidates` of the carrier, the offer's relay and the relays the PC
   * last named): through the first whose answer to the relay's own ping comes back (`raceRelays`), every other socket
   * closed before any Noise message. With one candidate nothing is raced.
   */
  readonly race?: boolean;
  /** With `race`: the first candidate's head start, the others opened only if its pong is not back by then. */
  readonly raceHeadStartMs?: number;
  /** Optional client channel (`control` stays open past a metered relay byte cap within its control bucket). */
  readonly channel?: "control";
  /**
   * Additional eligible Ovis relay hints (e.g. from the account directory or an answered probe) included in
   * `relayCandidates` when the saved device has no authenticated AUTH_OK relay list yet. Never trades a
   * self-hosted relay or overrides `stored.relays`.
   */
  readonly extraRelays?: readonly string[];
  /**
   * Told, before any Noise message, the relays this attempt could use and the one it goes through: null when a race
   * found none of them answering.
   */
  readonly onRelay?: (relay: string | null, candidates: readonly string[]) => void;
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
   */
  readonly carrierOpen: boolean;
  readonly directCarriers?: readonly string[];
  readonly direct?: string;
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
  /** WELCOME's `min_supported_client`: the oldest client this PC supports (server/relay/client-floor.ts) */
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
  if (typeof offer.relay !== "string" || !isWssOrigin(offer.relay)) throw new UnsafeRelayDestinationError("relay");
  if (options.carrier !== undefined && !isWssOrigin(options.carrier)) throw new UnsafeRelayDestinationError("relay");
  if (typeof offer.server_id !== "string" || !SERVER_ID_PATTERN.test(offer.server_id)) throw new UnsafeRelayDestinationError("server_id");
  const direct = options.direct;
  if (direct !== undefined && !isDirectCarrier(direct)) throw new DirectCarrierUnusableError();
  options.signal?.throwIfAborted();
  const store = options.store;
  const stored = await beforeSocket(getDevice(offer, store, options.label, options.accountKey), options.signal);
  const signAuth = offer.code === undefined ? options.signAuth : undefined;
  const device = signAuth ? { ...stored, device_id: accountDeviceId(offer.server_id, stored.public_spki) } : stored;
  if (direct !== undefined && device.device_id === null && offer.code === undefined) throw new DirectCarrierUnusableError();
  options.signal?.throwIfAborted();
  const socketFor = options.socket ?? ((address: string) => new WebSocket(address));
  const first = options.carrier ?? offer.relay;
  const allowed = direct === undefined
    ? relayCandidates([first, offer.relay, ...(options.race === true ? (options.extraRelays ?? []) : [])], stored.relays)
    : [first];
  const candidates = direct === undefined && options.race === true ? allowed : [allowed[0] ?? first];
  let raced: RacedRelay | undefined;
  if (candidates.length > 1) {
    try { raced = await raceRelays(offer.server_id, candidates, socketFor, ASSIGNMENT_MS, options.signal, options.raceHeadStartMs, options.channel); }
    catch (error) { options.onRelay?.(null, candidates); throw error; }
  }
  // one relay left to go to is that one, though it is not the one asked for first (the PC no longer names that one)
  const relay = raced?.relay ?? candidates[0] ?? first;
  if (direct === undefined) options.onRelay?.(relay, candidates);
  // an abort between the race and the channel below would find no one listening: the socket that won closes with it
  if (options.signal?.aborted) { raced?.socket.close(4000, "relay race done"); options.signal.throwIfAborted(); }
  // the PC behind a direct carrier is the one it is: nothing to route, and nothing for the network to read
  const socket = raced?.socket ?? socketFor(direct === undefined ? clientUrl(relay, offer.server_id, options.channel) : new URL("/v1/ws?v=1", direct).href);
  socket.binaryType = "arraybuffer";
  return new Promise<RelayChannel>((resolve, reject) => {
    let phase: "assigned" | "handshake" | "welcome" | "pair" | "auth" | "ready" | "closed" = "assigned";
    const comparing = offer.code === undefined && device.device_id === null && (options.compare !== undefined || options.intent === "vouched");
    // an older PC selects none of these; a comparison names what it asks for, so the PC's prompt can say it
    const offered: readonly string[] = comparing
      ? [ACCOUNT_FEATURE, PAIR_SAS_FEATURE, options.intent === "account" ? PAIR_INTENT_ACCOUNT : options.intent === "vouched" ? PAIR_INTENT_VOUCHED : PAIR_INTENT_PC, ...(options.intent === "vouched" ? [PAIR_PC_PROOF] : []),
        // and reads why a PC refused it when the account service did not answer that PC (account_unreachable)
        ...(options.intent === "account" ? [ACCOUNT_LISTING_ERRORS] : [])]
      : [ACCOUNT_FEATURE,
        ...options.accountOpensAll === true ? [ACCOUNT_OPENS_ALL_FEATURE, ACCOUNT_APPROVAL] : [],
        ...options.keyProof !== undefined && offer.code !== undefined ? [KEY_PROOF_FEATURE] : [],
        ...options.pcCodeAdd && offer.code !== undefined ? [PC_CODE_ACCOUNT_ONLY] : [], ...offer.code === undefined ? [ACCOUNT_LISTING_ERRORS] : []];
    const hinted: readonly string[] = [RELAY_HINTS, ...options.offerDirect ? [DIRECT_CARRIER, ...options.offerTailnet ? [DIRECT_TAILNET] : []] : []];
    let phoneNonce: Uint8Array | undefined;
    let binding: Uint8Array | undefined;
    let challenge: Uint8Array | undefined;
    /** set once PAIR_CONFIRM went out: before it, AUTH_OK would be a PC skipping the comparison on this phone */
    let confirmed = false;
    let keyProof: { readonly fingerprint: string; readonly shown: boolean } | undefined;
    let secure: SecureChannel | undefined;
    let mux: MuxEngine | undefined;
    let connectionId = "";
    const limits = { ...LIMITS_V1 };
    let welcome: Uint8Array | undefined;
    let passed: Uint8Array | undefined;
    /** the nonce of a provisional WELCOME this phone signed in on, and the PC's answer to HELLO that may follow it */
    let provisionalNonce: string | undefined;
    let answered: Uint8Array | undefined;
    let server: RelayServerInfo = { version: "", relayProtocol: RELAY_PROTOCOL };
    let receipt: Uint8Array | undefined;
    let incoming = Promise.resolve();
    const isClosed = (): boolean => phase === "closed";
    const stop = (error: Error): void => {
      if (phase === "closed") return;
      const admitted = phase === "ready";
      phase = "closed";
      clearTimeout(deadline);
      options.signal?.removeEventListener("abort", aborted);
      mux?.carrierLost();
      secure?.close(4000, "relay channel closed");
      // a handshake that never finished keeps retrying until its carrier says it closed
      transport.onclose?.(4000, "relay channel closed");
      socket.close(4000, "relay channel closed");
      if (admitted) options.onClose?.(error);
      else reject(error);
    };
    const aborted = (): void => stop(new DOMException("Relay connection aborted", "AbortError"));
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
    const receive = async (data: string | ArrayBuffer): Promise<void> => {
      if (phase === "closed") return;
      if (typeof data === "string") throw new MuxProtocolError("protocol_error", "Expected binary mux frame");
      const bytes = new Uint8Array(data);
      if (phase === "ready") { mux?.receive(bytes); return; }
      const frame = decodeFrame(bytes);
      if (options.accountOpensAll && phase === "welcome" && frame.type === FrameType.SESSION_ERROR && frame.payload.code === "unsupported_extension") throw new AccountOpenUnsupportedError();
      if (frame.type === FrameType.SESSION_ERROR) throw new MuxProtocolError(frame.payload.code, frame.payload.message, frame.payload.receipts, frame.payload.hold);
      if (frame.type === FrameType.RECEIVED) {
        if (!mux || frame.payload > mux.stats.submitted) throw new MuxProtocolError("protocol_error", "Receipt exceeds submitted frames");
        receipt = bytes;
        return;
      }
      if (phase === "welcome" && frame.type === FrameType.WELCOME) {
        if (comparing && frame.payload.provisional && !passed) { passed = bytes; return; }
        // before any credential: a PC of another relay generation is an update, not a pairing
        if (frame.payload.relay_protocol !== RELAY_PROTOCOL) throw new MuxProtocolError("unsupported_version", `The PC speaks relay protocol ${frame.payload.relay_protocol}`);
        server = { version: frame.payload.server_version, relayProtocol: frame.payload.relay_protocol, features: frame.payload.features, minSupportedClient: frame.payload.min_supported_client };
        if (frame.payload.features.some((feature) => !offered.includes(feature))) throw new MuxProtocolError("unsupported_extension", "Server selected unoffered features");
        if (options.accountOpensAll) {
          // Account AUTH is sent only after the PC's final, authenticated feature selection.
          if (frame.payload.provisional) { passed = bytes; provisionalNonce = frame.payload.nonce; return; }
          if (provisionalNonce !== undefined && provisionalNonce !== frame.payload.nonce) throw new MuxProtocolError("protocol_error", "The PC's answer to HELLO changed its WELCOME");
          if (!frame.payload.features.includes(ACCOUNT_OPENS_ALL_FEATURE)) throw new AccountOpenUnsupportedError();
        }
        phase = "auth";
        Object.assign(limits, frame.payload.limits);
        welcome = bytes;
        provisionalNonce = frame.payload.provisional ? frame.payload.nonce : undefined;
        if (comparing) {
          options.beforeRequest?.(server);
          // an older PC pairs only with a code from its QR code
          if (!frame.payload.features.includes(PAIR_SAS_FEATURE)) throw new MuxProtocolError("unsupported_extension", "The PC cannot pair without a code");
          binding = secure ? channelBinding(secure) : undefined;
          if (!binding) throw new MuxProtocolError("internal_error", "The relay channel has no binding");
          phoneNonce = randomPairNonce();
          phase = "pair";
          expect(PAIR_APPROVAL_MS + PAIR_APPROVAL_GRACE_MS, () => new RelayAdmissionTimeoutError("auth"));
          mux?.extendSetup(PAIR_APPROVAL_MS + PAIR_APPROVAL_GRACE_MS);
          await send({ type: FrameType.PAIR_REQUEST, flags: 0, stream_id: 0,
            payload: { label: device.label, public_key: device.public_spki, commitment: toBase64Url(pairCommitment(binding, device.public_spki, phoneNonce)), ...(options.pcProof ? { server_key: options.pcProof.publicKey } : {}), ...(options.kind === undefined ? {} : { kind: options.kind }) } });
        } else if (offer.code !== undefined) {
          if (options.pcCodeAdd && frame.payload.features.includes(PC_CODE_ACCOUNT_ONLY)) throw new TargetAccountPcError();
          await send({ type: FrameType.PAIR, flags: 0, stream_id: 0,
            payload: { code: offer.code, label: device.label, public_key: device.public_spki, ...(options.kind === undefined ? {} : { kind: options.kind }) } });
        } else {
          if (device.device_id === null) throw new MuxProtocolError("auth_failed", "Pair this device first");
          const nonce = Uint8Array.from(atob(frame.payload.nonce.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
          const signature = await (signAuth ? signAuth(nonce, offer.server_id) : sign(device, nonce, offer.server_id));
          options.signal?.throwIfAborted();
          await send({ type: FrameType.AUTH, flags: 0, stream_id: 0,
            payload: { scheme: "device-key", device_id: device.device_id, signature } });
        }
        return;
      }
      if (phase === "pair" && frame.type === FrameType.PAIR_CHALLENGE && binding && phoneNonce) {
        challenge = bytes;
        phase = "auth";
        if (options.intent === "vouched") {
          const proof = frame.payload.server_challenge && options.pcProof?.answer(frame.payload.server_challenge, toBase64Url(binding));
          if (!options.pcProof || !proof || !server.features?.includes(PAIR_PC_PROOF)) throw new MuxProtocolError("auth_failed", "Missing PC identity proof");
          await send({ type: FrameType.PAIR_REVEAL, flags: 0, stream_id: 0, payload: { nonce: toBase64Url(phoneNonce), server_proof: proof } });
          confirmed = true;
          await send({ type: FrameType.PAIR_CONFIRM, flags: 0, stream_id: 0, payload: { confirmed: true } });
          options.pcProof.waiting();
          return;
        }
        const digits = pairDigits(binding, device.public_spki, phoneNonce, fromBase64Url(frame.payload.nonce));
        await send({ type: FrameType.PAIR_REVEAL, flags: 0, stream_id: 0, payload: { nonce: toBase64Url(phoneNonce) } });
        // never awaited here: the PC's refusal or timeout must still come through while the person looks
        void options.compare?.(digits, frame.payload.approve_on).then(() => {
          if (phase !== "auth") return;
          confirmed = true;
          return send({ type: FrameType.PAIR_CONFIRM, flags: 0, stream_id: 0, payload: { confirmed: true } });
        }).catch(failed);
        return;
      }
      // one challenge per pairing: a second one, or one to a device that did not ask, ends the attempt
      if (phase === "auth" && frame.type === FrameType.KEY_CHALLENGE && offer.code !== undefined && options.keyProof !== undefined && keyProof === undefined) {
        const fingerprint = await pairFingerprint(offer.server_id, frame.payload.challenge, device.public_spki);
        const signature = await signPairProof(offer.server_id, frame.payload.challenge, device.public_spki, device.private_key);
        expect(PENDING_MS + PAIR_APPROVAL_GRACE_MS, () => new RelayAdmissionTimeoutError("auth"));
        mux?.extendSetup(PENDING_MS + PAIR_APPROVAL_GRACE_MS);
        await send({ type: FrameType.KEY_PROVE, flags: 0, stream_id: 0, payload: { signature } });
        keyProof = { fingerprint, shown: false };
        return;
      }
      if (phase === "auth" && frame.type === FrameType.KEY_PENDING && keyProof !== undefined) {
        if (!keyProof.shown) {
          expect(PENDING_MS + PAIR_APPROVAL_GRACE_MS, () => new RelayAdmissionTimeoutError("auth"));
          mux?.extendSetup(PENDING_MS + PAIR_APPROVAL_GRACE_MS);
          options.keyProof?.(keyProof.fingerprint);
        }
        keyProof = { ...keyProof, shown: true };
        return;
      }
      // a PC that selects something (the account feature) answers HELLO after the provisional WELCOME this
      // phone already signed in on: the same nonce, so the sign-in stands, and only what it selected is new
      if (phase === "auth" && frame.type === FrameType.WELCOME && !frame.payload.provisional && provisionalNonce !== undefined && !answered) {
        if (frame.payload.nonce !== provisionalNonce || frame.payload.relay_protocol !== RELAY_PROTOCOL) throw new MuxProtocolError("protocol_error", "The PC's answer to HELLO changed its WELCOME");
        if (frame.payload.features.some((feature) => !offered.includes(feature))) throw new MuxProtocolError("unsupported_extension", "Server selected unoffered features");
        server = { version: frame.payload.server_version, relayProtocol: frame.payload.relay_protocol, features: frame.payload.features, minSupportedClient: frame.payload.min_supported_client };
        answered = bytes;
        return;
      }
      if (phase !== "auth" || frame.type !== FrameType.AUTH_OK) {
        throw new MuxProtocolError("protocol_error", "Unexpected frame before AUTH_OK");
      }
      if (comparing && !confirmed) throw new MuxProtocolError("protocol_error", "AUTH_OK before the digits were confirmed");
      // a sign-in names this phone's own device; a pairing (a code, or digits compared) is given a new one
      if (offer.code === undefined && !comparing && frame.payload.device_id !== device.device_id) {
        throw new MuxProtocolError("auth_failed", "AUTH_OK named a different device");
      }
      const admitted = await store.update(offer.server_id, (current) => {
        // a first pairing's key is saved only now that the PC has admitted it (device.ts getDevice)
        const kept = current ?? (device.device_id === null ? device : undefined);
        if (!kept || kept.server_public_key !== device.server_public_key || kept.public_spki !== device.public_spki) {
          throw new MuxProtocolError("auth_changed", "Stored relay identity changed during authentication");
        }
        // the PC's answer to the relay-hints this phone offered in HELLO, inside the Noise channel the
        // PC authenticated: the relay cannot have written these. A race's winner, which the PC just answered on, is kept
        // in place of the PC's own preference: the next start opens there first
        const { relays: _named, ...rest } = kept;
        const relays = hintedRelays(kept.relay, frame.payload.relays);
        return { ...rest, device_id: frame.payload.device_id, relay: hintedRelay(kept.relay, raced ? [raced.relay] : frame.payload.relays),
          ...(relays ? { relays } : {}), ...(options.offerDirect ? { direct: frame.payload.direct ?? [] } : {}) };
      });
      if (options.signal?.aborted || !secure?.isOpen() || !mux || !welcome) return;
      if (passed) mux.receive(passed);
      mux.receive(welcome);
      if (answered) mux.receive(answered);
      if (challenge) mux.receive(challenge);
      mux.receive(bytes);
      if (receipt) mux.receive(receipt);
      mux.authenticate(admitted.device_id ?? frame.payload.device_id);
      phase = "ready";
      clearTimeout(deadline);
      resolve({ mux, device: admitted, connectionId, sessionId: frame.payload.session_id, role: frame.payload.role, server,
        directCarriers: options.offerDirect ? frame.payload.direct ?? [] : [],
        ...(direct === undefined ? {} : { direct }),
        get carrierOpen() { return phase === "ready" && socket.readyState === OPEN; },
        close: () => stop(new MuxProtocolError("internal_error", "Relay channel closed")) });
    };
    const failed = (error: unknown): void => stop(error instanceof Error ? error : new Error(String(error)));
    socket.onclose = (event) => {
      // said first: the secure channel's own close below would report a plain lost socket. Only the relay says it,
      // and only to a device that is pairing: the same code from a direct carrier's address (another host there, where
      // 4403 often means "forbidden") or to a sign-in is a lost socket like any other, so the race goes on to the relay
      const pairing = offer.code !== undefined || device.device_id === null;
      if (event.code === RELAY_NEW_SESSIONS_CLOSE && direct === undefined && pairing) stop(new RelayNewSessionsRefusedError());
      if (event.code === RELAY_OVER_CAP_CLOSE && direct === undefined) stop(new RelayOverCapError());
      // a 1013 close after assigned, before the PC has ever answered, for a full room (pending eviction or MAX_CLIENTS on
      // the PC's first frame) is still the relay turning this device away: said before transport.onclose so the secure
      // channel does not report a plain lost socket and suppress multi-relay fallback.
      const full = event.reason === RELAY_PENDING_FULL || event.reason === RELAY_CLIENTS_FULL;
      if (event.code === 1013 && full && direct === undefined && phase !== "assigned" && !heardPc) stop(new RelayRefusedError(event.code));
      // The relay can end its wait before our timer fires. Its explicit absence is still the answer, not an AUTH error.
      if (event.code === 1013 && relayReportedAbsent && !heardPc) stop(new RelayPcOfflineError());
      transport.onclose?.(event.code, event.reason);
      stop(phase !== "assigned" ? new MuxProtocolError("internal_error", "Relay socket closed")
        : direct === undefined && RELAY_REFUSALS.has(event.code) ? new RelayRefusedError(event.code) : new RelayUnreachableError(event.code));
    };
    socket.onerror = () => {
      const error = phase === "assigned" ? new RelayUnreachableError(null) : new MuxProtocolError("internal_error", "Relay socket failed");
      transport.onerror?.(error);
      stop(error);
    };
    socket.onmessage = (event) => {
      if (phase === "closed") return;
      if (phase !== "assigned") {
        if (typeof event.data !== "string" && !(event.data instanceof ArrayBuffer)) {
          stop(new MuxProtocolError("protocol_error", "Invalid relay carrier frame"));
          return;
        }
        if (!heardPc) {
          heardPc = true;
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
        relayReportedAbsent = direct === undefined && pcOnline === false;
        if (relayReportedAbsent && options.leavePcOffline?.() === true) {
          throw new RelayPcOfflineError();
        }
        phase = "welcome";
        if (!heardPc) {
          if (direct === undefined) options.onAssigned?.(pcOnline);
          expect(options.pcAnswerMs ?? PC_ANSWER_MS, () => new RelayPcOfflineError());
        }
        const opened = Promise.withResolvers<void>();
        // stop() can close the carrier before `await opened.promise` is reached, rejecting `opened` synchronously
        opened.promise.catch(() => {});
        const channel = await openClientSecureChannel(transport, {
          daemonPublicKeyB64: offer.server_public_key,
          events: {
            onopen: () => opened.resolve(),
            onmessage: (data) => { incoming = incoming.then(() => receive(data)).catch(failed); },
            onerror: (error) => { opened.reject(error); stop(error); },
            onclose: () => { const error = new MuxProtocolError("internal_error", "Secure relay channel closed"); opened.reject(error); stop(error); },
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
        mux = new MuxEngine({
          role: "client", send: (bytes) => carrier.send(bytes.slice().buffer),
          // Mux shutdown calls close before onClose(error). The latter closes the carrier with the actual reason.
          close: () => {},
          clock: { now: () => performance.now(), setTimeout: (callback, ms) => {
            const timer = setTimeout(() => {
              if (phase === "ready") callback();
              else stop(new RelayAdmissionTimeoutError(phase === "auth" ? "auth" : "welcome"));
            }, ms);
            return () => clearTimeout(timer);
          } },
          outboundWireByteLength: (bytes) => carrier.outboundWireByteLength(bytes.slice().buffer),
          routingOverhead: 0, maxWireMessageBytes: 65536, limits, requestTimeoutMs: options.requestTimeoutMs,
          onClose: (error) => stop(error),
        });
        mux.receiveLargeMessages();
        await send({ type: FrameType.HELLO, flags: 0, stream_id: 0,
          payload: { protocol: "ovis-mux", versions: [1], features: [...hinted, LARGE_WS_MESSAGES, SERVER_TIME_HEADER, ...offered], required_features: options.accountOpensAll ? [ACCOUNT_OPENS_ALL_FEATURE] : [] } });
      }).catch(failed);
    };
    // the race read the relay's assignment on this socket already: the channel reads it as its first frame
    if (raced) socket.onmessage(new MessageEvent("message", { data: raced.assigned }));
  });
}

function clientUrl(relay: string, serverId: string, channel?: "control"): string {
  const url = new URL("/v1/ws", relay);
  url.searchParams.set("server_id", serverId);
  url.searchParams.set("role", "client");
  url.searchParams.set("v", "1");
  if (channel === "control") url.searchParams.set("channel", "control");
  return url.href;
}

/** The relay's own keepalive (relay/README.md): the relay answers it itself and passes nothing on to the PC. */
const RELAY_PING = '{"type":"ping"}';
const RELAY_PONG = '{"type":"pong"}';

/** A client socket the relay assigned, still open, with nothing sent on it but the relay's own ping. */
export interface RacedRelay {
  readonly relay: string;
  readonly socket: RelaySocket;
  /** the relay's `assigned` frame, which the channel on this socket reads as its first */
  readonly assigned: string;
  /** from the ping to its pong */
  readonly ms: number;
  /** what the relay's `assigned` said of the PC: false when no PC is connected to it; absent from an older relay */
  readonly pcOnline?: boolean;
}

/**
 * Opens a client socket to the PC on `relay` and, once the relay assigned it, sends the relay's ping: `answer` settles
 * with the socket still open when the pong is back, and fails as opening a channel there would (a refusal before the
 * assignment, a close, an error). Nothing else is sent, so the PC behind the relay never hears a Noise message on it.
 */
function pingRelay(serverId: string, relay: string, socketFor: (url: string) => RelaySocket, now: () => number = () => performance.now(), channel?: "control"): { readonly answer: Promise<RacedRelay>; close(): void } {
  let socket: RelaySocket;
  try { socket = socketFor(clientUrl(relay, serverId, channel)); }
  catch { return { answer: Promise.reject(new RelayUnreachableError(null)), close: () => {} }; }
  socket.binaryType = "arraybuffer";
  const answer = new Promise<RacedRelay>((resolve, reject) => {
    let assigned: string | undefined;
    let pcOnline: boolean | undefined;
    let pinged = 0;
    socket.onmessage = (event) => {
      if (assigned === undefined) {
        let value: unknown;
        try { value = typeof event.data === "string" ? JSON.parse(event.data) : null; } catch { value = null; }
        if (typeof value !== "object" || value === null || !("type" in value) || value.type !== "assigned"
          || !("connection_id" in value) || typeof value.connection_id !== "string" || !/^[0-9a-f]{32}$/.test(value.connection_id)) {
          reject(new MuxProtocolError("protocol_error", "Invalid relay assignment"));
          return;
        }
        assigned = event.data as string;
        if ("pc_online" in value && typeof value.pc_online === "boolean") pcOnline = value.pc_online;
        pinged = now();
        try { socket.send(RELAY_PING); } catch { reject(new RelayUnreachableError(null)); }
        return;
      }
      if (event.data === RELAY_PONG) resolve({ relay, socket, assigned, ms: now() - pinged, ...(pcOnline === undefined ? {} : { pcOnline }) });
      else reject(new MuxProtocolError("protocol_error", "Unexpected relay frame before the PC answered"));
    };
    socket.onclose = (event) => reject(assigned === undefined && RELAY_REFUSALS.has(event.code) ? new RelayRefusedError(event.code) : new RelayUnreachableError(event.code));
    socket.onerror = () => reject(new RelayUnreachableError(null));
  });
  return { answer, close: () => socket.close(4000, "relay race done") };
}

/**
 * Opens a client socket for the PC on every one of `relays` at once (`pingRelay`) and keeps the first whose pong comes
 * back: every other socket is closed at once, so the Noise handshake that follows reaches that relay only. With
 * `headStartMs`, the others are opened only once `relays[0]` has had that long, or failed (or said it has no PC). A relay
 * whose `assigned` said no PC is connected to it wins only once no other can: every other one failed or said the same
 * (the first listed of them), or `ms` ran out. Fails with `relays[0]`'s failure when every one failed, as silent when
 * none answered within `ms`, and as aborted with `signal`.
 */
/** `channel`: the channel the winning socket goes on as the channel itself (it is not opened again). */
export function raceRelays(serverId: string, relays: readonly string[], socketFor: (url: string) => RelaySocket, ms: number, signal?: AbortSignal, headStartMs = 0, channel?: "control"): Promise<RacedRelay> {
  if (signal?.aborted) return Promise.reject(new DOMException("Relay connection aborted", "AbortError"));
  const pings: ({ readonly answer: Promise<RacedRelay>; close(): void } | undefined)[] = relays.map(() => undefined);
  return new Promise<RacedRelay>((resolve, reject) => {
    let settled = false;
    const failures = new Map<number, unknown>();
    // relays that answered but have no PC, by their place in `relays`: the way in only when no other relay is
    const away = new Map<number, RacedRelay>();
    // the first listed of them whose socket is still open: one the relay has closed since is no way in
    const fallback = (): RacedRelay | undefined => [...away.entries()].sort(([a], [b]) => a - b)
      .find(([, raced]) => raced.socket.readyState === OPEN)?.[1];
    const finish = (winner: RacedRelay | undefined, error?: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(headStart);
      signal?.removeEventListener("abort", aborted);
      pings.forEach((ping, index) => { if (winner === undefined || relays[index] !== winner.relay) ping?.close(); });
      if (winner) resolve(winner); else reject(error);
    };
    const start = (index: number): void => {
      if (settled || pings[index] !== undefined) return;
      const ping = pingRelay(serverId, relays[index]!, socketFor, undefined, channel);
      pings[index] = ping;
      const ended = (): void => {
        if (failures.size + away.size === relays.length) finish(fallback(), failures.get(0) ?? new RelayUnreachableError(null));
        else if (index === 0) rest();
      };
      ping.answer.then((raced) => {
        if (raced.pcOnline !== false) { finish(raced); return; }
        away.set(index, raced);
        ended();
      }, (error: unknown) => {
        failures.set(index, error);
        ended();
      });
    };
    const rest = (): void => { for (let index = 1; index < relays.length; index++) start(index); };
    const timer = setTimeout(() => finish(fallback(), new RelayUnreachableError(null, true)), ms);
    const headStart = headStartMs > 0 ? setTimeout(rest, headStartMs) : undefined;
    const aborted = (): void => finish(undefined, new DOMException("Relay connection aborted", "AbortError"));
    signal?.addEventListener("abort", aborted, { once: true });
    start(0);
    if (headStart === undefined) rest();
  });
}

/**
 * The round trip to each of `relays` that answered its ping within `ms` (`pingRelay`), every socket closed as soon as
 * its pong is back or it failed: a measurement only, nothing sent to the PC. `now` reads the clock the times are in.
 */
export function pingRelays(serverId: string, relays: readonly string[], socketFor: (url: string) => RelaySocket, ms: number, signal?: AbortSignal,
  now: () => number = () => performance.now()): Promise<ReadonlyMap<string, number>> {
  const answered = new Map<string, number>();
  if (signal?.aborted) return Promise.resolve(answered);
  const pings = relays.map((relay) => pingRelay(serverId, relay, socketFor, now));
  return new Promise((resolve) => {
    let left = pings.length;
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      for (const ping of pings) ping.close();
      resolve(answered);
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
    pings.forEach((ping, index) => ping.answer.then((raced) => { answered.set(relays[index]!, raced.ms); }, () => {}).finally(() => {
      ping.close();
      if (--left === 0) finish();
    }));
  });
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
 * (`refused`: a close of RELAY_REFUSALS before it assigned the connection), or the carrier failed with nothing said (`unreachable`: no assignment,
 * an error or a dropped socket; a relay's HTTP 429 before the upgrade looks the same to a browser).
 * `offlineGraceMs` (relays only): once the relay's `assigned` says no PC is connected (`pc_online: false`), the probe
 * waits only this long more for one before it is `silent`; a relay that says nothing of the PC gets the full `ms`.
 */
export type PcProbe = { readonly kind: "answered"; readonly ms: number } | { readonly kind: "silent" } | { readonly kind: "refused" } | { readonly kind: "unreachable" };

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
    const failed = (): void => settle(assignedAt === undefined ? unreachable : { kind: "silent" });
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
      if ("relay" in via && !assigned && RELAY_REFUSALS.has(event.code)) settle({ kind: "refused" });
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
 * Opens through `first` (the offer's own relay by default), raced against the PC's other relays (RelayChannelOptions
 * `race`), and, when that attempt failed before the PC answered (so no pairing code was spent), once more through the
 * next relay it could have used: the next one it raced, none when a race found no relay answering, or, for an `open`
 * that tells none (`onRelay`), the other of the offer's relay and the global one when the offer names one of Ovis's
 * regional relays, which such a PC is always linked to. `mayFallBack` says, once the first attempt failed, whether that
 * failure may speak for the relay (one frozen with the page does not). `candidates`: the relays the first attempt could
 * have used; `missed`: the one it went through where the PC did not answer, when the second attempt opened.
 */
export async function openRelayChannelWithFallback<O extends Pick<RelayChannelOptions, "carrier" | "race" | "onRelay" | "extraRelays" | "leavePcOffline">>(
  offer: RelayOffer, options: O, open: (offer: RelayOffer, options: O) => Promise<RelayChannel>, first = offer.relay,
  mayFallBack: () => boolean = () => true,
): Promise<{ channel: RelayChannel; relay: string; candidates: readonly string[]; missed?: string }> {
  let told: { readonly relay: string | null; readonly candidates: readonly string[] } | undefined;
  const attempt = (relay: string, at: O) => open(offer, relay === offer.relay ? at : { ...at, carrier: relay });
  const fallback = relayFallback(offer.relay);
  // the relay a second attempt goes through, given what the first said of its own
  const nextAfter = (tried: typeof told): string | null | undefined => tried === undefined ? fallback && (first === fallback ? offer.relay : fallback)
    : tried.relay === null ? null : tried.candidates.find((relay) => relay !== tried.relay);
  try {
    const channel = await attempt(first, { ...options, race: true, onRelay: (chosen: string | null, candidates: readonly string[]) => {
      told = { relay: chosen, candidates };
      options.onRelay?.(chosen, candidates);
    },
    // a relay with no PC is left at once while there is another to try: the last one keeps its full wait, so a phone
    // waiting for its PC opens a few relay sockets a minute (transport.ts RECONNECT_PC_ANSWER_MS), far under the relay's
    // per-address limit (relay/bun-limits.ts)
    leavePcOffline: () => mayFallBack() && Boolean(nextAfter(told)) });
    return told?.relay ? { channel, relay: told.relay, candidates: told.candidates } : { channel, relay: first, candidates: [first] };
  } catch (error) {
    if (!(error instanceof RelayUnreachableError || error instanceof RelayPcOfflineError) || !mayFallBack()) throw error;
    const tried = told;
    const next = nextAfter(tried);
    if (!next) throw error;
    const missed = tried?.relay ?? first;
    let fallbackTold: { readonly relay: string | null; readonly candidates: readonly string[] } | undefined;
    const channel = await attempt(next, {
      ...options,
      race: false,
      leavePcOffline: () => false,
      onRelay: (chosen: string | null, candidates: readonly string[]) => {
        fallbackTold = { relay: chosen, candidates };
        options.onRelay?.(chosen, candidates);
      },
    });
    const used = fallbackTold?.relay ?? next;
    return {
      channel,
      relay: used,
      candidates: tried?.candidates ?? [first, used],
      ...(used === missed ? {} : { missed }),
    };
  }
}
