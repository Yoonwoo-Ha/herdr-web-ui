/**
 * Formal TLA-ts model of one framed connection to herdr-core (`HcConnection` in `packages/hc/connection.ts`).
 *
 * Imports and drives the production class directly, over a transport whose other end is the model: a core that answers
 * in order but as late as it likes, and numbers its channels from 1 without ever using one again (as hc 0.1.23 does).
 * A viewer attaches with a 2 s limit of its own; a listener subscribes with the connection's 10 s.
 *
 * Verifies:
 * - `aCallThatRunsOutEndsOnlyItself`: a call's own limit ends the line only when that call was sent and nothing at all
 *   was read since, or when hello is unanswered and nobody else waits (the next call then connects anew);
 * - `everyStreamIsHeardInOrderAndEndsOnce`: no frame is lost, doubled or out of order, also one read before the reply
 *   that names its channel, and nothing is heard after the end;
 * - `atRestEveryAskIsSettled`: every open is answered or refused, and every close settles;
 * - `atRestBothSidesHoldTheSameStreams`: the core keeps no viewer that Ovis gave up on, nor Ovis one the core ended;
 * - `atRestNothingIsKeptForAStreamThatEnded`: no early frame and no mark is left behind.
 *
 * Bounds: 1 viewer and 1 listener, each asked for once, 1 exit, 1 close, 2 events; a line that ended may be opened again.
 * Assumes: a limit never runs out before an earlier one that is no longer.
 * Left out: credits, plain calls and their cancel, input, resizes, a transport that breaks or starts late (`ready`), and
 * how frames are cut into chunks (`connection.test.ts` has these).
 *
 * Traceability: `packages/hc/connection.ts`
 */
import "./text-decoder.ts";
import { encodeFrame, FRAME_CLOSE, FRAME_DATA, HcConnection, HcError, makeFrameReader, type Channel, type HcTransport } from "../packages/hc/connection.ts";

/** the viewer attaches with a short limit of its own, the listener subscribes with the connection's */
type Who = "viewer" | "listener";
type ToCore = { what: "hello" } | { what: "ask"; id: number; who: Who } | { what: "close"; channel: number };
type ToOvis = { what: "hello" } | { what: "reply"; id: number; channel: number } | { what: "data"; channel: number; nth: number } | { what: "close"; channel: number };

const SHORT_MS = 2_000;

/** one line, both ways in order; the core's streams on it by channel, which it numbers from 1 and never again */
let toCore: ToCore[] = [];
let toOvis: ToOvis[] = [];
let streams: { readonly channel: number; readonly who: Who; said: number }[] = [];
let opened = 0;
let read: ((chunk: { done: false; value: Uint8Array }) => void) | null = null;

/** chunks read so far: the clock says only what was read or sent after what */
let reads = 0;
let reading = false;
const timers: { readonly ms: number; readonly run: () => void }[] = [];

interface Ask { state: "none" | "waiting" | "live" | "refused" | "ended"; sentAt: number | null; heard: number; left: "no" | "leaving" | "left" }
const asks: Record<Who, Ask> = {
  viewer: { state: "none", sentAt: null, heard: 0, left: "no" },
  listener: { state: "none", sentAt: null, heard: 0, left: "no" },
};
let viewerChannel: Channel | null = null;
let ranOut: Who | null = null;
let endedByACall: string | null = null;
let misheard: string | null = null;

const encode = (frame: ToOvis): Uint8Array => {
  if (frame.what === "hello") return new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id: 0, result: { generation: 1, framed: true, version: "0.1.23", core: { id: "core", name: "core" }, methods: [], features: [] } })}\n`);
  if (frame.what === "reply") return encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: { channel: frame.channel } }));
  if (frame.what === "data") return encodeFrame(frame.channel, FRAME_DATA, new Uint8Array([frame.nth]));
  return encodeFrame(frame.channel, FRAME_CLOSE, new Uint8Array(0));
};

const written = (bytes: Uint8Array): void => {
  makeFrameReader(({ channel, kind, payload }) => {
    if (channel !== 0) {
      if (kind === FRAME_CLOSE) toCore.push({ what: "close", channel });
      return;
    }
    const { id, method } = JSON.parse(new TextDecoder().decode(payload)) as { id: number; method: string };
    const who = method === "terminal.attach" ? "viewer" : "listener";
    asks[who].sentAt = reads;
    toCore.push({ what: "ask", id, who });
  }, () => {})(bytes);
};

const hc = new HcConnection((): HcTransport => {
  toCore = [{ what: "hello" }];
  toOvis = [];
  streams = [];
  opened = 0;
  let greeted = false;
  return {
    readable: { getReader: () => ({ read: () => new Promise((resolve) => { read = resolve as typeof read; }) }) } as unknown as ReadableStream<Uint8Array>,
    write: (bytes) => { if (greeted) written(bytes); greeted = true; },
    exited: new Promise(() => {}),
    kill: () => { toCore = []; toOvis = []; streams = []; read = null; },
  };
}, {
  onEnd: () => {
    if (ranOut === null) return;
    const { sentAt } = asks[ranOut];
    const alone = sentAt === null && asks[ranOut === "viewer" ? "listener" : "viewer"].state !== "waiting";
    if (sentAt !== reads && !alone) endedByACall ??= ranOut;
  },
  clock: {
    now: () => { const at = reading ? 2 * reads : 2 * reads + 1; reading = false; return at; },
    after: (ms, run) => {
      const timer = { ms, run };
      timers.push(timer);
      return () => { if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1); };
    },
  },
});

export const asksFor = (who: Who): void => {
  const ask = asks[who];
  if (ask.state !== "none") return;
  ask.state = "waiting";
  const handlers = {
    credit: "manual" as const,
    onData: (payload: Uint8Array) => {
      ask.heard += 1;
      if (payload[0] !== ask.heard || ask.state === "refused" || ask.state === "ended") misheard ??= `${who} heard ${String(payload[0])} as its ${String(ask.heard)}`;
    },
    onClose: () => {
      if (ask.state === "refused" || ask.state === "ended") misheard ??= `${who} was told of an end twice`;
      ask.state = "ended";
    },
  };
  const live = ({ channel }: { channel: Channel }): void => {
    if (ask.state === "waiting") ask.state = "live";
    if (who === "viewer") viewerChannel = channel;
  };
  const refused = (error: unknown): void => { ask.state = error instanceof HcError ? "refused" : "none"; };
  if (who === "viewer") void hc.open("terminal.attach", { terminal: "t1", cols: 80, rows: 24 }, handlers, SHORT_MS).then(live, refused);
  else void hc.open("events.subscribe", {}, handlers).then(live, refused);
};

export const viewerLeaves = (): void => {
  const ask = asks.viewer;
  if (ask.state !== "live" || ask.left !== "no") return;
  ask.left = "leaving";
  void viewerChannel!.close().then(() => { ask.left = "left"; });
};

/** The core reads one thing. A new viewer's first bytes follow its reply, a listener's first event may come before it. */
export const coreReads = (): void => {
  const next = toCore.shift();
  if (next === undefined) return;
  if (next.what === "hello") { toOvis.push(next); return; }
  if (next.what === "close") {
    streams = streams.filter(({ channel }) => channel !== next.channel);
    toOvis.push(next);
    return;
  }
  opened += 1;
  const channel = opened;
  streams.push({ channel, who: next.who, said: 1 });
  const reply: ToOvis = { what: "reply", id: next.id, channel };
  const first: ToOvis = { what: "data", channel, nth: 1 };
  toOvis.push(...(next.who === "viewer" ? [reply, first] : [first, reply]));
};

export const coreTells = (): void => {
  const stream = streams.find(({ who }) => who === "listener");
  if (stream === undefined || stream.said > 1) return;
  stream.said += 1;
  toOvis.push({ what: "data", channel: stream.channel, nth: stream.said });
};

export const terminalExits = (): void => {
  const stream = streams.find(({ who }) => who === "viewer");
  if (stream === undefined) return;
  streams = streams.filter((one) => one !== stream);
  toOvis.push({ what: "close", channel: stream.channel });
};

export const ovisReads = (): void => {
  const take = read;
  const next = take && toOvis.shift();
  if (!take || !next) return;
  read = null;
  reads += 1;
  reading = true;
  take({ done: false, value: encode(next) });
};

/** A limit runs out: any, except that none does before an earlier one that is no longer. */
export const timeRunsOut = (at: 0 | 1 | 2): void => {
  const timer = timers[at];
  if (timer === undefined || timers.some((other, before) => before < at && other.ms <= timer.ms)) return;
  timers.splice(at, 1);
  ranOut = timer.ms === SHORT_MS ? "viewer" : null;
  timer.run();
  ranOut = null;
};

const atRest = (): boolean => toCore.length === 0 && toOvis.length === 0 && timers.length === 0;
const kept = (): number => {
  const { line } = hc as unknown as { line: { early: Map<number, unknown>; abandoned: Set<number> } | null };
  return line === null ? 0 : line.early.size + line.abandoned.size;
};

export const aCallThatRunsOutEndsOnlyItself = (): boolean => endedByACall === null;
export const everyStreamIsHeardInOrderAndEndsOnce = (): boolean => misheard === null
  && (!atRest() || streams.every(({ who, said }) => asks[who].state !== "live" || said === asks[who].heard));
export const atRestEveryAskIsSettled = (): boolean => !atRest() || Object.values(asks).every(({ state, left }) => state !== "waiting" && left !== "leaving");
export const atRestBothSidesHoldTheSameStreams = (): boolean => !atRest()
  || (["viewer", "listener"] as const).every((who) => streams.some((one) => one.who === who) === (asks[who].state === "live"));
export const atRestNothingIsKeptForAStreamThatEnded = (): boolean => !atRest() || kept() === 0;
