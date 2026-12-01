import { accessSync, constants, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { meetsMinVersion, parseVersion, type AgentCatalogEntry, type AgentInstallState, type CatalogPlatform } from "../shared/agent-catalog.ts";
import { defaultAgentPathProbe, loginShell, shellCommandLine, type LoginPathProbe } from "./shell-agent.ts";

export const VERSION_TIMEOUT_MS = 5_000;
const VERSION_OUTPUT_BYTES = 4096;
const ANTIGRAVITY_SETTINGS_BYTES = 1024 * 1024;
const PARALLEL_RUNS = 4;
const EXIT_GRACE_MS = 200;
/** How long a timed-out read stands before it is tried again: it may have been a slow first start (an npm shim's cold cache). */
export const TIMEOUT_KEPT_MS = 60_000;

/**
 * `searchPath`, when the locator has one: the PATH it looks on, the login shell's included once read,
 * which its version flag is run with too (a script's interpreter, nvm's node, may be on that PATH only).
 */
export type Locate = ((binary: string, checkProfile?: boolean) => Promise<string | null>) & { searchPath?: () => string; refresh?: (interactive?: boolean) => Promise<void>; problem?: () => string | null; alias?: (binary: string) => string | null };

export const LOGIN_PATH_KEPT_MS = 60_000;

const isExecutableFile = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch { return false; }
};

export async function antigravityAuthMode(home: string, appDataDir: string | undefined): Promise<AgentInstallState["auth_mode"]> {
  const path = join(appDataDir || join(home, ".gemini", "antigravity-cli"), "settings.json");
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > ANTIGRAVITY_SETTINGS_BYTES) return undefined;
      const buffer = Buffer.alloc(ANTIGRAVITY_SETTINGS_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
        if (bytesRead === 0) break;
        size += bytesRead;
      }
      if (size > ANTIGRAVITY_SETTINGS_BYTES) return undefined;
      const settings = JSON.parse(buffer.toString("utf8", 0, size)) as { modelProvider?: unknown } | null;
      return settings?.modelProvider === "gemini" ? "gemini-api-key" : undefined;
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * Finds a catalog binary on this server's PATH, then on the PATH its user's login shell sets.
 * Installers put agents in ~/.local/bin and the like, which a login shell adds and a server run as
 * a service often lacks: without the second look, an agent an install just put there reads as not
 * installed. The login shell runs only for a binary the service PATH misses, at most once per
 * LOGIN_PATH_KEPT_MS, shared by every lookup meanwhile; only absolute executable files count. A binary on
 * neither PATH is the file the interactive shell's alias of its name expands to, if that is one (#3727).
 */
export function catalogLocator(options: { probe: LoginPathProbe | null; servicePath?: () => string; now?: () => number; signal?: AbortSignal }): Locate {
  const servicePath = options.servicePath ?? (() => process.env["PATH"] ?? "");
  const now = options.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;
  type Login = { path: string | null; aliases?: Record<string, string> };
  let kept: (Login & { at: number }) | null = null;
  let reading: Promise<Login> | null = null;
  let checkedRevision = -1;
  let lookupId = 0;
  let latest: Promise<Login> | null = null;
  // One probe run. A run started later owns the cache, and an older one answers with its PATH, the one searchPath()
  // reports, so an executable is never version-checked on another lookup's PATH. `latest` only ever names a run that
  // started after this one, so a run never waits on itself.
  const lookup = (probe: LoginPathProbe, wanted: number | null | undefined): Promise<Login> => {
    const id = ++lookupId;
    const run: Promise<Login> = probe(signal, wanted)
      .then((result): Login => result.path === null ? { path: null } : result, (): Login => ({ path: null }))
      .then((login) => {
        if (id !== lookupId) return latest ?? login;
        kept = { ...login, at: now() };
        return login;
      });
    latest = run;
    return run;
  };
  const loginPath = async (probe: LoginPathProbe, checkProfile: boolean): Promise<Login> => {
    const wanted = checkProfile && probe.profileRevision !== undefined ? await probe.profileRevision() : null;
    const changed = wanted !== null && wanted > checkedRevision;
    if (!changed && reading !== null) return reading;
    if (!changed && kept !== null && now() - kept.at < LOGIN_PATH_KEPT_MS) return kept;
    if (wanted !== null) checkedRevision = Math.max(checkedRevision, wanted);
    const run: Promise<Login> = lookup(probe, wanted)
      .finally(() => { if (reading === run) reading = null; });
    reading = run;
    return run;
  };
  // a plain GET runs what it finds: only absolute PATH entries count, never `.`, an empty or a relative
  // one, which would make whatever is in the server's working folder an agent
  const find = (binary: string, path: string): string | null => {
    const absolute = path.split(delimiter).filter((entry) => entry !== "" && isAbsolute(entry)).join(delimiter);
    if (absolute === "") return null;
    const found = Bun.which(binary, { PATH: absolute });
    return found !== null && isAbsolute(found) && isExecutableFile(found) ? found : null;
  };
  // only the file it names is looked at, never run: a pane's shell expands the alias to it
  const aliased = (binary: string, login: Login | null): string | null => {
    const target = login?.aliases !== undefined && Object.hasOwn(login.aliases, binary) ? login.aliases[binary]! : null;
    return target !== null && isAbsolute(target) && isExecutableFile(target) ? target : null;
  };
  // an alias counts only where neither PATH has the binary: a PATH copy is started by name, whatever its alias names
  const onPath = (binary: string): boolean => find(binary, servicePath()) !== null || (kept?.path != null && find(binary, kept.path) !== null);
  const locate = async (binary: string, checkProfile = true): Promise<string | null> => {
    const own = find(binary, servicePath());
    if (own !== null || options.probe === null) return own;
    const login = await loginPath(options.probe, checkProfile);
    return (login.path === null ? null : find(binary, login.path)) ?? aliased(binary, login);
  };
  let queued: Promise<Login> | null = null;
  const refresh = (interactive = true): Promise<void> => {
    if (options.probe === null) return Promise.resolve();
    if (interactive) options.probe.reread?.();
    if (queued !== null) return queued.then(() => undefined);
    const probe = options.probe;
    const run: Promise<Login> = (reading ?? Promise.resolve(null))
      .then(async () => {
        if (queued === run) queued = null;
        const wanted = probe.profileRevision === undefined ? undefined : await probe.profileRevision();
        if (wanted !== undefined) checkedRevision = Math.max(checkedRevision, wanted);
        return lookup(probe, wanted);
      })
      .finally(() => { if (reading === run) reading = null; });
    queued = run;
    reading = run;
    return run.then(() => undefined);
  };
  return Object.assign(locate, { searchPath: () => [servicePath(), kept?.path ?? ""].filter((part) => part !== "").join(delimiter), refresh, problem: () => options.probe?.problem?.() ?? null, alias: (binary: string) => onPath(binary) ? null : aliased(binary, kept) });
}

/**
 * The login-shell PATH probe of the real entrypoints, as a pane's interactive shell sees it
 * (agentPathProbe): none on Windows, nor where the user has no login shell.
 */
export function defaultLoginProbe(platform: string = process.platform): LoginPathProbe | null {
  if (platform === "win32") return null;
  const shell = loginShell();
  return shell === null ? null : defaultAgentPathProbe(shell);
}

export interface VersionRun {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}
/** `path`: the PATH the flag runs with, instead of this server's own (not on Windows) */
export type RunVersion = (executable: string, args: readonly string[], timeoutMs: number, path?: string, signal?: AbortSignal) => Promise<VersionRun>;

/** Reads nothing more once `stop` settles: a process the timeout ended may have left a child holding the pipe. */
async function readBounded(stream: ReadableStream<Uint8Array>, stop: Promise<void>, limit: number): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const stopped = stop.then(() => ({ done: true as const, value: undefined }));
  try {
    while (size < limit) {
      const { done, value } = await Promise.race([reader.read(), stopped]);
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    // the rest is not wanted: a process that keeps printing must not hold this read open
    await reader.cancel().catch(() => undefined);
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, limit));
}

/** Ends `pid` and every process it started: its process group off Windows, its process tree on Windows. */
function killTree(pid: number): void {
  if (process.platform === "win32") {
    Bun.spawn(["taskkill", "/pid", String(pid), "/T", "/F"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    return;
  }
  try { process.kill(-pid, "SIGKILL"); } catch {}
}

/**
 * The process that runs `executable args`. On Windows a .cmd or .bat (the shim npm installs an agent
 * as) is a batch file, which only cmd.exe runs: it goes through `cmd.exe /d /s /c "<line>"`, the line
 * quoted as cmd reads it, with Bun's own argument quoting off so cmd gets it as written.
 */
export function versionSpawn(executable: string, args: readonly string[], platform: NodeJS.Platform = process.platform, comspec: string | undefined = process.env["ComSpec"]): { cmd: string[]; windowsVerbatimArguments: boolean } {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(executable)) return { cmd: [executable, ...args], windowsVerbatimArguments: false };
  return { cmd: [comspec || "cmd.exe", "/d", "/s", "/c", `"${shellCommandLine("cmd", executable, args)}"`], windowsVerbatimArguments: true };
}

/**
 * Runs `executable args` with no input and this server's environment, in a process group of its own.
 * At `timeoutMs` the whole group is killed and its output no longer read: a version flag that starts
 * a child holding stdout open (an npm shim, a launcher) would otherwise outlast the timeout.
 */
export const runVersion: RunVersion = (executable, args, timeoutMs, path, signal) =>
  captureAgentCommand(executable, args, { timeoutMs, path: process.platform === "win32" ? undefined : path, signal, stdoutBytes: VERSION_OUTPUT_BYTES });

/** `env`: variables set over this server's own; `cwd`: where it runs, else this server's folder; `stdin`: its whole input, else none. */
export async function captureAgentCommand(executable: string, args: readonly string[], { timeoutMs, path, signal, stdoutBytes, env: extra, cwd, stdin }: {
  timeoutMs: number;
  path?: string | undefined;
  signal?: AbortSignal | undefined;
  stdoutBytes: number;
  env?: Record<string, string> | undefined;
  cwd?: string | undefined;
  stdin?: string | undefined;
}): Promise<VersionRun> {
  if (signal?.aborted) return { stdout: "", stderr: "", exitCode: null, timedOut: false };
  const { cmd, windowsVerbatimArguments } = versionSpawn(executable, args);
  const env = path === undefined && extra === undefined ? undefined : { ...process.env, ...(path === undefined ? {} : { PATH: path }), ...extra };
  const child = Bun.spawn(cmd, { stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe", detached: process.platform !== "win32", windowsVerbatimArguments, windowsHide: true, env, ...(cwd === undefined ? {} : { cwd }) });
  let timedOut = false;
  let stopReading!: () => void;
  const stop = new Promise<void>((resolve) => { stopReading = resolve; });
  const abort = () => { killTree(child.pid); stopReading(); };
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => { timedOut = true; killTree(child.pid); stopReading(); }, timeoutMs);
  // a flag that answered and exited may have left a child holding its output: what it printed is
  // read for a moment more, then the reading stops, and the child is ended below
  let grace: ReturnType<typeof setTimeout> | undefined;
  const exited = child.exited.then((code) => { if (!signal?.aborted) grace = setTimeout(stopReading, EXIT_GRACE_MS); return code; });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([readBounded(child.stdout, stop, stdoutBytes), readBounded(child.stderr, stop, VERSION_OUTPUT_BYTES), Promise.race([exited, stop.then(() => null)])]);
    return { stdout, stderr, exitCode, timedOut };
  } finally {
    signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
    clearTimeout(grace);
    if (!timedOut && process.platform !== "win32") killTree(child.pid);
  }
}

interface Kept {
  fingerprint: string;
  version: string | null;
  error: AgentInstallState["version_error"];
  retryAt: number | null;
}

/**
 * The executable file as it is now: which file (device and inode) and when it last changed. A file
 * renamed over it is another inode, and its ctime moves even when its size and mtime were copied.
 */
const fingerprintOf = (executable: string): string | null => {
  try {
    const stat = statSync(executable, { bigint: true });
    return stat.isFile() ? [executable, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("\0") : null;
  } catch {
    return null;
  }
};

export class AgentDetector {
  readonly #locate: Locate;
  readonly #run: RunVersion;
  readonly #timeoutMs: number;
  readonly #kept = new Map<string, Kept>();
  readonly #running = new Map<string, Promise<Kept>>();
  #active = 0;
  readonly #waiting: (() => void)[] = [];
  readonly #lifetime = new AbortController();

  readonly #now: () => number;
  readonly #home: string;
  readonly #env: Record<string, string | undefined>;

  constructor(options: { locate: Locate; run?: RunVersion; timeoutMs?: number; now?: () => number; home?: string; env?: Record<string, string | undefined> }) {
    this.#locate = options.locate;
    this.#run = options.run ?? runVersion;
    this.#timeoutMs = options.timeoutMs ?? VERSION_TIMEOUT_MS;
    this.#now = options.now ?? Date.now;
    this.#home = options.home ?? homedir();
    this.#env = options.env ?? process.env;
  }

  close(): void {
    this.#lifetime.abort();
    for (const resolve of this.#waiting.splice(0)) resolve();
  }

  #inInstallDirs(binary: string, dirs: readonly string[], platform: CatalogPlatform): string | null {
    const names = platform === "windows" ? [`${binary}.exe`, `${binary}.cmd`, binary] : [binary];
    for (const dir of dirs) {
      const variable = /^%([A-Z_]+)%\//.exec(dir);
      const base = dir.startsWith("~/") ? join(this.#home, dir.slice(2)) : variable !== null ? (this.#env[variable[1]!] ? join(this.#env[variable[1]!]!, dir.slice(variable[0].length)) : null) : null;
      if (base === null) continue;
      for (const name of names) if (isExecutableFile(join(base, name))) return join(base, name);
    }
    return null;
  }

  async #slot<T>(work: () => Promise<T>): Promise<T> {
    if (!this.#lifetime.signal.aborted && this.#active >= PARALLEL_RUNS) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    this.#active++;
    try {
      return await work();
    } finally {
      this.#active--;
      this.#waiting.shift()?.();
    }
  }

  async #version(executable: string, fingerprint: string, args: readonly string[], timeoutMs: number, path: string): Promise<Kept> {
    const kept = this.#kept.get(executable);
    if (kept?.fingerprint === fingerprint && (kept.retryAt === null || this.#now() < kept.retryAt)) return kept;
    const running = this.#running.get(fingerprint);
    if (running) return running;
    const read = this.#slot(async (): Promise<Kept> => {
      try {
        if (this.#lifetime.signal.aborted) return { fingerprint, version: null, error: "failed", retryAt: null };
        const run = await this.#run(executable, args, timeoutMs, path, this.#lifetime.signal);
        if (run.timedOut) return { fingerprint, version: null, error: "timeout", retryAt: this.#now() + TIMEOUT_KEPT_MS };
        // a flag that failed proves the agent does not run: its error (a wrapper's missing target,
        // with Node's version in the path) is never read for a version. A failure is asked again
        // after a while: a wrapper's target can be repaired while the wrapper stays the same file.
        if (run.exitCode !== 0) return { fingerprint, version: null, error: "failed", retryAt: this.#now() + TIMEOUT_KEPT_MS };
        const version = parseVersion(run.stdout);
        return { fingerprint, version, error: version === null ? "unreadable" : null, retryAt: null };
      } catch {
        return { fingerprint, version: null, error: "failed", retryAt: this.#now() + TIMEOUT_KEPT_MS };
      }
    }).then((result) => {
      this.#kept.set(executable, result);
      return result;
    }).finally(() => this.#running.delete(fingerprint));
    this.#running.set(fingerprint, read);
    return read;
  }

  onPath(binary: string, checkProfile = true): Promise<string | null> {
    return this.#locate(binary, checkProfile);
  }

  inInstallFolder(binary: string, dirs: readonly string[], platform: CatalogPlatform): string | null {
    return this.#inInstallDirs(binary, dirs, platform);
  }

  refreshPath(interactive = true): Promise<void> {
    return this.#locate.refresh?.(interactive) ?? Promise.resolve();
  }

  pathProblem(): string | null {
    return this.#locate.problem?.() ?? null;
  }

  async executable(binary: string, dirs: readonly string[], platform: CatalogPlatform | null, checkProfile = true): Promise<string | null> {
    return (await this.#locate(binary, checkProfile)) ?? (platform === null ? null : this.#inInstallDirs(binary, dirs, platform));
  }

  /**
   * The file `binary` was found as when that is the one its alias names (catalogLocator): a pane's shell expands an
   * alias only from a name typed as it is, so a start that quotes the name must run this file instead.
   */
  async aliasTarget(binary: string): Promise<string | null> {
    const found = await this.#locate(binary);
    return found !== null && found === this.#locate.alias?.(binary) ? found : null;
  }

  commandPath(executable: string): string {
    // The agent's own folder first (npm's global folder holds its node), then the PATH it was found on.
    return [dirname(executable), this.#locate.searchPath?.() ?? process.env["PATH"] ?? ""].filter((part) => part !== "").join(delimiter);
  }

  /**
   * Where another program has the binary's name (detect.unreliable_on), nothing is looked up or run;
   * while a program it needs (detect.needs) is missing, it is not installed and nothing is run either.
   */
  async state(entry: AgentCatalogEntry, platform: CatalogPlatform | null, checkProfile = true): Promise<AgentInstallState> {
    return (await this.probe(entry, platform, checkProfile)).state;
  }

  /** Keep the executable and its version together for launches; only the public state goes to the browser. */
  async probe(entry: AgentCatalogEntry, platform: CatalogPlatform | null, checkProfile = true): Promise<{ state: AgentInstallState; executable: string | null }> {
    const missing: AgentInstallState = { installed: false, binary: null, on_path: null, version: null, version_error: null, meets_min_version: null };
    if (platform !== null && entry.detect.unreliable_on?.[platform] !== undefined) {
      return { state: { ...missing, installed: null }, executable: null };
    }
    const dirs = platform === null ? [] : entry.detect.install_dirs?.[platform] ?? [];
    for (const needed of entry.detect.needs ?? []) if ((await this.executable(needed, dirs, platform, checkProfile)) === null) return { state: missing, executable: null };
    for (const binary of entry.detect.binaries) {
      const onPath = await this.#locate(binary, checkProfile);
      const executable = onPath ?? (platform === null ? null : this.#inInstallDirs(binary, entry.detect.install_dirs?.[platform] ?? [], platform));
      if (executable === null) continue;
      const fingerprint = fingerprintOf(executable);
      if (fingerprint === null) continue;
      const { version, error } = await this.#version(executable, fingerprint, entry.detect.version_args, entry.detect.version_timeout_ms ?? this.#timeoutMs, this.commandPath(executable));
      const authMode = entry.id === "agy" ? await antigravityAuthMode(this.#home, this.#env["ANTIGRAVITY_APP_DATA_DIR"]) : undefined;
      return { executable, state: {
        installed: true,
        binary,
        on_path: onPath !== null,
        version,
        version_error: error,
        meets_min_version: entry.min_version === null || version === null ? null : meetsMinVersion(version, entry.min_version.version),
        ...(authMode === undefined ? {} : { auth_mode: authMode }),
      } };
    }
    return { state: missing, executable: null };
  }
}
