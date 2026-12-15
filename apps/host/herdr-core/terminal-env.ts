import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { loginEnvProbe, loginShell } from "../platform/login-shell.ts";
import type { HcConnection } from "../../../packages/hc/connection.ts";
import { SERVER_ENV } from "./hc-connect.ts";
import { codexShellHook, codexShellHost, codexShellInit } from "./codex-shell-hook.ts";
import { writePrivateBytes } from "../platform/private-state.ts";
import { TERMINAL_COLOUR } from "../../../packages/hc/layout-ops.ts";

type Env = Record<string, string>;
type SourceEnv = Record<string, string | undefined>;

/**
 * What the login shell is run with: the session's own variables (who, where, locale, the
 * desktop's agents and buses) and where the shell keeps its settings (zsh's ZDOTDIR, fish's
 * XDG_CONFIG_HOME), nothing else of this process's. A server a service or an agent's shell
 * started carries that one's environment (NO_COLOR, TERM=dumb, tokens filtered out), which the
 * login shell would hand back as the user's.
 */
const SESSION_ENV = /^(?:HOME|USER|LOGNAME|SHELL|PATH|LANG|LC_[A-Z_]+|TZ|TMPDIR|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|SSH_AUTH_SOCK|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|ZDOTDIR|XDG_CONFIG_HOME)$/;

/**
 * BUN_BE_BUN is the compiled server's own: it sets it to run the probe as Bun (apps/host/platform/login-shell.ts), the probe prints it back
 * with the rest, and a pane that had it would run every Bun-compiled program (an agent's CLI, this server) as bare Bun.
 */
const NOT_SETTINGS = /^(?:PWD|OLDPWD|SHLVL|_|TERM|COLORTERM|BUN_BE_BUN|HC_.*|HERDR_.*)$/;

/**
 * What names the probe's own session, process or tty rather than a setting: a profile that runs
 * `eval $(ssh-agent)` names an agent of the probe's (holding no key), `GPG_TTY` reads "not a tty".
 */
const SESSION_BOUND = /^(?:SSH_AUTH_SOCK|SSH_AGENT_PID|SSH_TTY|SSH_CONNECTION|SSH_CLIENT|GPG_TTY|GPG_AGENT_INFO|TTY|DBUS_SESSION_BUS_ADDRESS|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_RUNTIME_DIR|XDG_SESSION_.*|XDG_VTNR|TMUX|TMUX_PANE|STY|WINDOWID)$/;

const CORE_PLACE = /^(?:HOME|HC_.*|XDG_.*)$/;

/** Ovis's terminal view draws 24-bit colour (the screen gives its terminals the same). */
const COLOUR: Env = TERMINAL_COLOUR;

/**
 * hc hands every terminal the environment of the process that started the core (herdr-core#86).
 * Windows has no login shell, and a console takes no TERM.
 */
export async function loginTerminalEnv(options: TerminalEnvOptions = {}): Promise<Env> {
  return (await readTerminalEnv(options)).env;
}

type TerminalEnvOptions = { env?: SourceEnv; shell?: string | null; timeoutMs?: number };

async function readTerminalEnv(options: TerminalEnvOptions): Promise<{ env: Env; answered: boolean }> {
  const source = options.env ?? process.env;
  const shell = options.shell === undefined ? loginShell(source) : options.shell;
  if (process.platform === "win32") return { env: {}, answered: true };
  if (shell === null) return { env: { ...COLOUR }, answered: true };
  const base = Object.fromEntries(Object.entries(source).filter((entry): entry is [string, string] => entry[1] !== undefined && SESSION_ENV.test(entry[0])));
  // in the home folder, never this server's: a folder's .env or bunfig.toml is not the user's login
  const login = await loginEnvProbe({ shell, env: { ...base, ...COLOUR }, cwd: homeFolder(base["HOME"]), timeoutMs: options.timeoutMs ?? 3000 })(new AbortController().signal);
  if (login.value === null) {
    console.warn(`[herdr-core] terminals start without the login shell's environment: ${login.reason}`);
    return { env: { ...COLOUR }, answered: false };
  }
  const kept = Object.entries(login.value).filter(([name, value]) => base[name] !== value && !NOT_SETTINGS.test(name) && !SESSION_BOUND.test(name) && !SERVER_ENV.test(name));
  return { env: { ...Object.fromEntries(kept), ...COLOUR }, answered: true };
}

function homeFolder(home: string | undefined): string {
  try { if (home && statSync(home).isDirectory()) return home; } catch {}
  return homedir();
}

/**
 * NO_COLOR set empty, which turns colour back on, only where the core has a NO_COLOR the login
 * does not set (hc cannot drop one). An empty one where there is none would turn colour off in
 * libraries that only ask whether the name is there (consola, colorette, kleur).
 */
/**
 * The `ovis` command that reaches this server, for a person or an agent in one of its terminals (`ovis status`), without it being added to the user's own PATH or profile (applied to forCore's merge). OVIS_CLI names it in
 * full: a shell profile that sets PATH afresh drops a folder given on it (seen on macOS and Linux), and `"$OVIS_CLI"`
 * reaches it then. The desktop app's own (OVIS_TERMINAL_COMMAND_DIR, apps/desktop/src/terminalCommand.ts) goes
 * first on the PATH: another `ovis` there (install.sh's) runs another server, which knows none of these terminals.
 * install.sh's (~/.local/bin/ovis, its mark on its second line; any server on a PC with one names it, as `ovis` on the
 * PATH did) goes last, where the PATH lacks its folder, so the user's other programs there do not then come before the
 * ones they had. `base`: what names the command, and the PATH a terminal whose login set none gets. OVIS_CLI stays
 * one of the server's own variables (SERVER_ENV): one this server inherited never reaches a core it starts.
 */
export function withTerminalCommand(terminal: Env, base: SourceEnv): Env {
  const command = terminalCommand(base);
  if (command === null) return terminal;
  const given = terminal["PATH"] ?? base["PATH"] ?? "";
  // an empty entry is the current folder to a POSIX shell: kept
  const folders = given === "" ? [] : given.split(delimiter);
  const path = command.first ? [command.folder, ...folders.filter((folder) => folder !== command.folder)]
    : folders.includes(command.folder) ? folders : [...folders, command.folder];
  return { ...terminal, PATH: path.join(delimiter), OVIS_CLI: join(command.folder, command.name) };
}

/** install.sh's launcher's second line (LAUNCHER_MARK) */
const INSTALLER_MARK = "# ovis launcher, written by install.sh";

type TerminalCommandEntry = { folder: string; name: string; first: boolean } | null;
const TERMINAL_COMMAND_CACHE_MAX = 16;
const terminalCommandCache = new Map<string, { stamp: string; value: TerminalCommandEntry }>();

function terminalCommand(base: SourceEnv): TerminalCommandEntry {
  const app = base["OVIS_TERMINAL_COMMAND_DIR"];
  if (app && isAbsolute(app)) return { folder: app, name: process.platform === "win32" ? "ovis.cmd" : "ovis", first: true };
  const home = base["HOME"];
  if (!home || process.platform === "win32") return null;
  const folder = join(home, ".local", "bin");
  const file = join(folder, "ovis");
  // only the head of a regular file: a FIFO there would block the read, and a big program of the user's is no launcher
  let fd: number | undefined;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) {
      terminalCommandCache.delete(file);
      return null;
    }
    const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const cached = terminalCommandCache.get(file);
    if (cached && cached.stamp === stamp) return cached.value;
    fd = openSync(file, "r");
    const head = Buffer.alloc(256);
    const read = readSync(fd, head, 0, head.length, 0);
    const value: TerminalCommandEntry = head.subarray(0, read).toString("utf8").split("\n")[1] === INSTALLER_MARK ? { folder, name: "ovis", first: false } : null;
    if (terminalCommandCache.size >= TERMINAL_COMMAND_CACHE_MAX && !terminalCommandCache.has(file)) {
      const oldest = terminalCommandCache.keys().next().value;
      if (oldest !== undefined) terminalCommandCache.delete(oldest);
    }
    terminalCommandCache.set(file, { stamp, value });
    return value;
  } catch {
    terminalCommandCache.delete(file);
    return null;
  } finally { if (fd !== undefined) closeSync(fd); }
}

export function forCore(terminal: Env, core: SourceEnv): Env {
  const env = { ...terminal };
  if (!("NO_COLOR" in terminal) && core["NO_COLOR"] !== undefined) env["NO_COLOR"] = "";
  const corePath = core["PATH"];
  if (terminal["PATH"] !== undefined && corePath) {
    const named = new Set(terminal["PATH"].split(":"));
    env["PATH"] = [terminal["PATH"], ...corePath.split(":").filter((dir) => dir !== "" && !named.has(dir) && named.add(dir))].join(":");
  }
  return env;
}

/**
 * The environment the core `hc` reaches hands its terminals: that of its current holder, which
 * starts their shells (live-verified, hc 0.1.17: on macOS the core itself is a launchd job with
 * launchd's environment, its holder has the starter's), else of the core on Linux, where it has
 * the starter's too. A macOS core with no terminal yet has no holder, and its own process has
 * launchd's: there the core is asked to run `env` (coreExecEnv).
 *
 * Kept per hc connection line (`hello` identity): any core restart (including `server.restart`
 * with a new `environment`) or reconnect drops the line and produces a new `hello`, invalidating
 * the entry. Failed or null reads are never cached, and concurrent callers on the same line share
 * one read.
 */
const coreEnvCache = new WeakMap<object, { read: (pid: number) => Promise<Env | null>; platform: NodeJS.Platform; pending: Promise<Env | null> }>();

export async function coreEnvironment(hc: Pick<HcConnection, "call" | "hello">, read: (pid: number) => Promise<Env | null> = processEnv, platform: NodeJS.Platform = process.platform): Promise<Env | null> {
  try {
    const hello = await hc.hello();
    const cached = coreEnvCache.get(hello);
    if (cached && cached.read === read && cached.platform === platform) return await cached.pending;
    const pending = readCoreEnvironment(hc, hello, read, platform).then((env) => {
      if (env === null && coreEnvCache.get(hello)?.pending === pending) coreEnvCache.delete(hello);
      return env;
    }, () => {
      if (coreEnvCache.get(hello)?.pending === pending) coreEnvCache.delete(hello);
      return null;
    });
    coreEnvCache.set(hello, { read, platform, pending });
    return await pending;
  } catch { return null; }
}

async function readCoreEnvironment(hc: Pick<HcConnection, "call" | "hello">, hello: Awaited<ReturnType<HcConnection["hello"]>>, read: (pid: number) => Promise<Env | null>, platform: NodeJS.Platform): Promise<Env | null> {
  // a core that takes an environment on a restart keeps its holder, whose own environment is then not the one its
  // terminals get (live-verified, hc 0.1.23): the core is asked
  if (platform !== "win32" && hello.features.includes(RESTART_ENVIRONMENT)) return await coreExecEnv(hc);
  const status = await hc.call("server.status", {});
  // only the current holder: one an update left draining has the old core's starter's environment
  const pid = status.holder?.pid ?? status.holders.find((holder) => holder.current)?.pid ?? (platform === "darwin" ? null : status.pid);
  return pid === null ? await coreExecEnv(hc) : await read(pid);
}

/**
 * The environment the core runs its programs in, printed by `env` it runs without a terminal
 * (`machine.exec`, which starts no holder). Live-verified, hc 0.1.17 on macOS: on a core an agent
 * started with `server start` it prints the agent's NO_COLOR=1, which the core's own process does
 * not show; it does not show TERM or COLORTERM, which Ovis sets for every terminal anyway.
 */
async function coreExecEnv(hc: Pick<HcConnection, "call">): Promise<Env | null> {
  const ran = await hc.call("machine.exec", { argv: ["/usr/bin/env", "-0"], timeout: 5 });
  if (ran.code !== 0 || ran.timed_out || ran.truncated) return null;
  return envBlock(Buffer.from(ran.stdout, "base64").toString("utf8"));
}

/** NUL-separated NAME=value entries, as /proc/<pid>/environ and `env -0` give them. */
function envBlock(text: string): Env {
  return Object.fromEntries(text.split("\0").filter((entry) => entry.includes("=")).map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]));
}

/** A process's environment as it was started (this user's processes only): Linux's /proc, macOS's `ps -E`; else null. */
export async function processEnv(pid: number, platform: NodeJS.Platform = process.platform): Promise<Env | null> {
  if (platform === "linux") {
    try {
      return envBlock(readFileSync(`/proc/${pid}/environ`, "utf8"));
    } catch { return null; }
  }
  if (platform !== "darwin") return null;
  const ps = async (format: string): Promise<string> => {
    const child = Bun.spawn(["/bin/ps", format, "-o", "command=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore", signal: AbortSignal.timeout(2000) });
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (code !== 0) throw new Error(`ps exited ${code}`);
    return out;
  };
  try {
    const [command, withEnv] = await Promise.all([ps("-ww"), ps("-wwE")]);
    return envAfterCommand(command, withEnv);
  } catch { return null; }
}

/**
 * The variables `ps -wwE` prints after a process's command line, the same line `ps -ww` prints
 * alone: each begins at a space followed by `NAME=`. A value holding such a space would be cut there:
 * a name read twice says one was, and which is the real one cannot be told, so nothing is read.
 */
export function envAfterCommand(command: string, withEnv: string): Env | null {
  const line = command.replace(/\n+$/, "");
  const all = withEnv.replace(/\n+$/, "");
  if (line === "" || !all.startsWith(line)) return null;
  const rest = all.slice(line.length).replace(/^ /, "");
  if (rest === "") return {};
  const entries = rest.split(/ (?=[A-Za-z_][A-Za-z0-9_]*=)/).map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)] as const);
  const env = Object.fromEntries(entries);
  return Object.keys(env).length === entries.length ? env : null;
}

/**
 * Whether a running core hands the terminals it starts by itself (one `keep` brings back, one the Herdr app opens) an
 * environment the login does not have: an agent's NO_COLOR. A PATH alone counts for nothing: the login's can differ at
 * every read (fnm's per-shell folders), and forCore gives Ovis's own terminals the login's.
 */
export function lacksLoginEnv(core: Env, login: Env): boolean {
  return "NO_COLOR" in core && !("NO_COLOR" in login);
}

/** hello's feature for `server.restart` taking an `environment` (hc 0.1.20): such a core is asked for its environment */
const RESTART_ENVIRONMENT = "restart_environment";

/** Only the host can opt in. Pin one identity for surviving terminals and the hooks new ones will source. */
export function shellHooksFor(dir: string, starter: SourceEnv) {
  return { dir, codexHost: starter["OVIS_CODEX_SHELL"] === "1" ? codexShellHost(dir) : undefined };
}

/** Ovis writes its shell hooks when the first local terminal opens. */
export function terminalEnvFor(hc: Pick<HcConnection, "call" | "hello">, terminal: Env | Promise<Env>, starter: SourceEnv, core: (hc: Pick<HcConnection, "call" | "hello">) => Promise<Env | null> = coreEnvironment, shellHooks?: ReturnType<typeof shellHooksFor>): () => Promise<Env> {
  let written: string | undefined;
  const codex = shellHooks?.codexHost !== undefined;
  return async () => {
    const running = await core(hc) ?? starter;
    // a terminal whose login set no PATH keeps the core's, which hc hands it
    const env = withTerminalCommand(forCore(await terminal, running), { ...starter, PATH: running["PATH"] ?? starter["PATH"] });
    if (shellHooks === undefined || (!codex && env["OVIS_CLI"] === undefined)) return env;
    written ??= writeShellHooks(shellHooks.dir, shellHooks.codexHost);
    return withShellHook(env, { ...starter, ...running }, written, codex);
  };
}

/**
 * A shell's own startup files run after Ovis hands a terminal its environment, and one that sets PATH afresh drops the
 * `ovis` command's folder. zsh and bash get it back before their first prompt, at the end of PATH where it is missing,
 * with no file of the person's edited, as terminals' shell integration does (Ghostty, VS Code): zsh starts in
 * ZDOTDIR=`zshDir`, whose .zshenv (zshHook) gives the shell the person's own ZDOTDIR back (OVIS_ZDOTDIR, none where
 * they had none) and sources their .zshenv; bash runs BASH_HOOK as PROMPT_COMMAND, before one they had. `pane`: the
 * environment hc starts the terminal's shell in, under `terminal`. Neither hook on Windows, nor for another shell.
 */
export function withShellHook(terminal: Env, pane: SourceEnv, zshDir: string, codex = false): Env {
  if ((!codex && !terminal["OVIS_CLI"]) || process.platform === "win32") return terminal;
  const shell = basename(terminal["SHELL"] ?? pane["SHELL"] ?? loginShell(pane) ?? "");
  const env = codex ? { ...terminal, OVIS_CODEX_INIT: "1" } : terminal;
  if (shell === "zsh") {
    const own = terminal["ZDOTDIR"] ?? pane["ZDOTDIR"];
    return { ...env, ZDOTDIR: zshDir, ...(own === undefined ? {} : { OVIS_ZDOTDIR: own }) };
  }
  if (shell === "bash") {
    // The person's own prompt code still sees the last command's status in $?.
    const hook = ["__ovis_status=$?", terminal["OVIS_CLI"] && BASH_HOOK, codex && codexShellInit(zshDir), "(exit $__ovis_status)", terminal["PROMPT_COMMAND"]].filter(Boolean).join("; ");
    return { ...env, PROMPT_COMMAND: hook };
  }
  return terminal;
}

const BASH_HOOK = 'case ":$PATH:" in *":${OVIS_CLI%/*}:"*) ;; *) [ -n "$OVIS_CLI" ] && PATH="$PATH:${OVIS_CLI%/*}" ;; esac';

const zshHook = (dir: string, codex: boolean) => [
  "# Written by Ovis (apps/host/herdr-core/terminal-env.ts withShellHook): zsh in a terminal Ovis opens reads this first,",
  "# then the person's own startup files as always; before the first prompt the ovis command's folder is put back on PATH.",
  'if [[ -n "${OVIS_ZDOTDIR+x}" ]]; then ZDOTDIR=$OVIS_ZDOTDIR; unset OVIS_ZDOTDIR; else unset ZDOTDIR; fi',
  '[[ -r "${ZDOTDIR:-$HOME}/.zshenv" ]] && builtin source "${ZDOTDIR:-$HOME}/.zshenv"',
  "if [[ -o interactive ]]; then",
  "  _ovis_cli_path() {",
  "    precmd_functions=(${precmd_functions:#_ovis_cli_path})",
  '    [[ -n "${OVIS_CLI-}" && ":$PATH:" != *":${OVIS_CLI:h}:"* ]] && PATH="$PATH:${OVIS_CLI:h}"',
  ...(codex ? [`    ${codexShellInit(dir)}`] : []),
  "    unfunction _ovis_cli_path",
  "  }",
  "  typeset -ga precmd_functions",
  "  precmd_functions+=(_ovis_cli_path)",
  "fi",
  "",
].join("\n");

/** Writes the startup hooks in Ovis's state folder, for withShellHook. */
export function writeShellHooks(dir: string, codexHost?: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (codexHost) {
    try { writeFileSync(join(dir, "codex-host"), codexHost, { mode: 0o600, flag: "wx" }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    writePrivateBytes(join(dir, "codex.sh"), Buffer.from(codexShellHook(codexHost)));
  }
  writeFileSync(join(dir, ".zshenv"), zshHook(dir, codexHost !== undefined), { mode: 0o600 });
  return dir;
}

const read = new Map<string, Env>();

/**
 * loginTerminalEnv for `env` (this process's), kept per user and shell once it was read, for the
 * server's life, as a core keeps its own: a token the profile changes reaches new panes after a
 * restart.
 */
export async function userTerminalEnv(env: SourceEnv = process.env): Promise<Env> {
  const key = loginKey(env);
  const kept = read.get(key);
  if (kept) return kept;
  const found = await readTerminalEnv({ env });
  if (found.answered) read.set(key, found.env);
  return found.env;
}

const loginKey = (env: SourceEnv): string => `${env["HOME"] ?? ""}\0${env["SHELL"] ?? ""}`;

/** What userTerminalEnv read for `env` where the login shell answered; null where it did not, or was not run. */
export function answeredTerminalEnv(env: SourceEnv = process.env): Env | null {
  return read.get(loginKey(env)) ?? null;
}

/**
 * What `hc connect` runs in: `base` with the terminal environment, fitted to `base` (a core it
 * starts has that environment), over it; a core it starts is found where `base` says: HOME, HC_*
 * and XDG_* are base's alone, also where base has none.
 */
export function coreStartEnv(base: SourceEnv, terminal: Env): SourceEnv {
  return { ...base, ...Object.fromEntries(Object.entries(withTerminalCommand(forCore(terminal, base), base)).filter(([name]) => !CORE_PLACE.test(name))) };
}
