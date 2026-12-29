/**
 * What the cases of a resumed relay are set up with (DESIGN 2.5, PR 12): a real host session and resume table, the client's
 * RelayTransport over tapped carriers, and a stream to the PC's pane, whose end is a script that records what reaches it.
 * Time moves only through the test clock, and every wait is for an exact event.
 */
import { afterAll, afterEach, beforeAll } from "bun:test";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import type { RelaySocket } from "../../../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../../../packages/mux/relay-device.ts";
import { exportPublicKey, generateKeyPair, openDaemonCarrier } from "../../../../../packages/mux/relay-e2ee.ts";
import type { Transport as CarrierTransport } from "../../../../../packages/mux/relay-e2ee.ts";
import type { WsStream } from "../../../../../packages/mux/relay-mux-engine.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { ResumeTable, type ResumeEvent } from "../../../../host/relay/resume.ts";
import { RelaySession } from "../../../../host/relay/session.ts";
import { bounded, relayDevice, relayFixture, TestClock } from "../../../../host/relay/test-helpers.ts";
import type { ResumeNotice } from "../transport.ts";
import { arrayBufferToBase64, base64ToArrayBuffer } from "../../../../../packages/crypto/vendor/paseo-e2ee/base64.ts";
import { directSocketFactory, type DirectBridge, type DirectEvent, type DirectFrame } from "./directSocket.ts";
import { RelayTransport } from "./transport.ts";

export const DIRECT = "ws://192.168.1.20:7444";
/** Every wait is for an event a few turns away: well inside bun's own 5 s per test, so a stuck one names itself. */
export const WAIT = 3_000;

const globals = globalThis as unknown as { window?: unknown };
const before = globals.window;
export const cleanup: (() => unknown)[] = [];
/** What each file that sets these cases up says once. */
export function resumeHooks(): void {
  beforeAll(() => { globals.window = globalThis; });
  afterAll(() => { globals.window = before; });
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });
}

type Direction = "toPc" | "toPhone";
type Verdict = "pass" | "hold" | "swallow" | "twice";
interface TapPlan {
  /** `manual`: the carrier's `assigned` waits for `assign()`, as a direct socket slow to open. */
  readonly assigned?: "auto" | "manual";
  /** The socket fails before anything: the network is down, or no carrier answers at that address. */
  readonly refuse?: boolean;
  /** What the relay's `assigned` says of the PC; absent from an older relay. */
  readonly pcOnline?: boolean;
  readonly setup?: (tap: Tap) => void;
}

/** Everything a case waits on calls this: a wait checks its condition again on each call. */
const waiters = new Set<() => void>();
export const signal = (): void => { for (const waiter of [...waiters]) waiter(); };

/** What the case's harness saw so far, for a wait's failure message. */
let describeState: () => string = () => "";

/** Settles once `check` holds, checked now and at every signal; fails naming `what` and the harness's state after WAIT. */
export function until(check: () => boolean, what: string | (() => string)): Promise<void> {
  let waiter = (): void => {};
  // a wait that timed out is unregistered too: no later signal (a case's cleanup, the next case) runs its check
  return bounded(new Promise<void>((resolve) => {
    waiter = (): void => { if (check()) { waiters.delete(waiter); resolve(); } };
    waiters.add(waiter);
    waiter();
  }), WAIT, () => `${typeof what === "function" ? what() : what}: ${describeState()}`).finally(() => waiters.delete(waiter));
}

/**
 * One carrier between the phone's socket and the PC's end, as a relay or a direct carrier joins them. Every message is
 * delivered in a later microtask, in order. `rule` decides what passes, what is kept until `release`, and what is lost.
 */
export class Tap {
  readonly texts: { readonly from: "phone" | "pc"; readonly text: string }[] = [];
  readonly records: Record<Direction, number> = { toPc: 0, toPhone: 0 };
  readonly kept: Record<Direction, (string | ArrayBuffer)[]> = { toPc: [], toPhone: [] };
  rule: ((direction: Direction, data: string | ArrayBuffer) => Verdict) | undefined;
  open = true;
  /** The test clock's reading when the phone asked for this socket. */
  openedAt = 0;
  /** A close began: nothing more is sent, and what was on its way is still delivered before it. */
  private closing = false;
  private listener: RelaySocket["onmessage"] = null;
  private assignedSent = false;
  readonly phone: RelaySocket;
  readonly pc: CarrierTransport;

  constructor(readonly route: "relay" | "direct", readonly url: string, private readonly plan: TapPlan) {
    this.phone = Tap.phoneOf(this);
    this.pc = { send: (data) => this.pass("toPhone", data), close: () => this.cut(), onmessage: null, onclose: null, onerror: null };
  }

  private static phoneOf(tap: Tap): RelaySocket {
    return {
      binaryType: "arraybuffer",
      get readyState() { return tap.open && !tap.closing ? 1 : 3; },
      send: (data) => {
        if (!tap.open || tap.closing) throw new Error("Tap socket closed");
        tap.pass("toPc", data);
      },
      close: () => tap.cut(),
      get onmessage() { return tap.listener; },
      set onmessage(handler) {
        tap.listener = handler;
        if (handler && tap.plan.refuse) tap.cut();
        else if (handler && tap.plan.assigned !== "manual") tap.assign();
      },
      onclose: null, onerror: null,
    };
  }

  /** The carrier's `assigned`, once. */
  assign(): void {
    if (this.assignedSent) return;
    this.assignedSent = true;
    const assigned = JSON.stringify({ type: "assigned", connection_id: "0".repeat(32), ...this.plan.pcOnline === undefined ? {} : { pc_online: this.plan.pcOnline } });
    queueMicrotask(() => { if (this.open) this.listener?.(new MessageEvent("message", { data: assigned })); });
  }

  /** A frame from the carrier itself, before or after its `assigned`. */
  push(data: string): void {
    this.assignedSent = true;
    queueMicrotask(() => { if (this.open) this.listener?.(new MessageEvent("message", { data })); signal(); });
  }

  /** What the phone opened this carrier with: `e2ee_hello` or `e2ee_resume`. */
  get opening(): string | undefined {
    const first = this.texts.find((text) => text.from === "phone");
    return first === undefined ? undefined : (JSON.parse(first.text) as { type?: string }).type;
  }

  textsFrom(from: "phone" | "pc"): string[] { return this.texts.filter((text) => text.from === from).map((text) => text.text); }

  /** Delivers what was kept for `direction` and matches `which`, and keeps holding the rest. */
  releaseWhere(direction: Direction, which: (data: string | ArrayBuffer) => boolean): void {
    const kept = this.kept[direction].splice(0);
    for (const data of kept) {
      if (which(data)) this.deliver(direction, data);
      else this.kept[direction].push(data);
    }
  }

  /** Lets everything through from now on, what was kept first. */
  release(direction: Direction): void {
    this.rule = undefined;
    for (const data of this.kept[direction].splice(0)) this.deliver(direction, data);
  }

  /** The network under this carrier went (`code` 1006), or the relay closed it (another code): both ends hear a close, and what was kept is lost. */
  cut(code = 1006): void {
    if (!this.open || this.closing) return;
    this.closing = true;
    queueMicrotask(() => {
      this.open = false;
      this.pc.onclose?.(1001, "gone");
      this.phone.onclose?.(new CloseEvent("close", { code, reason: "" }));
      signal();
    });
  }

  private pass(direction: Direction, data: string | ArrayBuffer): void {
    if (!this.open || this.closing) return;
    // a relay answers a race's ping itself and passes nothing of it on (relay-channel.ts pingRelay)
    if (this.route === "relay" && direction === "toPc" && data === '{"type":"ping"}') { this.push('{"type":"pong"}'); return; }
    if (typeof data === "string") this.texts.push({ from: direction === "toPc" ? "phone" : "pc", text: data });
    else this.records[direction]++;
    const verdict = this.rule?.(direction, data) ?? "pass";
    if (verdict === "hold") this.kept[direction].push(data);
    else if (verdict === "pass" || verdict === "twice") this.deliver(direction, data);
    if (verdict === "twice") this.deliver(direction, data);
    signal();
  }

  private deliver(direction: Direction, data: string | ArrayBuffer): void {
    queueMicrotask(() => {
      if (!this.open) return;
      if (direction === "toPc") this.pc.onmessage?.({ data, isBinary: typeof data !== "string" });
      else this.listener?.(new MessageEvent("message", { data }));
      signal();
    });
  }
}

/** The request a carrier opened with, parsed. */
export const request = (tap: Tap): { readonly type?: string; readonly gen?: number } => JSON.parse(tap.textsFrom("phone")[0]!) as { type?: string; gen?: number };
/** The relay that keeps the answer: the request reaches the PC, the answer never reaches the phone, and nothing closes. */
export const keepAnswer = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPhone" && typeof data === "string" ? "swallow" : "pass"; };
/** The relay that passes the answer on, then swallows what the phone sends and closes at once. */
export const answerThenCut = (tap: Tap): void => {
  tap.rule = (direction, data) => {
    if (direction !== "toPc" || typeof data === "string") return "pass";
    queueMicrotask(() => tap.cut());
    return "swallow";
  };
};
/** The relay that passes the answer on, then swallows everything the phone sends, without closing. */
export const answerThenSilence = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPc" && typeof data !== "string" ? "swallow" : "pass"; };

/** Holds the PC's records on a carrier (its proof first), and lets every text through. */
export const holdProof = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPhone" && typeof data !== "string" ? "hold" : "pass"; };
/** Holds the PC's answer to a resume, and so everything after it. */
export const holdAnswer = (tap: Tap): void => { tap.rule = (direction) => direction === "toPhone" ? "hold" : "pass"; };
/** Keeps what the phone sends from the PC: typing in flight when the carrier goes. */
export const holdTyping = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPc" && typeof data !== "string" ? "hold" : "pass"; };

/** Takes the timers due at `at` off the clock, so the clock can reach that time while their callbacks have not run. */
export function withhold(clock: TestClock, at: number): (() => void)[] {
  const callbacks: (() => void)[] = [];
  for (const [id, task] of clock.tasks) if (task.at === at) { clock.tasks.delete(id); callbacks.push(task.callback); }
  return callbacks;
}

/**
 * The phone app's OvisDirect plugin, as directSocket.ts drives it: it names a socket at once (so the page's socket reads
 * OPEN with nothing opened yet), holds at most two, refuses more with `too_many`, and lets a closed socket's place go
 * `releaseAfter` ms after the page asked, on the test clock, as iOS may take up to 5 s.
 */
class FakePlugin implements DirectBridge {
  private handler: ((event: DirectEvent) => void) | undefined;
  private readonly sockets = new Map<string, Tap>();
  private readonly closing = new Set<string>();
  private next = 0;
  held = 0;
  releaseAfter = 0;

  constructor(private readonly tapFor: (url: string) => Tap, private readonly clock: TestClock) {}

  open(url: string): Promise<string> {
    if (this.held >= 2) return Promise.reject(Object.assign(new Error("Two sockets are open"), { code: "too_many" }));
    this.held++;
    const id = `socket-${++this.next}`;
    const tap = this.tapFor(url);
    this.sockets.set(id, tap);
    tap.phone.onclose = (event) => { if (!this.closing.has(id)) this.gone(id, event.code); };
    tap.phone.onmessage = (event) => this.handler?.(typeof event.data === "string"
      ? { type: "message", id, kind: "text", data: event.data } : { type: "message", id, kind: "binary", data: arrayBufferToBase64(event.data as ArrayBuffer) });
    return Promise.resolve(id);
  }

  send(id: string, frame: DirectFrame): Promise<void> {
    const tap = this.sockets.get(id);
    if (tap && tap.phone.readyState === 1) tap.phone.send(frame.kind === "text" ? frame.data : base64ToArrayBuffer(frame.data));
    return Promise.resolve();
  }

  close(id: string): Promise<void> {
    this.closing.add(id);
    this.sockets.get(id)?.phone.close();
    if (this.releaseAfter > 0) this.clock.setTimeout(() => this.gone(id, 1000), this.releaseAfter);
    else queueMicrotask(() => this.gone(id, 1000));
    return Promise.resolve();
  }

  ack(): Promise<void> { return Promise.resolve(); }

  listen(handler: (event: DirectEvent) => void): void { this.handler = handler; }

  private gone(id: string, code: number): void {
    if (!this.sockets.delete(id)) return;
    this.held--;
    this.handler?.({ type: "close", id, code, reason: "" });
    signal();
  }
}

/**
 * A stream to the PC's pane, as any program over the transport has one: it begins anew where it ended, and while the PC has
 * not said of all it sent that it came, it lets no connection go on after a long gap.
 */
class PlainStream {
  private socket: ReturnType<RelayTransport["openSocket"]> | undefined;
  private readonly waits = new Set<number>();
  private sent = 0;
  private over = true;
  /** The PC has answered on the stream there is now. */
  private answered = false;
  /** How often it ended. */
  ends = 0;

  constructor(private readonly transport: RelayTransport) {
    transport.onResumeCheck(() => this.confirmed);
    transport.onRouteChange(() => this.begin());
  }
  get connected(): boolean { return this.socket?.readyState === 1; }
  get ready(): boolean { return this.connected && this.answered; }
  /** The PC has said of all that was sent on it that it came. */
  get confirmed(): boolean { return this.waits.size === 0; }
  open(): void { this.over = false; this.begin(); }
  close(): void { this.over = true; this.socket?.close(); }
  /** Lets go of a stream that is stuck, and begins another one. */
  renew(): void { this.socket?.close(); }
  send(text: string): boolean {
    if (!this.ready) return false;
    this.waits.add(++this.sent);
    this.socket!.send(JSON.stringify({ id: this.sent, text }));
    return true;
  }

  private begin(): void {
    if (this.over || this.socket || this.transport.route === undefined) return;
    const socket = this.socket = this.transport.openSocket("ws://pc.test/ws");
    socket.addEventListener("open", () => { socket.send("{}"); });
    socket.addEventListener("message", ({ data }) => {
      const { came } = JSON.parse(data as string) as { came?: number };
      if (came === undefined) this.answered = true; else this.waits.delete(came);
      signal();
    });
    socket.addEventListener("close", () => {
      this.socket = undefined;
      this.answered = false;
      this.waits.clear();
      this.ends++;
      this.begin();
      signal();
    });
  }
}

/** The PC's end of a socket. */
export type Served = WsStream;

/**
 * `wall`: the transport's
 * sleep detector runs on the test clock, and `sleep(ms)` moves the wall clock alone, as a sleep the monotonic clock did
 * not count. `suite`: 2 has the PC accept the hybrid suite 2 as well, as a PC with suite 2 on does.
 */
export async function setup({ direct = false, carriers = [DIRECT], plugin = false, wall = false, serves, suite = 1, relay = "wss://relay.ovis.example", windowMs }: {
  direct?: boolean; carriers?: readonly string[]; plugin?: boolean; wall?: boolean; suite?: 1 | 2;
  /** The PC's end of each socket, in place of the plain stream, which is not opened then. */
  serves?: (stream: WsStream) => void;
  /** the offer's relay: Ovis's regional one is raced against the global one it falls back to */
  relay?: string;
  /** optional override for WELCOME's resume_window_ms */
  windowMs?: number;
} = {}) {
  const fixture = relayFixture();
  cleanup.push(() => fixture.close());
  const device = await relayDevice(fixture);
  const keys = generateKeyPair();
  const offer: RelayOffer = { v: 1, server_id: deriveServerId(keys.publicKey), server_public_key: exportPublicKey(keys.publicKey), relay };
  let saved: RelayDevice | undefined = { server_id: offer.server_id, device_id: device.id, private_key: device.keys.privateKey,
    public_spki: device.publicKey, label: "Phone", server_public_key: offer.server_public_key, relay: offer.relay };
  const store: RelayDeviceStore = {
    get: async () => saved, update: async (_id, change) => (saved = change(saved)),
    list: async () => saved ? [saved] : [], remove: async () => { saved = undefined; },
  };
  const clock = new TestClock();
  // each timer set is a signal too, for the waits that name a pause
  const arm = clock.setTimeout.bind(clock);
  clock.setTimeout = (callback, ms) => { const cancel = arm(callback, ms); queueMicrotask(signal); return cancel; };
  let slept = 0;
  const events: ResumeEvent[] = [];
  const table = new ResumeTable({ clock, ...(windowMs === undefined ? {} : { windowMs }), observe: (event) => { events.push(event); signal(); } });

  /** What reached the PC's pane, and how often a stream began there. `holdReceipts`: the PC does not say that it came. */
  const pane = { received: [] as string[], attaches: 0, holdReceipts: false };
  const http: string[] = [];
  let slow: () => void = () => {};
  const slowAnswered = new Promise<void>((resolve) => { slow = resolve; });
  const bridge = (stream: WsStream): void => {
    if (serves) return serves(stream);
    const reply = (message: unknown): void => { if (stream.live) stream.send(JSON.stringify(message)); };
    stream.onMessage = (raw) => {
      const { id, text } = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)) as { id?: number; text?: string };
      if (text === undefined) { pane.attaches++; reply({ ready: true }); }
      else { pane.received.push(text); if (!pane.holdReceipts) reply({ came: id }); }
      signal();
    };
    stream.accept();
  };
  const dispatch = (async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    http.push(`${request.method} ${path}`);
    signal();
    if (path === "/slow") await slowAnswered;
    return new Response("done");
  }) as unknown as NonNullable<ConstructorParameters<typeof RelaySession>[0]["dispatch"]>;

  /** The PC's end of a carrier, as its link serves one: the first message decides between a resume and a hello. */
  const serve = (transport: CarrierTransport): void => {
    let ask: Uint8Array | undefined;
    let session: RelaySession | undefined;
    const early: (string | ArrayBuffer)[] = [];
    void openDaemonCarrier(transport, {
      daemonKeyPair: keys, ...suite === 2 ? { suites: () => [2, 1] } : {}, onResumeKey: (key) => { ask = key; },
      events: { onmessage: (data) => { if (session) session.receive(data); else early.push(data); } },
      onResume: (text) => table.request(text, transport),
    }).then((channel) => {
      // a carrier that closed before its session could start (a lane cut right after the handshake) serves nothing
      if (!channel?.isOpen()) return;
      session = new RelaySession({
        channel, services: fixture.app.context.services, port: fixture.app.port, serverId: offer.server_id,
        serverVersion: "0.5.17", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 256 * 1024, clock,
        resumeTable: table, ...ask ? { resumeKey: ask } : {}, onWs: bridge, dispatch, ...direct ? { directCarriers: () => carriers } : {},
      });
      for (const data of early.splice(0)) session.receive(data);
    }, () => {});
  };

  const taps: Tap[] = [];
  const plans: Record<"relay" | "direct", TapPlan[]> = { relay: [], direct: [] };
  const network = { down: false };
  const tapFor = (route: "relay" | "direct", url: string): Tap => {
    const plan = network.down ? { refuse: true } : plans[route].shift() ?? (route === "direct" ? { refuse: true } : {});
    const tap = new Tap(route, url, plan);
    tap.openedAt = clock.now();
    plan.setup?.(tap);
    taps.push(tap);
    if (!plan.refuse) serve(tap.pc);
    signal();
    return tap;
  };
  const app = new FakePlugin((url) => tapFor("direct", url), clock);
  const directSocket = plugin ? directSocketFactory(app) : (url: string) => tapFor("direct", url).phone;
  const transport = new RelayTransport(offer, {
    store, clock, socket: (url) => tapFor("relay", url).phone, ...direct ? { directSocket } : {},
    ...wall ? { wakeClock: clock, now: () => clock.now() + slept } : {},
  });
  cleanup.push(() => transport.close());
  const notices: ResumeNotice[] = [];
  transport.onResumeNotice((notice) => { notices.push(notice); signal(); });
  transport.onRouteChange(signal);
  await bounded(transport.connect(), WAIT, "the first carrier");
  // each attempt the transport starts is a signal too, for the waits that name an attempt
  const session = (transport as unknown as { channel?: { resume?: { attempt: (...args: never[]) => unknown } } }).channel?.resume;
  if (session) {
    const attempt = session.attempt.bind(session);
    session.attempt = (...args: never[]) => { const made = attempt(...args); queueMicrotask(signal); return made; };
  }
  const stream = new PlainStream(transport);
  cleanup.push(() => stream.close());
  if (!serves) { stream.open(); await until(() => stream.ready, "the stream at the pane"); }

  const opened = (type: "e2ee_hello" | "e2ee_resume"): number => taps.filter((tap) => tap.opening === type).length;
  describeState = () => JSON.stringify({
    events, notices, connected: stream.connected, route: transport.route, disconnects: stream.ends, received: pane.received, http,
    now: clock.now(),
    taps: taps.map((tap) => [tap.url.replace(/^.*\/\/([^/]+).*$/, "$1"), tap.openedAt, tap.opening, tap.open, tap.textsFrom("pc").map((text) => (JSON.parse(text) as { type?: string }).type), tap.records]),
  });
  return {
    clock, table, events, transport, stream, pane, http, taps, plans, network, notices, opened, slow: () => slow(), plugin: app, offer,
    /** A sleep of `ms` that only the wall clock counts. */
    sleep: (ms: number): void => { slept += ms; },
    /** A record from the PC on the live carrier now: the answer to a mux PING. */
    record: (): Promise<unknown> => (transport as unknown as { channel: { mux: { measure(): Promise<unknown> } } }).channel.mux.measure(),
    get disconnects() { return stream.ends; },
    /** The carrier the session speaks on now. */
    get live(): Tap { return [...taps].reverse().find((tap) => tap.open && tap.opening !== undefined)!; },
    /** The next carrier the phone opens, once it carries its first message. */
    next: (route: "relay" | "direct" = "relay"): Promise<Tap> => {
      const count = taps.length;
      let found: Tap | undefined;
      return until(() => (found = taps.slice(count).find((tap) => tap.route === route && tap.opening !== undefined)) !== undefined, `the next ${route} carrier`).then(() => found!);
    },
    provisional: (): Promise<Extract<ResumeNotice, { state: "provisional" }>> => {
      const count = notices.length;
      let found: ResumeNotice | undefined;
      return until(() => (found = notices.slice(count).find((notice) => notice.state === "provisional")) !== undefined, "a provisional carrier")
        .then(() => found as Extract<ResumeNotice, { state: "provisional" }>);
    },
    resumed: (): Promise<void> => until(() => transport.route !== undefined && (serves !== undefined || stream.connected), "the resumed carrier"),
  };
}

export type Harness = Awaited<ReturnType<typeof setup>>;

/** The transport waits between two tries. */
export const paused = (h: Harness): boolean => (h.transport as unknown as { cancelRetry?: unknown }).cancelRetry !== undefined;

/** The generation of the transport's current resume attempt, read from its channel's resume session. */
export const attemptOf = (h: Harness): number | undefined =>
  (h.transport as unknown as { channel?: { resume?: { current?: { gen: number } } } }).channel?.resume?.current?.gen;

/** Cuts the live carrier with whatever it kept, and returns the carrier the resume opens next. */
export async function cutAndResume(h: Harness, plan: TapPlan = {}): Promise<Tap> {
  h.plans.relay.push(plan);
  const next = h.next("relay");
  h.live.cut();
  return next;
}

/** The carrier goes with the network, which comes back `gap` ms later; resolves once the next channel took the stream. */
export async function gapThenBack(h: Harness, gap: number): Promise<"resume" | "hello"> {
  const notices = h.notices.length;
  const disconnects = h.disconnects;
  h.network.down = true;
  h.live.cut();
  // the first attempt found no carrier and pauses: the gap passes from there
  await until(() => (h.transport as unknown as { cancelRetry?: unknown }).cancelRetry !== undefined, "the first attempt's pause");
  h.clock.advance(gap);
  h.network.down = false;
  h.transport.reconnectNow();
  await until(() => h.notices.length > notices || h.disconnects > disconnects, "the next channel");
  return h.disconnects > disconnects ? "hello" : "resume";
}
