import { afterAll, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RENAMED } from "../../apps/host/platform/legacy-env.ts";
import * as windowsStart from "../../apps/host/herdr-host/windows-herdr-start.ts";
import { spawnHcConnect } from "../../apps/host/herdr-core/hc-connect.ts";
import { HcConnection, HcError, HcReplyError } from "./connection.ts";
import { FakeHcCore } from "./core.fake.ts";

it("checks the running version on each handshake before writing a queued command", async () => {
  const modern = new FakeHcCore();
  const old = new FakeHcCore({ version: "0.1.22" });
  let target = modern;
  const hc = new HcConnection(() => target.transport());
  try {
    await hc.call("terminal.list", {});
    hc.close();
    target = old;
    await expect(hc.call("terminal.run", { argv: ["sh"] })).rejects.toMatchObject({
      kind: "bad_hello", message: expect.stringContaining("herdr-core 0.1.23 or newer"),
    });
    expect(old.log.filter((entry) => entry.what === "call" && entry.method !== "hello")).toEqual([]);
    target = modern;
    expect((await hc.call("terminal.list", {})).terminals).toEqual([]);
  } finally { hc.close(); }
});

const dir = mkdtempSync(join(tmpdir(), "ovis-hc-connect-env-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** what a fake `hc connect` was started with: the env a core it starts (`hc serve`) would hand every pane */
async function connectEnv(env?: Record<string, string | undefined>): Promise<Record<string, string>> {
  const out = join(dir, `env-${crypto.randomUUID()}`);
  const bin = join(dir, `hc-${crypto.randomUUID()}`);
  writeFileSync(bin, `#!/bin/sh\nenv > '${out}'\n`);
  chmodSync(bin, 0o755);
  await spawnHcConnect(bin, env).exited;
  return Object.fromEntries(readFileSync(out, "utf8").split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

it.skipIf(process.platform === "win32")("runs hc connect without the server's own variables, keeping the user's", async () => {
  // regression (#3336): a core `hc connect` started gave every pane Ovis's PORT, so a dev server there took Ovis's port
  // and the token under its name from before the rename, which a shell set up for an earlier install may still export
  const server = { PORT: "7317", HOST: "100.64.0.1", OVIS_BOOT_ID: "boot", OVIS_TOKEN: "secret", [Object.keys(RENAMED).find((legacy) => RENAMED[legacy] === "OVIS_TOKEN")!]: "old-secret", HERDR_PLUGIN_ID: "devswha.herdr-web-ui",
    // the herdr pane Ovis was started from: an agent in a core's pane would take that pane's reports (#3260)
    HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_TAB_ID: "w1:t1", HERDR_WORKSPACE_ID: "w1", HERDR_SOCKET_PATH: join(dir, "herdr.sock"), HERDR_AGENT: "claude", HERDR_BIN_PATH: "/usr/bin/herdr" };
  const user = { HC_SOCKET: join(dir, "hc.sock"), XDG_RUNTIME_DIR: join(dir, "run"), LANG: "ko_KR.UTF-8", SSH_AUTH_SOCK: join(dir, "agent.sock"), PATH: process.env["PATH"] ?? "/usr/bin:/bin" };
  const leaked = (env: Record<string, string>) => Object.keys(server).filter((name) => name in env);
  const given = await connectEnv({ ...server, ...user });
  expect(leaked(given)).toEqual([]);
  expect(given).toMatchObject(user);
  const saved = Object.fromEntries(Object.keys({ ...server, ...user }).map((name) => [name, process.env[name]]));
  Object.assign(process.env, server, user);
  try {
    const inherited = await connectEnv();
    expect(leaked(inherited)).toEqual([]);
    expect(inherited).toMatchObject(user);
  } finally {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

it.skipIf(process.platform === "win32").each([
  ["starts a missing core outside Ovis, with only hc's settings over the user's own environment, then connects", false, 1, true],
  ["leaves a running core to hc connect", true, 1, false],
  ["leaves a services-session Ovis (no desktop) to hc connect's own start, and its refusals", false, 0, false],
] as const)("on Windows %s", async (_name, running, session, started) => {
  // regression (W20b): a core `hc connect` started was Ovis's descendant, and stopping Ovis (`taskkill /T`) ended it
  const flag = join(dir, `core-${crypto.randomUUID()}`);
  const connected = join(dir, `connected-${crypto.randomUUID()}`);
  const bin = join(dir, `hc-${crypto.randomUUID()}`);
  writeFileSync(bin, `#!/bin/sh\nif [ "$1 $2" = "server status" ]; then [ -f '${flag}' ] && echo '{"pid":42}' && exit 0; exit 1; fi\nif [ "$1" = connect ]; then touch '${connected}'; fi\n`);
  chmodSync(bin, 0o755);
  if (running) writeFileSync(flag, "");
  const starts: unknown[][] = [];
  const spies = [
    spyOn(windowsStart, "windowsSessionId").mockReturnValue(session),
    spyOn(windowsStart, "startInteractiveWindowsHerdr").mockImplementation(async (...args) => { starts.push(args.slice(0, 2).concat([args[3]])); writeFileSync(flag, ""); return "started"; }),
  ];
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  try {
    await spawnHcConnect(bin, { HC_SESSION: "qa", XDG_CONFIG_HOME: join(dir, "config"), PORT: "7317", OVIS_TOKEN: "secret", GITHUB_TOKEN: "ovis-process-only", PATH: process.env["PATH"] }).exited;
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    for (const spy of spies) spy.mockRestore();
  }
  expect(starts).toEqual(started ? [[bin, ["server", "start"], { overlay: { HC_SESSION: "qa", XDG_CONFIG_HOME: join(dir, "config") } }]] : []);
  expect(existsSync(connected)).toBe(true);
});

it("times the hello and the calls from when the transport is ready, so a core started first is not cut short", async () => {
  const core = new FakeHcCore();
  const { promise: ready, resolve: open } = Promise.withResolvers<void>();
  // a Windows line starts its core before hc connect runs (hc-connect.ts): nothing reaches the core until then
  const hc = new HcConnection(() => {
    const line = core.transport();
    return { ...line, ready, write: (bytes: Uint8Array) => void ready.then(() => line.write(bytes)) };
  }, { timeoutMs: 40 });
  const listed = hc.call("terminal.list", {}, 40);
  setTimeout(open, 150);
  try {
    expect((await hc.hello()).core.id).toBe("fake0000");
    expect(await listed).toHaveProperty("terminals");
  } finally {
    hc.close();
  }
});

it("a short call that runs out before hc answered hello ends itself, not the line and what else waits on it", async () => {
  const core = new FakeHcCore();
  const terminal = core.spawn({ argv: ["cat"] }).address;
  const { promise: slow, resolve: answer } = Promise.withResolvers<void>();
  let connections = 0;
  const ends: string[] = [];
  const hc = new HcConnection(() => {
    connections++;
    const line = core.transport();
    return { ...line, write: (bytes: Uint8Array) => void slow.then(() => line.write(bytes)) };
  }, { onEnd: (kind) => ends.push(kind) });
  try {
    const attached = hc.open("terminal.attach", { terminal, cols: 80, rows: 24 }, { onData() {}, onClose() {} });
    await expect(hc.call("server.status", {}, 20)).rejects.toMatchObject({ kind: "timeout" });
    answer();
    expect((await attached).result.terminal.address).toBe(terminal);
    expect({ connections, ends, asked: core.calls().map((call) => call.method) }).toEqual({ connections: 1, ends: [], asked: ["hello", "terminal.attach"] });
  } finally { answer(); hc.close(); }
});

it("a timeout while confirming a write leaves the healthy hc line open and sends no key", async () => {
  const core = new FakeHcCore();
  let connections = 0;
  const hc = new HcConnection(() => { connections++; return core.transport(); });
  const pending = Promise.withResolvers<void>();
  try {
    await hc.hello();
    const press = hc.call("terminal.keys", { terminal: "t1", keys: ["Enter"] }, 50, undefined, undefined, () => pending.promise);
    await expect(press).rejects.toMatchObject({ kind: "timeout" });
    pending.resolve();
    await hc.call("terminal.list", {});
    expect(connections).toBe(1);
    expect(core.calls().some(call => call.method === "terminal.keys")).toBe(false);
  } finally { pending.resolve(); hc.close(); }
});

it("ends a line whole though its onEnd throws: the call waiting on it is refused and the transport killed, then the error reaches the caller", async () => {
  const core = new FakeHcCore();
  let kills = 0;
  const hc = new HcConnection(() => {
    const transport = core.transport();
    const kill = transport.kill.bind(transport);
    transport.kill = () => { kills++; kill(); };
    return transport;
  }, { onEnd: () => { throw new Error("the owner broke"); } });
  const waiting = hc.call("machine.list", {}).then(() => "answered", (error: unknown) => (error instanceof HcError ? error.kind : "other"));
  expect(() => hc.close()).toThrow("the owner broke");
  expect({ call: await waiting, kills }).toEqual({ call: "closed", kills: 1 });
});

it("never sends a call cancelled before hc answered hello, and refuses it as its own cancel, not hc's", async () => {
  const written: string[] = [];
  let answer!: ReadableStreamDefaultController<Uint8Array>;
  const hc = new HcConnection(() => ({
    readable: new ReadableStream<Uint8Array>({ start: (controller) => { answer = controller; } }),
    write: (bytes: Uint8Array) => { written.push(new TextDecoder().decode(bytes)); },
    exited: new Promise(() => {}),
    kill: () => {},
  }));
  const cancel = new AbortController();
  const sending = hc.call("terminal.send", { terminal: "t1", text: "hello" }, 1_000, cancel.signal).then(() => null, (error: unknown) => error);
  cancel.abort();
  answer.enqueue(new TextEncoder().encode(`${JSON.stringify({ id: 0, jsonrpc: "2.0", result: { generation: 1, framed: true, version: "0.1.23", core: { id: "c1", name: "lab" }, methods: [], features: [] } })}\n`));
  const refusal = await sending;
  hc.close();
  expect(refusal).toBeInstanceOf(HcError);
  expect(refusal).not.toBeInstanceOf(HcReplyError);
  expect((refusal as HcError).kind).toBe("cancelled");
  expect(written.filter((frame) => frame.includes("terminal.send") || frame.includes("$/cancelRequest"))).toEqual([]);
});

it("makeFrameReader handles reentrant feeds in order and isolates Buffer payloads from caller mutation", async () => {
  const { makeFrameReader, encodeFrame } = await import("./connection.ts");
  const frameA = encodeFrame(1, 1, new TextEncoder().encode("AAAA"));
  const frameB = encodeFrame(1, 1, new TextEncoder().encode("BBBB"));
  const received: string[] = [];
  let fedB = false;
  const reader = makeFrameReader((frame) => {
    received.push(new TextDecoder().decode(frame.payload));
    if (!fedB) {
      fedB = true;
      reader(frameB);
    }
  }, () => { throw new Error("unexpected invalid"); });
  // Feed frameA fragmented across two chunks so it completes on the compaction path.
  reader(frameA.subarray(0, 5));
  reader(frameA.subarray(5));
  expect(received).toEqual(["AAAA", "BBBB"]);

  // Direct Buffer path must copy payloads so mutating the source Buffer does not alter delivered data.
  const bufFrame = Buffer.from(encodeFrame(2, 1, new TextEncoder().encode("HELLO")));
  let captured: Uint8Array | null = null;
  const reader2 = makeFrameReader((frame) => { captured = frame.payload; }, () => { throw new Error("unexpected invalid"); });
  reader2(bufFrame);
  bufFrame.fill(0);
  expect(new TextDecoder().decode(captured!)).toBe("HELLO");
});

it("never confirms a closed channel's typing through a new channel on the same terminal", async () => {
  const core = new FakeHcCore();
  const terminal = core.spawn({ argv: ["cat"] }).address;
  const hc = new HcConnection(() => core.transport());
  const attach = (onClose = () => {}) => hc.open("terminal.attach", { terminal, cols: 80, rows: 24 }, { onData() {}, onClose });
  try {
    const first = (await attach()).channel;
    first.write("one");
    const pending = first.confirmInput?.();
    await first.close();
    expect(await pending).toBe(false);
    const closed = Promise.withResolvers<void>();
    const second = (await attach(closed.resolve)).channel;
    second.write("two");
    expect(await second.confirmInput?.()).toBe(true);
    expect(await first.confirmInput?.()).toBe(false);
    core.restart();
    await closed.promise;
    const third = (await attach()).channel;
    third.write("three");
    expect(await third.confirmInput?.()).toBe(true);
    expect(await second.confirmInput?.()).toBe(false);
  } finally { hc.close(); }
});

it("keeps nothing of a stream whose own end crossed the viewer's close, nor of one answered after its call ran out", async () => {
  const core = new FakeHcCore();
  const { promise: slow, resolve: answer } = Promise.withResolvers<void>();
  let late = false;
  const hc = new HcConnection(() => {
    const line = core.transport();
    return { ...line, write: (bytes: Uint8Array) => {
      if (late) void slow.then(() => line.write(bytes)); else line.write(bytes);
      late = false;
    } };
  });
  const attach = (timeoutMs?: number) => hc.open("terminal.attach", { terminal: core.spawn({ argv: ["cat"] }).address, cols: 80, rows: 24 }, { onData() {}, onClose() {} }, timeoutMs);
  try {
    const { result, channel } = await attach();
    core.program(result.terminal.address).exit(0);
    await channel.close();
    late = true;
    const refused = expect(attach(50)).rejects.toMatchObject({ kind: "timeout" });
    await hc.call("terminal.list", {});
    await refused;
    answer();
    await hc.call("terminal.list", {});
    await hc.call("terminal.list", {});
    const { early, abandoned } = (hc as unknown as { line: { early: Map<number, unknown>; abandoned: Set<number> } }).line;
    expect({ early: [...early.keys()], abandoned: [...abandoned], viewers: core.viewers().length }).toEqual({ early: [], abandoned: [], viewers: 0 });
  } finally { answer(); hc.close(); }
});
