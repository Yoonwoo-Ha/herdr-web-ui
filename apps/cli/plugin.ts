/**
 * herdr plugin lifecycle for the web UI.
 *
 * herdr's startup hooks are one-shot initialization commands, not supervised
 * daemons (https://herdr.dev/docs/plugins/), so this script owns the process:
 * `start` detaches the server and records its pid under HERDR_PLUGIN_STATE_DIR,
 * `stop` takes it down, `status` reports, `pair` prints a pairing code for another device, `phone`
 * publishes the app to the user's tailnet and prints its address as a QR code. Start is idempotent — a server that is
 * already answering on the port is left alone, which is what makes it safe as
 * both a startup hook and a hand-invoked action.
 *
 * The port is settled here, before the server is spawned: with no PORT set, a default that cannot
 * be opened gives way to the next one that can (apps/cli/plugin-port.ts), and that choice is kept
 * for later starts and for `status`, `pair` and `phone`.
 *
 * Two pieces of herdr's runtime environment have to be translated:
 * - herdr injects HERDR_SOCKET_PATH; the server reads HERDR_SOCKET. Without the
 *   mapping a named session's plugin would talk to the default socket.
 * - plugin commands inherit herdr's environment, not the user's shell, so the
 *   token and any overrides are read from `env` and `.env` in HERDR_PLUGIN_CONFIG_DIR.
 */

import { sameSocket } from "../../packages/hc/test-session.ts";
import { parseBirth, readProcessBirth, recordedBirthMatch } from "../host/platform/process-owner.ts";
import { stateFolderRefusal } from "../host/platform/state-folder.ts";
import { defaultStateDir } from "../host/platform/update-state.ts";
import { fleetPreview } from "../host/platform/preview.ts";
import { COMPILED, entryCommand, ROOT as SERVER_ROOT } from "../host/platform/entries.ts";
import { launcherPaths, ovisLauncherBin } from "../host/services/updates/launcher-bin.ts";
import { compareVersions } from "../host/services/updates/release-notes.ts";
import { builtVersion as releaseBuildVersion } from "../host/platform/build-version.ts";
import { buildVersion } from "../host/services/updates/app-revision.ts";
import { version as builtVersion } from "../../package.json";
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, platform } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
// No application package (node_modules) is loaded with this file: `stop` and `status` must work in a checkout whose
// install was cut off, so a server that runs from it can be stopped.
import { canServe, commandServer, FALLBACK_PORTS, freePort, savedPort, settledPort } from "./plugin-port.ts";
import { activePluginScript, releaseCheckout } from "./plugin-runtime.ts";
import { parseCommand, shortAccount, unknownCommand } from "./plugin-cli.ts";
import { ENV_FILES, fileSettings, LEGACY_PLUGIN_ID, ownDir, PLUGIN_ID, pluginConfigDir, readEnvFile, readPluginSettings, renameLegacySettings } from "./plugin-settings.ts";
import { adoptLegacyEnv, logRenamed } from "../host/platform/legacy-env.ts";
import { accountServiceOrigin, DEFAULT_ACCOUNT_SERVICE } from "../host/routes/static.ts";
import { herdrStateDir } from "./plugin-state.ts";
import { followSavedPort, GIVEN_STATE_DIR_VARIABLE, LOG_FILE, movePort, origin, OWNER_FILE, PID_FILE, pidIn, port, runningStateDir, settleContext, settleRequestedStateDir, settleStateDir, STATE_DIR, warnShadowed } from "./plugin-context.ts";
import { forgetServer, liveProcess, provedServer, provedServerAt, recordedPid, recordedServer, takeTurn, writeRecord } from "./plugin-record.ts";
import { type AppHealth, appHealth, bridgeHealth, health, healthError, noNetwork, profileRecord, serverFetch, type ShownDevice, stateDirWayOut } from "./plugin-server.ts";
import { NO_NETWORK, NO_NETWORK_HINT } from "../../packages/sdk/no-network.ts";
import { stop, stopDependencies, stopSpawned } from "./plugin-stop.ts";
import { pair, phone } from "./plugin-pair.ts";
import { browserCommand, handOn, linkCommand, pairRelayCommand, phoneSetup, skillCommand } from "./plugin-commands.ts";
import { exitAfterOutput, watchOutputStreams } from "./cli-output.ts";
import type { McpCommandDeps } from "./mcp-server.ts";

// a setting the shell still holds under its name from before the rename: this run reads it under its name now, and nothing it
// starts (the server) is handed the old one; renameLegacySettings below writes it to the settings files
const startedWith = { ...process.env };
adoptLegacyEnv(process.env);
const words = process.argv.slice(2);
const early = parseCommand(words);
watchOutputStreams();
async function runMcpCli(args: readonly string[], deps: McpCommandDeps = {}): Promise<never> {
  let signalled = false;
  const { runMcpCommand } = await import("./mcp-server.ts");
  const code = await runMcpCommand(args, { ...deps, onSignal: () => { signalled = true; } });
  if (signalled) process.exit(code);
  return await exitAfterOutput(code);
}
/**
 * The state dir of this plugin's server. Run by hand, without herdr's HERDR_PLUGIN_STATE_DIR: a server started from a
 * checkout keeps its own dir while it runs; otherwise the dir herdr gives the plugin, where its startup hook wrote.
 */
function requestedStateDir(): string {
  const own = ownDir(join(homedir(), ".local", "state"));
  const plugins = join(herdrStateDir(process.env, platform(), homedir()), "plugins");
  const managed = [PLUGIN_ID, LEGACY_PLUGIN_ID].map((id) => join(plugins, id)).find((dir) => existsSync(dir)) ?? join(plugins, PLUGIN_ID);
  return process.env["HERDR_PLUGIN_STATE_DIR"] ?? (pidIn(join(own, "server.pid")) !== null || !existsSync(managed) ? own : managed);
}
if (early.kind === "help" && (words[0] === "sdk" || words[1] === "sdk" || words[0] === "mcp" || words[1] === "mcp")) {
  process.stdout.write(early.text);
  await exitAfterOutput(0);
}
if (early.kind === "run" && (early.command === "sdk" || early.command === "mcp")) {
  // the Ovis this command belongs to, as `ovis status` finds it, unless OVIS_URL or --url names another
  // the settings read over the environment as started, as `ovis status` reads them: a file's old name gives way only to a new name set before this run adopted the shell's old ones
  let read: ReturnType<typeof readPluginSettings> = {};
  // read again for each connection: `ovis sdk follow` finds a server that restarted on another port, and its token with it
  const ownHost = async () => commandServer(process.env, () => read = readPluginSettings(startedWith, homedir()), homedir());
  const ownToken = { value: () => read["OVIS_TOKEN"], provedAt: (url: string) => { settleRequestedStateDir(requestedStateDir()); return provedServerAt(url); } };
  await exitAfterOutput(early.command === "sdk"
    ? await (await import("./sdk-cmd.ts")).runSdkCommand(early.args, { ownHost, ownToken })
    : await runMcpCli(early.args, { ownHost, ownToken }));
}

const CONFIG_DIR = pluginConfigDir(process.env, homedir());
adoptLegacyConfig(CONFIG_DIR);
logRenamed(renameLegacySettings(CONFIG_DIR, startedWith));
const ROOT = resolve(process.env["HERDR_PLUGIN_ROOT"] ?? SERVER_ROOT);
const REQUESTED_STATE_DIR = requestedStateDir();
settleRequestedStateDir(REQUESTED_STATE_DIR);
/**
 * Without it a second start found the first one's server spawned but not on its port yet, spawned
 * another and overwrote its record, and `stop` then missed the server that kept running (#1611). It
 * is kept in the dir herdr hands the plugin, not the one the record is in, which can change while a
 * start waits for its turn.
 */
const LIFECYCLE_LOCK = join(REQUESTED_STATE_DIR, "lifecycle.lock");

/**
 * herdr keeps a plugin's config dir by its id (`plugins/config/<id>`), so the settings and token
 * an install wrote under the old id are copied to the new id's dir the first time it has none.
 * The old dir stays: the plugin under the old id, still installed until the installer removes
 * it, reads it too.
 */
function adoptLegacyConfig(dir: string): void {
  if (basename(dir) !== PLUGIN_ID || ENV_FILES.some((name) => existsSync(join(dir, name)))) return;
  const legacy = join(dirname(dir), LEGACY_PLUGIN_ID);
  for (const name of ENV_FILES) {
    const from = join(legacy, name);
    if (!existsSync(from)) continue;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(from, join(dir, name));
    // the token is in there: keep the old file's owner-only mode
    chmodSync(join(dir, name), statSync(from).mode & 0o777);
  }
}

/** the settings files in the plugin's config dir: the token lives here, not in herdr's env */
const CONFIG_FILES = ENV_FILES.map((name) => join(CONFIG_DIR, name)).filter((file) => existsSync(file));
const fileVars = CONFIG_FILES.map(readEnvFile);
const shadowed = fileVars.length === 2 ? Object.keys(fileVars[0]!).filter((key) => key in fileVars[1]! && fileVars[0]![key] !== fileVars[1]![key]) : [];
// under the names now, as renameLegacySettings wrote them, or would have where a file could not be written
const env: Record<string, string | undefined> = Object.assign({}, process.env, fileSettings(fileVars, startedWith));
const givenStateDir = process.env[GIVEN_STATE_DIR_VARIABLE] ?? process.env["OVIS_STATE_DIR"] ?? "";
// resolved where the command was run: a handed-on release runs in the plugin's root. And told this process alone: a server
// or command it starts reads its own
const GIVEN_STATE_DIR = givenStateDir === "" ? "" : resolve(givenStateDir);
delete env[GIVEN_STATE_DIR_VARIABLE];
const configuredSocketValue = Object.assign({}, ...fileVars)["HERDR_SOCKET"] ?? "";
const configuredSocket = configuredSocketValue !== "";
const PATH_KEY = platform() === "win32" ? Object.keys(env).sort().find(key => key.toLowerCase() === "path") ?? "PATH" : "PATH";
const APP_STATE_DIR = defaultStateDir(env);
const PORT_FILE = join(APP_STATE_DIR, "plugin-port");
const portSet = (env["PORT"] ?? "") !== "";
const host = env["HOST"] ?? "127.0.0.1";
const ipv6Loopback = env["OVIS_IPV6_LOOPBACK"] === "1";

const machineProfile = fleetPreview(env) && env["OVIS_PROFILE"] === "machine";


settleContext({
  early, CONFIG_DIR, ROOT, LIFECYCLE_LOCK, CONFIG_FILES, fileVars, shadowed, env,
  GIVEN_STATE_DIR, configuredSocketValue, configuredSocket, PATH_KEY, APP_STATE_DIR, PORT_FILE, portSet, port: settledPort(env, PORT_FILE), host,
  ipv6Loopback, machineProfile, pluginFile: import.meta.filename,
});

const READY_TIMEOUT_MS = 20_000;

/**
 * herdr's PATH plus where the one-line installer (install.sh) puts Bun, Node and herdr: herdr may
 * have been started from a shell that has none of them, and the server spawns `node` for every
 * terminal. Appended, so a Node the user chose (nvm, Homebrew) still comes first.
 */
function toolPath(): string {
  const current = (env[PATH_KEY] ?? "").split(delimiter).filter(Boolean);
  const home = homedir();
  const extra = [join(home, ".bun", "bin"), join(home, ".local", "bin"), join(home, ".local", "share", "ovis", "node", "bin"), join(home, ".local", "share", "herdr-web-ui", "node", "bin")];
  return [...current, ...extra.filter((dir) => existsSync(dir) && !current.includes(dir))].join(delimiter);
}

function isNonHerdrRuntime(runtime: string | null | undefined): boolean {
  return runtime === "herdr-core";
}

function defaultHerdrSocket(vars: Readonly<Record<string, string | undefined>>): string | null {
  if (platform() === "win32") {
    const appData = vars["APPDATA"] ?? "";
    return appData === "" ? null : `${appData}\\herdr\\herdr.sock`;
  }
  return `${vars["HOME"] ?? homedir()}/.config/herdr/herdr.sock`;
}

/** Explicit herdr socket from plugin config or this command's environment (null when none was named or a non-herdr runtime is forced). */
function explicitHerdrSocket(): { readonly socket: string; readonly configured: boolean } | null {
  if (isNonHerdrRuntime(env["OVIS_RUNTIME"])) return null;
  if (configuredSocket) return { socket: configuredSocketValue, configured: true };
  if ((env["HERDR_SOCKET_PATH"] ?? "") !== "") return { socket: env["HERDR_SOCKET_PATH"]!, configured: false };
  if ((env["HERDR_SOCKET"] ?? "") !== "") return { socket: env["HERDR_SOCKET"]!, configured: false };
  return null;
}

/** The herdr socket this command expects Ovis to serve (config, herdr hook, environment, or default socket). */
function expectedHerdrSocket(): string | null {
  if (isNonHerdrRuntime(env["OVIS_RUNTIME"])) return null;
  return explicitHerdrSocket()?.socket ?? defaultHerdrSocket(env);
}

/** Session label for a herdr socket path: `"session <name>"`, `"default session"`, or null for a custom socket path. */
function herdrSessionLabel(socket: string): string | null {
  const normalized = socket.replace(/^\\\\\.\\pipe\\/i, "");
  const named = /[/\\]herdr[/\\]sessions[/\\]([a-zA-Z0-9_-]{1,64})[/\\]herdr\.sock$/i.exec(normalized);
  if (named !== null) return `session ${named[1]}`;
  if (/[/\\]herdr[/\\]herdr\.sock$/i.test(normalized)) return "default session";
  return null;
}

function formatHerdrSocket(socket: string, detail?: string): string {
  const clean = socket.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  const label = herdrSessionLabel(clean);
  const notes = [label, detail].filter((part): part is string => part !== null && part !== undefined && part !== "");
  return notes.length === 0 ? clean : `${clean} (${notes.join(", ")})`;
}

/** Read an explicit HERDR_SOCKET from a verified Linux server process's environment (fallback for older server.owner records). */
function readProcHerdrSocket(pid: number): string | null {
  if (platform() !== "linux") return null;
  try {
    const raw = readFileSync(`/proc/${pid}/environ`, "utf8");
    let socket: string | null = null;
    let runtime: string | null = null;
    for (const entry of raw.split("\0")) {
      const eq = entry.indexOf("=");
      if (eq <= 0) continue;
      const key = entry.slice(0, eq);
      const value = entry.slice(eq + 1);
      if (key === "HERDR_SOCKET" && value !== "") socket = value;
      else if (key === "OVIS_RUNTIME" && value !== "") runtime = value;
    }
    if (isNonHerdrRuntime(runtime)) return null;
    return socket;
  } catch {
    return null;
  }
}

/**
 * The bridges' folders, as apps/host/services/machines/bridge.ts names them: ~/.ovis/bridges, where a bridge registers,
 * then the folder older releases used, where a bridge still writes its entry for older apps (#6362) and an older bridge
 * has its only one.
 */
function bridgeRegistryDirs(): string[] {
  const home = platform() === "win32" ? homedir() : env["HOME"] || homedir();
  const legacy = join(home, ".config", "herdr-web-ui");
  let legacyDir = join(legacy, "bridges");
  if (platform() === "win32") {
    try {
      if (lstatSync(legacy).isSymbolicLink()) legacyDir = join(resolve(dirname(legacy), readlinkSync(legacy)), "bridges");
    } catch {}
  }
  return [join(home, ".ovis", "bridges"), legacyDir];
}

function descriptorMatchesLiveProcess(pid: number, recordedBirth: unknown): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH" || (code === "EPERM" && platform() !== "win32")) return false;
  }
  if (liveProcess(pid) === false) return false;
  if (recordedBirth === undefined) return true;
  const birth = parseBirth(recordedBirth);
  if (birth === null || birth.platform !== process.platform) return false;
  const now = recordedBirthMatch(pid, birth);
  return now === "same" || now === "unknown";
}

/** Bound herdr socket from a live bridge descriptor matching `targetPort` (covers standalone / systemd `ovis-server serve`). */
function bridgeRegistryHerdrSocket(targetPort: number): string | null {
  const matches = new Map<string, string>();
  for (const dir of bridgeRegistryDirs()) for (const name of (() => { try { return readdirSync(dir); } catch { return []; } })()) {
    if (!name.endsWith(".json")) continue;
    const record = profileRecord(join(dir, name)) as { port?: unknown; pid?: unknown; birth?: unknown; socket_path?: unknown } | null;
    if (typeof record !== "object" || record === null) continue;
    if (record.port !== targetPort || typeof record.socket_path !== "string" || record.socket_path === "" || typeof record.pid !== "number") continue;
    if (!descriptorMatchesLiveProcess(record.pid, record.birth)) continue;
    matches.set(sameSocket(record.socket_path), record.socket_path);
  }
  return matches.size === 1 ? [...matches.values()][0]! : null;
}

/** Bound herdr socket from the plugin's verified server.owner record (or its Linux /proc/<pid>/environ). */
function ownerHerdrSocket(targetPort: number): string | null {
  const pid = provedServer();
  if (pid === null) return null;
  let owner: { pid?: unknown; herdr_socket?: unknown; port?: unknown } | null;
  try { owner = JSON.parse(readFileSync(OWNER_FILE, "utf8")) as { pid?: unknown; herdr_socket?: unknown; port?: unknown } | null; } catch { return null; }
  if (owner?.pid !== pid) return null;
  if (typeof owner.port === "number" && owner.port !== targetPort) return null;
  if (typeof owner.herdr_socket === "string" && owner.herdr_socket !== "") return owner.herdr_socket;
  return readProcHerdrSocket(pid);
}

/** Bound herdr socket of the server currently serving `targetPort`, when locally verifiable. */
function runningHerdrSocket(targetPort = port): string | null {
  return ownerHerdrSocket(targetPort) ?? bridgeRegistryHerdrSocket(targetPort);
}

/** Warning message when the Ovis already on `origin` serves a different herdr socket than this command expects. */
function socketConflict(runtime: string | null | undefined): string | null {
  if (isNonHerdrRuntime(runtime)) return null;
  settleStateDir();
  const bound = runningHerdrSocket();
  const expected = expectedHerdrSocket();
  if (bound === null || expected === null || sameSocket(bound) === sameSocket(expected)) return null;
  const settings = CONFIG_FILES.at(-1) ?? join(CONFIG_DIR, "env");
  const cli = env["OVIS_CLI_NAME"] || "ovis";
  return `Ovis is already running at ${origin}, but it is bound to ${formatHerdrSocket(bound)} instead of ${formatHerdrSocket(expected)}.\n`
    + `Stop it first (${cli} stop), pin HERDR_SOCKET in ${settings}, or run a separate instance with its own PORT and OVIS_STATE_DIR.`;
}

function reportAlreadyRunning(running: AppHealth | null): number {
  const conflict = socketConflict(running?.herdrRuntime);
  if (conflict !== null) {
    // in server.log too: on Windows the start runs in a hidden console, and scripts/plugin.ps1 shows that log's tail
    mkdirSync(STATE_DIR, { recursive: true });
    return failStart(conflict);
  }
  process.stdout.write(`Ovis already running at ${origin}\n`);
  return 0;
}

function statusHerdrSocket(answer: AppHealth | null): string | null {
  if (isNonHerdrRuntime(answer?.herdrRuntime)) return null;
  const explicit = explicitHerdrSocket();
  if (answer !== null) {
    const bound = runningHerdrSocket();
    if (bound !== null) {
      if (explicit !== null && sameSocket(bound) !== sameSocket(explicit.socket)) {
        const clean = bound.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
        const label = herdrSessionLabel(clean);
        const note = label === null ? `expected ${formatHerdrSocket(explicit.socket)}` : `${label}; expected ${formatHerdrSocket(explicit.socket)}`;
        return `${clean} (${note})`;
      }
      return formatHerdrSocket(bound);
    }
    if (explicit?.configured) return formatHerdrSocket(explicit.socket, "configured");
    return null;
  }
  if (explicit !== null) return formatHerdrSocket(explicit.socket, explicit.configured ? "configured" : undefined);
  return null;
}

/**
 * A start's failure, in full to herdr's plugin log and in one line to server.log: the Windows
 * launcher runs this in a hidden console, so the log is all it can show. A start that opened its
 * server's log passes that handle, so the line stays with its run if the log has moved meanwhile.
 */
function failStart(message: string, detail = "", log: number | string = LOG_FILE): number {
  process.stderr.write(`${message}${detail}\n`);
  appendFileSync(log, `start: ${message}\n`);
  return 1;
}

const LOG_TAIL_BYTES = 64 * 1024;

/** Read through the start's own handle, so a log another start has moved meanwhile is still this run's. */
function logSince(log: number, offset: number): string {
  const size = fstatSync(log).size;
  const from = Math.max(offset, size - LOG_TAIL_BYTES);
  const bytes = Buffer.alloc(Math.max(0, size - from));
  let text = bytes.subarray(0, readSync(log, bytes, 0, bytes.length, from)).toString("utf8");
  if (from > offset) {
    const rest = text.slice(text.indexOf("\n") + 1);
    if (rest.trim() !== "") text = rest;
  }
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return lines.length === 0 ? "(nothing)" : lines.slice(-15).join("\n");
}

/**
 * Keeps the run before this one as server.log.1 rather than appending every run to one file. A
 * recorded server that is still alive may still write the log, so it is appended to then, as is a
 * log that cannot be moved (Windows refuses while some program holds it open without sharing).
 */
function keepPreviousLog(): void {
  if (recordedPid() !== null) return;
  try {
    renameSync(LOG_FILE, `${LOG_FILE}.1`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    const message = `appending to ${LOG_FILE}: it could not be moved to ${LOG_FILE}.1 (${(error as Error).message})`;
    process.stdout.write(`${message}\n`);
    // the Windows launcher's console is hidden: the log is where this can be read
    appendFileSync(LOG_FILE, `start: ${message}\n`);
  }
}

async function settlePort(): Promise<"ready" | "running" | "failed"> {
  if (await canServe(host, port, ipv6Loopback)) return "ready";
  // a start still coming up holds the port: wait for it rather than open a second server beside it
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (recordedPid() !== null && Date.now() < deadline) {
    // that start may have moved to another port itself: follow its choice, or two servers end up side by side
    const kept = portSet ? port : savedPort(PORT_FILE) ?? DEFAULT_PORT;
    if (kept !== port) movePort(kept);
    if (await health()) return "running";
    if (!machineProfile) {
      const bridge = await bridgeHealth();
      if (bridge !== null) {
        const conflict = socketConflict(bridge.runtime);
        if (conflict !== null) {
          failStart(conflict);
          return "failed";
        }
      }
    }
    await Bun.sleep(250);
  }
  // the app holds the port but cannot reach herdr: another port would put a second server beside it (#428). A machine
  // profile answers its TCP port with liveness only, so for one the app found there is another server
  if (!machineProfile) {
    const bridge = await bridgeHealth();
    if (bridge !== null) {
      if (await health()) return "running";
      const conflict = socketConflict(bridge.runtime);
      if (conflict !== null) {
        failStart(conflict);
        return "failed";
      }
      const why = await healthError();
      if (why === null) return "running";
      const pid = recordedPid();
      failStart(`Ovis is running at ${origin}${pid === null ? "" : ` (pid ${pid})`} but cannot reach herdr: ${why}. It keeps this port and answers again once herdr is back.`);
      return "failed";
    }
  }
  const settings = CONFIG_FILES.at(-1) ?? join(CONFIG_DIR, "env");
  const blocked = platform() === "win32"
    ? `port ${port} on ${host} cannot be opened: another program has it, or Windows reserves it for Hyper-V, WSL2 or Docker (netsh interface ipv4 show excludedportrange protocol=tcp lists the reserved ranges).`
    : `port ${port} on ${host} cannot be opened: another program has it.`;
  if (portSet) {
    failStart(`${blocked} Set another PORT in ${settings}`);
    return "failed";
  }
  const free = await freePort(port, DEFAULT_PORT, (candidate) => canServe(host, candidate, ipv6Loopback));
  if (free === null) {
    failStart(`${blocked} Neither can ${[DEFAULT_PORT, ...FALLBACK_PORTS].filter((candidate) => candidate !== port).join(", ")}. Put PORT=<a free port> in ${settings}`);
    return "failed";
  }
  process.stdout.write(`${blocked} Using port ${free} instead; to choose one yourself, put PORT=<port> in ${settings}\n`);
  movePort(free);
  return "ready";
}

async function start(): Promise<number> {
  warnShadowed();
  const running = await appHealth();
  if (running !== null) return reportAlreadyRunning(running);
  if (machineProfile) {
    process.stderr.write("This plugin does not start a machine profile. Start it with OVIS_PROFILE=machine, OVIS_PREVIEW=fleet and OVIS_STATE_DIR naming a folder of its own, running ovis-server serve.\n");
    return 1;
  }
  mkdirSync(REQUESTED_STATE_DIR, { recursive: true });
  const turn = await takeTurn();
  if (typeof turn === "string") return failStart(`could not start Ovis: ${turn}`);
  try {
    settleStateDir();
    return await startInTurn();
  } finally {
    turn.release();
  }
}

async function startInTurn(): Promise<number> {
  followSavedPort();
  const already = await appHealth();
  if (already !== null) return reportAlreadyRunning(already);
  const settled = await settlePort();
  if (settled === "failed") return 1;
  if (settled === "running") return reportAlreadyRunning(await appHealth());
  // a server an earlier start left running (it did not answer in time: herdr was away, say) may
  // have let go of its port for a moment; another server would stop at its supervisor's lock and
  // take over its record, and `stop` would then miss the one that runs
  const running = provedServer();
  if (running !== null) return failStart(`Ovis (pid ${running}) is still running but does not answer ${origin}/api/health. Stop it before starting it again.`);
  if (!portSet) {
    const refused = stateFolderRefusal(APP_STATE_DIR, env);
    if (refused !== null) return failStart(refused);
    if (port === DEFAULT_PORT) rmSync(PORT_FILE, { force: true });
    else {
      writeFileSync(`${PORT_FILE}.tmp`, `${port}\n`, { mode: 0o600 });
      renameSync(`${PORT_FILE}.tmp`, PORT_FILE);
    }
  }
  keepPreviousLog();
  const log = openSync(LOG_FILE, "a+");
  const logged = fstatSync(log).size;
  const managed = entryCommand("managed", ROOT);
  // a compiled server keeps its launcher beside itself, a checkout in its own bin/ (scripts/pty-sidecar.ts install)
  const launcher = ovisLauncherBin(env, launcherPaths(COMPILED ? SERVER_ROOT : ROOT));
  // the Rust launcher (crates/ovis-launcher) first: one that stops before Ovis answers hands over to the TypeScript one
  const forms = launcher === null ? [managed] : [[launcher, ...entryCommand("launch-plan", ROOT)], managed];
  for (const [index, [program, ...args]] of forms.entries()) {
    const outcome = await startForm(program!, args, log, logged, index < forms.length - 1);
    if (outcome !== "fall back") return outcome;
    const message = `the Rust launcher ${launcher} stopped before Ovis answered; starting the TypeScript launcher instead`;
    process.stdout.write(`${message}\n`);
    appendFileSync(log, `start: ${message}\n`);
  }
  return 1;
}

/** One form of the server's launcher, started, recorded and waited for: "fall back" when it stopped before it answered and another form follows. */
async function startForm(program: string, args: string[], log: number, logged: number, fallback: boolean): Promise<number | "fall back"> {
  const child = spawn(program, args, {
    cwd: ROOT,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: {
      ...env,
      [PATH_KEY]: toolPath(),
      HOST: host,
      PORT: String(port),
      // herdr hands the plugin HERDR_SOCKET_PATH; the server (and the attach it
      // spawns) reads HERDR_SOCKET.
      ...((env["HERDR_SOCKET_PATH"] ?? "") !== "" && !configuredSocket ? { HERDR_SOCKET: env["HERDR_SOCKET_PATH"] } : {}),
    },
  });
  child.unref();
  // a program that cannot be started reports it here as well as by having no pid: the pid is what is read
  child.once("error", () => {});
  if (child.pid === undefined) {
    if (fallback) return "fall back";
    process.stderr.write("could not spawn the server\n");
    return 1;
  }
  try {
    const birth = readProcessBirth(child.pid);
    const boundSocket = expectedHerdrSocket();
    writeRecord(OWNER_FILE, `${JSON.stringify({
      pid: child.pid,
      ...(birth.state === "identified" ? { birth: birth.birth } : { birth_unknown: true }),
      ...(boundSocket !== null ? { herdr_socket: boundSocket } : {}),
      port,
    })}\n`);
    writeRecord(PID_FILE, `${child.pid}\n`);
  } catch (error) {
    // a server nothing records would run on unmanaged: `stop` could not find it
    const stopped = await stopSpawned(child);
    forgetServer(child.pid);
    return failStart(`could not record the server it started (pid ${child.pid}): ${(error as Error).message}; ${stopped ? "it was stopped" : "it may still be running"}`, "", log);
  }

  const deadline = Date.now() + READY_TIMEOUT_MS;
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  while (Date.now() < deadline && !ended()) {
    if (await health()) {
      process.stdout.write(`Ovis listening at ${origin}\n`);
      if ((env["OVIS_TOKEN"] ?? "") === "") {
        process.stdout.write(`no token set: your own Tailscale devices get in as you; pair any other device in Settings → Devices, or put OVIS_TOKEN=<token> in ${join(CONFIG_DIR, "env")}\n`);
      }
      return 0;
    }
    await Bun.sleep(250);
  }
  if (fallback && ended()) {
    forgetServer(child.pid);
    return "fall back";
  }
  const why = !ended()
    ? `server did not answer ${origin}/api/health within ${READY_TIMEOUT_MS / 1000}s`
    : `the server stopped (exit ${child.exitCode ?? child.signalCode}) before it answered ${origin}/api/health`;
  return failStart(why, `; ${LOG_FILE} ends with:\n${logSince(log, logged)}`, log);
}

/**
 * `launcher-handover <pid>`: run by a release's supervisor (apps/host/supervisor.ts) that the TypeScript launcher of a
 * plugin checkout from before the Rust launcher started. That checkout's own `start` and `stop` stay its version's until
 * herdr moves the checkout, so every start of an install updated in Settings comes through its managed.ts. This starts
 * the release's Rust launcher in its place and, once Ovis answers, records it where the start recorded `pid` (that
 * managed.ts), by the pid and birth the old `stop` identifies a server by; the old chain then exits. Exit 0 once the
 * launcher runs and is recorded; any other exit leaves nothing of it running, and the supervisor runs Ovis as before.
 */
async function launcherHandover(args: readonly string[]): Promise<number> {
  const former = Number(args[0]);
  if (args.length !== 1 || !Number.isInteger(former) || former <= 0) {
    process.stderr.write("usage: plugin.ts launcher-handover <pid of the launcher it replaces>\n");
    return 2;
  }
  // this release's own launcher: the checkout's (plugin start's launcherPaths) is that version's, which had none
  const launcher = ovisLauncherBin(env, launcherPaths(SERVER_ROOT));
  if (launcher === null) return 1;
  // a Windows stop before 0.5.4 knows the server only as Bun running managed.ts, not by the birth recorded here
  const checkout = env["OVIS_SOURCE_ROOT"] ?? ROOT;
  if (process.platform === "win32") {
    let version = "";
    try { version = String((JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")) as { version?: unknown }).version); } catch {}
    if ((compareVersions(version, "0.5.4") ?? -1) < 0) return 1;
  }
  // a stop of the old launcher before the new one is recorded ends this process with it: the new one goes too, since
  // that stop cannot find it. Listened for before the spawn: a signal with no listener would end this process at once
  let child: ReturnType<typeof spawn> | undefined;
  let recorded = false;
  let abandoned = false;
  const abandon = () => {
    if (recorded || abandoned) return;
    abandoned = true;
    void (child ? stopSpawned(child) : Promise.resolve()).finally(() => process.exit(1));
  };
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.once(signal, abandon);
  // OVIS_LAUNCHER_RELEASE: the launcher runs this release only (apps/host/launch-plan.ts), and its updates keep it
  child = spawn(launcher, entryCommand("launch-plan", SERVER_ROOT), {
    cwd: checkout, detached: true, windowsHide: true, stdio: ["ignore", "inherit", "inherit"], env: { ...env, OVIS_LAUNCHER_RELEASE: SERVER_ROOT },
  });
  child.unref();
  child.once("error", () => {});
  if (child.pid === undefined || abandoned) return 1;
  const launcherPid = child.pid;
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let answered = false;
  while (!answered && Date.now() < deadline && !ended()) {
    answered = await health();
    if (!answered) await Bun.sleep(250);
  }
  const giveUp = async (why: string): Promise<number> => {
    await stopSpawned(child);
    process.stderr.write(`The Rust launcher ${launcher} did not take over (${why}); the TypeScript launcher keeps running Ovis.\n`);
    return 1;
  };
  if (!answered || ended()) return await giveUp(ended() ? `it stopped (exit ${child.exitCode ?? child.signalCode})` : `Ovis did not answer ${origin}/api/health within ${READY_TIMEOUT_MS / 1000}s`);
  // the start that ran the old launcher holds the turn until Ovis answers, and records that launcher before then (on
  // Windows only after a slow query for its birth): its record is read, and the new one written, once the turn is had
  const turn = await takeTurn();
  if (typeof turn === "string") return await giveUp(turn);
  let owner: string | null = null;
  try {
    settleStateDir();
    // a launcher nothing records could not be stopped: it only ever takes a recorded server's place
    if (recordedPid() !== former || recordedServer(former) !== "ours") return await giveUp(`pid ${former} is not the Ovis server ${PID_FILE} records`);
    // a signal's cleanup is stopping it already: never record what it stops
    if (abandoned) return 1;
    const birth = readProcessBirth(launcherPid);
    if (ended() || birth.state === "absent") return await giveUp(`it stopped (exit ${child.exitCode ?? child.signalCode}) while this waited for its turn`);
    // the old stop signals only a server whose recorded birth it can match
    if (birth.state !== "identified") return await giveUp("its start time could not be read");
    owner = readFileSync(OWNER_FILE, "utf8");
    let previousSocket: string | undefined;
    let previousPort: number | undefined;
    try {
      const parsed = JSON.parse(owner) as { herdr_socket?: unknown; port?: unknown };
      if (typeof parsed.herdr_socket === "string" && parsed.herdr_socket !== "") previousSocket = parsed.herdr_socket;
      if (typeof parsed.port === "number" && Number.isInteger(parsed.port)) previousPort = parsed.port;
    } catch {}
    const handoverSocket = previousSocket ?? expectedHerdrSocket();
    writeRecord(OWNER_FILE, `${JSON.stringify({
      pid: launcherPid,
      birth: birth.birth,
      ...(handoverSocket !== null ? { herdr_socket: handoverSocket } : {}),
      port: previousPort ?? port,
    })}\n`);
    writeRecord(PID_FILE, `${launcherPid}\n`);
    recorded = true;
  } catch (error) {
    // the pid file still names the old launcher: its owner record must name it again, or its stop refuses
    if (owner !== null) try { writeRecord(OWNER_FILE, owner); } catch {}
    return await giveUp(`it could not be recorded: ${(error as Error).message}`);
  } finally {
    turn.release();
  }
  process.stdout.write(`The Rust launcher (pid ${launcherPid}) runs Ovis in place of the TypeScript launcher (pid ${former}).\n`);
  return 0;
}

/**
 * herdr's plugin list names only the checkout's, which keeps the version first installed, so Ovis for Windows reads this line to tell an old server from an updated one.
 */
function runningVersion(): string | null {
  // the compiled binary's, as its server tells it
  if (COMPILED) return buildVersion();
  // the release's build, as its Settings shows it: a beta tag's package.json still names the release before it
  return releaseBuildVersion(join(dirname(activePluginScript(ROOT, port, APP_STATE_DIR)), ".."));
}

/** One group's line: each device by its name and its id, neither with a control character. */
const deviceLine = (title: string, devices: readonly ShownDevice[]): string => {
  const plain = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  return `${title}: ${devices.length === 0 ? "none" : devices.map((device) => `${plain(device.label)} (${plain(device.id)})`).join(", ")}\n`;
};

/**
 * This PC's account as `GET /api/account/status` tells its owner; null where that does not answer. `problem`: the PC
 * answered that it cannot read its own account state, and said what (a file, a folder): it then tells nothing else.
 */
async function accountTold(): Promise<{ readonly account: string | null; readonly members: number; readonly waiting: boolean | null } | { readonly problem: string } | null> {
  try {
    const response = await serverFetch("/api/account/status", { signal: AbortSignal.timeout(1500) });
    if (!response.ok) {
      const refused = await response.json().catch(() => null) as { error?: { code?: unknown; reason?: unknown } } | null;
      return refused?.error?.code === "strict" && typeof refused.error.reason === "string" ? { problem: refused.error.reason } : null;
    }
    const body = await response.json() as { account?: unknown; members?: unknown; waiting_for_add?: unknown };
    if (!(typeof body.account === "string" || body.account === null) || !Number.isSafeInteger(body.members)) return null;
    // null from a server from before the field
    return { account: body.account, members: body.members as number, waiting: typeof body.waiting_for_add === "boolean" ? body.waiting_for_add : null };
  } catch { return null; }
}

/** This PC's account as its owner is told it; null where that does not answer, or the PC cannot read its account state. */
async function accountOf() {
  const told = await accountTold();
  return told !== null && "problem" in told ? null : told;
}

/**
 * `ovis status --json`: what an agent reads to know where this PC stands, as one JSON object. No token, key or e-mail
 * address is in it. The account, and whether something waits for Add, are told only to the app's owner, as `status`
 * names the account only to it (`account_known`); the server ID only to this PC's own window and CLI.
 */
async function statusJson(): Promise<number> {
  const answer = await appHealth();
  // a PC that cannot read its account state tells no owner anything, and says what it could not read to its own CLI
  const told = answer !== null && (answer.devices != null || answer.strict) ? await accountTold() : null;
  const account = told !== null && "problem" in told ? null : told;
  let serverId: string | null = null;
  let unlisted = false;
  if (answer !== null) {
    try {
      const response = await serverFetch("/api/relay", { signal: AbortSignal.timeout(1500) });
      const body = response.ok ? await response.json() as { server_id?: unknown; pass?: { state?: unknown } } : null;
      if (typeof body?.server_id === "string" && /^[0-9a-f]{32}$/.test(body.server_id)) serverId = body.server_id;
      unlisted = body?.pass?.state === "not_listed";
    } catch {}
  }
  const phase = answer?.relay ?? null;
  process.stdout.write(`${JSON.stringify({
    version: runningVersion() ?? builtVersion,
    // null: not known, as this shell may not ask
    running: noNetwork() ? null : answer !== null,
    server_id: serverId,
    relay: phase === null ? null : { on: phase !== "off", connected: phase === "online", phase },
    account: account?.account ?? null,
    account_known: account !== null,
    waiting_for_add: account?.waiting ?? null,
    // the PC cannot read its own account state, and lets only itself in: what it cannot read. Or its account does not list it
    problem: noNetwork() ? `Not asked: ${NO_NETWORK}. ${NO_NETWORK_HINT}` : told !== null && "problem" in told ? told.problem : unlisted && account?.account != null ? NOT_LISTED : answer === null && await withoutRuntime() ? NO_RUNTIME : null,
  })}\n`);
  return 0;
}

/** Said where this PC is bound to an account whose service answers that it does not list it (`pass.state` in GET /api/relay). */
const NOT_LISTED = "This PC's Ovis account does not list it, so the account's devices may not reach it through the relay. To add it again, run ovis logout and then ovis login: every device then has to sign in or pair again.";
const accountUnlisted = async (): Promise<boolean> => {
  try {
    const response = await serverFetch("/api/relay", { signal: AbortSignal.timeout(1500) });
    return response.ok && (await response.json() as { pass?: { state?: unknown } }).pass?.state === "not_listed";
  } catch { return false; }
};
/** Said where Ovis itself answers but its health does not: the program its terminals run in is away. */
const NO_RUNTIME = `Ovis answers, but the program its terminals run in (herdr-core or herdr) does not. Its log: ${LOG_FILE}`;
const withoutRuntime = async (): Promise<boolean> => !machineProfile && !noNetwork() && await bridgeHealth() !== null;

/** Reporting "down" is not an action failure: herdr logs a nonzero exit as failed. */
async function status(args: readonly string[] = []): Promise<number> {
  if (args.includes("--json")) return await statusJson();
  const pid = recordedPid();
  const answer = await appHealth();
  const unasked = noNetwork();
  process.stdout.write(`${answer !== null ? "running" : unasked ? "unknown" : "down"} ${origin}${pid === null ? "" : ` (pid ${pid})`}${unasked ? `: ${NO_NETWORK}` : ""}\n`);
  if (unasked) process.stderr.write(`${NO_NETWORK_HINT}\n`);
  // on stderr: install.sh reads status's stdout lines, and a folder's name could begin with "running"
  if (answer === null) process.stderr.write(await withoutRuntime() ? `${NO_RUNTIME}\n` : stateDirWayOut());
  if (typeof answer?.engineDown === "string") process.stdout.write(`engine: down${answer.engineDown === "" ? "" : ` (${answer.engineDown})`}\n`);
  // only to the app's owner, whose answer lists the device groups below: nobody else is told the account
  const account = answer?.devices == null ? null : await accountOf();
  if (account !== null) {
    process.stdout.write(`account: ${account.account === null ? "none (run ovis login)" : `${shortAccount(account.account)} (${account.members} device${account.members === 1 ? "" : "s"})`}\n`);
    if (account.account !== null && await accountUnlisted()) process.stdout.write(`problem: ${NOT_LISTED}\n`);
  }
  if (typeof answer?.relay === "string") process.stdout.write(`relay: ${answer.relay}\n`);
  // the groups of the app's own answer, which carries no token: on a machine profile's owner socket, or over TCP when
  // the app lets the command in without one. Nothing proves which program holds a TCP port, so no token goes there
  const devices = answer?.devices ?? null;
  if (devices !== null) {
    // relay rows only: a browser paired on the PC's own address is outside the account too, and listed in Settings → Devices
    process.stdout.write(deviceLine("relay devices outside the account", devices.unlinked));
    process.stdout.write(deviceLine("devices that joined the account on their own word", devices.own_word));
  } else if (answer !== null) {
    // the answer of an app that is not its owner's (a token, a pairing or the owner's login needed, the open LAN), or of a
    // release from before the groups: only the token is something to name
    process.stdout.write(answer.tokenRequired
      ? "account devices: not shown, as Ovis lets this command in only with a token, which status does not send over TCP\n"
      : "account devices: not shown, as the app's answer to this command does not list them\n");
  }
  const version = runningVersion();
  if (version !== null) process.stdout.write(`version: ${version}\n`);
  const socketLine = statusHerdrSocket(answer);
  if (socketLine !== null) process.stdout.write(`herdr socket: ${socketLine}\n`);
  process.stdout.write(`config: ${CONFIG_FILES.length === 0 ? `none (settings go in ${join(CONFIG_DIR, "env")})` : CONFIG_FILES.join(", ")}\n`);
  warnShadowed();
  return 0;
}

/**
 * `ovis audit`: where the remote action log of this PC's state folder is (docs/remote-audit.md), how big, when it was
 * last written and its last write error; `--tail <n>` prints its last lines as they are kept. It reads the files
 * themselves, so it answers with Ovis down too.
 */
async function audit(args: readonly string[]): Promise<number> {
  const { auditStatus, auditTail } = await import("../host/services/access/audit-log.ts");
  // handed to the OS before the command exits, however slowly the pipe it goes to is read
  const print = (text: string) => new Promise<void>((resolve) => { process.stdout.write(text, () => resolve()); });
  const stateDir = runningStateDir(APP_STATE_DIR);
  // parseCommand (plugin-cli.ts) has refused any other flag, a stray word and a --tail without its number
  const { values } = parseArgs({ args: [...args], options: { tail: { type: "string" }, json: { type: "boolean" } } });
  if (values.tail !== undefined) {
    const raw = values.tail;
    const count = Number(raw);
    if (!Number.isSafeInteger(count) || count < 1 || count > 100_000) {
      process.stderr.write(`ovis audit: --tail takes a number of lines from 1 to 100000, not ${raw}\n`);
      return 2;
    }
    await print(auditTail(stateDir, count).map((line) => `${line}\n`).join(""));
    return 0;
  }
  const status = auditStatus(stateDir);
  if (values.json === true) {
    await print(`${JSON.stringify(status)}\n`);
    return 0;
  }
  const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  await print([
    `remote action log: ${status.path}`,
    `size: ${size(status.bytes)} in ${status.files} file${status.files === 1 ? "" : "s"} (kept up to ${size(status.limit_bytes)})`,
    `last write: ${status.last_write_at ?? "none yet"}`,
    `last write error: ${status.last_error === null ? "none" : `${status.last_error.code} at ${status.last_error.at}`}`,
  ].join("\n") + "\n");
  return 0;
}

/** `ovis logout` (apps/cli/plugin-logout.ts runLogout): Revoke all over the local socket, after a typed yes. */
async function logout(): Promise<number> {
  const { leaveAccountListing, parseAccountStatusReply, runLogout } = await import("./plugin-logout.ts");
  return await withLogoutIo((io) => runLogout({
    ...io,
    label: hostname(),
    account: async () => {
      // Ask the same local recovery socket that will revoke the devices, so a conflicting PORT in plugin
      // settings can never read one server's status and revoke another (#5608).
      const reply = await io.send({ act: "account_status" }, 2).catch(() => null);
      return parseAccountStatusReply(reply);
    },
    leave: (account, expectedServerId) => leaveAccountListing({
      account,
      service: accountServiceOrigin(env["OVIS_ACCOUNT_SERVICE_URL"] ?? DEFAULT_ACCOUNT_SERVICE),
      expectedServerId,
      proofFromSocket: () => io.send({ act: "pc_proof", account, server_id: expectedServerId }, 15),
      // never followed: a redirect would carry the proof to another origin
      postLeave: (url, body) => fetch(url, { method: "POST", redirect: "error", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000), body }),
    }),
  }));
}

async function withLogoutIo(run: (io: Pick<import("./plugin-logout.ts").LogoutIo, "out" | "terminal" | "platform" | "ask" | "send">) => Promise<number>): Promise<number> {
  const stateDir = runningStateDir(APP_STATE_DIR);
  const { askRecovery } = await import("../host/account/recovery.ts");
  const { createInterface } = await import("node:readline/promises");
  const lines = process.stdin.isTTY === true ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    return await run({
      out: (text) => process.stdout.write(text),
      terminal: lines !== null,
      platform: process.platform,
      ask: (question) => lines === null ? Promise.resolve("") : lines.question(question),
      send: (request, timeoutSeconds) => askRecovery(stateDir, request, timeoutSeconds),
    });
  } finally { lines?.close(); }
}

// install.sh's launcher greps this file for COMMAND_ALIASES (apps/cli/plugin-runtime.ts), "link" to tell a
// checkout that knows a command from one that predates it: keep each of them named here
export async function runPlugin(): Promise<void> {
  const words = process.argv.slice(2);
  // internal (apps/host/supervisor.ts), so it is no command of the CLI's
  if (words[0] === "launcher-handover") await exitAfterOutput(await launcherHandover(words.slice(1)));
  // asked by the Ovis of another PC (packages/api/files-there.ts), and no command that somebody types either
  if (words[0] === "read-file") await exitAfterOutput(await (await import("./plugin-read-file.ts")).readFileCommand(words.slice(1)));
  if (words[0] === undefined) await exitAfterOutput(await status());
  const parsed = early;
  if (parsed.kind === "help") {
    process.stdout.write(parsed.text);
    await exitAfterOutput(0);
  }
  if (parsed.kind === "version") {
    process.stdout.write(`${runningVersion() ?? builtVersion}\n`);
    await exitAfterOutput(0);
  }
  if (parsed.kind === "bad") {
    process.stderr.write(parsed.text);
    await exitAfterOutput(2);
  }
  if (parsed.kind === "unknown") {
    const active = activePluginScript(ROOT, port, APP_STATE_DIR);
    if (active !== join(resolve(ROOT), "scripts", "plugin.ts") && resolve(active) !== resolve(import.meta.filename)) await exitAfterOutput(await handOn(active, words));
    process.stderr.write(unknownCommand(parsed.word));
    await exitAfterOutput(2);
  }
  if (parsed.kind !== "run") process.exit(2);
  const { command, args } = parsed;
  // run from the release Settings → Updates installed: its checkout starts and stops it, as herdr's Start does, so the
  // server runs and updates that checkout rather than taking the release's folder for it
  const checkout = command === "start" || command === "stop" ? releaseCheckout(ROOT, port, APP_STATE_DIR) : null;
  // a HERDR_PLUGIN_ROOT naming the release would make the checkout's run take the release for its root again
  if (checkout !== null) await exitAfterOutput(await handOn(join(checkout, "scripts", "plugin.ts"), words, process.env["HERDR_PLUGIN_ROOT"] === undefined ? {} : { HERDR_PLUGIN_ROOT: checkout }));
  switch (command) {
    case "start": return await exitAfterOutput(await start());
    case "stop": return await exitAfterOutput(await stop(stopDependencies, { ifDown: args.includes("--if-down") }));
    case "status": return await exitAfterOutput(await status(args));
    case "audit": return await exitAfterOutput(await audit(args));
    case "pair": return await exitAfterOutput(args.includes("--relay") ? await pairRelayCommand() : await pair(args));
    case "link": return await exitAfterOutput(await linkCommand(args));
    case "logout": return await exitAfterOutput(await logout());
    case "phone": return await exitAfterOutput(await phone());
    case "phone-setup": return await exitAfterOutput(await phoneSetup());
    case "sdk": return await exitAfterOutput(await (await import("./sdk-cmd.ts")).runSdkCommand(args));
    case "mcp": return await runMcpCli(args);
    case "browser": return await exitAfterOutput(await browserCommand(args, toolPath()));
    case "skill": return await exitAfterOutput(await skillCommand(args));
  }
}

export { startedByThisPlugin, stop } from "./plugin-stop.ts";

if (import.meta.main) await runPlugin();
