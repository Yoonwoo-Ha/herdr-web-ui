import { expect, it } from "bun:test";
import { join } from "node:path";
import { runMcpCommand } from "./mcp-server.ts";

const threadId = "01a27d18-5609-71b0-b04e-270e1e9c967f";
const uri = "ui://ovis/codex-statusline";
const request = (id: number, method: string, params: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
const read = (id: number, thread: unknown) => request(id, "resources/read", {
  uri, _meta: { "com.openai/codex-statusline-state": { thread, account: { name: "private-account" } } },
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  it.skipIf(process.platform === "win32")(`exits on ${signal} while the Codex status line is waiting on an open pipe`, async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "main.ts"), "mcp", "--codex-statusline"], {
      stdin: "pipe", stdout: "pipe", stderr: "inherit",
    });
    const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
    try {
      await child.stdin.write(request(1, "ping") + "\n");
      await child.stdin.flush();
      const { value } = await child.stdout.getReader().read();
      expect(JSON.parse(new TextDecoder().decode(value))).toMatchObject({ id: 1, result: {} });
      child.kill(signal);
      expect(await child.exited).toBe(0);
    } finally {
      clearTimeout(timeout);
      await child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await child.exited;
    }
  }, 10_000);
}

async function run(argv: string[], frames: string[]) {
  const lines: string[] = [];
  const errors: string[] = [];
  let clients = 0;
  async function* input() {
    const wire = frames.join("\n") + "\n";
    yield wire.slice(0, 13);
    yield wire.slice(13);
  }
  const status = await runMcpCommand(argv, {
    env: { OVIS_URL: "invalid", OVIS_TOKEN: "test-secret" },
    createClient() { clients++; throw new Error("unexpected client"); },
    stdin: input(), stdout: line => lines.push(line), stderr: line => errors.push(line),
  });
  expect(clients).toBe(0);
  expect([...lines, ...errors].join("")).not.toMatch(/private-account|test-secret|01a27d18-/);
  return { status, errors, lines };
}

it("serves only the Codex status line resource over stdio without an Ovis connection", async () => {
  const { status, errors, lines } = await run(["--codex-statusline"], [
    request(1, "initialize", { protocolVersion: "2025-06-18" }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    request(2, "tools/list"), request(3, "resources/list"), request(4, "resources/templates/list"),
    read(5, { id: threadId, name: "private-account" }),
    request(6, "tools/call", { name: "sessions.send" }), request(7, "tools/call", { name: "ovis_statusline" }),
    request(8, "resources/read", { uri: "ui://unrecognized" }),
  ]);
  expect(status).toBe(0);
  expect(errors).toEqual([]);
  const replies = lines.map(line => JSON.parse(line));
  expect(replies.map(r => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(replies[0].result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} } });
  expect(replies[1].result.tools).toHaveLength(1);
  expect(replies[1].result.tools[0]).toMatchObject({
    name: "ovis_statusline",
    _meta: { "openai/ui": { entrypoints: [{ type: "statusline", resourceUri: uri }] } },
  });
  expect(replies[2].result.resources).toMatchObject([{ uri, mimeType: "application/json" }]);
  expect(replies[3].result.resourceTemplates).toEqual([]);
  const [content] = replies[4].result.contents;
  expect(content).toMatchObject({ uri, mimeType: "application/json" });
  expect(JSON.parse(content.text)).toEqual({ type: "text", children: [expect.stringMatching(/^ov#[a-f0-9]{20}$/)] });
  for (const reply of replies.slice(5)) expect(reply.error).toBeDefined();
});

it("clears the marker when a valid thread snapshot is missing and rejects malformed frames", async () => {
  const { status, lines } = await run(["--stdio", "--codex-statusline"], [
    "{", request(1, "resources/read", null), request(2, "resources/read", { uri, _meta: null }),
    read(3, null), read(4, { id: [threadId] }), read(5, { id: threadId + "x" }), read(6, { id: 42 }),
  ]);
  expect(status).toBe(0);
  const replies = lines.map(line => JSON.parse(line));
  expect(replies).toHaveLength(7);
  expect(replies[0].error.code).toBe(-32700);
  expect(replies[1].error.code).toBe(-32602);
  for (const reply of replies.slice(2)) expect(reply.result.contents[0].text).toBe("null");
});

it("never combines Codex status line mode with HTTP, host options or SDK tool grants", async () => {
  for (const args of [
    ["--http", "--port", "0", "--token-env", "OVIS_TOKEN"], ["--url", "http://localhost"],
    ["--ovis-token-env", "OVIS_TOKEN"], ["--only", "sessions.*"], ["--read-only"], ["--codex-statusline"],
  ]) {
    const { status, errors, lines } = await run([...args, "--codex-statusline"], []);
    expect(status).toBe(2);
    expect(errors.join("")).toContain("--codex-statusline");
    expect(lines).toEqual([]);
  }
});
