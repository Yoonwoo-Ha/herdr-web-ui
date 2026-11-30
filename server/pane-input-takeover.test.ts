import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useAgentToolHub } from "./agent-tools/launch.ts";
import type { AgentToolHub } from "./agent-tools/hub.ts";
import { handlePaneRequest } from "./pane-routes.ts";

// A person typing into a pane over HTTP (/api/pane/input, /api/pane/keys) holds an agent's FAP child there, as the chat
// and the terminal already do (G9): the parent's next send is refused taken_over. Closing one (/api/pane/close) is
// written as the person's close.
let root: string;
let listener: ReturnType<typeof Bun.listen>;
let socketBefore: string | undefined;
let held: string[];
let order: string[];
let closed: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ovis-input-takeover-"));
  held = []; order = []; closed = [];
  socketBefore = process.env["HERDR_SOCKET"];
  const socket = join(root, "herdr.sock");
  process.env["HERDR_SOCKET"] = socket;
  listener = Bun.listen<{ buffer: string }>({
    unix: socket,
    socket: {
      open(socket) { socket.data = { buffer: "" }; },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString();
        if (!socket.data.buffer.includes("\n")) return;
        const request = JSON.parse(socket.data.buffer) as { id: string; method: string; params?: Record<string, unknown> };
        const id = String(request.params?.["pane_id"] ?? "");
        if (request.method.startsWith("pane.send")) order.push(`write ${id}`);
        if (request.method === "pane.close" && id === "w:gone") return void socket.end(`${JSON.stringify({ id: request.id, error: { code: "pane_not_found", message: "no such pane" } })}\n`);
        const result = request.method === "pane.get" ? { pane: { pane_id: id, workspace_id: "w", tab_id: "w:t1", terminal_id: id, cwd: root, focused: false, revision: 0, agent: "codex", agent_status: "idle" } } : {};
        socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
      },
    },
  });
  useAgentToolHub({ personTyped: (pane: string) => { held.push(pane); order.push(`held ${pane}`); }, personClosed: (pane: string, who: string) => { closed.push(`${pane} by ${who}`); } } as unknown as AgentToolHub);
});

afterEach(() => {
  useAgentToolHub(null);
  listener.stop(true);
  if (socketBefore === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = socketBefore;
  rmSync(root, { recursive: true, force: true });
});

const post = async (path: string, body: unknown, closer?: string) => {
  const url = new URL(`http://localhost${path}`);
  return (await handlePaneRequest(new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), url, path, closer === undefined ? {} : { closer }))!.status;
};

it("a pane a person closes over HTTP is written as their close, and a close herdr refused writes nothing", async () => {
  expect(await post("/api/pane/close", { pane_id: "w:p6" }, "phone")).toBe(200);
  expect(await post("/api/pane/close", { pane_id: "w:gone" }, "phone")).not.toBe(200);
  expect(closed).toEqual(["w:p6 by phone"]);
});

it("text or keys a person sends over HTTP make an agent's child in that pane theirs, and a refused request does not", async () => {
  expect(await post("/api/pane/input", { pane_id: "w:p1", text: "hello" })).toBe(200);
  expect(await post("/api/pane/keys", { pane_id: "w:p2", keys: ["esc"] })).toBe(200);
  expect(await post("/api/pane/keys", { pane_id: "w:p3", keys: "esc" })).toBe(400);
  expect(held).toEqual(["w:p1", "w:p2"]);
});

it("hands the child over before the first key lands, and an empty list of keys hands nothing over", async () => {
  expect(await post("/api/pane/keys", { pane_id: "w:p4", keys: [] })).toBe(200);
  expect(held).toEqual([]);
  expect(await post("/api/pane/keys", { pane_id: "w:p5", keys: ["a"] })).toBe(200);
  expect(order.filter((line) => line.endsWith("w:p5"))[0]).toBe("held w:p5");
});
