import { importPublicKey, importSecretKey, openDaemonCarrier, retireCarrier, retiredClose } from "../../../packages/mux/relay-e2ee.ts";
import type { SecureChannel, Transport } from "../../../packages/mux/relay-e2ee.ts";
import type { MuxClock } from "../../../packages/mux/relay-mux-engine.ts";
import type { Talk } from "../services/browser/own-bridge.ts";
import type { RequestServices } from "../routes/dispatch.ts";
import type { RelayIdentity } from "./identity.ts";
import { RelaySession } from "./session.ts";
import { relayClock } from "./clock.ts";
import { appBuild } from "../services/updates/app-revision.ts";
import { MIN_SUPPORTED_CLIENT_VERSION } from "./client-floor.ts";
import { bytesToHex } from "@noble/hashes/utils.js";
import { answerServerChallenge } from "../../../packages/crypto/relay-server-proof.ts";
import { RELAY_CONTROL_REPLACED, RELAY_IDENTITY_SHARED, RELAY_PASS_CLOSE, RELAY_PASS_HEADER, parseRelayPass, relayPassAdmitsNewSessions, PERMANENT_SERVER_PROOF_REFUSALS, SERVER_PROOF_CLOSE } from "../../../packages/protocol/relay-pass.ts";
import { SignedInSessions } from "./admissions.ts";
import type { ResumeTable } from "./resume.ts";
import type { RelayErrorCode, RelayTraffic } from "../../../packages/protocol/protocol.ts";
import { startWakeDetector, type WakeDetector } from "../../../packages/mux/relay-wake.ts";
import { socketHandler } from "../platform/socket-handler.ts";

export type LinkErrorCode = Extract<RelayErrorCode, "relay_unreachable" | "server_key_refused" | "pass_required">;

/** Signed-in sessions this PC serves at once, as many as the relay lets in (apps/relay/core.ts MAX_CLIENTS). */
const MAX_SESSIONS = 8;
/** Clients still signing in beyond those, as many as the relay holds waiting (apps/relay/core.ts MAX_PENDING). */
const MAX_PENDING = 4;
/** A relay control message is a short JSON object (a sync names at most 8 ids). */
const CONTROL_MESSAGE_BYTES = 4096;
/** A client whose sign-in or pairing is being verified at its deadline gets this long to finish. */
const SIGN_IN_GRACE_MS = 5_000;
const PASS_REFUSED_RETRY_MS = 30 * 60_000;
const NEW_SESSION_CLOSE_MS = 2_000;
/** How long a wake probe waits for a pong on a live control socket before tearing down and redialing. */
export const WAKE_PROBE_TIMEOUT_MS = 3_000;
// Longer than the longest retry with jitter. Two copies of a PC replacing one another
// can both finish sync on every dial without ever holding a stable control socket.
const STABLE_CONTROL_MS = 60_000;
/**
 * The least time between two pass renewals on one control socket. The relay checks one a minute per socket and drops
 * any sooner without a word (apps/relay/core.ts RENEWAL_GAP_MS), counted from when each reached it: 5 s more covers a first
 * one that travelled longer than the second.
 */
const RENEWAL_GAP_MS = 65_000;

export interface RelayLinkOptions {
  readonly relay: string;
  readonly identity: RelayIdentity;
  readonly services: RequestServices;
  readonly port: number;
  /** Opens a socket; `headers` carries the relay pass on Ovis's relays. */
  readonly connect?: ((url: string, headers?: Record<string, string>) => WebSocket) | undefined;
  /** This PC's relay pass for this relay, or null: sent with every PC socket (packages/protocol/relay-pass.ts). */
  readonly pass?: () => string | null;
  /**
   * The pass this relay may still hold the PC to, read only for what it says of new client sessions: `pass`, and once
   * the PC stopped sending that (shortly before it runs out) the same one until the relay stops honoring it
   * (apps/host/relay/pass.ts honored). Whoever gives it times it; `pass` when not given.
   */
  readonly honoredPass?: () => string | null;
  readonly onPassNotice?: (notice: RelayPassNotice | null) => void;
  readonly onPassRefused?: () => void;
  readonly clock?: MuxClock | undefined;
  readonly now?: () => number;
  readonly random?: (() => number) | undefined;
  readonly serverVersion?: string | undefined;
  readonly minSupportedClient?: string | undefined;
  readonly onState: (phase: "connecting" | "online" | "error", error: string | null, code?: LinkErrorCode) => void;
  readonly directCarriers?: (tailnet: boolean) => readonly string[];
  readonly relayHints?: () => readonly string[] | undefined;
  readonly sessions?: SignedInSessions;
  /** The resumable sessions, shared with the direct carriers like `sessions`. */
  readonly resumeTable?: ResumeTable<RelaySession>;
  /** The suites this PC accepts, read once per connection as its hello arrives (suites.ts pcSuites); suite 1 alone without it. */
  readonly suites?: () => readonly number[];
  /**
   * Each frame this PC sent to a client, or received from one, on a data socket of this relay, by its size in bytes:
   * the frames the relay passes on and counts itself (apps/relay/core.ts `count`), so neither a socket's proof nor its
   * keepalive.
   */
  readonly onTraffic?: (direction: keyof RelayTraffic, bytes: number) => void;
}

export interface RelayPassNotice { readonly state: "ok" | "missing" | "invalid" | "expired"; readonly enforce_at: string | null; readonly mode?: "grace" | "enforce" }

/**
 * Whether a relay that said `notice` of passes in `sync` enforces them at `now` (ms): in `enforce`, or in `grace` past
 * its `enforce_at`. One that names no mode (a relay from before it did) counts as enforcing only past `enforce_at`,
 * and one that said nothing of passes asks for none.
 */
export function relayEnforcesPasses(notice: RelayPassNotice | null, now: number): boolean {
  return notice !== null && (notice.mode === "enforce" || (notice.enforce_at !== null && now >= Date.parse(notice.enforce_at)));
}

function passNotice(value: unknown): RelayPassNotice | null {
  if (typeof value !== "object" || value === null) return null;
  const { state, enforce_at: at, mode } = value as { state?: unknown; enforce_at?: unknown; mode?: unknown };
  if (state !== "ok" && state !== "missing" && state !== "invalid" && state !== "expired") return null;
  return { state, enforce_at: typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : null, ...(mode === "grace" || mode === "enforce" ? { mode } : {}) };
}

interface DataConnection {
  readonly socket: WebSocket;
  cancelTimeout: () => void;
  session?: RelaySession;
  /** What becomes of the client's first word: a session of a device, or else a Chrome of the person's own. */
  begins?: (first: string | ArrayBuffer) => void;
  /** A Chrome of the person's own (services/browser/own-bridge.ts). Once it is let in it holds a place of this link as a device does, and none of those that the PC has for devices (admissions.ts). */
  chrome?: Talk | undefined;
  stays?: true;
  cancelKeepalive?: () => void;
  /** Set once the client signed in or paired; until then the connection holds no session place. */
  deviceId?: string | undefined;
  release?: () => void;
  chosen?: () => void;
  /** Ends this data connection from this end: its owner retires it, its keys cleared, before its socket closes (relay-e2ee.ts retireCarrier). */
  readonly retire: (code?: number, reason?: string) => void;
}

const frameBytes = (frame: string | ArrayBuffer): number => typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;

function boundConnection(frame: unknown): string | null {
  if (typeof frame !== "string" || frame.length > 128) return null;
  try {
    const value: unknown = JSON.parse(frame);
    return typeof value === "object" && value !== null && "type" in value && value.type === "bound" && "connection_id" in value
      && typeof value.connection_id === "string" && /^[0-9a-f]{32}$/.test(value.connection_id) ? value.connection_id : null;
  } catch { return null; }
}

export class RelayLink {
  private control: WebSocket | undefined;
  private warm: WebSocket | undefined;
  private warmControl: { socket: WebSocket; generation: string } | undefined;
  private warmAttempts = 0;
  private cancelWarmRetry: (() => void) | undefined;
  private readonly data = new Map<string, DataConnection>();
  private stopped = false;
  private attempts = 0;
  private wasOnline = false;
  /** Consecutive short-lived takeovers on this relay only. Ordinary network losses break the streak. */
  private replacements = 0;
  private readonly signedIn: SignedInSessions;
  private cancelRetry: (() => void) | undefined;
  private cancelKeepalive: (() => void) | undefined;
  private cancelWakeProbe: (() => void) | undefined;
  private readonly clock: MuxClock;
  /** The control socket once it answered its challenge: the one a renewed pass goes to. */
  private proven: WebSocket | undefined;
  private passRefused = false;
  private controlPass: string | null = null;
  /** What this relay last said of passes in `sync`; kept while the control socket reconnects, so a limit holds meanwhile. */
  private notice: RelayPassNotice | null = null;
  private renewed: { socket: WebSocket; at: number } | undefined;
  private cancelRenewal: (() => void) | undefined;
  private wakeDetector: WakeDetector | undefined;

  constructor(private readonly options: RelayLinkOptions) {
    this.clock = options.clock ?? relayClock;
    this.signedIn = options.sessions ?? new SignedInSessions(MAX_SESSIONS);
  }

  /** The sessions whose last confirmed carrier came by this relay (RelaySession.carriedBy), held ones included. */
  private readonly owned = new Set<RelaySession>();

  /** The signed-in sessions this relay carries now, held ones apart. */
  get sessions(): number { return [...this.owned].filter((session) => session.deviceId !== undefined && session.mux.active && !session.suspended).length; }

  start(): void { if (!this.stopped && !this.control) { this.armWake(); this.openControl(); } }

  private armWake(): void {
    if (this.stopped || this.wakeDetector) return;
    this.wakeDetector = startWakeDetector({
      clock: this.clock, wallNow: this.options.now ?? Date.now, onWake: () => this.redialOnWake(),
    });
  }

  private stopWake(): void {
    this.wakeDetector?.stop();
    this.wakeDetector = undefined;
  }

  /**
   * On OS sleep/wake detection: probe an open proven control socket with a ping (WAKE_PROBE_TIMEOUT_MS)
   * before tearing it down, so healthy sockets survive short sleeps without unnecessary redial churn;
   * dead sockets or pending retry waits tear down and redial immediately with reset backoff.
   */
  private redialOnWake(): void {
    if (this.stopped || this.passRefused) return;
    if (!this.control && !this.cancelRetry) return;
    const control = this.control;
    if (control && this.proven === control && control.readyState === WebSocket.OPEN) {
      if (this.cancelWakeProbe) return;
      this.cancelWakeProbe = this.clock.setTimeout(() => {
        this.cancelWakeProbe = undefined;
        if (this.stopped || this.passRefused || this.control !== control) return;
        this.redialNow();
      }, WAKE_PROBE_TIMEOUT_MS);
      try {
        control.send('{"type":"ping"}');
        return;
      } catch {
        this.cancelWakeProbe?.();
        this.cancelWakeProbe = undefined;
      }
    }
    this.redialNow();
  }

  private redialNow(): void {
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.detachControl()?.close();
    this.attempts = 0;
    this.replacements = 0;
    this.openControl();
  }

  private detachControl(): WebSocket | undefined {
    const socket = this.control;
    this.control = undefined;
    this.proven = undefined;
    this.cancelKeepalive?.();
    this.cancelKeepalive = undefined;
    this.cancelWakeProbe?.();
    this.cancelWakeProbe = undefined;
    this.cancelRenewal?.();
    this.cancelRenewal = undefined;
    this.endWarm();
    return socket;
  }

  private socket(connectionId?: string, warm?: string): WebSocket {
    const url = new URL("/v1/ws", this.options.relay);
    url.searchParams.set("server_id", this.options.identity.server_id);
    url.searchParams.set("role", "server");
    url.searchParams.set("v", "1");
    url.searchParams.set("proof", "1");
    url.searchParams.set("public_key", bytesToHex(importPublicKey(this.options.identity.public_key)));
    if (connectionId) url.searchParams.set("connection_id", connectionId);
    if (warm) url.searchParams.set("warm", warm);
    const pass = this.options.pass?.() ?? null;
    if (!connectionId && !warm) this.controlPass = pass;
    const headers = pass === null ? undefined : { [RELAY_PASS_HEADER]: pass };
    // Bun's WebSocket takes headers (never the URL: a pass is good for hours)
    return (this.options.connect ?? ((address, extra) => new WebSocket(address, (extra ? { headers: extra } : undefined) as unknown as string[])))(url.href, headers);
  }

  /**
   * A new pass: sent on the proven control socket, or, after a refusal for the pass, a new control socket opens with it.
   * One that follows another within the relay's minute waits for it to pass and then goes out as the pass held by
   * then: the relay would drop it unanswered, and go on holding this PC to the older pass (whether new client
   * sessions are allowed included) until the next renewal, half a day later.
   */
  renewPass(pass: string): void {
    if (this.stopped) return;
    if (this.passRefused) {
      this.passRefused = false;
      if (!this.control) { this.armWake(); this.openControl(); }
      return;
    }
    const control = this.proven;
    if (!control || control !== this.control) return;
    this.cancelRenewal?.();
    this.cancelRenewal = undefined;
    const wait = this.renewed?.socket === control ? this.renewed.at + RENEWAL_GAP_MS - this.clock.now() : 0;
    if (wait > 0) {
      this.cancelRenewal = this.clock.setTimeout(() => {
        this.cancelRenewal = undefined;
        const latest = this.options.pass ? this.options.pass() : pass;
        if (latest !== null) this.renewPass(latest);
      }, wait);
      return;
    }
    this.renewed = { socket: control, at: this.clock.now() };
    control.send(JSON.stringify({ type: "relay_pass", pass }));
  }

  private openControl(): void {
    if (this.stopped) return;
    this.options.onState("connecting", null);
    let socket: WebSocket;
    try { socket = this.socket(); }
    catch { this.retry(); return; }
    this.control = socket;
    let proofAnswered = false;
    let syncedAt: number | undefined;
    let lastPong = this.clock.now();
    // The closing handshake can outlast the retry deadline.
    const timeout = () => {
      if (this.control !== socket) return;
      this.detachControl();
      this.retry();
      socket.close();
    };
    this.cancelKeepalive = this.clock.setTimeout(timeout, 15_000);
    const failed = () => socket.close();
    socket.onopen = socketHandler(() => {
      if (this.stopped || this.control !== socket) { socket.close(); return; }
      this.cancelKeepalive?.();
      lastPong = this.clock.now();
      const heartbeat = () => {
        if (this.stopped || this.control !== socket) return;
        if (!this.cancelWakeProbe) {
          if (this.clock.now() - lastPong >= 30_000) {
            this.wakeDetector?.check();
            if (this.stopped || this.control !== socket) return;
            if (!this.cancelWakeProbe) { timeout(); return; }
          } else if (proofAnswered) {
            socket.send('{"type":"ping"}');
          }
        }
        this.cancelKeepalive = this.clock.setTimeout(heartbeat, 10_000);
      };
      this.cancelKeepalive = this.clock.setTimeout(heartbeat, 10_000);
    }, failed);
    socket.onmessage = socketHandler((event: MessageEvent) => {
      if (this.stopped || this.control !== socket || typeof event.data !== "string") return;
      // Bounded before parsing; no rate limit, since client arrivals and departures drive this traffic.
      if (event.data.length > CONTROL_MESSAGE_BYTES) { socket.close(); return; }
      if (!proofAnswered) {
        proofAnswered = this.prove(socket, event.data, "control", null);
        if (proofAnswered) this.proven = socket;
        return;
      }
      let value: unknown;
      try { value = JSON.parse(event.data); } catch { socket.close(); return; }
      if (typeof value !== "object" || value === null || !("type" in value)) { socket.close(); return; }
      if (value.type === "pong") {
        lastPong = this.clock.now();
        this.cancelWakeProbe?.();
        this.cancelWakeProbe = undefined;
        if (this.replacements >= 2) this.openWarm();
        return;
      }
      if (value.type === "sync" && "connection_ids" in value && Array.isArray(value.connection_ids)
        && value.connection_ids.length <= 8 && value.connection_ids.every((id) => typeof id === "string" && /^[0-9a-f]{32}$/.test(id))) {
        if (syncedAt === undefined && this.wasOnline) this.options.services.accountMailbox.linkBack();
        this.wasOnline = true;
        syncedAt ??= this.clock.now();
        this.attempts = 0;
        this.options.onState("online", null);
        this.notice = "relay_pass" in value ? passNotice(value.relay_pass) : null;
        this.options.onPassNotice?.(this.notice);
        const held = this.options.pass?.() ?? null;
        if (held !== null && held !== this.controlPass && this.renewed?.socket !== socket) this.renewPass(held);
        for (const id of value.connection_ids) this.openData(id);
        if ("warm" in value && typeof value.warm === "string" && /^[0-9a-f]{32}$/.test(value.warm)) {
          this.warmControl = { socket, generation: value.warm };
          // During repeated takeovers wait for a heartbeat before opening a second connection.
          // Until then the relay still announces each client on this control socket.
          if (this.replacements < 2) this.openWarm();
        }
      } else if ("connection_id" in value && typeof value.connection_id === "string" && /^[0-9a-f]{32}$/.test(value.connection_id)) {
        if (value.type === "connected") this.openData(value.connection_id);
        else if (value.type === "disconnected") this.data.get(value.connection_id)?.retire();
        else socket.close();
      } else socket.close();
    }, failed);
    socket.onerror = socketHandler(() => socket.close(), failed);
    socket.onclose = socketHandler((event: CloseEvent) => {
      if (this.control !== socket) return;
      this.detachControl();
      // The relay also uses 4401 for late answers. Only an explicit key mismatch is permanent.
      if (event.code === SERVER_PROOF_CLOSE && PERMANENT_SERVER_PROOF_REFUSALS.includes(event.reason)) {
        this.stopWake();
        console.error(JSON.stringify({ event: "relay.server_proof.failed", code: event.code, reason: event.reason }));
        this.options.onState("error", `Relay refused the server proof (${event.code}): ${event.reason}`, "server_key_refused");
        return;
      }
      // refused for the pass: asking again without a new one would be refused again (renewPass reopens)
      if (event.code === RELAY_PASS_CLOSE) {
        this.replacements = 0;
        const held = this.options.pass?.() ?? null;
        if (held !== null && held !== this.controlPass) { if (!this.stopped) this.retry(); return; }
        this.passRefused = true;
        this.stopWake();
        this.options.onPassRefused?.();
        // a relay moved back to grace or off lets the PC in without a pass: look again now and then
        this.cancelRetry = this.clock.setTimeout(() => { if (this.passRefused && !this.control) { this.passRefused = false; this.armWake(); this.openControl(); } }, PASS_REFUSED_RETRY_MS);
        this.options.onState("error", `The Ovis relay needs a signed-in account (${event.reason || "relay pass required"}).`, "pass_required");
        return;
      }
      const replaced = syncedAt !== undefined && this.clock.now() - syncedAt < STABLE_CONTROL_MS
        && event.code === 1008 && event.reason === RELAY_CONTROL_REPLACED;
      this.retry(replaced);
    }, () => { if (!this.stopped) this.retry(); });
  }

  private prove(socket: WebSocket, frame: unknown, role: "control" | "data" | "warm", connectionId: string | null): boolean {
    const answer = answerServerChallenge(frame, importSecretKey(this.options.identity.secret_key), {
      server_id: this.options.identity.server_id, role, connection_id: connectionId,
    });
    if (!answer) { socket.close(4000, "invalid relay server challenge"); return false; }
    socket.send(answer);
    return true;
  }

  private retry(replaced = false): void {
    if (this.stopped) return;
    // one takeover is what a restart of this PC's own Ovis looks like; a second in a row is another holder of its identity
    this.options.onState("error", replaced && this.replacements > 0 ? RELAY_IDENTITY_SHARED : "Relay connection lost; reconnecting.", "relay_unreachable");
    if (this.stopped) return; // whoever hears it may stop this link
    this.replacements = replaced ? Math.min(this.replacements + 1, 30) : 0;
    const step = this.replacements || Math.min(++this.attempts, 30);
    const delay = Math.round(step * 1000 * (0.8 + (this.options.random ?? Math.random)() * 0.4));
    this.cancelRetry = this.clock.setTimeout(() => this.openControl(), delay);
  }

  /** Whether one more client may start signing in; the relay bounds who reaches this PC (apps/relay/core.ts: MAX_CLIENTS answered, MAX_PENDING waiting). */
  private hasRoom(id: string): boolean {
    if (this.stopped || this.data.has(id)) return false;
    // a client still signing in holds no session place and is closed at its deadline (serveData)
    if (this.data.size >= MAX_SESSIONS + MAX_PENDING) return false;
    return [...this.data.values()].filter((entry) => entry.deviceId || entry.stays).length < MAX_SESSIONS;
  }

  private openData(id: string): void {
    if (!this.hasRoom(id)) return;
    let socket: WebSocket;
    try { socket = this.socket(id); } catch { return; }
    socket.binaryType = "arraybuffer";
    this.serveData(id, socket, false);
  }

  private openWarm(): void {
    const control = this.warmControl;
    if (this.stopped || this.warm || this.cancelWarmRetry || !control || control.socket !== this.control) return;
    let socket: WebSocket;
    try { socket = this.socket(undefined, control.generation); } catch { this.retryWarm(); return; }
    socket.binaryType = "arraybuffer";
    this.warm = socket;
    let proofAnswered = false;
    let lastHeard = this.clock.now();
    let cancelKeepalive: (() => void) | undefined;
    // Given up on (it stalled, or closed): another is opened after a pause, without waiting for a close
    // event a half-open socket may never deliver.
    const abandon = () => {
      cancelKeepalive?.();
      if (this.warm !== socket) return;
      this.warm = undefined;
      socket.close();
      if (this.control === control.socket) this.retryWarm();
    };
    const heartbeat = () => {
      if (this.warm !== socket) return;
      if (this.clock.now() - lastHeard >= 30_000) { abandon(); return; }
      if (proofAnswered) socket.send('{"type":"ping"}');
      cancelKeepalive = this.clock.setTimeout(heartbeat, 10_000);
    };
    cancelKeepalive = this.clock.setTimeout(heartbeat, 10_000);
    socket.onmessage = socketHandler((event: MessageEvent) => {
      if (this.warm !== socket) return;
      lastHeard = this.clock.now();
      if (!proofAnswered) {
        proofAnswered = this.prove(socket, event.data, "warm", control.generation);
        return;
      }
      if (event.data === '{"type":"pong"}') return;
      const id = boundConnection(event.data);
      if (!id) { socket.close(); return; }
      cancelKeepalive?.();
      this.warm = undefined;
      this.warmAttempts = 0;
      if (this.hasRoom(id)) this.serveData(id, socket, true);
      else socket.close();
      this.openWarm();
    }, abandon);
    socket.onerror = socketHandler(abandon, abandon);
    socket.onclose = socketHandler(abandon, abandon);
  }

  private retryWarm(): void {
    if (this.stopped || this.cancelWarmRetry) return;
    const delay = Math.round(Math.min(++this.warmAttempts, 30) * 1000 * (0.8 + (this.options.random ?? Math.random)() * 0.4));
    this.cancelWarmRetry = this.clock.setTimeout(() => { this.cancelWarmRetry = undefined; this.openWarm(); }, delay);
  }

  private endWarm(): void {
    this.cancelWarmRetry?.();
    this.cancelWarmRetry = undefined;
    this.warmControl = undefined;
    this.warmAttempts = 0;
    const warm = this.warm;
    this.warm = undefined;
    warm?.close();
  }

  private serveData(id: string, socket: WebSocket, proven: boolean): void {
    // Runs until the client signs in or pairs, not just until the protected channel opens.
    const carried = this.options.onTraffic;
    const transport: Transport = {
      onmessage: null, onclose: null, onerror: null,
      send: (data) => { socket.send(data); carried?.("sent", frameBytes(data)); },
      close: (code, reason) => socket.close(code, reason),
    };
    const retire = (code?: number, reason = "Relay data connection retired"): void =>
      retireCarrier(transport, (closeCode, closeReason) => { if (closeCode === undefined) socket.close(); else socket.close(closeCode, closeReason); }, code, reason);
    const deadline = () => {
      if (entry.session?.verifying) entry.cancelTimeout = this.clock.setTimeout(() => retire(), SIGN_IN_GRACE_MS);
      else retire();
    };
    const entry: DataConnection = { socket, retire, cancelTimeout: this.clock.setTimeout(deadline, 15_000) };
    this.data.set(id, entry);
    // The relay refuses a client outright once 8 are answered, before this PC hears of it, so a room full
    // of clients that never sign in would turn everyone away. Keep a place free: the oldest client not
    // signed in gives way to a new one. A signed-in session is never evicted.
    if (this.data.size >= MAX_SESSIONS) {
      const oldest = [...this.data].find(([other, candidate]) => other !== id && !candidate.deviceId && !candidate.stays);
      if (oldest) {
        this.data.delete(oldest[0]);
        oldest[1].retire();
      }
    }
    let proofAnswered = proven;
    const failed = () => retire(1011, "Relay data connection failed");
    socket.onmessage = socketHandler((event: MessageEvent) => {
      if (!proofAnswered) {
        proofAnswered = this.prove(socket, event.data, "data", id);
        return;
      }
      if (event.data === '{"type":"pong"}') return;
      if (typeof event.data === "string" || event.data instanceof ArrayBuffer) {
        carried?.("received", frameBytes(event.data));
        transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== "string" });
      } else retire();
    }, failed);
    // the carrier's owner hears the error first and retires it, its keys zeroed, before the socket is asked to close
    socket.onerror = socketHandler(failed, failed);
    socket.onclose = socketHandler((event: CloseEvent) => {
      entry.cancelTimeout();
      entry.cancelKeepalive?.();
      entry.chrome?.ends();
      // it has gone without a word: nobody has taken its key over
      if (!entry.session) resumeKey?.fill(0);
      // a session held for a resume keeps its place: it is released when the session ends (onClose below)
      transport.onclose?.(event.code, event.reason);
      if (this.data.get(id) === entry) this.data.delete(id);
    }, failed);
    const heartbeat = () => {
      if (this.stopped || this.data.get(id) !== entry) return;
      if (proofAnswered) socket.send('{"type":"ping"}');
      entry.cancelKeepalive = this.clock.setTimeout(heartbeat, 10_000);
    };
    if (proven) entry.cancelKeepalive = this.clock.setTimeout(heartbeat, 10_000);
    else socket.onopen = socketHandler(() => { entry.cancelKeepalive = this.clock.setTimeout(heartbeat, 10_000); }, failed);
    let resumeKey: Uint8Array | undefined;
    /** The channel of this carrier's handshake once open: an error retires it, which zeroes its keys, before the socket closes. */
    let secure: SecureChannel | undefined;
    const table = this.options.resumeTable;
    void openDaemonCarrier(transport, {
      daemonKeyPair: {
        publicKey: importPublicKey(this.options.identity.public_key),
        secretKey: importSecretKey(this.options.identity.secret_key),
      },
      ...(this.options.suites ? { suites: this.options.suites } : {}),
      events: {
        onmessage: (data) => {
          if (this.stopped) return;
          if (entry.chrome) entry.chrome.hears(data);
          else if (entry.session) entry.session.receive(data);
          else entry.begins?.(data);
        },
        onerror: (error) => secure?.close(...retiredClose(error, 1011, "Relay data connection failed")),
      },
      ...table ? {
        onResumeKey: (key: Uint8Array) => { resumeKey = key; },
        // a resumed carrier adopts the session it names: it holds that session's place, never a new one
        onResume: (text: string) => table.request(text, transport, {
          accepted: (deviceId) => {
            if (this.data.get(id) !== entry) return;
            entry.cancelTimeout();
            entry.deviceId = deviceId;
          },
          // confirmed here: the session is carried by this relay from now on, counted and named on it
          adopted: (session) => {
            session.carriedBy(this.owned);
            this.signedIn.moved(session.mux, "relay", this.options.relay);
            // stopped meanwhile: it ends once its proof's write has installed the carrier or held it again, never mid-way
            if (this.stopped) queueMicrotask(() => void session.shutdown("Relay stopped"));
          },
        }),
      } : {},
    }).then((channel) => {
      if (channel === null) return;
      if (this.stopped || this.data.get(id) !== entry || !channel.isOpen()) { resumeKey?.fill(0); channel.close(); return; }
      secure = channel;
      const sits = (): RelaySession => new RelaySession({
        channel, services: this.options.services, port: this.options.port, serverId: this.options.identity.server_id,
        ...table && resumeKey ? { resumeTable: table, resumeKey } : {},
        onClose: () => entry.release?.(),
        serverVersion: this.options.serverVersion ?? appBuild.version(), minSupportedClient: this.options.minSupportedClient ?? MIN_SUPPORTED_CLIENT_VERSION,
        routingOverhead: 0, maxWireMessageBytes: 64 * 1024,
        onAuthenticated: (deviceId) => this.authenticated(id, entry, deviceId),
        onChosen: () => entry.chosen?.(),
        refuseNewDevice: () => this.refuseNewDevice(id, entry),
        ...(this.options.directCarriers ? { directCarriers: this.options.directCarriers } : {}),
        ...(this.options.relayHints ? { relayHints: this.options.relayHints } : {}),
        websocket: this.options.services.core.socketHandlers,
      });
      entry.begins = (first) => {
        // a device speaks in frames alone
        if (typeof first === "string") {
          entry.chrome = this.options.services.chromes?.talks(channel, () => {
            entry.cancelTimeout();
            entry.stays = true;
          });
          if (entry.chrome) {
            resumeKey?.fill(0);
            return entry.chrome.hears(first);
          }
        }
        entry.session = sits();
        entry.session.carriedBy(this.owned);
        entry.session.receive(first);
      };
    }).catch(() => retire());
  }

  /**
   * Whether this relay refuses new client sessions to this PC now: it enforces passes (relayEnforcesPasses), and the
   * pass it may hold this PC to is a v2 pass that says `new` 0 (packages/protocol/relay-pass.ts). That pass is the latest this PC
   * was given, whether or not it reached the relay yet (a renewal waits its turn, a control socket reconnects): the
   * relay refuses only whom this PC names, so what the PC holds decides, and a relay still holding an older pass
   * refuses nobody by itself. How long the pass counts is its keeper's to say (`honoredPass`), not read from its `exp`
   * against this PC's clock.
   */
  private refusesNewDevices(): boolean {
    if (!relayEnforcesPasses(this.notice, (this.options.now ?? Date.now)())) return false;
    const payload = parseRelayPass((this.options.honoredPass ?? this.options.pass)?.() ?? null)?.payload;
    return payload !== undefined && !relayPassAdmitsNewSessions(payload);
  }

  /**
   * A pairing on this client's session would make a device new to this PC (RelaySession refuseNewDevice). While the
   * relay refuses new sessions, the PC names the client on its control socket and the relay closes it `4403`
   * (apps/relay/README.md, "New sessions"); the PC makes no device either way, and closes the data socket itself should
   * the relay not. Nothing is said before that: a client that only knows the server_id learns nothing of the pass.
   */
  private refuseNewDevice(id: string, entry: DataConnection): boolean {
    if (this.data.get(id) !== entry || !this.refusesNewDevices()) return false;
    if (this.proven && this.proven === this.control) this.proven.send(JSON.stringify({ type: "new_session", connection_id: id }));
    entry.cancelTimeout();
    entry.cancelTimeout = this.clock.setTimeout(() => entry.retire(), NEW_SESSION_CLOSE_MS);
    return true;
  }

  private authenticated(id: string, entry: DataConnection, deviceId: string): void {
    if (this.data.get(id) !== entry) return;
    entry.cancelTimeout();
    entry.deviceId = deviceId;
    const session = entry.session;
    const line = session ? { route: "relay" as const, relay: this.options.relay, since: Date.now(), mux: session.mux, suspended: () => session.suspended } : undefined;
    const admission = this.signedIn.candidate(deviceId, () => session?.close("resource_exhausted"), line);
    entry.release = admission.release;
    entry.chosen = admission.chosen;
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.stopWake();
    this.cancelRetry?.();
    const control = this.detachControl();
    // decided before anything is closed or awaited: every session last carried by this relay ends, held or live
    const ending = [...this.owned].map((session) => session.shutdown("Relay stopped"));
    // their last stream data, then their GOAWAY, drain on their live carriers; then every connection goes. Each session
    // gives its own place back as it ends
    await Promise.all(ending);
    for (const entry of this.data.values()) {
      entry.cancelTimeout();
      entry.cancelKeepalive?.();
      entry.retire();
    }
    control?.close();
    this.data.clear();
  }
}
