import { inferDeviceKind } from "../../../packages/protocol/access.ts";
import { randomBytes } from "node:crypto";
import type { ReadableStreamDefaultReader } from "node:stream/web";
import { channelBinding, helloDigest } from "../../../packages/mux/relay-e2ee.ts";
import type { SecureChannel } from "../../../packages/mux/relay-e2ee.ts";
import { MuxEngine, MuxStreamError } from "../../../packages/mux/relay-mux-engine.ts";
import { ResumeAdapter } from "../../../packages/mux/relay-resume.ts";
import { ResumeCandidates } from "../../../packages/crypto/resume-keys.ts";
import type { ResumeHost, ResumeRegistration } from "./resume.ts";
import type { HttpStream, MuxClock, SessionFrame, WsStream } from "../../../packages/mux/relay-mux-engine.ts";
import { ACCOUNT_FEATURE, ACCOUNT_LISTING_ERRORS, ACCOUNT_OPENS_ALL_FEATURE, DIRECT_CARRIER, DIRECT_TAILNET, E2EE_REKEY, E2EE_RESUME, E2EE_SUITE, FrameType, LARGE_WS_MESSAGES, LIMITS_V1, MuxProtocolError, RELAY_HINTS, RELAY_PROTOCOL, RESPONSE_HEADERS, SERVER_TIME_HEADER, WS_CONTINUATION_CAPACITY } from "../../../packages/mux/relay-mux.ts";
import type { SessionError } from "../../../packages/mux/relay-mux.ts";
import { PairingRateLimitedError, type DeviceMatch } from "../services/access/devices.ts";
import type { ListingVerdict } from "../account/mailbox.ts";
import { pullForRefusedSignIn } from "./refused-signin.ts";
import { accountSignInRefusal } from "../account/account-signin.ts";
import type { ServerContext } from "../routes/dispatch.ts";
import type { EventStreamBudget } from "../routes/machine-api.ts";
import { VirtualSocket } from "./virtual-socket.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { logAccess } from "../platform/connection-diagnostics.ts";
import { RELAY_ORIGIN, relayClock } from "./clock.ts";
import type { RelaySessionOptions, RelayWebSocketRequest } from "./session-options.ts";
import { LEAVING_MS, linkRequired, linkStep, LISTING_WAIT_MS, REKEY_EVERY, relayHeaders, SESSION_LIMIT, SOURCE_LIMIT } from "./session-policy.ts";

/**
 * One immutable principal over at most one carrier at a time, no replay. The first carrier wires its plaintext
 * onmessage callback to receive(); construction requires its Noise handshake to have completed. A resumable session
 * is handed later carriers by the resume table (resume.ts).
 */
export class RelaySession implements ResumeHost {
  readonly mux: MuxEngine;
  readonly sessionId = randomBytes(16).toString("hex");
  private state: "hello" | "auth" | "verifying" | "refused" | "ready" | "closed" = "hello";
  private readonly nonce = randomBytes(32);
  private device: DeviceMatch | undefined;
  private closingReason: SessionError | undefined;
  /** The key this session's device signed in or paired with: a `link` must start from it (docs/account.md). */
  private key = "";
  /** Whether the device signed in with AUTH, the only admission that proves it holds its key. */
  private keyProven = false;
  /** The app offered the account-opens-all mux feature on a PC with Step 2 on: it reads the account refusal codes. */
  private accountCodes = false;
  /** This HELLO is for an open by the account's key, not by a pairing. */
  private byAccountKey = false;
  private directing = false;
  private tailnet = false;
  private hinting = false;
  /** the phone offered ACCOUNT_LISTING_ERRORS: one that did not gets the older code that forgets no key over an outage */
  private listingErrors = false;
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
  /** Admitted by AUTH: the only admission a resume may follow. */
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
  }

  private welcome(features: readonly string[],
    selected: { readonly rekey_every?: number; readonly resume_window_ms?: number; readonly hello_sha256?: string } = {}): void {
    this.mux.sendSession({
      type: FrameType.WELCOME, flags: 0, stream_id: 0,
      payload: {
        protocol: "ovis-mux", version: 1, features, limits: LIMITS_V1,
        nonce: this.nonce.toString("base64url"), server_version: this.options.serverVersion,
        relay_protocol: RELAY_PROTOCOL, min_supported_client: this.options.minSupportedClient,
        ...selected,
      },
    });
  }

  get verifying(): boolean { return this.state === "verifying"; }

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
    this.unwatch?.();
    this.unwatch = undefined;
    this.leaving?.();
    return true;
  }

  close(code: SessionError = "auth_revoked", reason: SessionError = code): void {
    if (!this.markClosed(reason)) return;
    // no carrier to say it on, and a frozen clock would hold the session: it ends now
    if (this.suspendedAtClose) { this.mux.carrierLost(new MuxProtocolError(code, code)); return; }
    if (code !== "auth_revoked" && code !== "auth_changed") { this.mux.fail(code, code); return; }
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
      case FrameType.HELLO: {
        if (this.state !== "hello") { this.close("protocol_error"); return; }
        if (!frame.payload.versions.includes(1)) { this.close("unsupported_version"); return; }
        // COMPAT(relay): an app up to 0.5.17 asks here to pair without a code, which no PC takes since 0.5.18. A WELCOME
        // without that feature makes it say "update this PC"; on auth_failed it says the PC cannot take this device now and
        // asks for a new QR code or link, which does pair.
        // Remove once the client floor (client-floor.ts) is above 0.5.17
        if (frame.payload.features.includes("pair-sas")) { this.close("auth_failed"); return; }
        this.resumeSelected = this.candidates !== undefined && this.options.resumeTable !== undefined && frame.payload.features.includes(E2EE_RESUME);
        // this HELLO is the device's only offer: without resume, no later AUTH can use the candidates, so they go now,
        // before the device store (its account policy below) runs. The transport keys stay for the sign-in
        if (!this.resumeSelected) this.forgetResume();
        this.directing = this.options.directCarriers !== undefined && frame.payload.features.includes(DIRECT_CARRIER);
        this.tailnet = this.directing && frame.payload.features.includes(DIRECT_TAILNET);
        this.hinting = this.options.relayHints !== undefined && frame.payload.features.includes(RELAY_HINTS);
        const large = frame.payload.features.includes(LARGE_WS_MESSAGES);
        if (large) this.mux.sendLargeMessages();
        this.serverTime = frame.payload.features.includes(SERVER_TIME_HEADER);
        this.listingErrors = frame.payload.features.includes(ACCOUNT_LISTING_ERRORS);
        const selected: string[] = [...frame.payload.features.includes(ACCOUNT_FEATURE) ? [ACCOUNT_FEATURE] : []];
        const rekeyEvery = frame.payload.features.includes(E2EE_REKEY) ? this.options.rekeyEvery ?? REKEY_EVERY : undefined;
        if (rekeyEvery !== undefined) selected.push(E2EE_REKEY);
        if (this.resumeSelected) selected.push(E2EE_RESUME);
        // the strip check is selected whenever it is offered, whatever else this PC selects: a device reads a WELCOME
        // without the digest as a PC from before it. Every channel this PC opens kept its hello's bytes
        const helloSha256 = frame.payload.features.includes(E2EE_SUITE) ? helloDigest(this.options.channel) : undefined;
        if (helloSha256 !== undefined) selected.push(E2EE_SUITE);
        this.byAccountKey = frame.payload.features.includes(ACCOUNT_OPENS_ALL_FEATURE);
        this.accountCodes = this.options.services.devices.accountPolicyActive() && this.byAccountKey;
        // out of the account that stopped listing it: the account sign-in is taken, so the key it names can be proved and told why
        if (this.accountCodes || (this.listingErrors && frame.payload.features.includes(ACCOUNT_OPENS_ALL_FEATURE) && this.options.services.devices.readdRequired())) selected.push(ACCOUNT_OPENS_ALL_FEATURE);
        if (frame.payload.required_features.some((feature) => !selected.includes(feature) && !(feature === DIRECT_CARRIER && this.directing) && !(feature === DIRECT_TAILNET && this.tailnet) && !(feature === RELAY_HINTS && this.hinting) && !(feature === LARGE_WS_MESSAGES && large))) { this.close("unsupported_extension"); return; }
        this.state = "auth";
        // switched here, while this HELLO's record is handled and before the WELCOME that names it is queued: the
        // device switches as it decrypts that WELCOME, and neither end has handled a record past the first boundary
        if (rekeyEvery !== undefined) this.options.channel.enableRekey(rekeyEvery);
        this.rekeyEvery = rekeyEvery;
        this.welcome(selected, {
          ...rekeyEvery === undefined ? {} : { rekey_every: rekeyEvery },
          ...this.resumeSelected && this.options.resumeTable ? { resume_window_ms: this.options.resumeTable.windowMs } : {},
          ...helloSha256 === undefined ? {} : { hello_sha256: helloSha256 },
        });
        return;
      }
      case FrameType.AUTH: case FrameType.PAIR: {
        if (this.state !== "auth") { this.close("protocol_error"); return; }
        this.state = "verifying";
        const devices = this.options.services.devices;
        if (this.options.services.serveOnly) { this.close("auth_failed"); return; }
        if (frame.type === FrameType.AUTH && !await this.pullForRefusedSignIn(frame.payload.device_id, frame.payload.signature)) return;
        this.keyProven = frame.type === FrameType.AUTH;
        this.signedInByAuth = frame.type === FrameType.AUTH;
        const device = frame.type === FrameType.AUTH
          ? await devices.matchRelay(frame.payload.device_id, this.nonce, frame.payload.signature, this.options.serverId)
          : devices.pairRelay(frame.payload.code, frame.payload.label, frame.payload.public_key, undefined, this.admitNewDevice, frame.payload.kind ?? inferDeviceKind(frame.payload.label))?.device;
        // no auth_failed: the code held and was not spent, and the relay closes this client for the pass
        if (this.refused) return;
        // noted when the look itself found nothing: the PC may be able to tell again before this sign-in ends
        let untold = device === null && devices.cannotTell(this.byAccountKey);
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
          untold ||= devices.cannotTell(this.byAccountKey);
        }
        // read now, not at HELLO: the sign-in itself may have been what made this PC ask and leave
        if (!device && this.listingErrors && frame.type === FrameType.AUTH && devices.readdRequired()
          && await devices.provedFormerAccountKey(frame.payload.device_id, { nonce: this.nonce, signature: frame.payload.signature, serverId: this.options.serverId })) {
          if (this.mux.active) this.refuseListing("readd");
          return;
        }
        if (frame.type === FrameType.PAIR) this.enter(device);
        else if (device) await this.enterProved(device);
        else this.refuseKey("auth_failed", untold);
        return;
      }
      case FrameType.WELCOME: case FrameType.AUTH_OK:
      case FrameType.KEY_CHALLENGE: case FrameType.KEY_PROVE: case FrameType.KEY_PENDING:
        this.close("protocol_error");
    }
  }

  /** `provisional`: a row that waits to link is told no direct carrier or relay hints of this PC. */
  private hints(provisional: boolean): { direct?: readonly string[]; relays?: readonly string[] } {
    const direct = this.directing && !provisional ? this.options.directCarriers?.(this.tailnet) ?? [] : [];
    const relays = this.hinting && !provisional ? this.options.relayHints?.() ?? [] : [];
    return { ...direct.length ? { direct } : {}, ...relays.length ? { relays } : {} };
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
    if (verdict === "unreachable") this.close(this.listingErrors ? "account_unreachable" : "internal_error", "account_unreachable");
    // the answer that made this PC leave came in this very sign-in: the device that proved its key hears what its next one would
    else if (verdict === "readd" || (verdict === "refused" && this.keyProven && this.options.services.devices.readdRequired())) this.close(this.listingErrors ? "account_readd_required" : "auth_failed", "account_readd_required");
    else this.refuseKey("auth_failed");
  }

  /**
   * No row for a device's key. A client deletes its key on either code, so a PC that cannot tell who its devices are
   * (DeviceStore.cannotTell) says `internal_error`, which every client takes for a PC to try again later. The device
   * stays out all the same, and every key refused here hears the same.
   */
  private refuseKey(code: "auth_failed" | "auth_revoked", untold = false): void {
    this.close(untold || this.options.services.devices.cannotTell(this.byAccountKey) ? "internal_error" : code);
  }

  /** A verified AUTH or PAIR becomes this session's one principal. */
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
      // a row that stopped standing while its proof was checked (an account row that expired) ends the session; with
      // the flag off nothing changes
      if (!row && this.mux.active && devices.opensAll()) { this.refuseKey("auth_failed"); return; }
      this.unwatch();
      return;
    }
    if (row.role !== device.role) {
      this.close("auth_changed");
      return;
    }
    this.device = Object.freeze(device);
    // a key sent with a code was never signed with: nothing account-side may rest on it
    this.key = this.keyProven ? row.key ?? "" : "";
    // The commit callback runs before the sink: synchronous carriers can immediately OPEN.
    // Until then OPEN is still unauthenticated, even while AUTH_OK waits behind receipt credit.
    this.mux.enqueueControl({
      type: FrameType.AUTH_OK, flags: 0, stream_id: 0,
      payload: { session_id: this.sessionId, device_id: device.id, role: device.role, ...this.hints(row.provisional) },
    }, undefined, () => {
      if (!this.options.services.devices.sessionRow(device.id)) { this.refuseKey("auth_revoked"); return; }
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
    if (!row) { if (!this.leaving) this.refuseKey("auth_revoked"); return; }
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
