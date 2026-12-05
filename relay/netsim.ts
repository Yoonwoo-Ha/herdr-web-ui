/**
 * Deterministic in-process network simulator for Ovis relay and direct-carrier regression tests.
 *
 * Models one-way latency, seeded jitter, bandwidth serialization delay (bytes/sec), periodic
 * retransmission stalls, and mid-flight silent blackholes across standard mobile/WAN profiles
 * (LAN, good 5G, lossy 4G, Wi-Fi->5G blackhole handoff, and CGNAT relay-only).
 */
import type { RelaySocket } from "../shared/relay-channel.ts";
import type { Frame, RoomHost, SocketInfo, SocketRequest } from "./core.ts";
import { Room, parseSocketRequest } from "./core.ts";

export interface NetProfile {
  readonly name: string;
  /** Base one-way propagation delay in ms (RTT ~= 2 * oneWayMs). */
  readonly oneWayMs: number;
  /** Symmetric deterministic jitter bound in ms (+/- jitterMs). */
  readonly jitterMs: number;
  /** Link bandwidth in bytes/sec (`Infinity` for unconstrained). */
  readonly bytesPerSec: number;
  /** Inject an extra retransmission stall every N frames (0 disables). */
  readonly stallEvery?: number;
  /** Extra delay (ms) added on a stall frame. */
  readonly stallMs?: number;
  /** When true, silently drops all frames without firing close (blackhole / firewall drop). */
  readonly blackhole?: boolean;
}

export const NETSIM_PROFILES = {
  lan: { name: "lan", oneWayMs: 1, jitterMs: 0, bytesPerSec: 12_500_000 }, // ~2 ms RTT, 100 Mbps
  good5g: { name: "good5g", oneWayMs: 20, jitterMs: 3, bytesPerSec: 6_250_000 }, // ~40 ms RTT, 50 Mbps
  lossy4g: { name: "lossy4g", oneWayMs: 45, jitterMs: 15, bytesPerSec: 625_000, stallEvery: 12, stallMs: 60 }, // ~90 ms RTT, 5 Mbps
  cgnatRelayOnly: { name: "cgnatRelayOnly", oneWayMs: 30, jitterMs: 4, bytesPerSec: 2_500_000 }, // ~60 ms RTT relay, direct blackholed
} as const satisfies Record<string, NetProfile>;

/** Deterministic xorshift32 PRNG for reproducible jitter across runs. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function byteSize(data: string | ArrayBuffer | Uint8Array): number {
  return typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
}

function clonePayload(data: string | ArrayBuffer | Uint8Array): string | ArrayBuffer {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return data.slice().buffer;
  return data.slice(0);
}

interface QueuedDelivery {
  readonly deliverAt: number;
  readonly deliver: () => void;
}

/** A single simulated bidirectional WebSocket pipe between two peers. */
export class SimLink {
  private readonly rng: () => number;
  private blackholed: boolean;
  private frames = 0;
  private aQueueEnd = 0;
  private bQueueEnd = 0;
  private aDeliverEnd = 0;
  private bDeliverEnd = 0;
  private readonly aPending: QueuedDelivery[] = [];
  private readonly bPending: QueuedDelivery[] = [];
  private aTimer: ReturnType<typeof setTimeout> | undefined;
  private bTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly profile: NetProfile, seed = 0x51a7_cafe) {
    this.rng = makeRng(seed);
    this.blackholed = profile.blackhole === true;
  }

  setBlackhole(on: boolean): void { this.blackholed = on; }

  private pump(direction: "a2b" | "b2a"): void {
    const queue = direction === "a2b" ? this.aPending : this.bPending;
    const setTimer = (timer: ReturnType<typeof setTimeout> | undefined) => {
      if (direction === "a2b") this.aTimer = timer;
      else this.bTimer = timer;
    };
    const hasTimer = () => (direction === "a2b" ? this.aTimer : this.bTimer) !== undefined;
    if (hasTimer() || queue.length === 0) return;

    const tick = () => {
      setTimer(undefined);
      while (queue.length > 0) {
        const next = queue[0]!;
        const wait = next.deliverAt - performance.now();
        if (wait > 0.5) {
          setTimer(setTimeout(tick, Math.ceil(wait)));
          return;
        }
        queue.shift();
        if (!this.blackholed) next.deliver();
      }
    };
    const initialWait = queue[0]!.deliverAt - performance.now();
    setTimer(setTimeout(tick, Math.max(0, Math.ceil(initialWait))));
  }

  private schedule(direction: "a2b" | "b2a", bytes: number, deliver: () => void): void {
    if (this.blackholed) return;
    const now = performance.now();
    const serialMs = Number.isFinite(this.profile.bytesPerSec) && this.profile.bytesPerSec > 0
      ? (bytes / this.profile.bytesPerSec) * 1000
      : 0;
    const queueEnd = direction === "a2b" ? this.aQueueEnd : this.bQueueEnd;
    const start = Math.max(now, queueEnd);
    const finish = start + serialMs;
    if (direction === "a2b") this.aQueueEnd = finish;
    else this.bQueueEnd = finish;

    const jitter = this.profile.jitterMs > 0 ? (this.rng() * 2 - 1) * this.profile.jitterMs : 0;
    const stall = this.profile.stallEvery && ++this.frames % this.profile.stallEvery === 0 ? (this.profile.stallMs ?? 0) : 0;
    // TCP/WebSocket is strictly FIFO per direction: clamp delivery time monotonically and drain in queue order.
    const prevDeliver = direction === "a2b" ? this.aDeliverEnd : this.bDeliverEnd;
    const deliverAt = Math.max(prevDeliver, finish + this.profile.oneWayMs + jitter + stall);
    if (direction === "a2b") this.aDeliverEnd = deliverAt;
    else this.bDeliverEnd = deliverAt;
    const queue = direction === "a2b" ? this.aPending : this.bPending;
    queue.push({ deliverAt, deliver });
    this.pump(direction);
  }

  /** Creates a pair of WebSocket-like endpoints connected through this simulated link. */
  pair(): { readonly client: SimSocket; readonly server: SimSocket } {
    const client = new SimSocket(this, "a2b");
    const server = new SimSocket(this, "b2a");
    client.attach(server);
    server.attach(client);
    // Simulate TCP + WS upgrade handshake (1 RTT): queue client.markOpen() on b2a BEFORE server.markOpen()
    // so any initial server frame (server_challenge / assigned) arrives strictly after client.markOpen().
    if (!this.blackholed) {
      this.schedule("a2b", 64, () => {
        this.schedule("b2a", 64, () => client.markOpen());
        server.markOpen();
      });
    }
    return { client, server };
  }

  /** Schedules delivery of a frame or close event in one direction. */
  deliver(direction: "a2b" | "b2a", bytes: number, fn: () => void): void {
    this.schedule(direction, bytes, fn);
  }

  dispose(): void {
    if (this.aTimer) { clearTimeout(this.aTimer); this.aTimer = undefined; }
    if (this.bTimer) { clearTimeout(this.bTimer); this.bTimer = undefined; }
    this.aPending.length = 0;
    this.bPending.length = 0;
  }
}

export class SimSocket implements RelaySocket {
  binaryType: BinaryType = "arraybuffer";
  readyState = 0; // CONNECTING
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private peer: SimSocket | undefined;
  private readonly listeners = new Map<string, Set<EventListener>>();

  constructor(private readonly link: SimLink, private readonly dir: "a2b" | "b2a") {}

  attach(peer: SimSocket): void { this.peer = peer; }

  markOpen(): void {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    const event = new Event("open");
    this.onopen?.(event);
    this.emit("open", event);
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    if (this.readyState !== 1) return;
    const payload = clonePayload(data);
    const size = byteSize(data);
    const target = this.peer;
    if (!target) return;
    this.link.deliver(this.dir, size, () => {
      if (target.readyState !== 1) return;
      const event = new MessageEvent("message", { data: payload });
      target.onmessage?.(event);
      target.emit("message", event);
    });
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    const localClose = new CloseEvent("close", { code, reason, wasClean: true });
    queueMicrotask(() => {
      this.onclose?.(localClose);
      this.emit("close", localClose);
    });
    const target = this.peer;
    if (!target) return;
    this.link.deliver(this.dir, 16, () => {
      if (target.readyState >= 2) return;
      target.readyState = 3;
      const remoteClose = new CloseEvent("close", { code, reason, wasClean: true });
      target.onclose?.(remoteClose);
      target.emit("close", remoteClose);
    });
  }

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  private emit(type: string, event: Event): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

/** An in-process Ovis relay (`Room`) reachable over simulated network links. */
export class SimRelay {
  private readonly rooms = new Map<string, { room: Room<SimSocket>; sockets: Set<SimSocket>; infos: WeakMap<SimSocket, SocketInfo> }>();
  private readonly links = new Set<SimLink>();

  constructor(private readonly enableWarm = true) {}

  private roomFor(serverId: string) {
    let entry = this.rooms.get(serverId);
    if (!entry) {
      const sockets = new Set<SimSocket>();
      const infos = new WeakMap<SimSocket, SocketInfo>();
      const host: RoomHost<SimSocket> = {
        sockets: () => sockets,
        info: (s) => infos.get(s) ?? null,
        setInfo: (s, info) => { infos.set(s, info); },
        send: (s, frame: Frame) => {
          // Optionally hide `warm` in `sync` to measure cold vs warm socket RTT differences.
          if (!this.enableWarm && typeof frame === "string" && frame.includes('"type":"sync"')) {
            const parsed = JSON.parse(frame) as Record<string, unknown>;
            delete parsed["warm"];
            s.send(JSON.stringify(parsed));
            return;
          }
          s.send(frame);
        },
        close: (s, code, reason) => { s.close(code, reason); },
        now: () => Date.now(),
      };
      entry = { room: new Room(host), sockets, infos };
      this.rooms.set(serverId, entry);
    }
    return entry;
  }

  /** Dials this simulated relay over `profile`, returning a WebSocket-like endpoint + its link controller. */
  connect(url: string, profile: NetProfile, seed?: number): { readonly socket: SimSocket; readonly link: SimLink } {
    const parsed = parseSocketRequest(new URL(url));
    if ("error" in parsed) throw new Error(parsed.error);
    const link = new SimLink(profile, seed);
    this.links.add(link);
    const { client, server } = link.pair();
    const entry = this.roomFor(parsed.server_id);
    const request: SocketRequest = parsed;
    server.onopen = () => {
      entry.sockets.add(server);
      entry.room.open(server, request);
    };
    server.onmessage = (event) => {
      entry.room.message(server, event.data as Frame);
    };
    server.onclose = () => {
      entry.room.closed(server);
      entry.sockets.delete(server);
    };
    return { socket: client, link };
  }

  stop(): void {
    for (const link of this.links) link.dispose();
    this.links.clear();
  }
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}
