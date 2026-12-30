import { createHmac, randomBytes } from "node:crypto";
import { RECEIPT_RESUME_ID } from "../../../../packages/protocol/receipt-resume.ts";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import { socketHandler } from "../../platform/socket-handler.ts";
import { remoteSnapshot } from "./remote-frames.ts";
import { OUTPUT_HARD_BYTES, OUTPUT_HIGH_BYTES, OUTPUT_STALL_MS } from "../../terminal/output-window.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../../../../packages/protocol/terminal-flow.ts";
import type { MachineManager } from "./machines.ts";
import type { ServerMessage, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { LARGE_REPLY_BYTES } from "../../herdr/client.ts";
import { parseWriteStamp } from "../../../../packages/protocol/input-ledger.ts";
import { HOP_MARKS, type HopMarks, type VouchedFeature } from "../../../../packages/protocol/hop-marks.ts";

const VOUCHED = Object.keys(HOP_MARKS) as VouchedFeature[];

/** A `writes` this server's own InputLedger.stamp makes, as JSON.stringify writes it: one passes unread. */
const STAMP_AS_SENT = /^"writes":\{"through":\d+,"foreign":true(?:,"unknown":true)?\}/;

/** What a PC from before the built-in browser's removal says of the agents' browser tabs; no connection is told it. */
const OLD_BROWSER_FRAMES: ReadonlySet<string> = new Set(["browser-control", "browser-file-chooser", "browser-copied"]);

const SERVICE_RESTART_CLOSE_CODE = 1012;
/** Lease requests this hop keeps open for their answers: one per pane a browser types in, many times over. */
const ASKED_KEPT = 1024;

/** Unlinkable receipt identities for one connection server lifetime; no browser-controlled namespace crosses PCs or devices. */
export class RelayReceiptIds {
  private readonly key = randomBytes(32);

  /**
   * Returns an opaque UUID stable for this server, PC, authenticated device and browser UUID.
   * Invalid browser UUIDs return undefined; restarting the server invalidates derived identities.
   */
  scope(machine: string, device: string | undefined, browser: string): string | undefined {
    if (!RECEIPT_RESUME_ID.test(browser)) return undefined;
    const digest = createHmac("sha256", this.key).update(JSON.stringify([machine, device ?? null, browser])).digest();
    digest[6] = (digest[6]! & 0x0f) | 0x40;
    digest[8] = (digest[8]! & 0x3f) | 0x80;
    const hex = digest.subarray(0, 16).toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}

interface RelayClient {
  send(data: string): number;
  getBufferedAmount(): number;
  large?(): number;
  close(code?: number, reason?: string): void;
}

/**
 * The relay's backstop against its own sockets backing up, with this PC's rule (reconcileOutput):
 * blocked only while OUTPUT_HIGH_BYTES or more is queued, closed after OUTPUT_STALL_MS of that.
 * A slow phone link keeps a few KB queued in userspace while output still moves, so any byte
 * must not count. The end-to-end ACK window is enforced by the remote bridge. A stall closes
 * with 4008 like this PC's: an overload is never auto-replayed. Returns the close code, or 0.
 */
export class RelayStallClock {
  private blockedAt: number | null = null;

  sample(buffered: number, now: number): number {
    if (buffered > OUTPUT_HARD_BYTES) return OUTPUT_STALLED_CLOSE_CODE;
    if (buffered < OUTPUT_HIGH_BYTES) this.blockedAt = null;
    else if (this.blockedAt === null) this.blockedAt = now;
    return this.blockedAt !== null && now - this.blockedAt >= OUTPUT_STALL_MS ? OUTPUT_STALLED_CLOSE_CODE : 0;
  }
}

/** The phone sees an upstream 4008 as is (the remote bridge's ACK window stalled); any other end is 1012. */
export function upstreamCloseCode(code: number): number {
  return code === OUTPUT_STALLED_CLOSE_CODE ? code : SERVICE_RESTART_CLOSE_CODE;
}

export class MachineOffline extends Error {}

export class MachineRelay {
  private upstream: WebSocket;
  private client?: RelayClient;
  private waiting: string[] = [];
  private bytes = 0;
  private large = 0;
  private closed = false;
  private untrack: () => void;
  private timer: ReturnType<typeof setInterval>;
  private stall = new RelayStallClock();
  /** the typing leases the PC behind it granted through this hop and has not ended: pane to grant */
  private readonly leases = new Map<string, number>();
  /**
   * each lease request passed on to the PC behind, by the id this hop gave it there: its pane, the browser's own id, and
   * the browser's epoch it was asked in. An answer goes back only to the request it names, in the epoch it was asked in.
   */
  private readonly asked = new Map<number, { pane: string; id: number | undefined; epoch: number }>();
  private askedIds = 0;
  /** one more each time the browser went away (its carrier suspended): what it asked before is answered to no one */
  private leaseEpoch = 0;
  private cancelOpening: (() => void) | undefined;
  readonly ready: Promise<void>;

  /**
   * `browserSnapshot`: the PC's snapshot frame as the browser is told it, without the token values this
   * server's sidebar rows hide (#2160). Other frames pass as they came.
   */
  constructor(manager: MachineManager, id: string, private readonly readOnly: boolean, private readonly browserSnapshot: (snapshot: SessionSnapshot) => SessionSnapshot,
    private readonly receiptId?: (browser: string) => string | undefined, browser?: string) {
    const endpoint = manager.endpoint(id);
    if (!endpoint) throw new MachineOffline("This PC is disconnected");
    const target = new URL(endpoint.url.replace("http:", "ws:") + "/ws");
    const scoped = !readOnly && browser ? receiptId?.(browser) : undefined;
    if (scoped) target.searchParams.set("receipt_resume_id", scoped);
    this.upstream = authenticatedWebSocket(target.href, endpoint.token);
    this.untrack = manager.trackTerminal(id, () => this.close(SERVICE_RESTART_CLOSE_CODE, "PC disconnected"));
    const failed = () => this.close(SERVICE_RESTART_CLOSE_CODE, "Remote connection failed");
    this.ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { reject(new Error("Remote websocket timed out")); this.close(); }, 15_000);
      // Closing a connecting socket need not deliver its close event immediately.
      this.cancelOpening = () => { clearTimeout(timeout); reject(new Error("Remote websocket closed")); };
      this.upstream.addEventListener("open", socketHandler(() => {
        if (this.readOnly) this.upstream.send(JSON.stringify({ type: "role", mode: "observe" }));
        this.cancelOpening = undefined;
        clearTimeout(timeout); resolve();
      }, failed), { once: true });
      this.upstream.addEventListener("error", socketHandler(() => { reject(new Error("Remote websocket unavailable")); this.close(); }, failed), { once: true });
    });
    this.upstream.onmessage = socketHandler((event: MessageEvent) => {
      const raw = this.told(String(event.data));
      if (this.closed || raw === null) return;
      if (!this.client) {
        const bytes = Buffer.byteLength(raw);
        if (bytes > OUTPUT_HARD_BYTES) this.large += bytes; else this.bytes += bytes;
        if (this.bytes > OUTPUT_HARD_BYTES || this.large > LARGE_REPLY_BYTES) this.close(OUTPUT_STALLED_CLOSE_CODE, "output overflow");
        else this.waiting.push(raw);
      } else this.send(raw);
    }, failed);
    this.upstream.onclose = socketHandler((event: CloseEvent) => this.close(upstreamCloseCode(event.code), event.reason || "Remote connection ended"), failed);
    this.timer = setInterval(() => this.tick(), 100);
    this.timer.unref();
  }
  /**
   * A frame as the browser is told it: a frame that names `tokens` anywhere is read, whatever its key
   * order, and a snapshot among them re-written where a value leaves; a watch-only browser's features frame
   * leaves its `paste_dir`; the agents' browser tabs of a PC from before the built-in browser's removal are told to
   * no one (`OLD_BROWSER_FRAMES`); a features or snapshot frame gets this hop's mark for each feature it lists that this
   * server carries on unchanged (HOP_MARKS: the PC's stamps, and the typing lease's frames both ways), and a `writes` that is no stamp leaves an
   * output frame, its bytes going on; the rest pass unread. A snapshot this server cannot read for those values is told
   * to no one either. null: not told.
   */
  private told(raw: string): string | null {
    if (raw.includes('"lease-grant"') || raw.includes('"lease-end"')) {
      const routed = this.routeLease(raw);
      if (routed === null) return null;
      raw = routed;
    }
    const pasteDir = this.readOnly && raw.includes('"paste_dir"');
    const tabs = raw.includes('"browser-');
    const vouched = VOUCHED.filter((feature) => raw.includes(`"${feature}"`));
    // a key is unescaped only outside a JSON string: this finds the frame's own `writes`, never one in its data
    const writesAt = raw.indexOf('"writes":');
    const oddStamp = writesAt >= 0 && !STAMP_AS_SENT.test(raw.slice(writesAt));
    const tokenKey = raw.includes('"tokens"');
    let decoded: unknown;
    // Snapshot keys may be JSON-escaped (for example, `"\\u0074okens"`). Decode those frames before the
    // fast path so an escaped `tokens` key cannot bypass the browser's redaction transform.
    if (!tokenKey && !pasteDir && !tabs && vouched.length === 0 && !oddStamp) {
      try { decoded = JSON.parse(raw); } catch { return raw; }
      if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded) || (decoded as { type?: unknown }).type !== "snapshot") return raw;
    }
    let message: ServerMessage;
    try { message = (decoded === undefined ? JSON.parse(raw) : decoded) as ServerMessage; } catch { return raw; }
    if (typeof message !== "object" || message === null || Array.isArray(message)) return raw;
    if (message.type === "pty-data" && message.writes !== undefined && parseWriteStamp(message.writes) === null) {
      const { writes: _notStamp, ...bytes } = message;
      return JSON.stringify(bytes);
    }
    let marked = false;
    if (message.type === "snapshot") {
      const snapshot = remoteSnapshot(message.snapshot);
      if (snapshot === null) return null;
      if (snapshot !== message.snapshot) { message = { ...message, snapshot }; marked = true; }
    }
    if (message.type === "features" || message.type === "snapshot") {
      for (const feature of vouched) {
        if (!message.features?.includes(feature)) continue;
        const mark: keyof HopMarks = HOP_MARKS[feature];
        const listed: HopMarks = message;
        message = { ...message, [mark]: (listed[mark] ?? 0) + 1 };
        marked = true;
      }
    }
    if (tabs) {
      const { type, features } = message as { type?: unknown; features?: unknown };
      if (typeof type === "string" && OLD_BROWSER_FRAMES.has(type)) return null;
      // the features frame and a snapshot both list what the PC offers
      if ((message.type === "features" || message.type === "snapshot") && Array.isArray(features) && features.includes("browser-control")) {
        message = { ...message, features: features.filter((feature) => feature !== "browser-control") } as ServerMessage;
      }
      if (!pasteDir && message.type === "features") return JSON.stringify(message);
    }
    // a watch-only browser is not told the PC's upload folder (server/core/socket.ts), whatever its bridge says
    if (message.type === "features" && pasteDir) { const { paste_dir: _folder, ...features } = message; return JSON.stringify(features); }
    if (message.type !== "snapshot") return marked ? JSON.stringify(message) : raw;
    const snapshot = this.browserSnapshot(message.snapshot);
    return snapshot === message.snapshot && !tabs && !marked ? raw : JSON.stringify({ ...message, snapshot });
  }
  tick(now = Date.now()): void {
    if (this.closed) return;
    const client = this.client?.large?.() ? 0 : this.client?.getBufferedAmount() ?? 0;
    const buffered = Math.max(client, this.upstream.bufferedAmount);
    const code = this.stall.sample(buffered, now);
    if (code) this.close(code, "terminal transport stalled");
  }
  bind(client: RelayClient): void {
    this.client = client;
    if (this.closed) { client.close(SERVICE_RESTART_CLOSE_CODE, "Remote connection ended"); return; }
    for (const raw of this.waiting) this.send(raw);
    this.waiting = []; this.bytes = 0; this.large = 0;
  }
  private send(raw: string): void {
    if (this.closed || !this.client) return;
    if (this.client.send(raw) === 0) this.close(OUTPUT_STALLED_CLOSE_CODE, "output delivery failed");
  }
  /**
   * Forwards browser frames with scoped resume IDs only for controlling attachments; raw browser
   * resume IDs and observer resume IDs are stripped. Malformed frames remain upstream's responsibility.
   */
  message(raw: string | Buffer): void {
    if (this.closed) return;
    if (this.upstream.readyState !== WebSocket.OPEN) { this.close(); return; }
    let text = String(raw);
    try {
      const message = JSON.parse(text);
      // asked under an id of this hop's, so its answer is told by the request it answers (routeLease)
      if (message?.type === "lease-request" && typeof message.pane_id === "string") {
        const id = ++this.askedIds;
        this.asked.set(id, { pane: message.pane_id, id: Number.isSafeInteger(message.id) ? message.id as number : undefined, epoch: this.leaseEpoch });
        // a PC behind that never answers: the oldest requests are forgotten, their late answers then retired as stale
        if (this.asked.size > ASKED_KEPT) this.asked.delete(this.asked.keys().next().value!);
        message.id = id;
        text = JSON.stringify(message);
      }
      if (message?.type === "attach") {
        // The bridge authenticates this server's shared token, not the browser's device.
        // Only controlling clients receive a server-scoped receipt identity.
        const id = !this.readOnly && typeof message.receipt_resume_id === "string" ? this.receiptId?.(message.receipt_resume_id) : undefined;
        if (id) message.receipt_resume_id = id;
        else delete message.receipt_resume_id;
        text = JSON.stringify(message);
      } else if (this.readOnly && message?.type === "role") {
        text = JSON.stringify({ type: "role", mode: "observe" });
      } else if (message?.type === "browser-control" || message?.type === "browser-input") {
        // A PC from before the built-in browser's removal still acts on these, and cannot tell who sent them: the
        // relayed socket arrives as this server's trusted bridge, whoever the open LAN let in.
        this.send(JSON.stringify({ type: "error", code: "browser_refused", message: "This server no longer drives a PC's browser tabs" }));
        return;
      }
    } catch {}
    if (this.upstream.bufferedAmount + Buffer.byteLength(text) > OUTPUT_HARD_BYTES) { this.close(OUTPUT_STALLED_CLOSE_CODE, "input overflow"); return; }
    this.upstream.send(text);
  }
  /**
   * A lease answer or ending from the PC behind, as the browser is to be told it, or null: told to no one. An answer
   * (a grant, or an ending with no grant number: a refusal) goes back only to the request its id names (or, with no
   * id, the pane's oldest open one), with the browser's own id, and only in the epoch it was asked in. One to a request
   * from before the browser went away reaches no one, and a grant in it is retired at the PC behind (lease-leave):
   * whether the browser ever drew on it, only it can say, so nothing here says it stopped. An ending with a grant number
   * (expired, timeout, ended) goes on as it is.
   */
  private routeLease(raw: string): string | null {
    let frame: Record<string, unknown>;
    try { frame = JSON.parse(raw) as Record<string, unknown>; } catch { return raw; }
    if (typeof frame !== "object" || frame === null) return raw;
    const { type, pane_id: pane, seq, id } = frame;
    if (typeof pane !== "string") return raw;
    const granted = Number.isSafeInteger(seq) ? seq as number : undefined;
    if (type === "lease-end" && granted !== undefined && id === undefined) {
      if (this.leases.get(pane) === granted) this.leases.delete(pane);
      return raw;
    }
    let key: number | undefined;
    if (Number.isSafeInteger(id)) key = id as number;
    else for (const [open, request] of this.asked) if (request.pane === pane) { key = open; break; }
    const request = key === undefined ? undefined : this.asked.get(key);
    if (key !== undefined) this.asked.delete(key);
    if (request === undefined || request.epoch !== this.leaseEpoch || request.pane !== pane) {
      if (type === "lease-grant" && granted !== undefined) this.leaveUpstream(pane, granted);
      return null;
    }
    if (type === "lease-grant" && granted !== undefined) this.leases.set(pane, granted);
    if (request.id === undefined) delete frame["id"]; else frame["id"] = request.id;
    return JSON.stringify(frame);
  }

  private leaveUpstream(pane: string, seq: number): void {
    if (this.upstream.readyState === WebSocket.OPEN) this.upstream.send(JSON.stringify({ type: "lease-leave", pane_id: pane, seq }));
  }

  /**
   * The browser went away for now (its relay carrier suspended): what it asked before is answered to no one, and each
   * grant it holds through this hop is retired at the PC behind (lease-leave), never renewed there again: a resumed
   * browser asks afresh. Nothing is given back: only the browser can say it stopped, else the PC behind waits for the
   * grant's bound.
   */
  retireLeases(): void {
    this.leaseEpoch++;
    for (const [pane, seq] of this.leases) this.leaveUpstream(pane, seq);
    this.leases.clear();
  }
  close(code = 1000, reason = "Closed"): void {
    if (this.closed) return;
    this.closed = true; clearInterval(this.timer); this.untrack();
    this.cancelOpening?.();
    this.cancelOpening = undefined;
    this.waiting = []; this.bytes = 0; this.large = 0;
    const boundedReason = Buffer.from(reason).subarray(0, 100).toString("utf8");
    this.upstream.close(code, boundedReason); this.client?.close(code, boundedReason);
  }
}
