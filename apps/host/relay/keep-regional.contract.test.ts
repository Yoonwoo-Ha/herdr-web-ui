/**
 * A PC that uses a regional relay, with a page whose terminal is open: the regional relay goes away and comes back, or the
 * PC's own network does. Both relays are real ones on this machine, in the place of Ovis's; the PC's clock is the test's.
 */
import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBunRelay } from "../../relay/bun.ts";
import { openRelayTransport } from "../../../next/bridge/lib/relay/transport.ts";
import { memoryDeviceStore } from "../../../packages/mux/relay-carrier.test-helpers.ts";
import type { MuxClock } from "../../../packages/mux/relay-mux-engine.ts";
import { decodeOffer, type RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../../../packages/protocol/relay-regions.ts";
import { createServer } from "../index.ts";
import { RelayService } from "./service.ts";
import { bounded, deferred, TestClock } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

/** The page's waits are the real ones, five times as fast. */
const pageClock: MuxClock = {
  now: () => performance.now() * 5,
  setTimeout: (run, ms) => { const timer = setTimeout(run, ms / 5); return () => clearTimeout(timer); },
};

async function setUp() {
  const relays: Record<string, ReturnType<typeof startBunRelay> | undefined> = { [GLOBAL_RELAY]: startBunRelay({ port: 0 }), [SEOUL_RELAY]: startBunRelay({ port: 0 }) };
  cleanup.push(() => Promise.all(Object.values(relays).map((relay) => relay?.stop() ?? Promise.resolve())));
  // port 1: refused at once, as with no network
  const local = (url: string): string => {
    const target = new URL(url);
    return `ws://127.0.0.1:${relays[target.origin]?.port ?? 1}${target.pathname}${target.search}`;
  };
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-regional-"));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const clock = new TestClock();
  /** when each control link of the PC reached its relay, on the PC's clock */
  const reached: { readonly relay: string; readonly at: number }[] = [];
  const service = new RelayService({
    stateDir, relay: GLOBAL_RELAY, regionalRelays: [SEOUL_RELAY], clock, random: () => 0.5,
    probe: async (relay) => relay === GLOBAL_RELAY ? 150 : 20,
    connect: (url) => {
      const socket = new WebSocket(local(url));
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string" && JSON.parse(event.data).type === "sync") reached.push({ relay: new URL(url).origin, at: clock.now() });
      });
      return socket;
    },
  });
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, accountOpensAll: false });
  cleanup.push(async () => { await service.shutdown(); await app.stop(); });
  const base = `http://127.0.0.1:${app.port}`;
  const post = (path: string) => fetch(`${base}/api/relay${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });

  const primaries: string[] = [];
  /** The PC's clock goes on until `done`; every relay that was the primary one on the way is in `primaries`. */
  const goOnUntil = async (what: string, done: () => boolean): Promise<void> => {
    const deadline = performance.now() + 25_000;
    while (!done()) {
      if (performance.now() > deadline) throw new Error(`Timed out: ${what}`);
      clock.advance(200);
      const { relay } = service.status();
      if (primaries.at(-1) !== relay) primaries.push(relay);
      await Bun.sleep(10);
    }
  };
  const onlineOn = (relay: string) => (): boolean => service.status().phase === "online" && service.status().relay === relay;
  const reachedSince = (relay: string, count: number) => (): boolean => reached.filter((one) => one.relay === relay).length > count;
  const reachedTimes = (relay: string): number => reached.filter((one) => one.relay === relay).length;

  expect((await post("/start")).status).toBe(200);
  await goOnUntil("both links online", () => onlineOn(SEOUL_RELAY)() && reachedTimes(GLOBAL_RELAY) > 0);
  primaries.length = 0;

  const store = memoryDeviceStore();
  const offer = async (): Promise<RelayOffer> => decodeOffer(((await (await post("/offer")).json()) as { url: string }).url)!;
  const openPage = async (through: RelayOffer) => {
    const page = await bounded(openRelayTransport(through, { store, label: "page", clock: pageClock, socket: (url) => new WebSocket(local(url)) as never }));
    cleanup.push(() => page.close());
    return page;
  };
  /** A page as a paired phone opens it from its list, with a terminal's socket. */
  const openTerminal = async () => {
    const { code: _, ...saved } = await offer();
    const page = await openPage(saved);
    expect(page.resumable).toBe(true);
    const socket = page.openSocket("/ws");
    const pongs = new Set<number>();
    let closed: number | null = null;
    const opened = deferred<void>();
    socket.addEventListener("open", () => opened.resolve());
    socket.addEventListener("close", (event) => { closed = event.code; });
    socket.addEventListener("message", (event) => {
      const message = typeof event.data === "string" ? JSON.parse(event.data) as { type: string; id?: number } : null;
      if (message?.type === "pong" && message.id !== undefined) pongs.add(message.id);
    });
    await bounded(opened.promise);
    const answers = async (id: number): Promise<void> => {
      socket.send(JSON.stringify({ type: "ping", id }));
      await goOnUntil(`the terminal's answer ${id}`, () => pongs.has(id) || closed !== null);
      expect({ closed, answered: pongs.has(id) }).toEqual({ closed: null, answered: true });
    };
    await answers(1);
    return { page, answers };
  };
  // the pairing: its own session cannot be resumed, the ones after it can
  (await openPage(await offer())).close();

  const away = async (...which: string[]): Promise<void> => {
    const were = which.map((relay) => relays[relay]);
    for (const relay of which) relays[relay] = undefined;
    await Promise.all(were.map((relay) => relay?.stop() ?? Promise.resolve()));
  };
  const back = (...which: string[]): void => { for (const relay of which) relays[relay] = startBunRelay({ port: 0 }); };
  return { clock, reached, primaries, offer, openPage, openTerminal, goOnUntil, onlineOn, reachedTimes, reachedSince, away, back };
}

it("keeps an open terminal while the regional relay is away long enough for the PC to change to the global one", async () => {
  const f = await setUp();
  const { page, answers } = await f.openTerminal();
  await f.away(SEOUL_RELAY);
  await f.goOnUntil("the global relay is the primary one", f.onlineOn(GLOBAL_RELAY));
  // a page that looks for its PC on both relays may be back on the global one before this sees it without a connection
  await f.goOnUntil("the page has lost the regional relay", () => page.activeRelay !== SEOUL_RELAY);
  f.back(SEOUL_RELAY);
  await f.goOnUntil("the page has its PC again", () => page.route === "relay");
  await answers(2);
}, 60_000);

it("goes back to the regional relay once it was well for a minute, and drops no page that is open on the global one", async () => {
  const f = await setUp();
  await f.away(SEOUL_RELAY);
  await f.goOnUntil("the global relay is the primary one", f.onlineOn(GLOBAL_RELAY));
  const { page, answers } = await f.openTerminal();
  expect(page.activeRelay).toBe(GLOBAL_RELAY);
  const before = f.reachedTimes(SEOUL_RELAY);
  f.back(SEOUL_RELAY);
  await f.goOnUntil("the regional relay is reached again", f.reachedSince(SEOUL_RELAY, before));
  const wellSince = f.reached.at(-1)!.at;
  await f.goOnUntil("the regional relay is the primary one again", f.onlineOn(SEOUL_RELAY));
  expect(f.clock.now() - wellSince).toBeGreaterThanOrEqual(60_000);
  expect(f.primaries).toEqual([SEOUL_RELAY, GLOBAL_RELAY, SEOUL_RELAY]);

  expect([page.route, page.activeRelay]).toEqual(["relay", GLOBAL_RELAY]);
  await answers(2);
  const { code: _, ...saved } = await f.offer();
  expect(saved.relay).toBe(SEOUL_RELAY);
  expect((await (await f.openPage(saved)).fetch("/api/health")).status).toBe(200);
}, 60_000);

it("keeps an open terminal and the regional relay while the PC's own network is gone for ten seconds", async () => {
  const f = await setUp();
  const { page, answers } = await f.openTerminal();
  await f.away(SEOUL_RELAY, GLOBAL_RELAY);
  const gone = f.clock.now();
  await f.goOnUntil("ten seconds", () => f.clock.now() - gone >= 10_000 && page.route === undefined);
  f.back(SEOUL_RELAY, GLOBAL_RELAY);
  await f.goOnUntil("the PC is online again", f.onlineOn(SEOUL_RELAY));
  expect(f.primaries).toEqual([SEOUL_RELAY]);
  await f.goOnUntil("the page has its PC again", () => page.route === "relay");
  await answers(2);
}, 60_000);
