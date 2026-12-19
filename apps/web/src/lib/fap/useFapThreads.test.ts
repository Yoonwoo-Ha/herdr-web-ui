import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement, useEffect } from "react";
import { openPage, type Page } from "../page.fixture.ts";
import type { Transport, WebSocketLike } from "../transport.ts";
import type { OvisClient } from "./link.ts";
import { linkSupport, type LinkSupportHandle } from "./support.ts";
import { parseFapHarnessList, parseFapLaunchCatalog, parseOfferedHarnesses, useFapThreads, type UseFapThreadsOptions, type UseFapThreadsResult } from "./useFapThreads.ts";

function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const waiters: ((frame: Record<string, unknown>) => void)[] = [];
  let closedCount = 0;
  const socket = {
    CONNECTING: 0,
    OPEN: 1,
    CLOSING: 2,
    CLOSED: 3,
    readyState: 0,
    bufferedAmount: 0,
    binaryType: "blob" as BinaryType,
    onopen: null as ((event: Event) => void) | null,
    onmessage: null as ((event: MessageEvent) => void) | null,
    onclose: null as ((event: CloseEvent) => void) | null,
    onerror: null as ((event: Event) => void) | null,
    send(data: string) {
      const frame = JSON.parse(data) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter) waiter(frame);
      else sent.push(frame);
    },
    close() {
      closedCount += 1;
      socket.readyState = 3;
      socket.onclose?.({ code: 1000 } as CloseEvent);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    socket: socket as unknown as WebSocketLike,
    get closedCount() {
      return closedCount;
    },
    open() {
      socket.readyState = 1;
      socket.onopen?.({} as Event);
    },
    /** The socket is refused before it opens, as a host without the agent link refuses the upgrade. */
    refuse() {
      socket.readyState = 3;
      socket.onerror?.({} as Event);
      socket.onclose?.({ code: 1006 } as CloseEvent);
    },
    answer(frame: object) {
      socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
    },
    next: () =>
      sent.length > 0
        ? Promise.resolve(sent.shift() as Record<string, unknown>)
        : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve)),
  };
}

const HELLO_BASE = {
  link: 1,
  wire: 1,
  ops: ["thread_list", "thread_create", "harnesses"],
  preset_ceiling: "auto",
  vocabularies: [1, 2],
};

describe("FAP launch catalog", () => {
  it("keeps the host's available surfaces, filters unsupported presets and reports missing binaries", () => {
    const capabilities = { presets: ["full-access", "auto", "accept-edits", "read-only", "unknown"] };
    const result = { harnesses: [
      { id: "agy", available: false, surfaces: [{ id: "default", available: false, reason: "binary_missing", capabilities }] },
      { id: "codex", available: true, capabilities, surfaces: [
        { id: "app-server", available: false, reason: "probe_failed", capabilities },
        { id: "exec", label: "Exec", available: true, capabilities: { presets: ["full-access", "auto", "read-only"] } },
        { id: "terminal", available: true, capabilities: { presets: ["full-access"] } },
      ] },
      { id: "claude", available: true, capabilities, surfaces: [] },
      { id: "agy-acp", available: true, surfaces: [{ id: "acp-v1", available: true, capabilities }] },
    ] };
    const catalog = parseFapLaunchCatalog(result, "auto");
    expect(catalog.choices).toEqual([
      { id: "codex", surfaces: [{ id: "exec", label: "Exec", presets: ["read-only", "auto"] }] },
      { id: "agy-acp", surfaces: [{ id: "acp-v1", label: "acp-v1", presets: ["read-only", "accept-edits", "auto"] }] },
    ]);
    expect(catalog.unavailable).toContainEqual({ id: "agy / default", reason: "binary missing" });
    expect(catalog.unavailable).toContainEqual({ id: "codex / app-server", reason: "probe failed" });
    expect(parseOfferedHarnesses(result)).toEqual(["agy", "codex", "claude", "agy-acp"]);
    expect(catalog.recognized).toEqual(parseOfferedHarnesses(result));
    expect(parseFapHarnessList(result)).toEqual(["codex", "agy-acp"]);
  });

  it("offers no launch for an ambiguous, incomplete or unsupported discovery response", () => {
    const capabilities = { presets: ["full-access"] };
    const result = { harnesses: [
      { id: "agy", available: false, surfaces: [{ id: "acp", available: true, capabilities }] },
      { id: "claude", available: true, capabilities, surfaces: "broken" },
      { id: "codex", available: true, surfaces: [{ id: "exec", available: true }] },
      { id: "test", available: true, capabilities },
    ] };
    expect(parseFapLaunchCatalog(result, "read-only").choices).toEqual([]);
  });

  it("requires both the interactive marker and the native terminal surface before offering the matching ceiling", () => {
    const capabilities = { presets: ["read-only", "full-access"], interactive_terminal: true };
    const result = { harnesses: [
      { id: "agy", available: true, surfaces: [{ id: "terminal-interactive", available: true, capabilities }] },
      { id: "claude", available: true, surfaces: [{ id: "print", available: true, capabilities }] },
      { id: "codex", available: true, surfaces: [{ id: "terminal-interactive", available: true, capabilities: { presets: ["full-access"] } }] },
    ] };
    expect(parseFapLaunchCatalog(result, "full-access").choices).toEqual([
      { id: "agy", surfaces: [{ id: "terminal-interactive", label: "terminal-interactive", presets: ["full-access"] }] },
    ]);
  });
});

describe("useFapThreads hook", () => {
  let page: Page | undefined;

  afterEach(async () => {
    if (page !== undefined) {
      await page.close();
      page = undefined;
    }
  });

  async function mountHook(initialOptions: UseFapThreadsOptions): Promise<{
    latest: () => UseFapThreadsResult;
    unmount: () => Promise<void>;
    waitForState: (
      predicate: (value: UseFapThreadsResult) => boolean,
      label: string,
      timeoutMs?: number,
    ) => Promise<UseFapThreadsResult>;
  }> {
    page = openPage("https://ovis.test/");
    let current!: UseFapThreadsResult;
    const listeners = new Set<(value: UseFapThreadsResult) => void>();

    function Harness({ options }: { options: UseFapThreadsOptions }) {
      current = useFapThreads(options);
      useEffect(() => {
        for (const listener of listeners) listener(current);
      });
      return null;
    }

    await page.render(createElement(Harness, { options: initialOptions }));

    const waitForState = (
      predicate: (value: UseFapThreadsResult) => boolean,
      label: string,
      timeoutMs = 5_000,
    ): Promise<UseFapThreadsResult> => {
      if (predicate(current)) return Promise.resolve(current);
      return new Promise<UseFapThreadsResult>((resolve, reject) => {
        const onUpdate = (value: UseFapThreadsResult) => {
          if (predicate(value)) {
            clearTimeout(timer);
            listeners.delete(onUpdate);
            resolve(value);
          }
        };
        const timer = setTimeout(() => {
          listeners.delete(onUpdate);
          reject(new Error(`Timed out waiting for ${label}`));
        }, timeoutMs);
        listeners.add(onUpdate);
      });
    };

    return {
      latest: () => current,
      unmount: () => page!.render(null),
      waitForState,
    };
  }

  it("closes the connecting socket immediately without probing when unmounted while hello is unanswered", async () => {
    const fake = fakeSocket();
    let probeCalls = 0;
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => {
        probeCalls += 1;
        return 200;
      },
      () => true,
    );

    const { unmount } = await mountHook({ bootId: "boot-hang", support });
    const helloFrame = await fake.next();
    expect(helloFrame["method"]).toBe("hello");
    expect(fake.closedCount).toBe(0);

    // Unmount without ever answering hello().
    await unmount();

    expect(fake.closedCount).toBe(1);
    expect(fake.socket.readyState).toBe(3);
    expect(probeCalls).toBe(0);
  });

  it("omits all_scope on thread_list and refresh when hello grants read-only access", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest, waitForState } = await mountHook({ bootId: "boot-ro", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: { ...HELLO_BASE, access: "read" },
      });
    });

    const firstCall = await fake.next();
    const secondCall = await fake.next();
    const calls = [firstCall, secondCall];
    const listCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "thread_list");
    const harnessesCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "harnesses");
    expect(listCall).toEqual({
      jsonrpc: "2.0",
      id: listCall!["id"],
      method: "call",
      params: { op: "thread_list", params: {} },
    });
    expect(harnessesCall).toBeDefined();

    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: listCall!["id"],
        result: { kind: "ok", threads: [{ thread: "thr-ws-1", name: "Scoped Thread" }] },
      });
      fake.answer({
        jsonrpc: "2.0",
        id: harnessesCall!["id"],
        result: { kind: "ok", harnesses: ["claude"] },
      });
    });

    await waitForState((state) => !state.loading && state.threads.length === 1, "read-only thread list");
    expect(latest().readOnly).toBe(true);
    expect(latest().threads[0]).toMatchObject({ id: "thr-ws-1", title: "Scoped Thread" });

    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = latest().refresh();
    });
    const refreshCall = await fake.next();
    expect(refreshCall).toEqual({
      jsonrpc: "2.0",
      id: refreshCall["id"],
      method: "call",
      params: { op: "thread_list", params: {} },
    });
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: refreshCall["id"],
        result: { kind: "ok", threads: [{ thread: "thr-ws-2", name: "Refreshed Scoped" }] },
      });
      await refreshPromise;
    });
    expect(latest().threads[0]).toMatchObject({ id: "thr-ws-2", title: "Refreshed Scoped" });
  });

  it("requests all_scope: true on thread_list when hello grants operate access", async () => {
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest, waitForState } = await mountHook({ bootId: "boot-op", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: { ...HELLO_BASE, access: "operate" },
      });
    });

    const firstCall = await fake.next();
    const secondCall = await fake.next();
    const calls = [firstCall, secondCall];
    const listCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "thread_list");
    const harnessesCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "harnesses");
    expect(listCall).toEqual({
      jsonrpc: "2.0",
      id: listCall!["id"],
      method: "call",
      params: { op: "thread_list", params: { all_scope: true } },
    });

    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: listCall!["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: harnessesCall!["id"], result: { kind: "ok", harnesses: ["claude"] } });
    });

    await waitForState((state) => !state.loading, "operate thread list");
    expect(latest().readOnly).toBe(false);
  });

  it("moves to unavailable on connect() rejection and post-hello link loss, and reconnects on manual retry()", async () => {
    let connectAttempt = 0;
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const support: LinkSupportHandle = {
      async connect() {
        connectAttempt += 1;
        if (connectAttempt === 1) {
          throw new Error("network unreachable");
        }
        const fake = fakeSocket();
        sockets.push(fake);
        queueMicrotask(() => fake.open());
        const real = linkSupport(
          () => fake.socket,
          async () => 426,
          () => true,
        );
        return real.connect("boot-retry");
      },
      reset() {},
    };

    const { latest, waitForState } = await mountHook({ bootId: "boot-retry", support });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after connect rejection");
    expect(latest().unavailable).toEqual({ reason: "lost" });
    expect(latest().loading).toBe(false);

    // Manual retry connects cleanly.
    await act(async () => {
      latest().retry();
    });
    const firstSocket = sockets[0]!;
    const hello1 = await firstSocket.next();
    await act(async () => {
      firstSocket.answer({ jsonrpc: "2.0", id: hello1["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    const callA = await firstSocket.next();
    const callB = await firstSocket.next();
    const list1 = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
    const harness1 = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
    await act(async () => {
      firstSocket.answer({ jsonrpc: "2.0", id: list1["id"], result: { kind: "ok", threads: [] } });
      firstSocket.answer({ jsonrpc: "2.0", id: harness1["id"], result: { kind: "ok", harnesses: ["claude"] } });
    });
    await waitForState((state) => state.connectionStatus === "connected" && !state.loading, "connected after retry");

    // Unexpected post-hello socket close moves to unavailable instead of leaving a usable-looking UI.
    await act(async () => {
      firstSocket.socket.close();
    });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after post-hello drop");

    // Manual retry reconnects on a fresh socket.
    await act(async () => {
      latest().retry();
    });
    const secondSocket = sockets[1]!;
    const hello2 = await secondSocket.next();
    await act(async () => {
      secondSocket.answer({ jsonrpc: "2.0", id: hello2["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    await waitForState((state) => state.connectionStatus === "connected", "reconnected after second retry");
  });

  it("fails closed as read-only when hello.access is missing or unknown", async () => {
    for (const accessValue of [undefined, "unknown"]) {
      let createCalls = 0;
      const fakeLink = {
        mode: "operate" as const,
        ended: new Promise<never>(() => {}),
        opened: () => true,
        async hello() {
          return {
            link: 1 as const,
            wire: 1,
            ops: ["thread_list", "thread_create", "harnesses"],
            preset_ceiling: "auto" as const,
            ...(accessValue !== undefined ? { access: accessValue } : {}),
          } as unknown as Awaited<ReturnType<import("./link.ts").FapLink["hello"]>>;
        },
        async call(op: string) {
          if (op === "thread_create") createCalls += 1;
          if (op === "thread_list") return { kind: "ok" as const, threads: [] };
          if (op === "harnesses") return { kind: "ok" as const, harnesses: ["claude"] };
          return { kind: "ok" as const };
        },
        subscribe() {
          return { async *[Symbol.asyncIterator]() {} };
        },
        async close() {},
        cancel() {},
        async [Symbol.asyncDispose]() {},
      };
      const support: LinkSupportHandle = {
        async connect() {
          return { link: fakeLink };
        },
        reset() {},
      };

      const { latest, waitForState, unmount } = await mountHook({ bootId: `boot-${String(accessValue)}`, support });
      await waitForState((state) => state.connectionStatus === "connected" && !state.loading, "connected read-only");
      expect(latest().readOnly).toBe(true);
      const created = await latest().createThread({ harness: "claude" });
      expect(created).toBeUndefined();
      expect(createCalls).toBe(0);
      await unmount();
      await page?.close();
      page = undefined;
    }
  });

  it("never injects an unoffered URL fap_harness into the harness choices or thread_create", async () => {
    expect(parseFapHarnessList({ harnesses: ["claude", "codex"] })).toEqual(["claude", "codex"]);

    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    const { latest, waitForState } = await mountHook({
      bootId: "boot-unoffered",
      harness: "unoffered-agent",
      support,
    });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    const callA = await fake.next();
    const callB = await fake.next();
    const listCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
    const harnessCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: harnessCall["id"], result: { kind: "ok", harnesses: ["claude", "codex"] } });
    });

    await waitForState((state) => !state.loading, "loaded offered harnesses");
    expect(latest().harnesses).toEqual(["claude", "codex"]);
    expect(latest().harnesses).not.toContain("unoffered-agent");

    await act(async () => {
      expect(await latest().createThread()).toBeUndefined();
    });
    expect(latest().error).toContain("not offered");
  });

  it("rejects implicit or unsupported authority and refreshes the catalog before another launch", async () => {
    const fake = fakeSocket();
    const support = linkSupport(() => {
      queueMicrotask(() => fake.open());
      return fake.socket;
    }, async () => 426, () => true);
    const { latest, waitForState } = await mountHook({ bootId: "boot-choices", support });
    const hello = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: hello["id"], result: { ...HELLO_BASE, access: "operate", preset_ceiling: "full-access" } });
    });
    const list = await fake.next();
    const methods = await fake.next();
    const harnesses = [{ id: "agy", available: true, surfaces: [
      { id: "terminal-interactive", available: true, capabilities: { presets: ["full-access"], interactive_terminal: true } },
    ] }];
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: list["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: methods["id"], result: { kind: "ok", harnesses } });
    });
    await waitForState(value => !value.loading, "launch choices");
    const selected = { harness: "agy", surface: "terminal-interactive" };
    await act(async () => {
      expect(await latest().createThread({ harness: "agy" })).toBeUndefined();
      expect(await latest().createThread(selected)).toBeUndefined();
      expect(await latest().createThread({ ...selected, permission: "read-only" })).toBeUndefined();
      expect(await latest().createThread({ ...selected, permission: "full-access" })).toBeUndefined();
    });
    let pending!: Promise<void>;
    await act(async () => { pending = latest().refresh(); });
    const refreshList = await fake.next();
    const refreshCatalog = await fake.next();
    expect(refreshCatalog).toMatchObject({ params: { op: "harnesses", params: { refresh: true } } });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: refreshList["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: refreshCatalog["id"], result: { kind: "ok", harnesses: [] } });
      await pending;
    });
    expect(latest().harnesses).toEqual([]);
    await act(async () => {
      expect(await latest().createThread({ ...selected, permission: "full-access", confirmFullAccess: true })).toBeUndefined();
    });
  });

  it("blocks another refresh and launch after a list error until fresh harnesses arrive", async () => {
    const fake = fakeSocket();
    const support = linkSupport(() => {
      queueMicrotask(() => fake.open());
      return fake.socket;
    }, async () => 426, () => true);
    const { latest, waitForState } = await mountHook({ bootId: "refresh-pending", support });
    const hello = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: hello["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    const list = await fake.next();
    const discovery = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: list["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: discovery["id"], result: { kind: "ok", harnesses: ["agy"] } });
    });
    await waitForState(state => !state.loading && state.canCreate, "ready to create");
    let pending!: Promise<void>;
    await act(async () => { pending = latest().refresh(); });
    const failed = await fake.next();
    const refreshing = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: failed["id"], result: { kind: "error", error: { code: "unsupported", message: "List failed" } } });
    });
    expect(latest().loading).toBe(true);
    expect(latest().canCreate).toBe(false);
    await act(async () => {
      await latest().refresh();
      expect(await latest().createThread({ harness: "agy" })).toBeUndefined();
      fake.answer({ jsonrpc: "2.0", id: refreshing["id"], result: { kind: "ok", harnesses: [
        { id: "agy", available: false },
        { id: "claude", available: true, capabilities: { presets: ["full-access"] } },
        "codex",
      ] } });
      await pending;
    });
    expect(latest().error).toBeTruthy();
    expect(latest().loading).toBe(false);
    expect(latest().canCreate).toBe(true);
    expect(latest().harnesses).toEqual(["agy", "claude", "codex"]);
    expect(latest().catalog.choices.map(row => row.id)).toEqual(["codex"]);
  });

  it("ignores late refresh and create results when a new setup reuses the same client", async () => {
    const staleList = Promise.withResolvers<{ threads: string[] }>();
    const freshCatalog = Promise.withResolvers<{ harnesses: string[] }>();
    const staleCreate = Promise.withResolvers<{ thread: { id: string }; result: object }>();
    const freshCreate = Promise.withResolvers<{ thread: { id: string }; result: object }>();
    let lists = 0;
    let catalogs = 0;
    let creates = 0;
    const link = {
      hello: async () => ({ ...HELLO_BASE, access: "operate" }),
      ended: new Promise<never>(() => {}),
    };
    const client = {
      fapLink: () => link,
      agents: {
        list: async () => ++lists === 2 ? staleList.promise : { threads: ["setup-" + lists] },
        harnesses: async () => ++catalogs === 3 ? freshCatalog.promise : { harnesses: ["agy"] },
        create: () => ++creates === 1 ? staleCreate.promise : freshCreate.promise,
      },
    } as unknown as OvisClient;
    const { latest, waitForState } = await mountHook({ bootId: "shared-client", client });
    await waitForState(state => !state.loading && state.canCreate, "first setup");
    let refresh!: Promise<void>;
    await act(async () => { refresh = latest().refresh(); });
    await act(async () => { latest().retry(); });
    expect(latest().threads[0]?.id).toBe("setup-3");
    await act(async () => {
      staleList.resolve({ threads: ["stale"] });
      await refresh;
      await latest().refresh();
    });
    expect(lists).toBe(3);
    expect(latest().threads[0]?.id).toBe("setup-3");
    expect(latest().loading).toBe(true);
    expect(latest().canCreate).toBe(false);
    await act(async () => { freshCatalog.resolve({ harnesses: ["agy"] }); });
    await waitForState(state => !state.loading && state.canCreate, "new catalog");
    let first!: ReturnType<UseFapThreadsResult["createThread"]>;
    let second!: ReturnType<UseFapThreadsResult["createThread"]>;
    await act(async () => { first = latest().createThread({ harness: "agy" }); });
    await act(async () => { latest().retry(); });
    await waitForState(state => !state.loading && state.canCreate, "last setup");
    await act(async () => { second = latest().createThread({ harness: "agy" }); });
    await act(async () => {
      staleCreate.resolve({ thread: { id: "old" }, result: {} });
      expect(await first).toBeUndefined();
    });
    expect(latest().creating).toBe(true);
    await act(async () => {
      freshCreate.resolve({ thread: { id: "current" }, result: {} });
      expect(await second).toMatchObject({ threadId: "current" });
    });
    expect(latest().creating).toBe(false);
  });

  it("asks whether this PC's terminal socket is up when the probe needs it, not when the view last rendered", async () => {
    let terminalUp = true;
    let probes = 0;
    const refused = fakeSocket();
    const transport: Transport = {
      kind: "native",
      async fetch() {
        probes += 1;
        return new Response("<html></html>", { status: 200 });
      },
      openSocket: () => refused.socket,
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };
    const { latest, waitForState } = await mountHook({
      bootId: "boot-carrier",
      transport,
      terminalConnected: () => terminalUp,
    });
    // the socket drops with no render in between; the refused link is then probed
    terminalUp = false;
    await act(async () => {
      refused.refuse();
    });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after the refusal");
    expect(probes).toBe(1);
    // a carrier that is down says nothing about the agent link: lost, not "not offered"
    expect(latest().unavailable).toEqual({ reason: "lost" });
  });

  it("starts each connection with no harness list: a retry on a host without one offers none and refuses the old", async () => {
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const shared = linkSupport(
      () => {
        const next = fakeSocket();
        sockets.push(next);
        queueMicrotask(() => next.open());
        return next.socket;
      },
      async () => 426,
      () => true,
    );
    const { latest, waitForState } = await mountHook({ bootId: "boot-retry-list", support: shared });
    const first = sockets[0]!;
    const hello = await first.next();
    await act(async () => {
      first.answer({ jsonrpc: "2.0", id: hello["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    const calls = [await first.next(), await first.next()];
    const listCall = calls.find((sent) => (sent["params"] as { op?: string }).op === "thread_list")!;
    const harnessCall = calls.find((sent) => (sent["params"] as { op?: string }).op === "harnesses")!;
    await act(async () => {
      first.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
      first.answer({ jsonrpc: "2.0", id: harnessCall["id"], result: { kind: "ok", harnesses: ["claude"] } });
    });
    await waitForState((state) => !state.loading && state.harnesses.length === 1, "the first host's list");

    await act(async () => {
      first.socket.close();
    });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after the drop");
    await act(async () => {
      latest().retry();
    });
    const second = sockets[1]!;
    const hello2 = await second.next();
    await act(async () => {
      // this host lists threads but no harnesses
      second.answer({ jsonrpc: "2.0", id: hello2["id"], result: { ...HELLO_BASE, ops: ["thread_list", "thread_create"], access: "operate" } });
    });
    const list2 = await second.next();
    await act(async () => {
      second.answer({ jsonrpc: "2.0", id: list2["id"], result: { kind: "ok", threads: [] } });
    });
    await waitForState((state) => state.connectionStatus === "connected" && !state.loading, "the second host loaded");
    expect(latest().harnesses).toEqual([]);
    let created: Awaited<ReturnType<UseFapThreadsResult["createThread"]>> | "pending" = "pending";
    await act(async () => {
      created = await latest().createThread({ harness: "claude" });
    });
    expect(created).toBeUndefined();
  });

  it("offers only the harnesses the host lists: none before its list, none for an empty list, and refuses another", async () => {
    expect(parseFapHarnessList({ harnesses: [] })).toEqual([]);
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );
    const { latest, waitForState } = await mountHook({ bootId: "boot-empty-harnesses", support });
    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: { ...HELLO_BASE, access: "operate" } });
    });
    const callA = await fake.next();
    const callB = await fake.next();
    // the host has not answered yet: no choice is offered
    expect(latest().harnesses).toEqual([]);
    const listCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
    const harnessCall = [callA, callB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
      fake.answer({ jsonrpc: "2.0", id: harnessCall["id"], result: { kind: "ok", harnesses: [] } });
    });
    await waitForState((state) => !state.loading, "loaded an empty harness list");
    expect(latest().harnesses).toEqual([]);

    let refused: Awaited<ReturnType<UseFapThreadsResult["createThread"]>> | "pending" = "pending";
    await act(async () => {
      refused = await latest().createThread({ harness: "claude" });
    });
    expect(refused).toBeUndefined();
    expect(latest().error).toContain("not offered");
  });
});
