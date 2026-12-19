/** Loaded only by the isolated child of scripts/fap-drivers.ts smoke. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawnHcConnect } from "../apps/host/herdr-core/hc-connect.ts";
import { NativeHcConnection } from "../apps/host/services/fap/native-hc.ts";
import { runBorrowedTask } from "../apps/host/services/fap/borrowed-worker.ts";
import { hostBridge } from "../apps/host/services/fap/bridge.ts";
import { OFFERED, READ_OFFERED, RETRY } from "../apps/host/services/fap/ops.ts";
import { isJsonObject } from "../packages/sdk/agents.ts";
import { createOvisClient, createWorkerPlan, type JsonObject, type OvisClient, type ThreadHandle } from "../packages/sdk/index.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

const pairs = [["agy", "default"], ["claude", "print"], ["codex", "exec"]] as const;
const timeout = () => AbortSignal.timeout(30_000);
const input = { cwd: process.cwd(), prompt: "Review the fixture.", permission_preset: "read-only", requests: "wait", parent: "none", handover: "none" } as const;
const root = dirname(process.cwd());

function checkOperations() {
  const schema = JSON.parse(readFileSync(join(root, "ops.json"), "utf8")) as {
    version: number; ops: { name: string; retry: string; access: string }[];
  };
  const registry = JSON.parse(readFileSync(join(homedir(), ".agents/skills/fap-drivers/scripts/src/ops/fap-ops.json"), "utf8")) as string[];
  assert.equal(schema.version, 1);
  assert.deepEqual(registry.sort(), Object.keys(RETRY).sort());
  assert.deepEqual(Object.fromEntries(schema.ops.map(op => [op.name, op.retry])), RETRY);
  assert.deepEqual(new Set(schema.ops.filter(op => op.access !== "full").map(op => op.name)), OFFERED);
  assert.deepEqual(new Set(["thread_list", "thread_read", "harnesses"]), READ_OFFERED);
}

function object(value: unknown): JsonObject {
  assert.ok(isJsonObject(value), "Expected a FAP object");
  return value;
}

async function readTurn(thread: ThreadHandle) {
  const result = await thread.read({ wait_ms: 20_000, signal: timeout() });
  assert.equal(object(result.turn).status, "success");
  const session = object(result.thread).session_id;
  assert.ok(typeof session === "string" && session.length > 0, "Missing native session ID");
  return session;
}

async function checkWorker(client: OvisClient, harness: string, surface: string) {
  const start = { ...input, harness, surface, idempotency_key: crypto.randomUUID() };
  const { thread, result } = await client.agents.create(start);
  try {
    const created = object(result.thread);
    assert.equal(created.surface, surface);
    assert.equal(created.permission_preset, input.permission_preset);
    assert.equal(created.requests, "wait");
    const first = await readTurn(thread);
    assert.equal((await client.agents.create(start)).thread.id, thread.id);
    const next = { message: "Continue.", idempotency_key: crypto.randomUUID() };
    const receipt = await thread.send(next);
    assert.equal((await thread.send(next)).turn_id, receipt.turn_id);
    assert.equal(await readTurn(thread), first);
    const turns = [];
    for await (const event of thread.subscribe({ replay: true, vocabulary: 2, until_idle: true, signal: timeout() })) {
      if (event.kind === "turn_ended") turns.push(event.turn_id);
    }
    assert.equal(new Set(turns).size, 2);
    assert.equal(turns.length, 2);
    assert.equal(turns[1], receipt.turn_id);
    console.log("PASS", harness, surface, "two turns, stable session, deduplication and replay");
  } finally {
    await thread.close({ force: true, signal: timeout() });
  }
}

async function checkApproval(client: OvisClient) {
  const { thread } = await client.agents.create({ ...input, harness: "asking" });
  try {
    for await (const event of thread.subscribe({ replay: true, vocabulary: 2, signal: timeout() })) {
      if (event.kind !== "request") continue;
      const requests = (await thread.read()).requests;
      assert.ok(Array.isArray(requests) && requests.length === 1);
      const request = object(requests[0]);
      assert.equal(request.request_kind, "permission");
      assert.equal(request.request_id, event.request_id);
      assert.ok(typeof request.request_id === "string");
      const digest = typeof request.digest === "string" ? request.digest : undefined;
      const answer = await thread.answerRequest(request.request_id, undefined, { option_id: "no", digest, signal: timeout() });
      assert.equal(answer.kind, "ok");
      const read = await thread.read({ wait_ms: 20_000, signal: timeout() });
      assert.equal(object(read.turn).status, "success");
      assert.deepEqual(read.requests, []);
      assert.ok(readFileSync(join(root, "events.ndjson"), "utf8").includes('\\"optionId\\":\\"no\\"'), "ACP fixture did not receive the rejection");
      console.log("PASS ACP permission request waited for the rejection");
      return;
    }
    throw new Error("Missing ACP request");
  } finally {
    await thread.close({ force: true, signal: timeout() });
  }
}

async function checkTasks(client: OvisClient) {
  const workspace = await client.workspaces.create({ cwd: input.cwd, label: "FAP smoke", signal: timeout() });
  try {
    const results = await Promise.allSettled(pairs.map(async ([agent, surface]) => {
      const request = {
        from: workspace.pane_id, key: crypto.randomUUID(), agent, backend: "fap",
        surface, permission: "read-only", prompt: "Review the fixture.",
      } as const;
      const task = await client.tasks.start(request);
      assert.equal((await client.tasks.start(request)).id, task.id);
      const result = await client.tasks.wait(task.id, { waitMs: 25_000, signal: timeout() });
      assert.equal(result.state, "done", `${agent} task failed: ${result.reason ?? result.state}`);
      assert.equal(result.workspaceId, workspace.workspace_id);
      assert.equal(result.backend, "fap");
      assert.equal(result.report?.outcome, "completed");
      assert.ok(result.threadId && result.turnId);
      const thread = client.agents.get(result.threadId);
      const read = await thread.read({ signal: timeout() });
      assert.equal(object(read.thread).harness, agent);
      assert.equal(object(read.turn).turn_id, result.turnId);
      assert.equal(object(read.turn).response, result.report?.summary);
      await thread.close({ signal: timeout() });
      console.log("PASS", agent, "tasks.start returned a single tracked worker and the correct turn report");
    }));
    for (const result of results) if (result.status === "rejected") throw result.reason;
    const pane = (await client.terminals.list({ passive: true, signal: timeout() })).find(row => row.pane_id === workspace.pane_id);
    const hostId = (await client.fapLink().hello(timeout())).host_id;
    assert.ok(pane && hostId);
    const destination = { client, hostId, from: pane.pane_id, terminalId: pane.terminal_id, workspaceId: pane.workspace_id, cwd: input.cwd };
    const first = { id: "inspect", pc: "here", choices: [{ agent: "agy", surface: "default" }], permission: "read-only", prompt: "Read this fixture." } as const;
    const plan = createWorkerPlan(crypto.randomUUID(), [first,
      { ...first, id: "summarize", after: ["inspect"], reportsFrom: ["inspect"], choices: [{ agent: "claude", surface: "print" }] },
    ], new Map([["here", destination]]));
    const done = await plan.advance({ waitMs: 25_000, signal: timeout() });
    assert.deepEqual(done.map(row => row.status), ["completed", "completed"],
      JSON.stringify(done.map(row => ({ status: row.status, reason: row.reason ?? row.task?.reason }))));
    for (const row of done) {
      assert.ok(row.task?.threadId);
      await client.agents.get(row.task.threadId).close({ signal: timeout() });
    }
    console.log("PASS dependency order and verified report handoff between background workers");
  } finally {
    await client.workspaces.close(workspace.workspace_id, { signal: timeout() });
  }
}

async function checkHost(tasks: boolean) {
  const { createServer } = await import("../apps/host/index.ts");
  const token = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: join(root, "host"), token, tailscaleOwner: null, machines: false, sidecar: false });
  const url = `http://127.0.0.1:${app.port}`;
  const client = createOvisClient({ url, token, fapMode: "operate" });
  const reader = createOvisClient({ url, token, fapMode: "read" });
  try {
    const hello = await client.fapLink().hello(timeout());
    assert.equal(hello.link, 1);
    assert.equal(hello.access, "operate");
    assert.equal(hello.preset_ceiling, "read-only");
    assert.deepEqual(new Set(hello.ops), OFFERED);
    assert.deepEqual(new Set((await reader.fapLink().hello(timeout())).ops), READ_OFFERED);
    const list = (await client.agents.harnesses({ signal: timeout() })).harnesses;
    assert.ok(Array.isArray(list));
    for (const [harness, surface] of pairs) {
      const row = object(list.find(entry => isJsonObject(entry) && entry.id === harness));
      assert.equal(row.available, true, `Unavailable fixture: ${harness}`);
      // The smoke VM does not need a running core. The catalog still has to describe this opt-in method.
      assert.ok(Array.isArray(row.surfaces));
      const interactive = object(row.surfaces.find(method => isJsonObject(method) && method.id === "terminal-interactive"));
      const capabilities = object(interactive.capabilities);
      assert.equal(capabilities.interactive_terminal, true);
      assert.deepEqual(capabilities.presets, ["full-access"]);
      assert.notEqual(object(row.capabilities).interactive_terminal, true);
      await checkWorker(client, harness, surface);
    }
    await checkApproval(client);
    if (tasks) await checkTasks(client);
  } finally {
    await Promise.allSettled([reader.close(), client.close()]);
    await hostBridge().close();
    await app.stop();
  }
}

/** The parent's timeout sends SIGTERM to this process. Let the owned session stop before exiting. */
export async function withSmokeSession(own: (check: () => Promise<void>) => Promise<void>, start: () => Promise<unknown>,
  check: () => Promise<void>): Promise<void> {
  const stopped = Promise.withResolvers<void>();
  let terminating = false;
  const stop = () => { terminating = true; stopped.resolve(); };
  process.on("SIGTERM", stop);
  try {
    await own(async () => {
      // The server is started by the import. Do not race its creation against its own teardown.
      await start();
      if (!terminating) await Promise.race([check(), stopped.promise]);
    });
  } finally {
    process.off("SIGTERM", stop);
  }
  if (terminating) throw new Error("The FAP task check was stopped.");
}

/** Exercise the actual installed SDK and a real, disposable core. No model or user's shell is involved. */
async function checkBorrowed(bin: string) {
  const socket = join(root, "hc.sock");
  assert.equal(process.env["HC_SOCKET"], socket);
  assert.ok(process.env["HC_SESSION"]?.startsWith("ovis-test-") && !existsSync(socket));
  writeFileSync(join(homedir(), ".config/fap-drivers/access.json"), JSON.stringify({ access: "operate", preset_ceiling: "full-access" }));
  const env = { ...process.env, SHELL: "/bin/bash" };
  let retired = false;
  const core = new NativeHcConnection(() => spawnHcConnect(bin, env), socket, () => retired);
  await withSmokeSession(async check => {
    try { await check(); }
    finally {
      retired = true;
      core.close();
      if (existsSync(socket)) assert.equal(Bun.spawnSync([bin, "server", "stop"], { env, timeout: 10_000 }).exitCode, 0);
    }
  }, () => core.hello(), async () => {
    const hello = await core.hello();
    const report = (state: string) => `printf '\\033]7501;state=${state}:app=agy\\033\\\\'`;
    const program = `stty -echo; ${report("idle")}; while IFS= read -r input; do echo "received $input"; done`;
    const started = await core.call("terminal.run", { argv: ["/bin/bash", "-c", program], cwd: input.cwd });
    const target = { terminal: started.address };
    const inspect = async () => ({ core_id: hello.core.id, conversation: "fixture", harness: "agy" as const,
      terminal: await core.call("terminal.get", target) });
    const deadline = Date.now() + 30_000;
    // HC reports foreground metadata separately from the CLI's first idle event.
    // Let the fixture reach a verified selection before taking the initial pin.
    let original = (await inspect()).terminal;
    while (original.status?.state !== "idle" || !original.foreground?.pid) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for the HC fixture");
      await Bun.sleep(40);
      original = (await inspect()).terminal;
    }
    const attach = await core.open("terminal.attach", { ...target, cols: 80, rows: 24 }, { onData() {}, onClose() {} });
    try {
      for (let index = 1; index <= 2; index++) {
        const message = "review-" + index;
        let deliveries = 0;
        await runBorrowedTask(crypto.randomUUID(), message, {
          inspect,
          async dispatch(request) {
            assert.equal(request.terminal.pid, original.pid);
            request.signal.throwIfAborted();
            deliveries++;
            attach.channel.write(request.message + "\r");
            const reply = "received " + message;
            while (!(await core.call("terminal.read", target)).text.includes(reply)) { if (Date.now() > deadline) throw new Error("Timed out waiting for the HC fixture"); await Bun.sleep(40); }
            return reply;
          },
        });
        assert.equal(deliveries, 1);
        const after = (await inspect()).terminal;
        assert.equal(after.pid, original.pid);
        assert.deepEqual(after.labels, original.labels);
        assert.equal(after.state, "live");
      }
    } finally { await attach.channel.close(); }
    console.log("PASS two borrowed assignments and releases kept the same HC terminal, process and labels");
  });
}

async function run(): Promise<void> {
  refuseHeavyHere("the public FAP host check");
  assert.equal(homedir(), join(root, "home"));
  for (const [name] of pairs) assert.equal(Bun.which(name), join(root, "bin", name), `Expected the isolated ${name} fixture`);
  checkOperations();
  if (!process.env["OVIS_HERDR_BIN"]) await checkHost(false);
  else {
    const { runOnOwnHerdr } = await import("./own-herdr.ts");
    await withSmokeSession(check => runOnOwnHerdr("the public FAP task check", check),
      () => import("./test-herdr.ts"), () => checkHost(true));
  }
  if (process.env["OVIS_FAP_NATIVE"] === "1" && process.env["OVIS_HC_BIN"]) await checkBorrowed(process.env["OVIS_HC_BIN"]);
}

if (import.meta.main) {
  try { await run(); } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
