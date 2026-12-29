import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChromeOffer } from "../../../packages/wire/v1.ts";
import { HEARD, offerIn, proofOf } from "../../../packages/browser/bridge.ts";
import { channelBinding, openClientSecureChannel, type Transport } from "../../../packages/mux/relay-e2ee.ts";
import type { Known } from "../../browser-extension/ovis.ts";
import { startBunRelay } from "../../relay/bun.ts";
import { createServer } from "../index.ts";
import { extension, keys } from "../services/browser/own-bridge.test-helpers.ts";
import { until } from "../services/browser/own-computer.test-helpers.ts";
import { loadRelayIdentity } from "./identity.ts";
import { RelayService } from "./service.ts";
import { bounded } from "./test-helpers.ts";

const FLAG = "OVIS_OWN_CHROME_EXTENSION", ITS = `chrome-extension://${"abcdefgh".repeat(4)}`, before = process.env[FLAG];
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  if (before === undefined) delete process.env[FLAG]; else process.env[FLAG] = before;
});

/** An Ovis with a relay, and a Chrome that is connected to it from the same network. `is.home`: whether that computer is in it still. */
async function home() {
  const allow = { async limit() { return { success: true }; } }, relay = startBunRelay({ port: 0, limiters: { perAddress: allow, global: allow } }), at = `wss://127.0.0.1:${relay.port}`;
  cleanup.push(() => relay.stop());
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-relay-own-chrome-"));
  cleanup.push(() => { rmSync(stateDir, { recursive: true, force: true }); });
  process.env[FLAG] = "1";
  const dials = (address: string, headers?: Record<string, string>): WebSocket => new WebSocket(address.replace("wss:", "ws:"), { headers } as unknown as string[]);
  const service = new RelayService({ stateDir, relay: at, regionalRelays: [], connect: dials, random: () => 0 });
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, registerBridge: false }), base = `http://127.0.0.1:${app.port}`;
  cleanup.push(async () => { await service.shutdown(); await app.stop(); });
  const asks = (path: string, body?: object): Promise<Response> => fetch(`${base}${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1", "x-herdr-machine": "1", "content-type": "application/json" }, ...body && { body: JSON.stringify(body) } });
  expect((await asks("/api/relay/start")).status).toBe(200);
  await until(() => service.status().phase === "online");
  const { chrome, hash } = ChromeOffer.parse(await (await asks("/v1/chromes", { do: "offer" })).json()), offer = offerIn(`${base}/${hash}`), its = loadRelayIdentity(stateDir);
  if (typeof offer !== "object") throw new Error("nothing is offered");
  /** Ovis has it so in its list, soon. */
  const shown = async (as: string): Promise<void> => {
    const ends = new AbortController(), reader = (await fetch(`${base}/v1/events`, { headers: { origin: base }, signal: ends.signal })).body!.getReader();
    try { await bounded((async () => { for (let text = ""; !new RegExp(`"chromes":\\[\\{[^\\]]*"is":"${as}"`).test(text);) text += new TextDecoder().decode((await reader.read()).value); })()); } finally { ends.abort(); }
  };
  const is = { home: true, breaks: false, on: true }, dialled: string[] = [], open = new Set<WebSocket>(), ways = (): string[] => [...open].filter(({ readyState }) => readyState === WebSocket.OPEN).map(({ url }) => url.includes("server_id") ? "far" : "near");
  const there = await extension({ its, way: { dials: (address) => {
    const isNear = !address.startsWith("wss:");
    dialled.push(isNear ? "near" : "far");
    if (!is.on) throw new Error("no network at all");
    if (isNear && !is.home) throw new Error("no such computer in this network");
    const socket = dials(isNear ? address.replace("ws://home-pc:7317", base.replace("http", "ws")) : address, { origin: ITS });
    if (isNear && is.breaks) {
      // that computer is home for a moment, and leaves again just as it says there who it is
      const sends = socket.send.bind(socket);
      let nth = 0;
      socket.send = (data) => { sends(data); if ((nth += 1) === 2) { is.home = false; socket.close(); } };
    }
    open.add(socket);
    socket.addEventListener("close", () => { open.delete(socket); });
    return socket;
  } } }, undefined, undefined, { near: 20, beats: 30, looks: 40, again: [5, 10] });
  cleanup.push(() => { there.ovis.ends(); });
  return { relay, at, base, asks, service, its, there, is, dialled, chrome, offer, open, /** by which it is connected just now */ ways, shown, /** that computer leaves its network: what was open there is over */ leaves: () => { is.home = false; for (const socket of open) if (!socket.url.includes("server_id")) socket.close(); } };
}
const knows = (known: Known): unknown => known.relay;

test("a Chrome that was connected at home is reached over the relay once it is elsewhere, and by itself as it is back", async () => {
  const { at, its, there, is, dialled, offer, leaves, asks, chrome, ways, open, shown } = await home();
  expect(await there.ovis.begins(offer.secret)).toBe("welcome");
  // it has heard at home where it finds its Ovis from outside
  expect([knows(there.ovis.known), dialled]).toEqual([{ at, id: its.server_id }, ["near"]]);
  leaves();
  await until(() => there.ovis.is === "away");
  await until(() => there.ovis.is === "here");
  expect(ways()).toEqual(["far"]);
  // the relay's own word that it is there keeps it: what the PC says takes much longer than that here
  const far = dialled.length;
  await until(() => dialled.slice(far).filter((way) => way === "near").length >= 2);
  expect([there.ovis.is, dialled.slice(far).includes("far")]).toEqual(["here", false]);
  // it goes home, and leaves again in the middle of that: it comes back by the relay
  is.breaks = true;
  is.home = true;
  const broken = dialled.length;
  await until(() => dialled.slice(broken).join().includes("near,far"));
  await until(() => there.ovis.is === "here" && ways().join() === "far");
  is.breaks = false;
  is.home = true;
  // the way at home takes over from the relay's, which ends with that
  await until(() => ways().join() === "near" && there.ovis.is === "here");
  const back = dialled.length;
  // no more is looked for from then on
  leaves();
  await until(() => dialled.slice(back).includes("far"));
  await until(() => there.ovis.is === "here");
  // it is off, which the relay tells: Ovis knows of that at once, and does not wait until nothing was heard for long
  is.on = false;
  for (const socket of open) socket.close();
  await shown("away");
  is.on = true;
  await until(() => there.ovis.is === "here");
  await shown("ready");
  // disconnected in Ovis, it hears of that there, too
  expect((await asks("/v1/chromes", { do: "leave", chrome })).status).toBe(204);
  await until(() => there.is.over);
});

test("over the relay nobody is let in by an offer, nor by a key that is not known", async () => {
  const { at, its, there, offer, service, base, relay } = await home(), mine = await keys();
  /** Somebody who comes by the relay with what they say first. */
  const comes = async (says: (channel: Uint8Array) => Promise<string>): Promise<{ heard: unknown[]; code: number }> => {
    const socket = new WebSocket(`ws://127.0.0.1:${relay.port}/v1/ws?server_id=${its.server_id}&role=client&v=1`), heard: unknown[] = [], over = Promise.withResolvers<number>(), ready = Promise.withResolvers<void>();
    socket.binaryType = "arraybuffer";
    const transport: Transport = { onmessage: null, onclose: null, onerror: null, send: (data) => { socket.send(data); }, close: (code, reason) => { socket.close(code, reason); } }, taken = Promise.withResolvers<void>();
    let isTaken = false;
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => { if (isTaken) transport.onmessage?.({ data, isBinary: typeof data !== "string" }); else { isTaken = true; taken.resolve(); } };
    socket.onclose = ({ code, reason }) => { transport.onclose?.(code, reason); over.resolve(code); };
    await taken.promise;
    const channel = await openClientSecureChannel(transport, { daemonPublicKeyB64: its.public_key, hybrid: true, events: { onopen: ready.resolve, /** what a device would be told is in frames */ onmessage: (data) => { if (typeof data !== "string") return; heard.push(JSON.parse(data)); if (data.includes("unknown")) void channel.send(HEARD); } } });
    await ready.promise;
    await channel.send(await says(channelBinding(channel)!));
    return { heard, code: await bounded(over.promise) };
  };
  const hello = (more: object = {}) => async (channel: Uint8Array): Promise<string> => JSON.stringify({ type: "hello", speaks: [1], key: mine.key, proof: await proofOf(mine.own, channel), name: "Chrome", chrome: "159", version: "0.1.0", mac: true, ...more });
  // nobody is connected yet: there is no Chrome to come
  expect(await comes(hello({ secret: offer.secret }))).toMatchObject({ heard: [] });
  expect(await there.ovis.begins(offer.secret)).toBe("welcome");
  const next = offerIn(`${base}/${ChromeOffer.parse(await (await fetch(`${base}/v1/chromes`, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ do: "offer" }) })).json()).hash}`);
  if (typeof next !== "object") throw new Error("nothing is offered");
  expect(await comes(hello({ secret: next.secret }))).toMatchObject({ heard: [{ type: "refused", why: "late" }] });
  expect(await comes(hello())).toMatchObject({ heard: [{ type: "refused", why: "unknown" }] });
  expect(await comes(async () => "hello")).toMatchObject({ heard: [] });
  expect([there.ovis.is, service.status().phase, at]).toEqual(["here", "online", at]);
});
