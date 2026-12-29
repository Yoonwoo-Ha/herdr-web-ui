import { afterEach, expect, it } from "bun:test";
import { MuxEngine } from "../../../../../packages/mux/relay-mux-engine.ts";
import { decodeFrame, encodeFrame, FrameType } from "../../../../../packages/mux/relay-mux.ts";
import { TestClock } from "../../../../../packages/protocol/time.test-helpers.ts";
import { openRelayTransport } from "./transport.ts";
import type { RelayTransportOptions } from "./transport.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

/** A working mux that stops hearing its PC. The socket stays OPEN. Nothing tells the page about the cut. */
async function phone() {
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  cleanup.push(() => before ? Object.defineProperty(globalThis, "document", before) : Reflect.deleteProperty(globalThis, "document"));
  const visible = (shown: boolean): void => {
    document.visibilityState = shown ? "visible" : "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const clock = new TestClock();
  const offer = { v: 1 as const, server_id: "ab".repeat(16), server_public_key: "", relay: "wss://relay.test" };
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const device = { ...offer, device_id: "01".repeat(8), public_spki: "", label: "Phone", private_key: keys.privateKey };
  const lines: MuxEngine[] = [];
  let silent = false, pings = 0, ping = 0n;
  const options: RelayTransportOptions = {
    clock, watchSilence: true,
    openChannel: async (_, options) => {
      const mux = new MuxEngine({
        role: "client", clock, routingOverhead: 0, maxWireMessageBytes: 65536, outboundWireByteLength: bytes => bytes.length + 24,
        send: async bytes => {
          const frame = decodeFrame(bytes);
          if (frame.type !== FrameType.PING) return;
          pings++;
          ping = frame.payload;
          if (!silent) {
            mux.receive(encodeFrame({ ...frame, type: FrameType.PONG }));
            mux.receive(encodeFrame({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: mux.stats.submitted }));
          }
        },
        close: () => {}, onClose: e => options?.onClose?.(e),
      });
      mux.authenticate(device.device_id);
      lines.push(mux);
      return { device, mux, carrierOpen: true, connectionId: "", sessionId: "", role: "drive",
        server: { version: "0.5.19", relayProtocol: 1 }, close: () => mux.carrierLost() };
    },
  };
  const transport = await openRelayTransport(offer, options);
  cleanup.push(() => transport.close());
  const first = lines[0]!;
  await first.flush();
  silent = true;
  first.rttMs = 1000; // the longest probe deadline
  const advance = async (ms: number): Promise<void> => {
    clock.advance(ms);
    await first.flush();
  };
  return { transport, clock, visible, lines, first, advance, pings: () => pings, ping: () => ping };
}

for (const busy of [false, true]) {
  it(`a silent cut on a visible page starts another carrier within ${busy ? "5 s of asking" : "15 s at rest"}`, async () => {
    const f = await phone();
    if (busy) f.transport.openSocket("/v1/panes/p/terminal");
    await Promise.resolve();
    await f.first.flush();
    await f.advance(busy ? 5_000 : 15_000);
    expect(f.lines.length).toBe(2);
  });
}

it("data ahead of the pong keeps the carrier, and no check runs in the background", async () => {
  const f = await phone();
  f.visible(false);
  await f.advance(30_000);
  expect(f.pings()).toBe(1);
  f.visible(true);
  for (let i = 1; i <= 6; i++) {
    await f.advance(2900);
    f.first.receive(encodeFrame({ type: FrameType.PING, stream_id: 0, flags: 0, payload: BigInt(i) }));
    await f.advance(100);
  }
  expect(f.lines.length).toBe(1);
  f.transport.close();
  expect(f.clock.tasks.size).toBe(0);
});

it("a short idle RTT does not cut a slow transfer between its frames", async () => {
  const f = await phone();
  f.first.rttMs = 200;
  f.transport.openSocket("/v1/panes/p/terminal");
  await Promise.resolve();
  await f.first.flush();
  for (let i = 1; i <= 10; i++) {
    await f.advance(2_100);
    expect(f.lines.length).toBe(1);
    expect(f.first.active).toBe(true);
    f.first.receive(encodeFrame({ type: FrameType.PING, stream_id: 0, flags: 0, payload: BigInt(i) }));
  }
  expect(f.pings()).toBeGreaterThan(1);
});

it("pauses before redialling a new carrier the automatic check lost", async () => {
  const f = await phone();
  f.transport.openSocket("/v1/panes/p/terminal");
  await Promise.resolve();
  await f.first.flush();
  await f.advance(4_500);
  expect(f.first.active).toBe(false);
  await f.advance(249);
  expect(f.lines.length).toBe(1);
  await f.advance(1);
  expect(f.lines.length).toBe(2);
});

it("keeps typing on a short-RTT carrier through pauses up to 2.5 seconds", async () => {
  for (const pause of [1_200, 1_500, 2_000, 2_500]) {
    const f = await phone();
    f.first.rttMs = 70;
    const terminal = f.first.openWs({ target: "/v1/panes/p/terminal", headers: [], protocols: [] });
    await f.first.flush();
    f.first.receive(encodeFrame({ type: FrameType.WS_ACCEPT, stream_id: 1, flags: 0, payload: { headers: [], protocol: null } }));
    await f.advance(1_450);
    terminal.send(new Uint8Array([65]));
    await f.first.flush();
    await f.advance(pause);
    expect(f.first.active).toBe(true);
    expect(f.pings()).toBe(2);
    f.first.receive(encodeFrame({ type: FrameType.PONG, stream_id: 0, flags: 0, payload: f.ping() }));
    f.first.receive(encodeFrame({ type: FrameType.RECEIVED, stream_id: 0, flags: 0, payload: f.first.stats.submitted }));
    await f.advance(3_000);
    expect(f.lines.length).toBe(1);
    f.transport.close();
  }
});
