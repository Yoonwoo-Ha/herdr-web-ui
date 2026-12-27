/**
 * How soon a page that stayed open is back after its PC (docs/relay.md, "Attempts and the wait" and "Regional relays"), and
 * which of many windows of one browser are ("Admission"): a real relay service, two real relays on this machine in the place
 * of Ovis's, and the page's own transport. With no document here, every page counts as on screen.
 */
import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBunRelay } from "../../relay/bun.ts";
import { openRelayTransport } from "../../../next/bridge/lib/relay/transport.ts";
import type { MuxClock } from "../../../packages/mux/relay-mux-engine.ts";
import { decodeOffer, type RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { memoryDeviceStore } from "../../../packages/mux/relay-carrier.test-helpers.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../../../packages/protocol/relay-regions.ts";
import { createServer } from "../index.ts";
import { RelayService } from "./service.ts";
import { bounded } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

/** The page's clock runs this many times as fast: its waits are the real ones, and a test does not take as long. */
const FASTER = 5;
const fastClock: MuxClock = {
  now: () => performance.now() * FASTER,
  setTimeout: (run, ms) => { const timer = setTimeout(run, ms / FASTER); return () => clearTimeout(timer); },
};

async function until(check: () => boolean, ms: number): Promise<number | null> {
  const from = performance.now();
  while (!check()) {
    if (performance.now() - from > ms) return null;
    await Bun.sleep(10);
  }
  return performance.now() - from;
}

function setUp({ regional = false }: { readonly regional?: boolean } = {}) {
  const relays: Record<string, ReturnType<typeof startBunRelay> | undefined> = { [GLOBAL_RELAY]: startBunRelay({ port: 0 }), [SEOUL_RELAY]: startBunRelay({ port: 0 }) };
  cleanup.push(() => Promise.all(Object.values(relays).map((relay) => relay?.stop() ?? Promise.resolve())));
  // port 1: refused at once, as with no network
  const local = (url: string, reachable = true): string => {
    const target = new URL(url);
    return `ws://127.0.0.1:${reachable ? relays[target.origin]?.port ?? 1 : 1}${target.pathname}${target.search}`;
  };
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-back-"));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  let network = true;
  /** Ovis starts on the PC, with the same identity each time. */
  const startPc = async () => {
    const sockets = new Set<WebSocket>();
    const service = new RelayService({
      stateDir, relay: GLOBAL_RELAY, regionalRelays: regional ? [SEOUL_RELAY] : [], probe: async (relay) => relay === GLOBAL_RELAY ? 150 : 20,
      connect: (url) => { const socket = new WebSocket(local(url, network)); sockets.add(socket); return socket; },
    });
    const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, accountOpensAll: false });
    let running = true;
    const stop = async (): Promise<void> => { if (!running) return; running = false; await service.shutdown(); await app.stop(); };
    cleanup.push(stop);
    const base = `http://127.0.0.1:${app.port}`;
    const post = (path: string) => fetch(`${base}/api/relay${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
    expect((await post("/start")).status).toBe(200);
    const onlineOn = (relay: string): boolean => service.status().phase === "online" && service.status().relay === relay;
    expect(await until(() => onlineOn(regional ? SEOUL_RELAY : GLOBAL_RELAY), 10_000)).not.toBeNull();
    return {
      stop, onlineOn,
      offer: async (): Promise<RelayOffer> => decodeOffer(((await (await post("/offer")).json()) as { url: string }).url)!,
      loseNetwork: (): void => { network = false; for (const socket of sockets) (socket as WebSocket & { terminate(): void }).terminate(); },
      findNetwork: (): void => { network = true; },
    };
  };
  const store = memoryDeviceStore();
  /** the page's sockets that connect or are open now, by the relay they go to; how long each closed one lasted; and the longest time without one */
  const waiting = new Map<WebSocket, string>();
  const lasted: number[] = [];
  let since: number | null = null;
  let longest = 0;
  const openPage = async (offer: RelayOffer, clock?: MuxClock) => {
    const page = await bounded(openRelayTransport(offer, { store, label: "page", ...(clock ? { clock } : {}), socket: (url) => {
      const socket = new WebSocket(local(url));
      if (since !== null) longest = Math.max(longest, performance.now() - since);
      since = null;
      waiting.set(socket, new URL(url).origin);
      const from = performance.now();
      socket.addEventListener("close", () => { waiting.delete(socket); lasted.push(performance.now() - from); if (waiting.size === 0) since = performance.now(); });
      return socket as never;
    } }));
    cleanup.push(() => page.close());
    expect((await page.fetch("/api/health")).status).toBe(200);
    return page;
  };
  return { startPc, openPage, lasted, waitsAt: () => [...waiting.values()].sort(), stopRelay: async (relay: string) => { const was = relays[relay]; relays[relay] = undefined; await was?.stop(); }, longestWithoutASocket: () => longest };
}

it("through the relay the PC moved to, when its regional relay goes away", async () => {
  const f = setUp({ regional: true });
  const pc = await f.startPc();
  const { code: _code, ...saved } = await pc.offer();
  // a page that signed in, so its session is held for a resume
  (await f.openPage(await pc.offer())).close();
  const page = await f.openPage(saved);
  expect([page.activeRelay, page.resumable]).toEqual([SEOUL_RELAY, true]);
  await f.stopRelay(SEOUL_RELAY);
  expect(await until(() => pc.onlineOn(GLOBAL_RELAY), 20_000)).not.toBeNull();
  expect(await until(() => page.route !== undefined, 5_000)).not.toBeNull();
  expect(page.activeRelay).toBe(GLOBAL_RELAY);
}, 60_000);

it("after its PC was without a network: all along the page waits at the relay, 25 s at a time with a second between", async () => {
  const f = setUp();
  const pc = await f.startPc();
  const { code: _code, ...saved } = await pc.offer();
  (await f.openPage(await pc.offer())).close();
  const page = await f.openPage(saved, fastClock);
  expect(page.resumable).toBe(true);
  f.lasted.length = 0;
  pc.loseNetwork();
  // one whole wait went by, and the next one began
  expect(await until(() => f.lasted.some((ms) => ms * FASTER > 20_000) && f.waitsAt().includes(GLOBAL_RELAY), 15_000)).not.toBeNull();
  pc.findNetwork();
  expect(await until(() => pc.onlineOn(GLOBAL_RELAY), 30_000)).not.toBeNull();
  expect(await until(() => page.route !== undefined, 5_000)).not.toBeNull();
  expect(f.longestWithoutASocket() * FASTER).toBeLessThan(4_000);
}, 60_000);

it("after a restart of Ovis, also a page with no session to resume: it waits at each relay, and not only at one its PC never comes to", async () => {
  const f = setUp();
  const pc = await f.startPc();
  // just paired: its session can't be resumed
  const page = await f.openPage(await pc.offer());
  expect(page.resumable).toBe(false);
  await pc.stop();
  expect(await until(() => f.waitsAt().length === 2, 5_000)).not.toBeNull();
  expect(f.waitsAt()).toEqual([GLOBAL_RELAY, SEOUL_RELAY].sort());
  await f.startPc();
  expect(await until(() => page.route !== undefined, 5_000)).not.toBeNull();
}, 60_000);

/** the sessions a PC keeps for one device */
const PLACES = 4;

it.each([5, 6])("%i windows on screen: four stay connected, and each of the others says so and waits for a press", async (count) => {
  const f = setUp();
  const pc = await f.startPc();
  const { code: _code, ...saved } = await pc.offer();
  (await f.openPage(await pc.offer())).close();
  const windows: { readonly page: Awaited<ReturnType<typeof f.openPage>>; losses: number }[] = [];
  const waiting = () => windows.filter(({ page }) => page.unreached === "places");
  const settled = (): boolean => waiting().length === count - PLACES && windows.every(({ page }) => page.route !== undefined || page.unreached === "places");
  for (let index = 0; index < count; index++) {
    const page = await f.openPage(saved, fastClock);
    const window = { page, losses: 0 };
    windows.push(window);
    let up = true;
    page.onRouteChange(() => {
      const now = page.route !== undefined;
      if (up && !now) window.losses++;
      // as the app's event socket does, a window uses its session as soon as it has it
      if (!up && now) void page.fetch("/api/health").catch(() => undefined);
      up = now;
    });
  }
  expect(await until(settled, 20_000)).not.toBeNull();
  expect(windows.every(({ losses }) => losses <= 2)).toBe(true);
  for (const { page } of windows) if (page.route !== undefined) expect((await page.fetch("/api/health")).status).toBe(200);

  const pressed = waiting()[0]!;
  pressed.page.reconnectNow();
  expect(await until(() => pressed.page.route !== undefined && settled(), 20_000)).not.toBeNull();
  expect((await pressed.page.fetch("/api/health")).status).toBe(200);
}, 60_000);
