import { expect, it, spyOn } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProcessBirth, windowsCimBirth } from "../apps/host/platform/process-owner.ts";
import { terminateWindowsTree } from "../apps/host/platform/windows-processes.ts";

/**
 * herdr plugin update builds the new version in a new installation folder while the server the old folder started
 * runs on. Stop, run from the new folder (HERDR_PLUGIN_ROOT) with the same plugin state folder, must stop that server
 * by the identity start recorded (pid and birth), and nothing else. Each case runs in a process of its own, as
 * apps/cli/plugin.ts reads its state folder once.
 */
const root = join(import.meta.dir, "..");

async function runStop(scratch: string, body: string, argv?: string[]): Promise<{ code: number; out: string; err: string }> {
  const script = join(scratch, "stop.ts");
  writeFileSync(script, `const { stop } = await import(${JSON.stringify(join(root, "apps", "cli", "plugin.ts"))});\n${body}`);
  const newFolder = join(scratch, "new installation", "checkout");
  mkdirSync(newFolder, { recursive: true });
  const child = Bun.spawn([process.execPath, ...argv ?? [script]], {
    env: { ...process.env, HERDR_PLUGIN_ROOT: newFolder, HERDR_PLUGIN_STATE_DIR: join(scratch, "state"), HERDR_PLUGIN_CONFIG_DIR: join(scratch, "config"), OVIS_PLUGIN_CHECKOUT: "" },
    stdout: "pipe", stderr: "pipe", windowsHide: true,
  });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}

function scratchWithRecord(pid: number, birth?: { platform: string; value: string }): string {
  const scratch = mkdtempSync(join(tmpdir(), "ovis stop identity "));
  mkdirSync(join(scratch, "state")); mkdirSync(join(scratch, "config"));
  writeFileSync(join(scratch, "state", "server.pid"), `${pid}\n`);
  writeFileSync(join(scratch, "state", "server.owner"), `${JSON.stringify(birth ? { pid, birth } : { pid, birth_unknown: true })}\n`);
  return scratch;
}

const windowsCase = (rowStarted: number, commandLine: string, host = "apps/host") => `
  const own = '"' + process.execPath + '" "' + ${JSON.stringify(join(root, host, "managed.ts"))}.replace(${JSON.stringify(root)}, process.env.HERDR_PLUGIN_ROOT) + '"';
  const pid = Number((await Bun.file(process.env.HERDR_PLUGIN_STATE_DIR + "/server.pid").text()).trim()), rows = [{ pid, parent: 0, path: process.execPath, commandLine: ${JSON.stringify(commandLine)} === "OWN" ? own : ${JSON.stringify(commandLine)}, started: ${rowStarted} }];
  let target = 0, checked, terminated = false;
  const result = await stop({ isWindows: true, isAlive: () => !terminated, processTable: async () => terminated ? [] : rows,
    terminateTree: (p, started) => { target = p; checked = started; terminated = true; return { status: 0, error: undefined, stderr: "" }; } });
  // ended through the creation time it verified, which the kill checks again on the process's handle
  console.log(JSON.stringify({ result, stopped: target === pid && checked === rows[0].started }));`;
const oldFolderServer = `"${process.execPath}" "${join(tmpdir(), "old installation", "checkout", "server", "managed.ts")}"`;

it("waits for every snapshotted Windows tree member after termination returns", async () => {
  const pid = process.pid;
  const scratch = scratchWithRecord(pid);
  try {
    const { code, out, err } = await runStop(scratch, `
      const { join } = await import("node:path");
      const pid = ${pid}, child = pid + 100_000_000;
      const own = '"' + process.execPath + '" "' + join(process.env.HERDR_PLUGIN_ROOT, "apps", "host", "managed.ts") + '"';
      const rootRow = { pid, parent: 0, path: process.execPath, commandLine: own, started: 1 };
      const childRow = { pid: child, parent: pid, path: process.execPath, commandLine: '"' + process.execPath + '" -e child', started: 2 };
      let target = 0, polls = 0, childAlive = true;
      const result = await stop({ isWindows: true,
        isAlive: p => p === pid ? !target : p === child && childAlive,
        processTable: async () => {
          if (!target) return [rootRow, childRow];
          if (++polls === 4) childAlive = false;
          return childAlive ? [childRow] : [];
        },
        terminateTree: p => { target = p; return { status: 0, error: undefined, stderr: "" }; },
      });
      console.log(JSON.stringify({ result, target, childAlive, polls }));`);
    expect(code, err).toBe(0);
    expect(JSON.parse(out.trim().split("\n").at(-1)!), err).toEqual({ result: 0, target: pid, childAlive: false, polls: 4 });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 15_000);

it("stops, from a new installation folder, the server another folder started: by its recorded pid and birth", async () => {
  const scratch = scratchWithRecord(process.pid, { platform: "win32", value: "1700000000000" });
  try {
    const { code, out, err } = await runStop(scratch, windowsCase(1700000000000, oldFolderServer));
    expect(code, err).toBe(0);
    expect(JSON.parse(out.trim().split("\n").at(-1)!), err).toEqual({ result: 0, stopped: true });
    // install.ps1 takes a stdout line starting `stopped ` for "this stop stopped a server"
    expect(out).toMatch(new RegExp(`^stopped Ovis \\(pid ${process.pid}\\)$`, "m"));
    expect(existsSync(join(scratch, "state", "server.pid")), "the next start finds no server recorded").toBe(false);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 30_000);

// Ovis for Windows' Start goes on to start for this line alone (it exits 0), and reports every failed stop
it("leaves alone a process that only holds the recorded pid, even one whose command line names this plugin's server, and says the pid is another process's", async () => {
  for (const commandLine of [oldFolderServer, `"${process.execPath}" "${join(root, "apps", "host", "managed.ts")}"`]) {
    const scratch = scratchWithRecord(process.pid, { platform: "win32", value: "1700000000000" });
    try {
      const { code, out, err } = await runStop(scratch, windowsCase(1700000009999, commandLine));
      expect(code, err).toBe(0);
      expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual({ result: 0, stopped: false });
      expect(out).toMatch(new RegExp(`^Ovis is not running \\(pid ${process.pid} now belongs to another process\\)$`, "m"));
      expect(err).not.toContain("could not verify");
      expect(existsSync(join(scratch, "state", "server.pid")), "the record of a server that is gone is forgotten").toBe(false);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
}, 60_000);

// the cases apps/cli/plugin.ts recordedServer calls replaced, where the start goes on: Ovis for Windows' Start must not
// stop at the stop before it, also with herdr down
it("says a record without a creation time names another process now, when that process started after the record or the record is from before this boot (#4006)", async () => {
  for (const [shape, rowStarted, aged] of [["started after the record", Date.now() + 60_000, false], ["record from before this boot", 1, true]] as const) {
    const scratch = scratchWithRecord(process.pid);
    try {
      if (aged) utimesSync(join(scratch, "state", "server.owner"), new Date(0), new Date(0));
      const { code, out, err } = await runStop(scratch, windowsCase(rowStarted, oldFolderServer));
      expect(code, err).toBe(0);
      expect(JSON.parse(out.trim().split("\n").at(-1)!), `${shape}\n${err}`).toEqual({ result: 0, stopped: false });
      expect(out, shape).toMatch(new RegExp(`^Ovis is not running \\(pid ${process.pid} now belongs to another process\\)$`, "m"));
      expect(existsSync(join(scratch, "state", "server.pid")), shape).toBe(false);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
}, 60_000);

it("fails, keeping the record, when it cannot read who holds the recorded pid: never says the pid is another process's (#4006)", async () => {
  const scratch = scratchWithRecord(process.pid, { platform: "win32", value: "1700000000000" });
  try {
    // the process table query failed or timed out: windowsProcessTable answers no rows
    const { code, out, err } = await runStop(scratch, windowsCase(1700000000000, oldFolderServer).replace("terminated ? [] : rows", "[]"));
    expect(code, err).toBe(0);
    expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual({ result: 1, stopped: false });
    expect(err).toContain("could not verify the recorded Ovis process; it was left running and its pid file was kept");
    expect(out, "regression: an identity it could not read was reported as a reused pid").not.toContain("belongs to another process");
    expect(existsSync(join(scratch, "state", "server.pid"))).toBe(true);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 30_000);

it("fails, keeping the record, when a record without a creation time is from before this boot but no process table row names the pid (#4006)", async () => {
  const scratch = scratchWithRecord(process.pid);
  try {
    utimesSync(join(scratch, "state", "server.owner"), new Date(0), new Date(0));
    const { code, out, err } = await runStop(scratch, windowsCase(1, oldFolderServer).replace("terminated ? [] : rows", "[]"));
    expect(code, err).toBe(0);
    expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual({ result: 1, stopped: false });
    expect(out, "an unread table is no proof the pid is another process's").not.toContain("belongs to another process");
    expect(existsSync(join(scratch, "state", "server.pid"))).toBe(true);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 30_000);

it.skipIf(process.platform !== "win32")("ends a process only through a handle whose creation time is the one the stop verified (#4006)", async () => {
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { detached: true, stdio: "ignore", windowsHide: true });
  try {
    const exited = new Promise<void>((resolve) => server.once("exit", () => resolve()));
    const birth = readProcessBirth(server.pid!);
    if (birth.state !== "identified") throw new Error(`no birth for ${server.pid}: ${birth.state}`);
    const started = Number(birth.birth.value);
    const other = terminateWindowsTree(server.pid!, started + 1);
    expect(other.status).not.toBe(0);
    expect(other.stderr).toContain("no longer the process that was checked");
    expect(() => process.kill(server.pid!, 0), "a process whose creation time differs is not ended").not.toThrow();
    const ended = terminateWindowsTree(server.pid!, started);
    expect(ended.status, `the handle's creation time is the process table's, to the ms: ${ended.stderr}`).toBe(0);
    await exited;
  } finally { if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL"); }
}, 30_000);

// the start reads its own birth and its server's, and the supervisor and the server their own, before Ovis answers: a
// PowerShell WMI query for each took seconds, up to its 10 s limit on a busy runner, and the start gave up (#6529). The
// handle's time is the one CIM gave earlier versions (outside the hour repeated as daylight saving time ends, which
// recordedBirthMatch covers), so a server an older start recorded is stopped, and the installer's read is the same
it.skipIf(process.platform !== "win32")("reads a process's creation time through its handle, starting no PowerShell, and stops a server an older start recorded through CIM (#6529)", async () => {
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { detached: true, stdio: "ignore", windowsHide: true });
  let scratch = "";
  try {
    const exited = new Promise<void>((resolve) => server.once("exit", () => resolve()));
    const pid = server.pid!;
    const legacy = windowsCimBirth(pid);
    expect(legacy, "the former CIM query reads the server's creation time").toMatch(/^\d+$/);
    const spawned = spyOn(Bun, "spawnSync");
    let birth: ReturnType<typeof readProcessBirth>;
    let spawns: number;
    try {
      birth = readProcessBirth(pid);
      spawns = spawned.mock.calls.length;
    } finally { spawned.mockRestore(); }
    expect(spawns, "regression (fails before #6529): the birth was read by a PowerShell WMI query").toBe(0);
    expect(birth).toEqual({ state: "identified", birth: { platform: "win32", value: legacy!, source: "handle" } });
    // install.ps1 Get-RecordedServer reads the handle's time as StartTime
    const installer = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command",
      `[DateTimeOffset]::new((Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()`],
    { stdout: "pipe", stderr: "pipe", windowsHide: true });
    const [read, readError] = await Promise.all([new Response(installer.stdout).text(), new Response(installer.stderr).text(), installer.exited]);
    expect(read.trim(), readError).toBe(legacy!);
    scratch = scratchWithRecord(pid, { platform: "win32", value: legacy! });
    const { code, out, err } = await runStop(scratch, "process.exitCode = await stop();");
    expect(code, `${out}\n${err}`).toBe(0);
    await exited;
    expect(existsSync(join(scratch, "state", "server.pid"))).toBe(false);
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}, 60_000);

it("stops a real process recorded the way start records it, from another folder, on this platform", async () => {
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { detached: true, stdio: "ignore", windowsHide: true });
  let scratch = "";
  try {
    const exited = new Promise<void>((resolve) => server.once("exit", () => resolve()));
    const pid = server.pid!;
    const birth = readProcessBirth(pid);
    if (birth.state !== "identified") throw new Error(`no birth for ${pid}: ${birth.state}`);
    scratch = scratchWithRecord(pid, birth.birth);
    const { code, out, err } = await runStop(scratch, "process.exitCode = await stop();");
    expect(code, `${out}\n${err}`).toBe(0);
    await exited;
    expect(existsSync(join(scratch, "state", "server.pid"))).toBe(false);
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}, 60_000);

// install.ps1 decides whether the repair's stop stopped a server ($said -match '^stopped ') by this line, from the stop of
// the checkout's sources and from the release binary's (`ovis-server plugin stop`, whose entry is apps/cli/main.ts)
it("says `stopped ` at the start of a stdout line for the server it stopped, and only then, from source and as the release binary runs it", async () => {
  for (const entry of [[join(root, "apps", "cli", "plugin.ts"), "stop"], [join(root, "apps", "cli", "main.ts"), "plugin", "stop"]]) {
    const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { detached: true, stdio: "ignore", windowsHide: true });
    let scratch = "";
    try {
      const pid = server.pid!;
      const birth = readProcessBirth(pid);
      if (birth.state !== "identified") throw new Error(`no birth for ${pid}: ${birth.state}`);
      scratch = scratchWithRecord(pid, birth.birth);
      const stopped = await runStop(scratch, "", entry);
      expect(stopped.code, `${entry[0]}\n${stopped.out}\n${stopped.err}`).toBe(0);
      expect(stopped.out).toMatch(new RegExp(`^stopped Ovis \\(pid ${pid}\\)`, "m"));
      const none = await runStop(scratch, "", entry);
      expect(none.code, none.err).toBe(0);
      expect(none.out).not.toMatch(/^stopped /m);
    } finally {
      if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  }
}, 60_000);

it("stops a server whose creation time matches exactly, though its pid record is older than its start", async () => {
  const scratch = scratchWithRecord(process.pid, { platform: "win32", value: "1700000000000" });
  try {
    utimesSync(join(scratch, "state", "server.pid"), new Date(0), new Date(0));
    const { code, out, err } = await runStop(scratch, windowsCase(1700000000000, oldFolderServer));
    expect(code, err).toBe(0);
    expect(JSON.parse(out.trim().split("\n").at(-1)!), err).toEqual({ result: 0, stopped: true });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 30_000);

it.each(["server", "apps/host"])("with no creation time recorded, stops this folder's %s launcher only when its pid record is not older than its start", async (host) => {
  for (const aged of [false, true]) {
    const scratch = scratchWithRecord(process.pid);
    try {
      if (aged) utimesSync(join(scratch, "state", "server.pid"), new Date(0), new Date(0));
      const { code, out, err } = await runStop(scratch, windowsCase(1700000000000, "OWN", host));
      expect(code, err).toBe(0);
      expect(JSON.parse(out.trim().split("\n").at(-1)!), `aged: ${aged}\n${err}`).toEqual(aged ? { result: 1, stopped: false } : { result: 0, stopped: true });
      expect(existsSync(join(scratch, "state", "server.pid"))).toBe(aged);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
}, 60_000);
