import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkHerdrSockets, type EventFrame, HerdrError, herdrAcceptsConnection, herdrMayListen, herdrRpc, LINE_BYTES, paneClose, type SubscribeHandlers, subscribeEvents, tabClose, workspaceClose, worktreeRemove } from "./client.ts";
import { HERDR, HERDR_CORE, serveRuntime } from "../runtime/capabilities.ts";
import { type HerdrWire, serveWire, wireAt, type WireReply } from "./wire.ts";

const ADDRESS = "/nonexistent/ovis-wire-test/herdr-core.sock";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

interface Served { calls: { method: string; params: Record<string, unknown> }[]; subscribers: { handlers: SubscribeHandlers; closed: boolean; closes: number }[]; unserve: () => void }

/**
 * A runtime served in this process that answers from `answer` and hands each subscription's handlers to the test;
 * `onSubscribe` runs inside the wire's own subscribe, before it returns.
 */
function served(answer: (method: string, params: Record<string, unknown>) => WireReply | Promise<WireReply> = () => ({ result: null }), onSubscribe?: (handlers: SubscribeHandlers) => void, address = ADDRESS): Served {
  const calls: Served["calls"] = [];
  const subscribers: Served["subscribers"] = [];
  const wire: HerdrWire = {
    call: async (method, params) => { calls.push({ method, params }); return answer(method, params); },
    subscribe: (_subscriptions, handlers) => {
      const subscriber = { handlers, closed: false, closes: 0 };
      subscribers.push(subscriber);
      onSubscribe?.(handlers);
      return { close: () => { subscriber.closed = true; subscriber.closes++; } };
    },
  };
  const unserve = serveWire(address, wire);
  cleanups.push(unserve);
  return { calls, subscribers, unserve };
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);

describe("a call to a runtime served in this process", () => {
  it("asks the sender's guard only once the caller's own code has returned, and hands the call over right after it", async () => {
    const { calls } = served();
    const order: string[] = [];
    const call = herdrRpc("test.call", {}, ADDRESS, 1000, () => {
      order.push(`guard, ${calls.length} handed over`);
      // anything that waits after the guard would let this run first
      queueMicrotask(() => order.push(`next microtask, ${calls.length} handed over`));
      return true;
    });
    order.push("caller");
    await call;
    expect(order).toEqual(["caller", "guard, 0 handed over", "next microtask, 1 handed over"]);
    expect(calls.map((handed) => handed.method)).toEqual(["test.call"]);
  });

  it("hands over no call whose time ran out before its turn came, even if its timer has not run yet", async () => {
    const { calls } = served();
    const clock = spyOn(performance, "now");
    cleanups.push(() => clock.mockRestore());
    const started = performance.now();
    const call = failure(herdrRpc("test.late", {}, ADDRESS, 50));
    // the caller's own code runs past the call's time before it returns
    clock.mockImplementation(() => started + 60_000);
    expect(await call).toMatchObject({ code: "timeout" });
    expect(calls).toEqual([]);
  });

  it("hands over no call whose time ran out while its request was read for the runtime", async () => {
    const { calls } = served();
    const started = performance.now();
    // the clock stands still until the outgoing request is read, so only that read can take the call past its time
    const clock = spyOn(performance, "now").mockImplementation(() => started);
    const read = JSON.parse;
    const parse = spyOn(JSON, "parse").mockImplementation(((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
      if (typeof text === "string" && text.includes('"test.slow-read"')) clock.mockImplementation(() => started + 60_000);
      return read.call(JSON, text, reviver);
    }) as typeof JSON.parse);
    cleanups.push(() => { parse.mockRestore(); clock.mockRestore(); });
    expect(await failure(herdrRpc("test.slow-read", { text: "x" }, ADDRESS, 50))).toMatchObject({ code: "timeout" });
    expect(calls).toEqual([]);
  });

  it("asks the sender's confirm before its guard, and sends nothing when either refuses", async () => {
    const { calls } = served();
    const asked: string[] = [];
    await herdrRpc("test.sent", {}, ADDRESS, 1000, () => { asked.push("guard"); return true; }, async () => { asked.push("confirm"); return true; });
    expect(asked).toEqual(["confirm", "guard"]);
    asked.length = 0;
    expect(await failure(herdrRpc("test.unconfirmed", {}, ADDRESS, 1000, () => { asked.push("guard"); return true; }, async () => false))).toMatchObject({ code: "cancelled", fromReply: false });
    expect(asked).toEqual([]);
    expect(await failure(herdrRpc("test.unguarded", {}, ADDRESS, 1000, () => false))).toMatchObject({ code: "cancelled", fromReply: false });
    expect(calls.map((call) => call.method)).toEqual(["test.sent"]);
  });

  it("sends nothing when its time runs out while the sender is confirmed", async () => {
    const { calls } = served();
    const entered = Promise.withResolvers<void>();
    const confirmed = Promise.withResolvers<boolean>();
    const call = failure(herdrRpc("test.call", {}, ADDRESS, 1000, undefined, () => { entered.resolve(); return confirmed.promise; }));
    await entered.promise;
    expect(await call).toMatchObject({ code: "timeout" });
    confirmed.resolve(true);
    // a call made after it reaches the wire only once the late confirm could have sent the first
    await herdrRpc("test.after", {}, ADDRESS);
    expect(calls.map((call) => call.method)).toEqual(["test.after"]);
  });

  it("tells a failure of the sender's checks or of the runtime as socket_error, never as the runtime's reply", async () => {
    const { calls } = served((method) => {
      if (method === "test.rejects") return Promise.reject(new HerdrError("pane_not_found", "not a reply", true));
      throw new Error("a runtime bug");
    });
    expect(await failure(herdrRpc("test.confirm", {}, ADDRESS, 1000, undefined, () => Promise.reject(new Error("confirm broke"))))).toMatchObject({ code: "socket_error", message: "confirm broke", fromReply: false });
    expect(await failure(herdrRpc("test.guard", {}, ADDRESS, 1000, () => { throw new Error("guard broke"); }))).toMatchObject({ code: "socket_error", message: "guard broke", fromReply: false });
    expect(calls).toEqual([]);
    expect(await failure(herdrRpc("test.rejects", {}, ADDRESS))).toMatchObject({ code: "socket_error", fromReply: false });
    expect(await failure(herdrRpc("test.throws", {}, ADDRESS))).toMatchObject({ code: "socket_error", fromReply: false });
  });

  it("tells the runtime's refusal as a reply, as herdr's", async () => {
    served(() => ({ error: { code: "pane_not_found", message: "no pane t9" } }));
    const refused = await failure(herdrRpc("test.call", {}, ADDRESS));
    expect(refused).toBeInstanceOf(HerdrError);
    expect(refused).toMatchObject({ code: "pane_not_found", message: "no pane t9", fromReply: true });
  });

  it("cuts off a request or an answer longer than a line of herdr's socket", async () => {
    const { calls } = served(() => ({ result: "x".repeat(LINE_BYTES) }));
    expect(await failure(herdrRpc("test.long", { text: "x".repeat(LINE_BYTES) }, ADDRESS))).toMatchObject({ code: "closed" });
    expect(calls).toEqual([]);
    expect(await failure(herdrRpc("test.answer", {}, ADDRESS))).toMatchObject({ code: "bad_frame" });
  });

  it("refuses an answer longer than a line without reading it back", async () => {
    served(() => ({ result: new Array<number>(LINE_BYTES).fill(0) }));
    const parse = spyOn(JSON, "parse");
    cleanups.push(() => parse.mockRestore());
    expect(await failure(herdrRpc("test.answer", {}, ADDRESS))).toMatchObject({ code: "bad_frame" });
    expect(parse.mock.calls.filter(([text]) => typeof text === "string" && text.length > LINE_BYTES)).toEqual([]);
  });

  it("hands nothing to a registration that ended while the sender was confirmed, or that another took the place of", async () => {
    const { calls, unserve } = served();
    const entered = Promise.withResolvers<void>();
    const confirmed = Promise.withResolvers<boolean>();
    const call = failure(herdrRpc("test.confirming", {}, ADDRESS, 1000, undefined, () => { entered.resolve(); return confirmed.promise; }));
    await entered.promise;
    unserve();
    confirmed.resolve(true);
    expect(await call).toMatchObject({ code: "connect_failed" });
    const again = served();
    const wire = wireAt(ADDRESS)!;
    const waiting = failure(herdrRpc("test.replaced", {}, ADDRESS));
    again.unserve();
    cleanups.push(serveWire(ADDRESS, wire));
    expect(await waiting).toMatchObject({ code: "connect_failed" });
    expect([...calls, ...again.calls]).toEqual([]);
  });

  it("tells an answer JSON cannot carry as socket_error, and a refusal longer than a line as bad_frame", async () => {
    served((method) => method === "test.function" ? { result: () => 1 } : { error: { code: "pane_not_found", message: "x".repeat(LINE_BYTES) } });
    expect(await failure(herdrRpc("test.function", {}, ADDRESS))).toMatchObject({ code: "socket_error", fromReply: false });
    expect(await failure(herdrRpc("test.refused", {}, ADDRESS))).toMatchObject({ code: "bad_frame" });
  });

  it("takes an answer longer than a line from the methods herdr answers with large lines", async () => {
    served(() => ({ result: { text: "x".repeat(LINE_BYTES) } }));
    expect(((await herdrRpc<{ text: string }>("pane.read", {}, ADDRESS)).text).length).toBe(LINE_BYTES);
  });

  it("reaches no runtime that left its address while the call waited for its turn", async () => {
    const { calls, unserve } = served();
    const call = failure(herdrRpc("test.call", {}, ADDRESS));
    unserve();
    expect(await call).toMatchObject({ code: "connect_failed" });
    expect(calls).toEqual([]);
  });

  it("gives the runtime and the caller each a copy of their own", async () => {
    const kept = { panes: ["t1"] };
    const { calls } = served(() => ({ result: kept }));
    const params = { pane_id: "t1", nested: { lines: 3 } };
    const answer = await herdrRpc<{ panes: string[] }>("test.call", params, ADDRESS);
    answer.panes.push("t2");
    params.nested.lines = 4;
    expect(kept).toEqual({ panes: ["t1"] });
    expect(calls[0]!.params).toEqual({ pane_id: "t1", nested: { lines: 3 } });
  });

  it("is listened for at its address, which no socket backs, until it leaves it", async () => {
    const { unserve } = served();
    expect(await herdrMayListen(ADDRESS)).toBe(true);
    expect(await herdrAcceptsConnection(ADDRESS)).toBe(true);
    unserve();
    expect(await herdrMayListen(ADDRESS)).toBe(false);
    expect(await herdrAcceptsConnection(ADDRESS)).toBe(false);
  });
});

describe("the address a runtime is served under", () => {
  it("ends one registration with its own end only, never a later one of the same runtime", () => {
    const first = served();
    const wire = wireAt(ADDRESS)!;
    first.unserve();
    cleanups.push(serveWire(ADDRESS, wire));
    first.unserve();
    expect(wireAt(ADDRESS)).toBe(wire);
  });

  it("is refused as herdr's own session is, before it is looked up", async () => {
    const live = join(homedir(), ".config", "herdr", "herdr.sock");
    const { calls } = served(undefined, undefined, live);
    const saved = { session: process.env["HERDR_TEST_SESSION"], allow: process.env["OVIS_ALLOW_LIVE_HERDR"], live: process.env["HERDR_TEST_LIVE"] };
    process.env["HERDR_TEST_SESSION"] = "wire-test";
    delete process.env["OVIS_ALLOW_LIVE_HERDR"];
    delete process.env["HERDR_TEST_LIVE"];
    cleanups.push(() => {
      if (saved.session === undefined) delete process.env["HERDR_TEST_SESSION"]; else process.env["HERDR_TEST_SESSION"] = saved.session;
      if (saved.allow !== undefined) process.env["OVIS_ALLOW_LIVE_HERDR"] = saved.allow;
      if (saved.live !== undefined) process.env["HERDR_TEST_LIVE"] = saved.live;
    });
    expect(await failure(herdrRpc("test.call", {}, live))).toMatchObject({ code: "live_herdr_refused" });
    expect(calls).toEqual([]);
  });

  it("asks a dial's checks once when nothing is served", async () => {
    const asked: string[] = [];
    checkHerdrSockets((path) => { asked.push(path); return path; });
    cleanups.push(() => checkHerdrSockets((path) => path));
    expect(await herdrAcceptsConnection(ADDRESS)).toBe(false);
    expect(asked).toEqual([ADDRESS]);
  });
});

describe("an events subscription to a runtime served in this process", () => {
  function subscribe() {
    const told: string[] = [];
    const closed = Promise.withResolvers<void>();
    const subscription = subscribeEvents([{ type: "pane.created" }], {
      onStarted: () => told.push("started"),
      onEvent: (frame: EventFrame) => told.push(`event ${String(frame.data?.["pane_id"])}`),
      onError: (error) => told.push(`error ${error instanceof HerdrError ? error.code : error.message}`),
      onClose: () => { told.push("closed"); closed.resolve(); },
    }, ADDRESS);
    return { told, closed: closed.promise, subscription };
  }

  it("tells nothing before subscribing returns, even what the runtime told while it subscribed", async () => {
    served(undefined, (handlers) => { handlers.onStarted?.(); handlers.onEvent({ event: "pane.created", data: { pane_id: "t0" } }); });
    const { told, subscription } = subscribe();
    expect(told).toEqual([]);
    subscription.close();
  });

  it("tells the start, the events in order and the end once", async () => {
    const { subscribers } = served();
    const { told, closed } = subscribe();
    const wire = subscribers[0]!.handlers;
    wire.onStarted?.();
    wire.onEvent({ event: "pane.created", data: { pane_id: "t1" } });
    wire.onEvent({ event: "pane.created", data: { pane_id: "t2" } });
    wire.onError?.(new HerdrError("bad_frame", "too long", true));
    wire.onClose?.();
    wire.onClose?.();
    expect(told).toEqual([]);
    await closed;
    expect(told).toEqual(["started", "event t1", "event t2", "error bad_frame", "closed"]);
  });

  it("tells nothing once the subscriber closed it, and closes the runtime's side", async () => {
    const { subscribers } = served();
    const { told, subscription } = subscribe();
    subscribers[0]!.handlers.onStarted?.();
    subscription.close();
    subscribers[0]!.handlers.onEvent({ event: "pane.created", data: { pane_id: "t1" } });
    subscribers[0]!.handlers.onClose?.();
    // a second subscription's end is told after anything the first could still have told
    const second = subscribe();
    subscribers[1]!.handlers.onClose?.();
    await second.closed;
    expect(told).toEqual([]);
    expect(subscribers[0]!.closed).toBe(true);
  });

  it("keeps a handler that throws off the runtime's stack, and tells the next event", async () => {
    const { subscribers } = served();
    const seen: string[] = [];
    const closed = Promise.withResolvers<void>();
    subscribeEvents([{ type: "pane.created" }], {
      onEvent: (frame) => {
        seen.push(String(frame.data?.["pane_id"]));
        if (frame.data?.["pane_id"] === "t1") throw new Error("a subscriber's bug");
      },
      onClose: () => closed.resolve(),
    }, ADDRESS);
    const wire = subscribers[0]!.handlers;
    expect(() => {
      wire.onEvent({ event: "pane.created", data: { pane_id: "t1" } });
      wire.onEvent({ event: "pane.created", data: { pane_id: "t2" } });
      wire.onClose?.();
    }).not.toThrow();
    expect(seen).toEqual([]);
    await closed.promise;
    expect(seen).toEqual(["t1", "t2"]);
  });

  it("ends with bad_frame on an event told while the runtime subscribed, and closes the runtime's side once it can", async () => {
    const { subscribers } = served(undefined, (handlers) => { handlers.onStarted?.(); handlers.onEvent({ event: "pane.created", data: { pane_id: 1n } }); });
    const { told, closed } = subscribe();
    await closed;
    expect(told).toEqual(["started", "error bad_frame", "closed"]);
    expect(subscribers[0]!.closes).toBe(1);
  });

  it("goes on to the next handler when a failing one's error cannot even be named", async () => {
    const { subscribers } = served();
    const seen: string[] = [];
    const closed = Promise.withResolvers<void>();
    subscribeEvents([{ type: "pane.created" }], {
      onEvent: (frame) => {
        seen.push(String(frame.data?.["pane_id"]));
        const odd = new Error("hidden");
        Object.defineProperty(odd, "name", { get() { throw new Error("no name"); } });
        Object.defineProperty(odd, "stack", { get() { throw new Error("no stack"); } });
        throw odd;
      },
      onClose: () => closed.resolve(),
    }, ADDRESS);
    subscribers[0]!.handlers.onEvent({ event: "pane.created", data: { pane_id: "t1" } });
    subscribers[0]!.handlers.onEvent({ event: "pane.created", data: { pane_id: "t2" } });
    subscribers[0]!.handlers.onClose?.();
    await closed.promise;
    expect(seen).toEqual(["t1", "t2"]);
  });

  it("ends with bad_frame on an event it cannot carry or that is no event, and closes the runtime's side once", async () => {
    for (const frame of [{ event: "pane.created", data: { pane_id: "x".repeat(LINE_BYTES) } }, { event: "pane.created", data: { pane_id: 1n } }, { event: "pane.created", data: "not an object" }] as unknown as EventFrame[]) {
      const { subscribers } = served();
      const { told, closed } = subscribe();
      subscribers[0]!.handlers.onStarted?.();
      subscribers[0]!.handlers.onEvent(frame);
      subscribers[0]!.handlers.onEvent({ event: "pane.created", data: { pane_id: "late" } });
      await closed;
      expect(told).toEqual(["started", "error bad_frame", "closed"]);
      expect(subscribers[0]!.closes).toBe(1);
      cleanups.pop()!();
    }
  });

  it("hands each event over as a copy of its own, made when it is told", async () => {
    const { subscribers } = served();
    const frames: EventFrame[] = [];
    const closed = Promise.withResolvers<void>();
    subscribeEvents([{ type: "pane.created" }], { onEvent: (frame) => frames.push(frame), onClose: () => closed.resolve() }, ADDRESS);
    const data: Record<string, unknown> = { pane_id: "t1", core_status_time: undefined };
    subscribers[0]!.handlers.onEvent({ event: "pane.created", data });
    data["pane_id"] = "t9";
    subscribers[0]!.handlers.onClose?.();
    await closed.promise;
    expect(frames).toEqual([{ event: "pane.created", data: { pane_id: "t1" } }]);
    expect(Object.keys(frames[0]!.data!)).toEqual(["pane_id"]);
  });

  it("bypasses focusQueues for close/remove on focusless runtimes and serializes them on focusful runtimes", async () => {
    const runConcurrent = async (runtime: typeof HERDR, expectBypass: boolean) => {
      serveRuntime(runtime);
      cleanups.push(() => serveRuntime(null));
      const hold = Promise.withResolvers<void>();
      const removeStarted = Promise.withResolvers<void>();
      const started: string[] = [];
      served(async (method) => {
        started.push(method);
        if (method === "worktree.remove") {
          removeStarted.resolve();
          await hold.promise;
          return { result: { type: "worktree_removed", workspace_id: "W", path: "/wt", forced: true } };
        }
        return { result: { type: "ok" } };
      });
      const removing = worktreeRemove("W", true, ADDRESS);
      const closingPane = paneClose("p1", ADDRESS);
      const closingTab = tabClose("t1", ADDRESS);
      const closingWorkspace = workspaceClose("w1", ADDRESS);
      await removeStarted.promise;
      if (expectBypass) {
        await Promise.all([closingPane, closingTab, closingWorkspace]);
      }
      const beforeRelease = [...started];
      hold.resolve();
      await Promise.all([removing, closingPane, closingTab, closingWorkspace]);
      cleanups.pop()!();
      serveRuntime(null);
      return beforeRelease;
    };

    // On HERDR_CORE (focus: false), close calls do not wait behind a slow worktree.remove.
    expect(await runConcurrent(HERDR_CORE, true)).toEqual(["worktree.remove", "pane.close", "tab.close", "workspace.close"]);
    // On HERDR (focus: true), focusQueues still serializes them behind worktree.remove.
    expect(await runConcurrent(HERDR, false)).toEqual(["worktree.remove"]);
  });
});
