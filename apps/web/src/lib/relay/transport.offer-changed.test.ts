import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { unitHerdrOnly } from "../../../../../scripts/test-herdr.ts";
import { bounded, deferred, relayConnection, relayDevice, relayFixture, TestClock } from "../../../../host/relay/test-helpers.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../../../packages/mux/relay-device.ts";
import { SecurityOfferChangedError } from "./channel.ts";
import type { RelayChannel, RelayChannelOptions } from "./channel.ts";
import { offerChangedOf } from "./shellState.ts";
import { clearPcRefusal, pcRefusal } from "./pcRefusals.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { DIRECT_HEAD_START_MS, RelayTransport, type RelayTransportOptions } from "./transport.ts";

/**
 * DESIGN 2.3, the guard on 4012: a changed security offer on the relay lane ends that lane alone, the PC's direct
 * carriers get one try, and when that fails too the refusal is final, with no timer that tries again.
 */

let restoreHerdr: (() => void) | undefined;
beforeAll(() => { restoreHerdr = unitHerdrOnly(); });
afterAll(() => { restoreHerdr?.(); restoreHerdr = undefined; });

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanups.splice(0).reverse()) await step(); clearPcRefusal(offer.server_id); });

const LAN = "ws://10.0.0.7:7319";
/** past RETRY_MAX_MS (30 s, and its jitter up to 1.5 times), the longest pause the transport waits before it tries again */
const PAST_EVERY_RETRY_MS = 60_000;
const offer = { v: 1 as const, server_id: "0123456789abcdef0123456789abcdef", server_public_key: "", relay: "wss://relay.example", name: "Desk PC", direct: [LAN] };

class MemoryStore implements RelayDeviceStore {
  saved: RelayDevice | undefined;
  async get() { return this.saved; }
  async update(_id: string, change: (current: RelayDevice | undefined) => RelayDevice) { return (this.saved = change(this.saved)); }
  async list() { return this.saved ? [this.saved] : []; }
  async remove() { this.saved = undefined; }
}

type Lane = "relay" | "direct";
/** What a lane's next open does: open a channel, refuse, or wait for the test (`held`). */
type Step = "open" | "offer-changed" | "unreachable" | { readonly held: Promise<"open" | Error> };

/**
 * `learns`: the relay's AUTH_OK names the PC's LAN address, as the PC's own does (RelayChannel directCarriers).
 * `browserPage`: no direct carrier at all, as on a browser page (no `directSocket`).
 */
async function harness(plan: Record<Lane, Step[]> & { readonly learns?: true; readonly browserPage?: true }, options: Partial<RelayTransportOptions> = {}) {
  const app = relayFixture();
  cleanups.push(() => app.close());
  const device = await relayDevice(app);
  const clock = new TestClock();
  const opens: Lane[] = [];
  const connections: Awaited<ReturnType<typeof relayConnection>>[] = [];
  const fatal: Error[] = [];
  const fatalSeen = deferred<void>();
  const refused = deferred<void>();
  const directAsked = deferred<void>();
  const relayAsked = deferred<void>();
  const secondDirect = deferred<void>();
  const warned: string[] = [];
  const warn = spyOn(console, "warn").mockImplementation((line: unknown) => {
    warned.push(String(line));
    if (String(line).includes("changed the security offer")) refused.resolve();
  });
  cleanups.push(() => warn.mockRestore());
  const open = async (lane: Lane, config: RelayChannelOptions): Promise<RelayChannel> => {
    const connection = await relayConnection(app, {});
    connections.push(connection);
    await connection.auth(device);
    const notify = config.onClose ?? (() => {});
    void connection.closed.then(() => notify(new TypeError("Carrier dropped")));
    return {
      carrierOpen: true, mux: connection.mux, role: "drive", connectionId: "ef".repeat(16), sessionId: "ab".repeat(16),
      server: { version: "0.5.16", relayProtocol: 1 },
      device: { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey, public_spki: device.publicKey, label: "Test", server_public_key: "", relay: offer.relay },
      ...(lane === "direct" ? { direct: LAN } : {}),
      ...(lane === "relay" && plan.learns ? { directCarriers: [LAN] } : {}),
      close: () => connection.stop(),
    };
  };
  const step = async (lane: Lane, next: Step | undefined, config: RelayChannelOptions): Promise<RelayChannel> => {
    if (next === undefined) throw new Error(`no ${lane} open was planned`);
    if (next === "offer-changed") throw new SecurityOfferChangedError(lane === "relay" ? "relay" : "network");
    if (next === "unreachable") throw new TypeError("Network unreachable");
    if (next === "open") return open(lane, config);
    const outcome = await next.held;
    if (outcome instanceof Error) throw outcome;
    return open(lane, config);
  };
  const transport = new RelayTransport(offer, {
    clock, store: new MemoryStore(), relayWinners: new Set(),
    ...(plan.browserPage ? {} : { directSocket: () => { throw new Error("the plan opens no socket"); } }),
    onFatal: (error) => { fatal.push(error); fatalSeen.resolve(); },
    openChannel: (_offer, configGiven?: RelayChannelOptions) => { const config = configGiven ?? {};
      const lane: Lane = config.direct === undefined ? "relay" : "direct";
      opens.push(lane);
      if (lane === "direct") directAsked.resolve();
      if (lane === "relay") relayAsked.resolve();
      if (lane === "direct" && opens.filter((one) => one === "direct").length === 2) secondDirect.resolve();
      return step(lane, plan[lane].shift(), config);
    },
    ...options,
  });
  cleanups.push(() => transport.close());
  // as openRelayTransport: the transport once it connected, or the refusal it ended on, closed
  const opening = transport.connect().then(() => transport, (error: unknown) => { transport.close(); throw error; });
  return { transport, opening, clock, opens, connections, fatal, fatalSeen: fatalSeen.promise, refused: refused.promise, directAsked: directAsked.promise, relayAsked: relayAsked.promise, secondDirect: secondDirect.promise, warned };
}

describe("a security offer changed on the way (4012)", () => {
  // Sol, PR 11 final check: a direct lane's refusal is final at once only with no relay lane behind it
  it("lets a relay sign-in under way settle when the direct lane is refused for a changed offer, and runs the session on it", async () => {
    const direct = deferred<"open" | Error>();
    const relay = deferred<"open" | Error>();
    const run = await harness({ relay: [{ held: relay.promise }], direct: [{ held: direct.promise }] });
    await bounded(run.directAsked, 10_000, "the direct lane's open");
    run.clock.advance(DIRECT_HEAD_START_MS);
    await bounded(run.relayAsked, 10_000, "the relay lane's open");
    direct.resolve(new SecurityOfferChangedError("network"));
    relay.resolve("open");
    const transport = await bounded(run.opening);
    expect({ route: transport.route, refused: pcRefusal(offer.server_id) }).toEqual({ route: "relay", refused: undefined });
  });

  it("keeps the refusal of a direct lane when the relay sign-in under way then finds no carrier either", async () => {
    const direct = deferred<"open" | Error>();
    const relay = deferred<"open" | Error>();
    const run = await harness({ relay: [{ held: relay.promise }], direct: [{ held: direct.promise }] });
    await bounded(run.directAsked, 10_000, "the direct lane's open");
    run.clock.advance(DIRECT_HEAD_START_MS);
    await bounded(run.relayAsked, 10_000, "the relay lane's open");
    direct.resolve(new SecurityOfferChangedError("network"));
    relay.resolve(new TypeError("Network unreachable"));
    const refusal = await bounded(run.opening.then(() => null, (error: unknown) => error));
    expect(offerChangedOf(refusal, offer)).toMatchObject({ kind: "offer-changed", path: "network" });
  });

  // Sol, PR 11 final check 3: a direct address refused for a changed offer is that route's alone (pcRefusals refuseRoute)
  it("keeps the relay session that won after a direct address refused for a changed offer, and never probes that address", async () => {
    const probed: string[] = [];
    const direct = deferred<"open" | Error>();
    const relay = deferred<"open" | Error>();
    const run = await harness({ relay: [{ held: relay.promise }], direct: [{ held: direct.promise }], learns: true },
      { directSocket: (url) => { probed.push(url); throw new Error("no socket"); } });
    await bounded(run.directAsked, 10_000, "the direct lane's open");
    run.clock.advance(DIRECT_HEAD_START_MS);
    await bounded(run.relayAsked, 10_000, "the relay lane's open");
    direct.resolve(new SecurityOfferChangedError("network"));
    relay.resolve("open");
    const transport = await bounded(run.opening);
    // every probe the upgrade would make, at its settle times and after
    for (let minute = 0; minute < 10; minute++) run.clock.advance(PAST_EVERY_RETRY_MS);
    expect({ route: transport.route, probed, opens: run.opens }).toEqual({ route: "relay", probed: [], opens: ["direct", "relay"] });
  });

  // the one refusal record (pcRefusals): after it, no retry or wake of this transport opens the PC again
  it("tries direct once after a relay refusal and reports the refusal when that carrier ends", async () => {
    const run = await harness({ relay: ["offer-changed"], direct: ["unreachable", "open"] });
    const transport = await bounded(run.opening);
    expect(transport.route).toBe("direct");
    expect(run.opens).toEqual(["direct", "relay", "direct"]);
    run.connections.at(-1)!.stop();
    await bounded(run.fatalSeen, 10_000, "the refusal said through onFatal");
    run.clock.advance(PAST_EVERY_RETRY_MS);
    expect({ opens: run.opens, fatal: run.fatal[0] instanceof SecurityOfferChangedError }).toEqual({ opens: ["direct", "relay", "direct"], fatal: true });
  });

  it("leaves a direct lane under way running when the relay lane is refused, and the session comes up on it", async () => {
    const direct = deferred<"open" | Error>();
    const run = await harness({ relay: ["offer-changed"], direct: [{ held: direct.promise }] });
    await bounded(run.directAsked, 10_000, "the direct lane's open");
    run.clock.advance(DIRECT_HEAD_START_MS);
    await bounded(run.refused, 10_000, "the relay lane's refusal");
    direct.resolve("open");
    const transport = await bounded(run.opening);
    expect(transport.route).toBe("direct");
    expect(run.opens).toEqual(["direct", "relay"]);
    expect(run.warned.filter((line) => line.includes("changed the security offer"))).toHaveLength(1);
  });

  it("is final when the direct-only attempt fails too: the PC's name on its own screen, and no timer tries again", async () => {
    const run = await harness({ relay: ["offer-changed"], direct: ["unreachable", "unreachable"] });
    const refusal = await bounded(run.opening.then(() => null, (error: unknown) => error));
    expect(refusal).toBeInstanceOf(SecurityOfferChangedError);
    expect(offerChangedOf(refusal, offer)).toEqual({ kind: "offer-changed", name: "Desk PC", server_id: offer.server_id, path: "relay" });
    expect(run.opens).toEqual(["direct", "relay", "direct"]);
    run.clock.advance(PAST_EVERY_RETRY_MS);
    expect(run.opens).toHaveLength(3);
    expect(run.clock.tasks.size).toBe(0);
  });

  it("ends a reconnect refused this way with onFatal once and the shell's own state, and opens nothing after it", async () => {
    const direct = deferred<"open" | Error>();
    const run = await harness({ relay: ["open", "offer-changed"], direct: ["unreachable", { held: direct.promise }] });
    const transport = await bounded(run.opening);
    expect(transport.route).toBe("relay");
    run.connections[0]!.stop();
    await bounded(run.connections[0]!.closed);
    // the pause before the reconnect, then its race: the relay won the last one, so both lanes start at once
    run.clock.advance(PAST_EVERY_RETRY_MS);
    await bounded(run.refused, 10_000, "the reconnect's refusal on the relay lane");
    direct.resolve(new TypeError("Network unreachable"));
    await bounded(run.fatalSeen, 10_000, "onFatal");
    expect(run.fatal).toHaveLength(1);
    expect(run.fatal[0]).toBeInstanceOf(SecurityOfferChangedError);
    expect(offerChangedOf(run.fatal[0], offer)).toMatchObject({ kind: "offer-changed", name: "Desk PC", path: "relay" });
    expect(run.opens).toEqual(["direct", "relay", "direct", "relay"]);
    run.clock.advance(PAST_EVERY_RETRY_MS);
    run.clock.advance(PAST_EVERY_RETRY_MS);
    expect(run.opens).toHaveLength(4);
    expect(run.fatal).toHaveLength(1);
    expect(transport.route).toBeUndefined();
  });

  it("is final at once when a direct lane is refused with no relay lane behind it yet, and names the network", async () => {
    const run = await harness({ relay: [], direct: ["offer-changed"] });
    const refusal = await bounded(run.opening.then(() => null, (error: unknown) => error));
    expect(offerChangedOf(refusal, offer)).toMatchObject({ kind: "offer-changed", path: "network" });
    expect(run.opens).toEqual(["direct"]);
    run.clock.advance(PAST_EVERY_RETRY_MS);
    expect(run.opens).toEqual(["direct"]);
  });

  it("is final at once on a relay lane with no direct carrier to try (a browser page)", async () => {
    const run = await harness({ relay: ["offer-changed"], direct: [], browserPage: true });
    const refusal = await bounded(run.opening.then(() => null, (error: unknown) => error));
    expect(offerChangedOf(refusal, offer)).toMatchObject({ kind: "offer-changed", path: "relay" });
    expect(run.opens).toEqual(["relay"]);
    run.clock.advance(PAST_EVERY_RETRY_MS);
    expect(run.opens).toEqual(["relay"]);
  });

  it("keeps the one direct try under way through a wake from sleep and a page hidden and shown again, and opens nothing else", async () => {
    const page = new EventTarget();
    let visibility: "visible" | "hidden" = "visible";
    const before = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      get visibilityState() { return visibility; },
      addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page),
    } });
    cleanups.push(() => { if (before) Object.defineProperty(globalThis, "document", before); else Reflect.deleteProperty(globalThis, "document"); });
    const direct = deferred<"open" | Error>();
    const run = await harness({ relay: ["offer-changed"], direct: ["unreachable", { held: direct.promise }] });
    await bounded(run.secondDirect, 10_000, "the direct-only try");
    run.transport.reconnectNow();
    visibility = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    visibility = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    expect(run.opens).toEqual(["direct", "relay", "direct"]);
    direct.resolve("open");
    expect((await bounded(run.opening)).route).toBe("direct");
    expect(run.opens).toEqual(["direct", "relay", "direct"]);
  });

  it("keeps the security refusal when the direct-only try then meets another refusal", async () => {
    const run = await harness({ relay: ["offer-changed"], direct: ["unreachable", { held: Promise.resolve(new MuxProtocolError("auth_revoked", "")) }] });
    const refusal = await bounded(run.opening.then(() => null, (error: unknown) => error));
    expect(refusal).toBeInstanceOf(SecurityOfferChangedError);
    expect(run.opens).toEqual(["direct", "relay", "direct"]);
  });

  it("keeps the security refusal when the direct lane under way is refused after it", async () => {
    const direct = deferred<"open" | Error>();
    const run = await harness({ relay: ["offer-changed"], direct: [{ held: direct.promise }] });
    await bounded(run.directAsked, 10_000, "the direct lane's open");
    run.clock.advance(DIRECT_HEAD_START_MS);
    await bounded(run.refused, 10_000, "the relay lane's refusal");
    direct.resolve(new MuxProtocolError("auth_revoked", ""));
    const refusal = await bounded(run.opening.then(() => null, (error: unknown) => error));
    expect(refusal).toBeInstanceOf(SecurityOfferChangedError);
    expect(run.opens).toEqual(["direct", "relay"]);
  });
});
