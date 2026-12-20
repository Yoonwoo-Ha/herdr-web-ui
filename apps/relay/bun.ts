/**
 * The Ovis relay as a plain Bun server, over the same core as the Cloudflare Worker: for the tests
 * and for anyone running their own relay (`bun apps/relay/bun.ts --port 8787`, behind a TLS proxy;
 * README.md). It keeps everything in memory and stores nothing.
 */
import type { ServerWebSocket } from "bun";
import { hostMatchesPublicOrigin, resolveClientAddress, sourceTag, type PublicOrigin, type TrustedProxy } from "./address.ts";
import { CLOSE, MAX_MESSAGE_BYTES, Room, admit, type Limiters, type RoomAuthorization, type RoomMeter, type SocketInfo, type SocketRequest } from "./core.ts";
import { PairRoom, PAIR_GUEST_GAP_MS, type PairInfo, type PairSocketRequest } from "./pair-room.ts";
import { memoryLimiters, relayFlags, relayLimits, relayLimitsFromArgs, relayPassFromArgs, relayPublicOriginFromArgs, relayTrustedProxiesFromArgs, type BunRelayLimits } from "./bun-limits.ts";
import { RelayMeter, relayMeterFromArgs } from "./meter.ts";
import { passPolicy, type PassPolicy } from "./pass.ts";

interface SocketData { request: SocketRequest | PairSocketRequest; info: SocketInfo | PairInfo | null; address: string }
type Socket = ServerWebSocket<SocketData>;

export interface BunRelayOptions {
  port?: number;
  hostname?: string;
  limiters?: Limiters;
  limits?: Partial<BunRelayLimits>;
  pairGuestGapMs?: number;
  /** which PCs get in by their relay pass (pass.ts); every PC without it */
  pass?: PassPolicy;
  /** optional per-PC monthly byte quota and control-channel separation (meter.ts) */
  meter?: RoomMeter;
  /** trusted reverse proxies whose X-Forwarded-For / X-Real-IP headers may supply the client IP; empty ignores forwarding headers */
  trustedProxies?: readonly TrustedProxy[];
  /** expected public origin: rejects mismatched Host headers on WS endpoints with 421 Misdirected Request */
  publicOrigin?: PublicOrigin;
  /** overrides socket.getBufferedAmount() for deterministic backpressure tests */
  bufferedAmount?: (socket: Socket) => number;
}

export interface BunRelay {
  readonly port: number;
  stop(): Promise<void>;
}

const SWEEP_MS = 10_000;
const METER_SAVE_MS = 60_000;

export function startBunRelay(options: BunRelayOptions = {}): BunRelay {
  const limits = relayLimits(options.limits);
  const limiters = options.limiters ?? memoryLimiters(limits);
  const rooms = new Map<string, { room: Room<Socket> | PairRoom<Socket>; sockets: Set<Socket>; pending: number }>();
  const pass = options.pass;
  const meter = options.meter;
  const trustedProxies = options.trustedProxies ?? [];
  const publicOrigin = options.publicOrigin;
  const sourceKey = crypto.getRandomValues(new Uint8Array(32));
  const customBuffered = options.bufferedAmount !== undefined;
  const bufferedOf = options.bufferedAmount ?? ((socket: Socket) => socket.getBufferedAmount());
  const keyOf = (request: SocketRequest | PairSocketRequest) => "kind" in request ? `pair:${request.nameplate}` : request.server_id;
  let socketCount = 0;
  let pcRoomCount = 0;
  let pairRoomCount = 0;
  const byAddress = new Map<string, number>();
  const allSockets = new Set<Socket>();
  const addressSockets = new Map<string, Set<Socket>>();
  /** only sockets currently holding queued outbound bytes (O(1) common case on send when empty) */
  const backpressured = new Set<Socket>();
  const backpressuredByAddress = new Map<string, Set<Socket>>();
  /** sockets closed for backpressure: their queued bytes are on their way out, and no longer count against anyone */
  const reclaiming = new Set<Socket>();
  const markBackpressured = (socket: Socket): void => {
    if (reclaiming.has(socket)) return;
    backpressured.add(socket);
    let group = backpressuredByAddress.get(socket.data.address);
    if (!group) { group = new Set(); backpressuredByAddress.set(socket.data.address, group); }
    group.add(socket);
  };
  const clearBackpressured = (socket: Socket): void => {
    if (!backpressured.delete(socket)) return;
    const group = backpressuredByAddress.get(socket.data.address);
    group?.delete(socket);
    if (group && group.size === 0) backpressuredByAddress.delete(socket.data.address);
  };
  const deleteRoom = (key: string): void => {
    if (!rooms.delete(key)) return;
    if (key.startsWith("pair:")) pairRoomCount--;
    else pcRoomCount--;
  };
  const queuedIn = (group: Iterable<Socket>): number => {
    let sum = 0;
    for (const s of group) if (!reclaiming.has(s)) sum += bufferedOf(s);
    return sum;
  };
  /** the socket of `group` holding the most queued bytes: a full shared budget is taken back from it */
  const heaviest = (group: Iterable<Socket>): Socket | undefined => {
    let top: Socket | undefined;
    let most = -1;
    for (const s of group) {
      if (reclaiming.has(s)) continue;
      const queued = bufferedOf(s);
      if (queued > most) { most = queued; top = s; }
    }
    return top;
  };
  const stalled = (socket: Socket): void => {
    if (reclaiming.has(socket)) return;
    reclaiming.add(socket);
    clearBackpressured(socket);
    queueMicrotask(() => rooms.get(keyOf(socket.data.request))?.room.end(socket, CLOSE.TRY_AGAIN, "backpressure limit"));
  };
  const frameBytes = (frame: string | ArrayBuffer | Uint8Array): number => typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;
  const release = (address: string) => {
    const left = (byAddress.get(address) ?? 1) - 1;
    if (left > 0) byAddress.set(address, left);
    else byAddress.delete(address);
  };
  const roomOf = (request: SocketRequest | PairSocketRequest) => {
    const key = keyOf(request);
    let entry = rooms.get(key);
    if (!entry) {
      const sockets = new Set<Socket>();
      const common = {
        sockets: () => sockets,
        send: (socket: Socket, frame: string | ArrayBuffer | Uint8Array) => {
          if (reclaiming.has(socket)) return;
          const size = frameBytes(frame);
          if (bufferedOf(socket) + size > limits.maxBackpressureBytes) { stalled(socket); return; }
          if (size > limits.maxQueuedPerAddressBytes || size > limits.maxQueuedBytes) { stalled(socket); return; }
          // a full address or relay budget is taken back from the socket that holds the most of it, which is the
          // stalled one: a recipient with nothing queued is not closed for another socket's bytes
          const addrGroup = customBuffered
            ? (addressSockets.get(socket.data.address) ?? [socket])
            : backpressuredByAddress.get(socket.data.address);
          const allGroup = customBuffered ? allSockets : backpressured;
          const shared: [Iterable<Socket>, number][] = [];
          if (addrGroup !== undefined) shared.push([addrGroup, limits.maxQueuedPerAddressBytes]);
          if (customBuffered || allGroup.size > 0) shared.push([allGroup, limits.maxQueuedBytes]);
          for (const [group, budget] of shared) {
            if (queuedIn(group) + size <= budget) continue;
            const holder = heaviest(group) ?? socket;
            stalled(holder);
            if (holder === socket) return;
          }
          // Bun answers 0 for a dropped frame, -1 when backpressured, and 0 for an empty one it sent
          const result = socket.send(frame);
          if (result === 0 && size > 0) stalled(socket);
          else if (!customBuffered) {
            if (result === -1 || socket.getBufferedAmount() > 0) markBackpressured(socket);
            else clearBackpressured(socket);
          }
        },
        close: (socket: Socket, code: number, reason: string) => { socket.close(code, reason); },
        now: () => Date.now(),
      };
      // a room's pass authorization lives as long as the room, which a reconnecting PC opens again with its pass
      let until: RoomAuthorization | null = null;
      const room = "kind" in request
        ? new PairRoom<Socket>({ ...common, info: (socket) => socket.data.info as PairInfo | null, setInfo: (socket, info) => { socket.data.info = info; }, ...(pass ? { pass } : {}) }, options.pairGuestGapMs ?? PAIR_GUEST_GAP_MS)
        : new Room<Socket>({ ...common, info: (socket) => socket.data.info as SocketInfo | null, setInfo: (socket, info) => { socket.data.info = info; },
          ...(pass ? { pass: { policy: pass, until: () => until, setUntil: (value: RoomAuthorization) => { until = value; } } } : {}),
          ...(meter ? { meter } : {}) });
      entry = { room, sockets, pending: 0 };
      rooms.set(key, entry);
      if (key.startsWith("pair:")) pairRoomCount++;
      else pcRoomCount++;
    }
    return entry;
  };
  const openIn = (room: Room<Socket> | PairRoom<Socket>, socket: Socket) => {
    const request = socket.data.request;
    if (room instanceof PairRoom) { if ("kind" in request) room.open(socket, request); }
    else if (!("kind" in request)) {
      const source = request.role === "client" && socket.data.address !== "" ? sourceTag(socket.data.address, sourceKey) : undefined;
      room.open(socket, source === undefined ? request : { ...request, source });
    }
  };

  const server = Bun.serve<SocketData>({
    port: options.port ?? 0,
    hostname: options.hostname ?? "127.0.0.1",
    async fetch(request, bunServer) {
      if (publicOrigin !== undefined) {
        const pathname = new URL(request.url).pathname;
        if (pathname !== "/health" && !hostMatchesPublicOrigin(request.headers.get("host"), publicOrigin)) {
          return new Response("misdirected request", { status: 421, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
        }
      }
      const peer = bunServer.requestIP(request)?.address ?? "";
      const address = resolveClientAddress(peer, request, trustedProxies);
      const admitted = await admit(request, address, limiters, pass);
      if (admitted instanceof Response) return admitted;
      // refused, never evicted: a socket already open (a signed-in phone, its PC) keeps its place
      if ((byAddress.get(address) ?? 0) >= limits.maxSocketsPerAddress) {
        return new Response("too many open connections from this address", { status: 429, headers: { "retry-after": "60", "cache-control": "no-store" } });
      }
      const pairing = "kind" in admitted;
      // a pairing room needs no PC's key to open, so it never takes one of the places PCs connect to
      const kindCount = pairing ? pairRoomCount : pcRoomCount;
      if (socketCount >= limits.maxSockets || (!rooms.has(keyOf(admitted)) && kindCount >= (pairing ? limits.maxPairRooms : limits.maxRooms))) {
        return new Response("relay capacity reached", { status: 503, headers: { "retry-after": "60", "cache-control": "no-store" } });
      }
      // Reserve synchronously before upgrading: concurrent fetches cannot oversubscribe either cap.
      const entry = roomOf(admitted);
      entry.pending++;
      socketCount++;
      byAddress.set(address, (byAddress.get(address) ?? 0) + 1);
      if (bunServer.upgrade(request, { data: { request: admitted, info: null, address } })) return undefined;
      entry.pending--;
      socketCount--;
      release(address);
      if (entry.pending === 0 && entry.sockets.size === 0) deleteRoom(keyOf(admitted));
      return new Response("expected a WebSocket upgrade", { status: 426 });
    },
    websocket: {
      // Relay forwards incompressible E2EE Noise ciphertext; never burn CPU/memory on per-message deflate.
      perMessageDeflate: false,
      // the room closes a frame over MAX_MESSAGE_BYTES with 1009; Bun's own cap only cuts the
      // connection (1006), so it stays well above for frames far too big to read at all
      maxPayloadLength: 16 * MAX_MESSAGE_BYTES,
      // a peer that cannot keep up is closed rather than having frames dropped
      backpressureLimit: limits.maxBackpressureBytes,
      closeOnBackpressureLimit: true,
      // the room closes idle sockets itself (IDLE_MS), as on Cloudflare
      idleTimeout: 0,
      open(socket) {
        const entry = roomOf(socket.data.request);
        entry.pending--;
        entry.sockets.add(socket);
        allSockets.add(socket);
        let group = addressSockets.get(socket.data.address);
        if (!group) { group = new Set(); addressSockets.set(socket.data.address, group); }
        group.add(socket);
        openIn(entry.room, socket);
      },
      message(socket, message) {
        void rooms.get(keyOf(socket.data.request))?.room.message(socket, message);
      },
      drain(socket) {
        if (socket.getBufferedAmount() === 0) clearBackpressured(socket);
      },
      close(socket) {
        const key = keyOf(socket.data.request);
        const entry = rooms.get(key);
        allSockets.delete(socket);
        reclaiming.delete(socket);
        clearBackpressured(socket);
        const group = addressSockets.get(socket.data.address);
        group?.delete(socket);
        if (group && group.size === 0) addressSockets.delete(socket.data.address);
        if (!entry) return;
        entry.room.closed(socket);
        entry.sockets.delete(socket);
        socketCount--;
        release(socket.data.address);
        if (entry.pending === 0 && entry.sockets.size === 0) deleteRoom(key);
      },
    },
  });
  const sweep = setInterval(() => { for (const { room } of rooms.values()) room.sweep(); }, SWEEP_MS);
  const meterFlush = meter instanceof RelayMeter && meter.statePath ? setInterval(() => { meter.save(); }, METER_SAVE_MS) : undefined;

  return {
    port: server.port!,
    async stop() {
      clearInterval(sweep);
      if (meterFlush) clearInterval(meterFlush);
      if (meter instanceof RelayMeter) meter.save();
      await server.stop(true);
    },
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  // every flag is checked here first: an unknown one or one without its value stops the relay before it listens
  const flags = relayFlags(args);
  const port = Number(flags.port ?? process.env["PORT"] ?? 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Usage: bun apps/relay/bun.ts [--port N] [--hostname H]");
  const hostname = flags.hostname ?? "127.0.0.1";
  const meterConfig = relayMeterFromArgs(args, process.env);
  const meter = meterConfig ? new RelayMeter(meterConfig) : undefined;
  const trustedProxies = relayTrustedProxiesFromArgs(args, process.env);
  const publicOrigin = relayPublicOriginFromArgs(args, process.env);
  const relay = startBunRelay({
    port, hostname, limits: relayLimitsFromArgs(args, process.env), pass: await passPolicy(relayPassFromArgs(args, process.env)),
    ...(meter ? { meter } : {}), ...(trustedProxies.length > 0 ? { trustedProxies } : {}), ...(publicOrigin ? { publicOrigin } : {}),
  });
  console.log(`Ovis relay listening on http://${hostname}:${relay.port}`);
  const stop = () => { void relay.stop().then(() => process.exit(0)); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
