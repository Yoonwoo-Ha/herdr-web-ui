/**
 * A PC with any trace of herdr's TUI keeps herdr and nothing is run to decide it; only a PC with
 * none looks for herdr-core, asking a candidate `--version` and nothing else (every other hc
 * command starts a core), and serves it when one answers (the Herdr app's included). An Ovis that
 * ran as a herdr plugin, a herdr TUI user's, keeps herdr too. A file's existence is the trace, never
 * whether it runs. install.sh reads the same traces (herdr_here, herdr_app_here, ovis_plugin_here),
 * and installs herdr-core where none answers but not for the Herdr app;
 * scripts/install-runtime-default.test.ts holds the two to one set of fixtures.
 */
import { HC_UPDATE_REQUIRED, supportedHcVersion } from "../../../packages/protocol/hc-version.ts";
import { randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type { HerdrCoreFacts, HerdrRuntimeFacts, RuntimeFallback, RuntimeLock, RuntimeSource } from "../../../packages/protocol/machines.ts";
import { herdrConfigPath } from "../../../packages/hc/config-file.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { discoverHc, type FoundHc } from "./discovery.ts";
import type { Runtime } from "./runtime.ts";
import { readSavedRuntime, runtimeFile, saveRuntime } from "./runtime-file.ts";

type Env = Record<string, string | undefined>;

export interface RuntimeTraces {
  /** herdr's TUI is installed: OVIS_HERDR_BIN's herdr, a herdr on the PATH, in ~/.local/bin or (Windows) %LOCALAPPDATA%\Programs\Herdr\bin, or its config.toml */
  tuiInstalled: boolean;
  tuiRunning: boolean;
  appInstalled: boolean;
  /** Ovis ran as a herdr plugin here: the compiled plugin's folder, or herdr's state folder for it under either id */
  pluginInstalled: boolean;
}

export interface TraceOptions {
  env?: Env;
  home?: string;
  platform?: NodeJS.Platform;
  /** where the system keeps apps for every user (/Applications on macOS); tests pass their own */
  systemAppDirs?: readonly string[];
}

export function runtimeTraces(options: TraceOptions = {}): RuntimeTraces {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? userHome(env, platform);
  const exe = platform === "win32" ? ".exe" : "";
  const config = env["XDG_CONFIG_HOME"] || join(home, ".config");
  // herdr's own files: its folder as herdr resolves it (herdrConfigPath: XDG_CONFIG_HOME when it is set,
  // else %APPDATA% on Windows), and the default the server asks (herdrSocketPath)
  const appData = env["APPDATA"] || join(home, "AppData", "Roaming");
  const herdrDirs = [...new Set([dirname(herdrConfigPath({ ...env, HERDR_CONFIG_PATH: undefined }, platform, home)), platform === "win32" ? join(appData, "herdr") : join(home, ".config", "herdr")])];
  // where herdr's installer puts it: ~/.local/bin, and %LOCALAPPDATA%\Programs\Herdr\bin on Windows
  const installDir = platform === "win32" ? join(env["LOCALAPPDATA"] || join(home, "AppData", "Local"), "Programs", "Herdr", "bin") : join(home, ".local", "bin");
  // Windows spells the key Path, and a copy of process.env keeps that spelling (as apps/cli/plugin.ts reads it)
  const path = env[platform === "win32" ? Object.keys(env).sort().find((key) => key.toLowerCase() === "path") ?? "PATH" : "PATH"] ?? "";
  const pathDirs = path.split(platform === "win32" ? ";" : delimiter).filter((dir) => dir !== "");
  const onPath = (name: string) => pathDirs.some((dir) => isFile(join(dir, name)));
  const named = env["OVIS_HERDR_BIN"];
  // a bare name is looked up on PATH, as the spawn does (apps/host/core/terminal-process.ts)
  const namedFound = named !== undefined && named !== "" && (/[\\/]/.test(named) ? isFile(named) : onPath(named));
  // HERDR_CONFIG_PATH names herdr's config wherever it is kept (herdrConfigPath in packages/hc/config-file.ts)
  const configPath = env["HERDR_CONFIG_PATH"];
  const tuiInstalled = onPath(`herdr${exe}`) || namedFound || isFile(join(installDir, `herdr${exe}`)) || herdrDirs.some((dir) => isFile(join(dir, "config.toml")))
    || (configPath !== undefined && configPath !== "" && isFile(configPath));
  // the sockets HERDR_SOCKET and herdr's HERDR_SOCKET_PATH name, the default one and each named session's are all
  // traces: a stale variable hides no running TUI
  const sessions = herdrDirs.flatMap((dir) => entries(join(dir, "sessions")).map((name) => join(dir, "sessions", name, "herdr.sock")));
  const tuiRunning = [env["HERDR_SOCKET"], env["HERDR_SOCKET_PATH"], ...herdrDirs.map((dir) => join(dir, "herdr.sock")), ...sessions]
    .some((socket) => socket !== undefined && socket !== "" && exists(socket));
  const systemApps = options.systemAppDirs ?? (platform === "darwin" ? ["/Applications"] : []);
  const appInstalled = (platform === "win32"
    ? [join(env["LOCALAPPDATA"] || join(home, "AppData", "Local"), "Programs", "herdr-app")]
    : [join(home, ".local", "share", "herdr-app"), join(home, "Applications", "Herdr.app"), ...systemApps.map((dir) => join(dir, "Herdr.app"))])
    .concat(join(config, "herdr-app"))
    .some(exists);
  // herdr's state folder (apps/cli/plugin-state.ts herdrStateDir), where it keeps each plugin's state by its id
  const herdrState = env["XDG_STATE_HOME"] ? join(env["XDG_STATE_HOME"], "herdr")
    : platform === "win32" ? join(env["LOCALAPPDATA"] || join(home, "AppData", "Local"), "herdr") : join(home, ".local", "state", "herdr");
  const pluginInstalled = [join(home, ".local", "share", "ovis", "plugin"), ...["devswha.ovis", "devswha.herdr-web-ui"].map((id) => join(herdrState, "plugins", id))]
    .some(exists);
  return { tuiInstalled, tuiRunning, appInstalled, pluginInstalled };
}

/**
 * `detected`: what this server picks by itself, which Settings calls the default: the runtime OVIS_RUNTIME names (the
 * server never serves another), else what the PC's facts pick. A saved choice starts without asking hc: its `detected`
 * is a read that starts only when first asked for (runtimeService's `up`), from the PC's traces as they were before
 * this start.
 */
export interface RuntimeChoice {
  runtime: Runtime;
  source: RuntimeSource;
  reason: string;
  detected: Runtime | PromiseLike<Runtime>;
}

export function environmentRuntime(env: Env = process.env): Runtime | undefined {
  const value = env["OVIS_RUNTIME"];
  if (value === undefined || value === "") return undefined;
  if (value === "herdr" || value === "herdr-core") return value;
  throw new Error(`OVIS_RUNTIME=${value} is not a runtime Ovis knows: use herdr (the default) or herdr-core`);
}

export interface ChooseOptions extends TraceOptions {
  stateDir: string;
  port: number;
  find?: () => Promise<FoundHc | null>;
}

/**
 * OVIS_FIRST_RUNTIME: the runtime install.sh hands the first start it makes itself on a PC it set up on herdr-core. That
 * start saves it as Settings' choice, in this server's own state folder for the port it serves on, where none is saved
 * yet, so a service's later starts find it; every other start leaves the variable unread.
 */
export function firstRuntime(env: Env = process.env): Runtime | undefined {
  const value = env["OVIS_FIRST_RUNTIME"];
  if (value === undefined || value === "") return undefined;
  if (value === "herdr" || value === "herdr-core") return value;
  throw new Error(`OVIS_FIRST_RUNTIME=${value} is not a runtime Ovis knows: use herdr or herdr-core`);
}

export async function chooseRuntime(options: ChooseOptions): Promise<RuntimeChoice> {
  const env = options.env ?? process.env;
  const named = environmentRuntime(env);
  if (named !== undefined) return { runtime: named, source: "env", reason: `OVIS_RUNTIME=${named}`, detected: named };
  // an OS that does not serve herdr-core gets herdr whatever Settings saved
  const serves = servesCore(options.platform ?? process.platform);
  const first = serves ? firstRuntime(env) : undefined;
  if (first !== undefined && readSavedRuntime(options.stateDir, options.port) === null) saveRuntime(options.stateDir, options.port, { runtime: first, previous: null });
  const saved = serves ? readSavedRuntime(options.stateDir, options.port) : null;
  if (saved !== null) {
    // the PC as it is before this start: a core socket the start makes is no trace of what the PC had
    const traces = runtimeTraces(options);
    return { runtime: saved.runtime, source: "saved", reason: `chosen in Settings (${runtimeFile(options.port)})`, detected: readLater(() => detectRuntime({ ...options, traces }).then((found) => found.runtime)) };
  }
  const detected = await detectRuntime({ ...options, traces: runtimeTraces(options) });
  return { ...detected, source: "detected", detected: detected.runtime };
}

/** a read that starts the first time its answer is asked for, and only once */
function readLater(read: () => Promise<Runtime>): PromiseLike<Runtime> {
  let reading: Promise<Runtime> | null = null;
  return { then(ok, fail) { return (reading ??= read()).then(ok, fail); } };
}

export interface DetectOptions extends Omit<ChooseOptions, "stateDir" | "port"> {
  /** the PC's traces, read before anything this start runs could add one */
  traces: RuntimeTraces;
}

/**
 * the runtime the PC's facts pick, OVIS_RUNTIME and the saved choice left out. The traces decide on a PC with no saved
 * choice only: one that install.sh set up on herdr-core has its saved choice (its first start's OVIS_FIRST_RUNTIME), which keeps it
 * there when a herdr trace appears later, until Settings switches it
 */
export async function detectRuntime(options: DetectOptions): Promise<{ runtime: Runtime; reason: string }> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (!servesCore(platform)) return { runtime: "herdr", reason: `herdr-core is not served on ${platform}` };
  if (platform === "win32") return { runtime: "herdr", reason: "herdr is the default on Windows; Settings switches to herdr-core" };
  const { traces } = options;
  if (traces.tuiInstalled || traces.tuiRunning) return { runtime: "herdr", reason: "herdr's TUI is on this PC" };
  if (traces.pluginInstalled) return { runtime: "herdr", reason: "Ovis ran as a herdr plugin on this PC; Settings switches to herdr-core" };
  const core = await (options.find ?? (() => discoverHc({ env, ...(options.home === undefined ? {} : { home: options.home }), ...(options.platform === undefined ? {} : { platform: options.platform }) })))();
  if (core === null) return { runtime: "herdr", reason: "no herdr TUI on this PC, and no herdr-core answered --version" };
  return { runtime: "herdr-core", reason: `no herdr TUI on this PC, and herdr-core (hc ${core.version}) is` };
}

/**
 * `managed`: a launcher that restarts the server on a switch started it, which says so with
 * OVIS_RUNTIME_SWITCH (an older supervisor a release fell back to does not, and would ignore the
 * request).
 */
export function runtimeLock(env: Env = process.env, platform: NodeJS.Platform = process.platform, managed?: boolean, ipc = typeof process.send === "function"): RuntimeLock | null {
  managed ??= env["OVIS_MANAGED"] === "1" && env["OVIS_RUNTIME_SWITCH"] === "1" && ipc;
  if (environmentRuntime(env) !== undefined) return "env";
  if (!managed) return "unmanaged";
  if (!servesCore(platform)) return "platform";
  return null;
}

function servesCore(platform: NodeJS.Platform): boolean {
  return platform === "linux" || platform === "darwin" || platform === "win32";
}

export type SwitchAnswer = { ok: true } | { ok: false; status: number; code: string; message: string };

export interface RuntimeService {
  facts: () => HerdrRuntimeFacts;
  request: (target: unknown) => SwitchAnswer;
  switching?: () => boolean;
  /**
   * Called once the server listens and again when its launcher takes it: a default still to read is read then, once,
   * and only after the launcher (if any) has taken the server, so the read never counts against its start check.
   */
  up?: () => void;
}

/** A switch ends the server. Prepare the command while it is still here, then check again in case a move started. */
export async function requestRuntimeSwitch(service: RuntimeService, target: unknown, moving: () => boolean, giveCommand?: () => Promise<void>): Promise<SwitchAnswer> {
  const busy = { ok: false, status: 409, code: "runtime_switching", message: "a move to herdr-core is waiting or running" } as const;
  if (moving()) return busy;
  if (giveCommand && target === "herdr-core" && !service.switching?.() && service.facts().switch_to === target) {
    await giveCommand();
    if (moving()) return busy;
  }
  return service.request(target);
}

export interface RuntimeServiceOptions {
  stateDir: string;
  port: number;
  serving: Runtime;
  source: RuntimeSource;
  /** RuntimeChoice's `detected`: a read still to come is started by `up`, and the facts leave the default out until it answers */
  detected: Runtime | PromiseLike<Runtime>;
  fallback?: RuntimeFallback;
  env: Env;
  core: () => HerdrCoreFacts | undefined;
  restart: (id: string) => void;
  platform?: NodeJS.Platform;
  managed?: boolean;
  systemAppDirs?: readonly string[];
  accepted?: () => boolean;
}

export function runtimeService(options: RuntimeServiceOptions): RuntimeService {
  const platform = options.platform ?? process.platform;
  const detected = options.detected;
  let defaultRuntime = typeof detected === "string" ? detected : undefined;
  let reading = false;
  const up = () => {
    if (typeof detected === "string" || reading || options.accepted?.() === false) return;
    reading = true;
    detected.then((found) => { defaultRuntime = found; }, (error: unknown) => {
      console.error(`Ovis could not read which runtime this PC picks by itself, so Settings names no default: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  const facts = (): HerdrRuntimeFacts => {
    const traces = runtimeTraces({ env: options.env, platform, ...(options.systemAppDirs ? { systemAppDirs: options.systemAppDirs } : {}) });
    const locked = runtimeLock(options.env, platform, options.managed);
    const other: Runtime = options.serving === "herdr" ? "herdr-core" : "herdr";
    const available = other === "herdr-core" ? supportedHcVersion(options.core()?.version) : traces.tuiInstalled || traces.tuiRunning;
    return {
      serving: options.serving, source: options.source,
      tui: { installed: traces.tuiInstalled, running: traces.tuiRunning }, app_installed: traces.appInstalled,
      switch_to: locked === null && available ? other : null, locked,
      ...(options.fallback ? { fallback: options.fallback } : {}),
      ...(defaultRuntime !== undefined ? { default_runtime: defaultRuntime } : {}),
    };
  };
  let requested = false;
  return {
    facts,
    up,
    switching: () => requested || options.accepted?.() === false,
    request: (target) => {
      if (target !== "herdr" && target !== "herdr-core") return { ok: false, status: 400, code: "invalid_runtime", message: "runtime must be herdr or herdr-core" };
      const now = facts();
      if (now.locked !== null) return { ok: false, status: 409, code: "runtime_locked", message: now.locked === "env" ? "OVIS_RUNTIME in the server's environment decides the runtime" : now.locked === "unmanaged" ? "this server was not started by Ovis's launcher, so it cannot restart itself" : `herdr-core is not served on ${platform}` };
      if (requested || options.accepted?.() === false) return { ok: false, status: 409, code: "runtime_switching", message: requested ? "the server is already restarting on another runtime" : "the server is still starting; switch once it is up" };
      if (now.switch_to !== target) {
        const version = target === "herdr-core" ? options.core()?.version : null;
        const message = target === now.serving ? `this server already serves ${target}`
          : version && !supportedHcVersion(version) ? HC_UPDATE_REQUIRED : `${target} is not on this PC`;
        return { ok: false, status: 409, code: "runtime_unavailable", message };
      }
      const id = randomUUID();
      saveRuntime(options.stateDir, options.port, { runtime: target, previous: options.serving, id, ...(options.source === "detected" ? { previous_detected: true } : {}) });
      requested = true;
      options.restart(id);
      return { ok: true };
    },
  };
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

function entries(path: string): string[] {
  try { return readdirSync(path); } catch { return []; }
}

function exists(path: string): boolean {
  try { statSync(path); return true; } catch { return false; }
}
