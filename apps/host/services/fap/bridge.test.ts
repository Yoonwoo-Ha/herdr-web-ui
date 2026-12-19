import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Delivered } from "../../../../packages/fap-link/link.ts";
import { type Bridge, createBridge, EXIT_MS, FAILED_MS, QUIET_MS, type Timer } from "./bridge.ts";
import { type ChildPipe, type Command, spawnLinkServe } from "./link-serve.ts";

const fake = fileURLToPath(new URL("./link-serve.fake.ts", import.meta.url));
const UUID = "00000000-0000-7000-8000-0000000000c1";
const HOST = "00000000-0000-4000-8000-00000000fa11";

/** A timer the test fires by hand: what the bridge would wait for runs only when the test says so. */
function manualTimer() {
  const timers = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  const timer: Timer = {
    set: (run, ms) => { next += 1; timers.set(next, { run, ms }); return next; },
    clear: (handle) => { timers.delete(handle as number); },
  };
  return {
    timer,
    waiting: (ms: number) => [...timers.values()].filter((entry) => entry.ms === ms).length,
    fireFirst(ms: number) {
      const found = [...timers].find(([, entry]) => entry.ms === ms);
      if (found) { timers.delete(found[0]); found[1].run(); }
    },
    fire(ms: number) {
      for (const [handle, entry] of [...timers]) if (entry.ms === ms) { timers.delete(handle); entry.run(); }
    },
  };
}

let dirs: string[] = [];
let bridges: Bridge[] = [];
let children: ChildPipe[] = [];
afterEach(async () => {
  await Promise.all(bridges.map((bridge) => bridge.close()));
  // SIGKILL: a test that failed early may leave a child that ignores SIGTERM (the linger fake)
  for (const child of children) child.kill("SIGKILL");
  await Promise.all(children.map((child) => child.exited));
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = []; bridges = []; children = [];
});

function setup(env: Record<string, string> = {}, options: { timer?: Timer; callMs?: number; helloMs?: number; command?: () => Command; beforeHello?: (start: number) => Promise<void> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fap-bridge-"));
  dirs.push(dir);
  const record = join(dir, "record.ndjson");
  const bridge = createBridge({
    command: options.command ?? (() => ({ argv: [process.execPath, fake] })),
    spawn: (argv) => {
      const child = spawnLinkServe(argv, { env: { ...process.env, FAKE_RECORD: record, FAKE_STATE: join(dir, "starts"), ...env }, cwd: dir });
      if (!("reason" in child)) {
        const start = children.push(child);
        if (options.beforeHello) return {
          ...child,
          async write(line) {
            if (line.includes('"method":"hello"')) await options.beforeHello?.(start);
            await child.write(line);
          },
        };
      }
      return child;
    },
    ...(options.timer ? { timer: options.timer } : {}),
    pipe: { callMs: options.callMs ?? 120_000, helloMs: options.helloMs ?? 30_000 },
  });
  bridges.push(bridge);
  const lines = (): string[] => readFileSync(record, "utf8").trimEnd().split("\n");
  const sent = () => lines().filter((line) => line.startsWith("{\"jsonrpc\""));
  return { bridge, lines, sent };
}

describe("the bridge to link serve", () => {
  it("never writes a pinned operation to a different host or on a revoked grant", async () => {
    const { bridge, sent } = setup();
    let dispatched = false;
    const onDispatch = () => { dispatched = true; };
    const changed = await bridge.callOnHost("other", "thread_create", {}, { onDispatch });
    expect(changed).toMatchObject({ kind: "error", error: { details: { reason: "host_changed" } } });
    const denied = await bridge.callOnHost(HOST, "thread_create", {}, { onDispatch, allowed: () => false });
    expect(denied).toMatchObject({ kind: "error", error: { code: "scope_denied" } });
    expect(dispatched).toBe(false);
    expect(sent().filter(line => line.includes('"method":"call"'))).toHaveLength(0);
  });

  it("rechecks permission on each new pipe but marks dispatch once", async () => {
    const { bridge, sent } = setup({ FAKE_FIRST: "goodbye" });
    let dispatches = 0;
    let checks = 0;
    const result = await bridge.callOnHost(HOST, "thread_create", {}, {
      onDispatch() { dispatches++; },
      allowed: () => ++checks === 1,
    });
    expect(result).toMatchObject({ kind: "error", error: { code: "scope_denied" } });
    expect([dispatches, checks]).toEqual([1, 2]);
    expect(sent().filter(line => line.includes("thread_create"))).toHaveLength(1);
  });

  it("writes the frames as the spec writes them", async () => {
    const { bridge, sent } = setup();
    expect(await bridge.call("thread_create", { harness: "codex", prompt: "Run the full suite" })).toMatchObject({ kind: "ok", prompt: { turn_id: "t0001" } });
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok" });
    expect(await bridge.call("thread_send", { thread: UUID, message: "hi" })).toMatchObject({ kind: "ok", turn_id: "t0002" });
    await bridge.close();
    const frames = sent();
    expect(frames[0]).toBe("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"hello\",\"params\":{\"versions\":[1]}}");
    expect(JSON.parse(frames[1] ?? "")).toEqual({ jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_create", params: { harness: "codex", prompt: "Run the full suite" }, env_given: false, selector: "bare" } });
    expect(JSON.parse(frames[2] ?? "")).toEqual({ jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_list", params: {} } });
    expect(JSON.parse(frames[3] ?? "")).toMatchObject({ params: { op: "thread_send", env_given: false, selector: "exact" } });
    expect(frames.some((line) => line.includes("\"env\""))).toBe(false);
  });

  it("sends a call the host answered not dispatched once more on a fresh pipe, and it runs once", async () => {
    const { bridge, sent } = setup({ FAKE_FIRST: "goodbye" });
    expect(await bridge.call("thread_send", { thread: UUID, message: "hi" })).toMatchObject({ kind: "ok", turn_id: "t0002" });
    const sends = sent().filter((line) => line.includes("thread_send"));
    expect(sends).toHaveLength(2);
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok", start: 2 });
  });

  it("sends a read the pipe lost once more on a fresh pipe", async () => {
    const { bridge } = setup({ FAKE_FIRST: "stall" }, { callMs: 300 });
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok", start: 2 });
  });

  it("releases an aborted read during replacement hello without dropping another reader or dispatching late", async () => {
    const clock = manualTimer();
    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const { bridge, sent } = setup({ FAKE_OPS: JSON.stringify(["thread_read", "thread_list"]), FAKE_FIRST: "stall" }, {
      timer: clock.timer, callMs: 300,
      async beforeHello(start) {
        if (start === 2) { opening.resolve(); await resume.promise; }
      },
    });
    const stop = new AbortController();
    const read = bridge.callOnHost(HOST, "thread_read", { thread: UUID }, { signal: stop.signal });
    await opening.promise;
    const other = bridge.call("thread_list", {});
    stop.abort();
    try {
      expect(await read).toMatchObject({ kind: "error", error: { details: { reason: "aborted", link: { phase: "not_reached" } } } });
      expect(bridge.status().state).toBe("starting");
    } finally { resume.resolve(); }
    expect(await other).toMatchObject({ kind: "ok", start: 2 });
    expect(sent().filter(line => line.includes("thread_read"))).toHaveLength(1);
    expect(clock.waiting(QUIET_MS)).toBe(1);
  });

  it("answers a write the pipe lost as delivery_unknown and sends it once", async () => {
    const { bridge, sent } = setup({ FAKE_FIRST: "stall" }, { callMs: 300 });
    const answer = await bridge.call("thread_send", { thread: UUID, message: "hi" });
    expect(answer).toMatchObject({ kind: "error", error: { code: "device_unavailable", details: { reason: "delivery_unknown", prior_effect: true, link: { phase: "unanswered" } } } });
    expect(answer.kind === "error" && answer.error.details?.["lost"]).toBeUndefined();
    expect(sent().filter((line) => line.includes("thread_send"))).toHaveLength(1);
  });

  it("starts a fresh child at the next request after the child exits", async () => {
    const { bridge } = setup({ FAKE_FIRST: "exit_after_call" });
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok", start: 1 });
    await children[0]?.exited;
    expect(children).toHaveLength(1);
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok", start: 2 });
  });

  it("retires a pipe quiet for QUIET_MS, and starts fresh at the next request", async () => {
    const clock = manualTimer();
    const { bridge } = setup({}, { timer: clock.timer });
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok", start: 1 });
    expect(QUIET_MS).toBe(55_000);
    expect(clock.waiting(QUIET_MS)).toBe(1);
    clock.fire(QUIET_MS);
    expect(await children[0]?.exited).toBe(0);
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok", start: 2 });
  });

  it("keeps the pipe while a stream is open, and lets it go quiet once the stream ends", async () => {
    const clock = manualTimer();
    const { bridge } = setup({}, { timer: clock.timer });
    const seen: Delivered[] = [];
    for await (const event of bridge.subscribe({ thread: UUID, replay: true })) {
      if (seen.length === 0) expect(clock.waiting(QUIET_MS)).toBe(0);
      seen.push(event);
    }
    expect(seen.map((event) => event.kind)).toEqual(["cursor", "turn_started", "assistant", "turn_ended"]);
    expect(clock.waiting(QUIET_MS)).toBe(1);
  });

  it("remembers a start that failed for FAILED_MS, and resolves the command again after", async () => {
    const clock = manualTimer();
    let asked = 0;
    const { bridge } = setup({}, { timer: clock.timer, command: () => { asked += 1; return { reason: "not_installed", detail: "/home/u/cli.ts" }; } });
    const refusal = { kind: "error", error: { code: "device_unavailable", details: { reason: "not_installed", link: { phase: "not_reached" } } } };
    expect(await bridge.call("thread_list", {})).toMatchObject(refusal);
    expect(await bridge.call("thread_list", {})).toMatchObject(refusal);
    expect(asked).toBe(1);
    expect(bridge.status()).toEqual({ state: "failed", reason: "not_installed", detail: "/home/u/cli.ts" });
    clock.fire(FAILED_MS);
    await bridge.call("thread_list", {});
    expect(asked).toBe(2);
  });

  it("answers link_serve_missing for a skill from before link serve: usage on stderr, nothing on stdout, exit 2", async () => {
    const { bridge } = setup({}, { command: () => ({ argv: [process.execPath, "-e", "console.error('usage: cli.ts call <op>'); process.exit(2)"] }) });
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "error", error: { code: "unsupported", details: { reason: "link_serve_missing" } } });
  });

  it("ends a child that ignores close and SIGTERM: SIGTERM after EXIT_MS, then SIGKILL", async () => {
    const clock = manualTimer();
    const { bridge, sent } = setup({ FAKE_MODE: "linger" }, { timer: clock.timer });
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok" });
    await bridge.close();
    expect(sent().at(-1)).toBe("{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"close\",\"params\":{}}");
    const child = children[0];
    let ended = false;
    void child?.exited.then(() => { ended = true; });
    expect(clock.waiting(EXIT_MS)).toBe(1);
    clock.fire(EXIT_MS);
    expect(clock.waiting(EXIT_MS)).toBe(1);
    expect(ended).toBe(false);
    clock.fire(EXIT_MS);
    await child?.exited;
    expect(ended).toBe(true);
  });

  it("ends a stalled child that ignores SIGTERM with SIGKILL, and answers the stalled write delivery_unknown", async () => {
    const clock = manualTimer();
    const { bridge } = setup({ FAKE_MODE: "stall_linger" }, { timer: clock.timer, callMs: 300 });
    expect(await bridge.call("thread_send", { thread: UUID, message: "hi" })).toMatchObject({ kind: "error", error: { details: { reason: "delivery_unknown", prior_effect: true } } });
    const child = children[0];
    let ended = false;
    void child?.exited.then(() => { ended = true; });
    expect(clock.waiting(EXIT_MS)).toBeGreaterThanOrEqual(1);
    clock.fire(EXIT_MS);
    expect(ended).toBe(false);
    clock.fire(EXIT_MS);
    await child?.exited;
    expect(ended).toBe(true);
  });

  it("remembers a start whose child never answers hello, and spawns no second child meanwhile", async () => {
    const { bridge } = setup({ FAKE_MODE: "mute" }, { helloMs: 200 });
    const refusal = { kind: "error", error: { details: { reason: "hello_failed", link: { phase: "not_reached" } } } };
    expect(await bridge.call("thread_list", {})).toMatchObject(refusal);
    expect(await bridge.call("thread_list", {})).toMatchObject(refusal);
    expect(children).toHaveLength(1);
    expect(bridge.status()).toMatchObject({ state: "failed", reason: "hello_failed" });
  });

  it("cancels a stream on return(), and the pipe goes quiet once nothing else is on it", async () => {
    const clock = manualTimer();
    const { bridge, sent } = setup({}, { timer: clock.timer });
    const values = bridge.subscribe({ thread: "many", replay: true })[Symbol.asyncIterator]();
    expect(await values.next()).toMatchObject({ done: false, value: { kind: "cursor" } });
    expect(clock.waiting(QUIET_MS)).toBe(0);
    await values.return?.();
    expect(clock.waiting(QUIET_MS)).toBe(1);
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "ok" });
    expect(sent().map((line) => JSON.parse(line) as unknown)).toContainEqual({ jsonrpc: "2.0", method: "cancel", params: { id: 2 } });
  });

  it("never resends on a reason the host itself answered, even not_sent", async () => {
    const { bridge, sent } = setup();
    expect(await bridge.call("thread_send", { thread: "says-not-sent", message: "hi" })).toMatchObject({ kind: "error", error: { details: { reason: "not_sent" } } });
    expect(sent().filter((line) => line.includes("thread_send"))).toHaveLength(1);
  });

  it("refuses params the pipe cannot carry before it starts a child", async () => {
    const { bridge } = setup();
    expect(await bridge.call("thread_list", [] as never)).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
    expect(await bridge.call("thread_list", { wait_ms: -1 })).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
    expect(children).toHaveLength(0);
  });

  it("gives two callers of one failed start the same reason, and starts one child", async () => {
    const { bridge } = setup({}, { command: () => ({ argv: [process.execPath, "-e", "console.error('usage: cli.ts call <op>'); process.exit(2)"] }) });
    const answers = await Promise.all([bridge.call("thread_list", {}), bridge.call("thread_list", {})]);
    for (const answer of answers) expect(answer).toMatchObject({ kind: "error", error: { details: { reason: "link_serve_missing" } } });
    expect(children).toHaveLength(1);
  });

  it("lets an earlier failure's timer expire that failure only", async () => {
    const clock = manualTimer();
    const { bridge } = setup({}, { timer: clock.timer, command: () => ({ argv: [process.execPath, "-e", "console.error('usage: cli.ts call <op>'); process.exit(2)"] }) });
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "error", error: { details: { reason: "link_serve_missing" } } });
    expect(clock.waiting(FAILED_MS)).toBe(2);
    clock.fireFirst(FAILED_MS);
    expect(bridge.status()).toMatchObject({ state: "failed", reason: "link_serve_missing" });
    clock.fireFirst(FAILED_MS);
    expect(bridge.status()).toEqual({ state: "none" });
  });

  it("ends a stream whose signal aborts while the child is still starting", async () => {
    const { bridge } = setup({ FAKE_MODE: "mute" });
    const stop = new AbortController();
    const values = bridge.subscribe({ thread: UUID, signal: stop.signal })[Symbol.asyncIterator]();
    const next = values.next();
    stop.abort();
    expect(await next).toEqual({ done: true, value: undefined });
  });

  it("refuses every call after close, starting nothing", async () => {
    const { bridge } = setup();
    await bridge.close();
    expect(await bridge.call("thread_list", {})).toMatchObject({ kind: "error", error: { details: { reason: "link_closed" } } });
    expect(children).toHaveLength(0);
  });
});
