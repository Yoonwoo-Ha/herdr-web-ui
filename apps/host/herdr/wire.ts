import { checkedHerdrSocket, type EventFrame, type HandOff, HerdrError, type HerdrSubscription, isRecord, LARGE_REPLY_BYTES, LARGE_REPLY_METHODS, LINE_BYTES, refuseLiveHerdr, type SubscribeHandlers, type Subscription } from "./channel.ts";

/** A runtime's answer to one call, as herdr's socket carries it: the result, or the runtime's own refusal. */
export type WireReply = { result: unknown } | { error: { code: string; message: string } };

/**
 * A runtime that answers herdr's calls inside this process (herdr-core). The client (client.ts) reaches it by the
 * address it is served under, where herdr's own server is reached over its socket, so a caller names a runtime the
 * same way for both and never learns which one answers.
 *
 * `call` answers one request; a throw is a failure of the runtime itself, not its refusal. A write into a pane comes with
 * its `handOff`, which the runtime tells where the bytes reach the pane, in the pane's input turn (HandOff). `subscribe` streams events
 * as herdr's `events.subscribe` does: `onStarted` once the stream is open, then `onEvent`, and an end is `onError`
 * (if it failed) then `onClose`. The client keeps the caller's side as it does over herdr's socket: the time limit,
 * the sender's confirm and guard only once the caller's code has returned, the copies of params, answers and events,
 * and every handler called later, in order. No handler runs on the runtime's stack. None runs before `subscribe`
 * returns. None runs after `close` returns. Events told together may reach their handlers in one go, as lines read in
 * one chunk do over the socket.
 */
export interface HerdrWire {
  /** `handOff`: the write gate and ledger of a write into a pane (channel.ts HandOff), passed on by every forwarder; undefined for no writer */
  call(method: string, params: Record<string, unknown>, handOff: HandOff | undefined, beforeWrite?: () => void): Promise<WireReply>;
  subscribe(subscriptions: HerdrSubscription[], handlers: SubscribeHandlers): Subscription;
}

/**
 * `wire` served on by another layer (the runtime's own registration): each call passed whole, its hand-off too, and
 * told to `track` until it settles. A forwarder that dropped the hand-off would skip the write gate and the ledger.
 */
export function forwarding(wire: HerdrWire, track: (call: Promise<WireReply>) => void): HerdrWire {
  return {
    call: (method, params, handOff, beforeWrite) => {
      const call = wire.call(method, params, handOff, beforeWrite);
      track(call);
      return call;
    },
    subscribe: (subscriptions, handlers) => wire.subscribe(subscriptions, handlers),
  };
}

const served = new Map<string, { wire: HerdrWire }>();

/**
 * Serves `wire` under `address` until the returned function is called; an address serves one wire at a time. Each
 * registration ends only itself: a stale call does not end a later one of the same wire.
 */
export function serveWire(address: string, wire: HerdrWire): () => void {
  if (served.has(address)) throw new Error(`a herdr runtime is served at ${address} already`);
  const registration = { wire };
  served.set(address, registration);
  return () => { if (served.get(address) === registration) served.delete(address); };
}

/** Whether any runtime is served in this process: none on herdr, so its calls look nothing up. */
export function anyServed(): boolean {
  return served.size > 0;
}

export function wireAt(address: string): HerdrWire | null {
  return served.get(address)?.wire ?? null;
}

/**
 * The registration serving `address` now, to hold until a call is handed over: a call handed nothing once the
 * registration it looked up ended (or another took its place). Ending a registration hands nothing more to its wire;
 * a call already handed over runs to its answer, and a subscription already open stays until its runtime or its
 * subscriber ends it.
 */
export function registrationAt(address: string): { readonly wire: HerdrWire } | null {
  return served.get(address) ?? null;
}


/**
 * The runtime served in this process at `socketPath` (wire.ts), or null to dial it. Asked in the order a dial asks:
 * the live-session refusal on the address as given, then the machine profile's check; with nothing served (herdr),
 * nothing is asked here and the dial asks as before. (With some runtime served elsewhere, a dial asks the check again:
 * a machine profile, the one server that installs a check, serves herdr alone.)
 */
export function servedWire(socketPath: string): Served | null {
  if (!anyServed()) return null;
  refuseLiveHerdr(socketPath);
  const address = checkedHerdrSocket(socketPath);
  const registration = registrationAt(address);
  return registration === null ? null : { wire: registration.wire, address, registration };
}

export interface Served { wire: HerdrWire; address: string; registration: { readonly wire: HerdrWire } }

/** What a failure in this process tells a caller, as a failure on herdr's socket does: `socket_error` with its message. */
function socketError(error: unknown): HerdrError {
  let message = "herdr socket error";
  try { if (error instanceof Error && typeof error.message === "string") message = error.message; } catch {}
  return new HerdrError("socket_error", message);
}

const ERROR_KINDS = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "HerdrError", "AbortError"]);

/** A failure's kind for a log line, one of a fixed few, never what it carried; nothing it does can throw here. */
function failedAs(error: unknown): string {
  try {
    const name = error instanceof Error ? error.name : null;
    return typeof name === "string" && ERROR_KINDS.has(name) ? name : "other";
  } catch { return "other"; }
}

function logged(what: string, error: unknown): void {
  try { console.error(`herdr wire: ${what} (${failedAs(error)})`); } catch {}
}

/** The bytes of one line of herdr's socket that would carry `frame`, or null for what JSON cannot carry. */
function lineOf(frame: unknown): string | null {
  try {
    const line = JSON.stringify(frame);
    return typeof line === "string" ? line : null;
  } catch { return null; }
}

/**
 * An events subscription on a runtime served in this process, held to what a subscription over herdr's socket
 * promises its handlers. The wire's own calls only queue: the handlers run later, in order, once the runtime's code
 * and the caller's have returned (those queued together in one go, as lines read in one chunk are over the socket),
 * so none runs on the runtime's stack (where a throw would end hc's connection and every terminal on it), none
 * before this returns, and none after `close`. A handler that throws is logged and the next one still runs.
 * An event is a copy of its own, made when it is told; one that is no event (a string `event`, an object `data`),
 * cannot be copied, or is longer than a line of herdr's socket may be ends the subscription with `bad_frame`, as
 * on the socket, so the subscriber reads afresh. A request longer than a line is never sent: it ends at once.
 * `onClose` comes once, after any `onError`. The runtime's side is closed at most once, also when it ended
 * before the runtime's `subscribe` returned.
 */
export function wireSubscription(served: Served, id: string, subscriptions: HerdrSubscription[], handlers: SubscribeHandlers): Subscription {
  let closed = false;
  let ended = false;
  let inner: Subscription | null = null;
  let innerClosed = false;
  let closeWanted = false;
  const queue: (() => void)[] = [];
  const drain = () => {
    while (queue.length > 0 && !closed) {
      try { queue.shift()!(); }
      catch (error) { logged("an events handler failed", error); }
    }
    queue.length = 0;
  };
  const later = (told: () => void) => {
    if (ended) return;
    // a microtask, after the runtime's code and the caller's have returned: no timer, which a test's fake clock (or
    // its restoring) can hold back, as an immediate and a timer of 0 were seen to be in core-wire.test.ts
    if (queue.push(told) === 1) queueMicrotask(drain);
  };
  const closeInner = () => {
    if (inner === null) { closeWanted = true; return; }
    if (innerClosed) return;
    innerClosed = true;
    try { inner.close(); }
    catch (error) { logged("a subscription did not close", error); }
  };
  const end = (error?: HerdrError) => {
    if (error) later(() => handlers.onError?.(error));
    later(() => { closed = true; handlers.onClose?.(); });
    ended = true;
  };
  const request = lineOf({ id, method: "events.subscribe", params: { subscriptions } });
  if (request === null || Buffer.byteLength(request) > LINE_BYTES) {
    end();
    return { close() { closed = true; ended = true; } };
  }
  // nothing is awaited from here to the hand-over: a registration that ended (or another took the place of) gets nothing
  if (registrationAt(served.address) !== served.registration) {
    end(new HerdrError("connect_failed", `cannot reach herdr at ${served.address}: it is no longer served`));
    return { close() { closed = true; ended = true; } };
  }
  try {
    inner = served.wire.subscribe((JSON.parse(request) as { params: { subscriptions: HerdrSubscription[] } }).params.subscriptions, {
      onStarted: () => later(() => handlers.onStarted?.()),
      onEvent: (frame) => {
        if (ended) return;
        const line = lineOf(frame);
        const bytes = line === null ? 0 : Buffer.byteLength(line);
        const copy = line === null || bytes > LINE_BYTES ? null : JSON.parse(line) as unknown;
        if (copy === null || !isRecord(copy) || typeof copy["event"] !== "string" || !isRecord(copy["data"])) {
          const reason = line === null ? "not a frame" : bytes > LINE_BYTES ? `over the ${LINE_BYTES}-byte line limit` : "malformed event";
          end(new HerdrError("bad_frame", `herdr sent an invalid events.subscribe frame (${reason}, ${bytes} bytes)`));
          closeInner();
          return;
        }
        later(() => handlers.onEvent(copy as EventFrame));
      },
      onError: (error) => later(() => handlers.onError?.(error)),
      onClose: () => end(),
    });
  } catch (error) {
    end(new HerdrError("connect_failed", error instanceof Error ? error.message : String(error)));
  }
  if (closeWanted) closeInner();
  return {
    close() {
      if (closed) return;
      closed = true;
      ended = true;
      closeInner();
    },
  };
}

/**
 * One request to a runtime served in this process (wire.ts), kept as a request over herdr's socket is: the time
 * limit runs from the start; like the socket's connect, the call goes on only once the caller's own code has
 * returned, so the sender's confirm and guard are never asked before it has (a caller may still change what they read);
 * a confirm or guard that refuses sends nothing (`cancelled`), nor does a call whose time ran out meanwhile, nor one
 * whose registration ended before it was handed over (`connect_failed`), checked with nothing awaited between that
 * and the hand-over; a request line longer than herdr's socket takes is cut off (`closed`), and so is a reply line
 * (`bad_frame`); the wire and the caller each hold their own copy; a refusal is a HerdrError from the reply, and any
 * other failure on the way `socket_error`, as on the socket.
 */
export async function wireCall(served: Served, id: string, method: string, params: object, timeoutMs: number, guard: (() => boolean) | undefined, confirm: (() => Promise<boolean>) | undefined, connected: () => void, handOff?: HandOff): Promise<unknown> {
  const timeout = new HerdrError("timeout", `herdr ${method} timed out after ${timeoutMs}ms`);
  const { promise: timedOut, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(timeout), timeoutMs);
  // the timer may not get a turn before a call that is due is handed over: the deadline is also read off the clock
  const deadline = performance.now() + timeoutMs;
  const ours = (error: unknown): HerdrError => error === timeout ? timeout : socketError(error);
  try {
    // after the caller's own code has returned, without a timer: see wireSubscription
    await Promise.resolve();
    connected();
    let allowed: boolean;
    try { allowed = (confirm ? await Promise.race([confirm(), timedOut]) : true) && (!guard || guard()); }
    catch (error) { throw ours(error); }
    if (!allowed) throw new HerdrError("cancelled", `herdr ${method} was not sent: the sender may no longer send`);
    const request = lineOf({ id, method, params });
    if (request === null) throw socketError(new Error(`herdr ${method}'s request could not be written`));
    if (Buffer.byteLength(request) > LINE_BYTES) throw new HerdrError("closed", `herdr closed the connection before answering ${method}`);
    // the runtime's own copy, read before the last checks: nothing that takes time runs after them
    const handed = (JSON.parse(request) as { params: Record<string, unknown> }).params;
    // nothing is awaited from here to the hand-over: a call whose time ran out, or whose registration ended, is never
    // handed over
    if (performance.now() >= deadline) throw timeout;
    if (registrationAt(served.address) !== served.registration) throw new HerdrError("connect_failed", `cannot reach herdr at ${served.address}: it is no longer served`);
    const refused = () => new HerdrError("cancelled", `herdr ${method} was not sent: the sender may no longer send`);
    // the sender asked again once the pane's write gate admits it: a wait there (another's typing lease) can outlast
    // the authority it had above, a card's question ending meanwhile
    const asked = handOff === undefined || (!guard && !confirm) ? handOff : {
      confirmWrite: confirm ? async () => {
        if (!await Promise.race([confirm(), timedOut]) || performance.now() >= deadline) throw refused();
      } : undefined,
      enter: () => {
        const admission = handOff.enter();
        if (admission !== null && guard && !guard()) { admission.leave(); throw refused(); }
        return admission;
      },
      admit: async () => {
        const admission = await handOff.admit();
        let still = false;
        try { still = (confirm ? await Promise.race([confirm(), timedOut]) : true) && (!guard || guard()); }
        finally { if (!still) admission.leave(); }
        if (!still) throw refused();
        return admission;
      },
    };
    // The adapter can await a layout read, a terminal attach or hc's hello after admission.
    const beforeWrite = guard ? () => { if (!guard()) throw refused(); } : undefined;
    let reply: WireReply;
    try { reply = await Promise.race([served.wire.call(method, handed, asked, beforeWrite), timedOut]); }
    catch (error) { throw ours(error); }
    const limit = LARGE_REPLY_METHODS.has(method) ? LARGE_REPLY_BYTES : LINE_BYTES;
    const answer = lineOf("error" in reply ? { id, error: { code: String(reply.error.code), message: String(reply.error.message) } } : { id, result: reply.result });
    if (answer === null) throw socketError(new Error(`herdr-core answered ${method} with what JSON cannot carry`));
    // sized before it is read back, as the socket's line reader does: an answer over the limit is never decoded
    const bytes = Buffer.byteLength(answer);
    if (bytes > limit) throw new HerdrError("bad_frame", `herdr sent an invalid reply to ${method} (over the ${limit}-byte line limit, ${bytes} bytes)`);
    const parsed = JSON.parse(answer) as { result?: unknown; error?: { code: string; message: string } };
    if (parsed.error) throw new HerdrError(parsed.error.code, parsed.error.message, true);
    if (!("error" in reply) && reply.result !== undefined && !Object.hasOwn(parsed, "result")) throw socketError(new Error(`herdr-core answered ${method} with what JSON cannot carry`));
    return parsed.result;
  } finally {
    clearTimeout(timer);
  }
}
