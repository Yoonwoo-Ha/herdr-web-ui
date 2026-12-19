import { nativeBridge, nativeEnabled } from "./native-sdk.ts";
import type { Delivered, FapError, Json, Link, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { type ChildPipe, linkServeCommand, spawnLinkServe, type Command, type Unavailable } from "./link-serve.ts";
import { RETRY } from "./ops.ts";
import { LinkError, linkFailure, pipeLink, type PipeLink, type PipeLinkOptions, preflight, transportReason } from "./pipe-link.ts";

export interface Timer {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimer: Timer = {
  set: (run, ms) => { const handle = setTimeout(run, ms); (handle as { unref?: () => void }).unref?.(); return handle; },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface BridgeOptions {
  command?: () => Command;
  spawn?: (argv: readonly string[]) => ChildPipe | { readonly reason: "start_failed"; readonly detail: string };
  timer?: Timer;
  pipe?: PipeLinkOptions;
}

/** How long a pipe with no call and no stream is kept: the child says goodbye at 60 s, so it is retired first. */
export const QUIET_MS = 55_000;
/** How long a failed start is remembered, so a storm of reconnecting pages does not spawn a child each. */
export const FAILED_MS = 5_000;
/** How long an ending child has before SIGTERM, and again before SIGKILL. */
export const EXIT_MS = 5_000;

export type BridgeState = { readonly state: "none" | "starting" | "ready" } | { readonly state: "failed"; readonly reason: Unavailable; readonly detail?: string };

export interface HostCallOptions {
  readonly signal?: StopSignal | undefined;
  readonly allowed?: (() => boolean) | undefined;
  readonly onDispatch?: (() => void) | undefined;
}

export interface Bridge extends Link {
  status(): BridgeState;
  /** Check the host ID and caller again on the actual pipe, including after reconnect. */
  callOnHost(hostId: string, op: string, params: Json, options?: HostCallOptions): Promise<Result>;
}

interface Pipe {
  readonly child: ChildPipe;
  readonly link: PipeLink;
  ready: boolean;
  busy: number;
  quiet?: unknown;
}

/** The reasons that say a request ran nothing, so it may go once more to a fresh pipe whatever it is. */
const RAN_NOTHING = new Set(["not_sent", "not_dispatched"]);

/**
 * The one `link serve` child of this host, shared by every caller. It starts on the first request, and a request it
 * cannot start answers why (`details.reason`, one of `Unavailable`). Nothing restarts by itself: a child that ended, or
 * one retired after QUIET_MS with nothing on it, is followed by a fresh one at the next request. A request that ran
 * nothing (`not_sent`, `not_dispatched`), or a read the pipe lost, is sent once more on a fresh pipe; a write that may
 * have run is never sent again. A child being ended gets SIGTERM after EXIT_MS and SIGKILL after EXIT_MS more.
 */
export function createBridge({ command = linkServeCommand, spawn = (argv) => spawnLinkServe(argv), timer = realTimer, pipe: pipeOptions = {} }: BridgeOptions = {}): Bridge {
  let current: Pipe | undefined;
  let failed: { reason: Unavailable; detail?: string } | undefined;
  let closed = false;
  /** A child whose start failed and that has not exited yet: no other starts until it has. */
  let ending: ChildPipe | undefined;

  const fail = (reason: Unavailable, detail?: string) => {
    const entry = detail === undefined ? { reason } : { reason, detail };
    failed = entry;
    // a later failure is not expired by an earlier one's timer
    timer.set(() => { if (failed === entry) failed = undefined; }, FAILED_MS);
  };

  const unavailable = (): FapError => {
    const reason = failed?.reason ?? "hello_failed";
    const code = reason === "link_version" || reason === "link_serve_missing" ? "unsupported" : "device_unavailable";
    return { code, message: `The agent link on this PC is unavailable (${reason}).`, details: { reason, ...(failed?.detail === undefined ? {} : { detail: failed.detail }), link: { phase: "not_reached", route: "pipe" } } };
  };

  /** Ends a child that does not end by itself: SIGTERM, then SIGKILL, each after EXIT_MS, unless it exits first. */
  const endChild = (child: ChildPipe) => {
    const term = timer.set(() => {
      child.kill("SIGTERM");
      const hard = timer.set(() => child.kill("SIGKILL"), EXIT_MS);
      void child.exited.then(() => timer.clear(hard));
    }, EXIT_MS);
    void child.exited.then(() => timer.clear(term));
  };

  const retire = (pipe: Pipe) => {
    if (current === pipe) current = undefined;
    timer.clear(pipe.quiet);
    endChild(pipe.child);
    void pipe.link.close();
  };

  /** A pipe that lost a request is not used again, and its child is ended. */
  const drop = (pipe: Pipe) => {
    if (current === pipe) current = undefined;
    timer.clear(pipe.quiet);
    endChild(pipe.child);
  };

  const settle = (pipe: Pipe) => {
    pipe.busy -= 1;
    if (pipe.busy === 0 && current === pipe) pipe.quiet = timer.set(() => retire(pipe), QUIET_MS);
  };

  const take = (pipe: Pipe) => {
    timer.clear(pipe.quiet);
    pipe.busy += 1;
  };

  /** One start: resolve the command, spawn, hello. Its result, a failure classified once the child has exited, is every waiting caller's. */
  const start = async (): Promise<Pipe | FapError> => {
    const resolved = command();
    if ("reason" in resolved) {
      fail(resolved.reason, resolved.detail);
      return unavailable();
    }
    const child = spawn(resolved.argv);
    if ("reason" in child) {
      fail(child.reason, child.detail);
      return unavailable();
    }
    const holder: { pipe?: Pipe } = {};
    const pipe: Pipe = { child, link: pipeLink(child, { ...pipeOptions, onBroken: () => { if (holder.pipe) drop(holder.pipe); } }), ready: false, busy: 0 };
    holder.pipe = pipe;
    current = pipe;
    // a pipe that ended (the child closed it, broke the protocol, stalled or was retired) leaves no child behind
    void pipe.link.ended.then(() => {
      if (current === pipe) current = undefined;
      timer.clear(pipe.quiet);
      endChild(child);
    });
    try {
      await pipe.link.hello();
      pipe.ready = true;
      return pipe;
    } catch (error) {
      if (current === pipe) current = undefined;
      const said = error instanceof LinkError ? error.error.details?.["reason"] : undefined;
      endChild(child);
      void pipe.link.close();
      ending = child;
      if (said === "link_version") {
        fail("link_version");
        void child.exited.then(() => { if (ending === child) ending = undefined; });
        return unavailable();
      }
      // remembered at once, so no other request starts a child while this one ends. Its exit code then says whether it
      // was a skill from before link serve, which prints its usage, writes nothing on stdout and exits 2
      fail("hello_failed");
      const code = await child.exited;
      if (ending === child) ending = undefined;
      if (code === 2 && child.bytesRead() === 0) fail("link_serve_missing");
      return unavailable();
    }
  };

  let starting: Promise<Pipe | FapError> | undefined;

  /** The ready pipe, taken for one caller; a start under way is joined, not repeated. */
  const open = async (): Promise<Pipe | FapError> => {
    if (closed) return linkFailure("link_closed", "not_reached", "This link to the agent host is closed.");
    if (current?.ready) {
      take(current);
      return current;
    }
    if (starting === undefined) {
      if (failed !== undefined || ending !== undefined) return unavailable();
      const begun = start();
      starting = begun;
      void begun.finally(() => { if (starting === begun) starting = undefined; });
    }
    const opened = await starting;
    if (!("link" in opened)) return opened;
    take(opened);
    return opened;
  };

  /** A call can leave a shared startup early. Balance its take when the new pipe eventually arrives. */
  const openForCall = async (signal?: StopSignal): Promise<Pipe | FapError> => {
    if (!signal) return open();
    const aborted = linkFailure("aborted", "not_reached", "The call was stopped before it was sent.");
    if (signal.aborted) return aborted;
    const stopped = Promise.withResolvers<FapError>();
    const stop = () => stopped.resolve(aborted);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const opening = open();
      const result = await Promise.race([opening, stopped.promise]);
      if (result === aborted) void opening.then(late => { if ("link" in late) settle(late); }, () => {});
      return result;
    } finally { signal.removeEventListener("abort", stop); }
  };

  const call = async (op: string, params: Json, limits: Parameters<PipeLink["call"]>[2], resent: boolean): Promise<Result> => {
    // checked before a child is opened: a call the pipe would refuse starts nothing
    const checked = preflight(params);
    if ("error" in checked) return { kind: "error", error: checked.error };
    const pipe = await openForCall(limits?.signal);
    if (!("link" in pipe)) return { kind: "error", error: pipe };
    let answer: Result;
    try {
      answer = await pipe.link.call(op, checked.params, limits);
    } finally {
      settle(pipe);
    }
    if (answer.kind === "ok") return answer;
    const reason = transportReason(answer);
    if (reason === undefined || resent) return answer;
    if (reason === "not_dispatched") retire(pipe);
    // a write that may have run leaves a working pipe working (an abort or a late answer); a pipe that broke is dropped
    // where it ends (pipe.link.ended above)
    if (reason === "link_lost") drop(pipe);
    if (RAN_NOTHING.has(reason) || (reason === "link_lost" && RETRY[op] === "read")) return call(op, checked.params, limits, true);
    return answer;
  };

  return {
    status() {
      if (failed !== undefined) return { state: "failed", ...failed };
      if (current === undefined) return { state: "none" };
      return { state: current.ready ? "ready" : "starting" };
    },

    async hello() {
      const pipe = await open();
      if (!("link" in pipe)) throw new LinkError(pipe);
      try {
        return await pipe.link.hello();
      } finally {
        settle(pipe);
      }
    },

    call: (op, params, limits) => call(op, params, limits, false),

    callOnHost(hostId, op, params, { signal, allowed, onDispatch } = {}) {
      let dispatched = false;
      return call(op, params, {
        ...(signal && { signal }),
        beforeWrite(host) {
          if (!hostId || host.host_id !== hostId) return linkFailure("host_changed", "not_reached", "The agent host has changed.");
          if (allowed && !allowed()) return { code: "scope_denied", message: "This action is no longer allowed." };
          if (!dispatched) onDispatch?.();
          dispatched = true;
          return undefined;
        },
      }, false);
    },

    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      return {
        [Symbol.asyncIterator]() {
          if (params.signal?.aborted) {
            return { next: async () => ({ done: true, value: undefined }), return: async () => ({ done: true, value: undefined }) };
          }
          let inner: AsyncIterator<Delivered> | undefined;
          let pipe: Pipe | undefined;
          let finished = false;
          let stopped: () => void = () => undefined;
          const stopping = new Promise<undefined>((resolve) => { stopped = () => resolve(undefined); });
          const finish = () => {
            if (finished) return;
            finished = true;
            params.signal?.removeEventListener("abort", onAbort);
            stopped();
            if (pipe !== undefined) settle(pipe);
          };
          const opening = open().then((opened) => {
            if (!("link" in opened)) throw new LinkError(opened);
            pipe = opened;
            if (finished) { settle(opened); return undefined; }
            inner = opened.link.subscribe(params)[Symbol.asyncIterator]();
            return inner;
          });
          // a refusal is the first next()'s to throw; one nobody asks for is not left unhandled
          opening.catch(() => undefined);
          const iterator: AsyncIterator<Delivered> = {
            async next() {
              let values = inner;
              if (values === undefined) {
                try {
                  values = await Promise.race([opening, stopping]);
                } catch (error) {
                  finish();
                  throw error;
                }
              }
              if (values === undefined || finished) return { done: true, value: undefined };
              try {
                const next = await values.next();
                if (next.done) finish();
                return next;
              } catch (error) {
                finish();
                throw error;
              }
            },
            async return() {
              finish();
              // a stream still opening is let go only once its opening has settled, so whoever holds a slot for it holds
              // that slot until the bridge holds nothing of it
              const values = inner ?? await opening.catch(() => undefined);
              await values?.return?.();
              return { done: true, value: undefined };
            },
          };
          // an abort ends the stream as return() does, whether it is opening or waiting for its next event
          function onAbort() { void iterator.return?.(); }
          params.signal?.addEventListener("abort", onAbort, { once: true });
          return iterator;
        },
      };
    },

    async close() {
      closed = true;
      if (current !== undefined) {
        const pipe = current;
        current = undefined;
        timer.clear(pipe.quiet);
        endChild(pipe.child);
        await pipe.link.close();
      }
    },
  };
}

let shared: Bridge | undefined;

/** This host process's one bridge, made on first use: its child lives only while there is work. */
export function hostBridge(): Bridge {
  shared ??= nativeEnabled() ? nativeBridge() : createBridge();
  return shared;
}
