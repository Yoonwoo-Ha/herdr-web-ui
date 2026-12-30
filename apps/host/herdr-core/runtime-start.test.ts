import { afterEach, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { capabilities, HERDR, HERDR_CORE } from "../runtime/capabilities.ts";
import { coreComesUp, coreIdentity, CoreStartFailed, NoHerdrCoreError, runtime, type RuntimeAgents, setRuntime, startRuntime } from "./runtime.ts";
import { StateFolderRefusal } from "../platform/state-folder.ts";
import type { RuntimeChoice } from "./runtime-choice.ts";
import { retryCore, startChosenRuntime } from "./runtime-start.ts";

const SAVED_ENV = ["HERDR_SOCKET", "HC_SOCKET", "OVIS_HC_ENV"] as const;
const savedEnv = Object.fromEntries(SAVED_ENV.map((name) => [name, process.env[name]]));
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanups.splice(0).reverse()) await step();
  setRuntime(null);
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const core = (source: RuntimeChoice["source"]): RuntimeChoice => ({ runtime: "herdr-core", source, reason: "test", detected: "herdr-core" });
const failing = (error: Error) => () => Promise.reject(error);
/** the real start, on a stand-in hc and no login shell, so nothing of the developer's own is read or run */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };
const standIn = async () => ({ bin: "/nonexistent/hc", version: "0.1.23" });
const noLogin = async () => ({});
const realStart = (stateDir: string, agents = noAgents, find: () => Promise<{ bin: string; version: string } | null> = standIn) => () => startRuntime(stateDir, agents, find, noLogin);
/** a scratch folder; one whose hc discovery runs goes under /tmp, as discovery runs an hc only where every folder above it is safe, which a shared TMPDIR need not be */
const scratch = (base = tmpdir()) => {
  const dir = mkdtempSync(join(base, "ovis-runtime-start-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const rejection = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);

it("serves herdr when a herdr-core found on the PC cannot start", async () => {
  const started = await startChosenRuntime(core("detected"), failing(new CoreStartFailed("hc connect closed")));
  expect(started).toEqual({ choice: { ...core("detected"), runtime: "herdr" }, served: null, fallback: "herdr_core_failed" });
  expect(runtime()).toBe("herdr");
});

it("keeps a saved herdr-core with no hc falling back as no_herdr_core", async () => {
  const started = await startChosenRuntime(core("saved"), failing(new NoHerdrCoreError("no herdr-core found")));
  expect(started).toEqual({ choice: { ...core("saved"), runtime: "herdr" }, served: null, fallback: "no_herdr_core" });
  expect(runtime()).toBe("herdr");
});

it("serves herdr when a saved herdr-core is there but cannot start", async () => {
  const started = await startChosenRuntime(core("saved"), failing(new CoreStartFailed("hc connect closed")));
  expect(started.fallback).toBe("herdr_core_failed");
  expect(runtime()).toBe("herdr");
});

it("stops on any other start error, whatever chose herdr-core", async () => {
  for (const source of ["detected", "saved"] as const) {
    const error = new Error("something else went wrong");
    await expect(startChosenRuntime(core(source), failing(error))).rejects.toBe(error);
  }
});

it("stops when OVIS_RUNTIME named herdr-core and it cannot start", async () => {
  const error = new NoHerdrCoreError("no herdr-core found");
  await expect(startChosenRuntime(core("env"), failing(error))).rejects.toBe(error);
  expect(runtime()).toBe("herdr-core");
});

it.skipIf(process.platform === "win32")("serves herdr when the core found on the PC is gone by the real start", async () => {
  const dir = scratch();
  for (const [source, fallback] of [["detected", "herdr_core_failed"], ["saved", "no_herdr_core"]] as const) {
    const started = await startChosenRuntime(core(source), realStart(dir, noAgents, async () => null));
    expect(started).toEqual({ choice: { ...core(source), runtime: "herdr" }, served: null, fallback });
  }
});

it.skipIf(process.platform === "win32")("stops on a state folder that is a link, and writes nothing where it points", async () => {
  const dir = scratch();
  const target = join(dir, "target");
  mkdirSync(target);
  symlinkSync(target, join(dir, "state"));
  for (const source of ["detected", "saved"] as const) {
    await expect(startChosenRuntime(core(source), realStart(join(dir, "state")))).rejects.toBeInstanceOf(StateFolderRefusal);
  }
  expect(readdirSync(target)).toEqual([]);
});

it.skipIf(process.platform === "win32")("stops when another Ovis still serves herdr-core from the state folder", async () => {
  const dir = scratch();
  const other = Bun.listen({ unix: join(dir, "herdr-core.sock"), socket: { data() {} } });
  try {
    await expect(startChosenRuntime(core("detected"), realStart(dir))).rejects.toBeInstanceOf(StateFolderRefusal);
  } finally { other.stop(true); }
});

it.skipIf(process.platform === "win32")("stops when the adapter's address is taken after the first look", async () => {
  const dir = scratch();
  let other: ReturnType<typeof Bun.listen> | undefined;
  // read as the start builds its answers: after the address was first found free, before the presence is held there
  const agents: RuntimeAgents = {
    get adapter() {
      other ??= Bun.listen({ unix: join(dir, "herdr-core.sock"), socket: { data() {} } });
      return noAgents.adapter;
    },
    resumeReports: () => null,
  };
  try {
    const error = await rejection(startChosenRuntime(core("detected"), realStart(dir, agents)));
    expect(other).toBeDefined();
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(CoreStartFailed);
  } finally { other?.stop(true); }
});

it.skipIf(process.platform === "win32")("exits on a linked state folder when the core found on the PC is gone by the start, and writes nothing through the link", async () => {
  const dir = scratch("/tmp");
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  const target = join(dir, "target");
  for (const folder of [bin, join(home, ".local", "share", "herdr-app"), join(dir, "run"), target]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  symlinkSync(target, join(dir, "state"));
  // answers the first --version (the server's choice), then is gone (the start's own look)
  const asked = join(dir, "asked");
  writeFileSync(join(bin, "hc"), `#!/bin/sh\nif [ "$1" = --version ] && [ ! -e '${asked}' ]; then : > '${asked}'; echo 'hc 0.1.23'; exit 0; fi\nexit 1\n`, { mode: 0o700 });
  const server = Bun.spawn([process.execPath, join(import.meta.dir, "..", "index.ts")], {
    env: { PATH: `${bin}:${dirname(process.execPath)}`, HOME: home, SHELL: "/bin/sh", LANG: "C.UTF-8", XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state"), XDG_RUNTIME_DIR: join(dir, "run"), OVIS_STATE_DIR: join(dir, "state"), OVIS_HC_BIN: join(bin, "hc"), HOST: "127.0.0.1", PORT: "0" },
    stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000,
  });
  const [code, stderr] = await Promise.all([server.exited, new Response(server.stderr).text()]);
  expect({ code, entries: readdirSync(target) }).toEqual({ code: 1, entries: [] });
  expect(stderr).toContain("Ovis cannot start");
}, 90_000);

/** an hc stand-in whose `connect` bridges to `socket` and `--version` answers `hc 0.1.23` */
function bridgingHc(dir: string, socket: string): string {
  const bridge = join(dir, "bridge.ts");
  writeFileSync(bridge, `const socket = await Bun.connect({ unix: ${JSON.stringify(socket)}, socket: { data(_, bytes) { process.stdout.write(bytes); }, close() { process.exit(0); } } });\nfor await (const chunk of Bun.stdin.stream()) socket.write(chunk);\nsocket.end();\n`);
  const bin = join(dir, "hc-bridge");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexec '${process.execPath}' '${bridge}'\n`, { mode: 0o700 });
  return bin;
}

it.each(["saved", "detected", "env"] as const)("does not start an outdated executable or change the %s runtime", async (source) => {
  const state = join(scratch(), "state");
  const start = realStart(state, noAgents, async () => ({ bin: "/nonexistent/old-hc", version: "0.1.22" }));
  await expect(startChosenRuntime(core(source), start)).rejects.toThrow("herdr-core 0.1.23 or newer");
  expect(runtime()).toBe("herdr-core");
  expect(process.env["HERDR_SOCKET"]).toBe(savedEnv["HERDR_SOCKET"]);
});

it.skipIf(process.platform === "win32")("leaves an older running core alone, releases its locks and retries after an update", async () => {
  const dir = scratch("/tmp");
  const socket = join(dir, "hc.sock");
  const old = new FakeHcCore({ pid: 42, version: "0.1.22" });
  const listener = await old.listen(socket);
  const bin = bridgingHc(dir, socket);
  process.env["HC_SOCKET"] = socket;
  delete process.env["OVIS_HC_ENV"];
  const state = join(dir, "state");
  const start = realStart(state, noAgents, async () => ({ bin, version: "0.1.23" }));
  try {
    await expect(startChosenRuntime(core("saved"), start)).rejects.toThrow("herdr-core 0.1.23 or newer");
    expect(runtime()).toBe("herdr-core");
    expect(process.env["HERDR_SOCKET"]).toBe(savedEnv["HERDR_SOCKET"]);
    expect(old.calls().filter(({ method }) => method !== "hello")).toEqual([]);
  } finally { await listener.close(); }
  const current = await new FakeHcCore({ pid: 43 }).listen(socket);
  cleanups.push(() => current.close());
  const started = await startChosenRuntime(core("saved"), start);
  try {
    expect(started.served).not.toBeNull();
    expect(coreIdentity()?.pid).toBe(43);
  } finally { await started.served?.stop(); }
});

it.skipIf(process.platform === "win32")("fails as CoreStartFailed and falls back to herdr when hc answers --version but the core never answers", async () => {
  const dir = scratch("/tmp");
  const deadBin = join(dir, "hc-dead");
  writeFileSync(deadBin, "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexit 1\n", { mode: 0o700 });
  const socket = join(dir, "hc.sock");
  const originalHerdrSocket = join(dir, "herdr.sock");
  process.env["HC_SOCKET"] = socket;
  process.env["HERDR_SOCKET"] = originalHerdrSocket;
  delete process.env["OVIS_HC_ENV"];
  const stateDir = join(dir, "state");
  const findDead = async () => ({ bin: deadBin, version: "0.1.23" });

  for (const source of ["detected", "saved"] as const) {
    const started = await startChosenRuntime(core(source), realStart(stateDir, noAgents, findDead));
    expect(started).toEqual({ choice: { ...core(source), runtime: "herdr" }, served: null, fallback: "herdr_core_failed" });
    expect(runtime()).toBe("herdr");
    expect(capabilities()).toBe(HERDR);
    expect(process.env["HERDR_SOCKET"]).toBe(originalHerdrSocket);
  }

  // OVIS_RUNTIME=herdr-core still stops with CoreStartFailed and releases every lock and presence
  await expect(startChosenRuntime(core("env"), realStart(stateDir, noAgents, findDead))).rejects.toBeInstanceOf(CoreStartFailed);
  expect(capabilities()).toBe(HERDR);
  expect(process.env["HERDR_SOCKET"]).toBe(originalHerdrSocket);

  // locks and adapter presence were released: an answering core starts cleanly in the same state folder
  const listening = await new FakeHcCore({ pid: 4242, version: "0.1.23" }).listen(socket);
  cleanups.push(() => listening.close());
  const liveBin = bridgingHc(dir, socket);
  const recovered = await startChosenRuntime(core("detected"), realStart(stateDir, noAgents, async () => ({ bin: liveBin, version: "0.1.23" })));
  expect(recovered.fallback).toBeUndefined();
  expect(recovered.served).not.toBeNull();
  try {
    expect(capabilities()).toBe(HERDR_CORE);
  } finally {
    await recovered.served?.stop();
  }
});

it.skipIf(process.platform === "win32")("keeps serving herdr-core when an answering core only omits its pid (HcReplyError)", async () => {
  const dir = scratch("/tmp");
  const socket = join(dir, "hc.sock");
  // no pid: FakeHcCore answers hello, then replies to server.status with HcReplyError (unknown_method)
  const listening = await new FakeHcCore({ version: "0.1.23" }).listen(socket);
  cleanups.push(() => listening.close());
  const bin = bridgingHc(dir, socket);
  process.env["HC_SOCKET"] = socket;
  delete process.env["OVIS_HC_ENV"];
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  cleanups.push(() => warn.mockRestore());

  const started = await startChosenRuntime(core("detected"), realStart(join(dir, "state"), noAgents, async () => ({ bin, version: "0.1.23" })));
  expect(started.fallback).toBeUndefined();
  expect(started.served).not.toBeNull();
  try {
    expect(started.choice.runtime).toBe("herdr-core");
    expect(capabilities()).toBe(HERDR_CORE);
    expect(coreIdentity()).toBeNull();
    expect(warn.mock.calls.some((call) => String(call[0]).includes("the core did not say its pid"))).toBe(true);
  } finally {
    await started.served?.stop();
  }
});

it.skipIf(process.platform === "win32")("falls back to herdr on a real server start when a detected hc never answers, and exits when OVIS_RUNTIME=herdr-core", async () => {
  const dir = scratch("/tmp");
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  for (const folder of [bin, join(home, ".local", "share", "herdr-app"), join(dir, "run")]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(bin, "hc"), "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexit 1\n", { mode: 0o700 });
  // Keep dirname(process.execPath) off PATH: CI containers install herdr beside bun in /usr/local/bin.
  const baseEnv = {
    PATH: bin,
    HOME: home,
    SHELL: "/bin/sh",
    LANG: "C.UTF-8",
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_RUNTIME_DIR: join(dir, "run"),
    OVIS_STATE_DIR: join(dir, "state-detected"),
    OVIS_HC_BIN: join(bin, "hc"),
    HOST: "127.0.0.1",
    PORT: "0",
    OVIS_TOKEN: "test-token",
    HERDR_TEST_MODE: "unit",
  };

  // Detected herdr-core: falls back to herdr and reports herdr_core_failed in /api/health
  const detected = Bun.spawn([process.execPath, join(import.meta.dir, "..", "index.ts")], {
    env: baseEnv,
    stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000,
  });
  cleanups.push(async () => { if (detected.exitCode === null && detected.signalCode === null) detected.kill("SIGKILL"); await detected.exited; });
  let stdout = "";
  let stderr = "";
  const decoder = new TextDecoder();
  const readErr = (async () => { for await (const chunk of detected.stderr) stderr += decoder.decode(chunk, { stream: true }); })();
  let origin: string | null = null;
  for await (const chunk of detected.stdout) {
    stdout += decoder.decode(chunk, { stream: true });
    const match = /^Ovis listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\r?$/m.exec(stdout);
    if (match?.[1]) { origin = match[1]; break; }
  }
  expect(origin).not.toBeNull();
  const health = await fetch(`${origin}/api/health?scope=bridge`, { headers: { Authorization: "Bearer test-token" } }).then((r) => r.json()) as { runtime?: string; herdr_runtime?: { serving?: string; fallback?: string } };
  detected.kill("SIGKILL");
  await detected.exited;
  await readErr;
  expect(stdout).toContain("Runtime: herdr (");
  expect(stderr).toContain("serving herdr.");
  expect(health.runtime).toBe("herdr");
  expect(health.herdr_runtime?.serving).toBe("herdr");
  expect(health.herdr_runtime?.fallback).toBe("herdr_core_failed");

  // Explicit OVIS_RUNTIME=herdr-core: stops with Ovis cannot start
  const forced = Bun.spawn([process.execPath, join(import.meta.dir, "..", "index.ts")], {
    env: { ...baseEnv, OVIS_STATE_DIR: join(dir, "state-forced"), OVIS_RUNTIME: "herdr-core" },
    stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000,
  });
  const [code, forcedErr] = await Promise.all([forced.exited, new Response(forced.stderr).text()]);
  expect(code).toBe(1);
  expect(forcedErr).toContain("Ovis cannot start");
}, 90_000);

it.skipIf(process.platform === "win32")("fails as CoreStartFailed when hc connect hangs past the reachability bound", async () => {
  const dir = scratch("/tmp");
  process.env["HC_SOCKET"] = join(dir, "hc.sock");
  delete process.env["OVIS_HC_ENV"];
  let kills = 0;
  const silent = () => {
    const done = Promise.withResolvers<void>();
    let closeStream: (() => void) | null = null;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) { closeStream = () => { try { controller.close(); } catch {} }; },
    });
    return {
      readable,
      write() {},
      exited: done.promise,
      kill() { kills += 1; closeStream?.(); done.resolve(); },
    };
  };
  const hanging = () => startRuntime(join(dir, "state"), noAgents, standIn, noLogin, { connect: silent, reachedTimeoutMs: 50 });

  const started = await startChosenRuntime(core("detected"), hanging);
  expect(started).toEqual({ choice: { ...core("detected"), runtime: "herdr" }, served: null, fallback: "herdr_core_failed" });
  expect(kills).toBeGreaterThanOrEqual(1);

  const error = await rejection(startChosenRuntime(core("env"), hanging));
  expect(error).toBeInstanceOf(CoreStartFailed);
  expect((error as Error).message).toContain("timed out");
});

/** a whole retry begun now, with a longer wait than the one under test: a wrong further ask of that one comes before it ends */
const laterRetry = () => new Promise<void>((done) => { retryCore(async () => true, done, [5]); });

it("asks a herdr-core that failed to start again until it answers, then restarts once", async () => {
  const answers = [false, false, true];
  let asked = 0, restarts = 0;
  const up = Promise.withResolvers<void>();
  retryCore(async () => { const now = answers[asked++]; if (now === undefined) throw new Error("asked after it answered"); return now; }, () => { restarts += 1; up.resolve(); }, [1]);
  await up.promise;
  await laterRetry();
  expect([asked, restarts]).toEqual([3, 1]);
});

it("restarts nothing once stopped, an ask still out included", async () => {
  const answer = Promise.withResolvers<boolean>(), asked = Promise.withResolvers<void>();
  let restarts = 0;
  const stop = retryCore(() => { asked.resolve(); return answer.promise; }, () => { restarts += 1; }, [1]);
  await asked.promise;
  stop();
  answer.resolve(true);
  await laterRetry();
  expect(restarts).toBe(0);
});

it.skipIf(process.platform === "win32")("coreComesUp tells a silent core from one that answers", async () => {
  const dir = scratch("/tmp");
  process.env["HC_SOCKET"] = join(dir, "hc.sock");
  delete process.env["OVIS_HC_ENV"];
  const silent = () => {
    const done = Promise.withResolvers<void>();
    return { readable: new ReadableStream<Uint8Array>(), write() {}, exited: done.promise, kill: () => done.resolve() };
  };
  expect(await coreComesUp(standIn, noLogin, { connect: silent, reachedTimeoutMs: 50 })).toBe(false);
  const fake = new FakeHcCore();
  expect(await coreComesUp(standIn, noLogin, { connect: () => fake.transport() })).toBe(true);
  expect(await coreComesUp(async () => null, noLogin)).toBe(false);
});
