import type { ClientMessage, ClientRole, PendingMessage, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { newReceiptId, receiptResumeId } from "./receiptResume.ts";
import { TaskReceipts } from "./taskReceipts.ts";
import { ACCOUNT_OPENS_ALL_CAPABILITY } from "../../../../packages/protocol/account-devices-api.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../../../../packages/protocol/terminal-flow.ts";
import { TERMINAL_ZSTD } from "../../../../packages/protocol/terminal-zstd.ts";
import type { QueueAgent } from "../../../../packages/protocol/submit.ts";
import type { WriteStamp } from "../../../../packages/protocol/input-ledger.ts";
import type { LeaseClientFrame } from "../../../../packages/protocol/typing-lease.ts";
import { reaches, type VouchedFeature } from "../../../../packages/protocol/hop-marks.ts";
import { forwardersTo } from "./relay/otherPcs.ts";
import { ConnectionTrace } from "./connectionTrace.ts";
import { OvisChannel } from "../../../../packages/sdk/channel.ts";
import { abandonNativeReads, getTransport, type Transport } from "./transport.ts";
import { backoffDelay, type CarrierNotice, type ConnectionState } from "./connectionState.ts";
import { defaultUrl, deviceLocal } from "./socketUrl.ts";
import { dispatchFrame, type Link, type TerminalFrame } from "./wsDispatch.ts";
import * as wsInput from "./wsInput.ts";
import { IDLE_CHECK_MS, IDLE_PROBE_MS, PROBE_OVERDUE_MS, SocketState, type AttachState, type Handler, type SocketPorts } from "./wsState.ts";
import * as wsSubmit from "./wsSubmit.ts";

export { backoffDelay, type CarrierNotice, type ConnectionState } from "./connectionState.ts";

export interface SubmitSelection {
  openCode?: boolean;
  expectedTarget: string | undefined;
  current: () => boolean;
}
export type SubmitDelivery = "immediate" | "queue" | "hold" | { queueAgent: QueueAgent };
export type SubmitResult = { ok: true; pending?: PendingMessage; unconfirmed?: true; replayed?: true; typedNow?: true; sendingAt?: string } | { ok: false; code: string; message: string; draft?: string; box?: string };

/**
 * A connect attempt that has neither opened nor failed by now is given up and retried: a phone
 * that wakes on a dead network (or a tunnel that drops the handshake) can leave a socket in
 * CONNECTING for minutes, and nothing else would ever start a new attempt. Each attempt given up
 * doubles the next one's deadline up to CONNECT_TIMEOUT_MAX_MS, so a slow path that does work (a
 * remote PC, where the server waits up to 15s for the machine relay before it upgrades; a slow
 * cellular or tunnel handshake) still connects; an attempt that opens starts it over.
 */
const CONNECT_TIMEOUT_MS = 8_000;
const CONNECT_TIMEOUT_MAX_MS = 30_000;
/** A completed handshake alone is not recovery: short-lived opens must keep the retry backoff. */
const STABLE_CONNECTION_MS = 10_000;
/**
 * How long a submit that ended with no answer waits for the PC's word on it (recovered): a reconnect and its first
 * frames on a link that just dropped. Past it the send is reported unconfirmed, as it was before receipts.
 */
const TASK_RECEIPT_WAIT_MS = 15_000;
/**
 * How long after a page is shown again a 4008 still counts as the hidden page's. A frozen page
 * reads the close only after it resumes, and the server's 2 s stall clock can still run out while
 * the page works through the output it held back.
 */
const SHOWN_GRACE_MS = 5_000;
/** Accumulated unacked bytes before a coalesced `pty-ack` flushes immediately (well below OUTPUT_HIGH_BYTES = 256 KiB). */
export const PTY_ACK_BATCH_BYTES = 32 * 1024;
/** Quiet timer before a coalesced `pty-ack` flushes (well below OUTPUT_STALL_MS = 2000 ms). */
export const PTY_ACK_QUIET_MS = 150;
/**
 * The most pane frames a stream keeps while its relay carrier is down (HerdrSocket.send): sizes and views of a pane
 * replace their own, so only what the user does fills it, and a resume sends it far inside the relay socket's limits.
 */
const UNSENT_LIMIT = 256;
const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const SOCKET_CLOSING = 2;
const SOCKET_CLOSED = 3;

/**
 * One clock for every key and every connection's link: a key carries the tick it was captured at (markTyped), a
 * connection the tick its link was last confirmed up at (linkUpAt). A key reaches a pane only over a link confirmed
 * before the key was captured and not lost since (HerdrSocket.takesKey).
 */
let keyClock = 0;
const linkWatchers = new Set<HerdrSocket>();

/**
 * The tick of a key captured now: typed into a terminal, or caught for a terminal that does not exist yet. A network
 * the browser reports gone is counted as lost on every connection first, as its `offline` event may come later.
 */
export function markTyped(): number {
  for (const socket of linkWatchers) socket.noteNetwork();
  return ++keyClock;
}


/** the frames that put bytes into a pane's pty, which typing drawn ahead of its echo counts (inputCount) */
const INPUT_FRAMES: ReadonlySet<ClientMessage["type"]> = new Set(["input", "keys", "submit", "insert", "secret", "pending-action"]);

/** Where among `frames` the pane's view was last started or ended, or -1. */
function lastView(frames: readonly ClientMessage[], paneId: string): number {
  for (let index = frames.length - 1; index >= 0; index--) {
    const frame = frames[index]!;
    if ((frame.type === "watch" || frame.type === "unwatch") && frame.pane_id === paneId) return index;
  }
  return -1;
}

/**
 * Two policies live here:
 * - The connection's role survives reconnects: an observe connection re-sends its
 *   role before the attach replay, so a reconnecting phone still cannot resize or
 *   type into the operator's pty.
 * - Terminal input is NEVER queued while disconnected (a command typed into a dead
 *   socket must not fire later, unannounced); PaneTerminal keeps it as a draft the
 *   user reviews instead. Control frames (attach/resize/role) replay as before.
 */
export class HerdrSocket {
  private readonly conn = new SocketState();
  private readonly ports: SocketPorts;
  private readonly url: string;
  private readonly tasks = new TaskReceipts();
  private readonly pendingAcks = new Map<string, {
    readonly connection: OvisChannel;
    readonly subscription: AttachState;
    readonly streamId: string;
    lastSentOffset: number;
    pendingOffset: number;
    timer: number | null;
  }>();
  /** keys queued before the network went (an attach's resume, a new tab's catch) are held even when none is typed during it */
  private readonly onOffline = (): void => { this.conn.answeredOffline = false; this.noteNetwork(); };
  private readonly onWake = (event?: Event): void => {
    if (event?.type === "pageshow") { this.conn.left = false; this.trace.record("pageshow"); }
    if (event?.type === "online") { this.trace.record("online"); this.conn.lossNoted = false; }
    if (event?.type === "visibilitychange") this.trace.record(document.visibilityState === "hidden" ? "hidden" : "visible");
    // a page on its way into the back/forward cache connects again only when it is shown
    if (this.conn.left) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      this.conn.noteHidden();
      // Flush any coalesced pty-ack before the page can freeze so the host does not wait on a hidden timer.
      this.flushOutputAck();
      // a deadline must not run out while the page is frozen, and a probe cut short is not an
      // answer: it pauses, and the page coming back asks again
      this.pauseProbe();
      return;
    }
    // a relay's carrier is asked by its own transport as the page comes back
    this.conn.noteShown(this.connected && this.carrier.kind === "native");
    this.wake();
  };
  /**
   * A page navigated away from can be kept whole in the browser's back/forward cache, its socket
   * still open: the server would go on delivering this connection's queued messages into a page
   * nobody sees, while the page that replaced it shows them as not confirmed. Leaving ends the
   * connection for real, so the disconnect handlers run and the server drops its pending input.
   * No retry is armed and nothing connects until the page comes back (pageshow), not an `online`
   * event nor a pane's attach in the moment before the page freezes. The page counts as put away,
   * so an output stop (4008) that arrives late is attached again once it is back in use.
   */
  private readonly onLeave = (): void => {
    if (this.conn.disposed) return;
    this.trace.record("pagehide", { pending: this.conn.submits.size }, true);
    this.conn.left = true;
    this.conn.pageHidden = true;
    if (this.conn.reconnectTimer !== null) window.clearTimeout(this.conn.reconnectTimer);
    this.conn.reconnectTimer = null;
    const socket = this.conn.socket;
    if (!socket) return;
    this.clearPendingAcks(true);
    this.endConnection();
    // its close event must not schedule a reconnect behind the page; a late 4008 still stops output
    this.conn.endedEarly.add(socket);
    socket.close();
    this.conn.connectionState = "waiting";
  };

  private readonly trace: ConnectionTrace;

  get snapshotFailed(): boolean { return this.conn.missedSnapshot !== null; }

  /** A press checks herdr first, then reopens only the failed terminal stream, never its relay carrier. */
  async retrySnapshot(check: () => Promise<unknown>): Promise<void> {
    const socket = this.conn.socket;
    if (!socket || !this.connected || this.conn.missedSnapshot !== this.conn.connectionEpoch || this.conn.checkingSnapshot) return;
    this.conn.checkingSnapshot = true;
    try {
      await check();
      if (this.conn.socket !== socket || this.conn.missedSnapshot !== this.conn.connectionEpoch) return;
      socket.close();
      this.connect();
    } finally { this.conn.checkingSnapshot = false; }
  }

  constructor(url: string = defaultUrl()) {
    this.url = url;
    linkWatchers.add(this);
    this.trace = new ConnectionTrace(url, () => ({
      connection: this.conn.connectionEpoch, socket_state: this.conn.socket?.readyState ?? null,
      visibility: typeof document === "undefined" ? "unknown" : document.visibilityState === "hidden" ? "hidden" : "visible",
      online: typeof navigator === "undefined" || typeof navigator.onLine !== "boolean" ? null : navigator.onLine,
    }));
    this.ports = {
      trace: this.trace,
      connected: () => this.connected,
      probing: () => this.probing,
      rawSend: (message) => this.rawSend(message),
      send: (message) => this.send(message),
      emit: (message) => this.emit(message),
      changeLease: (paneId) => this.changeLease(paneId),
      inputLease: (paneId) => this.inputLease(paneId),
      accountOpensAll: () => this.accountOpensAll(),
      endProbe: (answered) => this.endProbe(answered),
      probe: () => this.probe(),
      probeSettled: (socket) => this.probeSettled(socket),
      attach: (paneId, cols, rows, keepSize, windowsFit) => this.attach(paneId, cols, rows, keepSize, windowsFit),
      takesKey: (paneId, typedAt) => this.takesKey(paneId, typedAt),
      canQueueMessages: () => this.canQueueMessages(),
      canHoldMessages: () => this.canHoldMessages(),
      sendInput: (paneId, text, stop, automatic, secret, typedAt) => this.sendInput(paneId, text, stop, automatic, secret, typedAt),
    };
  }

  get lostSince(): number | null {
    return this.conn.lostAt;
  }

  get connected(): boolean {
    return this.conn.socket?.readyState === SOCKET_OPEN;
  }

  /**
   * What a wait on the pane's input saw: this connection, its role and the pane's readiness, each
   * counted at every change. Something that waited (a clipboard read) compares it before it writes:
   * a readiness or a role that went and came back meanwhile, or a reconnect, is another lease.
   */
  inputLease(paneId: string): string {
    return `${this.conn.connectionEpoch}:${this.conn.roleChanges}:${this.conn.leaseChanges.get(paneId) ?? 0}`;
  }

  /** Identifies the current readiness and link stretch for `paneId`; advances on attach, readiness, role, connection, or link cycles. */
  inputStretch(paneId: string): string {
    return `${this.inputLease(paneId)}:${this.conn.linkChanges}`;
  }

  private changeLease(paneId: string): void {
    this.conn.leaseChanges.set(paneId, (this.conn.leaseChanges.get(paneId) ?? 0) + 1);
  }

  get state(): ConnectionState {
    return this.conn.connectionState;
  }

  get outputStopped(): boolean {
    return this.conn.stopped;
  }

  /**
   * The output stopped while the page was hidden or within SHOWN_GRACE_MS of being shown again: a
   * frozen page sent no ACKs, so the device was put away rather than too slow. The page attaches
   * again once when it is back in use; a stop while it stays in use is final (no reconnect loop).
   */
  get stoppedWhileHidden(): boolean {
    return this.conn.stopped && this.conn.stoppedHidden;
  }

  connect(): void {
    if (this.conn.disposed || this.conn.left) return;
    this.listenForWake();
    if (this.conn.socket && (this.conn.socket.readyState === SOCKET_OPEN || this.conn.socket.readyState === SOCKET_CONNECTING)) {
      return;
    }
    // A socket still CLOSING (or CLOSED before its close event ran) is replaced: end it first, so its
    // probe, its waiting submits and the disconnect handlers settle now rather than never (its
    // close event would find it replaced). A late 4008 from it still stops output.
    const previous = this.conn.socket;
    if (previous) {
      this.endConnection();
      this.conn.endedEarly.add(previous);
    }
    // a backoff retry still waiting would only open a second attempt later, past whatever ends this one
    if (this.conn.reconnectTimer !== null) window.clearTimeout(this.conn.reconnectTimer);
    this.conn.reconnectTimer = null;
    const page = getTransport();
    const target = new URL(this.url);
    target.searchParams.set("receipt_resume_id", receiptResumeId());
    this.watchRoute(page.carrierFor?.(target.href) ?? page);
    const socket = new OvisChannel(page, target.href);
    const epoch = ++this.conn.connectionEpoch;
    const started = Date.now();
    this.conn.socket = socket;
    this.conn.connectionState = "connecting";
    this.trace.record("connect", { attempt: this.conn.retries });
    this.conn.features = new Set();
    this.conn.hopMarks = {};
    this.conn.paneWrites.clear();
    this.conn.inputReady.clear();
    this.conn.outputSeen.clear();
    this.conn.zstdStreams.clear();
    this.conn.featuresKnown = false;
    this.conn.lifetime = null;
    this.conn.terminalHistory = false;
    this.conn.featuresSeen = new Promise((resolve) => { this.conn.markFeatures = resolve; });
    this.clearConnectTimer();
    this.conn.connectTimer = window.setTimeout(() => {
      this.conn.connectTimer = null;
      if (this.conn.socket !== socket || socket.readyState !== SOCKET_CONNECTING) return;
      this.trace.record("connect_timeout", { elapsed_ms: Date.now() - started, attempt: this.conn.connectTimeouts }, true);
      this.conn.connectTimeouts += 1;
      socket.close();
      // the close event of an attempt that never opened may come late or not at all: end it here
      this.closed(socket, 1006);
    }, Math.min(CONNECT_TIMEOUT_MAX_MS, CONNECT_TIMEOUT_MS * 2 ** this.conn.connectTimeouts));

    const opened = () => {
      if (this.conn.socket !== socket) return;
      this.clearConnectTimer();
      this.conn.connectTimeouts = 0;
      this.conn.connectionState = "open";
      this.trace.record("open", { elapsed_ms: Date.now() - started });
      this.conn.openedAt = Date.now();
      this.conn.lostAt = null;
      this.conn.lastFrameAt = this.conn.openedAt;
      this.watchIdle(socket);
      this.confirmLink();
      // the path is back: reads sent on the lost one would hold the browser's connections to the server
      if (this.conn.pathLost) {
        this.conn.pathLost = false;
        abandonNativeReads(new URL(this.url, "http://localhost").searchParams.get("machine_id") ?? "local");
      }
      // always send the role, never only when non-default: a user can flip the role
      // while disconnected (setMode stores it without sending), so without this frame
      // the reconnect would leave the server on the stale role and no ack would ever
      // arrive - the UI would stay stuck in the old role while the header pill lies.
      // A new stream holds the PC's own role until then: one its carrier took before it left goes at the resume.
      this.conn.hostMode = null;
      this.sendRole();
      this.conn.superseded.clear();
      if (this.conn.presence !== null) this.rawSend({ type: "presence", active: this.conn.presence });
      for (const handler of this.conn.beforeReplayHandlers) handler();
      for (const [paneId, state] of this.conn.attached) {
        state.releaseSizeOwed = !state.keepSize;
        state.announcementOwed = state.keepSize || this.conn.mode === "observe";
        delete state.fitOffered;
        // Only the old connection could have ignored that resize. This attach already carries the current size intent.
        delete state.pendingKeptFit;
        // kept for the resume when the relay carrier went before this open was handled (send)
        this.send({ type: "attach", pane_id: paneId, cols: state.cols, rows: state.rows, flow_control: "ack", compress: TERMINAL_ZSTD, ...(state.windowsFit ? { windows_fit: true } : {}), receipt_resume_id: receiptResumeId(), ...(state.keepSize ? { keep_size: true } : {}) });
      }
    };

    const closed = (code: number) => {
      this.trace.record("close", { code, pending: this.conn.submits.size, connection: epoch, socket_state: socket.readyState }, code !== 1000 && code !== 1001);
      if (this.conn.endedEarly.has(socket)) {
        this.conn.endedEarly.delete(socket);
        if (code === OUTPUT_STALLED_CLOSE_CODE && !this.conn.disposed) {
          if (this.conn.reconnectTimer !== null) window.clearTimeout(this.conn.reconnectTimer);
          this.conn.reconnectTimer = null;
          const replacement = this.conn.socket;
          if (replacement) {
            this.endConnection();
            replacement.close();
          }
          this.stopOutput();
        }
        return;
      }
      this.closed(socket, code);
    };

    const link: Link = { socket, epoch, earlyNoticeOffer: false, receivedSnapshot: false, pendingNotices: [] };
    socket.subscribe({
      opened,
      closed,
      activity: () => {
        this.trace.flush();
        // Even malformed traffic postpones the idle probe. Only a matching pong ends a probe.
        this.conn.lastFrameAt = Date.now();
      },
      frame: message => {
        const current = this.conn.socket === socket, known = this.conn.featuresKnown;
        if (current && message.type === "task-receipt") this.tasks.receive(message);
        dispatchFrame(this.conn, this.ports, link, message);
        // a new connection asks what became of the sends whose answer the last one lost, once the PC said it answers:
        // asked, never sent again
        if (current && !known && this.answersLookups()) this.tasks.ask((id, pane) => this.lookupTask(id, pane));
      },
      error: () => {
        this.trace.record("socket_error", { connection: epoch, socket_state: socket.readyState }, true);
        socket.close();
      },
    });
  }

  private closed(socket: OvisChannel, code: number): void {
    if (this.conn.socket !== socket) return;
    this.endConnection();
    if (code === OUTPUT_STALLED_CLOSE_CODE) {
      this.stopOutput();
      return;
    }
    this.scheduleReconnect();
  }

  private endConnection(): void {
    if (this.conn.submits.size > 0) this.trace.record("submit_disconnect", { pending: this.conn.submits.size }, true);
    if (this.conn.openedAt !== null && Date.now() - this.conn.openedAt >= STABLE_CONNECTION_MS) this.conn.retries = 0;
    if (this.conn.openedAt !== null) this.conn.lostAt = Date.now();
    this.conn.openedAt = null;
    this.conn.pingSentAt.clear();
    this.clearPendingAcks(false);
    this.conn.socket?.retire();
    this.conn.socket = null;
    this.conn.unsent.length = 0;
    this.clearConnectTimer();
    this.clearLiveness();
    if (this.conn.linkUpAt !== null) this.conn.linkChanges += 1;
    this.conn.linkUpAt = null;
    this.conn.answeredOffline = false;
    wsInput.loseUnconfirmed(this.conn);
    for (const handler of this.conn.disconnectHandlers) handler();
    this.conn.markFeatures();
    wsSubmit.settleSubmits(this.conn, wsSubmit.DISCONNECTED);
  }

  private stopOutput(): void {
    this.conn.stopped = true;
    this.conn.stoppedHidden = (typeof document !== "undefined" && document.visibilityState === "hidden")
      || this.conn.pageHidden || (this.conn.shownAt > 0 && Date.now() - this.conn.shownAt <= SHOWN_GRACE_MS);
    this.conn.connectionState = "stopped";
    // stopped output stays stopped until an attach: no retry left armed may reconnect behind it
    if (this.conn.reconnectTimer !== null) window.clearTimeout(this.conn.reconnectTimer);
    this.conn.reconnectTimer = null;
    this.emit({ type: "error", code: "output_stalled", message: "Terminal output stopped because this device could not keep up." });
  }

  /**
   * Pings an open connection whose bridge listed "ping" in its last snapshot (an older one is
   * never asked, and its connection is trusted as before). Until the pong comes back, terminal
   * input is refused, so typing goes to the held draft rather than into a socket that may be
   * dead, and submits wait (see probeSettled()); with no pong after two pings (see
   * PROBE_TIMEOUT_MS) the socket is dropped and a new one connects at once.
   */
  private probe(): void {
    const socket = this.conn.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN || !this.conn.pingKnown || this.conn.probeTimer !== null) return;
    this.conn.connectionState = "probing";
    this.conn.probeRefusalRecorded = false;
    if (this.conn.probePaused) this.conn.probePaused = false;
    else this.conn.probeDone = new Promise((resolve) => { this.conn.markProbeDone = resolve; });
    this.ping(socket, 1);
    this.notifyReadiness();
  }

  private pauseProbe(): void {
    if (this.conn.probeTimer === null) return;
    window.clearTimeout(this.conn.probeTimer);
    this.conn.probeTimer = null;
    this.conn.probeIds.clear();
    this.conn.probePaused = true;
  }

  private get probing(): boolean {
    return this.conn.probeTimer !== null || this.conn.probePaused;
  }

  private ping(socket: OvisChannel, attempt: 1 | 2): void {
    const deadline = this.conn.probeDeadline();
    const armedAt = Date.now();
    this.conn.probeTimer = window.setTimeout(() => {
      this.conn.probeTimer = null;
      if (this.conn.socket !== socket) return;
      if (socket.readyState === SOCKET_CLOSING) {
        this.endProbe();
        return;
      }
      // the page was frozen past the deadline: no pong could have been read meanwhile, so ask again,
      // and a pong to a ping sent before the freeze no longer counts
      if (Date.now() - armedAt > deadline + PROBE_OVERDUE_MS) {
        this.trace.record("probe_overdue", { elapsed_ms: Date.now() - armedAt, attempt }, true);
        this.conn.probeIds.clear();
        this.ping(socket, 1);
      }
      else if (attempt === 1) this.ping(socket, 2);
      else this.drop(socket);
    }, deadline);
    this.trace.record(attempt === 1 ? "probe" : "probe_retry", { attempt }, attempt === 2);
    const id = this.conn.nextPing++;
    this.conn.probeIds.add(id);
    this.notePingSent(id);
    try { this.rawSend({ type: "ping", id }); } catch { /* see above */ }
  }

  private notePingSent(id: number): void {
    if (this.conn.pingSentAt.size >= 64) {
      const oldest = this.conn.pingSentAt.keys().next().value;
      if (oldest !== undefined) this.conn.pingSentAt.delete(oldest);
    }
    this.conn.pingSentAt.set(id, performance.now());
  }

  /** Smoothed round-trip time in milliseconds measured from ping/pong probes, if known. */
  srttMs(): number | undefined {
    return this.conn.srttMs;
  }

  /** `answered`: a pong to a ping of this probe ended it, which confirmLink takes as proof over the browser's flag */
  private endProbe(answered = false): void {
    if (this.conn.probeTimer !== null) window.clearTimeout(this.conn.probeTimer);
    this.conn.probeTimer = null;
    this.conn.probePaused = this.conn.thawed = false;
    this.conn.probeIds.clear();
    this.conn.markProbeDone();
    if (this.conn.connectionState === "probing") this.conn.connectionState = "open";
    this.confirmLink(answered);
    this.notifyReadiness();
  }

  /**
   * The browser says its network is gone while the socket may still read OPEN: what it takes now would wait in the
   * browser or the network and reach the pane after the network is back, typed by nobody. Unless the server is on
   * this device, the link counts as lost at once, and the connection is probed so a dead socket is dropped. A probe
   * already in flight pinged while the network was there, so it asks again: an earlier ping's pong proves nothing.
   * Each loss counts once (lossNoted), so a second loss before the first probe's pong invalidates that probe too.
   */
  noteNetwork(): void {
    if (typeof navigator !== "undefined" && navigator.onLine !== false) this.conn.answeredOffline = false;
    if (this.conn.answeredOffline) return;
    if (this.conn.lossNoted || typeof navigator === "undefined" || navigator.onLine !== false || deviceLocal(this.url)) return;
    this.conn.lossNoted = true;
    this.conn.linkUpAt = null;
    this.conn.linkChanges += 1;
    const socket = this.conn.socket;
    if (this.conn.probeTimer !== null && socket !== null) {
      window.clearTimeout(this.conn.probeTimer);
      this.conn.probeIds.clear();
      this.ping(socket, 1);
    } else this.probe();
  }

  /**
   * The link is up again once its connection opened or answered a probe (or, on a bridge without "ping", the network
   * came back), and the browser reports a network or the server is on this device. While the browser says it has none,
   * only a pong to a probe sent since (`answered`) confirms it (answeredOffline).
   */
  private confirmLink(answered = false): void {
    if (this.conn.linkUpAt !== null || !this.connected || this.probing) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false && !deviceLocal(this.url)) {
      if (!answered) return;
      this.conn.answeredOffline = true;
    }
    this.conn.linkUpAt = ++keyClock;
    this.conn.lossNoted = false;
    this.conn.linkChanges += 1;
  }

  private async probeSettled(socket: OvisChannel): Promise<boolean> {
    while (this.probing && this.conn.socket === socket) await this.conn.probeDone;
    return this.connected && this.conn.socket === socket;
  }

  /**
   * Ends a connection that did not answer its probe without waiting for a close event, which a
   * half-open socket may not deliver for minutes: its submits settle, the disconnect handlers run,
   * and a new socket connects now and replays the role and attaches.
   */
  private drop(socket: OvisChannel): void {
    const transport = this.carrier;
    // a transport that resumes is asked first and the stream is kept: a dead carrier is resumed under it, and the
    // probe's pong comes after the resume (DESIGN 2.5, drop)
    if (transport.resumable === true) {
      this.conn.probePaused = true;
      void Promise.resolve(transport.probeCarrier?.()).then((found) => { if (found === "alive" && this.conn.socket === socket) this.dropNow(socket); });
      return;
    }
    this.dropNow(socket);
  }

  private dropNow(socket: OvisChannel): void {
    this.trace.record("probe_drop", { pending: this.conn.submits.size }, true);
    this.conn.noteProbeDrop();
    this.conn.pathLost = true;
    this.endConnection();
    this.conn.endedEarly.add(socket);
    socket.close();
    // on a relay transport, the muxed socket closed above shares one carrier: probe that carrier so a
    // half-open TCP drop tears down the carrier instead of re-opening WS_OPEN onto the same dead mux
    void this.carrier.probeCarrier?.();
    if (this.conn.reconnectTimer !== null) window.clearTimeout(this.conn.reconnectTimer);
    this.conn.reconnectTimer = null;
    // this attempt is the immediate first retry: one that fails waits the backoff's first step
    this.conn.retries = 1;
    this.connect();
  }

  private watchIdle(socket: OvisChannel): void {
    if (this.conn.idleTimer !== null) window.clearInterval(this.conn.idleTimer);
    this.conn.watchFreeze();
    this.conn.idleTimer = window.setInterval(() => {
      this.conn.noteRunning();
      if (this.conn.socket !== socket) return;
      if (socket.readyState === SOCKET_CLOSING) this.trace.record("closing_wait", { elapsed_ms: Date.now() - this.conn.lastFrameAt, pending: this.conn.submits.size }, true);
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (Date.now() - this.conn.lastFrameAt >= IDLE_PROBE_MS) this.probe();
    }, IDLE_CHECK_MS);
  }

  private clearLiveness(): void {
    this.endProbe();
    if (this.conn.idleTimer !== null) window.clearInterval(this.conn.idleTimer);
    this.conn.idleTimer = null;
  }

  private clearConnectTimer(): void {
    if (this.conn.connectTimer === null) return;
    window.clearTimeout(this.conn.connectTimer);
    this.conn.connectTimer = null;
  }

  private listenForWake(): void {
    if (this.conn.wakeListening || typeof window.addEventListener !== "function") return;
    this.conn.wakeListening = true;
    window.addEventListener("online", this.onWake);
    window.addEventListener("offline", this.onOffline);
    window.addEventListener("pageshow", this.onWake);
    window.addEventListener("pagehide", this.onLeave);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onWake);
      if (document.visibilityState === "hidden") this.conn.noteHidden();
    }
  }

  /**
   * A phone that slept or went to the background comes back with its socket closed and a
   * reconnect timer that may have backed off to its 5s cap, or with a socket already CLOSED whose
   * close event has not run yet (so no timer at all). Waking skips the wait and starts again from
   * the shortest delay. An open connection may be half-open, so it is probed (see probe()); a
   * first attempt still connecting is left to its deadline. An attempt still connecting after
   * earlier ones hit their deadline has a deadline grown up to 30s, likely started on the network
   * that just came back or changed: it is given up now and a fresh attempt starts with the
   * shortest deadline. A socket in CLOSING is left to its close event: a
   * submit-result can still arrive during that handshake, and the server's close code decides whether output stopped (the
   * reconnect it schedules starts from the shortest delay). A stopped output stays stopped: only
   * an attach resumes it.
   */
  wake(): void {
    if (this.conn.disposed || this.conn.stopped) return;
    const socket = this.conn.socket;
    // an open socket may be half-open after a sleep or a network change: ask it (a bridge without "ping" is trusted)
    if (socket?.readyState === SOCKET_OPEN) {
      this.probe();
      // a bridge without "ping" is trusted here, and its link confirmed (when the browser reports a network);
      // one with it is confirmed by the pong of the probe just sent
      this.confirmLink();
      return;
    }
    if (socket?.readyState === SOCKET_CLOSING) {
      this.conn.retries = 0;
      return;
    }
    if (socket?.readyState === SOCKET_CONNECTING && this.conn.connectTimeouts > 0) {
      socket.close();
      this.closed(socket, 1006);
    } else if (socket?.readyState === SOCKET_CLOSED) {
      this.closed(socket, 1006);
      this.conn.endedEarly.add(socket);
    }
    if (this.conn.reconnectTimer !== null) window.clearTimeout(this.conn.reconnectTimer);
    this.conn.reconnectTimer = null;
    // this attempt is the immediate first retry: one that fails waits the backoff's first step
    this.conn.retries = 1;
    this.conn.connectTimeouts = 0;
    this.connect();
  }

  /** A relay carrier back up reopens this stream at once, rather than when its backoff runs out. */
  private watchRoute(transport: Transport): void {
    if (this.conn.routeWatch?.transport === transport) return;
    this.conn.routeWatch?.stop();
    const stops = [transport.onRouteChange?.(() => {
      if (transport.route !== undefined && !this.conn.left && this.conn.socket?.readyState !== SOCKET_OPEN) this.wake();
      // a resumed carrier: the stream never closed and reads OPEN again, which no socket event says (DESIGN 2.5)
      // a role set while the carrier was down (setMode sent nothing) goes first, then the pane frames send() kept, in order,
      // all before the proof's notice offers what waited
      else if (transport.route !== undefined && this.connected) {
        if (this.conn.hostMode !== this.conn.mode) this.sendRole();
        for (const message of this.conn.unsent.splice(0)) this.rawSend(message);
        this.tellCarrier({ state: "up" });
      }
      // the carrier went: the stream may read open until a resume is tried, but nothing it carries gets through now
      else if (transport.route === undefined) for (const handler of [...this.conn.carrierLostHandlers]) handler();
    }), transport.onResumeNotice?.((notice) => this.tellCarrier(notice)),
    // what a resume after LATE_INPUT_MS would deliver late: typing, a password's keys, a submit or an action unconfirmed
    transport.onResumeCheck?.(() => this.conn.unconfirmed.size + this.conn.unconfirmedSecrets.size + this.conn.actions.size === 0)];
    this.conn.routeWatch = { transport, stop: () => { for (const stop of stops) stop?.(); } };
  }

  /** The transport that carries this connection's socket (Transport.carrierFor): its resume and probes are this stream's. */
  private get carrier(): Transport { return this.conn.routeWatch?.transport ?? getTransport(); }

  private tellCarrier(notice: CarrierNotice): void { for (const handler of [...this.conn.carrierHandlers]) handler(notice); }

  /** The relay carrier under this connection went, as it goes: before any resume is tried, or a close comes. */
  onCarrierLost(handler: () => void): () => void {
    this.conn.carrierLostHandlers.add(handler);
    return () => { this.conn.carrierLostHandlers.delete(handler); };
  }

  private notifyReadiness(): void {
    for (const handler of [...this.conn.readinessHandlers]) handler();
  }

  /** Fires when connection input-readiness changes outside of an incoming frame (e.g. an idle liveness probe starts or ends). */
  onReadiness(handler: () => void): () => void {
    this.conn.readinessHandlers.add(handler);
    return () => { this.conn.readinessHandlers.delete(handler); };
  }

  /** The relay carrier under this connection: back up after a resume (`up`), or a resume's notice (Q23). */
  onCarrier(handler: (notice: CarrierNotice) => void): () => void {
    this.conn.carrierHandlers.add(handler);
    return () => { this.conn.carrierHandlers.delete(handler); };
  }

  private scheduleReconnect(): void {
    if (this.conn.disposed || this.conn.reconnectTimer !== null) return;
    // the first try after a drop goes at once: a socket the server or a proxy dropped while the network is up is back
    // after one handshake. retries is 0 again only once a connection held STABLE_CONNECTION_MS, so one that keeps
    // dropping is never tried at once twice; the backoff after it keeps its steps (0, then 0.25 s ... inside the grace)
    const delay = this.conn.retries === 0 ? 0 : backoffDelay(this.conn.retries - 1);
    this.conn.retries += 1;
    this.conn.connectionState = "waiting";
    this.conn.reconnectTimer = window.setTimeout(() => {
      this.conn.reconnectTimer = null;
      if (this.outputStopped || this.conn.disposed) return;
      this.connect();
    }, delay);
  }

  private lookupTask(request_id: string, pane_id: string): void {
    this.conn.socket?.send({ type: "task-lookup", request_id, pane_id });
  }

  /** Whether the PC said, on this connection, that it answers a task-lookup from it. */
  private answersLookups(): boolean {
    return this.conn.featuresKnown && this.conn.features.has("task-receipts") && this.conn.mode === "interact";
  }

  private rawSend(message: ClientMessage): void {
    if (!this.conn.socket?.send(message)) return;
    // counted as the frame leaves, not when an async send settles (inputCount)
    if (INPUT_FRAMES.has(message.type) && "pane_id" in message) {
      this.inputsSent.set(message.pane_id, this.inputCount(message.pane_id) + 1);
      for (const listener of [...this.inputListeners]) listener(message.pane_id);
    }
  }

  private sendRole(): void {
    if (this.conn.socket?.setRole(this.conn.mode)) this.conn.hostMode = this.conn.mode;
  }

  /**
   * Sends a frame that sets what the PC holds for a pane: its attach, size, view or Chat interest, or a view's fence.
   * A stream over a session that resumes reads CLOSING while its relay carrier is down, and may resume as it was, the
   * PC holding what it had: the frame is kept and goes once the stream resumes (watchRoute). A newer size or release of
   * a pane takes the place of the one kept for it: only the last counts. Past UNSENT_LIMIT the connection ends instead,
   * and the next one replays the page's state, as after any close. A new connection replays that state and drops what
   * was kept (endConnection): replaying both used to attach twice and duplicate the initial terminal replay. Any other
   * socket that is not open is closing for good. Input never comes here (wsInput, wsSubmit). Whether it went or was kept.
   */
  private send(message: ClientMessage): boolean {
    if (this.connected) { this.rawSend(message); return true; }
    const socket = this.conn.socket;
    if (!socket || socket.readyState !== SOCKET_CLOSING || this.carrier.resumable !== true) return false;
    const kept = this.conn.unsent;
    if (message.type === "resize" || message.type === "release-size") {
      const earlier = kept.findIndex((frame) => frame.type === message.type && "pane_id" in frame && frame.pane_id === message.pane_id);
      if (earlier >= 0) kept.splice(earlier, 1);
    }
    if (kept.length >= UNSENT_LIMIT) {
      // once the caller is done with this connection: one that sent what it kept meanwhile is ended all the same
      queueMicrotask(() => { if (this.conn.socket === socket) { socket.close(); this.connect(); } });
      return false;
    }
    kept.push(message);
    return true;
  }

  private emit(message: ServerMessage): void {
    for (const handler of this.conn.handlers) handler(message);
  }

  /** Transport capability only; it grants no input authority or herdr lifetime trust. */
  get machineEventsAvailable(): boolean | null { return this.conn.socket?.machineEventsAvailable ?? null; }

  /** the PC tells the roster's revision in its place, for the client to read (machine-events-notify) */
  get machineEventsNotify(): boolean { return this.conn.socket?.machineEventsNotify ?? false; }

  setMachineEvents(enabled: boolean, notify = false): void {
    this.conn.socket?.setMachineEvents(enabled, notify);
  }

  on(handler: Handler): () => void {
    this.conn.handlers.add(handler);
    return () => {
      this.conn.handlers.delete(handler);
    };
  }

  onDisconnect(handler: () => void): () => void {
    this.conn.disconnectHandlers.add(handler);
    return () => { this.conn.disconnectHandlers.delete(handler); };
  }

  onBeforeReplay(handler: () => void): () => void {
    this.conn.beforeReplayHandlers.add(handler);
    return () => { this.conn.beforeReplayHandlers.delete(handler); };
  }

  /** a size this tab asked of a pane went out: the program's redraw is coming (GhosttyTerminal.resizeSent) */
  onResizeSent(handler: (paneId: string, cols: number, rows: number) => void): () => void {
    this.conn.resizeSentHandlers.add(handler);
    return () => { this.conn.resizeSentHandlers.delete(handler); };
  }

  /**
   * Which `features` frames say what the bridge takes before the snapshot does. None by default: a send
   * then waits for the snapshot, as on an older bridge. MachineSession trusts one that names the herdr the
   * page already proved, so a send never leaves for a pane ID a replaced herdr gave out again.
   */
  trustFeatures(check: (frame: Extract<ServerMessage, { type: "features" }>) => boolean): void {
    this.conn.featuresTrusted = check.bind(this);
  }

  attach(paneId: string, cols: number, rows: number, keepSize = false, windowsFit = false): void {
    this.dropPendingAck(paneId, true);
    this.conn.outputSeen.delete(paneId);
    this.conn.paneWrites.delete(paneId);
    this.conn.inputReady.delete(paneId);
    this.changeLease(paneId);
    this.conn.attached.set(paneId, { cols, rows, keepSize, releaseSizeOwed: !keepSize, windowsFit, announcementOwed: keepSize || this.conn.mode === "observe" });
    this.send({ type: "attach", pane_id: paneId, cols, rows, flow_control: "ack", compress: TERMINAL_ZSTD, ...(windowsFit ? { windows_fit: true } : {}), receipt_resume_id: receiptResumeId(), ...(keepSize ? { keep_size: true } : {}) });
    if (this.conn.conversationWanted.has(paneId) && this.conn.features.has("conversation-watch")) {
      this.send({ type: "conversation-watch", pane_id: paneId, enabled: true, visible_cards: true });
    }
    if (this.conn.stopped) {
      this.conn.stopped = false;
      this.conn.stoppedHidden = false;
      this.conn.shownAt = 0;
      this.connect();
    }
  }

  watchConversation(paneId: string, enabled: boolean): void {
    if (this.conn.conversationWanted.has(paneId) === enabled) return;
    if (enabled) this.conn.conversationWanted.add(paneId);
    else this.conn.conversationWanted.delete(paneId);
    if (this.conn.attached.has(paneId) && this.conn.features.has("conversation-watch")) {
      this.send({ type: "conversation-watch", pane_id: paneId, enabled, ...(enabled ? { visible_cards: true } : {}) });
    }
  }

  conversationPushes(): boolean {
    return this.connected && this.conn.features.has("conversation-watch");
  }

  private flushAckEntry(paneId: string, entry: {
    readonly connection: OvisChannel;
    readonly subscription: AttachState;
    readonly streamId: string;
    lastSentOffset: number;
    pendingOffset: number;
    timer: number | null;
  }): void {
    if (entry.timer !== null) {
      window.clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.pendingOffset <= entry.lastSentOffset) return;
    if (this.conn.socket !== entry.connection || !this.connected || this.conn.attached.get(paneId) !== entry.subscription) return;
    entry.lastSentOffset = entry.pendingOffset;
    this.rawSend({ type: "pty-ack", pane_id: paneId, stream_id: entry.streamId, offset: entry.pendingOffset });
  }

  private dropPendingAck(paneId: string, flush: boolean): void {
    const entry = this.pendingAcks.get(paneId);
    if (!entry) return;
    if (flush) this.flushAckEntry(paneId, entry);
    else if (entry.timer !== null) window.clearTimeout(entry.timer);
    this.pendingAcks.delete(paneId);
  }

  private clearPendingAcks(flush: boolean): void {
    for (const [paneId, entry] of this.pendingAcks) {
      if (flush) this.flushAckEntry(paneId, entry);
      else if (entry.timer !== null) window.clearTimeout(entry.timer);
    }
    this.pendingAcks.clear();
  }

  /** Flushes any coalesced `pty-ack` immediately (for one pane, or all panes when omitted). */
  flushOutputAck(paneId?: string): void {
    if (paneId !== undefined) {
      const entry = this.pendingAcks.get(paneId);
      if (entry) this.flushAckEntry(paneId, entry);
      return;
    }
    for (const [id, entry] of this.pendingAcks) this.flushAckEntry(id, entry);
  }

  /** Capture connection AND subscription before xterm's asynchronous write. Never queue ACKs across disconnects. */
  outputAcknowledgement(message: TerminalFrame): (() => void) | undefined {
    const flow = message.flow;
    if (!flow) return undefined;
    const connection = this.conn.socket;
    const subscription = this.conn.attached.get(message.pane_id);
    const paneId = message.pane_id;
    return () => {
      if (!connection || this.conn.socket !== connection || !this.connected || !subscription
        || this.conn.attached.get(paneId) !== subscription) return;
      let entry = this.pendingAcks.get(paneId);
      if (entry && (entry.connection !== connection || entry.subscription !== subscription || entry.streamId !== flow.stream_id)) {
        this.flushAckEntry(paneId, entry);
        entry = undefined;
      }
      if (!entry) {
        entry = { connection, subscription, streamId: flow.stream_id, lastSentOffset: 0, pendingOffset: 0, timer: null };
        this.pendingAcks.set(paneId, entry);
      }
      if (flow.offset > entry.pendingOffset) entry.pendingOffset = flow.offset;
      if (entry.pendingOffset <= entry.lastSentOffset) return;
      if (entry.pendingOffset - entry.lastSentOffset >= PTY_ACK_BATCH_BYTES) {
        this.flushAckEntry(paneId, entry);
      } else if (entry.timer === null) {
        const current = entry;
        current.timer = window.setTimeout(() => {
          current.timer = null;
          if (this.pendingAcks.get(paneId) === current) this.flushAckEntry(paneId, current);
        }, PTY_ACK_QUIET_MS);
      }
    };
  }

  isAttached(paneId: string): boolean {
    return this.conn.attached.has(paneId);
  }

  detach(paneId: string): void {
    this.dropPendingAck(paneId, true);
    this.conn.outputSeen.delete(paneId);
    this.conn.paneWrites.delete(paneId);
    this.conn.inputReady.delete(paneId);
    this.changeLease(paneId);
    this.conn.attached.delete(paneId);
    const stream = this.conn.zstdStreams.get(paneId);
    if (stream) { delete stream.next; stream.retired = true; }
    this.send({ type: "detach", pane_id: paneId });
  }

  /**
   * Views the pane read-only at this grid, leaving its size to herdr's own window; replayed after
   * a reconnect's snapshot. False when the server cannot (no "watch" in its snapshot): the tab stays paused.
   */
  watch(paneId: string, cols: number, rows: number): boolean {
    if (!this.canWatch()) return false;
    const running = this.conn.watched.has(paneId);
    this.conn.watched.set(paneId, { cols, rows });
    if (!this.conn.featuresKnown) return true;
    // a watch kept for the resume that is still the pane's last word on its view takes the newer grid in its place: the
    // PC starts that view once, at the grid it ends at, so it supersedes nothing more and owes no fence
    const kept = this.conn.unsent, last = lastView(kept, paneId);
    if (kept[last]?.type === "watch") kept[last] = { type: "watch", pane_id: paneId, cols, rows };
    else if (this.send({ type: "watch", pane_id: paneId, cols, rows }) && running) this.supersede(paneId);
    return true;
  }

  /** Before the features are known, a watch waits for capability discovery rather than acquiring an attach. */
  canWatch(): boolean {
    return !this.conn.featuresKnown || this.conn.features.has("watch");
  }

  featuresListed(): boolean {
    return this.conn.featuresKnown;
  }

  /** Device table G5: this PC opens to the account's sign-in (ACCOUNT_OPENS_ALL_CAPABILITY), as its trusted features say; never offline. */
  accountOpensAll(): boolean {
    return this.connected && this.conn.features.has(ACCOUNT_OPENS_ALL_CAPABILITY);
  }

  /**
   * This PC's last feature list lacked the account release (S32-1): an explicit withdrawal, which holds through a
   * disconnect and a reconnect that has listed nothing yet, until a list offers it again. False before any list.
   */
  accountReleaseWithdrawn(): boolean {
    return this.conn.accountOpensAllSaid === false;
  }

  hasTerminalHistory(): boolean {
    return this.conn.terminalHistory;
  }

  /**
   * Whether a plain arrow is typed as xterm encodes it (`terminal-modes`: the attach carries the program's modes),
   * rather than named for the runtime to encode; false until the features come, and on herdr.
   */
  typesArrows(): boolean {
    return this.conn.features.has("terminal-modes");
  }

  /**
   * Whether this PC's output stamps reach this page whole: it lists `input-ledger` and each forwarding PC on the route
   * the socket takes (forwardersTo) marked its hop.
   */
  inputLedger(): boolean { return this.reaches("input-ledger"); }

  /** Whether this PC takes Send it and Take it back on a withheld Claude Enter (`withheld-enter`) */
  withheldEnter(): boolean { return this.conn.features.has("submit") && this.conn.features.has("withheld-enter"); }

  /** The current host can send ordinary paths and inline command examples as Codex text. */
  codexTextPaths(): boolean { return this.connected && this.conn.features.has("codex-text-paths"); }

  /**
   * Whether this PC grants a pane's typing lease (packages/protocol/typing-lease.ts) to this page end to end: it and the
   * input ledger both reach it, each forwarding PC on the route vouching for both. Otherwise prediction keeps its own
   * gates (terminalInput/predict.ts).
   */
  typingLease(): boolean { return this.reaches("typing-lease") && this.inputLedger(); }

  /** A typing lease frame for the PC, sent now: false when it cannot go (no open connection, a PC that grants none). */
  sendLease(frame: LeaseClientFrame): boolean {
    if (!this.connected || !this.typingLease()) return false;
    this.rawSend(frame);
    return true;
  }

  private reaches(feature: VouchedFeature): boolean {
    const machine = new URL(this.url, "http://localhost").searchParams.get("machine_id");
    return reaches({ features: [...this.conn.features], ...this.conn.hopMarks }, feature, forwardersTo(machine));
  }

  /** The stamp of the pane's last output frame (`input-ledger`), or undefined. */
  paneWrites(paneId: string): WriteStamp | undefined {
    return this.conn.paneWrites.get(paneId);
  }

  unwatch(paneId: string): void {
    if (this.conn.watched.delete(paneId) && this.conn.features.has("watch") && this.send({ type: "unwatch", pane_id: paneId })) {
      this.supersede(paneId);
    }
  }

  /** The fence goes, or is kept, right behind the frame that ended or replaced the view: its pong still proves that frame read. */
  private supersede(paneId: string): void {
    if (!this.conn.features.has("ping")) return;
    const stale = this.conn.superseded.get(paneId) ?? { ends: 0, fence: null };
    stale.ends += 1;
    stale.fence = this.conn.nextPing++;
    // a fence kept for a resume leaves later: its round trip would count the outage, so only one that goes now is timed
    if (this.connected) this.notePingSent(stale.fence);
    this.send({ type: "ping", id: stale.fence });
    this.conn.superseded.set(paneId, stale);
  }

  resize(paneId: string, cols: number, rows: number, force = false): void {
    const state = this.conn.attached.get(paneId);
    // a pane this tab let go of (PaneTerminal's release) is sized by whoever holds it: the server
    // would apply the resize to their attach
    if (!state || (state.fitOffered && this.conn.mode !== "interact")) return;
    // skip only redundant resizes of OUR OWN geometry: a force resize re-asserts
    // it after another client resized the shared pty (see PaneTerminal refit)
    if (!force && !state.keepSize && state.cols === cols && state.rows === rows) return;
    for (const handler of this.conn.resizeSentHandlers) handler(paneId, cols, rows);
    if (state.fitOffered && state.keepSize && this.conn.mode === "interact") {
      this.attach(paneId, cols, rows, false, true);
      return;
    }
    state.cols = cols;
    state.rows = rows;
    // An ordinary PTY takes this resize; a kept Windows mirror ignores it.
    // Remember the latter's claim until its capability frame arrives.
    if (state.windowsFit && !state.fitOffered && state.keepSize) state.pendingKeptFit = true;
    state.keepSize = false;
    state.releaseSizeOwed = true;
    // a resize that reaches the server before it finished the attach makes it drive the size, and it announces nothing
    state.announcementOwed = false;
    this.send({ type: "resize", pane_id: paneId, cols, rows });
  }

  canSearchConversation(): boolean {
    return this.conn.features.has("conversation-search");
  }

  /** Whether this connection may take a held pane from another web bridge: a server that knows how, and not observing. */
  canTakeOver(): boolean {
    return this.connected && this.conn.mode === "interact" && this.conn.features.has("take-over");
  }

  /** Explicitly takes the pane's attach slot; never queued or replayed on reconnect. */
  takeOver(paneId: string, grid?: { cols: number; rows: number }): boolean {
    const state = this.conn.attached.get(paneId);
    if (!this.canTakeOver() || !state) return false;
    if (grid && state.fitOffered && !state.keepSize) this.resize(paneId, grid.cols, grid.rows, true);
    this.rawSend({ type: "take-over", pane_id: paneId });
    return true;
  }

  keepSize(paneId: string, releaseGrid = true): void {
    if (releaseGrid) this.releaseSize(paneId);
    else {
      const state = this.conn.attached.get(paneId);
      if (state) state.keepSize = true;
    }
  }

  releaseSize(paneId: string): void {
    const state = this.conn.attached.get(paneId);
    if (!state) return;
    const drove = state.releaseSizeOwed;
    state.keepSize = true;
    state.releaseSizeOwed = false;
    if (drove && this.conn.mode === "interact") this.send({ type: "release-size", pane_id: paneId });
  }

  offersWindowsFit(paneId: string): boolean { return this.conn.attached.get(paneId)?.fitOffered === true; }
  canRequestWindowsFit(paneId: string): boolean {
    const state = this.conn.attached.get(paneId);
    return this.connected && this.conn.mode === "interact" && state?.fitOffered === true && state.keepSize;
  }

  /** Attached without sizing the pty: its grid is another device's, or the pane's own. */
  keepsSize(paneId: string): boolean {
    return this.conn.attached.get(paneId)?.keepSize === true;
  }

  /** The pane-geometry frame an attach that leaves the size alone got first: the grid as it was, no resize. */
  announced(message: ServerMessage): boolean {
    return this.conn.announcements.has(message);
  }

  setPresence(active: boolean): void {
    if (this.conn.presence === active) return;
    this.conn.presence = active;
    if (this.connected) this.rawSend({ type: "presence", active });
  }

  /** Sets the connection's role. Not queued: the role replays before the attaches on reconnect. */
  setMode(mode: ClientRole): void {
    this.conn.mode = mode;
    // an observer's attach promoted before the server finished it is no longer announced to
    if (mode === "interact") for (const state of this.conn.attached.values()) if (!state.keepSize) state.announcementOwed = false;
    this.conn.roleChanges += 1;
    if (this.connected) this.sendRole();
  }

  canInput(paneId: string): boolean {
    return this.takesKey(paneId);
  }

  /**
   * The one gate every key to a pane passes (canInput, sendInput, sendKeys). A key captured at `typedAt` (markTyped;
   * now when absent) goes only over a link confirmed up before it was captured and not lost since: nothing typed while
   * the link was down, or queued before it went down, reaches the pane by itself once it is back. It is held instead.
   * "Down" is what this connection knows: a stall it has no sign of yet (the browser reports a network, the socket
   * reads OPEN) is found only by the liveness probe: keys typed before the probe starts go as usual, and keys typed
   * while it waits for its pong are held.
   */
  /** whether this connection's link has been up since `typedAt` (markTyped) without a loss: a key captured then may go */
  linkedSince(typedAt: number): boolean {
    this.noteNetwork();
    return this.conn.linkUpAt !== null && typedAt > this.conn.linkUpAt;
  }

  private takesKey(paneId: string, typedAt?: number): boolean {
    this.noteNetwork();
    return this.conn.linkUpAt !== null && (typedAt === undefined || typedAt > this.conn.linkUpAt)
      && this.connected && !this.probing && this.conn.mode === "interact" && this.conn.inputReady.has(paneId);
  }

  canQueueMessages(): boolean {
    return this.connected && this.conn.mode === "interact" && this.conn.features.has("submit") && this.conn.features.has("pending-input");
  }

  canHoldMessages(): boolean {
    return this.canQueueMessages() && this.conn.features.has("pending-hold");
  }

  /** `stop`: the composer's Stop, a lone ESC the bridge keeps ahead of the next message. `automatic`: xterm's own reply, nobody typed it.
   * `secret`: typed at a masked prompt. Neither is kept to be held when its connection ends unconfirmed.
   * `typedAt`: when it was captured (markTyped), for typing that waited; see takesKey */
  sendInput(paneId: string, text: string, stop = false, automatic = false, secret = false, typedAt?: number): boolean { return wsInput.sendInput(this.conn, this.ports, paneId, text, stop, automatic, secret, typedAt); }

  /** How many keys sent to this pane as a password the last connections ended with before the server confirmed them; given once. */
  takeUnconfirmedSecrets(paneId: string): number { return wsInput.takeUnconfirmedSecrets(this.conn, paneId); }

  takeUnconfirmedInput(paneId: string): string[] { return wsInput.takeUnconfirmedInput(this.conn, paneId); }

  /**
   * Types a composer message and submits it, straight to the socket: a Ctrl armed on the
   * terminal key bar must not turn a one-letter message into a control key. Queue delivery
   * requires "pending-input": it never falls back to an immediate send.
   */
  /** `typed`: from the terminal's input line, typed into the pane like the keyboard (see ClientMessage).
   * `clearDraft`: an immediate send over the draft an input_draft refusal named (ClientMessage `clear_draft`)
   * `sendAnyway`: an immediate send after a refusal that showed the box (ClientMessage `send_anyway`)
   * `holdOnly`: a hold that must never go on its own (the composer's Alt+Enter): refused, not queued, where the bridge cannot hold
   * `withheld`: Send it or Take it back on this same message, whose Enter into Claude Code was withheld (ClientMessage `withheld`) */
  submit(paneId: string, text: string, payload: string, typed = false, delivery: SubmitDelivery = "immediate", clearDraft?: string, sendAnyway = false, resendId?: string, generation?: number, agentOnly = false, holdOnly = false, commandKey?: string, onSent?: () => void, selection?: SubmitSelection, withheld?: "send" | "take_back"): Promise<SubmitResult> | null {
    // where the PC keeps receipts, a chat send with no draft key of its own gets one, so it can be asked about too
    const receipts = this.answersLookups();
    const key = commandKey ?? (receipts && !typed && resendId === undefined ? newReceiptId() : undefined);
    const sent = wsSubmit.submit(this.conn, this.ports, paneId, text, payload, typed, delivery, clearDraft, sendAnyway, resendId, generation, agentOnly, holdOnly, key, onSent, selection, withheld);
    return sent === null || key === undefined || !receipts ? sent : sent.then((answer) => this.recovered(key, paneId, answer));
  }

  /**
   * The answer of a send whose connection dropped before the PC answered: the next connection asks the PC what became
   * of it (task-lookup) and sends nothing again. A message the PC took is answered as a replayed one is. Any other stays
   * unconfirmed: one the PC refused or does not know, a queued one discarded before it went (its text was never sent),
   * and one the PC says nothing of within TASK_RECEIPT_WAIT_MS. Past that wait the page asks no more.
   */
  private async recovered(key: string, paneId: string, answer: SubmitResult): Promise<SubmitResult> {
    if (answer.ok || answer.code !== "disconnected") return answer;
    // a socket closed for good connects no more
    const told = this.tasks.answer(key, paneId, this.conn.connectionState === "closed" ? 0 : TASK_RECEIPT_WAIT_MS);
    // a connection that came back before this wait began has asked already, without this send
    if (this.answersLookups()) this.lookupTask(key, paneId);
    const receipt = await told;
    return receipt?.accepted_at !== undefined && receipt.state !== "cancelled" ? { ok: true, replayed: true } : answer;
  }

  /** Explicitly steer or discard one server-owned pending item. Never queued or replayed. */
  pendingAction(paneId: string, pendingId: string, action: "steer" | "discard", generation?: number, withdrawalOnly = false, onSent?: () => void): Promise<SubmitResult> | null { return wsSubmit.pendingAction(this.conn, this.ports, paneId, pendingId, action, generation, withdrawalOnly, onSent); }

  /**
   * Types the terminal's input line into the pane without Enter, straight to the socket, and
   * settles once the bridge says herdr has the bytes (insert-result): never on the frame leaving.
   * `text` is one line of the draft, as written (packages/protocol/terminal-insert.ts). A bridge without
   * "terminal-insert" gets nothing at all: no input or submit stands in for it. null when offline
   * or observing; a connection that drops settles it as not confirmed, and nothing is tried again.
   */
  insert(paneId: string, text: string): Promise<SubmitResult> | null { return wsSubmit.insert(this.conn, this.ports, paneId, text); }

  /**
   * Whether a secret for `prompt` is typed to this bridge instead of sent as a `secret` (sendSecret): the bridge has
   * said what it takes, and it does not take that prompt. Nothing on such a bridge checks that the prompt is still there.
   */
  typesSecret(prompt: string): boolean { return wsSubmit.typesSecret(this.conn, prompt); }

  /**
   * Send once on this connection. Only a result callback is retained, never the value. A prompt this bridge does
   * not take a `secret` at (takesPrompt) goes to it as typing at a masked prompt does:
   * the value, then Enter, as `input`, never kept. That bridge would answer `invalid_secret`, and the masked field has
   * taken the input line's place, so nothing else could answer the prompt. No bridge checks its screen for typing, so
   * it goes only into the attachment the field was sent for, behind no send of this connection that the pane has yet to
   * answer (the bridge would type that into the prompt first), and only while the page still shows the prompt: `shown`,
   * asked last. What stays open against such a bridge is what the page cannot see: a prompt that left on the PC while
   * its output or these frames were on their way, and another connection's send queued for the pane.
   */
  sendSecret(paneId: string, prompt: string, secret: string, shown: () => boolean): Promise<SubmitResult> | null { return wsSubmit.sendSecret(this.conn, this.ports, paneId, prompt, secret, shown); }

  /** `typedAt`: when the keys were captured (markTyped), for keys that waited; see takesKey */
  sendKeys(paneId: string, keys: string[], typedAt?: number): boolean { return wsInput.sendKeys(this.conn, this.ports, paneId, keys, typedAt); }

  /** Local-only diagnostic breadcrumb for user input held while a pane resumes or awaits input-ready. */
  recordResumeHold(
    kind: "resume_held" | "resume_released",
    detail: { elapsed_ms?: number; pending?: number; result?: "ok" | "refused" } = {},
    incident = false,
  ): void {
    this.trace.record(kind, detail, incident);
  }

  /** inputs this page sent to a pane over any path (keys, lines, composer sends, secrets): typing drawn ahead of its echo
   *  (terminalInput/predict.ts) stops once one it did not type left */
  inputCount(paneId: string): number { return this.inputsSent.get(paneId) ?? 0; }

  private readonly inputsSent = new Map<string, number>();
  private readonly inputListeners = new Set<(paneId: string) => void>();
  /** called as each input frame leaves for a pane (inputCount just moved); returns the unsubscribe */
  onInputSent(listener: (paneId: string) => void): () => void {
    this.inputListeners.add(listener);
    return () => { this.inputListeners.delete(listener); };
  }

  close(): void {
    this.trace.close();
    this.conn.disposed = true;
    linkWatchers.delete(this);
    this.conn.routeWatch?.stop();
    this.conn.routeWatch = null;
    if (this.conn.reconnectTimer !== null) window.clearTimeout(this.conn.reconnectTimer);
    this.conn.reconnectTimer = null;
    this.clearConnectTimer();
    this.clearLiveness();
    this.conn.connectionState = "closed";
    this.conn.endedEarly = new WeakSet();
    if (this.conn.wakeListening) {
      window.removeEventListener("online", this.onWake);
      window.removeEventListener("offline", this.onOffline);
      window.removeEventListener("pageshow", this.onWake);
      window.removeEventListener("pagehide", this.onLeave);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.onWake);
      this.conn.wakeListening = false;
    }
    this.clearPendingAcks(true);
    this.conn.socket?.dispose();
    this.conn.socket = null;
    wsSubmit.settleSubmits(this.conn, wsSubmit.DISCONNECTED);
    this.tasks.close();
    this.conn.handlers.clear();
    this.conn.disconnectHandlers.clear();
    this.conn.beforeReplayHandlers.clear();
    this.conn.resizeSentHandlers.clear();
  }
}
