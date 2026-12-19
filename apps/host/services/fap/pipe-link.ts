import type { CallParams, CallerFrame, Delivered, FapError, Hello, Json, JsonObject, Link, LinkRequest, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { AGENT_HELLO_MS } from "../../../../packages/protocol/agent-link.ts";
import { FAP_WHOLE_THREAD } from "../../../../packages/protocol/fap-terminal.ts";
import { ENV_GIVEN_OPS, RETRY } from "./ops.ts";

/** One line pipe to `link serve`: what is written is one frame per line, `lines` is each line it sends back. */
export interface LinePipe {
  write(line: string): Promise<void>;
  readonly lines: AsyncIterable<string>;
  close(): Promise<void>;
  /** Ends the far end at once: a pipe that broke the protocol or stalled is not used again. */
  kill?(): void;
}

/** A Link failure raised where the contract has no Result to answer with: `hello()` and a subscription. */
export class LinkError extends Error {
  constructor(readonly error: FapError) { super(error.message); }
}

type Phase = "not_reached" | "unanswered";

/** How a pipe failure reads to the caller: `phase` says whether the request can have run on the host. */
export function linkFailure(reason: string, phase: Phase, message: string, details: JsonObject = {}): FapError {
  return { code: "device_unavailable", message, details: { ...details, reason, link: { phase, route: "pipe" } } };
}

const refused = (error: FapError): Result => ({ kind: "error", error });

/** The answers this pipe made itself, never the host: only these may decide a resend. */
const TRANSPORT = new WeakSet<object>();
const transport = (error: FapError): Result => {
  const result = refused(error);
  TRANSPORT.add(result);
  return result;
};

/** The pipe's own failure reason for a call's answer, or undefined when the answer came from the host. */
export function transportReason(answer: Result): string | undefined {
  if (answer.kind !== "error" || !TRANSPORT.has(answer)) return undefined;
  const reason = answer.error.details?.["reason"];
  return typeof reason === "string" ? reason : undefined;
}

const SELECTOR_OPS = new Set([
  "thread_receipt", "thread_send", "thread_interrupt", "thread_retract", "thread_set_model", "thread_set_reasoning",
  "thread_close", "thread_read", "thread_rename", "request_answer", "thread_config_get", "thread_config_set", "entity_cancel",
]);
const selectorOf = (thread: unknown): "exact" | "bare" => typeof thread === "string" && FAP_WHOLE_THREAD.test(thread) ? "exact" : "bare";

/**
 * A call's params checked before anything is opened or sent, as one JSON snapshot: an object, a wait_ms a timer can
 * hold, nothing JSON cannot carry. What is validated is what is sent, whatever the caller does with its object later.
 */
export function preflight(params: Json): { params: JsonObject } | { error: FapError } {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return { error: { code: "invalid_arguments", message: "A call's params are an object.", details: { reason: "params_not_object" } } };
  }
  let snapshot: JsonObject;
  try {
    snapshot = JSON.parse(JSON.stringify(params)) as JsonObject;
  } catch {
    return { error: { code: "invalid_arguments", message: "A call's params must be plain JSON.", details: { reason: "params_not_json" } } };
  }
  const wait = snapshot["wait_ms"];
  if (wait !== undefined && !(typeof wait === "number" && Number.isSafeInteger(wait) && wait >= 0 && wait <= MAX_WAIT_MS)) {
    return { error: { code: "invalid_arguments", message: `wait_ms is a whole number of milliseconds, at most ${MAX_WAIT_MS}.`, details: { reason: "invalid_field", field: "wait_ms" } } };
  }
  return { params: snapshot };
}

/** A call's answer as the spec shapes it: kind ok, or kind error with an error that has a code and a message. */
function wellFormedResult(value: JsonObject): boolean {
  if (value["kind"] === "ok") return true;
  const error = value["error"];
  return value["kind"] === "error" && typeof error === "object" && error !== null && !Array.isArray(error)
    && typeof (error as JsonObject)["code"] === "string" && typeof (error as JsonObject)["message"] === "string";
}

/** A create names no thread yet (`bare`, as the spec's own frames send it); a thread is `exact` only by its whole id. */
function selectorFor(op: string, params: JsonObject): "exact" | "bare" | undefined {
  if (op === "thread_create") return "bare";
  return SELECTOR_OPS.has(op) ? selectorOf(params["thread"]) : undefined;
}

/** The events a caller grants at a time, and how few may be left before it grants more (the spec's 64 and 32). */
export const WINDOW = 64;
/** The longest wait a call may ask for (`wait_ms`); a longer, negative or fractional one is refused before it is sent. */
export const MAX_WAIT_MS = 3_600_000;
const TOP_UP_AT = 32;

export interface PipeLinkOptions {
  helloMs?: number;
  callMs?: number;
  closeMs?: number;
  /** Told when this link gives the pipe up (no frame, a stall, a refused write), so the owner ends the far end for good. */
  onBroken?: () => void;
}

type Reply = { result: JsonObject } | { error: { code: number; message: string } };
/**
 * How a request ended. `unsent`: the pipe had ended before its line was started, so it cannot have run. `lost`: its
 * line was written, or may have been, and no answer came. `late`: its deadline passed; `stalled` when the pipe sent
 * nothing back since the request went out, and the pipe is then ended.
 */
type Outcome = Reply | { unsent: true } | { stopped: true } | { lost: true } | { aborted: true } | { late: true; stalled: boolean };

export interface PipeLink extends Link {
  /** A host-bound call can recheck the actual pipe's hello and its caller immediately before writing. */
  call(op: string, params: Json, limits?: { readonly signal?: StopSignal; readonly beforeWrite?: (host: Hello) => FapError | undefined }): Promise<Result>;
  /** Settles once the pipe has ended, for any reason. */
  readonly ended: Promise<void>;
  /** How many lines the host has sent: none means it wrote nothing on its stdout. */
  linesRead(): number;
}

/**
 * The Link over one pipe. It sends one `hello` before anything else, refuses an op the host did not list, and answers
 * a request the pipe lost by its phase. `details.reason` says what to do next: `not_sent` and `not_dispatched` (the
 * host's goodbye, error 2) ran nothing and may be sent again anywhere; `delivery_unknown` is a write that may have run
 * (`prior_effect`) and is never sent again; `link_lost` and `timeout` are a read that got no answer. A line that is no
 * frame, or a call past its deadline on a pipe silent since it went out, ends the pipe.
 */
export function pipeLink(pipe: LinePipe, { helloMs = AGENT_HELLO_MS, callMs = 120_000, closeMs = 5_000, onBroken }: PipeLinkOptions = {}): PipeLink {
  let nextId = 1;
  let closed = false;
  let ended = false;
  let heard = 0;
  let helloAnswer: Promise<Hello> | undefined;
  const pending = new Map<number, (reply: Reply | { lost: true }) => void>();
  const feeds = new Map<number, Feed>();

  const finish = () => {
    if (ended) return;
    ended = true;
    for (const settle of pending.values()) settle({ lost: true });
    pending.clear();
    for (const feed of feeds.values()) feed.end(linkFailure("link_lost", "unanswered", "The link to the agent host ended while this stream was open."));
    feeds.clear();
  };

  /** Gives the pipe up: everything on it is answered by its phase now, and the far end is ended. */
  const broken = () => {
    finish();
    if (pipe.kill) pipe.kill(); else void pipe.close();
    onBroken?.();
  };

  const reading = (async () => {
    try {
      for await (const line of pipe.lines) {
        heard += 1;
        const frame = parse(line);
        if (frame === undefined) { broken(); break; }
        const error = frame.error as { code?: unknown; message?: unknown } | null | undefined;
        const wellFormedError = typeof error === "object" && error !== null && typeof error.code === "number" && typeof error.message === "string";
        if (typeof frame.id === "number" && ("result" in frame ? !("error" in frame) && typeof frame.result === "object" && frame.result !== null : wellFormedError)) {
          const settle = pending.get(frame.id);
          pending.delete(frame.id);
          settle?.("error" in frame ? { error: frame.error as { code: number; message: string } } : { result: frame.result as JsonObject });
        } else if (frame.id === undefined && (frame.method === "event" || frame.method === "end") && typeof frame.params === "object" && frame.params !== null) {
          const params = frame.params as { sub: number; event?: Delivered; error?: FapError };
          const feed = feeds.get(params.sub);
          if (frame.method === "event" && params.event !== undefined) feed?.push(params.event);
          else if (frame.method === "end") { feeds.delete(params.sub); feed?.end(params.error); }
        } else {
          broken();
          break;
        }
      }
    } catch {
      // a pipe that breaks while read ends like one that closed
    } finally {
      finish();
    }
  })();

  const send = (frame: CallerFrame) => pipe.write(JSON.stringify(frame));

  /** Writes a request and settles on its reply, the end of the pipe, its deadline or its signal, whichever comes first, even while the write itself is under way. */
  const request = async (frame: LinkRequest, ms: number, signal?: StopSignal, trailer?: CallerFrame): Promise<Outcome> => {
    if (ended) return { unsent: true };
    if (signal?.aborted) return { stopped: true };
    const answer = new Promise<Reply | { lost: true }>((resolve) => pending.set(frame.id, resolve));
    const heardAtSend = heard;
    // a trailer (a stream's first credit) goes in the same write, so no other frame comes between the two
    const line = trailer === undefined ? JSON.stringify(frame) : `${JSON.stringify(frame)}\n${JSON.stringify(trailer)}`;
    // a write the pipe refused leaves the pipe unusable: it is ended, so its child is ended with it
    const refusedWrite = pipe.write(line).then(() => new Promise<never>(() => undefined), () => { pending.delete(frame.id); broken(); return { lost: true } as const; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Outcome>((resolve) => { timer = setTimeout(() => resolve({ late: true, stalled: heard === heardAtSend }), ms); });
    let onAbort: (() => void) | undefined;
    const stop = signal === undefined ? [] : [new Promise<Outcome>((resolve) => {
      onAbort = () => resolve({ aborted: true });
      signal.addEventListener("abort", onAbort, { once: true });
    })];
    try {
      const outcome = await Promise.race([answer, refusedWrite, late, ...stop]);
      if ("late" in outcome || "aborted" in outcome) {
        pending.delete(frame.id);
        if ("late" in outcome && outcome.stalled) broken();
        else if (!ended) void send({ jsonrpc: "2.0", method: "cancel", params: { id: frame.id } }).catch(() => undefined);
      }
      return outcome;
    } finally {
      clearTimeout(timer);
      if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    }
  };

  const hello = (): Promise<Hello> => {
    helloAnswer ??= (async () => {
      const reply = await request({ jsonrpc: "2.0", id: nextId++, method: "hello", params: { versions: [1] } }, helloMs);
      if ("result" in reply && reply.result["link"] === 1 && Array.isArray(reply.result["ops"])) return reply.result as unknown as Hello;
      if ("result" in reply || ("error" in reply && reply.error.code === 3)) {
        throw new LinkError({ code: "unsupported", message: "The agent host speaks another link version.", details: { reason: "link_version" } });
      }
      if ("late" in reply) broken();
      throw new LinkError(linkFailure("hello_failed", "not_reached", "The agent host did not answer hello."));
    })();
    return helloAnswer;
  };

  const closedError = () => linkFailure("link_closed", "not_reached", "This link to the agent host is closed.");

  const call: PipeLink["call"] = async (op, params, limits) => {
    if (closed) return refused(closedError());
    const checked = preflight(params);
    if ("error" in checked) return refused(checked.error);
    const fields = checked.params;
    const wait = fields["wait_ms"];
    if (limits?.signal?.aborted) return refused(linkFailure("aborted", "not_reached", "The call was stopped before it was sent."));
    let host: Hello;
    try {
      host = await hello();
    } catch (error) {
      return refused(error instanceof LinkError ? error.error : linkFailure("hello_failed", "not_reached", String(error)));
    }
    if (!host.ops.includes(op)) {
      return refused({ code: "unsupported", message: `The agent host does not answer ${op}.`, details: { op, host_revision: host.skill_head ?? null } });
    }
    if (!ended && !limits?.signal?.aborted) {
      const refusal = limits?.beforeWrite?.(host);
      if (refusal) return refused(refusal);
    }
    const selector = selectorFor(op, fields);
    const frame = { op, params: fields, ...(ENV_GIVEN_OPS.has(op) ? { env_given: false } : {}), ...(selector === undefined ? {} : { selector }) } as CallParams;
    const waitMs = typeof wait === "number" ? wait + 5_000 : 0;
    const reply = await request({ jsonrpc: "2.0", id: nextId++, method: "call", params: frame }, Math.max(callMs, waitMs), limits?.signal);
    const write = RETRY[op] !== "read";
    const mayHaveRun = (why: string, details: JsonObject = {}) =>
      transport(linkFailure("delivery_unknown", "unanswered", `${why}: read the thread before calling again.`, { ...details, prior_effect: true }));
    if ("result" in reply) {
      if (wellFormedResult(reply.result)) return reply.result as unknown as Result;
      broken();
      return write ? mayHaveRun("The agent host answered this call with no result the spec knows") : transport(linkFailure("link_lost", "unanswered", "The agent host answered this call with no result the spec knows."));
    }
    if ("stopped" in reply) return refused(linkFailure("aborted", "not_reached", "The call was stopped before it was sent."));
    if ("error" in reply) {
      return reply.error.code === 2
        ? transport(linkFailure("not_dispatched", "not_reached", "The agent host had said goodbye and ran none of this call."))
        // a failure the host reports after taking the call says nothing of what ran before it failed
        : write
          ? mayHaveRun("The agent host failed this call", { output: reply.error.message })
          : transport(linkFailure("host_error", "unanswered", "The agent host failed this call.", { output: reply.error.message }));
    }
    if ("unsent" in reply) return transport(linkFailure("not_sent", "not_reached", "The link to the agent host had ended before this call was sent."));
    if ("aborted" in reply) return write ? mayHaveRun("The call was stopped after it was sent") : transport(linkFailure("aborted", "unanswered", "The call was stopped after it was sent."));
    if ("late" in reply && !reply.stalled) return write ? mayHaveRun("The agent host did not answer in time") : transport(linkFailure("timeout", "unanswered", "The agent host did not answer in time."));
    return write ? mayHaveRun("The link to the agent host ended before this call was answered") : transport(linkFailure("link_lost", "unanswered", "The link to the agent host ended before this call was answered."));
  };

  /** One subscription as an iterator whose `return()` ends it at once, even while one or more `next()` wait. */
  const subscribe = ({ signal, thread, from_seq, from_turn, replay, until_idle, all_scope, vocabulary }: SubscribeParams): AsyncIterator<Delivered> => {
    const queue: Delivered[] = [];
    const waiters: { resolve: (result: IteratorResult<Delivered>) => void; reject: (error: unknown) => void }[] = [];
    let over: { error?: FapError } | undefined;
    let id: number | undefined;
    let done = false;
    let granted = WINDOW;
    let consumed = 0;

    const stop = () => {
      if (done) return;
      done = true;
      queue.length = 0;
      forget();
      if (id !== undefined) {
        feeds.delete(id);
        if (over === undefined && !ended) void send({ jsonrpc: "2.0", method: "cancel", params: { id } }).catch(() => undefined);
      }
      for (const waiter of waiters.splice(0)) waiter.resolve({ done: true, value: undefined });
    };

    const settle = () => {
      while (waiters.length > 0) {
        const value = queue.shift();
        if (value !== undefined) {
          consumed += 1;
          if (granted - consumed <= TOP_UP_AT && id !== undefined && !ended && !done) {
            const n = WINDOW - (granted - consumed);
            granted += n;
            void send({ jsonrpc: "2.0", method: "credit", params: { sub: id, n } }).catch(() => broken());
          }
          waiters.shift()?.resolve({ done: false, value });
          continue;
        }
        if (over === undefined) return;
        done = true;
        forget();
        const error = over.error;
        for (const waiter of waiters.splice(0)) {
          if (error !== undefined) waiter.reject(new LinkError(error)); else waiter.resolve({ done: true, value: undefined });
        }
        over = { };
        return;
      }
    };

    if (signal?.aborted) done = true;
    else signal?.addEventListener("abort", stop, { once: true });
    function forget() { signal?.removeEventListener("abort", stop); }

    const open = async () => {
      if (closed) throw new LinkError(closedError());
      await hello();
      if (done) return;
      id = nextId++;
      feeds.set(id, {
        push: (value) => { queue.push(value); settle(); },
        end: (error) => { over = error === undefined ? {} : { error }; settle(); },
      });
      const sub = id;
      const wire = {
        thread,
        ...(from_seq === undefined ? {} : { from_seq }), ...(from_turn === undefined ? {} : { from_turn }),
        ...(replay === undefined ? {} : { replay }), ...(until_idle === undefined ? {} : { until_idle }),
        ...(vocabulary === undefined ? {} : { vocabulary }), ...(all_scope === undefined ? {} : { all_scope }),
        selector: selectorOf(thread),
      };
      const reply = await request({ jsonrpc: "2.0", id: sub, method: "subscribe", params: wire }, helloMs, undefined,
        { jsonrpc: "2.0", method: "credit", params: { sub, n: WINDOW } });
      if (done || "result" in reply) return;
      feeds.delete(sub);
      over = { error: "error" in reply
        ? linkFailure("host_error", "unanswered", "The agent host failed this stream.", { output: reply.error.message })
        : linkFailure("cursor_unknown", "not_reached", "The stream to the agent host was lost before it started.") };
      settle();
    };
    if (!done) {
      open().catch((error: unknown) => {
        if (done) return;
        over = { error: error instanceof LinkError ? error.error : linkFailure("hello_failed", "not_reached", String(error)) };
        settle();
      });
    }

    return {
      next() {
        if (done) return Promise.resolve({ done: true, value: undefined });
        return new Promise<IteratorResult<Delivered>>((resolve, reject) => {
          waiters.push({ resolve, reject });
          settle();
        });
      },
      return() {
        stop();
        return Promise.resolve({ done: true, value: undefined });
      },
    };
  };

  return {
    ended: reading,
    linesRead: () => heard,

    async hello() {
      if (closed) throw new LinkError(closedError());
      return hello();
    },

    call,

    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      return { [Symbol.asyncIterator]: () => subscribe(params) };
    },

    /** Sends `close {}` (bounded by closeMs) and ends the pipe's input; ending the far end, if it stays, is the owner's. */
    async close() {
      if (closed) return;
      closed = true;
      if (!ended && helloAnswer !== undefined) await request({ jsonrpc: "2.0", id: nextId++, method: "close", params: {} }, closeMs);
      await pipe.close().catch(() => undefined);
    },
  };
}

interface Feed {
  push(value: Delivered): void;
  end(error?: FapError): void;
}

/** A host frame, or undefined for a line that is none: a host that breaks the protocol is not read further. */
function parse(line: string): ({ id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown }) | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) && (value as { jsonrpc?: unknown }).jsonrpc === "2.0" ? value : undefined;
  } catch {
    return undefined;
  }
}
