import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect as tcpConnect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PI_ASK_EVENTS, type PiAskBridgeState, type PiBridgeCommands, type PiBridgeModelReply, type PiBridgeModelState, type PiBridgeWindowsEndpoint } from "../../../packages/protocol/pi-ask-bridge.ts";
import { fetchPiBridge, ownSocket } from "../agents/pi/pi.ts";
import { createPiAskBridge, piAgentDir, type PiAskBridge, type PiEventBus, type PiModelHost } from "./pi-ask.ts";
import fixture from "../fixtures/pi-ask-user-1.2.0-bridge.json";
import { piModelControl } from "../pane-models/pi-model.ts";
import { handlePaneModelRequest } from "../panes/pane-model.ts";

const posix = process.platform !== "win32";
const roots: string[] = [];
const bridges: PiAskBridge[] = [];
afterEach(async () => {
  for (const bridge of bridges.splice(0)) await bridge.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** pi's event bus (core/event-bus.js): a node EventEmitter behind on/emit. */
function bus(): PiEventBus & { emitted: { channel: string; data: unknown }[] } {
  const emitter = new EventEmitter();
  const emitted: { channel: string; data: unknown }[] = [];
  return {
    emitted,
    emit: (channel, data) => { emitted.push({ channel, data }); emitter.emit(channel, data); },
    on: (channel, handler) => { emitter.on(channel, handler); return () => emitter.off(channel, handler); },
  };
}

function socketPath(): string {
  // short: a unix socket path must fit in about 100 bytes
  const root = mkdtempSync(join(tmpdir(), "pab-"));
  roots.push(root);
  return join(root, "ask", "4242.sock");
}

const ui = (file = "/sessions/one.jsonl", branch: () => unknown = () => []) => ({ hasUI: true, sessionManager: { getSessionFile: () => file, getBranch: branch } });
const started = { version: 1, flowId: "tool:call-1", toolCallId: "call-1", source: "tool", title: "Pick", questions: [{ id: "q", prompt: "Which?", options: [{ value: "a", label: "A" }] }], createdAt: 1 };

async function state(path: string): Promise<PiAskBridgeState> {
  return await (await fetchPiBridge(path, "/v1/state")).json() as PiAskBridgeState;
}

const openTool = () => [{ type: "message", id: "open", message: { role: "assistant", stopReason: "toolUse",
  content: [{ type: "toolCall", id: started.toolCallId, name: "ask_user" }] } }];

async function toolTarget(path: string) {
  const live = await (await fetchPiBridge(path, "/v1/state", { headers: { "x-ovis-branch": "1" } })).json() as PiAskBridgeState;
  if (!live.selection) throw new Error("missing tool selection");
  return { flowId: started.flowId, createdAt: started.createdAt, sessionFile: live.sessionFile, generation: live.selection.generation };
}

async function listed(path: string): Promise<PiBridgeCommands> {
  return await (await fetchPiBridge(path, "/v1/commands")).json() as PiBridgeCommands;
}

async function submit(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const response = await fetchPiBridge(path, "/v1/submit", { method: "POST", body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

describe("pi-ask bridge extension", () => {
  it("says a session is fresh only when its branch is readable and holds no entry", async () => {
    const path = socketPath();
    const bridge = createPiAskBridge({ events: bus(), socketPath: path, pid: 4242 });
    bridges.push(bridge);
    let branch: () => unknown = () => [];
    await bridge.start(ui("/sessions/new.jsonl", () => branch()));
    const branchState = async () => await (await fetchPiBridge(path, "/v1/state", { headers: { "x-ovis-branch": "1" } })).json() as PiAskBridgeState;
    const initial = await branchState();
    expect(initial).toMatchObject({ fresh: true, selection: null });
    expect(typeof initial.freshGeneration).toBe("string");
    // the entries Pi records as it starts are still fresh, in any number, with the same generation
    branch = () => [{ type: "model_change", id: "m", parentId: null }, { type: "thinking_level_change", id: "t", parentId: "m" }];
    expect(await branchState()).toMatchObject({ fresh: true, freshGeneration: initial.freshGeneration, selection: null });
    // appending the first message on that branch preserves the generation onto selection
    branch = () => [{ type: "model_change", id: "m", parentId: null }, { type: "thinking_level_change", id: "t", parentId: "m" }, { type: "message", id: "u", parentId: "t", message: { role: "user", content: [] } }];
    expect(await branchState()).toMatchObject({ selection: { generation: initial.freshGeneration, leaf: "u" } });
    // a /tree navigation (bridge.start) changes the fresh generation
    branch = () => [];
    await bridge.start(ui("/sessions/new.jsonl", () => branch()));
    const navigated = await branchState();
    expect(navigated).toMatchObject({ fresh: true, selection: null });
    expect(navigated.freshGeneration).not.toBe(initial.freshGeneration);
    // anything else, a message, an unreadable branch, a branch that is not a list: none is fresh
    for (const next of [() => [{ type: "model_change", id: "m", parentId: null }, { type: "label", id: "l", parentId: "m" }], () => [{ type: "message", id: "u", message: { role: "user", content: [] } }],
      () => { throw new Error("not bound"); }, () => undefined, () => "x"]) {
      branch = next;
      const seen = await branchState();
      expect(seen.fresh).toBeUndefined();
      expect(seen.freshGeneration).toBeUndefined();
    }
    // a caller that does not ask for the branch (the old request) sees no new field
    branch = () => [];
    const bare = await state(path);
    expect(bare).not.toHaveProperty("fresh");
    expect(bare).not.toHaveProperty("freshGeneration");
  });

  it("serves the open forms on a socket only the user can open", async () => {
    const events = bus();
    const path = socketPath();
    const bridge = createPiAskBridge({ events, socketPath: path, pid: 4242 });
    bridges.push(bridge);

    await bridge.start(ui());

    if (posix) {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
    }
    expect(await state(path)).toEqual({ version: 1, pid: 4242, sessionFile: "/sessions/one.jsonl", flows: [], openCalls: [] });
    events.emit(PI_ASK_EVENTS.started, started);
    const { version: _version, ...flow } = started;
    expect((await state(path)).flows).toEqual([flow]);
    events.emit(PI_ASK_EVENTS.completed, { version: 1, flowId: "tool:call-1", result: {}, source: "tool", completedAt: 2 });
    expect((await state(path)).flows).toEqual([]);
  });

  it("relays an answer as pi-ask's submit event and returns its submit-result", async () => {
    const events = bus();
    // pi-ask's runtime (remote-ask.ts): every submit is answered on submit-result with its requestId
    events.on(PI_ASK_EVENTS.submit, (data) => {
      const { requestId, flowId } = data as { requestId: string; flowId: string };
      events.emit(PI_ASK_EVENTS.submitResult, { version: 1, requestId, flowId, ok: true });
    });
    const path = socketPath();
    const bridge = createPiAskBridge({ events, socketPath: path, pid: 4242 });
    bridges.push(bridge);
    await bridge.start(ui(undefined, openTool));
    events.emit(PI_ASK_EVENTS.started, started);
    const response = { kind: "answer", mode: "submit", answers: { q: { values: ["a"] } } };

    expect(await submit(path, { ...await toolTarget(path), response })).toEqual({ status: 200, body: { ok: true } });

    const sent = events.emitted.find((event) => event.channel === PI_ASK_EVENTS.submit)?.data as Record<string, unknown>;
    expect(sent).toMatchObject({ version: 1, flowId: "tool:call-1", response });
    expect(sent["requestId"]).toEqual(expect.stringMatching(/^herdr-web-ui-/));
  });

  it("passes pi-ask's refusal on and never submits to a form it was not told about", async () => {
    const events = bus();
    events.on(PI_ASK_EVENTS.submit, (data) => {
      const { requestId, flowId } = data as { requestId: string; flowId: string };
      events.emit(PI_ASK_EVENTS.submitResult, { version: 1, requestId, flowId, ok: false, error: "invalid_answer", message: "Unknown option value" });
    });
    const path = socketPath();
    const bridge = createPiAskBridge({ events, socketPath: path, pid: 4242 });
    bridges.push(bridge);
    await bridge.start(ui(undefined, openTool));

    expect((await submit(path, { ...await toolTarget(path), flowId: "tool:other", response: { kind: "cancel" } })).body).toMatchObject({ ok: false, error: "flow_not_found" });
    expect(events.emitted.some((event) => event.channel === PI_ASK_EVENTS.submit)).toBe(false);
    events.emit(PI_ASK_EVENTS.started, started);
    expect((await submit(path, { ...await toolTarget(path), response: { kind: "cancel" } })).body).toEqual({ ok: false, error: "invalid_answer", message: "Unknown option value" });
    expect((await submit(path, { response: {} })).status).toBe(400);
  });

  it("never hands an answer to a form reopened for the same call, or to another session", async () => {
    const events = bus();
    const path = socketPath();
    let file = "/sessions/one.jsonl";
    const bridge = createPiAskBridge({ events, socketPath: path, pid: 4242 });
    bridges.push(bridge);
    await bridge.start({ hasUI: true, sessionManager: { getSessionFile: () => file } });
    events.emit(PI_ASK_EVENTS.started, { ...started, createdAt: 2 });

    expect((await submit(path, { flowId: "tool:call-1", createdAt: 1, sessionFile: file, response: { kind: "cancel" } })).body).toMatchObject({ ok: false, error: "flow_not_found" });
    file = "/sessions/two.jsonl";
    expect((await submit(path, { flowId: "tool:call-1", createdAt: 2, sessionFile: "/sessions/one.jsonl", response: { kind: "cancel" } })).body).toMatchObject({ ok: false, error: "flow_not_found" });
    expect(events.emitted.some((event) => event.channel === PI_ASK_EVENTS.submit)).toBe(false);
  });

  it("forgets a form pi-ask says is gone, which it closed without a completed event", async () => {
    const events = bus();
    // pi-ask's runtime after its component was disposed: the flow is no longer active
    events.on(PI_ASK_EVENTS.submit, (data) => {
      const { requestId, flowId } = data as { requestId: string; flowId: string };
      events.emit(PI_ASK_EVENTS.submitResult, { version: 1, requestId, flowId, ok: false, error: "flow_not_found", message: "Ask flow is not active." });
    });
    const path = socketPath();
    const bridge = createPiAskBridge({ events, socketPath: path, pid: 4242 });
    bridges.push(bridge);
    await bridge.start(ui(undefined, openTool));
    events.emit(PI_ASK_EVENTS.started, started);

    expect((await submit(path, { ...await toolTarget(path), response: { kind: "cancel" } })).body).toMatchObject({ ok: false, error: "flow_not_found" });
    expect((await state(path)).flows).toEqual([]);
  });

  it("reports the ask_user calls open on pi's live branch, which a /tree move changes", async () => {
    const path = socketPath();
    const entries = fixture.transcript.slice(1);
    let leaf = 2;
    const bridge = createPiAskBridge({ events: bus(), socketPath: path, pid: 4242 });
    bridges.push(bridge);
    await bridge.start(ui("/sessions/one.jsonl", () => entries.slice(0, leaf + 1)));

    expect((await state(path)).openCalls).toEqual(["toolu_feat1202ask"]);
    leaf = entries.length - 1;
    expect((await state(path)).openCalls).toEqual([]);
    // back before the dismissal, as /tree does without writing to the file
    leaf = 2;
    expect((await state(path)).openCalls).toEqual(["toolu_feat1202ask"]);
  });

  it("says nothing of open calls when pi cannot tell its branch", async () => {
    const path = socketPath();
    const bridge = createPiAskBridge({ events: bus(), socketPath: path, pid: 4242 });
    bridges.push(bridge);
    await bridge.start(ui("/sessions/one.jsonl", () => { throw new Error("no branch"); }));
    expect((await state(path)).openCalls).toBeNull();
  });

  it("answers timeout when pi-ask never confirms", async () => {
    const events = bus();
    const path = socketPath();
    const bridge = createPiAskBridge({ events, socketPath: path, pid: 4242, submitTimeoutMs: 50 });
    bridges.push(bridge);
    await bridge.start(ui(undefined, openTool));
    events.emit(PI_ASK_EVENTS.started, started);

    expect(await submit(path, { ...await toolTarget(path), response: { kind: "cancel" } })).toEqual({ status: 504, body: { ok: false, error: "timeout", message: "pi-ask did not confirm the answer." } });
  });

  it("serves nothing without a UI, and removes its socket on shutdown", async () => {
    const headless = socketPath();
    const quiet = createPiAskBridge({ events: bus(), socketPath: headless, pid: 4242 });
    bridges.push(quiet);
    await quiet.start({ hasUI: false, sessionManager: { getSessionFile: () => "/x.jsonl" } });
    expect(existsSync(headless)).toBe(false);

    const path = socketPath();
    const bridge = createPiAskBridge({ events: bus(), socketPath: path, pid: 4242 });
    await bridge.start(ui());
    expect(existsSync(path)).toBe(true);
    await bridge.stop();
    expect(existsSync(path)).toBe(false);
  });

  it("serves authenticated loopback on Windows, allows long paths, enforces private ACLs, rejects unauthenticated requests, and cleans up only its own endpoint", async () => {
    const longRoot = mkdtempSync(join(tmpdir(), "pab-win-"));
    roots.push(longRoot);
    const icacls = join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32", "icacls.exe");
    if (!posix) {
      // widen the parent folder first: the bridge must strip inherited Everyone access on herdr-web-ui-ask
      expect(spawnSync(icacls, [longRoot, "/grant", "*S-1-1-0:(OI)(CI)(RX)"], { windowsHide: true, stdio: "ignore" }).status).toBe(0);
    }
    const windows = join(longRoot, "a".repeat(60), "b".repeat(60), "herdr-web-ui-ask", "4242.sock");
    const onWindows = createPiAskBridge({ events: bus(), socketPath: windows, pid: 4242, platform: "win32" });
    bridges.push(onWindows);
    await onWindows.start(ui());

    expect(existsSync(windows)).toBe(true);
    expect(ownSocket(windows, "win32")).toBe(true);
    const record = JSON.parse(readFileSync(windows, "utf8")) as PiBridgeWindowsEndpoint;
    expect(record.version).toBe(1);
    expect(record.pid).toBe(4242);
    expect(record.port).toBeGreaterThan(0);
    expect(record.token).toMatch(/^[0-9a-f]{64}$/);

    // unauthenticated or wrong-token loopback callers are refused
    const url = `http://127.0.0.1:${record.port}/v1/state`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { authorization: `Bearer ${"0".repeat(64)}` } })).status).toBe(401);
    const ok = await fetchPiBridge(windows, "/v1/state", {}, "win32");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ version: 1, pid: 4242, sessionFile: "/sessions/one.jsonl", flows: [], openCalls: [] });

    if (!posix) {
      // widening the endpoint file ACL to Everyone makes the host reject it fail-closed
      expect(spawnSync(icacls, [windows, "/grant", "*S-1-1-0:(R)"], { windowsHide: true, stdio: "ignore" }).status).toBe(0);
      expect(ownSocket(windows, "win32")).toBe(false);
      await expect(fetchPiBridge(windows, "/v1/state", {}, "win32")).rejects.toThrow("Untrusted or invalid pi bridge endpoint");
    }

    await onWindows.stop();
    expect(existsSync(windows)).toBe(false);

    // stopping does not delete an endpoint file replaced by a newer process
    const kept = createPiAskBridge({ events: bus(), socketPath: windows, pid: 4242, platform: "win32" });
    bridges.push(kept);
    await kept.start(ui());
    const replacement = `${JSON.stringify({ version: 1, pid: 4242, port: 12345, token: "f".repeat(64) })}\n`;
    writeFileSync(windows, replacement);
    await kept.stop();
    expect(readFileSync(windows, "utf8")).toBe(replacement);
  });

  it("bypasses HTTP_PROXY for Windows loopback bridge requests and keeps auth enforced while draining on stop()", async () => {
    const root = mkdtempSync(join(tmpdir(), "pab-proxy-"));
    roots.push(root);
    const windows = join(root, "herdr-web-ui-ask", "4242.sock");
    const bridge = createPiAskBridge({ events: bus(), socketPath: windows, pid: 4242, platform: "win32" });
    bridges.push(bridge);
    await bridge.start(ui());

    const proxied: string[] = [];
    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        proxied.push(`${request.url} auth=${request.headers.get("authorization") ?? ""}`);
        return new Response("from-proxy", { status: 200 });
      },
    });
    try {
      const piModule = join(import.meta.dir, "..", "agents", "pi", "pi.ts");
      const child = Bun.spawn([process.execPath, "-e", `
        import { fetchPiBridge } from ${JSON.stringify(piModule)};
        const res = await fetchPiBridge(${JSON.stringify(windows)}, "/v1/state", {}, "win32");
        console.log(JSON.stringify({ status: res.status, body: await res.json() }));
      `], {
        env: {
          ...process.env,
          HTTP_PROXY: proxy.url.origin,
          http_proxy: proxy.url.origin,
          HTTPS_PROXY: proxy.url.origin,
          https_proxy: proxy.url.origin,
          ALL_PROXY: proxy.url.origin,
          all_proxy: proxy.url.origin,
          NO_PROXY: "",
          no_proxy: "",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(code, stderr).toBe(0);
      expect(JSON.parse(stdout.trim())).toEqual({
        status: 200,
        body: { version: 1, pid: 4242, sessionFile: "/sessions/one.jsonl", flows: [], openCalls: [] },
      });
      expect(proxied).toEqual([]);
    } finally {
      await proxy.stop(true);
    }

    // an unauthenticated request still open while stop() drains is never served: Node's server (pi's)
    // finishes it with 401, Bun's resets the connection; either way it gets no state
    const record = JSON.parse(readFileSync(windows, "utf8")) as PiBridgeWindowsEndpoint;
    const stopping: Promise<void>[] = [];
    const rawResponse = await new Promise<string>((done) => {
      const chunks: Buffer[] = [];
      const socket = tcpConnect({ host: "127.0.0.1", port: record.port });
      socket.on("error", () => {});
      socket.on("data", (chunk) => chunks.push(chunk));
      socket.once("close", () => done(Buffer.concat(chunks).toString("utf8")));
      socket.once("connect", () => {
        socket.write("GET /v1/state HTTP/1.1\r\nHost: 127.0.0.1\r\n", () => {
          stopping.push(bridge.stop());
          socket.write("Connection: close\r\n\r\n");
        });
      });
    });
    expect(stopping).toHaveLength(1);
    await Promise.all(stopping);
    expect(rawResponse).not.toContain("sessionFile");
    if (rawResponse !== "") expect(rawResponse).toMatch(/^HTTP\/1\.1 401 /);
  });

  it("publishes nothing when pi shuts down while the bridge is still starting", async () => {
    for (const platform of ["win32", process.platform] as NodeJS.Platform[]) {
      const path = platform === "win32" ? join(mkdtempSync(join(tmpdir(), "pab-stop-")), "herdr-web-ui-ask", "4242.sock") : socketPath();
      if (platform === "win32") roots.push(dirname(dirname(path)));
      const bridge = createPiAskBridge({ events: bus(), socketPath: path, pid: 4242, platform });
      bridges.push(bridge);
      // session_start, then session_shutdown before the listener is up
      const starting = bridge.start(ui());
      await bridge.stop();
      // gone once the stop returns: pi may exit right after session_shutdown
      expect(existsSync(path)).toBe(false);
      await starting;
      expect(existsSync(path)).toBe(false);
      // a new session's start right behind the shutdown waits for the first start, then serves the new session
      const first = bridge.start(ui());
      await bridge.stop();
      await bridge.start(ui("/sessions/two.jsonl"));
      await first;
      expect((await (await fetchPiBridge(path, "/v1/state", {}, platform)).json() as PiAskBridgeState).sessionFile).toBe("/sessions/two.jsonl");
    }
  });

  it("lists the commands pi's extensions registered, from pi's own list, and none when pi cannot say (#1448)", async () => {
    const path = socketPath();
    const info = (scope: string, origin: string) => ({ path: "/x/index.ts", source: "local", scope, origin });
    // pi.getCommands() (pi 1.3.0 core/agent-session.ts): extension commands, then prompt templates, then skills
    let commands = (): unknown => [
      { name: "team", description: "Start specialist agents", source: "extension", sourceInfo: info("user", "top-level") },
      { name: "ponytail", source: "extension", sourceInfo: info("project", "package") },
      { name: "review", description: "Review the diff", source: "prompt", sourceInfo: info("user", "top-level") },
      { name: "skill:lint", description: "Lint", source: "skill", sourceInfo: info("user", "top-level") },
    ];
    const bridge = createPiAskBridge({ events: bus(), socketPath: path, pid: 4242, commands: () => commands() });
    bridges.push(bridge);
    await bridge.start(ui());

    expect(await listed(path)).toEqual({ version: 1, pid: 4242, commands: [
      { name: "team", description: "Start specialist agents", scope: "user", origin: "top-level" },
      { name: "ponytail", scope: "project", origin: "package" },
    ] });
    // the runtime pi has not bound yet, or one a /reload left behind, throws
    commands = () => { throw new Error("Extension runtime not initialized"); };
    expect((await listed(path)).commands).toBeNull();

    const older = socketPath();
    const bare = createPiAskBridge({ events: bus(), socketPath: older, pid: 4242 });
    bridges.push(bare);
    await bare.start(ui());
    expect((await listed(older)).commands).toBeNull();
  });

  describe("model routes", () => {
    const sonnet = { provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet", reasoning: true };
    const opus = { provider: "anthropic", id: "claude-opus", name: "Claude Opus", reasoning: true };
    const mini = { provider: "openai", id: "gpt-mini", name: "GPT Mini", reasoning: false };
    const local = { provider: "ollama", id: "org/qwen:7b", reasoning: false };

    /** pi's session, with ExtensionAPI's model calls behaving as pi 1.7.0's do. */
    function pi(scoped: unknown[], current: unknown, logins = new Set(["anthropic", "openai", "ollama"])) {
      const all = [sonnet, opus, mini, local];
      const session = { model: current, level: "medium" as string, calls: [] as string[], renders: 0 };
      const levelsOf = (model: unknown): string[] => (model as { reasoning?: boolean }).reasoning ? ["off", "minimal", "low", "medium", "high"] : ["off"];
      const host: PiModelHost = {
        getThinkingLevel: () => session.level,
        setModel: async (model) => {
          session.calls.push(`model:${(model as { id: string }).id}`);
          if (!logins.has((model as { provider: string }).provider)) return false;
          session.model = model;
          // pi clamps the level to what the new model supports
          if (!levelsOf(model).includes(session.level)) session.level = "off";
          return true;
        },
        setThinkingLevel: (level) => { session.calls.push(`effort:${level}`); session.level = level; },
        levels: levelsOf,
      };
      // pi's interactive UI (ExtensionUIContext.setWidget): a factory widget is built with pi's TUI
      const tui = { requestRender: () => { session.renders++; } };
      const widgets = new Map<string, { lines: string[]; placement: unknown }>();
      const context = {
        ...ui(),
        ui: {
          setWidget: (key: string, content: ((ui: typeof tui, theme: unknown) => { render(width: number): string[] }) | undefined, options?: { placement?: string }) => {
            if (content === undefined) widgets.delete(key);
            else widgets.set(key, { lines: content(tui, {}).render(80), placement: options?.placement });
          },
        },
        get model() { return session.model; },
        scopedModels: scoped.map((model) => ({ model })),
        modelRegistry: { find: (provider: string, id: string) => all.find((model) => model.provider === provider && model.id === id) },
      };
      return { host, context, session, widgets };
    }

    async function serve(scoped: unknown[], current: unknown, logins?: Set<string>, platform: NodeJS.Platform = process.platform) {
      const path = socketPath();
      const fake = pi(scoped, current, logins);
      const bridge = createPiAskBridge({ events: bus(), socketPath: path, pid: 4242, models: fake.host, platform });
      bridges.push(bridge);
      await bridge.start(fake.context);
      return { path, ...fake };
    }

    const read = async (path: string) => await (await fetchPiBridge(path, "/v2/model")).json() as PiBridgeModelState;
    async function change(path: string, body: unknown): Promise<{ status: number; body: PiBridgeModelReply }> {
      const response = await fetchPiBridge(path, "/v2/model", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
      return { status: response.status, body: await response.json() as PiBridgeModelReply };
    }

    it("lists pi's scoped models in its order, each once, then its current one, with their levels", async () => {
      const { path } = await serve([opus, sonnet, opus, local], mini);

      expect(await read(path)).toEqual({
        version: 2,
        pid: 4242,
        models: [
          { id: "anthropic/claude-opus", label: "Claude Opus", levels: ["off", "minimal", "low", "medium", "high"] },
          { id: "anthropic/claude-sonnet", label: "Claude Sonnet", levels: ["off", "minimal", "low", "medium", "high"] },
          { id: "ollama/org/qwen:7b", label: "org/qwen:7b", levels: ["off"] },
          { id: "openai/gpt-mini", label: "GPT Mini", levels: ["off"] },
        ],
        current: "openai/gpt-mini",
        thinkingLevel: "medium",
      });
    });

    it("offers only the current model without a scope, and nothing before pi has one", async () => {
      expect((await read((await serve([], sonnet)).path)).models.map((model) => model.id)).toEqual(["anthropic/claude-sonnet"]);
      expect(await read((await serve([], undefined)).path)).toMatchObject({ models: [], current: null });
    });

    it("switches to an offered model and answers with pi's state after it", async () => {
      const { path, session } = await serve([sonnet, local], sonnet);

      const reply = await change(path, { pid: 4242, model: "ollama/org/qwen:7b" });

      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ version: 2, pid: 4242, ok: true, state: { current: "ollama/org/qwen:7b", thinkingLevel: "off" } });
      expect(session.calls).toEqual(["model:org/qwen:7b"]);
    });

    it("sets a thinking level the current model supports", async () => {
      const { path, session } = await serve([sonnet, mini], sonnet);

      const reply = await change(path, { pid: 4242, effort: "high" });

      expect(reply.body).toMatchObject({ ok: true, state: { current: "anthropic/claude-sonnet", thinkingLevel: "high" } });
      expect(session.calls).toEqual(["effort:high"]);
    });

    it("repaints pi's screen after each change it applied, as pi does not for an extension's, and not after a refusal", async () => {
      const { path, session, widgets } = await serve([sonnet, mini], sonnet, new Set(["anthropic"]));
      // the widget that hands the bridge pi's TUI draws nothing, below the editor where no spacer is added for it
      expect([...widgets.values()]).toEqual([{ lines: [], placement: "belowEditor" }]);

      await change(path, { pid: 4242, effort: "high" });
      expect(session.renders).toBe(1);
      await change(path, { pid: 4242, model: "openai/gpt-mini" });
      await change(path, { pid: 4242, effort: "max" });
      await change(path, { pid: 99, effort: "low" });
      expect(session.renders).toBe(1);
      await change(path, { pid: 4242, model: "anthropic/claude-sonnet" });
      expect(session.renders).toBe(2);
    });

    it("refuses what pi does not offer, know, log into or support, and changes nothing", async () => {
      const { path, session } = await serve([sonnet, mini, { provider: "gone", id: "old", name: "Old" }], mini, new Set(["openai"]));

      expect((await change(path, { pid: 4242, model: "anthropic/claude-opus" })).body).toMatchObject({ ok: false, error: "not_offered" });
      expect((await change(path, { pid: 4242, model: "gone/old" })).body).toMatchObject({ ok: false, error: "unknown_model" });
      expect((await change(path, { pid: 4242, model: "anthropic/claude-sonnet" })).body).toMatchObject({ ok: false, error: "no_login", message: expect.any(String) });
      expect((await change(path, { pid: 4242, effort: "high" })).body).toMatchObject({ ok: false, error: "unsupported_effort" });
      expect(session.calls).toEqual(["model:claude-sonnet"]);
      expect(await read(path)).toMatchObject({ current: "openai/gpt-mini", thinkingLevel: "medium" });
    });

    it("refuses a malformed request or one meant for another pi process", async () => {
      const { path, session } = await serve([sonnet], sonnet);

      for (const body of ["{", null, {}, { model: "anthropic/claude-sonnet" }, { pid: 4242 }, { pid: 4242, model: "anthropic/claude-sonnet", effort: "high" }, { pid: 4242, effort: 3 }]) {
        expect(await change(path, body)).toMatchObject({ status: 400, body: { ok: false, error: "invalid_request" } });
      }
      expect(await change(path, { pid: 99, effort: "high" })).toMatchObject({ status: 409, body: { ok: false, error: "wrong_process" } });
      expect(session.calls).toEqual([]);
    });

    it("answers the composer's model API through Ovis's pi driver, from pi's state after each change", async () => {
      const { path, session } = await serve([sonnet, mini], sonnet, new Set(["anthropic"]));
      const control = piModelControl("pane-4242", async () => ({ pid: 4242, socket: path, still: async () => true }));
      const api = async (body?: unknown) => {
        const url = new URL("http://localhost/api/pane/model?pane_id=w1:p1");
        const request = new Request(url, body === undefined ? {} : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
        const response = (await handlePaneModelRequest(request, url, url.pathname, { control: async () => control, readOnly: false }))!;
        return [response.status, await response.json()] as const;
      };

      expect(await api()).toEqual([200, {
        via: "pi",
        models: [{ id: "anthropic/claude-sonnet", label: "Claude Sonnet" }, { id: "openai/gpt-mini", label: "GPT Mini" }],
        efforts: ["off", "minimal", "low", "medium", "high"].map((id) => ({ id, label: id })),
        current: { model: "anthropic/claude-sonnet", effort: "medium" },
      }]);
      expect(await api({ pane_id: "w1:p1", effort: "high" })).toMatchObject([200, { current: { model: "anthropic/claude-sonnet", effort: "high" }, applied: true }]);
      expect(await api({ pane_id: "w1:p1", model: "openai/gpt-mini" }))
        .toEqual([409, { error: { code: "model_change_failed", message: "pi has no login for this model's provider: sign in with /login in its terminal" } }]);
      expect(await api({ pane_id: "w1:p1", model: "anthropic/claude-opus" }))
        .toMatchObject([400, { error: { code: "invalid_model_choice" } }]);
      expect(session.calls).toEqual(["effort:high", "model:gpt-mini"]);
    });

    it("changes pi's model over the Windows loopback bridge, with that bridge's token", async () => {
      const { path, session } = await serve([sonnet, mini], sonnet, new Set(["anthropic", "openai"]), "win32");
      const control = piModelControl("pane-4243", async () => ({ pid: 4242, socket: path, still: async () => true }), undefined, () => true, "win32");

      expect(await control.read()).toMatchObject({ via: "pi", current: { model: "anthropic/claude-sonnet", effort: "medium" } });
      await control.change({ effort: "high" });
      await control.change({ model: "openai/gpt-mini" });
      expect(session.calls).toEqual(["effort:high", "model:gpt-mini"]);
    });

    it("serves no model route without pi's model calls, and keeps the v1 replies as they were", async () => {
      const path = socketPath();
      const bridge = createPiAskBridge({ events: bus(), socketPath: path, pid: 4242 });
      bridges.push(bridge);
      await bridge.start(ui());
      expect((await fetchPiBridge(path, "/v2/model")).status).toBe(404);

      const served = await serve([sonnet], sonnet);
      expect(await state(served.path)).toEqual({ version: 1, pid: 4242, sessionFile: "/sessions/one.jsonl", flows: [], openCalls: [] });
      expect(await listed(served.path)).toEqual({ version: 1, pid: 4242, commands: null });
    });
  });

  it("finds the agent directory as pi does", () => {
    expect(piAgentDir({}, "/home/me")).toBe(join("/home/me", ".pi", "agent"));
    expect(piAgentDir({ PI_CODING_AGENT_DIR: "~/alt" }, "/home/me")).toBe(join("/home/me", "alt"));
    expect(piAgentDir({ PI_CODING_AGENT_DIR: "/opt/pi" }, "/home/me")).toBe(resolve("/opt/pi"));
    if (posix) expect(piAgentDir({ PI_CODING_AGENT_DIR: "file:///tmp/pi%20profile" }, "/home/me")).toBe("/tmp/pi profile");
  });
});
