import { describe, expect, it, spyOn } from "bun:test";
import { bounded, deferred, TestClock } from "../protocol/time.test-helpers.ts";
import type { MuxClock } from "./relay-mux-engine.ts";
import { MUX_FLIGHT, MuxEngine } from "./relay-mux-engine.ts";
import { decodeFrame, encodeFrame, FrameType } from "./relay-mux.ts";
import { ClientResume, receiptFrame, RESUME_ANSWER_MS, RESUME_MAX_FRAMES, RESUME_TIMER_GRACE_MS, ResumeAdapter, ResumeClock } from "./relay-resume.ts";
import { ResumeClient } from "../crypto/resume-keys.ts";
import * as vendor from "../crypto/vendor/paseo-e2ee/e2ee.ts";
import { exportPublicKey, generateKeyPair, openClientSecureChannel, openDaemonCarrier } from "./relay-e2ee.ts";
import type { Transport } from "./relay-e2ee.ts";
import { pipePair } from "../crypto/memory-pipe.test-helpers.ts";
import { SymmetricState } from "../crypto/vendor/paseo-e2ee/noise/symmetric-state.ts";

const ping = (n: number): Uint8Array => encodeFrame({ type: FrameType.PING, flags: 0, stream_id: 0, payload: BigInt(n) });
const pingOf = (data: ArrayBuffer): bigint => {
  const frame = decodeFrame(new Uint8Array(data));
  if (frame.type !== FrameType.PING) throw new Error("not a ping");
  return frame.payload;
};

/** An engine as far as the adapter reads it: what the peer acknowledged, and the receipts the adapter hands it. */
function engine() {
  const received: bigint[] = [];
  const stub = { stats: { acknowledged: 0n }, receive(bytes: Uint8Array) {
    const frame = decodeFrame(bytes);
    if (frame.type === FrameType.RECEIVED) { received.push(frame.payload); stub.stats.acknowledged = frame.payload; }
  }, reconcile(through: bigint) { received.push(through); stub.stats.acknowledged = through; },
  receiveBurst: 8192, restAfterSuspension() {} };
  return { stub, received, engine: stub as unknown as MuxEngine };
}

function carrier() {
  const sent: ArrayBuffer[] = [];
  return { sent, send: async (data: ArrayBuffer) => { sent.push(data); } };
}

describe("the resume clock", () => {
  it("stops while frozen: now() stays, and a pending timer keeps its remaining time", () => {
    const base = new TestClock();
    const clock = new ResumeClock(base);
    let fired = 0;
    clock.setTimeout(() => fired++, 5_000);
    base.advance(2_000);
    clock.freeze();
    base.advance(60_000);
    expect(clock.now()).toBe(2_000);
    expect(fired).toBe(0);
  });

  it("Thaw grace (m3): a timer 1 s from firing at the freeze gets RESUME_TIMER_GRACE_MS after the thaw, and fires then", () => {
    const base = new TestClock();
    const clock = new ResumeClock(base);
    let fired = 0;
    clock.setTimeout(() => fired++, 60_000);
    base.advance(59_000);
    clock.freeze();
    base.advance(30_000);
    clock.thaw();
    base.advance(RESUME_TIMER_GRACE_MS - 1);
    expect(fired).toBe(0);
    base.advance(1);
    expect(fired).toBe(1);
    expect(clock.now()).toBe(59_000 + RESUME_TIMER_GRACE_MS);
  });

  it("keeps a timer's longer remaining time through a thaw", () => {
    const base = new TestClock();
    const clock = new ResumeClock(base);
    let fired = 0;
    clock.setTimeout(() => fired++, 30_000);
    clock.freeze();
    clock.thaw();
    base.advance(29_999);
    expect(fired).toBe(0);
    base.advance(1);
    expect(fired).toBe(1);
  });
});

describe("the resume adapter", () => {
  it("counts every frame but RECEIVED and SESSION_ERROR, as the engine counts submitted, and as records decrypt", () => {
    const adapter = new ResumeAdapter(new TestClock(), true);
    const { engine: bound } = engine();
    const out = carrier();
    adapter.bind(bound, out);
    void adapter.send(ping(1));
    void adapter.send(receiptFrame(1n));
    void adapter.send(encodeFrame({ type: FrameType.SESSION_ERROR, flags: 0, stream_id: 0, payload: { code: "timeout", message: "" } }));
    void adapter.send(ping(2));
    expect(adapter.submitted).toBe(2n);
    expect(adapter.kept).toBe(2);
    adapter.inbound(ping(9).slice().buffer);
    adapter.inbound(receiptFrame(3n).slice().buffer);
    expect(adapter.received).toBe(1n);
    expect(out.sent).toHaveLength(4);
  });

  it("parks the engine while suspended, then sends again exactly the frames above the peer's count, in order, before the parked send returns", async () => {
    const adapter = new ResumeAdapter(new TestClock(), true);
    const { engine: bound, received } = engine();
    const first = carrier();
    adapter.bind(bound, first);
    for (const n of [1, 2, 3]) void adapter.send(ping(n));
    adapter.suspend();
    let returned = false;
    const parked = adapter.send(ping(4)).then(() => { returned = true; });
    await Promise.resolve();
    expect(returned).toBe(false);
    expect(adapter.clock.frozen).toBe(true);
    const next = carrier();
    adapter.acknowledge(2n);
    expect(received).toEqual([2n]);
    adapter.resume(next, 2n);
    await parked;
    expect(next.sent.map(pingOf)).toEqual([3n, 4n]);
    expect(adapter.clock.frozen).toBe(false);
    expect(adapter.kept).toBe(2);
  });

  it("lets the engine go on when a write to the lost carrier fails only after the next one took the session: its frame went again in the replay", async () => {
    const adapter = new ResumeAdapter(new TestClock(), true);
    adapter.bind(engine().engine, { send: () => write.promise });
    const write = deferred<void>();
    const sent = adapter.send(ping(1));
    adapter.suspend();
    const next = carrier();
    adapter.resume(next, 0n);
    expect(next.sent.map(pingOf)).toEqual([1n]);
    write.reject(new Error("the old carrier's write failed"));
    await bounded(sent, 1_000, "the send whose frame the replay carried");
    await bounded(adapter.send(ping(2)), 1_000, "the engine's next send");
    expect(next.sent.map(pingOf)).toEqual([1n, 2n]);
  });

  it("drops a copy once the peer acknowledged it, never when its send returned", async () => {
    const adapter = new ResumeAdapter(new TestClock(), true);
    const { engine: bound, stub } = engine();
    adapter.bind(bound, carrier());
    await adapter.send(ping(1));
    await adapter.send(ping(2));
    expect(adapter.kept).toBe(2);
    stub.stats.acknowledged = 1n;
    expect(adapter.kept).toBe(1);
  });

  it("turns resume off, never drops a frame quietly, once its copies pass the engine's flight", () => {
    const adapter = new ResumeAdapter(new TestClock(), true);
    const { engine: bound } = engine();
    adapter.bind(bound, carrier());
    const big = encodeFrame({ type: FrameType.HTTP_DATA, flags: 0, stream_id: 1, payload: new Uint8Array(16_000) });
    for (let i = 0; i * big.byteLength <= MUX_FLIGHT.total; i++) void adapter.send(big);
    expect(adapter.resumable).toBe(false);
    expect(adapter.kept).toBe(0);
  });

  it("Exactly once (frame-rate cap): a flight of tiny frames up to the peer's burst stays resumable, and one past it turns resume off", () => {
    const adapter = new ResumeAdapter(new TestClock(), true);
    adapter.bind(engine().engine, carrier());
    for (let n = 1; n <= RESUME_MAX_FRAMES; n++) void adapter.send(ping(n));
    expect(adapter.resumable).toBe(true);
    expect(adapter.kept).toBe(RESUME_MAX_FRAMES);
    void adapter.send(ping(RESUME_MAX_FRAMES + 1));
    expect(adapter.resumable).toBe(false);
  });

  it("fails a write as before when the session is not resumable", async () => {
    const adapter = new ResumeAdapter(new TestClock(), false);
    adapter.bind(engine().engine, { send: async () => { throw new Error("closed"); } });
    await expect(adapter.send(ping(1))).rejects.toThrow("closed");
    adapter.suspend();
    await expect(adapter.send(ping(2))).rejects.toThrow();
  });
});

describe("a lane's assignment", () => {
  it("M4 one reading: on a clock that moves at every reading, a direct lane that sends its request has opened in time", async () => {
    let time = 0;
    let stepping = false;
    const clock: MuxClock = { now: () => (stepping ? time++ : time), setTimeout: () => () => {} };
    const keys = ResumeClient.fromHandshake(new Uint8Array(32).fill(7), new Uint8Array(32).fill(9));
    const adapter = new ResumeAdapter(clock, true);
    adapter.bind(engine().engine, carrier());
    const session = new ClientResume(keys, adapter, clock, 60_000);
    expect(session.lose()).toBe(true);
    const attempt = session.attempt(0)!;
    const lane = attempt.lane("direct")!;
    lane.bind({ readyState: 1, close: () => {} });
    // the first reading is a millisecond before the deadline, any later one at it
    time = RESUME_ANSWER_MS - 1;
    stepping = true;
    const request = lane.assigned(undefined);
    stepping = false;
    attempt.over();
    const report = await attempt.report;
    expect(request).not.toBeNull();
    expect(report.lanes[0]?.direct).toBe("open");
  });
});

describe("an attempt's reservations", () => {
  function attempt(clock: TestClock, kind: "every" | "direct") {
    const adapter = new ResumeAdapter(clock, true);
    adapter.bind(engine().engine, carrier());
    const session = new ClientResume(ResumeClient.fromHandshake(new Uint8Array(32).fill(7), new Uint8Array(32).fill(9)), adapter, clock, 60_000);
    expect(session.lose()).toBe(true);
    return session.attempt(clock.now(), kind)!;
  }

  it("ends the attempt when the last reservation is let go and no lane was ever opened: nothing is left to wait for", async () => {
    const direct = attempt(new TestClock(), "direct");
    const first = direct.reserve();
    const second = direct.reserve();
    first();
    expect(direct.phase).toBe("open");
    second();
    // the clock never moves, so only the release can have ended it
    expect(direct.phase).toBe("over");
    expect(await bounded(direct.report, 5_000, "the report of an attempt with nothing left")).toEqual({ kind: "direct", lanes: [], pcOnline: false, proven: false });
  });

  it("stays open while a lane that registered under a reservation still runs", () => {
    const every = attempt(new TestClock(), "every");
    const release = every.reserve();
    const lane = every.lane("relay")!;
    release();
    release();
    expect(every.phase).toBe("open");
    lane.closed();
    expect(every.phase).toBe("over");
  });
});

describe("the PC's end of a carrier", () => {
  it("4 handoff: a handshake that fails after its split never hands the resume key over, and zeroes it", async () => {
    const keys = generateKeyPair();
    const hello = Promise.withResolvers<string>();
    const client: Transport = { send: async (data) => { if (typeof data === "string") hello.resolve(data); }, close: () => {}, onmessage: null, onclose: null, onerror: null };
    void openClientSecureChannel(client, { daemonPublicKeyB64: exportPublicKey(keys.publicKey) }).catch(() => {});
    const text = await hello.promise;
    let exported: Uint8Array | undefined;
    const real = vendor.openDaemonSecureChannel;
    const spy = spyOn(vendor, "openDaemonSecureChannel").mockImplementation((transport, options) => real(transport, {
      ...options, onResumeKey: (key) => { exported = key; options.onResumeKey?.(key); },
    }));
    try {
      let handed: Uint8Array | undefined;
      const pc: Transport = { send: async () => {}, close: () => { pc.onclose?.(1011, "closed"); }, onmessage: null, onclose: null, onerror: null };
      const opening = openDaemonCarrier(pc, { daemonKeyPair: keys, onResumeKey: (key) => { handed = key; }, onResume: () => {} });
      // the hello and, in the same turn, a record that cannot open: the PC replays it right after its split, and fails
      void pc.onmessage?.({ data: text, isBinary: false });
      void pc.onmessage?.({ data: new Uint8Array(64).buffer, isBinary: true });
      await expect(opening).rejects.toThrow();
      expect(exported).toBeDefined();
      expect(exported!.every((byte) => byte === 0)).toBe(true);
      expect(handed).toBeUndefined();
    } finally {
      spy.mockRestore();
      // the client whose hello was taken: its handshake, and the retry timer it keeps, end with its transport
      client.onclose?.(1000, "the test is over");
    }
  });

  it("E-12: a resume-key hook that throws rejects the open, its key is zeroed and the channel nobody holds is closed", async () => {
    const keys = generateKeyPair();
    const [clientPipe, pcPipe] = pipePair();
    let exported: Uint8Array | undefined;
    const real = vendor.openDaemonSecureChannel;
    const spy = spyOn(vendor, "openDaemonSecureChannel").mockImplementation((transport, options) => real(transport, {
      ...options, onResumeKey: (key) => { exported = key; options.onResumeKey?.(key); },
    }));
    try {
      const opening = openDaemonCarrier(pcPipe, { daemonKeyPair: keys, onResumeKey: () => { throw new Error("hook failed"); } });
      await openClientSecureChannel(clientPipe, { daemonPublicKeyB64: exportPublicKey(keys.publicKey) });
      await expect(opening).rejects.toThrow("hook failed");
      expect(exported?.every((byte) => byte === 0)).toBe(true);
      expect(pcPipe.closedWith).toBeDefined();
    } finally { spy.mockRestore(); }
  });

  it("E-12: a resume hook that throws rejects the open, and nothing throws out of the carrier's message", async () => {
    const pc: Transport = { send: async () => {}, close: () => {}, onmessage: null, onclose: null, onerror: null };
    const opening = openDaemonCarrier(pc, { daemonKeyPair: generateKeyPair(), onResume: () => { throw new Error("resume failed"); } });
    opening.catch(() => {});
    expect(() => pc.onmessage?.({ data: JSON.stringify({ type: "e2ee_resume" }), isBinary: false })).not.toThrow();
    await expect(opening).rejects.toThrow("resume failed");
  });

  /** Runs `body` while every Noise split is recorded: both transport keys and the resume key, as the arrays it made. */
  async function recordingSplits(body: (splits: { send: Uint8Array; receive: Uint8Array; resume: Uint8Array }[]) => Promise<void>): Promise<void> {
    const splits: { send: Uint8Array; receive: Uint8Array; resume: Uint8Array }[] = [];
    const split = Object.getOwnPropertyDescriptor(SymmetricState.prototype, "split")!.value as (this: SymmetricState) => ReturnType<SymmetricState["split"]>;
    const spy = spyOn(SymmetricState.prototype, "split").mockImplementation(function (this: SymmetricState) {
      const out = split.call(this);
      splits.push({ send: out[0]["k"]!, receive: out[1]["k"]!, resume: out[2] });
      return out;
    });
    try { await body(splits); } finally { spy.mockRestore(); }
  }
  const zeroed = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);

  it("Astra r1 (1): an async resume-key hook is refused at the carrier's handoff: the open rejects, the key is zeroed, the channel closed and the promise observed", async () => {
    await recordingSplits(async (splits) => {
      const keys = generateKeyPair();
      const [clientPipe, pcPipe] = pipePair();
      let observed = false;
      // the PC's three keys (resume, send, receive) as the open's rejection handler is attached: the hook's own code runs then
      let atObservation: boolean[] | undefined;
      const later = (() => {
        // Never settles: only whether the open attached a rejection handler is read.
        const promise = new Promise<void>(() => {});
        const then = promise.then.bind(promise);
        void Object.defineProperty(promise, "then", { value: (...args: Parameters<typeof then>) => {
          if (args[1]) {
            observed = true;
            const pc = splits[1];
            // the first call: none of the hook's code may run with a key live
            atObservation ??= pc ? [zeroed(pc.resume), zeroed(pc.send), zeroed(pc.receive)] : [];
          }
          return then(...args);
        } });
        return promise;
      }) as unknown as (key: Uint8Array) => undefined;
      const opening = openDaemonCarrier(pcPipe, { daemonKeyPair: keys, onResumeKey: later, onResume: () => {} });
      await openClientSecureChannel(clientPipe, { daemonPublicKeyB64: exportPublicKey(keys.publicKey) });
      await expect(opening).rejects.toThrow("onResumeKey must take the key synchronously");
      // the PC's split, after the client's
      expect(splits).toHaveLength(2);
      expect([zeroed(splits[1]!.resume), zeroed(splits[1]!.send), zeroed(splits[1]!.receive)]).toEqual([true, true, true]);
      expect([observed, pcPipe.closedWith !== undefined]).toEqual([true, true]);
      // Astra r2: the refused hook's code ran only after all three keys were gone
      expect(atObservation).toEqual([true, true, true]);
    });
  });

  it("Astra r1 (2): an onopen that throws on a carrier with both hooks zeroes the resume key before the socket is first closed", async () => {
    await recordingSplits(async (splits) => {
      const keys = generateKeyPair();
      const [clientPipe, pcPipe] = pipePair();
      let atClose: boolean[] | undefined;
      const close = pcPipe.close.bind(pcPipe);
      pcPipe.close = (code, reason) => {
        const pc = splits[1];
        atClose ??= pc ? [zeroed(pc.resume), zeroed(pc.send), zeroed(pc.receive)] : [];
        close(code, reason);
      };
      const taken: Uint8Array[] = [];
      const opening = openDaemonCarrier(pcPipe, { daemonKeyPair: keys, onResumeKey: (key) => { taken.push(key); }, onResume: () => {},
        events: { onopen: () => { throw new Error("onopen failed"); } } });
      await openClientSecureChannel(clientPipe, { daemonPublicKeyB64: exportPublicKey(keys.publicKey) });
      await expect(opening).rejects.toThrow("onopen failed");
      expect([atClose, taken]).toEqual([[true, true, true], []]);
    });
  });
});

describe("Astra r1 (3): a handshaking client's transport error", () => {
  it.each(["after the hello was sent", "during the hello's own send"] as const)("ends its sends at once, %s, with no close and no error handler", async (when) => {
    let sends = 0;
    const transport: Transport = { send: () => { if (++sends === 1 && when === "during the hello's own send") transport.onerror?.(new Error("socket failed")); },
      close: () => {}, onmessage: null, onclose: null, onerror: null };
    const client = await openClientSecureChannel(transport, { daemonPublicKeyB64: exportPublicKey(generateKeyPair().publicKey) });
    const first = client.send("queued before ready");
    first.catch(() => {});
    if (when === "after the hello was sent") transport.onerror?.(new Error("socket failed"));
    const second = client.send("after the error");
    second.catch(() => {});
    expect([Bun.peek.status(first), Bun.peek.status(second)]).toEqual(["rejected", "rejected"]);
  });
});

describe("the receive allowance at a resume", () => {
  /** A real server engine whose frame allowance the peer spent to its last token, on a clock that does not move. */
  function spentEngine() {
    const clock = new TestClock();
    const adapter = new ResumeAdapter(clock, true);
    const failures: string[] = [];
    const engine = new MuxEngine({
      role: "server", clock: adapter.clock, send: adapter.send, close: () => {}, onClose: (error) => failures.push(error.code),
      outboundWireByteLength: (bytes) => bytes.byteLength + 32, routingOverhead: 0, maxWireMessageBytes: 256 * 1024,
    });
    engine.authenticate("0123456789abcdef");
    adapter.bind(engine, carrier());
    // the peer's burst, all of it, at one instant: frames that cost a token each and change nothing else
    for (let n = 1; n <= 8192; n++) engine.receive(receiptFrame(0n));
    expect(engine.active).toBe(true);
    return { clock, adapter, engine, failures };
  }

  it("reconciles an authenticated count without spending the peer's allowance", async () => {
    const { adapter, engine } = spentEngine();
    // one frame of this end's own on the wire, for the count to name
    engine.enqueueControl({ type: FrameType.PING, flags: 0, stream_id: 0, payload: 1n });
    await engine.flush();
    adapter.acknowledge(1n);
    expect(engine.active).toBe(true);
    expect(engine.stats.acknowledged).toBe(1n);
  });

  it("takes exactly the frames a resume's counts grant on top of a spent allowance, and fails the next one", () => {
    const { adapter, engine } = spentEngine();
    adapter.grantReplay(5n);
    // the proof or receipt and five replayed frames
    for (let n = 0; n < 6; n++) engine.receive(receiptFrame(0n));
    expect(engine.active).toBe(true);
    engine.receive(receiptFrame(0n));
    expect(engine.active).toBe(false);
  });

  it("refills the peer's allowance for the time the session was held, and only up to its burst", () => {
    const { clock, adapter, engine } = spentEngine();
    adapter.suspend();
    clock.advance(1_000);
    adapter.resume(carrier(), 0n);
    // a second held refilled 4096 frames: they go, and the next one is over the limit
    for (let n = 0; n < 4096; n++) engine.receive(receiptFrame(0n));
    expect(engine.active).toBe(true);
    engine.receive(receiptFrame(0n));
    expect(engine.active).toBe(false);
  });
});
