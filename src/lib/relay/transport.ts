import type { MuxClock, WsStream } from "../../../shared/relay-mux-engine.ts";
import { MuxStreamError } from "../../../shared/relay-mux-engine.ts";
import { LIMITS_V1, REQUEST_HEADERS } from "../../../shared/relay-mux.ts";
import { isTailnetCarrier, MuxProtocolError } from "../../../shared/relay-mux.ts";
import { isOfferDirectCarrier } from "../../../shared/relay-offer.ts";
import type { RelayOffer } from "../../../shared/relay-offer.ts";
import type { EventSourceLike, Transport, WebSocketLike } from "../transport.ts";
import { CarrierDownError } from "../transport.ts";
import { t } from "../i18n.ts";
import { openRelayChannel, RelayNewSessionsRefusedError, RelayOverCapError, RelayPcOfflineError, UnsafeRelayDestinationError } from "./channel.ts";
import { AccountOpenUnsupportedError, DirectCarrierUnusableError, openRelayChannelWithFallback, pingRelays, probeDirect } from "../../../shared/relay-channel.ts";
import { relayCandidates } from "../../../shared/relay-regions.ts";
import { openRefusalOf } from "../account/openPc.ts";
import type { RelayChannel, RelayChannelOptions, RelayServerInfo, RelaySocket } from "./channel.ts";
import { indexedDeviceStore, ServerIdentityChangedError } from "./device.ts";
import { relayResourceUrl, serveRelayResources } from "./resources.ts";
import { startWakeDetector, type WakeDetector } from "../../../shared/relay-wake.ts";

export interface RelayTransportOptions extends RelayChannelOptions {
  readonly openChannel?: typeof openRelayChannel;
  readonly clock?: MuxClock;
  readonly onFatal?: (error: Error) => void;
  /** Return temporary saved-key refusals through onFatal so the shell can show its wait and own the retry. */
  readonly handOffSavedRefusals?: boolean;
  /**
   * A reconnect found the relay with nobody for this PC for its whole wait (RECONNECT_PC_ANSWER_MS): the PC is off or
   * gone from the relay. Reconnecting goes on; the hosted shell may move to another PC (shell.tsx).
   */
  readonly onPcAway?: () => void;
  /**
   * Opens a socket to one of the PC's direct carriers (`ws://<private IPv4>:<port>`, docs/relay.md "Direct on the
   * same network"): the native apps' plugin, as a page on https cannot.
   */
  readonly directSocket?: (url: string) => RelaySocket;
  readonly directTailnet?: () => boolean;
  /** PCs whose last direct-vs-relay race was won by the relay (0 ms head start on the next race); module cache by default. */
  readonly relayWinners?: Set<string>;
  /** Wall clock for OS sleep/wake detection; Date.now by default. */
  readonly now?: () => number;
  /** Clock for OS sleep/wake checks; real clock in production when `clock` is omitted. */
  readonly wakeClock?: MuxClock;
}

export const DIRECT_BUDGET_MS = 1_500;
export const DIRECT_HEAD_START_MS = 100;
/** PCs remembered in the adaptive relay-winner cache: bounded so long-lived apps stay O(1) in memory. */
const MAX_RELAY_WINNERS = 256;
const defaultRelayWinners = new Set<string>();

/** Clears the module-level adaptive direct-vs-relay winner cache. */
export function clearRelayWinners(): void { defaultRelayWinners.clear(); }

function rememberRelayWinner(winners: Set<string>, serverId: string): void {
  winners.delete(serverId);
  winners.add(serverId);
  while (winners.size > MAX_RELAY_WINNERS) {
    const oldest = winners.values().next().value;
    if (oldest === undefined) break;
    winners.delete(oldest);
  }
}
/** Direct carriers tried at once: the apps' plugins open at most two sockets (OvisDirectPlugin MAX_SOCKETS). */
export const DIRECT_SOCKETS = 2;
/** The longest a probe waits for the plugin to let a closed socket go, its place taken till then (iOS: up to 5 s). */
const DIRECT_RELEASE_MS = 5_000;
const DIRECT_PROBE_EVERY_MS = 5 * 60_000;
const DIRECT_IDLE_CHECK_MS = 5_000;
const DIRECT_IDLE_CHECKS = 12;
const SOCKET_QUIET_MS = 3_000;
/** The least time between two races of a connected PC's relays (on showing the page, or the network coming back). */
export const RERACE_EVERY_MS = 60_000;
const RERACE_PING_MS = 3_000;
/** Another relay is moved to only when its ping comes back in at most half this one's time, and this much sooner. */
const RERACE_MARGIN_MS = 20;
/**
 * The relay a re-race moved to gets this head start in the reconnect's race: the re-race measured its ping alone, and
 * a race also counts opening the socket, which could otherwise send the reconnect straight back.
 */
const RERACE_HEAD_START_MS = 300;
/**
 * A change of the network's type (Wi-Fi joined or left: `navigator.connection`, which Android's WebView and Chrome have)
 * re-probes the PC's direct carriers at once, at most this often: changes inside the wait probe once when it ends. A
 * phone that walks onto the PC's Wi-Fi with the app open fires no `online` (it never went offline), and would otherwise
 * stay on the relay until the next probe, five minutes or more away.
 */
export const NETWORK_REPROBE_MIN_MS = 10_000;
/**
 * After the network changed, the direct carrier was lost, or the page started on the relay (a settle window), while the
 * relay carries the connection: when the PC's direct carriers are probed again, counted from the start of the window,
 * besides the probe at its start; then every DIRECT_PROBE_EVERY_MS as before. A handover leaves the new network
 * unsettled for seconds to a minute or more (Wi-Fi joined and not yet the default network, Tailscale reconnecting over
 * it), so the reconnect and the probe right after it often find no direct carrier; without these the relay kept a phone
 * that had just joined the PC's Wi-Fi for five minutes or more. 2 s, then every 5 s for two minutes and every 10 s up to
 * three: a carrier that answers again in the first two minutes is used within 10 s, even when the plugin takes its full
 * DIRECT_RELEASE_MS to let the proving socket go, at the cost of one socket per carrier the PC names (at most four, two
 * at a time) per probe, and none once one answers. A probe that runs past the next time (silent carriers, a plugin slow
 * to let sockets go) is followed by the next one at once, never by a burst of them. Fixed times, not gaps a probe uses
 * up: a probe run out of turn (the page shown again) or one its channel ended moves none of them.
 */
export const SETTLE_PROBES_AT_MS: readonly number[] = [
  2_000,
  ...Array.from({ length: 24 }, (_, step) => (step + 1) * 5_000),
  ...Array.from({ length: 6 }, (_, step) => 130_000 + step * 10_000),
];

/**
 * When the next probe of the direct carriers is due: the first settle time after the last probe started, inside a
 * settle window that began at `settledFrom`, else DIRECT_PROBE_EVERY_MS (times `backoff`) after it.
 */
export function nextDirectProbeAt(probedAt: number, settledFrom: number, backoff: number): number {
  const steady = probedAt + DIRECT_PROBE_EVERY_MS * backoff;
  const settle = SETTLE_PROBES_AT_MS.map((at) => settledFrom + at).find((due) => due > probedAt);
  return settle === undefined ? steady : Math.min(settle, steady);
}

/** One lane of a transport's probes of the PC's direct carriers (upgrade): its Tailscale carriers or its LAN ones. */
interface ProbeLane { readonly tailnet: boolean; running: boolean; probedAt: number; reprobe: boolean; cancel: (() => void) | undefined }

interface NetworkInformationLike extends EventTarget { readonly type?: string }

function networkInformation(): NetworkInformationLike | undefined {
  return (globalThis.navigator as { connection?: NetworkInformationLike } | undefined)?.connection;
}


function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void; readonly reject: (error: unknown) => void } {
  let resolve = (): void => {};
  let reject = (_error: unknown): void => {};
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

type Opening = ReturnType<typeof deferred>;

function untilClosed(inner: RelaySocket, closed: () => void): RelaySocket {
  let listener: RelaySocket["onclose"] = null;
  inner.onclose = (event) => { closed(); listener?.(event); };
  return {
    get binaryType() { return inner.binaryType; }, set binaryType(value) { inner.binaryType = value; },
    get readyState() { return inner.readyState; },
    send: (data) => inner.send(data), close: (code, reason) => inner.close(code, reason),
    get onmessage() { return inner.onmessage; }, set onmessage(value) { inner.onmessage = value; },
    get onclose() { return listener; }, set onclose(value) { listener = value; },
    get onerror() { return inner.onerror; }, set onerror(value) { inner.onerror = value; },
  };
}

/** Whether to hand a refusal back to the shell rather than retry it on this transport. The shell retries account holds and temporary refusals with the same key. */
export function isFatalRelayError(error: unknown, { accountOpensAll = false, handOffSavedRefusals = false }: Pick<RelayTransportOptions, "accountOpensAll" | "handOffSavedRefusals"> = {}): error is Error {
  if (error instanceof ServerIdentityChangedError || error instanceof UnsafeRelayDestinationError || error instanceof AccountOpenUnsupportedError) return true;
  // the relay takes no new device for this PC while its account is past its limits, or closed metered traffic at its byte cap
  if (error instanceof RelayNewSessionsRefusedError || error instanceof RelayOverCapError) return true;
  return error instanceof MuxProtocolError && (((accountOpensAll || handOffSavedRefusals) && openRefusalOf(error, accountOpensAll) !== null) || error.code === "auth_revoked" || error.code === "auth_failed"
    || error.code === "account_unreachable" || error.code === "account_readd_required"
    || error.code === "unsupported_version" || error.code === "unsupported_extension" || error.code === "unsupported_transport");
}

const clock: MuxClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

const HTTP_QUEUE_LIMIT = 64;
const HTTP_QUEUE_TIMEOUT_MS = 30_000;
/** The mux queues at most 4 MiB of outgoing payload across streams: a socket holds no more than that waiting to reach it. */
const WS_SEND_QUEUE_LIMIT = 4 * 1024 * 1024;

const WS_SEND_QUEUE_MESSAGES = 16_384;

function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) { bytes += 4; index++; }
    else bytes += 3; // a lone surrogate encodes as U+FFFD
  }
  return bytes;
}

function knownSize(body: BodyInit | null | undefined): number | undefined {
  if (typeof body === "string") return utf8Length(body);
  if (body instanceof Blob) return body.size;
  if (body instanceof FormData) {
    let size = 0;
    for (const [name, value] of body) size += utf8Length(name) + (typeof value === "string" ? utf8Length(value) : value.size);
    return size;
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
  return undefined;
}

function tooLarge(): TypeError {
  return new TypeError(`Relay request body is over ${LIMITS_V1.max_request_body_bytes} bytes`);
}

function target(url: string): string {
  const parsed = new URL(url, "https://relay.ovis.invalid");
  return parsed.pathname + parsed.search;
}

function method(value: string): "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" {
  switch (value) {
    case "GET": case "HEAD": case "POST": case "PUT": case "PATCH": case "DELETE": case "OPTIONS": return value;
    default: throw new TypeError(`Unsupported relay method: ${value}`);
  }
}

/** Property handlers occupy the listener position of their first non-null assignment. */
function eventProperties(target: EventTarget, names: readonly string[]): void {
  for (const name of names) {
    let handler: EventListener | null = null;
    const listener = (event: Event): void => { handler?.call(target, event); };
    Object.defineProperty(target, `on${name}`, {
      configurable: true, enumerable: true,
      get: () => handler,
      set: (value: EventListener | null) => {
        if (value === null) target.removeEventListener(name, listener);
        else if (handler === null) target.addEventListener(name, listener);
        handler = value;
      },
    });
  }
}

/**
 * How long a reconnect waits at the relay for a PC that is away, under the relay's own 30 s hold
 * (relay/core.ts OFFLINE_WAIT_MS): with the one-second pause between such waits, a phone opens
 * about two relay sockets a minute while its PC is away, well under the relay's per-address limit.
 */
export const RECONNECT_PC_ANSWER_MS = 25_000;

/**
 * The pause before the carrier is reconnected after it dropped: none when it had been up RETRY_AT_ONCE_AFTER_MS (with
 * the network up that is one handshake), else 0.25 s first, as for the browser's own WebSocket (ws.ts backoffDelay),
 * then twice as long after each failed attempt, up to 30 s. A carrier that keeps dropping right after it opens is never
 * tried at once, so it cannot hammer the relay. From the 2 s step on, each pause is
 * `step * (0.5 + random)`, so the phones one relay restart dropped together do not try again in lockstep. In its first
 * minute down that is about eight attempts, each one socket per relay raced, well under the relay's per-address limit
 * (relay/bun-limits.ts, 120 a minute). A retry armed while the page is hidden waits 1 s at least: nobody is looking, and
 * showing it reconnects at once (wake).
 */
export const RETRY_FIRST_MS = 250;
export const RETRY_HIDDEN_FIRST_MS = 1_000;
export const RETRY_AT_ONCE_AFTER_MS = 10_000;
/**
 * How long a carrier liveness probe waits for a mux PONG at most before treating an open carrier as half-open: it waits
 * CARRIER_PROBE_RTTS of the carrier's measured round trips, and at least CARRIER_PROBE_MIN_MS, as a live carrier answers in
 * about one, also on a phone whose radio just woke. A flat 3 s wait made every reopen on a dead socket (a Wi-Fi/cellular
 * handoff, a NAT entry that expired, a short trip to the background) take over 3 s before its redial began.
 */
export const CARRIER_PROBE_MS = 3_000;
export const CARRIER_PROBE_MIN_MS = 1_000;
const CARRIER_PROBE_RTTS = 4;
const RETRY_JITTER_FROM_MS = 2_000;
const RETRY_MAX_MS = 30_000;
/** the pause after an attempt the relay held for a PC that is away: that attempt was a wait, not a hammering */
const RETRY_PC_AWAY_MS = 1_000;

export async function openRelayTransport(offer: RelayOffer, options: RelayTransportOptions = {}): Promise<RelayTransport> {
  const transport = new RelayTransport(offer, options);
  try { await transport.connect(); return transport; }
  catch (error) { transport.close(); throw error; }
}

export class RelayTransport implements Transport {
  readonly kind = "relay";
  private channel: RelayChannel | undefined;
  private known: RelayServerInfo | undefined;
  private generation = 0;
  private relay: string;
  /** What the callers of connect() wait for: the outcome of the attempt running for them now (`attempt`). */
  private opening: Opening | undefined;
  /**
   * The attempt `opening` runs: its own abort, and whether the page was hidden at any time since it began. Such an
   * attempt may have been frozen with its socket still connecting: showing the page drops it (wake), and its failure
   * says nothing of the relay, so it never falls back to the other one.
   */
  private attempt: { readonly abort: AbortController; hidden: boolean } | undefined;
  private stopped = false;
  private delay = RETRY_FIRST_MS;
  private upSince: number | null = null;
  private cancelRetry: (() => void) | undefined;
  private readonly abort = new AbortController();
  private readonly waitingHttp = new Set<{ run: () => boolean; fail: (error: unknown) => void }>();
  /** the sockets opened on this transport and not closed yet: a switch waits until what was sent on them has left */
  private readonly sockets = new Set<RelayWebSocket>();
  private readonly renewing = new Set<{ after: number; up: () => void }>();
  private directCarriers: readonly string[] | undefined;
  private openHttp = 0;
  private socketSentAt = -Infinity;
  private probeBackoff = 1;
  /** requests whose body is still being read before they open (Firefox buffers it) */
  private preparingHttp = 0;
  /** upgrade()'s two lanes: the PC's Tailscale carriers and its LAN ones */
  private readonly lanes: readonly ProbeLane[] = [true, false].map((tailnet) => ({ tailnet, running: false, probedAt: -Infinity, reprobe: false, cancel: undefined }));
  /** when the current settle window began (SETTLE_PROBES_AT_MS), -Infinity outside one */
  private settledFrom = -Infinity;
  private upgradeAbort: AbortController | undefined;
  private switching: RelayChannel | undefined;
  private switchingDirect = false;
  /** the channel was closed for a relay a re-race found faster: its reconnect races again, from that relay */
  private switchingRelay = false;
  /** the reconnects after such a close, until one opens: the relay it moved to (`relay`) gets RERACE_HEAD_START_MS */
  private movedRelay = false;
  /** the relay the PC did not answer on when this transport last connected: a re-race leaves it out */
  private missed: string | undefined;
  private reracedAt = -Infinity;
  private reracing: AbortController | undefined;
  private found: "pc" | "relay" | undefined;
  private readonly relayWinners: Set<string>;
  private wakeDetector: WakeDetector | undefined;
  private wakeReconnect = false;
  private probingChannel: RelayChannel | undefined;
  private cancelCarrierProbe: (() => void) | undefined;
  private readonly stopResources: () => void;
  readonly reconnectNow = (): void => {
    // The click may arrive after an automatic reconnect has already put the carrier back up.
    if (!this.channel?.carrierOpen) this.sleptWake();
  };
  private readonly sleptWake = (): void => {
    if (this.stopped) return;
    // a sleep may end on a different network and with half-open sockets still reporting OPEN
    this.relayWinners.delete(this.offer.server_id);
    if (this.channel) {
      this.wakeReconnect = true;
      this.delay = RETRY_FIRST_MS;
      this.channel.close();
      return;
    }
    if (this.opening) {
      ++this.generation;
      this.attempt?.abort.abort();
      this.cancelRetry?.();
      this.cancelRetry = undefined;
      this.delay = RETRY_FIRST_MS;
      this.begin(this.opening);
      return;
    }
    if (this.cancelRetry) {
      this.cancelRetry();
      this.cancelRetry = undefined;
      this.delay = RETRY_FIRST_MS;
      void this.connect().catch((error: unknown) => this.failed(error));
    }
  };
  private networkType: string | undefined;
  private networkProbedAt = -Infinity;
  private cancelNetworkProbe: (() => void) | undefined;
  /** Only the type counts: the estimates beside it (effectiveType, downlink, rtt) change all the time on one network. */
  private readonly networkChanged = (): void => {
    const type = networkInformation()?.type;
    if (this.stopped || type === this.networkType) return;
    this.networkType = type;
    if (this.cancelNetworkProbe) return;
    const timers = this.options.clock ?? clock;
    const probe = (): void => { this.cancelNetworkProbe = undefined; this.networkProbedAt = timers.now(); this.networkBack(); };
    const wait = this.networkProbedAt + NETWORK_REPROBE_MIN_MS - timers.now();
    if (wait <= 0) probe(); else this.cancelNetworkProbe = timers.setTimeout(probe, wait);
  };
  private readonly networkBack = (): void => {
    // a network change may have brought the device back onto the PC's LAN or Tailscale: give direct its head start again
    this.relayWinners.delete(this.offer.server_id);
    this.settle();
    this.wake();
  };
  private readonly wake = (): void => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      if (this.attempt) this.attempt.hidden = true;
      return;
    }
    if (!this.stopped && this.channel && !this.channel.carrierOpen) {
      this.wakeReconnect = true;
      this.delay = RETRY_FIRST_MS;
      this.channel.close();
      return;
    }
    if (!this.stopped && this.channel) {
      this.probeCarrier();
      if (this.channel.direct === undefined) {
        for (const lane of this.lanes) { lane.probedAt = -Infinity; lane.reprobe = lane.running; }
        this.upgrade(this.channel);
        this.rerace(this.channel);
      }
    }
    // its socket may still be connecting from before a freeze, and would fail only seconds from now: start again at once
    if (!this.stopped && this.opening && this.attempt?.hidden) {
      ++this.generation;
      this.attempt.abort.abort();
      this.cancelRetry?.();
      this.cancelRetry = undefined;
      // whoever waits for the dropped attempt waits for this one from now on, whatever the dropped one still does
      this.begin(this.opening);
      return;
    }
    if (this.stopped || this.channel || this.opening) return;
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    void this.connect().catch((error: unknown) => this.failed(error));
  };
  /**
   * The page came back whole from the browser's back/forward cache (pageshow, persisted): what it left open may have been
   * ended under it with no close event, still reading open (WebKit's socket; the phone app's direct socket, whose plugin
   * closes them as the page is left). Its carrier is taken as gone, as wake takes one that reads closed.
   */
  private readonly restored = (event: Event): void => {
    if ((event as { persisted?: unknown }).persisted !== true || this.stopped) return;
    if (this.attempt) this.attempt.hidden = true;
    if (this.channel) { this.channel.close(); return; }
    this.wake();
  };
  private readonly aborted = (): void => this.close();

  constructor(private readonly offer: RelayOffer, private readonly options: RelayTransportOptions = {}) {
    options.signal?.throwIfAborted();
    this.relay = offer.relay;
    this.relayWinners = options.relayWinners ?? defaultRelayWinners;
    this.stopResources = serveRelayResources(this, offer.server_id, () => !this.stopped && this.channel?.mux.active === true);
    options.signal?.addEventListener("abort", this.aborted, { once: true });
    globalThis.addEventListener?.("online", this.networkBack);
    globalThis.addEventListener?.("pageshow", this.restored);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.wake);
    const network = networkInformation();
    this.networkType = network?.type;
    network?.addEventListener?.("change", this.networkChanged);
  }

  private armWake(): void {
    if (this.stopped || this.wakeDetector) return;
    const wakeClock = this.options.wakeClock
      ?? (this.options.clock === undefined || this.options.now !== undefined ? (this.options.clock ?? clock) : undefined);
    if (!wakeClock) return;
    this.wakeDetector = startWakeDetector({ clock: wakeClock, wallNow: this.options.now ?? Date.now, onWake: this.sleptWake,
      // a hidden page keeps its live channel; showing it again checks the carrier (wake)
      timersThrottled: () => typeof document !== "undefined" && document.visibilityState === "hidden" });
  }

  connect(): Promise<void> {
    if (this.opening) return this.opening.promise;
    if (this.stopped || this.channel) return Promise.resolve();
    this.armWake();
    const opening = deferred();
    this.opening = opening;
    // a switch started on a carrier that was up says nothing of the one it opens: a failure waits its usual pause
    this.upSince = null;
    this.begin(opening);
    return opening.promise;
  }

  /** Runs an attempt for the callers waiting on `opening`: only the attempt running when it ends settles them. */
  private begin(opening: Opening): void {
    const attempt = { abort: new AbortController(), hidden: globalThis.document?.visibilityState === "hidden" };
    this.attempt = attempt;
    const settle = (error?: { readonly cause: unknown }): void => {
      if (this.attempt !== attempt) return;
      this.attempt = undefined;
      this.opening = undefined;
      if (error === undefined) opening.resolve(); else opening.reject(error.cause);
    };
    this.establish(attempt).then(() => settle(), (cause: unknown) => settle({ cause }));
  }

  private async establish(attempt: { readonly abort: AbortController; readonly hidden: boolean }): Promise<void> {
    const generation = ++this.generation;
    // A one-use pairing code must never be reused after admission; until a channel opened, an attempt that replaces
    // the first one (wake) is still the first pairing.
    const first = this.known === undefined;
    const { code, ...savedOffer } = this.offer;
    const offer = first ? this.offer : savedOffer;
    const options: RelayChannelOptions & { readonly signal: AbortSignal } = {
      ...this.options, signal: AbortSignal.any([this.abort.signal, attempt.abort.signal]),
      ...(first ? {} : { pcAnswerMs: RECONNECT_PC_ANSWER_MS }),
      onAssigned: (pcOnline) => {
        if (generation !== this.generation || this.channel) return;
        if (pcOnline !== true) this.unreachedNow("pc");
        if (!attempt.hidden) this.options.onAssigned?.(pcOnline);
      },
      onClose: (error) => {
        if (generation !== this.generation || this.stopped) return;
        const switching = this.switching !== undefined && this.switching === this.channel;
        // a direct carrier lost on its own is most often a handover: it may answer again once the new network settles
        if (!switching && this.channel?.direct !== undefined) this.settle();
        this.switching = undefined;
        this.endUpgrade();
        this.stopCarrierProbe();
        this.channel = undefined;
        this.routeChanged();
        this.failWaitingHttp(new CarrierDownError());
        if (!switching) this.options.onClose?.(error);
        const toRelay = switching && this.switchingRelay;
        this.switchingRelay = false;
        if (switching && !toRelay) this.switchingDirect = true;
        if (switching) void this.connect().then(() => {
          if (toRelay) return;
          if (this.channel && this.channel.direct === undefined) this.probeBackoff = Math.min(this.probeBackoff * 2, 12);
          else if (this.channel) this.probeBackoff = 1;
        }).catch((failure: unknown) => this.failed(failure));
        else this.failed(error, true);
      },
    };
    let opened: { channel: RelayChannel; relay: string; candidates: readonly string[]; missed?: string };
    try { opened = await this.race(offer, options, () => !attempt.hidden); }
    catch (error) {
      // dropped for a newer attempt (wake) or by close: its failure is no one's
      if (generation !== this.generation) return;
      throw error;
    }
    const { channel, relay, candidates, missed } = opened;
    this.relay = relay;
    this.missed = missed;
    this.movedRelay = false;
    if (candidates.length > 1) this.reracedAt = (this.options.clock ?? clock).now();
    if (generation !== this.generation || this.stopped) { channel.close(); return; }
    if (!channel.mux.active) throw new TypeError("Relay carrier lost during admission");
    this.channel = channel;
    this.found = undefined;
    // what this carrier's PC selected is known before anyone is told it is up (its version)
    this.known = channel.server;
    this.routeChanged();
    channel.mux.onStreamAvailable = () => {
      for (const pending of this.waitingHttp) if (!pending.run()) break;
    };
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.delay = RETRY_FIRST_MS;
    this.upSince = (this.options.clock ?? clock).now();
    // the round trip a later liveness probe scales its wait by (probeCarrier)
    void channel.mux.measure();
    for (const waiting of this.renewing) {
      if (generation > waiting.after) { this.renewing.delete(waiting); waiting.up(); }
    }
    // a renew asked while this attempt was on its way: it may have signed with the old key, so the next one signs again
    if (this.renewing.size > 0) { channel.close(); return; }
    if (this.options.directSocket) {
      this.directCarriers = channel.directCarriers ?? [];
      if (channel.direct === undefined) {
        // a page or app that starts (or reloads) on the relay while the PC names direct carriers is most often in a
        // handover too: its first channel, or its probe right after, can come seconds before the carriers answer
        if (first && this.directCarriers.length > 0) this.settle();
        this.upgrade(channel);
      } else this.settledFrom = -Infinity;
    }
    // the PC named a relay this attempt did not race (a PC saved before it named any): raced now, not at the next start
    const named = channel.device.relays;
    if (channel.direct === undefined && named !== undefined && relayCandidates([relay], named).some((other) => !candidates.includes(other))) this.rerace(channel, true);
  }

  private race(offer: RelayOffer, options: RelayChannelOptions & { readonly signal: AbortSignal }, mayFallBack: () => boolean): Promise<{ channel: RelayChannel; relay: string; candidates: readonly string[]; missed?: string }> {
    const moved = this.movedRelay;
    const viaRelay = (signal: AbortSignal, onClose = options.onClose, onAssigned = options.onAssigned) => openRelayChannelWithFallback(offer,
      { ...options, signal, onClose, onAssigned, offerDirect: this.options.directSocket !== undefined, offerTailnet: this.options.directTailnet?.() === true,
        ...(moved ? { raceHeadStartMs: RERACE_HEAD_START_MS } : {}) }, this.options.openChannel ?? openRelayChannel, this.relay, mayFallBack);
    const offerDirect = offer.direct?.filter((carrier) => isOfferDirectCarrier(carrier) && (this.options.directTailnet?.() === true || !isTailnetCarrier(carrier))) ?? [];
    const codePairing = offer.code !== undefined;
    if (!this.options.directSocket || (codePairing && offerDirect.length === 0)) return viaRelay(options.signal);
    // a race the relay won by a hair would bring a switch the probe just earned back onto the relay, time after time;
    // when the relay won the previous race for this PC against direct candidates, skip the head start (0 ms) so away
    // clients do not pay DIRECT_HEAD_START_MS on every reconnect
    const proven = this.switchingDirect;
    const headStartMs = proven ? undefined : this.relayWinners.has(offer.server_id) ? 0 : DIRECT_HEAD_START_MS;
    this.switchingDirect = false;
    let winner: "direct" | "relay" | undefined;
    let hadDirectCandidates = false;
    const lost = (side: "direct" | "relay") => (error: Error): void => { if (winner === side) options.onClose?.(error); };
    const directEnd = new AbortController();
    const relayEnd = new AbortController();
    const codeRaceAuthFailed = (error: unknown): boolean => codePairing && error instanceof MuxProtocolError && error.code === "auth_failed";
    return new Promise((resolve, reject) => {
      let settled = false;
      let directDone = false;
      let relayStarted = false;
      let relayFailure: { error: unknown } | undefined;
      let directFailure: { error: unknown } | undefined;
      let relayAssignment: { readonly pcOnline: boolean | undefined } | undefined;
      let cancelHeadStart: (() => void) | undefined;
      const win = (side: "direct" | "relay", result: { channel: RelayChannel; relay: string; candidates: readonly string[]; missed?: string }): void => {
        if (settled) { result.channel.close(); return; }
        settled = true;
        winner = side;
        if (side === "direct") this.relayWinners.delete(offer.server_id);
        else if (hadDirectCandidates) rememberRelayWinner(this.relayWinners, offer.server_id);
        cancelHeadStart?.();
        (side === "direct" ? relayEnd : directEnd).abort();
        resolve(result);
      };
      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        cancelHeadStart?.();
        directEnd.abort();
        relayEnd.abort();
        reject(error);
      };
      const startRelay = (): void => {
        if (relayStarted || settled) return;
        relayStarted = true;
        viaRelay(AbortSignal.any([options.signal, relayEnd.signal]), lost("relay"), (pcOnline) => {
          if (settled) return;
          if (directDone) options.onAssigned?.(pcOnline);
          else relayAssignment = { pcOnline };
        }).then((result) => win("relay", result), (error: unknown) => {
          relayFailure = { error };
          if (directDone) fail(directFailure && !isFatalRelayError(error, this.options) ? directFailure.error : error);
          // the relay's byte cap is no word on the LAN: a direct attempt still under way goes on, and the cap is the
          // answer only if it cannot open
          else if (isFatalRelayError(error, this.options) && !codeRaceAuthFailed(error) && !(error instanceof RelayOverCapError)) fail(error);
        });
      };
      // a direct code pairing the PC holds for its screen: the relay is not raced against the person's approval
      const pending = (): void => cancelHeadStart?.();
      this.openDirect(offer, { ...options, onClose: lost("direct") }, directEnd.signal, proven, offerDirect, () => { hadDirectCandidates = true; }, pending).then((channel) => {
        directDone = true;
        if (channel) win("direct", { channel, relay: this.relay, candidates: [] });
        else if (relayFailure) fail(relayFailure.error);
        else {
          // An absent relay room is not an offline PC if the LAN or Tailscale still has it.
          if (!settled && relayAssignment !== undefined) options.onAssigned?.(relayAssignment.pcOnline);
          cancelHeadStart?.(); startRelay();
        }
      }, (error: unknown) => {
        directDone = true;
        // During a single-use code race, auth_failed on direct may mean the relay already spent the code (or an older PC refuses direct pairing): let the relay settle before failing.
        if (codeRaceAuthFailed(error)) {
          directFailure = { error };
          if (relayFailure) fail(isFatalRelayError(relayFailure.error, this.options) ? relayFailure.error : error);
          else { cancelHeadStart?.(); startRelay(); }
          return;
        }
        fail(error);
      });
      if (headStartMs === 0) startRelay();
      else if (headStartMs !== undefined) cancelHeadStart = (this.options.clock ?? clock).setTimeout(startRelay, headStartMs);
    });
  }

  /** Only a refusal by the PC itself, after Noise proved it is the PC, is final there as it is through the relay. */
  private async openDirect(offer: RelayOffer, options: RelayChannelOptions & { readonly signal: AbortSignal }, ended: AbortSignal, proven = false, offerDirect: readonly string[] = [], onCandidates?: () => void, onPending?: () => void): Promise<RelayChannel | undefined> {
    const socket = this.options.directSocket;
    if (!socket) return undefined;
    // the direct budget counts from here: reading the saved route spends it too, so a store that never answers ends
    // with no direct carrier and leaves the outcome to the relay
    const ends = performance.now() + DIRECT_BUDGET_MS;
    let carriers: string[];
    if (offer.code !== undefined) {
      carriers = [...new Set(offerDirect)];
    } else {
      if (this.directCarriers === undefined) {
        const read = (this.options.store ?? indexedDeviceStore).get(offer.server_id);
        const signal = AbortSignal.any([options.signal, ended]);
        let gaveUp = (): void => {};
        // null: the read did not answer in time (a later attempt reads again); a failed read is an answer with no route
        const saved = await new Promise<readonly string[] | null>((resolve) => {
          const timer = setTimeout(() => resolve(null), DIRECT_BUDGET_MS);
          const aborted = (): void => resolve(null);
          signal.addEventListener("abort", aborted, { once: true });
          gaveUp = () => { clearTimeout(timer); signal.removeEventListener("abort", aborted); };
          read.then((device) => resolve(device?.direct ?? []), () => resolve([]));
        }).finally(() => gaveUp());
        if (saved === null) return undefined;
        this.directCarriers ??= saved;
      }
      carriers = [...new Set([...this.directCarriers, ...offerDirect])];
    }
    if (ended.aborted || carriers.length === 0) return undefined;
    onCandidates?.();
    // at most DIRECT_SOCKETS at once (the apps' plugins open no more), in two lanes: the PC's Tailscale carriers and
    // its LAN ones. With both, each lane has one socket, so a silent LAN address never keeps the Tailscale one out of
    // the race, and the Tailscale one keeps its whole budget (away from home it is the slow one); a lane alone has both.
    // A switch a probe earned (`proven`, its carrier first) starts that carrier's lane first: the plugin's place its probe
    // just let go must not go to the other lane, whose socket would leave the proven carrier none.
    const byKind = [carriers.filter((carrier) => isTailnetCarrier(carrier)), carriers.filter((carrier) => !isTailnetCarrier(carrier))];
    const lanes = (proven && !isTailnetCarrier(carriers[0]!) ? byKind.reverse() : byKind).map((queue) => ({ queue, running: 0 }));
    let kept: string | undefined;
    let settled = false;
    const attempts = new Map<string, AbortController>();
    const endOthers = (than?: string): void => { for (const [carrier, attempt] of attempts) if (carrier !== than) attempt.abort(); };
    const offerTailnet = this.options.directTailnet?.() === true;
    return new Promise((resolve, reject) => {
      const running = (): number => lanes.reduce((sum, lane) => sum + lane.running, 0);
      const slots = (): number => lanes.every((other) => other.queue.length + other.running > 0) ? 1 : DIRECT_SOCKETS;
      const next = (): void => {
        for (;;) {
          if (settled || ended.aborted || this.stopped || running() >= DIRECT_SOCKETS) return;
          const lane = lanes.find((candidate) => candidate.queue.length > 0 && candidate.running < slots());
          const left = ends - performance.now();
          if (!lane || left <= 0) return;
          const direct = lane.queue.shift()!;
          const rounds = proven && direct === carriers[0] ? 1 : Math.ceil((lane.queue.length + lane.running + 1) / slots());
          lane.running++;
          const attempt = new AbortController();
          attempts.set(direct, attempt);
          const timer = setTimeout(() => attempt.abort(), left / rounds);
          const signal = AbortSignal.any([options.signal, attempt.signal, ended]);
          const onClose = (error: Error): void => { if (kept === direct) options.onClose?.(error); };
          // the plugin counts a socket until its close is done (iOS: up to 5 s after asking): the lane's place frees only then
          const freed = deferred();
          let opened = false;
          const counted = (url: string): RelaySocket => { opened = true; return untilClosed(socket(url), freed.resolve); };
          // KEY_PENDING: the PC proved itself and holds this code pairing for its screen, so the carrier is up and the
          // channel's own approval window (shared/relay-channel.ts) bounds the wait, not the direct budget
          const keyProof = options.keyProof;
          const waiting = keyProof && ((fingerprint: string): void => { clearTimeout(timer); onPending?.(); keyProof(fingerprint); });
          (this.options.openChannel ?? openRelayChannel)(offer, { ...options, onClose, signal, direct, socket: counted, offerDirect: true, offerTailnet, ...(waiting ? { keyProof: waiting } : {}) }).then((channel) => {
            if (settled || ended.aborted) { channel.close(); return; }
            settled = true;
            kept = direct;
            endOthers(direct);
            resolve(channel);
          }, (error: unknown) => {
            // only a refusal by the PC itself, after Noise proved it is the PC, is final: the relay's own refusal of a
            // new device is no word of a direct carrier's
            if (!settled && (this.stopped || (isFatalRelayError(error, this.options) && !(error instanceof DirectCarrierUnusableError) && !(error instanceof RelayNewSessionsRefusedError)))) { settled = true; endOthers(); reject(error); }
          }).finally(async () => {
            clearTimeout(timer);
            if (opened && !settled) {
              let waitTimer: ReturnType<typeof setTimeout> | undefined;
              try { await Promise.race([freed.promise, new Promise<void>((done) => { waitTimer = setTimeout(done, Math.max(0, ends - performance.now())); })]); }
              finally { clearTimeout(waitTimer); }
            }
            lane.running--;
            next();
            if (running() === 0) resolve(undefined);
          });
        }
      };
      next();
      if (running() === 0) resolve(undefined);
    });
  }

  /**
   * While the relay carries `channel`: when one of the PC's direct carriers proves to be the PC (a probe that makes
   * no session), and no request is under way, closes `channel` so the reconnect comes back on that carrier. Never
   * moves a stream: the switch is a reconnect like any other, and nothing typed is sent again by itself.
   * The PC's Tailscale carriers and its LAN ones are probed in two lanes, as a reconnect races them (openDirect), each on
   * its own schedule and one socket at a time: a lane opens its next socket only once the plugin let the last one go
   * (iOS keeps a closed socket's place for up to 5 s), so silent LAN addresses never hold both of the plugin's sockets,
   * nor keep the Tailscale lane from its next probe while they drain.
   */
  private upgrade(channel: RelayChannel): void {
    for (const lane of this.lanes) this.upgradeLane(channel, lane);
  }

  private upgradeLane(channel: RelayChannel, lane: ProbeLane): void {
    const socket = this.options.directSocket;
    const carriers = (this.directCarriers ?? []).filter((carrier) => isTailnetCarrier(carrier) === lane.tailnet);
    const timers = this.options.clock ?? clock;
    if (!socket || carriers.length === 0 || lane.running) return;
    const wait = nextDirectProbeAt(lane.probedAt, this.settledFrom, this.probeBackoff) - timers.now();
    if (wait > 0) {
      lane.cancel ??= timers.setTimeout(() => { lane.cancel = undefined; if (this.channel === channel) this.upgradeLane(channel, lane); }, wait);
      return;
    }
    lane.running = true;
    lane.reprobe = false;
    lane.probedAt = timers.now();
    lane.cancel?.();
    lane.cancel = undefined;
    const ending = this.upgradeAbort ??= new AbortController();
    const current = (): boolean => !this.stopped && this.channel === channel && !ending.signal.aborted;
    void (async () => {
      for (const direct of carriers) {
        if (!current()) return;
        let opened = false;
        const freed = deferred();
        const counted = (url: string): RelaySocket => { opened = true; return untilClosed(socket(url), freed.resolve); };
        const proven = await probeDirect(this.offer, direct, counted, DIRECT_BUDGET_MS, ending.signal);
        // the lane's next socket, and its next probe, wait for the plugin to let this one go; so does the switch a proof
        // earned (the PC answered on it, so it closes at once), and its reconnect finds a place whatever the other lane holds
        if (opened) await this.released(freed.promise, ending.signal);
        if (!proven) continue;
        if (!current()) return;
        this.relayWinners.delete(this.offer.server_id);
        this.directCarriers = [direct, ...(this.directCarriers ?? []).filter((other) => other !== direct)];
        await this.closeWhenIdle(channel, current, ending.signal);
        return;
      }
    })().finally(() => {
      lane.running = false;
      if (!current()) return;
      if (lane.reprobe) { lane.probedAt = -Infinity; this.upgradeLane(channel, lane); return; }
      const next = nextDirectProbeAt(lane.probedAt, this.settledFrom, this.probeBackoff);
      lane.cancel = timers.setTimeout(() => { lane.cancel = undefined; this.upgradeLane(channel, lane); }, Math.max(0, next - timers.now()));
    });
  }

  /** Once the plugin let a closed socket go (`freed`), DIRECT_RELEASE_MS at most, or at once when `signal` ends. */
  private released(freed: Promise<void>, signal: AbortSignal): Promise<void> {
    const timers = this.options.clock ?? clock;
    return new Promise((done) => {
      if (signal.aborted) { done(); return; }
      let cancel = (): void => {};
      const stop = (): void => { cancel(); signal.removeEventListener("abort", stop); done(); };
      cancel = timers.setTimeout(stop, DIRECT_RELEASE_MS);
      signal.addEventListener("abort", stop, { once: true });
      void freed.then(stop);
    });
  }

  /** Starts a settle window: each lane's next probe of the direct carriers runs at once, then at SETTLE_PROBES_AT_MS. */
  private settle(): void {
    this.settledFrom = (this.options.clock ?? clock).now();
    for (const lane of this.lanes) lane.probedAt = -Infinity;
  }

  /**
   * Closes `channel` for a reconnect (`switching`) once no request is under way and nothing was sent on a socket for
   * SOCKET_QUIET_MS, checking for about a minute while `current` holds: `before` runs just before it closes.
   */
  private async closeWhenIdle(channel: RelayChannel, current: () => boolean, ending: AbortSignal, before = (): void => {}): Promise<void> {
    const timers = this.options.clock ?? clock;
    for (let check = 0; check < DIRECT_IDLE_CHECKS; check++) {
      if (!current()) return;
      if (this.openHttp === 0 && this.preparingHttp === 0 && this.waitingHttp.size === 0 && timers.now() - this.socketSentAt >= SOCKET_QUIET_MS
        && [...this.sockets].every((socket) => socket.bufferedAmount === 0)) {
        before();
        this.switching = channel;
        channel.close();
        return;
      }
      await new Promise<void>((resolve) => {
        const stop = (): void => { cancel(); resolve(); };
        const cancel = timers.setTimeout(() => { ending.removeEventListener("abort", stop); resolve(); }, DIRECT_IDLE_CHECK_MS);
        ending.addEventListener("abort", stop, { once: true });
      });
    }
  }

  /**
   * While a relay carries `channel` and the PC named more than one of Ovis's relays: pings each of them (nothing reaches
   * the PC), and when another one's pong comes back in at most half this relay's time and RERACE_MARGIN_MS sooner, closes
   * `channel` once it is idle so the reconnect races again from that relay. At most once per RERACE_EVERY_MS, unless the
   * PC just named a relay this connection did not race (`learned`); never to the relay the PC did not answer on when this
   * transport connected.
   */
  private rerace(channel: RelayChannel, learned = false): void {
    const timers = this.options.clock ?? clock;
    const named = channel.device.relays;
    const candidates = named === undefined ? [] : relayCandidates([this.relay], named).filter((relay) => relay !== this.missed);
    if (this.reracing || channel.direct !== undefined || candidates.length < 2 || (!learned && timers.now() - this.reracedAt < RERACE_EVERY_MS)) return;
    const ending = new AbortController();
    this.reracing = ending;
    this.reracedAt = timers.now();
    const here = this.relay;
    const current = (): boolean => !this.stopped && this.channel === channel && this.relay === here && !ending.signal.aborted;
    void (async () => {
      const times = await pingRelays(this.offer.server_id, candidates, this.options.socket ?? ((url) => new WebSocket(url)), RERACE_PING_MS, ending.signal, () => timers.now());
      if (!current()) return;
      const mine = times.get(here);
      let best: { relay: string; ms: number } | undefined;
      for (const [relay, ms] of times) if (relay !== here && (best === undefined || ms < best.ms)) best = { relay, ms };
      // a relay whose own ping did not come back now is not known to be slower: a measurement that failed moves nothing
      if (best === undefined || mine === undefined || best.ms * 2 > mine || mine - best.ms < RERACE_MARGIN_MS) return;
      const faster = best.relay;
      await this.closeWhenIdle(channel, current, ending.signal, () => { this.switchingRelay = true; this.movedRelay = true; this.relay = faster; });
    })().finally(() => { if (this.reracing === ending) this.reracing = undefined; });
  }

  private endUpgrade(): void {
    this.upgradeAbort?.abort();
    this.upgradeAbort = undefined;
    for (const lane of this.lanes) { lane.cancel?.(); lane.cancel = undefined; }
    this.reracing?.abort();
    this.reracing = undefined;
  }

  get server(): RelayServerInfo | undefined { return this.known; }

  /** The PC's row this session signed in, or was admitted, as: the one its channel saved. Undefined while none is open. */
  get deviceId(): string | null | undefined { return this.channel?.device.device_id; }

  /** The key this session signed in with (its row's public key, as a list spells a key). Undefined while none is open. */
  get deviceKey(): string | undefined { return this.channel?.device.public_spki; }


  /** The authenticated carrier's precise route, for the fact another list may display. */
  get answeredRoute(): "relay" | "lan" | "tailscale" | undefined {
    if (this.route === "relay") return "relay";
    const direct = this.channel?.direct;
    return direct === undefined ? undefined : isTailnetCarrier(direct) ? "tailscale" : "lan";
  }

  get route(): "relay" | "direct" | undefined { return this.channel ? this.channel.direct === undefined ? "relay" : "direct" : undefined; }

  /**
   * While no carrier is up, what reconnecting has found so far: `pc`, the relay took the socket and has nobody for the
   * PC; `relay`, no relay was reached. Told through onRouteChange.
   */
  get unreached(): "pc" | "relay" | undefined { return this.channel ? undefined : this.found; }

  private unreachedNow(found: "pc" | "relay"): void {
    if (this.found === found) return;
    this.found = found;
    this.routeChanged();
  }

  private readonly routeListeners = new Set<() => void>();

  onRouteChange(listener: () => void): () => void {
    this.routeListeners.add(listener);
    return () => { this.routeListeners.delete(listener); };
  }

  private routeChanged(): void { for (const listener of [...this.routeListeners]) listener(); }

  /**
   * Ends this carrier and connects again, signing in with the key the saved pairing holds now: after
   * a link swapped it for the account key, the PC takes this device's account actions only from a
   * session that proved that key. Settles once the carrier that signed in again is up (an attempt
   * already on its way may still sign with the old key), and never if the transport closes first.
   */
  renew(): Promise<void> {
    const up = new Promise<void>((resolve) => this.renewing.add({ after: this.generation, up: resolve }));
    this.channel?.close();
    return up;
  }

  private failed(error: unknown, carrierClosed = false): void {
    if (this.stopped) return;
    // A lost, already-open carrier also reports internal_error. Keep the app mounted for that reconnect;
    // only an internal_error from an attempt to open a carrier can be a refusal to sign in.
    const lostCarrier = carrierClosed && error instanceof MuxProtocolError && error.code === "internal_error";
    if (lostCarrier || !isFatalRelayError(error, this.options)) {
      // an attempt the relay held for an absent PC was a wait, not a hammering: no growing pause
      // between such waits, so a PC back from a restart is reached within a second
      // (a hidden page keeps the growing pause: showing it again reconnects at once, through wake)
      if (error instanceof RelayPcOfflineError && globalThis.document?.visibilityState !== "hidden") this.delay = RETRY_PC_AWAY_MS;
      const busy = error instanceof MuxProtocolError && error.code === "resource_exhausted";
      if (busy) this.delay = Math.max(this.delay, RETRY_JITTER_FROM_MS);
      this.unreachedNow(error instanceof RelayPcOfflineError ? "pc" : "relay");
      this.retry(busy);
      if (error instanceof RelayPcOfflineError) this.options.onPcAway?.();
      return;
    }
    this.close();
    this.options.onFatal?.(error);
  }

  private retry(noImmediate = false): void {
    if (this.stopped || this.cancelRetry) return;
    const timers = this.options.clock ?? clock;
    const woke = this.wakeReconnect;
    this.wakeReconnect = false;
    // a session evicted for per-device / per-PC capacity must back off rather than retry at 0 ms and
    // evict the next live tab in a continuous loop
    const steady = !noImmediate && (woke || (this.upSince !== null && timers.now() - this.upSince >= RETRY_AT_ONCE_AFTER_MS));
    this.upSince = null;
    const step = globalThis.document?.visibilityState === "hidden" ? Math.max(RETRY_HIDDEN_FIRST_MS, this.delay) : steady ? 0 : this.delay;
    this.cancelRetry = timers.setTimeout(() => {
      this.cancelRetry = undefined;
      void this.connect().catch((error: unknown) => this.failed(error));
    }, step < RETRY_JITTER_FROM_MS ? step : step * (0.5 + Math.random()));
    if (step > 0) this.delay = Math.min(RETRY_MAX_MS, step * 2);
  }

  /**
   * One found closing with no close event yet (closed under the page while the relay has not answered) is ended now:
   * its streams fail and a new one connects, rather than the app reading itself live until the browser gives up on the close.
   */
  private carrierUp(channel: RelayChannel | undefined): boolean {
    if (!channel) return true;
    if (this.channel === channel && channel.carrierOpen) return true;
    if (this.channel === channel) queueMicrotask(() => { if (this.channel === channel) channel.close(); });
    return false;
  }

  private mux() {
    if (this.stopped || !this.channel?.mux.active) throw new CarrierDownError();
    return this.channel.mux;
  }

  private failWaitingHttp(error: unknown): void {
    for (const pending of this.waitingHttp) pending.fail(error);
  }

  private waitForHttp(open: () => Promise<Response>, signal: AbortSignal): Promise<Response> {
    if (this.waitingHttp.size >= HTTP_QUEUE_LIMIT) throw new TypeError("Relay HTTP request queue is full");
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        this.waitingHttp.delete(pending);
        cancelTimeout();
        signal.removeEventListener("abort", aborted);
      };
      const pending = {
        run: (): boolean => {
          try {
            const response = open();
            cleanup();
            resolve(response);
          } catch (error) {
            if (error instanceof MuxStreamError && error.code === "refused") return false;
            pending.fail(new TypeError(t("Relay request failed"), { cause: error }));
          }
          return true;
        },
        fail: (error: unknown): void => { cleanup(); reject(error); },
      };
      const aborted = (): void => pending.fail(signal.reason);
      const cancelTimeout = (this.options.clock ?? clock).setTimeout(
        () => pending.fail(new TypeError("Relay HTTP request timed out waiting for a stream slot")), HTTP_QUEUE_TIMEOUT_MS);
      this.waitingHttp.add(pending);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    });
  }

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const address = input instanceof Request ? input : new URL(String(input), "https://relay.ovis.invalid").href;
    // The request belongs to the carrier up when it was made: if that one is gone before it is sent, it fails
    // and is never sent on a later one (nothing typed is sent automatically after a disconnect).
    const mux = this.mux();
    const connected = (): void => { if (this.stopped || !mux.active) throw new CarrierDownError(); };
    // Firefox has no Request.body (undefined, where a request without one has null): its body is buffered below,
    // so one over the PC's request limit is refused before Request copies it, when its size is known
    const buffered = new Request("https://relay.ovis.invalid/").body === undefined;
    if (buffered && (knownSize(init?.body) ?? 0) > LIMITS_V1.max_request_body_bytes) throw tooLarge();
    // These are browser networking policies, not properties of an encrypted mux request.
    const request = new Request(address, { ...init, credentials: "omit", mode: "cors" });
    request.signal.throwIfAborted();
    let upload: ReadableStream<Uint8Array> | null;
    if (!buffered) upload = request.body;
    else if (request.method === "GET" || request.method === "HEAD") upload = null;
    else {
      this.preparingHttp++;
      let blob: Blob;
      try { blob = await request.blob(); }
      finally { this.preparingHttp--; }
      request.signal.throwIfAborted();
      connected();
      if (blob.size > LIMITS_V1.max_request_body_bytes) throw tooLarge();
      upload = blob.size > 0 ? blob.stream() : null;
    }
    const open = (): Promise<Response> => {
      const allowed: readonly string[] = REQUEST_HEADERS;
      connected();
      const stream = mux.openHttp({
        target: target(request.url), method: method(request.method),
        headers: [...request.headers].filter(([name]) => allowed.includes(name)),
        body: upload ? "stream" : "none",
      });
      return new Promise<Response>((resolve, reject) => {
        const aborted = (): void => { stream.reset(); reject(request.signal.reason); };
        request.signal.addEventListener("abort", aborted, { once: true });
        const counted = !(init !== undefined && eventStreams.has(init));
        if (counted) this.openHttp++;
        stream.onDispose = (error) => {
          if (counted) this.openHttp--;
          request.signal.removeEventListener("abort", aborted);
          if (error) reject(request.signal.aborted ? request.signal.reason : new TypeError(t("Relay request failed"), { cause: error }));
        };
        stream.onHeaders = ({ status, headers }) => {
          if (status < 200) return;
          const reader = stream.body.getReader();
          const body = stream.noBody ? null : new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const next = await reader.read();
                if (next.done) controller.close();
                else controller.enqueue(next.value);
              } catch (error) {
                controller.error(request.signal.aborted ? request.signal.reason : new TypeError("Relay body failed", { cause: error }));
              }
            },
            cancel: (reason) => reader.cancel(reason),
          }, { highWaterMark: 0 });
          resolve(new Response(body, { status, headers: headers.map(([name, value]) => [name, value]) }));
        };
        if (request.signal.aborted) { aborted(); return; }
        if (upload) void stream.sendBody(upload).catch((error: unknown) => {
          stream.reset("internal_error");
          reject(request.signal.aborted ? request.signal.reason : new TypeError("Relay upload failed", { cause: error }));
        });
      });
    };
    if (this.waitingHttp.size) return this.waitForHttp(open, request.signal);
    try { return open(); }
    catch (error) {
      if (error instanceof MuxStreamError && error.code === "refused") return this.waitForHttp(open, request.signal);
      throw new TypeError(t("Relay request failed"), { cause: error });
    }
  }

  openSocket(url: string): RelayWebSocket {
    let opened: RelayChannel | undefined;
    const socket = new RelayWebSocket(() => {
      const stream = this.mux().openWs({ target: target(url), headers: [], protocols: [] });
      opened = this.channel;
      return stream;
    }, () => this.carrierUp(opened), () => { this.socketSentAt = (this.options.clock ?? clock).now(); });
    this.sockets.add(socket);
    socket.addEventListener("close", () => { this.sockets.delete(socket); });
    return socket;
  }
  openEventSource(url: string): RelayEventSource { return new RelayEventSource(this, url); }
  resourceUrl(path: string, signal?: AbortSignal): Promise<string> { return relayResourceUrl(this, this.offer.server_id, path, signal); }

  /**
   * Checks whether the active carrier still answers a mux PING within a deadline scaled to its round trip (CARRIER_PROBE_MIN_MS
   * to CARRIER_PROBE_MS). A live carrier answers and keeps every stream open; a half-open socket (Wi-Fi -> 5G handoff,
   * NAT expiry, short backgrounding without a clock jump) times out and redials immediately. Frames that arrive meanwhile
   * prove it alive too: the PONG queues behind what the PC sent before it (a backlog built while the page was hidden), so
   * a deadline that passes while frames still come in waits another one.
   */
  probeCarrier(): void {
    const channel = this.channel;
    if (this.stopped || !channel) return;
    if (!channel.carrierOpen) {
      this.wakeReconnect = true;
      this.delay = RETRY_FIRST_MS;
      channel.close();
      return;
    }
    if (this.probingChannel === channel) return;
    this.stopCarrierProbe();
    this.probingChannel = channel;
    const clear = (): void => {
      if (this.probingChannel === channel) this.stopCarrierProbe();
    };
    const timers = this.options.clock ?? clock;
    const deadline = Math.min(CARRIER_PROBE_MS, Math.max(CARRIER_PROBE_MIN_MS, CARRIER_PROBE_RTTS * (channel.mux.rttMs ?? 0)));
    const wait = (framesBefore: bigint): void => {
      this.cancelCarrierProbe = timers.setTimeout(() => {
        if (this.probingChannel !== channel) return;
        const frames = channel.mux.stats.receivedFrames;
        if (frames !== framesBefore && this.channel === channel && !this.stopped) { wait(frames); return; }
        this.stopCarrierProbe();
        if (this.stopped || this.channel !== channel) return;
        this.wakeReconnect = true;
        this.delay = RETRY_FIRST_MS;
        channel.close();
      }, deadline);
    };
    wait(channel.mux.stats.receivedFrames);
    void channel.mux.measure().then((rtt) => {
      clear();
      if (rtt === undefined && !this.stopped && this.channel === channel && !channel.mux.active) {
        this.wakeReconnect = true;
        this.delay = RETRY_FIRST_MS;
        channel.close();
      }
    });
  }

  private stopCarrierProbe(): void {
    this.cancelCarrierProbe?.();
    this.cancelCarrierProbe = undefined;
    this.probingChannel = undefined;
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    // whoever waits for an attempt is done now, not once its pending reads or socket give up
    const opening = this.opening;
    this.opening = undefined;
    this.attempt = undefined;
    opening?.resolve();
    this.failWaitingHttp(new TypeError("Relay transport is closed"));
    this.renewing.clear();
    this.stopResources();
    this.wakeDetector?.stop();
    this.wakeDetector = undefined;
    ++this.generation;
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.endUpgrade();
    this.stopCarrierProbe();
    this.abort.abort();
    this.channel?.close();
    this.channel = undefined;
    this.routeChanged();
    this.options.signal?.removeEventListener("abort", this.aborted);
    globalThis.removeEventListener?.("online", this.networkBack);
    globalThis.removeEventListener?.("pageshow", this.restored);
    networkInformation()?.removeEventListener?.("change", this.networkChanged);
    this.cancelNetworkProbe?.();
    this.cancelNetworkProbe = undefined;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.wake);
  }
}

export class RelayWebSocket extends EventTarget implements WebSocketLike {
  override addEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    super.addEventListener(type, listener, options);
  }
  override removeEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void, options?: boolean | EventListenerOptions): void;
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void;
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
    super.removeEventListener(type, listener, options);
  }
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  private state: number = this.CONNECTING;
  /**
   * CLOSING as soon as the relay carrier is no longer open, before its close reaches this stream:
   * HerdrSocket reads it as disconnected, so typing stays a draft instead of going into a socket
   * that drops it.
   */
  get readyState(): number { return this.state === this.OPEN && !this.carrier() ? this.CLOSING : this.state; }
  binaryType: BinaryType = "blob";
  declare onopen: WebSocketLike["onopen"];
  declare onmessage: WebSocketLike["onmessage"];
  declare onclose: WebSocketLike["onclose"];
  declare onerror: WebSocketLike["onerror"];
  private stream: WsStream | undefined;
  private pendingBytes = 0;
  private waiting = 0;
  private outgoing = Promise.resolve();
  private events = Promise.resolve();
  get bufferedAmount(): number { return this.pendingBytes + (this.stream?.getBufferedAmount() ?? 0); }

  constructor(private readonly open: () => WsStream, private readonly carrier: () => boolean = () => true, private readonly sent: () => void = () => {}) {
    super();
    eventProperties(this, ["open", "message", "close", "error"]);
    // Browser socket events are asynchronous even when a test carrier answers synchronously.
    queueMicrotask(() => {
      if (this.state !== this.CONNECTING) return;
      try {
        const stream = this.open();
        this.stream = stream;
        stream.onAccept = () => { void this.enqueue(() => {
          if (this.state !== this.CONNECTING) return;
          this.state = this.OPEN;
          this.emit(new Event("open"));
        }); };
        stream.onMessage = (data) => this.enqueue(() => {
          if (this.state !== this.OPEN && this.state !== this.CLOSING) return;
          this.emit(new MessageEvent("message", { data: typeof data === "string" ? data
            : this.binaryType === "blob" ? new Blob([data.slice().buffer]) : data.slice().buffer }));
        });
        stream.onClose = (event) => {
          stream.rejection?.reset();
          void this.enqueue(() => this.finish(event.code, event.reason, event.clean));
        };
      } catch { void this.enqueue(() => this.finish(1006, "", false)); }
    });
  }

  private enqueue(action: () => void): Promise<void> {
    this.events = this.events.then(action);
    return this.events;
  }

  private emit(event: Event): void {
    this.dispatchEvent(event);
  }

  private finish(code: number, reason: string, clean: boolean): void {
    if (this.state === this.CLOSED) return;
    this.state = this.CLOSED;
    // Discarded sends still count after close, even though their payloads are never queued.
    if (code === 1006) this.emit(new Event("error"));
    this.emit(new CloseEvent("close", { code, reason, wasClean: clean }));
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.state === this.CONNECTING) throw new DOMException("Socket is connecting", "InvalidStateError");
    const size = typeof data === "string" ? utf8Length(data) : data instanceof Blob ? data.size : data.byteLength;
    this.sent();
    if (this.readyState !== this.OPEN) { this.pendingBytes += size; return; }
    const stream = this.stream;
    if (!stream) return;
    this.pendingBytes += size;
    if (this.pendingBytes > WS_SEND_QUEUE_LIMIT || this.waiting >= WS_SEND_QUEUE_MESSAGES) {
      // As a browser's socket whose send buffer is full: it fails, nothing still waiting is sent,
      // and what the mux had not sent yet stays counted once the reset discards it.
      this.state = this.CLOSING;
      this.pendingBytes += stream.getBufferedAmount();
      this.stream = undefined;
      stream.reset("resource_exhausted");
      void this.enqueue(() => this.finish(1006, "", false));
      return;
    }
    this.waiting++;
    // Capture the stream now. Neither Blob conversion nor backpressure can replay on a new mux.
    const message = typeof data === "string" || data instanceof Blob ? data : ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : new Uint8Array(data).slice();
    this.outgoing = this.outgoing.then(async () => {
      const bytes = message instanceof Blob ? new Uint8Array(await message.arrayBuffer()) : message;
      if (stream.live && this.state !== this.CLOSED) {
        this.pendingBytes -= size;
        stream.send(bytes);
      }
    }).catch(() => this.finish(1006, "", false)).finally(() => { this.waiting--; });
  }

  close(code?: number, reason = ""): void {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) throw new DOMException("Invalid close code", "InvalidAccessError");
    if (new TextEncoder().encode(reason).length > 123) throw new DOMException("Close reason is too long", "SyntaxError");
    if (this.state === this.CLOSED || this.state === this.CLOSING) return;
    const connecting = this.state === this.CONNECTING;
    this.state = this.CLOSING;
    if (connecting) {
      this.stream?.reset();
      void this.enqueue(() => this.finish(1006, "", false));
    } else {
      this.outgoing = this.outgoing.then(() => { this.stream?.close(code ?? null, reason); });
    }
  }
}

export const SSE_BUFFER_LIMIT = 1024 * 1024;

const eventStreams = new WeakSet<RequestInit>();

export class RelayEventSource extends EventTarget implements EventSourceLike {
  override addEventListener<K extends keyof EventSourceEventMap>(type: K, listener: (event: EventSourceEventMap[K]) => void, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    super.addEventListener(type, listener, options);
  }
  readyState = 0;
  declare onopen: EventSourceLike["onopen"];
  declare onmessage: EventSourceLike["onmessage"];
  declare onerror: EventSourceLike["onerror"];
  private readonly abort = new AbortController();

  constructor(transport: Transport, url: string) {
    super();
    eventProperties(this, ["open", "message", "error"]);
    void this.read(transport, url).catch(() => {
      if (this.readyState === 2) return;
      this.readyState = 2;
      this.abort.abort();
      this.emit(new Event("error"));
    });
  }

  private emit(event: Event): void {
    this.dispatchEvent(event);
  }

  private async read(transport: Transport, url: string): Promise<void> {
    const init: RequestInit = { signal: this.abort.signal, headers: { accept: "text/event-stream" } };
    eventStreams.add(init);
    const response = await transport.fetch(url, init);
    if (this.readyState === 2) { await response.body?.cancel(); return; }
    if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream" || !response.body) {
      await response.body?.cancel();
      throw new TypeError("Invalid relay event stream");
    }
    this.readyState = 1;
    this.emit(new Event("open"));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let line = "";
    let data = "";
    let type = "";
    let id = "";
    let skipLf = false;
    const consume = (): void => {
      if (!line) {
        if (data) this.emit(new MessageEvent(type || "message", { data: data.slice(0, -1), lastEventId: id, origin: new URL(url, "https://relay.ovis.invalid").origin }));
        data = ""; type = "";
      } else {
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "data") data += value + "\n";
        else if (field === "event") type = value;
        else if (field === "id" && !value.includes("\0")) id = value;
      }
      line = "";
    };
    try {
      while (this.readyState === 1) {
        const next = await reader.read();
        if (next.done) throw new TypeError("Relay event stream ended");
        for (const character of decoder.decode(next.value, { stream: true })) {
          if (this.readyState !== 1) return;
          if (skipLf) { skipLf = false; if (character === "\n") continue; }
          if (character === "\r" || character === "\n") { consume(); skipLf = character === "\r"; }
          else line += character;
          if (line.length + data.length + type.length + id.length > SSE_BUFFER_LIMIT) throw new TypeError("Relay event exceeds buffer limit");
        }
      }
    } finally { await reader.cancel(); reader.releaseLock(); }
  }

  close(): void { this.readyState = 2; this.abort.abort(); }
}
