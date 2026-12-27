import type { ClientMessage, ClientRole, ServerFeature, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import type { WriteStamp } from "../../../../packages/protocol/input-ledger.ts";
import type { HopMarks } from "../../../../packages/protocol/hop-marks.ts";
import type { CarrierNotice, ConnectionState } from "./connectionState.ts";
import type { ConnectionTrace } from "./connectionTrace.ts";
import type { Transport } from "../../../../next/bridge/lib/transport.ts";
import type { OvisChannel } from "../../../../packages/sdk/channel.ts";
import type { SubmitResult } from "./ws.ts";

/**
 * Liveness (feature "ping"): a socket can read OPEN while its TCP path is gone (a phone moved from
 * Wi-Fi to cellular, a NAT entry expired while it slept) and no close event comes for minutes. The
 * client pings when the page comes back, the network changes, or nothing arrived for
 * IDLE_PROBE_MS while the page is visible (checked every IDLE_CHECK_MS). Only the pong of a ping in
 * flight answers it: a frame buffered before the sleep proves nothing. With no pong by
 * PROBE_TIMEOUT_MS it pings once more, and drops the socket when that one is not answered either;
 * each probe that ends in a drop doubles the next one's deadline up to PROBE_TIMEOUT_MAX_MS, so a
 * slow link (a relayed tailnet, a remote PC) is not dropped over and over. A deadline that fires
 * PROBE_OVERDUE_MS late was frozen with the page, not waiting: the probe starts over.
 *
 * A page that comes back from a freeze (a locked phone: its timers stood still FROZEN_MIN_MS or longer, and most of the
 * time it was hidden) likely holds a dead socket, and a person waits for it: each of the two pings gets only
 * WAKE_PROBE_RTTS of the link's round trips, at least WAKE_PROBE_MIN_MS, as a relay's carrier does (next/bridge/lib/relay/transport.ts).
 * A hidden tab whose timers run, once a minute at worst, is asked as at any other time.
 */
export const PROBE_TIMEOUT_MS = 3_000;
export const PROBE_TIMEOUT_MAX_MS = 12_000;
export const PROBE_OVERDUE_MS = 2_000;
const WAKE_PROBE_MIN_MS = 1_000;
const WAKE_PROBE_RTTS = 4;
const FROZEN_MIN_MS = 15_000;
export const IDLE_PROBE_MS = 20_000;
export const IDLE_CHECK_MS = 5_000;

export type Handler = (message: ServerMessage) => void;

export interface AttachState {
  cols: number;
  rows: number;
  keepSize: boolean;
  releaseSizeOwed: boolean;
  windowsFit: boolean;
  fitOffered?: boolean;
  pendingKeptFit?: boolean;
  /** an attach that leaves the size alone (keep_size, or as an observer): the server announces the grid in a pane-geometry frame first */
  announcementOwed: boolean;
}

/**
 * The state of one HerdrSocket, across its connections: the socket owns it (HerdrSocket.conn) and hands it, with
 * its ports, to the parts that read and write it (wsDispatch.ts, wsSubmit.ts, wsInput.ts). Nothing else keeps a copy.
 */
export class SocketState {
  socket: OvisChannel | null = null;
  readonly handlers = new Set<Handler>();
  readonly disconnectHandlers = new Set<() => void>();
  readonly carrierHandlers = new Set<(notice: CarrierNotice) => void>();
  readonly carrierLostHandlers = new Set<() => void>();
  readonly readinessHandlers = new Set<() => void>();
  readonly beforeReplayHandlers = new Set<() => void>();
  readonly resizeSentHandlers = new Set<(paneId: string, cols: number, rows: number) => void>();
  featuresKnown = false;
  /** what the last feature list said of the account release, kept across reconnects (accountReleaseWithdrawn) */
  accountOpensAllSaid: boolean | null = null;
  /** `terminal-history` from this connection's latest features frame (trusted or not) or snapshot: it says how to draw, not what to send */
  terminalHistory = false;
  readonly outputSeen = new Set<string>();
  /**
   * per pane, its output stream (`flow.stream_id`) on this connection: the offset it reached, its zstd decoder once
   * compressed output began, and whether the page let the pane go (that stream's late output has nowhere to go)
   */
  readonly zstdStreams = new Map<string, { stream: string; offset: number; next?: (base64: string, bytes: number) => Uint8Array; retired?: true }>();
  readonly inputReady = new Set<string>();
  readonly leaseChanges = new Map<string, number>();
  /** per pane, how often this page let its terminal go or lost it, to someone else or to its end: a message that waits for the terminal does not outlive one */
  readonly inputLosses = new Map<string, number>();
  private inputWaiters = Promise.withResolvers<void>();
  roleChanges = 0;
  readonly attached = new Map<string, AttachState>();
  readonly announcements = new WeakSet<ServerMessage>();
  readonly watched = new Map<string, { cols: number; rows: number }>();
  /**
   * Per pane, the server views this connection ended or replaced (an unwatch, a watch over a running
   * one) whose own end can still be on its way: each may have ended before the server read the
   * frame. `fence` is a ping sent after the last of them: its pong (or a later one) proves every such
   * end has arrived, and any end after it is the current view's own.
   */
  readonly superseded = new Map<string, { ends: number; fence: number | null }>();
  /**
   * Per pane, typing sent on this connection that no pong has confirmed yet, in the order sent (see
   * awaitReceipt): `fence` is the id of the first ping sent after it, whose pong (or a later one) proves
   * the server read it. `id`: sent with its input to a bridge listing "input-receipt" (named keys: "keys-receipt"),
   * whose input-result alone confirms it (a pong only proves the bridge read it, not that the pane took it).
   * `text`: what was typed; named keys have none, so nothing of them is held for review when the connection ends.
   */
  readonly unconfirmed = new Map<string, { text?: string; fence: number; id?: number }[]>();
  /** per pane, keys sent as a password and not confirmed yet, nothing of them kept: as `unconfirmed`, an `id` waits for its input-result, a `fence` alone for a pong */
  readonly unconfirmedSecrets = new Map<string, { fence: number; id?: number }[]>();
  /** per pane, how many of those connections ended with, until the pane's terminal says one may not have arrived, with the herdr that pane belonged to (as lostInput) */
  readonly lostSecrets = new Map<string, { lifetime: string | undefined | null; count: number }>();
  /** Each accepted action the lists above do not hold, from acceptance until confirmed or abandoned (DESIGN 2.5): a submit, pending action or insert until its outcome, its waits included */
  readonly actions = new Set<object>();
  nextInput = 1;
  inputFence: number | null = null;
  /**
   * per pane, the typing connections ended with unconfirmed, until the pane's terminal takes it, with the herdr
   * that pane belonged to (`lifetime`, null when unproven): pane IDs are given out again by a replaced herdr
   */
  readonly lostInput = new Map<string, { lifetime: string | undefined | null; typed: string[] }>();
  /** the herdr this connection proved by a trusted features frame or its snapshot (`herdr_lifetime`); null until then */
  lifetime: string | undefined | null = null;
  readonly conversationWanted = new Set<string>();
  retries = 0;
  /** When this connection opened; a brief open must not restart a flapping connection's retries. */
  openedAt: number | null = null;
  lostAt: number | null = null;
  reconnectTimer: number | null = null;
  connectTimer: number | null = null;
  connectTimeouts = 0;
  routeWatch: { readonly transport: Transport; readonly stop: () => void } | null = null;
  endedEarly = new WeakSet<OvisChannel>();
  disposed = false;
  wakeListening = false;
  connectionState: ConnectionState = "idle";
  lastFrameAt = 0;
  probeTimer: number | null = null;
  /**
   * a probe the page hid before its pong: its deadline is stopped (it must not run out while the
   * page is frozen), but it is not answered, so input stays refused and submits keep waiting; the
   * page coming back pings again
   */
  probePaused = false;
  readonly probeIds = new Set<number>();
  /** monotonic timestamp (performance.now) when each ping id left, for smoothed RTT estimation */
  readonly pingSentAt = new Map<number, number>();
  /** smoothed round-trip time in milliseconds (EWMA 7/8 + 1/8) from ping/pong samples */
  srttMs: number | undefined = undefined;
  probeDone: Promise<void> = Promise.resolve();
  markProbeDone: () => void = () => {};
  /** the key clock's tick when this connection's link was last confirmed up; null while it is not (see markTyped) */
  linkUpAt: number | null = null;
  /** increments on every link loss or recovery so unready-retain diagnostics reset even between readiness polls */
  linkChanges = 0;
  /** the current network loss was noted (noteNetwork); the network coming back or the link confirmed opens the next */
  lossNoted = false;
  /**
   * a pong answered while the browser said it was offline: a WebView can say so all along on a working network (a Galaxy
   * Z Flip6's did), so that pong confirms the link, and the flag staying false notes no further loss until it turns
   */
  answeredOffline = false;
  probeDrops = 0;
  pathLost = false;
  pingKnown = false;
  idleTimer: number | null = null;
  nextPing = 1;
  mode: ClientRole = "interact";
  /** the role the PC last had from this connection, sent or acknowledged: a resume sends the role only when it differs */
  hostMode: ClientRole | null = null;
  /** the pane frames send() kept while the stream read CLOSING (its relay carrier down), for the PC if that stream resumes */
  readonly unsent: ClientMessage[] = [];
  presence: boolean | null = null;
  stopped = false;
  stoppedHidden = false;
  pageHidden = false;
  /** when the page was hidden, when its timers last ran, and the longest they stood still since */
  private hiddenAt = 0;
  private ranAt = 0;
  private stoodStill = 0;
  /** the page was frozen under this socket, and no probe was answered since */
  thawed = false;
  left = false;
  shownAt = 0;
  features = new Set<ServerFeature>();
  /** the forwarding PCs' marks for `input-ledger` and `typing-lease` in the bridge's last word on its features (hop-marks.ts) */
  hopMarks: HopMarks = {};
  /** per pane, the stamp of its last output frame: absent before one, and after a frame without a stamp */
  readonly paneWrites = new Map<string, WriteStamp>();
  featuresSeen: Promise<void> = Promise.resolve();
  markFeatures: () => void = () => {};
  /** whether a `features` frame may say what this connection's bridge takes before its snapshot; see trustFeatures */
  featuresTrusted: (frame: Extract<ServerMessage, { type: "features" }>) => boolean = () => false;
  nextSubmit = 1;
  readonly submits = new Map<number, (result: SubmitResult) => void>();
  /** Receipts match the operation and captured target on this connection, never an ID alone. */
  readonly requests = new Map<number, { type: "submit" | "pending-action" | "secret" | "insert"; paneId: string; queued?: boolean; pendingId?: string }>();
  connectionEpoch = 0;
  missedSnapshot: number | null = null;
  checkingSnapshot = false;
  probeRefusalRecorded = false;

  noteHidden(): void {
    if (this.pageHidden) return;
    this.pageHidden = true;
    this.hiddenAt = Date.now();
    this.watchFreeze();
  }

  /** From now on a gap between two noteRunning() is a freeze of the page: one before a socket opened was not under it. */
  watchFreeze(): void {
    this.ranAt = Date.now();
    this.stoodStill = 0;
  }

  /** Settles at the next change of what a message waiting for a pane's terminal goes by (wsSubmit.ts, untilInput). */
  get inputChange(): Promise<void> { return this.inputWaiters.promise; }

  noteInputChange(): void {
    const { resolve } = this.inputWaiters;
    this.inputWaiters = Promise.withResolvers<void>();
    resolve();
  }

  /** The counts behind HerdrSocket.inputLease. */
  inputLease(paneId: string): string {
    return `${this.connectionEpoch}:${this.roleChanges}:${this.leaseChanges.get(paneId) ?? 0}`;
  }

  changeLease(paneId: string): void {
    this.leaseChanges.set(paneId, (this.leaseChanges.get(paneId) ?? 0) + 1);
    this.noteInputChange();
  }

  /** A page that only watches lets every terminal go, also when it takes them back. */
  changeRole(mode: ClientRole): void {
    this.mode = mode;
    this.roleChanges += 1;
    if (mode === "observe") for (const paneId of this.attached.keys()) this.loseInput(paneId);
    this.noteInputChange();
  }

  loseInput(paneId: string): void {
    this.inputLosses.set(paneId, (this.inputLosses.get(paneId) ?? 0) + 1);
    this.noteInputChange();
  }

  noteRunning(): void {
    const now = Date.now();
    this.stoodStill = Math.max(this.stoodStill, now - this.ranAt);
    this.ranAt = now;
  }

  /** `mayBeDead`: an open connection that nothing else asks as the page comes back. */
  noteShown(mayBeDead: boolean): void {
    if (!this.pageHidden) return;
    this.noteRunning();
    this.pageHidden = false;
    this.shownAt = Date.now();
    if (mayBeDead && this.stoodStill >= FROZEN_MIN_MS && this.stoodStill * 2 >= this.shownAt - this.hiddenAt) this.thawed = true;
  }

  noteProbeDrop(): void {
    // a socket lost to a freeze says nothing of how slow the link is
    if (!this.thawed) this.probeDrops += 1;
  }

  probeDeadline(): number {
    if (this.thawed) return Math.min(PROBE_TIMEOUT_MS, Math.max(WAKE_PROBE_MIN_MS, WAKE_PROBE_RTTS * (this.srttMs ?? 0)));
    return Math.min(PROBE_TIMEOUT_MAX_MS, PROBE_TIMEOUT_MS * 2 ** this.probeDrops);
  }
}

/** What those parts ask of the socket itself: its live getters and the methods that stay on the class (spies bind there). */
export interface SocketPorts {
  readonly trace: ConnectionTrace;
  connected(): boolean;
  probing(): boolean;
  rawSend(message: ClientMessage): void;
  /** a frame that sets what the PC holds for a pane, never input: kept for a resume while the relay carrier is down (HerdrSocket.send) */
  send(message: ClientMessage): boolean;
  emit(message: ServerMessage): void;
  inputLease(paneId: string): string;
  accountOpensAll(): boolean;
  endProbe(answered?: boolean): void;
  probe(): void;
  probeSettled(socket: OvisChannel): Promise<boolean>;
  attach(paneId: string, cols: number, rows: number, keepSize?: boolean, windowsFit?: boolean): void;
  takesKey(paneId: string, typedAt?: number): boolean;
  canQueueMessages(): boolean;
  canHoldMessages(): boolean;
  sendInput(paneId: string, text: string, stop?: boolean, automatic?: boolean, secret?: boolean, typedAt?: number): boolean;
}
