import { describe, expect, it } from "bun:test";
import {
  OVIS_SDK_SURFACE,
  createOvisClient,
  filterSurfaceEntries,
  type OvisClient,
  type OvisClientHttpOptions,
  type OvisWebSocketLike,
} from "../../packages/sdk/index.ts";

const EXPECTED_PASSIVE_READ_ONLY_TOOLS = [
  "agents.harnesses",
  "agents.list",
  "agents.read",
  "browser.list",
  "browser.state",
  "files.search_conversation",
  "machines.list",
  "sessions.list",
  "sessions.read",
  "sessions.self",
  "terminals.list",
  "terminals.read",
  "workspaces.list",
  "workspaces.worktrees_list",
];

/** Drive-only file tools exposed in driving mode and withheld in --read-only mode. */
const HOST_FILE_TOOLS = ["files.stat", "files.read", "files.text"];
const UNEXPOSED_FILE_TOOLS = ["files.diff"];
import {
  LOOPBACK_HOST,
  MCP_SERVER_NAME,
  createMcpHandler,
  isAllowedLoopbackHost,
  isLoopbackOrigin,
  mcpCaller,
  parseMcpArgs,
  runMcpCommand,
  serveMcpStdio,
  startMcpHttpServer,
  timingSafeBearerMatch,
  type JsonRpcErrorResponse,
  type JsonRpcSuccessResponse,
  type McpCommandDeps,
  type McpHttpServer,
} from "./mcp-server.ts";

function makeFakeClient(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  onClose?: () => void,
): OvisClient {
  const client = createOvisClient({
    url: "http://127.0.0.1:17421",
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return handler(url, init);
    }) as typeof fetch,
    WebSocketImpl: class FakeWs {
      readonly CONNECTING = 0 as const;
      readonly OPEN = 1 as const;
      readonly CLOSING = 2 as const;
      readonly CLOSED = 3 as const;
      readyState = 3;
      onopen = null;
      onmessage = null;
      onclose = null;
      onerror = null;
      send(): void {}
      close(): void {}
    } as unknown as new (url: string, options?: unknown) => OvisWebSocketLike,
  });
  const originalClose = client.close.bind(client);
  return {
    ...client,
    async close() {
      onClose?.();
      await originalClose();
    },
  };
}

describe("MCP security primitives & arg validation", () => {
  it("allows only 127.0.0.1 as HTTP bind host", () => {
    expect(isAllowedLoopbackHost("127.0.0.1")).toBe(true);
    expect(isAllowedLoopbackHost("0.0.0.0")).toBe(false);
    expect(isAllowedLoopbackHost("::")).toBe(false);
    expect(isAllowedLoopbackHost("localhost")).toBe(false);
    expect(isAllowedLoopbackHost("192.168.1.5")).toBe(false);
  });

  it("validates loopback Origin headers strictly", () => {
    expect(isLoopbackOrigin("http://127.0.0.1:3000")).toBe(true);
    expect(isLoopbackOrigin("https://localhost:5173")).toBe(true);
    expect(isLoopbackOrigin("http://[::1]:8080")).toBe(true);

    expect(isLoopbackOrigin("https://evil.example")).toBe(false);
    expect(isLoopbackOrigin("http://127.0.0.1.evil.example")).toBe(false);
    expect(isLoopbackOrigin("http://localhost.attacker.test")).toBe(false);
    expect(isLoopbackOrigin("null")).toBe(false);
    expect(isLoopbackOrigin("file:///etc/passwd")).toBe(false);
    expect(isLoopbackOrigin("http://user:pass@127.0.0.1:3000")).toBe(false);
  });

  it("verifies Bearer tokens in constant time", () => {
    expect(timingSafeBearerMatch("Bearer super-secret", "super-secret")).toBe(true);
    expect(timingSafeBearerMatch("bearer super-secret", "super-secret")).toBe(true);
    expect(timingSafeBearerMatch("Bearer wrong", "super-secret")).toBe(false);
    expect(timingSafeBearerMatch("Bearer super-secret-longer", "super-secret")).toBe(false);
    expect(timingSafeBearerMatch("Basic c3VwZXI=", "super-secret")).toBe(false);
    expect(timingSafeBearerMatch(null, "super-secret")).toBe(false);
    expect(timingSafeBearerMatch("Bearer ", "super-secret")).toBe(false);
  });

  it("refuses --http without --token-env, empty env var, missing --port, or non-loopback --host", () => {
    expect(() => parseMcpArgs(["--http", "--port", "0"], {})).toThrow(/--token-env/);
    expect(() => parseMcpArgs(["--http", "--port", "0", "--token-env", "MCP_TOKEN"], {})).toThrow(/unset or empty/);
    expect(() => parseMcpArgs(["--http", "--port", "0", "--token-env", "MCP_TOKEN"], { MCP_TOKEN: "   " })).toThrow(/unset or empty/);
    expect(() => parseMcpArgs(["--http", "--token-env", "MCP_TOKEN"], { MCP_TOKEN: "ok" })).toThrow(/--port/);
    expect(() =>
      parseMcpArgs(["--http", "--port", "0", "--host", "0.0.0.0", "--token-env", "MCP_TOKEN"], { MCP_TOKEN: "ok" }),
    ).toThrow(/non-loopback/);
    expect(() => parseMcpArgs(["--stdio", "--http", "--port", "0", "--token-env", "MCP_TOKEN"], { MCP_TOKEN: "ok" })).toThrow(/at most one/);

    const ok = parseMcpArgs(
      ["--http", "--port", "0", "--token-env", "MCP_TOKEN", "--read-only", "--only", "agents.*,terminals.read"],
      { MCP_TOKEN: "secret-token", OVIS_URL: "http://127.0.0.1:4190" },
    );
    expect(ok.mode).toBe("http");
    expect(ok.host).toBe(LOOPBACK_HOST);
    expect(ok.port).toBe(0);
    expect(ok.httpToken).toBe("secret-token");
    expect(ok.connection.url).toBe("http://127.0.0.1:4190");
    expect(ok.filter).toEqual({ readOnly: true, only: ["agents.*", "terminals.read"] });
  });

  it("takes --flag=value as well as --flag value, and names the first unknown word or misused flag", () => {
    const inline = parseMcpArgs(
      ["--http", "--port=0", "--token-env=MCP_TOKEN", "--host=127.0.0.1", "--only=sessions.*", "--exclude=sessions.prompt", "--url=http://127.0.0.1:4190"],
      { MCP_TOKEN: "secret-token" },
    );
    expect(inline).toMatchObject({ mode: "http", host: LOOPBACK_HOST, port: 0, httpToken: "secret-token", filter: { readOnly: false, only: ["sessions.*"], exclude: ["sessions.prompt"] } });
    expect(inline.connection.url).toBe("http://127.0.0.1:4190");
    // `=` passes a flag-shaped value; --only and --exclude add up
    expect(parseMcpArgs(["--only=--odd", "--only", "a,b"], {}).filter).toEqual({ readOnly: false, only: ["--odd", "a", "b"] });

    const unknown: [string[], string][] = [
      [["--bogus"], "--bogus"],
      [["--only=a", "--bogus=1"], "--bogus=1"],
      [["--stdio", "stray"], "stray"],
      [["-hx"], "-hx"],
      [["--", "--stdio"], "--"],
      [["--codex-statusline"], "--codex-statusline"],
    ];
    for (const [argv, word] of unknown) expect(() => parseMcpArgs(argv, {})).toThrow(`Unknown argument "${word}" for ovis mcp.`);
    expect(() => parseMcpArgs(["--stdio=1"], {})).toThrow("--stdio does not take a value.");
    expect(() => parseMcpArgs(["--no-read-only="], {})).toThrow("--no-read-only does not take a value.");
    expect(() => parseMcpArgs(["--read-only=maybe"], {})).toThrow('--read-only expects a boolean value or no value, got "maybe".');
    expect(() => parseMcpArgs(["--url"], {})).toThrow("Flag --url requires a value.");
    expect(() => parseMcpArgs(["--url", "--stdio"], {})).toThrow('Flag --url requires a value (got option "--stdio"). Use --url=--stdio for a literal flag-shaped value.');
    expect(() => parseMcpArgs(["--only="], {})).toThrow("--only requires at least one non-empty tool name or prefix pattern.");
  });

  it("rejects missing option values before --read-only and conflicting read-only flags before creating a client", async () => {
    // Missing value followed by recognized option MUST fail rather than swallowing --read-only!
    expect(() => parseMcpArgs(["--exclude", "--read-only"], {})).toThrow(/requires a value/);
    expect(() => parseMcpArgs(["--only", "--read-only"], {})).toThrow(/requires a value/);
    expect(() => parseMcpArgs(["--url", "--read-only"], {})).toThrow(/requires a value/);

    // Monotonic read-only: reject conflicting switches in either order.
    expect(() => parseMcpArgs(["--read-only", "--no-read-only"], {})).toThrow(/Conflicting read-only/);
    expect(() => parseMcpArgs(["--read-only", "--read-only=false"], {})).toThrow(/Conflicting read-only/);
    expect(() => parseMcpArgs(["--no-read-only", "--read-only"], {})).toThrow(/Conflicting read-only/);
    expect(() => parseMcpArgs(["--read-only=false", "--read-only"], {})).toThrow(/Conflicting read-only/);

    // Explicit --url overriding OVIS_URL origin does NOT inherit ambient OVIS_TOKEN / OVIS_DEVICE_TOKEN.
    const overridden = parseMcpArgs(
      ["--url", "https://other.example:8443"],
      { OVIS_URL: "http://127.0.0.1:4190", OVIS_TOKEN: "ambient-secret", OVIS_DEVICE_TOKEN: "ambient-dev" },
    );
    expect(overridden.connection).toEqual({ url: "https://other.example:8443" });

    // Conflicting read-only flags fail in runMcpCommand BEFORE createClient is invoked.
    let clientCreated = false;
    let stderr = "";
    const exitCode = await runMcpCommand(["--exclude", "--read-only"], {
      stderr: (s) => { stderr += s; },
      createClient: () => {
        clientCreated = true;
        return makeFakeClient(() => Response.json({}));
      },
    });
    expect(exitCode).toBe(2);
    expect(clientCreated).toBe(false);
    expect(stderr).toContain("missing_argument");

    // --read-only passes fapMode: "read" to createClient.
    let seenClientOpts: OvisClientHttpOptions | undefined;
    async function* emptyStdin(): AsyncGenerator<string> {}
    const roExit = await runMcpCommand(["--stdio", "--read-only"], {
      stdin: emptyStdin(),
      createClient: (opts) => {
        seenClientOpts = opts;
        return makeFakeClient(() => Response.json({}));
      },
    });
    expect(roExit).toBe(0);
    expect(seenClientOpts?.fapMode).toBe("read");
  });

  it("asks the command's own Ovis only where neither --url nor OVIS_URL names a host", async () => {
    const urls: string[] = [];
    let asked = 0;
    async function* emptyStdin(): AsyncGenerator<string> {}
    const run = (argv: string[], ownHost: NonNullable<McpCommandDeps["ownHost"]>, env: Record<string, string> = {}) => runMcpCommand(argv, {
      env,
      stdin: emptyStdin(),
      ownHost,
      createClient: (opts) => {
        urls.push(opts.url);
        return makeFakeClient(() => Response.json({}));
      },
    });
    // a settings file that cannot be read
    const unreadable = async () => { asked += 1; throw new Error("EACCES: permission denied"); };
    expect(await run(["--url", "http://127.0.0.1:4190"], unreadable)).toBe(0);
    expect(await run([], unreadable, { OVIS_URL: "http://127.0.0.1:4191" })).toBe(0);
    expect(asked).toBe(0);
    expect(await run([], async () => ({ origin: "http://127.0.0.1:4192", desktop: null }))).toBe(0);
    expect(urls).toEqual(["http://127.0.0.1:4190", "http://127.0.0.1:4191", "http://127.0.0.1:4192"]);
  });
});

describe("MCP JSON-RPC 2.0 handler & surface filtering", () => {
  it("names its MCP client and the tool a call runs to the host, for its remote action log", async () => {
    const caller = mcpCaller();
    const sent: Headers[] = [];
    const client = createOvisClient({
      url: "http://127.0.0.1:17421", client: caller.current,
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        sent.push(new Headers(init?.headers));
        return Response.json({ machines: [] });
      }) as typeof fetch,
    });
    const handler = createMcpHandler({ client, caller });
    await handler.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", clientInfo: { name: "claude-code", version: "2" } } });
    await handler.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "machines.list", arguments: {} } });
    expect(sent.map((headers) => [headers.get("x-ovis-client"), headers.get("x-ovis-tool")])).toEqual([["mcp:claude-code", "machines.list"]]);
    expect(caller.current()).toEqual({ name: "mcp:claude-code", tool: undefined });
    caller.named("Visual Studio Code");
    expect(caller.current().name).toBe("mcp:Visual-Studio-Code");
    caller.named("evil\"name\n");
    expect(caller.current().name).toBe("mcp:Visual-Studio-Code");
    await client.close();
  });

  it("only offers machine execution when specifically granted, and never for read-only clients", () => {
    const client = makeFakeClient(() => Response.json({}));
    for (const only of [[], ["*"], ["machines.*"], ["machines.exec"]]) {
      expect(createMcpHandler({ client, only }).tools.some(tool => tool.name === "machines.exec")).toBe(only.includes("machines.exec"));
    }
    expect(createMcpHandler({ client, only: ["machines.exec", "tasks.*"], readOnly: true }).tools).toEqual([]);
    expect(createMcpHandler({ client, only: ["jobs.*"] }).tools).toEqual([]);
    expect(createMcpHandler({ client, only: ["tasks.*"] }).tools.some(tool => tool.name === "tasks.assign")).toBe(false);
    expect(createMcpHandler({ client, only: ["tasks.assign"] }).tools.map(tool => tool.name)).toEqual(["tasks.assign"]);
    expect(createMcpHandler({ client, only: ["tasks.assign"], readOnly: true }).tools).toEqual([]);
    expect(createMcpHandler({ client, only: ["sessions.*"] }).tools.some(tool => tool.name === "sessions.spawn")).toBe(false);
    expect(createMcpHandler({ client, only: ["jobs.wait"] }).tools.map(tool => tool.name)).toEqual(["jobs.wait"]);
    expect(createMcpHandler({ client, only: ["jobs.start", "jobs.read"], readOnly: true }).tools).toEqual([]);
  });

  it("keeps each background task write behind an exact MCP grant at discovery and call time", async () => {
    const calls: string[] = [];
    const client = makeFakeClient(url => {
      calls.push(new URL(url).pathname);
      return Response.json({ id: "task", backend: "fap" });
    });
    const start = { from: "A", key: "run", agent: "codex", prompt: "review", surface: "exec", permission: "read-only" };
    const stop = { id: "task", by: "A" };
    for (const [name, input] of [["tasks.background", start], ["tasks.interrupt", stop], ["tasks.release", stop]] as const) {
      const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } };
      for (const options of [{ only: ["tasks.*"] }, { only: ["*"] }, { only: [name], readOnly: true }, { only: [name], exclude: ["tasks.*"] }]) {
        const handler = createMcpHandler({ client, ...options });
        expect(handler.tools.map(tool => tool.name)).not.toContain(name);
        expect(await handler.handleMessage(call)).toMatchObject({ result: { isError: true } });
      }
      const handler = createMcpHandler({ client, only: [name] });
      expect(handler.tools.map(tool => tool.name)).toEqual([name]);
      await handler.handleMessage(call);
    }
    const native = createMcpHandler({ client, only: ["tasks.start", "tasks.cancel"] });
    for (const [name, input] of [["tasks.start", start], ["tasks.cancel", stop]] as const) {
      expect(await native.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { ...input, backend: "fap" } },
      })).toMatchObject({ result: { isError: true } });
    }
    expect(calls).toEqual(["/api/native-tasks/background", "/api/native-tasks/cancel", "/api/native-tasks/release"]);
  });

  it("handles initialize, notifications/initialized, ping, tools/list, and tools/call", async () => {
    const client = makeFakeClient((url) => {
      if (url.includes("/api/machines")) {
        return Response.json({ machines: [{ id: "local", name: "home-server" }] });
      }
      return Response.json({ ok: true });
    });
    const handler = createMcpHandler({ client });

    const init = (await handler.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", clientInfo: { name: "test", version: "1.0" } },
    })) as JsonRpcSuccessResponse;
    expect(init.id).toBe(1);
    expect(init.result).toMatchObject({
      protocolVersion: "2025-03-26",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: MCP_SERVER_NAME },
    });

    const notif = await handler.handleMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notif).toBeNull();

    const ping = (await handler.handleMessage({ jsonrpc: "2.0", id: "p1", method: "ping" })) as JsonRpcSuccessResponse;
    expect(ping).toEqual({ jsonrpc: "2.0", id: "p1", result: {} });

    const list = (await handler.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as JsonRpcSuccessResponse;
    const listedTools = (list.result as { tools: Array<{ name: string; description: string; inputSchema: unknown }> }).tools;
    expect(listedTools.map((t) => t.name)).toEqual(OVIS_SDK_SURFACE.map((e) => e.name)
      .filter(name => !["sessions.prompt", "sessions.answer", "machines.exec", "sessions.spawn", "tasks.assign", "tasks.artifact", "tasks.background", "tasks.interrupt", "tasks.release"].includes(name) && !name.startsWith("jobs.")));
    for (const present of HOST_FILE_TOOLS) {
      expect(listedTools.some((t) => t.name === present)).toBe(true);
    }
    for (const absent of UNEXPOSED_FILE_TOOLS) {
      expect(listedTools.some((t) => t.name === absent)).toBe(false);
    }

    // files.diff is not on the surface: calling it is refused as unknown.
    const diffBlocked = (await handler.handleMessage({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name: "files.diff", arguments: { paneId: "w1:p1" } },
    })) as JsonRpcSuccessResponse;
    const diffBlockedRes = diffBlocked.result as { isError: boolean; content: Array<{ text: string }> };
    expect(diffBlockedRes.isError).toBe(true);
    expect((JSON.parse(diffBlockedRes.content[0]!.text) as { error: { code: string } }).error.code).toBe("unknown_tool");

    const call = (await handler.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "machines.list", arguments: { compact: true } },
    })) as JsonRpcSuccessResponse;
    const content = (call.result as { content: Array<{ type: string; text: string }>; isError?: boolean }).content;
    expect(JSON.parse(content[0]!.text)).toEqual({ machines: [{ id: "local", name: "home-server" }] });

    const unknownMethod = (await handler.handleMessage({ jsonrpc: "2.0", id: 4, method: "bogus/method" })) as JsonRpcErrorResponse;
    expect(unknownMethod.error.code).toBe(-32601);

    const parseError = (await handler.handleRawJson("{not-json")) as JsonRpcErrorResponse;
    expect(parseError.error.code).toBe(-32700);

    await client.close();
  });

  it("exposes native session tools separately from FAP and filters them before dispatch", async () => {
    const requests: unknown[] = [];
    const changed = { via: "codex", current: { model: "m1", effort: "high" }, models: [], efforts: [], applied: true };
    await using client = makeFakeClient((url, init) => {
      requests.push({ path: new URL(url).pathname, method: init?.method, body: JSON.parse(typeof init?.body === "string" ? init.body : "") });
      return Response.json(changed);
    });
    const options = { client, only: ["sessions.*", "sessions.prompt", "sessions.answer"] };
    const watch = createMcpHandler({ ...options, readOnly: true });
    expect(watch.tools.map((tool) => tool.name)).toEqual(["sessions.self", "sessions.list", "sessions.read"]);
    const call = {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "sessions.set_reasoning", arguments: { machineId: "pc2", paneId: "w1:p2", effort: "high", binding: "picker" } },
    };
    const blocked = (await watch.handleMessage(call)) as JsonRpcSuccessResponse;
    const refusal = blocked.result as { isError: boolean; content: Array<{ text: string }> };
    expect(refusal.isError).toBe(true);
    expect(JSON.parse(refusal.content[0]!.text)).toMatchObject({ error: { code: "read_only" } });
    expect(requests).toEqual([]);

    const drive = createMcpHandler(options);
    expect(drive.tools.map(tool => tool.name)).toContain("sessions.prompt");
    expect(drive.tools.map(tool => tool.name)).toContain("sessions.answer");
    const response = (await drive.handleMessage(call)) as JsonRpcSuccessResponse;
    const result = response.result as { content: Array<{ text: string }> };
    expect(JSON.parse(result.content[0]!.text)).toEqual(changed);
    const answer = { prompt_id: "card", option_indices: [0, 2] };
    const reply = await drive.handleMessage({
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "sessions.answer", arguments: { machineId: "pc2", paneId: "w1:p2", answer } },
    }) as JsonRpcSuccessResponse;
    expect(reply.result).toMatchObject({ content: [{ type: "text", text: JSON.stringify({ ok: true }) }] });
    expect(requests).toEqual([
      { path: "/api/machines/pc2/pane/model", method: "POST", body: { pane_id: "w1:p2", effort: "high", binding: "picker" } },
      { path: "/api/machines/pc2/pane/prompt/answer", method: "POST", body: { pane_id: "w1:p2", ...answer } },
    ]);
  });

  it("requires exact MCP grants to discover or call each prompt tool", async () => {
    let calls = 0;
    await using client = makeFakeClient(() => { calls++; return Response.json({}); });
    for (const only of [[], ["*"], ["sessions"], ["sessions.*"], ["sessions.a*"], ["sessions.prompt"]]) {
      const handler = createMcpHandler({ client, only });
      const names = handler.tools.map(tool => tool.name);
      expect(names.includes("sessions.prompt")).toBe(only.includes("sessions.prompt"));
      expect(names).not.toContain("sessions.answer");
      const reply = await handler.handleMessage({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "sessions.answer", arguments: { paneId: "p", answer: { prompt_id: "question", option_index: 0 } } },
      }) as JsonRpcSuccessResponse;
      const result = reply.result as { isError: boolean; content: Array<{ text: string }> };
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({ error: { code: "tool_filtered" } });
    }
    expect(createMcpHandler({ client, only: ["sessions.answer"], exclude: ["sessions.*"] }).tools).toEqual([]);
    expect(calls).toBe(0);
  });

  it("enforces --read-only, --only, and --exclude in both tools/list and tools/call", async () => {
    let hostCalls = 0;
    const client = makeFakeClient(() => {
      hostCalls++;
      return Response.json({ ok: true });
    });

    const readOnlyHandler = createMcpHandler({ client, readOnly: true });
    expect(readOnlyHandler.tools.map((t) => t.name).sort()).toEqual(EXPECTED_PASSIVE_READ_ONLY_TOOLS);
    expect(readOnlyHandler.tools.some((tool) => tool.name === "terminals.send")).toBe(false);
    expect(readOnlyHandler.tools.some((tool) => tool.name === "terminals.list")).toBe(true);
    expect(readOnlyHandler.tools.some((tool) => tool.name === "workspaces.list")).toBe(true);
    expect(readOnlyHandler.tools.some((tool) => tool.name === "usage.quotas")).toBe(false);
    for (const fileTool of HOST_FILE_TOOLS) {
      expect(readOnlyHandler.tools.some((tool) => tool.name === fileTool)).toBe(false);
    }

    // --only cannot bring back drive-only file reads in --read-only mode, while driving mode allows them (never files.diff).
    expect(createMcpHandler({ client, readOnly: true, only: ["files.read"] }).tools).toEqual([]);
    expect(createMcpHandler({ client, only: ["files.read"] }).tools.map((t) => t.name)).toEqual(["files.read"]);
    expect(createMcpHandler({ client, only: ["files.diff"] }).tools).toEqual([]);

    const fileReadBlocked = (await readOnlyHandler.handleMessage({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "files.read", arguments: { path: "/etc/passwd" } },
    })) as JsonRpcSuccessResponse;
    const fileReadBlockedRes = fileReadBlocked.result as { isError: boolean; content: Array<{ text: string }> };
    expect(fileReadBlockedRes.isError).toBe(true);
    expect((JSON.parse(fileReadBlockedRes.content[0]!.text) as { error: { code: string } }).error.code).toBe("read_only");
    expect(hostCalls).toBe(0);

    const writeBlocked = (await readOnlyHandler.handleMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "terminals.send", arguments: { paneId: "w1:p1", text: "echo hi" } },
    })) as JsonRpcSuccessResponse;
    const writeBlockedRes = writeBlocked.result as { isError: boolean; content: Array<{ text: string }> };
    expect(writeBlockedRes.isError).toBe(true);
    expect((JSON.parse(writeBlockedRes.content[0]!.text) as { error: { code: string } }).error.code).toBe("read_only");
    expect(hostCalls).toBe(0);

    // machines.list verifySourceBoot is also blocked in read-only mode with zero host calls.
    const verifyBlocked = (await readOnlyHandler.handleMessage({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "machines.list", arguments: { verifySourceBoot: "pc-1" } },
    })) as JsonRpcSuccessResponse;
    const verifyRes = verifyBlocked.result as { isError: boolean; content: Array<{ text: string }> };
    expect(verifyRes.isError).toBe(true);
    expect((JSON.parse(verifyRes.content[0]!.text) as { error: { code: string } }).error.code).toBe("read_only");
    expect(hostCalls).toBe(0);

    const filteredEntries = filterSurfaceEntries({
      only: ["agents.*", "terminals.read"],
      exclude: ["agents.close", "agents.send"],
    });
    expect(filteredEntries.some((e) => e.name === "agents.list")).toBe(true);
    expect(filteredEntries.some((e) => e.name === "terminals.read")).toBe(true);
    expect(filteredEntries.some((e) => e.name === "agents.close")).toBe(false);
    expect(filteredEntries.some((e) => e.name === "terminals.send")).toBe(false);
    expect(filteredEntries.some((e) => e.name === "machines.list")).toBe(false);

    const filteredHandler = createMcpHandler({
      client,
      only: ["terminals.*"],
      exclude: ["terminals.close"],
    });
    const blockedByFilter = (await filteredHandler.handleMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "terminals.close", arguments: { paneId: "w1:p1" } },
    })) as JsonRpcSuccessResponse;
    const filterRes = blockedByFilter.result as { isError: boolean; content: Array<{ text: string }> };
    expect(filterRes.isError).toBe(true);
    expect((JSON.parse(filterRes.content[0]!.text) as { error: { code: string } }).error.code).toBe("tool_filtered");
    expect(hostCalls).toBe(0);

    await client.close();
  });

  it("sanitizes upstream HTTP error bodies and nested diagnostic secrets before returning MCP tool errors", async () => {
    const client = makeFakeClient((url) => {
      if (url.includes("/api/machines")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "upstream_fail",
              message: "SENTINEL_MCP_UPSTREAM_MSG",
              hint: "SENTINEL_MCP_UPSTREAM_HINT",
              nested: { authorization: "Bearer SENTINEL_MCP_NESTED_SECRET" },
            },
          }),
          { status: 502, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Raw text leaking SENTINEL_MCP_TEXT_SECRET", { status: 500, headers: { "content-type": "text/plain" } });
    });

    const handler = createMcpHandler({ client, readOnly: true });
    const res1 = (await handler.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "machines.list", arguments: {} },
    })) as JsonRpcSuccessResponse;
    const text1 = (res1.result as { isError: boolean; content: Array<{ text: string }> }).content[0]!.text;
    expect(text1).not.toContain("SENTINEL_MCP_UPSTREAM_MSG");
    expect(text1).not.toContain("SENTINEL_MCP_UPSTREAM_HINT");
    expect(text1).not.toContain("SENTINEL_MCP_NESTED_SECRET");
    // a code the host protocol does not define is reported by status, never passed through
    expect(JSON.parse(text1)).toMatchObject({ error: { kind: "unreachable", code: "http_502", status: 502 } });

    const res2 = (await handler.handleMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "terminals.read", arguments: { paneId: "p1" } },
    })) as JsonRpcSuccessResponse;
    const text2 = (res2.result as { isError: boolean; content: Array<{ text: string }> }).content[0]!.text;
    expect(text2).not.toContain("SENTINEL_MCP_TEXT_SECRET");
    expect(JSON.parse(text2)).toMatchObject({ error: { kind: "internal", code: "http_500", status: 500 } });

    await client.close();
  });
});

describe("MCP --stdio transport", () => {
  it("processes chunked newline-delimited JSON-RPC messages and closes client on EOF", async () => {
    let closed = 0;
    const client = makeFakeClient(
      () => Response.json({ machines: [{ id: "local" }] }),
      () => { closed++; },
    );
    const handler = createMcpHandler({ client, readOnly: true });

    const encoder = new TextEncoder();
    async function* chunks(): AsyncGenerator<Uint8Array> {
      const msg1 = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      const notif = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
      const msg2 = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" });
      const msg3 = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "machines.list", arguments: {} } });
      // Split across chunk boundaries intentionally
      yield encoder.encode(msg1.slice(0, 12));
      yield encoder.encode(`${msg1.slice(12)}\n${notif}\n${msg2}\n`);
      yield encoder.encode(`${msg3}\n`);
    }

    const lines: string[] = [];
    const handle = serveMcpStdio(handler, {
      input: chunks(),
      output: (line) => { lines.push(line); },
      onClose: () => client.close(),
    });
    await handle.done;

    expect(closed).toBe(1);
    expect(lines.length).toBe(3); // notification produced no response
    const responses = lines.map((line) => JSON.parse(line) as JsonRpcSuccessResponse);
    expect(responses.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(responses[1]!.result).toEqual({});
    const content = (responses[2]!.result as { content: Array<{ text: string }> }).content;
    expect(JSON.parse(content[0]!.text)).toEqual({ machines: [{ id: "local" }] });
  });

  it("aborts immediately on oversized unterminated stdio frames without buffering subsequent chunks", async () => {
    let yieldedChunks = 0;
    let closed = 0;
    const client = makeFakeClient(
      () => Response.json({}),
      () => { closed++; },
    );
    const handler = createMcpHandler({ client, readOnly: true });
    const encoder = new TextEncoder();

    async function* hugeUnterminated(): AsyncGenerator<Uint8Array> {
      for (let i = 0; i < 100; i += 1) {
        yieldedChunks += 1;
        yield encoder.encode("x".repeat(40));
      }
    }

    const outputs: string[] = [];
    const handle = serveMcpStdio(handler, {
      input: hugeUnterminated(),
      output: (line) => { outputs.push(line); },
      maxFrameBytes: 64,
      onClose: () => client.close(),
    });
    await handle.done;

    expect(closed).toBe(1);
    expect(yieldedChunks).toBeLessThanOrEqual(2);
    expect(outputs.length).toBe(1);
    const errFrame = JSON.parse(outputs[0]!) as JsonRpcErrorResponse;
    expect(errFrame.error.code).toBe(-32600);
    expect(errFrame.error.message).toContain("exceeds");
  });
});

describe("MCP --http transport security invariants", () => {
  it("refuses non-loopback host in startMcpHttpServer", () => {
    const client = makeFakeClient(() => Response.json({}));
    const handler = createMcpHandler({ client });
    expect(() =>
      startMcpHttpServer(handler, { port: 0, host: "0.0.0.0", token: "secret" }),
    ).toThrow(/non-loopback/);
  });

  it("enforces Bearer auth (401), loopback Origin (403), RPC handling, and clean close()", async () => {
    let closed = 0;
    const client = makeFakeClient(
      (url) => {
        if (url.includes("/api/machines")) return Response.json({ machines: [{ id: "local" }] });
        return Response.json({ ok: true });
      },
      () => { closed++; },
    );
    const handler = createMcpHandler({ client, readOnly: true });
    const server = startMcpHttpServer(handler, {
      port: 0,
      token: "test-mcp-secret",
      onClose: () => client.close(),
    });

    try {
      expect(server.host).toBe("127.0.0.1");
      expect(server.port).toBeGreaterThan(0);

      // 1. Missing Authorization -> 401
      const noAuth = await fetch(server.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(noAuth.status).toBe(401);
      expect(noAuth.headers.get("www-authenticate")).toContain("Bearer");

      // 2. Wrong Bearer token -> 401
      const wrongAuth = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer wrong-token",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(wrongAuth.status).toBe(401);

      // 3. Non-loopback Origin (even with valid Bearer token) -> 403
      const evilOrigin = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-mcp-secret",
          origin: "https://evil.example",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(evilOrigin.status).toBe(403);

      // 4. Spoofed prefix Origin -> 403
      const spoofOrigin = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-mcp-secret",
          origin: "http://127.0.0.1.attacker.example",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(spoofOrigin.status).toBe(403);

      // 5. Loopback Origin + valid Bearer -> 200
      const loopbackOk = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-mcp-secret",
          origin: "http://localhost:5173",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      expect(loopbackOk.status).toBe(200);
      const listBody = (await loopbackOk.json()) as JsonRpcSuccessResponse;
      const tools = (listBody.result as { tools: Array<{ name: string }> }).tools;
      expect(tools.map((t) => t.name).sort()).toEqual(EXPECTED_PASSIVE_READ_ONLY_TOOLS);

      // 6. Notification -> 202
      const notifRes = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-mcp-secret",
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      expect(notifRes.status).toBe(202);

      // 7. Write tool refused in read-only mode
      const callWrite = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-mcp-secret",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "terminals.send", arguments: { paneId: "w1:p1", text: "nope" } },
        }),
      });
      expect(callWrite.status).toBe(200);
      const writeBody = (await callWrite.json()) as JsonRpcSuccessResponse;
      expect((writeBody.result as { isError: boolean }).isError).toBe(true);

      // 8. GET -> 405, wrong path -> 404
      const getRes = await fetch(server.url, {
        method: "GET",
        headers: { authorization: "Bearer test-mcp-secret" },
      });
      expect(getRes.status).toBe(405);

      const wrongPath = await fetch(`http://127.0.0.1:${server.port}/nope`, {
        method: "POST",
        headers: { authorization: "Bearer test-mcp-secret" },
        body: "{}",
      });
      expect(wrongPath.status).toBe(404);
    } finally {
      await server.close();
      await server.close(); // idempotent
    }
    expect(closed).toBe(1);
  });

  it("rejects oversized HTTP bodies streamed without Content-Length with 413", async () => {
    const client = makeFakeClient(() => Response.json({}));
    const handler = createMcpHandler({ client, readOnly: true });
    const server = startMcpHttpServer(handler, {
      port: 0,
      token: "stream-secret",
      maxBodyBytes: 64,
      onClose: () => client.close(),
    });
    try {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('{"jsonrpc":"2.0","id":1,"method":"ping","pad":"'));
          controller.enqueue(encoder.encode(`${"a".repeat(200)}"}`));
          controller.close();
        },
      });
      const res = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer stream-secret",
        },
        body,
      });
      expect(res.status).toBe(413);
    } finally {
      await server.close();
    }
  });

  it("runMcpCommand --http starts cleanly and exits on AbortSignal", async () => {
    const abort = new AbortController();
    let readyServer: McpHttpServer | undefined;
    let readyResolve!: () => void;
    const readyPromise = new Promise<void>((resolve) => { readyResolve = resolve; });

    let stderr = "";
    const runPromise = runMcpCommand(
      ["--http", "--port", "0", "--token-env", "MCP_SECRET", "--only", "machines.list"],
      {
        env: { MCP_SECRET: "tok-xyz" },
        stderr: (chunk) => { stderr += chunk; },
        signal: abort.signal,
        createClient: (_opts: OvisClientHttpOptions) => makeFakeClient(() => Response.json({ machines: [] })),
        onHttpReady: (srv) => {
          readyServer = srv;
          readyResolve();
        },
      },
    );

    await readyPromise;
    expect(readyServer).toBeDefined();
    expect(stderr).toContain("loopback only");

    const res = await fetch(readyServer!.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer tok-xyz",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as JsonRpcSuccessResponse;
    expect((body.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(["machines.list"]);

    abort.abort();
    expect(await runPromise).toBe(0);
  });
});
