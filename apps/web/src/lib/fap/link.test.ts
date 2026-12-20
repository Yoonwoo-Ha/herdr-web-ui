import { describe, expect, it } from "bun:test";
import type { Transport } from "../transport.ts";
import { createWebOvisTransport } from "../api-request-id.ts";
import { LinkUnavailableError, OvisError, socketLink, StreamEndedError } from "./link.ts";
import { fakeSocket } from "./socket.fixture.ts";
import { linkSupport, transportLinkSupport } from "./support.ts";

const HELLO = { link: 1, wire: 1, ops: ["thread_list"], access: "operate", preset_ceiling: "auto" };

function local() {
  const fake = fakeSocket();
  return { fake, link: socketLink(() => fake.socket) };
}

describe("the web's agent link", () => {
  it("does not remember a socket that failed to open on a host that has the path, or on a lost carrier", async () => {
    for (const probe of [async () => 503, async () => 426, async () => { throw new TypeError("offline"); }]) {
      let opens = 0;
      const support = linkSupport(() => { opens += 1; const fake = fakeSocket(); queueMicrotask(() => fake.refuse()); return fake.socket; }, probe, () => true);
      expect(await support.connect("boot")).toEqual({ unavailable: { reason: "lost" } });
      await support.connect("boot");
      expect(opens).toBe(2);
    }
  });

  it("answers at once when the opener throws or the params cannot be sent", async () => {
    const thrown = socketLink(() => { throw new Error("no carrier"); });
    expect(await thrown.call("thread_list", {})).toMatchObject({ kind: "error", error: { details: { link: { phase: "not_reached" } } } });
    const link = local().link;
    expect(await link.call("thread_list", null)).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    expect(await link.call("thread_list", cyclic as never)).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
  });

  it("sends the params as they were checked, whatever the caller does to them while hello waits", async () => {
    const { fake, link } = local();
    const params: Record<string, unknown> = { limit: 5 };
    const answer = link.call("thread_list", params as never);
    params["self"] = params;
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    fake.reply(1, HELLO);
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: { limit: 5 } } });
    fake.reply(2, { kind: "ok" });
    expect(await answer).toEqual({ kind: "ok" } as never);
  });

  it("refuses a stream asked of a closed link, an aborted signal or not", async () => {
    const { link } = local();
    await link.close();
    const stop = new AbortController();
    stop.abort();
    for (const signal of [undefined, stop.signal]) {
      const thrown = await link.subscribe({ thread: "t", ...(signal ? { signal } : {}) })[Symbol.asyncIterator]().next().catch((caught: unknown) => caught);
      expect((thrown as StreamEndedError).error).toMatchObject({ code: "device_unavailable", details: { reason: "link_closed" } });
    }
  });

  it("answers a call stopped while hello waits at once, and sends it nowhere", async () => {
    const { fake, link } = local();
    const stop = new AbortController();
    const answer = link.call("thread_list", {}, { signal: stop.signal });
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    stop.abort();
    expect(await answer).toMatchObject({ kind: "error", error: { details: { reason: "aborted", link: { phase: "not_reached" } } } });
    fake.reply(1, HELLO);
    // the stopped call took no id: the next call is the second request on this socket
    void link.call("thread_list", {});
    expect(await fake.next()).toMatchObject({ id: 2, method: "call" });
  });

  it("refuses a greeting whose caller stopped it in the same turn the reply came", async () => {
    const { fake, link } = local();
    const stop = new AbortController();
    const ready = link.hello(stop.signal);
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    // the reply arrives, and the view closes before its continuation runs
    fake.reply(1, HELLO);
    stop.abort();
    expect(((await ready.catch((caught: unknown) => caught)) as LinkUnavailableError).why).toEqual({ reason: "closed" });
    expect(await link.call("thread_list", {})).toMatchObject({ kind: "error", error: { details: { reason: "link_closed" } } });
  });

  it("sends nothing for a stream returned before its subscribe went out", async () => {
    const { fake, link } = local();
    const values = link.subscribe({ thread: "t" })[Symbol.asyncIterator]();
    const first = values.next();
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    await values.return?.();
    expect(await first).toEqual({ done: true, value: undefined });
    fake.reply(1, HELLO);
    void link.call("thread_list", {});
    expect(await fake.next()).toMatchObject({ method: "call" });
  });

  it("lets go of its abort listener when a stream ends", async () => {
    let listeners = 0;
    const signal = { aborted: false, addEventListener: () => { listeners += 1; }, removeEventListener: () => { listeners -= 1; } };
    const { fake, link } = local();
    const values = link.subscribe({ thread: "t", signal })[Symbol.asyncIterator]();
    const first = values.next();
    fake.open();
    await fake.next();
    fake.reply(1, HELLO);
    await fake.next();
    await fake.next();
    expect(listeners).toBe(1);
    fake.answer({ jsonrpc: "2.0", method: "end", params: { sub: 2 } });
    expect(await first).toEqual({ done: true, value: undefined });
    expect(listeners).toBe(0);
  });

  it("says why a host has no link (101), and tries again next time", async () => {
    let opens = 0;
    const support = linkSupport(() => {
      opens += 1;
      const fake = fakeSocket();
      queueMicrotask(() => {
        fake.open();
        void fake.next().then((hello) => fake.answer({ jsonrpc: "2.0", id: hello["id"], error: { code: 101, message: "x", data: { reason: "not_installed", detail: "/home/u/cli.ts" } } }));
      });
      return fake.socket;
    }, async () => 200, () => true);
    expect(await support.connect("boot")).toEqual({ unavailable: { reason: "not_installed", detail: "/home/u/cli.ts" } });
    await support.connect("boot");
    expect(opens).toBe(2);
  });

  it("sends only offered calls and cancels the stopped one while another is pending", async () => {
    const { fake, link } = local();
    const ready = link.hello();
    fake.open();
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } });
    fake.reply(1, HELLO);
    await ready;
    for (const op of ["install", ""]) {
      expect(await link.call(op, {})).toMatchObject({ kind: "error", error: { code: "unsupported", details: { reason: "op_not_offered" } } });
    }
    const first = link.call("thread_list", {});
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } });
    const stop = new AbortController();
    const stopped = link.call("thread_list", {}, { signal: stop.signal });
    expect((await fake.next())["id"]).toBe(3);
    stop.abort();
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "cancel", params: { id: 3 } });
    expect(await stopped).toMatchObject({ kind: "error", error: { details: { reason: "aborted", link: { phase: "unanswered" } } } });
    fake.reply(2, { kind: "ok", threads: [] });
    expect(await first).toEqual({ kind: "ok", threads: [] } as never);
  });

  it("ends a stream with the host's error whole, so its seq can be resumed after", async () => {
    const { fake, link } = local();
    const values = link.subscribe({ thread: "t", all_scope: false, replay: true })[Symbol.asyncIterator]();
    const first = values.next();
    fake.open();
    await fake.next();
    fake.reply(1, HELLO);
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", id: 2, method: "subscribe", params: { thread: "t", replay: true } });
    await fake.next();
    const error = { code: "device_unavailable", message: "too large", details: { reason: "too_large", seq: 7 } };
    fake.answer({ jsonrpc: "2.0", method: "end", params: { sub: 2, error } });
    const thrown = await first.catch((caught: unknown) => caught);
    expect(thrown).toBeInstanceOf(StreamEndedError);
    expect((thrown as StreamEndedError).error).toEqual(error as never);
  });

  it("tells an app too old for the host from an agent host too old for the link", async () => {
    const newer = fakeSocket();
    const app = socketLink(() => newer.socket);
    const ready = app.hello();
    newer.open();
    await newer.next();
    newer.reply(1, { ...HELLO, wire: 2 });
    expect(((await ready.catch((caught: unknown) => caught)) as LinkUnavailableError).why).toEqual({ reason: "app_outdated" });
    const older = fakeSocket();
    const skill = socketLink(() => older.socket);
    const asked = skill.hello();
    older.open();
    await older.next();
    older.answer({ jsonrpc: "2.0", id: 1, error: { code: 101, message: "x", data: { reason: "link_version" } } });
    expect(((await asked.catch((caught: unknown) => caught)) as LinkUnavailableError).why).toEqual({ reason: "link_version" });
  });

  it("grants 64 with a subscribe and tops up to 64 once 32 are left", async () => {
    const { fake, link } = local();
    const values = link.subscribe({ thread: "t" })[Symbol.asyncIterator]();
    const first = values.next();
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    fake.reply(1, HELLO);
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", id: 2, method: "subscribe", params: { thread: "t" } });
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "credit", params: { sub: 2, n: 64 } });
    fake.reply(2, { sub: 2 });
    for (let seq = 0; seq < 33; seq += 1) fake.event(2, { kind: "cursor", seq });
    expect(await first).toMatchObject({ done: false, value: { seq: 0 } });
    for (let read = 1; read < 32; read += 1) await values.next();
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "credit", params: { sub: 2, n: 32 } });
    await values.return?.();
    expect(await fake.next()).toEqual({ jsonrpc: "2.0", method: "cancel", params: { id: 2 } });
  });

  it("keeps socketLink strictly local on /ws/fap and refuses remote machineId cleanly", async () => {
    const paths: string[] = [];
    const localFake = fakeSocket();
    const localLink = socketLink((path) => { paths.push(path); return localFake.socket; });
    const localReady = localLink.hello();
    localFake.open();
    await localFake.next();
    localFake.reply(1, HELLO);
    await localReady;
    expect(paths).toEqual(["/ws/fap"]);
    await localLink.close();
    expect(((await localLink.hello().catch((caught: unknown) => caught)) as LinkUnavailableError).error).toMatchObject({ code: "device_unavailable", details: { reason: "link_closed" } });

    // The SDK checks the full error. The wrapper must forward this option before opening any socket.
    expect(() => socketLink(() => { throw new Error("opened remote socket"); }, { machineId: "pc-east" })).toThrow(OvisError);
  });

  it("createWebOvisTransport attaches x-herdr-machine: 1 on /api/machines requests only", async () => {
    const seen: { path: string; headers: Headers }[] = [];
    const baseTransport: Transport = {
      kind: "native",
      async fetch(input, init) {
        const path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        seen.push({ path, headers: new Headers(init?.headers) });
        return Response.json({ ok: true });
      },
      openSocket: () => fakeSocket().socket,
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    const webTransport = createWebOvisTransport(baseTransport);
    await webTransport.fetch("/api/session/passive", {
      method: "GET",
      headers: { accept: "application/json" },
    });
    await webTransport.fetch("/api/machines?compact=1");
    await webTransport.fetch("/api/machines/pc-2/session?passive=1", {
      method: "GET",
      headers: { accept: "application/json" },
    });

    expect(seen[0]?.headers.get("x-herdr-machine")).toBeNull();
    expect(seen[0]?.headers.get("accept")).toBe("application/json");
    expect(seen[1]?.headers.get("x-herdr-machine")).toBe("1");
    expect(seen[2]?.headers.get("x-herdr-machine")).toBe("1");
    expect(seen[2]?.headers.get("accept")).toBe("application/json");
  });

  it("forwards abort before open, while connecting and during hello, without poisoning a retry (A4-1)", async () => {
    let probeCalls = 0;
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const support = linkSupport(
      () => {
        const fake = fakeSocket();
        sockets.push(fake);
        return fake.socket;
      },
      async () => { probeCalls += 1; return 200; },
      () => true,
    );

    const early = new AbortController();
    early.abort();
    expect(await support.connect("boot-abort", { signal: early.signal })).toEqual({ unavailable: { reason: "closed" } });
    expect(sockets).toHaveLength(0);

    const opening = new AbortController();
    const unopened = support.connect("boot-abort", { signal: opening.signal });
    expect(sockets).toHaveLength(1);
    opening.abort();
    expect(sockets.shift()!.closedCount).toBe(1);
    expect(await unopened).toEqual({ unavailable: { reason: "closed" } });

    const stop = new AbortController();
    const connecting = support.connect("boot-abort", { signal: stop.signal });
    expect(sockets).toHaveLength(1);
    const first = sockets[0]!;
    first.open();
    expect(await first.next()).toEqual({ jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } });

    // Hold hello unanswered and abort signal: socket must close immediately without answering or probing.
    stop.abort();
    expect(first.closedCount).toBe(1);
    expect(await connecting).toEqual({ unavailable: { reason: "closed" } });
    expect(probeCalls).toBe(0);

    // Abort must not poison the not_offered cache for boot-abort.
    const secondConnect = support.connect("boot-abort");
    expect(sockets).toHaveLength(2);
    const second = sockets[1]!;
    second.open();
    expect(await second.next()).toMatchObject({ id: 1, method: "hello" });
    second.reply(1, HELLO);
    const connected = await secondConnect;
    expect("link" in connected).toBe(true);
    if ("link" in connected) await connected.link.close();
  });

  it("aborts an in-flight probe without caching not_offered when connect() is aborted after refusal", async () => {
    const probeGate = Promise.withResolvers<number>();
    const probeStarted = Promise.withResolvers<void>();
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const support = linkSupport(
      () => {
        const fake = fakeSocket();
        sockets.push(fake);
        queueMicrotask(() => fake.refuse());
        return fake.socket;
      },
      () => { probeStarted.resolve(); return probeGate.promise; },
      () => true,
    );
    const stop = new AbortController();
    const connecting = support.connect("boot-probe-abort", { signal: stop.signal });
    await probeStarted.promise;
    stop.abort();
    expect(await connecting).toEqual({ unavailable: { reason: "closed" } });
    probeGate.resolve(200);
    // Next connect must still try opening a fresh socket (not_offered was not cached).
    const retryStop = new AbortController();
    const retrying = support.connect("boot-probe-abort", { signal: retryStop.signal });
    expect(sockets).toHaveLength(2);
    retryStop.abort();
    expect(await retrying).toEqual({ unavailable: { reason: "closed" } });
  });

  it("closes the socket and removes the abort listener when link.hello(signal) is aborted mid-handshake", async () => {
    const fake = fakeSocket();
    let listeners = 0;
    const abortCallbacks: (() => void)[] = [];
    const signal = {
      aborted: false,
      addEventListener: (_type: "abort", fn: () => void) => { listeners += 1; abortCallbacks.push(fn); },
      removeEventListener: (_type: "abort", fn: () => void) => {
        const idx = abortCallbacks.indexOf(fn);
        if (idx >= 0) { abortCallbacks.splice(idx, 1); listeners -= 1; }
      },
    };
    const link = socketLink(() => fake.socket);
    const greeting = link.hello(signal);
    fake.open();
    expect(await fake.next()).toMatchObject({ id: 1, method: "hello" });
    expect(listeners).toBe(1);
    signal.aborted = true;
    for (const fn of [...abortCallbacks]) fn();
    expect(fake.closedCount).toBe(1);
    const caught = await greeting.catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(LinkUnavailableError);
    expect((caught as LinkUnavailableError).why).toEqual({ reason: "closed" });
    expect(listeners).toBe(0);
  });

  it("shares one transportLinkSupport handle per Transport so remounts reuse cached not_offered without re-probing", async () => {
    let opens = 0;
    let probes = 0;
    const transport: Transport = {
      kind: "native",
      async fetch(input) {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "/ws/fap") {
          probes += 1;
          return new Response("<html></html>", { status: 200 });
        }
        return new Response(null, { status: 404 });
      },
      openSocket() {
        opens += 1;
        const fake = fakeSocket();
        queueMicrotask(() => fake.refuse());
        return fake.socket;
      },
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    const firstHandle = transportLinkSupport(transport, () => true);
    expect(await firstHandle.connect("boot-shared")).toEqual({ unavailable: { reason: "not_offered" } });
    expect(opens).toBe(1);
    expect(probes).toBe(1);

    // Second view/remount acquires transportLinkSupport for the same transport and boot -> 0 extra probes or sockets.
    const secondHandle = transportLinkSupport(transport, () => true);
    expect(secondHandle).toBe(firstHandle);
    expect(await secondHandle.connect("boot-shared")).toEqual({ unavailable: { reason: "not_offered" } });
    expect([opens, probes]).toEqual([1, 1]);
    expect(await secondHandle.connect("boot-next")).toEqual({ unavailable: { reason: "not_offered" } });
    expect([opens, probes]).toEqual([2, 2]);

    // A remount supplies the live terminal state, including to callers still holding the first handle.
    const offline = transportLinkSupport(transport, () => false);
    expect(await firstHandle.connect("boot-next")).toEqual({ unavailable: { reason: "lost" } });
    expect(await offline.connect("boot-next")).toEqual({ unavailable: { reason: "lost" } });
    expect(opens).toBe(4);
  });
});
