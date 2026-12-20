/**
 * A relay client's side of a connection to a PC: Noise NK to its key, then Ovis Mux v1 admission with a device key
 * (docs/relay.md).
 */
import type { DeviceKind } from "../protocol/access.ts";
import { PENDING_MS, pairFingerprint, signPairProof } from "../protocol/pair-fingerprint.ts";
import { ACCOUNT_APPROVAL } from "./relay-mux.ts";
import { channelBinding, helloDigest, openClientSecureChannel, openKeyedChannel, PROTECTED_HANDSHAKE_FAILED_CLOSE_CODE, PROTECTED_RECORD_FAILED_CLOSE_CODE } from "./relay-e2ee.ts";
import { parseResumeRefusal, ResumeClient } from "../crypto/resume-keys.ts";
import type { ResumeAnswer, ResumeRefusalCode } from "../crypto/resume-keys.ts";
import { ClientResume, isReceipt, ResumeAdapter } from "./relay-resume.ts";
import type { ClientResumeAttempt } from "./relay-resume.ts";
import { elapsedClock } from "./relay-wake.ts";
import type { SuiteNotice } from "../crypto/suite-record.ts";
import { admissionStamp, enqueue, keyHistory, logRecordChange, SUITE_PENDING_MAX, suiteHistory, writeObservations } from "./relay-channel/suite-history.ts";
import type { SuiteHistory } from "./relay-channel/suite-history.ts";
import { fromBase64Url, PAIR_APPROVAL_MS, pairCommitment, pairDigits, randomPairNonce, toBase64Url } from "../crypto/relay-pair-sas.ts";
import type { SecureChannel, Transport } from "./relay-e2ee.ts";
import { ACCOUNT_FEATURE, ACCOUNT_LISTING_ERRORS, ACCOUNT_OPENS_ALL_FEATURE, decodeFrame, DIRECT_CARRIER, E2EE_REKEY, E2EE_RESUME, E2EE_SUITE, DIRECT_TAILNET, FrameType, isDirectCarrier, isTailnetCarrier, KEY_PROOF_FEATURE, LARGE_WS_MESSAGES, LIMITS_V1, MuxProtocolError, PAIR_INTENT_ACCOUNT, PAIR_INTENT_PC, PAIR_INTENT_VOUCHED, PAIR_PC_PROOF, PAIR_SAS_FEATURE, PC_CODE_ACCOUNT_ONLY, RELAY_HINTS, RELAY_PROTOCOL, SERVER_TIME_HEADER } from "./relay-mux.ts";
import { hintedRelay, hintedRelays, relayCandidates } from "../protocol/relay-regions.ts";
import { MuxEngine, MUX_SETUP_MS } from "./relay-mux-engine.ts";
import type { MuxClock, MuxOptions, SessionFrame } from "./relay-mux-engine.ts";
import type { PairApprover } from "./relay-mux.ts";
import { isWssOrigin, SERVER_ID_PATTERN } from "./relay-offer.ts";
import type { RelayOffer } from "./relay-offer.ts";
import { relayFallback } from "../protocol/relay-regions.ts";
import { getDevice, sign } from "./relay-device.ts";
import { accountDeviceId } from "../crypto/account-records.ts";
import { RELAY_CLIENTS_FULL, RELAY_NEW_SESSIONS_CLOSE, RELAY_OVER_CAP_CLOSE, RELAY_PENDING_FULL } from "../protocol/relay-pass.ts";
import type { RelayDevice, RelayDeviceStore, SuiteObservation } from "./relay-device.ts";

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
 * The relay's closes that turn a client away (apps/relay/core.ts CLOSE): TRY_AGAIN (busy: too many clients for the PC) and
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
/**
 * How long a window that signs AUTH for this side (`signAuth`) has to answer. The PC ends its setup MUX_SETUP_MS after it
 * accepted the connection and does not wait longer for a signature, so the signature must come well inside that.
 */
export const WINDOW_SIGN_MS = 7_000;
const PAIR_APPROVAL_GRACE_MS = 5_000;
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
   * key, so a PC with the release on may answer held, not_listed or admission instead of a bare auth failure. Ignored
   * on a digit comparison, which is a pairing and has no registered key yet.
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
  /**
   * Told once the PC was heard on this channel's socket: a direct carrier's `assigned`, which the PC sends itself, or the
   * first frame after a relay's, which only the PC sends. Nothing of it is authenticated yet.
   */
  readonly onPcHeard?: () => void;
  /**
   * Told as each relay this open reaches answers, never held back and whichever socket is kept: its `assigned`, with
   * what it said of the PC, or its refusal before it assigned (undefined: nothing of the PC). A close is no answer.
   */
  readonly onRelayHeard?: (pcOnline: boolean | undefined) => void;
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
  /** The clock of the channel's engine and of its resume attempts; the page's monotonic clock by default. */
  readonly clock?: MuxClock;
  /**
   * The wall clock: Date.now by default, none with a `clock` of the caller's. A resumable session's clock counts time
   * it moved and `clock` did not (relay-wake.ts elapsedClock), so its deadlines and window hold across a sleep.
   */
  readonly now?: () => number;
  /**
   * Leave suite 2 (hybrid X25519 + ML-KEM-768) out of the hello: only the classical suite 1 is offered. A PC that would
   * run suite 2 then connects on suite 1 with no refusal, and nothing is shown for a weaker suite this client chose.
   */
  readonly noHybrid?: boolean;
  /**
   * Shows a weaker-suite notice for this PC (packages/crypto/suite-record.ts suiteNotice). It comes after admission, once
   * this connection's observation is in the suite history, never before the channel opens and never as a reason to refuse.
   * `pc_older` comes on every connection to an older PC; `pc_suite_off` comes once, and stays owed until a caller with
   * this option was told.
   */
  readonly onSecurityNotice?: (notice: SuiteNotice) => void;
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
   * The suite this channel runs, and the last notice delivered for it (onSecurityNotice): none until the history was
   * written. Every channel openRelayChannel makes has it; a stand-in may not.
   */
  readonly security?: { readonly suite: number; readonly notice?: SuiteNotice };
  /** Settles once this connection's observation of the PC's suites is in the history; onSecurityNotice comes right after. */
  readonly historySaved?: Promise<void>;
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
  // a lane takes its place in the attempt now, before anything is awaited: no other lane's end can close the attempt first
  if (options.resume) return openResumeLane(offer, options, options.resume);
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
  const candidates = relayTargets(first, offer, options, stored.relays);
  let raced: RacedRelay | undefined;
  if (candidates.length > 1) {
    try { raced = await raceRelays(offer.server_id, candidates, socketFor, ASSIGNMENT_MS, options.signal, options.raceHeadStartMs, options.channel, options.onRelayHeard); }
    catch (error) { options.onRelay?.(null, candidates); throw error; }
  }
  // one relay left to go to is that one, though it is not the one asked for first (the PC no longer names that one)
  const relay = raced?.relay ?? candidates[0] ?? first;
  if (direct === undefined) options.onRelay?.(relay, candidates);
  // an abort between the race and the channel below would find no one listening: the socket that won closes with it
  if (options.signal?.aborted) { raced?.socket.close(4000, "relay race done"); options.signal.throwIfAborted(); }
  // the PC behind a direct carrier is the one it is: nothing to route, and nothing for the network to read
  // the live carrier's socket: the first one, then the one each proven resume adopted
  let socket: RelaySocket = raced?.socket ?? socketFor(direct === undefined ? clientUrl(relay, offer.server_id, options.channel) : new URL("/v1/ws?v=1", direct).href);
  const firstSocket = socket;
  socket.binaryType = "arraybuffer";
  return new Promise<RelayChannel>((resolve, reject) => {
    let phase: "assigned" | "handshake" | "welcome" | "pair" | "auth" | "ready" | "closed" = "assigned";
    const comparing = offer.code === undefined && device.device_id === null && (options.compare !== undefined || options.intent === "vouched");
    // only a sign-in offers resume: a pairing signs in with AUTH on its next connection
    const offerResume = options.resumable === true && offer.code === undefined && !comparing;
    // a comparison is a pairing, not a sign-in with a registered key: it neither offers nor requires account-opens-all
    const opensAll = options.accountOpensAll === true && !comparing;
    // an older PC selects none of these; a comparison names what it asks for, so the PC's prompt can say it
    // rekey is offered by every attempt: a PC that selects it names its interval in the final WELCOME
    // and the strip check: a PC that selects it states which hello it answered, in its final WELCOME
    const offered: readonly string[] = [E2EE_REKEY, E2EE_SUITE, ...comparing
      ? [ACCOUNT_FEATURE, PAIR_SAS_FEATURE, options.intent === "account" ? PAIR_INTENT_ACCOUNT : options.intent === "vouched" ? PAIR_INTENT_VOUCHED : PAIR_INTENT_PC, ...(options.intent === "vouched" ? [PAIR_PC_PROOF] : []),
        // and reads why a PC refused it when the account service did not answer that PC (account_unreachable)
        ...(options.intent === "account" ? [ACCOUNT_LISTING_ERRORS] : [])]
      : [ACCOUNT_FEATURE, ...offerResume ? [E2EE_RESUME] : [],
        ...opensAll ? [ACCOUNT_OPENS_ALL_FEATURE, ACCOUNT_APPROVAL] : [],
        ...options.keyProof !== undefined && offer.code !== undefined ? [KEY_PROOF_FEATURE] : [],
        ...options.pcCodeAdd && offer.code !== undefined ? [PC_CODE_ACCOUNT_ONLY] : [], ...offer.code === undefined ? [ACCOUNT_LISTING_ERRORS] : []]];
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
    /** set once a final WELCOME stated the digest of this client's hello and it matched, with the record it carried */
    let stated: { readonly record: unknown } | undefined;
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
     * A final WELCOME decides resume: one that did not select it, or named no window, rules it out, and the credentials go
     * then, before anything outside this channel runs (the signer, the device store). A provisional WELCOME decides
     * nothing; for a PC that never sends a final one, AUTH_OK is the last word.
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
      else reject(error);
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
     * The first thing done with a final WELCOME, as it is decrypted (onFinalWelcome), before its version or features are
     * read or anything is sent on it. The
     * decoder already refused a `hello_sha256` that is not the canonical spelling of 32 bytes; a WELCOME that selects the
     * check without one is an inconsistent answer from the authenticated PC: both are protocol errors, never a changed
     * offer. Only a well-formed digest is compared, and another one than this client's means its hello was changed on the
     * way. No digest and no selection: a PC from before the check, never a strip.
     */
    const checkOffer = (payload: { readonly features: readonly string[]; readonly hello_sha256?: string; readonly suite_record?: unknown }): void => {
      if (payload.hello_sha256 === undefined) {
        if (payload.features.includes(E2EE_SUITE)) throw new MuxProtocolError("protocol_error", "The PC selected the strip check without hello_sha256");
        return;
      }
      if (!secure || payload.hello_sha256 !== helloDigest(secure)) throw new SecurityOfferChangedError(direct === undefined ? "relay" : "network");
      stated = { record: payload.suite_record };
    };
    const receive = async (data: string | ArrayBuffer): Promise<void> => {
      if (phase === "closed") return;
      if (typeof data === "string") throw new MuxProtocolError("protocol_error", "Expected binary mux frame");
      const bytes = new Uint8Array(data);
      if (phase === "ready") { adapter.creditReceipt(bytes); mux?.receive(bytes); return; }
      const frame = decodeFrame(bytes);
      if (opensAll && phase === "welcome" && frame.type === FrameType.SESSION_ERROR && frame.payload.code === "unsupported_extension") throw new AccountOpenUnsupportedError();
      if (frame.type === FrameType.SESSION_ERROR) throw new MuxProtocolError(frame.payload.code, frame.payload.message, frame.payload.receipts, frame.payload.hold);
      if (frame.type === FrameType.RECEIVED) {
        if (!mux || frame.payload > mux.stats.submitted) throw new MuxProtocolError("protocol_error", "Receipt exceeds submitted frames");
        receipt = bytes;
        return;
      }
      if (phase === "welcome" && frame.type === FrameType.WELCOME) {
        if (comparing && frame.payload.provisional && !passed) { passed = bytes; return; }
        if (!frame.payload.provisional) resumeWindow = frame.payload.resume_window_ms;
        // before any credential: a PC of another relay generation is an update, not a pairing
        if (frame.payload.relay_protocol !== RELAY_PROTOCOL) throw new MuxProtocolError("unsupported_version", `The PC speaks relay protocol ${frame.payload.relay_protocol}`);
        server = { version: frame.payload.server_version, relayProtocol: frame.payload.relay_protocol, features: frame.payload.features, minSupportedClient: frame.payload.min_supported_client };
        if (frame.payload.features.some((feature) => !offered.includes(feature))) throw new MuxProtocolError("unsupported_extension", "Server selected unoffered features");
        if (!frame.payload.provisional) settleResume();
        if (opensAll) {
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
        resumeWindow = frame.payload.resume_window_ms;
        settleResume();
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
      // a PC that sent only a provisional WELCOME decides here, before the device store
      settleResume();
      // the suite this connection negotiated: what it reports, and what its observation tells the history
      const suite = secure?.suite() ?? 1;
      security = { suite };
      // what this connection saw of the PC's suites, kept on its row with admission until the history has it
      const stamps = keyHistory(suiteHistory(store), `${offer.server_id} ${device.server_public_key}`);
      const made: { observation?: SuiteObservation } = {};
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
        // admission writes no history: the row's own suite only seeds a history by key that holds nothing yet.
        // A client that left suite 2 out chose the weaker suite itself: its observation says so (applyObservation)
        const observation: SuiteObservation = { id: crypto.randomUUID(), at: admissionStamp(stamps, kept), checked: stated !== undefined,
          suite, ...(options.noHybrid ? { classical_only: true } : {}), ...(stated?.record === undefined ? {} : { record: stated.record }) };
        made.observation = observation;
        const pending = [...kept.suite_pending ?? [], observation];
        if (pending.length > SUITE_PENDING_MAX) console.warn(`Ovis: PC ${offer.server_id} has more suite observations waiting than are kept; the oldest go`);
        return { ...rest, device_id: frame.payload.device_id, relay: hintedRelay(kept.relay, raced ? [raced.relay] : frame.payload.relays),
          ...(relays ? { relays } : {}), ...(options.offerDirect ? { direct: frame.payload.direct ?? [] } : {}),
          suite_pending: pending.slice(-SUITE_PENDING_MAX), suite_stamp: observation.at };
      });
      if (made.observation) observe(made.observation);
      if (options.signal?.aborted || !secure?.isOpen() || !mux || !welcome) return;
      if (passed) mux.receive(passed);
      mux.receive(welcome);
      if (answered) mux.receive(answered);
      if (challenge) mux.receive(challenge);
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
        historySaved: historySaved.promise,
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
    let security: { readonly suite: number; readonly notice?: SuiteNotice } = { suite: 1 };
    const historySaved = Promise.withResolvers<void>();
    /** Shows `notice` (options.onSecurityNotice) and logs it; one that is shown once leaves the history only once it was shown. */
    const deliver = (notice: SuiteNotice, history: SuiteHistory): void => {
      security = { suite: security.suite, notice };
      console.warn(`Ovis: the connection to PC ${offer.server_id} uses a weaker security suite (${notice})`);
      if (!options.onSecurityNotice) return;
      // a caller whose listener throws was not told: a notice owed stays owed
      try { options.onSecurityNotice(notice); } catch (error) {
        console.warn(`Ovis: the security notice for PC ${offer.server_id} could not be shown`, error instanceof Error ? error.name : error);
        return;
      }
      if (notice !== "pc_suite_off") return;
      enqueue(keyHistory(history, `${offer.server_id} ${device.server_public_key}`), offer.server_id, () => history.update(offer.server_id, device.server_public_key, (current) => {
        if (current?.unshown !== notice) return undefined;
        const { unshown: _shown, ...rest } = current;
        return rest;
      }));
    };
    /**
     * Writes this connection's observation (kept on its row with admission) to the history after admission, never waited
     * for: the notice, the move of `best` and the record's change are all decided on the history as it is when the store
     * writes it (suite-history.ts applyObservation), so the record change logged and the notice shown are the ones stored.
     */
    const observe = (observation: SuiteObservation): void => {
      const history = suiteHistory(options.store);
      keyHistory(history, `${offer.server_id} ${device.server_public_key}`).waiting.set(observation.id, (outcome) => {
        historySaved.resolve();
        logRecordChange(offer.server_id, outcome.change);
        for (const notice of outcome.notices) deliver(notice, history);
      });
      keyHistory(history, `${offer.server_id} ${device.server_public_key}`).pending.set(observation.id, observation);
      writeObservations(options.store, history, offer.server_id, device.server_public_key);
    };
    const failed = (error: unknown): void => stop(error instanceof Error ? error : new Error(String(error)));
    let finalWelcome = false;
    /** The interval the PC selected: every resumed carrier of this session rekeys at it too. */
    let rekeyInterval: number | undefined;
    /**
     * Handles the final WELCOME as it is decrypted, not in the queue `receive` reads it from, for two things that cannot
     * wait there. The strip check: a sign-in may still await its signature in that queue, and a close handled meanwhile
     * would end the attempt as a lost socket that the transport tries again, where a changed offer is final. And rekey:
     * the records behind this WELCOME are decrypted before that queue gets to it, and the PC switched before it sent it.
     * Before HELLO went out `secure` is set, and only an answer to HELLO is final. A changed offer closes with 4012; a
     * WELCOME that cannot be read, that selects the check without a digest, or names no interval for rekey closes with the
     * protected setup's code.
     */
    const onFinalWelcome = (data: string | ArrayBuffer): void => {
      if (finalWelcome || phase === "ready" || phase === "closed" || typeof data === "string" || !secure) return;
      const bytes = new Uint8Array(data);
      if (bytes[1] !== FrameType.WELCOME) return;
      try {
        const frame = decodeFrame(bytes);
        if (frame.type !== FrameType.WELCOME || frame.payload.provisional) return;
        finalWelcome = true;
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
      if (event.code === RELAY_OVER_CAP_CLOSE && direct === undefined) stop(new RelayOverCapError());
      // a 1013 close after assigned, before the PC has ever answered, for a full room (pending eviction or MAX_CLIENTS on
      // the PC's first frame) is still the relay turning this device away: said before transport.onclose so the secure
      // channel does not report a plain lost socket and suppress multi-relay fallback.
      const full = event.reason === RELAY_PENDING_FULL || event.reason === RELAY_CLIENTS_FULL;
      if (event.code === 1013 && full && direct === undefined && phase !== "assigned" && !heardPc) stop(new RelayRefusedError(event.code));
      // The relay can end its wait before our timer fires. Its explicit absence is still the answer, not an AUTH error.
      if (event.code === 1013 && relayReportedAbsent && !heardPc) stop(new RelayPcOfflineError());
      if (phase === "assigned" && direct === undefined && RELAY_REFUSALS.has(event.code)) options.onRelayHeard?.(undefined);
      transport.onclose?.(event.code, event.reason);
      stop(phase !== "assigned" ? new MuxProtocolError("internal_error", "Relay socket closed")
        : direct === undefined && RELAY_REFUSALS.has(event.code) ? new RelayRefusedError(event.code) : new RelayUnreachableError(event.code), 4000, firstSocket);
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
        if (relayReportedAbsent && options.leavePcOffline?.() === true) {
          throw new RelayPcOfflineError();
        }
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
              onFinalWelcome(data);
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
          payload: { protocol: "ovis-mux", versions: [1], features: [...hinted, LARGE_WS_MESSAGES, SERVER_TIME_HEADER, ...offered], required_features: opensAll ? [ACCOUNT_OPENS_ALL_FEATURE] : [] } });
      }).catch(failed);
    };
    // the race read the relay's assignment on this socket already: the channel reads it as its first frame
    if (raced) socket.onmessage(new MessageEvent("message", { data: raced.assigned }));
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
 * The relays a channel or a resume lane dials, `first` (the one asked for) ahead: a direct carrier's own relay alone; else
 * the ones `relayCandidates` allows by the PC's relays (`known`), every one of them in a race and the first otherwise.
 */
function relayTargets(first: string, offer: RelayOffer, options: RelayChannelOptions, known: readonly string[] | undefined): string[] {
  if (options.direct !== undefined) return [first];
  const allowed = relayCandidates([first, offer.relay, ...(options.race === true ? (options.extraRelays ?? []) : [])], known);
  return options.race === true ? allowed : [allowed[0] ?? first];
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
  const first = options.carrier ?? offer.relay;
  const candidates = relayTargets(first, offer, options, host.channel.device.relays);
  return new Promise<RelayChannel>((resolve, reject) => {
    let settled = false;
    let proven = false;
    // the caller's signal owns the whole pending lane, through its race, its assignment, its answer and its proof: an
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
    const serve = (socket: RelaySocket, assignedFrame?: string, relay = candidates[0] ?? first): void => {
      socket.binaryType = "arraybuffer";
      if (direct === undefined) lane.relay = relay;
      let keyed: SecureChannel | undefined;
      let answer: string | undefined;
      let firstFrame = true;
      lane.bind({
        get readyState() { return socket.readyState; },
        get named() { return socket.named; },
        close: () => { keyed?.close(4000, "resume lane done"); socket.close(4000, "resume lane done"); },
      });
      const transport: Transport = {
        send: (data) => {
          if (socket.readyState !== OPEN) throw new MuxProtocolError("internal_error", "Relay socket is not open");
          socket.send(data);
        },
        close: (code = 4000, reason = "") => socket.close(code, reason),
        onmessage: null, onclose: null, onerror: null,
      };
      const ended = (): void => {
        if (proven) { host.lost(socket); return; }
        lane.closed();
        done(new RelayResumeMissedError());
      };
      socket.onclose = (event) => { transport.onclose?.(event.code, event.reason); if (!keyed) ended(); };
      socket.onerror = () => { transport.onerror?.(new Error("Relay socket failed")); if (!keyed) ended(); };
      socket.onmessage = (event) => {
        if (keyed) { transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== "string" }); return; }
        if (firstFrame) {
          firstFrame = false;
          const assigned = assignment(event.data);
          // an observer reads this one frame and goes, whatever it is
          if (lane.role === "observer") { lane.observed(assigned !== null); done(new RelayResumeMissedError()); return; }
          if (assigned === null) { lane.invalid(); socket.close(4000, "resume lane done"); done(new MuxProtocolError("protocol_error", "Invalid relay assignment")); return; }
          const request = lane.assigned(direct === undefined ? assigned.pcOnline : undefined);
          if (request === null) { socket.close(4000, "resume lane done"); done(new RelayResumeMissedError()); return; }
          try { socket.send(request); } catch { ended(); }
          return;
        }
        if (lane.role === "observer") { lane.observed(false); done(new RelayResumeMissedError()); return; }
        if (typeof event.data !== "string") { ended(); socket.close(4000, "resume lane done"); return; }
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
      if (assignedFrame !== undefined) socket.onmessage(new MessageEvent("message", { data: assignedFrame }));
    };
    if (candidates.length > 1) {
      // the race belongs to its lane until it picks a socket: it ends when the lane (a caller's abort among the ways)
      // or the attempt ends, and never outlives the attempt's deadline
      const race = new AbortController();
      attempt.onOver(() => race.abort());
      lane.bind({ readyState: 0, close: () => race.abort() });
      const left = Math.max(0, Math.min(ASSIGNMENT_MS, attempt.deadline - attempt.session.clock.now()));
      // what each relay's answer says of the PC is the attempt's as it comes, not only the one the race picks
      void raceRelays(offer.server_id, candidates, socketFor, left, race.signal, options.raceHeadStartMs, options.channel, (pcOnline) => lane.raced(pcOnline))
        .then((raced) => {
          if (lane.role === "ended") { raced.socket.close(4000, "relay race done"); done(new RelayResumeMissedError()); return; }
          serve(raced.socket, raced.assigned, raced.relay);
        }, (error: unknown) => {
          lane.closed();
          done(error instanceof Error ? error : new RelayUnreachableError(null));
        });
      return;
    }
    let socket: RelaySocket;
    try { socket = socketFor(direct === undefined ? clientUrl(candidates[0] ?? first, offer.server_id, options.channel) : new URL("/v1/ws?v=1", direct).href); }
    catch { lane.closed(); done(new RelayUnreachableError(null)); return; }
    serve(socket);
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

/** The relay's own keepalive (apps/relay/README.md): the relay answers it itself and passes nothing on to the PC. */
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
function pingRelay(serverId: string, relay: string, socketFor: (url: string) => RelaySocket, now: () => number = () => performance.now(), channel?: "control",
  onAnswer?: (pcOnline: boolean | undefined) => void): { readonly answer: Promise<RacedRelay>; close(): void } {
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
        onAnswer?.(pcOnline);
        pinged = now();
        try { socket.send(RELAY_PING); } catch { reject(new RelayUnreachableError(null)); }
        return;
      }
      if (event.data === RELAY_PONG) resolve({ relay, socket, assigned, ms: now() - pinged, ...(pcOnline === undefined ? {} : { pcOnline }) });
      else reject(new MuxProtocolError("protocol_error", "Unexpected relay frame before the PC answered"));
    };
    socket.onclose = (event) => {
      const refused = assigned === undefined && RELAY_REFUSALS.has(event.code);
      if (refused) onAnswer?.(undefined);
      reject(refused ? new RelayRefusedError(event.code) : new RelayUnreachableError(event.code));
    };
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
/**
 * `channel`: the channel the winning socket goes on as the channel itself (it is not opened again). `onAnswer`: each
 * relay's answer as it comes, what its `assigned` says of the PC, or undefined for a refusal before it.
 */
export function raceRelays(serverId: string, relays: readonly string[], socketFor: (url: string) => RelaySocket, ms: number, signal?: AbortSignal, headStartMs = 0, channel?: "control",
  onAnswer?: (pcOnline: boolean | undefined) => void): Promise<RacedRelay> {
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
      const ping = pingRelay(serverId, relays[index]!, socketFor, undefined, channel, onAnswer);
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
    pings.forEach((ping, index) => { void ping.answer.then((raced) => { answered.set(relays[index]!, raced.ms); }, () => {}).finally(() => {
      ping.close();
      if (--left === 0) finish();
    }); });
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
    // per-address limit (apps/relay/bun-limits.ts)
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
