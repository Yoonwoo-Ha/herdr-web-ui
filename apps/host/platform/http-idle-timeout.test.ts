import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createSocketServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../index.ts";
import { forgetTranscriptState } from "../panes/transcript-state.ts";
import { socketAddress } from "../herdr/legacy/socket.ts";

/** One HTTP attempt. Some fetch implementations retry a socket Bun closed before its response. */
function request(base: string, path: string, payload?: object, chat = false): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const req = httpRequest(base + path, {
      agent: false, method: body === undefined ? "GET" : "POST",
      headers: chat ? {} : { origin: base, "x-herdr-machine": "1", ...(body === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body).toString() }) },
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("error", reject);
      response.on("end", () => {
        try { resolve({ status: response.statusCode!, body: JSON.parse(text) }); } catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
    req.setTimeout(chat ? 25_000 : 35_000, () => req.destroy(new Error("fixture HTTP response did not finish")));
    req.end(body);
  });
}

it("serves chat history and commands and returns bounded worktree errors beyond HTTP inactivity", async () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-http-idle-"));
  const socketPath = join(root, "herdr.sock");
  const previousSocket = process.env.HERDR_SOCKET;
  const codexHome = join(root, "codex");
  const path = join(codexHome, "sessions", "rollout.jsonl");
  mkdirSync(join(codexHome, "sessions"), { recursive: true });
  const answer = (index: number) => `Fictional answer ${index}: the history stays readable while each herdr call takes its time.`;
  writeFileSync(path, [
    { type: "session_meta", payload: { id: "00000000-0000-4000-8000-000000000001", cwd: "/synthetic/work" } },
    ...Array.from({ length: 120 }, (_, index) => [
      { type: "event_msg", payload: { type: "task_started", turn_id: `turn-${index}` } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `Fictional question ${index}` }] } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: answer(index) }] } },
      { type: "event_msg", payload: { type: "task_complete", turn_id: `turn-${index}` } },
    ]).flat(),
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  const pane = { pane_id: "chat", cwd: "/synthetic/work", agent: "codex", agent_status: "working", agent_session: { agent: "codex", kind: "path", value: path } };
  let slow = false;
  const sockets = new Set<Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const calls: string[] = [];
  const answered = new Set(["events.subscribe", "session.snapshot", "agent.get", "pane.read", "pane.get", "pane.process_info", "worktree.open", "worktree.list"]);
  const unexpected: string[] = [];
  const daemon = createSocketServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    let input = "";
    socket.on("data", (chunk) => {
      input += chunk.toString();
      if (!input.includes("\n")) return;
      const { id, method, params } = JSON.parse(input.split("\n")[0]!);
      input = "";
      let result: unknown = {};
      let error: object | undefined;
      let delay = 0;
      if (!answered.has(method)) { unexpected.push(method); error = { code: "unexpected_method", message: `fixture does not answer ${method}` }; }
      if (method === "session.snapshot") result = { snapshot: { panes: [pane], agents: [], workspaces: [], tabs: [], layouts: [] } };
      if (method === "agent.get") result = { agent: pane };
      if (slow && (method === "session.snapshot" || method === "agent.get")) delay = 6_000;
      if (method === "pane.get") { result = { pane: { pane_id: "fixture", cwd: root, agent: null } }; delay = 7000; }
      if (method === "pane.process_info") {
        if (params.pane_id !== "chat") { calls.push(method); return; }
        result = { process_info: { foreground_processes: [{ pid: 2147483647, argv: ["/usr/bin/codex"] }] } };
      }
      if (method === "pane.read") {
        if (params.lines !== 400) return;
        result = { read: { text: `• ${answer(119)}\n\n› ` } };
      }
      if (method === "worktree.open") {
        calls.push(`${method}:${params.workspace_id}`);
        if (params.workspace_id === "fixture-parent") return; // real client-side 10 s RPC timeout
        error = { code: "linked_worktree_source", message: "use the synthetic parent" };
        delay = 7000;
      }
      if (method === "worktree.list") { calls.push(method); result = { source: { source_workspace_id: "fixture-parent" }, worktrees: [] }; delay = 7000; }
      const reply = () => { if (!socket.destroyed) socket.end(JSON.stringify({ id, ...(error ? { error } : { result }) }) + "\n"); };
      if (delay === 0) reply();
      else {
        // Synthetic daemon work; each delayed answer remains inside its own 10 s RPC deadline.
        const timer = setTimeout(() => { timers.delete(timer); reply(); }, delay);
        timers.add(timer);
      }
    });
  });
  let app: ReturnType<typeof createServer> | undefined;
  try {
    await new Promise<void>((resolve, reject) => { daemon.once("error", reject); daemon.listen(socketAddress(socketPath), resolve); });
    process.env.HERDR_SOCKET = socketPath;
    forgetTranscriptState();
    app = createServer({ port: 0, hostname: "127.0.0.1", token: "", stateDir: join(root, "state"), codexHome, herdrProfiles: async () => [], registerBridge: false, tailscaleOwner: null });
    const base = `http://127.0.0.1:${app.port}`;
    const read = async (path: string) => {
      const start = performance.now();
      const response = await request(base, path, undefined, true);
      if (slow && response.status === 200) expect(performance.now() - start).toBeGreaterThan(10_000);
      return response;
    };
    const initial = await read("/api/pane/conversation?pane_id=chat");
    expect(initial.status).toBe(200);
    expect(initial.body.cursor).toBeString();
    // Exercise the real HTTP idle timer once for all routes. Chat has two valid, slow
    // calls in sequence. The worktree and pane reads reach their own RPC deadlines.
    slow = true;
    const [commands, aliasCommands, failure, aliasFailure, newest, history, stalled] = await Promise.all([
      request(base, "/api/pane/commands?pane_id=fixture"),
      request(base, "/api/machines/local/pane/commands?pane_id=fixture"),
      request(base, "/api/worktree/open", { workspace_id: "fixture-source", branch: "fixture" }),
      request(base, "/api/machines/local/worktree/open", { workspace_id: "fixture-source", branch: "fixture" }),
      read("/api/machines/local/pane/conversation?pane_id=chat"),
      read(`/api/pane/conversation?pane_id=chat&before=${encodeURIComponent(initial.body.cursor)}`),
      read("/api/pane/read?pane_id=chat&source=recent"),
    ]);
    expect(newest.status).toBe(200);
    expect(newest.body.turns.at(-1).parts).toContainEqual({ kind: "text", text: answer(119) });
    expect(history.status).toBe(200);
    expect(history.body.turns.at(-1).parts).toContainEqual({ kind: "text", text: answer(69) });
    expect(stalled.status).toBe(502);
    expect(stalled.body.error.code).toBe("timeout");
    expect(commands).toEqual({ status: 200, body: { commands: [] } });
    expect(aliasCommands).toEqual(commands);
    for (const response of [failure, aliasFailure]) {
      expect(response.status).toBe(502);
      expect(response.body.error.code).toBe("timeout");
    }
    expect(calls.filter((call) => call === "worktree.open:fixture-source")).toHaveLength(2);
    expect(calls.filter((call) => call === "worktree.open:fixture-parent")).toHaveLength(2);
    expect(unexpected).toEqual([]);
  } finally {
    await app?.stop();
    for (const timer of timers) clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => daemon.close(() => resolve()));
    forgetTranscriptState();
    if (previousSocket === undefined) delete process.env.HERDR_SOCKET;
    else process.env.HERDR_SOCKET = previousSocket;
    rmSync(root, { recursive: true, force: true });
  }
}, 40_000);
