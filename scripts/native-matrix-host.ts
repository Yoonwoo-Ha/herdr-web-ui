/**
 * A disposable Ovis host for scripts/native-matrix.ts, one for each runtime: its own herdr server or herdr-core, state
 * folder, config folder and loopback port, in one scratch folder. The agents keep the account's home, where their
 * sign-ins are, so the environment names nothing else of the person's: no socket, session, token or Ovis address.
 * It stops only what it started, by the process it holds or one scripts/test-hc.ts proves, and keeps the folder when
 * that did not end cleanly.
 */
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { meetsMinVersion } from "../packages/protocol/agent-catalog.ts";
import { userCore } from "../packages/hc/core-socket.ts";
import { createHttpTransport, createNativeClient } from "../packages/sdk/core.ts";
import { piAgentDir } from "../apps/host/integrations/pi-ask.ts";
import type { TaskAgent } from "../packages/sdk/core.ts";
import type { MatrixHost, Runtime, TaskMatrixPorts } from "./native-matrix.ts";
import { corePids, stopTestCores } from "./test-hc.ts";

const repo = resolve(import.meta.dir, "..");
/** What a worker's shell keeps of the operator's: who they are, their language, and where their agents sign in. */
const KEPT = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "DBUS_SESSION_BUS_ADDRESS",
  "CODEX_HOME", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR"];
/** The host's opt-ins for a Codex on its own app server: without one, herdr-core has no Codex conversation to confirm. */
const CODEX_OPT_INS = ["OVIS_CODEX_SHELL", "OVIS_CODEX_APP_SERVER"];
export const codexOptIns = (base: Record<string, string | undefined> = process.env): Record<string, string> => kept(base, CODEX_OPT_INS);
/** The longest unix socket path both Linux and macOS take. */
const SOCKET_MAX = 103;
const START_MS = 60_000;
const STOP_MS = 10_000;

export class RuntimeStartError extends Error {
  constructor(message: string, readonly keptRoot: string) { super(message); }
}

/** The gap between two reads of a cell's bounded loops. */
const poll = (ms: number) => Bun.sleep(ms);

const runtimeBin = (runtime: Runtime): string | null => runtime === "herdr"
  ? process.env["OVIS_HERDR_BIN"] || Bun.which("herdr")
  : process.env["OVIS_HC_BIN"] || Bun.which("hc") || Bun.which("herdr-core");

const kept = (base: Record<string, string | undefined>, names = KEPT): Record<string, string> =>
  Object.fromEntries(names.flatMap(name => base[name] ? [[name, base[name]]] : []));

export function hostEnv(runtime: Runtime, root: string, port: number, base: Record<string, string | undefined> = process.env): Record<string, string> {
  return {
    ...kept(base),
    PATH: join(root, "bin") + ":" + (base["PATH"] ?? "/usr/bin:/bin"),
    TMPDIR: join(root, "tmp"),
    XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_RUNTIME_DIR: join(root, "run"),
    // a worker's `ovis sdk` reaches this host, never the one the person uses
    OVIS_URL: `http://127.0.0.1:${port}`,
    OVIS_TERMINAL_COMMAND_DIR: join(root, "bin"),
    ...(runtime === "herdr" ? { HERDR_SOCKET_PATH: join(root, "run", "herdr.sock") }
      : { HC_SESSION: `matrix${process.pid}`, HC_SOCKET: join(root, "run", "hc.sock") }),
  };
}

function freePort(): number {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port!;
  void probe.stop(true);
  return port;
}

/** Whether `child` ended within `ms`, and before `stop`. */
async function within(child: Bun.Subprocess, ms: number, stop?: AbortSignal): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const giveUp = () => resolve(false);
  const timer = setTimeout(giveUp, ms);
  stop?.addEventListener("abort", giveUp, { once: true });
  if (stop?.aborted) giveUp();
  try { return await Promise.race([child.exited.then(() => true), promise]); }
  finally {
    clearTimeout(timer);
    stop?.removeEventListener("abort", giveUp);
  }
}

/** Asks our own child to end, and kills that child when it does not. Answers whether it ended by itself. */
async function endChild(child: Bun.Subprocess, ms = STOP_MS): Promise<boolean> {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  if (await within(child, ms)) return true;
  child.kill("SIGKILL");
  await child.exited;
  return false;
}

async function until(ready: () => Promise<boolean>, child: Bun.Subprocess | null, what: string): Promise<void> {
  for (const deadline = Date.now() + START_MS; !await ready().catch(() => false);) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error(`${what} ended before it was ready`);
    if (Date.now() > deadline) throw new Error(`${what} was not ready in ${START_MS / 1000} s`);
    await Bun.sleep(100);
  }
}

function client(url: string) {
  const transport = createHttpTransport({ url });
  return {
    client: createNativeClient({ transport }),
    async runtime(signal: AbortSignal): Promise<string | undefined> {
      const response = await transport.fetch("/api/health?scope=bridge", { method: "GET", signal });
      return response.ok ? (await response.json() as { runtime?: string }).runtime : undefined;
    },
  };
}

function logged(root: string, name: string, argv: string[], env: Record<string, string>): Bun.Subprocess {
  const log = openSync(join(root, name), "a", 0o600);
  // detached: a Ctrl+C in the terminal reaches the runner alone, which then stops these in order
  try { return Bun.spawn(argv, { cwd: repo, env, stdin: "ignore", stdout: log, stderr: log, detached: true }); }
  finally { closeSync(log); }
}

/** Starts the runtime. The answer stops it, and says whether it ended cleanly. */
export async function startRuntime(runtime: Runtime, bin: string, root: string, env: Record<string, string>, abort: AbortSignal,
  startMs = START_MS): Promise<() => Promise<boolean>> {
  if (runtime === "herdr") {
    mkdirSync(join(root, "config", "herdr"), { mode: 0o700 });
    writeFileSync(join(root, "config", "herdr", "config.toml"), "[update]\nversion_check = false\nmanifest_check = false\n");
    const server = logged(root, "runtime.log", [bin, "server"], env);
    const stop = async () => {
      if (server.exitCode === null && server.signalCode === null) {
        await Bun.spawn([bin, "server", "stop"], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: STOP_MS }).exited;
        if (await within(server, STOP_MS)) return true;
      }
      return endChild(server);
    };
    try { await until(() => Promise.resolve(existsSync(env["HERDR_SOCKET_PATH"]!)), server, "herdr"); }
    catch (error) {
      if (!await stop().catch(() => false)) throw new RuntimeStartError(`${error instanceof Error ? error.message : String(error)}; kept ${root}`, root);
      throw error;
    }
    return stop;
  }
  if (userCore(env)) throw new Error("the matrix core would be the person's own");
  const core = { env, pids: [] as number[] };
  const stop = async () => {
    const left = await stopTestCores(bin, [core]);
    return !left.killed.length && !left.unproven.length && !left.socketsLeft.length;
  };
  const starting = logged(root, "runtime.log", [bin, "server", "start"], env);
  try {
    if (!await within(starting, startMs, abort)) throw new Error(abort.aborted ? "the start was interrupted" : `herdr-core did not start in ${startMs / 1000} s`);
    if (starting.exitCode !== 0) throw new Error(`herdr-core did not start (exit ${starting.exitCode})`);
    core.pids = await corePids(bin, env);
  } catch (error) {
    // first the command itself: while it runs it could still start a core
    await endChild(starting);
    if (!await stop().catch(() => false)) throw new RuntimeStartError(`${error instanceof Error ? error.message : String(error)}; kept ${root}`, root);
    throw error;
  }
  return stop;
}

/** The agents' own project settings, which the operator may keep in the workers' folder. */
const SETTINGS_FOLDERS = [".claude", ".codex", ".gemini", ".pi"];

/** The workers' folder may hold nothing a worker could change: it must never be someone's project. */
export function folderProblem(named: string | undefined): string | null {
  if (!named) return null;
  if (!isAbsolute(named)) return "folder_not_absolute";
  try {
    return readdirSync(named, { withFileTypes: true }).every(entry => entry.isDirectory() && SETTINGS_FOLDERS.includes(entry.name)) ? null : "folder_not_empty";
  } catch { return "folder_unreadable"; }
}

/** A folder the operator named may be one their agents already trust. */
function workFolder(root: string, named: string | undefined): string {
  if (named) return realpathSync(named);
  const made = join(root, "work");
  mkdirSync(made, { mode: 0o700 });
  return made;
}

/** Outside /tmp and TMPDIR, which some agents' sandboxes may write to without asking. */
function scratchRoot(): string {
  const base = join(homedir(), ".cache");
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, "ovm-")));
  if (Buffer.byteLength(join(root, "run", "herdr.sock")) > SOCKET_MAX) {
    rmSync(root, { recursive: true, force: true });
    throw new Error("the home folder's path is too long for a unix socket");
  }
  return root;
}

export async function ownHost(runtime: Runtime, folder: string | undefined, abort: AbortSignal): Promise<MatrixHost> {
  const bin = runtimeBin(runtime);
  if (!bin) throw new Error(`no ${runtime} program`);
  const root = scratchRoot();
  let stopRuntime: (() => Promise<boolean>) | undefined;
  let host: Bun.Subprocess | undefined;
  const close = async (): Promise<string | null> => {
    const hostEnded = !host || await endChild(host);
    const runtimeEnded = !stopRuntime || await stopRuntime().catch(() => false);
    if (!hostEnded || !runtimeEnded) return `kept ${root}`;
    rmSync(root, { recursive: true, force: true });
    return null;
  };
  try {
    for (const name of ["bin", "config", "state", "run", "tmp", "ovis"]) mkdirSync(join(root, name), { mode: 0o700 });
    const work = workFolder(root, folder);
    // The host installs its skills into the home at each start unless this record says they were removed: leave the person's as they are.
    mkdirSync(join(root, "config", "ovis"), { mode: 0o700 });
    writeFileSync(join(root, "config", "ovis", "agent-skills.json"), JSON.stringify({ removed: true, created: [] }) + "\n");
    const command = join(root, "bin", "ovis");
    const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
    writeFileSync(command, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(join(repo, "apps/cli/main.ts"))} "$@"\n`);
    chmodSync(command, 0o700);
    const port = freePort();
    const env = hostEnv(runtime, root, port);
    stopRuntime = await startRuntime(runtime, bin, root, env, abort);
    const api = client(env["OVIS_URL"]!);
    const start = async () => {
      const child = host = logged(root, "host.log", [process.execPath, join(repo, "apps/host/index.ts")], {
        ...env, ...codexOptIns(), OVIS_STATE_DIR: join(root, "ovis"), OVIS_RUNTIME: runtime, HOST: "127.0.0.1", PORT: String(port),
        OVIS_ACCOUNT_SERVICE_URL: "off", OVIS_TELEMETRY: "0", OVIS_CODEX_THREAD_ID: "0",
        ...(runtime === "herdr" ? { HERDR_SOCKET: env["HERDR_SOCKET_PATH"]!, OVIS_HERDR_BIN: bin } : { OVIS_HC_BIN: bin }),
      });
      await until(async () => await api.runtime(AbortSignal.timeout(2_000)) === runtime, child, "the Ovis host");
    };
    await start();
    return { ...api, folder: work, scratch: root, close, async restart() {
      if (!await endChild(host!)) throw new Error("the Ovis host did not stop");
      await start();
    } };
  } catch (error) {
    if (error instanceof RuntimeStartError) console.error(error.message);
    else await close();
    throw error;
  }
}

interface Answer { readonly code: number | null; readonly out: string }
export type Ask = (argv: string[]) => Promise<Answer>;

/** An agent's own answer about itself, in the environment a worker gets: an API key in the runner's shell counts for nothing. */
const ask: Ask = async argv => {
  const child = Bun.spawn(argv, { env: kept(process.env), stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 20_000, killSignal: "SIGKILL" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code: child.signalCode ? null : code, out: out + err };
};

function parsed(path: string, parse: (text: string) => unknown = JSON.parse): Record<string, unknown> {
  try {
    const value = parse(readFileSync(path, "utf8"));
    return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

/** `agy login --status` exists from this version; an older one could take it for a sign-in. */
const AGY_STATUS_MIN = "1.6.1";

/**
 * Why the agent cannot work for its own sign-in: it says it is signed out, or it is too old to be asked. No clear answer
 * is neither: the cell then shows what happens.
 */
export async function signInGap(agent: TaskAgent, home: string, run: Ask = ask): Promise<"not_signed_in" | "agent_too_old" | null> {
  const says = async (argv: string[], out: RegExp) => out.test((await run(argv)).out) ? "not_signed_in" as const : null;
  try {
    if (agent === "codex") return await says(["codex", "login", "status"], /not logged in/i);
    if (agent === "claude") return await says(["claude", "auth", "status"], /"loggedIn":\s*false/);
    if (agent === "agy") {
      const version = /\d+\.\d+\.\d+/.exec((await run(["agy", "--version"])).out)?.[0];
      if (!version) return null;
      if (!meetsMinVersion(version, AGY_STATUS_MIN)) return "agent_too_old";
      return await says(["agy", "login", "--status"], /not signed in|signed out/i);
    }
  } catch { return null; }
  // Pi has a sign-in for each provider, or its own list of models with their keys
  return !Object.keys(parsed(join(home, "auth.json"))).length && !existsSync(join(home, "models.json")) ? "not_signed_in" : null;
}

/** Pi names its conversation only through Ovis's extension, which the person installs. */
async function agentGap(agent: TaskAgent): Promise<string | null> {
  if (!Bun.which(agent)) return "missing_command";
  const signIn = await signInGap(agent, piAgentDir());
  if (signIn) return signIn;
  return agent === "pi" && !existsSync(join(piAgentDir(), "extensions", "herdr-web-ui.js")) ? "pi_extension_missing" : null;
}

/** What Codex's and Claude Code's settings files say; for the others, and for what these miss, the cell finds out. */
export function neverAsks(agent: TaskAgent, folder: string | undefined, env: Record<string, string | undefined> = process.env, home = homedir()): boolean {
  if (agent === "codex") {
    const user = parsed(join(env["CODEX_HOME"] || join(home, ".codex"), "config.toml"), Bun.TOML.parse);
    const profiles = user["profiles"] as Record<string, Record<string, unknown>> | undefined;
    const project = folder ? parsed(join(folder, ".codex", "config.toml"), Bun.TOML.parse) : {};
    return (project["approval_policy"] ?? profiles?.[String(user["profile"])]?.["approval_policy"] ?? user["approval_policy"]) === "never";
  }
  if (agent === "claude") {
    const files = [...(folder ? [join(folder, ".claude", "settings.local.json"), join(folder, ".claude", "settings.json")] : []),
      join(env["CLAUDE_CONFIG_DIR"] || join(home, ".claude"), "settings.json")];
    const mode = files.map(file => (parsed(file)["permissions"] as { defaultMode?: unknown } | undefined)?.defaultMode).find(value => value !== undefined);
    return mode === "bypassPermissions" || mode === "dontAsk";
  }
  return false;
}

const workersFolder = () => process.env["OVIS_MATRIX_FOLDER"];
export const livePorts: TaskMatrixPorts = {
  gap: agentGap,
  neverAsks: agent => neverAsks(agent, workersFolder()),
  folderProblem: () => folderProblem(workersFolder()),
  runtimeInstalled: runtime => !!runtimeBin(runtime),
  open: (runtime, abort) => ownHost(runtime, workersFolder(), abort),
  emit: item => console.log(JSON.stringify(item)),
  pause: poll,
};
