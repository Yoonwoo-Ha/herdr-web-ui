import type { Socket } from "bun";
import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { randomBytes } from "node:crypto";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { BRIDGE_PROLOGUE, bridgeAdapter, BridgeChannelRefused, channelLimits, channelQueuedBytes, HEAD_BYTES, hold, newBridgeKey, openBridgeChannel, readAnswer, release, serveBridgeChannel, Writer } from "./bridge-channel.ts";
import { provenTunnel } from "./bridge-proof.ts";
import { BRIDGE_PORT_TAKEN } from "./machine-setup.ts";
import { tcpForward } from "./machine-tunnel.fixture.ts";
import { openClientSecureChannel, openDaemonSecureChannel } from "../../../../packages/mux/relay-e2ee.ts";
import { pipePair } from "../../../../packages/crypto/memory-pipe.test-helpers.ts";
import type { SshConnection } from "./ssh.ts";

const TOKEN = "f".repeat(64);
const stops: (() => unknown)[] = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });
const kept = <T extends { stop(force?: boolean): unknown }>(server: T): T => { stops.push(() => server.stop(true)); return server; };

/** a bridge's HTTP side: its token alone is let in; it echoes a body and a WebSocket message, and says who reached it */
function httpBridge(heard: string[] = []) {
  return kept(Bun.serve({ hostname: "127.0.0.1", port: 0,
    async fetch(request, server) {
      heard.push(`${request.method} ${new URL(request.url).pathname} ${request.headers.get("authorization") ?? ""}`);
      if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response(null, { status: 401 });
      if (new URL(request.url).pathname === "/ws" && server.upgrade(request)) return;
      if (request.method === "POST") return new Response(await request.arrayBuffer());
      return Response.json({ ok: true });
    },
    websocket: { message(ws, message) { ws.send(message); } },
  }));
}

/** carries each connection to `target` byte for byte, keeping what went each way */
function relay(target: number) {
  const up: Uint8Array[] = [], down: Uint8Array[] = [];
  const forward = tcpForward(target, (direction, chunk) => (direction === "up" ? up : down).push(chunk));
  stops.push(() => forward.stop());
  const text = (chunks: Uint8Array[]) => Buffer.concat(chunks).toString("latin1");
  return { port: forward.port, sent: () => text(up), answered: () => Buffer.concat(down), stop: () => forward.stop() };
}

/** ssh as the tunnel sees it: each forward made by `forward`, ended with the connection */
const ssh = (forward: (remote: number) => { port: number | undefined; stop(): unknown }) => ({
  whenClosed: (stop: () => void) => stops.push(stop),
  forward: async (remote: number) => {
    const made = forward(remote);
    stops.push(() => made.stop());
    return { port: made.port!, listening: () => true, close: async () => { await made.stop(); } };
  },
}) as unknown as SshConnection;

function bridge(heard?: string[]) {
  const http = httpBridge(heard);
  const key = newBridgeKey();
  const channel = serveBridgeChannel(key.keyPair, http.port!);
  stops.push(() => channel.stop());
  const descriptor: BridgeDescriptor = { managed_remote: true, port: http.port!, token: TOKEN, pid: process.pid, socket_path: "/s", bridge_protocol: 1, bundle_version: "61", bridge_key: key.publicKey, channel_port: channel.port };
  return { http, key, channel, descriptor };
}

describe("the bridge's protected channel", () => {
  it("carries the app's requests, bodies and WebSockets to the bridge, and its answers back", async () => {
    const { descriptor } = bridge();
    const endpoint = await provenTunnel(ssh((remote) => tcpForward(remote)), descriptor);
    const auth = { authorization: `Bearer ${endpoint.token}` };
    expect(await (await fetch(`${endpoint.url}/api/health`, { headers: auth })).json()).toEqual({ ok: true });
    expect((await fetch(`${endpoint.url}/api/health`)).status).toBe(401);
    const body = randomBytes(3 * 1024 * 1024);
    const echoed = new Uint8Array(await (await fetch(`${endpoint.url}/echo`, { method: "POST", headers: auth, body })).arrayBuffer());
    expect(Buffer.from(echoed).equals(body)).toBe(true);
    const ws = authenticatedWebSocket(`${endpoint.url.replace("http:", "ws:")}/ws`, endpoint.token);
    const echo = new Promise<string>((resolve, reject) => { ws.onmessage = (message) => resolve(String(message.data)); ws.onerror = () => reject(new Error("socket failed")); });
    ws.onopen = () => ws.send("through the channel");
    expect(await echo).toBe("through the channel");
    ws.close();
  });

  // the adapter carries one request a connection (bridge-channel.ts admitted): a caller told nothing of it keeps the
  // connection for its next request and, when the end has not reached it yet, loses that request to a reset
  it("tells its caller that a connection ends with its answer, so no next request is sent on it", async () => {
    const { descriptor } = bridge();
    const adapter = bridgeAdapter(descriptor.channel_port!, descriptor.bridge_key!, TOKEN, 5_000);
    stops.push(() => adapter.stop());
    let answer = "";
    const ended = Promise.withResolvers<void>();
    await Bun.connect({ hostname: "127.0.0.1", port: adapter.port, socket: {
      open(socket) { socket.write(`GET /x HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${adapter.secret}\r\n\r\n`); },
      data(_socket, chunk) { answer += Buffer.from(chunk).toString("latin1"); },
      close() { ended.resolve(); },
      error() { ended.resolve(); },
    } });
    await ended.promise;
    const head = answer.slice(0, answer.indexOf("\r\n\r\n")).split("\r\n");
    expect(head[0]).toBe("HTTP/1.1 200 OK");
    expect(head.filter((line) => /^(connection|keep-alive):/i.test(line))).toEqual(["connection: close"]);
  });

  it("leaves a program that carries its bytes nothing to read: the token never crosses it in the clear", async () => {
    const { descriptor } = bridge();
    let carrier: ReturnType<typeof relay> | undefined;
    const endpoint = await provenTunnel(ssh((remote) => carrier = relay(remote)), descriptor);
    expect((await fetch(`${endpoint.url}/api/health`, { headers: { authorization: `Bearer ${endpoint.token}` } })).status).toBe(200);
    const sent = carrier!.sent();
    expect(sent).toContain("e2ee_hello");
    expect(sent).not.toContain(TOKEN);
    expect(sent).not.toContain("Bearer");
    expect(sent).not.toContain("/api/health");
  });

  it("refuses a program that answers the forward itself before the endpoint is handed out, and sends it no token", async () => {
    const { descriptor } = bridge();
    const heard: string[] = [];
    const told = await provenTunnel(ssh(() => kept(Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
      heard.push(request.headers.get("authorization") ?? "");
      return Response.json({ ok: true });
    } }))), descriptor).then(() => "opened", (error: Error) => error.message);
    expect(told).toBe(BRIDGE_PORT_TAKEN);
    expect(heard.join("")).not.toContain(TOKEN);
  });

  it("refuses a man in the middle with a key of its own, even one that carries everything on to the real bridge", async () => {
    const reached: string[] = [];
    const { descriptor } = bridge(reached);
    // a channel of its own key in front of the real bridge, and what the app sent it kept
    const middle = serveBridgeChannel(newBridgeKey().keyPair, descriptor.port);
    stops.push(() => middle.stop());
    let seen: ReturnType<typeof relay> | undefined;
    const told = await provenTunnel(ssh(() => seen = relay(middle.port)), descriptor).then(() => "opened", (error: Error) => error.message);
    expect(told).not.toBe("opened");
    expect(seen!.sent()).toContain("e2ee_hello");
    expect(seen!.sent()).not.toContain(TOKEN);
    expect(reached).toEqual([]);
  });

  it("refuses a bridge's answer replayed from an earlier connection", async () => {
    const { descriptor } = bridge();
    const recorder = relay(descriptor.channel_port!);
    (await openBridgeChannel(recorder.port, descriptor.bridge_key!, AbortSignal.timeout(5_000))).close();
    const recorded = recorder.answered();
    expect(recorded.byteLength).toBeGreaterThan(0);
    const replay = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data(socket) { socket.write(recorded); } } }));
    const refusal = await openBridgeChannel(replay.port, descriptor.bridge_key!, AbortSignal.timeout(5_000)).then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(BridgeChannelRefused);
    expect((refusal as BridgeChannelRefused).answered).toBe(true);
  });

  it("closes a connection that opens only after its deadline refused it, so nothing is left open behind the refusal", async () => {
    const [opened, closed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const listener = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open() { opened.resolve(); }, data() {}, close() { closed.resolve(); } } }));
    const deadline = new AbortController();
    const attempt = openBridgeChannel(listener.port, newBridgeKey().publicKey, deadline.signal).then(() => "opened", (error: unknown) => error instanceof BridgeChannelRefused ? "refused" : String(error));
    // the deadline passes while the connect is still on its way: it lands after the refusal
    deadline.abort();
    expect(await attempt).toBe("refused");
    await opened.promise;
    const gone = await Promise.race([closed.promise.then(() => "closed"), new Promise<string>((resolve) => AbortSignal.timeout(5_000).addEventListener("abort", () => resolve("still open"), { once: true }))]);
    expect(gone).toBe("closed");
  });

  it("tells a listener that says nothing from one that answers wrong", async () => {
    const { descriptor } = bridge();
    const silent = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }));
    // the deadline is what is tested here: a short one
    const refusal = await openBridgeChannel(silent.port, descriptor.bridge_key!, AbortSignal.timeout(300)).then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(BridgeChannelRefused);
    expect((refusal as BridgeChannelRefused).answered).toBe(false);
  });
});

/**
 * What a caller of the adapter receives when the bridge answers by `answer`'s steps, its socket written to as they say:
 * `seen(text)` holds a step until the caller has received `text`, so an answer can arrive in two parts for certain.
 */
async function answeredThrough(answer: (bridge: { write(text: string): void; end(): void }, seen: (text: string) => Promise<void>) => Promise<void>): Promise<string> {
  let received = "";
  const waits: { text: string; resolve(): void }[] = [];
  const settle = () => { for (const wait of [...waits]) if (received.includes(wait.text)) { waits.splice(waits.indexOf(wait), 1); wait.resolve(); } };
  const seen = (text: string) => new Promise<void>((resolve) => { waits.push({ text, resolve }); settle(); });
  let asked = false;
  const source = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data(socket) {
    if (asked) return;
    asked = true;
    void answer({ write: (text) => { socket.write(text); }, end: () => { socket.end(); } }, seen);
  } } }));
  const key = newBridgeKey();
  const channel = serveBridgeChannel(key.keyPair, source.port);
  stops.push(() => channel.stop());
  const adapter = bridgeAdapter(channel.port, key.publicKey, TOKEN, 5_000);
  stops.push(() => adapter.stop());
  const ended = Promise.withResolvers<void>();
  const client = await Bun.connect({ hostname: "127.0.0.1", port: adapter.port, socket: {
    open(socket) { socket.write(`GET /x HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${adapter.secret}\r\n\r\n`); },
    data(_socket, chunk) { received += Buffer.from(chunk).toString("latin1"); settle(); },
    close() { ended.resolve(); },
    error() { ended.resolve(); },
  } });
  stops.push(() => client.terminate());
  await ended.promise;
  return received;
}

/** the connection and keep-alive lines of each answer head in `text`, by its status line */
const connectionLines = (text: string) => text.split("\r\n\r\n").filter((part) => part.startsWith("HTTP/"))
  .map((head) => { const [status, ...lines] = head.split("\r\n"); return [status, lines.filter((line) => /^(connection|keep-alive):/i.test(line))]; });

describe("the adapter's spare channels", () => {
  afterEach(() => { setSystemTime(); });

  /** ssh's forward with a hand on it: `hold` keeps every connection made after it from being carried, `lose` ends the ones there at the PC alone */
  function handledForward(target: number) {
    interface Side { remote?: Socket<unknown>; held: Uint8Array[]; greeted: boolean; lost: boolean }
    const open = new Set<Socket<Side>>();
    let gate = Promise.withResolvers<void>();
    gate.resolve();
    let taken = 0, greeted = 0;
    const listener = kept(Bun.listen<Side>({ hostname: "127.0.0.1", port: 0, socket: {
      open(local) {
        taken += 1;
        open.add(local);
        const side: Side = local.data = { held: [], greeted: false, lost: false };
        const end = () => { if (!side.lost) local.end(); };
        void gate.promise.then(() => open.has(local) ? Bun.connect<unknown>({ hostname: "127.0.0.1", port: target, socket: {
          open(remote) { side.remote = remote; for (const chunk of side.held.splice(0)) remote.write(chunk); },
          data(_remote, chunk) { if (!side.greeted) { side.greeted = true; greeted += 1; } local.write(chunk); },
          close: end, error: end,
        } }) : undefined).catch(end);
      },
      data(local, chunk) { const { remote, held, lost } = local.data; if (remote) { if (!lost) remote.write(chunk); } else held.push(new Uint8Array(chunk)); },
      close(local) { open.delete(local); local.data.remote?.end(); },
      error(local) { open.delete(local); local.data.remote?.end(); },
    } }));
    return {
      port: listener.port, taken: () => taken, greeted: () => greeted, open: () => open.size,
      hold: () => { gate = Promise.withResolvers<void>(); return gate.resolve; },
      lose: () => { for (const { data } of open) { data.lost = true; data.remote?.terminate(); } },
    };
  }
  async function until(done: () => boolean, what: string): Promise<void> {
    for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) if (Date.now() > deadline) throw new Error(`${what} never came`);
  }
  /** an adapter that keeps spares, on a forward to a bridge of its own; its openings have a minute, so nothing here ends by that */
  function sparing(heard: string[] = [], channelPort?: number, key = newBridgeKey()) {
    const forward = handledForward(channelPort ?? (() => { const channel = serveBridgeChannel(key.keyPair, httpBridge(heard).port!); stops.push(() => channel.stop()); return channel.port; })());
    const adapter = bridgeAdapter(forward.port, key.publicKey, TOKEN, 60_000, { spares: true });
    stops.push(() => adapter.stop());
    const ask = (path = "/x", secret = adapter.secret) => fetch(`http://127.0.0.1:${adapter.port}${path}`, { headers: { authorization: `Bearer ${secret}` } });
    /** one request, and the two spares it leaves are open */
    const begun = async () => {
      expect((await ask("/first")).status).toBe(200);
      await until(() => forward.greeted() === 3, "two spares");
    };
    return { forward, adapter, ask, begun };
  }

  it("carries a request and a WebSocket on channels opened before them, while the PC opens no other", async () => {
    const { forward, adapter, ask, begun } = sparing();
    await begun();
    forward.hold();
    expect(await (await ask()).json()).toEqual({ ok: true });
    const ws = authenticatedWebSocket(`ws://127.0.0.1:${adapter.port}/ws`, adapter.secret);
    const echo = new Promise<string>((resolve, reject) => { ws.onmessage = (message) => resolve(String(message.data)); ws.onerror = () => reject(new Error("socket failed")); });
    ws.onopen = () => ws.send("on a spare");
    expect(await echo).toBe("on a spare");
    ws.close();
  });

  it("opens none for a caller it refuses", async () => {
    const { forward, ask } = sparing();
    expect((await ask("/x", "0".repeat(64))).status).toBe(401);
    expect(forward.taken()).toBe(0);
  });

  // the bridge's server closed them meanwhile, and a PC that wakes sends before that news reaches it and before any timer
  it("opens a new channel for the first request after this PC slept", async () => {
    const heard: string[] = [];
    const { forward, ask, begun } = sparing(heard);
    await begun();
    forward.lose();
    setSystemTime(new Date(Date.now() + 30_000));
    expect((await ask("/awake")).status).toBe(200);
    expect(heard.filter((line) => line.includes("/awake"))).toHaveLength(1);
  });

  it("sends a request once when its channel ends without an answer", async () => {
    const read: string[] = [];
    const http = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data(socket, chunk) {
      const path = Buffer.from(chunk).toString("latin1").split(" ")[1]!;
      read.push(path);
      if (path === "/lost") socket.terminate();
      else socket.end("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
    } } }));
    const key = newBridgeKey();
    const channel = serveBridgeChannel(key.keyPair, http.port);
    stops.push(() => channel.stop());
    const { ask, begun } = sparing([], channel.port, key);
    await begun();
    expect(await ask("/lost").then(({ status }) => status, () => "failed")).toBe("failed");
    expect((await ask("/next")).status).toBe(200);
    expect(read).toEqual(["/first", "/lost", "/next"]);
  });

  it("leaves no channel open once it stops, ready or still opening", async () => {
    const { forward, adapter, ask, begun } = sparing();
    await begun();
    const letOn = forward.hold();
    // it takes one of the two, and the one opened in its place gets no further than the forward
    expect((await ask()).status).toBe(200);
    await until(() => forward.taken() === 4 && forward.open() === 2, "one ready and one opening");
    adapter.stop();
    await until(() => forward.open() === 0, "the end of both");
    letOn();
    expect(forward.taken()).toBe(4);
  });

  it("keeps two PCs' channels apart", async () => {
    const heard: [string[], string[]] = [[], []];
    const [one, other] = [sparing(heard[0]), sparing(heard[1])];
    await Promise.all([one.begun(), other.begun()]);
    const answers = await Promise.all(["/1", "/2", "/3"].flatMap((path) => [one.ask(`/one${path}`), other.ask(`/other${path}`)]));
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200, 200]);
    const paths = heard.map((lines) => lines.map((line) => line.split(" ")[1]!).sort());
    expect(paths).toEqual([["/first", "/one/1", "/one/2", "/one/3"], ["/first", "/other/1", "/other/2", "/other/3"]]);
  });
});

describe("the answer the adapter hands its caller", () => {
  const FINAL = "HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok";

  it("puts the close on the final answer after an interim one, whether the two come together or apart", async () => {
    const together = await answeredThrough(async (bridge) => { bridge.write(`HTTP/1.1 100 Continue\r\n\r\n${FINAL}`); bridge.end(); });
    expect(connectionLines(together)).toEqual([["HTTP/1.1 100 Continue", []], ["HTTP/1.1 200 OK", ["connection: close"]]]);
    expect(together.endsWith("\r\n\r\nok")).toBe(true);
    const apart = await answeredThrough(async (bridge, seen) => {
      bridge.write("HTTP/1.1 103 Early Hints\r\nlink: </a.css>; rel=preload\r\n\r\nHTTP/1.1 200 OK\r\ncontent-le");
      await seen("rel=preload\r\n\r\n");
      bridge.write("ngth: 2\r\nconnection: keep-alive\r\n\r\nok");
      bridge.end();
    });
    expect(connectionLines(apart)).toEqual([["HTTP/1.1 103 Early Hints", []], ["HTTP/1.1 200 OK", ["connection: close"]]]);
    expect(apart).toContain("content-length: 2\r\n");
  });

  it("hands a WebSocket's switch on as the bridge sent it", async () => {
    const switched = "HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n";
    expect(await answeredThrough(async (bridge) => { bridge.write(switched); bridge.end(); })).toBe(switched);
  });

  it("ends the connection on a head with a folded line, a connection line's or any other's", async () => {
    for (const folded of ["connection: keep-alive,\r\n close", "x-note: one\r\n\ttwo"]) {
      expect(await answeredThrough(async (bridge) => { bridge.write(`HTTP/1.1 200 OK\r\n${folded}\r\ncontent-length: 2\r\n\r\nok`); bridge.end(); })).toBe("");
    }
  });

  it("ends the connection on a head past its limit, though it ends in the last of its parts", async () => {
    const big = `HTTP/1.1 200 OK\r\nx-big: ${"a".repeat(33_000)}\r\ncontent-length: 2\r\n\r\nok`;
    expect(await answeredThrough(async (bridge) => { bridge.write(big); bridge.end(); })).toBe("");
  });

  it("hands on what it held when the bridge ends before the bytes could be an answer head", async () => {
    expect(await answeredThrough(async (bridge) => { bridge.write("HTT"); bridge.end(); })).toBe("HTT");
  });
});

describe("what the channel holds is what it charges", () => {
  // a view into a larger buffer would keep all of it alive while only the view's bytes are counted
  it("holds a part of a larger buffer in one of its own", () => {
    const before = channelQueuedBytes();
    const side = { held: [] as Uint8Array[], heldBytes: 0 };
    const tail = new Uint8Array(1000).subarray(990);
    expect(hold(side, tail)).toBeNull();
    expect(side.held.map((bytes) => bytes.buffer.byteLength)).toEqual([10]);
    expect(channelQueuedBytes() - before).toBe(10);
    release(side);
    expect(channelQueuedBytes()).toBe(before);
  });

  it("queues the unwritten part of a write in a buffer of its own, and counts a chunk until all of it is written", () => {
    const before = channelQueuedBytes();
    let takes = 10;
    const socket = { write: (bytes: Uint8Array) => Math.min(bytes.byteLength, takes), end() {} };
    const writer = new Writer(socket as never, () => {});
    writer.write(new Uint8Array(1000).subarray(900));
    // the 90 bytes it could not write, in a buffer of their own: nothing of the 1000 behind them
    expect(channelQueuedBytes() - before).toBe(90);
    takes = 30;
    writer.drain();
    // 30 more written, but the chunk they were part of is still held whole, and counted whole
    expect(writer.backlog).toBe(60);
    expect(channelQueuedBytes() - before).toBe(90);
    takes = 1000;
    writer.drain();
    expect(writer.backlog).toBe(0);
    expect(channelQueuedBytes()).toBe(before);
  });
});

describe("an answer head at the limit", () => {
  /** an answer head of `size` bytes before its terminator, and its body */
  const answer = (size: number) => {
    const start = "HTTP/1.1 200 OK\r\nx-pad: ";
    return Buffer.from(`${start}${"a".repeat(size - start.length)}\r\n\r\nok`, "latin1");
  };
  /** what the adapter does with `bytes` read in the parts `cuts` makes: the first judgement that is not to wait */
  const judged = (bytes: Buffer, cuts: number[]) => {
    for (const cut of [...cuts, bytes.byteLength]) {
      const read = readAnswer(bytes.subarray(0, cut));
      if (read.kind !== "wait") return read.kind;
    }
    return "wait";
  };

  it("judges a head that ends at the limit the same, whole or split inside its terminator", () => {
    const bytes = answer(HEAD_BYTES);
    expect(judged(bytes, [])).toBe("on");
    for (const inside of [1, 2, 3]) expect(judged(bytes, [HEAD_BYTES + inside])).toBe("on");
  });

  it("refuses a head one byte past the limit, whole or split inside its terminator", () => {
    const bytes = answer(HEAD_BYTES + 1);
    expect(judged(bytes, [])).toBe("end");
    for (const inside of [1, 2, 3]) expect(judged(bytes, [HEAD_BYTES + 1 + inside])).toBe("end");
  });
});

describe("the bridge channel's own prologue", () => {
  /**
   * One handshake over an in-memory carrier with one static key, each end given a prologue or none, as the relay's openers
   * take it (the relay names none): whether it opens.
   */
  async function handshake(client: Uint8Array | undefined, daemon: Uint8Array | undefined): Promise<"open" | "refused"> {
    const key = newBridgeKey();
    const [clientEnd, daemonEnd] = pipePair();
    const settled = Promise.withResolvers<"open" | "refused">();
    const daemonOpening = openDaemonSecureChannel(daemonEnd, { daemonKeyPair: key.keyPair, ...(daemon ? { prologue: daemon } : {}) });
    daemonOpening.catch(() => settled.resolve("refused"));
    const opened = await openClientSecureChannel(clientEnd, { daemonPublicKeyB64: key.publicKey, ...(client ? { prologue: client } : {}),
      events: { onopen: () => settled.resolve("open"), onclose: () => settled.resolve("refused") } });
    const outcome = await settled.promise;
    opened.close();
    await daemonOpening.then((channel) => channel.close(), () => {});
    return outcome;
  }

  it("never completes a bridge handshake against the relay's of the same key, either way round", async () => {
    const bridge = BRIDGE_PROLOGUE;
    expect(await handshake(bridge, bridge)).toBe("open");
    expect(await handshake(undefined, undefined)).toBe("open");
    expect(await handshake(bridge, undefined)).toBe("refused");
    expect(await handshake(undefined, bridge)).toBe("refused");
  });
});

describe("the bridge channel's byte limits", () => {
  it("reads no more of a caller while its channel opens than what was already on its way, and ends it at the deadline", async () => {
    // the forward's far end takes the connection and never answers the handshake; the adapter gives up after its deadline,
    // which is what this test waits for: half a second here
    const silent = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }));
    const key = newBridgeKey();
    const adapter = bridgeAdapter(silent.port, key.publicKey, TOKEN, 500);
    stops.push(() => adapter.stop());
    const closed = Promise.withResolvers<void>();
    const body = new Uint8Array(32 * 1024 * 1024);
    let left = body, peak = 0;
    const send = (socket: { write(bytes: Uint8Array): number }) => {
      while (left.length) {
        const written = Math.max(socket.write(left), 0);
        left = left.subarray(written);
        peak = Math.max(peak, channelQueuedBytes());
        if (written === 0) return;
      }
    };
    const client = await Bun.connect({ hostname: "127.0.0.1", port: adapter.port, socket: {
      open(socket) {
        socket.write(`POST /upload HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${adapter.secret}\r\ncontent-length: ${body.length}\r\n\r\n`);
        send(socket);
      },
      drain(socket) { send(socket); },
      data() {},
      close() { closed.resolve(); },
    } });
    stops.push(() => client.terminate());
    await closed.promise;
    peak = Math.max(peak, channelQueuedBytes());
    expect(peak).toBeLessThanOrEqual(1024 * 1024);
    expect(body.length - left.length).toBeLessThan(16 * 1024 * 1024);
  });

  it("holds a bounded number of bytes for a caller that reads slower than the bridge sends", async () => {
    const total = 64 * 1024 * 1024;
    const chunk = new Uint8Array(64 * 1024);
    let sent = 0;
    // the bridge's side: writes as fast as its socket takes it
    const pump = (socket: { write(bytes: Uint8Array): number; end(): void }) => {
      while (sent < total) {
        const part = chunk.subarray(0, Math.min(chunk.length, total - sent));
        const written = Math.max(socket.write(part), 0);
        sent += written;
        if (written < part.length) return;
      }
      socket.end();
    };
    const source = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open: pump, drain: pump, data() {} } }));
    const key = newBridgeKey();
    const channel = serveBridgeChannel(key.keyPair, source.port);
    stops.push(() => channel.stop());
    const adapter = bridgeAdapter(channel.port, key.publicKey, TOKEN, 5_000);
    stops.push(() => adapter.stop());
    let received = 0, peak = 0;
    const done = Promise.withResolvers<void>();
    // the caller takes one chunk a turn of the event loop: slower than the bridge sends
    const client = await Bun.connect({ hostname: "127.0.0.1", port: adapter.port, socket: {
      open(socket) { socket.write(`GET /stream HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${adapter.secret}\r\n\r\n`); },
      data(socket, data) {
        received += data.byteLength;
        peak = Math.max(peak, channelQueuedBytes());
        socket.pause();
        setImmediate(() => socket.resume());
      },
      close() { done.resolve(); },
    } });
    stops.push(() => client.terminate());
    await done.promise;
    expect(received).toBe(total);
    expect(peak).toBeLessThan(8 * 1024 * 1024);
  }, 30_000);
});

describe("the process-wide byte budget, on every path that holds bytes", () => {
  const limits = { ...channelLimits };
  afterEach(() => { Object.assign(channelLimits, limits); });

  /** `event`, or a failure once `ms` passed: the adapter's own deadline is a minute, so a close sooner is the budget's */
  const within = <T>(event: Promise<T>, ms: number): Promise<T> => {
    const { promise, reject } = Promise.withResolvers<T>();
    AbortSignal.timeout(ms).addEventListener("abort", () => reject(new Error(`nothing happened within ${ms} ms`)), { once: true });
    return Promise.race([event, promise]);
  };

  /** a caller whose first write is `first` (SECRET stands for the adapter's own), through a forward that never answers the handshake */
  async function refusedWith(first: Buffer): Promise<string> {
    const silent = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }));
    const adapter = bridgeAdapter(silent.port, newBridgeKey().publicKey, TOKEN, 60_000);
    stops.push(() => adapter.stop());
    const closed = Promise.withResolvers<string>();
    let answer = "";
    const client = await Bun.connect({ hostname: "127.0.0.1", port: adapter.port, socket: {
      open(socket) { socket.write(Buffer.from(first.toString("latin1").replace("SECRET", adapter.secret), "latin1")); },
      data(_socket, data) { answer += Buffer.from(data).toString("latin1"); },
      close() { closed.resolve(answer.split("\r\n")[0] ?? ""); },
    } });
    stops.push(() => client.terminate());
    return within(closed.promise, 5_000);
  }
  const request = (body: number) => Buffer.concat([Buffer.from(`POST /upload HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer SECRET\r\ncontent-length: ${body}\r\n\r\n`), Buffer.alloc(body)]);

  it("refuses a connection whose held bytes would take the process past its total, counting every connection's", async () => {
    channelLimits.total = 20 * 1024;
    // a first caller held while its channel opens: the forward hears of it once that caller is let in
    const admitted = Promise.withResolvers<void>();
    const silent = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open() { admitted.resolve(); }, data() {} } }));
    const adapter = bridgeAdapter(silent.port, newBridgeKey().publicKey, TOKEN, 60_000);
    stops.push(() => adapter.stop());
    const first = await Bun.connect({ hostname: "127.0.0.1", port: adapter.port, socket: {
      open(socket) { socket.write(Buffer.from(request(12 * 1024).toString("latin1").replace("SECRET", adapter.secret), "latin1")); },
      data() {},
    } });
    stops.push(() => first.terminate());
    await within(admitted.promise, 5_000);
    // a second caller's bytes would take the two past the total, though under its own limit
    expect(await refusedWith(request(12 * 1024))).toBe("HTTP/1.1 503 Service Unavailable");
  });

  it("counts a request head being read toward the total", async () => {
    channelLimits.total = 8 * 1024;
    // a head that has not ended yet, longer than the total
    expect(await refusedWith(Buffer.from(`GET / HTTP/1.1\r\nx-long: ${"a".repeat(16 * 1024)}`))).toBe("HTTP/1.1 503 Service Unavailable");
  });

  it("holds the body that came with the first request to the connection's own limit", async () => {
    channelLimits.held = 8 * 1024;
    expect(await refusedWith(request(16 * 1024))).toBe("HTTP/1.1 413 Content Too Large");
    expect(channelQueuedBytes()).toBe(0);
  });

  it("holds a frame not yet whole within the total, and lets it go when its connection ends", async () => {
    const key = newBridgeKey();
    const channel = serveBridgeChannel(key.keyPair, 1);
    stops.push(() => channel.stop());
    channelLimits.total = 8 * 1024;
    const closed = Promise.withResolvers<void>();
    const client = await Bun.connect({ hostname: "127.0.0.1", port: channel.port, socket: { data() {}, close() { closed.resolve(); } } });
    stops.push(() => client.terminate());
    // a frame's header saying 64 KiB are coming, then 16 KiB of them: past the total while the frame is not yet whole
    const header = new Uint8Array(5);
    new DataView(header.buffer).setUint32(0, 64 * 1024 + 1);
    header[4] = 1;
    client.write(Buffer.concat([header, new Uint8Array(16 * 1024)]));
    await within(closed.promise, 5_000);
    expect(channelQueuedBytes()).toBe(0);
  });

  it("counts what waits to be encrypted into an open channel toward the total", async () => {
    const key = newBridgeKey();
    const reached = Promise.withResolvers<void>();
    // the bridge's side: told of the request head once the channel is open, then reading nothing more
    const target = kept(Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data(socket) { reached.resolve(); socket.pause(); } } }));
    const channel = serveBridgeChannel(key.keyPair, target.port);
    stops.push(() => channel.stop());
    channelLimits.total = 32 * 1024;
    const adapter = bridgeAdapter(channel.port, key.publicKey, TOKEN, 5_000);
    stops.push(() => adapter.stop());
    const closed = Promise.withResolvers<void>();
    const client = await Bun.connect({ hostname: "127.0.0.1", port: adapter.port, socket: {
      open(socket) { socket.write(`POST /upload HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${adapter.secret}\r\ncontent-length: 1000000\r\n\r\n`); },
      data() {},
      close() { closed.resolve(); },
    } });
    stops.push(() => client.terminate());
    await within(reached.promise, 5_000);
    // one write past the total, all of it waiting to be encrypted at once
    client.write(new Uint8Array(64 * 1024));
    await within(closed.promise, 5_000);
  });
});
