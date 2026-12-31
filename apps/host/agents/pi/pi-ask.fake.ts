import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PiAskBridgeState, PiAskSubmitReply, PiAskSubmitRequest } from "../../../../packages/protocol/pi-ask-bridge.ts";
import fixture from "../../fixtures/pi-ask-user-1.2.0-bridge.json";
import { socketAddress } from "../../herdr/legacy/socket.ts";
import { lockWindowsOwnerOnlyAcl } from "../../platform/windows-private-acl.ts";

/**
 * The pid the fake herdr reports for the pane's pi. Above any pid_max (Linux allows none over
 * 2 ** 22), so no process or thread of this host is at it, or at the pids counted up from it: the
 * server reads /proc/<pid>/environ for a pi's agent directory, and a live one there would answer
 * with its own instead of leaving the test's.
 */
export const PID = 2 ** 22 + 4242;
export const posix = process.platform !== "win32";

interface Bridge {
  state: PiAskBridgeState;
  reply: PiAskSubmitReply | ((request: PiAskSubmitRequest) => PiAskSubmitReply);
  submits: PiAskSubmitRequest[];
  broken?: boolean;
}

/** A pane whose pi has pi-ask's recorded form open, and what a test may change of it. */
export interface PiAskPane {
  id: string;
  status: string;
  foreground: number;
  onState?: (() => void) | undefined;
  keys: string[];
  onScreen?: (() => void) | undefined;
  screen?: string | undefined;
  foregroundList?: number[] | undefined;
  argv?: string[] | undefined;
  others: Map<number, PiAskBridgeState>;
  bridge: Bridge;
  session: string;
  root: string;
}

/** Runs `run` beside a herdr that has such a pane and beside Ovis's extension in its pi, both played on sockets of their own. */
export async function withPiAsk(run: (pane: PiAskPane) => Promise<void>, options: { bridge?: boolean; written?: boolean; others?: number[] } = {}): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pau-"));
  const id = `pi-ask-user-${randomUUID()}`;
  const store = join(root, "sessions", "--proj--");
  mkdirSync(store, { recursive: true });
  const session = join(store, "2026-10-28T06-40-21-815Z_268a1f60-5ac8-45fa-8ecc-5a6b3a0ecdd7.jsonl");
  if (options.written !== false) writeFileSync(session, fixture.transcript.slice(0, 4).map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  const selection = { generation: randomUUID(), leaf: fixture.transcript[3]!.id };
  const bridge: Bridge = { state: { ...structuredClone(fixture.state), pid: PID, sessionFile: session, selection } as PiAskBridgeState, reply: fixture.accepted.reply as PiAskSubmitReply, submits: [] };
  const serveBridge = (socketPath: string, pid: number, fetchHandler: (request: Request) => Response | Promise<Response>) => {
    if (posix) return Bun.serve({ unix: socketPath, fetch: fetchHandler });
    lockWindowsOwnerOnlyAcl(dirname(socketPath), "directory");
    const token = randomBytes(32).toString("hex");
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => request.headers.get("authorization") === `Bearer ${token}`
        ? fetchHandler(request)
        : new Response(null, { status: 401 }),
    });
    writeFileSync(socketPath, `${JSON.stringify({ version: 1, pid, port: server.port, token })}\n`);
    return server;
  };
  const served = options.bridge === false ? null : (() => {
    mkdirSync(join(root, "herdr-web-ui-ask"), { mode: 0o700 });
    return serveBridge(join(root, "herdr-web-ui-ask", `${PID}.sock`), PID, async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/v1/state") {
        pane.onState?.();
        if (bridge.broken) return new Response("broken", { status: 500 });
        return Response.json(bridge.state);
      }
      const submit = await request.json() as PiAskSubmitRequest;
      bridge.submits.push(submit);
      return Response.json(typeof bridge.reply === "function" ? bridge.reply(submit) : bridge.reply);
    });
  })();

  const others = new Map((options.others ?? []).map((pid) => [pid, { version: 1, pid, sessionFile: session, flows: [], openCalls: [] } as PiAskBridgeState]));
  const otherServers = [...others.keys()].map((pid) => serveBridge(
    join(root, "herdr-web-ui-ask", `${pid}.sock`),
    pid,
    () => Response.json(others.get(pid)),
  ));
  const pane: PiAskPane = { id, status: "blocked", foreground: PID, keys: [], others, bridge, session, root };
  const sockets = new Set<Socket>();
  const herdr = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      if (!buffer.includes("\n")) return;
      const request = JSON.parse(buffer.split("\n")[0]!) as { id: string; method: string; params?: { keys?: string[]; text?: string } };
      const reply = (result: unknown) => socket.end(JSON.stringify({ id: request.id, result }) + "\n");
      if (request.method === "session.snapshot") return reply({ snapshot: { panes: [{ pane_id: id, agent: "pi", agent_status: pane.status, terminal_id: id, focused: false }], layouts: [] } });
      if (request.method === "pane.read") {
        pane.onScreen?.();
        return reply({ read: { text: pane.screen ?? fixture.screen } });
      }
      if (request.method === "pane.get") return reply({ pane: { pane_id: id, scroll: { offset_from_bottom: 0 } } });
      if (request.method === "pane.process_info") return reply({ process_info: { foreground_processes: (pane.foregroundList ?? [pane.foreground, ...others.keys()]).map((pid) => ({ pid, argv: pane.argv ?? ["pi"] })) } });
      if (request.method === "pane.send_keys" || request.method === "pane.send_text") {
        pane.keys.push(...(request.params?.keys ?? [`text:${request.params?.text}`]));
        return reply({});
      }
      if (request.method === "agent.get") return reply({ agent: { agent: "pi", agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: session } } });
      socket.end(JSON.stringify({ id: request.id, error: { code: "unexpected_fixture_rpc", message: `Unexpected test RPC ${request.method}` } }) + "\n");
    });
  });
  const endpoint = socketAddress(join(root, "herdr.sock"));
  await new Promise<void>((resolve, reject) => { herdr.once("error", reject); herdr.listen(endpoint, resolve); });
  const saved = { socket: process.env["HERDR_SOCKET"], agentDir: process.env["PI_CODING_AGENT_DIR"], store: process.env["PI_CODING_AGENT_SESSION_DIR"] };
  process.env["HERDR_SOCKET"] = endpoint;
  process.env["PI_CODING_AGENT_DIR"] = root;
  delete process.env["PI_CODING_AGENT_SESSION_DIR"];
  const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  try { await run(pane); } finally {
    restore("HERDR_SOCKET", saved.socket);
    restore("PI_CODING_AGENT_DIR", saved.agentDir);
    restore("PI_CODING_AGENT_SESSION_DIR", saved.store);
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => herdr.close(() => resolve()));
    await served?.stop(true);
    for (const server of otherServers) await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}
