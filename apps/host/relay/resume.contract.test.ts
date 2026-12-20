import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { CipherState } from "../../../packages/crypto/vendor/paseo-e2ee/noise/cipher-state.ts";
import { deriveServerId } from "../../../packages/crypto/relay-server-proof.ts";
import { CLOSE_DRAIN_MS, openRelayChannel, RelayResumeRefusedError } from "../../../packages/mux/relay-channel.ts";
import type { RelayChannel, RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../packages/mux/relay-device.ts";
import { exportPublicKey, generateKeyPair, importPublicKey, MAX_CARRIER_BINARY_BYTES, openDaemonCarrier } from "../../../packages/mux/relay-e2ee.ts";
import type { SecureChannel, Transport } from "../../../packages/mux/relay-e2ee.ts";
import { MUX_FLIGHT } from "../../../packages/mux/relay-mux-engine.ts";
import type { WsStream } from "../../../packages/mux/relay-mux-engine.ts";
import { decodeFrame, E2EE_RESUME, FrameType } from "../../../packages/mux/relay-mux.ts";
import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { herdrRpc, paneSendKeys, paneSendText } from "../herdr/client.ts";
import { PtySession } from "../pty/session.ts";
import { CoreAttachSession } from "../herdr-core/attach-session.ts";
import { MirrorSession } from "../terminal/mirror.ts";
import { VirtualSocket } from "./virtual-socket.ts";
import type { RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { nextResumeStep, RESUME_ANSWER_MS, RESUME_CONFIRM_MS, RESUME_MAX_FRAMES, RESUME_WINDOW_MS } from "../../../packages/mux/relay-resume.ts";
import type { AttemptReport, ClientResumeAttempt, SuspensionUse } from "../../../packages/mux/relay-resume.ts";
import { AcceptedResume, encodeResumeRequest, parseResumeRequest, ResumeCandidates, ResumeClient, RESUME_STALE_GENERATION, RESUME_UNKNOWN_SESSION, ResumeTrafficKeys } from "../../../packages/crypto/resume-keys.ts";
import { ResumeTable } from "./resume.ts";
import { SEOUL_RELAY } from "../../../packages/protocol/relay-regions.ts";
import { encodeFrame } from "../../../packages/mux/relay-mux.ts";
import type { ResumeEvent } from "./resume.ts";
import { RelaySession } from "./session.ts";
import { shellQuote } from "../services/access/machine-security.ts";
import { bounded, deferred, relayConnection, relayDevice, relayFixture, TestClock } from "./test-helpers.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import type { LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

const DIRECT = "ws://192.168.1.20:7444";
/** Every wait here is for an event that comes in a few microtasks: well inside bun's own 5 s per test, so a stuck one names itself. */
const WAIT = 3_000;
type Direction = "toPc" | "toPhone";

interface TapPlan {
  /** `manual`: the carrier's `assigned` waits for `assign()`, as a direct socket that is slow to open. `sync`: it comes as the client listens. */
  readonly assigned?: "auto" | "manual" | "sync";
  /** What the relay's `assigned` says of the PC; absent from an older relay. */
  readonly pcOnline?: boolean;
  /** The app named the socket: it reads OPEN before its `assigned`. */
  readonly named?: boolean;
  /** Set on the tap before its socket is handed to the client. */
  readonly setup?: (tap: Tap) => void;
}

/** What a tap does with one message: deliver it, keep it until `release`, drop it, or deliver it twice. */
type TapVerdict = "pass" | "hold" | "swallow" | "twice";

/**
 * One carrier between the phone's socket and the PC's end, as a relay or a direct carrier joins them. Every message
 * is delivered in a later microtask, in order. A direction can hold (kept until `release`) or swallow what passes,
 * texts and records apart, and the tap counts both.
 */
class Tap {
  readonly texts: { readonly from: "phone" | "pc"; readonly text: string }[] = [];
  readonly records: Record<Direction, number> = { toPc: 0, toPhone: 0 };
  readonly hold: Record<Direction, boolean> = { toPc: false, toPhone: false };
  readonly holdRecords: Record<Direction, boolean> = { toPc: false, toPhone: false };
  readonly swallow: Record<Direction, boolean> = { toPc: false, toPhone: false };
  readonly swallowTexts: Record<Direction, boolean> = { toPc: false, toPhone: false };
  readonly kept: Record<Direction, (string | ArrayBuffer)[]> = { toPc: [], toPhone: [] };
  phoneOpen = true;
  pcOpen = true;
  named: boolean;
  pcClosedWith: number | undefined;
  /** Decides each message before the hold and swallow flags do. */
  rule: ((direction: Direction, data: string | ArrayBuffer) => TapVerdict | undefined) | undefined;
  /** Runs after a message was let through, in the same turn: a later microtask follows its delivery. */
  afterPass: ((direction: Direction, data: string | ArrayBuffer) => void) | undefined;
  syncClose = false;
  /** The socket says it was named, as a direct socket of the app can, whatever its readyState reads. */
  reportsNamed = false;
  /** The phone's close never reaches the PC: the client noticed the loss first. */
  deafPc = false;
  /** A close began: nothing more is sent, and what was on its way is still delivered before it. */
  ending = false;
  private listener: RelaySocket["onmessage"] = null;
  private assignedSent = false;
  readonly phone: RelaySocket;
  readonly pc: Transport;

  constructor(readonly route: "relay" | "direct", private readonly plan: TapPlan) {
    this.named = plan.named ?? true;
    const tap = this;
    this.phone = {
      binaryType: "arraybuffer",
      get readyState() { return tap.phoneOpen && !tap.ending ? (tap.named ? 1 : 0) : 3; },
      get named() { return tap.reportsNamed ? true : undefined; },
      send: (data) => {
        if (!this.phoneOpen || this.ending) throw new Error("Tap socket closed");
        this.pass("toPc", data);
      },
      close: () => {
        // a socket whose close callback runs inside close(), as a native bridge may
        if (tap.syncClose && tap.phoneOpen && !tap.ending) {
          tap.ending = true;
          tap.phoneOpen = false;
          tap.phone.onclose?.(new CloseEvent("close", { code: 4000, reason: "" }));
          return;
        }
        this.end("phone");
      },
      get onmessage() { return tap.listener; },
      set onmessage(handler) {
        tap.listener = handler;
        if (handler && plan.assigned === "sync") tap.assignNow();
        else if (handler && plan.assigned !== "manual") tap.assign();
      },
      onclose: null, onerror: null,
    };
    this.pc = {
      send: (data) => { this.pass("toPhone", data); },
      close: (code = 1000) => { this.pcClosedWith ??= code; this.end("pc"); },
      onmessage: null, onclose: null, onerror: null,
    };
  }

  /** The carrier's `assigned`, once, delivered before this returns. */
  assignNow(): void {
    if (this.assignedSent) return;
    this.assignedSent = true;
    this.listener?.(new MessageEvent("message", { data: JSON.stringify({ type: "assigned", connection_id: "0".repeat(32) }) }));
  }

  /** Delivers every record kept for the phone and then the network's loss, all before this returns: one task. */
  flushAndCut(): void {
    for (const data of this.kept.toPhone.splice(0)) this.listener?.(new MessageEvent("message", { data }));
    this.ending = true;
    this.phoneOpen = false;
    this.phone.onclose?.(new CloseEvent("close", { code: 1006, reason: "" }));
    const pc = this.pcOpen;
    this.pcOpen = false;
    if (pc) queueMicrotask(() => this.pc.onclose?.(1001, "client gone"));
  }

  /** The carrier's `assigned`, once. */
  assign(): void {
    if (this.assignedSent) return;
    this.assignedSent = true;
    this.named = true;
    const assigned = JSON.stringify({ type: "assigned", connection_id: "0".repeat(32), ...this.plan.pcOnline === undefined ? {} : { pc_online: this.plan.pcOnline } });
    queueMicrotask(() => { if (this.phoneOpen) this.listener?.(new MessageEvent("message", { data: assigned })); });
  }

  /** A frame on the phone's socket, as the carrier delivers it. */
  deliverToPhone(data: string | ArrayBuffer): void {
    queueMicrotask(() => { if (this.phoneOpen) this.listener?.(new MessageEvent("message", { data })); });
  }

  /** The first text the phone sent, parsed. */
  get opening(): { type?: string } | undefined {
    const first = this.texts.find((text) => text.from === "phone");
    return first && JSON.parse(first.text);
  }

  textsFrom(from: "phone" | "pc"): string[] { return this.texts.filter((text) => text.from === from).map((text) => text.text); }

  /** Delivers the first `count` messages kept for `direction`, in order, and keeps holding the rest. */
  releaseFirst(direction: Direction, count: number): void {
    for (const data of this.kept[direction].splice(0, count)) this.deliver(direction, data);
  }

  /** Delivers what was kept for `direction` and matches `which`, and keeps holding the rest. */
  releaseWhere(direction: Direction, which: (data: string | ArrayBuffer) => boolean): void {
    const kept = this.kept[direction].splice(0);
    for (const data of kept) {
      if (which(data)) this.deliver(direction, data);
      else this.kept[direction].push(data);
    }
  }

  release(direction: Direction): void {
    this.hold[direction] = false;
    this.holdRecords[direction] = false;
    for (const data of this.kept[direction].splice(0)) this.deliver(direction, data);
  }

  /** The PC's side alone went: its end hears a close, and the phone's socket hears nothing yet. */
  pcGone(): void {
    const open = this.pcOpen;
    this.pcOpen = false;
    queueMicrotask(() => { if (open) this.pc.onclose?.(1001, "client gone"); });
  }

  /** The network goes inside the send that is under way: the phone's socket hears its close before that send returns. */
  cutNow(): void {
    if (this.ending) return;
    this.ending = true;
    this.phoneOpen = false;
    this.phone.onclose?.(new CloseEvent("close", { code: 1006, reason: "" }));
    const pc = this.pcOpen;
    this.pcOpen = false;
    if (pc) queueMicrotask(() => this.pc.onclose?.(1001, "client gone"));
  }

  /** The phone's side alone went: its socket hears a close, and the PC's end hears nothing. */
  phoneGone(): void {
    if (this.ending) return;
    this.ending = true;
    queueMicrotask(() => {
      const open = this.phoneOpen;
      this.phoneOpen = false;
      if (open) this.phone.onclose?.(new CloseEvent("close", { code: 1006, reason: "" }));
    });
  }

  /** The network under this carrier went: both ends hear a close. */
  cut(): void {
    this.end("network");
  }

  private pass(direction: Direction, data: string | ArrayBuffer): void {
    if (this.ending) return;
    if (typeof data === "string") this.texts.push({ from: direction === "toPc" ? "phone" : "pc", text: data });
    else this.records[direction]++;
    const verdict = this.rule?.(direction, data);
    if (verdict === "swallow") return;
    if (verdict === "hold") { this.kept[direction].push(data); return; }
    if (verdict === undefined) {
      if (typeof data === "string" ? this.swallowTexts[direction] : this.swallow[direction]) return;
      if (this.hold[direction] || typeof data !== "string" && this.holdRecords[direction]) { this.kept[direction].push(data); return; }
    }
    this.deliver(direction, data);
    if (verdict === "twice") this.deliver(direction, data);
    this.afterPass?.(direction, data);
  }

  private deliver(direction: Direction, data: string | ArrayBuffer): void {
    queueMicrotask(() => {
      if (direction === "toPc") { if (this.pcOpen) void this.pc.onmessage?.({ data, isBinary: typeof data !== "string" }); }
      else if (this.phoneOpen) this.listener?.(new MessageEvent("message", { data }));
    });
  }

  private end(by: "phone" | "pc" | "network"): void {
    if (this.ending) return;
    this.ending = true;
    queueMicrotask(() => {
      const phone = this.phoneOpen;
      const pc = this.pcOpen;
      this.phoneOpen = false;
      this.pcOpen = false;
      if (pc && by !== "pc" && !(by === "phone" && this.deafPc)) this.pc.onclose?.(1001, "client gone");
      if (phone && by !== "phone") this.phone.onclose?.(new CloseEvent("close", { code: 1012, reason: "server gone" }));
      else if (phone) this.phone.onclose?.(new CloseEvent("close", { code: 4000, reason: "" }));
      if (pc && by === "pc") this.pc.onclose?.(this.pcClosedWith ?? 1000, "");
    });
  }
}

async function setup({ windowMs = RESUME_WINDOW_MS, resumable = true, pane = false, rekeyEvery, pcResumes = true, suite = 1, onStore, prepare }: {
  windowMs?: number; resumable?: boolean; pane?: boolean; rekeyEvery?: number;
  /** The suite the session negotiates: 2, the hybrid one, when the PC accepts it as a PC of this release does; 1 otherwise. */
  suite?: 1 | 2;
  /** false: the PC has no resume table, as a PC that never selects resume. */
  pcResumes?: boolean;
  /** Runs at the entry of every device-store update, before the change. */
  onStore?: () => void;
  /** Runs on the PC's fixture before the phone opens its channel. */
  prepare?: (fixture: ReturnType<typeof relayFixture>) => void;
} = {}) {
  // a pane mode PC serves /ws from its core, and its panes are in the isolated test herdr (scripts/test-herdr.ts)
  const fixture = relayFixture(false, pane ? { sidecar: true } : {});
  cleanup.push(() => fixture.close());
  prepare?.(fixture);
  const device = await relayDevice(fixture);
  const keys = generateKeyPair();
  const offer: RelayOffer = { v: 1, server_id: deriveServerId(keys.publicKey), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.ovis.example" };
  let saved: RelayDevice | undefined = { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey,
    public_spki: device.publicKey, label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay };
  const store: RelayDeviceStore = {
    get: async () => saved, update: async (_id, change) => { onStore?.(); return (saved = change(saved)); },
    list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; },
  };
  const clock = new TestClock();
  const events: ResumeEvent[] = [];
  const listeners = new Set<(event: ResumeEvent) => void>();
  const table = new ResumeTable({ clock, windowMs, observe: (event) => { events.push(event); for (const listener of listeners) listener(event); } });
  const sessions: RelaySession[] = [];
  const taps: Tap[] = [];
  const plans: TapPlan[] = [];
  let wsOpens = 0;
  let pcStream: WsStream | undefined;
  const pcRead: string[] = [];
  const readWaiters = new Set<() => void>();
  const streamOpened = deferred<void>();
  const sessionClosed = deferred<void>();

  /** The PC's end of a carrier, as its link serves one: the first message decides between a resume and a hello. */
  const serve = (transport: Transport): void => {
    let ask: Uint8Array | undefined;
    let session: RelaySession | undefined;
    const early: (string | ArrayBuffer)[] = [];
    void openDaemonCarrier(transport, {
      daemonKeyPair: keys, ...suite === 2 ? { suites: () => [2, 1] } : {}, ...pcResumes ? { onResumeKey: (key: Uint8Array) => { ask = key; } } : {},
      events: { onmessage: (data) => { if (session) session.receive(data); else early.push(data); } },
      ...pcResumes ? { onResume: (text: string) => table.request(text, transport) } : {},
    }).then((channel) => {
      if (!channel) return;
      session = new RelaySession({
        channel, services: fixture.app.context.services, port: fixture.app.port, serverId: offer.server_id,
        serverVersion: "0.5.17", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 256 * 1024, clock,
        ...pcResumes ? { resumeTable: table, ...ask ? { resumeKey: ask } : {} } : {}, ...rekeyEvery === undefined ? {} : { rekeyEvery },
        onClose: () => sessionClosed.resolve(),
        ...pane ? { websocket: fixture.app.context.services.core.socketHandlers } : {},
        onWs: pane ? undefined : (stream) => {
          wsOpens++;
          pcStream = stream;
          stream.onMessage = (message) => {
            pcRead.push(typeof message === "string" ? message : new TextDecoder().decode(message));
            for (const waiter of readWaiters) waiter();
          };
          stream.accept();
          streamOpened.resolve();
        },
      });
      sessions.push(session);
      for (const data of early.splice(0)) session.receive(data);
    }, () => {});
  };

  /** Every address the phone opened a socket to, in order. */
  const dialled: string[] = [];
  const socket = (url: string): RelaySocket => {
    dialled.push(url);
    const plan = plans.shift() ?? {};
    const tap = new Tap(url.startsWith("ws://") ? "direct" : "relay", plan);
    plan.setup?.(tap);
    taps.push(tap);
    serve(tap.pc);
    return tap.phone;
  };

  const lost: number[] = [];
  let lostWaiter: (() => void) | undefined;
  const open = async (): Promise<RelayChannel> => {
    const channel = await bounded(openRelayChannel(offer, { store, socket, resumable, clock, onCarrierLost: () => { lost.push(clock.now()); lostWaiter?.(); harness.onLost?.(); } }), WAIT, "the phone's channel");
    cleanup.push(() => channel.close());
    return channel;
  };
  const channel = await open();
  const lines: string[] = [];
  const lineWaiters = new Set<() => void>();
  const stream = channel.mux.openWs({ target: "/ws", headers: [], protocols: [] });
  stream.onMessage = (message) => {
    lines.push(typeof message === "string" ? message : new TextDecoder().decode(message));
    for (const waiter of lineWaiters) waiter();
  };
  const accepted = deferred<void>();
  stream.onAccept = () => accepted.resolve();
  await bounded(pane ? accepted.promise : streamOpened.promise, WAIT, "the PC's WS stream");

  const harness = {
    /** Runs inside the phone's own handling of a lost carrier, in the task that lost it. */
    onLost: undefined as (() => void) | undefined,
    fixture, device, offer, store, clock, table, events, sessions, taps, plans, channel, lines, lost, stream, socket, open, dialled,
    get session(): RelaySession { return sessions[0]!; },
    get wsOpens() { return wsOpens; },
    /** The first session closed. */
    sessionClosed: sessionClosed.promise,
    get pcRead() { return pcRead; },
    /** The PC's pane prints line `n`. */
    print(...numbers: number[]) { for (const n of numbers) pcStream!.send(`line ${n}`); },
    /** Resolves once the phone read line `n`. */
    async line(n: number): Promise<void> {
      const want = `line ${n}`;
      if (lines.includes(want)) return;
      const seen = deferred<void>();
      const waiter = () => { if (lines.includes(want)) seen.resolve(); };
      lineWaiters.add(waiter);
      try { await bounded(seen.promise, WAIT, `line ${n} at the phone`); } finally { lineWaiters.delete(waiter); }
    },
    /** Both engines have nothing left to send, receipts included. */
    async quiet(): Promise<void> {
      for (let budget = 100; !channel.mux.senderIdle || !harness.session.mux.senderIdle; ) {
        if (--budget === 0) throw new Error("Relay senders did not quiesce");
        await bounded(Promise.all([channel.mux.flush(), harness.session.mux.flush()]), WAIT, "both senders idle");
      }
    },
    /** Resolves once the PC's pane read `text` from the phone. */
    async read(text: string): Promise<void> {
      if (pcRead.includes(text)) return;
      const seen = deferred<void>();
      const waiter = () => { if (pcRead.includes(text)) seen.resolve(); };
      readWaiters.add(waiter);
      try { await bounded(seen.promise, WAIT, `${text} at the PC`); } finally { readWaiters.delete(waiter); }
    },
    /** The next PC event of `type` (subscribe before you act). */
    next<T extends ResumeEvent["type"]>(type: T, match: (event: Extract<ResumeEvent, { type: T }>) => boolean = () => true): Promise<Extract<ResumeEvent, { type: T }>> {
      const found = deferred<Extract<ResumeEvent, { type: T }>>();
      const listener = (event: ResumeEvent): void => {
        if (event.type === type && match(event as Extract<ResumeEvent, { type: T }>)) { listeners.delete(listener); found.resolve(event as Extract<ResumeEvent, { type: T }>); }
      };
      listeners.add(listener);
      return bounded(found.promise, WAIT, `the PC's ${type} event`);
    },
    /** Cuts the live carrier and waits until both ends hold the session. */
    async cut(tap = taps.at(-1)!): Promise<void> {
      const suspended = harness.next("suspended");
      const kept = deferred<void>();
      lostWaiter = () => kept.resolve();
      tap.cut();
      await suspended;
      await bounded(kept.promise, WAIT, "the phone keeping its channel");
    },
    attempt(kind: "every" | "direct" = "every"): ClientResumeAttempt {
      const attempt = channel.resume?.attempt(clock.now(), kind);
      if (!attempt) throw new Error("No attempt");
      return attempt;
    },
    /** A lane of `attempt`: the relay, or the direct carrier. */
    lane(attempt: ClientResumeAttempt, plan: TapPlan & { direct?: boolean; signal?: AbortSignal; relay?: string } = {}): Promise<RelayChannel> {
      plans.push(plan);
      const lane = openRelayChannel(plan.relay ? { ...offer, relay: plan.relay } : offer,
        { store, socket, resume: attempt, ...plan.direct ? { direct: DIRECT } : {}, ...plan.signal ? { signal: plan.signal } : {} });
      lane.catch(() => {});
      return lane;
    },
    get helloCarriers() { return taps.filter((tap) => tap.opening?.type === "e2ee_hello").length; },
    get resumeCarriers() { return taps.filter((tap) => tap.opening?.type === "e2ee_resume").length; },
    inspect() { return table.inspect(harness.session); },
    /** A carrier with nobody but the test on its phone end: what it sends and what the PC answers. */
    raw(): { tap: Tap; read: string[]; send(text: string): void; answered: Promise<string> } {
      const tap = new Tap("relay", {});
      taps.push(tap);
      serve(tap.pc);
      const read: string[] = [];
      const answered = deferred<string>();
      tap.phone.onmessage = (event) => {
        if (typeof event.data === "string" && !event.data.includes("\"assigned\"")) { read.push(event.data); answered.resolve(event.data); }
      };
      return { tap, read, send: (text) => tap.phone.send(text), answered: bounded(answered.promise, WAIT, "the PC's answer on a raw carrier") };
    },
  };
  return harness;
}

/** Takes out of the clock every timer due at `at`, and returns their callbacks: the clock reaches `at` with them not run. */
function withhold(clock: TestClock, at: number): (() => void)[] {
  const callbacks: (() => void)[] = [];
  for (const [id, task] of clock.tasks) if (task.at === at) { clock.tasks.delete(id); callbacks.push(task.callback); }
  return callbacks;
}

const linesUpTo = (n: number): string[] => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

for (const suite of [1, 2] as const) describe(`E-02 resume, real host session and the shared client channel (suite ${suite})`, () => {
  it("resumes a cut session on a new carrier: one hello, one resume, no new stream, lines 1 to 8 once and in order", async () => {
    const h = await setup({ suite });
    expect(h.channel.resumable).toBe(true);
    expect(h.channel.server.features).toContain(E2EE_RESUME);
    h.print(1, 2, 3);
    await h.line(3);
    // lines 4 and 5 leave the PC and never reach the phone
    h.taps[0]!.hold.toPhone = true;
    h.print(4, 5);
    await h.cut();
    h.print(6, 7, 8);
    const resumed = await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect(resumed).toBe(h.channel);
    await h.line(8);
    expect(h.lines).toEqual(linesUpTo(8));
    expect(h.helloCarriers).toBe(1);
    expect(h.resumeCarriers).toBe(1);
    expect(h.wsOpens).toBe(1);
    expect(h.channel.carrierOpen).toBe(true);
  });

  it("Three resumes: the same session is cut and resumed three times, every line once, hello carriers still 1", async () => {
    const h = await setup({ suite });
    let n = 0;
    for (let round = 0; round < 3; round++) {
      h.print(++n, ++n);
      await h.line(n);
      h.taps.at(-1)!.hold.toPhone = true;
      h.print(++n);
      await h.cut();
      h.print(++n);
      await bounded(h.lane(h.attempt()), WAIT, `resume ${round + 1}`);
      await h.line(n);
    }
    expect(h.lines).toEqual(linesUpTo(n));
    expect(h.helloCarriers).toBe(1);
    expect(h.resumeCarriers).toBe(3);
    expect(h.wsOpens).toBe(1);
  });
});

type Harness = Awaited<ReturnType<typeof setup>>;
const settle = (lane: Promise<RelayChannel>): Promise<RelayChannel | Error> => lane.then((channel) => channel, (error: unknown) => error as Error);
const refusal = async (lane: Promise<RelayChannel>): Promise<number | undefined> => {
  const outcome = await bounded(settle(lane), WAIT, "the lane's end");
  return outcome instanceof RelayResumeRefusedError ? outcome.refusal : undefined;
};
const resumeText = (tap: Tap): string => tap.textsFrom("phone").find((text) => text.includes("\"e2ee_resume\""))!;
const answers = (tap: Tap): string[] => tap.textsFrom("pc").filter((text) => text.includes("\"e2ee_resumed\""));

/** Lines 1 to 3 arrive, then the carrier is cut and both ends hold the session. */
async function suspended(h: Harness): Promise<void> {
  h.print(1, 2, 3);
  await h.line(3);
  await h.cut();
}

describe("E-02 resume on the PC: the gate, the candidates and the carrier", () => {
  it("Replay (Sol m3): an authenticated old request gets 4010 while its secret is held, 4011 once it is erased, and changes nothing", async () => {
    const h = await setup();
    await suspended(h);
    // attempt 1: the answer never reaches the phone, so the PC holds an accept of generation 1 under the base
    const reply = h.next("unresolved");
    const firstAccept = h.next("accepted");
    const first = h.lane(h.attempt(), { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    await firstAccept;
    h.clock.advance(RESUME_CONFIRM_MS);
    await reply;
    await bounded(settle(first), WAIT, "attempt 1's end");
    // attempt 2: accepted, its receipt held, so the PC keeps the base and the pending candidate
    const accepted = h.next("accepted");
    const second = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const old = resumeText(h.taps.at(-2)!);
    const current = resumeText(h.taps.at(-1)!);
    const before = h.inspect();
    expect(before).toMatchObject({ accepted: 2, carrier: { gen: 2, confirmed: false } });
    for (const text of [current, old]) {
      const raw = h.raw();
      raw.send(text);
      expect(JSON.parse(await raw.answered)).toEqual({ type: "e2ee_resume_refused", v: 1, code: 4010, reason: "stale_generation" });
      expect(raw.tap.pcClosedWith).toBe(RESUME_STALE_GENERATION);
      expect(h.inspect()).toEqual(before);
    }
    // the receipt goes through: the resume is confirmed and the base erased
    const confirmed = h.next("confirmed");
    h.taps.find((tap) => tap.textsFrom("phone")[0] === current)!.release("toPc");
    await confirmed;
    await bounded(second, WAIT, "attempt 2's resume");
    const raw = h.raw();
    raw.send(current);
    expect(JSON.parse(await raw.answered).code).toBe(RESUME_UNKNOWN_SESSION);
    expect(h.inspect()).toMatchObject({ accepted: 2, carrier: { gen: 2, confirmed: true } });
    h.print(4);
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
  });

  it("Unknown: a wrong tag far above, an unknown rid and a request past the window get 4011, accepted never moves, and a fresh channel follows", async () => {
    const h = await setup();
    await suspended(h);
    const probe = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await h.next("accepted");
    const probeTap = h.taps.at(-1)!;
    const request = JSON.parse(resumeText(probeTap)) as Record<string, unknown>;
    for (const forged of [{ ...request, gen: 1000 }, { ...request, rid: "A".repeat(22) }]) {
      const raw = h.raw();
      raw.send(JSON.stringify(forged));
      expect(JSON.parse(await raw.answered).code).toBe(RESUME_UNKNOWN_SESSION);
      expect(h.inspect()?.accepted).toBe(1);
    }
    probeTap.cut();
    await bounded(settle(probe), WAIT, "the probe's end");
    h.clock.advance(RESUME_WINDOW_MS + 1);
    const late = h.lane(h.attempt());
    expect(await refusal(late)).toBe(RESUME_UNKNOWN_SESSION);
    expect(h.table.size).toBe(0);
    h.channel.close();
    const fresh = await h.open();
    expect(fresh).not.toBe(h.channel);
    expect(h.helloCarriers).toBe(2);
  });

  it("Reply lost (Sol B1): the answer never arrives, the confirm timer retires only the carrier, and the next attempt resumes under the base", async () => {
    const h = await setup();
    await suspended(h);
    const unresolved = h.next("unresolved");
    const firstAccept = h.next("accepted");
    const lost = h.lane(h.attempt(), { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    await firstAccept;
    h.clock.advance(RESUME_CONFIRM_MS);
    await unresolved;
    await bounded(settle(lost), WAIT, "attempt 1's end");
    h.clock.advance(RESUME_WINDOW_MS / 2 - RESUME_CONFIRM_MS);
    const accepted = h.next("accepted");
    h.print(4);
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect((await accepted).under).toBe("base");
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
    expect(h.helloCarriers).toBe(1);
  });

  it("Confirm lost (Sol B1): the phone ratcheted and its receipt never arrived; the next attempt resumes under the pending candidate", async () => {
    const h = await setup();
    await suspended(h);
    h.stream.send("c1");
    const unresolved = h.next("unresolved");
    const taken = h.lane(h.attempt(), { setup: (tap) => { tap.swallow.toPc = true; tap.afterPass = (direction, data) => { if (direction === "toPhone" && typeof data === "string") queueMicrotask(() => tap.cut()); }; } });
    await unresolved;
    await bounded(settle(taken), WAIT, "attempt 1's end");
    h.clock.advance(RESUME_WINDOW_MS / 2);
    const accepted = h.next("accepted");
    h.print(4);
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect((await accepted).under).toBe("pending");
    await h.line(4);
    await h.read("c1");
    expect(h.pcRead.filter((text) => text === "c1")).toHaveLength(1);
    expect(h.lines).toEqual(linesUpTo(4));
    expect(h.helloCarriers).toBe(1);
  });
});

/** Every array of a session's resume secrets as they stand: the id, and each held candidate with its two MAC keys. */
function secretsOf(session: RelaySession): Uint8Array[] {
  const candidates = (session as unknown as { candidates?: Record<string, unknown> }).candidates;
  if (!candidates) return [];
  const held = (key: string): Uint8Array[] => {
    const secret = candidates[key] as { secret: Uint8Array; macs: { request: Uint8Array; answer: Uint8Array } } | null;
    return secret ? [secret.secret, secret.macs.request, secret.macs.answer] : [];
  };
  return [(candidates["root"] as { rid: Uint8Array }).rid, ...held("base"), ...held("pending")];
}
const zero = (arrays: readonly Uint8Array[]): boolean => arrays.every((bytes) => bytes.every((byte) => byte === 0));

/** The channel each resume key handle opened, seen through the handle's own `open`: its cipher states hold the only copy of the handle's keys. */
const openedBy = new WeakMap<ResumeTrafficKeys, unknown>();
const openKeys = ResumeTrafficKeys.prototype.open;
ResumeTrafficKeys.prototype.open = function (this: ResumeTrafficKeys, ...args: Parameters<ResumeTrafficKeys["open"]>) {
  const channel = openKeys.apply(this, args);
  openedBy.set(this, channel);
  return channel;
};
/** The cipher keys in use on the channel `keys` opened. */
const keysInUse = (keys: ResumeTrafficKeys): Uint8Array[] => ciphersOf(openedBy.get(keys));

describe("E-02 resume on the PC: deadlines and callbacks", () => {
  it.each([[0, "refused"], [-1, "accepted"]] as const)("Deadline gate (Sol2 M3), a suspended session %pms from its deadline with the timer withheld: %s", async (offset, expected) => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline!;
    const secrets = secretsOf(h.session);
    withhold(h.clock, deadline);
    h.clock.advance(deadline + offset - h.clock.now());
    const lane = h.lane(h.attempt());
    if (expected === "accepted") {
      await bounded(lane, WAIT, "the resume a millisecond before the deadline");
      return;
    }
    expect(await refusal(lane)).toBe(RESUME_UNKNOWN_SESSION);
    expect(h.table.size).toBe(0);
    expect(secrets.length).toBeGreaterThan(0);
    expect(zero(secrets)).toBe(true);
  });

  it("Deadline gate (Sol2 M3), an unconfirmed carrier at the deadline: its confirming record ends the session, and the PC sends nothing", async () => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline!;
    h.clock.advance(deadline - 1_000 - h.clock.now());
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    withhold(h.clock, deadline);
    h.clock.advance(1_000);
    const ended = h.next("ended");
    tap.release("toPc");
    expect((await ended).why).toBe("deadline");
    expect(tap.records.toPhone).toBe(0);
    expect(h.events.some((event) => event.type === "confirmed")).toBe(false);
    await bounded(settle(lane), WAIT, "the lane's end");
    expect(await refusal(h.lane(h.attempt()))).toBe(RESUME_UNKNOWN_SESSION);
  });

  it("Deadline gate (Sol2 M3), an unconfirmed carrier at its cutoff: the carrier goes, both candidates stay, and a newer request resumes", async () => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline!;
    h.clock.advance(1_000);
    const attempt = h.attempt();
    // the accept a millisecond after the attempt began: its cutoff is apart from the attempt's deadline
    h.clock.advance(1);
    const accepted = h.next("accepted");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    withhold(h.clock, h.clock.now() + RESUME_CONFIRM_MS);
    withhold(h.clock, attempt.deadline);
    h.clock.advance(RESUME_CONFIRM_MS);
    const unresolved = h.next("unresolved");
    tap.release("toPc");
    await unresolved;
    expect(tap.records.toPhone).toBe(0);
    expect(h.inspect()).toMatchObject({ deadline, carrier: undefined });
    await bounded(settle(lane), WAIT, "the lane's end");
    const next = h.next("accepted");
    await bounded(h.lane(h.attempt()), WAIT, "the resume under the pending candidate");
    expect((await next).under).toBe("pending");
  });

  it("Fixed deadline (Sol B1): three accepts left unconfirmed never move the deadline, and the gate refuses 1 ms after it", async () => {
    const h = await setup();
    await suspended(h);
    const start = h.clock.now();
    const deadline = h.inspect()!.deadline!;
    expect(deadline).toBe(start + RESUME_WINDOW_MS);
    withhold(h.clock, deadline);
    for (const at of [10_000, 25_000, 40_000]) {
      h.clock.advance(start + at - h.clock.now());
      const accepted = h.next("accepted");
      const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
      await accepted;
      h.clock.advance(RESUME_ANSWER_MS);
      await bounded(settle(lane), WAIT, `the attempt at ${at} ms`);
      expect(h.inspect()?.deadline).toBe(deadline);
    }
    h.clock.advance(deadline - 1 - h.clock.now());
    expect(h.inspect()).toBeDefined();
    h.clock.advance(2);
    expect(await refusal(h.lane(h.attempt()))).toBe(RESUME_UNKNOWN_SESSION);
  });

  it("Fixed deadline (Sol B1): when the phone noticed the loss first, the accept on the live session sets the deadline to the accept plus the window", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    h.taps[0]!.deafPc = true;
    h.channel.suspend?.();
    h.clock.advance(7_000);
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    expect(h.inspect()?.deadline).toBe(h.clock.now() + RESUME_WINDOW_MS);
    h.taps.at(-1)!.release("toPc");
    await bounded(lane, WAIT, "the resume");
  });

  it("Stale callbacks (Sol B1): the late close and the due timer of an older carrier leave the newer one attached, with one retirement and no second deadline", async () => {
    const h = await setup();
    await suspended(h);
    const acceptOld = h.next("accepted");
    const old = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await acceptOld;
    const oldTap = h.taps.at(-1)!;
    // at 4 s the phone loses that carrier without the PC hearing of it, and its next attempt is accepted on another
    h.clock.advance(4_000);
    oldTap.phoneGone();
    await bounded(settle(old), WAIT, "the older attempt's end");
    const acceptNew = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await acceptNew;
    const newTap = h.taps.at(-1)!;
    h.clock.advance(1_000);
    expect(h.inspect()?.carrier).toEqual({ gen: 2, confirmed: false });
    oldTap.pc.onclose?.(1001, "late close");
    expect(h.inspect()?.carrier).toEqual({ gen: 2, confirmed: false });
    const confirmed = h.next("confirmed");
    newTap.release("toPc");
    await confirmed;
    await bounded(lane, WAIT, "the resume on the newer carrier");
    expect(h.inspect()?.carrier).toEqual({ gen: 2, confirmed: true });
    expect(h.events.filter((event) => event.type === "retired")).toHaveLength(1);
    expect(h.events.filter((event) => event.type === "suspended")).toHaveLength(1);
  });

  it("Stale callbacks (Sol3 m1): a confirm timer's callback taken before the confirmation does nothing after it; a real close then starts a new suspension", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    h.clock.advance(1);
    const accepted = h.next("accepted");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    const [timer] = withhold(h.clock, h.clock.now() + RESUME_CONFIRM_MS);
    const confirmed = h.next("confirmed");
    tap.release("toPc");
    await confirmed;
    await bounded(lane, WAIT, "the resume");
    const records = tap.records.toPhone;
    timer!();
    expect(h.inspect()).toMatchObject({ deadline: undefined, carrier: { gen: 1, confirmed: true } });
    expect(tap.records.toPhone).toBe(records);
    const again = h.next("suspended");
    tap.cut();
    expect((await again).deadline).toBe(h.clock.now() + RESUME_WINDOW_MS);
  });

  it("Stale expiry callback (Sol2 M3): the first suspension's expiry, called after a resume and a second suspension, ends nothing", async () => {
    const h = await setup();
    await suspended(h);
    const start = h.clock.now();
    const [expiry] = withhold(h.clock, h.inspect()!.deadline!);
    h.clock.advance(10_000);
    await bounded(h.lane(h.attempt()), WAIT, "the resume at 10 s");
    h.clock.advance(10_000);
    await h.cut();
    h.clock.advance(start + 61_000 - h.clock.now());
    expiry!();
    expect(h.inspect()).toBeDefined();
    h.clock.advance(9_000);
    await bounded(h.lane(h.attempt()), WAIT, "the resume at 70 s");
  });

  it("Nothing before confirmation (Sol M1): the PC sends no record on a resumed carrier before the phone's first record, then everything once", async () => {
    const h = await setup();
    await suspended(h);
    h.print(4, 5);
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    expect(tap.records.toPhone).toBe(0);
    tap.release("toPc");
    await bounded(lane, WAIT, "the resume");
    await h.line(5);
    expect(h.lines).toEqual(linesUpTo(5));
  });

  it("Proof when idle (Sol2 M2): with nothing to send, the PC's first record after the receipt is its proof, and the phone resumes on it", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    await h.cut();
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect(h.taps.at(-1)!.records.toPhone).toBe(1);
  });

  it("Repeated request and answer (Sol m3): the same request on the accepted carrier gets the same answer bytes and nothing else; the phone installs once", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    h.clock.advance(1);
    const accepted = h.next("accepted");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    const cutoff = h.clock.now() + RESUME_CONFIRM_MS;
    const timers = [...h.clock.tasks.values()].filter((task) => task.at === cutoff).length;
    void tap.pc.onmessage?.({ data: resumeText(tap), isBinary: false });
    expect(answers(tap)).toHaveLength(2);
    expect(answers(tap)[1]).toBe(answers(tap)[0]);
    expect(h.inspect()?.accepted).toBe(1);
    expect([...h.clock.tasks.values()].filter((task) => task.at === cutoff)).toHaveLength(timers);
    tap.release("toPc");
    await bounded(lane, WAIT, "the resume");
    // a second install would count from nonce 0 again under the same key: the PC would refuse the next record
    h.stream.send("c1");
    await h.read("c1");
    h.print(4);
    await h.line(4);
  });

  it.each(["cutoff", "deadline"] as const)("Repeated request and answer (Sol3 m2): a repeat handled at the %s draws no answer", async (at) => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline!;
    if (at === "deadline") h.clock.advance(deadline - 1_000 - h.clock.now());
    const attempt = h.attempt();
    h.clock.advance(1);
    const accepted = h.next("accepted");
    void h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    const cutoff = h.clock.now() + RESUME_CONFIRM_MS;
    withhold(h.clock, cutoff);
    withhold(h.clock, attempt.deadline);
    withhold(h.clock, deadline);
    h.clock.advance((at === "cutoff" ? cutoff : deadline) - h.clock.now());
    const outcome = h.next(at === "cutoff" ? "unresolved" : "ended");
    void tap.pc.onmessage?.({ data: resumeText(tap), isBinary: false });
    await outcome;
    expect(answers(tap)).toHaveLength(1);
    if (at === "cutoff") expect(h.inspect()).toMatchObject({ accepted: 1, carrier: undefined });
    else expect(h.table.size).toBe(0);
  });

  it("Revoked: revoking the device while suspended ends the session at once, zeroes its secrets, and a resume gets 4011", async () => {
    const h = await setup();
    await suspended(h);
    const secrets = secretsOf(h.session);
    h.fixture.app.context.services.devices.revoke(h.device.id);
    expect(h.table.size).toBe(0);
    expect(zero(secrets)).toBe(true);
    expect(await refusal(h.lane(h.attempt()))).toBe(RESUME_UNKNOWN_SESSION);
  });

  it("Wipes (Sol M1): every way a session ends zeroes its secrets: the deadline's timer, impossible counts, and an internal failure", async () => {
    const byTimer = await setup();
    await suspended(byTimer);
    const timerSecrets = secretsOf(byTimer.session);
    const ended = byTimer.next("ended");
    byTimer.clock.advance(RESUME_WINDOW_MS);
    expect((await ended).why).toBe("deadline");
    expect(zero(timerSecrets)).toBe(true);

    const byCounts = await setup();
    await suspended(byCounts);
    const countSecrets = secretsOf(byCounts.session);
    // a request with a valid tag that says the phone received more than the PC ever sent
    const impossible = byCounts.channel.resume!.keys.attempt()!.lane({ received: 1_000_000n, submitted: 0n }).request;
    const raw = byCounts.raw();
    const gone = byCounts.next("ended");
    raw.send(impossible);
    expect(JSON.parse(await raw.answered).code).toBe(RESUME_UNKNOWN_SESSION);
    expect((await gone).why).toBe("counts");
    expect(zero(countSecrets)).toBe(true);

    const byFailure = await setup();
    await suspended(byFailure);
    const failureSecrets = secretsOf(byFailure.session);
    byFailure.session.close("internal_error");
    expect(byFailure.table.size).toBe(0);
    expect(zero(failureSecrets)).toBe(true);
  });
});

const isRecord = (data: string | ArrayBuffer): boolean => typeof data !== "string";
const isAnswer = (data: string | ArrayBuffer): boolean => typeof data === "string" && data.includes("\"e2ee_resumed\"");

/** What the attempt rule says after `report`, with this harness's window and every generation left. */
function after(h: Harness, report: AttemptReport, used: SuspensionUse = { misses: 0, recovery: false }) {
  return nextResumeStep({ last: report, used, windowOver: h.channel.resume!.windowOver(h.clock.now()), genLeft: true, mayResume: true });
}

/**
 * A relay lane that lets the PC's genuine answer through and drops every record the phone sends after it; with
 * `close`, the relay then closes the phone's side at once. `receipt` resolves when the phone's receipt reached the tap.
 */
function dropping(close: boolean, pcOnline?: boolean): TapPlan & { receipt: Promise<void> } {
  const receipt = deferred<void>();
  return {
    receipt: receipt.promise, ...pcOnline === undefined ? {} : { pcOnline },
    setup: (tap) => {
      tap.rule = (direction, data) => {
        if (direction !== "toPc" || !isRecord(data)) return undefined;
        receipt.resolve();
        if (close) queueMicrotask(() => tap.cut());
        return "swallow";
      };
    },
  };
}

describe("E-02 resume in the shared client: whose message it is, the one deadline, the provisional carrier", () => {
  it("Stale answer (Sol4 M2), a repeat after the proof: the copy handled at the deadline is dropped, and the live carrier and its counter stand", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    h.clock.advance(1);
    let copies = 0;
    const confirmed = h.next("confirmed");
    const lane = h.lane(attempt, { setup: (tap) => {
      tap.rule = (direction, data) => {
        // the relay repeats the request, so the PC repeats its cached answer; the second copy and the proof wait
        if (direction === "toPc" && typeof data === "string") return "twice";
        if (direction === "toPhone" && isAnswer(data)) return ++copies === 1 ? "pass" : "hold";
        return direction === "toPhone" && isRecord(data) ? "hold" : undefined;
      };
    } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline - 1 - h.clock.now());
    tap.releaseWhere("toPhone", isRecord);
    await bounded(lane, WAIT, "the resume 1 ms before the deadline");
    h.clock.advance(1);
    // the held copy, then whatever was held behind it, in the order it came
    tap.rule = undefined;
    tap.release("toPhone");
    h.stream.send("c1");
    await h.read("c1");
    expect(h.channel.carrierOpen).toBe(true);
    expect((await attempt.report).proven).toBe(true);
    expect(copies).toBe(2);
  });

  it("Stale answer (Sol4 M2), the copy while provisional at the deadline: dropped as a repeat, and the attempt ends by its deadline, not by the copy", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    h.clock.advance(1);
    let copies = 0;
    const confirmed = h.next("confirmed");
    const lane = h.lane(attempt, { setup: (tap) => {
      tap.rule = (direction, data) => {
        if (direction === "toPc" && typeof data === "string") return "twice";
        if (direction === "toPhone" && isAnswer(data)) return ++copies === 1 ? "pass" : "hold";
        return direction === "toPhone" && isRecord(data) ? "hold" : undefined;
      };
    } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline - h.clock.now());
    expect(attempt.phase).toBe("provisional");
    // the copy first, then the proof, as they came: the copy is a repeat, and only the proof's gate ends the attempt
    expect(tap.kept.toPhone.findIndex(isAnswer)).toBeLessThan(tap.kept.toPhone.findIndex(isRecord));
    tap.release("toPhone");
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect((await attempt.report).proven).toBe(false);
  });

  it("Stale answer (Sol4 M2), an old attempt's answer and refusal handed to its lane change nothing in the attempt that is current", async () => {
    const h = await setup();
    await suspended(h);
    const holdTexts = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPhone" && typeof data === "string" ? "hold" : undefined; };
    const oldAccept = h.next("accepted");
    const oldLane = h.lane(h.attempt(), { setup: holdTexts });
    await oldAccept;
    const oldTap = h.taps.at(-1)!;
    h.clock.advance(RESUME_ANSWER_MS);
    await bounded(settle(oldLane), WAIT, "the old attempt's end");
    const held = oldTap.kept.toPhone[0] as string;
    const current = h.attempt();
    const deadline = current.deadline;
    const accepted = h.next("accepted");
    const lane = h.lane(current, { setup: holdTexts });
    await accepted;
    const tap = h.taps.at(-1)!;
    oldTap.phone.onmessage?.(new MessageEvent("message", { data: held }));
    oldTap.phone.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "e2ee_resume_refused", v: 1, code: 4011, reason: "unknown_session" }) }));
    expect(oldTap.records.toPc + tap.records.toPc).toBe(0);
    expect(current.phase).toBe("open");
    expect(current.deadline).toBe(deadline);
    tap.release("toPhone");
    await bounded(lane, WAIT, "the current attempt's resume");
    expect(h.helloCarriers).toBe(1);
  });

  it.each([[0, "a miss"], [-1, "taken"]] as const)("Attempt deadline gate (Sol3 M3), an answer delivered %pms from the deadline with the timer withheld: %s", async (offset, expected) => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    h.clock.advance(1);
    const accepted = h.next("accepted");
    const lane = h.lane(attempt, { setup: (tap) => { tap.hold.toPhone = true; } });
    await accepted;
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline + offset - h.clock.now());
    tap.release("toPhone");
    if (expected === "taken") {
      await bounded(lane, WAIT, "the resume");
      expect(tap.records.toPc).toBeGreaterThan(0);
      return;
    }
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(tap.records.toPc).toBe(0);
    const next = h.next("accepted");
    await bounded(h.lane(h.attempt()), WAIT, "the next attempt's resume");
    expect((await next).under).toBe("base");
  });

  it.each([[0, "a miss"], [-1, "taken"]] as const)("Attempt deadline gate (Sol3 M3), a proof delivered %pms from the deadline with the timer withheld: %s", async (offset, expected) => {
    const h = await setup();
    await suspended(h);
    h.stream.send("k1");
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    h.clock.advance(1);
    const confirmed = h.next("confirmed");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPhone = true; } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline + offset - h.clock.now());
    tap.release("toPhone");
    if (expected === "taken") {
      await bounded(lane, WAIT, "the resume");
      await h.read("k1");
      return;
    }
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(tap.records.toPc).toBe(1);
    expect(h.channel.carrierOpen).toBe(false);
    expect(h.pcRead).not.toContain("k1");
    await bounded(h.lane(h.attempt()), WAIT, "the next attempt's resume");
    await h.read("k1");
    expect(h.pcRead.filter((text) => text === "k1")).toHaveLength(1);
  });

  it("Proof lost (Sol2 M2): the PC confirmed and its proof never arrived; the phone's next attempt resumes under the PC's one secret", async () => {
    const h = await setup();
    await suspended(h);
    const confirmed = h.next("confirmed");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.swallow.toPhone = true; } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    // what the PC sends on that carrier after its proof is never authenticated by the phone, and goes again
    h.print(4);
    const again = h.next("suspended");
    tap.cut();
    await again;
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    const accepted = h.next("accepted");
    await bounded(h.lane(h.attempt()), WAIT, "the next attempt's resume");
    expect((await accepted).under).toBe("base");
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
    expect(h.helloCarriers).toBe(1);
  });

  it("Nothing before the proof (Sol2 M2): before the proof is delivered the phone sent its receipt and nothing else; then its frames, each once", async () => {
    const h = await setup();
    await suspended(h);
    h.stream.send("c1");
    h.stream.send("c2");
    const confirmed = h.next("confirmed");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPhone = true; } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    expect(tap.records.toPc).toBe(1);
    tap.release("toPhone");
    await bounded(lane, WAIT, "the resume");
    await h.read("c2");
    expect(h.pcRead.filter((text) => text === "c1" || text === "c2")).toEqual(["c1", "c2"]);
  });

  it.each([true, false])("False success (Sol2 M2): a relay that passes the answer and drops the phone's records, closing %p, never makes a resume; the direct-only attempt does", async (close) => {
    const h = await setup();
    await suspended(h);
    h.stream.send("c1");
    const attempt = h.attempt();
    const accepted = h.next("accepted");
    const plan = dropping(close);
    const relay = h.lane(attempt, { ...plan, setup: (tap) => { plan.setup!(tap); tap.hold.toPhone = true; } });
    const relayTap = h.taps.at(-1)!;
    const direct = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await accepted;
    directTap.assign();
    expect(await refusal(direct)).toBe(RESUME_STALE_GENERATION);
    relayTap.release("toPhone");
    await bounded(plan.receipt, WAIT, "the phone's receipt");
    if (!close) h.clock.advance(RESUME_ANSWER_MS);
    expect(await bounded(settle(relay), WAIT, "the relay lane's end")).toBeInstanceOf(Error);
    expect(relayTap.records.toPc).toBe(1);
    expect(h.channel.carrierOpen).toBe(false);
    const report = await attempt.report;
    const step = after(h, report);
    expect(step.step).toBe("direct");
    const settled = h.next("accepted");
    await bounded(h.lane(h.attempt("direct"), { direct: true }), WAIT, "the direct-only resume");
    expect((await settled).under).toBe("pending");
    await h.read("c1");
    expect(h.pcRead.filter((text) => text === "c1")).toHaveLength(1);
    expect(h.helloCarriers).toBe(1);
  });
});

describe("E-02 resume in the shared client: direct lanes and the attempt rule", () => {
  it("Slow direct open (Sol3 M2): the relay's answer does not cancel a direct socket still opening; its `assigned` 1 s later is an open, and the recovery attempt resumes", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const plan = dropping(false);
    void h.lane(attempt, plan);
    const direct = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(plan.receipt, WAIT, "the phone's receipt on the relay");
    h.clock.advance(1_000);
    directTap.assign();
    await bounded(settle(direct), WAIT, "the observer's end");
    expect(directTap.textsFrom("phone")).toEqual([]);
    expect(directTap.records.toPc).toBe(0);
    expect(directTap.phone.readyState).toBe(3);
    h.clock.advance(attempt.deadline - h.clock.now());
    const report = await attempt.report;
    expect(report.lanes.find((lane) => lane.route === "direct")?.direct).toBe("open");
    expect(after(h, report).step).toBe("direct");
    const recovery = h.attempt("direct");
    await bounded(h.lane(recovery, { direct: true }), WAIT, "the direct-only resume");
    expect(recovery.gen).toBe(attempt.gen + 1);
    expect(h.helloCarriers).toBe(1);
  });

  it("Open witness (Sol4 M1) and Slow direct open (Sol3 M2): a direct socket that is named and never assigned is a cut, twice a cut gives the recovery attempt", async () => {
    const h = await setup();
    await suspended(h);
    let used: SuspensionUse = { misses: 0, recovery: false };
    for (const expected of ["every", "direct"] as const) {
      const attempt = h.attempt();
      const plan = dropping(true);
      const relay = h.lane(attempt, plan);
      void h.lane(attempt, { direct: true, assigned: "manual", named: true });
      await bounded(settle(relay), WAIT, "the relay lane's end");
      const report = await attempt.report;
      expect(report.lanes.find((lane) => lane.route === "direct")?.direct).toBe("dialled");
      const next = after(h, report, used);
      used = next.used;
      expect(next.step).toBe(expected);
    }
    const recovery = h.attempt("direct");
    await bounded(h.lane(recovery, { direct: true }), WAIT, "the direct-only resume");
    expect(recovery.gen).toBe(3);
  });

  it("Open witness (Sol4 M1): an `assigned` handed to an observer after its attempt is over changes nothing; a first frame that is no `assigned` is a failed lane", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const relay = h.lane(attempt, dropping(true));
    void h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(settle(relay), WAIT, "the relay lane's end");
    const report = await attempt.report;
    expect(report.lanes.find((lane) => lane.route === "direct")?.direct).toBe("dialled");
    // the relay closed before `assigned`: the observer is closed, and its late frame belongs to no attempt
    directTap.phone.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "assigned", connection_id: "0".repeat(32) }) }));
    const second = h.attempt();
    const relay2 = h.lane(second, dropping(true));
    void h.lane(second, { direct: true, assigned: "manual" });
    const invalidTap = h.taps.at(-1)!;
    invalidTap.deliverToPhone("not an assignment");
    await bounded(settle(relay2), WAIT, "the second relay lane's end");
    const failed = await second.report;
    expect(failed.lanes.find((lane) => lane.route === "direct")?.direct).toBe("failed");
    // the first miss was a cut, the second has a failed lane and no cut: the hello
    expect(after(h, failed, after(h, report).used).step).toBe("hello");
  });

  it("Open witness (Sol4 M1): an observer's `assigned` handled at the attempt's deadline with the timer withheld is not an open", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    const plan = dropping(false);
    void h.lane(attempt, plan);
    const observer = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(plan.receipt, WAIT, "the phone's receipt on the relay");
    h.clock.advance(attempt.deadline - h.clock.now());
    directTap.assign();
    directTap.deliverToPhone("a second frame");
    await bounded(settle(observer), WAIT, "the observer's one frame");
    const report = attempt.report;
    // what the withheld timer would do
    attempt.over();
    expect((await report).lanes.find((lane) => lane.route === "direct")?.direct).not.toBe("open");
  });

  it("Slow direct open (Sol3 M2): an honest resume ends the direct open at the proof, and no direct socket is left open", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const relay = h.lane(attempt);
    void h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(relay, WAIT, "the resume");
    expect(directTap.phone.readyState).toBe(3);
    expect(directTap.textsFrom("phone")).toEqual([]);
  });

  it.each([undefined, false] as const)("Reach without the hint (Sol4 m1), pc_online %p: two answers with no proof are two misses, and the third attempt is direct-only", async (pcOnline) => {
    const h = await setup();
    await suspended(h);
    let used: SuspensionUse = { misses: 0, recovery: false };
    for (let round = 0; round < 2; round++) {
      const attempt = h.attempt();
      const relay = h.lane(attempt, dropping(true, pcOnline));
      void h.lane(attempt, { direct: true, assigned: "manual" });
      await bounded(settle(relay), WAIT, "the relay lane's end");
      const next = after(h, await attempt.report, used);
      used = next.used;
      expect(used.misses).toBe(round + 1);
      if (round === 1) expect(next.step).toBe("direct");
    }
    const recovery = h.attempt("direct");
    await bounded(h.lane(recovery, { direct: true }), WAIT, "the direct-only resume");
    expect(recovery.gen).toBe(3);
  });

  it("Reach without the hint (Sol4 m1): with no direct candidate, the third step is the hello", async () => {
    const h = await setup();
    await suspended(h);
    let used: SuspensionUse = { misses: 0, recovery: false };
    let step = "every";
    for (let round = 0; round < 2; round++) {
      const attempt = h.attempt();
      await bounded(settle(h.lane(attempt, dropping(true))), WAIT, "the relay lane's end");
      const next = after(h, await attempt.report, used);
      used = next.used;
      step = next.step;
    }
    expect(step).toBe("hello");
  });

  it("Blackholed relay answer (Sol M2) and Handover (Sol2 M1): a relay that keeps the answer while a direct socket opens leads to one direct-only carrier, which resumes", async () => {
    const h = await setup();
    await suspended(h);
    let used: SuspensionUse = { misses: 0, recovery: false };
    // first attempt: the direct socket never opens, the relay wins the accept and keeps the answer
    const first = h.attempt();
    const accept1 = h.next("accepted");
    void h.lane(first, { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    void h.lane(first, { direct: true, assigned: "manual", named: false });
    await accept1;
    h.clock.advance(RESUME_ANSWER_MS);
    let next = after(h, await first.report, used);
    used = next.used;
    expect(next.step).toBe("every");
    // second: the direct socket opens and reads 4010, the relay keeps the answer again
    const second = h.attempt();
    const accept2 = h.next("accepted");
    void h.lane(second, { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    const direct = h.lane(second, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await accept2;
    directTap.assign();
    expect(await refusal(direct)).toBe(RESUME_STALE_GENERATION);
    h.clock.advance(RESUME_ANSWER_MS);
    next = after(h, await second.report, used);
    expect(next.step).toBe("direct");
    const before = h.resumeCarriers;
    const recovery = h.attempt("direct");
    await bounded(h.lane(recovery, { direct: true }), WAIT, "the direct-only resume");
    expect(h.resumeCarriers).toBe(before + 1);
    expect(h.taps.at(-1)!.route).toBe("direct");
    expect(recovery.gen).toBe(first.gen + 2);
    expect(h.helloCarriers).toBe(1);
  });

  it("Recovery attempt, once (Sol2 M1, Sol3 M1): a recovery attempt whose socket never opens sends no request, and the hello follows", async () => {
    const h = await setup();
    await suspended(h);
    const first = h.attempt();
    const accepted = h.next("accepted");
    void h.lane(first, { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    const direct = h.lane(first, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await accepted;
    directTap.assign();
    await bounded(settle(direct), WAIT, "the direct lane's 4010");
    h.clock.advance(RESUME_ANSWER_MS);
    const step = after(h, await first.report);
    expect(step.step).toBe("direct");
    const before = h.resumeCarriers;
    const recovery = h.attempt("direct");
    void h.lane(recovery, { direct: true, assigned: "manual", named: false });
    h.clock.advance(RESUME_ANSWER_MS);
    const final = after(h, await recovery.report, step.used);
    expect(final.step).toBe("hello");
    expect(final.used.misses).toBe(1);
    expect(h.resumeCarriers).toBe(before);
  });

  it("Window edge (Sol2 M1, E-09): a relay that keeps the answer 3 s before the PC's deadline leaves the direct-only request too late: 4011, then a fresh channel", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    // the PC loses the carrier first; the phone notices 3 s later, so its own window ends 3 s after the PC's deadline
    const pcSuspended = h.next("suspended");
    h.taps[0]!.pcGone();
    await pcSuspended;
    h.clock.advance(3_000);
    h.taps[0]!.deafPc = true;
    h.channel.suspend?.();
    const deadline = h.inspect()!.deadline!;
    h.clock.advance(deadline - 3_000 - h.clock.now());
    const attempt = h.attempt();
    const accepted = h.next("accepted");
    void h.lane(attempt, { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    const direct = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await accepted;
    directTap.assign();
    await bounded(settle(direct), WAIT, "the direct lane's 4010");
    h.clock.advance(RESUME_ANSWER_MS);
    expect(after(h, await attempt.report).step).toBe("direct");
    expect(await refusal(h.lane(h.attempt("direct"), { direct: true }))).toBe(RESUME_UNKNOWN_SESSION);
    h.channel.close();
    await h.open();
    expect(h.helloCarriers).toBe(2);
  });

  it("Copied answer (M7, m5): the PC's answer copied onto the lane it did not accept does not verify there, and the accepted lane resumes", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const accepted = h.next("accepted");
    const relay = h.lane(attempt, { setup: (tap) => { tap.hold.toPhone = true; } });
    const relayTap = h.taps.at(-1)!;
    const direct = h.lane(attempt, { direct: true, setup: (tap) => { tap.swallowTexts.toPhone = true; } });
    const directTap = h.taps.at(-1)!;
    await accepted;
    const answer = answers(relayTap)[0]!;
    directTap.deliverToPhone(answer);
    expect(await bounded(settle(direct), WAIT, "the direct lane's end")).toBeInstanceOf(Error);
    relayTap.release("toPhone");
    await bounded(relay, WAIT, "the resume on the accepted lane");
    h.print(4);
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
  });

  it.each([RESUME_STALE_GENERATION, RESUME_UNKNOWN_SESSION])("Forged refusal (M3): the relay lane answers every request with a forged %p, and the session resumes on the direct lane", async (code) => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const forged = JSON.stringify({ type: "e2ee_resume_refused", v: 1, code, reason: code === RESUME_STALE_GENERATION ? "stale_generation" : "unknown_session" });
    const relay = h.lane(attempt, { setup: (tap) => {
      tap.rule = (direction, data) => {
        if (direction !== "toPc" || typeof data !== "string") return undefined;
        tap.deliverToPhone(forged);
        return "swallow";
      };
    } });
    const direct = h.lane(attempt, { direct: true });
    expect(await refusal(relay)).toBe(code);
    await bounded(direct, WAIT, "the resume on the direct lane");
    expect(h.helloCarriers).toBe(1);
  });

  it("Ghost accept (m5): a request held back until the phone opened a fresh channel is accepted into nothing: no record, the carrier retired, the deadline kept", async () => {
    const h = await setup();
    await suspended(h);
    const deadline = h.inspect()!.deadline;
    const sent = deferred<void>();
    const held = h.lane(h.attempt(), { setup: (tap) => { tap.rule = (direction, data) => direction === "toPc" && typeof data === "string" ? (sent.resolve(), "hold") : undefined; } });
    const tap = h.taps.at(-1)!;
    await bounded(sent.promise, WAIT, "the request the relay keeps");
    h.clock.advance(RESUME_ANSWER_MS);
    await bounded(settle(held), WAIT, "the attempt's end");
    h.channel.close();
    await h.open();
    // the relay delivers the request it kept, on a carrier of its own
    const raw = h.raw();
    const accepted = h.next("accepted");
    raw.send(resumeText(tap));
    await accepted;
    expect(JSON.parse(await raw.answered).type).toBe("e2ee_resumed");
    const unresolved = h.next("unresolved");
    h.clock.advance(RESUME_CONFIRM_MS);
    await unresolved;
    expect(raw.tap.records.toPhone).toBe(0);
    expect(h.inspect()?.deadline).toBe(deadline);
    expect(h.session.suspended).toBe(true);
  });

  it("Key-proof pairing (B1): a session that paired by code is resumable on neither end, and a cut ends it as before", async () => {
    const h = await setup();
    const services = h.fixture.app.context.services;
    const paired = await bounded(openRelayChannel({ ...h.offer, code: services.devices.startPairing().code },
      { store: memoryStore(), socket: h.socket, resumable: true, clock: h.clock }), WAIT, "the pairing");
    cleanup.push(() => paired.close());
    expect(paired.resumable).toBe(false);
    expect(paired.server.features).not.toContain(E2EE_RESUME);
    expect((h.sessions.at(-1) as unknown as { resumable: boolean }).resumable).toBe(false);
  });

  it("Deliberate close: close() says GOAWAY first, and the PC ends the session instead of holding it", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    h.channel.close();
    await bounded(h.sessionClosed, WAIT, "the PC's session end");
    expect(h.events.some((event) => event.type === "suspended")).toBe(false);
    expect(h.table.size).toBe(0);
  });

  it("Deliberate close behind a full control flight (E-12): the GOAWAY waits for its turn, and still goes before the socket closes", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    const engine = h.channel.mux as unknown as { controlFlight: number; kick(): void };
    // every control byte the PC may hold unacknowledged is in flight: the GOAWAY does not fit, and the engine idles with it queued
    engine.controlFlight = MUX_FLIGHT.control;
    h.channel.close();
    await bounded(h.channel.mux.flush(), WAIT, "the phone's engine idle, its GOAWAY queued");
    expect(h.channel.mux.active).toBe(true);
    // the carrier only drains the GOAWAY: it reads down, and no new stream opens on it
    expect(h.channel.carrierOpen).toBe(false);
    expect(() => h.channel.mux.openWs({ target: "/ws", headers: [], protocols: [] })).toThrow();
    engine.controlFlight = 0;
    engine.kick();
    await bounded(h.sessionClosed, WAIT, "the PC's session end");
    expect(h.events.some((event) => event.type === "suspended")).toBe(false);
    expect(h.table.size).toBe(0);
  });

  it("Deliberate close whose GOAWAY never gets its turn (E-12): the phone's channel ends CLOSE_DRAIN_MS later, not before", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    (h.channel.mux as unknown as { controlFlight: number }).controlFlight = MUX_FLIGHT.control;
    h.channel.close();
    await bounded(h.channel.mux.flush(), WAIT, "the phone's engine idle, its GOAWAY queued");
    h.clock.advance(CLOSE_DRAIN_MS - 1);
    expect(h.channel.mux.active).toBe(true);
    h.clock.advance(1);
    expect(h.channel.mux.active).toBe(false);
    expect(h.channel.carrierOpen).toBe(false);
    expect(h.channel.resumable).toBe(false);
  });

  it("Limits: 1000 bogus requests leave the table, the session's accepted generation and its carrier as they were", async () => {
    const h = await setup();
    await suspended(h);
    const before = h.inspect();
    const request = JSON.stringify({ type: "e2ee_resume", v: 1, rid: "A".repeat(22), gen: 1, nonce: "A".repeat(43), received: "0", submitted: "0", tag: "A".repeat(43) });
    const raws = Array.from({ length: 1000 }, () => h.raw());
    for (const raw of raws) raw.send(request);
    const codes = await bounded(Promise.all(raws.map((raw) => raw.answered)), WAIT, "1000 refusals");
    expect(new Set(codes.map((text) => JSON.parse(text).code))).toEqual(new Set([RESUME_UNKNOWN_SESSION]));
    expect(h.table.size).toBe(1);
    expect(h.inspect()).toEqual(before);
  });
});

function memoryStore(): RelayDeviceStore {
  let saved: RelayDevice | undefined;
  return { get: async () => saved, update: async (_id, change) => (saved = change(saved)), list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; } };
}

describe("E-02 resume: no key and nonce pair is used twice", () => {
  it("No reuse (property): across three resumes, a lost reply, a lost confirmation, a lost proof, a repeated request and answer and a two-lane race", async () => {
    const used: string[] = [];
    const encrypt = CipherState.prototype.encryptWithAd;
    const spy = spyOn(CipherState.prototype, "encryptWithAd").mockImplementation(function (this: CipherState, ad: Uint8Array, plaintext: Uint8Array) {
      const key = (this as unknown as { k: Uint8Array | null }).k;
      if (key) used.push(`${Buffer.from(key).toString("hex")}:${this.nonce()}`);
      return encrypt.call(this, ad, plaintext);
    });
    cleanup.push(() => spy.mockRestore());
    const h = await setup();
    let n = 0;
    const round = async (resume: () => Promise<void>): Promise<void> => {
      h.print(++n);
      await h.line(n);
      await h.cut();
      await resume();
      h.print(++n);
      await h.line(n);
      h.stream.send(`c${n}`);
      await h.read(`c${n}`);
    };
    for (let i = 0; i < 3; i++) await round(async () => { await bounded(h.lane(h.attempt()), WAIT, "a plain resume"); });
    // a lost reply, then the next attempt
    await round(async () => {
      const accepted = h.next("accepted");
      const lost = h.lane(h.attempt(), { setup: (tap) => { tap.swallowTexts.toPhone = true; } });
      await accepted;
      h.clock.advance(RESUME_ANSWER_MS);
      await bounded(settle(lost), WAIT, "the lost reply's end");
      await bounded(h.lane(h.attempt()), WAIT, "the resume after a lost reply");
    });
    // a lost confirmation: the phone ratcheted, its receipt never arrived
    await round(async () => {
      const unresolved = h.next("unresolved");
      const lost = h.lane(h.attempt(), { setup: (tap) => { tap.swallow.toPc = true; tap.afterPass = (direction, data) => { if (direction === "toPhone" && typeof data === "string") queueMicrotask(() => tap.cut()); }; } });
      await unresolved;
      await bounded(settle(lost), WAIT, "the lost confirmation's end");
      await bounded(h.lane(h.attempt()), WAIT, "the resume after a lost confirmation");
    });
    // a lost proof: the PC was live and the phone never knew
    await round(async () => {
      const confirmed = h.next("confirmed");
      const lost = h.lane(h.attempt(), { setup: (tap) => { tap.swallow.toPhone = true; } });
      await confirmed;
      const again = h.next("suspended");
      h.taps.at(-1)!.cut();
      await again;
      await bounded(settle(lost), WAIT, "the lost proof's end");
      await bounded(h.lane(h.attempt()), WAIT, "the resume after a lost proof");
    });
    // a repeated request and its repeated answer
    await round(async () => {
      await bounded(h.lane(h.attempt(), { setup: (tap) => { tap.rule = (direction, data) => direction === "toPc" && typeof data === "string" ? "twice" : undefined; } }), WAIT, "the resume with a repeat");
    });
    // a two-lane race: the direct lane reads 4010
    await round(async () => {
      const attempt = h.attempt();
      const relay = h.lane(attempt);
      const direct = h.lane(attempt, { direct: true });
      await bounded(Promise.any([relay, direct]), WAIT, "the race's resume");
    });
    expect(used.length).toBeGreaterThan(20);
    expect(new Set(used).size).toBe(used.length);
    expect(h.lines).toEqual(linesUpTo(n));
  });
});

describe("E-02 resume: frames on their way at the cut", () => {
  it("Queued frames (B1): three records decrypted and not yet dispatched when the count is read each arrive once after the resume", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    const tap = h.taps.at(-1)!;
    const kept = deferred<void>();
    let held = 0;
    tap.rule = (direction, data) => {
      if (direction !== "toPhone" || typeof data === "string") return undefined;
      if (++held === 3) kept.resolve();
      return "hold";
    };
    h.print(2, 3, 4);
    await bounded(kept.promise, WAIT, "three records kept by the relay");
    // the phone's next attempt is made inside its handling of the loss, in the same task as the three records: its
    // request is built while the three still wait in the queue that dispatches them
    let lane: Promise<RelayChannel> | undefined;
    let countedBefore: bigint | undefined;
    h.onLost = () => {
      h.onLost = undefined;
      countedBefore = h.channel.resume!.adapter.received;
      lane = h.lane(h.attempt(), { assigned: "sync" });
    };
    const dispatched = h.lines.length;
    tap.flushAndCut();
    expect(h.lines.length).toBe(dispatched);
    expect(lane).toBeDefined();
    const request = JSON.parse(resumeText(h.taps.at(-1)!)) as { received: string };
    expect(BigInt(request.received)).toBe(countedBefore!);
    await bounded(lane!, WAIT, "the resume");
    h.print(5);
    await h.line(5);
    expect(h.lines).toEqual(linesUpTo(5));
  });
});

/** The terminal socket of a real pane on a mux WS stream: what the pane printed live, and its repaints, acknowledged as read. */
function terminal(stream: WsStream, paneId: string) {
  const state = { live: "", replays: 0, frames: 0 };
  const waiters = new Set<() => void>();
  stream.onMessage = (raw) => {
    const message = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)) as { type: string; pane_id?: string; data?: string; replay?: boolean; flow?: Record<string, unknown> };
    if (message.type !== "pty-data" || message.pane_id !== paneId) return;
    state.frames++;
    if (message.replay) state.replays++;
    else state.live += message.data ?? "";
    if (message.flow) stream.send(JSON.stringify({ type: "pty-ack", pane_id: paneId, ...message.flow }));
    for (const waiter of waiters) waiter();
  };
  const until = async (check: () => boolean, what: string): Promise<void> => {
    if (check()) return;
    const met = deferred<void>();
    const waiter = (): void => { if (check()) met.resolve(); };
    waiters.add(waiter);
    try { await bounded(met.promise, WAIT, what); } finally { waiters.delete(waiter); }
  };
  return {
    state, until,
    attach() { stream.send(JSON.stringify({ type: "attach", pane_id: paneId, cols: 100, rows: 30, flow_control: "ack" })); },
    /** The numbered lines the pane printed live, in the order they came. */
    numbers: () => [...state.live.matchAll(/LINE-(\d{4})-END/g)].map((match) => Number(match[1])),
  };
}

const workspaces: string[] = [];
afterEach(async () => { for (const id of workspaces.splice(0)) await herdrRpc("workspace.close", { workspace_id: id }); });

/** A pane of the isolated test herdr that runs `command`. */
async function testPane(dir: string, command: string): Promise<string> {
  const created = await herdrRpc<{ workspace: { workspace_id: string }; root_pane: { pane_id: string } }>("workspace.create", { label: "ovis-test-relay-resume", cwd: dir, focus: false });
  workspaces.push(created.workspace.workspace_id);
  await paneSendText(created.root_pane.pane_id, command);
  await paneSendKeys(created.root_pane.pane_id, ["Enter"]);
  return created.root_pane.pane_id;
}

/** Resolves once the session's engine handed its adapter a WS_DATA frame whose text holds `text`. */
function engineSent(h: Harness, text: string): Promise<void> {
  const adapter = (h.session as unknown as { adapter: { send: (bytes: Uint8Array) => Promise<void> } }).adapter;
  const send = adapter.send;
  const seen = deferred<void>();
  adapter.send = (bytes) => {
    const frame = decodeFrame(bytes);
    if (frame.type === FrameType.WS_DATA && new TextDecoder().decode(frame.payload.data).includes(text)) seen.resolve();
    return send(bytes);
  };
  return bounded(seen.promise, WAIT, `the PC sending ${text}`);
}

const line = (n: number): string => `LINE-${String(n).padStart(4, "0")}-END\n`;
/** SESSION_LIMIT of apps/host/relay/session-policy.ts. */
const SESSION_LIMIT = 32 * 1024 * 1024;

describe("E-02 resume with a real pane of the test herdr", () => {
  it("resumes a cut session on a real pane's output: no repaint, no attach after the cut, lines 1 to 8 once and in order", async () => {
    const h = await setup({ pane: true });
    const file = join(h.fixture.stateDir, "pane-lines.txt");
    writeFileSync(file, "");
    const paneId = await testPane(h.fixture.stateDir, `tail -n +1 -F ${shellQuote(file)}`);
    const core = h.fixture.app.context.services.core.socketHandlers;
    const received: string[] = [];
    const message = core.message;
    const seen = spyOn(core, "message").mockImplementation((socket, raw) => {
      received.push((JSON.parse(String(raw)) as { type: string }).type);
      return message(socket, raw);
    });
    cleanup.push(() => seen.mockRestore());
    const pane = terminal(h.stream, paneId);
    pane.attach();
    for (const n of [1, 2, 3]) appendFileSync(file, line(n));
    await pane.until(() => pane.numbers().includes(3), "line 3 at the phone");
    const tap = h.taps.at(-1)!;
    tap.hold.toPhone = true;
    const fifth = engineSent(h, "LINE-0005-END");
    for (const n of [4, 5]) appendFileSync(file, line(n));
    await fifth;
    const replays = pane.state.replays;
    const attaches = received.filter((type) => type === "attach").length;
    await h.cut();
    for (const n of [6, 7, 8]) appendFileSync(file, line(n));
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    await pane.until(() => pane.numbers().includes(8), "line 8 at the phone");
    expect(pane.numbers()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(pane.state.replays - replays).toBe(0);
    expect(received.filter((type) => type === "attach").length - attaches).toBe(0);
    expect(h.helloCarriers).toBe(1);
    expect(h.resumeCarriers).toBe(1);
  }, 20_000);

  it("Two viewers (M6): the pane never pauses for the away device, its stream is reset upstream_lost and not closed 4008, and it repaints once after the resume", async () => {
    const h = await setup({ pane: true });
    // a paced real terminal animation, as the relay socket tests use: started before anyone attaches
    const paneId = await testPane(h.fixture.stateDir, `python3 -u -c 'import sys,time,itertools
for i in itertools.count(): sys.stdout.write("\\033[H"+(str(i%10)*79+"\\n")*23); sys.stdout.flush(); time.sleep(.01)'`);
    const away = terminal(h.stream, paneId);
    away.attach();
    await away.until(() => away.state.frames > 2, "the device's first frames");
    // the local viewer: a native socket to this PC, which reads and acknowledges everything
    const local = new WebSocket(`ws://127.0.0.1:${h.fixture.app.port}/ws`);
    cleanup.push(() => local.close());
    let localFrames = 0;
    const localSeen = deferred<void>();
    local.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { type: string; pane_id?: string; flow?: Record<string, unknown> };
      if (message.type !== "pty-data" || message.pane_id !== paneId) return;
      if (++localFrames > 2) localSeen.resolve();
      if (message.flow) local.send(JSON.stringify({ type: "pty-ack", pane_id: paneId, ...message.flow }));
    };
    await bounded(new Promise<void>((resolve) => { local.onopen = () => resolve(); }), WAIT, "the local viewer's socket");
    local.send(JSON.stringify({ type: "attach", pane_id: paneId, cols: 100, rows: 30, flow_control: "ack" }));
    await bounded(localSeen.promise, WAIT, "the local viewer's frames");
    const frames: { type: number; stream: number; code?: unknown }[] = [];
    const receive = h.channel.mux.receive.bind(h.channel.mux);
    h.channel.mux.receive = (bytes) => {
      const frame = decodeFrame(bytes);
      if (frame.type === FrameType.RESET || frame.type === FrameType.WS_CLOSE) frames.push({ type: frame.type, stream: frame.stream_id, code: "code" in (frame.payload as object) ? (frame.payload as { code: unknown }).code : undefined });
      receive(bytes);
    };
    let gap = false;
    let pauses = 0;
    for (const kind of [PtySession, CoreAttachSession, MirrorSession]) {
      const pause = kind.prototype.pause;
      const spy = spyOn(kind.prototype, "pause").mockImplementation(function (this: never) { if (gap) pauses++; return pause.call(this); });
      cleanup.push(() => spy.mockRestore());
    }
    // what the core asks of the away device's socket when it stops it
    const stalled = deferred<number>();
    const close = VirtualSocket.prototype.close;
    const closes = spyOn(VirtualSocket.prototype, "close").mockImplementation(function (this: VirtualSocket, code?: number, reason?: string) {
      if (this.data.away && code !== undefined) stalled.resolve(code);
      return close.call(this, code, reason);
    });
    cleanup.push(() => closes.mockRestore());
    const closed = deferred<number>();
    h.stream.onClose = ({ code }) => closed.resolve(code);
    const replaysAtCut = away.state.replays;
    gap = true;
    await h.cut();
    // the core's own stall bound, on the real clock: the time is the behaviour here
    expect(await bounded(stalled.promise, 20_000, "the away device's socket stopped by the core")).toBe(4008);
    expect(pauses).toBe(0);
    expect(h.session.bufferedBytes).toBeLessThan(SESSION_LIMIT);
    const before = localFrames;
    await bounded(new Promise<void>((resolve) => { const check = local.onmessage; local.onmessage = (event) => { check?.call(local, event); if (localFrames > before + 2) resolve(); }; }), WAIT, "the local viewer still reading");
    gap = false;
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    expect(await bounded(closed.promise, WAIT, "the away device's terminal stream ending")).toBe(1006);
    const ended = frames.filter((frame) => frame.stream === h.stream.id);
    expect(ended).toEqual([{ type: FrameType.RESET, stream: h.stream.id!, code: "upstream_lost" }]);
    // the device's terminal socket reads a lost connection: it opens again and attaches, and that is its one repaint
    const again = h.channel.mux.openWs({ target: "/ws", headers: [], protocols: [] });
    const reattached = terminal(again, paneId);
    const accepted = deferred<void>();
    again.onAccept = () => accepted.resolve();
    await bounded(accepted.promise, WAIT, "the new terminal stream");
    reattached.attach();
    await reattached.until(() => reattached.state.frames > 2, "the reattached pane's frames");
    // after the resume: no repaint on the stream that was away, and exactly one on the one it opened again
    expect(away.state.replays).toBe(replaysAtCut);
    expect(reattached.state.replays).toBe(1);
  }, 40_000);
});

describe("E-02 resume: the typing lease of a suspended session (#7)", () => {
  it("ends every lease of the session's sockets when its carrier goes, keeps the pane from others until the holder's own word, and the same socket resumed needs a fresh grant (r3)", async () => {
    // the PC's own core serves the stream's /ws: its socket is the lease holder
    const h = await setup({ pane: true });
    // the server's socket on the stream exists once it sent its first frame (its features)
    const spoke = deferred<void>();
    h.stream.onMessage = () => spoke.resolve();
    await bounded(spoke.promise, WAIT, "the server's first frame on the stream");
    const sockets = [...(h.session as unknown as { sockets: Map<unknown, VirtualSocket | undefined> }).sockets.values()].filter((socket): socket is VirtualSocket => socket !== undefined);
    expect(sockets.length).toBeGreaterThan(0);
    const connection = sockets[0]!.data.connectionId;
    const told: LeaseServerFrame[] = [];
    try {
      typingLeases.request("relay-pane", connection, (frame) => told.push(frame));
      const grant = told.at(-1) as { type: string; seq: number };
      expect(grant.type).toBe("lease-grant");
      await h.cut();
      expect(told.at(-1)).toEqual({ type: "lease-end", pane_id: "relay-pane", seq: grant.seq, reason: "ended" });
      // the device may still be drawing on its grant: no other writer until it says it stopped or the grant ran out
      expect(typingLeases.opens("relay-pane", { kind: "ovis", source: "http" })).toBe(false);
      await bounded(h.lane(h.attempt()), WAIT, "the resume");
      expect(sockets[0]!.data.connectionId).toBe(connection);
      // resumed, it is no holder: asking again is refused while the old grant may still be live
      typingLeases.request("relay-pane", connection, (frame) => told.push(frame));
      expect(told.at(-1)).toMatchObject({ type: "lease-end", reason: "refused" });
      // the device's own release of the old grant is the proof: the pane is open, and a new grant has a new number
      typingLeases.release("relay-pane", connection, grant.seq);
      expect(typingLeases.opens("relay-pane", { kind: "ovis", source: "http" })).toBe(true);
      typingLeases.request("relay-pane", connection, (frame) => told.push(frame));
      expect(told.at(-1)).toMatchObject({ type: "lease-grant" });
      expect((told.at(-1) as { seq: number }).seq).toBeGreaterThan(grant.seq);
    } finally {
      typingLeases.leave(connection);
    }
  });
});

const ping = (): Uint8Array => encodeFrame({ type: FrameType.PING, flags: 0, stream_id: 0, payload: 7n });

describe("E-02 resume: the Sol code review's findings", () => {
  it("M1 rekey after resume: a resumed carrier rekeys at the interval both ends selected, from its first record, on both ends", async () => {
    const h = await setup({ rekeyEvery: 64 });
    let n = 0;
    const exchange = async (count: number): Promise<void> => {
      for (let i = 0; i < count; i++) { h.print(++n); h.stream.send(`c${n}`); }
      await h.line(n);
      await h.read(`c${n}`);
      await h.quiet();
    };
    await exchange(80);
    await h.cut();
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    await exchange(150);
    const phone = h.channel.epochs!();
    const pc = (h.session as unknown as { carrier: { epochs(): { send: number; receive: number } } }).carrier.epochs();
    expect(phone.send).toBeGreaterThanOrEqual(2);
    expect(phone.receive).toBeGreaterThanOrEqual(2);
    expect(pc).toEqual({ send: phone.receive, receive: phone.send });
    expect(h.lines).toEqual(linesUpTo(n));
  });

  it("M3 stale socket: a late over-cap close of the relay socket the session left does not end the session that resumed on a direct carrier", async () => {
    const h = await setup();
    await suspended(h);
    await bounded(h.lane(h.attempt(), { direct: true }), WAIT, "the direct resume");
    h.taps[0]!.phone.onclose?.(new CloseEvent("close", { code: 4430, reason: "" }));
    h.taps[0]!.phone.onerror?.(new Event("error"));
    h.print(4);
    await h.line(4);
    expect(h.channel.carrierOpen).toBe(true);
    expect(h.lines).toEqual(linesUpTo(4));
  });

  it.each([false, true])("M4 late request: an `assigned` read at the attempt's deadline sends no request (direct %p), and the PC keeps its carrier", async (direct) => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    // the phone noticed the loss first: the PC still holds its confirmed carrier
    h.taps[0]!.deafPc = true;
    h.channel.suspend?.();
    const attempt = h.attempt();
    withhold(h.clock, attempt.deadline);
    const lane = h.lane(attempt, { direct, assigned: "manual" });
    const tap = h.taps.at(-1)!;
    h.clock.advance(attempt.deadline - h.clock.now());
    tap.assign();
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(tap.textsFrom("phone")).toEqual([]);
    expect(h.inspect()).toMatchObject({ accepted: 0, carrier: { gen: 0, confirmed: true } });
  });

  it("M5 error only: a provisional carrier that sees an error and no close is closed with its keys, and the attempt is a miss", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const confirmed = h.next("confirmed");
    const lane = h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPhone = true; } });
    await confirmed;
    const tap = h.taps.at(-1)!;
    const keys = keysInUse(attempt.taken!.keys);
    expect(keys).toHaveLength(2);
    tap.phone.onerror?.(new Event("error"));
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(tap.phone.readyState).toBe(3);
    expect((await attempt.report).proven).toBe(false);
    expect(zero(keys)).toBe(true);
  });

  it("M5 error only: an observer that sees an error and no close is closed", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const plan = dropping(false);
    void h.lane(attempt, plan);
    const observer = h.lane(attempt, { direct: true, assigned: "manual" });
    const directTap = h.taps.at(-1)!;
    await bounded(plan.receipt, WAIT, "the phone's receipt on the relay");
    directTap.phone.onerror?.(new Event("error"));
    await bounded(settle(observer), WAIT, "the observer's end");
    expect(directTap.phone.readyState).toBe(3);
  });

  it("m1 proof type: a first record from the PC that is not RECEIVED proves nothing, and the phone sends nothing more", async () => {
    const h = await setup();
    await suspended(h);
    h.stream.send("k1");
    (h.session as unknown as { adapter: { ownReceipt: () => Uint8Array } }).adapter.ownReceipt = ping;
    const confirmed = h.next("confirmed");
    const lane = h.lane(h.attempt());
    await confirmed;
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(h.taps.at(-1)!.records.toPc).toBe(1);
    expect(h.pcRead).not.toContain("k1");
  });

  it("m1 receipt type: a first record from the phone that is not RECEIVED confirms nothing on the PC", async () => {
    const h = await setup();
    await suspended(h);
    h.channel.resume!.adapter.ownReceipt = ping;
    const unresolved = h.next("unresolved");
    void h.lane(h.attempt());
    await unresolved;
    expect(h.events.some((event) => event.type === "confirmed")).toBe(false);
    expect(h.taps.at(-1)!.records.toPhone).toBe(0);
  });

  it("m2 revocation: revoking a device live on a resumed carrier still delivers its SESSION_ERROR, with no new suspension", async () => {
    const h = await setup();
    await suspended(h);
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    const told = deferred<string>();
    const receive = h.channel.mux.receive.bind(h.channel.mux);
    h.channel.mux.receive = (bytes) => {
      const frame = decodeFrame(bytes);
      if (frame.type === FrameType.SESSION_ERROR) told.resolve(frame.payload.code);
      receive(bytes);
    };
    const suspensions = h.events.filter((event) => event.type === "suspended").length;
    h.fixture.app.context.services.devices.revoke(h.device.id);
    expect(await bounded(told.promise, WAIT, "the policy close")).toBe("auth_revoked");
    expect(h.events.filter((event) => event.type === "suspended")).toHaveLength(suspensions);
    expect(h.table.size).toBe(0);
  });

  it("m3 named evidence: a direct socket the app named reads failed when it fails, though it reads CLOSED by the time its close is handled", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const relay = h.lane(attempt, dropping(true));
    void h.lane(attempt, { direct: true, assigned: "manual", named: false });
    const directTap = h.taps.at(-1)!;
    directTap.reportsNamed = true;
    directTap.cut();
    await bounded(settle(relay), WAIT, "the relay lane's end");
    expect((await attempt.report).lanes.find((lane) => lane.route === "direct")?.direct).toBe("failed");
  });

  it("m3 lane: a relay lane ends with its attempt, and leaves no socket open", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const before = h.taps.length;
    const lane = h.lane(attempt, { assigned: "manual", relay: SEOUL_RELAY });
    const opened = h.taps.slice(before);
    expect(opened).toHaveLength(1);
    h.clock.advance(attempt.deadline - h.clock.now());
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(opened.map((tap) => tap.phone.readyState)).toEqual([3]);
  });

  it("Replay (Sol m3, invariant 2): a request with a forged tag at a generation already accepted gets 4011, never 4010", async () => {
    const h = await setup();
    await suspended(h);
    const accepted = h.next("accepted");
    void h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const genuine = parseResumeRequest(resumeText(h.taps.at(-1)!))!;
    const tag = genuine.tag.slice();
    tag[0]! ^= 1;
    const forged = encodeResumeRequest({ ...genuine, tag });
    // a well-formed request: only its MAC is wrong, so the 4011 can only come from the tag check
    expect(parseResumeRequest(forged)).not.toBeNull();
    const raw = h.raw();
    raw.send(forged);
    expect(JSON.parse(await raw.answered).code).toBe(RESUME_UNKNOWN_SESSION);
    expect(h.inspect()?.accepted).toBe(1);
  });
});

/** The PC's accepted resume of the session's latest accept, as the candidates keep it. */
/** The accepted resume of the carrier attached to the first entry: the table holds it, confirmed or not (the candidates hand a confirmed one off). */
function acceptedOf(h: Harness): { keys: ResumeTrafficKeys } {
  const entries = (h.table as unknown as { entries: Map<string, { carrier?: { resume?: { keys: ResumeTrafficKeys } } }> }).entries;
  return [...entries.values()][0]!.carrier!.resume!;
}

describe("E-02 resume: the second Sol code review's findings", () => {
  it("H1 epoch-0 keys: the PC's key handle is spent once its keyed channel holds the keys, and every installed key reads zero after a rekey", async () => {
    const h = await setup({ rekeyEvery: 64 });
    await suspended(h);
    const installed: Uint8Array[] = [];
    const initialize = CipherState.prototype.initializeKey;
    const spy = spyOn(CipherState.prototype, "initializeKey").mockImplementation(function (this: CipherState, key: Uint8Array | null, nonce?: bigint) {
      if (key) installed.push(key);
      return initialize.call(this, key, nonce);
    });
    cleanup.push(() => spy.mockRestore());
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt());
    await accepted;
    // the handle gave its keys to the channel's cipher states, the one holder: it can open nothing again
    expect(() => acceptedOf(h).keys.open(h.taps.at(-1)!.pc, { role: "daemon", binaryCiphertext: true })).toThrow("resume keys already installed or wiped");
    await bounded(lane, WAIT, "the resume");
    expect(installed).toHaveLength(4);
    let n = 3;
    for (let i = 0; i < 80; i++) { h.print(++n); h.stream.send(`c${n}`); }
    await h.line(n);
    await h.read(`c${n}`);
    await h.quiet();
    // each cipher state replaced its first key at the boundary and zeroed it, on both ends and in both directions
    expect(installed.every((key) => key.every((byte) => byte === 0))).toBe(true);
  });

  it("H2 policy close: revoking a device live on a resumed carrier, its terminal socket's 1008 is answered and the SESSION_ERROR follows, with no time passing", async () => {
    const h = await setup({ pane: true });
    await h.cut();
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    const closed = deferred<number>();
    h.stream.onClose = ({ code }) => closed.resolve(code);
    const told = deferred<string>();
    const receive = h.channel.mux.receive.bind(h.channel.mux);
    h.channel.mux.receive = (bytes) => {
      const frame = decodeFrame(bytes);
      if (frame.type === FrameType.SESSION_ERROR) told.resolve(frame.payload.code);
      receive(bytes);
    };
    const suspensions = h.events.filter((event) => event.type === "suspended").length;
    h.fixture.app.context.services.devices.revoke(h.device.id);
    expect(await bounded(closed.promise, WAIT, "the terminal socket's policy close")).toBe(1008);
    // the core waits for the phone's answer to its close before the session error: only the carrier still reading gives it
    expect(await bounded(told.promise, WAIT, "the session error after the close exchange")).toBe("auth_revoked");
    expect(h.events.filter((event) => event.type === "suspended")).toHaveLength(suspensions);
    expect(h.table.size).toBe(0);
  });

  it("H3 lane owned by its attempt: a direct lane's answer closes the losing relay lane's socket at once, while the direct carrier is still provisional", async () => {
    const h = await setup();
    await suspended(h);
    const attempt = h.attempt();
    const before = h.taps.length;
    void h.lane(attempt, { assigned: "manual", relay: SEOUL_RELAY });
    const relayTaps = h.taps.slice(before);
    expect(relayTaps).toHaveLength(1);
    const confirmed = h.next("confirmed");
    void h.lane(attempt, { direct: true, setup: (tap) => { tap.holdRecords.toPhone = true; } });
    await confirmed;
    expect(attempt.phase).toBe("provisional");
    expect(relayTaps.map((tap) => tap.phone.readyState)).toEqual([3]);
  });

  it("The caller's signal on the attempt's only lane (E-12): an abort after the lane took its place settles it as aborted, not as a missed resume", async () => {
    const h = await setup();
    await suspended(h);
    const aborted = new AbortController();
    const lane = h.lane(h.attempt(), { assigned: "manual", signal: aborted.signal });
    aborted.abort();
    const error = await bounded(settle(lane), WAIT, "the lane's end");
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
    expect(h.taps.at(-1)!.phone.readyState).toBe(3);
  });

  it("H3 lane and the caller's signal: a lane whose caller already aborted opens no relay socket", async () => {
    const h = await setup();
    await suspended(h);
    const before = h.taps.length;
    const aborted = new AbortController();
    aborted.abort();
    const lane = h.lane(h.attempt(), { relay: SEOUL_RELAY, signal: aborted.signal });
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(h.taps.length).toBe(before);
    h.plans.length = 0;
  });

  it.each([[0, "resumes with every frame"], [1, "is not resumable, and a fresh channel opens"]] as const)(
    "H4 cap and fallback: %p frame(s) past RESUME_MAX_FRAMES held at the cut, the session %s", async (over) => {
      const h = await setup();
      h.print(1);
      await h.line(1);
      // everything settled, the phone's receipts and the PC's answers to them, and only then the phone's frame bucket
      // full again: a resume at the cap spends all of it (its own acknowledgement, the proof and every frame sent again)
      await h.quiet();
      h.clock.advance(3_000);
      await h.quiet();
      const adapter = (h.session as unknown as { adapter: { kept: number; resumable: boolean } }).adapter;
      expect(adapter.kept).toBe(0);
      h.taps.at(-1)!.hold.toPhone = true;
      const count = RESUME_MAX_FRAMES + over;
      for (let n = 2; n <= count + 1; n++) h.print(n);
      await h.quiet();
      if (over === 0) {
        expect(adapter.kept).toBe(count);
        expect(adapter.resumable).toBe(true);
        await h.cut();
        await bounded(h.lane(h.attempt()), WAIT, "the resume at the cap");
        await h.line(count + 1);
        expect(h.lines).toEqual(linesUpTo(count + 1));
        return;
      }
      // past the cap the copies are gone, and so is the session's place in the resume table
      expect(adapter.resumable).toBe(false);
      expect(h.table.size).toBe(0);
      h.taps.at(-1)!.cut();
      await bounded(h.sessionClosed, WAIT, "the session's end at the carrier's loss");
      expect(await refusal(h.lane(h.attempt()))).toBe(RESUME_UNKNOWN_SESSION);
      h.channel.close();
      await h.open();
      expect(h.helloCarriers).toBe(2);
    }, 30_000);
});

it("H3 reentrant close: an observer the app named, closed by the end of its attempt with its close callback inside close(), reads dialled, not failed", async () => {
  const h = await setup();
  await suspended(h);
  const attempt = h.attempt();
  const relay = h.lane(attempt, dropping(true));
  void h.lane(attempt, { direct: true, assigned: "manual", named: false, setup: (tap) => { tap.reportsNamed = true; tap.syncClose = true; } });
  await bounded(settle(relay), WAIT, "the relay lane's end");
  expect((await attempt.report).lanes.find((lane) => lane.route === "direct")?.direct).toBe("dialled");
});

it("H4 after a resume: past the cap on a resumed carrier, that carrier's loss ends the session, and a resume gets 4011", async () => {
  const h = await setup();
  await suspended(h);
  await bounded(h.lane(h.attempt()), WAIT, "the first resume");
  await h.quiet();
  h.clock.advance(3_000);
  await h.quiet();
  h.taps.at(-1)!.hold.toPhone = true;
  for (let n = 4; n <= RESUME_MAX_FRAMES + 4; n++) h.print(n);
  await h.quiet();
  expect(h.table.size).toBe(0);
  h.taps.at(-1)!.cut();
  await bounded(h.sessionClosed, WAIT, "the session's end at its resumed carrier's loss");
  expect(await refusal(h.lane(h.attempt()))).toBe(RESUME_UNKNOWN_SESSION);
}, 30_000);

/**
 * Lines 1 at the phone, then 8191 frames from the phone held by the network: past the cap, so the phone retires its
 * resume session while its first carrier stays the live one. Returns the secret it held and the carrier's tap.
 */
async function overflowPhone(h: Harness): Promise<{ secret: Uint8Array; tap: Tap }> {
  h.print(1);
  await h.line(1);
  await h.quiet();
  // the PC's frame bucket full: it takes the whole held flight at once, 8191 frames and the phone's receipt
  h.clock.advance(3_000);
  await h.quiet();
  const secret = phoneSecret(h);
  const tap = h.taps.at(-1)!;
  tap.holdRecords.toPc = true;
  for (let n = 1; n <= RESUME_MAX_FRAMES + 1; n++) h.stream.send(`c${n}`);
  await bounded(h.channel.mux.flush(), WAIT, "the phone's sends");
  return { secret, tap };
}

/** The phone's resume secret as it stands: the array a later wipe must zero. */
function phoneSecret(h: Harness): Uint8Array {
  return (h.channel.resume!.keys as unknown as { held: { secret: Uint8Array } }).held.secret;
}

describe("E-02 resume: the third Sol code review's findings", () => {
  it.each(["first", "resumed"] as const)("1 deliberate close: the %s carrier lost while the GOAWAY drains ends the channel, never a suspension", async (carrier) => {
    const h = await setup();
    if (carrier === "resumed") {
      await suspended(h);
      await bounded(h.lane(h.attempt()), WAIT, "the resume");
    } else {
      h.print(1);
      await h.line(1);
    }
    await h.quiet();
    const secret = phoneSecret(h);
    const tap = h.taps.at(-1)!;
    // the GOAWAY never leaves: the network goes in the very send that carries it
    tap.rule = (direction, data) => {
      if (direction !== "toPc" || typeof data === "string") return undefined;
      tap.cutNow();
      return "swallow";
    };
    const lost = h.lost.length;
    h.channel.close();
    await bounded(h.channel.mux.flush(), WAIT, "the phone's engine ending");
    expect(h.lost.length).toBe(lost);
    expect(h.channel.mux.active).toBe(false);
    expect(h.channel.resumable).toBe(false);
    expect(secret.every((byte) => byte === 0)).toBe(true);
  });

  it.each([false, true])("2 the caller's signal: a lane whose caller already aborted opens no socket (direct %p)", async (direct) => {
    const h = await setup();
    await suspended(h);
    const before = h.taps.length;
    const aborted = new AbortController();
    aborted.abort();
    const lane = h.lane(h.attempt(), { direct, signal: aborted.signal });
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(h.taps.length).toBe(before);
    h.plans.length = 0;
  });

  it.each([false, true])("2 the caller's signal: a lane aborted while it waits for its `assigned` signs and sends nothing (direct %p), and the PC keeps its carrier", async (direct) => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    h.taps[0]!.deafPc = true;
    h.channel.suspend?.();
    const cancel = new AbortController();
    const lane = h.lane(h.attempt(), { direct, assigned: "manual", signal: cancel.signal });
    const tap = h.taps.at(-1)!;
    cancel.abort();
    tap.assignNow();
    expect(await bounded(settle(lane), WAIT, "the lane's end")).toBeInstanceOf(Error);
    expect(tap.textsFrom("phone")).toEqual([]);
    expect(tap.phone.readyState).toBe(3);
    expect(h.inspect()).toMatchObject({ accepted: 0, carrier: { gen: 0, confirmed: true } });
  });

  it("3 client overflow: past the cap on the phone, its resume secret is zeroed and it no longer says resumable, and its carrier carries on", async () => {
    const h = await setup();
    const overflowSecret = await overflowPhone(h);
    const { secret, tap } = overflowSecret;
    expect(h.channel.resumable).toBe(false);
    expect(h.channel.resume).toBeUndefined();
    expect(secret.every((byte) => byte === 0)).toBe(true);
    await releaseInHalves(h, tap);
    expect(h.channel.carrierOpen).toBe(true);
    expect(h.session.mux.active).toBe(true);
    // the PC still reaches the phone on the same first carrier and the same stream
    h.print(2);
    await h.line(2);
    // a cut, with no write of the phone's to notice it: the channel ends at once, and is never held
    const lost = h.lost.length;
    tap.cut();
    await bounded(h.channel.mux.flush(), WAIT, "the phone's engine ending at the cut");
    expect(h.channel.mux.active).toBe(false);
    expect(h.lost.length).toBe(lost);
    expect(h.channel.carrierOpen).toBe(false);
  }, 30_000);
});

it("3 client overflow, then a deliberate close: the retired but healthy carrier still says GOAWAY, and the PC does not hold the session", async () => {
  const h = await setup();
  const { tap } = await overflowPhone(h);
  await releaseInHalves(h, tap);
  expect(h.table.size).toBe(1);
  h.channel.close();
  await bounded(h.sessionClosed, WAIT, "the PC's session end");
  expect(h.events.some((event) => event.type === "suspended")).toBe(false);
  expect(h.table.size).toBe(0);
}, 30_000);

/**
 * Lets the phone's held flight reach the PC in two halves, with a second of the PC's frame bucket refilled between
 * them: the flight and the receipts the phone sent while it was held (one for each batch the PC sent it) are more
 * than one burst. The hold stays on until the last release, so the newer records queue behind the held ones, in order.
 */
async function releaseInHalves(h: Harness, tap: Tap): Promise<void> {
  tap.releaseFirst("toPc", Math.ceil(tap.kept.toPc.length / 2));
  await h.read(`c${Math.floor(RESUME_MAX_FRAMES / 2)}`);
  h.clock.advance(1_000);
  tap.release("toPc");
  await h.read(`c${RESUME_MAX_FRAMES + 1}`);
}

/** What is left of an engine's receive allowance now: whole frames it would take at this instant. */
function allowance(engine: unknown): number {
  const bucket = (engine as { frameBucket: { ready(now: number): boolean; tokens: number }; options: { clock: { now(): number } } });
  bucket.frameBucket.ready(bucket.options.clock.now());
  return Math.floor(bucket.frameBucket.tokens);
}

/**
 * Leaves `left` frames of an engine's receive allowance at this instant, as a busy peer would have: spent by traffic at
 * a standing clock, the acknowledgements would spend the other side's allowance as well, so the test sets it.
 */
function spend(engine: unknown, left: number): void {
  allowance(engine);
  (engine as { frameBucket: { tokens: number } }).frameBucket.tokens = left;
}

describe("E-02 resume: Sol's final sign-off, the receive allowance at a resume", () => {
  // the receiver has 50 frames of its allowance left, a flight of 6000 frames is held at the cut (all of it on the wire:
  // the engine's byte flight takes it, so nothing waits in a stream queue to go out live after the resume), and no time
  // passes at all while the session is held: only the grant the authenticated counts name lets the proof and the replay in
  const HELD = 6_000;
  const LEFT = 50;

  it("a busy phone with a spent allowance takes a timely proof and a full flight after a near-zero gap: the session stays live, each line once and in order", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    h.taps.at(-1)!.hold.toPhone = true;
    for (let n = 2; n <= HELD + 1; n++) h.print(n);
    await h.quiet();
    expect((h.session as unknown as { adapter: { kept: number } }).adapter.kept).toBe(HELD);
    spend(h.channel.mux, LEFT);
    await h.cut();
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    await h.line(HELD + 1);
    expect(h.channel.mux.active).toBe(true);
    expect(h.lines).toEqual(linesUpTo(HELD + 1));
    h.print(HELD + 2);
    await h.line(HELD + 2);
  }, 30_000);

  it("a busy PC with a spent allowance takes a timely receipt and a full flight after a near-zero gap: the session stays live, each message once and in order", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    h.taps.at(-1)!.hold.toPc = true;
    for (let n = 1; n <= HELD; n++) h.stream.send(`c${n}`);
    await bounded(h.channel.mux.flush(), WAIT, "the phone's sends");
    expect(h.channel.resume!.adapter.kept).toBe(HELD);
    spend(h.session.mux, LEFT);
    await h.cut();
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    await h.read(`c${HELD}`);
    expect(h.session.mux.active).toBe(true);
    expect(h.pcRead.filter((text) => text.startsWith("c"))).toEqual(Array.from({ length: HELD }, (_, i) => `c${i + 1}`));
    h.stream.send("after");
    await h.read("after");
  }, 30_000);

  it("a phone that sends more than the authenticated replay right after the resume is failed by the normal limit, resource_exhausted", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    h.taps.at(-1)!.hold.toPc = true;
    for (let n = 1; n <= 300; n++) h.stream.send(`c${n}`);
    await bounded(h.channel.mux.flush(), WAIT, "the phone's sends");
    spend(h.session.mux, LEFT);
    await h.cut();
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    await h.read("c300");
    // the replay used its grant; the 50 frames the PC had left are all there is for what comes after it
    const failed = deferred<string>();
    const fail = h.session.mux.fail.bind(h.session.mux);
    h.session.mux.fail = (code, ...rest) => { failed.resolve(code); fail(code, ...rest); };
    for (let n = 1; n <= LEFT + 100; n++) h.stream.send(`f${n}`);
    expect(await bounded(failed.promise, WAIT, "the PC's engine failing what came after the replay")).toBe("resource_exhausted");
  }, 30_000);
});

it("a phone that floods duplicate RECEIVED frames is failed by the normal limit: a receipt that acknowledges nothing new is charged", async () => {
  const h = await setup();
  h.print(1);
  await h.line(1);
  await h.quiet();
  const failed = deferred<string>();
  const fail = h.session.mux.fail.bind(h.session.mux);
  h.session.mux.fail = (code, ...rest) => { failed.resolve(code); fail(code, ...rest); };
  // a receipt for nothing, again and again, a burst and more of them at one instant, each as a decrypted record of the
  // carrier reaches the session (the phone's own engine would not put so many on the wire)
  const duplicate = encodeFrame({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: 0n });
  for (let n = 0; n <= 8_192 && h.session.mux.active; n++) h.session.receive(duplicate.slice().buffer);
  expect(await bounded(failed.promise, WAIT, "the PC's engine failing the duplicate receipts")).toBe("resource_exhausted");
}, 30_000);

/** The key arrays of a keyed channel's two cipher states now: a cleared state zeroed them. */
function ciphersOf(channel: unknown): Uint8Array[] {
  const states = channel as { sender: { k: Uint8Array | null }; receiver: { k: Uint8Array | null } };
  return [states.sender.k, states.receiver.k].filter((key): key is Uint8Array => key !== null);
}

/** The PC's keyed channel of the carrier attached to the first entry of the table. */
function pcCarrierChannel(h: Harness): unknown {
  const entries = (h.table as unknown as { entries: Map<string, { carrier?: { channel: unknown } }> }).entries;
  return [...entries.values()][0]!.carrier!.channel;
}

/** What `read` returns inside the first call of `close` on `target`, which still closes as before; undefined until then. */
function atFirstCall<T>(target: object, method: string, read: () => T): () => T | undefined {
  let seen: { value: T } | undefined;
  const holder = target as Record<string, (...args: unknown[]) => unknown>;
  const original = holder[method]!;
  holder[method] = function (this: unknown, ...args: unknown[]) {
    seen ??= { value: read() };
    return original.apply(this, args);
  };
  return () => seen?.value;
}

/** Resolves when `adapter` parks a send: the engine's next frame waits for a carrier. */
function parked(adapter: unknown): Promise<void> {
  const seen = deferred<void>();
  const holder = adapter as { park(): Promise<void> };
  const park = holder.park.bind(adapter);
  holder.park = () => { seen.resolve(); return park(); };
  return bounded(seen.promise, WAIT, "a send parked while no carrier is live");
}

// the session's suite is whatever its first handshake negotiated: each case holds on the hybrid suite 2 as on suite 1
for (const suite of [1, 2] as const) describe(`E-02 resume: Sol's final whole-PR sign-off, wipe before any external call (suite ${suite})`, () => {
  it("Service stop: a confirmed resumed session is out of the table and its secrets and its carrier's cipher states read zero inside the carrier's first close", async () => {
    const h = await setup({ suite });
    await suspended(h);
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    await h.quiet();
    const secrets = secretsOf(h.session);
    const ciphers = ciphersOf(pcCarrierChannel(h));
    expect(secrets.length).toBeGreaterThan(0);
    expect(ciphers).toHaveLength(2);
    const seen = atFirstCall(h.taps.at(-1)!.pc, "close", () => ({ table: h.table.size, secrets: zero(secrets), ciphers: zero(ciphers) }));
    h.table.endAll();
    expect(seen()).toEqual({ table: 0, secrets: true, ciphers: true });
  });

  it("Expiry: a session whose deadline comes with an unconfirmed carrier is out of the table, and its secrets, its accepted keys and the carrier's cipher states read zero inside the carrier's first close", async () => {
    const h = await setup({ suite });
    await suspended(h);
    h.clock.advance(RESUME_WINDOW_MS - 1);
    const accepted = h.next("accepted");
    // the phone's receipt never reaches the PC: its carrier stays unconfirmed
    void h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const secrets = secretsOf(h.session);
    const ciphers = ciphersOf(pcCarrierChannel(h));
    expect(ciphers).toHaveLength(2);
    const seen = atFirstCall(h.taps.at(-1)!.pc, "close", () => ({ table: h.table.size, secrets: zero(secrets), ciphers: zero(ciphers) }));
    const ended = h.next("ended");
    h.clock.advance(1);
    expect((await ended).why).toBe("deadline");
    expect(seen()).toEqual({ table: 0, secrets: true, ciphers: true });
  });

  it("Engine fatal error: a failure the PC's engine makes itself zeroes the resume secrets and empties the table before any stream's cleanup or the carrier's close", async () => {
    const h = await setup({ suite });
    h.print(1);
    await h.line(1);
    await h.quiet();
    const secrets = secretsOf(h.session);
    expect(secrets.length).toBeGreaterThan(0);
    const first: { value?: { at: string; table: number; secrets: boolean } } = {};
    const capture = (at: string) => () => { first.value ??= { at, table: h.table.size, secrets: zero(secrets) }; };
    for (const stream of (h.session.mux as unknown as { streams: Set<{ onDispose?: (...args: unknown[]) => unknown }> }).streams) {
      const dispose = stream.onDispose;
      const seen = capture("stream cleanup");
      stream.onDispose = (...args) => { seen(); return dispose?.(...args); };
    }
    atFirstCall(h.taps.at(-1)!.pc, "close", capture("carrier close"));
    const failed = deferred<string>();
    const fail = h.session.mux.fail.bind(h.session.mux);
    h.session.mux.fail = (code, ...rest) => { failed.resolve(code); fail(code, ...rest); };
    // receipts that acknowledge nothing, a burst and more at one instant: the engine fails the session on its own
    const duplicate = encodeFrame({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: 0n });
    for (let n = 0; n <= 8_192 && h.session.mux.active; n++) h.session.receive(duplicate.slice().buffer);
    expect(await bounded(failed.promise, WAIT, "the PC's engine failing")).toBe("resource_exhausted");
    expect(first.value).toEqual({ at: "stream cleanup", table: 0, secrets: true });
  });

  it("Client close during a pending resume: the session secret, its MAC keys and the provisional carrier's keys read zero inside the lane socket's first close and the attempt's first hook", async () => {
    const h = await setup({ suite });
    await suspended(h);
    const attempt = h.attempt();
    const confirmed = h.next("confirmed");
    // the PC's proof never reaches the phone: its carrier stays provisional
    void h.lane(attempt, { setup: (tap) => { tap.holdRecords.toPhone = true; } });
    await confirmed;
    expect(attempt.phase).toBe("provisional");
    const held = (h.channel.resume!.keys as unknown as { held: { secret: Uint8Array; macs: { request: Uint8Array; answer: Uint8Array } } }).held;
    const secrets = [held.secret, held.macs.request, held.macs.answer, ...keysInUse(attempt.taken!.keys)];
    expect(secrets).toHaveLength(5);
    const read = () => zero(secrets);
    const socketClose = atFirstCall(h.taps.at(-1)!.phone, "close", read);
    let hook: boolean | undefined;
    attempt.onOver(() => { hook ??= read(); });
    h.channel.close();
    expect(socketClose()).toBe(true);
    expect(hook).toBe(true);
  });

  it.each(["parser", "size guard"] as const)("Protected input the %s refuses on a resumed carrier: the carrier's cipher states read zero inside the real socket's close", async (by) => {
    const h = await setup({ suite });
    await suspended(h);
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    await h.quiet();
    const tap = h.taps.at(-1)!;
    const ciphers = ciphersOf(pcCarrierChannel(h));
    expect(ciphers).toHaveLength(2);
    const seen = atFirstCall(tap.pc, "close", () => zero(ciphers));
    const closed = deferred<void>();
    const close = tap.pc.close;
    tap.pc.close = (...args) => { closed.resolve(); return close(...args); };
    // a record no key made, or a record larger than any frame may be
    const bytes = by === "parser" ? new Uint8Array(64).fill(7) : new Uint8Array(MAX_CARRIER_BINARY_BYTES + 1);
    void tap.pc.onmessage?.({ data: bytes.buffer, isBinary: true });
    await bounded(closed.promise, WAIT, "the carrier's close");
    expect(seen()).toBe(true);
  });
});

describe("E-02 resume: Sol's final whole-PR sign-off, a send after the signed counts", () => {
  // a flight held at the cut, and a receiver left with one frame of its allowance: the grant takes the proof and the replay,
  // and the frame sent after the counts were signed is live traffic, charged as any
  const HELD = 300;

  it("PC sending: a line printed after the PC signed its answer waits unnumbered, goes after the replay, and the phone reads every line once and in order", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    h.taps.at(-1)!.hold.toPhone = true;
    for (let n = 2; n <= HELD + 1; n++) h.print(n);
    await h.quiet();
    spend(h.channel.mux, 1);
    await h.cut();
    const adapter = (h.session as unknown as { adapter: { submitted: bigint } }).adapter;
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPc = true; } });
    await accepted;
    const signed = adapter.submitted;
    const waits = parked(adapter);
    h.print(HELD + 2);
    await waits;
    expect(adapter.submitted).toBe(signed);
    h.taps.at(-1)!.release("toPc");
    await bounded(lane, WAIT, "the resume");
    await h.line(HELD + 2);
    expect(h.channel.mux.active).toBe(true);
    expect(h.lines).toEqual(linesUpTo(HELD + 2));
  });

  it("Phone sending: a message sent after the phone signed its request waits unnumbered, goes after the replay, and the PC reads every message once and in order", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    h.taps.at(-1)!.hold.toPc = true;
    for (let n = 1; n <= HELD; n++) h.stream.send(`c${n}`);
    await bounded(h.channel.mux.flush(), WAIT, "the phone's sends");
    spend(h.session.mux, 1);
    await h.cut();
    const adapter = h.channel.resume!.adapter;
    const confirmed = h.next("confirmed");
    const lane = h.lane(h.attempt(), { setup: (tap) => { tap.holdRecords.toPhone = true; } });
    await confirmed;
    const signed = adapter.submitted;
    const waits = parked(adapter);
    h.stream.send("after");
    await waits;
    expect(adapter.submitted).toBe(signed);
    h.taps.at(-1)!.release("toPhone");
    await bounded(lane, WAIT, "the resume");
    await h.read("after");
    expect(h.session.mux.active).toBe(true);
    expect(h.pcRead.filter((text) => text.startsWith("c") || text === "after")).toEqual([...Array.from({ length: HELD }, (_, i) => `c${i + 1}`), "after"]);
  });
});

describe("E-02 resume: Sol's final whole-PR confirmation, commit then wipe at a close and no stale receipt", () => {
  it("Client close of an attached channel: the session secret, its MAC keys and the RID read zero inside the first send of the GOAWAY, which the PC still reads and ends the session on", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    const keys = h.channel.resume!.keys as unknown as { held: { secret: Uint8Array; macs: { request: Uint8Array; answer: Uint8Array } }; root: { rid: Uint8Array } };
    const secrets = [keys.held.secret, keys.held.macs.request, keys.held.macs.answer, keys.root.rid];
    expect(zero(secrets)).toBe(false);
    const sent = atFirstCall(h.taps.at(-1)!.phone, "send", () => zero(secrets));
    h.channel.close();
    // the traffic cipher stayed for the drain: the PC read the GOAWAY and ended the session instead of holding it
    await bounded(h.sessionClosed, WAIT, "the PC ending the session");
    expect(sent()).toBe(true);
    expect(h.table.size).toBe(0);
  });

  it("A receipt the PC's engine chose while detached is dropped at the resume: a phone with one frame of allowance left after a near-zero gap gets the proof and no stale receipt, and stays live", async () => {
    const h = await setup();
    h.print(1);
    await h.line(1);
    await h.quiet();
    const tap = h.taps.at(-1)!;
    const adapter = (h.session as unknown as { adapter: { live: boolean; send(bytes: Uint8Array): Promise<void> } }).adapter;
    const waited: number[] = [];
    const send = adapter.send;
    adapter.send = (bytes) => { if (!adapter.live) waited.push(bytes[1]!); return send(bytes); };
    const suspended = h.next("suspended");
    const kept = deferred<void>();
    h.onLost = () => kept.resolve();
    const waits = parked(adapter);
    // the phone's message reaches the PC and the network goes in the same turn: the PC's engine owes its receipt after the cut
    tap.afterPass = (direction) => {
      if (direction !== "toPc") return;
      tap.afterPass = undefined;
      tap.cut();
    };
    // one frame of allowance left: the grant takes the proof, and the PC's next live frame (its credit for c1) takes this one
    spend(h.channel.mux, 1);
    h.stream.send("c1");
    await suspended;
    await bounded(kept.promise, WAIT, "the phone keeping its channel");
    await waits;
    expect(waited).toEqual([FrameType.RECEIVED]);
    const accepted = h.next("accepted");
    const lane = h.lane(h.attempt(), { setup: (next) => { next.holdRecords.toPc = true; } });
    await accepted;
    const written: number[] = [];
    const carrier = pcCarrierChannel(h) as { send(data: ArrayBuffer): Promise<void> };
    const write = carrier.send.bind(carrier);
    carrier.send = (data) => { written.push(new Uint8Array(data)[1]!); return write(data); };
    const outcome = deferred<string>();
    const fail = h.channel.mux.fail.bind(h.channel.mux);
    h.channel.mux.fail = (code, ...rest) => { outcome.resolve(code); fail(code, ...rest); };
    h.taps.at(-1)!.release("toPc");
    await bounded(lane, WAIT, "the resume");
    // the send that waited was released at the confirmation and has settled
    await bounded(h.session.mux.flush(), WAIT, "the PC's sender");
    expect(written.filter((type) => type === FrameType.RECEIVED)).toHaveLength(1);
    // live: a message of the phone's is read, and the PC's receipt for it, which acknowledges something new, reaches the phone
    const before = h.channel.mux.stats.submitted;
    const receive = h.channel.mux.receive.bind(h.channel.mux);
    h.channel.mux.receive = (bytes) => {
      receive(bytes);
      const stats = h.channel.mux.stats;
      if (stats.submitted > before && stats.acknowledged >= stats.submitted) outcome.resolve("live");
    };
    h.stream.send("after");
    await h.read("after");
    expect(await bounded(outcome.promise, WAIT, "the PC's receipt at the phone")).toBe("live");
    expect(h.channel.mux.active).toBe(true);
    expect(h.session.mux.active).toBe(true);
  });
});

/**
 * The PC's end of a carrier drops the records numbered in `which` (1 = its first binary send) the way Bun drops a
 * record (direct.ts): the transport reports the error in the send, then the socket closes.
 */
function dropRecords(tap: Tap, which: readonly number[]): void {
  const send = tap.pc.send;
  let records = 0;
  tap.pc.send = (data) => {
    if (typeof data !== "string" && which.includes(++records)) {
      tap.pc.onerror?.(new Error("Send dropped"));
      tap.pc.close(1011, "Send dropped");
      return;
    }
    return send(data);
  };
}

// the session's suite is whatever its first handshake negotiated: each case holds on the hybrid suite 2 as on suite 1
for (const suite of [1, 2] as const) describe(`E-02 resume: the final review follow-up (Sol final4 and Astra) (suite ${suite})`, () => {
  it("A, a client engine that fails while its session is held: it closes on its own, with no carrier, no resume and no clock advance", async () => {
    const h = await setup({ suite });
    await suspended(h);
    const engine = h.channel.mux as unknown as { options: { onClose?: (error: Error) => void } };
    const closed = deferred<void>();
    const onClose = engine.options.onClose;
    engine.options.onClose = (error) => { closed.resolve(); onClose?.(error); };
    h.channel.mux.fail("internal_error", "a failure of the engine's own");
    await bounded(closed.promise, WAIT, "the held client engine closing");
    expect([h.channel.mux.active, h.channel.resumable, h.channel.carrierOpen]).toEqual([false, false, false]);
  });

  it("B, a client write that fails on a resumed carrier: the session is held and that carrier's traffic keys read zero inside its socket's first close; the resume secret stays", async () => {
    const h = await setup({ suite });
    const security = h.channel.security;
    await suspended(h);
    const attempt = h.attempt();
    await bounded(h.lane(attempt), WAIT, "the resume");
    await h.quiet();
    // a resumed channel reports the suite its session negotiated at the first handshake
    expect(h.channel.security).toEqual(security);
    expect(security?.suite).toBe(suite);
    const keys = keysInUse(attempt.taken!.keys);
    expect(keys).toHaveLength(2);
    expect(zero(keys)).toBe(false);
    const tap = h.taps.at(-1)!;
    const seen = atFirstCall(tap.phone, "close", () => ({ wiped: zero(keys), state: h.channel.resume?.state }));
    const kept = deferred<void>();
    h.onLost = () => kept.resolve();
    tap.phone.send = () => { throw new Error("write failed"); };
    h.channel.mux.ping();
    await bounded(kept.promise, WAIT, "the phone keeping its channel");
    expect(seen()).toEqual({ wiped: true, state: "suspended" });
    const held = (h.channel.resume!.keys as unknown as { held: { secret: Uint8Array } }).held;
    expect(zero([held.secret])).toBe(false);
  });

  /** The ResumeClient made at the handshake, if any, and whether it is ended (secret dropped, id zero), at each device signature and store update. */
  const watchClient = () => {
    const made = spyOn(ResumeClient, "fromHandshake");
    cleanup.push(() => made.mockRestore());
    const state = () => {
      const client = made.mock.results.at(-1)?.value as { held: unknown; rid: Uint8Array } | undefined;
      return { made: client !== undefined, ended: client !== undefined && client.held === null && zero([client.rid]) };
    };
    const seen: { atSigner?: { made: boolean; ended: boolean }; atStore?: { made: boolean; ended: boolean } } = {};
    const sign = crypto.subtle.sign.bind(crypto.subtle);
    const signer = spyOn(crypto.subtle, "sign").mockImplementation(((...args: Parameters<SubtleCrypto["sign"]>) => {
      // the phone's AUTH signature: the first one after its handshake made the resume owner
      if (made.mock.results.length > 0) seen.atSigner ??= state();
      return sign(...args);
    }) as SubtleCrypto["sign"]);
    cleanup.push(() => signer.mockRestore());
    return { seen, onStore: () => { seen.atStore ??= state(); } };
  };

  it("D, a sign-in whose PC's authoritative WELCOME did not select resume: the client's resume credentials are ended before the signer is called", async () => {
    const { seen, onStore } = watchClient();
    const h = await setup({ suite, pcResumes: false, onStore });
    expect(h.channel.resumable).toBe(false);
    expect(seen).toEqual({ atSigner: { made: true, ended: true }, atStore: { made: true, ended: true } });
  });

  it("D, a HELLO that did not offer resume: the PC's resume candidates are ended before the device store verifies the AUTH", async () => {
    const made = spyOn(ResumeCandidates, "fromHandshake");
    cleanup.push(() => made.mockRestore());
    let atMatch: { made: boolean; ended: boolean } | undefined;
    const h = await setup({ suite, resumable: false, prepare: (fixture) => {
      const devices = fixture.app.context.services.devices;
      const match = devices.matchRelay.bind(devices);
      const verifier = spyOn(devices, "matchRelay").mockImplementation((...args: Parameters<typeof match>) => {
        const candidates = made.mock.results.at(-1)?.value as ResumeCandidates | undefined;
        atMatch ??= { made: candidates !== undefined, ended: candidates?.ended === true };
        return match(...args);
      });
      cleanup.push(() => verifier.mockRestore());
    } });
    expect(h.channel.resumable).toBe(false);
    // the ordinary transport keys still carried the sign-in: the stream opened
    expect(h.wsOpens).toBe(1);
    expect(atMatch).toEqual({ made: true, ended: true });
  });

  it("D, a HELLO that did not offer resume: the PC's resume candidates are ended before it consults the device store's account policy (Astra 7)", async () => {
    const fixture = relayFixture();
    cleanup.push(() => fixture.close());
    const clock = new TestClock();
    const link = await relayConnection(fixture, { clock, resumeTable: new ResumeTable({ clock }), resumeKey: new Uint8Array(32).fill(7) });
    const candidates = (link.session as unknown as { candidates?: ResumeCandidates }).candidates;
    const held = (): { made: boolean; ended: boolean } => ({ made: candidates !== undefined, ended: candidates?.ended === true });
    expect(held()).toEqual({ made: true, ended: false });
    const devices = fixture.app.context.services.devices;
    let atPolicy: { made: boolean; ended: boolean } | undefined;
    const policy = devices.accountPolicyActive.bind(devices);
    const spy = spyOn(devices, "accountPolicyActive").mockImplementation(() => { atPolicy ??= held(); return policy(); });
    cleanup.push(() => spy.mockRestore());
    // a HELLO that omits E2EE_RESUME ends the PC's resume candidates before checking accountPolicyActive
    await link.hello([]);
    // the PC may have welcomed before this HELLO: its answer to it is in once both senders are idle
    await link.flush();
    expect(atPolicy).toEqual({ made: true, ended: true });
  });

  it("E, a proof the PC's carrier drops in its send: that carrier is never installed, the suspension the drop started stands, and the next attempt resumes", async () => {
    const h = await setup({ suite });
    await suspended(h);
    const confirmed = h.next("confirmed");
    const again = h.next("suspended");
    const first = h.lane(h.attempt(), { setup: (tap) => dropRecords(tap, [1]) });
    await confirmed;
    await again;
    const adapter = (h.session as unknown as { adapter: { live: boolean; clock: { frozen: boolean } } }).adapter;
    const view = h.inspect()!;
    expect({ live: adapter.live, frozen: adapter.clock.frozen, carrier: view.carrier, held: view.deadline !== undefined })
      .toEqual({ live: false, frozen: true, carrier: undefined, held: true });
    await bounded(settle(first), WAIT, "the first lane's end");
    await bounded(h.lane(h.attempt()), WAIT, "the next resume");
    h.print(4);
    await h.line(4);
  });

  it("E, a replayed frame the PC's carrier drops in its send: the replay stops, time stays frozen and nothing parked is released", async () => {
    const h = await setup({ suite });
    h.print(1, 2, 3);
    await h.line(3);
    await h.quiet();
    // lines 4 and 5 leave the PC and never reach the phone: the PC replays them at the resume
    h.taps.at(-1)!.hold.toPhone = true;
    h.print(4, 5);
    await h.quiet();
    await h.cut();
    const confirmed = h.next("confirmed");
    const again = h.next("suspended");
    // the proof goes, the first replayed frame is dropped
    const first = h.lane(h.attempt(), { setup: (tap) => dropRecords(tap, [2]) });
    await confirmed;
    await again;
    const adapter = (h.session as unknown as { adapter: { live: boolean; clock: { frozen: boolean } } }).adapter;
    const view = h.inspect()!;
    expect({ live: adapter.live, frozen: adapter.clock.frozen, carrier: view.carrier, held: view.deadline !== undefined })
      .toEqual({ live: false, frozen: true, carrier: undefined, held: true });
    // the next carrier takes the session back, and the lines the drop held back arrive once, in order
    await bounded(settle(first), WAIT, "the first lane's end");
    await bounded(h.lane(h.attempt()), WAIT, "the next resume");
    await h.line(5);
    expect(h.lines).toEqual(linesUpTo(5));
  });
});

describe("E-02 resume on suite 2: the session keeps the suite and the binding inputs of its first handshake", () => {
  it("a session that negotiated suite 2 resumes on it: both ends root the resume in suite 2's binding over that handshake's hash, the keyed carrier names no new suite, and the channel still reports 2", async () => {
    // the binding each end hands its resume owner at the handshake, copied as it is handed over
    const binds: Record<"phone" | "pc", Uint8Array[]> = { phone: [], pc: [] };
    const phoneRoot = ResumeClient.fromHandshake.bind(ResumeClient);
    const pcRoot = ResumeCandidates.fromHandshake.bind(ResumeCandidates);
    const phoneSpy = spyOn(ResumeClient, "fromHandshake").mockImplementation((ask, bind, random) => { binds.phone.push(bind.slice()); return phoneRoot(ask, bind, random); });
    const pcSpy = spyOn(ResumeCandidates, "fromHandshake").mockImplementation((ask, bind, random) => { binds.pc.push(bind.slice()); return pcRoot(ask, bind, random); });
    cleanup.push(() => { phoneSpy.mockRestore(); pcSpy.mockRestore(); });
    const h = await setup({ suite: 2 });
    // suite 2 on the wire: the PC answered the hybrid offer with it
    const ready = JSON.parse(h.taps[0]!.textsFrom("pc").find((text) => text.includes("\"e2ee_ready\""))!) as { ovis?: { suite?: number } };
    expect(ready.ovis?.suite).toBe(2);
    const handshake = (h.session as unknown as { options: { channel: SecureChannel } }).options.channel;
    expect(handshake.suite()).toBe(2);
    // suite 2's binding, made here from its inputs: a domain of its own, the PC's static key and the handshake hash
    const expected = new Uint8Array(createHash("sha256").update("ovis-relay-channel-binding/2")
      .update(importPublicKey(h.offer.server_public_key)).update(handshake.handshakeHash()!).digest());
    expect(binds).toEqual({ phone: [expected], pc: [expected] });
    const security = h.channel.security;
    expect(security?.suite).toBe(2);
    await suspended(h);
    h.print(4);
    await bounded(h.lane(h.attempt()), WAIT, "the resume");
    await h.line(4);
    expect(h.lines).toEqual(linesUpTo(4));
    expect([h.helloCarriers, h.resumeCarriers]).toEqual([1, 1]);
    // no second handshake: the keyed carrier names no suite of its own, and the channel reports the session's
    expect((pcCarrierChannel(h) as SecureChannel).suite()).toBeUndefined();
    expect(h.channel.security).toEqual(security);
    // nothing new was rooted at the resume
    expect([binds.phone.length, binds.pc.length]).toEqual([1, 1]);
  });
});

describe("E-12 resume on the PC: a carrier whose send throws or rejects", () => {
  /** A table holding one suspended-to-be session on a stub host, and a valid first request for it. */
  function heldSession() {
    const ask = crypto.getRandomValues(new Uint8Array(32));
    const bind = crypto.getRandomValues(new Uint8Array(32));
    const zeroCounts = { acknowledged: 0n, received: 0n, submitted: 0n };
    const host = { deviceId: "phone", rekeyEvery: undefined, counts: () => zeroCounts, suspend() {}, confirm() {}, receive() {}, end() {} };
    const events: ResumeEvent[] = [];
    const listeners = new Set<(event: ResumeEvent) => void>();
    const table = new ResumeTable({ clock: new TestClock(), observe: (event) => { events.push(event); for (const listener of listeners) listener(event); } });
    // each end reads, then zeroes, its own copy of the split's key
    table.register(host, ResumeCandidates.fromHandshake(ask.slice(), bind), { close() {} } as unknown as SecureChannel);
    const request = ResumeClient.fromHandshake(ask, bind).attempt()!.lane(zeroCounts).request;
    return { table, host, events, listeners, request };
  }

  it.each(["throws", "rejects"] as const)("a send of the answer that %s retires that carrier, unresolved, and never reaches the caller", async (how) => {
    const { table, host, events, listeners, request } = heldSession();
    const unresolved = deferred<void>();
    listeners.add((event) => { if (event.type === "unresolved") unresolved.resolve(); });
    const closes: (number | undefined)[] = [];
    const failure = new Error("send failed");
    const transport: Transport = { send: how === "throws" ? () => { throw failure; } : () => Promise.reject(failure),
      close: (code) => { closes.push(code); }, onmessage: null, onclose: null, onerror: null };
    const accepted: (string | undefined)[] = [];
    expect(() => { table.request(request, transport, { accepted: (deviceId) => { accepted.push(deviceId); }, adopted: () => {} }); }).not.toThrow();
    await bounded(unresolved.promise, WAIT, "the carrier's retirement");
    expect(events.map((event) => event.type)).toEqual(["retired", "suspended", "accepted", "unresolved"]);
    // its channel closes it with the retirement's code first; the key handle's own retirement may close it again
    expect(closes[0]).toBe(4000);
    expect(table.inspect(host)?.carrier).toBeUndefined();
    // the answer that never left is no accept the caller acts on
    expect(accepted).toEqual(how === "throws" ? [] : ["phone"]);
  });

  it.each(["throws", "rejects"] as const)("Astra r1 (4): a send of the answer that %s, on a socket whose close throws too, still retires the carrier and its key handle", async (how) => {
    const { table, host, events, listeners, request } = heldSession();
    const unresolved = deferred<void>();
    listeners.add((event) => { if (event.type === "unresolved") unresolved.resolve(); });
    const retired = spyOn(AcceptedResume.prototype, "retire");
    cleanup.push(() => retired.mockRestore());
    const closes: (number | undefined)[] = [];
    const failure = new Error("send failed");
    const transport: Transport = { send: how === "throws" ? () => { throw failure; } : () => Promise.reject(failure),
      close: (code) => { closes.push(code); throw new Error("close failed"); }, onmessage: null, onclose: null, onerror: null };
    expect(() => { table.request(request, transport); }).not.toThrow();
    await bounded(unresolved.promise, WAIT, "the carrier's retirement");
    expect(events.map((event) => event.type)).toEqual(["retired", "suspended", "accepted", "unresolved"]);
    expect(closes[0]).toBe(4000);
    expect(table.inspect(host)?.carrier).toBeUndefined();
    expect(retired).toHaveBeenCalled();
  });

  it("a refusal whose send throws still closes its carrier", () => {
    const { table, events } = heldSession();
    const closes: (number | undefined)[] = [];
    const transport: Transport = { send: () => { throw new Error("send failed"); }, close: (code) => { closes.push(code); },
      onmessage: null, onclose: null, onerror: null };
    expect(() => { table.request("{\"type\":\"e2ee_resume\"}", transport); }).not.toThrow();
    expect([events.map((event) => event.type), closes]).toEqual([["refused"], [RESUME_UNKNOWN_SESSION]]);
  });
});
