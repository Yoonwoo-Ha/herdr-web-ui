import { remember } from "../platform/remember.ts";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { paneSessionKey } from "../../../packages/protocol/live-session.ts";
import type { HerdrPane, SlashCommand } from "../../../packages/protocol/protocol.ts";
import { FileBusyError, fileTask, type FileOperation } from "../platform/file-pool.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import type { ProcessRoots } from "../skills/index.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";

const paneCatalogs = new Map<string, { identity: string; agent: string | null; commands: SlashCommand[] }>();
const catalogIdentity = (pane: HerdrPane): string => JSON.stringify([paneSessionKey(pane), pane.foreground_cwd ?? pane.cwd]);

export function rememberPaneCommands(pane: HerdrPane, agent: string | null, commands: SlashCommand[]): void {
  remember(paneCatalogs, pane.pane_id, { identity: catalogIdentity(pane), agent, commands }, 128);
}

export function cachedPaneCommands(pane: HerdrPane): { agent: string | null; commands: SlashCommand[] } | undefined {
  const cached = paneCatalogs.get(pane.pane_id);
  return cached?.identity === catalogIdentity(pane) ? cached : undefined;
}

/**
 * How long one request waits for its scan, counted from when the request arrived (its herdr lookups
 * included), before it is answered 503: under the minute a signed-in API request may go without a
 * byte before Bun closes it (`index.ts`), with room for what the route does after the scan.
 */
export const COMMANDS_WAIT_MS = 45_000;
export const UNCLAIMED_SCAN_MS = 35_000;
export const COMMANDS_CACHE_TTL_MS = 15_000;
/** How long a scan waits for the stamp of its folders before it starts without one. */
const COMMANDS_STAMP_WAIT_MS = 2_000;
const COMMANDS_CACHE_MAX = 64;
const COMMANDS_WATCH_MAX = 64;
let waitMs = COMMANDS_WAIT_MS;
let stampWaitMs = COMMANDS_STAMP_WAIT_MS;
let cacheTtlMs = COMMANDS_CACHE_TTL_MS;

export function setCommandsWait(ms = COMMANDS_WAIT_MS, stampMs = COMMANDS_STAMP_WAIT_MS): void {
  waitMs = ms;
  stampWaitMs = stampMs;
}

export function setCommandsCacheTtl(ms = COMMANDS_CACHE_TTL_MS): void {
  cacheTtlMs = ms;
}

interface CachedScan {
  commands: SlashCommand[];
  expiresAt: number;
  paths: string[];
  stamp: string;
}

const commandCache = new Map<string, CachedScan>();

export function clearCommandsCache(): void {
  commandCache.clear();
}

function envValue(environ: readonly string[] | null | undefined, serverEnv: Record<string, string | undefined>, name: string): string | undefined {
  if (environ) {
    const prefix = `${name}=`;
    for (const entry of environ) if (entry.startsWith(prefix)) return entry.slice(prefix.length) || undefined;
  }
  const found = serverEnv[name];
  return found && found.length > 0 ? found : undefined;
}

function ancestorDirs(cwd: string | null, home: string): string[] {
  if (!cwd) return [];
  const dirs: string[] = [];
  let current = resolve(cwd);
  const stop = resolve(home);
  for (let depth = 0; depth < 6; depth++) {
    dirs.push(current);
    if (current === stop) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function baseWatchPaths(agent: string, cwd: string | null, home: string, roots: ProcessRoots, serverEnv: Record<string, string | undefined>): string[] {
  const paths = new Set<string>();
  const add = (p: string | null | undefined) => { if (p) paths.add(p); };
  add(join(home, ".agents", "skills"));
  if (roots.agentDir) {
    add(join(roots.agentDir, "skills"));
    add(join(roots.agentDir, "prompts"));
  }
  if (roots.pluginDir) {
    add(join(roots.pluginDir, "skills"));
    add(join(roots.pluginDir, "commands"));
  }
  if (agent === "claude") {
    const dir = envValue(roots.environ, serverEnv, "CLAUDE_CONFIG_DIR") ?? join(home, ".claude");
    add(join(dir, "skills"));
    add(join(dir, "commands"));
    add(join(dir, "settings.json"));
    add(join(dir, "plugins", "installed_plugins.json"));
    for (const anc of ancestorDirs(cwd, home)) {
      add(join(anc, ".claude", "skills"));
      add(join(anc, ".claude", "commands"));
      add(join(anc, ".claude", "settings.json"));
      add(join(anc, ".agents", "skills"));
    }
  } else if (agent === "codex") {
    const dir = envValue(roots.environ, serverEnv, "CODEX_HOME") ?? join(home, ".codex");
    add(join(dir, "skills"));
    add(join(dir, "prompts"));
    for (const anc of ancestorDirs(cwd, home)) {
      add(join(anc, ".codex", "skills"));
      add(join(anc, ".agents", "skills"));
    }
  } else if (agent === "hermes") {
    const dir = envValue(roots.environ, serverEnv, "HERMES_HOME") ?? join(home, ".hermes");
    add(join(dir, "skills"));
    add(join(dir, "config.yaml"));
    add(join(dir, "skill-bundles"));
    const bundles = envValue(roots.environ, serverEnv, "HERMES_BUNDLES_DIR");
    if (bundles) add(bundles);
    if (cwd) {
      add(join(cwd, ".hermes", "skills"));
      add(join(cwd, ".agents", "skills"));
    }
  } else if (agent === "omo") {
    add(join(home, ".omo", "agent", "skills"));
  } else if (agent === "pi") {
    const dir = envValue(roots.environ, serverEnv, "PI_CODING_AGENT_DIR") ?? join(home, ".pi", "agent");
    add(join(dir, "skills"));
    add(join(dir, "prompts"));
    add(join(dir, "settings.json"));
  } else if (agent === "omp") {
    const dir = roots.agentDir ?? envValue(roots.environ, serverEnv, "OMP_CODING_AGENT_DIR") ?? join(home, ".omp", "agent");
    add(join(dir, "skills"));
    add(join(dir, "prompts"));
  } else if (agent === "cmd") {
    add(join(home, ".commandcode", "skills"));
    add(join(home, ".commandcode", "commands"));
    add(join(home, ".commandcode", "settings.json"));
    if (cwd) {
      add(join(cwd, ".commandcode", "skills"));
      add(join(cwd, ".commandcode", "commands"));
      add(join(cwd, ".commandcode", "settings.json"));
    }
  } else {
    add(join(home, `.${agent}`, "skills"));
    if (cwd) {
      add(join(cwd, `.${agent}`, "skills"));
      add(join(cwd, ".agents", "skills"));
    }
  }
  return [...paths].slice(0, COMMANDS_WATCH_MAX);
}

function fullWatchPaths(base: readonly string[], commands: readonly SlashCommand[]): string[] {
  const paths = new Set<string>(base);
  for (const command of commands) {
    if (paths.size >= COMMANDS_WATCH_MAX) break;
    if (command.id && isAbsolute(command.id)) {
      paths.add(command.id);
      if (paths.size < COMMANDS_WATCH_MAX) paths.add(dirname(command.id));
    }
  }
  return [...paths];
}

async function stampPaths(paths: readonly string[]): Promise<string> {
  const parts = await Promise.all(paths.map(async (path) => {
    try {
      const s = await stat(path, { bigint: true });
      return `${s.dev}:${s.ino}:${s.nlink}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    } catch {
      return "missing";
    }
  }));
  return parts.join("\0");
}

function storeCommandCache(key: string, entry: CachedScan): void {
  remember(commandCache, key, entry, COMMANDS_CACHE_MAX);
}

interface Scan { result: Promise<SlashCommand[]>; waiters: number; running: boolean; abort: AbortController }
const scans = new Map<string, Scan>();
const unclaimed = new Map<string, { commands: SlashCommand[]; size: number; timer: ReturnType<typeof setTimeout> }>();
const UNCLAIMED_LIMITS = { entries: 16, chars: 8 * 1024 * 1024 };
let unclaimedLimits = UNCLAIMED_LIMITS;
let unclaimedChars = 0;

export function setUnclaimedLimits(limits: Partial<typeof UNCLAIMED_LIMITS> = {}): void {
  unclaimedLimits = { ...UNCLAIMED_LIMITS, ...limits };
  for (const key of [...unclaimed.keys()]) dropUnclaimed(key);
}

function dropUnclaimed(key: string): SlashCommand[] | undefined {
  const kept = unclaimed.get(key);
  if (kept === undefined) return undefined;
  unclaimed.delete(key);
  clearTimeout(kept.timer);
  unclaimedChars -= kept.size;
  return kept.commands;
}

function keepUnclaimed(key: string, commands: SlashCommand[]): void {
  dropUnclaimed(key);
  const size = commands.reduce((sum, command) => sum + JSON.stringify(command).length, 0);
  if (size > unclaimedLimits.chars) return;
  while (unclaimed.size > 0 && (unclaimed.size >= unclaimedLimits.entries || unclaimedChars + size > unclaimedLimits.chars)) dropUnclaimed(unclaimed.keys().next().value!);
  const timer = setTimeout(() => { if (unclaimed.get(key)?.timer === timer) dropUnclaimed(key); }, UNCLAIMED_SCAN_MS);
  timer.unref?.();
  unclaimed.set(key, { commands, size, timer });
  unclaimedChars += size;
}

export async function commandScansSettled(): Promise<void> {
  await Promise.allSettled([...scans.values()].map((scan) => scan.result));
}

/**
 * The commands `agent` offers in `cwd`: its skill and command folders scanned (`paneCommands`,
 * #2254), each a call to a disk that may be slow. `home` and `serverEnv` are the server's own, as a
 * thread does not see what the server's environment became after the process started.
 */
export type CommandsOperation = FileOperation<"commands", { readonly agent: string; readonly cwd: string | null; readonly home: string; readonly roots: ProcessRoots; readonly version: string | null | undefined; readonly serverEnv: Record<string, string | undefined> }, SlashCommand[]>;

/**
 * `paneCommands` run on a file thread (`file-pool.ts`), never on the server's: the scan reads every
 * skill and command folder the agent would, synchronously, and a folder on a slow mount (9p, a
 * network share) took 10-27 s there, stalling every terminal and request with it (#2254).
 *
 * A request waits for its scan until `COMMANDS_WAIT_MS` after it `began`, or until `signal` aborts,
 * and is then refused with `FileBusyError` (503). A scan a thread runs goes on: a request for the
 * same scan made meanwhile (the menu asks again after a failed read) waits for it rather than
 * starting another, and if it finishes after everyone waiting gave up, the next request for it
 * takes that answer (within `UNCLAIMED_SCAN_MS`), so a scan slower than one request's wait still
 * answers. A scan still waiting for a thread, or for its folders' stamp, when its last request leaves
 * is dropped, so it holds no waiting place. An answer a request received is not kept: the next
 * request scans again, and sees a skill added since. An agent with no scan answers at once, without
 * a thread.
 */
export function scanPaneCommands(agent: string | null | undefined, cwd: string | null | undefined, process: ProcessRoots = {}, version?: string | null, signal?: AbortSignal, began = performance.now()): Promise<SlashCommand[]> {
  if (!agent || !agentDriver(agent).source) return Promise.resolve([]);
  if (signal?.aborted) return Promise.reject(new FileBusyError("the request was cancelled"));
  const roots: ProcessRoots = { agentDir: process.agentDir ?? null, pluginDir: process.pluginDir ?? null, environ: process.environ ?? null };
  const task: CommandsOperation["request"] = { op: "commands", agent, cwd: cwd ?? null, home: userHome(), roots, version: version ?? null, serverEnv: { ...globalThis.process.env } };
  const key = JSON.stringify(task);
  const kept = dropUnclaimed(key);
  if (kept !== undefined) return Promise.resolve(kept);
  const cached = cacheTtlMs > 0 ? commandCache.get(key) : undefined;
  if (cached !== undefined) {
    if (Date.now() < cached.expiresAt) {
      const remaining = Math.max(0, COMMANDS_WAIT_MS - (performance.now() - began));
      const raced = new Promise<string>((resolve, reject) => {
        if (signal?.aborted) { reject(new FileBusyError("the request was cancelled")); return; }
        let done = false;
        const finish = (run: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          run();
        };
        const onAbort = () => finish(() => reject(new FileBusyError("the request was cancelled")));
        const timer = setTimeout(() => finish(() => reject(new FileBusyError("reading the commands took too long"))), remaining);
        signal?.addEventListener("abort", onAbort, { once: true });
        void stampPaths(cached.paths).then(
          (stamp) => finish(() => resolve(stamp)),
          (error) => finish(() => reject(error)),
        );
      });
      return raced.then((currentStamp) => {
        if (signal?.aborted) throw new FileBusyError("the request was cancelled");
        if (currentStamp === cached.stamp) {
          storeCommandCache(key, cached);
          return cached.commands;
        }
        commandCache.delete(key);
        return runCommandScan(key, task, signal, began);
      });
    }
    commandCache.delete(key);
  }
  return runCommandScan(key, task, signal, began);
}

/** The stamp of `paths`, or null when they cannot be stamped within `stampWaitMs`. */
async function stampInTime(paths: readonly string[]): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), stampWaitMs); });
  try { return await Promise.race([stampPaths(paths), late]); }
  catch { return null; }
  finally { clearTimeout(timer); }
}

function runCommandScan(key: string, task: CommandsOperation["request"], signal: AbortSignal | undefined, began: number): Promise<SlashCommand[]> {
  let scan = scans.get(key);
  if (scan === undefined) {
    const abort = new AbortController();
    const started: Scan = { result: Promise.resolve([]), waiters: 0, running: false, abort };
    const watchBase = cacheTtlMs > 0 ? baseWatchPaths(task.agent, task.cwd, task.home, task.roots, task.serverEnv) : null;
    const beforeStamp = watchBase !== null ? stampInTime(watchBase) : null;
    const scanned = () => fileTask(task, abort.signal, () => { started.running = true; });
    // The scan starts only once the folders are stamped: a skill added after the scan read its folder and before a stamp
    // taken beside it would be in both stamps, and the list without it kept as current for the cache's whole time.
    // A folder that never answers must not hold up the scan: it then starts without a stamp, and its list is not kept.
    started.result = beforeStamp === null ? scanned() : beforeStamp.then(() => {
      if (abort.signal.aborted) throw new FileBusyError("the request was cancelled");
      return scanned();
    });
    started.result.then((commands) => {
      if (scans.get(key) === started) scans.delete(key);
      if (started.waiters === 0) {
        keepUnclaimed(key, commands);
      } else if (watchBase !== null && beforeStamp !== null && cacheTtlMs > 0) {
        void beforeStamp.then(async (before) => {
          if (before === null || before !== await stampPaths(watchBase)) return;
          const allPaths = fullWatchPaths(watchBase, commands);
          const fullStamp = allPaths.length === watchBase.length ? before : await stampPaths(allPaths);
          storeCommandCache(key, { commands, expiresAt: Date.now() + cacheTtlMs, paths: allPaths, stamp: fullStamp });
        }).catch(() => {});
      }
    }, () => { if (scans.get(key) === started) scans.delete(key); });
    scans.set(key, started);
    scan = started;
  }
  const joined = scan;
  joined.waiters += 1;
  return new Promise<SlashCommand[]>((done, fail) => {
    let waiting = true;
    const leave = (): boolean => {
      if (!waiting) return false;
      waiting = false;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      joined.waiters -= 1;
      if (joined.waiters === 0 && !joined.running) {
        if (scans.get(key) === joined) scans.delete(key);
        joined.abort.abort();
      }
      return true;
    };
    const timer = setTimeout(() => { if (leave()) fail(new FileBusyError("the skill folders did not answer in time")); }, Math.max(0, began + waitMs - performance.now()));
    const cancel = () => { if (leave()) fail(new FileBusyError("the request was cancelled")); };
    signal?.addEventListener("abort", cancel, { once: true });
    joined.result.then((commands) => { if (leave()) done(commands); }, (error: unknown) => { if (leave()) fail(error); });
  });
}

declare module "../platform/file-pool.ts" {
  interface FileOperations {
    "commands": CommandsOperation;
  }
}
