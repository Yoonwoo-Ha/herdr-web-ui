import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { answerServerChallenge } from "../../packages/crypto/relay-server-proof.ts";
import { RELAY_NEW_SESSIONS_REFUSED, RELAY_PASS_HEADER, RELAY_PASS_LIFETIME_S, RELAY_PASS_SKEW_S, signRelayPass, SERVER_PROOF_CLOSE, SERVER_PROOF_MS } from "../../packages/protocol/relay-pass.ts";
import { IDLE_MS, KEEPALIVE_PING, KEEPALIVE_PONG } from "./room-wire.ts";
import { CLOSE, HANDSHAKE_MS, MAX_CLIENTS, MAX_MESSAGE_BYTES, MAX_PENDING, MAX_PROVING, OFFLINE_WAIT_MS, USAGE_REPORT_MS, WARM_QUIET_MS, parseSocketRequest, type Frame } from "./core.ts";
import { answerChallenge, newServer, type TestServer } from "./relay-test-client.ts";
import { RelayRoom, handle, usageKey, type Env, type HibernatableSocket, type RelayState } from "./worker.ts";

class FakeSocket implements HibernatableSocket {
  sent: Frame[] = [];
  closedWith: { code: number; reason: string } | null = null;
  closes = 0;
  /** calls to accept(): a socket taken that way keeps its Durable Object awake */
  accepts = 0;
  /** the far end vanished without a TCP close: a close sent to it is never answered, so the runtime keeps listing the socket */
  peerGone = false;
  get readyState(): number {
    return this.closedWith === null ? WebSocket.OPEN : this.peerGone ? WebSocket.CLOSING : WebSocket.CLOSED;
  }
  private attachment: unknown = null;
  send(frame: Frame) {
    if (this.closedWith) throw new Error("socket closed");
    this.sent.push(frame);
  }
  close(code = 1005, reason = "") {
    this.closes++;
    if (this.closedWith) throw new Error("already closed");
    this.closedWith = { code, reason };
  }
  accept() { this.accepts++; }
  serializeAttachment(value: unknown) { this.attachment = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.attachment); }
  json(index: number) { return JSON.parse(this.sent[index] as string) as Record<string, unknown>; }
}

const runtime = globalThis as unknown as Record<string, unknown>;
const saved = { WebSocketPair: runtime["WebSocketPair"], WebSocketRequestResponsePair: runtime["WebSocketRequestResponsePair"] };
const pairs: { 0: FakeSocket; 1: FakeSocket }[] = [];
/** the runtime's WebSocketRequestResponsePair: workerd takes only its own instances as an auto-response */
class FakeAutoResponse { constructor(readonly request: string, readonly response: string) {} }
beforeAll(() => {
  runtime["WebSocketPair"] = class { 0 = new FakeSocket(); 1 = new FakeSocket(); constructor() { pairs.push(this); } };
  runtime["WebSocketRequestResponsePair"] = FakeAutoResponse;
});
afterAll(() => Object.assign(runtime, saved));
afterEach(() => setSystemTime());

/** DurableObjectState over the fake sockets; it outlives a RelayRoom as the real one outlives an eviction */
function fakeState() {
  const sockets: FakeSocket[] = [];
  const keepalive = new Map<HibernatableSocket, Date>();
  const stored = new Map<string, unknown>();
  const reads: string[] = [];
  const state: RelayState & { autoResponse: unknown; alarm: number | null; ready: Promise<unknown> } = {
    autoResponse: null,
    alarm: null,
    ready: Promise.resolve(),
    abort: (reason, options) => {
      expect(options.retryAlarm).toBe(false);
      throw new Error(reason);
    },
    blockConcurrencyWhile: <T>(callback: () => Promise<T>) => (state.ready = callback()) as Promise<T>,
    acceptWebSocket: (socket: HibernatableSocket) => { sockets.push(socket as FakeSocket); },
    // the runtime stops listing a socket once its close is through, which a vanished peer never answers
    getWebSockets: () => sockets.filter((socket) => !socket.closedWith || socket.peerGone),
    setWebSocketAutoResponse: (pair?: unknown) => { state.autoResponse = pair; },
    getWebSocketAutoResponseTimestamp: (socket: HibernatableSocket) => keepalive.get(socket) ?? null,
    storage: {
      getAlarm: async () => state.alarm,
      setAlarm: async (time: number) => { state.alarm = time; },
      get: async <T>(key: string) => { reads.push(key); return stored.get(key) as T | undefined; },
      put: async <T>(key: string, value: T) => { stored.set(key, value); },
    },
  };
  return { state, sockets, keepalive, stored, reads };
}

const PC = newServer();
const SERVER = PC.serverId;
const url = (query: string) => `https://relay.test/v1/ws?server_id=${SERVER}&v=1&${query}`;
const proof = (server: TestServer = PC) => `proof=1&public_key=${server.publicKey}`;
const upgrade = { headers: { upgrade: "websocket" } };

async function connect(room: RelayRoom, fake: ReturnType<typeof fakeState>, query: string): Promise<FakeSocket> {
  const response = await room.fetch(new Request(url(query), upgrade));
  expect(response.status).toBe(101);
  return fake.sockets.at(-1)!;
}

async function connectServer(room: RelayRoom, fake: ReturnType<typeof fakeState>, connectionId: string | null = null, offered: TestServer = PC, answerWith: TestServer = offered): Promise<FakeSocket> {
  const socket = await connect(room, fake, `role=server${connectionId === null ? "" : `&connection_id=${connectionId}`}&${proof(offered)}`);
  const challenge = socket.sent[0];
  const answer = challenge === undefined ? null : answerChallenge(challenge, offered, connectionId, answerWith.secretKey);
  if (answer) {
    socket.sent.shift();
    void room.webSocketMessage(socket, answer);
  }
  return socket;
}

async function connectPair(room: RelayRoom, fake: ReturnType<typeof fakeState>) {
  const client = await connect(room, fake, "role=client");
  const { connection_id } = client.json(0) as { connection_id: string };
  return { client, connection_id, data: await connectServer(room, fake, connection_id) };
}

const generationOf = (control: FakeSocket) => (control.json(0) as { warm: string }).warm;

async function connectWarm(room: RelayRoom, fake: ReturnType<typeof fakeState>, generation: string, role: "warm" | "control" | "data" = "warm"): Promise<FakeSocket> {
  const socket = await connect(room, fake, `role=server&warm=${generation}&${proof()}`);
  const answer = answerServerChallenge(socket.sent.shift(), PC.secretKey, { server_id: SERVER, role, connection_id: role === "control" ? null : generation });
  if (answer) void room.webSocketMessage(socket, answer);
  return socket;
}

function closeFromFar(room: RelayRoom, socket: FakeSocket) {
  socket.closedWith ??= { code: 1000, reason: "" };
  room.webSocketClose(socket);
}

describe("relay warm sockets", () => {
  test("a client arriving takes the PC's proven warm socket at once, and the control socket hears nothing of it", async () => {
    const fake = fakeState();
    let room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    const warm = await connectWarm(room, fake, generationOf(control));
    expect(warm.sent).toEqual([]);
    expect(warm.closedWith).toBeNull();
    room = new RelayRoom(fake.state);
    const client = await connect(room, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    expect(warm.json(0)).toEqual({ type: "bound", connection_id });
    expect(control.sent).toHaveLength(1);
    void room.webSocketMessage(client, "hello");
    room = new RelayRoom(fake.state);
    void room.webSocketMessage(warm, "ready");
    expect(warm.sent.slice(1)).toEqual(["hello"]);
    expect(client.sent.slice(1)).toEqual(["ready"]);
    const next = await connect(room, fake, "role=client");
    expect(control.json(control.sent.length - 1)).toEqual({ type: "connected", connection_id: (next.json(0) as { connection_id: string }).connection_id });
    closeFromFar(room, client);
    expect(warm.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(control.json(control.sent.length - 1)).toEqual({ type: "disconnected", connection_id });
  });

  test("a warm socket the PC stopped keeping alive is not handed to a client, which is announced instead", async () => {
    const start = new Date("2026-11-05T12:00:00Z");
    setSystemTime(start);
    const fake = fakeState();
    let room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    const generation = generationOf(control);
    const kept = await connectWarm(room, fake, generation);
    // kept alive by its pings, the last one answered by the runtime itself, after an eviction
    setSystemTime(new Date(start.getTime() + 20_000));
    void room.webSocketMessage(kept, KEEPALIVE_PING);
    room = new RelayRoom(fake.state);
    setSystemTime(new Date(start.getTime() + 40_000));
    fake.keepalive.set(kept, new Date(start.getTime() + 39_000));
    const first = await connect(room, fake, "role=client");
    expect(kept.json(kept.sent.length - 1)).toEqual({ type: "bound", connection_id: (first.json(0) as { connection_id: string }).connection_id });
    const quiet = await connectWarm(room, fake, generation);
    setSystemTime(new Date(start.getTime() + 40_000 + WARM_QUIET_MS));
    const second = await connect(room, fake, "role=client");
    expect(quiet.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(quiet.sent).toEqual([]);
    expect(control.json(control.sent.length - 1)).toEqual({ type: "connected", connection_id: (second.json(0) as { connection_id: string }).connection_id });
  });

  test("a warm socket needs a warm proof of its generation, and one at a time waits", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    for (const query of [`warm=1`, `warm=${"ab".repeat(16)}&connection_id=${"ab".repeat(16)}`]) {
      expect(parseSocketRequest(new URL(url(`role=server&${query}`)))).toHaveProperty("error");
    }
    const control = await connectServer(room, fake);
    const generation = generationOf(control);
    for (const role of ["control", "data"] as const) {
      const forged = await connectWarm(room, fake, generation, role);
      expect(forged.closedWith?.code).toBe(SERVER_PROOF_CLOSE);
    }
    const stranger = await connectWarm(room, fake, "cd".repeat(16));
    expect(stranger.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    const first = await connectWarm(room, fake, generation);
    const second = await connectWarm(room, fake, generation);
    expect(first.closedWith?.code).toBe(CLOSE.POLICY);
    expect(second.closedWith).toBeNull();
  });

  test("a warm socket goes with the control socket it was opened under, proven or still proving", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    const old = generationOf(control);
    const proven = await connectWarm(room, fake, old);
    const proving = await connect(room, fake, `role=server&warm=${old}&${proof()}`);
    const late = answerServerChallenge(proving.sent.shift(), PC.secretKey, { server_id: SERVER, role: "warm", connection_id: old });
    const replacement = await connectServer(room, fake);
    expect(control.closedWith?.code).toBe(CLOSE.POLICY);
    expect(proven.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(proving.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    void room.webSocketMessage(proving, late!);
    const stale = await connectWarm(room, fake, old);
    expect(stale.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    const client = await connect(room, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    expect(replacement.json(replacement.sent.length - 1)).toEqual({ type: "connected", connection_id });
    const current = await connectWarm(room, fake, generationOf(replacement));
    closeFromFar(room, replacement);
    expect(current.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    const lonely = await connectWarm(room, fake, generationOf(replacement));
    expect(lonely.closedWith?.code).toBe(CLOSE.GOING_AWAY);
  });
});

/**
 * A PC whose network moved is still connected as far as the relay knows: its old sockets say nothing and never close. A
 * client that arrives then takes the old warm socket. The PC, back on a new control socket, has to hear of it.
 */
describe("a client on a warm socket its PC gave up", () => {
  async function takenOver(hello: string | null) {
    const fake = fakeState();
    let room = new RelayRoom(fake.state);
    const old = await connectServer(room, fake);
    const dead = await connectWarm(room, fake, generationOf(old));
    const client = await connect(room, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    expect(dead.json(0)).toEqual({ type: "bound", connection_id });
    if (hello !== null) void room.webSocketMessage(client, hello);
    room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    return { fake, room, dead, client, connection_id, control };
  }

  test("is named to the PC's next control socket, and the PC's own data socket takes its place", async () => {
    const { fake, room, dead, client, connection_id, control } = await takenOver(null);
    expect(control.json(0)).toMatchObject({ type: "sync", connection_ids: [connection_id] });
    const data = await connectServer(room, fake, connection_id);
    expect(dead.closedWith?.code).toBe(CLOSE.POLICY);
    expect(client.closedWith).toBeNull();
    void room.webSocketMessage(client, "hello");
    void room.webSocketMessage(data, "answer");
    expect(data.sent).toEqual(["hello"]);
    expect(client.sent.slice(1)).toEqual(["answer"]);
  });

  test("starts again at once, 1012, when its first frames went to the socket the PC gave up", async () => {
    const { fake, room, dead, client, connection_id, control } = await takenOver("hello");
    expect(control.json(0)).toMatchObject({ type: "sync", connection_ids: [connection_id] });
    const data = await connectServer(room, fake, connection_id);
    expect(client.closedWith?.code).toBe(CLOSE.RESTART);
    expect(data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(data.sent).toEqual([]);
    expect(dead.closedWith).not.toBeNull();
    expect(room.heldFramesLost).toBe(0);
  });

  test("stays where it is when the PC still serves it, and once answered no other data socket gets it", async () => {
    const { fake, room, dead, client, connection_id } = await takenOver("hello");
    void room.webSocketMessage(dead, "answer");
    const late = await connectServer(room, fake, connection_id);
    expect(late.closedWith).toEqual({ code: CLOSE.POLICY, reason: "this client already has a data socket" });
    void room.webSocketMessage(client, "more");
    expect(dead.sent.slice(1)).toEqual(["hello", "more"]);
    expect(client.sent.slice(1)).toEqual(["answer"]);
    expect((await connectServer(room, fake)).json(0)).toMatchObject({ type: "sync", connection_ids: [] });
  });
});

/**
 * What lets a room's Durable Object sleep (hibernate) while its sockets stay open. An object that
 * cannot hibernate is billed for every second it stays in memory, which for a room is as long as
 * its PC is connected. These run the real room on a stand-in runtime that wakes it only as
 * Cloudflare does: for a frame its auto-response does not answer, for a close, and for an alarm.
 * Each wake gets a fresh instance, as if every one were evicted in between.
 */
describe("relay Durable Object hibernation", () => {
  /** how often a PC's relay sockets send their keepalive (README; apps/host/relay/link.ts) */
  const PING_MS = 10_000;
  /** the closest two alarms of a room with nothing to do may come: each alarm wakes the object */
  const IDLE_WAKE_FLOOR_MS = 60_000;
  const HOUR = 3_600_000;

  /** one Durable Object as the runtime runs it */
  function hibernating() {
    const fake = fakeState();
    const handled: (string | ArrayBuffer)[] = [];
    const wakes: number[] = [];
    /** when the runtime reported each socket's close */
    const closedAt = new Map<FakeSocket, number>();
    let room = new RelayRoom(fake.state);
    /** the far end answers each close the room sent, and the runtime reports it */
    const answerCloses = () => {
      for (const socket of fake.sockets) {
        if (!socket.closedWith || closedAt.has(socket)) continue;
        closedAt.set(socket, Date.now());
        room = new RelayRoom(fake.state);
        room.webSocketClose(socket, socket.closedWith.code, socket.closedWith.reason, true);
      }
    };
    return {
      fake, handled, wakes, closedAt,
      get room() { return room; },
      /** a frame from the far end: the registered auto-response answers its request without waking the object */
      async arrive(socket: FakeSocket, frame: string | ArrayBuffer) {
        const auto = fake.state.autoResponse;
        if (auto instanceof FakeAutoResponse && frame === auto.request) {
          socket.sent.push(auto.response);
          fake.keepalive.set(socket, new Date());
          return;
        }
        handled.push(frame);
        room = new RelayRoom(fake.state);
        await room.webSocketMessage(socket, frame);
        answerCloses();
      },
      /** runs every alarm due by `at`; the runtime drops an alarm once it fires */
      async alarmsUntil(at: number) {
        while (fake.state.alarm !== null && fake.state.alarm <= at) {
          const due = fake.state.alarm;
          if (wakes.length > HOUR / 1000) throw new Error("the room keeps re-arming its alarm");
          fake.state.alarm = null;
          setSystemTime(new Date(due));
          wakes.push(due);
          room = new RelayRoom(fake.state);
          await room.alarm();
          answerCloses();
        }
      },
    };
  }

  /**
   * An hour with nothing happening: a PC alone and a PC with a phone connected. Every socket only
   * sends its keepalive. Timers the rooms start are counted, not run.
   */
  async function idleHour() {
    const start = new Date("2026-11-26T00:00:00Z").getTime();
    setSystemTime(new Date(start));
    const timers: string[] = [];
    const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
    globalThis.setTimeout = (() => { timers.push("setTimeout"); }) as unknown as typeof setTimeout;
    globalThis.setInterval = (() => { timers.push("setInterval"); }) as unknown as typeof setInterval;
    try {
      const alone = hibernating();
      const lonely = await connectServer(alone.room, alone.fake);
      const spare = await connectWarm(alone.room, alone.fake, generationOf(lonely));
      const pc = hibernating();
      const control = await connectServer(pc.room, pc.fake);
      // the phone takes the PC's warm socket as its data socket, and the PC opens the next one
      const data = await connectWarm(pc.room, pc.fake, generationOf(control));
      const client = await connect(pc.room, pc.fake, "role=client");
      await pc.arrive(data, "handshake answer");
      await pc.arrive(client, "first frame");
      const warm = await connectWarm(pc.room, pc.fake, generationOf(control));
      for (const room of [alone, pc]) room.handled.length = 0;
      const open = [lonely, spare, control, warm, client, data];
      const pings = new Map<FakeSocket, number>();
      const ping = async (room: ReturnType<typeof hibernating>, socket: FakeSocket) => {
        pings.set(socket, (pings.get(socket) ?? 0) + 1);
        await room.arrive(socket, KEEPALIVE_PING);
      };
      const end = start + HOUR;
      for (let at = start + PING_MS; at <= end; at += PING_MS) {
        for (const room of [alone, pc]) await room.alarmsUntil(at);
        setSystemTime(new Date(at));
        for (const socket of [lonely, spare]) await ping(alone, socket);
        for (const socket of [control, warm, client, data]) await ping(pc, socket);
      }
      const closedInHour = open.filter((socket) => socket.closedWith !== null);
      const pongs = open.map((socket) => socket.sent.filter((frame) => frame === KEEPALIVE_PONG).length - (pings.get(socket) ?? 0));
      // then the PC's spare warm socket goes quiet: the idle check, still running, closes it
      for (let at = end + PING_MS; at <= end + IDLE_MS + IDLE_WAKE_FLOOR_MS; at += PING_MS) {
        await alone.alarmsUntil(at);
        setSystemTime(new Date(at));
        await ping(alone, lonely);
      }
      return { start, end, timers, rooms: { alone, pc }, closedInHour, pongs, quiet: { lonely, spare } };
    } finally {
      Object.assign(globalThis, real);
    }
  }
  let hour: ReturnType<typeof idleHour> | undefined;
  /** the hour is run once and read by the tests below */
  const idle = () => (hour ??= idleHour());

  const gaps = (wakes: number[]) => wakes.slice(1).map((at, index) => at - wakes[index]!);

  test("takes every socket with acceptWebSocket, never accept(), so the object can sleep while they stay open", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const first = pairs.length;
    const control = await connectServer(room, fake);
    await connectWarm(room, fake, generationOf(control));
    await connectPair(room, fake);
    // a socket the room refuses at once is taken the same way
    await room.fetch(new Request(`https://relay.test/v1/ws?server_id=${SERVER}&role=client&v=9`, upgrade));
    const made = pairs.slice(first);
    expect(made).toHaveLength(5);
    expect(fake.sockets).toEqual(made.map((pair) => pair[1]));
    expect(made.map((pair) => pair[0].accepts + pair[1].accepts)).toEqual(made.map(() => 0));
  });

  test("registers the keepalive PCs send as the runtime's auto-response, the same answer the room gives", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    // the exact frames PCs already out there send and expect (apps/host/relay/link.ts):
    // a different request would wake the object for every keepalive of every PC
    expect(fake.state.autoResponse).toBeInstanceOf(FakeAutoResponse);
    expect(fake.state.autoResponse).toEqual({ request: '{"type":"ping"}', response: '{"type":"pong"}' });
    expect([KEEPALIVE_PING, KEEPALIVE_PONG]).toEqual(['{"type":"ping"}', '{"type":"pong"}']);
    const control = await connectServer(room, fake);
    void room.webSocketMessage(control, KEEPALIVE_PING);
    expect(control.sent.at(-1)).toBe(KEEPALIVE_PONG);
  });

  test("an idle hour never hands a keepalive to a room, and keepalives alone keep every socket open", async () => {
    const { end, rooms, closedInHour, pongs, quiet } = await idle();
    for (const room of Object.values(rooms)) expect(room.handled).toEqual([]);
    expect(closedInHour).toEqual([]);
    // every keepalive got exactly one pong
    expect(pongs).toEqual(pongs.map(() => 0));
    // a socket that stops its keepalive after the hour is closed as idle, no sooner than IDLE_MS
    expect(quiet.spare.closedWith).toEqual({ code: CLOSE.GOING_AWAY, reason: "idle" });
    expect(rooms.alone.closedAt.get(quiet.spare)).toBeGreaterThanOrEqual(end + IDLE_MS);
    expect(rooms.alone.closedAt.get(quiet.spare)).toBeLessThanOrEqual(end + IDLE_MS + IDLE_WAKE_FLOOR_MS);
    expect(quiet.lonely.closedWith).toBeNull();
  });

  test("a PC waiting alone uses at most 26 idle checks an hour and retires a silent spare within 150 s", async () => {
    const { start, end, rooms, quiet } = await idle();
    const checks = rooms.alone.wakes.filter((at) => at > start + HANDSHAKE_MS && at <= end);
    expect(checks.length).toBeLessThanOrEqual(26);
    expect(rooms.alone.closedAt.get(quiet.spare)).toBeLessThanOrEqual(end + 150_000);
  });

  test("a client arriving while a PC sleeps brings the alarm forward to its handshake deadline", async () => {
    const start = 1_000_000;
    setSystemTime(new Date(start));
    const pc = hibernating();
    const control = await connectServer(pc.room, pc.fake);
    const spare = await connectWarm(pc.room, pc.fake, generationOf(control));
    await pc.alarmsUntil(start + SERVER_PROOF_MS);
    pc.fake.keepalive.set(control, new Date(start + 140_000));
    pc.fake.keepalive.set(spare, new Date(start + 140_000));
    await pc.alarmsUntil(start + 150_000);
    expect(pc.fake.state.alarm).toBe(start + 290_000);
    const arrival = start + 151_000;
    setSystemTime(new Date(arrival));
    const client = await connect(pc.room, pc.fake, "role=client");
    expect(pc.fake.state.alarm).toBe(arrival + HANDSHAKE_MS);
    await pc.alarmsUntil(arrival + HANDSHAKE_MS);
    expect(client.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
    expect(control.closedWith).toBeNull();
  });

  test("a PC that stopped pinging is offline to a new client before the next standby check", async () => {
    const start = 1_000_000;
    setSystemTime(new Date(start));
    const pc = hibernating();
    const control = await connectServer(pc.room, pc.fake);
    await pc.alarmsUntil(start + SERVER_PROOF_MS);
    pc.fake.keepalive.set(control, new Date(start + 140_000));
    await pc.alarmsUntil(start + 260_000);
    expect(pc.fake.state.alarm).toBe(start + 290_000);
    setSystemTime(new Date(start + 260_000));
    const client = await connect(pc.room, pc.fake, "role=client");
    expect(control.closedWith).toEqual({ code: CLOSE.GOING_AWAY, reason: "idle" });
    expect(client.json(0)).toMatchObject({ type: "assigned", pc_online: false });
  });

  test("an idle room starts no timer and wakes only for alarms at least a minute apart, none once empty", async () => {
    const { start, end, timers, rooms } = await idle();
    expect(timers).toEqual([]);
    for (const room of [rooms.alone, rooms.pc]) {
      // the deadlines of the connections being set up (the PC's proof, the phone's handshake) may wake it once each
      const settled = room.wakes.filter((at) => at > start + HANDSHAKE_MS && at <= end);
      expect(room.wakes.filter((at) => at <= start + HANDSHAKE_MS && at !== start + SERVER_PROOF_MS && at !== start + HANDSHAKE_MS)).toEqual([]);
      // then only the idle check: it still runs (it closes sockets that went quiet), at most once a minute
      expect(settled[0]! - start - HANDSHAKE_MS).toBeGreaterThanOrEqual(IDLE_WAKE_FLOOR_MS);
      expect(gaps(settled).filter((gap) => gap < IDLE_WAKE_FLOOR_MS)).toEqual([]);
      expect(settled.length).toBeGreaterThan(HOUR / IDLE_MS / 2);
      // and it is still armed at the end of the hour
      expect(settled.filter((at) => at > end - IDLE_MS)).not.toEqual([]);
    }
    // an empty room keeps no alarm
    const empty = hibernating();
    const control = await connectServer(empty.room, empty.fake);
    closeFromFar(empty.room, control);
    await empty.alarmsUntil(Date.now() + IDLE_MS);
    expect(empty.fake.state.alarm).toBeNull();
  });
});

describe("relay Durable Object", () => {
  /** The same room stays resident while a replaced PC never answers its close. */
  async function residentRoom(mode?: string, usage?: Env["USAGE"]) {
    const start = 1_000_000;
    setSystemTime(new Date(start));
    const fake = fakeState();
    const room = new RelayRoom(fake.state, {
      ...(mode === undefined ? {} : { RELAY_STUCK_CLOSE_MODE: mode }),
      ...(usage === undefined ? {} : { USAGE: usage }),
    });
    await fake.state.ready;
    const gone = await connectServer(room, fake);
    gone.peerGone = true;
    const control = await connectServer(room, fake);
    const warm = await connectWarm(room, fake, generationOf(control));
    const alarm = async (minutes: number, instance = room) => {
      setSystemTime(new Date(start + minutes * 60_000));
      for (const socket of fake.sockets) if (!socket.closedWith) fake.keepalive.set(socket, new Date());
      fake.state.alarm = null;
      await instance.alarm();
    };
    expect(gone.readyState).toBe(WebSocket.CLOSING);
    await alarm(0);
    return { fake, room, control, warm, gone, alarm };
  }

  test("observation counts one anonymous event and leaves the PC and alarm running", async () => {
    const points: unknown[] = [];
    const { alarm, fake, control, warm } = await residentRoom("observe", {
      writeDataPoint: point => { if (point.blobs[0] === "stuck-close") points.push(point); },
    });
    await alarm(9);
    expect(points).toHaveLength(0);
    for (const minute of [10, 12, 15, 30]) await alarm(minute);
    expect(points).toEqual([{ indexes: ["standby"], blobs: ["stuck-close"], doubles: [0, 0, 0, 0] }]);
    expect([control.closedWith, warm.closedWith]).toEqual([null, null]);
    expect(fake.state.alarm).toBeGreaterThan(Date.now());
  });

  test("a failed observation does not interrupt a standby PC or its next idle check", async () => {
    const { alarm, fake, control } = await residentRoom("observe", {
      writeDataPoint: point => { if (point.blobs[0] === "stuck-close") throw new Error("dataset unavailable"); },
    });
    await alarm(11);
    expect(control.closedWith).toBeNull();
    expect(fake.state.alarm).toBeGreaterThan(Date.now());
  });

  test("missing and unrecognized modes leave stuck-close recovery off", async () => {
    for (const mode of [undefined, "off", "RESET"]) {
      const markers: string[] = [];
      const { alarm, control } = await residentRoom(mode, { writeDataPoint: point => markers.push(...point.blobs) });
      await alarm(11);
      expect(markers).not.toContain("stuck-close");
      expect(control.closedWith).toBeNull();
    }
  });

  test("only a continuously resident, quiet standby room with the same stuck PC close resets", async () => {
    const { gone, alarm } = await residentRoom("reset");
    for (const minute of [2, 4, 6, 8, 9]) await alarm(minute);
    expect(gone.closes).toBe(1);
    await expect(alarm(10)).rejects.toThrow("Relay standby socket stuck closing");
  });

  for (const outcome of ["observed", "hibernated", "completed"] as const) {
    test(`the last idle PC close has a bounded follow-up when ${outcome}`, async () => {
      const fake = fakeState();
      const events: string[] = [];
      const env = { RELAY_STUCK_CLOSE_MODE: "observe", USAGE: {
        writeDataPoint: (point: { blobs: string[] }) => events.push(...point.blobs),
      } };
      setSystemTime(new Date(1_000_000));
      let room = new RelayRoom(fake.state, env);
      await fake.state.ready;
      const control = await connectServer(room, fake);
      control.peerGone = outcome !== "completed";
      setSystemTime(new Date(1_000_000 + IDLE_MS));
      fake.state.alarm = null;
      await room.alarm();
      expect(control.closedWith?.reason).toBe("idle");
      if (outcome !== "completed") {
        const deadline = Date.now() + 600_000;
        expect(await fake.state.storage.getAlarm()).toBe(deadline);
        if (outcome === "hibernated") {
          room = new RelayRoom(fake.state, env);
          await fake.state.ready;
        }
        setSystemTime(new Date(deadline));
        fake.state.alarm = null;
        await room.alarm();
      }
      expect(events.filter(event => event === "stuck-close")).toHaveLength(outcome === "observed" ? 1 : 0);
      expect(fake.state.alarm).toBeNull();
    });
  }

  test("a pending reset keeps its original deadline when the last live companion goes idle", async () => {
    const { fake, room, alarm } = await residentRoom("reset");
    const deadline = Date.now() + 600_000;
    await alarm(7);
    expect(fake.state.alarm).toBeLessThan(deadline);
    setSystemTime(new Date(fake.state.alarm!));
    fake.state.alarm = null;
    await room.alarm();
    expect(await fake.state.storage.getAlarm()).toBe(deadline);
    await expect(alarm(10)).rejects.toThrow("Relay standby socket stuck closing");
  });

  test("hibernation, a completed close or a new connection clears the stuck-close observation", async () => {
    const { fake, room, gone, alarm } = await residentRoom("reset");
    const after = new RelayRoom(fake.state, { RELAY_STUCK_CLOSE_MODE: "reset" });
    await fake.state.ready;
    await alarm(10, after);
    await alarm(19, after);
    const client = await connect(after, fake, "role=client");
    closeFromFar(after, client);
    await alarm(20, after);
    gone.peerGone = false;
    await alarm(32, after);
    await alarm(40, room);
    expect(gone.closes).toBe(1);
  });

  test("a live pair, even a silent one with an unanswered old PC close, never resets", async () => {
    const { fake, room, warm, alarm } = await residentRoom("reset");
    const client = await connect(room, fake, "role=client");
    await room.webSocketMessage(warm, "ready");
    for (let minute = 1; minute <= 21; minute += 2) await alarm(minute);
    await room.webSocketMessage(client, "still here");
    expect(warm.sent.at(-1)).toBe("still here");
    expect(client.closedWith).toBeNull();
  });

  test("a timed-out proof cannot trigger a standby reset, even if the peer never answers its close", async () => {
    const { fake, room, gone, alarm } = await residentRoom("reset");
    gone.peerGone = false;
    const pending = await connect(room, fake, `role=server&${proof()}`);
    pending.peerGone = true;
    await alarm(1);
    expect(pending.closedWith?.code).toBe(SERVER_PROOF_CLOSE);
    for (let minute = 3; minute <= 21; minute += 2) await alarm(minute);
  });

  test("one failed alarm write does not stop later ones", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const setAlarm = fake.state.storage.setAlarm;
    fake.state.storage.setAlarm = async () => { throw new Error("storage unavailable"); };
    await expect(room.fetch(new Request(url("role=client"), upgrade))).rejects.toThrow("storage unavailable");
    fake.state.storage.setAlarm = setAlarm;
    await connectServer(room, fake);
    expect(fake.state.alarm).not.toBeNull();
  });


  test("pairs control, client and data and passes frames unchanged, across an eviction", async () => {
    const fake = fakeState();
    let room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    expect(control.json(0)).toEqual({ type: "sync", connection_ids: [], warm: expect.stringMatching(/^[0-9a-f]{32}$/) });
    const client = await connect(room, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    expect(connection_id).toMatch(/^[0-9a-f]{32}$/);
    expect(control.json(1)).toEqual({ type: "connected", connection_id });
    const data = await connectServer(room, fake, connection_id);

    // evicted: a new instance knows the sockets only from their attachments
    room = new RelayRoom(fake.state);
    const binary = crypto.getRandomValues(new Uint8Array(4096)).buffer;
    void room.webSocketMessage(client, binary);
    expect(data.sent).toEqual([binary]);
    expect(data.sent[0]).toBe(binary);
    void room.webSocketMessage(data, "text back");
    expect(client.sent.at(-1)).toBe("text back");
    expect(control.sent).toHaveLength(2);
  });

  test("closes a client 1012 whose held frames an evicted instance took with it", async () => {
    const fake = fakeState();
    const before = new RelayRoom(fake.state);
    await connectServer(before, fake);
    const client = await connect(before, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    void before.webSocketMessage(client, "held");
    const after = new RelayRoom(fake.state);
    const data = await connectServer(after, fake, connection_id);
    expect(client.closedWith?.code).toBe(CLOSE.RESTART);
    expect(data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
  });

  test("a second control socket replaces the first with 1008; the 9th client is refused 1013; unknown versions 1008", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const first = await connectServer(room, fake);
    const second = await connectServer(room, fake);
    expect(first.closedWith).toEqual({ code: CLOSE.POLICY, reason: "replaced by a newer control socket" });
    expect(second.closedWith).toBeNull();
    for (let index = 0; index < MAX_CLIENTS; index++) {
      const client = await connect(room, fake, "role=client");
      const data = await connectServer(room, fake, (client.json(0) as { connection_id: string }).connection_id);
      void room.webSocketMessage(data, "handshake answer");
    }
    const ninth = await connect(room, fake, "role=client");
    expect(ninth.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
    const response = await room.fetch(new Request(`https://relay.test/v1/ws?server_id=${SERVER}&role=client&v=9`, upgrade));
    expect(response.status).toBe(101);
    expect(fake.sockets.at(-1)!.closedWith?.code).toBe(CLOSE.POLICY);
  });

  test("propagates closes: client gone closes data 1001, data gone closes client 1012", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    const pair = async () => {
      const client = await connect(room, fake, "role=client");
      const { connection_id } = client.json(0) as { connection_id: string };
      return { client, connection_id, data: await connectServer(room, fake, connection_id) };
    };
    const one = await pair();
    closeFromFar(room, one.client);
    expect(one.data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(JSON.parse(control.sent.at(-1) as string)).toEqual({ type: "disconnected", connection_id: one.connection_id });
    room.webSocketClose(one.data);
    const two = await pair();
    closeFromFar(room, two.data);
    expect(two.client.closedWith?.code).toBe(CLOSE.RESTART);
  });

  test("answers a close the peer sent, so its socket does not hang in CLOSING until it times out", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    const one = await connectPair(room, fake);
    // the phone closed its socket: the runtime reports the close and leaves the answer to the room
    room.webSocketClose(one.client, 4000, "qa drop", true);
    expect(one.client.closedWith).toEqual({ code: 4000, reason: "qa drop" });
    expect(one.data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(control.json(control.sent.length - 1)).toEqual({ type: "disconnected", connection_id: one.connection_id });
    // a close without a status code (1005) cannot be echoed: it is answered 1000
    const two = await connectPair(room, fake);
    room.webSocketClose(two.data, 1005, "", true);
    expect(two.data.closedWith).toEqual({ code: 1000, reason: "" });
    expect(two.client.closedWith?.code).toBe(CLOSE.RESTART);
  });

  for (const target of ["client", "data"] as const) {
    test(`a failed send to ${target} ends the pair without a runtime close event`, async () => {
      const fake = fakeState();
      const room = new RelayRoom(fake.state);
      const control = await connectServer(room, fake);
      const pair = await connectPair(room, fake);
      const other = await connectPair(room, fake);
      pair[target].send = () => { throw new Error("transport unavailable"); };
      void room.webSocketMessage(pair[target === "client" ? "data" : "client"], "ciphertext");
      await Promise.resolve();
      expect(pair[target].closedWith?.code).toBe(CLOSE.RESTART);
      expect(pair[target === "client" ? "data" : "client"].closedWith?.code)
        .toBe(target === "client" ? CLOSE.GOING_AWAY : CLOSE.RESTART);
      expect(control.json(control.sent.length - 1)).toEqual({ type: "disconnected", connection_id: pair.connection_id });
      const notifications = control.sent.length;
      room.webSocketClose(pair.client);
      room.webSocketError(pair.data);
      expect(control.sent).toHaveLength(notifications);
      void room.webSocketMessage(other.client, "still connected");
      expect(other.data.sent.at(-1)).toBe("still connected");
      expect(control.closedWith).toBeNull();
    });
  }

  test("an alarm closes sockets idle for 120 s; a PC kept alive by the runtime's keepalive stays", async () => {
    const start = new Date("2026-10-29T12:00:00Z");
    setSystemTime(start);
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    expect(fake.state.alarm).toBe(start.getTime() + SERVER_PROOF_MS);
    const { client, data } = await connectPair(room, fake);
    void room.webSocketMessage(data, "handshake answer");

    setSystemTime(new Date(start.getTime() + IDLE_MS - 1000));
    fake.keepalive.set(control, new Date());
    await room.alarm();
    expect(client.closedWith).toBeNull();

    setSystemTime(new Date(start.getTime() + IDLE_MS));
    await room.alarm();
    expect(client.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(control.closedWith).toBeNull();
    expect(fake.state.alarm).toBe(start.getTime() + 2 * IDLE_MS - 1000);
  });

  test("a socket closed to a peer that vanished stays ended across an eviction: no second close, disconnected or usage report", async () => {
    const points: unknown[] = [];
    const usage = { USAGE: { writeDataPoint: (point: unknown) => { points.push(point); } } };
    const start = 1_000_000;
    setSystemTime(new Date(start));
    const fake = fakeState();
    let room = new RelayRoom(fake.state, usage);
    const control = await connectServer(room, fake);
    const pair = await connectPair(room, fake);
    void room.webSocketMessage(pair.data, "handshake answer");
    pair.client.peerGone = true;
    const disconnected = () => control.sent.filter((frame) => frame === JSON.stringify({ type: "disconnected", connection_id: pair.connection_id })).length;

    setSystemTime(new Date(start + IDLE_MS));
    fake.keepalive.set(control, new Date());
    await room.alarm();
    expect(pair.client.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(disconnected()).toBe(1);
    const reported = points.length;

    // hibernated, then woken by the next alarm while the runtime still lists the unanswered socket
    room = new RelayRoom(fake.state, usage);
    setSystemTime(new Date(start + 2 * IDLE_MS));
    fake.keepalive.set(control, new Date());
    await room.alarm();
    expect(pair.client.closes).toBe(1);
    expect(disconnected()).toBe(1);
    expect(points).toHaveLength(reported);
    expect(control.closedWith).toBeNull();
    expect(fake.state.alarm).toBe(start + 3 * IDLE_MS + 30_000);
    const passed = pair.data.sent.length;
    void room.webSocketMessage(pair.client, "late");
    void room.webSocketMessage(pair.client, "x".repeat(MAX_MESSAGE_BYTES + 1));
    expect(pair.data.sent).toHaveLength(passed);
    expect(pair.client.closes).toBe(1);
    expect(disconnected()).toBe(1);
    expect(points).toHaveLength(reported);
    room.webSocketClose(pair.client, 1006, "", false);
    expect(disconnected()).toBe(1);
    expect(points).toHaveLength(reported);
  });

  test("after an eviction, closes an idle pair no sooner than 120 s after its last frame and by 150 s after the saved time", async () => {
    const at = (ms: number) => setSystemTime(new Date(ms));
    at(1_000_000);
    const fake = fakeState();
    let room = new RelayRoom(fake.state);
    await connectServer(room, fake);
    const client = await connect(room, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    const data = await connectServer(room, fake, connection_id);
    // traffic both ways 29 s in: under the 30 s write interval, so the saved last-seen stays at 1000000
    at(1_029_000);
    void room.webSocketMessage(client, new Uint8Array([1, 2, 3]).buffer);
    void room.webSocketMessage(data, new Uint8Array([4, 5, 6]).buffer);
    expect(data.sent).toHaveLength(1);

    room = new RelayRoom(fake.state);
    at(1_120_000);
    await room.alarm();
    expect([client.closedWith, data.closedWith]).toEqual([null, null]);
    expect(fake.state.alarm).toBe(1_150_000);
    at(1_148_999);
    await room.alarm();
    expect([client.closedWith, data.closedWith]).toEqual([null, null]);
    at(1_150_000);
    await room.alarm();
    expect(client.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
  });
});

describe("relay admission", () => {
  test("takeover: a socket that claims role=server without the PC's key cannot replace its control socket or take its waiting phones", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    const client = await connect(room, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    void room.webSocketMessage(client, "held ciphertext");
    const other = newServer();
    const attempts = [
      await connect(room, fake, "role=server"),
      await connect(room, fake, `role=server&connection_id=${connection_id}`),
      await connectServer(room, fake, null, other),
      await connectServer(room, fake, null, PC, other),
      await connectServer(room, fake, connection_id, PC, other),
    ];
    for (const attempt of attempts) {
      expect(attempt.closedWith?.code).toBe(SERVER_PROOF_CLOSE);
      // it never heard who is waiting, nor any held frame
      expect(attempt.sent.filter((frame) => typeof frame !== "string" || !frame.includes("server_challenge"))).toEqual([]);
    }
    expect(control.closedWith).toBeNull();
    expect(client.closedWith).toBeNull();
    // the real PC still owns the room: its data socket attaches and gets the held frame
    const data = await connectServer(room, fake, connection_id);
    expect(data.closedWith).toBeNull();
    expect(data.sent).toEqual(["held ciphertext"]);
  });

  test("takeover: a replayed proof is refused, and a proof for a control socket does not open a data socket", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const first = await connect(room, fake, `role=server&${proof()}`);
    const answer = answerChallenge(first.sent.shift()!, PC, null)!;
    void room.webSocketMessage(first, answer);
    expect(first.json(0)).toEqual({ type: "sync", connection_ids: [], warm: expect.stringMatching(/^[0-9a-f]{32}$/) });
    const replay = await connect(room, fake, `role=server&${proof()}`);
    void room.webSocketMessage(replay, answer);
    expect(replay.closedWith?.code).toBe(SERVER_PROOF_CLOSE);
    const client = await connect(room, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    const data = await connect(room, fake, `role=server&connection_id=${connection_id}&${proof()}`);
    void room.webSocketMessage(data, answerChallenge(data.sent[0]!, PC, null)!);
    expect(data.closedWith?.code).toBe(SERVER_PROOF_CLOSE);
    expect(first.closedWith).toBeNull();
  });

  test("a newer control socket replaces the older only once it proves the same key", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const first = await connectServer(room, fake);
    const second = await connect(room, fake, `role=server&${proof()}`);
    expect(first.closedWith).toBeNull();
    void room.webSocketMessage(second, answerChallenge(second.sent[0]!, PC, null)!);
    expect(first.closedWith?.code).toBe(CLOSE.POLICY);
    expect(second.closedWith).toBeNull();
    expect(second.json(1)).toEqual({ type: "sync", connection_ids: [], warm: expect.stringMatching(/^[0-9a-f]{32}$/) });
  });

  test("a PC socket that does not answer its challenge in 10 s is closed, keepalives or not", async () => {
    setSystemTime(new Date(1_000_000));
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const silent = await connect(room, fake, `role=server&${proof()}`);
    expect(fake.state.alarm).toBe(1_000_000 + SERVER_PROOF_MS);
    fake.keepalive.set(silent, new Date(1_000_000 + SERVER_PROOF_MS));
    setSystemTime(new Date(1_000_000 + SERVER_PROOF_MS));
    await room.alarm();
    expect(silent.closedWith?.code).toBe(SERVER_PROOF_CLOSE);
  });

  test(`slots: clients the PC has not answered count as waiting (${MAX_PENDING} at most, the oldest giving way) and close 1013 after ${HANDSHAKE_MS / 1000} s, so a real phone gets in`, async () => {
    setSystemTime(new Date(1_000_000));
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    await connectServer(room, fake);
    const unanswered = [];
    for (let index = 0; index < MAX_PENDING; index++) unanswered.push(await connectPair(room, fake));
    const oldest = unanswered.shift()!;
    unanswered.push(await connectPair(room, fake));
    expect(oldest.client.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
    expect(oldest.data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(unanswered.map((pair) => pair.client.closedWith)).toEqual(unanswered.map(() => null));

    setSystemTime(new Date(1_000_000 + HANDSHAKE_MS - 2000));
    await room.alarm();
    expect(unanswered.map((pair) => pair.client.closedWith)).toEqual(unanswered.map(() => null));
    expect(fake.state.alarm).toBe(1_000_000 + HANDSHAKE_MS);
    setSystemTime(new Date(1_000_000 + HANDSHAKE_MS));
    for (const pair of unanswered) fake.keepalive.set(pair.client, new Date());
    await room.alarm();
    for (const pair of unanswered) {
      expect(pair.client.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
      expect(pair.data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    }

    const phone = await connectPair(room, fake);
    void room.webSocketMessage(phone.data, "handshake answer");
    expect(phone.client.sent.at(-1)).toBe("handshake answer");
    setSystemTime(new Date(1_000_000 + 3 * HANDSHAKE_MS));
    await room.alarm();
    expect(phone.client.closedWith).toBeNull();
  });

  test("slots: a single noisy source flooding pending handshakes evicts its own oldest pending socket, not an honest phone from another address", async () => {
    setSystemTime(new Date(1_000_000));
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    await connectServer(room, fake);
    const e: Env = {
      RELAY: { idFromName: (name: string) => name, get: () => ({ fetch: (req: Request) => room.fetch(req) }) },
      RELAY_LIMITER: { limit: async () => ({ success: true }) },
      RELAY_GLOBAL_LIMITER: { limit: async () => ({ success: true }) },
    };
    const openFrom = async (ip: string, extra?: Record<string, string>): Promise<FakeSocket> => {
      const response = await handle(new Request(url("role=client"), { headers: { upgrade: "websocket", "cf-connecting-ip": ip, ...extra } }), e);
      expect(response.status).toBe(101);
      return fake.sockets.at(-1)!;
    };
    // Honest phone arrives first, then an attacker from one IPv6 /64 floods MAX_PENDING+2 pending sockets
    // (rotating host IDs and trying to spoof the internal source header).
    const honest = await openFrom("203.0.113.10");
    const flood: FakeSocket[] = [];
    for (let i = 0; i < MAX_PENDING + 2; i++) {
      setSystemTime(new Date(1_000_000 + (i + 1) * 10));
      flood.push(await openFrom(`2001:db8:cafe:1::${i + 1}`, { "x-ovis-relay-source": "203.0.113.10" }));
    }
    // Honest phone stays waiting; attacker only evicts its own oldest pending sockets.
    expect(honest.closedWith).toBeNull();
    expect(flood[0]!.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
    expect(flood[1]!.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
    expect(flood[2]!.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
    expect(flood.slice(3).every((socket) => socket.closedWith === null)).toBe(true);
    // And raw client IP is never stored in Durable Object socket attachments.
    const rawAttachment = JSON.stringify(honest.deserializeAttachment());
    expect(rawAttachment).not.toContain("203.0.113.10");
    expect(JSON.stringify(flood[3]!.deserializeAttachment())).not.toContain("2001:db8:cafe:1");
  });

  test(`slots: while the PC is gone a waiting client waits up to ${OFFLINE_WAIT_MS / 1000} s, and a PC back in time gives it the full ${HANDSHAKE_MS / 1000} s again`, async () => {
    setSystemTime(new Date(1_000_000));
    const fake = fakeState();
    let room = new RelayRoom(fake.state);
    const control = await connectServer(room, fake);
    const waiting = await connect(room, fake, "role=client");
    closeFromFar(room, control);
    room = new RelayRoom(fake.state);
    setSystemTime(new Date(1_000_000 + OFFLINE_WAIT_MS - 1));
    await room.alarm();
    expect(waiting.closedWith).toBeNull();
    await connectServer(room, fake);
    const back = 1_000_000 + OFFLINE_WAIT_MS - 1;
    setSystemTime(new Date(back + HANDSHAKE_MS - 1));
    await room.alarm();
    expect(waiting.closedWith).toBeNull();
    setSystemTime(new Date(back + HANDSHAKE_MS));
    await room.alarm();
    expect(waiting.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
  });

  test(`slots: a client waiting for a PC that is not connected is closed 1013 after ${OFFLINE_WAIT_MS / 1000} s, keepalives or not`, async () => {
    setSystemTime(new Date(1_000_000));
    const fake = fakeState();
    let room = new RelayRoom(fake.state);
    const waiting = await connect(room, fake, "role=client");
    expect(fake.state.alarm).toBe(1_000_000 + OFFLINE_WAIT_MS);
    setSystemTime(new Date(1_000_000 + OFFLINE_WAIT_MS - 1));
    void room.webSocketMessage(waiting, KEEPALIVE_PING);
    fake.keepalive.set(waiting, new Date());
    room = new RelayRoom(fake.state);
    await room.alarm();
    expect(waiting.closedWith).toBeNull();
    setSystemTime(new Date(1_000_000 + OFFLINE_WAIT_MS));
    await room.alarm();
    expect(waiting.closedWith).toEqual({ code: CLOSE.TRY_AGAIN, reason: "the server is not connected" });
  });

  test(`at most ${MAX_PROVING} PC sockets wait on their challenge; the oldest gives way, and the PC still proves after a burst`, async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const live = await connectServer(room, fake);
    const silent = [];
    for (let index = 0; index < MAX_PROVING; index++) silent.push(await connect(room, fake, `role=server&${proof()}`));
    expect(silent.map((socket) => socket.closedWith)).toEqual(silent.map(() => null));
    const pc = await connect(room, fake, `role=server&${proof()}`);
    expect(silent[0]!.closedWith?.code).toBe(CLOSE.TRY_AGAIN);
    expect(live.closedWith).toBeNull();
    void room.webSocketMessage(pc, answerChallenge(pc.sent[0]!, PC, null)!);
    expect(pc.closedWith).toBeNull();
    expect(live.closedWith?.code).toBe(CLOSE.POLICY);
  });

  test("slots: a client waiting while no PC is connected gets its handshake deadline once the PC connects", async () => {
    setSystemTime(new Date(1_000_000));
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const waiting = await connect(room, fake, "role=client");
    setSystemTime(new Date(1_000_000 + OFFLINE_WAIT_MS - 1));
    await room.alarm();
    expect(waiting.closedWith).toBeNull();
    await connectServer(room, fake);
    setSystemTime(new Date(1_000_000 + OFFLINE_WAIT_MS));
    await room.alarm();
    expect(waiting.closedWith).toBeNull();
    setSystemTime(new Date(1_000_000 + OFFLINE_WAIT_MS - 1 + HANDSHAKE_MS));
    await room.alarm();
    expect(waiting.closedWith).toEqual({ code: CLOSE.TRY_AGAIN, reason: "the server did not answer in time" });
  });

  test("a client whose held frames an evicted instance took is closed 1012 on its next frame, and the loss is counted", async () => {
    const fake = fakeState();
    const before = new RelayRoom(fake.state);
    await connectServer(before, fake);
    const client = await connect(before, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    void before.webSocketMessage(client, "first");
    const after = new RelayRoom(fake.state);
    void after.webSocketMessage(client, "second");
    expect(client.closedWith?.code).toBe(CLOSE.RESTART);
    expect(after.heldFramesLost).toBe(1);
    const data = await connectServer(after, fake, connection_id);
    expect(data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
    expect(data.sent).toEqual([]);
  });
});

describe("relay Worker", () => {
  function env() {
    const asked: string[] = [];
    const limiter = (name: string) => {
      const value = { allow: true, limit: async ({ key }: { key: string }) => { asked.push(`${name}:${key}`); return { success: value.allow }; } };
      return value;
    };
    const rooms: string[] = [];
    const value = {
      RELAY: { idFromName: (name: string) => name, get: (id: unknown) => ({ fetch: async () => { rooms.push(id as string); return new Response(null, { status: 101 }); } }) },
      RELAY_LIMITER: limiter("address"),
      RELAY_GLOBAL_LIMITER: limiter("global"),
    } satisfies Env;
    return { env: value, asked, rooms };
  }
  const socketRequest = (query = "role=client") => new Request(url(query), { headers: { upgrade: "websocket", "cf-connecting-ip": "203.0.113.9" } });

  test("answers /health without a Durable Object", async () => {
    const { env: e, rooms, asked } = env();
    const response = await handle(new Request("https://relay.test/health"), e);
    expect([response.status, await response.text()]).toEqual([200, "ok"]);
    expect(rooms).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("routes an admitted socket to its server_id's Durable Object", async () => {
    const { env: e, rooms, asked } = env();
    expect((await handle(socketRequest(), e)).status).toBe(101);
    expect(rooms).toEqual([SERVER]);
    expect(asked).toEqual(["address:203.0.113.9", "global:all"]);
  });

  test("refuses an address over its limit with 429 before any Durable Object, and asks the backstop only after", async () => {
    const { env: e, rooms, asked } = env();
    e.RELAY_LIMITER.allow = false;
    const response = await handle(socketRequest(), e);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(asked).toEqual(["address:203.0.113.9"]);
    e.RELAY_LIMITER.allow = true;
    e.RELAY_GLOBAL_LIMITER.allow = false;
    expect((await handle(socketRequest(), e)).status).toBe(429);
    expect(rooms).toEqual([]);
  });

  test("refuses malformed requests with 400 before asking any limiter", async () => {
    const { env: e, rooms, asked } = env();
    const bad = new Request(`https://relay.test/v1/ws?server_id=nothex&role=client&v=1`, { headers: { upgrade: "websocket" } });
    expect((await handle(bad, e)).status).toBe(400);
    expect(asked).toEqual([]);
    expect(rooms).toEqual([]);
  });
});

describe("relay usage counters", () => {
  const dataset = () => {
    const points: { indexes: string[]; blobs: string[]; doubles: number[] }[] = [];
    return { points, USAGE: { writeDataPoint: (point: (typeof points)[number]) => { points.push(point); } } };
  };

  test("reports a device session's bytes and time when it closes, across an eviction, under a key that is not the server_id", async () => {
    const usage = dataset();
    const fake = fakeState();
    setSystemTime(new Date(1_000_000));
    let room = new RelayRoom(fake.state, usage);
    const control = await connectServer(room, fake);
    const client = await connect(room, fake, "role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    void room.webSocketMessage(client, "hello");
    const data = await connectServer(room, fake, connection_id);
    void room.webSocketMessage(data, "x".repeat(100));
    room = new RelayRoom(fake.state, usage);
    void room.webSocketMessage(client, new Uint8Array(40).buffer);
    void room.webSocketMessage(client, KEEPALIVE_PING);
    void room.webSocketMessage(data, "é");
    setSystemTime(new Date(1_000_000 + 90_000));
    closeFromFar(room, client);
    expect(usage.points).toEqual([{ indexes: [usageKey(SERVER)], blobs: ["device"], doubles: [45, 102, 90, 1] }]);
    expect(usageKey(SERVER)).not.toBe(SERVER);
    expect(JSON.stringify(usage.points)).not.toContain(connection_id);
    closeFromFar(room, control);
    expect(usage.points.at(-1)).toEqual({ indexes: [usageKey(SERVER)], blobs: ["pc"], doubles: [0, 0, 90, 1] });
  });

  test("a long connection reports every USAGE_REPORT_MS from the idle alarm, and only the rest when it closes", async () => {
    const usage = dataset();
    const fake = fakeState();
    const start = 1_000_000;
    setSystemTime(new Date(start));
    const room = new RelayRoom(fake.state, usage);
    const control = await connectServer(room, fake);
    const later = start + USAGE_REPORT_MS;
    setSystemTime(new Date(later));
    fake.keepalive.set(control, new Date(later));
    await room.alarm();
    expect(control.closedWith).toBeNull();
    expect(usage.points).toEqual([{ indexes: [usageKey(SERVER)], blobs: ["pc"], doubles: [0, 0, USAGE_REPORT_MS / 1000, 0] }]);
    setSystemTime(new Date(later + 60_000));
    closeFromFar(room, control);
    expect(usage.points.at(-1)!.doubles).toEqual([0, 0, 60, 1]);
  });

  test("a client the PC never answered is no session", async () => {
    const usage = dataset();
    const fake = fakeState();
    const room = new RelayRoom(fake.state, usage);
    const client = await connect(room, fake, "role=client");
    void room.webSocketMessage(client, "held");
    closeFromFar(room, client);
    expect(usage.points).toEqual([]);
  });
});

describe("relay pass", () => {
  const KID = "0badc0de";
  const T0 = Date.parse("2026-12-01T00:00:00Z");
  let signer: CryptoKey;
  let keys: string;
  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
    signer = pair.privateKey;
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    keys = `${KID}:${Array.from(raw, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  });
  const passFor = (sid = SERVER, at = T0) => signRelayPass(signer, KID, sid, Math.floor(at / 1000));

  async function world(mode: "grace" | "enforce", enforceAt?: string, fake = fakeState(), extra: Record<string, string> = {}) {
    setSystemTime(new Date(T0));
    const settings = { RELAY_PASS_MODE: mode, RELAY_PASS_KEYS: keys, ...(enforceAt ? { RELAY_PASS_ENFORCE_AT: enforceAt } : {}), ...extra };
    const box = { room: new RelayRoom(fake.state, settings) };
    await fake.state.ready;
    const allow = { limit: async () => ({ success: true }) };
    const e: Env = { ...settings, RELAY: { idFromName: (name: string) => name, get: () => ({ fetch: (request: Request) => box.room.fetch(request) }) }, RELAY_LIMITER: allow, RELAY_GLOBAL_LIMITER: allow };
    const open = async (query: string, pass?: string, extra: Record<string, string> = {}) => {
      const before = fake.sockets.length;
      const response = await handle(new Request(url(query), { headers: { upgrade: "websocket", ...(pass ? { [RELAY_PASS_HEADER]: pass } : {}), ...extra } }), e);
      expect(response.status).toBe(101);
      return fake.sockets.length > before ? fake.sockets.at(-1)! : pairs.at(-1)![1];
    };
    const prove = (socket: FakeSocket, connectionId: string | null = null) => {
      const answer = answerChallenge(socket.sent.shift(), PC, connectionId);
      if (answer) void box.room.webSocketMessage(socket, answer);
      return socket;
    };
    const control = async (pass?: string) => prove(await open(`role=server&${proof()}`, pass));
    return { fake, box, open, prove, control, evict: async () => { box.room = new RelayRoom(fake.state, settings); await fake.state.ready; } };
  }

  test("while enforced, a PC socket without a pass closes 4402 in the Worker, before any Durable Object", async () => {
    const w = await world("enforce");
    for (const [pass, reason] of [[undefined, "relay pass required"], ["ovp1.nope.nope", "relay pass invalid"], [await passFor("f".repeat(32)), "relay pass invalid"],
      [await passFor(SERVER, T0 - (RELAY_PASS_LIFETIME_S + RELAY_PASS_SKEW_S) * 1000), "relay pass expired"]] as const) {
      const socket = await w.open(`role=server&${proof()}`, pass);
      expect(socket.closedWith).toEqual({ code: 4402, reason });
    }
    expect(w.fake.sockets).toEqual([]);
    // a client needs no pass
    expect((await w.open("role=client")).closedWith).toBeNull();
  });

  function limitedWorld(allow: { address?: boolean; checks?: boolean } = {}) {
    setSystemTime(new Date(T0));
    const asked: string[] = [];
    const rooms: string[] = [];
    const limiter = (name: string, success: boolean) => ({ limit: async ({ key }: { key: string }) => { asked.push(`${name}:${key}`); return { success }; } });
    const e: Env = {
      RELAY_PASS_MODE: "enforce", RELAY_PASS_KEYS: keys,
      RELAY: { idFromName: (name: string) => name, get: (id: unknown) => ({ fetch: async () => { rooms.push(id as string); return new Response(null, { status: 101 }); } }) },
      RELAY_LIMITER: limiter("address", allow.address ?? false), RELAY_GLOBAL_LIMITER: limiter("global", true),
      RELAY_PC_LIMITER: limiter("pc", true), RELAY_PASS_CHECK_LIMITER: limiter("checks", allow.checks ?? true),
    };
    const request = (pass?: string) => new Request(url(`role=server&${proof()}`), { headers: { upgrade: "websocket", "cf-connecting-ip": "203.0.113.9", ...(pass ? { [RELAY_PASS_HEADER]: pass } : {}) } });
    return { e, asked, rooms, request };
  }

  test("once its address's budget is spent, a PC whose pass holds gets in on a budget of its own, so PCs behind one address get in", async () => {
    const w = limitedWorld();
    expect((await handle(w.request(await passFor()), w.e)).status).toBe(101);
    expect(w.asked).toEqual(["address:203.0.113.9", "checks:203.0.113.9", "global:all", `pc:${SERVER}`]);
    expect(w.rooms).toEqual([SERVER]);
  });

  test("past its address's budget, a pass for another PC, none, or one forged costs no signature check or only one counted one, and gets no way in", async () => {
    const w = limitedWorld();
    expect((await handle(w.request(await passFor("f".repeat(32))), w.e)).status).toBe(429);
    expect((await handle(w.request(), w.e)).status).toBe(429);
    expect(w.asked).toEqual(["address:203.0.113.9", "address:203.0.113.9"]);
    w.asked.length = 0;
    const good = await passFor();
    const forged = `${good.slice(0, -8)}${good.endsWith("AAAAAAAA") ? "BBBBBBBB" : "AAAAAAAA"}`;
    expect((await handle(w.request(forged), w.e)).status).toBe(429);
    expect(w.asked).toEqual(["address:203.0.113.9", "checks:203.0.113.9", "global:all"]);
    w.asked.length = 0;
    const spent = limitedWorld({ checks: false });
    expect((await handle(spent.request(good), spent.e)).status).toBe(429);
    expect(spent.asked).toEqual(["address:203.0.113.9", "checks:203.0.113.9"]);
    expect(w.rooms).toEqual([]);
  });

  test("within its address's budget a PC with its pass counts there like any socket, and its own budget is left alone", async () => {
    const w = limitedWorld({ address: true });
    expect((await handle(w.request(await passFor()), w.e)).status).toBe(101);
    expect(w.asked).toEqual(["address:203.0.113.9", "global:all"]);
  });

  test("a check result the request itself carries is never trusted", async () => {
    const w = await world("enforce");
    const forged = JSON.stringify({ state: "ok", exp: T0 + 3_600_000 });
    expect((await w.open(`role=server&${proof()}`, undefined, { "x-ovis-relay-pass-checked": forged })).closedWith).toEqual({ code: 4402, reason: "relay pass required" });
  });

  test("a PC with its pass is let in, told so, and its proof authorizes the room past an eviction", async () => {
    const w = await world("enforce");
    const control = await w.control(await passFor());
    expect(control.json(0)).toMatchObject({ type: "sync", relay_pass: { state: "ok", enforce_at: null } });
    await w.evict();
    const client = await w.open("role=client");
    expect(client.json(0)).not.toHaveProperty("relay_pass");
    expect((w.fake.stored.get("pass_until") as { until: number }).until).toBe(T0 + RELAY_PASS_LIFETIME_S * 1000);
  });

  const passSaying = (newSessions: boolean, at = T0) => signRelayPass(signer, KID, SERVER, Math.floor(at / 1000), undefined, { newSessions });

  type World = Awaited<ReturnType<typeof world>>;
  const clientOf = async (w: World) => {
    const socket = await w.open("role=client");
    return { socket, id: (socket.json(0) as { connection_id: string }).connection_id };
  };
  const dataFor = async (w: World, id: string, pass: string) => w.prove(await w.open(`role=server&connection_id=${id}&${proof()}`, pass), id);
  const newSession = async (w: World, control: FakeSocket, id: string) => { await w.box.room.webSocketMessage(control, JSON.stringify({ type: "new_session", connection_id: id })); };
  const renew = async (w: World, control: FakeSocket, pass: string) => { await w.box.room.webSocketMessage(control, JSON.stringify({ type: "relay_pass", pass })); };
  const refused = { code: CLOSE.NEW_SESSIONS, reason: RELAY_NEW_SESSIONS_REFUSED };

  test("while enforced, a PC whose pass allows no new sessions keeps the clients it has, and a later renewal that allows them lifts the refusal, past an eviction", async () => {
    const w = await world("enforce");
    const control = await w.control(await passSaying(true));
    const kept = await clientOf(w);
    const refusedAt = T0 + 3_600_000;
    setSystemTime(new Date(refusedAt));
    await renew(w, control, await passSaying(false, refusedAt));
    expect(w.fake.stored.get("pass_until")).toEqual({ until: refusedAt + RELAY_PASS_LIFETIME_S * 1000, kid: KID, noNew: true });
    await w.evict();
    const fresh = await clientOf(w);
    await newSession(w, control, fresh.id);
    expect(fresh.socket.closedWith).toEqual(refused);
    expect(kept.socket.closedWith).toBeNull();
    expect(control.closedWith).toBeNull();
    const allowedAt = refusedAt + 3_600_000;
    setSystemTime(new Date(allowedAt));
    await renew(w, control, await passSaying(true, allowedAt));
    expect(w.fake.stored.get("pass_until")).toEqual({ until: allowedAt + RELAY_PASS_LIFETIME_S * 1000, kid: KID });
    const later = await clientOf(w);
    await newSession(w, control, later.id);
    expect(later.socket.closedWith).toBeNull();
  });

  test("a renewal with the same expiry that allows no new sessions applies, and one that allows them lifts nothing", async () => {
    const w = await world("enforce");
    const control = await w.control(await passSaying(true));
    setSystemTime(new Date(T0 + 60_000));
    await renew(w, control, await passSaying(false));
    expect(w.fake.stored.get("pass_until")).toEqual({ until: T0 + RELAY_PASS_LIFETIME_S * 1000, kid: KID, noNew: true });
    setSystemTime(new Date(T0 + 120_000));
    await renew(w, control, await passSaying(true));
    expect(w.fake.stored.get("pass_until")).toEqual({ until: T0 + RELAY_PASS_LIFETIME_S * 1000, kid: KID, noNew: true });
    const fresh = await clientOf(w);
    await newSession(w, control, fresh.id);
    expect(fresh.socket.closedWith).toEqual(refused);
  });

  test("a pass with the same expiry proven later on a PC socket opened earlier never lifts a stricter one", async () => {
    const w = await world("enforce");
    const control = await w.control(await passSaying(true));
    const waiting = await clientOf(w);
    const data = await w.open(`role=server&connection_id=${waiting.id}&${proof()}`, await passSaying(true));
    await renew(w, control, await passSaying(false));
    w.prove(data, waiting.id);
    expect(data.closedWith).toBeNull();
    expect(w.fake.stored.get("pass_until")).toEqual({ until: T0 + RELAY_PASS_LIFETIME_S * 1000, kid: KID, noNew: true });
    await newSession(w, control, waiting.id);
    expect(waiting.socket.closedWith).toEqual(refused);
  });

  test("while enforced, only a client the PC identified as a new device is refused: its own devices, reconnecting ones included, get in", async () => {
    const w = await world("enforce");
    const control = await w.control(await passSaying(false));
    const own = await clientOf(w);
    expect(own.socket.closedWith).toBeNull();
    const data = await dataFor(w, own.id, await passSaying(false));
    void w.box.room.webSocketMessage(data, "welcome");
    expect(own.socket.sent.at(-1)).toBe("welcome");
    closeFromFar(w.box.room, own.socket);
    const again = await clientOf(w);
    const dataAgain = await dataFor(w, again.id, await passSaying(false));
    // what a data socket sends is the client's, never a word to the relay
    const lookalike = JSON.stringify({ type: "new_session", connection_id: again.id });
    void w.box.room.webSocketMessage(dataAgain, lookalike);
    expect(again.socket.sent.at(-1)).toBe(lookalike);
    expect(again.socket.closedWith).toBeNull();
    const stranger = await clientOf(w);
    await newSession(w, control, stranger.id);
    expect(stranger.socket.closedWith).toEqual(refused);
    expect(again.socket.closedWith).toBeNull();
    expect(control.closedWith).toBeNull();
  });

  test("a client that waited while the PC was away is refused too once the PC, back with a pass that allows no new sessions, identifies it as a new device", async () => {
    const w = await world("enforce");
    const queued = await clientOf(w);
    expect(queued.socket.closedWith).toBeNull();
    const control = await w.control(await passSaying(false));
    expect(control.json(0)).toMatchObject({ type: "sync", connection_ids: [queued.id] });
    const data = await dataFor(w, queued.id, await passSaying(false));
    void w.box.room.webSocketMessage(data, "handshake");
    await newSession(w, control, queued.id);
    expect(queued.socket.closedWith).toEqual(refused);
    expect(data.closedWith?.code).toBe(CLOSE.GOING_AWAY);
  });

  test("a client the PC has not identified hears nothing of a pass that allows no new sessions", async () => {
    const w = await world("enforce");
    await w.control(await passSaying(false));
    const stranger = await clientOf(w);
    expect(stranger.socket.closedWith).toBeNull();
    expect(stranger.socket.json(0)).toEqual({ type: "assigned", connection_id: stranger.id, pc_online: true });
    setSystemTime(new Date(T0 + HANDSHAKE_MS));
    await w.box.room.alarm();
    expect(stranger.socket.closedWith).toEqual({ code: CLOSE.TRY_AGAIN, reason: "the server did not answer in time" });
  });

  test("a PC socket's proof says for the room that its pass allows no new sessions; in grace a new device still gets in", async () => {
    const enforced = await world("enforce");
    const control = await enforced.control(await passSaying(false));
    const refusedClient = await clientOf(enforced);
    await newSession(enforced, control, refusedClient.id);
    expect(refusedClient.socket.closedWith).toEqual(refused);
    const grace = await world("grace");
    const graceControl = await grace.control(await passSaying(false));
    const admitted = await clientOf(grace);
    await newSession(grace, graceControl, admitted.id);
    expect(admitted.socket.closedWith).toBeNull();
    expect(grace.fake.stored.get("pass_until")).toMatchObject({ noNew: true });
  });

  test("a pass whose proof fails authorizes nothing", async () => {
    const w = await world("grace");
    const socket = await w.open(`role=server&${proof()}`, await passFor());
    socket.sent.shift();
    void w.box.room.webSocketMessage(socket, JSON.stringify({ type: "server_proof", answer: "0".repeat(64) }));
    expect(socket.closedWith?.code).toBe(SERVER_PROOF_CLOSE);
    expect(w.fake.stored.has("pass_until")).toBe(false);
  });

  test("in grace a PC without a pass is let in and told when it will need one; its clients hear it too", async () => {
    const w = await world("grace", "2027-01-01T00:00:00.000Z");
    const control = await w.control();
    expect(control.closedWith).toBeNull();
    expect(control.json(0)).toEqual({ type: "sync", connection_ids: [], warm: expect.any(String), relay_pass: { state: "missing", enforce_at: "2027-01-01T00:00:00.000Z", mode: "grace" } });
    const client = await w.open("role=client");
    expect(client.json(0)).toEqual({ type: "assigned", connection_id: expect.any(String), pc_online: true, relay_pass: { state: "missing", enforce_at: "2027-01-01T00:00:00.000Z", mode: "grace" } });
    // the alarm comes at the date, and from then the sockets let in without a pass go, the client with its PC
    expect(w.fake.state.alarm).not.toBeNull();
    const { connection_id } = client.json(0) as { connection_id: string };
    const data = w.prove(await w.open(`role=server&connection_id=${connection_id}&${proof()}`), connection_id);
    setSystemTime(new Date("2027-01-01T00:00:01Z"));
    await w.box.room.alarm();
    expect(control.closedWith).toEqual({ code: 4402, reason: "relay pass required" });
    expect(data.closedWith).toEqual({ code: 4402, reason: "relay pass required" });
    expect(client.closedWith?.code).toBe(CLOSE.RESTART);
  });

  test("a renewal on the control socket keeps the room past its first pass; without one its PC sockets close 4402", async () => {
    const w = await world("enforce");
    const control = await w.control(await passFor());
    const firstEnd = T0 + (RELAY_PASS_LIFETIME_S + RELAY_PASS_SKEW_S) * 1000;
    const renewedAt = T0 + 12 * 3_600_000;
    setSystemTime(new Date(renewedAt));
    // a renewal for another PC, and one that would move the expiry back, change nothing
    await w.box.room.webSocketMessage(control, JSON.stringify({ type: "relay_pass", pass: await passFor("f".repeat(32), renewedAt) }));
    setSystemTime(new Date(renewedAt + 60_000));
    await w.box.room.webSocketMessage(control, JSON.stringify({ type: "relay_pass", pass: await passFor(SERVER, T0 - 3_600_000) }));
    setSystemTime(new Date(renewedAt + 120_000));
    expect((w.fake.stored.get("pass_until") as { until: number }).until).toBe(T0 + RELAY_PASS_LIFETIME_S * 1000);
    await w.box.room.webSocketMessage(control, JSON.stringify({ pass: await passFor(SERVER, renewedAt), type: "relay_pass" }));
    expect((w.fake.stored.get("pass_until") as { until: number }).until).toBe(renewedAt + RELAY_PASS_LIFETIME_S * 1000);
    expect(control.sent).toHaveLength(1);
    setSystemTime(new Date(firstEnd + 1000));
    w.fake.keepalive.set(control, new Date(firstEnd + 1000));
    await w.box.room.alarm();
    expect(control.closedWith).toBeNull();
    const lapse = renewedAt + (RELAY_PASS_LIFETIME_S + RELAY_PASS_SKEW_S) * 1000;
    setSystemTime(new Date(lapse));
    w.fake.keepalive.set(control, new Date(lapse));
    await w.box.room.alarm();
    expect(control.closedWith).toEqual({ code: 4402, reason: "relay pass expired" });
  });

  test("a saved authorization does not outlive the PC's revocation or its key's removal", async () => {
    const fake = fakeState();
    const first = await world("enforce", undefined, fake);
    await first.control(await passFor());
    for (const extra of [{ RELAY_PASS_REVOKED: SERVER }, { RELAY_PASS_KEYS: `deadbeef:${keys.split(":")[1]}` }] as Record<string, string>[]) {
      const w = await world("grace", "2026-12-01T00:00:01.000Z", fake, extra);
      const control = await w.control();
      expect(control.json(0)).toMatchObject({ relay_pass: { state: "missing" } });
      setSystemTime(new Date("2026-12-01T00:00:02Z"));
      await w.box.room.alarm();
      expect(control.closedWith?.code).toBe(4402);
    }
  });

  test("grace wakes the room when enforcement begins", async () => {
    const w = await world("grace", "2026-12-01T00:00:01.000Z");
    await w.control();
    expect(w.fake.state.alarm).toBe(Date.parse("2026-12-01T00:00:01.000Z"));
  });

  test("a pass that runs out while its socket proves does not let it in", async () => {
    const w = await world("enforce");
    const pass = await passFor(SERVER, T0 - (RELAY_PASS_LIFETIME_S + RELAY_PASS_SKEW_S) * 1000 + 1000);
    const socket = await w.open(`role=server&${proof()}`, pass);
    expect(socket.closedWith).toBeNull();
    setSystemTime(new Date(T0 + 1500));
    w.prove(socket);
    expect(socket.closedWith).toEqual({ code: 4402, reason: "relay pass expired" });
  });

  /**
   * On Cloudflare the Worker that checks a pass and the Durable Object that takes the proof can run different versions for
   * minutes after a deploy, so the room may know a revocation the Worker did not.
   */
  test("a pass revoked, or whose key was dropped, while its socket proves opens no room", async () => {
    for (const extra of [{ RELAY_PASS_REVOKED: SERVER }, { RELAY_PASS_KEYS: `deadbeef:${keys.split(":")[1]}` }] as Record<string, string>[]) {
      const w = await world("enforce");
      const pass = await passFor();
      w.box.room = new RelayRoom(w.fake.state, { RELAY_PASS_MODE: "enforce", RELAY_PASS_KEYS: keys, ...extra });
      await w.fake.state.ready;
      const phone = await w.open("role=client");
      const { connection_id } = phone.json(0) as { connection_id: string };
      void w.box.room.webSocketMessage(phone, "for the PC alone");
      const control = await w.control(pass);
      const data = w.prove(await w.open(`role=server&connection_id=${connection_id}&${proof()}`, pass), connection_id);
      expect([control.sent, data.sent]).toEqual([[], []]);
      for (const socket of [control, data]) expect(socket.closedWith).toEqual({ code: 4402, reason: "relay pass invalid" });
      expect(w.fake.stored.has("pass_until")).toBe(false);
    }
  });

  test("a pass whose key was dropped takes nothing from the one that authorizes the room", async () => {
    const w = await world("enforce");
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const both = { RELAY_PASS_MODE: "enforce", RELAY_PASS_KEYS: `${keys},deadbeef:${Array.from(raw, (byte) => byte.toString(16).padStart(2, "0")).join("")}` };
    const control = await w.control(await passFor());
    const allow = { limit: async () => ({ success: true }) };
    // a Worker of the version before still takes the dropped key's pass, which runs out later
    const later = await signRelayPass(pair.privateKey, "deadbeef", SERVER, Math.floor(T0 / 1000) + 60);
    await handle(new Request(url(`role=server&warm=${generationOf(control)}&${proof()}`), { headers: { upgrade: "websocket", [RELAY_PASS_HEADER]: later } }),
      { ...both, RELAY: { idFromName: (name: string) => name, get: () => ({ fetch: (request: Request) => w.box.room.fetch(request) }) }, RELAY_LIMITER: allow, RELAY_GLOBAL_LIMITER: allow });
    const warm = w.fake.sockets.at(-1)!;
    void w.box.room.webSocketMessage(warm, answerServerChallenge(warm.sent.shift(), PC.secretKey, { server_id: SERVER, role: "warm", connection_id: generationOf(control) })!);
    void w.box.room.webSocketMessage(control, KEEPALIVE_PING);
    expect(control.closedWith).toBeNull();
    expect(warm.closedWith).toBeNull();
    expect(w.fake.stored.get("pass_until")).toMatchObject({ kid: KID });
  });

  test("a control socket has at most one renewal checked a minute", async () => {
    const w = await world("enforce");
    const control = await w.control(await passFor());
    const later = T0 + 3_600_000;
    setSystemTime(new Date(later));
    const forged = await passFor("f".repeat(32), later);
    await w.box.room.webSocketMessage(control, JSON.stringify({ type: "relay_pass", pass: forged }));
    await w.box.room.webSocketMessage(control, JSON.stringify({ type: "relay_pass", pass: await passFor(SERVER, later) }));
    expect((w.fake.stored.get("pass_until") as { until: number }).until).toBe(T0 + RELAY_PASS_LIFETIME_S * 1000);
    setSystemTime(new Date(later + 60_000));
    await w.box.room.webSocketMessage(control, JSON.stringify({ type: "relay_pass", pass: await passFor(SERVER, later) }));
    expect((w.fake.stored.get("pass_until") as { until: number }).until).toBe(later + RELAY_PASS_LIFETIME_S * 1000);
  });

  test("storage is read only while passes are on: never with passes off", async () => {
    const off = fakeState();
    const offRoom = new RelayRoom(off.state, {});
    await off.state.ready;
    await connectServer(offRoom, off);
    expect(off.reads).toEqual([]);
    const w = await world("grace");
    await w.control();
    expect(w.fake.reads).toEqual(["pass_until"]);
  });

  test("an unknown mode is off, and settings that do not parse never stop the Worker routing", async () => {
    const allow = { limit: async () => ({ success: true }) };
    const rooms: string[] = [];
    for (const settings of [{ RELAY_PASS_MODE: "strict" }, { RELAY_PASS_MODE: "enforce" }, { RELAY_PASS_MODE: "grace", RELAY_PASS_KEYS: keys, RELAY_PASS_ENFORCE_AT: "04 Dec 2027 00:12:00 GMT" }]) {
      const e: Env = { ...settings, RELAY: { idFromName: (name: string) => name, get: (id: unknown) => ({ fetch: async () => { rooms.push(id as string); return new Response(null, { status: 101 }); } }) }, RELAY_LIMITER: allow, RELAY_GLOBAL_LIMITER: allow };
      expect((await handle(new Request(url(`role=server&${proof()}`), upgrade), e)).status).toBe(101);
    }
    expect(rooms).toEqual([SERVER, SERVER, SERVER]);
  });

  test("past its expiry nothing more passes between a PC and its client, even before the sweep", async () => {
    const w = await world("enforce");
    const control = await w.control(await passFor());
    const client = await w.open("role=client");
    const { connection_id } = client.json(0) as { connection_id: string };
    const data = w.prove(await w.open(`role=server&connection_id=${connection_id}&${proof()}`, await passFor()), connection_id);
    await w.box.room.webSocketMessage(data, "before");
    expect(client.sent.at(-1)).toBe("before");
    setSystemTime(new Date(T0 + (RELAY_PASS_LIFETIME_S + RELAY_PASS_SKEW_S) * 1000));
    await w.box.room.webSocketMessage(data, "after");
    expect(client.sent).not.toContain("after");
    expect(data.closedWith).toEqual({ code: 4402, reason: "relay pass expired" });
    expect(control.closedWith).toEqual({ code: 4402, reason: "relay pass expired" });
  });

  test("a warm socket whose room's pass ran out hears why: 4402, not its control socket's going", async () => {
    const w = await world("enforce");
    const control = await w.control(await passFor());
    const warm = await w.open(`role=server&warm=${generationOf(control)}&${proof()}`, await passFor());
    const answer = answerServerChallenge(warm.sent.shift(), PC.secretKey, { server_id: SERVER, role: "warm", connection_id: generationOf(control) });
    await w.box.room.webSocketMessage(warm, answer!);
    const lapse = T0 + (RELAY_PASS_LIFETIME_S + RELAY_PASS_SKEW_S) * 1000;
    setSystemTime(new Date(lapse));
    w.fake.keepalive.set(control, new Date(lapse));
    w.fake.keepalive.set(warm, new Date(lapse));
    await w.box.room.alarm();
    expect(warm.closedWith).toEqual({ code: 4402, reason: "relay pass expired" });
  });
});

describe("a client's assigned frame says whether the PC is connected", () => {
  test("pc_online is true only while a proven control socket is in the room", async () => {
    const fake = fakeState();
    const room = new RelayRoom(fake.state);
    const online = async () => (await connect(room, fake, "role=client")).json(0)["pc_online"];
    expect(await online()).toBe(false);
    // a PC socket still answering its challenge proves nothing yet
    const proving = await connect(room, fake, `role=server&${proof()}`);
    expect(await online()).toBe(false);
    void room.webSocketMessage(proving, answerChallenge(proving.sent[0]!, PC, null)!);
    expect(proving.closedWith).toBeNull();
    expect(await online()).toBe(true);
    closeFromFar(room, proving);
    expect(await online()).toBe(false);
  });
});

