import { inferDeviceKind, type DeviceKind } from "../../../packages/protocol/access.ts";
import { randomBytes } from "node:crypto";
import type { ReadableStreamDefaultReader } from "node:stream/web";
import { acceptedSuites, channelBinding, helloDigest } from "../../../packages/mux/relay-e2ee.ts";
import type { SuiteRecord } from "../../../packages/crypto/suite-record.ts";
import type { SecureChannel } from "../../../packages/mux/relay-e2ee.ts";
import { commitmentHolds, fromBase64Url, PAIR_APPROVAL_MS, pairDigits, randomPairNonce, toBase64Url } from "../../../packages/crypto/relay-pair-sas.ts";
import { KEY_APPROVAL_CAUSES } from "../../../packages/protocol/pair-fingerprint.ts";
import { deriveServerId, proofKey, serverChallenge, verifyServerProof } from "../../../packages/crypto/relay-server-proof.ts";
import { MuxEngine, MuxStreamError } from "../../../packages/mux/relay-mux-engine.ts";
import { ResumeAdapter } from "../../../packages/mux/relay-resume.ts";
import { ResumeCandidates } from "../../../packages/crypto/resume-keys.ts";
import type { ResumeHost, ResumeRegistration } from "./resume.ts";
import type { HttpStream, MuxClock, SessionFrame, WsStream } from "../../../packages/mux/relay-mux-engine.ts";
import { ACCOUNT_FEATURE, ACCOUNT_LISTING_ERRORS, ACCOUNT_OPENS_ALL_FEATURE, DIRECT_CARRIER, DIRECT_TAILNET, E2EE_REKEY, E2EE_RESUME, E2EE_SUITE, FrameType, KEY_PROOF_FEATURE, LARGE_WS_MESSAGES, LIMITS_V1, MuxProtocolError, PAIR_INTENT_ACCOUNT, PAIR_INTENT_PC, PAIR_INTENT_VOUCHED, PAIR_PC_PROOF, PAIR_SAS_FEATURE, RELAY_HINTS, RELAY_PROTOCOL, RESPONSE_HEADERS, SERVER_TIME_HEADER, WS_CONTINUATION_CAPACITY } from "../../../packages/mux/relay-mux.ts";
import type { SessionError } from "../../../packages/mux/relay-mux.ts";
import { PAIR_PC_INELIGIBLE, PC_CODE_ACCOUNT_ONLY } from "../../../packages/mux/relay-mux.ts";
import type { BlockReceipt } from "../../../packages/protocol/account-devices-api.ts";
import { PairingRateLimitedError, type DeviceMatch, type PairingPath } from "../services/access/devices.ts";
import { joinVerdict } from "./join-verdict.ts";
import type { RemoteApprover } from "./pairing-approvals.ts";
import { accountDeviceId } from "../../../packages/crypto/account-records.ts";
import type { KeyProofPairings } from "../account/key-proof.ts";
import type { ListingVerdict } from "../account/mailbox.ts";
import { PENDING_MS } from "../account/pending.ts";
import { pullForRefusedSignIn } from "./refused-signin.ts";
import { accountSignInRefusal } from "../account/account-signin.ts";
import type { ServerContext } from "../routes/dispatch.ts";
import type { EventStreamBudget } from "../routes/machine-api.ts";
import { VirtualSocket } from "./virtual-socket.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { logAccess } from "../platform/connection-diagnostics.ts";
import { RELAY_ORIGIN, relayClock } from "./clock.ts";
import type { RelaySessionOptions, RelayWebSocketRequest } from "./session-options.ts";
import { APPROVER_OF, JOIN_ADMISSION_WAIT_MS, KEPT_OUT_CAUSES, LEAVING_MS, linkRequired, linkStep, LISTING_WAIT_MS, REKEY_EVERY, relayHeaders, SESSION_LIMIT, SOURCE_LIMIT } from "./session-policy.ts";

/**
 * One immutable principal over at most one carrier at a time, no replay. The first carrier wires its plaintext
 * onmessage callback to receive(); construction requires its Noise handshake to have completed. A resumable session
 * is handed later carriers by the resume table (resume.ts).
 */
export class RelaySession implements ResumeHost {
  readonly mux: MuxEngine;
  readonly sessionId = randomBytes(16).toString("hex");
  private state: "hello" | "auth" | "pair-commit" | "pair-wait" | "key-proof" | "key-wait" | "verifying" | "refused" | "ready" | "closed" = "hello";
  private readonly nonce = randomBytes(32);
  /** This session's channel binding, when the phone offered pairing by comparing digits and this PC selected it. */
  private sasBinding: Uint8Array | undefined;
  private intent: "pc" | "account" | "vouched" = "pc";
  private proofNegotiated = false;
  private proofChallenge?: { readonly id: string; readonly expected: string; readonly frame: string };
  private welcomed = false;
  private sas: {
    label: string; kind?: DeviceKind; publicKey: string; commitment: Uint8Array; pcNonce: Uint8Array; expiresAt: number;
    phoneConfirmed: boolean; approved: boolean; approvedBy?: RemoteApprover | undefined;
    /** a PC vouched for: the account whose admission let it in, and the binding that put this PC in it, as they were at its request */
    vouchedIn?: { readonly account: string; readonly binding: string };
    ended: boolean; membersOnly: boolean; localOnly: boolean; firstJoin: boolean; closes: number; withdraw?: () => void; cancelDeadline?: () => void; stopRevokeAll?: () => void; stopKey?: () => void; stopApprover?: () => void;
  } | undefined;
  private device: DeviceMatch | undefined;
  private closingReason: SessionError | undefined;
  /** The key this session's device signed in or paired with: a `link` must start from it (docs/account.md). */
  private key = "";
  /** Whether the device signed in with AUTH, the only admission that proves it holds its key. */
  private keyProven = false;
  /** the device offered KEY_PROOF_FEATURE: it can prove the key it pairs with (server/account/key-proof.ts) */
  private keyProof = false;
  private pcCodeAdd = false;
  /** this session's pairing that waits for the proof, then for this PC's screen */
  private keyProofSession: string | undefined;
  private hinting = false;
  /** The app offered the account-opens-all mux feature on a PC with Step 2 on: it reads the account refusal codes. */
  private accountCodes = false;
  private directing = false;
  private tailnet = false;
  /** the phone offered ACCOUNT_LISTING_ERRORS: one that did not gets the older code that forgets no key over an outage */
  private listingErrors = false;
  /** this PC left its account and waits to be added again: a device that proves a key it knew is told so */
  /** the service binding whose listing answer let this session's device in: its AUTH_OK commits only while that answer stands */
  private listedFor: string | undefined;
  /** the phone offered SERVER_TIME_HEADER: one that did not refuses the header */
  private serverTime = false;
  private unwatch: (() => void) | undefined;
  private sourceBytes = 0;
  /** The session's clock, which stops while the session waits for a resume, and the base clock it runs on. */
  private readonly clock: MuxClock;
  private readonly baseClock: MuxClock;
  private readonly activity = new Map<number, () => void>();
  private readonly sockets = new Map<WsStream, VirtualSocket | undefined>();
  private readonly requests = new Set<HttpStream>();
  /** The row went before it linked (leave): set while the answers on their way go out, to what calls off their deadline; then the session ends. */
  private leaving: (() => void) | undefined;
  private chosen = false;
  /** The channel under this session closed: the device's side went away (a reload, the app put away, the network gone). */
  private carrierGone = false;
  private readonly adapter: ResumeAdapter;
  /** The carrier frames go to and the session closes: the first one, then the one each confirmed resume attached. */
  private carrier: SecureChannel;
  /** RS and RID of the first handshake, while the session may still be resumable. */
  private candidates: ResumeCandidates | undefined;
  private resumeSelected = false;
  /** Admitted by AUTH: the only admission a resume may follow (a pairing, a key proof among them, signs in next time). */
  private signedInByAuth = false;
  private resumable = false;
  private registration: ResumeRegistration | undefined;
  private suspendedAtClose = false;
  /** The sessions of the way in (a relay link, the direct carrier) this session's last confirmed carrier came by. */
  private owner: Set<RelaySession> | undefined;
  /** The interval both ends switched to at HELLO (E2EE_REKEY): every resumed carrier keeps it. */
  rekeyEvery: number | undefined;

  constructor(private readonly options: RelaySessionOptions) {
    if (!options.channel.isOpen() || options.channel.securityMode() !== "protected") {
      options.resumeKey?.fill(0);
      throw new Error("Relay sessions require an open protected channel");
    }
    const binding = options.resumeTable && options.resumeKey ? channelBinding(options.channel) : undefined;
    if (binding && options.resumeKey) this.candidates = ResumeCandidates.fromHandshake(options.resumeKey, binding);
    else options.resumeKey?.fill(0);
    this.carrier = options.channel;
    this.baseClock = options.clock ?? relayClock;
    // the session's clock and the engine's stop while the session waits for a resume
    this.adapter = new ResumeAdapter(this.baseClock, this.candidates !== undefined, () => this.carrier.close(4000, "Relay carrier send failed"),
      // the frames to send again are gone: the next request gets 4011, and the device opens a fresh channel
      () => this.forgetResume());
    this.clock = this.adapter.clock;
    this.mux = new MuxEngine({
      role: "server", clock: this.clock,
      send: (bytes) => {
        // Revocation can start here, after the mux selected a frame. Only teardown may still go on the wire.
        if (options.services.devices.opensAll() && this.state === "closed" && bytes[1] !== FrameType.SESSION_ERROR && bytes[1] !== FrameType.WS_CLOSE
          && bytes[1] !== FrameType.RESET && bytes[1] !== FrameType.RECEIVED && bytes[1] !== FrameType.CREDIT) {
          throw new MuxProtocolError("auth_changed", "Session closed before frame delivery");
        }
        this.touch(bytes);
        return this.adapter.send(bytes);
      },
      outboundWireByteLength: (bytes) => options.channel.outboundWireByteLength(bytes.slice().buffer),
      routingOverhead: options.routingOverhead, maxWireMessageBytes: options.maxWireMessageBytes,
      requestTimeoutMs: () => 0,
      filterRequestHeaders: true,
      close: (code) => this.carrier.close(code),
      // an engine that fails or shuts down on its own: the resume secrets go before any stream's cleanup or the close
      onEnding: () => this.forgetResume(),
      onClose: (error) => {
        this.forgetResume();
        this.owner?.delete(this);
        this.owner = undefined;
        this.adapter.end();
        // a session nobody ended, whose channel went away, is no error of this PC's: logged as `carrier_lost`, never as the
        // `internal_error` the mux stands in with for it (MuxEngine.carrierLost)
        logAccess({ event: "relay.session.closed", reason: this.closingReason ?? this.mux.failureCode ?? (this.carrierGone ? "carrier_lost" : error.code) });
        this.state = "closed";
        this.leaveKeyProof();
        this.endPairing(false);
        this.unwatch?.();
        this.unwatch = undefined;
        options.onClose?.(error.code);
      },
      onSession: (frame) => {
        void this.admit(frame).catch((error: unknown) => {
          if (error instanceof PairingRateLimitedError) { this.mux.fail("auth_failed", error.message); return; }
          // the device hears only internal_error: what it was is said here, on this PC
          console.error(`[relay] a session ended on an error of this PC's: ${error instanceof Error ? error.message : String(error)}`);
          this.close("internal_error");
        });
      },
      onHttp: (stream) => { this.choose(); void this.http(stream); },
      onWs: (stream) => {
        const device = this.principal();
        if (!device) { stream.reset("refused"); return; }
        // a device that waits to link opens no socket: refused here, where every stream of a device starts, on the relay and on a direct carrier alike
        if (device.provisional) {
          void this.refuseSocket(stream, linkRequired()).catch((error: unknown) => { if (stream.live) stream.reset(error instanceof MuxStreamError ? error.code : "internal_error"); });
          return;
        }
        this.choose();
        if (!options.onWs && !options.websocket) { stream.reset("refused"); return; }
        this.sockets.set(stream, undefined);
        const abort = new AbortController();
        let timer: (() => void) | undefined;
        const exchange: RelayWebSocketRequest = {
          request: new Request(RELAY_ORIGIN + stream.request.target, {
            headers: relayHeaders(stream.request.headers), signal: abort.signal,
          }),
          context: this.context(device, (_request, seconds) => {
            if (exchange.upgrade) return;
            timer?.();
            timer = seconds > 0 ? this.clock.setTimeout(() => stream.reset("upstream_lost"), seconds * 1000) : undefined;
          }, (_request, upgrade) => {
            if (!stream.live || this.state !== "ready") return false;
            exchange.upgrade = upgrade;
            timer?.();
            timer = undefined;
            return true;
          }),
        };
        stream.onDispose = () => {
          timer?.();
          abort.abort();
          exchange.upgrade?.data.relay?.close();
          this.sockets.delete(stream);
        };
        if (options.onWs) options.onWs(stream, exchange);
        else void this.websocket(stream, exchange);
      },
    });
    this.adapter.bind(this.mux, options.channel);
    // only while the session stands: an end the device or this PC made closes the carrier too, and keeps its own reason.
    // A resumable session that opened a stream is kept for the resume table's window instead
    options.channel.onClose(() => {
      if (this.registration && this.mux.active) { this.registration.carrierClosed(options.channel); return; }
      if (this.mux.active) this.carrierGone = true;
      this.mux.carrierLost();
    });
    // A WELCOME with no feature rides right behind the protected handshake's answer, so a phone signing in
    // gets its nonce one round trip sooner. It is provisional: HELLO is still required, and checked, before
    // AUTH or PAIR, and a HELLO that offers pairing by comparing digits gets the final WELCOME. Only while no
    // comparison can be under way: a phone from before `provisional` reads the first WELCOME as the answer.
    if (!options.services.relay.approvals.windowOpen()) this.welcome([], true);
  }

  private welcome(features: readonly string[], provisional: boolean,
    selected: { readonly rekey_every?: number; readonly hello_sha256?: string; readonly suite_record?: SuiteRecord } = {}): void {
    this.welcomed = true;
    this.mux.sendSession({
      type: FrameType.WELCOME, flags: 0, stream_id: 0,
      payload: {
        protocol: "ovis-mux", version: 1, features, limits: LIMITS_V1,
        nonce: this.nonce.toString("base64url"), server_version: this.options.serverVersion,
        relay_protocol: RELAY_PROTOCOL, min_supported_client: this.options.minSupportedClient,
        ...(provisional ? { provisional: true as const } : {}),
        ...selected,
      },
    });
  }

  get verifying(): boolean { return this.state === "verifying"; }

  /** a pairing under way, a key proof and its wait for the PC's screen too: the relay link keeps it past its setup deadline */
  get pairing(): boolean { return this.state === "pair-commit" || this.state === "pair-wait" || this.state === "key-proof" || this.state === "key-wait"; }

  get bufferedBytes(): number { return this.sourceBytes + this.mux.stats.bufferedBytes; }

  /** The session is held for a resume and has no confirmed carrier: its device is not connected. */
  get suspended(): boolean { return this.registration?.suspended === true; }

  get deviceId(): string | undefined { return this.device?.id; }

  counts() { return this.adapter.counts(); }

  suspend(): void {
    this.adapter.suspend();
    for (const socket of this.sockets.values()) {
      if (!socket) continue;
      socket.data.away = true;
      // a typing lease needs a holder that can hear its revoke: it ends with the carrier (others still kept out until the
      // device's own word or the grant's bound), and a resume asks again
      typingLeases.leave(socket.data.connectionId);
      socket.data.relay?.retireLeases?.();
    }
  }

  confirm(channel: SecureChannel, peerReceived: bigint, peerSubmitted: bigint): void {
    // the receipt that confirmed and the device's replay, which its counts name, before either reaches the engine
    this.adapter.grantReplay(peerSubmitted);
    // the proof: this end's first record on the carrier, before any frame of the engine
    void channel.send(this.adapter.ownReceipt().slice().buffer).catch(() => {});
    this.adapter.acknowledge(peerReceived);
    // a carrier that died in the proof's send or in the replay (a record dropped, retired by its owner, which held the
    // session again) is never installed: the suspension that loss started stands
    if (!channel.isOpen() || !this.adapter.resume(channel, peerReceived)) return;
    this.carrier = channel;
    for (const socket of this.sockets.values()) if (socket) socket.data.away = false;
  }

  end(): void {
    this.registration = undefined;
    this.carrierGone = true;
    this.adapter.end();
    this.mux.carrierLost();
  }

  /**
   * The way in that holds `sessions` carries this session now: its first carrier's, or the one a resume was confirmed
   * on. It leaves the way in it was in at once, so that one no longer counts, closes or ends it. A held session stays
   * with the way in of its last confirmed carrier until another is confirmed.
   */
  carriedBy(sessions: Set<RelaySession>): void {
    this.owner?.delete(this);
    this.owner = sessions;
    sessions.add(this);
  }

  /**
   * This PC stops the way in this session last ran on (direct connections turned off, the relay stopped), decided in
   * the call, before anything is awaited: the session leaves the resume table first, so no close that follows and no
   * resume elsewhere keeps it, and a held one ends there. A live one's sockets are told `reason`; their last data and
   * closes go out before the GOAWAY that tells the device to go, which a peer acts on at once.
   */
  async shutdown(reason: string): Promise<void> {
    const held = this.suspended;
    this.forgetResume();
    if (held) { this.end(); return; }
    for (const socket of this.sockets.values()) socket?.close(1001, reason);
    await this.mux.flush();
    this.mux.goAway("shutdown", 0);
    await this.mux.flush();
  }

  /** The session leaves the resume table and its secrets are zeroed, whatever ends it. */
  private forgetResume(): void {
    const registration = this.registration;
    this.registration = undefined;
    registration?.remove();
    this.candidates?.end();
    this.candidates = undefined;
    this.resumable = false;
    // a live carrier stays: a revocation's last frames still go out on it
    this.adapter.stopKeeping();
  }

  receive(data: string | ArrayBuffer): void {
    if (typeof data === "string") { this.close("protocol_error"); return; }
    this.adapter.inbound(data);
    const bytes = new Uint8Array(data);
    // a client that closes on purpose says so first: its session ends at the carrier's loss instead of waiting a window
    if (bytes[1] === FrameType.GOAWAY && this.resumable) this.forgetResume();
    this.adapter.creditReceipt(bytes);
    this.mux.receive(bytes);
    for (const socket of this.sockets.values()) socket?.drain();
    if (this.mux.active) this.touch(bytes);
  }

  private touch(bytes: Uint8Array): void {
    if (bytes.byteLength >= 8) this.activity.get(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4))?.();
  }

  private markClosed(reason: SessionError): boolean {
    if (this.state === "closed") return false;
    this.closingReason = reason;
    this.state = "closed";
    this.suspendedAtClose = this.suspended;
    this.forgetResume();
    this.leaveKeyProof();
    this.endPairing(false);
    this.unwatch?.();
    this.unwatch = undefined;
    this.leaving?.();
    return true;
  }

  close(code: SessionError = "auth_revoked", receipts?: readonly BlockReceipt[], reason: SessionError = code): void {
    if (!this.markClosed(reason)) return;
    // no carrier to say it on, and a frozen clock would hold the session: it ends now
    if (this.suspendedAtClose) { this.mux.carrierLost(new MuxProtocolError(code, code)); return; }
    if (code !== "auth_revoked" && code !== "auth_changed") { this.mux.fail(code, code, receipts); return; }
    // Stop application work now, but let the known WS policy close reach the peer before
    // SESSION_ERROR tears down the carrier. WsStream bounds both draining and the close exchange.
    for (const stream of this.requests) stream.reset("cancelled");
    const closing: Promise<void>[] = [];
    for (const [stream, socket] of this.sockets) {
      if (!socket) { stream.reset("cancelled"); continue; }
      closing.push(socket.closed);
      socket.close(1008, "Device access revoked");
    }
    if (closing.length) void Promise.all(closing).then(() => this.mux.flush()).then(() => this.mux.fail(code, code));
    else this.mux.fail(code, code);
  }

  /** A key proof ends with its session, however the session ends: the code's held use and the waiting entry go. */
  private leaveKeyProof(): void {
    const session = this.keyProofSession;
    this.keyProofSession = undefined;
    if (session !== undefined) this.options.services.keyProofPairings?.leave(session);
  }

  /**
   * PAIR on a PC with screen proof: the code is checked and one use held for the named key, the PC then sends its
   * challenge, and the session waits (KEY_PROVE, then the screen) until the key is admitted or the pairing ends.
   */
  private pairByProof(pairings: KeyProofPairings, pair: { code: string; label: string; kind?: DeviceKind; public_key: string }): void {
    // what a code pairing is held to before it makes a device holds before the proof too: a pairing paused for wrong
    // codes (throws, answered auth_failed), and a relay pass that lets in no new session (nothing is answered)
    this.options.services.devices.assertRelayPairing("code");
    if (!this.admitNewDevice()) return;
    const kind = pair.kind ?? inferDeviceKind(pair.label);
    const started = pairings.pair({ code: pair.code, label: pair.label, ...(kind === undefined ? {} : { kind }), publicKey: pair.public_key, how: "code", via: "relay", keyProof: this.keyProof && !this.options.signInOnly, serverId: this.options.serverId, canAdmit: this.admitNewDevice });
    if ("refuse" in started) { this.close(started.refuse); return; }
    this.keyProofSession = started.session;
    this.state = "key-proof";
    this.mux.extendSetup(PENDING_MS + 10_000);
    this.mux.sendSession({ type: FrameType.KEY_CHALLENGE, flags: 0, stream_id: 0, payload: { challenge: started.challenge } });
    void pairings.decision(started.session).then((decision) => {
      if (this.keyProofSession !== started.session) return;
      this.keyProofSession = undefined;
      // As with direct and SAS pairing, the pass keeper closes refused carriers without a session error.
      if (decision.admitted === null) {
        if (!this.refused) {
          if (decision.approval === undefined) this.close("auth_failed");
          else this.failPairing(KEY_APPROVAL_CAUSES[decision.approval]);
        }
        return;
      }
      this.keyProven = true;
      this.enter(decision.admitted);
    });
  }

  /** The pairing would have made a device while new client sessions are refused: nothing is answered from here on. */
  private get refused(): boolean { return this.state === "refused"; }

  /** The device store's last question before a pairing makes a device (server/devices.ts pairRelay): false makes none. */
  private readonly admitNewDevice = (): boolean => {
    if (!this.options.refuseNewDevice?.()) return true;
    this.state = "refused";
    return false;
  };

  private async admit(frame: SessionFrame): Promise<void> {
    if (this.refused) return;
    switch (frame.type) {
      case FrameType.HELLO:
        if (this.state !== "hello") { this.close("protocol_error"); return; }
        if (!frame.payload.versions.includes(1)) { this.close("unsupported_version"); return; }
        this.resumeSelected = this.candidates !== undefined && this.options.resumeTable !== undefined && frame.payload.features.includes(E2EE_RESUME);
        // this HELLO is the device's only offer: without resume, no later AUTH can use the candidates, so they go now,
        // before the device store (its account policy below) or the pairing service runs. The transport keys stay for the sign-in
        if (!this.resumeSelected) this.forgetResume();
        // selected only where it can finish: a protected channel to bind the digits to
        if (frame.payload.features.includes(PAIR_SAS_FEATURE) && !this.options.signInOnly && !this.options.noSasPairing) this.sasBinding = channelBinding(this.options.channel);
        this.hinting = this.options.relayHints !== undefined && frame.payload.features.includes(RELAY_HINTS);
        this.directing = this.options.directCarriers !== undefined && frame.payload.features.includes(DIRECT_CARRIER);
        this.tailnet = this.directing && frame.payload.features.includes(DIRECT_TAILNET);
        const large = frame.payload.features.includes(LARGE_WS_MESSAGES);
        if (large) this.mux.sendLargeMessages();
        this.serverTime = frame.payload.features.includes(SERVER_TIME_HEADER);
        this.keyProof = frame.payload.features.includes(KEY_PROOF_FEATURE);
        this.pcCodeAdd = frame.payload.features.includes(PC_CODE_ACCOUNT_ONLY);
        this.listingErrors = frame.payload.features.includes(ACCOUNT_LISTING_ERRORS);
        // an intent is selected only with pair-sas, and only the one offered (docs/relay.md, "Who gets in")
        const intents = frame.payload.features.filter((f) => f === PAIR_INTENT_PC || f === PAIR_INTENT_ACCOUNT || f === PAIR_INTENT_VOUCHED);
        if (intents.length > 1) { this.close("protocol_error"); return; }
        // the vouched intent is selected only with pair-pc-proof offered: an older PC that offers it alone reads the
        // missing intent as this PC being outdated (its "update Ovis on that PC"), and its PAIR_REQUEST is still refused
        const offered = intents[0] === PAIR_INTENT_VOUCHED && !frame.payload.features.includes(PAIR_PC_PROOF) ? [] : intents;
        const selected = [...this.sasBinding ? [PAIR_SAS_FEATURE, ...offered] : [], ...frame.payload.features.includes(ACCOUNT_FEATURE) ? [ACCOUNT_FEATURE] : [],
          ...this.keyProof && this.options.services.keyProofPairings !== undefined && !this.options.signInOnly ? [KEY_PROOF_FEATURE] : []];
        this.proofNegotiated = !!this.sasBinding && intents[0] === PAIR_INTENT_VOUCHED && this.options.services.devices.opensAll() && frame.payload.features.includes(PAIR_PC_PROOF);
        if (this.proofNegotiated) selected.push(PAIR_PC_PROOF);
        if (this.pcCodeAdd && this.options.services.devices.accountPolicyActive()) selected.push(PC_CODE_ACCOUNT_ONLY);
        const rekeyEvery = frame.payload.features.includes(E2EE_REKEY) ? this.options.rekeyEvery ?? REKEY_EVERY : undefined;
        if (rekeyEvery !== undefined) selected.push(E2EE_REKEY);
        if (this.resumeSelected) selected.push(E2EE_RESUME);
        // the strip check is selected whenever it is offered, whatever else this PC selects: a device reads a WELCOME
        // without the digest as a PC from before it. Every channel this PC opens kept its hello's bytes
        const helloSha256 = frame.payload.features.includes(E2EE_SUITE) ? helloDigest(this.options.channel) : undefined;
        if (helloSha256 !== undefined) selected.push(E2EE_SUITE);
        this.accountCodes = this.options.services.devices.accountPolicyActive() && frame.payload.features.includes(ACCOUNT_OPENS_ALL_FEATURE);
        // out of the account that stopped listing it: the account sign-in is taken, so the key it names can be proved and told why
        if (this.accountCodes || (this.listingErrors && frame.payload.features.includes(ACCOUNT_OPENS_ALL_FEATURE) && this.options.services.devices.readdRequired())) selected.push(ACCOUNT_OPENS_ALL_FEATURE);
        // an app from 0.5.10 to 0.5.13 offers the signed list's features (account-list-1, account-list-allow-1): they are
        // never selected, as by a PC that follows no list, and one that requires them is refused here
        if (frame.payload.required_features.some((feature) => !selected.includes(feature) && !(feature === RELAY_HINTS && this.hinting) && !(feature === DIRECT_CARRIER && this.directing) && !(feature === DIRECT_TAILNET && this.tailnet) && !(feature === LARGE_WS_MESSAGES && large))) { this.close("unsupported_extension"); return; }
        this.state = "auth";
        if (this.sasBinding && intents[0] === PAIR_INTENT_ACCOUNT) this.intent = "account";
        if (this.sasBinding && intents[0] === PAIR_INTENT_VOUCHED) this.intent = "vouched";
        // switched here, while this HELLO's record is handled and before the WELCOME that names it is queued: the
        // device switches as it decrypts that WELCOME, and neither end has handled a record past the first boundary
        if (rekeyEvery !== undefined) this.options.channel.enableRekey(rekeyEvery);
        this.rekeyEvery = rekeyEvery;
        if (!this.welcomed || selected.length > 0) {
          const suiteRecord = helloSha256 === undefined ? undefined : this.options.suiteRecord?.(acceptedSuites(this.options.channel));
          this.welcome(selected, false, { ...rekeyEvery === undefined ? {} : { rekey_every: rekeyEvery },
            ...this.resumeSelected && this.options.resumeTable ? { resume_window_ms: this.options.resumeTable.windowMs } : {},
            ...helloSha256 === undefined ? {} : { hello_sha256: helloSha256 }, ...suiteRecord === undefined ? {} : { suite_record: suiteRecord } });
        }
        return;
      case FrameType.AUTH: case FrameType.PAIR: {
        if (this.state !== "auth") { this.close("protocol_error"); return; }
        // refused before the code is looked at: nothing is spent or counted
        if (frame.type === FrameType.PAIR && this.options.signInOnly) { this.close("auth_failed"); return; }
        this.state = "verifying";
        const devices = this.options.services.devices;
        if (this.options.services.serveOnly) { this.close("auth_failed"); return; }
        if (frame.type === FrameType.AUTH && !await this.pullForRefusedSignIn(frame.payload.device_id, frame.payload.signature)) return;
        // a PC with screen proof admits a code's redeemer only once its screen approves the key it proved
        const keyProofPairings = this.options.services.keyProofPairings;
        if (frame.type === FrameType.PAIR && this.pcCodeAdd && this.options.services.devices.accountPolicyActive()) { this.close("unsupported_version"); return; }
        if (frame.type === FrameType.PAIR && keyProofPairings !== undefined) { this.pairByProof(keyProofPairings, frame.payload); return; }
        this.keyProven = frame.type === FrameType.AUTH;
        this.signedInByAuth = frame.type === FrameType.AUTH;
        const device = frame.type === FrameType.AUTH
          ? await devices.matchRelay(frame.payload.device_id, this.nonce, frame.payload.signature, this.options.serverId)
          : devices.pairRelay(frame.payload.code, frame.payload.label, frame.payload.public_key, undefined, this.admitNewDevice, frame.payload.kind ?? inferDeviceKind(frame.payload.label))?.device;
        // no auth_failed: the code held and was not spent, and the relay closes this client for the pass
        if (this.refused) return;
        if (frame.type === FrameType.AUTH && device === null && devices.opensAll()) {
          // Step 2 (S2-25): an account-joined row signs in with its registered key; its refusal is told only after the proof
          const joined = await devices.matchAccountRelay(frame.payload.device_id, this.nonce, frame.payload.signature, this.options.serverId);
          if (joined !== null && "refused" in joined) {
            if (!this.mux.active) return;
            const refusal = accountSignInRefusal(joined.refused, this.accountCodes);
            this.mux.fail(refusal.code, refusal.message);
            return;
          }
          if (joined !== null) { await this.enterProved(joined.match); return; }
        }
        // read now, not at HELLO: the sign-in itself may have been what made this PC ask and leave
        if (!device && this.listingErrors && frame.type === FrameType.AUTH && devices.readdRequired()
          && await devices.provedFormerAccountKey(frame.payload.device_id, { nonce: this.nonce, signature: frame.payload.signature, serverId: this.options.serverId })) {
          if (this.mux.active) this.refuseListing("readd");
          return;
        }
        if (device && frame.type === FrameType.AUTH) await this.enterProved(device);
        else this.enter(device);
        return;
      }
      case FrameType.KEY_PROVE: {
        const keyProofPairings = this.options.services.keyProofPairings;
        if (this.state !== "key-proof" || this.keyProofSession === undefined || keyProofPairings === undefined) { this.close("protocol_error"); return; }
        this.state = "key-wait";
        const proved = await keyProofPairings.prove(this.keyProofSession, frame.payload.signature);
        if (!this.mux.active) return;
        if ("refuse" in proved) { this.close(proved.refuse); return; }
        // its code ended between the proof and here (endPairing): the device is told no, and nothing is put on the screen
        if (!keyProofPairings.isWaiting(proved.pending.id)) { this.close("auth_failed"); return; }
        this.mux.sendSession({ type: FrameType.KEY_PENDING, flags: 0, stream_id: 0, payload: {} });
        this.options.services.askScreenForKey?.(proved.pending);
        return;
      }
      case FrameType.PAIR_REQUEST: {
        // a direct carrier refuses codeless digit-comparison pairing, whatever was offered: refused as a sign-in failure, before the binding is looked at
        if (this.options.signInOnly || this.options.noSasPairing) { this.close("auth_failed"); return; }
        if (this.state !== "auth" || !this.sasBinding) { this.close("protocol_error"); return; }
        if (this.options.services.serveOnly) { this.close("auth_failed"); return; }
        // nobody asked for a link lately: refused before any prompt, and not counted, since no person was asked,
        // unless it is an account join the account service has seen (accountJoin, docs/account.md design 5.3).
        // Another PC of the account's server is taken only that way, window or not: its admission is its whole invitation
        if (this.intent === "vouched") {
          const key = proofKey(frame.payload.server_key);
          if (!this.proofNegotiated || !key) { this.close("auth_failed"); return; }
          const id = deriveServerId(key);
          this.proofChallenge = { id, ...serverChallenge(key, { server_id: id, role: "vouched-pc", connection_id: toBase64Url(this.sasBinding) }) };
        }
        let membersOnly = false;
        let firstJoin = false;
        let vouchedIn: { account: string; binding: string } | undefined;
        // taken under the PC's own add-me screen: this comparison stays the PC's to decide, whenever its digits show
        const localOnly = this.options.services.relay.approvals.localOnlyOpen();
        if (this.intent === "vouched" || !this.options.services.relay.approvals.windowOpen()) {
          this.state = "verifying";
          const joined = await this.accountJoin(frame.payload.public_key);
          // the account service did not answer: refused as before, saying why to a client that reads it (as an outage at a sign-in)
          if (joined === "unanswered") { if (this.mux.active) this.close(this.listingErrors ? "account_unreachable" : "auth_failed", undefined, "account_unreachable"); return; }
          if (joined === null) { this.close("auth_failed"); return; }
          if (!this.mux.active) return;
          // the one vouched join at a time is taken only once its admission held: a request the account never saw holds no
          // slot, so nobody can make a real PC's join fail by asking first
          if (this.intent === "vouched" && !this.options.services.relay.approvals.reserveVouched(this.sessionId)) { this.close("auth_failed"); return; }
          if (this.intent === "vouched") {
            // what the admission was checked under, which the join keeps to its end and the row it makes names
            const { devices } = this.options.services;
            const account = devices.account(), binding = devices.serviceBinding() ?? devices.linkBinding();
            if (account === null || binding === null) { this.close("auth_failed"); return; }
            vouchedIn = { account, binding };
          }
          membersOnly = true;
          firstJoin = joined === "first";
        }
        this.options.services.devices.assertRelayPairing(this.path);
        this.state = "pair-commit";
        // a card an app from 0.5.10 to 0.5.13 may send for a signed list is ignored, whatever form it has: no list feature was selected
        const sasKind = this.intent === "vouched" ? "computer" as const : frame.payload.kind ?? inferDeviceKind(frame.payload.label);
        this.sas = {
          label: frame.payload.label, ...(sasKind === undefined ? {} : { kind: sasKind }), publicKey: frame.payload.public_key, commitment: fromBase64Url(frame.payload.commitment),
          pcNonce: randomPairNonce(), expiresAt: Date.now() + PAIR_APPROVAL_MS, phoneConfirmed: false, approved: false, ended: false, membersOnly, localOnly, firstJoin, closes: this.options.services.relay.approvals.closes,
          ...(vouchedIn === undefined ? {} : { vouchedIn }),
        };
        this.sas.cancelDeadline = this.clock.setTimeout(() => { if (this.pairing) this.close("timeout"); }, PAIR_APPROVAL_MS);
        // revoking every device also ends a comparison under way, even one the owner already approved
        this.sas.stopRevokeAll = this.options.services.devices.onRevokeAll(() => { if (this.pairing) this.close("auth_failed"); });
        this.sas.stopKey = this.options.services.devices.onKeyRemoved(key => {
          if (this.pairing && this.sas?.publicKey === key) this.close("auth_revoked");
        });
        this.mux.extendSetup(PAIR_APPROVAL_MS + 1_000);
        // a first join waits on this PC's own screen: the phone is told which PC to press Allow on
        this.mux.sendSession({ type: FrameType.PAIR_CHALLENGE, flags: 0, stream_id: 0,
          payload: { nonce: toBase64Url(this.sas.pcNonce), ...(this.proofChallenge ? { server_challenge: this.proofChallenge.frame } : {}), ...(firstJoin ? { approve_on: APPROVER_OF[this.options.services.options.platform ?? process.platform] ?? "pc" } : {}) } });
        return;
      }
      case FrameType.PAIR_REVEAL: {
        const sas = this.sas;
        if (this.state !== "pair-commit" || !sas || !this.sasBinding) { this.close("protocol_error"); return; }
        const proof = this.proofChallenge;
        delete this.proofChallenge;
        if (this.intent === "vouched" && (!proof || !verifyServerProof(frame.payload.server_proof, proof.expected))) { this.close("auth_failed"); return; }
        const phoneNonce = fromBase64Url(frame.payload.nonce);
        if (!commitmentHolds(sas.commitment, this.sasBinding, sas.publicKey, phoneNonce)) { this.close("auth_failed"); return; }
        // the window it was taken under was closed while this phone held its reveal: no prompt after a close
        // (a join shown to account members only never depended on the window)
        if (!sas.membersOnly && this.options.services.relay.approvals.closes !== sas.closes) { this.close("auth_failed"); return; }
        // a pause that began while this phone held its reveal still keeps its prompt off the owner's screen
        this.options.services.devices.assertRelayPairing(this.path);
        if (proof) {
          if (!this.vouchedEligible(sas.publicKey)) { this.failPairing(PAIR_PC_INELIGIBLE); return; }
          if (!this.options.services.relay.approvals.takeAccountJoin()) { this.close("resource_exhausted"); return; }
          // another PC of the account, its server proven and its key admitted by the account: let in on the account's word
          // alone, as an account device is, with nobody asked (docs/account.md, "Adding a PC"). It joins
          // this PC alone, once it confirms and the account still lists this PC (finishPairing). It still takes one of the
          // places a waiting approval takes, shown nowhere, and from here on its end without a device counts as a failed
          // vouched pairing, as one a member was asked about did (endPairing)
          const withdraw = this.options.services.relay.approvals.hold();
          if (!withdraw) { this.close("resource_exhausted"); return; }
          sas.withdraw = withdraw;
          this.state = "pair-wait";
          sas.approved = true;
          this.finishPairing();
          return;
        }
        const asked = this.options.services.relay.approvals.ask(sas.label,
          pairDigits(this.sasBinding, sas.publicKey, phoneNonce, sas.pcNonce), sas.expiresAt,
          { intent: this.intent === "account" ? "account" : "pc", key: sas.publicKey, deviceId: accountDeviceId(this.options.serverId, sas.publicKey), membersOnly: sas.membersOnly, localOnly: sas.localOnly, firstJoin: sas.firstJoin });
        if (!asked) { this.close("auth_failed"); return; }
        this.state = "pair-wait";
        sas.withdraw = asked.withdraw;
        void asked.decision.then((decision) => {
          if (this.sas !== sas || this.state !== "pair-wait") return;
          if (!decision.approved) { this.close("auth_failed"); return; }
          sas.approved = true;
          sas.approvedBy = decision.by;
          // an approver revoked or given another role before the phone confirms takes the approval with it, for good
          if (decision.by) sas.stopApprover = this.options.services.devices.onRevoke(decision.by.id, () => { if (this.pairing) this.close("auth_failed"); });
          this.finishPairing();
        }).catch(() => this.close("internal_error"));
        return;
      }
      case FrameType.PAIR_CONFIRM: {
        if (this.state !== "pair-wait" || !this.sas || this.sas.phoneConfirmed) { this.close("protocol_error"); return; }
        this.sas.phoneConfirmed = true;
        this.finishPairing();
        return;
      }
      case FrameType.WELCOME: case FrameType.AUTH_OK: case FrameType.PAIR_CHALLENGE: case FrameType.KEY_CHALLENGE: case FrameType.KEY_PENDING:
        this.close("protocol_error");
    }
  }

  /** `provisional`: a row that waits to link is told no direct carrier of this PC. */
  private hints(provisional: boolean): { relays?: readonly string[]; direct?: readonly string[] } {
    const relays = this.hinting ? this.options.relayHints?.() ?? [] : [];
    const direct = this.directing && !provisional ? this.options.directCarriers?.(this.tailnet) ?? [] : [];
    return { ...relays.length ? { relays } : {}, ...direct.length ? { direct } : {} };
  }

  /** Both people said the digits match: the phone on its screen, the owner on this PC. */
  private finishPairing(): void {
    const sas = this.sas;
    if (!sas || !sas.phoneConfirmed || !sas.approved || this.state !== "pair-wait") return;
    // a member's approval from afar, or a PC of the account vouched for, lets a device in on the account's word: asked
    // about first, as a sign-in's is, and nothing is written until the account service confirms this PC's listing
    // a PC vouched for is checked against whichever binding put this PC in the account, as a sign-in is
    const { devices } = this.options.services;
    const bindingNow = (): string | null => this.intent === "vouched" ? devices.serviceBinding() ?? devices.linkBinding()
      : sas.approvedBy?.scope === "account" ? devices.serviceBinding() : null;
    const binding = bindingNow();
    // a PC vouched for is let in only under the binding its admission was checked under, whose listing the account confirms
    if (this.intent === "vouched" && (binding === null || binding !== sas.vouchedIn?.binding)) { this.close("auth_failed"); return; }
    if (binding !== null && !this.options.services.accountMailbox.listingFresh(binding)) {
      this.state = "verifying";
      void this.listingVerdict(binding).then((verdict) => {
        if (!this.mux.active || this.sas !== sas || sas.ended) return;
        // no word of the account service is no failed pairing of this device's: it counts against nobody
        if (verdict !== "confirmed" || bindingNow() !== binding) { this.endPairing(true); this.refuseListing(verdict); return; }
        this.state = "pair-wait";
        this.admitCompared(sas);
      });
      return;
    }
    this.admitCompared(sas);
  }

  /** Ends a pairing this PC refuses: SESSION_ERROR `auth_failed`, with the cause as its message. */
  private failPairing(cause: string): void {
    if (!this.markClosed("auth_failed")) return;
    this.mux.fail("auth_failed", cause);
  }

  private admitCompared(sas: NonNullable<RelaySession["sas"]>): void {
    // an answer that lands after the deadline, before its timer ran, makes no device either
    if (Date.now() > sas.expiresAt) { this.close("timeout"); return; }
    // approved on this PC, then the window it was taken under was closed before the phone confirmed: no device after a close
    if (!sas.membersOnly && this.options.services.relay.approvals.closes !== sas.closes) { this.close("auth_failed"); return; }
    this.state = "verifying";
    // a member's remote approval never lets in a key this PC holds back (removed elsewhere, or a remove for it waits here);
    // only a pairing approved on this PC itself does
    const id = accountDeviceId(this.options.serverId, sas.publicKey);
    const { devices } = this.options.services;
    // The PC may have joined an account after the pick. A PC-only approval is never a member's word.
    if (sas.approvedBy?.scope === "pc" && devices.account() !== null) { this.close("auth_failed"); return; }
    if (this.intent === "vouched" && !this.vouchedEligible(sas.publicKey)) { this.failPairing(PAIR_PC_INELIGIBLE); return; }
    const verdict = joinVerdict(this.options.services, sas.publicKey, sas.approvedBy === undefined ? undefined : { by: sas.approvedBy.id, id });
    if (verdict.lets === "out") {
      // an account join the account service admitted with that key (membersOnly) hears why. A
      // pairing names a key it never proves, so any other hears nothing of it: refused here, or below by the guard
      const cause = verdict.why !== null && this.intent === "account" && sas.membersOnly ? KEPT_OUT_CAUSES[verdict.why] : null;
      // an approval from afar that no longer stands counts as a failed pairing (failPairing and close both count it)
      if (verdict.by === "approval") { if (cause !== null) this.failPairing(cause); else this.close("auth_failed"); return; }
      if (cause !== null) { this.endPairing(true); this.failPairing(cause); return; }
    }
    let device: DeviceMatch | undefined;
    try { device = devices.pairRelayApproved(sas.label, sas.publicKey, { path: this.path, id, ...(sas.approvedBy === undefined ? {} : { addedBy: sas.approvedBy.id }), ...(sas.vouchedIn === undefined ? {} : { vouchedIn: sas.vouchedIn.account }), ...(sas.kind === undefined ? {} : { kind: sas.kind }) }, undefined, this.admitNewDevice)?.device; }
    catch (error) {
      if (error instanceof PairingRateLimitedError) { this.close("auth_failed"); return; }
      throw error;
    }
    // pairRelayApproved counted a refused key itself; one admitNewDevice turned away is not counted
    this.endPairing(true);
    if (this.refused) return;
    this.enter(device);
  }

  /** Once per comparison: one that made no device counts against relay pairing (server/devices.ts), unless admitNewDevice refused it. */
  private endPairing(counted: boolean): void {
    this.options.services.relay.approvals.releaseVouched(this.sessionId);
    delete this.proofChallenge;
    const sas = this.sas;
    if (!sas || sas.ended) return;
    sas.ended = true;
    sas.cancelDeadline?.();
    sas.stopRevokeAll?.();
    sas.stopKey?.();
    sas.stopApprover?.();
    sas.withdraw?.();
    // a PC vouched for counts only once it took a place at its reveal (withdraw): one refused before counts against nobody
    if (!counted && (this.intent !== "vouched" || sas.withdraw)) this.options.services.devices.noteRelayFailure(this.path);
  }

  private hasAccountPcDriver(): boolean {
    const { devices, accountMailbox } = this.options.services;
    return devices.hasAccountPcDriver(key => accountMailbox.listHeld(key));
  }

  /** A plain tap never promotes an existing row, bypasses a denial, or outlives its exact admission. */
  private vouchedEligible(key: string): boolean {
    const { devices, accountMailbox, accountRows } = this.options.services;
    return this.hasAccountPcDriver() && devices.accountError === null && devices.admits(key) && !devices.isTombstoned(key)
      && !devices.hasKey(key) && !accountRows?.rowsByKey(key).length && !accountMailbox.gates().held(key) && accountMailbox.currentAdmission(key);
  }

  private async accountJoin(key: string): Promise<"members" | "vouched" | "first" | "unanswered" | null> {
    const { devices, relay, accountMailbox } = this.options.services;
    const allowed = (): "members" | "vouched" | "first" | null => {
      if ((this.intent !== "account" && this.intent !== "vouched") || devices.account() === null) return null;
      if (this.intent === "vouched") return this.hasAccountPcDriver() ? "vouched" : null;
      return devices.hasAccountApprover() ? "members" : "first";
    };
    if (allowed() === null) return null;
    this.mux.extendSetup(PAIR_APPROVAL_MS + 1_000);
    // only a client that can hear why (account-listing-errors-1) is cut off at the bound; any other waits as it always did
    const admitted = this.listingErrors ? await this.joinAdmission(key) : await accountMailbox.admitted(key);
    if (admitted !== true) return admitted === "unanswered" ? "unanswered" : null;
    // decided again once admitted: a member who joined meanwhile approves it as ever
    const joined = allowed();
    // counted only once admitted, so refused strangers cannot spend the PC's joins
    return joined !== null && (joined === "vouched" || relay.approvals.takeAccountJoin()) ? joined : null;
  }

  /**
   * The account's word on the join of `key`, within JOIN_ADMISSION_WAIT_MS: an answer that comes later serves the next try.
   * At the bound it answers by what the PC has read so far: the mailbox records the admission before the rest of its read.
   */
  private async joinAdmission(key: string): Promise<boolean | "unanswered"> {
    const { accountMailbox } = this.options.services;
    let cancel = (): void => {};
    const late = new Promise<boolean | "unanswered">((resolve) => {
      cancel = this.clock.setTimeout(() => resolve(accountMailbox.currentAdmission(key) ? true : "unanswered"), JOIN_ADMISSION_WAIT_MS);
    });
    try { return await Promise.race([accountMailbox.joinAdmitted(key), late]); }
    finally { cancel(); }
  }

  /**
   * A sign-in a PC in an account would refuse: a member may have added the device on another PC a
   * moment ago, so the PC reads its mailbox first (bounded per ID, waiting for at most 5 seconds,
   * server/account/mailbox.ts); the caller then checks the sign-in as ever. Whatever fails, an id with
   * no row here or a signature that does not hold, takes this same way, so how long the refusal takes
   * does not tell which ids have a row. A sign-in that holds calls nothing. False when the session
   * ended meanwhile.
   */
  private async pullForRefusedSignIn(deviceId: string, signature: string): Promise<boolean> {
    return pullForRefusedSignIn(this.options, { deviceId, signature, nonce: this.nonce }, this.mux);
  }

  private get path(): PairingPath { return this.intent === "account" ? "account" : this.intent === "vouched" ? "vouched" : "code"; }

  private async enterProved(device: DeviceMatch): Promise<void> {
    const { devices } = this.options.services;
    const binding = devices.serviceBinding() ?? devices.linkBinding();
    if (binding !== null && devices.accountOnly(device.id)) {
      const key = devices.sessionRow(device.id)?.key;
      const verdict = key ? await this.listingVerdict(binding) : "refused";
      if (!this.mux.active) return;
      if (verdict !== "confirmed" || (devices.serviceBinding() ?? devices.linkBinding()) !== binding || devices.sessionRow(device.id)?.key !== key) { this.refuseListing(verdict); return; }
      this.listedFor = binding;
    }
    this.enter(device);
  }

  /** An account service that does not answer in time is an outage to this sign-in; its answer, when it comes, serves the next. */
  private async listingVerdict(binding: string): Promise<ListingVerdict> {
    let cancel = (): void => {};
    const late = new Promise<ListingVerdict>((resolve) => { cancel = this.clock.setTimeout(() => resolve("unreachable"), LISTING_WAIT_MS); });
    try { return await Promise.race([this.options.services.accountMailbox.confirmsListing(binding), late]); }
    finally { cancel(); }
  }

  /** An outage refuses without a word against the device's key; only a client that knows the two account codes is sent them. */
  private refuseListing(verdict: ListingVerdict): void {
    if (verdict === "unreachable") this.close(this.listingErrors ? "account_unreachable" : "internal_error", undefined, "account_unreachable");
    // the answer that made this PC leave came in this very sign-in: the device that proved its key hears what its next one would
    else if (verdict === "readd" || (verdict === "refused" && this.keyProven && this.options.services.devices.readdRequired())) this.close(this.listingErrors ? "account_readd_required" : "auth_failed", undefined, "account_readd_required");
    else this.close("auth_failed");
  }

  /** A verified AUTH, PAIR or approved comparison becomes this session's one principal. */
  private enter(device: DeviceMatch | null | undefined): void {
    const devices = this.options.services.devices;
    if (!this.mux.active) return;
    if (!device) { this.close("auth_failed"); return; }
    const unrevoke = devices.onRevoke(device.id, (waiting) => {
      if (this.state === "ready") devices.noteRelayRevoked();
      if (waiting) this.leave();
      else this.close(devices.has(device.id) ? "auth_changed" : "auth_revoked");
    });
    // a link moves the row to another key: a session signed in with the one it had ends, all but the linking one
    const unlinked = devices.onLinked(device.id, (sessionId) => { if (sessionId !== this.sessionId) this.close("auth_changed"); });
    this.unwatch = () => { unrevoke(); unlinked(); };
    // the row as its own session sees it: a device, or one that waits to link. What a waiting row may do is decided
    // anew for every stream (principal), never from the answer below
    const row = devices.sessionRow(device.id);
    if (!row || !this.mux.active) {
      // a row that began to wait for a read meanwhile (the hour ended, or it was made after it) keeps its key
      // a row that stopped standing while its proof was checked (an account row that expired) ends the session; with
      // the flag off nothing changes
      if (!row && this.mux.active && devices.opensAll()) { this.close("auth_failed"); return; }
      this.unwatch();
      return;
    }
    if (row.role !== device.role) {
      this.close("auth_changed");
      return;
    }
    this.device = Object.freeze(device);
    // a key sent with a code or a comparison was never signed with: nothing account-side may rest on it
    this.key = this.keyProven ? row.key ?? "" : "";
    // The commit callback runs before the sink: synchronous carriers can immediately OPEN.
    // Until then OPEN is still unauthenticated, even while AUTH_OK waits behind receipt credit.
    this.mux.enqueueControl({
      type: FrameType.AUTH_OK, flags: 0, stream_id: 0,
      payload: { session_id: this.sessionId, device_id: device.id, role: device.role, ...this.hints(row.provisional) },
    }, undefined, () => {
      if (!this.options.services.devices.sessionRow(device.id)) { this.close("auth_revoked"); return; }
      // the frame waited in the queue past the listing's answer: the device asks again rather than enter on an old one
      if (this.listedFor !== undefined && !this.options.services.accountMailbox.listingFresh(this.listedFor)) { this.close("timeout"); return; }
      // the id the answer named, which the app stamps on every stream it opens
      this.mux.authenticate(device.id);
      this.state = "ready";
      // resumable: selected, admitted by AUTH, and the adapter saw every frame the engine did; else RS and RID go now
      this.resumable = this.resumeSelected && this.signedInByAuth && this.adapter.received === this.mux.stats.receivedFrames;
      if (!this.resumable) {
        this.candidates?.end();
        this.candidates = undefined;
        this.adapter.stopKeeping();
      }
      // admission limits (8/PC) may refuse synchronously here before MuxEngine sends AUTH_OK on the wire
      this.options.onAuthenticated?.(device.id);
      if (!this.mux.active) return;
      logAccess({ event: "relay.session.accepted", origin: devices.accountOnly(device.id) ? "account" : "local-pairing",
        role: device.role, device_no: devices.deviceNumber(device.id) });
    });
  }

  /**
   * The row went before it linked: its link was refused, its time ran out, its code ended. Nothing more starts on
   * this session (principal finds no row), and the answers already on their way go out first, the refused link's own
   * among them, so the device reads why. Then the session ends `auth_revoked`: at once when nothing is on its way,
   * and after LEAVING_MS whatever still is, so a request the device never finishes keeps no session.
   */
  private leave(): void {
    if (this.state === "closed" || this.leaving) return;
    // its last wait would be on a clock that is stopped
    if (this.suspended) { this.close("auth_revoked"); return; }
    if (this.requests.size === 0) { this.close("auth_revoked"); return; }
    // on the base clock: a suspension that starts while the answers go out does not stretch the wait
    this.leaving = this.baseClock.setTimeout(() => this.close("auth_revoked"), LEAVING_MS);
  }

  private choose(): void {
    if (this.chosen || this.state !== "ready") return;
    this.chosen = true;
    // only a session that opened a stream is kept through a lost carrier
    if (this.resumable && this.candidates && this.options.resumeTable) this.registration = this.options.resumeTable.register(this, this.candidates, this.options.channel);
    this.options.onChosen?.();
  }

  /**
   * The device a stream is for, as its row stands now. One that waits to link is marked `provisional` for this one
   * stream: it may make two calls (linkStep), and the routes that take them read the mark. A row that linked since
   * is a device like any other from its next stream on, in the role its row has.
   */
  private principal(): DeviceMatch | undefined {
    if (this.state === "closed") return;
    if (this.state !== "ready" || !this.device) { this.close("protocol_error"); return; }
    const row = this.options.services.devices.sessionRow(this.device.id);
    // while the last answers of a row that went are on their way, a new stream is refused and they still go out
    if (!row) { if (!this.leaving) this.close("auth_revoked"); return; }
    if (row.provisional) return { ...this.device, provisional: true };
    return row.role === this.device.role ? this.device : { ...this.device, role: row.role };
  }

  /** A socket that is not opened: the answer goes out as an HTTP response on its stream. */
  private async refuseSocket(stream: WsStream, response: Response): Promise<void> {
    const rejection = stream.reject(response.status, this.responseHeaders(response.headers));
    if (response.body) await rejection.sendBody(response.body);
    else rejection.end();
  }

  private async websocket(stream: WsStream, exchange: RelayWebSocketRequest): Promise<void> {
    try {
      const response = await (this.options.dispatch ?? this.options.services.dispatch)(exchange.request, exchange.context);
      if (!stream.live || this.state !== "ready") {
        exchange.upgrade?.data.relay?.close();
        await response?.body?.cancel();
        return;
      }
      const handlers = this.options.websocket;
      if (exchange.upgrade && handlers) {
        const id = exchange.upgrade.data.deviceId;
        const listed = id !== undefined && this.options.services.accountRows?.row(id) != null;
        const socket = new VirtualSocket(exchange.upgrade.data, stream, handlers, listed);
        this.sockets.set(stream, socket);
        socket.open();
        return;
      }
      if (!response) { stream.reset("internal_error"); return; }
      await this.refuseSocket(stream, response);
    } catch (error) {
      exchange.upgrade?.data.relay?.close();
      if (stream.live) stream.reset(error instanceof MuxStreamError ? error.code : "internal_error");
    }
  }

  private responseHeaders(headers: Headers): [string, string][] {
    const allowed: readonly string[] = RESPONSE_HEADERS;
    return [...headers].filter(([name]) => allowed.includes(name) && (name !== "x-server-time" || this.serverTime));
  }

  private context(device: DeviceMatch, timeout: ServerContext["timeout"], upgrade: ServerContext["upgrade"],
    relayBodyBudget?: EventStreamBudget): ServerContext {
    return {
      services: this.options.services, port: this.options.port, requestIP: () => null, timeout, upgrade,
      peer: { kind: "relay", device, sessionId: this.sessionId, serverId: this.options.serverId, key: this.key }, relayBodyBudget,
    };
  }

  private async http(stream: HttpStream): Promise<void> {
    const device = this.principal();
    if (!device) { stream.reset("refused"); return; }
    this.requests.add(stream);
    const abort = new AbortController();
    let timer: (() => void) | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let held = 0;
    let queued = 0;
    let seconds = 60;
    const touch = () => {
      timer?.();
      timer = seconds > 0 ? this.clock.setTimeout(() => stream.reset("upstream_lost"), seconds * 1000) : undefined;
    };
    const timeout: ServerContext["timeout"] = (_request, budget) => { seconds = budget; touch(); };
    const id = stream.id;
    if (id !== undefined) this.activity.set(id, touch);
    const budget: EventStreamBudget = {
      reserve: (bytes) => {
        if (queued + bytes > SOURCE_LIMIT || this.sourceBytes + bytes + this.mux.stats.accountedBytes > SESSION_LIMIT) {
          stream.reset("resource_exhausted");
          return false;
        }
        queued += bytes;
        this.sourceBytes += bytes;
        return true;
      },
      release: (bytes) => { queued -= bytes; this.sourceBytes -= bytes; },
    };
    stream.onDispose = async () => {
      this.requests.delete(stream);
      timer?.();
      if (id !== undefined) this.activity.delete(id);
      abort.abort();
      await reader?.cancel();
      // the last answer of a row that went before it linked is out
      if (this.leaving && this.requests.size === 0) void this.mux.flush().then(() => this.close("auth_revoked"));
    };
    touch();
    try {
      const request = new Request(RELAY_ORIGIN + stream.request.target, {
        method: stream.request.method, headers: relayHeaders(stream.request.headers),
        body: stream.request.body === "stream" ? stream.body : null, signal: abort.signal,
      });
      const context = this.context(device, timeout, () => false, budget);
      if (stream.request.body === "stream") stream.accept();
      // a device that waits to link gets its two calls and nothing else: refused here, before any route runs
      const response = device.provisional && !linkStep(request) ? linkRequired() : await (this.options.dispatch ?? this.options.services.dispatch)(request, context);
      if (!stream.live || stream.final) { await response?.body?.cancel(); return; }
      if (!response) { stream.reset("internal_error"); return; }
      reader = response.body?.getReader();
      stream.headers(response.status, this.responseHeaders(response.headers));
      if (!stream.live) return;
      if (!reader || stream.noBody) {
        await reader?.cancel();
        stream.end();
        return;
      }
      while (stream.live) {
        const chunk = await reader.read();
        if (!stream.live) return;
        if (chunk.done) { stream.end(); return; }
        held = chunk.value.byteLength;
        if (held + this.sourceBytes + this.mux.stats.accountedBytes > SESSION_LIMIT) {
          held = 0;
          stream.reset("resource_exhausted");
          return;
        }
        this.sourceBytes += held;
        for (let offset = 0; offset < chunk.value.byteLength && stream.live; offset += WS_CONTINUATION_CAPACITY) {
          await stream.write(chunk.value.subarray(offset, offset + WS_CONTINUATION_CAPACITY));
        }
        this.sourceBytes -= held;
        held = 0;
      }
    } catch (error) {
      if (stream.live) stream.reset(error instanceof MuxStreamError ? error.code : "internal_error");
    } finally {
      this.sourceBytes -= held;
      reader?.releaseLock();
      reader = undefined;
    }
  }
}
