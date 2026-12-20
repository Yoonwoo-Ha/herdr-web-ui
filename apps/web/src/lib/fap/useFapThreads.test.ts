import { directoryRequests, DIRECTORY_HELLO, hookPage, replyNext } from "./thread.fixture.ts";
import { fakeSocket, retrySupport, socketSupport } from "./socket.fixture.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import type { Transport } from "../transport.ts";
import type { OvisClient } from "./link.ts";
import { linkSupport, type LinkSupportHandle } from "./support.ts";
import { parseFapLaunchCatalog, parseOfferedHarnesses, useFapThreads, type UseFapThreadsResult } from "./useFapThreads.ts";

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
  const { mountHook, closePage } = hookPage(useFapThreads);
  afterEach(closePage);

  it.each(["read", "operate"])("keeps the %s scope on the initial thread list and its refresh", async (access) => {
    const fake = fakeSocket();
    const { latest, waitForState } = await mountHook({ bootId: `boot-${access}`, support: socketSupport(fake) });
    const answer = await directoryRequests(fake, { ...DIRECTORY_HELLO, access });
    const readOnly = access === "read";
    await answer(["claude"], readOnly ? [{ thread: "thr-ws-1", name: "Scoped Thread" }] : []);
    await waitForState((state) => !state.loading, "initial thread list");
    expect(latest().readOnly).toBe(readOnly);
    if (readOnly) expect(latest().threads[0]).toMatchObject({ id: "thr-ws-1", title: "Scoped Thread" });
    else expect(latest().threads).toEqual([]);

    let refresh!: Promise<void>;
    await act(async () => { refresh = latest().refresh(); });
    const call = await fake.next();
    expect(call).toEqual({
      jsonrpc: "2.0", id: expect.any(Number), method: "call",
      params: { op: "thread_list", params: readOnly ? {} : { all_scope: true } },
    });
    const catalog = readOnly ? undefined : await fake.next();
    if (catalog) expect(catalog).toMatchObject({ params: { op: "harnesses", params: { refresh: true } } });
    await act(async () => {
      fake.reply(call["id"], { kind: "ok", threads: [{ thread: "thr-ws-2", name: "Refreshed Scoped" }] });
      if (catalog) fake.reply(catalog["id"], { kind: "ok", harnesses: ["claude"] });
      await refresh;
    });
    expect(fake.unread()).toBe(0);
    expect(latest().threads[0]).toMatchObject({ id: "thr-ws-2", title: "Refreshed Scoped" });
  });

  it("moves to unavailable on connect() rejection and post-hello link loss, and reconnects on manual retry()", async () => {
    const { support, sockets } = retrySupport();
    const { latest, waitForState } = await mountHook({ bootId: "boot-retry", support });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after connect rejection");
    expect(latest().unavailable).toEqual({ reason: "lost" });
    expect(latest().loading).toBe(false);

    // Manual retry connects cleanly.
    await act(async () => {
      latest().retry();
    });
    const firstSocket = sockets[0]!;
    const answer = await directoryRequests(firstSocket);
    await answer(["claude"]);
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
    await replyNext(secondSocket, DIRECTORY_HELLO);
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
      await closePage();
    }
  });

  it("never injects an unoffered URL fap_harness into the harness choices or thread_create", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);

    const { latest, waitForState } = await mountHook({
      bootId: "boot-unoffered",
      harness: "unoffered-agent",
      support,
    });
    const answer = await directoryRequests(fake);
    await answer(["claude", "codex"]);
    await waitForState((state) => !state.loading, "loaded offered harnesses");
    expect(latest().harnesses).toEqual(["claude", "codex"]);

    await act(async () => {
      expect(await latest().createThread()).toBeUndefined();
    });
    expect(latest().error).toContain("not offered");
  });

  it("rejects implicit or unsupported authority and refreshes the catalog before another launch", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);
    const { latest, waitForState } = await mountHook({ bootId: "boot-choices", support });
    const answer = await directoryRequests(fake, { ...DIRECTORY_HELLO, preset_ceiling: "full-access" });
    const harnesses = [{ id: "agy", available: true, surfaces: [
      { id: "terminal-interactive", available: true, capabilities: { presets: ["full-access"], interactive_terminal: true } },
    ] }];
    await answer(harnesses);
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
      fake.reply(refreshList["id"], { kind: "ok", threads: [] });
      fake.reply(refreshCatalog["id"], { kind: "ok", harnesses: [] });
      await pending;
    });
    expect(latest().harnesses).toEqual([]);
    await act(async () => {
      expect(await latest().createThread({ ...selected, permission: "full-access", confirmFullAccess: true })).toBeUndefined();
    });
  });

  it("blocks another refresh and launch after a list error until fresh harnesses arrive", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);
    const { latest, waitForState } = await mountHook({ bootId: "refresh-pending", support });
    const answer = await directoryRequests(fake);
    await answer(["agy"]);
    await waitForState(state => !state.loading && state.canCreate, "ready to create");
    let pending!: Promise<void>;
    await act(async () => { pending = latest().refresh(); });
    const failed = await fake.next();
    const refreshing = await fake.next();
    await act(async () => fake.reply(failed["id"], { kind: "error", error: { code: "unsupported", message: "List failed" } }));
    expect(latest().loading).toBe(true);
    expect(latest().canCreate).toBe(false);
    await act(async () => {
      await latest().refresh();
      expect(await latest().createThread({ harness: "agy" })).toBeUndefined();
      fake.reply(refreshing["id"], { kind: "ok", harnesses: [
      { id: "agy", available: false },
      { id: "claude", available: true, capabilities: { presets: ["full-access"] } },
      "codex",
    ] });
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
      hello: async () => DIRECTORY_HELLO,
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
    const answer = await directoryRequests(first);
    await answer(["claude"]);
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
      second.reply(hello2["id"], { ...DIRECTORY_HELLO, ops: ["thread_list", "thread_create"] });
    });
    await replyNext(second, { kind: "ok", threads: [] });
    await waitForState((state) => state.connectionStatus === "connected" && !state.loading, "the second host loaded");
    expect(latest().harnesses).toEqual([]);
    let created: Awaited<ReturnType<UseFapThreadsResult["createThread"]>> | "pending" = "pending";
    await act(async () => {
      created = await latest().createThread({ harness: "claude" });
    });
    expect(created).toBeUndefined();
  });

  it("offers only the harnesses the host lists: none before its list, none for an empty list, and refuses another", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);
    const { latest, waitForState } = await mountHook({ bootId: "boot-empty-harnesses", support });
    const answer = await directoryRequests(fake);
    expect(latest().harnesses).toEqual([]);
    await answer([]);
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
