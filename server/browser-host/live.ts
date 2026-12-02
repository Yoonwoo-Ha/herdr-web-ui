/**
 * Watching an agent's tab of the browser a PC's server runs (server/browser-host/host.ts) as it changes: the tab's
 * pictures (JPEG, binary messages) on a WebSocket of its own at LIVE_PATH, which is not `/ws`, so the relay carries them
 * behind the terminal (shared/relay-mux-engine.ts `classify`). Pictures come only while someone watches and only as
 * fast as the viewer takes them, and the browser is told to draw the next only once one was sent (`ready`). A direct
 * viewer says `{"type":"ack"}` for each picture it drew; a viewer through the relay says nothing, as each word of its
 * would cost the relay's Durable Object a wake and its transport receipts two more: the next picture goes once the
 * socket holds none of the one before (the relay's own receipt came). Through the relay a viewer is also held to RELAY:
 * few, small pictures, a pause after IDLE_MS until it says `{"type":"resume"}`, and an end after MAX_MS.
 *
 * Told to the viewer as text: first `{"type":"hello","ack":boolean}` (whether it acks), then
 * `{"type":"paused","reason":"slow"|"idle"}` and `{"type":"ended","reason":"closed"|"time"|"busy"|"none"|"large"}` (`large`: no picture fits RELAY's size, even the smallest).
 */
export const LIVE_PATH = "/api/browser/live";

export interface LiveLimits {
  fps: number;
  /** while a person holds the tab (control.ts), whose clicks want to be seen soon */
  controlFps: number;
  /** the viewer acks each picture; else the socket's own buffer says when the one before has gone */
  ack: boolean;
  maxWidth: number;
  quality: number;
  /** a larger picture is not sent: the browser is asked for smaller ones */
  maxFrameBytes: number;
  /** without a `resume` for this long, pictures pause; null: never */
  idleMs: number | null;
  /** the watch ends after this long; null: never */
  maxMs: number | null;
}

export const DIRECT: LiveLimits = { fps: 15, controlFps: 15, ack: true, maxWidth: 1280, quality: 60, maxFrameBytes: 256 * 1024, idleMs: null, maxMs: null };
export const RELAY: LiveLimits = { fps: 2, controlFps: 5, ack: false, maxWidth: 960, quality: 40, maxFrameBytes: 15 * 1024, idleMs: 5 * 60_000, maxMs: 30 * 60_000 };
/** a picture the viewer has not taken for this long pauses the watch until it does */
export const ACK_WAIT_MS = 5000;
/** at most this many viewers of one tab */
export const MAX_VIEWERS = 4;
/** pictures too large in a row, with the browser at its smallest, before the watch ends */
export const TOO_LARGE_IN_A_ROW = 5;

export type LiveEndReason = "closed" | "time" | "busy" | "none" | "large";

/** one end of a live watch on a socket of its own: a viewer here, or the way to another PC's (server/browser-host/live-proxy.ts) */
export interface LiveEnd {
  open(socket: LiveSocket): void;
  message(raw: string | Uint8Array): void;
  close(): void;
}

export interface LiveSocket {
  send(message: string | Uint8Array): unknown;
  close(code?: number, reason?: string): void;
  /** bytes sent and not yet taken by the other end */
  getBufferedAmount(): number;
}

/** what a viewer needs of the tab it watches (server/browser-host/host.ts TabCast) */
export interface LiveSource {
  /** the viewer took a picture: the browser may draw the next */
  ready(): void;
  /** a picture was too large for a viewer: ask for smaller ones; false when they are as small as they go */
  smaller(): boolean;
  /** the tab's last picture, for a viewer that came after it (a page that does not change draws no other) */
  latest(): Uint8Array | null;
  leave(viewer: LiveViewer): void;
}

export interface LiveClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

const realClock: LiveClock = { now: () => Date.now(), setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

export class LiveViewer implements LiveEnd {
  private socket: LiveSocket | null = null;
  private source: LiveSource | null = null;
  private pending: Uint8Array | null = null;
  private awaiting = false;
  private paused: "slow" | "idle" | null = null;
  private lastSent = Number.NEGATIVE_INFINITY;
  private pumpTimer: unknown = null;
  private ackTimer: unknown = null;
  private idleTimer: unknown = null;
  private endTimer: unknown = null;
  private ended = false;
  private tooLarge = 0;
  /** since when the socket, without acks, still held a picture */
  private blockedSince: number | null = null;
  /** a person holds the tab: pictures at `controlFps` */
  controlled = false;

  /** `join`: the tab's pictures for this viewer, or why there are none */
  constructor(readonly tab: string, readonly limits: LiveLimits, private join: (viewer: LiveViewer) => LiveSource | "none" | "busy", private clock: LiveClock = realClock) {}

  /** a viewer takes a picture now: not paused, the one before taken, and its pace allows */
  get waiting(): boolean {
    return !this.ended && this.paused === null && !this.awaiting && this.clock.now() >= this.lastSent + 1000 / this.fps;
  }

  private get fps(): number {
    return this.controlled ? this.limits.controlFps : this.limits.fps;
  }

  open(socket: LiveSocket): void {
    this.socket = socket;
    socket.send(JSON.stringify({ type: "hello", ack: this.limits.ack }));
    const joined = this.join(this);
    if (typeof joined === "string") return this.end(joined);
    this.source = joined;
    this.idle();
    const latest = joined.latest();
    if (latest !== null) this.offer(latest);
    if (this.limits.maxMs !== null) this.endTimer = this.clock.setTimeout(() => this.end("time"), this.limits.maxMs);
  }

  message(raw: string | Uint8Array): void {
    let message: { type?: unknown };
    try {
      message = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)) as { type?: unknown };
    } catch {
      return;
    }
    if (message.type === "ack" && this.awaiting) {
      this.awaiting = false;
      this.clock.clearTimeout(this.ackTimer);
      if (this.paused === "slow") this.paused = null;
      this.source?.ready();
      this.pump();
    } else if (message.type === "resume") {
      if (this.paused === "idle") this.paused = null;
      this.idle();
      this.pump();
    }
  }

  /** the tab's newest picture: sent when the viewer takes one and the pace allows, else kept over the one before; false when not taken */
  offer(picture: Uint8Array): boolean {
    if (this.ended) return false;
    if (picture.length > this.limits.maxFrameBytes) {
      const shrinking = this.source?.smaller() ?? false;
      this.tooLarge = shrinking ? 0 : this.tooLarge + 1;
      if (this.tooLarge >= TOO_LARGE_IN_A_ROW) this.end("large");
      return false;
    }
    this.tooLarge = 0;
    this.pending = picture;
    this.pump();
    return true;
  }

  /** the tab went away, or the server stops */
  end(reason: LiveEndReason): void {
    if (this.ended) return;
    this.ended = true;
    for (const timer of [this.pumpTimer, this.ackTimer, this.idleTimer, this.endTimer]) this.clock.clearTimeout(timer);
    this.socket?.send(JSON.stringify({ type: "ended", reason }));
    this.socket?.close(1000, reason);
    this.leave();
  }

  /** the viewer's socket closed */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    for (const timer of [this.pumpTimer, this.ackTimer, this.idleTimer, this.endTimer]) this.clock.clearTimeout(timer);
    this.leave();
  }

  private leave(): void {
    const source = this.source;
    this.source = null;
    source?.leave(this);
  }

  private idle(): void {
    if (this.limits.idleMs === null) return;
    this.clock.clearTimeout(this.idleTimer);
    this.idleTimer = this.clock.setTimeout(() => this.pause("idle"), this.limits.idleMs);
  }

  private pause(reason: "slow" | "idle"): void {
    if (this.ended || this.paused !== null) return;
    this.paused = reason;
    this.socket?.send(JSON.stringify({ type: "paused", reason }));
  }

  private pump(): void {
    if (this.ended || this.socket === null || this.pumpTimer !== null) return;
    if (!this.limits.ack) {
      // without acks the socket says whether the one before has gone: held longer than ACK_WAIT_MS, the watch pauses as slow,
      // and goes on once it has
      if (this.socket.getBufferedAmount() > 0) {
        this.blockedSince ??= this.clock.now();
        if (this.clock.now() - this.blockedSince >= ACK_WAIT_MS) this.pause("slow");
        if (this.pending !== null || this.paused === "slow") this.later(1000 / this.fps);
        return;
      }
      this.blockedSince = null;
      if (this.paused === "slow") this.paused = null;
    }
    if (this.paused !== null || this.awaiting || this.pending === null) return;
    const wait = this.lastSent + 1000 / this.fps - this.clock.now();
    if (wait > 0) return this.later(wait);
    const picture = this.pending;
    this.pending = null;
    this.lastSent = this.clock.now();
    this.socket.send(picture);
    if (this.limits.ack) {
      this.awaiting = true;
      this.ackTimer = this.clock.setTimeout(() => this.pause("slow"), ACK_WAIT_MS);
    } else {
      this.source?.ready();
    }
  }

  private later(ms: number): void {
    this.pumpTimer = this.clock.setTimeout(() => { this.pumpTimer = null; this.pump(); }, ms);
  }
}
