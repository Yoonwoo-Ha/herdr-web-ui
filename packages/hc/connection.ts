/**
 * One framed connection to herdr-core (`hc`), the runtime the Herdr desktop app runs its
 * terminals on. It goes through `hc connect`, which speaks hc's protocol over stdin/stdout and
 * resolves the core's endpoint the way every hc command does (HC_SESSION, HC_SOCKET, its config),
 * so this side never guesses a socket path.
 *
 * The protocol (herdr-core schema/README.md, generation 1): a `hello` line in plain JSON-RPC
 * switches the connection to framed mode, where every frame is
 * `[channel u32 LE][kind u8][len u32 LE][payload]`. Channel 0 carries JSON-RPC both ways and its
 * calls run side by side; `terminal.attach` and `events.subscribe` answer with a channel of their
 * own, which carries the stream (raw terminal bytes, or one JSON-RPC notification per line).
 */

import type { HcMethod, HcMethods } from "./hc-api.generated.ts";
import { isRecord } from "./record.ts";
import { HC_UPDATE_REQUIRED, supportedHcVersion } from "../protocol/hc-version.ts";
import { logoutWarning } from "../protocol/logout-warning.ts";

export type HcStreamMethod = "terminal.attach" | "events.subscribe";

export const HC_GENERATION = 1;
const DEFAULT_TIMEOUT_MS = 10_000;
const HELLO_TIMEOUT_MS = 10_000;
const HEADER_BYTES = 9;
/** Auto-credit batching threshold (quarter of hc's 256 KiB window) and quiet timer. */
export const AUTO_CREDIT_BATCH_BYTES = 64 * 1024;
export const AUTO_CREDIT_QUIET_MS = 100;
/** hc's own ceiling for one frame's payload, and for the plain hello line before framing */
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

export const FRAME_DATA = 0;
export const FRAME_CREDIT = 1;
export const FRAME_CLOSE = 2;
export const FRAME_RESIZE = 3;
export const FRAME_FOCUS = 4;
export const FRAME_FACTS = 5;
/**
 * Bytes no person typed, so hc passes them to the program as DATA but does not count them as the
 * viewer's activity or a draft: reply bytes the viewer's terminal made itself (a query's answer),
 * and the keys Ovis presses for a card a person answered (herdr-core adapter, #5518). Only on a stream
 * both ends confirmed it for (`Channel.automaticInput`): a core that does not know the kind drops
 * the frame, and the bytes with it.
 */
export const FRAME_AUTOMATIC_INPUT = 6;
/** The hello feature a core names when it takes FRAME_AUTOMATIC_INPUT. */
export const AUTOMATIC_INPUT_FEATURE = "automatic_input";

export class HcError extends Error {
  /** hc's stable `data.kind` (`not_found`, `blocked`, `unavailable`, …), or this side's own */
  readonly kind: string;

  constructor(kind: string, message: string) {
    super(message);
    this.name = "HcError";
    this.kind = kind;
  }
}

/** An error answer from the core, rather than a local failure to receive the answer. */
export class HcReplyError extends HcError {}

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const EMPTY_BYTES = new Uint8Array(0);

export function encodeFrame(channel: number, kind: number, payload: Uint8Array | string): Uint8Array {
  const body = typeof payload === "string" ? ENCODER.encode(payload) : payload;
  const len = body.length;
  const frame = new Uint8Array(HEADER_BYTES + len);
  frame[0] = channel & 0xff;
  frame[1] = (channel >>> 8) & 0xff;
  frame[2] = (channel >>> 16) & 0xff;
  frame[3] = (channel >>> 24) & 0xff;
  frame[4] = kind;
  frame[5] = len & 0xff;
  frame[6] = (len >>> 8) & 0xff;
  frame[7] = (len >>> 16) & 0xff;
  frame[8] = (len >>> 24) & 0xff;
  frame.set(body, HEADER_BYTES);
  return frame;
}

export interface Frame { channel: number; kind: number; payload: Uint8Array }

/**
 * A length past
 * hc's ceiling cannot be a frame of this protocol: `onInvalid` hears it once and the reader stops.
 */
export function makeFrameReader(onFrame: (frame: Frame) => void, onInvalid: (reason: string) => void): (chunk: Uint8Array) => void {
  let pending: Uint8Array = EMPTY_BYTES;
  let pendingOffset = 0;
  let pendingEnd = 0;
  let failed = false;
  let feeding = false;
  const queued: Uint8Array[] = [];
  const processChunk = (chunk: Uint8Array): void => {
    if (failed || chunk.length === 0) return;
    let buffer: Uint8Array;
    let offset: number;
    let end: number;
    const held = pendingEnd - pendingOffset;
    if (held === 0) {
      buffer = chunk;
      offset = 0;
      end = chunk.length;
    } else {
      const needed = held + chunk.length;
      if (pending.length - pendingEnd >= chunk.length) {
        pending.set(chunk, pendingEnd);
        pendingEnd += chunk.length;
      } else if (pending.length >= needed) {
        pending.copyWithin(0, pendingOffset, pendingEnd);
        pending.set(chunk, held);
        pendingOffset = 0;
        pendingEnd = needed;
      } else {
        let cap = Math.max(4096, pending.length * 2);
        while (cap < needed) cap *= 2;
        const grown = new Uint8Array(cap);
        grown.set(pending.subarray(pendingOffset, pendingEnd), 0);
        grown.set(chunk, held);
        pending = grown;
        pendingOffset = 0;
        pendingEnd = needed;
      }
      buffer = pending;
      offset = pendingOffset;
      end = pendingEnd;
    }
    const frames: Frame[] = [];
    while (end - offset >= HEADER_BYTES) {
      const length = (buffer[offset + 5]! | (buffer[offset + 6]! << 8) | (buffer[offset + 7]! << 16) | (buffer[offset + 8]! << 24)) >>> 0;
      if (length > MAX_PAYLOAD_BYTES) {
        failed = true;
        pending = EMPTY_BYTES;
        pendingOffset = 0;
        pendingEnd = 0;
        for (const frame of frames) onFrame(frame);
        onInvalid(`a ${length}-byte frame is over hc's ${MAX_PAYLOAD_BYTES}-byte limit`);
        return;
      }
      if (end - offset < HEADER_BYTES + length) break;
      const channel = (buffer[offset]! | (buffer[offset + 1]! << 8) | (buffer[offset + 2]! << 16) | (buffer[offset + 3]! << 24)) >>> 0;
      // Always copy into a standalone Uint8Array (Node Buffer.slice returns a shared view).
      const payload = new Uint8Array(buffer.subarray(offset + HEADER_BYTES, offset + HEADER_BYTES + length));
      frames.push({ channel, kind: buffer[offset + 4]!, payload });
      offset += HEADER_BYTES + length;
    }
    // Commit consumed parser state before invoking callbacks so reentrant reads see exact tail bytes.
    const remaining = end - offset;
    if (remaining === 0) {
      pendingOffset = 0;
      pendingEnd = 0;
      if (pending.length > 65536) pending = EMPTY_BYTES;
    } else if (buffer === pending) {
      if (pending.length > 65536 && remaining <= 4096) {
        const shrunk = new Uint8Array(4096);
        shrunk.set(buffer.subarray(offset, end), 0);
        pending = shrunk;
        pendingOffset = 0;
        pendingEnd = remaining;
      } else {
        pendingOffset = offset;
        pendingEnd = end;
      }
    } else {
      // the stdout pipe may reuse its buffer: keep a copy of the partial tail
      if (pending.length < remaining || (pending.length > 65536 && remaining <= 4096)) {
        let cap = 4096;
        while (cap < remaining) cap *= 2;
        pending = new Uint8Array(cap);
      }
      pending.set(buffer.subarray(offset, end), 0);
      pendingOffset = 0;
      pendingEnd = remaining;
    }
    for (const frame of frames) {
      if (failed) return;
      onFrame(frame);
    }
  };
  return (chunk) => {
    if (failed || chunk.length === 0) return;
    if (feeding) {
      queued.push(new Uint8Array(chunk));
      return;
    }
    feeding = true;
    try {
      processChunk(chunk);
      while (!failed && queued.length > 0) processChunk(queued.shift()!);
    } finally {
      feeding = false;
      if (failed) queued.length = 0;
    }
  };
}

export interface ChannelHandlers {
  onData: (payload: Uint8Array) => void;
  /** On an observing terminal stream, hc sends the grid before the paint for it. */
  onResize?: (cols: number, rows: number) => void;
  /** the stream is over: hc's JSON reason when it sent one, or this side's when the line went */
  onClose: (reason: Record<string, unknown> | null) => void;
  credit?: "auto" | "manual";
}

export interface Channel {
  readonly id: number;
  /**
   * Whether hc takes FRAME_AUTOMATIC_INPUT on this stream: its hello named the feature and its
   * attach answer confirmed it, as hc's protocol requires before a client may send the kind.
   */
  readonly automaticInput: boolean;
  write: (payload: Uint8Array | string) => void;
  /** On a terminal attach, whether hc read through the preceding input on this channel's original line. */
  confirmInput?: () => Promise<boolean>;
  /** Bytes no person typed (FRAME_AUTOMATIC_INPUT): FRAME_AUTOMATIC_INPUT where confirmed, else plain DATA as before. */
  writeAutomatic: (payload: Uint8Array | string) => void;
  /** the viewer's grid; hc takes it as the terminal's size, this being the last active viewer */
  resize: (cols: number, rows: number) => void;
  credit: (bytes: number) => void;
  /** the viewer gained or lost focus: gaining it makes this viewer the active one */
  focus: (focused: boolean) => void;
  /** what the viewer's own terminal looks like (hc's `Display`: `fg`, `bg`, `cursor` as `#rrggbb`, `cell` in pixels) */
  facts: (display: Record<string, unknown>) => void;
  /**
   * Detaches; settles once hc answered with its own CLOSE (what was written before has gone in) or the
   * line ended. A CLOSE hc leaves unanswered past the connection's timeout ends the line (`timeout`):
   * hc lets go of every viewer on a connection that went, so no next attach overlaps this one.
   */
  close: () => Promise<void>;
}

interface PendingCall {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  /** stops its timeout, which is armed once the transport is ready (HcTransport.ready) */
  disarm: (() => void) | undefined;
  channel?: ChannelHandlers;
  requireResizeNotifications?: boolean;
}

interface OpenChannel {
  handlers: ChannelHandlers;
  /** this side sent CLOSE: hc's answering CLOSE settles it, and the stream's last bytes go unheard */
  closing?: () => void;
  /** auto-credit bytes owed to hc for this channel */
  owedCredit: number;
  cancelCredit?: (() => void) | undefined;
}

export interface HcTransport {
  readable: ReadableStream<Uint8Array>;
  write: (bytes: Uint8Array) => void;
  exited: Promise<unknown>;
  kill: () => void;
  /**
   * Settles once the line can take its hello: one that first starts its core (hc-connect.ts on Windows) bounds that
   * start itself, and the hello's and each call's time run from then. None: at once.
   */
  ready?: Promise<unknown>;
}

interface Line {
  transport: HcTransport;
  hello: Promise<HelloInfo>;
  pending: Map<number, PendingCall>;
  channels: Map<number, OpenChannel>;
  /** frames on a channel whose call has not been answered yet: hc may send a stream's first frames before its reply */
  early: Map<number, Frame[]>;
  abandoned: Set<number>;
  heardAt: number;
  dead: boolean;
}

/** What the core answered hello with: what it can do is read from `methods` and `features`, never from `version`. */
export interface HelloInfo { version: string; core: { id: string; name: string }; methods: string[]; features: string[]; logoutWarning?: import("../protocol/protocol.ts").LogoutWarning }

/** The connection's time; `after` returns what cancels it, and an `idle` one keeps no process alive. formal/hc-connection.tla.ts gives its own. */
export interface HcClock { now(): number; after(ms: number, run: () => void, idle?: boolean): () => void }

const realClock: HcClock = {
  now: () => performance.now(),
  after: (ms, run, idle = false) => {
    const timer = setTimeout(run, ms);
    if (idle) timer.unref?.();
    return () => clearTimeout(timer);
  },
};

/** What an HcConnection may be told beyond its transport; without them it keeps its defaults. */
export interface HcConnectionOptions {
  /** how long hello, each call and each CLOSE wait for hc (default 10 s); a call's own `timeoutMs` still wins */
  timeoutMs?: number;
  /**
   * told once per line, first, when the line ends: the kind it ended for (`closed`, `timeout`,
   * `bad_frame`, `bad_hello`), before its waiting calls are failed and its channels hear `connection_lost`
   */
  onEnd?: (kind: string, message: string) => void;
  clock?: HcClock;
}

export class HcConnection {
  private line: Line | null = null;
  private nextId = 1;
  private readonly spawn: () => HcTransport;
  private readonly timeoutMs: number;
  private readonly helloTimeoutMs: number;
  private readonly onEnd: ((kind: string, message: string) => void) | undefined;
  private readonly clock: HcClock;

  constructor(spawn: () => HcTransport, options: HcConnectionOptions = {}) {
    this.spawn = spawn;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.helloTimeoutMs = options.timeoutMs ?? HELLO_TIMEOUT_MS;
    this.onEnd = options.onEnd;
    this.clock = options.clock ?? realClock;
  }

  async hello(): Promise<HelloInfo> {
    return this.current().hello;
  }

  /**
   * `cancel`, once aborted, asks hc to drop the call (`$/cancelRequest`), whose answer is still awaited: hc's own
   * `cancelled`, or the result of what it had begun (a send it was already typing). Aborted before it was sent, it is never sent.
   * A caller can still refuse a write after hello by throwing from `beforeWrite`. This leaves the line available for other calls.
   */
  call<M extends HcMethod>(method: M, params: HcMethods[M]["params"], timeoutMs = this.timeoutMs, cancel?: AbortSignal, beforeWrite?: () => void, confirmWrite?: () => Promise<void>): Promise<HcMethods[M]["result"]> {
    return this.request<HcMethods[M]["result"]>(method, { ...params }, timeoutMs, undefined, undefined, cancel, beforeWrite, confirmWrite);
  }

  async open<M extends HcStreamMethod>(method: M, params: HcMethods[M]["params"], handlers: ChannelHandlers, timeoutMs = this.timeoutMs, beforeWrite?: () => void): Promise<{ result: HcMethods[M]["result"]; channel: Channel }> {
    const line = this.current();
    const target = "terminal" in params ? params.terminal : null;
    const result = await this.request<HcMethods[M]["result"]>(method, { ...params }, timeoutMs, handlers, line, undefined, beforeWrite);
    // framed mode always answers with a channel (only plain mode's subscribe has none)
    const id = result.channel as number;
    // a stream hc already ended (its CLOSE took the entry away, also one that came with this answer) is not live
    const opened = line.channels.get(id);
    const live = () => !line.dead && opened !== undefined && line.channels.get(id) === opened && opened.closing === undefined;
    const attached = "terminal" in result ? result.terminal : null;
    const features = (await line.hello).features;
    const automaticInput = features.includes(AUTOMATIC_INPUT_FEATURE) && "automatic_input" in result && result.automatic_input === true;
    return {
      result,
      channel: {
        id,
        automaticInput,
        // hc reads viewer input synchronously before reading the next RPC.
        // Its answer fences DATA at hc, not at the program. Never ask a reconnected line for this proof.
        confirmInput: async () => {
          if (!target || !attached || !live()) return false;
          try {
            const seen = await this.request<HcMethods["terminal.get"]["result"]>("terminal.get", { terminal: target }, timeoutMs, undefined, line);
            return live() && seen.state === "live" && seen.address === attached.address && seen.created_ms === attached.created_ms
              && seen.pid === attached.pid && seen.identity === attached.identity;
          } catch { return false; }
        },
        write: (payload) => {
          if (live()) line.transport.write(encodeFrame(id, FRAME_DATA, payload));
        },
        writeAutomatic: (payload) => {
          if (live()) line.transport.write(encodeFrame(id, automaticInput ? FRAME_AUTOMATIC_INPUT : FRAME_DATA, payload));
        },
        resize: (cols, rows) => {
          if (!live()) return;
          const grid = new Uint8Array(4);
          const view = new DataView(grid.buffer);
          view.setUint16(0, cols, true);
          view.setUint16(2, rows, true);
          line.transport.write(encodeFrame(id, FRAME_RESIZE, grid));
        },
        credit: (bytes) => {
          if (bytes > 0 && live()) line.transport.write(encodeFrame(id, FRAME_CREDIT, credit(bytes)));
        },
        focus: (focused) => {
          if (live()) line.transport.write(encodeFrame(id, FRAME_FOCUS, new Uint8Array([focused ? 1 : 0])));
        },
        facts: (display) => {
          if (live()) line.transport.write(encodeFrame(id, FRAME_FACTS, JSON.stringify(display)));
        },
        close: () => {
          const open = line.channels.get(id);
          if (line.dead || !open) return Promise.resolve();
          if (open.closing) {
            const { promise, resolve } = Promise.withResolvers<void>();
            const before = open.closing;
            open.closing = () => { before(); resolve(); };
            return promise;
          }
          const { promise, resolve } = Promise.withResolvers<void>();
          this.flushChannelCredit(line, id, open);
          const disarm = this.clock.after(this.timeoutMs, () => this.end(line, "timeout", "hc did not answer a CLOSE"));
          open.closing = () => { disarm(); resolve(); };
          line.transport.write(encodeFrame(id, FRAME_CLOSE, new Uint8Array(0)));
          return promise;
        },
      },
    };
  }

  close(): void {
    const line = this.line;
    this.line = null;
    if (line) this.end(line, "closed", "the hc connection was closed");
  }

  private async request<T>(method: string, params: Record<string, unknown>, timeoutMs: number, channel?: ChannelHandlers, given?: Line, cancel?: AbortSignal, beforeWrite?: () => void, confirmWrite?: () => Promise<void>): Promise<T> {
    const line = given ?? this.current();
    const id = this.nextId++;
    let sentAt = Number.POSITIVE_INFINITY;
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    let waitingHello = true;
    const pending: PendingCall = { resolve: resolve as (result: unknown) => void, reject, disarm: undefined, ...(channel ? { channel } : {}) };
    if (method === "terminal.attach" && params["observe"] === true && params["resize_notifications"] === true) pending.requireResizeNotifications = true;
    const expire = () => {
      // the last one to wait gives the line up, so that the next call connects anew; others have limits of their own
      if (waitingHello && line.pending.size === 1) {
        this.end(line, "timeout", `hc hello timed out after ${timeoutMs}ms`);
        return;
      }
      line.pending.delete(id);
      reject(new HcError("timeout", `hc ${method} timed out after ${timeoutMs}ms`));
      // a slow answer (a send waiting for quiet) is no fault of the line; a line that said nothing since is wedged
      if (sentAt !== Number.POSITIVE_INFINITY && line.heardAt < sentAt) this.end(line, "timeout", "hc stopped answering");
    };
    line.pending.set(id, pending);
    const arm = () => { if (line.pending.get(id) === pending) pending.disarm = this.clock.after(timeoutMs, expire); };
    if (line.transport.ready) void line.transport.ready.then(arm, () => {});
    else arm();
    const cancelAtHc = () => {
      if (!line.dead && line.pending.has(id) && sentAt !== Number.POSITIVE_INFINITY) {
        line.transport.write(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } })));
      }
    };
    if (cancel) {
      cancel.addEventListener("abort", cancelAtHc, { once: true });
      const done = () => cancel.removeEventListener("abort", cancelAtHc);
      void promise.then(done, done);
    }
    void line.hello.then(async () => {
      waitingHello = false;
      if (confirmWrite && !line.dead && line.pending.has(id) && !cancel?.aborted) await confirmWrite();
      if (line.dead || !line.pending.has(id)) return;
      if (cancel?.aborted) {
        line.pending.delete(id);
        pending.disarm?.();
        reject(new HcError("cancelled", `hc ${method} was cancelled before it was sent`));
        return;
      }
      beforeWrite?.();
      sentAt = this.clock.now();
      line.transport.write(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", id, method, params })));
    }).catch((error: unknown) => {
      line.pending.delete(id);
      pending.disarm?.();
      reject(error);
    });
    return promise;
  }

  private current(): Line {
    if (this.line && !this.line.dead) return this.line;
    const transport = this.spawn();
    const { promise: hello, resolve: helloDone, reject: helloFailed } = Promise.withResolvers<HelloInfo>();
    // a hello nobody awaited yet must not surface as an unhandled rejection
    hello.catch(() => {});
    const line: Line = { transport, hello, pending: new Map(), channels: new Map(), early: new Map(), abandoned: new Set(), heardAt: this.clock.now(), dead: false };
    this.line = line;
    const fail = (kind: string, message: string) => {
      helloFailed(new HcError(kind, message));
      this.end(line, kind, message);
    };
    let disarmHello: (() => void) | undefined;
    let helloSettled = false;
    const armHello = () => {
      if (!line.dead && !helloSettled) disarmHello = this.clock.after(this.helloTimeoutMs, () => fail("timeout", `hc connect did not answer hello within ${this.helloTimeoutMs}ms`));
    };
    if (transport.ready) void transport.ready.then(armHello, () => {});
    else armHello();
    const settled = () => { helloSettled = true; disarmHello?.(); };
    void hello.then(settled, settled);
    const readFrame = makeFrameReader((frame) => {
      this.onFrame(line, frame);
      // with no call waiting for a channel nobody will ask for these: the second CLOSE of a stream both sides closed at once
      if (line.early.size > 0 && ![...line.pending.values()].some((call) => call.channel)) line.early.clear();
    }, (reason) => this.end(line, "bad_frame", `hc sent an invalid frame (${reason})`));
    void (async () => {
      const reader = transport.readable.getReader();
      const decoder = new TextDecoder();
      let plain = "";
      let framed = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          line.heardAt = this.clock.now();
          if (framed) { readFrame(value); continue; }
          // the hello's answer is the one plain line; every byte after its newline is framed
          const end = value.indexOf(0x0a);
          plain += decoder.decode(end === -1 ? value : value.subarray(0, end), { stream: end === -1 });
          if (plain.length > MAX_PAYLOAD_BYTES) { fail("bad_hello", "hc's hello answer is over its size limit"); return; }
          if (end === -1) continue;
          framed = true;
          const info = parseHello(plain);
          if (typeof info === "string") { fail("bad_hello", info); return; }
          helloDone(info);
          if (end + 1 < value.length) readFrame(value.subarray(end + 1));
        }
      } catch (error) {
        // a transport that could not start says why (hc-connect.ts on Windows starts the core first)
        if (error instanceof HcError) { fail(error.kind, error.message); return; }
      }
      fail("closed", "hc connect ended");
    })();
    void transport.exited.then(() => fail("closed", "hc connect ended"), () => {});
    transport.write(ENCODER.encode(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "hello", params: { generation: HC_GENERATION, framed: true } })}\n`));
    return line;
  }

  private onFrame(line: Line, frame: Frame): void {
    if (line.dead) return;
    if (frame.channel === 0) {
      if (frame.kind === FRAME_DATA) this.onMessage(line, frame.payload);
      return;
    }
    const open = line.channels.get(frame.channel);
    if (!open) {
      if (line.abandoned.has(frame.channel)) {
        if (frame.kind === FRAME_CLOSE) line.abandoned.delete(frame.channel);
        return;
      }
      // not ours yet: kept for the call whose answer names this channel (hc stops sending past its credit window)
      line.early.set(frame.channel, [...(line.early.get(frame.channel) ?? []), frame]);
      return;
    }
    if (frame.kind === FRAME_DATA) {
      // credit back what was taken: hc holds a stream at 256 KiB unacknowledged
      if (!open.closing) {
        if (open.handlers.credit !== "manual") this.queueChannelCredit(line, frame.channel, open, frame.payload.length);
        open.handlers.onData(frame.payload);
      }
    } else if (frame.kind === FRAME_RESIZE && !open.closing && frame.payload.length === 4) {
      const grid = new DataView(frame.payload.buffer, frame.payload.byteOffset, 4);
      open.handlers.onResize?.(grid.getUint16(0, true), grid.getUint16(2, true));
    } else if (frame.kind === FRAME_CLOSE) {
      this.clearChannelCredit(open);
      line.channels.delete(frame.channel);
      open.closing?.();
      open.handlers.onClose(parseReason(frame.payload));
    }
  }

  private onMessage(line: Line, payload: Uint8Array): void {
    let message: unknown;
    try {
      message = JSON.parse(DECODER.decode(payload));
    } catch {
      this.end(line, "bad_frame", "hc sent a message that is not JSON");
      return;
    }
    if (typeof message !== "object" || message === null || !("id" in message) || typeof message.id !== "number") return;
    const call = line.pending.get(message.id);
    const result = "result" in message ? message.result : null;
    const reply = isRecord(result) ? result : null;
    const channel = reply?.["channel"];
    if (call) {
      line.pending.delete(message.id);
      call.disarm?.();
    }
    if (!call || (call.requireResizeNotifications && typeof channel === "number" && reply?.["resize_notifications"] !== true)) {
      call?.reject(new HcError("unavailable", "hc did not grant observer resize notifications"));
      if (typeof channel === "number") {
        line.early.delete(channel);
        line.abandoned.add(channel);
        line.transport.write(encodeFrame(channel, FRAME_CLOSE, new Uint8Array(0)));
      }
      return;
    }
    if ("error" in message && typeof message.error === "object" && message.error !== null) {
      const error = message.error;
      const data = "data" in error && typeof error.data === "object" && error.data !== null ? error.data : null;
      const kind = data && "kind" in data && typeof data.kind === "string" ? data.kind : "error";
      call.reject(new HcReplyError(kind, "message" in error && typeof error.message === "string" ? error.message : "hc refused the call"));
      return;
    }
    if (call.channel && typeof channel === "number") {
      line.channels.set(channel, { handlers: call.channel, owedCredit: 0 });
      const early = line.early.get(channel) ?? [];
      line.early.delete(channel);
      for (const frame of early) this.onFrame(line, frame);
    }
    call.resolve(result);
  }

  private end(line: Line, kind: string, message: string): void {
    if (line.dead) return;
    line.dead = true;
    // told first; what it throws still reaches the caller, but only once the line is cleaned up (a dead line is never ended again)
    try {
      this.onEnd?.(kind, message);
    } finally {
      if (this.line === line) this.line = null;
      for (const call of line.pending.values()) {
        call.disarm?.();
        call.reject(new HcError(kind, message));
      }
      line.pending.clear();
      line.early.clear();
      line.abandoned.clear();
      const channels = [...line.channels.values()];
      line.channels.clear();
      for (const open of channels) {
        this.clearChannelCredit(open);
        open.closing?.();
        open.handlers.onClose({ reason: "connection_lost" });
      }
      try { line.transport.kill(); } catch { }
    }
  }

  private clearChannelCredit(open: OpenChannel): void {
    open.cancelCredit?.();
    open.cancelCredit = undefined;
    open.owedCredit = 0;
  }

  private flushChannelCredit(line: Line, id: number, open: OpenChannel): void {
    open.cancelCredit?.();
    open.cancelCredit = undefined;
    if (line.dead || open.closing || open.owedCredit === 0) {
      open.owedCredit = 0;
      return;
    }
    const bytes = open.owedCredit;
    open.owedCredit = 0;
    line.transport.write(encodeFrame(id, FRAME_CREDIT, credit(bytes)));
  }

  private queueChannelCredit(line: Line, id: number, open: OpenChannel, bytes: number): void {
    if (bytes <= 0) return;
    open.owedCredit += bytes;
    if (open.owedCredit >= AUTO_CREDIT_BATCH_BYTES) {
      this.flushChannelCredit(line, id, open);
      return;
    }
    open.cancelCredit ??= this.clock.after(AUTO_CREDIT_QUIET_MS, () => {
      open.cancelCredit = undefined;
      if (line.channels.get(id) === open) this.flushChannelCredit(line, id, open);
    }, true);
  }
}

function credit(bytes: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, bytes, true);
  return payload;
}

function parseReason(payload: Uint8Array): Record<string, unknown> | null {
  if (payload.length === 0) return null;
  try {
    const reason: unknown = JSON.parse(new TextDecoder().decode(payload));
    return typeof reason === "object" && reason !== null && !Array.isArray(reason) ? reason as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function parseHello(text: string): HelloInfo | string {
  let message: { result?: { generation?: unknown; framed?: unknown; version?: unknown; core?: { id?: unknown; name?: unknown }; methods?: unknown; features?: unknown; keeps_running_after_logout?: unknown; logout_linger_user?: unknown }; error?: { message?: unknown } };
  try {
    message = JSON.parse(text);
  } catch {
    return "hc answered hello with something that is not JSON";
  }
  if (message.error) return `hc refused hello: ${typeof message.error.message === "string" ? message.error.message : "no reason given"}`;
  const result = message.result;
  if (result?.generation !== HC_GENERATION) return `hc speaks protocol generation ${String(result?.generation)}; Ovis speaks ${HC_GENERATION}`;
  if (result.framed !== true) return "hc did not switch the connection to framed mode";
  if (typeof result.version !== "string" || typeof result.core?.id !== "string" || typeof result.core.name !== "string") return "hc's hello is missing its version or core";
  // Check every line before any queued call or attach, including after the core restarts.
  if (!supportedHcVersion(result.version)) return HC_UPDATE_REQUIRED;
  const strings = (list: unknown): string[] => (Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []);
  const warning = logoutWarning(result);
  return { version: result.version, core: { id: result.core.id, name: result.core.name }, methods: strings(result.methods), features: strings(result.features), ...(warning ? { logoutWarning: warning } : {}) };
}
