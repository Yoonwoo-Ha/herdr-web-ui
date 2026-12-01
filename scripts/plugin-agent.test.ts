import { expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

it.each([
  { verb: "send", contract: "fap/1", words: ["one task", "--key", "k"], args: { task: "one task", key: "k" }, kind: "accepted" },
  { verb: "send", contract: "fap/1", words: ["--question-id", "question.7.test.0", "--choices", "0,2"], args: { answer: { question_id: "question.7.test.0", choices: [0, 2] } }, kind: "answered" },
  { verb: "answer", contract: "ovis-harness/0", words: ["--question-id", "question.7.test.0", "--choices", "0,2"], args: { question_id: "question.7.test.0", choices: [0, 2] }, kind: "answered" },
])("ovis agent $verb ($contract) uses the run's private door, not the install's HTTP credential", async ({ verb, contract, words, args, kind }) => {
  const dir = mkdtempSync(join(tmpdir(), "agent-cli-"));
  const socket = join(dir, "broker.sock"), tokenFile = join(dir, "token");
  writeFileSync(tokenFile, "test-only-token");
  const requests: unknown[] = [];
  const server = createServer(s => s.once("data", b => {
    requests.push(JSON.parse(b.toString()));
    s.end(`${JSON.stringify({ contract, kind })}\n`);
  }));
  try {
    await new Promise<void>(ready => server.listen(socket, ready));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "plugin.ts"), "agent", verb, "t42", ...words, "--json"], {
      env: { HOME: dir, PATH: process.env.PATH, OVIS_AGENT_SOCKET: socket, OVIS_AGENT_TOKEN_FILE: tokenFile }, stdout: "pipe", stderr: "pipe",
    });
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ kind });
    expect(requests).toEqual([{ contract, id: 1, token: "test-only-token", verb, args: { session: "t42", ...args } }]);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

it.each([
  { how: "--params", words: ["--params", '{"thread":"t42","message":"one task","idempotency_key":"k"}'], stdin: undefined },
  { how: "stdin", words: [], stdin: '{"thread":"t42","message":"one task","idempotency_key":"k"}' },
])("ovis agent call makes one FAP call with its parameters from $how, through the run's private door", async ({ words, stdin }) => {
  const dir = mkdtempSync(join(tmpdir(), "agent-cli-"));
  const socket = join(dir, "broker.sock"), tokenFile = join(dir, "token");
  writeFileSync(tokenFile, "test-only-token");
  const requests: unknown[] = [];
  const server = createServer(s => s.once("data", b => {
    requests.push(JSON.parse(b.toString()));
    s.end(`${JSON.stringify({ kind: "ok", thread: "t42", turn_id: "c1.1" })}\n`);
  }));
  try {
    await new Promise<void>(ready => server.listen(socket, ready));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "plugin.ts"), "agent", "call", "thread_send", ...words], {
      env: { HOME: dir, PATH: process.env.PATH, OVIS_AGENT_SOCKET: socket, OVIS_AGENT_TOKEN_FILE: tokenFile }, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe",
    });
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(JSON.parse(output)).toEqual({ kind: "ok", thread: "t42", turn_id: "c1.1" });
    expect(requests).toEqual([{ contract: "fap", id: 1, token: "test-only-token", verb: "thread_send", args: { thread: "t42", message: "one task", idempotency_key: "k" } }]);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("ovis agent call answers a call Ovis does not offer as unsupported, naming it (FAP spec: Schema)", async () => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "plugin.ts"), "agent", "call", "thread_retract", "--params", '{"thread":"t42","turn_id":"c1.q1"}'], {
    env: { HOME: tmpdir(), PATH: process.env.PATH }, stdout: "pipe", stderr: "pipe",
  });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(1);
  expect(JSON.parse(output)).toMatchObject({ kind: "error", error: { code: "unsupported", details: { op: "thread_retract" } } });
});
