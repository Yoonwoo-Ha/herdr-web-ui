/** Where a Codex keeps its store (CODEX_HOME), and the store's database opened read-only. */
import { remember } from "../../platform/remember.ts";
import { constants as sqliteConstants, Database } from "bun:sqlite";
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import nodePath, { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { linuxChildren } from "../../platform/foreground-job.ts";
import { processStartIdentity } from "../../platform/process-start.ts";
import { windowsFileUsers } from "../../platform/windows-restart-manager.ts";
import { envEntry, psEnvironmentLine, readLinuxEnviron } from "../../platform/process-env.ts";
import { codexAppServerSocket, codexConversationMode } from "../../herdr-core/codex-executable.ts";
import { record, string } from "./codex-transcript-parser.ts";
import { linuxLockKey, windowsHolderBirth, WRITER_LOCK } from "./codex-held-threads.ts";
import { rolloutMetaLine, codexRolloutPath } from "./codex-rollout-paths.ts";

export function defaultCodexHome(login?: Record<string, string> | null): string {
  const named = login?.["CODEX_HOME"] ?? process.env["CODEX_HOME"];
  return named || join(login?.["HOME"] ?? homedir(), ".codex");
}

export class CodexStoreChanged extends Error {}

/**
 * Codex's store (state_5.sqlite), read-only and never written. With a side file beside it (-wal, -shm or
 * -journal) a Codex holds it, and it opens read-only as before. Without one, a WAL-mode store may not open
 * read-only at all (macOS's SQLite will not make the -shm it asks for, #2444), but every row is in the file
 * then: it opens immutable, so SQLite reads it without side files or locks. Such a read holds only while no
 * Codex writes: `settled`, called after the last query and before anything read is used, throws
 * CodexStoreChanged when the file changed (its identity, size, modification or change time) or a side file
 * appeared, and the caller falls back. Coarse timestamps can hide a same-size rewrite within one tick: the
 * limit, as for the session stores (apps/host/panes/session-history.ts).
 */
export function openCodexStore(home: string): { db: Database; immutable: boolean; settled: () => void } {
  const named = join(home, "state_5.sqlite");
  // the store itself, links resolved: its side files lie beside it, not beside a link to it, and it is
  // opened by that path. One that will not resolve is opened read-only by its name, as before (never immutable)
  let store: string;
  try { store = realpathSync(named); } catch { return { db: new Database(named, { readonly: true, create: false }), immutable: false, settled: () => {} }; }
  const before = statSync(store, { bigint: true });
  // still the store read: a link re-pointed since it was resolved names another store now
  const same = () => {
    let now: string;
    try { now = realpathSync(named); } catch { return false; }
    const stat = statSync(now, { bigint: true, throwIfNoEntry: false });
    return now === store && stat !== undefined && stat.dev === before.dev && stat.ino === before.ino;
  };
  const held = () => ["-wal", "-shm", "-journal"].some((suffix) => existsSync(store + suffix));
  if (held()) {
    return {
      db: new Database(store, { readonly: true, create: false }),
      immutable: false,
      settled: () => { if (!same()) throw new CodexStoreChanged("Codex's store was moved while it was read"); },
    };
  }
  const db = new Database(`${pathToFileURL(store).href}?immutable=1`, sqliteConstants.SQLITE_OPEN_READONLY | sqliteConstants.SQLITE_OPEN_URI);
  return {
    db,
    immutable: true,
    settled: () => {
      const now = statSync(store, { bigint: true, throwIfNoEntry: false });
      if (now === undefined || !same() || held() || now.size !== before.size
        || now.mtimeNs !== before.mtimeNs || now.ctimeNs !== before.ctimeNs) throw new CodexStoreChanged("Codex's store changed while it was read");
    },
  };
}

export const storeUnchanged = (opened: ReturnType<typeof openCodexStore> | undefined): boolean => {
  if (opened?.immutable !== true) return true;
  try { opened.settled(); return true; } catch { return false; }
};

const processHomes = new Map<string, { home: string | null; at: number }>();
/**
 * A visible chat reads its conversation up to every 2 s while the transcript changes, the
 * conversation monitor re-resolves its file every 5 s, and macOS reads the environment with
 * a `ps` spawn. Reuse the answer only for the same process and arguments.
 */
const PROCESS_HOME_TTL_MS = 30_000;

export async function processCodexHome(pid: number, argv: readonly string[] = []): Promise<string | null> {
  const born = processStartIdentity(pid);
  const key = `${pid}\0${born}\0${argv.join("\0")}`;
  const known = born === null ? undefined : processHomes.get(key);
  if (known && Date.now() - known.at < PROCESS_HOME_TTL_MS) return known.home ?? openProcessCodexHome(pid);
  const home = await readProcessCodexHome(pid);
  remember(processHomes, key, { home, at: Date.now() }, 256);
  return home ?? openProcessCodexHome(pid);
}

type ProcessStore = { home: string; lockHolderBirth?: number };

/** Codex 0.177 on hc hides its environment. Only its own lock on a candidate database proves that store. */
export async function paneProcessStore({ pid, argv }: { pid: number; argv?: readonly string[] }, fallback: string | null): Promise<ProcessStore | null> {
  if (process.platform === "linux" && codexConversationMode(argv) === "local") {
    try { closeSync(openSync(`/proc/${pid}/environ`, "r")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EACCES") return fallback === null ? null : lockedStore(pid, fallback);
    }
  }
  const home = (await processCodexHome(pid, argv)) ?? fallback;
  return home === null ? null : { home };
}

// A later TUI can share the first TUI's daemon. Its own database lock must still match the file at this path.
const recentStores = new Map<string, string>();

async function lockedStore(pid: number, fallback: string): Promise<ProcessStore | null> {
  const born = processStartIdentity(pid);
  if (born === null) return null;
  try {
    const homes = new Set([fallback]);
    for (const child of await linuxChildren(pid)) {
      const argv = readFileSync(`/proc/${child}/cmdline`, "utf8").split("\0");
      if (codexAppServerSocket(argv) === null) continue;
      const home = await certainProcessCodexHome(child, argv);
      if (home !== null) homes.add(home);
    }
    const locks = new Set<string>();
    for (const line of readFileSync("/proc/locks", "utf8").split("\n")) {
      const held = /^\d+:\s+POSIX\s+\S+\s+(?:READ|WRITE)\s+(\d+)\s+([0-9a-f]+):([0-9a-f]+):(\d+)\s/.exec(line);
      if (held && Number(held[1]) === pid) locks.add(`${BigInt(`0x${held[2]}`)}:${BigInt(`0x${held[3]}`)}:${held[4]}`);
    }
    for (const lock of locks) {
      const known = recentStores.get(lock);
      if (known) homes.add(known);
    }
    const matches = new Map<string, { home: string; lock: string }>();
    for (const home of homes) {
      const file = statSync(join(home, "state_5.sqlite"), { bigint: true, throwIfNoEntry: false });
      if (!file) continue;
      const lock = linuxLockKey(file);
      if (locks.has(lock)) matches.set(realpathSync(home), { home, lock });
    }
    if (matches.size !== 1 || processStartIdentity(pid) !== born) return null;
    const { home, lock } = matches.values().next().value!;
    recentStores.set(lock, home);
    if (recentStores.size > 64) recentStores.delete(recentStores.keys().next().value!);
    return { home, lockHolderBirth: born };
  } catch { return null; }
}

const windowsHomes = new Set<string>();

/**
 * `home` when this process runs on it, on Windows, where no other process's environment can be read: it holds that
 * home's database or, as a client of the shared daemon, its own lock in `tmp/arg0-windows`. A process never changes its home.
 */
export function windowsCodexHome(pid: number, birth: number, home: string): string | null {
  const key = `${pid}:${birth}:${home}`;
  if (windowsHomes.has(key)) return home;
  const launches = join(home, "tmp", "arg0-windows");
  let locks: string[] = [];
  try { locks = readdirSync(launches).map((name) => join(launches, name, ".lock")).filter((path) => existsSync(path)); } catch {}
  if (!windowsFileUsers([join(home, "state_5.sqlite"), ...locks])?.some((user) => user.pid === pid && windowsHolderBirth(user.started) === birth)) return null;
  windowsHomes.add(key);
  if (windowsHomes.size > 64) windowsHomes.delete(windowsHomes.values().next().value!);
  return home;
}

/**
 * local patch 15: the home a Codex process runs with, told by the folder Codex makes for each process in its own
 * CODEX_HOME and locks for the process's whole life (codex-rs arg0: `tmp/arg0-linux/codex-arg0*\/.lock`). A Codex 0.177
 * TUI on a shared daemon hides its environment and may hold no lock on the store's database; this one it holds while
 * it runs. The one home among `candidates` whose folder holds a write flock of this pid, as given; null for none or more.
 * No step below the home may be a link (`tmp`, `arg0-linux`, the process's folder, `.lock`): a link leads into another
 * home's folder, so a home linked into another is never told by it. The folder and the lock must be the same once read.
 */
export function arg0LockedHome(pid: number, candidates: readonly string[]): string | null {
  if (process.platform !== "linux") return null;
  try {
    const held = new Set<string>();
    for (const line of readFileSync("/proc/locks", "utf8").split("\n")) {
      const lock = /^\d+:\s+FLOCK\s+\S+\s+WRITE\s+(\d+)\s+([0-9a-f]+):([0-9a-f]+):(\d+)\s/.exec(line);
      if (lock && Number(lock[1]) === pid) held.add(`${BigInt(`0x${lock[2]}`)}:${BigInt(`0x${lock[3]}`)}:${lock[4]}`);
    }
    if (held.size === 0) return null;
    const folderOf = (base: string): { path: string; identity: string } | null => {
      let path = base;
      for (const part of ["tmp", "arg0-linux"]) {
        path = join(path, part);
        if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return null;
      }
      const folder = statSync(path, { bigint: true });
      return { path, identity: `${folder.dev}:${folder.ino}` };
    };
    const lockOf = (folder: string, name: string): string | null => {
      if (!name.startsWith("codex-arg0") || !lstatSync(join(folder, name), { throwIfNoEntry: false })?.isDirectory()) return null;
      const file = lstatSync(join(folder, name, ".lock"), { bigint: true, throwIfNoEntry: false });
      return file?.isFile() && file.nlink === 1n ? linuxLockKey(file) : null;
    };
    const matches = new Map<string, { home: string; identity: string; name: string; key: string }>();
    for (const home of candidates) {
      let base: string;
      try { base = realpathSync(home); } catch { continue; }
      const folder = folderOf(base);
      if (folder === null) continue;
      for (const name of readdirSync(folder.path)) {
        const key = lockOf(folder.path, name);
        if (key !== null && held.has(key) && !matches.has(base)) matches.set(base, { home, identity: folder.identity, name, key });
      }
    }
    if (matches.size !== 1) return null;
    const [base, { home, identity, name, key }] = matches.entries().next().value!;
    const folder = realpathSync(home) === base ? folderOf(base) : null;
    return folder?.identity === identity && lockOf(folder.path, name) === key ? home : null;
  } catch { return null; }
}

function openProcessCodexHome(pid: number): string | null {
  if (process.platform !== "linux") return null;
  try {
    const named = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").find((entry) => entry.startsWith("CODEX_HOME="))?.slice(11);
    if (named) return null;
    const directory = `/proc/${pid}/fd`;
    const descriptors = readdirSync(directory);
    if (descriptors.length > 512) return null;
    const paths: string[] = [];
    const locks: { path: string; id: string }[] = [];
    for (const fd of descriptors) {
      const link = `${directory}/${fd}`;
      let path: string;
      let held;
      try {
        path = readlinkSync(link);
        held = statSync(link, { bigint: true });
      } catch { continue; } // A descriptor may close while enumerating it.
      const lockId = nodePath.basename(nodePath.dirname(path)) === "thread-writer-locks"
        ? WRITER_LOCK.exec(nodePath.basename(path))?.[1] : undefined;
      if (!isAbsolute(path) || (nodePath.basename(path) !== "state_5.sqlite" && !path.endsWith(".jsonl") && !lockId)) continue;
      const current = statSync(path, { bigint: true });
      // A resumed Codex may close its database. Its matching exclusive writer lock
      // still proves ownership; merely having the lock file open does not.
      const ownsLock = lockId !== undefined && readFileSync(`/proc/${pid}/fdinfo/${fd}`, "utf8").split("\n")
        .some((line) => new RegExp(`^lock:\\s+\\d+: FLOCK\\s+ADVISORY\\s+WRITE\\s+${pid}\\s+[0-9a-fA-F]+:[0-9a-fA-F]+:${held.ino}\\s+0\\s+EOF\\s*$`).test(line));
      let stillHeld: boolean;
      try { stillHeld = readlinkSync(link) === path; } catch { continue; } // Closed while inspecting it.
      if (held.isFile() && held.dev === current.dev && held.ino === current.ino && stillHeld) {
        paths.push(path);
        if (ownsLock) locks.push({ path, id: lockId! });
      }
    }
    const homes = new Set<string>();
    for (const path of paths) {
      if (nodePath.basename(path) !== "state_5.sqlite") continue;
      const home = realpathSync(nodePath.dirname(path));
      if (paths.some((file) => file.endsWith(".jsonl") && codexRolloutPath(file, home) !== null)) homes.add(home);
    }
    for (const lock of locks) {
      const canonical = realpathSync(lock.path);
      const home = nodePath.dirname(nodePath.dirname(canonical));
      if (nodePath.basename(nodePath.dirname(canonical)) !== "thread-writer-locks"
        || nodePath.basename(canonical) !== `${lock.id}.lock`) continue;
      if (paths.some((file) => {
        if (!file.endsWith(".jsonl")) return false;
        const rollout = codexRolloutPath(file, home);
        return rollout !== null && string(record(rolloutMetaLine(rollout)?.payload).id).toLowerCase() === lock.id.toLowerCase();
      })) homes.add(home);
    }
    return homes.size === 1 ? [...homes][0]! : null;
  } catch { return null; }
}

async function readProcessCodexHome(pid: number): Promise<string | null> {
  let home: string | null = null;
  try {
    if (process.platform === "linux") {
      const entries = await readLinuxEnviron(pid);
      home = entries ? envEntry(entries, "CODEX_HOME") : null;
    } else if (process.platform === "darwin") {
      // the environment follows the arguments, space-separated: the last match is the
      // environment's, and its value runs to the next `NAME=` (a path may hold spaces).
      // ponytail: a value holding ` NAME=` is cut there, and with none in the environment an
      // argument spelled CODEX_HOME=/path would be taken. /proc on Linux has neither problem
      home = codexHomeInPsLine((await psEnvironmentLine(pid)) ?? "");
    }
  } catch { home = null; }
  return home !== null && (await isCodexHomeDir(home)) ? home : null;
}

/** local patch 15: where a Codex store keeps its threads' index, their writer locks and their histories */
const STORE_PARTS = ["state_5.sqlite", "thread-writer-locks", "sessions"] as const;

/**
 * local patch 15: what the store `home` names is on disk: the file each of its parts (STORE_PARTS) resolves to, links
 * followed, by device and inode. Two homes keep one store only when all three are the same files, as a home whose parts
 * link into another's (`codex --team` with its own CODEX_HOME and the plain store's history); one sharing some of them is
 * another store. Null where a part is missing or does not resolve: that store is not told this way.
 */
export function codexStoreIdentity(home: string): string | null {
  const parts: string[] = [];
  for (const part of STORE_PARTS) {
    try {
      const file = statSync(realpathSync(join(home, part)), { bigint: true });
      parts.push(`${file.dev}:${file.ino}`);
    } catch { return null; }
  }
  return parts.join("/");
}

/**
 * local patch 15: the stores of this user's running Codex app servers (a shared daemon, or one a launcher started beside
 * a TUI), each told by its own process (certainProcessCodexHome), as a real path; null for a server whose store cannot
 * be told. A Codex 0.177 TUI hides its own /proc, so which of them it talks to is not told; these are what may hold a
 * thread of some id. null where the process table is not read (not Linux, /proc not listed).
 */
export async function runningStoreServers(): Promise<{ pid: number; home: string | null }[] | null> {
  if (process.platform !== "linux") return null;
  let names: string[];
  try { names = readdirSync("/proc"); } catch { return null; }
  const uid = process.getuid?.();
  const servers: { pid: number; home: string | null }[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    let argv: string[];
    try {
      if (uid !== undefined && statSync(`/proc/${pid}`).uid !== uid) continue;
      argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    } catch { continue; }
    if (codexAppServerSocket(argv) === null) continue;
    const home = await certainProcessCodexHome(pid, argv).catch(() => null);
    let real: string | null = null;
    try { real = home === null ? null : realpathSync(home); } catch { /* a store not there: not told */ }
    servers.push({ pid, home: real });
  }
  return servers;
}

/**
 * The store a process's Codex writes to, only as far as its environment tells it for certain
 * (#1191): the CODEX_HOME directory it names, else .codex in the HOME it names, or null. Null
 * covers an environment that cannot be read (another user's process, a gone one, Windows), a
 * CODEX_HOME that is relative or no directory (Codex places one itself, while paneCodexHome falls
 * back to the default store for it), no HOME or a relative one, and on macOS a command line that
 * spells CODEX_HOME= or HOME= itself, which `ps -E` cannot tell from the environment. Never this
 * server's own home: the pane's Codex may run with another HOME.
 */
export async function certainProcessCodexHome(pid: number, argv: readonly string[]): Promise<string | null> {
  let named: string | null = null;
  let home: string | null = null;
  try {
    if (process.platform === "linux") {
      const environment = await readLinuxEnviron(pid);
      if (environment === null) return null;
      named = envEntry(environment, "CODEX_HOME") ?? "";
      home = envEntry(environment, "HOME");
    } else if (process.platform === "darwin" && !argv.some((word) => word.includes("HOME="))) {
      // ps draws another user's process without its environment, and then names no HOME either
      const line = await psEnvironmentLine(pid);
      if (line !== null) {
        named = codexHomeInPsLine(line) ?? "";
        home = [...line.matchAll(/(?:^|\s)HOME=(.*?)(?=\s+[A-Za-z_][A-Za-z0-9_]*=|\s*$)/g)].at(-1)?.[1] ?? null;
      }
    }
  } catch { return null; }
  if (named === null) return null;
  // Codex reads an empty CODEX_HOME as none, and then keeps its store in the HOME it runs with
  if (named === "") return home !== null && isAbsolute(home) ? join(home, ".codex") : null;
  return (await isCodexHomeDir(named)) ? named : null;
}

/** An absolute path to a directory that is there: `ps` cannot tell an argument from the environment, a store can be checked. */
async function isCodexHomeDir(home: string): Promise<boolean> {
  if (!isAbsolute(home)) return false;
  try { return (await stat(home)).isDirectory(); } catch { return false; }
}

/**
 * CODEX_HOME in one `ps -E -o command=` line: the environment follows the arguments,
 * space-separated, so the last assignment is taken and its value runs to the next `NAME=`
 * (a path may hold spaces). A value holding ` NAME=` is cut there; an argument spelled
 * `CODEX_HOME=/path` is taken when the environment has none, which the directory check above
 * narrows. /proc on Linux has neither problem.
 */
export function codexHomeInPsLine(text: string): string | null {
  return [...text.matchAll(/(?:^|\s)CODEX_HOME=(.*?)(?=\s+[A-Za-z_][A-Za-z0-9_]*=|\s*$)/g)].at(-1)?.[1] || null;
}

/**
 * Interactive threads only, where the store says (`source`): subagents (often with a NULL
 * agent_role) and `codex exec` runs share a TUI's cwd but are never its conversation.
 */
export function interactive(db: Database): string {
  return db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'source'").get() !== null
    ? " AND source IN ('cli', 'vscode')" : "";
}
