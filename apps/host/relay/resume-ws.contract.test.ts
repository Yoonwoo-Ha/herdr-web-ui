import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBunRelay } from "../../relay/bun.ts";
import { memoryDeviceStore } from "../../../packages/mux/relay-carrier.test-helpers.ts";
import { openRelayChannel, RelayResumeRefusedError } from "../../../packages/mux/relay-channel.ts";
import type { RelayChannel, RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { WsStream } from "../../../packages/mux/relay-mux-engine.ts";
import { E2EE_RESUME } from "../../../packages/mux/relay-mux.ts";
import { decodeOffer } from "../../../packages/mux/relay-offer.ts";
import type { RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { RESUME_UNKNOWN_SESSION } from "../../../packages/crypto/resume-keys.ts";
import { createServer } from "../index.ts";
import type { ResumeTable } from "./resume.ts";
import { RelayService } from "./service.ts";
import { bounded, deferred } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

const WAIT = 5_000;

/**
 * A PC with its real relay service, linked over real WebSockets to a Bun relay in this process, and a phone that
 * reaches it through that relay on real client WebSockets: every frame, its framing and every close are the real ones.
 */
async function realRelay() {
  const allow = { async limit() { return { success: true }; } };
  const relay = startBunRelay({ port: 0, limiters: { perAddress: allow, global: allow } });
  cleanup.push(() => relay.stop());
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-relay-resume-ws-"));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const origin = `wss://127.0.0.1:${relay.port}`;
  const plain = (url: string): string => {
    const target = new URL(url);
    return `ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`;
  };
  const connect = (url: string, extra?: Record<string, string>) => new WebSocket(plain(url), (extra ? { headers: extra } : undefined) as unknown as string[]);
  const service = new RelayService({ stateDir, relay: origin, regionalRelays: [], connect, random: () => 0 });
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, accountOpensAll: false });
  cleanup.push(async () => { await service.shutdown(); await app.stop(); });
  const base = `http://127.0.0.1:${app.port}`;
  const control = (path: string) => fetch(`${base}${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
  expect((await control("/api/relay/start")).status).toBe(200);
  const response = await control("/api/relay/offer");
  const offer = decodeOffer((await response.json() as { url: string }).url);
  if (!offer?.code) throw new Error("No offer");
  /** Every client socket the phone opened, with the first text it sent and how it closed. */
  const sockets: { socket: WebSocket; first?: string; closed: Promise<number> }[] = [];
  const socket = (url: string): RelaySocket => {
    const raw = new WebSocket(plain(url));
    const closed = deferred<number>();
    const entry: { socket: WebSocket; first?: string; closed: Promise<number> } = { socket: raw, closed: closed.promise };
    raw.addEventListener("close", (event) => closed.resolve(event.code));
    const send = raw.send.bind(raw);
    raw.send = (data) => { if (entry.first === undefined && typeof data === "string") entry.first = data; send(data); };
    sockets.push(entry);
    return raw as unknown as RelaySocket;
  };
  const store = memoryDeviceStore();
  const paired = await bounded(openRelayChannel(offer, { store, socket }), WAIT, "the pairing through the relay");
  paired.close();
  const { code: _code, ...signIn } = offer;
  const table = (service as unknown as { resumeTable: ResumeTable }).resumeTable;
  return {
    service, table, sockets, store, socket, offer: signIn as RelayOffer, control,
    opening: (type: string) => sockets.filter((entry) => entry.first !== undefined && JSON.parse(entry.first).type === type).length,
    signIn: async (): Promise<RelayChannel> => {
      const channel = await bounded(openRelayChannel(signIn as RelayOffer, { store, socket, resumable: true }), WAIT, "the sign-in through the relay");
      cleanup.push(() => channel.close());
      return channel;
    },
  };
}

/** A WS stream to the PC's /ws, and its pongs. */
async function pinger(channel: RelayChannel) {
  const stream: WsStream = channel.mux.openWs({ target: "/ws", headers: [], protocols: [] });
  const pongs = new Map<number, () => void>();
  stream.onMessage = (raw) => {
    const message = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)) as { type: string; id?: number };
    if (message.type === "pong" && message.id !== undefined) pongs.get(message.id)?.();
  };
  const accepted = deferred<void>();
  stream.onAccept = () => accepted.resolve();
  await bounded(accepted.promise, WAIT, "the WS stream's accept");
  return {
    stream,
    ping: async (id: number): Promise<void> => {
      const pong = deferred<void>();
      pongs.set(id, () => pong.resolve());
      stream.send(JSON.stringify({ type: "ping", id }));
      await bounded(pong.promise, WAIT, `pong ${id}`);
    },
  };
}

it("Real WebSockets: a session resumes through the Bun relay on real sockets, on the same stream, with one hello and one resume", async () => {
  const f = await realRelay();
  const channel = await f.signIn();
  expect(channel.resumable).toBe(true);
  expect(channel.server.features).toContain(E2EE_RESUME);
  const ws = await pinger(channel);
  await ws.ping(1);
  const hellos = f.opening("e2ee_hello");
  const carrier = f.sockets.at(-1)!;
  // the phone's network goes: its socket is closed under it, with no GOAWAY
  carrier.socket.close();
  await bounded(carrier.closed, WAIT, "the old socket's close");
  const attempt = channel.resume!.attempt(performance.now())!;
  const resumed = await bounded(openRelayChannel(f.offer, { store: f.store, socket: f.socket, resume: attempt }), WAIT, "the resume through the relay");
  expect(resumed).toBe(channel);
  await ws.ping(2);
  expect(ws.stream.live).toBe(true);
  expect(f.opening("e2ee_hello")).toBe(hellos);
  expect(f.opening("e2ee_resume")).toBe(1);
  expect(f.table.size).toBe(1);
});

it("Real WebSockets: after a deliberate close the PC ends the session, and a resume gets a real 4011 refusal through the relay", async () => {
  const f = await realRelay();
  const channel = await f.signIn();
  await (await pinger(channel)).ping(1);
  const resume = channel.resume!;
  // a request signed while the session stood: after the close the PC knows no such session
  const counts = resume.adapter.counts();
  const request = resume.keys.attempt()!.lane({ received: counts.received, submitted: counts.submitted }).request;
  const carrier = f.sockets.at(-1)!;
  // GOAWAY first, then the socket's close: the PC ends the session instead of holding it
  channel.close();
  await bounded(carrier.closed, WAIT, "the socket's close");
  const raw = new WebSocket(`ws://127.0.0.1:${new URL(f.offer.relay).port}/v1/ws?server_id=${f.offer.server_id}&role=client&v=1`);
  const answer = deferred<string>();
  raw.onmessage = (event) => {
    if (typeof event.data !== "string") return;
    if (event.data.includes("\"assigned\"")) raw.send(request);
    else answer.resolve(event.data);
  };
  cleanup.push(() => raw.close());
  expect(JSON.parse(await bounded(answer.promise, WAIT, "the PC's refusal"))).toEqual({ type: "e2ee_resume_refused", v: 1, code: RESUME_UNKNOWN_SESSION, reason: "unknown_session" });
});

it("M2 service stop: stopping the relay service ends a held session at once, zeroes its secrets, and its resume later gets 4011", async () => {
  const f = await realRelay();
  const channel = await f.signIn();
  await (await pinger(channel)).ping(1);
  const entries = (f.table as unknown as { entries: Map<string, { candidates: { base: { secret: Uint8Array } | null } }> }).entries;
  expect(entries.size).toBe(1);
  const secret = [...entries.values()][0]!.candidates.base!.secret;
  const carrier = f.sockets.at(-1)!;
  carrier.socket.close();
  await bounded(carrier.closed, WAIT, "the old socket's close");
  expect((await f.control("/api/relay/stop")).status).toBe(200);
  expect(entries.size).toBe(0);
  expect(secret.every((byte) => byte === 0)).toBe(true);
  expect((await f.control("/api/relay/start")).status).toBe(200);
  const attempt = channel.resume!.attempt(performance.now())!;
  const refused = await bounded(openRelayChannel(f.offer, { store: f.store, socket: f.socket, resume: attempt }).then(() => undefined, (error: unknown) => error), WAIT, "the lane's end");
  expect(refused).toBeInstanceOf(RelayResumeRefusedError);
  expect((refused as RelayResumeRefusedError).refusal).toBe(RESUME_UNKNOWN_SESSION);
});

it.each(["socket error", "relay disconnect"])("Real WebSockets: %s holds the resumed session and clears its keys before the first close", async (cause) => {
  const f = await realRelay();
  const channel = await f.signIn();
  const ws = await pinger(channel);
  await ws.ping(1);
  const first = f.sockets.at(-1)!;
  first.socket.close();
  await bounded(first.closed, WAIT, "the old socket's close");
  const attempt = channel.resume!.attempt(performance.now())!;
  await bounded(openRelayChannel(f.offer, { store: f.store, socket: f.socket, resume: attempt }), WAIT, "the resume through the relay");
  await ws.ping(2);
  const entries = (f.table as unknown as { entries: Map<string, { carrier?: { channel: unknown }; deadline?: number }> }).entries;
  const entry = [...entries.values()][0]!;
  const keyed = entry.carrier!.channel as { sender: { k: Uint8Array | null }; receiver: { k: Uint8Array | null } };
  const ciphers = [keyed.sender.k!, keyed.receiver.k!];
  const link = (f.service as unknown as { link: { data: Map<string, { socket: WebSocket }>; control?: WebSocket } }).link;
  const [id, data] = [...link.data.entries()].at(-1)!;
  let seen: { ciphers: boolean; held: boolean } | undefined;
  const close = data.socket.close.bind(data.socket);
  data.socket.close = (...args) => {
    seen ??= { ciphers: ciphers.every((key) => key.every((byte) => byte === 0)), held: entry.carrier === undefined && entry.deadline !== undefined };
    close(...args);
  };
  if (cause === "socket error") {
    data.socket.onerror?.(new Event("error"));
  } else {
    // A relay notice can arrive before the data socket closes.
    link.control!.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "disconnected", connection_id: id }) }));
  }
  expect(seen).toEqual({ ciphers: true, held: true });
  expect(f.table.size).toBe(1);
});
