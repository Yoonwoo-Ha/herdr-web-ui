import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { chmodSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findHc, runningCoreFacts } from "./discovery.ts";
import { coreConnection, coreFactsSettled, coreHistoryBudget, HC_MOVED, hcBin, hcRecovery, type RuntimeAgents, startRuntime } from "./runtime.ts";
import { capabilities, HERDR, HERDR_CORE } from "../runtime/capabilities.ts";
import { socketAddress } from "../herdr/legacy/socket.ts";
import { finishHerdrIdentity } from "../panes/finishes.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { holdStateFolder } from "../platform/state-folder.ts";

/** this PC's agents are not read here: herdr-core starts without them */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };

/** an hc stand-in found, so no test looks at the developer's own PATH, shell or hc */
const standIn = async () => ({ bin: "/nonexistent/hc", version: "0.1.17" });
/** nor the developer's login shell: the terminal environment it would read, none */
const noLogin = async () => ({});
/** an in-process answering fake core for tests of startRuntime's own folder, lock, discovery and config rules */
const answeringCore = { connect: () => new FakeHcCore({ pid: 1 }).transport() };

const platform = process.platform;
const previousRuntime = process.env["OVIS_RUNTIME"];
const previousSocket = process.env["HERDR_SOCKET"];
const previousPath = process.env["PATH"];
const previousHcBin = process.env["OVIS_HC_BIN"];
let cleanup: () => void | Promise<void> = () => {};
/** processes a test started, killed and awaited after it however it ended */
const children: { kill: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) await child.kill();
  await cleanup();
  cleanup = () => {};
  mock.restore();
  Object.defineProperty(process, "platform", { value: platform });
  if (previousRuntime === undefined) delete process.env["OVIS_RUNTIME"];
  else process.env["OVIS_RUNTIME"] = previousRuntime;
  if (previousSocket === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = previousSocket;
  process.env["PATH"] = previousPath;
  if (previousHcBin === undefined) delete process.env["OVIS_HC_BIN"];
  else process.env["OVIS_HC_BIN"] = previousHcBin;
});

/** where a stand-in hc is found at all: discovery runs one only when every folder above it is safe, which a shared TMPDIR need not be */
const checkedTmp = platform === "win32" ? tmpdir() : "/tmp";

it.skipIf(platform === "win32")("refuses to start on an unrelated hc named in OVIS_HC_BIN, and runs no other", async () => {
  const dir = mkdtempSync(join(checkedTmp, "ovis-hc-found-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const script = (name: string, output: string) => {
    mkdirSync(join(dir, "bin"), { recursive: true, mode: 0o755 });
    writeFileSync(join(dir, "bin", name), `#!/bin/sh\nprintf '%s\\n' '${output}'\n`, { mode: 0o755 });
    return join(dir, "bin", name);
  };
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["OVIS_HC_BIN"] = script("hc", "herbstclient 0.9.5");
  const core = script("herdr-core", "hc 0.1.17");
  process.env["PATH"] = join(dir, "bin");
  const started = startRuntime(join(dir, "state"), noAgents, () => findHc({ env: process.env, home: dir, loginShellPath: async () => null, usualDirs: [] }), noLogin);
  await expect(started).rejects.toThrow("OVIS_HC_BIN");
  expect(hcBin()).not.toBe(core);
});

it.skipIf(platform === "win32")("runs another hc when the app's own does not answer, and logs which one in its place", async () => {
  const dir = mkdtempSync(join(checkedTmp, "ovis-hc-bundled-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const own = hcIn(dir, "app", "herbstclient 0.9.5");
  const other = hcIn(dir, "usual", "hc 0.1.17");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  process.env["OVIS_RUNTIME"] = "herdr-core";
  const adapter = await startRuntime(join(dir, "state"), noAgents, () => findHc({ env: { OVIS_HC_BIN: own, OVIS_HC_BIN_BUNDLED: "1", PATH: join(dir, "empty") }, home: dir, loginShellPath: async () => null, usualDirs: [join(dir, "usual")] }), noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  try {
    expect(hcBin()).toBe(other);
    const lines = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes(own));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(other);
  } finally {
    await adapter.stop();
  }
});

function hcIn(dir: string, folder: string, says: string): string {
  mkdirSync(join(dir, folder), { recursive: true, mode: 0o755 });
  const path = join(dir, folder, "herdr-core");
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' '${says}'\n`, { mode: 0o755 });
  return path;
}

it.skipIf(platform === "win32")("finds a moved hc again where only the login shell's PATH shows it, as the start did", async () => {
  const dir = mkdtempSync(join(checkedTmp, "ovis-hc-moved-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const old = hcIn(dir, "old", "hc 0.1.17");
  let login = join(dir, "old");
  process.env["OVIS_RUNTIME"] = "herdr-core";
  const adapter = await startRuntime(join(dir, "state"), noAgents, () => findHc({ env: { PATH: join(dir, "empty") }, home: dir, loginShellPath: async () => login, usualDirs: [] }), noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  try {
    expect(hcBin()).toBe(old);
    rmSync(old);
    const moved = hcIn(dir, "new", "hc 0.1.18");
    login = join(dir, "new");
    hcBin();
    await hcRecovery();
    expect(hcBin()).toBe(moved);
  } finally {
    await adapter.stop();
  }
});

it.skipIf(platform === "win32")("never runs a file the search did not just verify: one that fails --version is passed over", async () => {
  const dir = mkdtempSync(join(checkedTmp, "ovis-hc-replaced-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const old = hcIn(dir, "old", "hc 0.1.17");
  hcIn(dir, "other", "hc 0.1.16");
  process.env["OVIS_RUNTIME"] = "herdr-core";
  const adapter = await startRuntime(join(dir, "state"), noAgents, () => findHc({ env: { PATH: join(dir, "empty") }, home: dir, loginShellPath: async () => null, usualDirs: [join(dir, "old"), join(dir, "other")] }), noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  try {
    expect(hcBin()).toBe(old);
    rmSync(old);
    const replaced = hcIn(dir, "other", "herbstclient 0.9.5");
    hcBin();
    await hcRecovery();
    expect(hcBin()).not.toBe(replaced);
    // nothing verified: not even a file that reappears at the old path is handed out
    hcIn(dir, "old", "herbstclient 0.9.5");
    expect(hcBin()).toBe(HC_MOVED);
    await hcRecovery();
    expect(hcBin()).toBe(HC_MOVED);
  } finally {
    await adapter.stop();
  }
});

it.skipIf(platform === "win32")("starts nothing, and runs no other hc, when none answers as herdr-core's", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-none-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  process.env["OVIS_RUNTIME"] = "herdr-core";
  await expect(startRuntime(join(dir, "state"), noAgents, async () => null, noLogin)).rejects.toThrow(/no herdr-core found/);
  let read = false;
  const reading = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); read = true; return {}; };
  await expect(startRuntime(join(dir, "state"), noAgents, async () => { throw new Error("search failed"); }, reading)).rejects.toThrow("search failed");
  expect(read).toBeTrue();
  expect(existsSync(join(dir, "state"))).toBe(false);
});

it.skipIf(platform === "win32")("names each hc it passed over, and why, when none is found", async () => {
  const dir = mkdtempSync(join(checkedTmp, "ovis-hc-refused-"));
  cleanup = () => { chmodSync(join(dir, "open"), 0o755); rmSync(dir, { recursive: true, force: true }); };
  const refused = hcIn(dir, "open", "hc 0.1.17");
  chmodSync(join(dir, "open"), 0o777);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  const start = startRuntime(join(dir, "state"), noAgents, (onRefused) => findHc({ env: { PATH: join(dir, "open") }, home: dir, loginShellPath: async () => null, usualDirs: [], ...(onRefused ? { onRefused } : {}) }), noLogin);
  const error = await start.then(() => null, (failure: unknown) => failure as Error);
  expect(error?.message).toContain(`${refused}: ${join(dir, "open")} is writable by everyone`);
  expect(error?.message).toContain("OVIS_HC_BIN");
});

it.skipIf(platform === "win32")("tightens an existing state directory and socket on every start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-mode-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  process.env["OVIS_RUNTIME"] = "herdr-core";
  for (let start = 0; start < 2; start++) {
    chmodSync(dir, 0o755);
    const adapter = await startRuntime(dir, noAgents, standIn, noLogin, answeringCore);
    if (!adapter) throw new Error("runtime did not start");
    try {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(adapter.socketPath).mode & 0o777).toBe(0o600);
      expect(process.env["HERDR_SOCKET"]).toBe(adapter.socketPath);
    } finally {
      await adapter.stop();
    }
  }
});

/**
 * A process of the test's own that runs `code` until it is killed, once it said `ready` on a line of its own. It is
 * killed (by its pid alone) and awaited after the test whatever happens, from the moment it starts.
 */
async function holding(code: string): Promise<{ kill: () => Promise<void> }> {
  const child = Bun.spawn([process.execPath, "-e", `${code}\nconsole.log("ready");\nsetInterval(() => {}, 60_000);`], { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  let killed: Promise<void> | null = null;
  const handle = { kill: () => { killed ??= (async () => { child.kill("SIGKILL"); await child.exited; })(); return killed; } };
  children.push(handle);
  const said = child.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await said.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  said.releaseLock();
  expect(text).toBe("ready\n");
  return handle;
}

it.skipIf(platform === "win32")("refuses a state folder another server holds, and starts once that server is killed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-held-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const holder = await holding(`const { holdFolderForLife } = await import(${JSON.stringify(join(import.meta.dir, "..", "platform", "owner-guard.ts"))});\nholdFolderForLife(${JSON.stringify(dir)});`);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  await expect(startRuntime(dir, noAgents, standIn, noLogin, answeringCore)).rejects.toThrow(/Another Ovis owns this state directory: .* is held/);
  await holder.kill();
  const adapter = await startRuntime(dir, noAgents, standIn, noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  try { expect(readdirSync(dir)).not.toContain("herdr-core.own"); }
  finally { await adapter.stop(); }
});

it.skipIf(platform === "win32")("starts once a server that held the state folder died, though a program it started lives on", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-heir-"));
  const pidFile = join(dir, "..", `${dir.split("/").pop()}.heir`);
  const previous = { HC_SOCKET: process.env["HC_SOCKET"], OVIS_HC_ENV: process.env["OVIS_HC_ENV"] };
  // the child sleeps on its own, reading nothing: one that read the holder's stdin was seen to end with the holder (the
  // pipe closed with it, about 1 in 4 starts). Its pid is handed over whole (written, then renamed) before the holder
  // says it is ready, and teardown kills it; a sleep that is bounded ends by itself if a run is cut short
  cleanup = () => {
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : NaN;
    if (Number.isInteger(pid) && pid > 1) { try { process.kill(pid, "SIGKILL"); } catch {} }
    rmSync(pidFile, { force: true });
    rmSync(`${pidFile}.part`, { force: true });
    rmSync(dir, { recursive: true, force: true });
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
  process.env["HC_SOCKET"] = `${dir}.hc.sock`;
  delete process.env["OVIS_HC_ENV"];
  // as hc's core outlives the server that started it: a child started the way that keeps every open file a program
  // did not mark close-on-exec (node:child_process, as hc connect's own children are) must not keep the lock
  const holder = await holding(`const { holdFolderForLife } = await import(${JSON.stringify(join(import.meta.dir, "..", "platform", "owner-guard.ts"))});\nholdFolderForLife(${JSON.stringify(dir)});\nconst heir = (await import("node:child_process")).spawn("sleep", ["300"], { stdio: "ignore", detached: true });\nheir.unref();\nawait Bun.write(${JSON.stringify(`${pidFile}.part`)}, String(heir.pid));\n(await import("node:fs")).renameSync(${JSON.stringify(`${pidFile}.part`)}, ${JSON.stringify(pidFile)});`);
  const heir = Number(readFileSync(pidFile, "utf8"));
  await holder.kill();
  expect(() => process.kill(heir, 0)).not.toThrow();
  process.env["OVIS_RUNTIME"] = "herdr-core";
  const adapter = await startRuntime(dir, noAgents, standIn, noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  await adapter.stop();
});

it.skipIf(platform === "win32" || process.getuid?.() === 0)("repairs a state folder of its owner it may not read, and holds it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-unreadable-"));
  cleanup = () => { chmodSync(dir, 0o700); rmSync(dir, { recursive: true, force: true }); };
  chmodSync(dir, 0o300);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  const adapter = await startRuntime(dir, noAgents, standIn, noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  try { expect(statSync(dir).mode & 0o777).toBe(0o700); }
  finally { await adapter.stop(); }
});

it.skipIf(platform === "win32")("refuses a state folder that is a link, and leaves what it points to as it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-link-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const target = join(dir, "target");
  mkdirSync(target, { mode: 0o755 });
  chmodSync(target, 0o755);
  symlinkSync(target, join(dir, "state"));
  process.env["OVIS_RUNTIME"] = "herdr-core";
  await expect(startRuntime(join(dir, "state"), noAgents, standIn, noLogin)).rejects.toThrow(/state directory is a link/);
  await expect(startRuntime(`${join(dir, "state")}/`, noAgents, standIn, noLogin)).rejects.toThrow(/state directory is a link/);
  // a link's name may end in any character, a newline too
  symlinkSync(target, join(dir, "state\n"));
  await expect(startRuntime(`${join(dir, "state\n")}/`, noAgents, standIn, noLogin)).rejects.toThrow(/state directory is a link/);
  expect(statSync(target).mode & 0o777).toBe(0o755);
  expect(readdirSync(target)).toEqual([]);
});

it.skipIf(platform === "win32")("lets go of the state folder when a server of the previous version still serves it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-old-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  // as v0.5.16 serves herdr-core: its adapter's socket in the folder, and no lock
  const old = await holding(`Bun.listen({ unix: ${JSON.stringify(join(dir, "herdr-core.sock"))}, socket: { data() {} } });`);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  await expect(startRuntime(dir, noAgents, standIn, noLogin, answeringCore)).rejects.toThrow(/socket is still listening/);
  await old.kill();
  const adapter = await startRuntime(dir, noAgents, standIn, noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  await adapter.stop();
});

/** an hc stand-in that records its `connect` env to `out` (when given) and bridges to an answering fake core */
async function answeringHc(dir: string, out?: string): Promise<{ bin: string; close: () => Promise<void> }> {
  const fakeSocket = join(dir, "fake.sock");
  const core = await new FakeHcCore({ pid: 1, version: "0.1.17" }).listen(fakeSocket);
  const bridge = join(dir, "bridge.ts");
  writeFileSync(bridge, `const socket = await Bun.connect({ unix: ${JSON.stringify(fakeSocket)}, socket: { data(_, bytes) { process.stdout.write(bytes); }, close() { process.exit(0); } } });\nfor await (const chunk of Bun.stdin.stream()) socket.write(chunk);\nsocket.end();\n`);
  const bin = join(dir, "herdr-core");
  const record = out ? `env > '${out}'\n` : "";
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.17'; exit 0; fi\n${record}exec '${process.execPath}' '${bridge}'\n`, { mode: 0o755 });
  return { bin, close: () => core.close() };
}

it.skipIf(platform === "win32")("runs hc connect with HERDR_SOCKET as it was before the adapter took it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-herdr-socket-"));
  const previousHcSocket = process.env["HC_SOCKET"];
  let fake: { bin: string; close: () => Promise<void> } | null = null;
  cleanup = async () => {
    if (previousHcSocket === undefined) delete process.env["HC_SOCKET"]; else process.env["HC_SOCKET"] = previousHcSocket;
    await fake?.close();
    rmSync(dir, { recursive: true, force: true });
  };
  const out = join(dir, "connect-env");
  fake = await answeringHc(dir, out);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = join(dir, "hc.sock");
  process.env["HERDR_SOCKET"] = join(dir, "herdr.sock");
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin: fake!.bin, version: "0.1.17" }), noLogin);
  if (!adapter) throw new Error("runtime did not start");
  try {
    expect(process.env["HERDR_SOCKET"]).toBe(adapter.socketPath);
    // reconnect after HERDR_SOCKET points at the adapter: the new hc connect still sees the original HERDR_SOCKET
    coreConnection().close();
    await coreConnection().hello();
    const env = readFileSync(out, "utf8").split("\n");
    expect(env.filter((line) => line.startsWith("HERDR_SOCKET="))).toEqual([`HERDR_SOCKET=${join(dir, "herdr.sock")}`]);
  } finally {
    await adapter.stop();
  }
});

it.skipIf(platform === "win32")("writes history_mb into the own core's settings file where it names none, and leaves one the person set", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-history-"));
  const previous = { HC_SOCKET: process.env["HC_SOCKET"], OVIS_HC_ENV: process.env["OVIS_HC_ENV"] };
  cleanup = () => {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    rmSync(dir, { recursive: true, force: true });
  };
  const bin = join(dir, "herdr-core");
  writeFileSync(bin, "#!/bin/sh\necho 'hc 0.1.17'\n", { mode: 0o755 });
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = join(dir, "hc.sock");
  process.env["OVIS_HC_ENV"] = JSON.stringify({ XDG_CONFIG_HOME: join(dir, "config") });
  const config = join(dir, "config", "herdr-core", "config.toml");
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin, version: "0.1.17" }), noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  try {
    coreHistoryBudget();
    expect(readFileSync(config, "utf8")).toBe("history_mb = 10\n");
    const theirs = "# mine\nhistory_mb = 3\n\n[machines.box]\n";
    writeFileSync(config, theirs);
    coreHistoryBudget();
    expect(readFileSync(config, "utf8")).toBe(theirs);
  } finally {
    await adapter.stop();
  }
});

it.skipIf(platform === "win32")("runs hc connect in the user's terminal environment, so a core it starts hands that to every pane", async () => {
  // regression: a core started from a service or an agent's shell gave panes no profile tokens, and the agent's NO_COLOR
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-terminal-env-"));
  const previous = { HC_SOCKET: process.env["HC_SOCKET"], NO_COLOR: process.env["NO_COLOR"] };
  let fake: { bin: string; close: () => Promise<void> } | null = null;
  cleanup = async () => {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await fake?.close();
    rmSync(dir, { recursive: true, force: true });
  };
  const out = join(dir, "connect-env");
  fake = await answeringHc(dir, out);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = join(dir, "hc.sock");
  process.env["NO_COLOR"] = "1";
  const terminal = { NO_COLOR: "", GH_TOKEN: "from-profile", HC_SOCKET: join(dir, "elsewhere.sock") };
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin: fake!.bin, version: "0.1.17" }), async () => terminal);
  if (!adapter) throw new Error("runtime did not start");
  try {
    await coreConnection().hello();
    const env = readFileSync(out, "utf8").split("\n");
    expect(env.filter((line) => /^(NO_COLOR|GH_TOKEN|HC_SOCKET)=/.test(line)).sort()).toEqual(["GH_TOKEN=from-profile", `HC_SOCKET=${join(dir, "hc.sock")}`, "NO_COLOR="]);
  } finally {
    await adapter.stop();
  }
});

it.skipIf(platform === "win32")("starts without waiting for the login shell when a core already runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-core-runs-"));
  const previousHcSocket = process.env["HC_SOCKET"];
  let release = (_env: Record<string, string>) => {};
  cleanup = () => {
    release({});
    if (previousHcSocket === undefined) delete process.env["HC_SOCKET"]; else process.env["HC_SOCKET"] = previousHcSocket;
    rmSync(dir, { recursive: true, force: true });
  };
  const bin = join(dir, "herdr-core");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = --version ] && echo 'hc 0.1.17'\n`, { mode: 0o755 });
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = join(dir, "hc.sock");
  const core = Bun.listen({ unix: join(dir, "hc.sock"), socket: { data() {} } });
  const stopCore = cleanup;
  cleanup = async () => { core.stop(true); await stopCore(); };
  const pending = new Promise<Record<string, string>>((resolve) => { release = resolve; });
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin, version: "0.1.17" }), () => pending, answeringCore);
  expect(adapter).not.toBeNull();
  await adapter?.stop();
});

it.skipIf(platform === "win32")("waits for the login shell when the core's socket file is left with nothing listening", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-stale-socket-"));
  const previousHcSocket = process.env["HC_SOCKET"];
  let fake: { bin: string; close: () => Promise<void> } | null = null;
  cleanup = async () => {
    if (previousHcSocket === undefined) delete process.env["HC_SOCKET"]; else process.env["HC_SOCKET"] = previousHcSocket;
    await fake?.close();
    rmSync(dir, { recursive: true, force: true });
  };
  const out = join(dir, "connect-env");
  fake = await answeringHc(dir, out);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = join(dir, "hc.sock");
  writeFileSync(join(dir, "hc.sock"), "");
  const late = async () => { await new Promise((resolve) => setImmediate(resolve)); return { GH_TOKEN: "from-profile" }; };
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin: fake!.bin, version: "0.1.17" }), late);
  if (!adapter) throw new Error("runtime did not start");
  try {
    await coreConnection().hello();
    expect(readFileSync(out, "utf8").split("\n")).toContain("GH_TOKEN=from-profile");
  } finally {
    await adapter.stop();
  }
});

it.skipIf(platform === "win32")("names the herdr by the core hc reached: the same after a server restart, another for a new core", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-identity-"));
  const previousHcSocket = process.env["HC_SOCKET"];
  let core: { close: () => Promise<void> } | null = null;
  cleanup = () => {
    if (previousHcSocket === undefined) delete process.env["HC_SOCKET"]; else process.env["HC_SOCKET"] = previousHcSocket;
    void core?.close();
    rmSync(dir, { recursive: true, force: true });
  };
  // an hc whose `connect` is a line to the fake core's socket
  const bridge = join(dir, "bridge.ts");
  writeFileSync(bridge, "const socket = await Bun.connect({ unix: process.env.HC_SOCKET!, socket: { data(_, bytes) { process.stdout.write(bytes); }, close() { process.exit(0); } } });\nfor await (const chunk of Bun.stdin.stream()) socket.write(chunk);\nsocket.end();\n");
  const bin = join(dir, "hc");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexec '${process.execPath}' '${bridge}'\n`, { mode: 0o755 });
  const found = async () => ({ bin, version: "0.1.23" });
  const socket = join(dir, "hc.sock");
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["HC_SOCKET"] = socket;
  const serve = async (pid: number) => {
    await core?.close();
    rmSync(socket, { force: true });
    core = await new FakeHcCore({ pid }).listen(socket);
  };
  const run = async (): Promise<string | null> => {
    const adapter = await startRuntime(join(dir, "state"), noAgents, found, noLogin);
    if (!adapter) throw new Error("runtime did not start");
    try {
      const named = finishHerdrIdentity();
      // where hc's config or environment points later is not the core this run reached
      process.env["HC_SOCKET"] = join(dir, "elsewhere.sock");
      writeFileSync(join(dir, "elsewhere.sock"), "");
      expect(finishHerdrIdentity()).toBe(named);
      return named;
    } finally {
      process.env["HC_SOCKET"] = socket;
      await adapter.stop();
    }
  };
  await serve(101);
  const before = await run();
  expect(before).not.toBeNull();
  expect(await run()).toBe(before);
  await serve(102);
  expect(await run()).not.toBe(before);
});

/**
 * A core of session ovis in a process of its own at that session's own socket, as the desktop app's server reaches it
 * (OVIS_DESKTOP_APP, the app's hc-session naming ovis), and the app's data folder whose hc-current selects an hc
 * saying `next` as its version. `noColor`: the core hands its terminals an agent's NO_COLOR the login does not set.
 * `gate`: the selected hc says its version only once the test lets it, having said it was asked.
 */
async function appCoreServed(options: { noColor: boolean; next: string; gate?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-facts-"));
  const previous = { OVIS_HC_ENV: process.env["OVIS_HC_ENV"], OVIS_DESKTOP_APP: process.env["OVIS_DESKTOP_APP"], OVIS_APP_SESSION_FILE: process.env["OVIS_APP_SESSION_FILE"] };
  let fakeCore: Bun.Subprocess<"ignore", "pipe", "inherit"> | null = null;
  const helpers: Bun.Subprocess[] = [];
  cleanup = () => {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    for (const helper of helpers) helper.kill("SIGKILL");
    if (fakeCore !== null && fakeCore.exitCode === null) fakeCore.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  };
  for (const sub of ["home", "config", join("run", "herdr-core"), join("data", "bin", "hc-0.1.24-0a1b2c3d")]) mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
  const socket = join(dir, "run", "herdr-core", "ovis.sock");
  const place = { HOME: join(dir, "home"), HC_SESSION: "ovis", XDG_RUNTIME_DIR: join(dir, "run"), XDG_CONFIG_HOME: join(dir, "config") };
  const env = (options.noColor ? "PATH=/usr/bin:/bin\\0NO_COLOR=1\\0" : "PATH=/usr/bin:/bin\\0");
  const script = join(dir, "core.ts");
  writeFileSync(script, [
    `import { FakeHcCore, FEATURES_0_1_18 } from ${JSON.stringify(join(import.meta.dir, "..", "..", "..", "packages", "hc", "core.fake.ts"))};`,
    `const stdout = Buffer.from("${env}").toString("base64");`,
    `const core = new FakeHcCore({ pid: process.pid, version: "0.1.23", features: [...FEATURES_0_1_18, "restart_environment"], exec: () => ({ code: 0, ms: 1, stderr: "", stdout, timed_out: false, truncated: false }) });`,
    `await core.listen(process.env.HC_SOCKET!);`,
    `process.on("SIGTERM", () => process.stdout.write(JSON.stringify(core.calls().map((call) => call.method)) + "\\n", () => process.exit(0)));`,
    `console.log("up");`,
  ].join("\n"));
  fakeCore = Bun.spawn([process.execPath, script], { env: { PATH: process.env["PATH"], ...place, HC_SOCKET: socket }, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  const lines = fakeCore.stdout.getReader();
  const said = async () => new TextDecoder().decode((await lines.read()).value);
  expect(await said()).toBe("up\n");
  const bridge = join(dir, "bridge.ts");
  writeFileSync(bridge, "const socket = await Bun.connect({ unix: process.env.HC_SOCKET!, socket: { data(_, bytes) { process.stdout.write(bytes); }, close() { process.exit(0); } } });\nfor await (const chunk of Bun.stdin.stream()) socket.write(chunk);\nsocket.end();\n");
  const bin = join(dir, "hc");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexec '${process.execPath}' '${bridge}'\n`, { mode: 0o755 });
  // the hc the app's next start of its core runs
  const asked = join(dir, "asked.fifo");
  const gate = join(dir, "gate.fifo");
  if (options.gate) for (const fifo of [asked, gate]) expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
  writeFileSync(join(dir, "data", "bin", "hc-0.1.24-0a1b2c3d", "herdr-core"), `#!/bin/sh\n${options.gate ? `echo asked > '${asked}'; cat '${gate}' >/dev/null\n` : ""}echo 'hc ${options.next}'\n`, { mode: 0o755 });
  writeFileSync(join(dir, "data", "bin", "hc-current"), "hc-0.1.24-0a1b2c3d\n");
  writeFileSync(join(dir, "data", "hc-session"), "ovis\n");
  const askedRead = options.gate ? new Promise<void>((resolve) => { const stream = createReadStream(asked); stream.once("data", () => { stream.destroy(); resolve(); }); }) : null;
  process.env["OVIS_RUNTIME"] = "herdr-core";
  process.env["OVIS_DESKTOP_APP"] = "1";
  process.env["OVIS_APP_SESSION_FILE"] = join(dir, "data", "hc-session");
  process.env["OVIS_HC_ENV"] = JSON.stringify({ ...place, SHELL: "/bin/sh", HC_SOCKET: socket });
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin, version: "0.1.23" }));
  if (!adapter) throw new Error("runtime did not start");
  return {
    adapter,
    asked: askedRead,
    /** lets the gated hc say its version */
    release: () => { helpers.push(Bun.spawn(["sh", "-c", `echo go > '${gate}'`], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })); },
    /** the methods the core was sent, once it is stopped */
    calls: async () => {
      fakeCore!.kill("SIGTERM");
      const list = JSON.parse(await said()) as string[];
      await fakeCore!.exited;
      return list;
    },
  };
}

it.skipIf(platform !== "linux")("never restarts the core it reaches, which no process of Ovis starts as its own child, and says terminals pick up the login environment at the engine's next start", async () => {
  const served = await appCoreServed({ noColor: true, next: "0.1.23" });
  let facts: ReturnType<typeof runningCoreFacts>;
  // read while the run lasts: its end drops what it found
  try { await coreFactsSettled(); facts = runningCoreFacts(); } finally { await served.adapter.stop(); }
  expect({ facts, restarts: (await served.calls()).filter((method) => method === "server.restart") }).toEqual({ facts: { login_env_missing: true }, restarts: [] });
});

it.skipIf(platform !== "linux")("says nothing of the login environment where the core's terminals have it already", async () => {
  const served = await appCoreServed({ noColor: false, next: "0.1.23" });
  try { await coreFactsSettled(); expect(runningCoreFacts()).toEqual({}); } finally { await served.adapter.stop(); }
});

it.skipIf(platform !== "linux")("says a newer engine waits where the app's next start of its own core runs a newer hc than it", async () => {
  const served = await appCoreServed({ noColor: false, next: "0.1.24" });
  try { await coreFactsSettled(); expect(runningCoreFacts()).toEqual({ newer_waiting: true }); } finally { await served.adapter.stop(); }
});

it.skipIf(platform !== "linux")("keeps nothing a run found once that run ended", async () => {
  const served = await appCoreServed({ noColor: false, next: "0.1.24", gate: true });
  await served.asked;
  await served.adapter.stop();
  served.release();
  await coreFactsSettled();
  expect(runningCoreFacts()).toEqual({});
});

it.skipIf(platform === "win32")("refuses another user's state directory before changing its mode", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-owner-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  chmodSync(dir, 0o755);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  spyOn(process, "geteuid").mockReturnValue(statSync(dir).uid + 1);
  await expect(startRuntime(dir, noAgents, standIn, noLogin)).rejects.toThrow();
  expect(statSync(dir).mode & 0o777).toBe(0o755);
  expect(existsSync(join(dir, "herdr-core.sock"))).toBe(false);
});

it("rejects herdr-core on an OS it is not served on before creating state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-freebsd-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const state = join(dir, "state");
  process.env["OVIS_RUNTIME"] = "herdr-core";
  Object.defineProperty(process, "platform", { value: "freebsd" });
  await expect(startRuntime(state, noAgents, standIn, noLogin)).rejects.toThrow(/not freebsd/);
  expect(existsSync(state)).toBe(false);
  expect(capabilities()).toBe(HERDR);
});

it("names herdr-core as the runtime served while it runs, and herdr again once it stops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-served-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  process.env["OVIS_RUNTIME"] = "herdr-core";
  expect(capabilities()).toBe(HERDR);
  const adapter = await startRuntime(join(dir, "state"), noAgents, standIn, noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  try {
    expect(capabilities()).toBe(HERDR_CORE);
  } finally {
    await adapter.stop();
  }
  expect(capabilities()).toBe(HERDR);
});

it.skipIf(platform !== "win32")("serves herdr-core on Windows through a named pipe the herdr client reaches, its folder held alone by a lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-windows-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  process.env["OVIS_RUNTIME"] = "herdr-core";
  const adapter = await startRuntime(join(dir, "state"), noAgents, standIn, noLogin, answeringCore);
  if (!adapter) throw new Error("runtime did not start");
  try {
    expect(adapter.socketPath).toMatch(/^\\\\\.\\pipe\\ovis-herdr-core-[0-9a-f]{32}$/);
    expect(process.env["HERDR_SOCKET"]).toBe(adapter.socketPath);
    expect(socketAddress(adapter.socketPath)).toBe(adapter.socketPath);
    // refused by its pipe, which a live server answers: the start probes the folder's address read-only before it looks
    // for the core, so it never reaches the folder's lock
    await expect(startRuntime(join(dir, "state"), noAgents, standIn, noLogin, answeringCore)).rejects.toThrow(/Another Ovis owns this state directory: the herdr-core socket is still listening/);
    // a junction to the same folder is refused as a link before its lock is tried, and what it points to is left as it was
    symlinkSync(join(dir, "state"), join(dir, "alias"), "junction");
    const before = readdirSync(join(dir, "state")).sort();
    await expect(startRuntime(join(dir, "alias"), noAgents, standIn, noLogin, answeringCore)).rejects.toThrow(/the state directory is a link: .*alias/);
    expect(readdirSync(join(dir, "state")).sort()).toEqual(before);
  } finally {
    await adapter.stop();
  }
  // a folder whose lock (LockFileEx) another holds while no pipe answers there is refused by that lock
  const held = holdStateFolder(join(dir, "state"));
  try {
    await expect(startRuntime(join(dir, "state"), noAgents, standIn, noLogin, answeringCore)).rejects.toThrow(/Another Ovis owns this state directory: .*herdr-core\.own is held/);
  } finally { held(); }
  const again = await startRuntime(join(dir, "state"), noAgents, standIn, noLogin, answeringCore);
  if (!again) throw new Error("runtime did not start again");
  await again.stop();
});

it("leaves the default runtime's state and socket unchanged even on Windows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-default-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const state = join(dir, "state");
  delete process.env["OVIS_RUNTIME"];
  process.env["HERDR_SOCKET"] = "default-socket";
  Object.defineProperty(process, "platform", { value: "win32" });
  expect(await startRuntime(state, noAgents, standIn, noLogin)).toBeNull();
  expect(existsSync(state)).toBe(false);
  expect(capabilities()).toBe(HERDR);
  expect(process.env["HERDR_SOCKET"]).toBe("default-socket");
});
