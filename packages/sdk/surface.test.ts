import { describe, expect, it } from "bun:test";
import { createOvisLink } from "./fap.ts";
import { getSurfaceSchema, type SurfaceInputFor } from "./surface-registry.ts";
import {
  DEFAULT_MAX_FILE_READ_BYTES,
  OVIS_SDK_SURFACE,
  type OvisTransport,
  createOvisClient,
  createSurface,
  encodeBase64,
  getSurfaceEntry,
  invokeSurface,
  listSurfaceEntries,
} from "./index.ts";
import { EXPECTED_PASSIVE_READ_ONLY_TOOLS } from "./client.fixture.ts";
import { FakeSocket, operateOps } from "./socket.fixture.ts";

function surfaceSocket(
  onCall?: (op: string, params: Record<string, unknown>) => void,
  access: "operate" | "read" = "operate",
) {
  return new FakeSocket((frame, socket) => {
    const id = frame["id"];
    if (frame["method"] === "hello") {
      const ops = access === "read" ? ["harnesses", "thread_list", "thread_read"] : operateOps;
      socket.receive({ jsonrpc: "2.0", id, result: { link: 1, wire: 1, ops, access, preset_ceiling: "auto" } });
    } else if (frame["method"] === "call") {
      const call = frame["params"] as { op: string; params: Record<string, unknown> };
      onCall?.(call.op, call.params);
      const result = call.op === "thread_create" ? { kind: "ok", thread: "th-9" } : { kind: "ok", op: call.op };
      socket.receive({ jsonrpc: "2.0", id, result });
    }
  }).openSoon();
}

describe("optional Ovis operations on a FAP link", () => {
  function fixture(access: "read" | "operate") {
    const calls: unknown[] = [];
    const transport: OvisTransport = {
      async fetch(path, init) {
        calls.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
        return Response.json({ applied: true });
      },
      openSocket(path) {
        calls.push(path);
        return surfaceSocket((op, params) => calls.push({ op, params }), access);
      },
    };
    return { calls, transport };
  }

  it("keeps native writes on the pane and standard thread calls on the original link", async () => {
    const { calls, transport } = fixture("operate");
    const link = createOvisLink({ transport, fapMode: "operate" });
    const greeting = await link.hello();
    if ("legacy" in greeting) throw new Error("Expected a versioned link");
    expect(greeting.ops).toContain("ovis_session_set_model");
    expect(greeting.ops).toContain("thread_send");
    expect(greeting.ops).not.toContain("ovis_session_prompt");
    expect(greeting.ops).not.toContain("ovis_session_answer");
    const input = { paneId: "p", model: "small" };
    const change = link.call("ovis_session_set_model", input);
    Object.assign(input, { paneId: "another", machineId: "pc2" });
    expect(await change)
      .toMatchObject({ kind: "ok", value: { applied: true } });
    await link.call("thread_send", { thread: "t", message: "review" });
    expect(await link.call("ovis_session_send", { paneId: "p", machineId: "pc2", message: "review" }))
      .toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
    expect(calls).toEqual([
      "/ws/fap", { path: "/api/pane/model", body: { pane_id: "p", model: "small" } },
      { op: "thread_send", params: { thread: "t", message: "review" } },
    ]);
    await link.close();
    expect(await link.call("ovis_session_list", {})).toMatchObject({ kind: "error", error: { code: "device_unavailable", details: { reason: "link_closed" } } });
    expect(calls).toHaveLength(3);
  });

  it("releases a session call at once when its caller stops while the greeting is still unanswered", async () => {
    const greetingAsked = Promise.withResolvers<void>();
    const transport: OvisTransport = {
      async fetch() { return Response.json({}); },
      openSocket: () => new FakeSocket(() => greetingAsked.resolve()).openSoon(),
    };
    const link = createOvisLink({ transport, fapMode: "operate" });
    const stop = new AbortController();
    const call = link.call("ovis_session_list", {}, { signal: stop.signal });
    await greetingAsked.promise;
    stop.abort();
    expect(await call).toMatchObject({ kind: "error", error: { code: "device_unavailable", details: { reason: "not_sent" } } });
    await link.close();
  });

  it("uses the access granted by the host even when a caller asked to operate", async () => {
    for (const mode of [undefined, "operate"] as const) {
      const { calls, transport } = fixture("read");
      const link = createOvisLink({ transport, fapMode: mode });
      const greeting = await link.hello();
      if ("legacy" in greeting) throw new Error("Expected a versioned link");
      expect(greeting.ops.filter(op => op.startsWith("ovis_"))).toEqual(["ovis_session_list", "ovis_session_read"]);
      expect(await link.call("ovis_session_send", { paneId: "p", message: "review" }))
        .toMatchObject({ kind: "error", error: { code: "scope_denied" } });
      expect(calls).toEqual([mode ? "/ws/fap" : "/ws/fap?mode=read"]);
      await link.close();
    }
  });
});

describe("OVIS_SDK_SURFACE and invokeSurface", () => {
  it("registers unique, schema-strict tools across all SDK categories", () => {
    const names = OVIS_SDK_SURFACE.map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);

    const categories = new Set(OVIS_SDK_SURFACE.map((e) => e.category));
    expect(categories).toEqual(new Set(["machines", "jobs", "tasks", "sessions", "agents", "terminals", "workspaces", "files", "usage", "browser"]));

    for (const entry of OVIS_SDK_SURFACE) {
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.inputSchema.type).toBe("object");
      expect(entry.inputSchema.additionalProperties).toBe(false);
      expect(entry.access === "read" || entry.access === "write").toBe(true);
      expect(getSurfaceEntry(entry.name)).toBe(entry);
    }

    expect(listSurfaceEntries({ access: "read" }).every((e) => e.access === "read")).toBe(true);
    expect(listSurfaceEntries({ category: "usage" }).map((e) => e.name)).toEqual(["usage.quotas", "usage.accounts"]);

    expect(listSurfaceEntries({ readOnly: true }).map((e) => e.name).sort()).toEqual(EXPECTED_PASSIVE_READ_ONLY_TOOLS);
    // Handoff tools belong to Part B and must not be registered in Part C.
    expect(getSurfaceEntry("agents.open_in_terminal")).toBeUndefined();
    expect(getSurfaceEntry("agents.release_handoff")).toBeUndefined();
    // files.stat / files.read / files.text are registered as drive-only reads (matching /api/fs/*); files.diff stays off the surface.
    for (const name of ["files.stat", "files.read", "files.text"]) {
      const entry = getSurfaceEntry(name);
      expect(entry).toBeDefined();
      expect(entry?.category).toBe("files");
      expect(entry?.access).toBe("read");
      expect(entry?.readOnly).toBe(false);
    }
    expect(getSurfaceEntry("files.diff")).toBeUndefined();
  });

  it("preserves each tool's Zod output type, including strict keys and enum fields", () => {
    type ReasoningInput = SurfaceInputFor<"agents.set_reasoning">;
    const validInput: ReasoningInput = { threadId: "th-1", level: "high" };
    const schema = getSurfaceSchema("agents.set_reasoning");
    expect(schema.parse(validInput)).toEqual(validInput);

    const invalidLevel: Exclude<"urgent", ReasoningInput["level"]> = "urgent";
    const invalidKey: Exclude<"typo", keyof ReasoningInput> = "typo";
    expect(schema.safeParse({ ...validInput, level: invalidLevel }).success).toBe(false);
    expect(schema.safeParse({ ...validInput, [invalidKey]: true }).success).toBe(false);
  });

  it("keeps discovery and invocation on the same policy and never sends a refused call", async () => {
    const calls: string[] = [];
    await using client = createOvisClient({ transport: {
      async fetch(path) { calls.push(path); return Response.json({}); },
      openSocket(path) { calls.push(path); throw new Error("Unexpected socket"); },
    } });
    const only = ["sessions.*"];
    const watch = createSurface(client, { only, exclude: ["sessions.read"], readOnly: true });
    only[0] = "*";
    expect(watch.entries.map(entry => entry.name)).toEqual(["sessions.self", "sessions.list"]);
    await expect(watch.call("sessions.prompt")).rejects.toMatchObject({ code: "read_only" });
    await expect(watch.call("sessions.answer")).rejects.toMatchObject({ code: "read_only" });
    await expect(watch.call("sessions.read")).rejects.toMatchObject({ code: "tool_filtered" });
    await expect(watch.call("machines.list")).rejects.toMatchObject({ code: "tool_filtered" });
    expect(calls).toHaveLength(0);
  });

  it("withholds side-effecting reads, verifySourceBoot, and operate FAP links in readOnly mode", async () => {
    const seenHttpPaths: string[] = [];
    const seenSocketPaths: string[] = [];
    const transport: OvisTransport = {
      async fetch(path) {
        seenHttpPaths.push(path);
        if (path === "/api/session/passive" || path === "/api/session/passive?targets=1") {
          return new Response(
            JSON.stringify({ snapshot: { protocol: 22, version: "1", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ machines: [] }), { status: 200, headers: { "content-type": "application/json" } });
      },
      openSocket(path) {
        seenSocketPaths.push(path);
        return surfaceSocket(undefined, path.includes("mode=read") ? "read" : "operate");
      },
    };

    await using client = createOvisClient({ transport });

    // Withheld tools must be blocked before any host or socket call.
    const withheldCalls: Array<[string, Record<string, unknown>]> = [
      ["sessions.commands", { paneId: "p1" }],
      ["sessions.model", { paneId: "p1" }],
      ["sessions.history", { workspaceId: "w1", agent: "pi" }],
      ["sessions.resume", { workspaceId: "w1", agent: "pi", sessionId: "session-1" }],
      ["sessions.send", { paneId: "p1", message: "hello" }],
      ["sessions.set_model", { paneId: "p1", model: "model-1" }],
      ["sessions.set_reasoning", { paneId: "p1", effort: "high" }],
      ["agents.models", { harness: "codex" }],
      ["agents.config_get", { threadId: "th-1" }],
      ["agents.sessions", { harness: "codex" }],
      ["files.stat", { path: "/repo/a.ts" }],
      ["files.read", { path: "/repo/a.ts" }],
      ["files.text", { paneId: "w1:p1", path: "a.ts" }],
      ["usage.quotas", {}],
      ["usage.accounts", {}],
    ];
    for (const [tool, input] of withheldCalls) {
      await expect(invokeSurface(client, tool, input, { readOnly: true })).rejects.toMatchObject({
        kind: "forbidden",
        code: "read_only",
      });
    }
    // machines.list with verifySourceBoot is also refused in readOnly mode.
    await expect(
      invokeSurface(client, "machines.list", { verifySourceBoot: "pc-1" }, { readOnly: true }),
    ).rejects.toMatchObject({
      kind: "forbidden",
      code: "read_only",
    });
    expect(seenHttpPaths).toEqual([]);
    expect(seenSocketPaths).toEqual([]);

    expect(await invokeSurface(client, "sessions.list", {}, { readOnly: true })).toEqual([]);
    expect(await invokeSurface(client, "terminals.list", {}, { readOnly: true })).toEqual([]);
    expect(await invokeSurface(client, "workspaces.list", {}, { readOnly: true })).toEqual([]);
    expect(seenHttpPaths).toEqual(["/api/session/passive?targets=1", "/api/session/passive", "/api/session/passive"]);
    expect(seenSocketPaths).toEqual([]);

    // Opening an operate link first, then invoking a readOnly agent tool must open a SEPARATE mode=read socket.
    await invokeSurface(client, "agents.list", {});
    await invokeSurface(client, "agents.list", {}, { readOnly: true });
    expect(seenSocketPaths).toEqual(["/ws/fap", "/ws/fap?mode=read"]);
  });

  it("preserves open record keys and the advertised integer range", () => {
    const workspace = getSurfaceSchema("workspaces.create")!;
    const env = JSON.parse('{"NORMAL":"enabled","__proto__":"enabled"}');
    expect(workspace.parse({ env })).toEqual({ env });
    expect(workspace.safeParse({ env: JSON.parse('{"__proto__":42}') }).success).toBe(false);
    const read = getSurfaceSchema("terminals.read")!;
    const lines = Number.MAX_SAFE_INTEGER + 1;
    expect(read.parse({ paneId: "p1", lines })).toEqual({ paneId: "p1", lines });
    expect(read.safeParse({ paneId: "p1", lines: 1.5 }).success).toBe(false);
  });

  it("validates declared JSON Schema constraints and ignores inherited prototype properties", async () => {
    let hostCalls = 0;
    const transport: OvisTransport = {
      fetch: async () => {
        hostCalls += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      },
      openSocket: () => {
        return surfaceSocket();
      },
    };
    await using client = createOvisClient({ transport });

    for (const prompts of [0, 1.5, 51]) {
      await expect(invokeSurface(client, "sessions.read", { paneId: "p1", prompts })).rejects.toMatchObject({
        code: "invalid_arguments",
      });
    }
    await expect(invokeSurface(client, "sessions.history", { workspaceId: "w1", agent: "bash" }))
      .rejects.toMatchObject({ code: "invalid_arguments" });
    await expect(invokeSurface(client, "sessions.send", { paneId: "p1", message: "hello", delivery: "queue" }))
      .rejects.toMatchObject({ code: "unknown_option" });
    await expect(invokeSurface(client, "sessions.send", { paneId: "p1" }))
      .rejects.toMatchObject({ code: "missing_argument" });
    await expect(invokeSurface(client, "terminals.resize", { paneId: "p1" }))
      .rejects.toMatchObject({ code: "missing_argument", message: 'terminals.resize requires "direction".' });
    await expect(invokeSurface(client, "terminals.resize", { paneId: "p1", direction: "diagonal" }))
      .rejects.toMatchObject({ code: "invalid_arguments" });
    let compact: unknown = true;
    for (let i = 0; i < 10_000; i++) compact = [compact];
    await expect(invokeSurface(client, "machines.list", { compact }))
      .rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });

    // Integer / minimum / maximum / enum / exclusiveMinimum constraints:
    await expect(invokeSurface(client, "agents.read", { threadId: "t1", limit: 0 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "agents.read", { threadId: "t1", limit: 201 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "agents.read", { threadId: "t1", limit: 1.5 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "agents.read", { threadId: "t1", view: "invalid" })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "terminals.resize", { paneId: "p1", direction: "left", amount: 0 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "terminals.resize", { paneId: "p1", direction: "left", amount: 0.75 })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "workspaces.create", { agent: { kind: "codex", extra: 1 } })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "workspaces.create", { env: { A: 123 } })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    for (const badMaxBytes of [0, -1, 1.5, DEFAULT_MAX_FILE_READ_BYTES + 1]) {
      await expect(invokeSurface(client, "files.read", { path: "/repo/a.ts", maxBytes: badMaxBytes })).rejects.toMatchObject({
        kind: "usage",
        code: "invalid_arguments",
      });
    }

    // Inherited prototype properties are ignored (treated as missing).
    const inherited = Object.create({ paneId: "w1:p1", text: "hi" }) as Record<string, unknown>;
    await expect(invokeSurface(client, "terminals.read", inherited)).rejects.toMatchObject({
      kind: "usage",
      code: "missing_argument",
    });

    // Nested inherited properties are also ignored (treated as missing).
    const inheritedTarget = Object.create({ machineId: "m1", paneId: "p1", binding: "b1" }) as Record<string, unknown>;
    await expect(
      invokeSurface(client, "sessions.send", { paneId: "p1", message: "hi", target: inheritedTarget }),
    ).rejects.toMatchObject({
      kind: "usage",
      code: "missing_argument",
    });

    // Prototype-pollution keys are rejected cleanly as unknown_option without polluting Object.prototype.
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    await expect(invokeSurface(client, "machines.list", protoPayload)).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();

    // Array minItems / maxItems bounds are enforced at runtime.
    await expect(invokeSurface(client, "machines.exec", { argv: [], cwd: "/tmp" })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(
      invokeSurface(client, "machines.exec", { argv: Array.from({ length: 257 }, (_, i) => `a${i}`), cwd: "/tmp" }),
    ).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(invokeSurface(client, "jobs.start", { key: "k1", argv: [], cwd: "/tmp" })).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(
      invokeSurface(client, "tasks.report", {
        id: "task-1",
        by: "p1",
        outcome: "completed",
        summary: "done",
        artifacts: Array.from({ length: 17 }, (_, i) => `file-${i}.txt`),
      }),
    ).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });
    await expect(
      invokeSurface(client, "tasks.report", {
        id: "task-1",
        by: "p1",
        outcome: "completed",
        summary: "done",
        uploads: Array.from({ length: 17 }, (_, i) => ({ path: `f-${i}.txt`, base64: "QQ==" })),
      }),
    ).rejects.toMatchObject({
      kind: "usage",
      code: "invalid_arguments",
    });

    expect(hostCalls).toBe(0);
  });

  it("enforces readOnly, unknown tools, unknown options, required fields, and machineId routing", async () => {
    const seenPaths: string[] = [];
    const transport: OvisTransport = {
      async fetch(path) {
        seenPaths.push(path);
        if (path.startsWith("/api/machines/m2/session")) {
          return new Response(
            JSON.stringify({ snapshot: { protocol: 22, version: "1", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (path.startsWith("/api/machines")) {
          return new Response(JSON.stringify({ machines: [] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (path.startsWith("/api/fs/file")) {
          return new Response("abc", { status: 200, headers: { "content-type": "text/plain" } });
        }
        if (path.startsWith("/api/usage")) {
          return new Response(JSON.stringify({ providers: [] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      },
      openSocket: () => surfaceSocket(),
    };

    await using client = createOvisClient({ transport });

    // Unknown tool -> not_found
    await expect(invokeSurface(client, "nonexistent.tool", {})).rejects.toMatchObject({
      kind: "not_found",
      code: "unknown_tool",
    });

    // readOnly blocks write tools while allowing read tools
    await expect(invokeSurface(client, "terminals.send", { paneId: "p1", text: "hi" }, { readOnly: true })).rejects.toMatchObject({
      kind: "forbidden",
      code: "read_only",
    });
    const machinesRes = await invokeSurface(client, "machines.list", {}, { readOnly: true });
    expect(machinesRes).toEqual({ machines: [] });

    // Unknown input key -> usage
    await expect(invokeSurface(client, "machines.list", { bogus: 1 })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });

    // Missing required argument -> usage
    await expect(invokeSurface(client, "terminals.read", {})).rejects.toMatchObject({
      kind: "usage",
      code: "missing_argument",
    });

    // Dispatches across categories + machineId scoping
    const panes = await invokeSurface(client, "terminals.list", { machineId: "m2" });
    expect(panes).toEqual([]);
    expect(seenPaths).toContain("/api/machines/m2/session/passive");

    const created = await invokeSurface(client, "agents.create", { harness: "codex" });
    expect(created).toEqual({ threadId: "th-9", result: { kind: "ok", thread: "th-9" } });

    const usageAccounts = await invokeSurface(client, "usage.accounts", {});
    expect(usageAccounts).toEqual({ accounts: [], removed: [] });
  });

  it("routes native session history and the selected resume source to the same machine without FAP", async () => {
    const requests: Array<{ url: URL; body: unknown }> = [];
    const source = { pane_id: "w1:p1", store_key: "a".repeat(24) };
    const id = "00112233-4455-4677-8899-aabbccddeeff";
    const row = {
      id, title: null, firstMessage: null, startedAt: null, updatedAt: "2026-12-12T00:00:00Z",
      resume: { argv: ["claude", "--resume", id], source },
    };
    const history = { workspace_id: "w1", agent: "claude", cwd: "/repo", sessions: [row] };
    const resumed = { action: "opened", workspace_id: "w1", pane_id: "w1:p2" };
    await using client = createOvisClient({
      transport: {
        async fetch(path, init) {
          const url = new URL(path, "http://ovis.test");
          requests.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
          return Response.json(url.pathname.endsWith("/history") ? history : resumed);
        },
        openSocket() { throw new Error("Session history and resume use HTTP"); },
      },
    });
    const args = { machineId: "pc2", workspaceId: "w1", agent: "claude", paneId: source.pane_id };
    expect(await invokeSurface(client, "sessions.history", args)).toEqual(history);
    expect(await invokeSurface(client, "sessions.resume", { ...args, sessionId: row.id, storeKey: source.store_key }))
      .toEqual(resumed);
    expect(requests.map(({ url }) => url.pathname)).toEqual([
      "/api/machines/pc2/sessions/history",
      "/api/machines/pc2/sessions/history",
      "/api/machines/pc2/sessions/resume",
    ]);
    expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({ workspace_id: "w1", agent: "claude", pane_id: "w1:p1" });
    expect(requests[2]!.body).toEqual({ workspace_id: "w1", agent: "claude", session_id: row.id, ...source });
  });

  it("dispatches files.stat, files.read, and files.text locally and by machineId with strict UTF-8 / base64 decoding", async () => {
    const seenPaths: string[] = [];
    const utf8Text = "hello 안녕 🌍\n";
    const nulBytes = new Uint8Array([0x61, 0x00, 0x62]);
    const midUtf8Bytes = new TextEncoder().encode("한글").subarray(0, 2);
    const invalidUtf8Bytes = new Uint8Array([0xff, 0xfe, 0x80]);
    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]);

    const transport: OvisTransport = {
      async fetch(path) {
        seenPaths.push(path);
        if (path.includes("/fs/stat")) {
          return new Response(
            JSON.stringify({
              path: "/repo/notes.txt",
              name: "notes.txt",
              size: 16,
              modified: "2026-12-12T00:00:00Z",
              mime: "text/plain",
              kind: "text",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (path.includes("/fs/text")) {
          return new Response(
            JSON.stringify({
              path: "/repo/notes.txt",
              text: utf8Text,
              revision: "b".repeat(64),
              line_endings: "lf",
              size: new TextEncoder().encode(utf8Text).byteLength,
              modified: "2026-12-12T00:00:00Z",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (path.includes("nul.bin")) {
          return new Response(nulBytes, { status: 200, headers: { "content-type": "application/octet-stream" } });
        }
        if (path.includes("mid-utf8.bin")) {
          return new Response(midUtf8Bytes, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        if (path.includes("invalid-utf8.bin")) {
          return new Response(invalidUtf8Bytes, { status: 200, headers: { "content-type": "text/plain" } });
        }
        if (path.includes("bom.txt")) {
          return new Response(bomBytes, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        return new Response(utf8Text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
      },
      openSocket: () => surfaceSocket(),
    };

    await using client = createOvisClient({ transport });

    const localStat = await invokeSurface(client, "files.stat", { path: "notes.txt", paneId: "w1:p1" });
    expect(localStat).toMatchObject({ name: "notes.txt", kind: "text" });
    const remoteStat = await invokeSurface(client, "files.stat", { machineId: "pc-b", path: "/repo/notes.txt" });
    expect(remoteStat).toMatchObject({ name: "notes.txt" });

    const localText = await invokeSurface(client, "files.text", { paneId: "w1:p1", path: "notes.txt" });
    expect(localText).toMatchObject({ path: "/repo/notes.txt", text: utf8Text, line_endings: "lf" });
    const remoteText = await invokeSurface(client, "files.text", { machineId: "pc-b", paneId: "w2:p2", path: "notes.txt" });
    expect(remoteText).toMatchObject({ path: "/repo/notes.txt", text: utf8Text });

    const utf8Read = await invokeSurface(client, "files.read", { path: "notes.txt", paneId: "w1:p1", maxBytes: 1024 });
    expect(utf8Read).toEqual({
      path: "notes.txt",
      contentType: "text/plain; charset=utf-8",
      size: new TextEncoder().encode(utf8Text).byteLength,
      encoding: "utf8",
      content: utf8Text,
    });

    const nulRead = await invokeSurface(client, "files.read", { machineId: "pc-b", path: "/bin/nul.bin" });
    expect(nulRead).toEqual({
      path: "/bin/nul.bin",
      contentType: "application/octet-stream",
      size: nulBytes.byteLength,
      encoding: "base64",
      content: encodeBase64(nulBytes),
    });

    const midRead = await invokeSurface(client, "files.read", { path: "/tmp/mid-utf8.bin" });
    expect(midRead).toEqual({
      path: "/tmp/mid-utf8.bin",
      contentType: "text/plain; charset=utf-8",
      size: midUtf8Bytes.byteLength,
      encoding: "base64",
      content: encodeBase64(midUtf8Bytes),
    });

    const invalidRead = await invokeSurface(client, "files.read", { path: "/tmp/invalid-utf8.bin" });
    expect(invalidRead).toEqual({
      path: "/tmp/invalid-utf8.bin",
      contentType: "text/plain",
      size: invalidUtf8Bytes.byteLength,
      encoding: "base64",
      content: encodeBase64(invalidUtf8Bytes),
    });

    // A leading UTF-8 BOM stays in the decoded text, so the bytes round-trip.
    const bomRead = await invokeSurface(client, "files.read", { path: "/tmp/bom.txt" }) as { size: number; encoding: string; content: string };
    expect(bomRead).toMatchObject({ size: bomBytes.byteLength, encoding: "utf8" });
    expect(new TextEncoder().encode(bomRead.content)).toEqual(bomBytes);

    expect(seenPaths).toEqual([
      "/api/fs/stat?path=notes.txt&pane_id=w1%3Ap1",
      "/api/machines/pc-b/fs/stat?path=%2Frepo%2Fnotes.txt",
      "/api/fs/text?pane_id=w1%3Ap1&path=notes.txt",
      "/api/machines/pc-b/fs/text?pane_id=w2%3Ap2&path=notes.txt",
      "/api/fs/file?path=notes.txt&pane_id=w1%3Ap1",
      "/api/machines/pc-b/fs/file?path=%2Fbin%2Fnul.bin",
      "/api/fs/file?path=%2Ftmp%2Fmid-utf8.bin",
      "/api/fs/file?path=%2Ftmp%2Finvalid-utf8.bin",
      "/api/fs/file?path=%2Ftmp%2Fbom.txt",
    ]);
  });

  it("refuses read-only agent calls on a client with no read-mode link instead of using its operate link", async () => {
    const operateCalls: string[] = [];
    const agents = new Proxy({}, { get: (_target, op) => () => { operateCalls.push(String(op)); return Promise.resolve([]); } });
    // a structural client: domain APIs only, no fapLink
    const client = { agents, machines: {}, machine: () => ({}), terminals: {}, workspaces: {}, files: {}, usage: {} } as never;
    for (const tool of ["agents.list", "agents.read", "agents.harnesses"]) {
      await expect(invokeSurface(client, tool, tool === "agents.read" ? { threadId: "th-1" } : {}, { readOnly: true }))
        .rejects.toMatchObject({ kind: "unsupported", code: "read_link_required" });
    }
    expect(operateCalls).toEqual([]);
    // without read-only the ordinary agents API is used as before
    await invokeSurface(client, "agents.list", {});
    expect(operateCalls).toEqual(["list"]);
  });

  it("refuses remote machineId on FAP agents.* surface tools cleanly with unsupported OvisError", async () => {
    let socketOpens = 0;
    const transport: OvisTransport = {
      fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
      openSocket() {
        socketOpens += 1;
        return surfaceSocket();
      },
    };

    await using client = createOvisClient({ transport });
    await expect(invokeSurface(client, "agents.list", { machineId: "pc-2" })).rejects.toMatchObject({
      kind: "unsupported",
      code: "remote_fap_unsupported",
    });
    await expect(invokeSurface(client, "agents.list", { machineId: "pc-2" }, { readOnly: true })).rejects.toMatchObject({
      kind: "unsupported",
      code: "remote_fap_unsupported",
    });
    expect(socketOpens).toBe(0);
  });

  it("aligns all agents.* surface schemas and wire params with upstream FAP ops", async () => {
    const calls: { op: string; params: Record<string, unknown> }[] = [];
    const transport: OvisTransport = {
      fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
      openSocket() {
        return surfaceSocket((op, params) => calls.push({ op, params }));
      },
    };

    await using client = createOvisClient({ transport });

    // Schema assertions for the 9+ fixed ops
    expect(getSurfaceEntry("agents.models")?.inputSchema.required).toEqual(["harness"]);
    expect(getSurfaceEntry("agents.sessions")?.inputSchema.required).toEqual(["harness"]);
    expect(getSurfaceEntry("agents.set_reasoning")?.inputSchema.required).toEqual(["threadId", "level"]);
    expect(getSurfaceEntry("agents.config_set")?.inputSchema.required).toEqual(["threadId", "config_id", "value"]);
    expect(getSurfaceEntry("agents.cancel_entity")?.inputSchema.required).toEqual(["threadId", "entityId", "entity"]);
    expect(getSurfaceEntry("agents.retract")?.inputSchema.required).toEqual(["threadId", "turn_id"]);
    expect("permission_preset" in (getSurfaceEntry("agents.create")?.inputSchema.properties ?? {})).toBe(true);
    expect("preset" in (getSurfaceEntry("agents.create")?.inputSchema.properties ?? {})).toBe(false);

    // Reject old/invalid field names & missing required fields via invokeSurface
    await expect(invokeSurface(client, "agents.models", {})).rejects.toMatchObject({ kind: "usage", code: "missing_argument" });
    await expect(invokeSurface(client, "agents.sessions", {})).rejects.toMatchObject({ kind: "usage", code: "missing_argument" });
    await expect(invokeSurface(client, "agents.set_reasoning", { threadId: "th-1", reasoning: "high" })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.config_set", { threadId: "th-1", config: { a: 1 } })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.list", { all: true })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.read", { threadId: "th-1", tail: 5 })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.set_model", { threadId: "th-1", model: "m", reasoning: "high" })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.send", { threadId: "th-1", message: "hi", steer: true })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });
    await expect(invokeSurface(client, "agents.create", { preset: "auto" })).rejects.toMatchObject({
      kind: "usage",
      code: "unknown_option",
    });

    // Dispatch all aligned agents.* FAP ops and assert exact wire params
    await invokeSurface(client, "agents.harnesses", { account: true });
    await invokeSurface(client, "agents.models", { harness: "codex", refresh: true });
    await invokeSurface(client, "agents.list", { all_scope: true, state: ["running"] });
    await invokeSurface(client, "agents.create", {
      harness: "codex",
      cwd: "/repo",
      permission_preset: "read-only",
      reasoning: "high",
      requests: "wait",
    });
    await invokeSurface(client, "agents.read", {
      threadId: "th-9",
      cursor: "cur-1",
      max_bytes: 4096,
      wait_ms: 200,
      limit: 10,
      view: "messages",
    });
    await invokeSurface(client, "agents.send", {
      threadId: "th-9",
      message: "ping",
      delivery: "follow_up",
      expected_turn_id: "turn-1",
      idempotency_key: "k-1",
    });
    await invokeSurface(client, "agents.set_model", {
      threadId: "th-9",
      model: "gpt-5",
      provider: "openai",
      idempotency_key: "k-2",
    });
    await invokeSurface(client, "agents.set_reasoning", {
      threadId: "th-9",
      level: "high",
      scope: "session",
      idempotency_key: "k-3",
    });
    await invokeSurface(client, "agents.config_set", {
      threadId: "th-9",
      config_id: "sandbox",
      value: true,
    });
    await invokeSurface(client, "agents.config_set", {
      threadId: "th-9",
      config_id: "sandbox",
      value: null,
    });
    await invokeSurface(client, "agents.sessions", {
      harness: "codex",
      cwd: "/repo",
      cursor: "pg-1",
      surface: "app-server",
    });
    await invokeSurface(client, "agents.cancel_entity", {
      threadId: "th-9",
      entityId: "tc-1",
      entity: "tool_call",
    });
    await invokeSurface(client, "agents.answer_request", {
      threadId: "th-9",
      requestId: "req-1",
      option_id: "allow_once",
      comment: "looks good",
    });

    expect(calls).toEqual([
      { op: "harnesses", params: { account: true } },
      { op: "models", params: { harness: "codex", refresh: true } },
      { op: "thread_list", params: { all_scope: true, state: ["running"] } },
      {
        op: "thread_create",
        params: { harness: "codex", cwd: "/repo", permission_preset: "read-only", reasoning: "high", requests: "wait" },
      },
      {
        op: "thread_read",
        params: { thread: "th-9", cursor: "cur-1", max_bytes: 4096, wait_ms: 200, limit: 10, view: "messages" },
      },
      {
        op: "thread_send",
        params: { thread: "th-9", message: "ping", delivery: "follow_up", expected_turn_id: "turn-1", idempotency_key: "k-1" },
      },
      {
        op: "thread_set_model",
        params: { thread: "th-9", idempotency_key: "k-2", model: "gpt-5", provider: "openai" },
      },
      {
        op: "thread_set_reasoning",
        params: { thread: "th-9", idempotency_key: "k-3", level: "high", scope: "session" },
      },
      { op: "thread_config_set", params: { thread: "th-9", config_id: "sandbox", value: true } },
      { op: "thread_config_set", params: { thread: "th-9", config_id: "sandbox", value: null } },
      { op: "sessions", params: { harness: "codex", cwd: "/repo", cursor: "pg-1", surface: "app-server" } },
      { op: "entity_cancel", params: { thread: "th-9", entity: "tool_call", entity_id: "tc-1" } },
      { op: "request_answer", params: { thread: "th-9", request_id: "req-1", option_id: "allow_once", comment: "looks good" } },
    ]);
  });
});
