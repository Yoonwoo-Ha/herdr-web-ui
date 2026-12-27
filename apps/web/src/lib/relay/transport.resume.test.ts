/**
 * E-02 through the web client (DESIGN 2.5, PR 12): a real host session and resume table, the web's RelayTransport over
 * tapped carriers, a HerdrSocket over it, and the pane's wait list and draft. The PC's end of the terminal stream is a
 * scripted bridge that records what reaches the pane. Every case is named as in section 4's E-02 table; time moves only
 * through the test clock, and every wait is for an exact event.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from "bun:test";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { encodeResumeRefusal, RESUME_STALE_GENERATION } from "../../../../../packages/crypto/resume-keys.ts";
import type { RelaySocket } from "../../../../../packages/mux/relay-channel.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../../../packages/mux/relay-device.ts";
import { exportPublicKey, generateKeyPair, openDaemonCarrier } from "../../../../../packages/mux/relay-e2ee.ts";
import type { Transport as CarrierTransport } from "../../../../../packages/mux/relay-e2ee.ts";
import { MUX_FLIGHT, type WsStream } from "../../../../../packages/mux/relay-mux-engine.ts";
import { RESUME_WINDOW_MS } from "../../../../../packages/mux/relay-resume.ts";
import { E2EE_RESUME } from "../../../../../packages/mux/relay-mux.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { ResumeTable } from "../../../../host/relay/resume.ts";
import type { ResumeEvent } from "../../../../host/relay/resume.ts";
import { RelaySession } from "../../../../host/relay/session.ts";
import { bounded, relayDevice, relayFixture, TestClock } from "../../../../host/relay/test-helpers.ts";
import { applyToDraft, draftIsEmpty, EMPTY_DRAFT, holdBefore, type InputDraft } from "../draft.ts";
import { PaneWaitList } from "../paneWaitList.ts";
import { CarrierDownError, nativeTransport, setTransport, type ResumeNotice, type Transport } from "../../../../../next/bridge/lib/transport.ts";
import { otherPcId, routedTransport, type OtherPcTransport } from "./otherPcs.ts";
import { SecurityOfferChangedError } from "../../../../../next/bridge/lib/relay/channel.ts";
import { clearPcRefusal, refusePc } from "../../../../../next/bridge/lib/relay/pcRefusals.ts";
import type { ClientResumeAttempt } from "../../../../../packages/mux/relay-resume.ts";
import { arrayBufferToBase64, base64ToArrayBuffer } from "../../../../../packages/crypto/vendor/paseo-e2ee/base64.ts";
import { directSocketFactory, type DirectBridge, type DirectEvent, type DirectFrame } from "../../../../../next/bridge/lib/relay/directSocket.ts";
import { HerdrSocket, markTyped } from "../ws.ts";
import { RESUME_ANSWER_MS } from "../../../../../packages/mux/relay-resume.ts";
import { DIRECT_HEAD_START_MS, LATE_INPUT_MS, RECONNECT_PC_ANSWER_MS, RelayTransport, RETRY_FIRST_MS } from "../../../../../next/bridge/lib/relay/transport.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../../../../../packages/protocol/relay-regions.ts";

const DIRECT = "ws://192.168.1.20:7444";
const DIRECT_TWO = "ws://192.168.1.21:7444";
const PANE = "w1:p1";
/** a Late actions case run against a PC whose bridge gives named keys no receipt */
const OLDER_PC_KEY = "a named key to a PC that gives keys no receipt (a pong confirms it)";
/** Every wait is for an event a few turns away: well inside bun's own 5 s per test, so a stuck one names itself. */
const WAIT = 3_000;

const globals = globalThis as unknown as { window?: unknown };
const before = globals.window;
beforeAll(() => { globals.window = globalThis; });
afterAll(() => { globals.window = before; });

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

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
const signal = (): void => { for (const waiter of [...waiters]) waiter(); };

/** What the case's harness saw so far, for a wait's failure message. */
let describeState: () => string = () => "";

/** Settles once `check` holds, checked now and at every signal; fails naming `what` and the harness's state after WAIT. */
function until(check: () => boolean, what: string | (() => string)): Promise<void> {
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
class Tap {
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
    const tap = this;
    this.phone = {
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
        if (handler && plan.refuse) tap.cut();
        else if (handler && plan.assigned !== "manual") tap.assign();
      },
      onclose: null, onerror: null,
    };
    this.pc = { send: (data) => this.pass("toPhone", data), close: () => this.cut(), onmessage: null, onclose: null, onerror: null };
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
      if (direction === "toPc") void this.pc.onmessage?.({ data, isBinary: typeof data !== "string" });
      else this.listener?.(new MessageEvent("message", { data }));
      signal();
    });
  }
}

/** The request a carrier opened with, parsed. */
const request = (tap: Tap): { readonly type?: string; readonly gen?: number } => JSON.parse(tap.textsFrom("phone")[0]!) as { type?: string; gen?: number };
/** The relay that keeps the answer: the request reaches the PC, the answer never reaches the phone, and nothing closes. */
const keepAnswer = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPhone" && typeof data === "string" ? "swallow" : "pass"; };
/** The relay that passes the answer on, then swallows what the phone sends and closes at once. */
const answerThenCut = (tap: Tap): void => {
  tap.rule = (direction, data) => {
    if (direction !== "toPc" || typeof data === "string") return "pass";
    queueMicrotask(() => tap.cut());
    return "swallow";
  };
};
/** The relay that passes the answer on, then swallows everything the phone sends, without closing. */
const answerThenSilence = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPc" && typeof data !== "string" ? "swallow" : "pass"; };

/** Holds the PC's records on a carrier (its proof first), and lets every text through. */
const holdProof = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPhone" && typeof data !== "string" ? "hold" : "pass"; };
/** Holds the PC's answer to a resume, and so everything after it. */
const holdAnswer = (tap: Tap): void => { tap.rule = (direction) => direction === "toPhone" ? "hold" : "pass"; };
/** Keeps what the phone sends from the PC: typing in flight when the carrier goes. */
const holdTyping = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPc" && typeof data !== "string" ? "hold" : "pass"; };

/** Takes the timers due at `at` off the clock, so the clock can reach that time while their callbacks have not run. */
function withhold(clock: TestClock, at: number): (() => void)[] {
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
 * `wall`: the transport's
 * sleep detector runs on the test clock, and `sleep(ms)` moves the wall clock alone, as a sleep the monotonic clock did
 * not count. `routed`: the socket reaches this PC through the shell's routed transport, as the page's own PC or as a
 * second PC the page routes to. `suite`: 2 has the PC accept the hybrid suite 2 as well, as a PC with suite 2 on does.
 */
async function setup({ direct = false, carriers = [DIRECT], plugin = false, wall = false, routed, suite = 1, keysReceipt = true, relay = "wss://relay.ovis.example", windowMs }: {
  direct?: boolean; carriers?: readonly string[]; plugin?: boolean; wall?: boolean; routed?: "own" | "second"; suite?: 1 | 2;
  /** the offer's relay: Ovis's regional one is raced against the global one it falls back to */
  relay?: string;
  /** the PC's bridge answers named keys with an input-result; false, an older one, whose keys a pong confirms */
  keysReceipt?: boolean;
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

  /**
   * The PC's pane, as its terminal bridge answers this app: what reached it, its attaches, and the pings it answers.
   * `controls`: each frame that changes what the PC holds for a pane (`type pane_id`), in the order it came; `grids`, the
   * grid each resize and watch asked for (`type pane_id colsxrows`); `sizing`, each frame that decides whether this page
   * sizes a pane and at what grid, in order: an attach drives it at its grid unless it keeps the size, a resize drives
   * it, a release-size or a detach lets it go.
   */
  const pane = { received: [] as string[], roles: [] as string[], attaches: 0, controls: [] as string[], grids: [] as string[], sizing: [] as string[], holdPongs: false, heldPongs: [] as { stream: WsStream; id: number }[], holdReceipts: false };
  const http: string[] = [];
  let slow: () => void = () => {};
  const slowAnswered = new Promise<void>((resolve) => { slow = resolve; });
  const reply = (stream: WsStream, message: unknown): void => { if (stream.live) stream.send(JSON.stringify(message)); };
  const bridge = (stream: WsStream): void => {
    const attached = new Set<string>();
    stream.onMessage = (raw) => {
      const message = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)) as { type: string; id?: number; pane_id?: string; text?: string; enabled?: boolean; cols?: number; rows?: number; keep_size?: boolean };
      if (["attach", "detach", "conversation-watch", "resize", "release-size", "watch", "unwatch"].includes(message.type)) pane.controls.push(`${message.type} ${message.pane_id}`);
      if (message.type === "resize" || message.type === "watch") pane.grids.push(`${message.type} ${message.pane_id} ${message.cols}x${message.rows}`);
      if (["attach", "detach", "resize", "release-size"].includes(message.type)) {
        pane.sizing.push(`${message.type} ${message.pane_id}${message.cols === undefined ? "" : ` ${message.cols}x${message.rows}`}${message.keep_size === true ? " keep_size" : ""}`);
      }
      if (message.type === "attach") { pane.attaches++; attached.add(message.pane_id!); reply(stream, { type: "input-ready", pane_id: message.pane_id, ready: true }); }
      else if (message.type === "detach") attached.delete(message.pane_id!);
      // as the PC's own bridge (core/terminals.ts): Chat's interest needs the pane attached on this stream
      else if (message.type === "conversation-watch" && message.enabled === true && !attached.has(message.pane_id!)) {
        reply(stream, { type: "error", code: "not_attached", message: "conversation interest requires an attached pane", pane_id: message.pane_id });
      } else if (message.type === "role") pane.roles.push((message as unknown as { mode: string }).mode);
      else if (message.type === "ping" && pane.holdPongs) pane.heldPongs.push({ stream, id: message.id! });
      else if (message.type === "ping") reply(stream, { type: "pong", id: message.id });
      else if (message.type === "input") {
        pane.received.push(message.text!);
        if (message.id !== undefined && !pane.holdReceipts) reply(stream, { type: "input-result", id: message.id, pane_id: message.pane_id, ok: true });
      } else if (message.type === "secret") {
        // a password form's frame: that it came, never its value
        pane.received.push("secret");
        if (!pane.holdReceipts) reply(stream, { type: "secret-result", id: message.id, pane_id: message.pane_id, ok: true });
      } else if (message.type === "submit") pane.received.push(`submit:${message.text}`);
      else if (message.type === "keys") {
        pane.received.push(`keys:${(message as unknown as { keys: string[] }).keys.join(",")}`);
        if (keysReceipt && message.id !== undefined && !pane.holdReceipts) reply(stream, { type: "input-result", id: message.id, pane_id: message.pane_id, ok: true });
      }
      signal();
    };
    stream.accept();
    reply(stream, { type: "features", features: ["ping", "input-receipt", ...keysReceipt ? ["keys-receipt"] : [], "input-ready", "submit", "pending-input", "secret-input", "conversation-watch", "watch"], connection: "c1" });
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
  // the second PC's page has a PC of its own, which does not resume
  const second = otherPcId("pc-two");
  const own: Transport = { ...nativeTransport, kind: "relay" };
  setTransport(routed === "own" ? routedTransport(transport, { transportOf: () => undefined })
    : routed === "second" ? routedTransport(own, { transportOf: (id) => id === second ? transport as unknown as OtherPcTransport : undefined }) : transport);
  cleanup.push(() => setTransport(nativeTransport));

  const socket = new HerdrSocket(routed === "second" ? `ws://pc.test/ws?machine_id=${second}` : "ws://pc.test/ws");
  cleanup.push(() => socket.close());
  // the bridge here is the PC's own: what it says it takes is so
  socket.trustFeatures(() => true);
  socket.on(signal);
  let disconnects = 0;
  socket.onDisconnect(() => { disconnects++; signal(); });
  socket.connect();
  await until(() => socket.connected, "the terminal stream");
  socket.attach(PANE, 80, 24);
  await until(() => socket.canInput(PANE), "the pane taking input");

  const opened = (type: "e2ee_hello" | "e2ee_resume"): number => taps.filter((tap) => tap.opening === type).length;
  describeState = () => JSON.stringify({
    events, notices, connected: socket.connected, route: transport.route, disconnects, received: pane.received, http,
    now: clock.now(),
    taps: taps.map((tap) => [tap.url.replace(/^.*\/\/([^/]+).*$/, "$1"), tap.openedAt, tap.opening, tap.open, tap.textsFrom("pc").map((text) => (JSON.parse(text) as { type?: string }).type), tap.records]),
  });
  return {
    clock, table, events, transport, socket, pane, http, taps, plans, network, notices, opened, slow: () => slow(), plugin: app, offer,
    /** A sleep of `ms` that only the wall clock counts. */
    sleep: (ms: number): void => { slept += ms; },
    /** A record from the PC on the live carrier now: the answer to a mux PING. */
    record: (): Promise<unknown> => (transport as unknown as { channel: { mux: { measure(): Promise<unknown> } } }).channel.mux.measure(),
    /** The pongs the PC's bridge held, sent now. */
    releasePongs: (): void => { for (const { stream, id } of pane.heldPongs.splice(0)) reply(stream, { type: "pong", id }); },
    get disconnects() { return disconnects; },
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
    resumed: (): Promise<void> => until(() => transport.route !== undefined && socket.connected, "the resumed carrier"),
  };
}

type Harness = Awaited<ReturnType<typeof setup>>;

/** The transport waits between two tries. */
const paused = (h: Harness): boolean => (h.transport as unknown as { cancelRetry?: unknown }).cancelRetry !== undefined;

/** The generation of the transport's current resume attempt, read from its channel's resume session. */
const attemptOf = (h: Harness): number | undefined =>
  (h.transport as unknown as { channel?: { resume?: { current?: { gen: number } } } }).channel?.resume?.current?.gen;
interface Typed { readonly input: string; readonly secret: boolean; readonly typedAt: number }

/**
 * The pane's input handling, as useTerminalMount's typeData routes a key: to a held draft first, to the wait list while one
 * waits (never a key typed at a masked prompt), else to the one gate (HerdrSocket.sendInput) or, refused, held or told.
 * The wait list is the pane's own (paneWaitList.ts), on the transport's clock.
 */
function paneOf(h: Harness, { holdNotices = false } = {}) {
  let draft: InputDraft = EMPTY_DRAFT;
  let draftHeld = false;
  let masked = false;
  const told: string[] = [];
  const listTimers: number[] = [];
  const retain = (_pane: string, typed: Typed, secretNow: boolean): void => {
    if (typed.secret || secretNow) { told.push("a password is never held for later"); return; }
    draft = applyToDraft(draft, typed.input);
    if (!draftIsEmpty(applyToDraft(EMPTY_DRAFT, typed.input))) draftHeld = true;
    else told.push("not sent");
  };
  const send = (pane: string, typed: Typed): boolean => {
    if (h.socket.sendInput(pane, typed.input, false, false, typed.secret, typed.typedAt)) return true;
    retain(pane, typed, false);
    return false;
  };
  const list = new PaneWaitList<Typed>({
    current: () => PANE, secretNow: () => masked, draftHeld: () => draftHeld, send, retain,
    gateOpen: (pane) => h.socket.canInput(pane), now: () => h.clock.now(),
    setTimer: (run, ms) => { listTimers.push(h.clock.now() + ms); return h.clock.setTimeout(run, ms); },
  });
  const held: ResumeNotice[] = [];
  // as the pane's readiness check: a frame that leaves the gate open offers what waits (an idle pane's keys only)
  h.socket.on(() => { if (h.socket.canInput(PANE)) list.flush(); });
  h.socket.onCarrier((notice) => {
    if (notice.state === "up") return;
    if (holdNotices && notice.state === "proven") held.push(notice);
    else list.carrier(notice);
  });
  // what the connection lost unconfirmed is held for review ahead of anything typed since, as the pane does today
  h.socket.onDisconnect(() => {
    list.fail();
    const lost = h.socket.takeUnconfirmedInput(PANE);
    if (lost.length > 0) { draft = holdBefore(lost, draft); draftHeld = true; }
  });
  return {
    list, told, listTimers,
    get draft() { return draft; },
    mask: (on: boolean) => { masked = on; },
    type: (input: string): void => {
      const typed: Typed = { input, secret: masked, typedAt: markTyped() };
      if (draftHeld && !typed.secret) { draft = applyToDraft(draft, input); return; }
      if (list.push(typed, typed.secret)) return;
      send(PANE, typed);
    },
    /** Send: the held draft goes once, as the draft's Send does. */
    sendDraft: (): boolean => {
      const text = draft.text;
      draft = EMPTY_DRAFT;
      draftHeld = false;
      return h.socket.sendInput(PANE, text);
    },
    /** Hands a proof's notice the test held back to the pane. */
    deliverHeld: (): void => { for (const notice of held.splice(0)) list.carrier(notice); },
  };
}

/** Cuts the live carrier with whatever it kept, and returns the carrier the resume opens next. */
async function cutAndResume(h: Harness, plan: TapPlan = {}): Promise<Tap> {
  h.plans.relay.push(plan);
  const next = h.next("relay");
  h.live.cut();
  return next;
}

/** The carrier goes with the network, which comes back `gap` ms later; resolves once the next channel took the stream. */
async function gapThenBack(h: Harness, gap: number): Promise<"resume" | "hello"> {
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

describe("E-02 through the web's RelayTransport", () => {
  it("Connected again: reads connected after a resume whose only frame was the PC's proof, with no attach and one hello", async () => {
    const h = await setup();
    expect(h.transport.server?.features).toContain(E2EE_RESUME);
    expect(h.transport.resumable).toBe(true);
    const ups: number[] = [];
    h.socket.onCarrier((notice) => { if (notice.state === "up") ups.push(h.clock.now()); });
    const attaches = h.pane.attaches;
    await cutAndResume(h);
    await h.resumed();
    expect(h.socket.connected).toBe(true);
    expect(ups.length).toBeGreaterThan(0);
    expect(h.pane.attaches).toBe(attaches);
    expect(h.disconnects).toBe(0);
    expect([h.opened("e2ee_hello"), h.opened("e2ee_resume")]).toEqual([1, 1]);
    // renew ends the session for good: the next carrier signs in again with a hello, never a resume
    const renewed = h.transport.renew();
    await until(() => h.disconnects === 1, "the stream renew ends");
    h.clock.advance(RETRY_FIRST_MS);
    await bounded(renewed, WAIT, "the renewed carrier");
    expect([h.opened("e2ee_hello"), h.opened("e2ee_resume")]).toEqual([2, 1]);
  });

  it("Deliberate close (E-12): the transport's close says GOAWAY before its carrier closes, and the PC ends the session instead of holding it for its window", async () => {
    const h = await setup();
    expect(h.table.size).toBe(1);
    const live = h.live;
    h.transport.close();
    await until(() => !live.open, "the carrier's close");
    expect(h.events.some((event) => event.type === "suspended")).toBe(false);
    expect(h.table.size).toBe(0);
  });

  it("Renew while its GOAWAY waits (E-12, Astra): from the close on the pane takes no input, and the GOAWAY still goes once it gets its turn", async () => {
    const h = await setup();
    const channel = (h.transport as unknown as { channel: { carrierOpen: boolean; mux: { flush(): Promise<void>; stats: { lastOpenId: number } } } }).channel;
    const engine = channel.mux as unknown as { controlFlight: number; kick(): void };
    expect(h.socket.canInput(PANE)).toBe(true);
    const live = h.live;
    // every control byte the PC may hold unacknowledged is in flight: the GOAWAY waits behind it
    engine.controlFlight = MUX_FLIGHT.control;
    void h.transport.renew();
    await bounded(channel.mux.flush(), WAIT, "the engine idle, its GOAWAY queued");
    expect(live.open).toBe(true);
    expect(channel.carrierOpen).toBe(false);
    expect(h.socket.canInput(PANE)).toBe(false);
    // and no new request opens on it: refused here, not sent and then failed by the close
    const opened = channel.mux.stats.lastOpenId;
    expect(await bounded(h.transport.fetch("/slow").catch((error: unknown) => error), WAIT, "the request's end")).toBeInstanceOf(CarrierDownError);
    engine.controlFlight = 0;
    engine.kick();
    await until(() => !live.open, "the old carrier's close");
    expect(channel.mux.stats.lastOpenId).toBe(opened);
    expect(h.http).not.toContain("GET /slow");
    expect(h.events.some((event) => event.type === "suspended")).toBe(false);
  });

  it("a session that negotiated suite 2 resumes on it: the web transport reports suite 2 before the cut and again after the resume, with one hello", async () => {
    const h = await setup({ suite: 2 });
    expect(h.transport.security?.suite).toBe(2);
    await cutAndResume(h);
    await h.resumed();
    expect([h.opened("e2ee_hello"), h.opened("e2ee_resume")]).toEqual([1, 1]);
    expect(h.disconnects).toBe(0);
    expect(h.transport.security?.suite).toBe(2);
  });

  /** Time passes one attempt deadline at a time, with every event of it handled in between. */
  async function waitOut(h: Harness, ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= RESUME_ANSWER_MS) {
      h.clock.advance(Math.min(left, RESUME_ANSWER_MS));
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    }
  }
  /** A relay that has nobody for the PC: it says so, and keeps what the phone sends until the PC is there. */
  const pcAway = { pcOnline: false, setup: (tap: Tap): void => { tap.rule = (direction) => direction === "toPc" ? "hold" : "pass"; } };

  describe("The wait for a PC that is away (docs/relay.md, \"Attempts and the wait\")", () => {
    it("one attempt waits at the relay for up to 25 s, and resumes there the moment the PC is back", async () => {
      const h = await setup();
      h.plans.relay.push(pcAway);
      const next = h.next("relay");
      h.live.cut();
      const waiting = await next;
      await waitOut(h, 4 * RESUME_ANSWER_MS);
      expect([waiting.open, paused(h), h.opened("e2ee_resume")]).toEqual([true, false, 1]);
      const at = h.clock.now();
      waiting.release("toPc");
      await h.resumed();
      expect([h.clock.now() - at, h.disconnects, h.opened("e2ee_hello"), h.opened("e2ee_resume")]).toEqual([0, 0, 1, 1]);
    });

    it("ends after 25 s with nothing answered, and the next one starts a second later", async () => {
      const h = await setup();
      h.plans.relay.push(pcAway, pcAway);
      h.live.cut();
      await until(() => h.opened("e2ee_resume") === 1, "the first attempt");
      await waitOut(h, RECONNECT_PC_ANSWER_MS);
      await until(() => paused(h), "the attempt's pause");
      h.clock.advance(1_000);
      await until(() => h.opened("e2ee_resume") === 2, "the next attempt");
      expect(h.clock.now()).toBe(RECONNECT_PC_ANSWER_MS + 1_000);
    });

    it("typed text the PC has not confirmed is never released by a long wait: the attempt keeps its 5 s, then a fresh handshake", async () => {
      const h = await setup();
      h.pane.holdReceipts = true;
      holdTyping(h.live);
      expect(h.socket.sendInput(PANE, "x")).toBe(true);
      await until(() => h.live.kept.toPc.length > 0, "the text in flight");
      h.plans.relay.push(pcAway);
      const next = h.next("relay");
      h.live.cut();
      const waiting = await next;
      await waitOut(h, RESUME_ANSWER_MS);
      await until(() => !waiting.open, "the attempt's end");
      h.clock.advance(RETRY_FIRST_MS);
      await until(() => h.disconnects === 1, "the session's end");
      h.clock.advance(0);
      await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the fresh channel and its pane");
      expect(h.pane.received).toEqual([]);
    });

    it("a wake starts again at once on new sockets: the ones it waited on may have gone with the old network", async () => {
      const h = await setup();
      h.plans.relay.push(pcAway);
      const next = h.next("relay");
      h.live.cut();
      const waiting = await next;
      await waitOut(h, 2 * RESUME_ANSWER_MS);
      const at = h.clock.now();
      h.transport.reconnectNow();
      await h.resumed();
      expect([h.clock.now() - at, waiting.open, h.opened("e2ee_resume"), h.disconnects]).toEqual([0, false, 2, 0]);
    });

    it("4011 through the relay the PC came back to ends the wait at the other one: the hello starts at once", async () => {
      const h = await setup({ relay: SEOUL_RELAY });
      h.plans.relay.push(pcAway, { ...pcAway, setup: (tap) => { pcAway.setup(tap); other = tap; } });
      let other: Tap | undefined;
      const next = h.next("relay");
      h.live.cut();
      const waiting = await next;
      await until(() => other?.opening === "e2ee_resume", "the request at the other relay");
      expect([waiting.url, other!.url].map((url) => new URL(url).origin)).toEqual([SEOUL_RELAY, GLOBAL_RELAY]);
      // Ovis started again on the PC: it knows no session
      h.table.endAll();
      other!.release("toPc");
      await until(() => h.disconnects === 1, "the session's end after the PC's 4011");
      expect([waiting.open, h.opened("e2ee_resume")]).toEqual([false, 2]);
      h.clock.advance(0);
      await until(() => h.opened("e2ee_hello") === 2, "the fresh hello");
    });
  });

  describe("What reconnecting found, while the session is held for a resume (the PC row's words for a lost carrier)", () => {
    it("an attempt that reached no relay says relay, as a reconnect that failed does, and the resume clears it", async () => {
      const h = await setup();
      h.network.down = true;
      h.live.cut();
      await until(() => paused(h), "the first attempt's pause");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, "relay"]);
      h.network.down = false;
      h.transport.reconnectNow();
      await h.resumed();
      expect([h.transport.unreached, h.disconnects, h.opened("e2ee_hello")]).toEqual([undefined, 0, 1]);
    });

    it("a relay that has nobody for the PC says pc, and the attempt's end without an answer leaves it pc", async () => {
      const h = await setup();
      h.plans.relay.push({ pcOnline: false, setup: (tap) => { tap.rule = () => "swallow"; } });
      const next = h.next("relay");
      h.live.cut();
      await next;
      await until(() => h.transport.unreached === "pc", "the relay's word on the PC");
      await waitOut(h, RECONNECT_PC_ANSWER_MS);
      await until(() => paused(h), "the attempt's pause");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, "pc"]);
    });

    it("Answered relay (Astra cifix 1): a relay that said it has nobody for the PC, took the request and closed while a direct lane was pending says pc, never relay", async () => {
      const h = await setup({ direct: true });
      let direct: Tap | undefined;
      h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
      let relay: Tap | undefined;
      h.plans.relay.push({ pcOnline: false, setup: (tap) => {
        relay = tap;
        tap.rule = (direction, data) => { if (direction === "toPc" && typeof data === "string") queueMicrotask(() => tap.cut()); return "pass"; };
      } });
      h.live.cut();
      await until(() => direct !== undefined, "the direct lane's socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await until(() => relay !== undefined && relay.opening === "e2ee_resume" && !relay.open, "the relay lane's close after the request");
      h.clock.advance(RESUME_ANSWER_MS - DIRECT_HEAD_START_MS);
      await until(() => paused(h), "the attempt's pause");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, "pc"]);
    });

    it("Contradicted cause (Astra cifix 2a): no relay reached says relay; the next attempt's relay says the PC is there and the PC answers: the cause is gone while the proof is held", async () => {
      const h = await setup();
      h.network.down = true;
      h.live.cut();
      await until(() => paused(h), "the first attempt's pause");
      expect(h.transport.unreached).toBe("relay");
      h.network.down = false;
      h.plans.relay.push({ pcOnline: true, setup: holdProof });
      const shown = h.provisional();
      h.transport.reconnectNow();
      await shown;
      expect([h.transport.route, h.transport.unreached, h.opened("e2ee_hello")]).toEqual([undefined, undefined, 1]);
    });

    it("Refusal is an answer (Astra cifix2): the relay says it has nobody for the PC and holds its lane, the direct lane reaches the PC, which no longer knows the session and refuses with 4011: the cause pc is gone", async () => {
      const h = await setup({ direct: true });
      let direct: Tap | undefined;
      h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
      h.plans.relay.push({ pcOnline: false, setup: (tap) => { tap.rule = (direction, data) => direction === "toPc" && typeof data === "string" ? "swallow" : "pass"; } });
      h.live.cut();
      await until(() => direct !== undefined, "the direct lane's socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await until(() => h.events.some((event) => event.type === "suspended") && h.transport.unreached === "pc", "the suspension and the relay's word on the PC");
      // the PC forgets the session: the direct lane's request gets 4011
      h.table.endAll();
      direct!.assign();
      await until(() => h.events.some((event) => event.type === "refused" && event.code === 4011), "the PC's 4011");
      await until(() => direct!.textsFrom("pc").some((text) => text.includes("e2ee_resume_refused")), "the refusal on the direct lane");
      await until(() => h.transport.unreached !== "pc", "the cause after the PC's refusal");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
    });

    it("Refusal on the sole relay lane (Astra cifix3): 41 s offline, the PC ends the session, the relay says it has nobody for the PC, then delivers the PC's 4011: no route and no cause once the session ends for a fresh hello", async () => {
      const h = await setup();
      h.network.down = true;
      h.live.cut();
      await until(() => paused(h), "the first attempt's pause");
      h.clock.advance(41_000);
      // the PC ends the suspended session: what reaches it next gets 4011
      h.table.endAll();
      h.network.down = false;
      let relay: Tap | undefined;
      h.plans.relay.push({ pcOnline: false, setup: (tap) => {
        relay = tap;
        tap.rule = (direction, data) => direction === "toPc" && typeof data === "string" ? "hold" : "pass";
      } });
      h.transport.reconnectNow();
      await until(() => relay !== undefined && h.transport.unreached === "pc", "the relay's word on the PC, the request held");
      relay!.releaseWhere("toPc", () => true);
      await until(() => relay!.textsFrom("pc").some((text) => text.includes("e2ee_resume_refused")) && h.disconnects === 1, "the PC's 4011 on the relay lane, and the session's end");
      expect([h.transport.route, h.transport.unreached, h.opened("e2ee_hello")]).toEqual([undefined, undefined, 1]);
    });

    it("4011 on the relay, a direct socket that failed (E-12): one resume request, then the hello; no attempts back to back at one clock reading, and a pause after an attempt that reached nothing", async () => {
      const h = await setup({ direct: true });
      h.network.down = true;
      h.live.cut();
      // every lane fails without reaching the PC: the attempt waits the usual pause before the next one
      await until(() => paused(h), "the first attempt's pause");
      h.clock.advance(41_000);
      // the PC ends the suspended session: what reaches it next gets 4011; the direct socket keeps failing
      h.table.endAll();
      h.network.down = false;
      const resumes = h.opened("e2ee_resume");
      const at = h.clock.now();
      h.transport.reconnectNow();
      await until(() => h.disconnects === 1, "the session's end after the PC's 4011");
      expect(h.opened("e2ee_resume") - resumes).toBe(1);
      expect(h.clock.now()).toBe(at);
      h.clock.advance(RETRY_FIRST_MS);
      await until(() => h.opened("e2ee_hello") === 2, "the fresh hello");
      expect(h.opened("e2ee_resume") - resumes).toBe(1);
    });

    it("4010 on a relay with no word on the PC, a direct socket that failed (E-12, Astra): the attempt waits the pause before its next request, which is a resume", async () => {
      const h = await setup({ direct: true });
      h.network.down = true;
      h.live.cut();
      await until(() => paused(h), "the first attempt's pause");
      h.clock.advance(41_000);
      h.network.down = false;
      // the relay answers the request itself with a 4010 (a refusal carries no proof of who sent it), then holds the next one
      let first: Tap | undefined;
      h.plans.relay.push({ setup: (tap) => {
        first = tap;
        tap.rule = (direction, data) => {
          if (direction !== "toPc" || typeof data !== "string") return "pass";
          tap.push(encodeResumeRefusal(RESUME_STALE_GENERATION));
          return "swallow";
        };
      } });
      h.plans.relay.push({ setup: (tap) => { tap.rule = (direction, data) => direction === "toPc" && typeof data === "string" ? "hold" : "pass"; } });
      const resumes = h.opened("e2ee_resume");
      h.transport.reconnectNow();
      await until(() => first !== undefined && first.textsFrom("phone").length > 0, "the first request");
      await until(() => paused(h) || h.opened("e2ee_resume") - resumes >= 2, "the pause or a second request");
      expect([h.opened("e2ee_resume") - resumes, paused(h)]).toEqual([1, true]);
      h.clock.advance(RETRY_FIRST_MS);
      await until(() => h.opened("e2ee_resume") - resumes === 2, "the next resume request after the pause");
      expect(h.opened("e2ee_hello")).toBe(1);
    });

    it("No hint (Astra cifix 2b): an older relay gives no pc_online and the PC answers: no cause is told, before its answer arrives or while the proof is held", async () => {
      const h = await setup();
      const tap = await cutAndResume(h, { setup: holdAnswer });
      await until(() => h.events.some((event) => event.type === "accepted"), "the PC's accept");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
      const shown = h.provisional();
      holdProof(tap);
      tap.releaseWhere("toPhone", () => true);
      await shown;
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
    });

    /**
     * No carrier for the first attempt (cause `relay`), then 41 s offline; the network is back, with what `prepare` sets up,
     * for the attempt after it, which starts at the case's next await.
     */
    const offline41 = async (h: Harness, prepare: () => void): Promise<void> => {
      h.network.down = true;
      h.live.cut();
      await until(() => paused(h), "the first attempt's pause");
      expect(h.transport.unreached).toBe("relay");
      h.clock.advance(41_000);
      prepare();
      h.network.down = false;
    };

    it("Direct answer (Astra cifix4, D2): the relay says it has nobody for the PC, then the PC's direct carrier assigns and takes the request, its answer held: no cause", async () => {
      const h = await setup({ direct: true });
      let direct: Tap | undefined;
      await offline41(h, () => {
        h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; holdAnswer(tap); } });
        h.plans.relay.push({ pcOnline: false, setup: (tap) => { tap.rule = (to, data) => to === "toPc" && typeof data === "string" ? "swallow" : "pass"; } });
      });
      await until(() => direct !== undefined, "the direct socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await until(() => h.transport.unreached === "pc", "the relay's word on the PC");
      direct!.assign();
      await until(() => direct!.opening === "e2ee_resume", "the request on the direct carrier");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
      h.clock.advance(4_000);
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
    });

    it("Hint at the deadline (Astra cifix4, D3): the sole relay's assignment says the PC is there, read at the attempt's deadline: no request, and no cause", async () => {
      const h = await setup();
      let relay: Tap | undefined;
      await offline41(h, () => h.plans.relay.push({ assigned: "manual", pcOnline: true, setup: (tap) => { relay = tap; } }));
      await until(() => relay !== undefined, "the relay lane's socket");
      const deadline = (h.transport as unknown as { channel: { resume: { current: ClientResumeAttempt } } }).channel.resume.current.deadline;
      const due = withhold(h.clock, deadline);
      h.clock.advance(deadline - h.clock.now());
      relay!.assign();
      await until(() => h.transport.unreached !== "relay", "the relay's word at the deadline");
      for (const run of due) run();
      await until(() => paused(h), "the attempt's pause");
      expect([h.transport.route, h.transport.unreached, relay!.textsFrom("phone")]).toEqual([undefined, undefined, []]);
    });

    /** The 4011 sequence (cifix3): 41 s offline, the PC ends the session, and its 4011 on the sole relay lane ends it for a hello. */
    const endedBy4011 = async (h: Harness): Promise<void> => {
      await offline41(h, () => { h.table.endAll(); h.plans.relay.push({ pcOnline: false }); });
      await until(() => h.disconnects === 1, "the PC's 4011 and the session's end");
    };
    /** The fresh hello after it: the PC's handshake response passes, its protected admission traffic is held. */
    const freshHello = async (h: Harness, pcOnline: boolean | undefined): Promise<Tap> => {
      let fresh: Tap | undefined;
      h.plans.relay.push({ ...pcOnline === undefined ? {} : { pcOnline }, setup: (tap) => { fresh = tap; holdProof(tap); } });
      h.clock.advance(0);
      await until(() => fresh?.opening === "e2ee_hello" && fresh.records.toPc > 0, "the phone's first record on the fresh carrier");
      return fresh!;
    };

    it.each([["omitted", undefined], ["false", false]] as const)("Fresh hello after the 4011 (Astra cifix4, D4): the relay's hint %s, then the PC's handshake response: no cause", async (_hint, pcOnline) => {
      const h = await setup();
      await endedBy4011(h);
      await freshHello(h, pcOnline);
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
    });

    it("Fresh hello after the window (Astra cifix4, D4): 61 s offline ends the window with cause relay, then a relay that has the PC and the PC's handshake response: no cause", async () => {
      const h = await setup();
      h.network.down = true;
      h.live.cut();
      await until(() => paused(h), "the first attempt's pause");
      h.clock.advance(RESUME_WINDOW_MS + 1_000);
      await until(() => h.disconnects === 1, "the window's end");
      expect(h.transport.unreached).toBe("relay");
      h.network.down = false;
      await freshHello(h, true);
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
    });

    it.each([["true", true], ["omitted", undefined], ["false", false]] as const)("Fresh socket closed before admission (Astra cifix4, D5): the relay's hint %s, the PC answered, then the socket closes: no cause at the retry pause", async (_hint, pcOnline) => {
      const h = await setup();
      await endedBy4011(h);
      const fresh = await freshHello(h, pcOnline);
      fresh.cut();
      await until(() => !fresh.open && paused(h), "the retry pause after the close");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
    });

    it("Renew while provisional (Astra cifix4, D6): the PC answered the resume, its proof held, and renew() closes the carrier: no cause", async () => {
      const h = await setup();
      const shown = h.provisional();
      await offline41(h, () => h.plans.relay.push({ setup: holdProof }));
      await shown;
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
      void h.transport.renew();
      await until(() => h.disconnects === 1, "the stream renew ends");
      expect([h.transport.route, h.transport.unreached, h.opened("e2ee_hello")]).toEqual([undefined, undefined, 1]);
    });

    /** Past the resume window offline ends the window (cause relay), and the network is back for the fresh hello's race. */
    const windowEnded = async (h: Harness): Promise<void> => {
      h.network.down = true;
      h.live.cut();
      await until(() => paused(h), "the first attempt's pause");
      h.clock.advance(RESUME_WINDOW_MS + 1_000);
      await until(() => h.disconnects === 1, "the window's end");
      expect(h.transport.unreached).toBe("relay");
      h.network.down = false;
    };

    it("Exhausted wait (Astra round 1, 3): in one fresh race the PC answers on the direct lane, which closes before admission, and the relay with nobody for the PC runs out its wait: no cause", async () => {
      const h = await setup({ direct: true });
      await windowEnded(h);
      let direct: Tap | undefined;
      let relay: Tap | undefined;
      h.plans.direct.push({ setup: (tap) => { direct = tap; holdProof(tap); } });
      h.plans.relay.push({ pcOnline: false, setup: (tap) => { relay = tap; tap.rule = (to) => to === "toPc" ? "swallow" : "pass"; } });
      h.clock.advance(0);
      await until(() => direct?.opening === "e2ee_hello" && direct.records.toPc > 0, "the PC's answer on the direct lane");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await until(() => relay?.opening === "e2ee_hello", "the relay holding its socket");
      direct!.cut();
      await until(() => !direct!.open, "the direct lane's close");
      // the relay ends its hold for a PC it does not have (apps/relay/core.ts OFFLINE_WAIT_MS): 1013 after pc_online false
      relay!.cut(1013);
      await until(() => paused(h) && !relay!.open, "the retry pause after the relay's wait");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
    });

    it("Held assignment (Astra round 1, 4): the relay says the PC is there and closes before the PC answers while a direct lane pends, which then fails: not relay", async () => {
      const h = await setup({ direct: true });
      await windowEnded(h);
      let direct: Tap | undefined;
      let relay: Tap | undefined;
      h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
      h.plans.relay.push({ pcOnline: true, setup: (tap) => { relay = tap; tap.rule = (to) => to === "toPc" ? "swallow" : "pass"; } });
      h.clock.advance(0);
      await until(() => direct !== undefined, "the direct lane's socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await until(() => relay?.opening === "e2ee_hello", "the relay's assignment while the direct lane pends");
      relay!.cut();
      await until(() => !relay!.open, "the relay's close");
      direct!.cut();
      await until(() => paused(h) && !direct!.open, "the retry pause");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, undefined]);
    });

    it.each([[1013, "no cause", undefined], [1008, "no cause", undefined], [1006, "relay", "relay"]] as const)("Relay refusal (Astra round 1, 4): the sole relay closes %i before it assigns the socket: %s", async (code, _said, cause) => {
      const h = await setup();
      await endedBy4011(h);
      let relay: Tap | undefined;
      h.plans.relay.push({ assigned: "manual", setup: (tap) => { relay = tap; } });
      h.clock.advance(0);
      await until(() => relay !== undefined, "the relay's socket");
      relay!.cut(code);
      await until(() => paused(h) && !relay!.open, "the retry pause");
      expect([h.transport.route, h.transport.unreached]).toEqual([undefined, cause]);
    });
  });

  describe("Late actions (B2)", () => {
    const actions = {
      "typed text": (h: Harness) => { expect(h.socket.sendInput(PANE, "x")).toBe(true); },
      "a key at a masked prompt": (h: Harness) => { expect(h.socket.sendInput(PANE, "p", false, false, true)).toBe(true); },
      "a composer submit": (h: Harness) => { expect(h.socket.submit(PANE, "x", "x")).not.toBeNull(); },
      "a POST through the mux": (h: Harness) => { void h.transport.fetch("/act", { method: "POST", body: "x" }).catch(() => {}); },
      "a named key (Ctrl+C)": (h: Harness) => { expect(h.socket.sendKeys(PANE, ["ctrl+c"])).toBe(true); },
      [OLDER_PC_KEY]: (h: Harness) => { expect(h.socket.sendKeys(PANE, ["ctrl+c"])).toBe(true); },
      // the masked field's own send (PaneTerminal's sendSecret), not a key typed at the prompt (Astra confirm B1)
      "a password form": (h: Harness) => { expect(h.socket.sendSecret(PANE, "Password:", "pw", () => true)).not.toBeNull(); },
    } as const;
    for (const [what, act] of Object.entries(actions)) {
      for (const gap of [3_000, 1_000]) {
        it(`${what}, then a cut and a gap of ${gap / 1000} s: ${gap > LATE_INPUT_MS ? "a fresh handshake, and the PC never receives it" : "a resume, and the PC receives it once"}`, async () => {
          const h = await setup({ keysReceipt: what !== OLDER_PC_KEY });
          h.pane.holdReceipts = true;
          holdTyping(h.live);
          act(h);
          await until(() => h.live.kept.toPc.length > 0, "the action in flight");
          // the network is down for the gap: each attempt finds no carrier and waits its pause
          h.network.down = true;
          h.live.cut();
          await until(() => paused(h), "the first attempt's pause");
          // a request made while the carrier is down fails at once and never reaches the PC
          await expect(h.transport.fetch("/now", { method: "POST" })).rejects.toBeInstanceOf(CarrierDownError);
          h.clock.advance(gap);
          h.network.down = false;
          const reached = h.taps.length;
          h.transport.reconnectNow();
          if (gap > LATE_INPUT_MS) {
            await until(() => h.disconnects === 1, "the stream the hello ends");
            h.clock.advance(0);
            await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the fresh channel and its pane");
            expect(h.taps.slice(reached).some((tap) => tap.opening === "e2ee_resume")).toBe(false);
          } else {
            await h.resumed();
            const delivered = what === "a POST through the mux" ? () => h.http.includes("POST /act") : () => h.pane.received.length > 0;
            await until(delivered, "the action once");
            expect(h.opened("e2ee_hello")).toBe(1);
          }
          const action = what === "a POST through the mux" ? h.http.filter((hit) => hit === "POST /act") : h.pane.received;
          expect(action).toHaveLength(gap > LATE_INPUT_MS ? 0 : 1);
          expect(h.http).not.toContain("POST /now");
        });
      }
    }

    it("a named key the PC confirmed, then a cut and a gap of 3 s: a resume, and the PC received it once", async () => {
      const h = await setup();
      const receipts: number[] = [];
      h.socket.on((message) => { if (message.type === "input-result") receipts.push(message.id); });
      expect(h.socket.sendKeys(PANE, ["ctrl+c"])).toBe(true);
      await until(() => receipts.length === 1, "the key's receipt");
      h.plans.relay.push({}, {});
      expect(await gapThenBack(h, 3_000)).toBe("resume");
      await h.resumed();
      expect([h.pane.received, h.opened("e2ee_hello")]).toEqual([["keys:ctrl+c"], 1]);
    });

    for (const gap of [1_000, 3_000]) {
      it(`a named key the PC took, its receipt lost with the carrier, then a gap of ${gap / 1000} s: ${gap > LATE_INPUT_MS ? "a fresh handshake" : "a resume that brings the receipt"}, the PC received it once, and no draft holds it`, async () => {
        const h = await setup();
        const pane = paneOf(h);
        const receipts: number[] = [];
        h.socket.on((message) => { if (message.type === "input-result") receipts.push(message.id); });
        // only what the PC sends back is held: the key goes, its receipt does not come
        h.live.rule = (direction, data) => direction === "toPhone" && typeof data !== "string" ? "hold" : "pass";
        expect(h.socket.sendKeys(PANE, ["ctrl+c"])).toBe(true);
        await until(() => h.pane.received.length === 1 && h.live.kept.toPhone.length > 0, "the key at the PC and its receipt held");
        h.plans.relay.push({}, {});
        const next = await gapThenBack(h, gap);
        if (gap > LATE_INPUT_MS) {
          expect(next).toBe("hello");
          h.clock.advance(0);
          await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the fresh channel and its pane");
        } else {
          expect(next).toBe("resume");
          await h.resumed();
          await until(() => receipts.length === 1, "the key's receipt after the resume");
          expect(h.opened("e2ee_hello")).toBe(1);
        }
        expect(h.pane.received).toEqual(["keys:ctrl+c"]);
        expect(pane.draft.text).toBe("");
      });
    }

    it("a submit pressed while the terminal's probe waits for its pong, then a cut and a gap of 3 s: a fresh handshake, and the PC never receives it", async () => {
      const h = await setup();
      jest.useFakeTimers();
      cleanup.push(() => jest.useRealTimers());
      h.pane.holdPongs = true;
      h.socket.wake();
      await until(() => h.pane.heldPongs.length === 1, "the ping out");
      const submitted = h.socket.submit(PANE, "x", "x");
      expect(submitted).not.toBeNull();
      h.plans.relay.push({}, {});
      const next = await gapThenBack(h, 3_000);
      // the PC answers the old ping late, on whatever stream is there now
      if (next === "resume") await h.resumed();
      h.releasePongs();
      expect(await bounded(submitted!, WAIT, "the submit's outcome")).toMatchObject({ ok: false });
      expect(h.pane.received).toEqual([]);
    });

    for (const gap of [3_000, 1_000]) {
      it(`a POST whose body is still being read when the carrier goes, then a gap of ${gap / 1000} s: it is never sent, also when its body is ready while a resume's carrier is provisional`, async () => {
        // Firefox: no Request.body, so the transport reads the body before it opens the request
        let ready = (): void => {};
        const prepared = new Promise<void>((resolve) => { ready = resolve; });
        let asked = false;
        let read = false;
        const native = globalThis.Request;
        globalThis.Request = class FirefoxRequest extends native {
          override get body(): null { return undefined as unknown as null; }
          override async blob(): Promise<Blob> {
            if (!this.url.endsWith("/prepared")) return super.blob();
            asked = true;
            signal();
            await prepared;
            const whole = await super.blob();
            read = true;
            signal();
            return whole;
          }
        };
        cleanup.push(() => { globalThis.Request = native; });
        const h = await setup();
        const answer = h.transport.fetch("/prepared", { method: "POST", body: "x" });
        answer.catch(() => {});
        await until(() => asked, "the body being read");
        // only this request is Firefox's: everything after it runs on the runtime's own Request
        globalThis.Request = native;
        h.plans.relay.push({ setup: holdProof });
        const next = await gapThenBack(h, gap);
        const outcome = answer.then(() => null, (error: unknown) => error);
        if (next === "resume") {
          await until(() => h.notices.some((notice) => notice.state === "provisional"), "a provisional carrier");
          ready();
          await until(() => read, "the body read while the carrier is provisional");
          h.live.release("toPhone");
          await h.resumed();
        } else {
          ready();
          h.clock.advance(0);
          // the plan held a resume's proof: the hello's carrier takes it, and is let through
          await until(() => h.opened("e2ee_hello") === 2, "the hello");
          h.live.release("toPhone");
          await until(() => h.socket.canInput(PANE), "the fresh channel and its pane");
        }
        expect(await bounded(outcome, WAIT, "the POST's outcome")).toBeInstanceOf(CarrierDownError);
        await h.record();
        expect(h.http).not.toContain("POST /prepared");
        if (gap > LATE_INPUT_MS) expect(next).toBe("hello");
      });
    }

    it("a GET in flight with nothing else pending completes after a resume", async () => {
      const h = await setup();
      const answer = h.transport.fetch("/slow");
      await until(() => h.http.includes("GET /slow"), "the read at the PC");
      await cutAndResume(h);
      await h.resumed();
      h.slow();
      expect(await bounded((await answer).text(), WAIT, "the read's answer")).toBe("done");
      expect(h.opened("e2ee_hello")).toBe(1);
    });
  });

  describe("Typing during a resume (Sol3 M4, Q23)", () => {
    /** Types `a` with its frame kept from the PC, cuts, and returns once the resumed carrier is provisional with its proof held. */
    async function provisional(h: Harness, pane: ReturnType<typeof paneOf>) {
      holdTyping(h.live);
      pane.type("a");
      await until(() => h.live.kept.toPc.length > 0, "a in flight");
      const shown = h.provisional();
      const tap = await cutAndResume(h, { setup: holdProof });
      const notice = await shown;
      // a provisional carrier counts as down: the stream reads CLOSING, so nothing typed enters the parked engine
      expect([h.socket.connected, h.transport.route]).toEqual([false, undefined]);
      return { tap, notice };
    }

    it("(1) success: what was typed while provisional goes once, in order, after what was in flight and before what follows", async () => {
      const h = await setup();
      const pane = paneOf(h);
      const { tap } = await provisional(h, pane);
      pane.type("ls"); pane.type("\r"); pane.type("pwd");
      await until(() => tap.kept.toPhone.length > 0, "the PC's proof, held");
      // before the proof: the tap saw one record from the phone on the new carrier, its receipt, and the pane nothing
      expect(tap.records.toPc).toBe(1);
      expect(h.pane.received).toEqual([]);
      tap.release("toPhone");
      await until(() => h.pane.received.length === 4, "the keys at the pane");
      pane.type("x");
      await until(() => h.pane.received.length === 5, "the key typed after the proof");
      expect(h.pane.received).toEqual(["a", "ls", "\r", "pwd", "x"]);
      expect(draftIsEmpty(pane.draft)).toBe(true);
    });

    it("(2) a miss and a fresh handshake: nothing typed reaches the PC, the draft holds it for Send", async () => {
      const h = await setup();
      const pane = paneOf(h);
      const { tap } = await provisional(h, pane);
      pane.type("ls"); pane.type("\r"); pane.type("pwd");
      // the PC forgets the session: every later request gets 4011, and the next carrier says hello
      h.table.endAll();
      tap.cut();
      await until(() => h.disconnects === 1, "the stream the hello ends");
      h.clock.advance(0);
      await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the fresh channel and its pane");
      expect(h.pane.received).toEqual([]);
      expect(pane.draft.text.startsWith("a")).toBe(true);
      expect(pane.draft.text).toMatch(/ls.*pwd/);
      expect(pane.draft.text).not.toMatch(/[\r\n]/);
      expect(pane.draft.leftOut).toBe(true);
      const held = pane.draft.text;
      expect(pane.sendDraft()).toBe(true);
      await until(() => h.pane.received.length === 1, "the draft at the pane");
      expect(h.pane.received).toEqual([held]);
    });

    it("(3) a miss and a resume of the same session: a arrives once, the typed text is in the draft", async () => {
      const h = await setup();
      const pane = paneOf(h);
      const { tap } = await provisional(h, pane);
      pane.type("ls"); pane.type("\r");
      const next = h.next("relay");
      tap.cut();
      await next;
      await h.resumed();
      await until(() => h.pane.received.length === 1, "a at the pane");
      expect(h.pane.received).toEqual(["a"]);
      expect(pane.draft.text.trim()).toBe("ls");
      expect(pane.draft.leftOut).toBe(true);
      expect(h.opened("e2ee_hello")).toBe(1);
    });

    it("(5) a key typed while the carrier is down and none is provisional goes to the draft, and is not sent at the proof", async () => {
      const h = await setup();
      const pane = paneOf(h);
      const tap = await cutAndResume(h, { setup: holdAnswer });
      await until(() => h.transport.route === undefined, "the carrier down");
      pane.type("k");
      expect(pane.draft.text).toBe("k");
      const shown = h.provisional();
      holdProof(tap);
      tap.releaseWhere("toPhone", (data) => typeof data === "string");
      await shown;
      pane.type("m");
      tap.release("toPhone");
      await h.resumed();
      expect(h.pane.received).toEqual([]);
      expect(pane.draft.text).toBe("km");
    });

    it("(6) a proof handled at the attempt's deadline, its timer withheld: nothing typed is sent, the text is in the draft", async () => {
      const h = await setup();
      const pane = paneOf(h);
      const { tap, notice } = await provisional(h, pane);
      pane.type("ls");
      await until(() => tap.kept.toPhone.length > 0, "the PC's proof, held");
      withhold(h.clock, notice.deadline);
      h.clock.advance(notice.deadline - h.clock.now());
      tap.release("toPhone");
      await until(() => h.notices.some((each) => each.state === "given-up"), "the miss");
      expect(h.pane.received).toEqual([]);
      expect(pane.draft.text.endsWith("ls")).toBe(true);
      // a, unconfirmed, and a gap past LATE_INPUT_MS by now: the next channel is a fresh one, and a is held for review ahead of ls
      await until(() => h.disconnects === 1, "the stream the hello ends");
      expect(pane.draft.text).toMatch(/^a.*ls$/);
      expect(h.pane.received).toEqual([]);
    });

    it("(7) offline after the keys were typed: the browser reports the network gone and back, and the keys go to the draft", async () => {
      const navigatorWithLine = globalThis.navigator as { onLine?: boolean };
      const descriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, "onLine");
      let online = true;
      Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => online });
      cleanup.push(() => { if (descriptor) Object.defineProperty(globalThis.navigator, "onLine", descriptor); else Reflect.deleteProperty(navigatorWithLine, "onLine"); });
      const h = await setup();
      const pane = paneOf(h);
      const { tap } = await provisional(h, pane);
      pane.type("ls"); pane.type("\r");
      online = false;
      h.socket.noteNetwork();
      online = true;
      h.socket.noteNetwork();
      tap.release("toPhone");
      await h.resumed();
      await until(() => h.pane.received.length === 1, "a at the pane");
      pane.type("x");
      expect(h.pane.received).toEqual(["a"]);
      expect(pane.draft.text).toMatch(/^ls\s*x$/);
      expect(pane.draft.leftOut).toBe(true);
    });

    it("(8) a sleep only the wall clock counted, while typing is unconfirmed: the wake does not resume it, a fresh handshake comes and the PC never receives it", async () => {
      const h = await setup({ wall: true });
      // 0.5 s before the sleep detector's check, the PC's last record
      h.clock.advance(4_500);
      await h.record();
      h.pane.holdReceipts = true;
      holdTyping(h.live);
      expect(h.socket.sendInput(PANE, "x")).toBe(true);
      await until(() => h.live.kept.toPc.length > 0, "x in flight");
      h.sleep(20_500);
      h.clock.advance(500);
      await until(() => h.disconnects === 1, "the stream the hello ends");
      h.clock.advance(0);
      await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the fresh channel and its pane");
      expect([h.pane.received, h.opened("e2ee_resume")]).toEqual([[], 0]);
    });

    it("(9) a sleep while a resume's carrier is provisional: what waits in the pane goes to the draft, and a proof handled afterwards sends nothing", async () => {
      const h = await setup({ wall: true });
      const pane = paneOf(h);
      h.clock.advance(3_000);
      await h.record();
      const { tap } = await provisional(h, pane);
      pane.type("x"); pane.type("\r");
      await until(() => tap.kept.toPhone.length > 0, "the PC's proof, held");
      // the detector's check at 5 s sees 20.5 s more on the wall clock: the attempt's 5 s deadline at 8 s is not reached
      h.sleep(20_500);
      h.clock.advance(2_000);
      tap.release("toPhone");
      await until(() => h.notices.some((notice) => notice.state !== "provisional"), "the attempt's end");
      expect(h.notices.map((notice) => notice.state)).toEqual(["provisional", "given-up"]);
      expect(h.pane.received).toEqual([]);
      expect(pane.draft.text).toContain("x");
    });

    it("(10) a sleep while provisional, and the proof handled before the detector's next check (Astra confirm B2): the proof releases nothing, what was in flight and what waits is not sent", async () => {
      const h = await setup({ wall: true });
      const pane = paneOf(h);
      h.clock.advance(3_000);
      await h.record();
      const { tap } = await provisional(h, pane);
      pane.type("x"); pane.type("\r");
      await until(() => tap.kept.toPhone.length > 0, "the PC's proof, held");
      // 20.5 s on the wall clock alone, and the proof comes before the detector's check at 5 s
      h.sleep(20_500);
      expect(h.clock.now()).toBeLessThan(5_000);
      tap.release("toPhone");
      await until(() => h.notices.some((notice) => notice.state !== "provisional"), "the attempt's end");
      expect(h.notices.map((notice) => notice.state)).toEqual(["provisional", "given-up"]);
      expect(h.pane.received).toEqual([]);
      expect(pane.draft.text).toContain("x");
    });
  });

  describe("Masked input never queued (Q27)", () => {
    for (const outcome of ["a proof", "a miss and a resume", "a miss and a fresh handshake"] as const) {
      it(`refuses a key typed at a masked prompt while provisional at once, and the PC never receives it after ${outcome}`, async () => {
        const h = await setup();
        const pane = paneOf(h);
        const shown = h.provisional();
        const tap = await cutAndResume(h, { setup: holdProof });
        await shown;
        pane.mask(true);
        pane.type("s");
        expect(pane.told).toEqual(["a password is never held for later"]);
        expect(draftIsEmpty(pane.draft)).toBe(true);
        pane.mask(false);
        if (outcome === "a proof") {
          tap.release("toPhone");
          await h.resumed();
        } else {
          if (outcome === "a miss and a fresh handshake") h.table.endAll();
          tap.cut();
          if (outcome === "a miss and a resume") await h.resumed();
          else {
            await until(() => h.disconnects === 1, "the stream the hello ends");
            h.clock.advance(0);
            await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the fresh channel and its pane");
          }
        }
        expect(h.pane.received).toEqual([]);
        expect(draftIsEmpty(pane.draft)).toBe(true);
      });
    }
  });
});

describe("E-02 attempts through the web's RelayTransport, a relay lane and a direct lane", () => {
  const accepted = (h: Harness, gen: number): Promise<void> => until(() => h.events.some((event) => event.type === "accepted" && event.gen === gen), `the PC's accept of ${gen}`);
  const refused = (h: Harness, code: number): Promise<void> => until(() => h.events.some((event) => event.type === "refused" && event.code === code), `the PC's ${code}`);
  /** The carriers opened after `from` with a resume request, as [route, gen]. */
  const resumesSince = (h: Harness, from: number): [string, number | undefined][] =>
    h.taps.slice(from).filter((tap) => tap.opening === "e2ee_resume").map((tap) => [tap.route, request(tap).gen]);

  it("Blackholed relay answer (Sol M2): the relay keeps its answer, the direct lane reads 4010, and the next attempt is direct alone with gen + 1", async () => {
    const h = await setup({ direct: true });
    let direct: Tap | undefined;
    h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
    h.plans.relay.push({ setup: keepAnswer });
    h.live.cut();
    await until(() => direct !== undefined, "the direct lane's socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    await accepted(h, 1);
    direct!.assign();
    await refused(h, 4010);
    const from = h.taps.length;
    h.plans.direct.push({});
    h.clock.advance(RESUME_ANSWER_MS - DIRECT_HEAD_START_MS);
    await h.resumed();
    expect(resumesSince(h, from)).toEqual([["direct", 2]]);
    expect([h.opened("e2ee_hello"), h.transport.route, h.disconnects]).toEqual([1, "direct", 0]);
  });

  it("Handover (Sol2 M1): a direct socket that opens only in the second miss still earns the recovery attempt, direct alone with gen + 2", async () => {
    const h = await setup({ direct: true });
    let firstDirect: Tap | undefined;
    h.plans.direct.push({ assigned: "manual", setup: (tap) => { firstDirect = tap; } });
    h.plans.relay.push({ setup: keepAnswer, pcOnline: true });
    h.live.cut();
    await until(() => firstDirect !== undefined, "the first direct socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    await accepted(h, 1);
    let direct: Tap | undefined;
    h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
    h.plans.relay.push({ setup: keepAnswer, pcOnline: true });
    h.clock.advance(RESUME_ANSWER_MS - DIRECT_HEAD_START_MS);
    await until(() => direct !== undefined, "the second direct socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    await accepted(h, 2);
    direct!.assign();
    await refused(h, 4010);
    const from = h.taps.length;
    h.plans.direct.push({});
    h.clock.advance(RESUME_ANSWER_MS - DIRECT_HEAD_START_MS);
    await h.resumed();
    expect(resumesSince(h, from)).toEqual([["direct", 3]]);
    expect(h.opened("e2ee_hello")).toBe(1);
  });

  it("Recovery attempt, once (Sol3 M1), the first-miss schedule: a recovery attempt that never reaches the PC is the last, and the hello follows", async () => {
    const h = await setup({ direct: true });
    let direct: Tap | undefined;
    h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
    h.plans.relay.push({ setup: keepAnswer });
    h.live.cut();
    await until(() => direct !== undefined, "the direct lane's socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    await accepted(h, 1);
    direct!.assign();
    await refused(h, 4010);
    const from = h.taps.length;
    // the recovery attempt's socket never opens
    h.plans.direct.push({ assigned: "manual" });
    h.clock.advance(RESUME_ANSWER_MS - DIRECT_HEAD_START_MS);
    await until(() => h.taps.length > from, "the recovery attempt's socket");
    h.clock.advance(RESUME_ANSWER_MS);
    await until(() => h.disconnects === 1, "the stream the hello ends");
    h.clock.advance(0);
    await until(() => h.opened("e2ee_hello") === 2, "the hello");
    // the recovery attempt sent no request; no relay lane carried a resume after the first attempt
    expect(resumesSince(h, from)).toEqual([]);
    expect(h.taps.slice(from).filter((tap) => tap.route === "relay" && tap.opening === "e2ee_resume")).toEqual([]);
  });

  describe("Slow direct open (Sol3 M2)", () => {
    it("(1) an `assigned` 1 s after the relay's answer, to an observer: nothing is written on it, it is closed, and the next attempt is direct alone", async () => {
      const h = await setup({ direct: true });
      let direct: Tap | undefined;
      h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
      h.plans.relay.push({ setup: answerThenSilence });
      const notice = h.provisional();
      h.live.cut();
      await until(() => direct !== undefined, "the direct lane's socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      const { deadline } = await notice;
      h.clock.advance(1_000);
      direct!.assign();
      await until(() => !direct!.open, "the observer closed");
      expect([direct!.textsFrom("phone"), direct!.records.toPc]).toEqual([[], 0]);
      const from = h.taps.length;
      h.plans.direct.push({});
      h.clock.advance(deadline - h.clock.now());
      await h.resumed();
      expect(resumesSince(h, from)).toEqual([["direct", 2]]);
      expect(h.opened("e2ee_hello")).toBe(1);
    });

    it("(2) the relay passes the answer and closes before the direct socket opened, twice: the third attempt is direct alone with gen + 2", async () => {
      const h = await setup({ direct: true });
      const directs: Tap[] = [];
      h.plans.direct.push({ assigned: "manual", setup: (tap) => directs.push(tap) }, { assigned: "manual", setup: (tap) => directs.push(tap) });
      h.plans.relay.push({ setup: answerThenCut }, { setup: answerThenCut });
      const from = h.taps.length;
      h.plans.direct.push({});
      h.live.cut();
      await until(() => directs.length === 1, "first direct socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await until(() => directs.length === 2, "second direct socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await h.resumed();
      expect(resumesSince(h, from).filter(([route]) => route === "relay")).toEqual([["relay", 1], ["relay", 2]]);
      expect(resumesSince(h, from).at(-1)).toEqual(["direct", 3]);
      expect(h.opened("e2ee_hello")).toBe(1);
    });

    for (const candidate of ["a direct candidate that fails first", "no direct candidate"] as const) {
      it(`(3) the same two attempts with ${candidate}: the third carrier says hello, and no attempt was direct alone`, async () => {
        const h = await setup({ direct: candidate === "a direct candidate that fails first" });
        h.plans.relay.push({ setup: answerThenCut }, { setup: answerThenCut });
        const from = h.taps.length;
        h.live.cut();
        await until(() => h.disconnects === 1, "the stream the hello ends");
        h.clock.advance(0);
        await until(() => h.opened("e2ee_hello") === 2, "the hello");
        expect(resumesSince(h, from)).toEqual([["relay", 1], ["relay", 2]]);
      });
    }

    it("(4) an honest resume with the same slow socket: the proof ends the open, and no direct socket is open afterwards", async () => {
      const h = await setup({ direct: true });
      let direct: Tap | undefined;
      h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
      h.live.cut();
      await until(() => direct !== undefined, "the direct lane's socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await h.resumed();
      await until(() => !direct!.open, "the observer closed");
      expect([h.transport.route, direct!.textsFrom("phone")]).toEqual(["relay", []]);
    });
  });

  for (const ending of ["closes", "stays silent"] as const) {
    it(`False success (Sol2 M2): a relay that passes the answer on and ${ending} gets one record, mux() refuses while provisional, and the direct attempt resumes under the pending candidate`, async () => {
      const h = await setup({ direct: true });
      let direct: Tap | undefined;
      let relay: Tap | undefined;
      h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
      h.plans.relay.push({ setup: (tap) => { relay = tap; holdAnswer(tap); } });
      h.live.cut();
      await until(() => direct !== undefined, "the direct lane's socket");
      h.clock.advance(DIRECT_HEAD_START_MS);
      await accepted(h, 1);
      direct!.assign();
      await refused(h, 4010);
      // the relay passes its genuine answer on now, and swallows what the phone sends after it
      const notice = h.provisional();
      answerThenSilence(relay!);
      relay!.releaseWhere("toPhone", (data) => typeof data === "string");
      const { deadline } = await notice;
      await expect(h.transport.fetch("/during", { method: "POST" })).rejects.toBeInstanceOf(CarrierDownError);
      expect([h.transport.route, h.socket.connected]).toEqual([undefined, false]);
      await until(() => relay!.records.toPc === 1, "the phone's receipt");
      const from = h.taps.length;
      h.plans.direct.push({});
      if (ending === "closes") relay!.cut();
      else h.clock.advance(deadline - h.clock.now());
      await h.resumed();
      expect(resumesSince(h, from)).toEqual([["direct", 2]]);
      expect(h.events).toContainEqual({ type: "accepted", gen: 2, under: "pending" });
      expect([h.opened("e2ee_hello"), h.http.includes("POST /during"), h.notices.filter((each) => each.state === "proven")]).toEqual([1, false, [{ state: "proven", attempt: 2 }]]);
    });
  }

  it("Stale answer (Sol4 M2) (1): a repeat of the answer handled at the deadline, after the proof, changes nothing", async () => {
    const h = await setup();
    let answers = 0;
    const shown = h.provisional();
    const tap = await cutAndResume(h, { setup: (each) => {
      each.rule = (direction, data) => {
        if (direction === "toPc" && typeof data === "string") return "twice";
        if (direction === "toPhone" && typeof data === "string") return ++answers === 1 ? "pass" : "hold";
        return direction === "toPhone" ? "hold" : "pass";
      };
    } });
    const notice = await shown;
    await until(() => tap.kept.toPhone.some((data) => typeof data === "string") && tap.kept.toPhone.some((data) => typeof data !== "string"), "the repeat and the proof, held");
    h.clock.advance(notice.deadline - h.clock.now() - 1);
    tap.releaseWhere("toPhone", (data) => typeof data !== "string");
    await h.resumed();
    h.clock.advance(1);
    tap.release("toPhone");
    const pane = paneOf(h);
    pane.type("x");
    await until(() => h.pane.received.includes("x"), "a key after the repeat");
    expect([tap.open, h.notices.map((each) => each.state)]).toEqual([true, ["provisional", "proven"]]);
  });

  it("Stale answer (Sol4 M2) (3): an old attempt's answer, or its 4011, handed to its lane while the next attempt waits, changes nothing", async () => {
    const h = await setup();
    let old: Tap | undefined;
    h.plans.relay.push({ pcOnline: true, setup: (tap) => { old = tap; holdAnswer(tap); } });
    let next: Tap | undefined;
    h.plans.relay.push({ setup: (tap) => { next = tap; holdAnswer(tap); } });
    h.live.cut();
    await accepted(h, 1);
    await until(() => old!.kept.toPhone.length > 0, "the old answer, held");
    const heldAnswer = old!.kept.toPhone[0]!;
    h.clock.advance(RESUME_ANSWER_MS);
    await until(() => next !== undefined && next.opening === "e2ee_resume", "the next attempt's request");
    old!.phone.onmessage?.(new MessageEvent("message", { data: heldAnswer }));
    old!.phone.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "e2ee_resume_refused", v: 1, code: 4011, reason: "unknown_session" }) }));
    expect(h.taps.map((tap) => tap.records.toPc).slice(1)).toEqual(h.taps.slice(1).map(() => 0));
    expect(h.notices).toEqual([]);
    next!.release("toPhone");
    await h.resumed();
    expect(h.opened("e2ee_hello")).toBe(1);
  });

  it("Attempt deadline gate (Sol3 M3) (1): an answer handled at the deadline, its timer withheld, is not taken; the next attempt resumes under the base", async () => {
    const h = await setup();
    const tap = await cutAndResume(h, { pcOnline: true, setup: holdAnswer });
    await until(() => tap.kept.toPhone.length > 0, "the answer, held");
    withhold(h.clock, RESUME_ANSWER_MS);
    h.clock.advance(RESUME_ANSWER_MS);
    tap.release("toPhone");
    await h.resumed();
    expect(tap.records.toPc).toBe(0);
    expect(h.events).toContainEqual({ type: "accepted", gen: 2, under: "base" });
    expect(h.notices.filter((notice) => notice.state === "provisional").map((notice) => notice.attempt)).toEqual([2]);
  });

  it("Q5: a deliberate switch to a direct carrier the probe proved is a resume, once the relay is quiet: no hello, no attach", async () => {
    const h = await setup({ direct: true });
    // the probe's socket, then the resume's direct lane
    h.plans.direct.push({}, {});
    const attaches = h.pane.attaches;
    globalThis.dispatchEvent(new Event("online"));
    await h.transport.probeCarrier();
    await until(() => h.taps.some((tap) => tap.route === "direct" && !tap.open), "the probe that proved the direct carrier");
    h.clock.advance(5_000);
    await until(() => h.transport.route === "direct", "the switch");
    const direct = h.taps.filter((tap) => tap.route === "direct");
    expect(direct.filter((tap) => tap.opening === "e2ee_resume")).toHaveLength(1);
    expect([h.taps.filter((tap) => tap.route === "relay" && tap.opening === "e2ee_hello").length, h.disconnects, h.pane.attaches]).toEqual([1, 0, attaches]);
  });

  it("Q5 (Astra round 2): the planned resume tries the address the probe proved first, ahead of two saved ones that assign and stay silent: it resumes direct with no disconnect", async () => {
    const lan = ["192.168.1.20", "192.168.1.21", "192.168.1.22"];
    const h = await setup({ direct: true, carriers: lan.map((host) => `ws://${host}:7444`) });
    // .22 is the PC; .20 and .21 close on a probe's hello at once, and take a resume's socket and never answer it
    const silent = (tap: Tap): void => {
      if (tap.url.includes(lan[2]!)) return;
      tap.rule = (direction, data) => {
        if (direction === "toPc" && typeof data === "string" && (JSON.parse(data) as { type?: string }).type === "e2ee_hello") queueMicrotask(() => tap.cut());
        return "swallow";
      };
    };
    for (let count = 0; count < 12; count++) h.plans.direct.push({ setup: silent });
    const attaches = h.pane.attaches;
    globalThis.dispatchEvent(new Event("online"));
    await h.transport.probeCarrier();
    await until(() => h.taps.some((tap) => tap.route === "direct" && tap.url.includes(lan[2]!) && !tap.open), "the probe that proved .22");
    // no new relay carrier: the switch has the direct addresses alone
    for (let count = 0; count < 4; count++) h.plans.relay.push({ refuse: true });
    h.clock.advance(5_000);
    const resumes = (): Tap[] => h.taps.filter((tap) => tap.route === "direct" && tap.opening === "e2ee_resume");
    await until(() => resumes().length >= 2 || h.transport.route === "direct", "the planned resume's direct requests");
    expect(resumes()[0]!.url).toContain(lan[2]!);
    await until(() => h.transport.route === "direct", "the direct resume");
    expect([h.taps.filter((tap) => tap.route === "relay" && tap.opening === "e2ee_hello").length, h.disconnects, h.pane.attaches]).toEqual([1, 0, attaches]);
  });

  it("Q5 (Astra round 3): a relay lost before the quiet gate switched is no planned switch: the resume races the saved order, and reaches the address that serves the PC now", async () => {
    const lan = ["192.168.1.20", "192.168.1.21", "192.168.1.22"];
    const h = await setup({ direct: true, carriers: lan.map((host) => `ws://${host}:7444`) });
    // before the handover .22 is the PC; after it .21 is, and the other two close on a probe's hello at once and take a
    // resume's socket without ever answering it
    let pc = lan[2]!;
    const silent = (tap: Tap): void => {
      if (tap.url.includes(pc)) return;
      tap.rule = (direction, data) => {
        if (direction === "toPc" && typeof data === "string" && (JSON.parse(data) as { type?: string }).type === "e2ee_hello") queueMicrotask(() => tap.cut());
        return "swallow";
      };
    };
    for (let count = 0; count < 12; count++) h.plans.direct.push({ setup: silent });
    // the quiet gate a proof starts (closeWhenIdle): its first check runs as it is entered
    const view = h.transport as unknown as { closeWhenIdle: (...args: never[]) => Promise<void> };
    const gate = view.closeWhenIdle.bind(h.transport);
    let gated = 0;
    view.closeWhenIdle = (...args: never[]) => { const checks = gate(...args); gated++; signal(); return checks; };
    const attaches = h.pane.attaches;
    globalThis.dispatchEvent(new Event("online"));
    await h.transport.probeCarrier();
    await until(() => gated > 0, "the quiet gate the proof of .22 started");
    // its first check found the relay busy: the relay still carries the session when it goes
    expect(h.transport.route).toBe("relay");
    pc = lan[1]!;
    for (let count = 0; count < 4; count++) h.plans.relay.push({ refuse: true });
    h.taps.find((tap) => tap.route === "relay" && tap.open)!.cut();
    const resumes = (): Tap[] => h.taps.filter((tap) => tap.route === "direct" && tap.opening === "e2ee_resume");
    await until(() => resumes().length >= 2 || h.transport.route === "direct", "the resume's direct requests");
    expect(resumes().slice(0, 2).map((tap) => tap.url.replace(/^ws:\/\/([^:]+):.*$/, "$1"))).toEqual([lan[0]!, lan[1]!]);
    await until(() => h.transport.route === "direct", "the direct resume on .21");
    expect([h.taps.filter((tap) => tap.route === "relay" && tap.opening === "e2ee_hello").length, h.disconnects, h.pane.attaches]).toEqual([1, 0, attaches]);
  });

  const hostOf = (tap: Tap): string => tap.url.replace(/^ws:\/\/([^:]+):.*$/, "$1");

  /**
   * Direct addresses where only those `serves` names serve the PC: any other closes on a probe's hello at once, and takes
   * a resume's socket without ever answering it. Each socket is decided when it opens.
   */
  function servedBy(h: Harness, serves: (host: string) => boolean): void {
    const silent = (tap: Tap): void => {
      if (serves(hostOf(tap))) return;
      tap.rule = (direction, data) => {
        if (direction === "toPc" && typeof data === "string" && (JSON.parse(data) as { type?: string }).type === "e2ee_hello") queueMicrotask(() => tap.cut());
        return "swallow";
      };
    };
    for (let count = 0; count < 16; count++) h.plans.direct.push({ setup: silent });
  }

  /** Counts the quiet gates a proof starts (closeWhenIdle), each as it is entered. */
  function gates(h: Harness): { readonly entered: number } {
    const view = h.transport as unknown as { closeWhenIdle: (...args: never[]) => Promise<void> };
    const gate = view.closeWhenIdle.bind(h.transport);
    const seen = { entered: 0 };
    view.closeWhenIdle = (...args: never[]) => { const checks = gate(...args); seen.entered++; signal(); return checks; };
    return seen;
  }

  const directResumesSince = (h: Harness, from: number): Tap[] => h.taps.slice(from).filter((tap) => tap.route === "direct" && tap.opening === "e2ee_resume");

  it("Q5 (Astra round 4, a): the preference a planned switch earned ends with its resume: the next loss, .21 serving, races the saved order and stays attached", async () => {
    const lan = ["192.168.1.20", "192.168.1.21", "192.168.1.22"];
    const h = await setup({ direct: true, carriers: lan.map((host) => `ws://${host}:7444`) });
    let pc = lan[2]!;
    servedBy(h, (host) => host === pc);
    const attaches = h.pane.attaches;
    for (let count = 0; count < 8; count++) h.plans.relay.push({ refuse: true });
    globalThis.dispatchEvent(new Event("online"));
    await h.transport.probeCarrier();
    await until(() => h.taps.some((tap) => tap.route === "direct" && hostOf(tap) === lan[2] && !tap.open), "the probe that proved .22");
    h.clock.advance(5_000);
    await until(() => h.transport.route === "direct", "the planned switch's direct resume on .22");
    // the PC moves to .21, and the carrier on .22 goes with the network
    pc = lan[1]!;
    const from = h.taps.length;
    h.taps.find((tap) => tap.route === "direct" && tap.open && tap.opening === "e2ee_resume")!.cut();
    await until(() => directResumesSince(h, from).length >= 2 || h.transport.route === "direct", "the next resume's direct requests");
    expect(directResumesSince(h, from).slice(0, 2).map(hostOf)).toEqual([lan[0]!, lan[1]!]);
    await until(() => h.transport.route === "direct", "the direct resume on .21");
    expect([h.disconnects, h.pane.attaches]).toEqual([0, attaches]);
  });

  it("Q5 (Astra round 4, b): two proofs in their gates, the Tailscale one silent at the release: the planned resume tries each kind's proven address, and resumes on LAN .22", async () => {
    const lan = ["192.168.1.20", "192.168.1.22"];
    const tailscale = "100.64.1.22";
    const h = await setup({ direct: true, carriers: [...lan, tailscale].map((host) => `ws://${host}:7444`) });
    // both .22 addresses serve the PC until the release; then the Tailscale one goes silent
    let serving = [lan[1]!, tailscale];
    servedBy(h, (host) => serving.includes(host));
    const seen = gates(h);
    for (let count = 0; count < 8; count++) h.plans.relay.push({ refuse: true });
    const attaches = h.pane.attaches;
    globalThis.dispatchEvent(new Event("online"));
    await h.transport.probeCarrier();
    await until(() => seen.entered >= 2, "both proofs' quiet gates");
    expect(h.transport.route).toBe("relay");
    serving = [lan[1]!];
    const from = h.taps.length;
    h.clock.advance(5_000);
    await until(() => h.transport.route === "direct" || directResumesSince(h, from).length >= 2, "the planned resume's direct requests");
    expect(directResumesSince(h, from).map(hostOf)).toContain(lan[1]!);
    await until(() => h.transport.route === "direct", "the direct resume on LAN .22");
    expect([h.disconnects, h.pane.attaches]).toEqual([0, attaches]);
  });

  // renew() closes the channel at once for resume, while its close still drains: the gate's check then finds the relay
  // its own and quiet, and closes it rather than suspending it, so no suspension of it ever starts
  it.each([
    ["renewed a turn before the gate's check", (h: Harness) => { h.clock.advance(4_999); void h.transport.renew(); return Promise.resolve().then(() => h.clock.advance(1)); }],
    ["renewed once the gate's check was woken, before it went on", (h: Harness) => { h.clock.advance(5_000); void h.transport.renew(); return Promise.resolve(); }],
  ] as const)("Q5 (Astra round 5): a gate that closes the relay a renew retired starts no planned switch (%s): the next session's loss, .21 serving, races the saved order", async (_when: string, renewAtGate: (h: Harness) => Promise<void>) => {
    const lan = ["192.168.1.20", "192.168.1.21", "192.168.1.22"];
    const h = await setup({ direct: true, carriers: lan.map((host) => `ws://${host}:7444`) });
    let pc = lan[2]!;
    servedBy(h, (host) => host === pc);
    const seen = gates(h);
    globalThis.dispatchEvent(new Event("online"));
    await h.transport.probeCarrier();
    await until(() => seen.entered > 0, "the quiet gate the proof of .22 started");
    const hellos = (): number => h.taps.filter((tap) => tap.route === "relay" && tap.opening === "e2ee_hello").length;
    await renewAtGate(h);
    // no address serves the PC until the cut: the renewed session stays on the relay, with no proof and no switch of its own
    pc = "";
    await until(() => h.disconnects === 1, "the stream renew ends");
    h.clock.advance(RETRY_FIRST_MS);
    await until(() => hellos() === 2 && h.transport.route === "relay" && h.socket.connected, "the renewed session on the relay");
    const disconnects = h.disconnects;
    const attaches = h.pane.attaches;
    pc = lan[1]!;
    for (let count = 0; count < 8; count++) h.plans.relay.push({ refuse: true });
    const from = h.taps.length;
    h.taps.filter((tap) => tap.route === "relay" && tap.open).at(-1)!.cut();
    await until(() => directResumesSince(h, from).length >= 2 || h.transport.route === "direct", "the new session's resume requests");
    expect(directResumesSince(h, from).slice(0, 2).map(hostOf)).toEqual([lan[0]!, lan[1]!]);
    await until(() => h.transport.route === "direct", "the direct resume on .21");
    expect([hellos(), h.disconnects, h.pane.attaches]).toEqual([2, disconnects, attaches]);
  });

  /** The blackholed first attempt: the relay keeps its answer and the direct lane reads 4010, so the recovery attempt is next. */
  async function blackholed(h: Harness): Promise<void> {
    let direct: Tap | undefined;
    h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
    h.plans.relay.push({ setup: keepAnswer });
    h.live.cut();
    await until(() => direct !== undefined, "the direct lane's socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    await accepted(h, 1);
    direct!.assign();
    await refused(h, 4010);
  }

  it("Direct budget (Sol 3): the recovery attempt's lane read its `assigned` and took its answer; a proof 2 s in, inside the attempt's deadline, resumes", async () => {
    const h = await setup({ direct: true });
    await blackholed(h);
    let recovery: Tap | undefined;
    h.plans.direct.push({ setup: (tap) => { recovery = tap; holdProof(tap); } });
    h.clock.advance(RESUME_ANSWER_MS - DIRECT_HEAD_START_MS);
    await until(() => recovery !== undefined && recovery.kept.toPhone.length > 0, "the recovery attempt's proof, held");
    // past the direct budget of 1.5 s, before the attempt's deadline of 5 s
    h.clock.advance(2_000);
    recovery!.release("toPhone");
    await h.resumed();
    expect([h.opened("e2ee_hello"), h.transport.route, h.disconnects]).toEqual([1, "direct", 0]);
  });

  it("Queued lane (Sol 2): the recovery attempt's first two candidates fail at once; the third still gets its turn and resumes", async () => {
    const third = "ws://192.168.1.22:7444";
    const h = await setup({ direct: true, carriers: [DIRECT, DIRECT_TWO, third] });
    await blackholed(h);
    const from = h.taps.length;
    h.plans.direct.push({ refuse: true }, { refuse: true }, {});
    h.clock.advance(RESUME_ANSWER_MS - DIRECT_HEAD_START_MS);
    await h.resumed();
    expect(resumesSince(h, from)).toEqual([["direct", 2]]);
    expect(h.opened("e2ee_hello")).toBe(1);
  });
});

describe("Open witness (Sol4 M1), through the real direct socket factory over the app's plugin", () => {
  const relaysSince = (h: Harness, from: number): number[] =>
    h.taps.slice(from).filter((tap) => tap.route === "relay" && tap.opening === "e2ee_resume").map((tap) => request(tap).gen!);

  it("(1) a socket the plugin named that never read its `assigned` is no open: after one such miss every lane races, after two the recovery attempt", async () => {
    const h = await setup({ direct: true, plugin: true });
    const directs: Tap[] = [];
    h.plans.direct.push({ assigned: "manual", setup: (tap) => directs.push(tap) }, { assigned: "manual", setup: (tap) => directs.push(tap) });
    h.plans.relay.push({ setup: answerThenCut }, { setup: answerThenCut });
    const from = h.taps.length;
    h.plans.direct.push({});
    h.live.cut();
    await until(() => directs.length === 1, "first direct socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    await until(() => directs.length === 2, "second direct socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    await h.resumed();
    // the second attempt raced the relay again; the third was the direct lanes alone
    expect(relaysSince(h, from)).toEqual([1, 2]);
    expect(h.transport.route).toBe("direct");
    expect(h.opened("e2ee_hello")).toBe(1);
  });

  it("(2) an `assigned` read 1 s after the relay's answer, by an observer: nothing is written on it, it is closed, and the recovery attempt follows the miss", async () => {
    const h = await setup({ direct: true, plugin: true });
    let direct: Tap | undefined;
    h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
    h.plans.relay.push({ setup: answerThenSilence });
    const notice = h.provisional();
    h.live.cut();
    await until(() => direct !== undefined, "the direct lane's socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    const { deadline } = await notice;
    h.clock.advance(1_000);
    direct!.assign();
    await until(() => !direct!.open, "the observer closed");
    expect([direct!.textsFrom("phone"), direct!.records.toPc]).toEqual([[], 0]);
    const from = h.taps.length;
    h.plans.direct.push({});
    h.clock.advance(deadline - h.clock.now());
    await h.resumed();
    expect(relaysSince(h, from)).toEqual([]);
    expect(h.transport.route).toBe("direct");
  });

  it("(3) the relay closes before `assigned`: a cut, and an `assigned` the closed observer is given afterwards changes nothing in the next attempt", async () => {
    const h = await setup({ direct: true, plugin: true });
    let direct: Tap | undefined;
    h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
    h.plans.relay.push({ setup: answerThenCut });
    const from = h.taps.length;
    const second = h.plans.relay.length;
    h.plans.relay.push({ setup: holdAnswer });
    h.live.cut();
    await until(() => direct !== undefined, "the direct lane's socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    await until(() => relaysSince(h, from).length === 2, "the next attempt's relay lane");
    direct!.assign();
    expect(direct!.open).toBe(false);
    // the next attempt is a race on every lane, not the recovery attempt
    expect([relaysSince(h, from), second]).toEqual([[1, 2], 1]);
  });

  it("(4) a first frame that is no valid `assigned`: that lane failed, neither an open nor a cut, and two such misses give the hello", async () => {
    const h = await setup({ direct: true, plugin: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      h.plans.direct.push({ assigned: "manual", setup: (tap) => tap.push(JSON.stringify({ type: "nope" })) });
      h.plans.relay.push({ setup: answerThenCut });
    }
    h.live.cut();
    await until(() => h.disconnects === 1, "the stream the hello ends");
    h.clock.advance(0);
    await until(() => h.opened("e2ee_hello") === 2, "the hello");
    expect(h.taps.filter((tap) => tap.route === "direct").every((tap) => tap.textsFrom("phone").length === 0)).toBe(true);
  });

  it("(5) an observer takes no second frame, and an `assigned` handled at the deadline with the timer withheld is no open", async () => {
    const h = await setup({ direct: true, plugin: true });
    let direct: Tap | undefined;
    h.plans.direct.push({ assigned: "manual", setup: (tap) => { direct = tap; } });
    h.plans.relay.push({ setup: answerThenSilence });
    const notice = h.provisional();
    h.live.cut();
    await until(() => direct !== undefined, "the direct lane's socket");
    h.clock.advance(DIRECT_HEAD_START_MS);
    const { deadline } = await notice;
    const [expire] = withhold(h.clock, deadline);
    h.clock.advance(deadline - h.clock.now());
    direct!.assign();
    direct!.push(JSON.stringify({ type: "assigned", connection_id: "1".repeat(32) }));
    await until(() => !direct!.open, "the observer closed");
    const from = h.taps.length;
    h.plans.relay.push({ setup: holdAnswer });
    expire!();
    // not opened in time: the first miss is followed by a race on every lane, not by the recovery attempt
    await until(() => relaysSince(h, from).length === 1, "the next attempt's relay lane");
    expect(direct!.textsFrom("phone")).toEqual([]);
  });

  for (const free of ["2 s into the recovery attempt", "past its deadline"] as const) {
    it(`(6) delayed native close: the plugin keeps both places after the observers closed, ${free}; the recovery attempt asks only once they are free`, async () => {
      const h = await setup({ direct: true, plugin: true, carriers: [DIRECT, DIRECT_TWO] });
      const observers: Tap[] = [];
      h.plans.direct.push({ assigned: "manual", setup: (tap) => observers.push(tap) }, { assigned: "manual", setup: (tap) => observers.push(tap) });
      h.plans.relay.push({ setup: answerThenSilence });
      const notice = h.provisional();
      h.live.cut();
      await until(() => observers.length === 2, "both direct sockets");
      h.clock.advance(DIRECT_HEAD_START_MS);
      const { deadline } = await notice;
      // both observers read their `assigned` 1 s in, inside the direct budget, and are closed; the plugin keeps their places
      // until 2 s into the recovery attempt that starts at the deadline, or past that attempt's deadline
      h.clock.advance(1_000);
      h.plugin.releaseAfter = deadline + (free === "past its deadline" ? RESUME_ANSWER_MS : 2_000) - h.clock.now();
      for (const observer of observers) observer.assign();
      await until(() => observers.every((observer) => !observer.open), "both observers closed");
      const from = h.taps.length;
      h.plans.direct.push({}, {});
      h.clock.advance(deadline - h.clock.now());
      await until(() => attemptOf(h) === 2, "the recovery attempt");
      if (free === "2 s into the recovery attempt") {
        h.clock.advance(2_000);
        await h.resumed();
        const asked = h.taps.slice(from).filter((tap) => tap.route === "direct");
        expect(asked.length).toBeGreaterThan(0);
        expect(asked.every((tap) => tap.openedAt === deadline + 2_000)).toBe(true);
        expect([h.opened("e2ee_hello"), h.transport.route]).toEqual([1, "direct"]);
      } else {
        h.clock.advance(RESUME_ANSWER_MS);
        await until(() => h.disconnects === 1, "the stream the hello ends");
        h.clock.advance(0);
        await until(() => h.opened("e2ee_hello") === 2, "the hello");
        // the recovery attempt never got a place: no carrier after the first attempt carried a resume, and no fourth attempt
        expect(h.taps.slice(from).filter((tap) => tap.opening === "e2ee_resume")).toEqual([]);
      }
    });
  }
});

describe("Half-open carrier (M5)", () => {
  it("drop asks the transport first: a carrier that swallows everything is resumed under the stream, with no attach and no repaint", async () => {
    const h = await setup();
    const attaches = h.pane.attaches;
    jest.useFakeTimers();
    cleanup.push(() => jest.useRealTimers());
    h.live.rule = () => "swallow";
    // the terminal socket's probe, its second ping, then its drop
    h.socket.wake();
    jest.advanceTimersByTime(3_000);
    jest.advanceTimersByTime(3_000);
    // the transport's own probe of the carrier finds it dead, and the session is held for a resume
    h.clock.advance(3_000);
    await h.resumed();
    await until(() => h.socket.canInput(PANE), "the probe's pong after the resume");
    expect([h.opened("e2ee_resume"), h.pane.attaches - attaches, h.disconnects]).toEqual([1, 0, 0]);
  });
});

describe("Queued input at the deadline (Sol4 M3)", () => {
  /** An attempt from 0 s whose answer is taken at `answerAt`, with `ls` and Enter typed 0.1 s later waiting in the pane, and the proof held. */
  async function waiting(h: Harness, pane: ReturnType<typeof paneOf>, answerAt = 1_000) {
    const shown = h.provisional();
    const tap = await cutAndResume(h, { setup: holdAnswer });
    await until(() => tap.kept.toPhone.length > 0, "the answer, held");
    h.clock.advance(answerAt);
    holdProof(tap);
    tap.releaseWhere("toPhone", (data) => typeof data === "string");
    const notice = await shown;
    h.clock.advance(100);
    pane.type("ls"); pane.type("\r");
    await until(() => tap.kept.toPhone.length > 0, "the proof, held");
    return { tap, notice };
  }

  it("(1) a proof 1 ms before the deadline with the gate open: the PC's pane receives ls and Enter, each once", async () => {
    const h = await setup();
    const pane = paneOf(h);
    const { tap, notice } = await waiting(h, pane);
    h.clock.advance(notice.deadline - 1 - h.clock.now());
    tap.release("toPhone");
    await until(() => h.pane.received.length === 2, "the keys at the pane");
    expect(h.pane.received).toEqual(["ls", "\r"]);
  });

  for (const pong of ["before the deadline", "after it"] as const) {
    it(`(2) the same proof while the terminal socket's ping is out: nothing of the list goes, not even at the pong ${pong}`, async () => {
      const h = await setup();
      const pane = paneOf(h);
      jest.useFakeTimers();
      cleanup.push(() => jest.useRealTimers());
      h.pane.holdPongs = true;
      h.socket.wake();
      await until(() => h.pane.heldPongs.length === 1, "the ping out");
      const { tap, notice } = await waiting(h, pane);
      h.clock.advance(notice.deadline - 1 - h.clock.now());
      tap.release("toPhone");
      await h.resumed();
      expect(pane.draft.text.trim()).toBe("ls");
      expect(pane.draft.leftOut).toBe(true);
      if (pong === "after it") h.clock.advance(1);
      h.releasePongs();
      await until(() => h.socket.canInput(PANE), "the pong");
      expect(h.pane.received).toEqual([]);
    });
  }

  it("(3) a proof handled in time whose notice reaches the pane only at the deadline: nothing is sent, the text is in the draft", async () => {
    const h = await setup();
    const pane = paneOf(h, { holdNotices: true });
    const { tap, notice } = await waiting(h, pane);
    h.clock.advance(notice.deadline - 1 - h.clock.now());
    tap.release("toPhone");
    await h.resumed();
    withhold(h.clock, notice.deadline);
    h.clock.advance(1);
    pane.deliverHeld();
    expect(h.pane.received).toEqual([]);
    expect(pane.draft.text.trim()).toBe("ls");
  });

  it("(4) the list's one timer is due at the earlier of its own limit and the attempt's deadline", async () => {
    const h = await setup();
    const pane = paneOf(h);
    const { notice } = await waiting(h, pane, 4_000);
    expect(pane.listTimers.at(-1)).toBe(notice.deadline);
    expect(notice.deadline).toBe(5_000);
  });

  it("(5) a proof's notice that names another attempt sends nothing and leaves the list as it was", async () => {
    const h = await setup();
    const pane = paneOf(h);
    const { notice } = await waiting(h, pane);
    pane.list.carrier({ state: "proven", attempt: notice.attempt + 1 });
    expect(pane.list.pane).toBe(PANE);
    expect(h.pane.received).toEqual([]);
    expect(draftIsEmpty(pane.draft)).toBe(true);
  });
});

describe("Review round 1 (Sol + Astra)", () => {
  /** Holds what the PC sends on `tap` as records (its pongs and proofs), and lets every text through. */
  const quietToPhone = (tap: Tap): void => { tap.rule = (direction, data) => direction === "toPhone" && typeof data !== "string" ? "hold" : "pass"; };

  for (const routed of ["own", "second"] as const) {
    describe(`Hosted app (Astra 1): the shell's routed transport, to ${routed === "own" ? "the page's own PC" : "a second PC the page routes to"}`, () => {
      it("a key at a masked prompt in flight, then a cut and a gap of 3 s: a fresh handshake, and the PC never receives it", async () => {
        const h = await setup({ routed });
        h.pane.holdReceipts = true;
        holdTyping(h.live);
        expect(h.socket.sendInput(PANE, "p", false, false, true)).toBe(true);
        await until(() => h.live.kept.toPc.length > 0, "the key in flight");
        h.network.down = true;
        h.live.cut();
        await until(() => (h.transport as unknown as { cancelRetry?: unknown }).cancelRetry !== undefined, "the first attempt's pause");
        h.clock.advance(3_000);
        h.network.down = false;
        h.transport.reconnectNow();
        await until(() => h.disconnects === 1, "the stream the hello ends");
        h.clock.advance(0);
        await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the fresh channel and its pane");
        expect([h.pane.received, h.opened("e2ee_resume")]).toEqual([[], 0]);
      });

      it("a resume's notices reach the socket, and the stream outlives the carrier", async () => {
        const h = await setup({ routed });
        const told: string[] = [];
        h.socket.onCarrier((notice) => { told.push(notice.state); });
        const attaches = h.pane.attaches;
        await cutAndResume(h);
        await h.resumed();
        await until(() => told.includes("up"), "the stream told it is up again");
        expect(told.filter((state) => state !== "up")).toEqual(["provisional", "proven"]);
        expect([h.disconnects, h.pane.attaches - attaches]).toEqual([0, 0]);
      });
    });
  }

  it("Stuck stream (Sol 1, Astra 5): the terminal's pongs stop while the carrier answers its own: the stream is replaced, and the session is not resumed", async () => {
    const h = await setup();
    const attaches = h.pane.attaches;
    jest.useFakeTimers();
    cleanup.push(() => jest.useRealTimers());
    h.pane.holdPongs = true;
    // the terminal socket's probe, its second ping, then its drop, which asks the carrier first
    h.socket.wake();
    jest.advanceTimersByTime(3_000);
    jest.advanceTimersByTime(3_000);
    await until(() => h.disconnects === 1, "the stuck stream dropped");
    h.pane.holdPongs = false;
    await until(() => h.pane.attaches === attaches + 1 && h.socket.canInput(PANE), "the new stream attached");
    expect([h.opened("e2ee_hello"), h.opened("e2ee_resume")]).toEqual([1, 0]);
  });

  it("Replacement lost (Astra 3): the carrier a proof just made live goes before the transport took the proof up: that loss is a suspension of its own, and the session resumes again", async () => {
    const h = await setup();
    const tap = await cutAndResume(h, { setup: holdProof });
    await until(() => tap.kept.toPhone.length > 0, "the proof, held");
    const attempt = (h.transport as unknown as { channel: { resume: { current: ClientResumeAttempt } } }).channel.resume.current;
    // in the task that proves the attempt: its carrier's close is queued ahead of the transport's continuation
    attempt.onOver(() => { if (attempt.proven) { h.plans.relay.push({}); tap.cut(); } });
    tap.release("toPhone");
    await until(() => h.opened("e2ee_resume") === 2, "a second resume");
    await h.resumed();
    expect([h.opened("e2ee_hello"), h.disconnects]).toEqual([1, 0]);
  });

  it("Head start (Sol 2, Astra 4): the one direct address fails at once: the relay lane still runs in that attempt and resumes it", async () => {
    const h = await setup({ direct: true });
    const from = h.taps.length;
    h.live.cut();
    await h.resumed();
    expect(h.taps.slice(from).filter((tap) => tap.opening === "e2ee_resume").map((tap) => tap.route)).toEqual(["relay"]);
    expect([h.opened("e2ee_hello"), h.transport.route]).toEqual([1, "relay"]);
  });

  it("Missed PONG (Sol 5, the clock answer): the engine's PONG deadline runs out before any wake check: the carrier is suspended and the same stream resumes", async () => {
    const h = await setup();
    const attaches = h.pane.attaches;
    quietToPhone(h.live);
    void h.record();
    // the PONG deadline, with no wake check before it: the clock jumps as a clock that ran during a sleep does
    h.clock.advance(60_000);
    await h.resumed();
    expect([h.opened("e2ee_hello"), h.opened("e2ee_resume"), h.disconnects, h.pane.attaches - attaches]).toEqual([1, 1, 0, 0]);
    expect(h.socket.sendInput(PANE, "x")).toBe(true);
    await until(() => h.pane.received.includes("x"), "a key on the resumed stream");
  });

  it("Missed PONG, a PC that let the session go meanwhile: the resume is refused and a fresh handshake follows", async () => {
    const h = await setup();
    quietToPhone(h.live);
    void h.record();
    h.clock.advance(60_000);
    h.table.endAll();
    await until(() => h.disconnects === 1, "the stream the hello ends");
    h.clock.advance(0);
    await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the fresh channel and its pane");
  });

  it("Backoff (Astra 6): with the network down, the pause between attempts never runs past the window: the session is let go when its window ends", async () => {
    const h = await setup();
    const view = h.transport as unknown as { resuming?: unknown; cancelRetry?: unknown; channel?: { resume?: { lostAt?: number; windowMs: number } } };
    h.network.down = true;
    h.live.cut();
    await until(() => view.resuming !== undefined && view.channel?.resume?.lostAt !== undefined, "the session held");
    const end = view.channel!.resume!.lostAt! + view.channel!.resume!.windowMs;
    let endedAt: number | undefined;
    while (endedAt === undefined) {
      // each attempt finds no carrier and pauses: time moves on to the next timer once the loop waits on one
      await until(() => view.resuming === undefined || view.cancelRetry !== undefined, "the loop's pause");
      if (view.resuming === undefined) { endedAt = h.clock.now(); break; }
      const due = Math.min(...[...h.clock.tasks.values()].map((task) => task.at));
      h.clock.advance(due - h.clock.now());
    }
    expect(endedAt).toBeLessThanOrEqual(end);
  });
});

describe("Review round 2 (Astra confirm)", () => {
  it("Window across a sleep (B3): offline and suspended, a sleep the monotonic clock did not count takes the wall clock past the window: the wake lets the session go, and no attempt follows", async () => {
    const h = await setup({ wall: true });
    const view = h.transport as unknown as { resuming?: unknown; cancelRetry?: unknown; channel?: { resume?: { windowMs: number } } };
    const lostAt = h.clock.now();
    h.network.down = true;
    h.live.cut();
    await until(() => view.resuming !== undefined && view.cancelRetry !== undefined, "the loop's pause, offline");
    const windowMs = view.channel!.resume!.windowMs;
    const gen = attemptOf(h);
    // at the detector's check at 5 s: 15 s past the window on the wall clock, 5 s since the loss on the monotonic one
    h.sleep(windowMs + 15_000 - (5_000 - lostAt));
    h.clock.advance(5_000 - h.clock.now());
    await until(() => view.resuming === undefined || attemptOf(h) !== gen, "the session let go, or its next attempt");
    expect(view.resuming).toBeUndefined();
  });

  it("Refusal stands (B4): a 4012 recorded while the session runs on its one direct carrier: when that carrier goes, no resume lane opens, and the transport stands down", async () => {
    const h = await setup({ direct: true });
    // the session moves to its direct carrier: the relay finds none, the direct lane resumes it
    h.plans.relay.push({ refuse: true });
    h.plans.direct.push({});
    h.live.cut();
    await h.resumed();
    expect(h.transport.route).toBe("direct");
    // the record the relay's 4012 writes while the one direct try is under way (pcRefusals)
    refusePc(h.offer.server_id, new SecurityOfferChangedError("relay"));
    cleanup.push(() => clearPcRefusal(h.offer.server_id));
    const from = h.taps.length;
    h.plans.relay.push({});
    h.plans.direct.push({});
    h.live.cut();
    await until(() => h.taps.length > from || h.disconnects === 1, "a lane, or the stream's end");
    expect(h.taps.length).toBe(from);
    expect((h.transport as unknown as { stopped: boolean }).stopped).toBe(true);
  });

  it("Votes per session (B5): a POST of the first session whose body is still being read, a fresh hello, then the idle second session loses its carrier for 3 s: it resumes, and the old POST is never sent", async () => {
    // Firefox: no Request.body, so the transport reads the body before it opens the request
    let ready = (): void => {};
    const prepared = new Promise<void>((resolve) => { ready = resolve; });
    let asked = false;
    const native = globalThis.Request;
    globalThis.Request = class FirefoxRequest extends native {
      override get body(): null { return undefined as unknown as null; }
      override async blob(): Promise<Blob> {
        if (!this.url.endsWith("/prepared")) return super.blob();
        asked = true;
        signal();
        await prepared;
        return super.blob();
      }
    };
    cleanup.push(() => { globalThis.Request = native; });
    const h = await setup();
    const outcome = h.transport.fetch("/prepared", { method: "POST", body: "x" }).then(() => null, (error: unknown) => error);
    await until(() => asked, "the body being read");
    globalThis.Request = native;
    const renewed = h.transport.renew();
    await until(() => h.disconnects === 1, "the stream renew ends");
    h.clock.advance(RETRY_FIRST_MS);
    await bounded(renewed, WAIT, "the second session");
    await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE), "the second session's pane");
    h.plans.relay.push({});
    expect(await gapThenBack(h, 3_000)).toBe("resume");
    await h.resumed();
    ready();
    expect(await bounded(outcome, WAIT, "the old POST's outcome")).toBeInstanceOf(CarrierDownError);
    await h.record();
    expect(h.http).not.toContain("POST /prepared");
    expect(h.opened("e2ee_hello")).toBe(2);
  });
});

describe("Review round 3 (Astra confirm 2): time a sleep took counts however short, wherever the attempt's time is read", () => {
  /** An empty stream, the PC's last record at 3 s, then a cut: x typed while the next carrier is provisional, its proof held. */
  async function waitingForProof(h: Harness) {
    const pane = paneOf(h);
    h.clock.advance(3_000);
    await h.record();
    const shown = h.provisional();
    const tap = await cutAndResume(h, { setup: holdProof });
    const notice = await shown;
    pane.type("x");
    await until(() => tap.kept.toPhone.length > 0, "the PC's proof, held");
    return { pane, tap, notice };
  }

  it("astra12-release-clock (1): a proof taken in time, then a sleep of 20.5 s at the route change before the pane hears it: what waits goes to the draft, not to the PC", async () => {
    const h = await setup({ wall: true });
    const { pane, tap, notice } = await waitingForProof(h);
    const core = (h.transport as unknown as { channel: { resume: { state: string } } }).channel.resume;
    let slept = false;
    // the route change resumed() publishes before the proven notice: the session is live by then
    h.transport.onRouteChange(() => { if (!slept && core.state === "live") { slept = true; h.sleep(20_500); } });
    tap.release("toPhone");
    await until(() => h.notices.some((each) => each.state !== "provisional"), "the attempt's end");
    expect([slept, h.clock.now(), notice.deadline]).toEqual([true, 3_000, 8_000]);
    expect(h.notices.map((each) => each.state)).toEqual(["provisional", "proven"]);
    expect(pane.draft.text).toBe("x");
    await h.record();
    expect(h.pane.received).toEqual([]);
  });

  it("astra12-release-clock (2): a pause of 7 s before the proof, under the wake detector's threshold and over the attempt's 5 s: the proof is a miss, and what waits goes to the draft", async () => {
    const h = await setup({ wall: true });
    const { pane, tap, notice } = await waitingForProof(h);
    h.sleep(7_000);
    tap.release("toPhone");
    await until(() => h.notices.some((each) => each.state !== "provisional"), "the attempt's end");
    expect([h.clock.now(), notice.deadline]).toEqual([3_000, 8_000]);
    expect(h.notices.map((each) => each.state)).toEqual(["provisional", "given-up"]);
    expect(pane.draft.text).toBe("x");
    expect(h.pane.received).toEqual([]);
  });

  it("astra12-window-clock: offline, the detector sees a sleep that leaves 10 ms of the window: the next pause ends with the window, and 11 ms later the session is let go", async () => {
    const h = await setup({ wall: true });
    const view = h.transport as unknown as { resuming?: unknown; cancelRetry?: unknown; channel?: { resume?: { windowMs: number } } };
    const lostAt = h.clock.now();
    h.network.down = true;
    h.live.cut();
    await until(() => view.resuming !== undefined && view.cancelRetry !== undefined, "the loop's pause, offline");
    const windowMs = view.channel!.resume!.windowMs;
    const gen = attemptOf(h)!;
    // at the detector's check at 5 s: 10 ms of the window left on the wall clock, 5 s since the loss on the monotonic one
    h.sleep(windowMs - 10 - (5_000 - lostAt));
    h.clock.advance(5_000 - h.clock.now());
    await until(() => view.resuming === undefined || (attemptOf(h)! > gen && view.cancelRetry !== undefined), "the next attempt's pause, or the session let go");
    h.clock.advance(11);
    await until(() => view.resuming === undefined, "the session let go at the window's end");
    expect(view.resuming).toBeUndefined();
  });

  /** Offline from now: the session's core, the loss's time, and a run of the base clock's timers to `at`, one due timer at a time, the loop settled into its pause after each. */
  async function offline(h: Harness) {
    const view = h.transport as unknown as { resuming?: unknown; cancelRetry?: unknown; channel?: { resume?: { state: string; windowMs: number } } };
    const lostAt = h.clock.now();
    h.network.down = true;
    h.live.cut();
    const paused = (): Promise<void> => until(() => view.resuming === undefined || view.cancelRetry !== undefined, "the loop's pause, offline");
    await paused();
    const core = view.channel!.resume!;
    const runTo = async (at: number): Promise<void> => {
      for (;;) {
        await paused();
        const due = Math.min(...[...h.clock.tasks.values()].map((task) => task.at));
        if (due > at) { h.clock.advance(at - h.clock.now()); await paused(); return; }
        h.clock.advance(due - h.clock.now());
      }
    };
    return { view, core, lostAt, runTo };
  }

  it("astra12-window-clock, armed pause (B3 residual): offline at 50 s, a 7 s sleep under the detector's threshold during a pause already armed: within the next 5 s of base time the session is let go", async () => {
    const h = await setup({ wall: true, windowMs: 60_000 });
    const { view, core, lostAt, runTo } = await offline(h);
    expect(core.windowMs).toBe(60_000);
    await runTo(lostAt + 50_000);
    expect([core.state, view.resuming !== undefined, view.cancelRetry !== undefined]).toEqual(["suspended", true, true]);
    // 7 s on the wall clock alone: under WAKE_JUMP_MS, so no wake; the effective window ends 3 s of base time from here
    h.sleep(7_000);
    await runTo(lostAt + 55_000);
    expect([core.state, view.resuming]).toEqual(["ended", undefined]);
  });

  it("astra12-window-clock, pause and tick (B3 neighbor): a 9.9 s sleep under the detector's threshold right after the pause's timer was set for base 56.75 s: the detector's tick at 55 s ends the session", async () => {
    const h = await setup({ wall: true, windowMs: 60_000 });
    const { view, core, lostAt, runTo } = await offline(h);
    // Astra's schedule: the backoff's last pause, its timer due no sooner than 56,750
    await runTo(lostAt + 51_751);
    expect([core.state, view.cancelRetry !== undefined]).toEqual(["suspended", true]);
    // the window ends on the elapsed clock at once (61,651 > 60,000); the detector sees no jump above its threshold
    h.sleep(9_900);
    // one detector tick (at 55,000) is the lag allowed: ended by base 55,101, effective 65,001, at the latest
    await runTo(lostAt + 55_101);
    expect([core.state, view.resuming]).toEqual(["ended", undefined]);
  });
});

describe("Review round 4 (CodeRabbit): the pause between attempts, and a role changed in the gap", () => {
  /** The network goes with the carrier: the first attempt finds nothing and pauses. */
  async function offlinePause(h: Harness): Promise<void> {
    h.network.down = true;
    h.live.cut();
    await until(() => paused(h), "the first attempt's pause");
  }

  it("a pause a wake cut short frees the retry slot: after the resume, a renew signs in again with a hello", async () => {
    const h = await setup();
    await offlinePause(h);
    h.network.down = false;
    h.transport.reconnectNow();
    await h.resumed();
    expect(paused(h)).toBe(false);
    const renewed = h.transport.renew();
    await until(() => h.disconnects === 1, "the stream renew ends");
    h.clock.advance(RETRY_FIRST_MS);
    await bounded(renewed, WAIT, "the renewed carrier");
    expect([h.opened("e2ee_hello"), h.opened("e2ee_resume")]).toEqual([2, 1]);
  });

  it("a renew during a pause ends the pause with the session: the next carrier signs in again with a hello", async () => {
    const h = await setup();
    await offlinePause(h);
    h.network.down = false;
    const renewed = h.transport.renew();
    await until(() => h.disconnects === 1, "the stream renew ends");
    // past the pause the renew cut short, and past the reconnect's first backoff step
    h.clock.advance(RETRY_FIRST_MS * 4);
    await bounded(renewed, WAIT, "the renewed carrier");
    expect([h.opened("e2ee_hello"), h.opened("e2ee_resume")]).toEqual([2, 0]);
  });

  it("a role changed while the carrier is down reaches the PC once the resume is proven; a resume with the role unchanged sends none", async () => {
    const h = await setup();
    const roles = h.pane.roles;
    h.socket.setMode("observe");
    await until(() => roles.at(-1) === "observe", "the observer's role at the PC");
    const sent = roles.length;
    await cutAndResume(h);
    await h.resumed();
    expect(roles.length).toBe(sent);
    await offlinePause(h);
    h.socket.setMode("interact");
    h.network.down = false;
    h.transport.reconnectNow();
    await h.resumed();
    await until(() => roles.length > sent, "the role changed in the gap, at the PC");
    expect(roles.slice(sent)).toEqual(["interact"]);
    expect(h.disconnects).toBe(0);
  });
});

// #7255: a pane frame given while the carrier is down reads as sent on the page, and the resumed stream never got it
describe("Pane frames while the carrier is down: once the same stream resumes, the PC holds each pane as the page does", () => {
  /** Cuts the live carrier and returns the carrier its resume made provisional, the PC's proof held: the stream reads CLOSING. */
  async function down(h: Harness): Promise<Tap> {
    const shown = h.provisional();
    const tap = await cutAndResume(h, { setup: holdProof });
    await shown;
    expect([h.socket.connected, h.transport.route]).toEqual([false, undefined]);
    return tap;
  }

  it("a pane attached again while the relay reconnects is attached at the PC before Chat watches it, and takes input again", async () => {
    const h = await setup();
    const errors: string[] = [];
    h.socket.on((message) => { if (message.type === "error") errors.push(message.code); });
    // the phone is put away: the PC lets the pane go
    h.socket.detach(PANE);
    await until(() => h.pane.controls.length === 2, "the detach at the PC");
    const tap = await down(h);
    // back on the same pane while the relay is still reconnecting
    h.socket.wake();
    h.socket.attach(PANE, 80, 24);
    tap.release("toPhone");
    await h.resumed();
    h.socket.watchConversation(PANE, true);
    await until(() => h.pane.controls.includes(`conversation-watch ${PANE}`), "Chat's watch at the PC");
    expect(h.pane.controls).toEqual([`attach ${PANE}`, `detach ${PANE}`, `attach ${PANE}`, `conversation-watch ${PANE}`]);
    await until(() => h.socket.canInput(PANE), "the pane taking input again");
    expect(errors).toEqual([]);
    expect([h.pane.received, h.opened("e2ee_hello"), h.disconnects]).toEqual([[], 1, 0]);
  });

  it("a pane let go while the relay reconnects is detached at the PC once the stream resumes", async () => {
    const h = await setup();
    const tap = await down(h);
    h.socket.detach(PANE);
    tap.release("toPhone");
    await h.resumed();
    // a frame sent after the resume: what was owed before it has come by then
    h.socket.attach("w1:p2", 80, 24);
    await until(() => h.pane.controls.includes("attach w1:p2"), "the second pane's attach at the PC");
    expect(h.pane.controls).toEqual([`attach ${PANE}`, `detach ${PANE}`, "attach w1:p2"]);
    expect([h.opened("e2ee_hello"), h.disconnects]).toEqual([1, 0]);
  });

  it("a pane resized while the relay reconnects gets its size at the PC, and no second attach", async () => {
    const h = await setup();
    const tap = await down(h);
    h.socket.resize(PANE, 100, 30);
    tap.release("toPhone");
    await h.resumed();
    h.socket.watchConversation(PANE, true);
    await until(() => h.pane.controls.includes(`conversation-watch ${PANE}`), "Chat's watch at the PC");
    expect(h.pane.controls).toEqual([`attach ${PANE}`, `resize ${PANE}`, `conversation-watch ${PANE}`]);
    expect(h.pane.attaches).toBe(1);
  });

  it("a resume refused after a pane was attached: the fresh stream attaches each pane once, from the page's state", async () => {
    const h = await setup();
    const tap = await down(h);
    h.socket.attach("w1:p2", 80, 24);
    // the PC forgets the session: the next carrier says hello, and the stream is a new one
    h.table.endAll();
    tap.cut();
    await until(() => h.disconnects === 1, "the stream the hello ends");
    h.clock.advance(0);
    await until(() => h.opened("e2ee_hello") === 2 && h.socket.canInput(PANE) && h.socket.canInput("w1:p2"), "the fresh channel and its panes");
    expect(h.pane.controls).toEqual([`attach ${PANE}`, `attach ${PANE}`, "attach w1:p2"]);
  });

  it("a pane let go into a read-only view while the relay reconnects is let go and viewed at the PC, at the view's last grid", async () => {
    const h = await setup();
    const tap = await down(h);
    // the pane's release (terminalPresence.ts): its attach goes, and a read-only view of it takes the attach's place
    h.socket.detach(PANE);
    expect(h.socket.watch(PANE, 80, 24)).toBe(true);
    // the released terminal resized meanwhile, and the view follows its grid
    for (let cols = 81; cols <= 120; cols++) h.socket.watch(PANE, cols, 30);
    tap.release("toPhone");
    await h.resumed();
    h.socket.attach("w1:p2", 80, 24);
    await until(() => h.pane.controls.includes("attach w1:p2"), "the second pane's attach at the PC");
    expect(h.pane.controls).toEqual([`attach ${PANE}`, `detach ${PANE}`, `watch ${PANE}`, "attach w1:p2"]);
    expect(h.pane.grids).toEqual([`watch ${PANE} 120x30`]);
    expect([h.opened("e2ee_hello"), h.disconnects]).toEqual([1, 0]);
  });

  it("a pane resized over and over while the relay reconnects gets one resize at the PC, at its last size", async () => {
    const h = await setup();
    const tap = await down(h);
    for (let step = 1; step <= 1_000; step++) h.socket.resize(PANE, 80 + (step % 50), 24 + (step % 20));
    h.socket.resize(PANE, 120, 40);
    tap.release("toPhone");
    await h.resumed();
    h.socket.watchConversation(PANE, true);
    await until(() => h.pane.controls.includes(`conversation-watch ${PANE}`), "Chat's watch at the PC");
    expect(h.pane.controls).toEqual([`attach ${PANE}`, `resize ${PANE}`, `conversation-watch ${PANE}`]);
    expect(h.pane.grids).toEqual([`resize ${PANE} 120x40`]);
    expect([h.pane.attaches, h.disconnects]).toEqual([1, 0]);
  });

  // a newer size frame replaces the one kept for its pane by going last, so it never lands before an attach or a detach kept since
  it("a pane resized, let go and attached again at another size while the relay reconnects: the PC gets the detach, the attach and then the last size", async () => {
    const h = await setup();
    const tap = await down(h);
    h.socket.resize(PANE, 100, 30);
    h.socket.detach(PANE);
    h.socket.attach(PANE, 120, 30);
    h.socket.resize(PANE, 130, 40);
    tap.release("toPhone");
    await h.resumed();
    await until(() => h.pane.sizing.length === 4, "the pane's frames at the PC");
    expect(h.pane.sizing).toEqual([`attach ${PANE} 80x24`, `detach ${PANE}`, `attach ${PANE} 120x30`, `resize ${PANE} 130x40`]);
  });

  it("a pane released, let go, attached again and released while the relay reconnects: the PC gets the detach, the attach and then the release", async () => {
    const h = await setup();
    const tap = await down(h);
    h.socket.releaseSize(PANE);
    h.socket.detach(PANE);
    h.socket.attach(PANE, 120, 30);
    h.socket.releaseSize(PANE);
    tap.release("toPhone");
    await h.resumed();
    await until(() => h.pane.sizing.length === 4, "the pane's frames at the PC");
    expect(h.pane.sizing).toEqual([`attach ${PANE} 80x24`, `detach ${PANE}`, `attach ${PANE} 120x30`, `release-size ${PANE}`]);
  });

  it("more than a stream keeps for its resume: the stream ends, and the next one replays the page's state, with nothing kept sent", async () => {
    const h = await setup();
    const tap = await down(h);
    // Chat shown and hidden 301 times, past the 256 frames a stream keeps: none of these takes another's place
    for (let toggle = 0; toggle <= 300; toggle++) h.socket.watchConversation(PANE, toggle % 2 === 0);
    tap.release("toPhone");
    await h.resumed();
    await until(() => h.pane.controls.includes(`conversation-watch ${PANE}`), "Chat's watch at the PC");
    expect(h.pane.controls).toEqual([`attach ${PANE}`, `attach ${PANE}`, `conversation-watch ${PANE}`]);
    expect(h.disconnects).toBeGreaterThan(0);
    expect(h.opened("e2ee_hello")).toBe(1);
  });
});
