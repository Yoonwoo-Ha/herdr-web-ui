/**
 * What only a real Windows PC can show: its process table as PowerShell answers it, and a
 * session store on its own file system with its own path rules. Everything else about the
 * Windows branches is tested with rows and paths handed in (gjc-runtime.test.ts); these run
 * on the Windows runners of reusable CI and the remote-bundle workflow (#271).
 */
import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import * as nodeFs from "node:fs";
import { dlopen, FFIType } from "bun:ffi";
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { rm } from "node:fs/promises";

import { forgetClaudeSessions } from "../../agents/claude/claude-store.ts";
import { claudeProcessSession, processClaudeConfigDir } from "../../agents/claude/claude-sessions.ts";
import { agentStartArgs } from "../../agents/claude/claude-settings-file.ts";
import { Database } from "bun:sqlite";

import { processAlive } from "../../platform/process-start.ts";
import { directoryKey, sameDirectory } from "../../platform/directory-key.ts";
import { gjcSessionFile, storeRelative } from "../../agents/common/held-transcript.ts";
import { descendantArgv, windowsProcessStarted, windowsProcessTable } from "../../platform/windows-processes.ts";
import { windowsBridgeFiles, windowsHost } from "./remote-host.ts";
import { bridgeRegistry, descriptorPath, ensureBridgeRegistry, legacyRegistry, registerBridge } from "./bridge.ts";
import { leftoverBridge, leftoverNow, stopRegisteredBridge } from "./bridge-proof.ts";
import { registryUnsafe } from "./machine-setup.ts";
import type { SshConnection } from "./ssh.ts";
import { windowsCimBirth } from "../../platform/process-owner.ts";
import { psQuote } from "../../platform/powershell.ts";
import { startLine } from "../../herdr-core/core-wire-parts.ts";
import { powershellNativeArgs, shellCommandLine } from "../../platform/shell-quote.ts";
import { REMOTE_BUNDLE_VERSION } from "../../../../packages/protocol/machines.ts";
import { isAgyProcessName } from "../../agents/agy/agy-store.ts";
import { windowsFileUsers } from "../../platform/windows-restart-manager.ts";
import { ancestorsToRepoRoot } from "../../skills/walk.ts";
import { startInteractiveWindowsHerdr } from "../../herdr-host/windows-herdr-start.ts";
import * as ts from "typescript/ast";
import { parseSourceFile } from "../../../../scripts/ts-api.ts";
import { codexRolloutPath, storedCwdCondition } from "../../agents/codex/codex-rollout-paths.ts";

const onWindows = process.platform === "win32";

/** The JSON in `path` once it is whole; a file still being written reads as not there yet (#2165). */
function completeJson<T>(path: string): T | undefined {
  let text: string;
  try { text = readFileSync(path, "utf8"); }
  // a Windows scanner can hold the file just renamed into place for a moment
  catch (error) { if (["ENOENT", "EBUSY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined; throw error; }
  try { return JSON.parse(text) as T; }
  catch (error) { if (error instanceof SyntaxError) return undefined; throw error; }
}

/**
 * Waits for the whole JSON in `path`, looking once when the watch starts (it may be there already), again on every
 * change in `dir`, and a last time when `ms` runs out: a change whose event was merged or missed, or a look while the
 * file was busy with no change after it, still counts.
 */
function watchJson<T>(dir: string, path: string, ms: number): { result: Promise<T>; looked: () => Promise<void>; close: () => Promise<void> } {
  const watcher = watch(dir);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const lookers: (() => void)[] = [];
  const result = new Promise<T>((resolve, reject) => {
    const look = (): boolean => {
      try {
        const value = completeJson<T>(path);
        if (value === undefined) return false;
        clearTimeout(deadline);
        resolve(value);
      } catch (error) { clearTimeout(deadline); reject(error); }
      return true;
    };
    deadline = setTimeout(() => { if (!look()) reject(new Error(`${path} was not written`)); }, ms);
    watcher.on("change", () => {
      look();
      for (const looker of lookers.splice(0)) looker();
    });
    look();
  });
  void result.catch(() => {});
  return {
    result,
    looked: () => Promise.race([new Promise<void>((resolve) => lookers.push(resolve)), result.then(() => {})]),
    close: async () => {
      clearTimeout(deadline);
      const closed = new Promise<void>((resolve) => watcher.once("close", resolve));
      watcher.close();
      await closed;
    },
  };
}

it("waits past a half-written result until the whole file is renamed into place (#2165)", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-result-wait-"));
  const path = join(root, "result.json");
  const waiting = watchJson<{ pid: number }>(root, path, 15_000);
  try {
    let settled = false;
    void waiting.result.then(() => { settled = true; }, () => { settled = true; });
    const looked = waiting.looked();
    writeFileSync(path, "{\"pid\":");
    await looked;
    await Promise.resolve();
    expect(settled).toBe(false);
    writeFileSync(`${path}.tmp`, JSON.stringify({ pid: 7 }));
    renameSync(`${path}.tmp`, path);
    expect(await waiting.result).toEqual({ pid: 7 });
  } finally {
    await waiting.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// A hosted Windows runner can take more than bun's default 5 s on any native call (#2104).
// Parsing this whole native-only file with TypeScript can itself exceed Bun's default 5 s on a busy runner.
it("gives every Windows-only case a budget sized for a busy hosted runner (#2104)", () => {
  const file = parseSourceFile(import.meta.path, readFileSync(import.meta.path, "utf8"));
  const cases: { name: string; budget: number | undefined }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isCallExpression(node.expression) && node.expression.expression.getText(file) === "it.skipIf") {
      const [name, , budget] = node.arguments;
      cases.push({ name: name!.getText(file), budget: budget && ts.isNumericLiteral(budget) ? Number(budget.text) : undefined });
    }
    node.forEachChild(visit);
  };
  visit(file);
  expect(cases.length).toBeGreaterThan(10);
  expect(cases.filter(({ budget }) => budget === undefined || budget < 30_000)).toEqual([]);
}, 30_000);

it.skipIf(!onWindows)("waits when Windows accepts an interactive task without running it, but rejects a failed launcher", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-desktop-not-run-"));
  const marker = join(root, "unexpected-child");
  const script = join(root, "child.ts");
  writeFileSync(script, `await Bun.write(${JSON.stringify(marker)}, 'launched');`);
  const spawn = Bun.spawn.bind(Bun);
  let failedResult = false;
  const failures: unknown[] = [];
  // Replay Run returning no instance while the real, fresh task remains Ready/never-run.
  const intercepted = spyOn(Bun, "spawn").mockImplementation(((command: string[], options: Parameters<typeof Bun.spawn>[1]) => {
    const args = [...command];
    const encoded = args.indexOf("-EncodedCommand") + 1;
    let source = Buffer.from(args[encoded]!, "base64").toString("utf16le");
    source = source.replace("try { $running = $registered.Run($null) }", "try { $running = $null }");
    if (failedResult) source = source.replace("$deadline = [DateTime]::UtcNow.AddSeconds(30)", "$registered = [pscustomobject]@{ State = 3; LastTaskResult = 1 }; $deadline = [DateTime]::UtcNow.AddSeconds(30)");
    args[encoded] = Buffer.from(source, "utf16le").toString("base64");
    return spawn(args, options);
  }) as typeof Bun.spawn);
  try {
    expect(await startInteractiveWindowsHerdr(process.execPath, [script], join(root, "herdr.log"))).toBe("waiting_login");
    expect(existsSync(marker)).toBe(false);
    expect(readdirSync(root).filter((name) => name.startsWith("herdr-start-"))).toEqual([]);
    failedResult = true;
    await expect(startInteractiveWindowsHerdr(process.execPath, [script], join(root, "herdr.log"))).rejects.toThrow("exited before reading its payload");
    expect(existsSync(marker)).toBe(false);
    expect(readdirSync(root).filter((name) => name.startsWith("herdr-start-"))).toEqual([]);
  } catch (error) { failures.push(error); }
  intercepted.mockRestore();
  try { rmSync(root, { recursive: true, force: true }); } catch (error) { failures.push(error); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Desktop wait test and cleanup failed");
}, 30_000);

it.skipIf(!onWindows)("starts a desktop child outside the launcher, preserving quoted arguments and private environment, or waits without launching", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-desktop start 한글-"));
  const registry = join(root, "physical registry");
  const legacy = join(root, "legacy registry");
  mkdirSync(registry);
  symlinkSync(registry, legacy, "junction");
  const resultPath = join(root, "result.json");
  const stopPath = join(root, "stop");
  const stoppedPath = join(root, "stopped.json");
  const consolePath = join(root, "launcher-console.json");
  const script = join(root, "child with spaces.ts");
  const sentinel = "private-launch-sentinel-\"&%!\n한글";
  const previous = process.env["OVIS_START_TEST_SECRET"];
  const waiting = watchJson<{ pid: number; secret: string; args: string[]; session: number; priority: number }>(root, resultPath, 15_000);
  writeFileSync(script, `import { watch, existsSync, renameSync, writeFileSync } from 'node:fs';
import { dlopen, FFIType } from 'bun:ffi';
const { symbols } = dlopen('kernel32.dll', { ProcessIdToSessionId: { args: [FFIType.u32, FFIType.ptr], returns: FFIType.i32 }, GetCurrentProcess: { args: [], returns: FFIType.ptr }, GetPriorityClass: { args: [FFIType.ptr], returns: FFIType.u32 } });
const session = new Uint32Array(1); if (!symbols.ProcessIdToSessionId(process.pid, session)) throw new Error('no session');
// on its stop file: says so in a file of its own, then exits; looked for again at once, for a stop written before the watch
const stop = () => { if (!existsSync(${JSON.stringify(stopPath)})) return; writeFileSync(${JSON.stringify(`${stoppedPath}.tmp`)}, '{}'); renameSync(${JSON.stringify(`${stoppedPath}.tmp`)}, ${JSON.stringify(stoppedPath)}); process.exit(0); };
watch(${JSON.stringify(root)}, stop);
stop();
// a stop whose event never comes still cannot keep it past the test's own 60 s
setTimeout(() => process.exit(0), 55_000);
// written whole under another name first: the result's name only appears with all of it (#2165)
writeFileSync(${JSON.stringify(`${resultPath}.tmp`)}, JSON.stringify({pid:process.pid, secret:process.env.OVIS_START_TEST_SECRET, args:process.argv.slice(2), session:session[0], priority:symbols.GetPriorityClass(symbols.GetCurrentProcess())}));
renameSync(${JSON.stringify(`${resultPath}.tmp`)}, ${JSON.stringify(resultPath)});
`);
  process.env["OVIS_START_TEST_SECRET"] = sentinel;
  const failures: unknown[] = [];
  let child: "none" | "running" | "unknown" = "unknown";
  const spawn = Bun.spawn.bind(Bun);
  // Inspect the actual first console process, not just Herdr (which was already hidden).
  const intercepted = spyOn(Bun, "spawn").mockImplementation(((command: string[], options: Parameters<typeof Bun.spawn>[1]) => {
    const launched = spawn(command, { ...options, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const stdin = launched.stdin;
    if (!stdin || typeof stdin === "number") throw new Error("The desktop launcher needs a payload pipe");
    return new Proxy(launched, {
      get(target, key) {
        if (key !== "stdin") return Reflect.get(target, key);
        return {
          write(text: string) {
            const payload = JSON.parse(text);
            payload.launcher = `import * as probeFS from 'node:fs';
import { dlopen as probeDlopen, FFIType as probeType } from 'bun:ffi';
const probeKernel = probeDlopen('kernel32.dll', { GetStartupInfoW: { args: [probeType.ptr], returns: probeType.void }, GetConsoleWindow: { args: [], returns: probeType.ptr } });
const probeUser = probeDlopen('user32.dll', { IsWindowVisible: { args: [probeType.ptr], returns: probeType.i32 } });
// STARTUPINFOW's x64 layout, the only supported Windows architecture.
const probeInfo = Buffer.alloc(104);
probeKernel.symbols.GetStartupInfoW(probeInfo);
const probeWindow = probeKernel.symbols.GetConsoleWindow();
probeFS.writeFileSync(${JSON.stringify(consolePath)}, JSON.stringify({ flags: probeInfo.readUInt32LE(60), show: probeInfo.readUInt16LE(64), visible: Boolean(probeWindow && probeUser.symbols.IsWindowVisible(probeWindow)) }));
probeUser.close(); probeKernel.close();
` + payload.launcher;
            return stdin.write(JSON.stringify(payload));
          },
          end: () => stdin.end(),
        };
      },
    });
  }) as typeof Bun.spawn);
  try {
    const started = await startInteractiveWindowsHerdr(process.execPath, [script, "argument with spaces & 한글", 'a "quoted" value'], join(legacy, "herdr.log"));
    if (started === "waiting_login") {
      child = "none";
      expect(existsSync(resultPath)).toBe(false);
    } else {
      // The bridge-side launch call returned; the hidden launcher and child keep running independently.
      const result = await waiting.result;
      child = "running";
      const launcherConsole = JSON.parse(readFileSync(consolePath, "utf8")) as { flags: number; show: number; visible: boolean };
      expect(launcherConsole.flags & 1).toBe(1); // STARTF_USESHOWWINDOW
      expect(launcherConsole.show).toBe(0); // SW_HIDE on the Bun launcher itself
      expect(launcherConsole.visible).toBe(false);
      expect(result.session).toBeGreaterThan(0);
      // NORMAL_PRIORITY_CLASS: herdr and all it starts inherit the launcher's class, below normal at a task's default
      expect(result.priority).toBe(0x20);
      expect(result.secret).toBe(sentinel);
      expect(result.args).toEqual(["argument with spaces & 한글", 'a "quoted" value']);
      expect(() => process.kill(result.pid, 0)).not.toThrow();
    }
    expect(readdirSync(registry).filter((name) => name.startsWith("herdr-start-"))).toEqual([]);
  } catch (error) { failures.push(error); }
  intercepted.mockRestore();
  try {
    await waiting.close();
    if (previous === undefined) delete process.env["OVIS_START_TEST_SECRET"]; else process.env["OVIS_START_TEST_SECRET"] = previous;
    // The child ends itself on its stop file: nothing is signalled by the pid it wrote, which by now may be another
    // process's. Its watch keeps root busy until it exits, which the removal waits out.
    const acknowledged = child === "running" ? watchJson<Record<string, never>>(root, stoppedPath, 20_000) : undefined;
    writeFileSync(stopPath, "");
    if (acknowledged) {
      try { await acknowledged.result; child = "none"; } finally { await acknowledged.close(); }
    }
    if (child !== "none") throw new Error(`${root} is kept with its stop file: a child that did not say it stopped may still run or start`);
    // Remove the junction itself before recursively cleaning its target fixture.
    await rm(legacy, { force: true, recursive: true });
    // the child exits by itself now, in the desktop session: a slow hosted runner gets more than the 5 s a kill needed
    const cleanupBy = Date.now() + 20_000;
    for (;;) {
      try { await rm(root, { recursive: true, force: true }); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || Date.now() >= cleanupBy) throw error;
        await Bun.sleep(25);
      }
    }
  } catch (error) { failures.push(error); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Desktop startup test and cleanup failed");
}, 60_000);

it.skipIf(!onWindows)("stops skill discovery at the user's home whatever its letter case", () => {
  const home = mkdtempSync(join(tmpdir(), "herdr-home-case-"));
  const before = process.env["USERPROFILE"];
  try {
    process.env["USERPROFILE"] = home.toLowerCase();
    // home is itself a repository: a folder under it with no .git of its own must not reach it
    mkdirSync(join(home, ".git"));
    const cwd = join(home.toUpperCase(), "work", "sub");
    mkdirSync(cwd, { recursive: true });
    expect(ancestorsToRepoRoot(cwd)).toEqual([cwd]);
    expect(ancestorsToRepoRoot(home.toUpperCase())).toEqual([]);
    // and a folder above home in another case is not a project of its own either
    expect(ancestorsToRepoRoot(dirname(home).toUpperCase())).toEqual([]);
  } finally {
    if (before === undefined) delete process.env["USERPROFILE"]; else process.env["USERPROFILE"] = before;
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

it.skipIf(!onWindows)("finds this process holding an open file through Restart Manager, then observes its release", () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-agy-native-"));
  const path = join(root, "conversation.lock");
  let fd: number | undefined;
  try {
    fd = openSync(path, "w+");
    expect(windowsFileUsers([path])?.map(({ pid }) => pid)).toContain(process.pid);
    closeSync(fd);
    fd = undefined;
    const after = windowsFileUsers([path]);
    expect(after).not.toBeNull();
    expect(after!.map(({ pid }) => pid)).not.toContain(process.pid);
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

it.skipIf(!onWindows)("recognizes Windows Agy executable names and full paths regardless of letter case", () => {
  expect(isAgyProcessName("agy.exe")).toBe(true);
  expect(isAgyProcessName("AGY.ExE")).toBe(true);
  expect(isAgyProcessName("C:\\Programs\\Antigravity\\AgY.eXe")).toBe(true);
  expect(isAgyProcessName("c:\\PROGRAMS\\ANTIGRAVITY\\AGY.EXE")).toBe(true);
  expect(isAgyProcessName("C:\\Programs\\agyx.exe")).toBe(false);
}, 30_000);

it.skipIf(!onWindows)("reads this account's own profile folder as Windows sets it, read-only entries included, and refuses a write right for another SID", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-profile-")));
  const run = (script: string) => Bun.$`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`.env(asSshSession(home)).nothrow().text();
  const read = () => windowsHost.descriptors({ runPowerShell: run } as unknown as SshConnection).then((found) => found.length, (error: Error) => error.message);
  // a read-only entry for an AppContainer capability, as on every real profile folder
  const capability = "S-1-15-3-65536-599108337-2355189375-1353122160-3480128286-3345335107-485756383-4087318168-230526575";
  try {
    const bridges = join(home, ".ovis", "bridges");
    ensureBridgeRegistry(bridges);
    writeFileSync(join(bridges, "a1.json"), JSON.stringify({ port: 1, token: "a".repeat(64), socket_path: "a" }));
    await Bun.$`icacls ${home} /grant ${`*${capability}:(RX)`}`.quiet();
    expect(await read()).toBe(1);
    await Bun.$`icacls ${home} /grant ${`*${capability}:(W)`}`.quiet();
    expect(await read()).toContain(`at ${home} `);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

/**
 * The environment Windows PowerShell gets in an SSH session, with this test's profile: not this process's PSModulePath,
 * which a PowerShell 7 parent leaves pointing at its own modules, where 5.1 cannot load Get-Acl's.
 */
function asSshSession(home: string): Record<string, string | undefined> {
  const { PSModulePath: _, ...rest } = process.env;
  return { ...rest, USERPROFILE: home };
}

it.skipIf(!onWindows)("reads the old folder's registrations only as regular files, 16 KiB and a byte at most each, and only of the sockets asked for", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-legacy-")));
  let said = "";
  const run = async (script: string) => (said = await Bun.$`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`.env(asSshSession(home)).nothrow().text());
  try {
    const legacy = join(home, ".config", "herdr-web-ui", "bridges");
    mkdirSync(legacy, { recursive: true });
    const name = (socket: string) => `${createHash("sha256").update(socket).digest("hex")}.json`;
    writeFileSync(join(legacy, name("a")), JSON.stringify({ port: 1, token: "a".repeat(64), socket_path: "a" }));
    writeFileSync(join(legacy, name("big")), "x".repeat(20_000));
    writeFileSync(join(home, "elsewhere.json"), JSON.stringify({ port: 2, token: "b".repeat(64), socket_path: "linked" }));
    symlinkSync(join(home, "elsewhere.json"), join(legacy, name("linked")), "file");
    // one of a socket not asked for is never read
    writeFileSync(join(legacy, name("other")), JSON.stringify({ port: 3, token: "c".repeat(64), socket_path: "other" }));
    const found = await windowsHost.legacyDescriptors({ runPowerShell: run } as unknown as SshConnection, ["a", "big", "linked"]);
    expect(found.map((descriptor) => descriptor.socket_path)).toEqual(["a"]);
    expect(said.includes(name("other"))).toBe(false);
    const sizes = said.split(/\r?\n/).filter((line) => line.startsWith("BODY ")).map((line) => Buffer.from(line.slice(line.lastIndexOf(" ") + 1), "base64").byteLength);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(16 * 1024 + 1);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("starts a bridge only into a bridges folder of the account's own, writing nothing into one that is not (#6427)", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-start-")));
  const run = (script: string) => Bun.$`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`.env(asSshSession(home)).nothrow().text();
  const start = () => windowsHost.start({ runPowerShell: run } as unknown as SshConnection, { session: undefined, herdrPath: "C:\\none\\herdr.exe", inspection: { home, platform: "win32-x64", runtimeDir: join(home, "no-runtime") }, headless: true } as never).then(() => "started", (error: Error) => error.message);
  try {
    const elsewhere = join(home, "elsewhere");
    mkdirSync(join(home, ".ovis"), { recursive: true });
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, ".ovis", "bridges"), "junction");
    expect(await start()).toContain(`at ${join(home, ".ovis", "bridges")} `);
    expect(readdirSync(elsewhere)).toEqual([]);
    rmSync(join(home, ".ovis", "bridges"));
    // one another account may read
    const bridges = join(home, ".ovis", "bridges");
    mkdirSync(bridges);
    const guest = (await run("(Get-LocalUser | Where-Object { $_.SID.Value -like '*-501' }).SID.Value")).trim();
    await Bun.$`icacls ${bridges} /grant ${`*${guest}:(R)`}`.quiet();
    expect(await start()).toContain(`at ${bridges} `);
    expect(readdirSync(bridges)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("holds the profile folder and ~\\.ovis to the rule the app reads them with, creating nothing below one another account may change", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-parents-")));
  const guest = (await Bun.$`powershell -NoProfile -NonInteractive -Command ${"(Get-LocalUser | Where-Object { $_.SID.Value -like '*-501' }).SID.Value"}`.env(asSshSession(home)).text()).trim();
  try {
    await Bun.$`icacls ${home} /grant ${`*${guest}:(W)`}`.quiet();
    expect(() => ensureBridgeRegistry(join(home, ".ovis", "bridges"))).toThrow(registryUnsafe(home));
    expect(existsSync(join(home, ".ovis"))).toBe(false);
    await Bun.$`icacls ${home} /remove:g ${`*${guest}`}`.quiet();
    mkdirSync(join(home, ".ovis"));
    await Bun.$`icacls ${join(home, ".ovis")} /grant ${`*${guest}:(W)`}`.quiet();
    expect(() => ensureBridgeRegistry(join(home, ".ovis", "bridges"))).toThrow(registryUnsafe(join(home, ".ovis")));
    expect(existsSync(join(home, ".ovis", "bridges"))).toBe(false);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("refuses a ~\\.ovis\\bridges that is a file, reading nothing there and leaving it unchanged", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-file-")));
  const run = (script: string) => Bun.$`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`.env(asSshSession(home)).nothrow().text();
  try {
    const bridges = join(home, ".ovis", "bridges");
    mkdirSync(join(home, ".ovis"));
    writeFileSync(bridges, "not a folder");
    expect(() => ensureBridgeRegistry(bridges)).toThrow(registryUnsafe(bridges));
    expect(await windowsHost.descriptors({ runPowerShell: run } as unknown as SshConnection).then(() => "read", (error: Error) => error.message)).toBe(registryUnsafe(bridges));
    expect(readFileSync(bridges, "utf8")).toBe("not a folder");
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("refuses a ~\\.ovis that is a junction, creating nothing where it points", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-junction-")));
  try {
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, ".ovis"), "junction");
    expect(() => ensureBridgeRegistry(join(home, ".ovis", "bridges"))).toThrow(registryUnsafe(join(home, ".ovis")));
    expect(readdirSync(elsewhere)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("replaces every entry of a bridges folder that was there before, an extra read entry another account would inherit included", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-existing-")));
  const ps = (script: string) => Bun.$`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`.nothrow().text();
  const rules = async (path: string) => (await ps(`[IO.Directory]::GetAccessControl('${path}').GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value }`)).trim().split(/\r?\n/).filter(Boolean).sort();
  try {
    const bridges = join(home, ".ovis", "bridges");
    mkdirSync(bridges, { recursive: true });
    // the built-in Guest account may read it, and what is put in it
    const guest = (await ps("(Get-LocalUser | Where-Object { $_.SID.Value -like '*-501' }).SID.Value")).trim();
    await Bun.$`icacls ${bridges} /grant ${`*${guest}:(OI)(CI)R`}`.quiet();
    ensureBridgeRegistry(bridges);
    const me = (await ps("[Security.Principal.WindowsIdentity]::GetCurrent().User.Value")).trim();
    expect(await rules(bridges)).toEqual([me, "S-1-5-18", "S-1-5-32-544"].sort());
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("reads a registry whose Windows PowerShell cannot load the Security module (a PowerShell 7 module path first)", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-nosecurity-")));
  // a Microsoft.PowerShell.Security that only PowerShell 7 can load, first on the module path: Windows PowerShell finds
  // Get-Acl there and cannot load it, as it does with PowerShell 7's own modules first (a pwsh session's children)
  const modules = join(home, "pwsh-modules"), security = join(modules, "Microsoft.PowerShell.Security");
  mkdirSync(security, { recursive: true });
  writeFileSync(join(security, "Microsoft.PowerShell.Security.psd1"), "@{ ModuleVersion = '7.0.0.0'; CompatiblePSEditions = @('Core'); PowerShellVersion = '7.0'; RootModule = 'Microsoft.PowerShell.Security.dll'; CmdletsToExport = @('Get-Acl', 'Set-Acl') }");
  const machine = (await Bun.$`powershell -NoProfile -Command ${"[Environment]::GetEnvironmentVariable('PSModulePath', 'Machine')"}`.env(asSshSession(home)).text()).trim();
  const run = (script: string) => Bun.$`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`.env({ ...asSshSession(home), PSModulePath: `${modules};${machine}` }).nothrow().text();
  try {
    // the module stand-in does what the hosted runner's did: Get-Acl cannot load
    expect(await run("try { $null = Get-Acl -LiteralPath $env:USERPROFILE; 'loaded' } catch { 'not loaded' }")).toContain("not loaded");
    const bridges = join(home, ".ovis", "bridges");
    ensureBridgeRegistry(bridges);
    writeFileSync(join(bridges, "a1.json"), JSON.stringify({ port: 1, token: "a".repeat(64), socket_path: "a" }));
    const found = await windowsHost.descriptors({ runPowerShell: run } as unknown as SshConnection).then((list) => list.length, (error: Error) => error.message);
    expect(found).toBe(1);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

/**
 * node:fs as it was before any test here replaced it (mock.module changes the module in place, and mock.restore leaves
 * a module mock as it is): what a test that makes one of its calls fail puts back.
 */
const realFs = { ...nodeFs };
afterEach(async () => { await mock.module("node:fs", () => realFs); });

it.skipIf(!onWindows)("registers in ~\\.ovis\\bridges when the legacy folder's lookup is refused, skipping only the entry for older apps", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-nolegacy-")));
  const legacy = join(home, ".config", "herdr-web-ui");
  mkdirSync(legacy, { recursive: true });
  const saved = { USERPROFILE: process.env["USERPROFILE"], HERDR_SOCKET: process.env["HERDR_SOCKET"] };
  process.env["USERPROFILE"] = home;
  process.env["HERDR_SOCKET"] = join(home, "herdr.sock");
  // the legacy folder's junction check (lstat) is refused, as for an account that may not read it; nothing else is
  const refused = (path: unknown) => typeof path === "string" && path.toLowerCase() === legacy.toLowerCase();
  await mock.module("node:fs", () => ({ ...realFs, lstatSync: (...args: Parameters<typeof realFs.lstatSync>) => {
    if (refused(args[0])) throw Object.assign(new Error(`EACCES: permission denied, lstat '${legacy}'`), { code: "EACCES" });
    return realFs.lstatSync(...args);
  } }));
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    // the lookup does fail here, or this proves nothing
    expect(() => legacyRegistry()).toThrow("EACCES");
    const registration = registerBridge(4242, "f".repeat(64));
    const said = { registered: registration.registered, strict: existsSync(descriptorPath()), copy: existsSync(join(legacy, "bridges")), skipped: warned.mock.calls.some((call) => String(call[0]).includes("entry for older apps is not written")) };
    registration.close();
    expect(said).toEqual({ registered: true, strict: true, copy: false, skipped: true });
  } finally {
    warned.mockRestore();
    await mock.module("node:fs", () => realFs);
    expect(lstatSync(legacy).isDirectory()).toBe(true);
    process.env["USERPROFILE"] = saved.USERPROFILE;
    if (saved.HERDR_SOCKET === undefined) delete process.env["HERDR_SOCKET"]; else process.env["HERDR_SOCKET"] = saved.HERDR_SOCKET;
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("refuses a bridges folder or a registration another account may read", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-readable-")));
  const run = (script: string) => Bun.$`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`.env(asSshSession(home)).nothrow().text();
  const read = () => windowsHost.descriptors({ runPowerShell: run } as unknown as SshConnection).then((found) => found.length, (error: Error) => error.message);
  const guest = (await run("(Get-LocalUser | Where-Object { $_.SID.Value -like '*-501' }).SID.Value")).trim();
  try {
    const bridges = join(home, ".ovis", "bridges"), file = join(bridges, "a1.json");
    ensureBridgeRegistry(bridges);
    writeFileSync(file, JSON.stringify({ port: 1, token: "a".repeat(64), socket_path: "a" }));
    expect(await read()).toBe(1);
    // the path as PowerShell lists it: a profile with a short (8.3) name, as a hosted runner's, comes back in its long form,
    // so it is matched from the test's own folder down
    await Bun.$`icacls ${file} /grant ${`*${guest}:(R)`}`.quiet();
    expect(await read()).toContain(`${join(basename(home), ".ovis", "bridges", "a1.json")} is a link`);
    await Bun.$`icacls ${file} /remove:g ${`*${guest}`}`.quiet();
    await Bun.$`icacls ${bridges} /grant ${`*${guest}:(R)`}`.quiet();
    expect(await read()).toContain(`${join(basename(home), ".ovis", "bridges")} is a link`);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("creates the bridges' folder with a DACL of this account, SYSTEM and Administrators alone, inheritance removed", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-dacl-")));
  try {
    const dir = join(home, ".ovis", "bridges");
    ensureBridgeRegistry(dir);
    // read through .NET, as the app reads it: no module, whatever the parent's module path (a hosted runner's steps run under pwsh)
    const me = (await Bun.$`powershell -NoProfile -Command ${"[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"}`.text()).trim();
    const read = `$a = (New-Object IO.DirectoryInfo '${dir}').GetAccessControl(); Write-Output ('protected=' + $a.AreAccessRulesProtected); $a.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { Write-Output ($_.IdentityReference.Value + ' ' + $_.AccessControlType + ' ' + $_.IsInherited) }`;
    const lines = (await Bun.$`powershell -NoProfile -Command ${read}`.text()).trim().split(/\r?\n/).map((line) => line.trim());
    expect(lines[0]).toBe("protected=True");
    expect(lines.slice(1).sort()).toEqual([`${me} Allow False`, "S-1-5-18 Allow False", "S-1-5-32-544 Allow False"].sort());
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.skipIf(!onWindows)("keeps the older releases' bridges in the migration junction's target, read without going through it (release QA 7c)", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-bridge-registry-")));
  const before = process.env["USERPROFILE"];
  const legacy = join(home, ".config", "herdr-web-ui");
  try {
    process.env["USERPROFILE"] = home;
    expect(legacyRegistry()).toBe(join(legacy, "bridges"));
    const target = join(home, ".config", "ovis");
    mkdirSync(target, { recursive: true });
    symlinkSync(target, legacy, "junction");
    expect(legacyRegistry()).toBe(join(target, "bridges"));
    expect(bridgeRegistry()).toBe(join(home, ".ovis", "bridges"));
  } finally {
    if (before === undefined) delete process.env["USERPROFILE"]; else process.env["USERPROFILE"] = before;
    if (existsSync(legacy)) rmSync(legacy);
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

/**
 * `script`'s output from Windows PowerShell, started as an SSH host starts it: from PowerShell 7 (the CI step) the
 * child would inherit its module path, and Windows PowerShell then cannot load its own modules (Get-FileHash). A
 * failure says its exit code and both streams.
 */
async function windowsPowerShell(script: string): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
  // no progress, as over SSH (ssh.ts): over a pipe PowerShell 5 writes it to stderr as CLIXML, where it buries what failed
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'; ${script}`, "utf16le").toString("base64");
  const child = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { stdout: "pipe", stderr: "pipe", env });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`powershell.exe exited with ${code}\nstdout: ${stdout}\nstderr: ${stderr}`);
  return stdout;
}

/**
 * Removes a fixture folder once Windows lets go of it, within `ms`. A process the test started can still be exiting
 * and hold its executable, its log or its folder; nothing waits for that process. Bun's rm takes `maxRetries` but
 * never reads it (bun 1.4.2, apps/web/src/runtime/node/node_fs.rs: the options parser keeps it, and `rm` deletes the tree once),
 * so the retry is here, on the codes Node's rm retries.
 */
async function removeFixture(path: string, ms: number): Promise<void> {
  const removeBy = Date.now() + ms;
  for (;;) {
    try { await rm(path, { recursive: true, force: true }); return; }
    catch (error) {
      if (!["EBUSY", "ENOTEMPTY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "") || Date.now() >= removeBy) throw error;
      await Bun.sleep(25);
    }
  }
}

for (const migrated of [false, true]) {
  it.skipIf(!onWindows)(`writes the Windows bridge launcher and reads startup status with migration junction=${migrated}`, async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-registry-native-")));
    const legacy = join(home, ".config", "herdr-web-ui");
    const target = migrated ? join(home, "physical [%TEMP%] registry's folder") : legacy;
    // a bridge registers, logs and reports in ~\.ovis\bridges; the folder older releases used (behind its migration
    // junction or not) stays where it is, and nothing of the launcher goes through it
    const oldRegistry = join(target, "bridges");
    const registry = join(home, ".ovis", "bridges");
    const session = migrated ? "web-qa" : undefined;
    const files = windowsBridgeFiles(session);
    const runPowerShell = async (script: string) =>
      (await windowsPowerShell(`[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; $env:USERPROFILE=${psQuote(home)}; $env:APPDATA=${psQuote(home)}; $env:LOCALAPPDATA=${psQuote(home)}; $env:XDG_CONFIG_HOME=''; ${script}`)).replaceAll("\r\n", "\n").trim();
    const ssh = { runPowerShell } as unknown as SshConnection;
    const failures: unknown[] = [];
    try {
      mkdirSync(oldRegistry, { recursive: true });
      ensureBridgeRegistry(registry);
      if (migrated) {
        mkdirSync(join(home, ".config"));
        symlinkSync(target, legacy, "junction");
      }
      const inspection = await windowsHost.inspect(ssh, session);
      expect(inspection.registryDir).toBe(registry);
      const descriptor = { pid: 2147483647, port: 1, token: "fixture", socket_path: "C:\\Users\\홍길동\\herdr.sock", bridge_protocol: 1, bundle_version: REMOTE_BUNDLE_VERSION, birth: { platform: "win32", value: "1" } };
      // UTF-8 without a BOM, as the bridge writes it: a non-ASCII profile must read back unchanged (#3852)
      writeFileSync(join(registry, "fixture[1].json"), JSON.stringify(descriptor));
      expect(await windowsHost.descriptors(ssh)).toEqual([descriptor]);
      expect((await windowsHost.inspect(ssh, session)).descriptors).toEqual([descriptor]);
      // one read from the folder older releases used is never stopped from here, and nothing there is removed, though no
      // process holds its pid either
      const oldEntry = join(oldRegistry, `${createHash("sha256").update(descriptor.socket_path).digest("hex")}.json`);
      writeFileSync(oldEntry, JSON.stringify(descriptor));
      expect(await stopRegisteredBridge(ssh, "windows", { ...descriptor, legacy: true }, "win32-x64")).toBe(false);
      expect(existsSync(oldEntry)).toBe(true);
      // no process holds that pid: the bridge is gone, and the registration it could not withdraw goes too, from
      // ~\.ovis\bridges alone
      expect(await stopRegisteredBridge(ssh, "windows", descriptor, "win32-x64")).toBe(true);
      expect([existsSync(join(registry, "fixture[1].json")), existsSync(oldEntry)]).toEqual([false, true]);
      mkdirSync(inspection.runtimeDir, { recursive: true });
      const standIn = join(home, "stand-in.ts");
      const startedPath = join(home, "started.json");
      writeFileSync(standIn, `import { renameSync, writeFileSync, writeSync } from "node:fs";
writeSync(1, "bridge log line\\n");
writeFileSync(${JSON.stringify(`${startedPath}.tmp`)}, JSON.stringify({ session: process.env.HERDR_REMOTE_SESSION ?? "", cwd: process.cwd(), entry: process.argv[2] }));
renameSync(${JSON.stringify(`${startedPath}.tmp`)}, ${JSON.stringify(startedPath)});
`);
      expect(Bun.spawnSync([process.execPath, "build", "--compile", standIn, "--outfile", join(inspection.runtimeDir, "ovis-server.exe")], { stdout: "ignore", stderr: "inherit" }).exitCode).toBe(0);
      writeFileSync(join(registry, files.status), "interactive_failed: stale attempt");
      // what the started bridge leaves, watched before the start; not its launcher's process, which can be gone before
      // anything looks it up
      const started = watchJson<{ session: string; cwd: string; entry: string }>(home, startedPath, 30_000);
      try {
        await windowsHost.start(ssh, { session, herdrPath: "C:\\herdr.exe", inspection });
        const result = await started.result.catch((error: unknown) => {
          let log: string;
          try { log = readFileSync(join(registry, files.log), "utf8"); } catch (readError) { log = `not read: ${(readError as Error).message}`; }
          throw new Error(`${(error as Error).message}\nbridge log: ${log}`, { cause: error });
        });
        expect(result).toEqual({ session: session ?? "", cwd: home, entry: "remote" });
      } finally { await started.close(); }
      const launcher = readFileSync(join(registry, files.launcher), "utf8");
      expect(launcher.startsWith("@echo off\r\n")).toBe(true);
      expect(launcher).toContain(`set "HERDR_REMOTE_SESSION=${session ?? ""}"`);
      // the log goes beside the launcher, in the registry's resolved folder: over SSH cmd.exe cannot open a path
      // through the migration junction, and then never runs Bun (release QA 7c)
      expect(launcher.toLowerCase()).not.toContain(legacy.toLowerCase());
      expect(readFileSync(join(registry, files.log), "utf8")).toContain("bridge log line");
      expect(existsSync(join(registry, files.status))).toBe(false);
      writeFileSync(join(registry, files.status), "interactive_failed: this attempt");
      expect(await windowsHost.startupNotice(ssh, session)).toBe("this attempt");
    } catch (error) { failures.push(error); }
    try {
      if (migrated && existsSync(legacy)) await runPowerShell(`[IO.Directory]::Delete(${psQuote(legacy)})`);
      // The launcher and the stand-in may still be exiting once started.json is there, holding the log or the
      // executable: 20 s, no less than the 15 s the old test waited for the launcher before removing the folder.
      await removeFixture(home, 20_000);
    } catch (error) { failures.push(error); }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Bridge start test and cleanup failed");
    // the steps before the wait for started.json on a busy runner, its 30 s, and the 20 s removal
  }, 90_000);
}

it.skipIf(!onWindows)("installs with native tar when PATH shadows tar, and preserves the runtime after bad extraction", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-bundle-native-")));
  const before = process.env["OVIS_BUNDLE_MANIFEST"];
  const runtime = join(home, "herdr-web-ui", `remote-v${REMOTE_BUNDLE_VERSION}`);
  const runPowerShell = async (script: string) =>
    (await windowsPowerShell(`$env:LOCALAPPDATA=${psQuote(home)}; $env:PATH=${psQuote(join(home, "shadow"))}+';'+$env:PATH; ${script}`)).trim();
  const ssh = { runPowerShell, upload: async (source: string, destination: string) => copyFileSync(source, destination) } as unknown as SshConnection;
  try {
    // the bundle's server, compiled as the bundle's is: the install runs `ovis-server.exe remote --help` and refuses a
    // runtime it does not answer with exit 0; any other command fails
    mkdirSync(join(home, "input"), { recursive: true });
    const standIn = join(home, "stand-in.ts");
    writeFileSync(standIn, `process.exit(process.argv[2] === "remote" && process.argv[3] === "--help" && process.argv.length === 4 ? 0 : 2);`);
    expect(Bun.spawnSync([process.execPath, "build", "--compile", standIn, "--outfile", join(home, "input", "ovis-server.exe")], { stdout: "ignore", stderr: "inherit" }).exitCode).toBe(0);
    mkdirSync(join(home, "shadow"));
    // An invalid executable first on PATH must never handle this archive.
    writeFileSync(join(home, "shadow", "tar.exe"), "not a Windows executable");
    await runPowerShell(`& "$env:SystemRoot\\System32\\tar.exe" -czf ${psQuote(join(home, "bundle.tgz"))} -C ${psQuote(join(home, "input"))} .; if ($LASTEXITCODE -ne 0) { throw 'fixture archive failed' }`);
    const manifest = join(home, "manifest.json");
    const writeManifest = async () => writeFileSync(manifest, JSON.stringify({ version: REMOTE_BUNDLE_VERSION, assets: { "win32-x64": { url: "bundle.tgz", sha256: createHash("sha256").update(new Uint8Array(await Bun.file(join(home, "bundle.tgz")).arrayBuffer())).digest("hex") } } }));
    await writeManifest();
    process.env["OVIS_BUNDLE_MANIFEST"] = manifest;
    await windowsHost.installBundle(ssh, "win32-x64", AbortSignal.timeout(60_000));
    expect(existsSync(join(runtime, "ovis-server.exe"))).toBe(true);
    const target = realpathSync(runtime);
    writeFileSync(join(home, "bundle.tgz"), "invalid archive with a valid manifest checksum");
    await writeManifest();
    await expect(windowsHost.installBundle(ssh, "win32-x64", AbortSignal.timeout(60_000))).rejects.toThrow();
    expect(realpathSync(runtime)).toBe(target);
    expect(existsSync(join(home, "herdr-web-ui", "install.lock"))).toBe(false);
    expect(existsSync(join(home, "herdr-web-ui", `install.${process.pid}`))).toBe(false);
  } finally {
    if (before === undefined) delete process.env["OVIS_BUNDLE_MANIFEST"]; else process.env["OVIS_BUNDLE_MANIFEST"] = before;
    // Remove the junction separately: the immutable release is cleaned with the fixture.
    if (existsSync(runtime)) await runPowerShell(`[IO.Directory]::Delete(${psQuote(runtime)})`);
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);

it.skipIf(!onWindows)("reads this PC's process table: this process, its parent, when it started and what it runs", async () => {
  const rows = await windowsProcessTable(30_000);
  const self = rows.find((row) => row.pid === process.pid);
  expect(self).toBeDefined();
  expect(self!.parent).toBe(process.ppid);
  expect(typeof self!.started).toBe("number");
  expect(self!.started!).toBeLessThanOrEqual(Date.now() + 2000);
  expect(self!.started!).toBeGreaterThan(Date.now() - 24 * 60 * 60 * 1000);
  expect((self!.path ?? "").toLowerCase()).toContain("bun");
  expect(descendantArgv(rows, process.ppid).some((argv) => (argv[0] ?? "").toLowerCase() === (self!.path ?? "").toLowerCase())).toBe(true);
}, 40_000);

it.skipIf(!onWindows)("keeps a session file inside its store on a real Windows file system", () => withTempDir("herdr-gjc-native-", (rawFolder) => {
  const home = realpathSync(rawFolder);
  const root = join(home, ".gjc", "agent", "sessions");
  const store = join(root, "v2-project");
  mkdirSync(join(store, "2026-10-01_session"), { recursive: true });
  const session = join(store, "2026-10-01_session.jsonl");
  writeFileSync(session, "{}\n");
  writeFileSync(join(store, "2026-10-01_session", "task.jsonl"), "{}\n");
  expect(root).toContain("\\");
  expect(gjcSessionFile(root, session)).toBe(session);
  // the drive letter's case is not another place, and a subagent's file stands for its session
  const lower = session[0]!.toLowerCase() + session.slice(1);
  const upper = session[0]!.toUpperCase() + session.slice(1);
  expect(gjcSessionFile(root, lower)).toBe(lower);
  expect(gjcSessionFile(root, upper)).toBe(upper);
  expect(gjcSessionFile(root, join(store, "2026-10-01_session", "task.jsonl"))).toBe(session);
  expect(storeRelative(root, session)).toEqual(["v2-project", "2026-10-01_session.jsonl"]);
  for (const outside of [`${root}-evil\\v2-project\\session.jsonl`, `${root}\\..\\sessions-evil\\v2-project\\session.jsonl`, `\\\\server\\share\\session.jsonl`, root]) {
    expect(storeRelative(root, outside)).toBeNull();
    expect(gjcSessionFile(root, outside)).toBeNull();
  }
}), 30_000);

it.skipIf(!onWindows)("reads a Codex rollout path stored with the \\\\?\\ prefix, and still keeps it inside the store", () => withTempDir("herdr-codex-native-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "With Spaces", ".codex");
  const day = join(home, "sessions", "2026", "10", "05");
  mkdirSync(day, { recursive: true });
  const path = join(day, "rollout.jsonl");
  writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { source: "cli", thread_source: "user" } }));
  const outside = join(root, "other.jsonl");
  writeFileSync(outside, JSON.stringify({ type: "session_meta", payload: { source: "cli", thread_source: "user" } }));
  // as Codex on Windows writes `threads.rollout_path`
  expect(codexRolloutPath(`\\\\?\\${path}`, home)).toBe(path);
  expect(codexRolloutPath(path, home)).toBe(path);
  expect(codexRolloutPath(`\\\\?\\${outside}`, home)).toBeNull();
  // raw `..` segments (join would fold them) that climb from the store to `outside`, which exists
  expect(codexRolloutPath(`\\\\?\\${home}\\sessions\\..\\..\\..\\other.jsonl`, home)).toBeNull();
}), 30_000);

it.skipIf(!onWindows)("finds Codex's thread under the on-disk casing when herdr reports another spelling of the directory (#740)", () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "herdr-codex-cwd-")));
  mkdirSync(join(root, "Recorde"));
  const reported = join(root, "recorde");
  const canonical = realpathSync.native(reported);
  const db = new Database(":memory:");
  try {
    // the two spellings are only one directory to the file system, not to directoryKey
    expect(directoryKey(reported)).not.toBe(directoryKey(canonical));
    db.run("CREATE TABLE threads (id TEXT, cwd TEXT)");
    db.run("INSERT INTO threads VALUES (?, ?)", ["own", `\\\\?\\${canonical}`]);
    const { where, params } = storedCwdCondition(reported);
    expect(db.query<{ id: string }, string[]>(`SELECT id FROM threads WHERE ${where}`).all(...params)).toEqual([{ id: "own" }]);
    expect(sameDirectory(reported, canonical)).toBe(true);
    mkdirSync(join(root, "Other"));
    expect(sameDirectory(reported, join(root, "Other"))).toBe(false);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

it.skipIf(!onWindows)("finds a Claude's own store from the start it records, which the process table repeats", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-claude-native-")));
  const serverConfigDir = process.env["CLAUDE_CONFIG_DIR"];
  delete process.env["CLAUDE_CONFIG_DIR"];
  try {
    const session = "0b8e6f0e-8d3f-4c1a-9a53-6c2b7a1d9e42";
    // Claude records its start as FILETIME ticks, as PowerShell gives them
    const probe = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${process.pid}).StartTime.ToFileTimeUtc()`], { stdin: "ignore", stderr: "ignore" });
    const procStart = probe.stdout.toString().trim();
    expect(procStart).toMatch(/^\d+$/);
    const user = join(home, "User With Spaces");
    const store = join(user, ".claude-second");
    mkdirSync(join(store, "sessions"), { recursive: true });
    mkdirSync(join(user, ".claude", "sessions"), { recursive: true });
    const record = (start: string) => writeFileSync(join(store, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: session, procStart: start, kind: "interactive" }));
    // a millisecond off is another process that had this PID
    record(String(BigInt(procStart) + 10_000n));
    expect(await claudeProcessSession(user, process.pid, store)).toBeNull();
    record(procStart);
    expect(await claudeProcessSession(user, process.pid, store)).toBe(session);
    expect(await processClaudeConfigDir(process.pid, [process.execPath], user)).toBe(store);
  } finally {
    forgetClaudeSessions();
    if (serverConfigDir !== undefined) process.env["CLAUDE_CONFIG_DIR"] = serverConfigDir;
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

it.skipIf(!onWindows)("gives Claude Code a settings file whose path an npm install's PowerShell shim passes on intact, where the JSON loses its quotes (#2232)", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-claude-settings-native-")));
  try {
    const json = JSON.stringify({ ultracode: true });
    // a space in the folder, as a profile's %LOCALAPPDATA% can have
    const dir = join(root, "claude settings");
    const started = agentStartArgs("claude", ["--settings", json], { platform: "win32", dir });
    expect(started[0]).toBe("--settings");
    const path = started[1]!;
    expect(dirname(path)).toBe(dir);
    expect(readFileSync(path, "utf8")).toBe(json);
    expect(agentStartArgs("claude", ["--settings", json], { platform: "win32", dir })).toEqual(started);
    // npm's claude.ps1 in small: Windows PowerShell hands its $args to a native program, here this Bun
    // writing down the argv it got
    const seen = join(root, "argv.jsonl");
    const program = join(root, "argv.ts");
    writeFileSync(program, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`);
    const shim = join(root, "claude.ps1");
    // with a BOM, or Windows PowerShell reads a path outside ASCII in the ANSI code page
    writeFileSync(shim, `\uFEFF& ${psQuote(process.execPath)} ${psQuote(program)} $args\n`);
    // herdr's launch of a PowerShell script, once with the file's path and once with the JSON itself
    const script = [path, json].map((value) => `& ${psQuote(shim)} '--settings' ${psQuote(value)}`).join("\n");
    // as in the bundle install case: started from PowerShell 7, its module path would come along
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
    const child = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { stdout: "ignore", stderr: "pipe", env });
    const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(stderr);
    const runs = readFileSync(seen, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line) as string[]);
    expect(runs).toHaveLength(2);
    expect(runs[0]).toEqual(["--settings", path]);
    // the reason for the file: the JSON arrives without its quotes, which Claude Code refuses as invalid
    expect(runs[1]![0]).toBe("--settings");
    expect(runs[1]![1]).not.toBe(json);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

it.skipIf(!onWindows)("starts the claude a PowerShell profile adds to the PATH, and the native file only where there is none", () => withTempDir("ovis-claude-file-", async (rawFolder) => {
  const root = realpathSync(rawFolder);
  const profileBin = join(root, "profile bin");
  const file = join(root, "O'Neil", "claude.cmd");
  for (const [path, says] of [[join(profileBin, "claude.cmd"), "name"], [file, "file"]] as const) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `@echo ${says} %*\r\n`);
  }
  const system = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !["path", "psmodulepath"].includes(name.toLowerCase())));
  const run = async (shell: "powershell" | "pwsh", profile: string) => {
    const line = startLine(shell, "claude", ["--model", "a b"], file).trimEnd();
    const child = Bun.spawn([Bun.which(shell)!, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(`${profile}\n${line}`, "utf16le").toString("base64")],
      { cwd: root, stdout: "pipe", stderr: "pipe", env: { ...env, Path: system } });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return stdout.trim() || stderr;
  };
  for (const shell of ["powershell", ...(Bun.which("pwsh") ? ["pwsh"] as const : [])] as const) {
    expect({ shell, ran: await run(shell, `$env:Path += ';' + ${psQuote(profileBin)}`) }).toEqual({ shell, ran: 'name --model "a b"' });
    expect({ shell, ran: await run(shell, "") }).toEqual({ shell, ran: 'file --model "a b"' });
  }
}), 120_000);

it.skipIf(!onWindows)("runs nothing an argument holds when herdr-core's PowerShell start reaches a .cmd agent, and passes what it lets through intact (#3084, #3092)", () => withTempDir("ovis-cmd-agent-", async (rawFolder) => {
  const root = realpathSync(rawFolder);
  const seen = join(root, "argv.jsonl");
  const program = join(root, "argv.ts");
  writeFileSync(program, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`);
  // npm's cmd-shim around this Bun, a shim reaching it through `call`, which reads the line once more,
  // and one doing so with delayed expansion on
  const npm = join(root, "npm");
  const called = join(root, "call");
  const delayed = join(root, "delayed");
  for (const dir of [npm, called, delayed]) mkdirSync(dir);
  writeFileSync(join(npm, "claude.cmd"), ["@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", `SET "_prog=${process.execPath}"`,
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "${program}" %*`, ""].join("\r\n"));
  writeFileSync(join(called, "claude.cmd"), `@call "${join(npm, "claude.cmd")}" %*\r\n`);
  writeFileSync(join(delayed, "claude.cmd"), `@setlocal EnableDelayedExpansion\r\n@call "${join(npm, "claude.cmd")}" %*\r\n`);
  const settings = "C:\\Users\\R&D\\AppData\\Local\\ovis\\claude settings\\a.json";
  const passed = [["--settings", settings], ["a & echo x> pwned"], ["a | echo x> pwned"], ["a > pwned"], ["a < b > pwned"]];
  const cases = [...passed, ['x"', "a & echo x> pwned & rem"], ['"', " & echo x> pwned & rem "], ["--append-system-prompt", 'a 12" screen', "--settings", settings],
    ["a&cd>pwned"], ["a ^& echo x> pwned"], ["a & echo %OS%> pwned"], ["a & !OS!"], ["!Q!", "a & echo x> pwned & rem"]];
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !["path", "psmodulepath"].includes(name.toLowerCase())));
  const shells = ["powershell", ...(Bun.which("pwsh") ? ["pwsh"] as const : [])] as const;
  const letThrough: { shell: string; started: string[][] }[] = [];
  for (const shell of shells) {
    for (const dir of [npm, called, delayed]) {
      const lines: string[] = [];
      const started: string[][] = [];
      for (const args of cases) {
        let line: string;
        try { line = shellCommandLine("powershell", "claude", powershellNativeArgs(shell, args)); }
        catch { continue; }
        lines.push(line);
        started.push(args);
      }
      rmSync(seen, { force: true });
      // typed as the start types it: `& 'claude' …`, the name found on the PATH
      const child = Bun.spawn([`${shell}.exe`, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(lines.join("\n"), "utf16le").toString("base64")],
        { cwd: root, stdout: "ignore", stderr: "pipe", env: { ...env, Q: '"', Path: `${dir};${process.env["Path"] ?? process.env["PATH"] ?? ""}` } });
      const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
      const runs = existsSync(seen) ? readFileSync(seen, "utf8").trim().split(/\r?\n/).map((text) => JSON.parse(text) as string[]) : [];
      // nothing ran but the agent, which got each argument as it was
      expect({ shell, dir, ran: readdirSync(root).filter((name) => name.startsWith("pwned")) }).toEqual({ shell, dir, ran: [] });
      expect({ shell, dir, runs, stderr: runs.length === started.length ? "" : stderr }).toEqual({ shell, dir, runs: started, stderr: "" });
      if (dir === npm) letThrough.push({ shell, started });
    }
  }
  // the start lets through each one cmd reads as text, and no other
  expect(letThrough).toEqual(shells.map((shell) => ({ shell, started: passed })));
}), 120_000);

// the older helper's notice (bridge-proof.ts leftoverNow): asked of Windows itself, not of an answer handed in
it.skipIf(!onWindows)("keeps an older helper's notice while its process runs and lets it go once it ended", async () => {
  const ssh = { runPowerShell: async (script: string) => {
    const ran = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, "utf16le").toString("base64")], { stdout: "pipe", stderr: "pipe", windowsHide: true });
    if (ran.exitCode !== 0) throw new Error(ran.stderr.toString());
    return ran.stdout.toString();
  } } as unknown as SshConnection;
  const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000);"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
  try {
    const birth = { platform: "win32", value: windowsCimBirth(child.pid)! };
    const registered = { pid: child.pid, socket_path: `none-${crypto.randomUUID()}`, bundle_version: "60", managed_remote: true };
    const known = leftoverBridge({ ...registered, birth }, "windows"), unknown = leftoverBridge(registered, "windows");
    expect([await leftoverNow(ssh, known), await leftoverNow(ssh, unknown)]).toEqual(["runs", "runs"]);
    expect(await leftoverNow(ssh, leftoverBridge({ ...registered, birth: { ...birth, value: "1000" } }, "windows"))).toBe("gone");
    child.kill(); await child.exited;
    expect([await leftoverNow(ssh, known), await leftoverNow(ssh, unknown)]).toEqual(["gone", "gone"]);
  } finally { child.kill(); }
}, 60_000);

it.skipIf(!onWindows)("tells a process that ended from a running one while its handle is held, when its start can still be read (#7428)", async () => {
  const kernel = dlopen(join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "kernel32.dll"), {
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.i64 },
    CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
  });
  const child = Bun.spawn([process.execPath, "-e", "await Bun.stdin.text()"], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
  // PROCESS_QUERY_LIMITED_INFORMATION
  const handle = kernel.symbols.OpenProcess(0x1000, 0, child.pid);
  try {
    const started = windowsProcessStarted(child.pid);
    expect({ held: handle !== 0n, started: typeof started, alive: processAlive(child.pid) }).toEqual({ held: true, started: "number", alive: true });
    await child.stdin.end();
    await child.exited;
    expect({ started: windowsProcessStarted(child.pid), alive: processAlive(child.pid) }).toEqual({ started, alive: false });
  } finally {
    child.kill();
    kernel.symbols.CloseHandle(handle);
    kernel.close();
  }
}, 30_000);
