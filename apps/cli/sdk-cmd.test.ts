import { describe, expect, it } from "bun:test";
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
import {
  OVIS_SDK_SURFACE,
  createOvisClient,
  type OvisClient,
  type OvisClientHttpOptions,
  type OvisWebSocketLike,
} from "../../packages/sdk/index.ts";
import { mcpHelp } from "./mcp-server.ts";
import { parseCommand } from "./plugin-cli.ts";
import { DEFAULT_OVIS_URL, resolveOvisConnection, runSdkCommand, sdkHelp, type SdkCommandDeps } from "./sdk-cmd.ts";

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

interface CapturedRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCaptured(
  argv: readonly string[],
  options: Pick<SdkCommandDeps, "env" | "createClient" | "ownHost"> = {},
): Promise<CapturedRun> {
  let stdout = "";
  let stderr = "";
  const code = await runSdkCommand(argv, {
    ...options,
    env: options.env ?? {},
    stdout: (chunk) => { stdout += chunk; },
    stderr: (chunk) => { stderr += chunk; },
  });
  return { code, stdout, stderr };
}

function makeFakeFetchClient(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  onClose?: () => void,
  onOptions?: (opts: OvisClientHttpOptions) => void,
): (opts: OvisClientHttpOptions) => OvisClient {
  return (opts: OvisClientHttpOptions) => {
    onOptions?.(opts);
    const client = createOvisClient({
      ...opts,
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
  };
}

describe("resolveOvisConnection", () => {
  it("falls back to loopback default URL and no auth when env and flags are empty", () => {
    expect(DEFAULT_OVIS_URL).toBe(`http://127.0.0.1:${DEFAULT_PORT}`);
    expect(DEFAULT_OVIS_URL).toBe("http://127.0.0.1:7317");
    expect(resolveOvisConnection({}, {})).toEqual({ url: DEFAULT_OVIS_URL });
  });

  it("reads OVIS_URL, OVIS_TOKEN, and OVIS_DEVICE_TOKEN from env with OVIS_TOKEN taking precedence", () => {
    expect(
      resolveOvisConnection({}, {
        OVIS_URL: "http://127.0.0.1:4190",
        OVIS_TOKEN: "env-bearer",
        OVIS_DEVICE_TOKEN: "env-device",
      }),
    ).toEqual({
      url: "http://127.0.0.1:4190",
      token: "env-bearer",
    });

    expect(
      resolveOvisConnection({}, {
        OVIS_DEVICE_TOKEN: "env-device",
      }),
    ).toEqual({
      url: DEFAULT_OVIS_URL,
      deviceToken: "env-device",
    });
  });

  it("prefers explicit flags over env variables", () => {
    expect(
      resolveOvisConnection(
        { url: "https://ovis.local:8443", tokenEnv: "CUSTOM_TOK" },
        { OVIS_URL: "http://127.0.0.1:9999", OVIS_TOKEN: "ignored", CUSTOM_TOK: "flag-bearer" },
      ),
    ).toEqual({
      url: "https://ovis.local:8443",
      token: "flag-bearer",
    });
  });

  it("does not inherit ambient tokens when --url changes origin, unless explicit credentials are passed", () => {
    // Different origin than OVIS_URL -> drops ambient OVIS_TOKEN & OVIS_DEVICE_TOKEN.
    expect(
      resolveOvisConnection(
        { url: "https://other.example:8443" },
        { OVIS_URL: "http://127.0.0.1:4190", OVIS_TOKEN: "ambient-tok", OVIS_DEVICE_TOKEN: "ambient-dev" },
      ),
    ).toEqual({ url: "https://other.example:8443" });

    // Different origin than default loopback when OVIS_URL is unset -> also drops ambient tokens.
    expect(
      resolveOvisConnection(
        { url: "https://other.example:8443" },
        { OVIS_TOKEN: "ambient-tok" },
      ),
    ).toEqual({ url: "https://other.example:8443" });

    // Same origin as OVIS_URL -> retains ambient token.
    expect(
      resolveOvisConnection(
        { url: "http://127.0.0.1:4190/extra" },
        { OVIS_URL: "http://127.0.0.1:4190", OVIS_TOKEN: "ambient-tok" },
      ),
    ).toEqual({ url: "http://127.0.0.1:4190/extra", token: "ambient-tok" });
  });

  it("refuses a blank --url rather than falling back to the ambient host and its token", () => {
    for (const url of ["", "   "]) {
      expect(() => resolveOvisConnection({ url }, { OVIS_URL: "http://127.0.0.1:4190", OVIS_TOKEN: "ambient-tok" })).toThrow(/--url must not be empty/);
    }
  });

  it("rejects missing --token-env variables and conflicting auth flags", () => {
    expect(() => resolveOvisConnection({ tokenEnv: "MISSING_VAR" }, {})).toThrow(/unset or empty/);
    expect(() => resolveOvisConnection({ token: "a", tokenEnv: "B" }, { B: "b" })).toThrow(/at most one/);
    expect(() => resolveOvisConnection({ token: "a", deviceToken: "d" }, {})).toThrow(/at most one/);
  });
});

describe("ovis sdk CLI", () => {
  it("asks the command's own Ovis only where neither --url nor OVIS_URL names a host", async () => {
    const urls: string[] = [];
    const snapshot = { snapshot: { protocol: 22, version: "1", workspaces: [], tabs: [], panes: [], agents: [], layouts: [] } };
    const createClient = makeFakeFetchClient(() => Response.json(snapshot), undefined, (opts) => { urls.push(opts.url); });
    let asked = 0;
    // a settings file that cannot be read
    const unreadable = async () => { asked += 1; throw new Error("EACCES: permission denied"); };
    const named = [
      await runCaptured(["call", "workspaces.list", "--url", "http://127.0.0.1:4190"], { createClient, ownHost: unreadable }),
      await runCaptured(["call", "workspaces.list"], { env: { OVIS_URL: "http://127.0.0.1:4191" }, createClient, ownHost: unreadable }),
    ];
    expect(named.map((run) => run.code)).toEqual([0, 0]);
    expect(asked).toBe(0);
    const own = await runCaptured(["call", "workspaces.list"], { createClient, ownHost: async () => ({ origin: "http://127.0.0.1:4192", desktop: null }) });
    expect(own.code, own.stderr).toBe(0);
    expect(urls).toEqual(["http://127.0.0.1:4190", "http://127.0.0.1:4191", "http://127.0.0.1:4192"]);
    const closed = await runCaptured(["call", "workspaces.list"], { createClient, ownHost: async () => ({ origin: null, desktop: { record: "", identity: null } }) });
    expect(closed.code).toBe(1);
    expect(JSON.parse(closed.stderr).error.code).toBe("host_not_running");
  });

  it("prints help for top-level and subcommands", async () => {
    const root = await runCaptured(["--help"]);
    expect(root.code).toBe(0);
    expect(root.stdout).toContain("Usage: ovis sdk <command>");
    expect(root.stdout).toContain("OVIS_URL");

    const listHelp = await runCaptured(["list", "--help"]);
    expect(listHelp.code).toBe(0);
    expect(listHelp.stdout).toContain("ovis sdk list [--read-only] [--json]");

    const callHelp = await runCaptured(["call", "--help"]);
    expect(callHelp.code).toBe(0);
    expect(callHelp.stdout).toContain("--read-only");
  });

  it("handles help and invalid inspection arguments in the order they appear", async () => {
    for (const command of ["list", "describe"]) {
      expect((await runCaptured([command, "-h", "--bad"])).code).toBe(0);
      for (const flag of ["--bad", "--json=false", "--"]) {
        const { stderr, code } = await runCaptured([command, flag, "--help"]);
        expect(code).not.toBe(0);
        expect(JSON.parse(stderr).error.code).toBe("unknown_option");
      }
    }
    const extra = await runCaptured(["describe", "terminals.read", "--json", "extra"]);
    expect(JSON.parse(extra.stderr).error.code).toBe("unexpected_argument");
  });

  it("serves the six bundled workspace guides without opening a connection or reading a caller's path", async () => {
    const topics = ["sdk", "agents", "machines", "orchestration", "browser", "recovery"];
    const help = await runCaptured(["guide"]);
    for (const topic of topics) {
      expect(help.stdout).toContain(topic);
      const result = await runCaptured(["guide", topic]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("# ");
    }
    const missing = await runCaptured(["guide", "../README.md"]);
    expect(JSON.parse(missing.stderr).error.code).toBe("unknown_guide");
  });

  it("lists all tools and filters read-only tools in table and JSON formats", async () => {
    const allJson = await runCaptured(["list", "--json"]);
    expect(allJson.code).toBe(0);
    const parsedAll = JSON.parse(allJson.stdout) as Array<{ name: string; access: string }>;
    expect(parsedAll.length).toBe(OVIS_SDK_SURFACE.length);
    for (const name of ["files.stat", "files.read", "files.text", "sessions.prompt", "sessions.answer"]) {
      expect(parsedAll.some((entry) => entry.name === name)).toBe(true);
    }
    expect(parsedAll.some((entry) => entry.name === "files.diff")).toBe(false);

    const readJson = await runCaptured(["list", "--read-only", "--json"]);
    expect(readJson.code).toBe(0);
    const parsedRead = JSON.parse(readJson.stdout) as Array<{ name: string; access: string }>;
    expect(parsedRead.map((entry) => entry.name).sort()).toEqual(EXPECTED_PASSIVE_READ_ONLY_TOOLS);
    expect(parsedRead.every((entry) => entry.access === "read")).toBe(true);

    const table = await runCaptured(["list", "--read-only"]);
    expect(table.code).toBe(0);
    expect(table.stdout).toContain("machines.list");
    expect(table.stdout).toContain("terminals.list");
    expect(table.stdout).toContain("workspaces.list");
    expect(table.stdout).not.toContain("terminals.send");
    expect(table.stdout).not.toContain("usage.quotas");
    expect(table.stdout).not.toContain("files.read");
    expect(table.stdout).not.toContain("files.stat");
    expect(table.stdout).not.toContain("files.text");
  });

  it("describes an existing tool and reports structured OvisError for unknown tools", async () => {
    const desc = await runCaptured(["describe", "terminals.read"]);
    expect(desc.code).toBe(0);
    expect(desc.stdout).toContain("Name:        terminals.read");
    expect(desc.stdout).toContain("Read-only:   true");
    expect(desc.stdout).toContain('"paneId"');

    const descPassive = await runCaptured(["describe", "terminals.list"]);
    expect(descPassive.code).toBe(0);
    expect(descPassive.stdout).toContain("Read-only:   true");

    const descWithheld = await runCaptured(["describe", "usage.quotas"]);
    expect(descWithheld.code).toBe(0);
    expect(descWithheld.stdout).toContain("Read-only:   false");

    const descFileRead = await runCaptured(["describe", "files.read"]);
    expect(descFileRead.code).toBe(0);
    expect(descFileRead.stdout).toContain("Name:        files.read");
    expect(descFileRead.stdout).toContain("Read-only:   false");
    expect(descFileRead.stdout).toContain('"maxBytes"');

    const descFileStat = await runCaptured(["describe", "files.stat"]);
    expect(descFileStat.code).toBe(0);
    expect(descFileStat.stdout).toContain("Read-only:   false");

    const descFileText = await runCaptured(["describe", "files.text"]);
    expect(descFileText.code).toBe(0);
    expect(descFileText.stdout).toContain("Read-only:   false");

    const descJson = await runCaptured(["describe", "terminals.send", "--json"]);
    expect(descJson.code).toBe(0);
    const entry = JSON.parse(descJson.stdout) as { name: string; access: string };
    expect(entry.name).toBe("terminals.send");
    expect(entry.access).toBe("write");

    const unknown = await runCaptured(["describe", "does.not_exist"]);
    expect(unknown.code).toBe(1);
    const err = JSON.parse(unknown.stderr) as { error: { kind: string; code: string } };
    expect(err.error.kind).toBe("not_found");
    expect(err.error.code).toBe("unknown_tool");
  });

  it("calls tools with --input JSON and --key value flags, forwarding auth headers and closing client", async () => {
    let closed = 0;
    const captured: { url: string; auth: string | null; body: string } = { url: "", auth: null, body: "" };

    const createClient = makeFakeFetchClient(
      async (url, init) => {
        captured.url = url;
        captured.auth = new Headers(init?.headers).get("authorization");
        captured.body = typeof init?.body === "string" ? init.body : "";
        if (url.includes("/api/machines")) {
          return Response.json({ machines: [{ id: "local", name: "dev-box" }] });
        }
        return Response.json({ ok: true, paneId: "w1:p1", text: "hello" });
      },
      () => { closed++; },
    );

    const readResult = await runCaptured(
      [
        "call",
        "machines.list",
        "--url",
        "http://127.0.0.1:4190",
        "--token-env",
        "MY_OVIS_TOKEN",
        "--compact",
        "--verify-source-boot",
        "pc-1",
      ],
      { env: { MY_OVIS_TOKEN: "secret-123" }, createClient },
    );
    expect(readResult.code).toBe(0);
    expect(closed).toBe(1);
    expect(captured.auth).toBe("Bearer secret-123");
    expect(captured.url).toContain("http://127.0.0.1:4190/api/machines");
    expect(new URL(captured.url).searchParams.get("compact_agents")).toBe("1");
    expect(captured.url).toContain("verify_source_boot=pc-1");
    expect(JSON.parse(readResult.stdout)).toEqual({ machines: [{ id: "local", name: "dev-box" }] });

    const writeResult = await runCaptured(
      [
        "call",
        "terminals.send",
        "--input",
        '{"paneId":"w1:p1","text":"ls -la","expect":"MISSING_PROMPT"}',
        "--force",
        "--device-token",
        "dev-tok-9",
      ],
      { createClient },
    );
    expect(writeResult.code).toBe(0);
    expect(closed).toBe(2);
    expect(captured.auth).toBe("Device dev-tok-9");
    expect(captured.url).toContain("/api/pane/input");
    expect(JSON.parse(captured.body)).toEqual({ pane_id: "w1:p1", text: "ls -la" });
  });

  it("exposes native task and machine commands with typed flags and no FAP connection", async () => {
    const calls: { path: string; input?: unknown }[] = [];
    const createClient = makeFakeFetchClient((url, init) => {
      const path = new URL(url).pathname + new URL(url).search;
      calls.push({ path, ...(typeof init?.body === "string" && { input: JSON.parse(init.body) }) });
      return Response.json({ id: "x", state: "opening" });
    });
    const start = { from: "w:p", key: "test", agent: "agy", prompt: "check" };
    expect((await runCaptured(["call", "tasks.start", "--input", JSON.stringify(start)], { createClient })).code).toBe(0);
    const assign = { ...start, key: "reuse", to: "w:q", target: { machineId: "local", paneId: "w:q", binding: "current" } };
    expect((await runCaptured(["call", "tasks.assign", "--input", JSON.stringify(assign)], { createClient })).code).toBe(0);
    expect((await runCaptured(["call", "tasks.wait", "--id", "x", "--wait-ms", "1200"], { createClient })).code).toBe(0);
    expect((await runCaptured(["call", "machines.exec", "--machine-id", "builder", "--cwd", "/app", "--argv", '["git","status"]'], { createClient })).code).toBe(0);
    expect(calls).toEqual([
      { path: "/api/native-tasks/start", input: start },
      { path: "/api/native-tasks/assign", input: { ...assign, target: "current" } },
      { path: "/api/native-tasks?id=x&wait_ms=1200" },
      { path: "/api/machines/builder/commands/exec", input: { cwd: "/app", argv: ["git", "status"] } },
    ]);
  });

  it("requires the background command, surface and permission and routes FAP interrupts separately", async () => {
    const calls: { path: string; body: unknown }[] = [];
    const createClient = makeFakeFetchClient((url, init) => {
      calls.push({ path: new URL(url).pathname, body: JSON.parse(typeof init?.body === "string" ? init.body : "") });
      return Response.json({ id: "task", backend: "fap", state: "opening" });
    });
    const parentId = crypto.randomUUID();
    const input = { from: "w:p", agent: "agy-acp", key: "review", prompt: "check", parentId };
    const flags = ["--input", JSON.stringify(input), "--surface", "acp-v1", "--permission", "read-only"];
    expect((await runCaptured(["call", "tasks.background", "--input", JSON.stringify(input)], { createClient })).code).not.toBe(0);
    expect((await runCaptured(["call", "tasks.background", ...flags, "--read-only"], { createClient })).code).not.toBe(0);
    expect((await runCaptured(["call", "tasks.start", ...flags], { createClient })).code).not.toBe(0);
    expect((await runCaptured(["call", "tasks.background", ...flags], { createClient })).code).toBe(0);
    expect((await runCaptured(["call", "tasks.interrupt", "--id", "task", "--by", "w:p"], { createClient })).code).toBe(0);
    expect((await runCaptured(["call", "tasks.release", "--id", "task", "--by", "w:p", "--read-only"], { createClient })).code).not.toBe(0);
    expect((await runCaptured(["call", "tasks.release", "--id", "task", "--by", "w:p"], { createClient })).code).toBe(0);
    expect(calls).toEqual([
      { path: "/api/native-tasks/background", body: { ...input, backend: "fap", surface: "acp-v1", permission: "read-only" } },
      { path: "/api/native-tasks/cancel", body: { id: "task", by: "w:p", backend: "fap" } },
      { path: "/api/native-tasks/release", body: { id: "task", by: "w:p", backend: "fap" } },
    ]);
  });

  it("reads a remote native session page with CLI flags in read-only mode", async () => {
    const page = { source: "codex-transcript", turns: [], cursor: "older" };
    const requests: URL[] = [];
    const createClient = makeFakeFetchClient((url) => {
      requests.push(new URL(url));
      return Response.json(page);
    });
    const read = await runCaptured([
      "call", "sessions.read", "--read-only", "--machine-id", "pc2", "--pane-id", "w1:p2",
      "--prompts", "3", "--before", "page+2", "--since", "page+1",
    ], { createClient });
    expect(read.code).toBe(0);
    expect(JSON.parse(read.stdout)).toEqual(page);
    expect(requests.map((url) => url.pathname)).toEqual(["/api/machines/pc2/pane/conversation"]);
    expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
      pane_id: "w1:p2", prompts: "3", before: "page+2", since: "page+1",
    });
  });

  it("passes prompt answers and model bindings to the selected PC and refuses a stale send locally", async () => {
    const requests: unknown[] = [];
    const createClient = makeFakeFetchClient((url, init) => {
      requests.push({ path: new URL(url).pathname, method: init?.method, body: JSON.parse(typeof init?.body === "string" ? init.body : "") });
      return Response.json({ ok: true });
    });
    const pane = ["--machine-id", "pc2", "--pane-id", "w1:p2"];
    const answer = { prompt_id: "card", option_index: 1 };
    const reply = await runCaptured(["call", "sessions.answer", ...pane, "--answer", JSON.stringify(answer)], { createClient });
    expect(reply.code).toBe(0);
    expect(JSON.parse(reply.stdout)).toEqual({ ok: true });
    const model = await runCaptured(["call", "sessions.set_model", ...pane, "--model", "small", "--binding", "choice"], { createClient });
    expect(model.code).toBe(0);
    const target = { machineId: "pc1", paneId: "w1:p2", binding: "selection" };
    const stale = await runCaptured(["call", "sessions.send", ...pane, "--message", "hi", "--target", JSON.stringify(target)], { createClient });
    expect(JSON.parse(stale.stderr)).toMatchObject({ error: { code: "pending_target_changed" } });
    expect(requests).toEqual([
      { path: "/api/machines/pc2/pane/prompt/answer", method: "POST", body: { pane_id: "w1:p2", ...answer } },
      { path: "/api/machines/pc2/pane/model", method: "POST", body: { pane_id: "w1:p2", model: "small", binding: "choice" } },
    ]);
  });

  it("coerces integer and array flags and rejects invalid arguments", async () => {
    let seenUrl = "";
    let seenBody = "";
    const createClient = makeFakeFetchClient(async (url, init) => {
      seenUrl = url;
      seenBody = typeof init?.body === "string" ? init.body : "";
      return Response.json({ ok: true });
    });

    const readPane = await runCaptured(
      ["call", "terminals.read", "--pane-id", "w1:p2", "--lines", "40", "--source=recent"],
      { createClient },
    );
    expect(readPane.code).toBe(0);
    expect(seenUrl).toContain("lines=40");
    expect(seenUrl).toContain("source=recent");

    const sendKeys = await runCaptured(
      ["call", "terminals.keys", "--paneId", "w1:p2", "--keys", "enter,ctrl+c"],
      { createClient },
    );
    expect(sendKeys.code).toBe(0);
    expect(JSON.parse(seenBody)).toMatchObject({ pane_id: "w1:p2", keys: ["enter", "ctrl+c"] });

    const badInt = await runCaptured(["call", "terminals.read", "--paneId", "w1:p2", "--lines", "not-a-number"], { createClient });
    expect(badInt.code).toBe(2);
    expect((JSON.parse(badInt.stderr) as { error: { kind: string } }).error.kind).toBe("usage");
  });

  it("enforces --read-only (passing fapMode: read) without calling the host and still closes client", async () => {
    let fetched = 0;
    let closed = 0;
    let seenOpts: OvisClientHttpOptions | undefined;
    const createClient = makeFakeFetchClient(
      () => {
        fetched++;
        return Response.json({ ok: true });
      },
      () => { closed++; },
      (opts) => { seenOpts = opts; },
    );

    const blocked = await runCaptured(
      ["call", "terminals.send", "--paneId", "w1:p1", "--text", "rm -rf /", "--read-only"],
      { createClient },
    );
    expect(blocked.code).toBe(1);
    expect(fetched).toBe(0);
    expect(closed).toBe(1);
    expect(seenOpts?.fapMode).toBe("read");
    const err = JSON.parse(blocked.stderr) as { error: { kind: string; code: string } };
    expect(err.error.kind).toBe("forbidden");
    expect(err.error.code).toBe("read_only");

    const fileReadBlocked = await runCaptured(
      ["call", "files.read", "--path", "/repo/a.ts", "--read-only"],
      { createClient },
    );
    expect(fileReadBlocked.code).toBe(1);
    expect(fetched).toBe(0);
    expect(closed).toBe(2);
    expect(JSON.parse(fileReadBlocked.stderr)).toMatchObject({ error: { kind: "forbidden", code: "read_only" } });
  });

  it("rejects flag swallowing, conflicting --read-only switches, prototype pollution, and secret leaks in errors", async () => {
    let clientCreated = 0;
    let capturedBody = "";
    const createClient = makeFakeFetchClient((_url, init) => {
      clientCreated += 1;
      capturedBody = typeof init?.body === "string" ? init.body : "";
      return new Response(
        JSON.stringify({
          error: {
            code: "host_boom",
            message: "SENTINEL_CLI_HTTP_MSG",
            nested: { token: "SENTINEL_CLI_NESTED_TOK" },
          },
        }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    });

    // Missing value followed by --read-only MUST fail before creating client!
    const swallowed = await runCaptured(
      ["call", "terminals.send", "--paneId", "w1:p1", "--text", "--read-only"],
      { createClient },
    );
    expect(swallowed.code).toBe(2);
    expect(clientCreated).toBe(0);

    // Conflicting read-only switches MUST fail before creating client!
    for (const badArgs of [
      ["call", "terminals.send", "--read-only", "--read-only=false", "--paneId", "p1", "--text", "hi"],
      ["call", "terminals.send", "--read-only", "--no-read-only", "--paneId", "p1", "--text", "hi"],
      ["call", "terminals.send", "--no-read-only", "--read-only", "--paneId", "p1", "--text", "hi"],
    ]) {
      const res = await runCaptured(badArgs, { createClient });
      expect(res.code).toBe(2);
      expect(clientCreated).toBe(0);
      expect(res.stderr).toContain("conflicting_read_only");
    }

    // Inline --flag=--value works for literal flag-shaped values!
    const inlineOk = await runCaptured(
      ["call", "terminals.send", "--paneId", "w1:p1", "--text=--read-only"],
      { createClient },
    );
    // Handler returned 500 -> exit 1, and upstream secrets MUST NOT appear in stderr!
    expect(inlineOk.code).toBe(1);
    expect(JSON.parse(capturedBody)).toEqual({ pane_id: "w1:p1", text: "--read-only" });
    expect(inlineOk.stderr).not.toContain("SENTINEL_CLI_HTTP_MSG");
    expect(inlineOk.stderr).not.toContain("SENTINEL_CLI_NESTED_TOK");

    // Prototype pollution via --input JSON does not pollute Object.prototype and is rejected as unknown_option.
    const protoAttempt = await runCaptured(
      ["call", "machines.list", "--input", '{"__proto__":{"polluted":true}}'],
      { createClient },
    );
    expect(protoAttempt.code).toBe(2);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(protoAttempt.stderr).toContain("unknown_option");

    // Invalid URL with credentials does NOT leak credentials to stderr.
    const badUrl = await runCaptured([
      "call",
      "machines.list",
      "--url",
      "http://user:SENTINEL_BAD_URL_SECRET@bad host/?tok=SENTINEL_Q",
    ]);
    expect(badUrl.code).toBe(2);
    expect(badUrl.stderr).not.toContain("SENTINEL_BAD_URL_SECRET");
    expect(badUrl.stderr).not.toContain("SENTINEL_Q");
  });

  it("dispatches through apps/cli/main.ts for sdk list and mcp --help", async () => {
    const sdkProc = Bun.spawn([process.execPath, "apps/cli/main.ts", "sdk", "list", "--read-only", "--json"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [sdkExit, sdkOut] = await Promise.all([sdkProc.exited, new Response(sdkProc.stdout).text()]);
    expect(sdkExit).toBe(0);
    const tools = JSON.parse(sdkOut) as Array<{ name: string; access: string }>;
    expect(tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_PASSIVE_READ_ONLY_TOOLS);
    expect(tools.every((tool) => tool.access === "read")).toBe(true);

    const mcpProc = Bun.spawn([process.execPath, "apps/cli/main.ts", "mcp", "--help"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [mcpExit, mcpOut] = await Promise.all([mcpProc.exited, new Response(mcpProc.stdout).text()]);
    expect(mcpExit).toBe(0);
    expect(mcpOut).toContain("Usage: ovis mcp");
    expect(mcpOut).toContain("--token-env");
  });

  it("delegates ovis sdk --help and ovis mcp --help in plugin-cli to full sdkHelp() and mcpHelp()", () => {
    const ctx = { tui: true };
    expect(parseCommand(["sdk", "--help"], ctx)).toEqual({ kind: "help", text: sdkHelp() });
    expect(parseCommand(["sdk", "-h"], ctx)).toEqual({ kind: "help", text: sdkHelp() });
    expect(parseCommand(["help", "sdk"], ctx)).toEqual({ kind: "help", text: sdkHelp() });
    expect(parseCommand(["mcp", "--help"], ctx)).toEqual({ kind: "help", text: mcpHelp() });
    expect(parseCommand(["mcp", "-h"], ctx)).toEqual({ kind: "help", text: mcpHelp() });
    expect(parseCommand(["help", "mcp"], ctx)).toEqual({ kind: "help", text: mcpHelp() });
    expect(sdkHelp()).toContain(DEFAULT_OVIS_URL);
    expect(sdkHelp("call")).toContain(DEFAULT_OVIS_URL);
    expect(mcpHelp()).toContain(DEFAULT_OVIS_URL);
  });
});
