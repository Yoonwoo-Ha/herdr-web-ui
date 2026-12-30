import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PanePromptResponse } from "../../../../packages/protocol/protocol.ts";
import { paneNotificationTag } from "../../../../packages/protocol/notify-policy.ts";
import { machinePath, paneStorageId } from "../../../../packages/protocol/machines.ts";
import { canSendSecret, sameOrigin, shellQuote } from "../access/machine-security.ts";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import { MACHINE_PROXY_PATH } from "./machine-routing.ts";
import { MachineManager } from "./machines.ts";
import { padded, within } from "./machines.test-helpers.ts";
import { saveAddressPc } from "./address-pc.test-helpers.ts";
import { psQuote } from "../../platform/powershell.ts";
import { terminalAttachSupported } from "../../herdr/client.ts";
import { attachableIdentity } from "../../herdr/legacy/sidecar.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";

const MiB = 1024 * 1024;

describe("machine boundaries", () => {
  it("forwards terminal prompts for a driver and reserves unknown card types for the owner", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-owner-card-proxy-"));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("fixture offline"); });
    const received: unknown[] = [];
    const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async request => { received.push(await request.json()); return Response.json({ ok: true }); } });
    const endpoint = spyOn(manager, "endpoint").mockReturnValue({ url: `http://127.0.0.1:${bridge.port}`, token: "fixture" });
    const answer = (body: object, owner: boolean) => handleMachineRequest(new Request("http://localhost/api/machines/fixture/pane/prompt/answer", { method: "POST", headers: { "x-herdr-machine": "1", "content-type": "application/json" }, body: JSON.stringify(body) }),
      manager, { readOnly: false, owner });
    try {
      const card = { pane_id: "t1", prompt_id: "owner-only.0123", option_index: 1 }, question = { pane_id: "t1", prompt_id: "0123456789ab", option_index: 0 };
      const revision = { ...question, prompt_id: "0123456789ab.12345678" };
      expect((await answer(card, false)).status).toBe(403);
      expect((await answer(question, false)).status).toBe(200);
      expect((await answer(revision, false)).status).toBe(200);
      expect((await answer(card, true)).status).toBe(200);
      expect(received).toEqual([question, revision, card]);
    } finally { endpoint.mockRestore(); await bridge.stop(true); await manager.stop(); rmSync(dir, { recursive: true, force: true }); }
  });

  for (const older of [false, true]) it(`strips command previews for observers while preserving ${older ? "older" : "current"} bridge responses`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-outcome-proxy-"));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("fixture offline"); });
    const answer: PanePromptResponse = { prompt: null, ...(older ? {} : { outcomes: [{
      id: "send-1", pane_id: "pane-1", text: "/context", state: "accepted" as const, evidence: [],
      preview: "fixture-preview", result_text: "fixture-result", created_at: "2026-10-20T00:00:00Z", updated_at: "2026-10-20T00:00:00Z",
    }] }) };
    const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(answer) });
    const endpoint = spyOn(manager, "endpoint").mockReturnValue({ url: `http://127.0.0.1:${bridge.port}`, token: "fixture" });
    try {
      const request = new Request("http://localhost/api/machines/fixture/pane/prompt?pane_id=pane-1");
      const watched = await (await handleMachineRequest(request, manager, { readOnly: true })).json() as PanePromptResponse;
      expect(watched.prompt).toBeNull();
      if (older) expect(watched.outcomes).toBeUndefined();
      else {
        expect(watched.outcomes?.[0]?.state).toBe("accepted");
        expect(watched.outcomes?.[0]).not.toHaveProperty("preview");
        expect(watched.outcomes?.[0]).not.toHaveProperty("result_text");
        const owner = await (await handleMachineRequest(request, manager)).json() as PanePromptResponse;
        expect(owner.outcomes?.[0]?.preview).toBe(answer.outcomes?.[0]?.preview);
        expect(owner.outcomes?.[0]?.result_text).toBe(answer.outcomes?.[0]?.result_text);
      }
    } finally { endpoint.mockRestore(); await bridge.stop(true); await manager.stop(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("redacts watched prompt after bounded read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-watched-prompt-cap-"));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("fixture offline"); });
    const answer = {
      prompt: { id: "prompt-1", agent: "claude", kind: "plan", title: "Plan", question: "Proceed?", body: "fixture-plan-text", options: [], multi_select: false, custom_option_index: null, plan_file: "/home/u/.claude/plans/fixture-plan.md" },
      outcomes: [{ id: "send-1", pane_id: "pane-1", text: "/context", state: "accepted", evidence: [], preview: "fixture-preview", result_text: "fixture-result", created_at: "2026-10-20T00:00:00Z", updated_at: "2026-10-20T00:00:00Z" }],
    } as PanePromptResponse;
    let serve = () => new Response("{}");
    const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => serve() });
    const url = `http://127.0.0.1:${bridge.port}`;
    const endpoint = spyOn(manager, "endpoint").mockReturnValue({ url, token: "fixture-token" });
    let tracked = 0;
    const track = spyOn(manager, "trackTerminal").mockImplementation(() => { tracked++; return () => { tracked--; }; });
    const logged: string[] = [];
    const error = spyOn(console, "error").mockImplementation((...args: unknown[]) => { logged.push(args.join(" ")); });
    const watch = () => handleMachineRequest(new Request("http://localhost/api/machines/fixture/pane/prompt?pane_id=pane-1"), manager, { readOnly: true });
    try {
      // exactly at its 1 MiB the answer is still parsed, and loses the plan file and the previews
      serve = () => new Response(padded(answer, MiB).stream);
      const kept = await watch();
      expect(kept.status).toBe(200);
      const card = await kept.json() as PanePromptResponse;
      expect(card.prompt).toMatchObject({ question: "Proceed?", body: null });
      expect(card.prompt).not.toHaveProperty("plan_file");
      expect(card.outcomes?.[0]).not.toHaveProperty("preview");
      expect(card.outcomes?.[0]).not.toHaveProperty("result_text");
      // one byte past it, and the answer is refused rather than passed on unredacted
      const over = padded(answer, MiB + 32 * MiB);
      serve = () => new Response(over.stream);
      const refused = await watch();
      expect(refused.status).toBe(502);
      const tooLarge = await refused.text();
      expect(JSON.parse(tooLarge).error.code).toBe("remote_response_too_large");
      await within(over.cancelled, "the remote answer was not cancelled");
      // an answer that is not JSON cannot be redacted, so none of it is passed on
      serve = () => new Response(`{"prompt":{"plan_file":"fixture-plan-secret","body":"fixture-plan-text"`);
      const malformed = await watch();
      expect(malformed.status).toBe(502);
      const invalid = await malformed.text();
      expect(JSON.parse(invalid).error.code).toBe("remote_response_invalid");
      for (const text of [tooLarge, invalid, logged.join("\n")]) {
        expect(text).not.toContain("fixture-plan");
        expect(text).not.toContain("fixture-token");
        expect(text).not.toContain(url);
      }
      expect(tracked).toBe(0);
    } finally { error.mockRestore(); track.mockRestore(); endpoint.mockRestore(); await bridge.stop(true); await manager.stop(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("caps a buffered proxy answer and recovers on the next one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-proxy-cap-"));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("fixture offline"); });
    let hits = 0;
    let serve = () => Response.json({ ok: true });
    const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { hits++; return serve(); } });
    const endpoint = spyOn(manager, "endpoint").mockReturnValue({ url: `http://127.0.0.1:${bridge.port}`, token: "fixture-token" });
    const error = spyOn(console, "error").mockImplementation(() => {});
    const ask = () => handleMachineRequest(new Request("http://localhost/api/machines/fixture/session"), manager);
    try {
      const over = padded({ snapshot: { secret: "fixture-session-secret" } }, 64 * MiB + 32 * MiB);
      serve = () => new Response(over.stream, { headers: { "content-type": "application/json" } });
      const refused = await ask();
      expect(refused.status).toBe(502);
      const text = await refused.text();
      expect(JSON.parse(text).error.code).toBe("remote_response_too_large");
      expect(text).not.toContain("fixture-session-secret");
      await within(over.cancelled, "the remote answer was not cancelled");
      serve = () => Response.json({ ok: true });
      const next = await ask();
      expect(next.status).toBe(200);
      expect(await next.json()).toEqual({ ok: true });
      endpoint.mockReturnValue(undefined);
      const before = hits;
      expect((await ask()).status).toBe(503);
      expect(hits).toBe(before);
    } finally { error.mockRestore(); endpoint.mockRestore(); await bridge.stop(true); await manager.stop(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("tries again on a PC's read only while it waits to reconnect: a connected PC is read, a removed one left alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-proxy-retry-"));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("fixture offline"); });
    const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true }) });
    const reconnect = spyOn(manager as unknown as { reconnect(runtime: unknown): Promise<void> }, "reconnect").mockResolvedValue(undefined);
    const on = manager["runtime"]({ id: "on", name: "on", kind: "relay", enabled: true, state: "connected", snapshot: null, error: null });
    on.endpoint = { url: `http://127.0.0.1:${bridge.port}`, token: "fixture-token" };
    const off = manager["runtime"]({ id: "off", name: "off", kind: "relay", enabled: true, state: "disconnected", snapshot: null, error: "The PC did not answer through the relay" });
    manager["machines"].set("on", on);
    manager["machines"].set("off", off);
    manager["retryLater"](off);
    const ask = (id: string) => handleMachineRequest(new Request(`http://localhost/api/machines/${id}/session`), manager);
    try {
      const generation = on.generation;
      expect((await ask("on")).status).toBe(200);
      expect([on.machine.state, on.generation, on.endpoint !== undefined]).toEqual(["connected", generation, true]);
      expect((await ask("gone")).status).toBe(503);
      expect(reconnect).not.toHaveBeenCalled();
      expect((await ask("off")).status).toBe(503);
      expect(reconnect.mock.calls.map(([runtime]) => runtime)).toEqual([off]);
      expect((await ask("off")).status).toBe(503);
      expect(reconnect).toHaveBeenCalledTimes(1);
    } finally { reconnect.mockRestore(); await bridge.stop(true); await manager.stop(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("keeps file streaming and 304 bodyless", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-proxy-stream-"));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("fixture offline"); });
    const rest = Promise.withResolvers<void>();
    const ranges: (string | null)[] = [];
    const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/fs/file") {
        ranges.push(request.headers.get("range"));
        return new Response(new ReadableStream({ async start(controller) {
          controller.enqueue(new TextEncoder().encode("first"));
          await rest.promise;
          controller.enqueue(new TextEncoder().encode("-rest"));
          controller.close();
        } }), { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-9/100", "accept-ranges": "bytes", "set-cookie": "fixture=1" } });
      }
      if (request.headers.get("if-none-match") === '"v1"') return new Response(null, { status: 304, headers: { etag: '"v1"' } });
      return Response.json({ messages: [] }, { headers: { etag: '"v1"' } });
    } });
    const endpoint = spyOn(manager, "endpoint").mockReturnValue({ url: `http://127.0.0.1:${bridge.port}`, token: "fixture-token" });
    try {
      const file = await handleMachineRequest(new Request("http://localhost/api/machines/fixture/fs/file?path=/v.mp4", { headers: { range: "bytes=0-9" } }), manager);
      expect(file.status).toBe(206);
      expect(ranges).toEqual(["bytes=0-9"]);
      expect(file.headers.get("content-range")).toBe("bytes 0-9/100");
      expect(file.headers.get("set-cookie")).toBeNull();
      const reader = file.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
      rest.resolve();
      let tail = "";
      for (;;) { const { done, value } = await reader.read(); if (done) break; tail += new TextDecoder().decode(value); }
      expect(tail).toBe("-rest");
      const unchanged = await handleMachineRequest(new Request("http://localhost/api/machines/fixture/pane/conversation?pane_id=p1", { headers: { "if-none-match": '"v1"' } }), manager);
      expect(unchanged.status).toBe(304);
      expect(unchanged.headers.get("etag")).toBe('"v1"');
      expect(await unchanged.text()).toBe("");
    } finally { rest.resolve(); endpoint.mockRestore(); await bridge.stop(true); await manager.stop(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("refuses a watching connection's writes to another PC before anything reaches that PC", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-watch-proxy-"));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("fixture offline"); });
    const hits: string[] = [];
    const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => { hits.push(`${request.method} ${new URL(request.url).pathname}`); return Response.json({ ok: true, commands: [] }); } });
    const endpoint = spyOn(manager, "endpoint").mockReturnValue({ url: `http://127.0.0.1:${bridge.port}`, token: "fixture" });
    const ask = (method: string, path: string, readOnly: boolean) => handleMachineRequest(new Request(`http://localhost/api/machines/fixture/${path}`, {
      method, headers: { origin: "http://localhost", "x-herdr-machine": "1", "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }),
    }), manager, { readOnly });
    try {
      for (const [method, path] of [["POST", "pane/input"], ["POST", "tab/create"]] as const) {
        const refused = await ask(method, path, true);
        expect(refused.status, path).toBe(403);
        expect((await refused.json() as { error: { code: string } }).error.code, path).toBe("read_only");
      }
      expect(hits).toEqual([]);
      // the block is the access check's own rule (index.ts `mutating`): what it lets a watcher send goes through
      expect((await ask("GET", "pane/read?pane_id=p", true)).status).toBe(200);
      expect((await ask("OPTIONS", "pane/input", true)).status).not.toBe(403);
      expect(hits).toEqual(["GET /api/pane/read", "OPTIONS /api/pane/input"]);
      expect((await ask("POST", "pane/input", false)).status).toBe(200);
      expect(hits).toEqual(["GET /api/pane/read", "OPTIONS /api/pane/input", "POST /api/pane/input"]);
    } finally { endpoint.mockRestore(); await bridge.stop(true); await manager.stop(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("refuses a watching connection another PC's folder commands before anything reaches that PC", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-watch-proxy-"));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("fixture offline"); });
    const hits: string[] = [];
    const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => { hits.push(`${request.method} ${new URL(request.url).pathname}`); return Response.json({ ok: true, commands: [] }); } });
    const endpoint = spyOn(manager, "endpoint").mockReturnValue({ url: `http://127.0.0.1:${bridge.port}`, token: "fixture" });
    const ask = (method: string, path: string, readOnly: boolean) => handleMachineRequest(new Request(`http://localhost/api/machines/fixture/${path}`, {
      method, headers: { origin: "http://localhost", "x-herdr-machine": "1", "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }),
    }), manager, { readOnly });
    try {
      for (const [method, path] of [["GET", "agent/commands?agent=claude"]] as const) {
        const refused = await ask(method, path, true);
        expect(refused.status, path).toBe(403);
        expect((await refused.json() as { error: { code: string } }).error.code, path).toBe("read_only");
      }
      expect(hits).toEqual([]);
      expect((await ask("GET", "agent/commands?agent=claude", false)).status).toBe(200);
      expect(hits).toEqual(["GET /api/agent/commands"]);
    } finally { endpoint.mockRestore(); await bridge.stop(true); await manager.stop(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("separates equal pane IDs while preserving historical local storage", () => {
    expect(paneStorageId("local", "p:1")).toBe("p:1");
    expect(new Set(["local", "one", "two"].map((id) => paneStorageId(id, "p:1"))).size).toBe(3);
    expect(paneNotificationTag("p:1", "one")).not.toBe(paneNotificationTag("p:1", "two"));
    expect(machinePath("pc/name", "pane/image")).toBe("/api/machines/pc%2Fname/pane/image");
  });
  it("quotes a value for sh so nothing in it runs", () => {
    const value = "a'$(touch /tmp/no)";
    expect(Bun.spawnSync(["sh", "-c", `printf %s ${shellQuote(value)}`]).stdout.toString()).toBe(value);
  });
  it("rejects cross-origin controls and limits secret submission to secure origins", () => {
    expect(sameOrigin(new Request("http://localhost:7317/api/machines", { headers: { origin: "http://evil.test" } }))).toBe(false);
    expect(sameOrigin(new Request("http://localhost:7317/api/machines", { headers: { origin: "http://localhost:7317" } }))).toBe(true);
    expect(canSendSecret(new Request("http://192.0.2.1/api/machines"))).toBe(false);
    expect(canSendSecret(new Request("https://app.example/api/machines"))).toBe(true);
    expect(canSendSecret(new Request("http://127.0.0.1/api/machines"))).toBe(true);
  });
  it("proxies only pane/workspace data and never remote management credentials", () => {
    for (const path of ["pane/focus", "pane/move", "layout/ratio", "tab/move"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(true);
    for (const path of ["pane/focus/extra", "pane/move/extra", "layout/apply", "layout/ratio/extra", "layout/../auth", "agent/commands/extra", "agent/start"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(false);
    for (const path of ["agent/rename", "agent/commands"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(true);
    // the install catalog a PC answers for itself, and an install started on that PC; nothing else under it
    for (const path of ["agent-catalog", "agent-catalog/install"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(true);
    for (const path of ["agent-catalog/sign-in", "agent-catalog/uninstall", "agent-catalog/install/extra", "agent-catalog/../auth"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(false);
    expect(MACHINE_PROXY_PATH.test("system")).toBe(true);
    for (const path of ["system/extra", "systems", "system?x=1", "../system"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(false);
    // what a PC counted of its own relay traffic; nothing else of its relay, which is controlled on that PC alone
    expect(MACHINE_PROXY_PATH.test("relay/usage")).toBe(true);
    for (const path of ["relay", "relay/usage/extra", "relay/usages", "relay/start", "relay/stop", "relay/offer", "relay/code", "relay/pairings", "relay/reset-identity"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(false);
    expect(MACHINE_PROXY_PATH.test("usage/shared")).toBe(true);
    for (const path of ["usage", "usage/accounts", "usage/login", "usage/shared/extra"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(false);
    for (const path of ["auth", "push", "updates/install", "../auth", "pane/../../auth", "pane/prompt/answer/extra", "pane/rewind", "tab/move/extra", "tab/close/extra"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(false);
    for (const path of ["session", "agents", "integrations", "pane/files", "pane/find", "pane/image", "pane/prompt/answer", "pane/omo-tasks", "pane/background-agent", "pane/btw", "pane/input", "workspace/create", "tab/create", "tab/rename", "tab/close"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(true);
    for (const path of ["session", "agents", "integrations", "pane/files", "pane/find", "pane/image", "pane/prompt/answer", "pane/split", "pane/zoom", "pane/swap", "pane/resize", "pane/clear", "workspace/create", "tab/create", "tab/rename", "tab/close"]) expect(MACHINE_PROXY_PATH.test(path)).toBe(true);
  });
});

describe("a PC waiting to be tried again", () => {
  it("tries a waiting PC again when a chat asks for it, at most once per interval", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-retry-now-"));
    const id = "11111111-1111-1111-1111-111111111111";
    let tries = 0;
    const pc = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => { if (new URL(request.url).pathname === "/api/session") tries += 1; return new Response(null, { status: 503 }); } });
    saveAddressPc(dir, { id, name: "macbook", address: `http://127.0.0.1:${pc.port}`, enabled: false });
    let clock = 0;
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("local offline"); }, { now: () => clock });
    const runtime = manager["machines"].get(id)!;
    runtime.machine.enabled = true;
    // the wait of a PC that failed often: a minute, which this test never reaches
    runtime.attempts = 60;
    manager["retryLater"](runtime);
    const conversation = () => handleMachineRequest(new Request(`http://127.0.0.1/api/machines/${id}/pane/conversation?pane_id=w1%3Ap1`), manager);
    const waitingAgain = async () => { for (let i = 0; i < 400 && runtime.retry === undefined; i += 1) await Bun.sleep(5); expect(runtime.retry).toBeDefined(); };
    try {
      expect((await conversation()).status).toBe(503);
      await waitingAgain();
      expect(tries).toBe(1);
      expect((await conversation()).status).toBe(503);
      expect(runtime.retry).toBeDefined();
      expect(tries).toBe(1);
      clock += 5000;
      expect((await conversation()).status).toBe(503);
      await waitingAgain();
      expect(tries).toBe(2);
      runtime.machine.enabled = false;
      clock += 5000;
      await conversation();
      expect(runtime.retry).toBeDefined();
      expect(tries).toBe(2);
    } finally { await manager.stop(); await pc.stop(true); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("terminal attach capability", () => {
  it("follows herdr's own word when it gives one, and the platform otherwise", () => {
    expect(terminalAttachSupported({ direct_terminal_attach: false, live_handoff: true })).toBe(false);
    expect(terminalAttachSupported({ direct_terminal_attach: true })).toBe(true);
    expect(terminalAttachSupported({ live_handoff: true })).toBe(process.platform !== "win32");
    expect(terminalAttachSupported(undefined)).toBe(process.platform !== "win32");
  });

  it("mirrors a PC whose bridge cannot run the PTY sidecar, whatever herdr declares", () => {
    const declared = { version: "0.9.9", protocol: 22, terminal_attach: terminalAttachSupported({ direct_terminal_attach: true }) };
    expect(attachableIdentity(declared, false)).toEqual({ version: "0.9.9", protocol: 22, terminal_attach: false, terminal_mirror: true });
    expect(attachableIdentity(declared, true)).toEqual(declared);
    const mirrored = { version: "0.9.9", protocol: 22, terminal_attach: false, terminal_mirror: true };
    expect(attachableIdentity(mirrored, true)).toEqual(mirrored);
    expect(attachableIdentity(mirrored, false)).toEqual(mirrored);
  });

  it("attaches on herdr-core without a PTY host: its stream runs on the server's own hc connection", () => {
    const declared = { version: "0.1.14", protocol: 22, terminal_attach: true };
    expect(attachableIdentity(declared, false, true)).toEqual(declared);
    expect(attachableIdentity(declared, false, false)).toEqual({ ...declared, terminal_attach: false, terminal_mirror: true });
  });
});

it("quotes for PowerShell with doubled single quotes only", () => {
  expect(psQuote("C:\\Users\\o'brien\\x")).toBe("'C:\\Users\\o''brien\\x'");
  // PowerShell ends a single-quoted literal at a curly quote too
  expect(psQuote("a\u2019; Write-Output injected; #")).toBe("'a\u2019\u2019; Write-Output injected; #'");
  expect(psQuote("\u2018\u201A\u201B")).toBe("'\u2018\u2018\u201A\u201A\u201B\u201B'");
  expect(() => psQuote("a\nb")).toThrow();
});

// A crash can leave address-pcs.json its old length in NULs (#2044): the app must still start.
describe("saved PCs that cannot be read", () => {
  const offline = async () => { throw new Error("local offline"); };
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
  const directory = () => { const dir = mkdtempSync(join(tmpdir(), "herdr-machines-state-")); dirs.push(dir); return dir; };

  it("sets a file of NULs aside and starts without the PCs it held", async () => {
    const dir = directory();
    const zeros = Buffer.alloc(353);
    writeFileSync(join(dir, "address-pcs.json"), zeros);
    const error = spyOn(console, "error").mockImplementation(() => {});
    let manager: MachineManager | undefined;
    try {
      manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), offline);
      const aside = readdirSync(dir).filter((name) => name.startsWith("address-pcs.json.corrupt-"));
      expect(aside).toHaveLength(1);
      expect(aside[0]).not.toContain(":");
      expect(readFileSync(join(dir, aside[0]!))).toEqual(zeros);
      expect(existsSync(join(dir, "address-pcs.json"))).toBe(false);
      expect(manager.list().map((machine) => machine.kind)).toEqual(["local"]);
      expect(manager.settings()).toEqual({ set_aside: aside });
      expect(String(error.mock.calls[0]?.[0])).toContain(aside[0]!);
      (manager as unknown as { persist(): void }).persist();
      expect(existsSync(join(dir, "address-pcs.json"))).toBe(false);
    } finally { await manager?.stop(); error.mockRestore(); }
  });

  it("writes an unchanged list again when its file was deleted or replaced on disk", async () => {
    const dir = directory(), path = join(dir, "address-pcs.json");
    writeFileSync(path, JSON.stringify([{ id: "11111111-1111-1111-1111-111111111111", name: "Saved PC", kind: "address", address: "https://buildbox.example.ts.net", enabled: false, snapshot: null }]));
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), offline);
    try {
      const persist = () => (manager as unknown as { persist(): void }).persist();
      persist();
      const saved = readFileSync(path, "utf8");
      rmSync(path);
      persist();
      expect(readFileSync(path, "utf8")).toBe(saved);
      writeFileSync(path, "[]");
      persist();
      expect(readFileSync(path, "utf8")).toBe(saved);
      writeFileSync(path, saved.replace("Saved PC", "Other PC"));
      persist();
      expect(readFileSync(path, "utf8")).toBe(saved);
    } finally { await manager.stop(); }
  });

  it("still refuses to start on JSON that is not a list of PCs, leaving it in place", () => {
    const dir = directory();
    writeFileSync(join(dir, "address-pcs.json"), "{}");
    expect(() => new MachineManager(dir, {} as PushService, new CompletionTracker(null), offline)).toThrow("Invalid address-pcs.json");
    expect(readFileSync(join(dir, "address-pcs.json"), "utf8")).toBe("{}");
    expect(readdirSync(dir).filter((name) => name.includes("corrupt"))).toEqual([]);
  });
});

it("starts with a PC saved over SSH in machines.json: the PC is not listed, and the file is left as it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-machines-ssh-")), path = join(dir, "machines.json");
  const saved = JSON.stringify([{ id: "22222222-2222-2222-2222-222222222222", name: "desk", enabled: true, target: { destination: "me@desk" } }]);
  writeFileSync(path, saved);
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const manager = new MachineManager(dir, {} as PushService, new CompletionTracker(null), async () => { throw new Error("local offline"); });
    expect(manager.list().map((machine) => machine.kind)).toEqual(["local"]);
    expect(manager.settings()).toEqual({});
    (manager as unknown as { persist(): void }).persist();
    await manager.stop();
    expect(error).not.toHaveBeenCalled();
    expect(readFileSync(path, "utf8")).toBe(saved);
  } finally { error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
});

describe("remote refresh coalescing", () => {
  it("reads once more when a status frame outdates a snapshot, then leaves the next read to a timer that publishes it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-refresh-coalesce-"));
    const seeded = Promise.withResolvers<void>();
    const manager = new MachineManager(dir, { seed() { seeded.resolve(); } } as unknown as PushService, new CompletionTracker(null), async () => { throw new Error("offline"); });
    const runtime = manager["runtime"]({ id: "hc-lab", name: "lab", kind: "hc", enabled: true, state: "connected", snapshot: null, error: null });
    runtime.hc = { id: "lab", name: "lab" };
    runtime.endpoint = { url: "http://127.0.0.1:18999", token: "fixture" };
    const snap = { version: "0.1.21", protocol: 22, workspaces: [], tabs: [], panes: [], layouts: [], agents: [], focused_workspace_id: null, focused_tab_id: null, focused_pane_id: null };
    let sessionFetches = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/health")) return new Response(JSON.stringify({ herdr: { version: "0.1.21", protocol: 22 } }), { status: 200 });
      if (url.endsWith("/api/session")) {
        // a status frame lands during each of the first two reads
        if (++sessionFetches <= 2) runtime.snapshotRevision += 1;
        return new Response(JSON.stringify({ snapshot: snap }), { status: 200 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;
    try {
      await manager["refresh"](runtime);
      expect(sessionFetches).toBe(2);
      expect(runtime.machine.snapshot).toBeNull();
      expect(runtime.refreshTimer).toBeDefined();
      const late = Promise.withResolvers<never>();
      const deadline = setTimeout(() => late.reject(new Error("the timer's refresh published nothing")), 10_000);
      await Promise.race([seeded.promise, late.promise]).finally(() => clearTimeout(deadline));
      expect(sessionFetches).toBe(3);
      expect(runtime.machine.snapshot).not.toBeNull();
    } finally {
      globalThis.fetch = realFetch;
      await manager.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
