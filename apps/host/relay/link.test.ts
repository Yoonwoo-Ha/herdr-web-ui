import { afterEach, expect, it } from "bun:test";
import { loadRelayIdentity } from "./identity.ts";
import { RelayLink, WAKE_PROBE_TIMEOUT_MS } from "./link.ts";
import type { RelayLinkOptions } from "./link.ts";
import { bounded, deferred, relayFixture, relayPhone, TestClock } from "./test-helpers.ts";
import { serverChallenge } from "../../../packages/crypto/relay-server-proof.ts";
import { importPublicKey } from "../../../packages/mux/relay-e2ee.ts";
import type { Transport } from "../../../packages/mux/relay-e2ee.ts";
import { RELAY_IDENTITY_SHARED, RELAY_PASS_CLOSE, signRelayPass, SERVER_PROOF_CLOSE, SERVER_PROOF_REQUIRED } from "../../../packages/protocol/relay-pass.ts";

const fixtures: ReturnType<typeof relayFixture>[] = [];
const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const fixture of fixtures.splice(0)) await fixture.close();
});

for (const refusal of [
  { reason: "server proof timed out", code: SERVER_PROOF_CLOSE, permanent: false },
  { reason: "invalid or expired server proof", code: SERVER_PROOF_CLOSE, permanent: false },
  { reason: SERVER_PROOF_REQUIRED, code: SERVER_PROOF_CLOSE, permanent: false },
  { reason: "too many server proofs pending", code: 1013, permanent: false },
  { reason: "server key does not match server_id", code: SERVER_PROOF_CLOSE, permanent: true },
  { reason: "invalid server key", code: SERVER_PROOF_CLOSE, permanent: true },
  { reason: "protocol order", code: 4000, permanent: false },
]) {
  it(`${refusal.permanent ? "stops and reports" : "retries"} after ${refusal.reason} on the control socket`, async () => {
    const fixture = relayFixture();
    fixtures.push(fixture);
    const clock = new TestClock();
    const failed = deferred<{ error: string; code: string | undefined }>();
    const states: string[] = [];
    let attempts = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
      websocket: {
        open(socket) {
          if (refusal.code === 4000) socket.send('{"type":"sync","connection_ids":[]}');
          else socket.close(refusal.code, refusal.reason);
        },
        message() {},
      },
    });
    const link = new RelayLink({
      relay: `ws://127.0.0.1:${server.port}`, identity: loadRelayIdentity(fixture.stateDir),
      services: fixture.app.context.services, port: fixture.app.port, clock, random: () => 0.5,
      connect: (url) => { attempts++; return new WebSocket(url); },
      onState: (phase, error, code) => {
        states.push(phase);
        if (phase === "error" && error) failed.resolve({ error, code });
      },
    });
    try {
      link.start();
      const { error, code } = await bounded(failed.promise);
      expect(code).toBe(refusal.permanent ? "server_key_refused" : "relay_unreachable");
      if (refusal.permanent) {
        expect(error).toContain(String(SERVER_PROOF_CLOSE));
        clock.advance(60_000);
        expect(attempts).toBe(1);
        expect(clock.tasks.size).toBe(0);
      } else {
        clock.advance(999);
        expect(attempts).toBe(1);
        clock.advance(1);
        expect(attempts).toBe(2);
        expect(states.at(-1)).toBe("connecting");
      }
    } finally {
      await link.stop();
      await server.stop(true);
    }
  });
}

it("reconnects linearly from one to thirty seconds with twenty percent jitter and cancels on stop", async () => {
  const fixture = relayFixture();
  fixtures.push(fixture);
  const clock = new TestClock();
  const attempts: number[] = [];
  let random = 0;
  const link = new RelayLink({
    relay: "wss://relay.example", identity: loadRelayIdentity(fixture.stateDir),
    services: fixture.app.context.services, port: fixture.app.port, clock, random: () => random,
    connect: () => { attempts.push(clock.now()); throw new Error("Network unavailable"); },
    onState: () => {},
  });
  link.start();
  expect(attempts).toEqual([0]);
  for (let attempt = 1; attempt <= 35; attempt++) {
    const delay = Math.min(attempt, 30) * 1000 * (random === 0 ? 0.8 : 1.2);
    clock.advance(delay - 1);
    expect(attempts).toHaveLength(attempt);
    random = random === 0 ? 1 : 0;
    clock.advance(1);
    expect(attempts).toHaveLength(attempt + 1);
  }
  await link.stop();
  clock.advance(60_000);
  expect(attempts).toHaveLength(36);
  expect(clock.tasks.size).toBe(0);
});

function controlRetries() {
  const fixture = relayFixture();
  fixtures.push(fixture);
  const identity = loadRelayIdentity(fixture.stateDir);
  const clock = new TestClock();
  const controls: WebSocket[] = [];
  const warm: WebSocket[] = [];
  const data: string[] = [];
  const said: (string | null)[] = [];
  const link = new RelayLink({
    relay: "wss://relay.example", identity, services: fixture.app.context.services, port: fixture.app.port,
    clock, random: () => 0.5, onState: (phase, error, code) => { if (phase === "error") said.push(code === "relay_unreachable" ? error : `${code}`); },
    connect: (url) => {
      const query = new URL(url).searchParams;
      const socket = { send() {}, close() { socket.onclose?.(new CloseEvent("close", { code: 1000 })); } } as unknown as WebSocket;
      const id = query.get("connection_id");
      if (id) data.push(id);
      else if (query.has("warm")) warm.push(socket);
      else controls.push(socket);
      return socket;
    },
  });
  stops.push(() => link.stop());
  const receive = (socket: WebSocket, frame: string) => socket.onmessage?.(new MessageEvent("message", { data: frame }));
  const sync = () => {
    const socket = controls.at(-1)!;
    socket.onopen?.(new Event("open"));
    receive(socket, serverChallenge(importPublicKey(identity.public_key), { server_id: identity.server_id, role: "control", connection_id: null }).frame);
    receive(socket, JSON.stringify({ type: "sync", connection_ids: [], warm: "ab".repeat(16) }));
    return socket;
  };
  link.start();
  return { clock, controls, warm, data, said, receive, sync, link, identity };
}

const replacement = { code: 1008, reason: "replaced by a newer control socket" };

it("backs off when the same PC repeatedly takes over, and restores fast retries once stable", async () => {
  const { clock, controls, warm, data, receive, sync, link, identity } = controlRetries();
  for (let loss = 1; loss <= 32; loss++) {
    const control = sync();
    clock.advance(3_000);
    control.onclose?.(new CloseEvent("close", replacement));
    clock.advance(Math.min(loss, 30) * 1000 - 1);
    expect(controls).toHaveLength(loss);
    clock.advance(1);
    expect(controls).toHaveLength(loss + 1);
  }
  const live = sync();
  expect(warm).toHaveLength(2);
  receive(controls[0]!, '{"type":"pong"}');
  expect(warm).toHaveLength(2);
  // New clients can still join before the spare socket opens.
  const id = "cd".repeat(16);
  receive(live, JSON.stringify({ type: "connected", connection_id: id }));
  expect(data).toEqual([id]);
  for (let i = 0; i < 6; i++) {
    clock.advance(10_000);
    receive(live, '{"type":"pong"}');
    expect(warm).toHaveLength(3);
    if (i === 0) receive(warm.at(-1)!, serverChallenge(importPublicKey(identity.public_key), {
      server_id: identity.server_id, role: "warm", connection_id: "ab".repeat(16),
    }).frame);
    receive(warm.at(-1)!, '{"type":"pong"}');
  }
  live.onclose?.(new CloseEvent("close", replacement));
  clock.advance(999);
  expect(controls).toHaveLength(33);
  clock.advance(1);
  sync();
  expect(controls).toHaveLength(34);
  expect(warm).toHaveLength(4);
  await link.stop();
  expect(clock.tasks.size).toBe(0);
});

// one takeover is what a restart of this PC's own Ovis looks like; a second in a row is another Ovis holding its identity
it("says that another Ovis has this PC's relay identity from the second takeover in a row, and no longer once the streak ends", () => {
  const { clock, said, sync } = controlRetries();
  const lose = (event: CloseEventInit) => { sync().onclose?.(new CloseEvent("close", event)); clock.advance(5_000); };
  for (const event of [replacement, replacement, replacement, { code: 1006 }, replacement]) lose(event);
  const lost = "Relay connection lost; reconnecting.";
  expect(said).toEqual([lost, RELAY_IDENTITY_SHARED, RELAY_IDENTITY_SHARED, lost, lost]);
});

it("network loss, a different policy refusal and a restart all break a takeover streak", () => {
  const { clock, controls, warm, sync } = controlRetries();
  for (const close of [{ code: 1006 }, { code: 1008, reason: "unsupported wire version" }, { ...replacement, code: 1012 }]) {
    const first = controls.length;
    const spares = warm.length;
    for (const [i, event] of [replacement, replacement, close].entries()) {
      const control = sync();
      clock.advance(1_000);
      control.onclose?.(new CloseEvent("close", event));
      clock.advance((i === 1 ? 2_000 : 1_000) - 1);
      expect(controls).toHaveLength(first + i);
      clock.advance(1);
      expect(controls).toHaveLength(first + i + 1);
    }
    expect(warm).toHaveLength(spares + 2);
  }
  sync();
  expect(warm).toHaveLength(7);
});

for (const stall of ["opening", "heartbeat"]) {
  it(`retries a stalled control ${stall} without waiting for a close event`, async () => {
    const fixture = relayFixture();
    fixtures.push(fixture);
    const identity = loadRelayIdentity(fixture.stateDir);
    const clock = new TestClock();
    const sockets: WebSocket[] = [];
    const closed: WebSocket[] = [];
    const states: string[] = [];
    const link = new RelayLink({
      relay: "wss://relay.example", identity, services: fixture.app.context.services, port: fixture.app.port,
      clock, random: () => 0.5, onState: (phase, _error, code) => states.push(code ?? phase),
      connect: () => {
        const socket = { send() {}, close() { closed.push(socket); } } as unknown as WebSocket;
        sockets.push(socket);
        return socket;
      },
    });
    stops.push(() => link.stop());
    link.start();
    const first = sockets[0]!;
    if (stall === "heartbeat") {
      first.onopen?.(new Event("open"));
      const challenge = serverChallenge(importPublicKey(identity.public_key), { server_id: identity.server_id, role: "control", connection_id: null });
      first.onmessage?.(new MessageEvent("message", { data: challenge.frame }));
      first.onmessage?.(new MessageEvent("message", { data: '{"type":"sync","connection_ids":[]}' }));
      expect(states.at(-1)).toBe("online");
    }
    clock.advance(stall === "opening" ? 15_000 : 30_000);
    expect(closed).toEqual([first]);
    expect(states.at(-1)).toBe("relay_unreachable");
    clock.advance(999);
    expect(sockets).toHaveLength(1);
    clock.advance(1);
    expect(sockets).toHaveLength(2);
    first.onclose?.(new CloseEvent("close", { code: RELAY_PASS_CLOSE }));
    expect(states.at(-1)).toBe("connecting");
    sockets[1]!.onclose?.(new CloseEvent("close", { code: RELAY_PASS_CLOSE }));
    expect(states.at(-1)).toBe("pass_required");
    clock.advance(60_000);
    expect(sockets).toHaveLength(2);
    await link.stop();
    expect(clock.tasks.size).toBe(0);
  });
}

for (const warm of [false, true]) {
  it(`opens a warm socket only when the relay's sync says it takes one (${warm ? "it does" : "an older relay"})`, async () => {
    const fixture = relayFixture();
    fixtures.push(fixture);
    const identity = loadRelayIdentity(fixture.stateDir);
    const online = deferred<void>();
    const urls: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
      websocket: {
        open(socket) {
          socket.send(serverChallenge(importPublicKey(identity.public_key), { server_id: identity.server_id, role: "control", connection_id: null }).frame);
        },
        message(socket) { socket.send(JSON.stringify({ type: "sync", connection_ids: [], ...(warm ? { warm: "ab".repeat(16) } : {}) })); },
      },
    });
    const link = new RelayLink({
      relay: `ws://127.0.0.1:${server.port}`, identity, services: fixture.app.context.services, port: fixture.app.port,
      clock: new TestClock(), random: () => 0.5, connect: (url) => { urls.push(url); return new WebSocket(url); },
      onState: (phase) => { if (phase === "online") online.resolve(); },
    });
    try {
      link.start();
      await bounded(online.promise);
      expect(urls.map((url) => new URL(url).searchParams.get("warm"))).toEqual(warm ? [null, "ab".repeat(16)] : [null]);
    } finally {
      await link.stop();
      await server.stop(true);
    }
  });
}

it("tries a warm socket again after a pause when opening one throws", async () => {
  const fixture = relayFixture();
  fixtures.push(fixture);
  const clock = new TestClock();
  const identity = loadRelayIdentity(fixture.stateDir);
  const online = deferred<void>();
  const attempts: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) { return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
    websocket: {
      open(socket) {
        socket.send(serverChallenge(importPublicKey(identity.public_key), { server_id: identity.server_id, role: "control", connection_id: null }).frame);
      },
      message(socket) { socket.send(JSON.stringify({ type: "sync", connection_ids: [], warm: "ab".repeat(16) })); },
    },
  });
  const link = new RelayLink({
    relay: `ws://127.0.0.1:${server.port}`, identity, services: fixture.app.context.services, port: fixture.app.port,
    clock, random: () => 0.5, onState: (phase) => { if (phase === "online") online.resolve(); },
    connect: (url) => {
      const warm = new URL(url).searchParams.get("warm");
      attempts.push(warm);
      if (warm && attempts.filter(Boolean).length === 1) throw new Error("Network unavailable");
      return new WebSocket(url);
    },
  });
  try {
    link.start();
    await bounded(online.promise);
    expect(attempts).toEqual([null, "ab".repeat(16)]);
    clock.advance(999);
    expect(attempts).toHaveLength(2);
    clock.advance(1);
    expect(attempts).toEqual([null, "ab".repeat(16), "ab".repeat(16)]);
  } finally {
    await link.stop();
    await server.stop(true);
  }
});

it("gives up on a warm socket the relay stopped answering and opens another, without waiting for its close", async () => {
  const fixture = relayFixture();
  fixtures.push(fixture);
  const clock = new TestClock();
  const identity = loadRelayIdentity(fixture.stateDir);
  const generation = "ab".repeat(16);
  const opened: { url: URL; socket: WebSocket }[] = [];
  const warmOpened = [deferred<void>(), deferred<void>()];
  let pong = deferred<void>();
  const server = Bun.serve<{ warm: boolean }>({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) {
      return server.upgrade(request, { data: { warm: new URL(request.url).searchParams.has("warm") } }) ? undefined : new Response(null, { status: 400 });
    },
    websocket: {
      open(socket) {
        socket.send(serverChallenge(importPublicKey(identity.public_key), { server_id: identity.server_id,
          role: socket.data.warm ? "warm" : "control", connection_id: socket.data.warm ? generation : null }).frame);
      },
      message(socket, message) {
        if (socket.data.warm) return;
        if (message === '{"type":"ping"}') socket.send('{"type":"pong"}');
        else socket.send(JSON.stringify({ type: "sync", connection_ids: [], warm: generation }));
      },
    },
  });
  const link = new RelayLink({
    relay: `ws://127.0.0.1:${server.port}`, identity, services: fixture.app.context.services, port: fixture.app.port,
    clock, random: () => 0.5, onState: () => {},
    connect: (address) => {
      const url = new URL(address);
      const socket = new WebSocket(address);
      opened.push({ url, socket });
      const warm = opened.filter((entry) => entry.url.searchParams.has("warm")).length;
      if (url.searchParams.has("warm")) {
        const send = socket.send.bind(socket);
        socket.send = (data) => { send(data); if (typeof data === "string" && data.includes('"server_proof"')) warmOpened[warm - 1]?.resolve(); };
      } else socket.addEventListener("message", (event) => { if (event.data === '{"type":"pong"}') pong.resolve(); });
      return socket;
    },
  });
  try {
    link.start();
    await bounded(warmOpened[0]!.promise);
    for (let step = 0; step < 2; step++) {
      pong = deferred<void>();
      clock.advance(10_000);
      await bounded(pong.promise);
    }
    clock.advance(10_000);
    expect(opened.filter((entry) => entry.url.searchParams.has("warm"))).toHaveLength(1);
    clock.advance(1000);
    await bounded(warmOpened[1]!.promise);
    expect(opened.map((entry) => entry.url.searchParams.get("warm"))).toEqual([null, generation, generation]);
  } finally {
    await link.stop();
    await server.stop(true);
  }
});

it("drops and reconnects a control socket that sends an oversized message after the proof", async () => {
  const fixture = relayFixture();
  fixtures.push(fixture);
  const clock = new TestClock();
  const identity = loadRelayIdentity(fixture.stateDir);
  const lost = deferred<string>();
  let attempts = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) { return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
    websocket: {
      open(socket) {
        socket.send(serverChallenge(importPublicKey(identity.public_key), { server_id: identity.server_id, role: "control", connection_id: null }).frame);
      },
      message(socket) { socket.send(JSON.stringify({ type: "pong", padding: "x".repeat(8192) })); },
    },
  });
  const link = new RelayLink({
    relay: `ws://127.0.0.1:${server.port}`, identity, services: fixture.app.context.services, port: fixture.app.port,
    clock, random: () => 0.5, connect: (url) => { attempts++; return new WebSocket(url); },
    onState: (phase, error) => { if (phase === "error" && error) lost.resolve(error); },
  });
  try {
    link.start();
    expect(await bounded(lost.promise)).toContain("reconnecting");
    clock.advance(1000);
    expect(attempts).toBe(2);
  } finally {
    await link.stop();
    await server.stop(true);
  }
});

/** A pass for `serverId` that allows new client sessions or not; the link reads it, and checks no signature. */
async function passFor(serverId: string, newSessions: boolean): Promise<string> {
  const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  return signRelayPass(keys.privateKey, "0badc0de", serverId, Math.floor(Date.now() / 1000), undefined, { newSessions });
}

async function limitedLink(notice: Record<string, unknown> | null, options: Partial<Pick<RelayLinkOptions, "pass" | "honoredPass" | "now" | "onTraffic">> = {}) {
  const fixture = relayFixture();
  fixtures.push(fixture);
  const identity = loadRelayIdentity(fixture.stateDir);
  const key = importPublicKey(identity.public_key);
  const clock = new TestClock();
  const connectionId = "cd".repeat(16);
  const sockets: { control: WebSocket[]; data: WebSocket[] } = { control: [], data: [] };
  const sentOnControl: string[] = [];
  const awaited: { check: (frame: string) => boolean; resolve: () => void }[] = [];
  /** every frame of the client's data socket, as this PC's own end of it sent or heard it */
  const dataFrames: { from: "pc" | "relay"; frame: string | { readonly byteLength: number } }[] = [];
  let pong = deferred<void>();
  let dataPong = deferred<void>();
  const dataProven = deferred<void>();
  const lost = deferred<void>();
  const closing = deferred<void>();
  const arm = clock.setTimeout.bind(clock);
  clock.setTimeout = (callback, ms) => { if (ms === 2_000) closing.resolve(); return arm(callback, ms); };
  type Peer = { role: "control" | "data"; proven: boolean };
  let relayControl: Bun.ServerWebSocket<Peer> | undefined;
  let relayData: Bun.ServerWebSocket<Peer> | undefined;
  const transport: Transport = { onmessage: null, onclose: null, onerror: null, send: (data) => { relayData?.send(data); }, close: () => {} };
  const server = Bun.serve<Peer>({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) {
      const role = new URL(request.url).searchParams.has("connection_id") ? "data" : "control";
      return server.upgrade(request, { data: { role, proven: false } }) ? undefined : new Response(null, { status: 400 });
    },
    websocket: {
      open(socket) {
        if (socket.data.role === "data") relayData = socket; else relayControl = socket;
        socket.send(serverChallenge(key, { server_id: identity.server_id, role: socket.data.role, connection_id: socket.data.role === "data" ? connectionId : null }).frame);
      },
      message(socket, message) {
        if (!socket.data.proven) {
          socket.data.proven = true;
          if (socket.data.role === "data") dataProven.resolve();
          else socket.send(JSON.stringify({ type: "sync", connection_ids: [connectionId], ...(notice === null ? {} : { relay_pass: notice }) }));
          return;
        }
        if (message === '{"type":"ping"}') { socket.send('{"type":"pong"}'); return; }
        if (socket.data.role !== "data") return;
        transport.onmessage?.(typeof message === "string" ? { data: message, isBinary: false }
          : { data: message.buffer.slice(message.byteOffset, message.byteOffset + message.byteLength) as ArrayBuffer, isBinary: true });
      },
    },
  });
  const link = new RelayLink({
    relay: `ws://127.0.0.1:${server.port}`, identity, services: fixture.app.context.services, port: fixture.app.port,
    clock, random: () => 0.5, ...options,
    onState: (phase) => { if (phase === "error") lost.resolve(); },
    connect: (address) => {
      const socket = new WebSocket(address);
      const send = socket.send.bind(socket);
      if (new URL(address).searchParams.has("connection_id")) {
        sockets.data.push(socket);
        socket.send = (data) => { dataFrames.push({ from: "pc", frame: data as string | ArrayBuffer }); send(data); };
        socket.addEventListener("message", (event) => {
          dataFrames.push({ from: "relay", frame: event.data as string | ArrayBuffer });
          if (event.data === '{"type":"pong"}') dataPong.resolve();
        });
        return socket;
      }
      sockets.control.push(socket);
      socket.send = (data) => {
        if (typeof data === "string" && !data.includes('"server_proof"') && data !== '{"type":"ping"}') {
          sentOnControl.push(data);
          for (const waiter of awaited.splice(0)) { if (waiter.check(data)) waiter.resolve(); else awaited.push(waiter); }
        }
        send(data);
      };
      socket.addEventListener("message", (event) => { if (event.data === '{"type":"pong"}') pong.resolve(); });
      return socket;
    },
  });
  stops.push(() => link.stop(), () => server.stop(true));
  link.start();
  await bounded(dataProven.promise);
  const devices = fixture.app.context.services.devices;
  return {
    link, clock, connectionId, sockets, sentOnControl, devices, dataFrames,
    phone: () => relayPhone(transport, identity.public_key),
    keys: () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]),
    closing: () => bounded(closing.promise),
    async loseControl() { relayControl?.close(); await bounded(lost.promise); },
    async tenSeconds() { pong = deferred<void>(); clock.advance(10_000); await bounded(pong.promise); },
    /** ten seconds pass, and the data socket's keepalive they bring is answered */
    async dataKeepalive() { dataPong = deferred<void>(); clock.advance(10_000); await bounded(dataPong.promise); },
    passFor: (newSessions: boolean) => passFor(identity.server_id, newSessions),
  };
}

const NAMED = (connectionId: string) => JSON.stringify({ type: "new_session", connection_id: connectionId });

it("names a new device to the relay, makes no device, and closes the client's data socket itself after 2 s when the relay leaves it open", async () => {
  let pass: string | null = null;
  const relay = await limitedLink({ state: "ok", enforce_at: null, mode: "enforce" }, { pass: () => pass });
  pass = await relay.passFor(false);
  const phone = await relay.phone();
  const code = relay.devices.startPairing().code;
  await phone.pair(code, await relay.keys());
  await relay.closing();
  expect(relay.sentOnControl).toEqual([NAMED(relay.connectionId)]);
  expect(relay.devices.list(null)).toEqual([]);
  relay.clock.advance(1_999);
  expect(relay.sockets.data[0]?.readyState).toBe(WebSocket.OPEN);
  relay.clock.advance(1);
  expect(relay.sockets.data[0]?.readyState).not.toBe(WebSocket.OPEN);
  // the code was neither spent nor counted as a failed pairing: asked of the store itself, it still pairs
  const later = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  expect(relay.devices.pairRelay(code, "Later", Buffer.from(await crypto.subtle.exportKey("spki", later.publicKey)).toString("base64url"))).not.toBeNull();
});

it("refuses a new device while its control socket is lost: nobody can be named, and the data socket still closes after 2 s", async () => {
  let pass: string | null = null;
  const relay = await limitedLink({ state: "ok", enforce_at: null, mode: "enforce" }, { pass: () => pass });
  pass = await relay.passFor(false);
  const phone = await relay.phone();
  // what the relay said of passes holds while the control socket is away
  await relay.loseControl();
  await phone.pair(relay.devices.startPairing().code, await relay.keys());
  await relay.closing();
  expect(relay.sentOnControl).toEqual([]);
  expect(relay.devices.list(null)).toEqual([]);
  expect(relay.sockets.data[0]?.readyState).toBe(WebSocket.OPEN);
  relay.clock.advance(2_000);
  expect(relay.sockets.data[0]?.readyState).not.toBe(WebSocket.OPEN);
});

for (const past of [false, true]) {
  it(`counts a relay that names no pass mode as enforcing only past its enforce_at (${past ? "past it: a new device is named" : "before it: a new device pairs"})`, async () => {
    const at = Date.parse("2030-01-01T00:00:00.000Z");
    let pass: string | null = null;
    const relay = await limitedLink({ state: "ok", enforce_at: new Date(at).toISOString() }, { pass: () => pass, now: () => (past ? at : at - 1) });
    pass = await relay.passFor(false);
    const phone = await relay.phone();
    await phone.pair(relay.devices.startPairing().code, await relay.keys());
    if (past) {
      await relay.closing();
      expect(relay.sentOnControl).toEqual([NAMED(relay.connectionId)]);
      expect(relay.devices.list(null)).toEqual([]);
    } else {
      await bounded(phone.admitted);
      expect(relay.sentOnControl).toEqual([]);
      expect(relay.devices.list(null)).toHaveLength(1);
    }
  });
}

it("still refuses a new device on a pass it no longer sends while the relay honors it", async () => {
  let held: string | null = null;
  // five minutes before its pass runs out with no renewal, the PC has none to send; the relay holds it to that pass a while yet
  const relay = await limitedLink({ state: "ok", enforce_at: null, mode: "enforce" }, { pass: () => null, honoredPass: () => held });
  held = await relay.passFor(false);
  const phone = await relay.phone();
  await phone.pair(relay.devices.startPairing().code, await relay.keys());
  await relay.closing();
  expect(relay.sentOnControl).toEqual([NAMED(relay.connectionId)]);
  expect(relay.devices.list(null)).toEqual([]);
});

it("names nobody once the relay holds this PC to no pass any more", async () => {
  let pass: string | null = null;
  // whoever times the pass says the relay honors it no longer: what the PC would still send is not asked
  const relay = await limitedLink({ state: "ok", enforce_at: null, mode: "enforce" }, { pass: () => pass, honoredPass: () => null });
  pass = await relay.passFor(false);
  const phone = await relay.phone();
  await phone.pair(relay.devices.startPairing().code, await relay.keys());
  await bounded(phone.admitted);
  expect(relay.sentOnControl).toEqual([]);
  expect(relay.devices.list(null)).toHaveLength(1);
});

it("sends a pass that came while its control socket was being let in, once that socket is proven", async () => {
  let asked = 0;
  const relay = await limitedLink(null, { pass: () => (asked++ === 0 ? "pass-1" : "pass-2") });
  expect(relay.sentOnControl).toEqual([JSON.stringify({ type: "relay_pass", pass: "pass-2" })]);
});

it("holds a renewal that follows another within the relay's minute, then sends the pass held by then", async () => {
  let pass = "pass-0";
  const relay = await limitedLink(null, { pass: () => pass });
  const renewals = () => relay.sentOnControl.map((frame) => (JSON.parse(frame) as { pass?: string }).pass);
  pass = "pass-1";
  relay.link.renewPass(pass);
  expect(renewals()).toEqual(["pass-1"]);
  // the relay would drop these two without a word and keep the PC to pass-1 (apps/relay/core.ts RENEWAL_GAP_MS)
  pass = "pass-2";
  relay.link.renewPass(pass);
  pass = "pass-3";
  relay.link.renewPass(pass);
  expect(renewals()).toEqual(["pass-1"]);
  for (let step = 0; step < 6; step++) await relay.tenSeconds();
  relay.clock.advance(4_999);
  expect(renewals()).toEqual(["pass-1"]);
  relay.clock.advance(1);
  expect(renewals()).toEqual(["pass-1", "pass-3"]);
  for (let step = 0; step < 6; step++) await relay.tenSeconds();
  relay.clock.advance(5_000);
  pass = "pass-4";
  relay.link.renewPass(pass);
  expect(renewals()).toEqual(["pass-1", "pass-3", "pass-4"]);
});

it("counts the frames a client and this PC exchange on a relay data socket, and neither its proof nor its keepalive", async () => {
  const counted = { sent: 0, received: 0 };
  const relay = await limitedLink(null, { onTraffic: (direction, bytes) => { counted[direction] += bytes; } });
  const phone = await relay.phone();
  await phone.pair(relay.devices.startPairing().code, await relay.keys());
  await bounded(phone.admitted);
  await relay.dataKeepalive();
  const outside = (frame: unknown): string | null => typeof frame === "string" ? /"(server_challenge|server_proof)"|^\{"type":"(ping|pong)"\}$/.exec(frame)?.slice(1).find(Boolean) ?? null : null;
  const size = (frame: string | { readonly byteLength: number }): number => typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;
  const carried = (from: "pc" | "relay"): number => relay.dataFrames.filter((entry) => entry.from === from && outside(entry.frame) === null).reduce((sum, entry) => sum + size(entry.frame), 0);
  expect(relay.dataFrames.flatMap((entry) => outside(entry.frame) ?? [])).toEqual(["server_challenge", "server_proof", "ping", "pong"]);
  expect(Math.min(carried("pc"), carried("relay"))).toBeGreaterThan(0);
  expect(counted).toEqual({ sent: carried("pc"), received: carried("relay") });
});

it("probes a healthy control socket on OS wake, redials dead sockets after 3 s, and cancels retry backoff immediately", async () => {
  const fixture = relayFixture();
  fixtures.push(fixture);
  const clock = new TestClock();
  const identity = loadRelayIdentity(fixture.stateDir);
  let wall = 10_000_000;
  let controls = 0;
  let online = deferred<void>();
  let pong = deferred<void>();
  let dropPings = false;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) { return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
    websocket: {
      open(socket) {
        socket.send(serverChallenge(importPublicKey(identity.public_key), { server_id: identity.server_id, role: "control", connection_id: null }).frame);
      },
      message(socket, message) {
        if (message === '{"type":"ping"}') {
          if (!dropPings) socket.send('{"type":"pong"}');
        } else {
          socket.send(JSON.stringify({ type: "sync", connection_ids: [] }));
        }
      },
    },
  });
  let failConnect = false;
  const link = new RelayLink({
    relay: `ws://127.0.0.1:${server.port}`, identity, services: fixture.app.context.services, port: fixture.app.port,
    clock, now: () => wall, random: () => 0.5,
    connect: (url) => {
      controls++;
      if (failConnect) throw new Error("offline");
      const socket = new WebSocket(url);
      socket.addEventListener("message", (event) => { if (event.data === '{"type":"pong"}') pong.resolve(); });
      return socket;
    },
    onState: (phase) => { if (phase === "online") online.resolve(); },
  });
  try {
    link.start();
    await bounded(online.promise);
    expect(controls).toBe(1);

    // 1. Healthy online control socket: OS sleep jump probes with a ping and keeps the socket alive on pong,
    //    even if the 30 s heartbeat deadline arrives while the wake probe is active.
    dropPings = true;
    clock.advance(25_000); // lastPong stays at 0; next heartbeat at 30 s hits the 30 s expiry threshold
    dropPings = false;
    pong = deferred<void>();
    wall += 60_000;
    clock.advance(5_000); // 30 s: wake tick arms 3 s probe; overdue heartbeat must yield to the active wake probe
    await bounded(pong.promise);
    clock.advance(WAKE_PROBE_TIMEOUT_MS);
    expect(controls).toBe(1);

    // 2. Half-open / dead control socket (no pong): tears down and redials after WAKE_PROBE_TIMEOUT_MS (3 s), not 30 s.
    dropPings = true;
    online = deferred<void>();
    wall += 60_000;
    clock.advance(2_000); // next wake detector tick at 10 s
    clock.advance(WAKE_PROBE_TIMEOUT_MS - 1);
    expect(controls).toBe(1);
    clock.advance(1);
    await bounded(online.promise);
    expect(controls).toBe(2);

    // 3. Sitting in a long retry backoff: OS sleep jump cancels backoff and reconnects at once with reset attempts.
    failConnect = true;
    wall += 60_000;
    clock.advance(2_000); // next wake detector tick at 15 s
    clock.advance(WAKE_PROBE_TIMEOUT_MS); // 18 s: probe expires, failed immediately, armed 1 s retry (19 s)
    expect(controls).toBe(3);
    clock.advance(1_000); // 19 s: failed again, armed 2 s retry (21 s)
    expect(controls).toBe(4);
    clock.advance(2_000); // 21 s: failed again, armed 3 s retry (24 s)
    expect(controls).toBe(5);
    clock.advance(3_000); // 24 s: failed again, armed 4 s retry (28 s)
    expect(controls).toBe(6);

    failConnect = false;
    dropPings = false;
    online = deferred<void>();
    wall += 60_000;
    clock.advance(1_000); // 25 s: wake tick cancels the 28 s retry and reconnects immediately
    await bounded(online.promise);
    expect(controls).toBe(7);
  } finally {
    await link.stop();
    await server.stop(true);
    expect(clock.tasks.size).toBe(0);
  }
});
