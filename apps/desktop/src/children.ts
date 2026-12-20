import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type WriteStream } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import type { Saved } from "../../../packages/protocol/desktop-command-listener.ts";
import { hcCliVersion, HC_UPDATE_REQUIRED, supportedHcVersion } from "../../../packages/protocol/hc-version.ts";
import { WINDOW_SECRET_ENV } from "../../../packages/protocol/machines.ts";
import { RENAMED } from "../../host/platform/legacy-env.ts";
import { APP_SESSION_FILE, SHARED_SESSION, removableAddress, writeAppSession } from "../../../packages/hc/app-session.ts";
import { selectedHc, selectHc } from "../../../packages/hc/app-hc.ts";
import { isFile, processStart, runProcess, windowsProcessQuery, withoutInherited } from "../../../packages/protocol/desktop-process.ts";

type Env = Record<string, string | undefined>;

export interface Layout {
  hc: string;
  server: string;
  serverBinary: string;
}

export function layout(root: string, platform: NodeJS.Platform = process.platform): Layout {
  const exe = platform === "win32" ? ".exe" : "";
  return { hc: join(root, "bin", `herdr-core${exe}`), server: join(root, "server"), serverBinary: join(root, "server", `ovis-server${exe}`) };
}

/** hc's session for the app's core: the one HC_SESSION names, else the one the install chose (coreSession.ts chosenSession) */
export const coreSession = (env: Env, chosen: string): string => env["HC_SESSION"]?.trim() || chosen;

/** the lists an AppImage's AppRun puts its own folders in front of */
const APPIMAGE_LISTS = ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"];

/**
 * The environment hc runs in: the caller's, with the session the install chose (`chosen`) unless one is named.
 * Electron's own settings are not passed on, nor an AppImage's: the core and its terminals outlive
 * the app, and its mount (APPDIR) goes away with it, so they would load its libraries meanwhile
 * and then point at a folder that is gone. Only this app's own mount (`execPath` inside it): an
 * AppImage's settings the app was merely started under stay, as for any other program.
 */
export function coreEnv(base: Env, chosen: string, execPath: string = process.execPath): Env {
  const env: Env = { ...base, HC_SESSION: coreSession(base, chosen) };
  // the app's own core: never one another client named with HC_SOCKET
  delete env["HC_SOCKET"];
  delete env["ELECTRON_RUN_AS_NODE"];
  delete env["ELECTRON_NO_ATTACH_CONSOLE"];
  const mount = base["APPIMAGE"] ? base["APPDIR"]?.replace(/\/+$/, "") : undefined;
  if (mount && execPath.startsWith(`${mount}/`)) {
    for (const name of ["APPDIR", "APPIMAGE", "ARGV0", "OWD"]) delete env[name];
    for (const name of APPIMAGE_LISTS) {
      const value = env[name];
      if (value === undefined) continue;
      const kept = value.split(":").filter((entry) => entry.replace(/\/+$/, "") !== mount && !entry.startsWith(`${mount}/`));
      if (kept.some((entry) => entry !== "")) env[name] = kept.join(":");
      else delete env[name];
    }
  }
  return env;
}

/**
 * The server's environment: herdr-core as its runtime, through the bundled hc, on the session the install chose (`session`), on loopback only,
 * with its state in the app's own folder. A herdr plugin's or supervisor's settings the app was
 * started under are dropped: this server is neither.
 */
export async function serverEnv(base: Env, options: { hc: string; stateDir: string; port: number; session: string; appSessionFile?: string; commandDir?: string; windowSecret?: string; terminalPath?: () => Promise<string | null> }, platform: NodeJS.Platform = process.platform): Promise<Env> {
  const env: Env = {
    ...coreEnv(base, options.session),
    OVIS_RUNTIME: "herdr-core",
    OVIS_HC_BIN: options.hc,
    // the app's own hc, not one the user named: one that does not answer leaves the server to find another, and say so
    OVIS_HC_BIN_BUNDLED: "1",
    OVIS_STATE_DIR: options.stateDir,
    HOST: "127.0.0.1",
    PORT: String(options.port),
    OVIS_DESKTOP_APP: "1",
    // the file naming the app's own hc session (packages/hc/app-session.ts): the core of no other session is the server's to restart
    ...(options.appSessionFile ? { OVIS_APP_SESSION_FILE: options.appSessionFile } : {}),
    // the folder of the app's `ovis` command (terminalCommand.ts), put last on its terminals' PATH (apps/host/herdr-core/terminal-env.ts)
    ...(options.commandDir ? { OVIS_TERMINAL_COMMAND_DIR: options.commandDir } : {}),
    // what the app's own window proves itself with (main.ts markOwnWindow); only the one made for this launch
    ...(options.windowSecret ? { [WINDOW_SECRET_ENV]: options.windowSecret } : {}),
  };
  // an endpoint the app did not name (none on Windows) is not taken from the environment it was started in
  const dropped = new Set(["HERDR_PLUGIN_ROOT", "HERDR_SOCKET", "OVIS_MANAGED", "OVIS_BOOT_ID", "OVIS_TOKEN", "OVIS_HC_ENV", "OVIS_HC_MACHINE", "OVIS_HC_MACHINE_ID", ...(options.windowSecret ? [] : [WINDOW_SECRET_ENV])]);
  // the server would take a dropped setting back from its name before the rename (apps/host/platform/legacy-env.ts)
  for (const name of Object.keys(env)) if (dropped.has(name) || dropped.has(RENAMED[name] ?? "")) delete env[name];
  if (platform === "darwin" && options.terminalPath) {
    // A GUI launch may have only the system PATH. Keep the shell's search order without searching the working directory.
    try {
      const path = (await options.terminalPath())?.split(":").filter(posix.isAbsolute).join(":");
      if (path) env.PATH = path;
    } catch { /* keep the inherited PATH if the login shell could not be read */ }
  }
  return env;
}

export function openLog(path: string): WriteStream {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) renameSync(path, `${path}.1`);
  // opened now, not on a later tick: the file exists once this returns, and a folder removed meanwhile cannot fail the stream
  return createWriteStream(path, { fd: openSync(path, "a") });
}

export function tail(text: string, lines = 20): string {
  return text.trimEnd().split("\n").slice(-lines).join("\n");
}

/**
 * The hc the app's core runs from: a copy of the bundled one in the app's data folder, never the bundled file itself.
 * The core and its terminal holders outlive the app, and the bundled file does not stay where it was (an AppImage's
 * mount ends with the app; an update replaces the app). Each bundled hc goes whole, with the ConPTY Windows runs its
 * terminals on beside it, into a folder of its own in `dir` (packages/hc/app-hc.ts), selected for the next start in
 * hc-current; no set a core or a start may be running from is moved, changed or deleted, and hc is never asked to update
 * a running core. A core that runs on keeps its hc until it stops; Settings says when a newer one waits. An hc newer
 * than this app's (left by a newer app, before a rollback) stays selected. Gives the hc to start with.
 */
const INSTALL_STAMP_FILE = ".hc-install-stamp.json";

interface FileStamp {
  path: string;
  size: string;
  mtimeNs: string;
  ino: string;
}

interface InstallStamp {
  bundled: FileStamp;
  current: FileStamp;
  set: string;
}

function fileStamp(path: string): FileStamp | null {
  try {
    const info = statSync(path, { bigint: true });
    return { path, size: info.size.toString(), mtimeNs: info.mtimeNs.toString(), ino: info.ino.toString() };
  } catch {
    return null;
  }
}

function sameStamp(a: FileStamp | undefined, b: FileStamp | null): boolean {
  return a !== undefined && b !== null
    && a.path === b.path && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ino === b.ino;
}

function matchesInstallStamp(dir: string, bundled: string, current: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(dir, INSTALL_STAMP_FILE), "utf8")) as Partial<InstallStamp>;
    return raw.set === basename(dirname(current))
      && sameStamp(raw.bundled, fileStamp(bundled))
      && sameStamp(raw.current, fileStamp(current));
  } catch {
    return false;
  }
}

function writeInstallStamp(dir: string, bundled: string, current: string): void {
  const b = fileStamp(bundled);
  const c = fileStamp(current);
  if (b === null || c === null) return;
  try {
    const target = join(dir, INSTALL_STAMP_FILE);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ bundled: b, current: c, set: basename(dirname(current)) } satisfies InstallStamp));
    renameSync(tmp, target);
  } catch { /* best-effort acceleration; fallback hashes on next launch */ }
}

export async function installCore(bundled: string, dir: string, env: Env, log: WriteStream): Promise<string> {
  const exe = basename(bundled);
  const selected = selectedHc(dir, exe);
  // The desktop build verifies the bundled bytes against its supported pin. Only a different
  // selected set can be a previous release. Never use that as a fallback below the minimum.
  if (selected !== null && matchesInstallStamp(dir, bundled, selected)) return selected;
  if (selected !== null && sameBytes(bundled, selected)) {
    writeInstallStamp(dir, bundled, selected);
    return selected;
  }
  const [have, want] = await Promise.all([selected === null ? null : hcVersion(selected, env), hcVersion(bundled, env)]);
  const current = supportedHcVersion(have) ? selected : null;
  if (current !== null && have !== null && want !== null && compareVersions(release(have), release(want)) >= 0) return current;
  if (want !== null && !supportedHcVersion(want)) throw new Error(HC_UPDATE_REQUIRED);
  const name = setName(bundled, want);
  const set = join(dir, name);
  try {
    if (!existsSync(set)) placeSet(bundled, set);
    else if (!(isFile(join(set, exe)) && sameBytes(bundled, join(set, exe)))) throw new Error(`${set} holds another hc`);
  } catch (error) {
    if (current === null) throw error;
    log.write(`herdr-core: this app's hc could not be put in ${set} (${error instanceof Error ? error.message : String(error)}); the one in ${dirname(current)} stays selected\n`);
    return current;
  }
  const installed = join(set, exe);
  try {
    selectHc(dir, name);
    writeInstallStamp(dir, bundled, installed);
  } catch (error) {
    if (current !== null) {
      log.write(`herdr-core: this app's hc in ${set} could not be selected (${error instanceof Error ? error.message : String(error)}); the one in ${dirname(current)} stays selected\n`);
      return current;
    }
    log.write(`herdr-core: this app's hc in ${set} could not be selected (${error instanceof Error ? error.message : String(error)}); it is used for this start\n`);
  }
  if (current !== null) log.write(`herdr-core: this app's newer hc is in ${set}; a core running already keeps its hc until it stops\n`);
  return installed;
}

/** the folder name of the bundled hc's set (packages/hc/app-hc.ts HC_SET_NAME) */
function setName(bundled: string, version: string | null): string {
  return `hc-${version === null ? "unknown" : release(version).join(".")}-${createHash("sha256").update(readFileSync(bundled)).digest("hex").slice(0, 8)}`;
}

/**
 * Reinstall herdr-core (the start failure's action, startFailure.ts): the bundled hc's set gets the bundled hc back,
 * checked byte for byte after, and runnable, and the ConPTY files it lost. The set is named after the bundled hc's bytes,
 * so an hc there with other bytes is damaged: the bundled one is written aside and renamed over it, which a core still
 * running the damaged file keeps (POSIX) or refuses (Windows, a file in use), and the refusal is the user's to see.
 * ConPTY files the set still has stay, as a core may have them loaded. A set not there yet is installCore's to place.
 */
export async function repairCore(bundled: string, dir: string, env: Env): Promise<void> {
  const set = join(dir, setName(bundled, await hcVersion(bundled, env)));
  if (!existsSync(set)) return;
  const exe = join(set, basename(bundled));
  if (!existsSync(exe) || !sameBytes(bundled, exe)) {
    const aside = `${exe}.${process.pid}.new`;
    copyFileSync(bundled, aside);
    try { renameSync(aside, exe); } finally { rmSync(aside, { force: true }); }
  }
  chmodSync(exe, 0o755);
  if (!sameBytes(bundled, exe)) throw new Error(`${exe} still differs from this app's herdr-core`);
  const conpty = join(dirname(bundled), "conpty");
  if (existsSync(conpty)) cpSync(conpty, join(set, "conpty"), { recursive: true, force: false });
}

/** The bundled hc, and the ConPTY beside it where there is one, written whole into a folder aside, then renamed to `set`, a name no set had. */
function placeSet(bundled: string, set: string): void {
  mkdirSync(dirname(set), { recursive: true });
  const aside = `${set}.${process.pid}.new`;
  rmSync(aside, { recursive: true, force: true });
  mkdirSync(aside);
  const conpty = join(dirname(bundled), "conpty");
  if (existsSync(conpty)) cpSync(conpty, join(aside, "conpty"), { recursive: true });
  const exe = join(aside, basename(bundled));
  copyFileSync(bundled, exe);
  chmodSync(exe, 0o755);
  renameSync(aside, set);
}

async function hcVersion(hc: string, env: Env): Promise<string | null> {
  const { code, output } = await runProcess(hc, ["--version"], env, null, 10_000);
  return code === 0 ? hcCliVersion(output) : null;
}

function release(version: string): number[] {
  return version.split(/[-+]/, 1)[0]!.split(".").map(Number);
}

export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function sameBytes(a: string, b: string): boolean {
  if (statSync(a).size !== statSync(b).size) return false;
  return createHash("sha256").update(readFileSync(a)).digest("hex") === createHash("sha256").update(readFileSync(b)).digest("hex");
}

/**
 * Starts the app's core (`hc server start`, which returns once the core runs, or at once when it
 * already does). The core runs apart from the app, as hc runs it for every client: its terminals
 * outlive the window, and the next start finds them. It starts in the home folder: a workspace
 * made without a folder opens in the core's, and the app's own (where the installer and the Start
 * menu start it on Windows) is replaced by an update and removed with the app. A home folder that
 * is not there leaves it in the app's: a missing folder would keep the core from starting at all.
 */
export async function startCore(hc: string, env: Env, log: WriteStream, timeoutMs = 30_000, home = homedir()): Promise<void> {
  const { code, output } = await runProcess(hc, ["server", "start"], env, log, timeoutMs, isDirectory(home) ? home : undefined);
  if (code !== 0) throw new Error(`herdr-core did not start (${code === null ? "timed out" : `exit code ${code}`})\n${tail(output)}`);
}

/**
 * The app's core for this launch: its hc installed (installCore), its core started or found running (startCore), and
 * only then the session recorded as the app's in `<userData>/hc-session` (app-session.ts), which its uninstall and its
 * server read, and only where removal will look for that very core (app-session.ts removableAddress: on Linux the
 * launch's own address, elsewhere the one stop-ovis-core.ps1 works out), the same before the start and after it. A
 * launch that fails, or reaches another address, keeps the record it had. Gives the app's hc.
 */
export async function startAppCore(bundled: string, userData: string, env: Env, log: WriteStream): Promise<string> {
  const hc = await installCore(bundled, join(userData, "bin"), env, log);
  const before = removableAddress(env);
  await startCore(hc, env, log);
  if (before !== null && removableAddress(env) === before) writeAppSession(join(userData, APP_SESSION_FILE), coreSession(env, SHARED_SESSION), before);
  else log.write("herdr-core: removal would not find this launch's core where it listens (HC_SOCKET, a socket hc's config may name, or another runtime folder), so the session the app recorded stays as it was\n");
  return hc;
}

export interface RunningServer {
  child: ChildProcess;
  url: string;
  exited: Promise<number | null>;
}

const LISTENING = /^Ovis listening on (http:\/\/\S+)$/m;

export function startServer(layout: Layout, env: Env, log: WriteStream, timeoutMs = 60_000, onSpawn?: (child: ChildProcess) => void): Promise<RunningServer> {
  const [command, args] = withoutInherited(layout.serverBinary, ["serve"]);
  const child = spawn(command, args, { cwd: layout.server, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  if (child.pid !== undefined) onSpawn?.(child);
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
    child.once("error", () => resolve(null));
  });
  let output = "";
  const take = (chunk: Buffer) => {
    log.write(chunk);
    output = (output + chunk.toString("utf8")).slice(-64 * 1024);
  };
  child.stdout!.on("data", take);
  child.stderr!.on("data", take);
  return new Promise<RunningServer>((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, url?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout!.off("data", listening);
      if (error) {
        child.kill("SIGKILL");
        reject(error);
      } else resolve({ child, url: url!, exited });
    };
    const listening = () => {
      const match = LISTENING.exec(output);
      if (match) finish(null, match[1]!);
    };
    child.stdout!.on("data", listening);
    child.once("error", (error) => finish(new Error(`The Ovis server could not run: ${error.message}`)));
    void exited.then((code) => finish(new Error(`The Ovis server stopped (${code !== null ? `exit code ${code}` : `signal ${child.signalCode ?? "unknown"}`})\n${tail(output)}`)));
    const timer = setTimeout(() => finish(new Error(`The Ovis server did not start within ${Math.round(timeoutMs / 1000)} seconds\n${tail(output)}`)), timeoutMs);
  });
}

/** Asks the server to stop, and ends it when it has not after `graceMs` (its own shutdown takes about 2 seconds). */
export async function stopServer(server: Pick<RunningServer, "child" | "exited">, graceMs = 8_000): Promise<void> {
  if (server.child.exitCode !== null || server.child.signalCode !== null) return;
  server.child.kill("SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = await Promise.race([
    server.exited.then(() => false),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), graceMs); }),
  ]);
  clearTimeout(timer);
  if (late) {
    server.child.kill("SIGKILL");
    await server.exited;
  }
}

export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ host: "127.0.0.1", port, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * A launch that settles however it ends: one that rejects (a port that cannot be chosen, a log that cannot be opened)
 * is handed to `failed` with its reason, so the connection screen shows it with Try again instead of Starting.
 */
export async function settleLaunch(run: () => Promise<void>, failed: (reason: string) => void): Promise<void> {
  try { await run(); } catch (error) { failed(error instanceof Error ? error.message : String(error)); }
}

/**
 * The port the server takes: the one it had last time while it is free, so the page keeps its
 * address (and the browser storage that goes with it), else a free one the system gives.
 */
export async function choosePort(saved: number | null): Promise<number> {
  if (saved !== null && Number.isInteger(saved) && saved > 1024 && saved < 65536 && await portFree(saved)) return saved;
  return freePort();
}

export function writeSaved(path: string, saved: Saved): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(saved));
  renameSync(`${path}.tmp`, path);
}

export interface ProcessProbe {
  command: (pid: number) => Promise<string | null>;
  started: (pid: number) => Promise<string | null>;
}

const SERVES = /^"? serve$/;

/**
 * Only the same process is ended: it still runs this app's Bun on its
 * server and started at the recorded time. A pid the system has since
 * given to another program, or to another server, is left alone.
 */
export async function endLeftover(saved: Saved["server"], probe?: ProcessProbe): Promise<boolean> {
  if (saved === null) return false;
  const line = await (probe?.command ?? processCommand)(saved.pid);
  // Windows writes the program's path in quotes when it has a space in it: `"C:\…\bun.exe" …`
  if (line === null) return false;
  const command = line.startsWith('"') ? line.slice(1) : line;
  // the binary's `serve`, or the server's source on Bun as an app from before the binary ran it
  if (!command.startsWith(saved.bun)) return false;
  const args = command.slice(saved.bun.length);
  if (!SERVES.test(args) && !/^"?\s+/.test(args)) return false;
  if (!SERVES.test(args) && !/(?:^|[\s"/\\])(?:server|apps[/\\]host)[/\\]index\.ts"?$/.test(args)) return false;
  // without a start time it cannot be told from another process that got the pid since: left alone
  if (saved.started === null) return false;
  // Records made before the CLI used them stored ps's time in the desktop app's local time zone.
  const started = probe ? await probe.started(saved.pid) : await processStart(saved.pid, saved.ready === undefined ? "legacy" : "utc");
  if (started !== saved.started) return false;
  try { process.kill(saved.pid, "SIGTERM"); } catch { return false; }
  return true;
}

const WINDOWS = process.platform === "win32";
const psCommand = (pid: number): [string, string[]] => WINDOWS ? windowsProcessQuery(pid, "command") : ["ps", ["-o", "command=", "-p", String(pid)]];

export async function processCommand(pid: number): Promise<string | null> {
  const { code, output } = await runProcess(...psCommand(pid), process.env, null, WINDOWS ? 15_000 : 5_000);
  return code === 0 && output.trim() !== "" ? output.trim() : null;
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}
