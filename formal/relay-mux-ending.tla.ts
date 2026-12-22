/**
 * Formal TLA-ts model of how a mux session ends (`MuxEngine` in `packages/mux/relay-mux-engine.ts`), at the PC's end.
 *
 * Drives the production class with a WebSocket open. Around it are the application; the peer, which may acknowledge nothing
 * and may overstep its credit; and the carrier, whose writes settle on their own, fail, or never settle. Every frame costs
 * 8 KiB of flight, so that two control frames fill it, and a stream has a window of one byte.
 *
 * Verifies:
 * - `aFailureIsSaid`: a session that fails says so, once and last, before it closes, unless its carrier failed or takes no
 *   more; and it does close, after that write or 5 s after the failure.
 * - `theBooksBalance`: queues, flight and reservations are what the open streams and the frames not yet acknowledged come to,
 *   and nothing once the session closed.
 * - `creditIsKept`: no DATA goes past what the peer credited, a CREDIT only grows, and the peer's DATA is taken exactly when
 *   it is within the credit it was sent.
 *
 * Bounds: 1 bulk stream (an interactive one too with `--full`) and 2 events: the application writes two messages, the peer
 * pings or writes, or either end drops the stream. The PC may revoke the device at any time.
 * Left out: ordinary and bulk flight that is full, fairness, HTTP streams and closing handshakes
 * (`.claude/skills/verify-relay-mux` runs two engines through those, never through a failure), a rejected WebSocket, GOAWAY,
 * the idle ping and the slow consumer's 30 s, a hidden client, resume (`relay-resume-*.tla.ts`), and the count limits.
 *
 * Traceability: `packages/mux/relay-mux-engine.ts`, `apps/host/relay/session.ts`
 */
import "./text-decoder.ts";
import "./text-encoder.ts";
import { MUX_FLIGHT, MuxEngine, type WsStream } from "../packages/mux/relay-mux-engine.ts";
import { encodeFrame, FrameType, LIMITS_V1, type MuxFrame } from "../packages/mux/relay-mux.ts";
import { FULL } from "./bounds.ts";

const DEVICE = "0123456789abcdef";
const COST = MUX_FLIGHT.control / 2;
const WINDOW = 1;
const STREAMS = FULL ? 2 : 1;
const WORK = 2;
/** the only deadline the model lets pass: a failed session's */
const DRAIN_MS = 5_000;

interface Line {
  readonly stream: WsStream;
  over: boolean;
  /** bytes the application wrote, that were sent, and that the peer credited */
  wrote: number;
  sent: number;
  credited: number;
  /** bytes the peer sent, and the credit it was sent for them */
  heard: number;
  granted: number;
}

let lines: Line[] = [];
let work = 0;
/** the frames the peer has not acknowledged */
let flight: ("control" | "interactive" | "bulk")[] = [];
/** the write the engine waits for */
let write: PromiseWithResolvers<void> | null = null;
let deadlines: { readonly run: () => void }[] = [];
let failed = false;
let said = false;
let closed = false;
/** null once the session closed: how it closed is judged then, and no state keeps its history */
let engine: MuxEngine | null = null;
/** the carrier failed, or took no more for as long as a failure waits */
let mute = false;
let wrong: "unsaid" | "left over" | "spoke after the end" | "never ends" | "past the credit" | "credit went back" | "refused within the credit" | "took more than the credit" | null = null;

const traffic = (line: Line): "interactive" | "bulk" => line.stream.terminal ? "interactive" : "bulk";
const lineOf = (id: number | undefined): Line | undefined => lines.find((line) => line.stream.id === id);

engine = new MuxEngine({
  role: "server",
  clock: {
    now: () => 0,
    setTimeout: (run, ms) => {
      if (ms !== DRAIN_MS) return () => {};
      const deadline = { run };
      deadlines.push(deadline);
      return () => { deadlines = deadlines.filter((one) => one !== deadline); };
    },
  },
  outboundWireByteLength: (bytes) => Math.max(bytes.length, COST), routingOverhead: 0, maxWireMessageBytes: LIMITS_V1.max_frame_bytes,
  send: (bytes) => {
    const type = bytes[1];
    if (said) wrong ??= "spoke after the end";
    if (type === FrameType.RECEIVED) return Promise.resolve();
    const line = lineOf(bytes[7]);
    if (type === FrameType.WS_ACCEPT && line !== undefined) {
      line.stream.sendWindow = line.stream.receiveWindow = WINDOW;
      // the peer took the streams before the model starts
      if (engine?.stats.submitted === BigInt(STREAMS)) queueMicrotask(() => { hear({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: BigInt(STREAMS) }); });
      return Promise.resolve();
    }
    if (type === FrameType.SESSION_ERROR) said = true;
    else flight.push(type === FrameType.WS_DATA && line !== undefined ? traffic(line) : "control");
    if (type === FrameType.WS_DATA && line !== undefined) {
      line.sent += 1;
      if (line.sent > line.credited + WINDOW) wrong ??= "past the credit";
    }
    if (type === FrameType.CREDIT && line !== undefined) {
      const credit = bytes[15]!;
      if (credit <= line.granted || credit > line.heard) wrong ??= "credit went back";
      line.granted = credit;
    }
    write = Promise.withResolvers<void>();
    return write.promise;
  },
  close: () => {
    closed = true;
    if (failed && !said && !mute) wrong ??= "unsaid";
  },
  onClose: () => {
    if (!isEmpty() || lines.some(({ stream }) => stream.getBufferedAmount() !== 0 || !stream.retired)) wrong ??= "left over";
    engine = null;
    lines = [];
    flight = [];
    work = 0;
    failed = false;
  },
  onWs: (stream) => {
    lines.push({ stream, over: false, wrote: 0, sent: 0, credited: 0, heard: 0, granted: 0 });
    stream.onMessage = () => {};
    stream.accept();
  },
});
function hear(frame: MuxFrame): void { engine?.receive(encodeFrame(frame)); }

engine.authenticate(DEVICE);
for (let at = 0; at < STREAMS; at++) {
  hear({ type: FrameType.WS_OPEN, flags: 0, stream_id: at * 2 + 1, payload: { device_id: DEVICE, target: at === 0 ? "/files" : "/ws", headers: [], protocols: [] } });
}

/** the engine while its session stands */
const standing = (): MuxEngine | null => engine?.active === true ? engine : null;
/** An open stream of a standing session. */
const openLine = (at: number): Line | undefined => standing() !== null && lines[at]?.over === false ? lines[at] : undefined;
const works = (): boolean => {
  if (work >= WORK || standing() === null) return false;
  work += 1;
  return true;
};

/** Two messages, of which the window lets one go. */
export const applicationWrites = (at: 0 | 1): void => {
  const line = openLine(at);
  if (line === undefined || line.wrote > 0 || !works()) return;
  line.wrote += 2;
  line.stream.send(Uint8Array.of(7));
  line.stream.send(Uint8Array.of(7));
};

export const peerAsks = (): void => {
  if (works()) hear({ type: FrameType.PING, flags: 0, stream_id: 0, payload: 7n });
};

/** A message as long as its credit allows, or one byte longer. */
export const peerWrites = (at: 0 | 1, tooMuch: boolean): void => {
  const line = openLine(at);
  if (line === undefined || !works()) return;
  const allowed = line.granted + WINDOW - line.heard;
  const data = new Uint8Array(tooMuch ? allowed + 1 : allowed);
  line.heard += data.length;
  hear({ type: FrameType.WS_DATA, flags: 3, stream_id: line.stream.id!, payload: { data, total_message_bytes: data.length } });
  failed = standing() === null;
  if (failed !== tooMuch) wrong ??= tooMuch ? "took more than the credit" : "refused within the credit";
};

export const peerCredits = (at: 0 | 1): void => {
  const line = openLine(at);
  if (line === undefined || line.credited === line.sent) return;
  line.credited = line.sent;
  hear({ type: FrameType.CREDIT, flags: 0, stream_id: line.stream.id!, payload: BigInt(line.credited) });
};

export const peerAcknowledges = (): void => {
  const session = standing();
  if (session === null || flight.length === 0) return;
  flight.shift();
  hear({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: session.stats.submitted - BigInt(flight.length) });
};

export const aStreamIsDropped = (at: 0 | 1, by: "application" | "peer"): void => {
  const line = openLine(at);
  if (line === undefined || !works()) return;
  line.over = true;
  if (by === "application") line.stream.reset();
  else hear({ type: FrameType.RESET, flags: 0, stream_id: line.stream.id!, payload: { code: "cancelled", message: "" } });
};

/** The PC removes the device; or, before anything else was said, finds so as its answer to the sign-in goes (`session.ts`, AUTH_OK). */
export const revoke = (asAFrameGoes: boolean): void => {
  const session = standing();
  if (session === null || asAFrameGoes && work > 0) return;
  const fail = (): void => {
    failed = true;
    session.fail("auth_revoked", "auth_revoked");
  };
  if (asAFrameGoes) session.enqueueControl({ type: FrameType.PING, flags: 0, stream_id: 0, payload: 7n }, undefined, fail);
  else fail();
};

export const writeSettles = (ok: boolean): void => {
  if (write === null) return;
  const settled = write;
  write = null;
  if (ok) { settled.resolve(); return; }
  mute = true;
  settled.reject(new Error("the carrier failed"));
};

export const fiveSecondsPass = (): void => {
  if (deadlines.length === 0) return;
  if (write !== null) mute = true;
  for (const { run } of [...deadlines]) run();
  if (!closed) wrong ??= "never ends";
};

export const aFailureIsSaid = (): boolean => wrong !== "unsaid" && wrong !== "spoke after the end" && wrong !== "never ends"
  && !(failed && (write === null || deadlines.length === 0));

function isEmpty(): boolean {
  const { submitted: _submitted, acknowledged: _acknowledged, receivedFrames: _received, lastOpenId: _last, ...held } = engine!.stats;
  return Object.values(held).every((amount) => amount === 0);
}

export const theBooksBalance = (): boolean => {
  if (engine === null || failed) return wrong !== "left over";
  const { queuedBytes, nonterminalQueuedBytes, reservedBytes, controlFlightBytes, ordinaryFlightBytes, bulkFlightBytes, streams } = engine.stats;
  const open = lines.filter((line) => !line.over);
  const waiting = (some: Line[]): number => some.reduce((sum, line) => sum + line.wrote - line.sent, 0);
  const count = (kind: string): number => flight.filter((one) => one === kind).length;
  return queuedBytes === waiting(open) && nonterminalQueuedBytes === waiting(open.filter((line) => traffic(line) === "bulk"))
    && streams === open.length && reservedBytes === open.length * LIMITS_V1.ws_window_bytes
    && controlFlightBytes === count("control") * COST && bulkFlightBytes === count("bulk") * COST
    && ordinaryFlightBytes === (count("bulk") + count("interactive")) * COST;
};

export const creditIsKept = (): boolean => wrong !== "past the credit" && wrong !== "credit went back"
  && wrong !== "refused within the credit" && wrong !== "took more than the credit";
