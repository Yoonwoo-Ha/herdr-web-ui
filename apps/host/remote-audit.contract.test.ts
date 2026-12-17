/**
 * The remote action log through the server's own route table and socket: a relay device's action and an MCP client's
 * call each leave a redacted line in the state folder, and the owner's own request at this PC leaves none.
 */
import { afterAll, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "./index.ts";
import { handleRequest, type ServerContext } from "./routes/dispatch.ts";
import { AUDIT_FILE } from "./services/access/audit-log.ts";
import { bounded, deferred } from "./relay/test-helpers.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-remote-audit-"));
const server = createServer({ port: 0, hostname: "127.0.0.1", token: "", stateDir: root, tailscaleOwner: null, machines: false, sidecar: false });
afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

const lines = () => existsSync(join(root, AUDIT_FILE))
  ? readFileSync(join(root, AUDIT_FILE), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
  : [];
const guard = { "x-herdr-machine": "1", "content-type": "application/json" };

/** Resolves once the log has written a line `what`: a line is written after the answer, never holding it up. */
function lineWritten(what: string): Promise<void> {
  const audit = server.context.services.auditLog;
  const written = deferred<void>();
  const write = audit.write.bind(audit);
  audit.write = (entry) => {
    write(entry);
    if (entry.what === what) { audit.write = write; written.resolve(); }
  };
  return bounded(written.promise, 10_000, `the line ${what}`);
}
const split = JSON.stringify({ pane_id: "w9:p9", direction: "up", note: "hunter2" });

it("logs a relay device's action and an MCP call, redacted, and nothing of the owner's own", async () => {
  const own = await fetch(`http://127.0.0.1:${server.port}/api/pane/split`, { method: "POST", headers: guard, body: split });
  expect(own.status).toBe(400);
  expect(lines()).toEqual([]);

  const mcpLine = lineWritten("POST /api/pane/split");
  const mcp = await fetch(`http://127.0.0.1:${server.port}/api/pane/split`, { method: "POST", body: split,
    headers: { ...guard, "x-ovis-client": "mcp:claude-code", "x-ovis-tool": "panes.split" } });
  expect(mcp.status).toBe(400);
  await mcpLine;

  const device = { id: "0123456789abcdef", label: "Phone", role: "drive" as const };
  const ctx: ServerContext = { ...server.context, peer: { kind: "relay", device, sessionId: "s", serverId: "0123456789abcdef0123456789abcdef", key: "" }, requestIP: () => null, timeout: () => {} };
  const relayLine = lineWritten("POST /api/pane/split");
  const relayed = await handleRequest(new Request("https://relay.ovis.invalid/api/pane/split", { method: "POST", headers: guard, body: split }), ctx);
  expect(relayed?.status).toBe(400);
  await relayLine;

  expect(lines().map(({ at: _at, ...line }) => line)).toEqual([
    { who: { via: "local" }, client: "mcp:claude-code", tool: "panes.split", what: "POST /api/pane/split", target: { pane: "w9:p9" }, outcome: "refused", status: 400 },
    { who: { via: "relay", device: device.id, label: "Phone" }, what: "POST /api/pane/split", target: { pane: "w9:p9" }, outcome: "refused", status: 400 },
  ]);
  expect(readFileSync(join(root, AUDIT_FILE), "utf8")).not.toContain("hunter2");
});

it("logs a WebSocket frame of a program that names itself, without the text it typed", async () => {
  const before = lines().length;
  const submitLine = lineWritten("ws submit");
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers: { "x-ovis-client": "ovis-sdk" } } as unknown as string[]);
  const opened = deferred<void>();
  ws.addEventListener("message", (event) => { if ((JSON.parse(String(event.data)) as { type: string }).type === "features") opened.resolve(); });
  await bounded(opened.promise, 10_000, "the socket's features");
  ws.send(JSON.stringify({ type: "submit", id: 1, pane_id: "w9:p9", text: "hunter2 is my password", payload: "hunter2 is my password" }));
  await submitLine;
  ws.close();
  const added = lines().slice(before).map(({ at: _at, outcome: _outcome, ...line }) => line);
  expect(added).toEqual([
    { who: { via: "local" }, client: "ovis-sdk", what: "GET /ws", status: 101 },
    { who: { via: "local" }, client: "ovis-sdk", what: "ws submit", target: { pane: "w9:p9" } },
  ]);
  expect(readFileSync(join(root, AUDIT_FILE), "utf8")).not.toContain("hunter2");
});
