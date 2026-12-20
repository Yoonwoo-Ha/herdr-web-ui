/**
 * Another PC added through the Ovis relay, with no SSH (docs/remote-pcs.md, "Through the relay"). This server pairs
 * with that PC's Ovis the way a phone does (shared/relay-channel.ts: Noise NK, Ovis Mux v1, a device key it signs
 * in with), and that PC sees it as one more paired device it can revoke. A loopback forward then gives the PC the
 * same `{ url, token }` endpoint an SSH local forward gives (machines.ts), so everything that reads a remote PC
 * through its endpoint (its roster, status socket, API routes and terminals) runs unchanged over the relay.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { importPublicKey, importSecretKey } from "../../../../packages/mux/relay-e2ee.ts";
import { answerServerChallenge } from "../../../../packages/crypto/relay-server-proof.ts";
import type { RelayIdentity } from "../../relay/identity.ts";
import { discoverDirectMdns } from "../../relay/mdns.ts";
import { DirectCarrierUnusableError, openRelayChannel, openRelayChannelWithFallback, orderDirectRoutes, probeDirect, RelayPcOfflineError, SecurityOfferChangedError, UnsafeRelayDestinationError } from "../../../../packages/mux/relay-channel.ts";
import { SUITE_APPLIED_MAX } from "../../../../packages/mux/relay-channel/suite-history.ts";
import type { RelayChannelOptions } from "../../../../packages/mux/relay-channel.ts";
import type { RelayChannel, RelaySocket } from "../../../../packages/mux/relay-channel.ts";
import { base64url, ServerIdentityChangedError } from "../../../../packages/mux/relay-device.ts";
import type { RelayDevice, RelayDeviceStore, SuiteObservation } from "../../../../packages/mux/relay-device.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { join } from "node:path";
import { fileSuiteHistory } from "./suite-history.ts";
import { accountDeviceId } from "../../../../packages/crypto/account-records.ts";
import { verifySuiteRecord } from "../../../../packages/crypto/suite-record.ts";
import { MuxStreamError } from "../../../../packages/mux/relay-mux-engine.ts";
import type { HttpRequest, WsStream } from "../../../../packages/mux/relay-mux-engine.ts";
import { isDirectCarrier, isTailnetCarrier, MAX_DIRECT_CARRIERS, MAX_LARGE_WS_MESSAGE_BYTES, MuxProtocolError, PAIR_INTENT_VOUCHED, PAIR_PC_PROOF, REQUEST_HEADERS } from "../../../../packages/mux/relay-mux.ts";
import type { RelayOffer } from "../../../../packages/mux/relay-offer.ts";
import { validateOffer } from "../../../../packages/mux/relay-offer.ts";
import { hintedRelays } from "../../../../packages/protocol/relay-regions.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../../../../packages/protocol/terminal-flow.ts";
import { OUTPUT_HARD_BYTES } from "../../terminal/output-window.ts";
import { writePrivateState } from "../../platform/private-state.ts";

/**
 * The suite history of the PCs the desktop window opens with its sign-in key (WindowRelayPcKey.suites): that key's row is
 * made fresh on every open, so its history lives in a file of its own. A key this server saved keeps it on its row.
 */
export function windowPcSuites(stateDir: string): NonNullable<RelayDeviceStore["suites"]> {
  return fileSuiteHistory(join(stateDir, "relay-pc-suites.json"));
}

/**
 * The routes of one PC that refused for a changed security offer (DESIGN 2.3), kept by the owner of its tunnels
 * (MachineManager, one per PC) across every tunnel it opens. `relay`: the relay's refusal, after which no tunnel opens
 * the PC by itself, so a direct recovery that drops later is not followed by the same refusal again. `routes`: the
 * direct addresses whose own admission refused, which no race, probe or move tries again. Only a person clears it:
 * turning the PC on again, or the window's Check again (`pressed`).
 */
export class RouteRefusals {
  relay: SecurityOfferChangedError | undefined;
  readonly routes = new Set<string>();
}
export function routeRefusalsOf(owned: Map<string, RouteRefusals>, serverId: string): RouteRefusals {
  let kept = owned.get(serverId);
  if (!kept) owned.set(serverId, kept = new RouteRefusals());
  return kept;
}

/** A refusal for a changed security offer (DESIGN 2.3): final, and nothing to update on either PC. */
export function offerChanged(error: unknown): error is RelayPcRefused {
  return error instanceof RelayPcRefused && error.cause instanceof SecurityOfferChangedError;
}

/** How a connected relay PC is reached now, and the downgrade its carrier names (Machine.route, security_notice). */
export function routeFrom(machine: Machine, tunnel: RelayPcTunnel): void {
  machine.route = tunnel.route;
  if (tunnel.directVia === undefined) delete machine.direct_via; else machine.direct_via = tunnel.directVia;
  if (tunnel.security?.notice === undefined) { delete machine.security_notice; delete machine.security_carrier; }
  else { machine.security_notice = tunnel.security.notice; machine.security_carrier = tunnel.carrier; }
}

/** The other PC refused this one for good (revoked, never paired, a new identity or protocol): retrying cannot help. */
export class RelayPcRefused extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RelayPcRefused";
  }
}

/** The other PC answered, and its Ovis cannot pair with another PC of the account (PAIR_INTENT_VOUCHED): nothing was sent to pair. */
export class RelayPcOutdated extends Error {
  constructor() {
    super("Update Ovis on that PC first.");
    this.name = "RelayPcOutdated";
  }
}

/** The port a PC's direct listener asks for first (server/relay/direct.ts DIRECT_PORT, not imported: that module listens). */
const DIRECT_LISTENER_PORT = 7319;

/**
 * Whether this server dials a carrier another PC named (docs/remote-pcs.md): an address on a private network (RFC
 * 1918) or Tailscale's, on the port a direct listener asks for (7319). Never link-local, where a cloud's metadata
 * service answers, and never another port: no other port can be told apart from some other service's, so a PC whose
 * listener had to take another one is reached through the relay. The protocol takes more (shared/relay-mux.ts
 * isDirectCarrier), so an AUTH_OK that names more is still read; only the dialing is narrower.
 */
export function serverDialable(carrier: string): boolean {
  if (!isDirectCarrier(carrier)) return false;
  const { hostname, port } = new URL(carrier);
  // never link-local, where a cloud's metadata service answers
  return !hostname.startsWith("169.254.") && Number(port) === DIRECT_LISTENER_PORT;
}

/** `lanMissedAt`: when a LAN look last found no new route, so a PC on another network is not asked again on each reconnect */
export interface RouteProbes { at: number; backoff: number; failed: boolean; lanMissedAt: number; network?: string; wallAt?: number }
export function newRouteProbes(): RouteProbes { return { at: -Infinity, backoff: 1, failed: false, lanMissedAt: -Infinity }; }
/** Notes a try now, on both clocks: the monotonic one may stand still while the PC sleeps. */
function tried(probes: RouteProbes): void { probes.at = performance.now(); probes.wallAt = Date.now(); }
function sleptSince(probes: RouteProbes): boolean {
  return probes.wallAt !== undefined && (Date.now() - probes.wallAt) - (performance.now() - probes.at) > 60_000;
}

export function relayPcLabel(): string { return `Ovis on ${hostname()}`.slice(0, 64); }

interface SavedKey {
  v: 1;
  offer: RelayOffer;
  device_id: string;
  label: string;
  public_spki: string;
  /** P-256 private key, PKCS#8, base64url: this server's only secret for that PC */
  private_pkcs8: string;
  direct?: string[];
  /** Ovis's relays the PC named in its last AUTH_OK (RelayDevice `relays`) */
  relays?: string[];
  /** what this server learned of the PC's suites (RelayDevice `suite`): the history the next connection reads */
  suite?: RelayDevice["suite"];
  /** observations not in that history yet (RelayDevice `suite_pending`) */
  suite_pending?: SuiteObservation[];
  /** the last admission stamp given an observation of this PC (RelayDevice `suite_stamp`) */
  suite_stamp?: number;
}

function savedObservations(value: unknown): SuiteObservation[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is SuiteObservation => typeof entry === "object" && entry !== null
    && typeof (entry as SuiteObservation).id === "string" && Number.isSafeInteger((entry as SuiteObservation).at)
    && typeof (entry as SuiteObservation).checked === "boolean"
    && ((entry as SuiteObservation).suite === undefined || (Number.isSafeInteger((entry as SuiteObservation).suite) && (entry as SuiteObservation).suite! >= 1))
    && ((entry as SuiteObservation).classical_only === undefined || (entry as SuiteObservation).classical_only === true)).slice(-16);
}

/** The saved suite history, kept only as far as it still holds: a record that no longer verifies for this PC is dropped. */
function savedSuite(value: unknown, serverId: string): RelayDevice["suite"] {
  if (typeof value !== "object" || value === null) return undefined;
  const { best, record, applied, unshown, untold } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(best) || (best as number) < 1) return undefined;
  const held = verifySuiteRecord(record, serverId);
  const idsOf = (list: unknown): string[] => Array.isArray(list) ? list.filter((id): id is string => typeof id === "string").slice(-SUITE_APPLIED_MAX) : [];
  const ids = idsOf(applied);
  const owed = idsOf(untold);
  return { best: best as number, ...(held ? { record } : {}), ...(ids.length === 0 ? {} : { applied: ids }),
    ...(unshown === "pc_suite_off" ? { unshown } : {}), ...(owed.length === 0 ? {} : { untold: owed }) };
}

/**
 * One relay PC's device key, in its own file (mode 0600). A new key lives in memory until the other PC admits it
 * (channel.ts saves a first pairing's key only on AUTH_OK), so a pairing that fails leaves nothing behind.
 */
export class RelayPcKey implements RelayDeviceStore {
  /** `wanted`: whether the PC is still this server's; a pairing or sign-in finishing after its removal writes no key */
  private constructor(private readonly path: string, private device: RelayDevice, private readonly pkcs8: string, private readonly wanted: () => boolean) {}

  static async create(path: string, offer: RelayOffer, wanted: () => boolean, label = relayPcLabel()): Promise<RelayPcKey> {
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pkcs8 = base64url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey)));
    const { code: _code, ...saved } = offer;
    return new RelayPcKey(path, {
      server_id: saved.server_id, server_public_key: saved.server_public_key, relay: saved.relay,
      ...(saved.name === undefined ? {} : { name: saved.name }),
      device_id: null, label, private_key: await signingKey(pkcs8),
      public_spki: base64url(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey))),
    }, pkcs8, wanted);
  }

  static async load(path: string, wanted: () => boolean): Promise<RelayPcKey> {
    const saved = JSON.parse(readFileSync(path, "utf8")) as SavedKey;
    if (saved?.v !== 1 || typeof saved.device_id !== "string" || typeof saved.private_pkcs8 !== "string"
      || typeof saved.public_spki !== "string" || typeof saved.label !== "string") throw new Error("Invalid relay PC key");
    const offer = validateOffer(saved.offer);
    // only carriers this server dials (serverDialable): anything else in the file is not an address to dial
    const direct = Array.isArray(saved.direct) ? saved.direct.filter((carrier) => typeof carrier === "string" && serverDialable(carrier)).slice(0, MAX_DIRECT_CARRIERS) : [];
    // only Ovis's own relays, as a sign-in keeps them
    const relays = Array.isArray(saved.relays) ? hintedRelays(offer.relay, saved.relays.filter((relay) => typeof relay === "string")) : undefined;
    const suite = savedSuite(saved.suite, offer.server_id);
    const pending = savedObservations(saved.suite_pending);
    return new RelayPcKey(path, {
      server_id: offer.server_id, server_public_key: offer.server_public_key, relay: offer.relay,
      ...(offer.name === undefined ? {} : { name: offer.name }),
      ...(direct.length === 0 ? {} : { direct }),
      ...(relays === undefined ? {} : { relays }),
      ...(suite === undefined ? {} : { suite }),
      ...(pending.length === 0 ? {} : { suite_pending: pending }),
      ...(Number.isSafeInteger(saved.suite_stamp) ? { suite_stamp: saved.suite_stamp } : {}),
      device_id: saved.device_id, label: saved.label, public_spki: saved.public_spki,
      private_key: await signingKey(saved.private_pkcs8),
    }, saved.private_pkcs8, wanted);
  }

  /** The PC as the relay names it, without any pairing code: what a reconnect signs in to. */
  get offer(): RelayOffer {
    const { server_id, server_public_key, relay, name } = this.device;
    return { v: 1, server_id, server_public_key, relay, ...(name === undefined ? {} : { name }) };
  }

  get paired(): boolean { return this.device.device_id !== null; }

  get direct(): readonly string[] { return this.device.direct ?? []; }

  async get(serverId: string): Promise<RelayDevice | undefined> {
    return serverId === this.device.server_id ? this.device : undefined;
  }

  async update(serverId: string, change: (current: RelayDevice | undefined) => RelayDevice): Promise<RelayDevice> {
    if (serverId !== this.device.server_id) throw new Error("Relay PC key names another PC");
    // the current one is handed over only once admitted: a new key is a pairing that channel.ts saves on AUTH_OK
    const next = change(this.device.device_id === null ? undefined : this.device);
    if (next.device_id === null) throw new Error("Relay PC was not admitted");
    if (!this.wanted()) throw new Error("Relay PC was removed");
    const { server_id, server_public_key, relay, name } = next;
    const offer: RelayOffer = { v: 1, server_id, server_public_key, relay, ...(name === undefined ? {} : { name }) };
    // what the PC named that this server would not dial is not kept either
    const direct = next.direct?.filter(serverDialable) ?? [];
    writePrivateState(this.path, {
      v: 1, offer, device_id: next.device_id, label: next.label, public_spki: next.public_spki, private_pkcs8: this.pkcs8,
      ...(direct.length ? { direct } : {}), ...(next.relays?.length ? { relays: [...next.relays] } : {}),
      ...(next.suite === undefined ? {} : { suite: next.suite }),
      ...(next.suite_pending?.length ? { suite_pending: [...next.suite_pending] } : {}),
      ...(next.suite_stamp === undefined ? {} : { suite_stamp: next.suite_stamp }),
    } satisfies SavedKey);
    this.device = { ...next, direct };
    return this.device;
  }

  async list(): Promise<RelayDevice[]> { return [this.device]; }

  async remove(): Promise<void> { removeRelayPcKey(this.path); }
}

/** The window signs AUTH. Only the public half of its key and the PC's route hints live in this server. */
export class WindowRelayPcKey implements RelayDeviceStore {
  private constructor(private device: RelayDevice) {}

  static async open(offer: RelayOffer, publicSpki: string, direct: readonly string[]): Promise<WindowRelayPcKey> {
    const publicKey = await crypto.subtle.importKey("spki", Buffer.from(publicSpki, "base64url"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return new WindowRelayPcKey({
      ...offer, public_spki: publicSpki, label: relayPcLabel(), direct,
      device_id: accountDeviceId(offer.server_id, publicSpki),
      // RelayDevice's existing shape requires a CryptoKey. A verify-only public key cannot sign even by mistake.
      private_key: publicKey,
    });
  }

  get offer(): RelayOffer {
    const { server_id, server_public_key, relay, name } = this.device;
    return { v: 1, server_id, server_public_key, relay, name };
  }

  get direct(): readonly string[] { return this.device.direct ?? []; }
  /** the window's sign-in key this PC is opened with */
  get publicSpki(): string { return this.device.public_spki; }
  /** the PC key's suite history (windowPcSuites): this row lives only as long as its open */
  suites?: NonNullable<RelayDeviceStore["suites"]>;
  async get(serverId: string): Promise<RelayDevice | undefined> {
    return serverId === this.device.server_id ? this.device : undefined;
  }
  async update(serverId: string, change: (current: RelayDevice | undefined) => RelayDevice): Promise<RelayDevice> {
    if (serverId !== this.device.server_id) throw new Error("Relay PC key names another PC");
    const next = change(this.device);
    return this.device = { ...next, direct: next.direct?.filter(serverDialable) };
  }
  async list(): Promise<RelayDevice[]> { return [this.device]; }
  async remove(): Promise<void> {}
}

async function signingKey(pkcs8: string): Promise<CryptoKey> {
  const bytes = Uint8Array.from(atob(pkcs8.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("pkcs8", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

export function removeRelayPcKey(path: string): void {
  try { unlinkSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export interface RelayPcTunnel {
  readonly endpoint: { url: string; token: string };
  readonly route: "relay" | "direct";
  /** on a direct route, which network carries it: Tailscale's, or the PC's own (`lan`); undefined through the relay */
  readonly directVia: "lan" | "tailscale" | undefined;
  /** what that PC admitted this one as: `watch` for a PC of the account joined through it (a vouched join) */
  readonly role: "drive" | "watch";
  /** the suite of the carrier up now, and the downgrade notice its history write named (DESIGN 2.3) */
  readonly security: RelayChannel["security"];
  /** the id of the carrier up now (Machine.security_carrier): a new one for each carrier installed */
  readonly carrier: string;
  /**
   * A device showed the notice of carrier `carrier`: a `pc_suite_off` owed in the PC key's history is no longer owed, and
   * that carrier names it no more (told through onNotice). False when the carrier up now is another, or names no
   * `pc_suite_off`; a write that fails rejects, and the notice stays owed. This server passes no onSecurityNotice, since
   * only a device that draws the row can say it was shown.
   */
  noticeSeen(carrier: string): Promise<boolean>;
  close(): void;
}

function fatal(error: unknown): error is Error {
  if (error instanceof ServerIdentityChangedError || error instanceof UnsafeRelayDestinationError) return true;
  return error instanceof MuxProtocolError && ["auth_revoked", "auth_failed", "unsupported_version", "unsupported_extension", "unsupported_transport"].includes(error.code);
}

const STREAM_WAIT_MS = 30_000;
const METHODS: readonly string[] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

const DIRECT_BUDGET_MS = 1_500;
const DIRECT_HEAD_START_MS = 100;
const DIRECT_CONCURRENCY = 2;
const PROBE_EVERY_MS = 5 * 60_000;
const NETWORK_CHECK_MS = 30_000;
const QUIET_MS = 3_000;
const IDLE_CHECK_MS = 5_000;
const IDLE_CHECKS = 12;

/** This PC's own IPv4 addresses, which change when it joins another network (or Tailscale comes up). */
function networkNow(): string {
  return Object.values(networkInterfaces()).flatMap((list) => list ?? [])
    .filter((entry) => entry.family === "IPv4" && !entry.internal).map((entry) => entry.address).sort().join(",");
}

interface Forwarded { target: string; remote?: WsStream; open: boolean; pending: boolean; waiting: (string | Uint8Array)[]; waitingBytes: number; closed: boolean; abort: AbortController }

const WAITING_BYTES = 1024 * 1024;

/** A close code a server-side socket may send: the relay's own (1006) and reserved ones become 1011. */
function sendableClose(code: number): number {
  return code === 1000 || code === 1001 || code === 1008 || code === 1011 || code === 1012 || (code >= 3000 && code <= 4999) ? code : 1011;
}

/**
 * Connects to the PC (pairing with the offer's code the first time, signing in with the saved key after), then
 * serves it on 127.0.0.1 behind a random token: each request and WebSocket becomes a stream of the one mux session.
 */
export async function openRelayPcTunnel(offer: RelayOffer, key: RelayPcKey | WindowRelayPcKey, options: {
  socket?: (url: string) => RelaySocket;
  /** how this PC dials the PC's direct carriers; plain WebSockets (which send no Origin) by default */
  directSocket?: (url: string) => RelaySocket;
  onLost: (error: Error) => void;
  onMoved?: () => void;
  network?: () => string;
  networkCheckMs?: number;
  probes?: RouteProbes;
  /** LAN mDNS discovery hook; queries `_ovis._tcp.local.` on real networks when no custom sockets are injected. */
  discoverLan?: (serverId: string, signal: AbortSignal) => Promise<readonly string[]>;
  windowAuth?: {
    readonly signal: AbortSignal;
    sign(nonce: Uint8Array, serverId: string, signal: AbortSignal): Promise<string>;
  };
  /**
   * A first pairing with another account PC proves this server’s identity instead of comparing digits.
   * A target without proof support is RelayPcOutdated before anything is sent to pair, and `signal`
   * ends the comparison. The caller never aborts it once the tunnel is open: it would end the admitted channel too.
   */
  pairing?: { identity: RelayIdentity; waiting(): void; signal: AbortSignal };
  /** the carrier's notice may have changed: its observation is in the history (RelayChannel historySaved) */
  onNotice?: () => void;
  /** the PC's refused routes, kept by the owner of its tunnels across them (RouteRefusals); a fresh one by default */
  refusals?: RouteRefusals;
}): Promise<RelayPcTunnel> {
  const refusals = options.refusals ?? new RouteRefusals();
  // the relay refused this PC for a changed offer before: no tunnel opens it by itself, and no relay is dialed for it
  if (refusals.relay !== undefined) throw new RelayPcRefused(refusal(refusals.relay, false), { cause: refusals.relay });
  const readNetwork = options.network ?? networkNow;
  const networkCheckMs = options.networkCheckMs ?? NETWORK_CHECK_MS;
  const probes = options.probes ?? newRouteProbes();
  const startNetwork = readNetwork();
  // or after a sleep, which may end on another network with the same addresses
  if ((probes.network !== undefined && probes.network !== startNetwork) || sleptSince(probes)) Object.assign(probes, newRouteProbes());
  probes.network = startNetwork;
  const due = (): boolean => !probes.failed || probes.at + PROBE_EVERY_MS * probes.backoff <= performance.now();
  const directSocket = options.directSocket ?? ((url: string) => new WebSocket(url) as unknown as RelaySocket);
  // a pairing's one-time code is spent once admitted: every channel after the first signs in with the key
  const { code: _code, ...signIn } = offer;
  let closed = false;
  let lost = (error: Error): void => { void error; };
  let current: RelayChannel | undefined;
  // the installed carrier's id (Machine.security_carrier), and the carrier whose one-time notice a device's OK used up
  let carrier = "";
  let noticeUsed: RelayChannel | undefined;
  const ending = new AbortController();
  let moving: Promise<void> | undefined;
  let replaced: Error | undefined;
  const label = (await key.list())[0]!.label;
  const base = (): RelayChannelOptions => ({
    store: key, label,
    // whoever asks through the forward sets the deadline (the machine proxy: 75 s, 165 s for its slow routes)
    // a server can dial a Tailscale address whenever this PC is on Tailscale, and fails fast when not: always asked
    // for, so the carriers kept with the key stay right when Tailscale comes and goes
    requestTimeoutMs: () => 0, offerDirect: true, offerTailnet: true, pcCodeAdd: true, kind: "computer",
  });
  /**
   * The deadline is the admission's only:
   * an aborted signal ends an admitted channel too, so it is never handed to the channel itself.
   */
  const dial = async (direct: string | undefined, ms = 0, useOffer = false, raceSignal?: AbortSignal): Promise<RelayChannel> => {
    let channel: RelayChannel | undefined;
    const settings: RelayChannelOptions = { ...base(), onClose: (error) => {
      if (channel === undefined || channel !== current) return;
      if (moving) { replaced = error; return; }
      lost(error);
    } };
    const windowAuth = options.windowAuth;
    if (direct === undefined) {
      // only the first channel pairs: every one after it signs in with the key that pairing admitted
      const pairing = options.pairing !== undefined && !paired ? vouchedPairing(options.pairing) : {};
      paired = true;
      let signing: Promise<string> | undefined;
      const attempt = raceSignal ? new AbortController() : undefined;
      const stop = (): void => attempt?.abort();
      if (attempt && raceSignal) {
        if (raceSignal.aborted) attempt.abort();
        else raceSignal.addEventListener("abort", stop, { once: true });
      }
      const signals = [attempt?.signal, windowAuth?.signal].filter((s): s is AbortSignal => s !== undefined);
      const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
      try {
        return channel = (await openRelayChannelWithFallback<RelayChannelOptions>(offer, { ...settings, ...pairing, ...(options.socket ? { socket: options.socket } : {}),
          ...(signal ? { signal } : {}),
          ...(windowAuth ? { accountOpensAll: true,
            signAuth: (nonce, serverId) => signing = windowAuth.sign(nonce, serverId, signal!) } : {}),
        }, openRelayChannel)).channel;
      } catch (error) {
        // An older PC can close setup before the window's deadline. Still settle the outstanding challenge
        // before classifying the failure, so an unanswered challenge follows the normal retry path.
        if (signing !== undefined) {
          if (attempt?.signal.aborted) void signing.catch(() => {});
          else await signing;
        }
        throw error;
      } finally {
        raceSignal?.removeEventListener("abort", stop);
      }
    }
    const attempt = new AbortController();
    const stop = (): void => attempt.abort();
    const timer = setTimeout(stop, ms);
    if (raceSignal?.aborted || ending.signal.aborted) attempt.abort();
    ending.signal.addEventListener("abort", stop, { once: true });
    raceSignal?.addEventListener("abort", stop, { once: true });
    try {
      const signal = windowAuth ? AbortSignal.any([attempt.signal, windowAuth.signal]) : attempt.signal;
      channel = await openRelayChannel(useOffer ? offer : signIn, { ...settings, direct, socket: directSocket, signal,
        ...(windowAuth ? { accountOpensAll: true, signAuth: (nonce, serverId) => windowAuth.sign(nonce, serverId, signal) } : {}),
      });
    } finally {
      clearTimeout(timer);
      ending.signal.removeEventListener("abort", stop);
      raceSignal?.removeEventListener("abort", stop);
    }
    return channel;
  };
  // every open of a carrier goes through here, whatever offered it (the race, LAN discovery, a check's move): an address
  // that refused for a changed offer is never dialed again, and each refusal is recorded with the owner
  const openOn = (direct: string | undefined, ms = 0, useOffer = false, raceSignal?: AbortSignal): Promise<RelayChannel> =>
    direct !== undefined && refusals.routes.has(direct) ? Promise.reject(new DirectCarrierUnusableError()) : dial(direct, ms, useOffer, raceSignal).catch((error: unknown) => {
      if (error instanceof SecurityOfferChangedError) { if (direct === undefined) refusals.relay ??= error; else refusals.routes.add(direct); }
      throw error;
    });
  let paired = false;
  let learned: readonly string[] = [...new Set([...key.direct, ...(offer.direct ?? []).filter(serverDialable)])];
  let worked: string | undefined;
  const routes = (): string[] => orderDirectRoutes(learned, worked);
  const discoverLan = options.discoverLan ?? (!options.socket && !options.directSocket
    ? (serverId: string, signal: AbortSignal) => discoverDirectMdns(serverId, { timeoutMs: 300, signal }) : undefined);
  const tryCarriers = async (carriers: readonly string[], ends: number, useOffer = false, raceSignal?: AbortSignal): Promise<RelayChannel | undefined> => {
    if (useOffer || carriers.length <= 1) {
      for (const [index, direct] of carriers.entries()) {
        const left = ends - performance.now();
        if (left <= 0 || raceSignal?.aborted) break;
        try {
          const channel = await openOn(direct, Math.max(1, left / (carriers.length - index)), useOffer, raceSignal);
          probes.failed = false;
          return channel;
        } catch (error) {
          // On a code pairing, auth_failed over direct may mean an older PC still refuses direct pairing: fall back to the relay.
          if (fatal(error) && !(error instanceof DirectCarrierUnusableError) && !(useOffer && error instanceof MuxProtocolError && error.code === "auth_failed")) throw error;
        }
      }
      return undefined;
    }
    // Sign-in: race at most DIRECT_CONCURRENCY carriers in two lanes (Tailscale and LAN), matching apps/web/src/lib/relay/transport.ts,
    // so a blackholed LAN subnet never stalls a reachable Tailscale address (or vice versa).
    const lanes = [carriers.filter((carrier) => isTailnetCarrier(carrier)), carriers.filter((carrier) => !isTailnetCarrier(carrier))]
      .map((queue) => ({ queue, running: 0 }));
    const group = new AbortController();
    const abortGroup = (): void => group.abort();
    if (raceSignal?.aborted) return undefined;
    raceSignal?.addEventListener("abort", abortGroup, { once: true });
    let settled = false;
    return new Promise<RelayChannel | undefined>((resolve, reject) => {
      const done = (finish: () => void): void => {
        if (settled) return;
        settled = true;
        raceSignal?.removeEventListener("abort", abortGroup);
        group.abort();
        finish();
      };
      const running = (): number => lanes.reduce((sum, lane) => sum + lane.running, 0);
      const slots = (): number => lanes.every((other) => other.queue.length + other.running > 0) ? 1 : DIRECT_CONCURRENCY;
      const next = (): void => {
        for (;;) {
          if (settled || group.signal.aborted || running() >= DIRECT_CONCURRENCY) return;
          const lane = lanes.find((candidate) => candidate.queue.length > 0 && candidate.running < slots());
          const left = ends - performance.now();
          if (!lane || left <= 0) return;
          const direct = lane.queue.shift()!;
          const rounds = Math.ceil((lane.queue.length + lane.running + 1) / slots());
          lane.running++;
          openOn(direct, Math.max(1, left / rounds), false, group.signal).then((channel) => {
            if (settled || raceSignal?.aborted) { channel.close(); return; }
            probes.failed = false;
            done(() => resolve(channel));
          }, (error: unknown) => {
            if (!settled && fatal(error) && !(error instanceof DirectCarrierUnusableError)) done(() => reject(error));
          }).finally(() => {
            lane.running--;
            next();
            if (!settled && running() === 0) done(() => resolve(undefined));
          });
        }
      };
      next();
      if (!settled && running() === 0) done(() => resolve(undefined));
    });
  };
  const openDirect = async (useOffer = false): Promise<RelayChannel | undefined> => {
    const known = routes();
    if (known.length === 0 || !due()) return undefined;
    const channel = await tryCarriers(known, performance.now() + DIRECT_BUDGET_MS, useOffer);
    if (channel) return channel;
    tried(probes);
    probes.failed = true;
    return undefined;
  };
  // Vouched SAS pairings go through the relay; sign-ins and offers carrying direct hints try direct carriers first.
  const tryDirectFirst = options.pairing === undefined && (offer.code === undefined || (offer.direct !== undefined && offer.direct.length > 0));
  // The LAN is asked alongside the other routes and never waited on: a PC on another network answers nothing, and
  // waiting out that silence would put the whole look in front of the relay on every sign-in and reconnect.
  let ready = false;
  const lanFound = tryDirectFirst && discoverLan && due() && performance.now() - probes.lanMissedAt >= PROBE_EVERY_MS
    ? discoverLan(offer.server_id, ending.signal).catch(() => []).then((found) => {
      const fresh = found.filter((carrier) => serverDialable(carrier) && !routes().includes(carrier));
      if (fresh.length === 0) {
        if (!ending.signal.aborted) probes.lanMissedAt = performance.now();
        return fresh;
      }
      learned = [...new Set([...learned, ...fresh])].slice(0, MAX_DIRECT_CARRIERS);
      // found after the tunnel opened on the relay: the routine check moves it once the route answers
      if (ready) check();
      return fresh;
    })
    : undefined;
  /** The relay, raced with what the LAN look names; a code pairing spends its code once, so only the relay carries it. */
  const openRaced = async (raceSignal?: AbortSignal): Promise<RelayChannel> => {
    if (lanFound === undefined || offer.code !== undefined) return openOn(undefined, 0, false, raceSignal);
    let won = false;
    const relayRace = new AbortController();
    const lanRace = new AbortController();
    const abortAll = (): void => { won = true; relayRace.abort(); lanRace.abort(); };
    if (raceSignal?.aborted) abortAll();
    else raceSignal?.addEventListener("abort", abortAll, { once: true });
    const relay = openOn(undefined, 0, false, relayRace.signal).then((channel) => ({ channel }), (error: Error) => ({ error }));
    let lanRefusal: SecurityOfferChangedError | undefined;
    const lan = lanFound.then((fresh) => won || fresh.length === 0 ? undefined : tryCarriers(fresh, performance.now() + DIRECT_BUDGET_MS, false, lanRace.signal))
      .catch((error: unknown) => { if (error instanceof SecurityOfferChangedError) lanRefusal = error; return undefined; });
    const dropLan = (): void => { won = true; lanRace.abort(); void lan.then((channel) => channel?.close()); };
    try {
      const first = await Promise.race([relay, lan.then((direct) => ({ direct }))]);
      if ("channel" in first) { dropLan(); return first.channel; }
      if ("error" in first) {
        // a changed security offer ends the relay alone: the LAN look under way is the one direct try (DESIGN 2.3)
        if (fatal(first.error) && !(first.error instanceof SecurityOfferChangedError)) { dropLan(); throw first.error; }
        const direct = await lan;
        if (direct) return direct;
        // the relay could not be reached and the LAN changed the offer: the refusal is the answer, not a reason to retry
        throw first.error instanceof SecurityOfferChangedError || lanRefusal === undefined ? first.error : lanRefusal;
      }
      if (first.direct) {
        won = true;
        relayRace.abort();
        void relay.then((late) => { if ("channel" in late) late.channel.close(); });
        return first.direct;
      }
      const late = await relay;
      if ("error" in late) throw fatal(late.error) || lanRefusal === undefined ? late.error : lanRefusal;
      return late.channel;
    } finally {
      raceSignal?.removeEventListener("abort", abortAll);
    }
  };
  /** Sign-in: give direct carriers a short head start, then overlap them with the relay (and any mDNS LAN discovery). */
  const openSignIn = async (): Promise<RelayChannel> => {
    const known = due() ? routes() : [];
    // a probe that failed lately keeps the direct routes out of the race, but not out of the one try a changed offer gets
    if (known.length === 0) return openRaced().catch(async (error: unknown) => {
      const recovered = error instanceof SecurityOfferChangedError && routes().length > 0 ? await tryCarriers(routes(), performance.now() + DIRECT_BUDGET_MS, false).catch(() => undefined) : undefined;
      // the relay's refusal stays the answer, whatever the direct try met
      if (recovered) return recovered;
      throw error;
    });
    const directRace = new AbortController();
    const relayRace = new AbortController();
    let settled = false;
    let headStart: ReturnType<typeof setTimeout> | undefined;
    let relayAttempt: Promise<RelayChannel> | undefined;
    let directOutcome: "pending" | "won" | "failed" = "pending";
    let relayError: unknown = undefined;
    let relayFailed = false;
    // a direct try refused for a changed offer while a relay sign-in runs: that sign-in settles it, the refusal if it fails
    let directRefusal: SecurityOfferChangedError | undefined;
    return new Promise<RelayChannel>((resolve, reject) => {
      const finish = (cb: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(headStart);
        cb();
      };
      const startRelay = (): void => {
        if (settled || relayAttempt !== undefined) return;
        clearTimeout(headStart);
        relayAttempt = openRaced(relayRace.signal);
        relayAttempt.then((channel) => {
          if (settled) { channel.close(); return; }
          finish(() => {
            directRace.abort();
            if (channel.direct === undefined) { tried(probes); probes.failed = true; }
            else probes.failed = false;
            resolve(channel);
          });
        }, (error: unknown) => {
          if (settled) return;
          // a changed security offer ends the relay alone: the direct try under way goes on, and with none under way the
          // PC's direct routes are tried once more, alone; the refusal is the answer if none connects (DESIGN 2.3)
          if (error instanceof SecurityOfferChangedError) {
            relayFailed = true;
            relayError = error;
            if (directOutcome === "failed" && directRefusal !== undefined) finish(() => reject(error));
            else if (directOutcome === "failed") {
              tryCarriers(known, performance.now() + DIRECT_BUDGET_MS, false, directRace.signal).then(
                (channel) => { if (channel && settled) channel.close(); else if (channel) finish(() => resolve(channel)); else finish(() => reject(error)); },
                () => finish(() => reject(error)));
            }
            return;
          }
          if (fatal(error)) {
            finish(() => { directRace.abort(); reject(directRefusal ?? error); });
            return;
          }
          relayFailed = true;
          relayError = error;
          if (directOutcome === "failed") finish(() => reject(directRefusal ?? error));
        });
      };
      headStart = setTimeout(startRelay, DIRECT_HEAD_START_MS);
      const directAttempt = tryCarriers(known, performance.now() + DIRECT_BUDGET_MS, false, directRace.signal);
      directAttempt.then((channel) => {
        if (channel) {
          if (settled) { channel.close(); return; }
          directOutcome = "won";
          finish(() => { relayRace.abort(); resolve(channel); });
          return;
        }
        directOutcome = "failed";
        if (settled) return;
        tried(probes);
        probes.failed = true;
        if (relayFailed) finish(() => reject(relayError));
        else startRelay();
      }, (error: unknown) => {
        directOutcome = "failed";
        if (settled) return;
        if (error instanceof SecurityOfferChangedError && relayAttempt !== undefined && !relayFailed) { directRefusal = error; return; }
        // once the relay changed the security offer, that refusal is the answer, whatever the direct try met
        finish(() => { relayRace.abort(); reject(relayError instanceof SecurityOfferChangedError ? relayError : error); });
      });
    });
  };
  try {
    current = tryDirectFirst && offer.code === undefined
      ? await openSignIn()
      : (tryDirectFirst ? await openDirect(offer.code !== undefined) : undefined) ?? await openRaced();
  } catch (error) {
    throw fatal(error) ? new RelayPcRefused(refusal(error, offer.code !== undefined || options.pairing !== undefined), { cause: error }) : error;
  }
  const waiting = new Set<() => void>();
  let busy = 0;
  let waitingForMove = 0;
  let sentAt = -Infinity;
  const install = (channel: RelayChannel): void => {
    current = channel;
    carrier = crypto.randomUUID();
    learned = (channel.directCarriers ?? learned).filter(serverDialable);
    if (channel.direct !== undefined) worked = channel.direct;
    channel.mux.onStreamAvailable = () => { for (const wake of [...waiting]) wake(); };
    // its notice is named once its observation is in the history, after admission
    void channel.historySaved?.then(() => { if (current === channel && !closed) options.onNotice?.(); });
  };
  install(current);
  const opened = async <T>(open: () => T, signal: AbortSignal): Promise<T> => {
    const deadline = performance.now() + STREAM_WAIT_MS;
    for (;;) {
      signal.throwIfAborted();
      try { return open(); } catch (error) {
        if (closed || !(error instanceof MuxStreamError && error.code === "refused")) throw error;
        await new Promise<void>((resolve, reject) => {
          const done = (): void => { clearTimeout(timer); waiting.delete(wake); signal.removeEventListener("abort", aborted); };
          const wake = (): void => { done(); resolve(); };
          const aborted = (): void => { done(); reject(signal.reason); };
          const timer = setTimeout(() => { done(); reject(new Error("No relay stream place came free")); }, Math.max(0, deadline - performance.now()));
          waiting.add(wake);
          signal.addEventListener("abort", aborted, { once: true });
        });
      }
    }
  };
  const forward = async (request: Request, target: string): Promise<Response> => {
    if (!METHODS.includes(request.method)) return new Response(null, { status: 405 });
    const allowed: readonly string[] = REQUEST_HEADERS;
    const body = request.method === "GET" || request.method === "HEAD" ? null : request.body;
    busy++;
    let released = false;
    const release = (): void => { if (!released) { released = true; busy--; } };
    try {
      while (moving) { waitingForMove++; try { await moving; } finally { waitingForMove--; } }
      const stream = await opened(() => current!.mux.openHttp({
        target, method: request.method as HttpRequest["method"], body: body ? "stream" : "none",
        headers: [...request.headers].filter(([name]) => allowed.includes(name)),
      }), request.signal);
      return await new Promise<Response>((resolve, reject) => {
        const aborted = (): void => { stream.reset(); reject(request.signal.reason); };
        request.signal.addEventListener("abort", aborted, { once: true });
        if (request.signal.aborted) { aborted(); return; }
        stream.onDispose = (error) => {
          release();
          request.signal.removeEventListener("abort", aborted);
          if (error) reject(error);
        };
        stream.onHeaders = ({ status, headers }) => {
          if (status >= 200) resolve(new Response(stream.noBody ? null : stream.body, { status, headers: headers.map(([name, value]) => [name, value]) }));
        };
        if (body) void stream.sendBody(body).catch(() => { if (stream.live) stream.reset("internal_error"); });
      });
    } catch (error) {
      release();
      throw error;
    }
  };
  const settle = (local: Bun.ServerWebSocket<Forwarded>): void => { if (local.data.pending) { local.data.pending = false; busy--; } };
  const connect = async (local: Bun.ServerWebSocket<Forwarded>): Promise<void> => {
    let remote: WsStream;
    while (moving) { waitingForMove++; try { await moving; } finally { waitingForMove--; } }
    try { remote = await opened(() => current!.mux.openWs({ target: local.data.target, headers: [], protocols: [] }), local.data.abort.signal); }
    catch { settle(local); local.close(1012, "PC connection lost"); return; }
    if (local.data.closed) { remote.close(1000); return; }
    local.data.remote = remote;
    remote.onAccept = () => {
      settle(local);
      local.data.open = true;
      for (const message of local.data.waiting) remote.send(message);
      local.data.waiting = [];
      local.data.waitingBytes = 0;
    };
    // as this PC's own sockets: output that cannot be delivered, or backs up past the budget, ends the socket (4008);
    // the budget leaves room for one message as large as the PC may send (LARGE_WS_MESSAGES), a large session's snapshot
    remote.onMessage = (message) => {
      if (local.send(message) === 0 || local.getBufferedAmount() > OUTPUT_HARD_BYTES + MAX_LARGE_WS_MESSAGE_BYTES) local.close(OUTPUT_STALLED_CLOSE_CODE, "output delivery failed");
    };
    remote.onClose = (event) => { settle(local); local.close(sendableClose(event.code), event.reason.slice(0, 100)); };
  };
  const token = randomBytes(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  const authorized = (request: Request): boolean => {
    const given = Buffer.from(request.headers.get("authorization") ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const sockets = new Set<Bun.ServerWebSocket<Forwarded>>();
  const server = Bun.serve<Forwarded>({
    // no idle cut of its own (Bun's default is 10 s): a slow answer from the PC is bounded by the one asking
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    fetch(request, bun) {
      if (!authorized(request)) return new Response(null, { status: 401 });
      const url = new URL(request.url);
      const target = url.pathname + url.search;
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        return bun.upgrade(request, { data: { target, open: false, pending: true, waiting: [], waitingBytes: 0, closed: false, abort: new AbortController() } }) ? undefined : new Response(null, { status: 400 });
      }
      return forward(request, target).catch(() => new Response(null, { status: 502 }));
    },
    websocket: {
      // Loopback 127.0.0.1 proxy: skip per-message deflate overhead.
      perMessageDeflate: false,
      open(local) {
        sockets.add(local);
        busy++;
        void connect(local);
      },
      message(local, message) {
        sentAt = performance.now();
        const data = typeof message === "string" ? message : new Uint8Array(message);
        if (local.data.open) { local.data.remote?.send(data); return; }
        local.data.waitingBytes += typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
        if (local.data.waitingBytes > WAITING_BYTES) { local.close(1009, "too much sent before the PC answered"); return; }
        local.data.waiting.push(data);
      },
      close(local, code, reason) {
        sockets.delete(local);
        settle(local);
        local.data.closed = true;
        local.data.waiting = [];
        local.data.abort.abort();
        local.data.remote?.close(code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000, reason.slice(0, 100));
      },
    },
  });

  let checking = false;
  let recheck = false;
  let nextCheck: ReturnType<typeof setTimeout> | undefined;
  // a probe stops before HELLO, so an address that refused for a changed offer would still answer it: none is probed
  const earlier = (): string[] => {
    const order = routes().filter((route) => !refusals.routes.has(route));
    const at = current?.direct === undefined ? -1 : order.indexOf(current.direct);
    return at < 0 ? (current?.direct === undefined ? order : []) : order.slice(0, at);
  };
  const quiet = (): boolean => busy === 0 && performance.now() - sentAt >= QUIET_MS;
  const later = (ms: number): void => {
    clearTimeout(nextCheck);
    nextCheck = setTimeout(() => { nextCheck = undefined; check(); }, ms);
    nextCheck.unref?.();
  };
  const pause = (ms: number): Promise<void> => new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void { clearTimeout(timer); ending.signal.removeEventListener("abort", done); resolve(); }
    ending.signal.addEventListener("abort", done, { once: true });
  });
  const move = async (direct: string, from: RelayChannel): Promise<"moved" | "busy" | "failed"> => {
    const startedAt = performance.now();
    const settled = Promise.withResolvers<void>();
    moving = settled.promise;
    replaced = undefined;
    let next: RelayChannel | undefined;
    // a changed offer on this route leaves it out of routes() from now on (openOn), and the healthy route stays as it is
    try { next = await openOn(direct, DIRECT_BUDGET_MS * 4); } catch { next = undefined; }
    const gone = replaced;
    moving = undefined;
    replaced = undefined;
    try {
      if (closed || current !== from || !next?.mux.active) {
        next?.close();
        if (gone && !closed && current === from) lost(gone);
        return "failed";
      }
      if (!gone && (busy > waitingForMove || sentAt >= startedAt)) { next.close(); return "busy"; }
      install(next);
      Object.assign(probes, { backoff: 1, failed: false });
      options.onMoved?.();
      from.close();
      return "moved";
    } finally {
      settled.resolve();
    }
  };
  const check = (): void => {
    if (closed || checking) return;
    const candidates = earlier();
    if (candidates.length === 0) return;
    const wait = probes.at + PROBE_EVERY_MS * probes.backoff - performance.now();
    if (wait > 0) { if (nextCheck === undefined) later(wait); return; }
    checking = true;
    recheck = false;
    tried(probes);
    clearTimeout(nextCheck); nextCheck = undefined;
    const from = current;
    const still = (): boolean => !closed && current === from;
    void (async () => {
      let unusable = false;
      let answered = false;
      for (const direct of candidates) {
        if (!still()) return;
        if (!await probeDirect(signIn, direct, directSocket, DIRECT_BUDGET_MS, ending.signal)) continue;
        answered = true;
        let outcome: "moved" | "busy" | "failed" = "busy";
        for (let round = 0; round < IDLE_CHECKS && still() && outcome === "busy"; round++) {
          if (!quiet()) { await pause(busy > 0 ? IDLE_CHECK_MS : Math.max(1, QUIET_MS - (performance.now() - sentAt))); continue; }
          outcome = await move(direct, from!);
        }
        if (outcome === "failed") unusable = true;
        if (outcome === "moved" || !still()) return;
      }
      if (!still()) return;
      if (from?.direct === undefined && !answered) probes.failed = true;
      if (answered) probes.failed = false;
      if (unusable) probes.backoff = Math.min(probes.backoff * 2, 12);
    })().catch(() => {}).finally(() => {
      checking = false;
      if (closed) return;
      if (recheck || current !== from) { recheck = false; if (current === from) probes.at = -Infinity; check(); return; }
      later(PROBE_EVERY_MS * probes.backoff);
    });
  };
  let network = startNetwork;
  // the wall clock: the monotonic one may stand still while the PC sleeps, which would hide the wake
  let lastLook = Date.now();
  const watcher = setInterval(() => {
    const now = Date.now();
    const seen = readNetwork();
    // a timer far later than asked is a PC that slept: it may wake on another network, even one with the same addresses
    if (seen === network && now - lastLook < networkCheckMs * 2) { lastLook = now; return; }
    network = seen;
    lastLook = now;
    Object.assign(probes, newRouteProbes(), { network: seen });
    if (checking) recheck = true; else check();
  }, networkCheckMs);
  watcher.unref?.();

  const close = (): void => {
    if (closed) return;
    closed = true;
    clearInterval(watcher);
    clearTimeout(nextCheck);
    ending.abort();
    for (const socket of sockets) socket.close(1012, "PC connection lost");
    for (const wake of [...waiting]) wake();
    void server.stop(true);
    current?.close();
  };
  lost = (error) => {
    if (closed) return;
    close();
    options.onLost(fatal(error) ? new RelayPcRefused(refusal(error, false), { cause: error }) : new Error("Relay connection to this PC was lost", { cause: error }));
  };
  if (!current.mux.active) { close(); throw new Error("Relay carrier lost during admission"); }
  ready = true;
  check();
  return {
    endpoint: { url: `http://127.0.0.1:${server.port}`, token },
    get route() { return current?.direct === undefined ? "relay" : "direct"; },
    // a carrier whose one-time notice a device's OK used up names its suite alone
    get security() { const security = current?.security; return security !== undefined && current === noticeUsed ? { suite: security.suite } : security; },
    get carrier() { return carrier; },
    noticeSeen: async (shown) => {
      const channel = current;
      if (shown !== carrier || channel === undefined || channel === noticeUsed || channel.security?.notice !== "pc_suite_off") return false;
      await ((key as RelayDeviceStore).suites
        ? (key as RelayDeviceStore).suites!.update(offer.server_id, offer.server_public_key, (kept) => kept?.unshown === undefined ? undefined : withoutUnshown(kept))
        : key.update(offer.server_id, (row) => row?.suite?.unshown === undefined ? row! : { ...row, suite: withoutUnshown(row.suite) }));
      if (current === channel && !closed) { noticeUsed = channel; options.onNotice?.(); }
      return true;
    },
    get directVia() { return current?.direct === undefined ? undefined : isTailnetCarrier(current.direct) ? "tailscale" : "lan"; },
    get role() { return current?.role ?? "drive"; },
    close,
  };
}

/** A comparison that asks to pair this PC with another PC of the account, and only with one that selects that. */
function vouchedPairing(pairing: { identity: RelayIdentity; waiting(): void; signal: AbortSignal }): Partial<RelayChannelOptions> {
  return {
    pcProof: { publicKey: Buffer.from(importPublicKey(pairing.identity.public_key)).toString("hex"), waiting: pairing.waiting,
      answer: (frame, binding) => answerServerChallenge(frame, importSecretKey(pairing.identity.secret_key), { role: "vouched-pc", server_id: pairing.identity.server_id, connection_id: binding }) },
    signal: pairing.signal, intent: "vouched",
    beforeRequest: (server) => { if (!server.features?.includes(PAIR_INTENT_VOUCHED) || !server.features.includes(PAIR_PC_PROOF)) throw new RelayPcOutdated(); },
  };
}

/**
 * What another PC of the account answers when asked to pair with this one: nothing is sent to pair, and nothing counted
 * there. `offline`: the relay took the connection and nothing answered before our timer, or it said the PC was absent
 * and then ended the wait (RelayPcOfflineError). Neither proves the PC is powered off; it may not be on that relay
 * or may be busy. `unreachable`: anything else that kept the
 * answer away (the relay unreachable from here or turning this PC away, a PC that began and did not finish).
 */
export type VouchedSupport = "ready" | "outdated" | "offline" | "unreachable";

/**
 * Whether `offer`'s PC would take a pairing from this one through the account (PAIR_INTENT_VOUCHED): the channel is
 * opened, the PC's answer to HELLO read, and the channel closed before PAIR_REQUEST, with a key that is never kept.
 */
export async function vouchedSupport(offer: RelayOffer, options: { socket?: (url: string) => RelaySocket; pcAnswerMs?: number } = {}): Promise<VouchedSupport> {
  const { code: _code, ...plain } = offer;
  class Answered extends Error { constructor(readonly ready: boolean) { super("answered"); } }
  try {
    const key = await RelayPcKey.create("", plain, () => false);
    await openRelayChannelWithFallback(plain, {
      store: key, label: relayPcLabel(), intent: "vouched",
      beforeRequest: (server) => { throw new Answered(server.features?.includes(PAIR_INTENT_VOUCHED) === true && server.features.includes(PAIR_PC_PROOF)); },
      ...(options.socket ? { socket: options.socket } : {}), ...(options.pcAnswerMs === undefined ? {} : { pcAnswerMs: options.pcAnswerMs }),
    }, openRelayChannel);
    return "ready";
  } catch (error) {
    if (error instanceof Answered) return error.ready ? "ready" : "outdated";
    if (error instanceof MuxProtocolError && (error.code === "unsupported_version" || error.code === "unsupported_extension")) return "outdated";
    return error instanceof RelayPcOfflineError ? "offline" : "unreachable";
  }
}

/** A PC key's suite history with its owed notice taken out: it was shown. */
function withoutUnshown(suite: NonNullable<RelayDevice["suite"]>): NonNullable<RelayDevice["suite"]> {
  const { unshown: _shown, ...rest } = suite;
  return rest;
}

function refusal(error: Error, pairing: boolean): string {
  // no update on either PC helps: something on the way edited what this PC offered
  if (error instanceof SecurityOfferChangedError) return `Connection blocked: the ${error.path === "relay" ? "relay" : "network"} changed the security offer, so no session was opened. Try again later, or from another network.`;
  const code = "code" in error ? error.code : undefined;
  if (code === "auth_revoked" || code === "auth_failed" && !pairing) return "That PC removed this PC's access. Add it again with a new pairing link.";
  if (code === "auth_failed") return "That PC did not accept this PC. The pairing link may be used or expired; copy a new one.";
  if (code === "server_identity_changed") return "That PC has a new relay identity. Add it again with a new pairing link.";
  if (code === "unsupported_version" || code === "unsupported_extension" || code === "unsupported_transport") return "That PC runs a version of Ovis this app cannot talk to. Update both PCs.";
  return error.message;
}
