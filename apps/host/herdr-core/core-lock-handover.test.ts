import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HcError } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { workspaceCreate } from "../herdr/client.ts";
import { coreConnection, type RuntimeAgents, startRuntime } from "./runtime.ts";

/**
 * The core's lock and the line to the core, on a fake core behind an hc stand-in whose `connect` is a line to the
 * fake's socket: the line stays on the core the lock was taken for, and a server that is still stopping keeps the next
 * one out until its work is done.
 */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };
const noLogin = async () => ({});
const saved = Object.fromEntries(["OVIS_RUNTIME", "HC_SOCKET", "HERDR_SOCKET", "OVIS_HC_ENV"].map((name) => [name, process.env[name]]));

const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

/** a folder of the test's own under /tmp (short: a socket's path has a length limit), an hc stand-in in it */
function place(): { dir: string; bin: string } {
  const dir = mkdtempSync("/tmp/ovis-lock-");
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  const bridge = join(dir, "bridge.ts");
  writeFileSync(bridge, "const socket = await Bun.connect({ unix: process.env.HC_SOCKET!, socket: { data(_, bytes) { process.stdout.write(bytes); }, close() { process.exit(0); } } });\nfor await (const chunk of Bun.stdin.stream()) socket.write(chunk);\nsocket.end();\n");
  const bin = join(dir, "hc");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexec '${process.execPath}' '${bridge}'\n`, { mode: 0o755 });
  return { dir, bin };
}

async function fake(socket: string, pid: number): Promise<{ close: () => Promise<void>; core: FakeHcCore }> {
  rmSync(socket, { force: true });
  const core = new FakeHcCore({
    pid,
    // A shell start reads the core's environment via machine.exec. Return an empty environment.
    exec: () => ({ code: 0, ms: 1, stderr: "", stdout: "", timed_out: false, truncated: false }),
  });
  const listening = await core.listen(socket);
  undo.push(() => listening.close());
  return { ...listening, core };
}

/** a call the ending line still took is refused with it (`closed`); the one after opens the new line */
const onNewLine = <T,>(call: () => Promise<T>): Promise<T> => call().catch((error: unknown) => error instanceof HcError && error.kind === "closed" ? call() : Promise.reject(error));

/** the real server on the same core from a state folder of its own: the origin it listens on, or null when it exited */
async function serverOn(env: Record<string, string>, folder: string): Promise<{ origin: string | null; said: string }> {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "..", "index.ts")], {
    env: { ...env, OVIS_STATE_DIR: folder, HOST: "127.0.0.1", PORT: "0", OVIS_RUNTIME: "herdr-core", HERDR_TEST_MODE: "unit" },
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  undo.push(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await child.exited; });
  let said = "";
  const decoder = new TextDecoder();
  const errors = (async () => { for await (const chunk of child.stderr) said += decoder.decode(chunk, { stream: true }); })();
  for await (const chunk of child.stdout) {
    said += decoder.decode(chunk, { stream: true });
    const origin = /^Ovis listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\r?$/m.exec(said)?.[1];
    if (origin !== undefined) return { origin, said };
  }
  await child.exited;
  await errors;
  return { origin: null, said };
}

it.skipIf(process.platform === "win32")("keeps the line on the core whose lock it holds: a reconnect after HC_SOCKET names another core reaches the same one", async () => {
  const { dir, bin } = place();
  const first = join(dir, "first.sock");
  const other = join(dir, "other.sock");
  const before = await fake(first, 101);
  await fake(other, 202);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = first;
  delete process.env["OVIS_HC_ENV"];
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin, version: "0.1.23" }), noLogin);
  if (!adapter) throw new Error("runtime did not start");
  undo.push(() => adapter.stop());
  expect((await coreConnection().call("server.status", {})).pid).toBe(101);
  // the settings name another core now, and the line ends (a core restart): the next call opens a new one
  process.env["HC_SOCKET"] = other;
  await before.close();
  await fake(first, 101);
  expect((await onNewLine(() => coreConnection().call("server.status", {}))).pid).toBe(101);
});

it.skipIf(process.platform === "win32")("keeps the holder's line on its own core when a start in the same process is refused", async () => {
  const { dir, bin } = place();
  const first = join(dir, "first.sock");
  const other = join(dir, "other.sock");
  const before = await fake(first, 101);
  await fake(other, 202);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = first;
  delete process.env["OVIS_HC_ENV"];
  const found = async () => ({ bin, version: "0.1.23" });
  const adapter = await startRuntime(join(dir, "holder"), noAgents, found, noLogin);
  if (!adapter) throw new Error("runtime did not start");
  undo.push(() => adapter.stop());
  expect((await coreConnection().call("server.status", {})).pid).toBe(101);
  // a second start in this process, on the same core: refused, as the core's lock is the holder's
  await expect(startRuntime(join(dir, "refused"), noAgents, found, noLogin)).rejects.toThrow("Another Ovis already serves this herdr-core");
  // then the settings name another core, and the holder's line ends: its next call opens a new one
  process.env["HC_SOCKET"] = other;
  await before.close();
  await fake(first, 101);
  expect((await onNewLine(() => coreConnection().call("server.status", {}))).pid).toBe(101);
});

it.skipIf(process.platform === "win32")("keeps the next server out until an adapter call already handed over is done, and lets no call of the stopped run reach the core", async () => {
  const { dir, bin } = place();
  const socket = join(dir, "hc.sock");
  const { core } = await fake(socket, 101);
  const home = join(dir, "home");
  mkdirSync(home, { mode: 0o700 });
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = socket;
  delete process.env["OVIS_HC_ENV"];
  // the terminals' environment, which a new shell waits for before hc's terminal.run: held until the test lets it go
  const environment = Promise.withResolvers<Record<string, string>>();
  const adapter = await startRuntime(join(dir, "first"), noAgents, async () => ({ bin, version: "0.1.23" }), () => environment.promise);
  if (!adapter) throw new Error("runtime did not start");
  undo.push(async () => { environment.resolve({}); await adapter.stop(); });
  const line = coreConnection();
  // Wait until the adapter has handed the environment read to hc, before the new shell can run.
  const reading = Promise.withResolvers<void>();
  core.heard = (method, params) => {
    if (method === "machine.exec" && Array.isArray(params["argv"]) && params["argv"][0] === "/usr/bin/env") reading.resolve();
  };
  const creating = workspaceCreate({ cwd: dir, label: "held" }, adapter.socketPath);
  await reading.promise;
  const stopping = adapter.stop();
  const env = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, TMPDIR: dir, HC_SOCKET: socket, OVIS_HC_BIN: bin };
  const refused = await serverOn(env, join(dir, "second"));
  expect({ origin: refused.origin, refused: refused.said.includes("Another Ovis already serves this herdr-core") }).toEqual({ origin: null, refused: true });
  environment.resolve({});
  expect((await creating).root_pane.pane_id).toBeString();
  await stopping;
  // the stopped run's line opens nothing again: no call of it reaches the core
  const heard = core.log.length;
  await expect(line.call("server.status", {})).rejects.toBeInstanceOf(HcError);
  expect(core.log.slice(heard).filter((entry) => entry.what === "call")).toEqual([]);
  expect((await serverOn(env, join(dir, "third"))).origin).not.toBeNull();
}, 60_000);

it.skipIf(process.platform === "win32")("keeps the next server out while the one that holds the core is still stopping, and lets it in once that one is done", async () => {
  const { dir, bin } = place();
  const socket = join(dir, "hc.sock");
  await fake(socket, 101);
  const home = join(dir, "home");
  mkdirSync(home, { mode: 0o700 });
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = socket;
  delete process.env["OVIS_HC_ENV"];
  // the work the stopping server has not finished: its resume reports' sweep, which its stop waits for
  const unfinished = Promise.withResolvers<void>();
  const agents: RuntimeAgents = { ...noAgents, resumeReports: () => ({ start() {}, stop: () => unfinished.promise }) };
  const adapter = await startRuntime(join(dir, "first"), agents, async () => ({ bin, version: "0.1.23" }), noLogin);
  if (!adapter) throw new Error("runtime did not start");
  const stopping = Promise.resolve(adapter.stop());
  undo.push(async () => { unfinished.resolve(); await stopping; });

  /** the real server on the same core from a state folder of its own: the origin it listens on, or null when it exited */
  const next = async (folder: string): Promise<{ origin: string | null; said: string }> => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "..", "index.ts")], {
      env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, TMPDIR: dir, HOST: "127.0.0.1", PORT: "0", HC_SOCKET: socket, OVIS_STATE_DIR: join(dir, folder), OVIS_RUNTIME: "herdr-core", OVIS_HC_BIN: bin, HERDR_TEST_MODE: "unit" },
      stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    undo.push(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await child.exited; });
    let said = "";
    const decoder = new TextDecoder();
    const errors = (async () => { for await (const chunk of child.stderr) said += decoder.decode(chunk, { stream: true }); })();
    for await (const chunk of child.stdout) {
      said += decoder.decode(chunk, { stream: true });
      const origin = /^Ovis listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\r?$/m.exec(said)?.[1];
      if (origin !== undefined) return { origin, said };
    }
    await child.exited;
    await errors;
    return { origin: null, said };
  };

  const refused = await next("second");
  expect({ origin: refused.origin, refused: refused.said.includes("Another Ovis already serves this herdr-core") }).toEqual({ origin: null, refused: true });
  unfinished.resolve();
  await stopping;
  expect((await next("third")).origin).not.toBeNull();
}, 60_000);
