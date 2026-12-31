/**
 * The session a pane's one Claude process runs (claudeForegroundSession): the store its environment or its
 * PID record names (processClaudeConfigDir), that record's session (claudeProcessSession), for a
 * `claude attach` client the session of the job it opened (claudeAttachSession), and for one whose
 * conversation moved to a background job that job's session (claudeMovedSession).
 */

import { constants, type Dirent, lstatSync } from "node:fs";
import { type FileHandle, lstat, open, readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import nodePath, { basename, dirname, isAbsolute, join, normalize, type PlatformPath } from "node:path";
import { directoryKey, withoutVerbatimPrefix } from "../../platform/directory-key.ts";
import { darwinProcess } from "../../platform/darwin-process.ts";
import { statWords } from "../../platform/linux-process.ts";
import { type Held, heldWalkable, openHeldDirectory } from "../../platform/held-open.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { exitedUnreaped } from "../../platform/process-owner.ts";
import { processAlive, processStartIdentity, processStartUpperBoundAsync } from "../../platform/process-start.ts";
import { psEnvironmentLine } from "../../platform/process-env.ts";
import { type ProcessRow, windowsProcessStarted } from "../../platform/windows-processes.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { claudeAttachArgs, claudeFedByProgram, claudePrints, isClaudeCliScript, isNodeExecutable, JOB_ID, type ClaudeAttach } from "./claude-argv.ts";
import { type AttachedTerminals, type ClaudeMoved, type JobWorker, movedConversation, WallClock } from "./claude-shown-job.ts";

export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Claude's executable; a Windows one (backslashes or `.exe`) is matched without case, as Windows names files. */
export function isClaudeExecutable(text = ""): boolean {
  return /(?:^|[\\/])claude(?:\.exe)?$/.test(/\\|\.exe$/i.test(text) ? text.toLowerCase() : text);
}

export function isClaudeProcess(entry: { name?: string | undefined; argv0?: string | undefined; argv?: readonly string[] | undefined }): boolean {
  // macOS keeps the executable name "node" for npm installs; the process title is argv0.
  if (isClaudeExecutable(entry.name) || isClaudeExecutable(entry.argv0) || isClaudeExecutable(entry.argv?.[0])) return true;
  if (isNodeExecutable(entry.argv?.[0]) && isClaudeCliScript(entry.argv?.[1])) return true;
  // the native build runs under its version as the name and titles itself "Claude": both its
  // argv0 and its argv[0] say so, which one field alone does not prove
  return /^\d+\.\d+\.\d+$/.test(entry.name ?? "") && entry.argv0 === "Claude" && entry.argv?.[0] === "Claude";
}

/**
 * Of several Claudes in the job of one terminal, those that can have it: one that a hook or a script runs for its answer
 * alone (`claude -p`, the SDK) is in that job too, draws nothing there and reads no key (#3260). All, where each is one of these.
 */
export function claudesAtTerminal<Entry extends { argv?: readonly string[] | null | undefined }>(claudes: Entry[]): Entry[] {
  const own = claudes.length > 1 ? claudes.filter(({ argv }) => !claudePrints(argv) && !claudeFedByProgram(argv)) : [];
  return own.length > 0 ? own : claudes;
}

const PROJECT_DIR_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/**
 * The project folder a Claude process's environment (its `NAME=value` entries) names in place of its
 * cwd's: CLAUDE_CODE_PROJECT_DIR_NAME, taken as written, only beside a CLAUDE_CONFIG_DIR of the
 * process's own and only when Claude Code 2.1.336 would take it (1 to 64 of A-Z, a-z, 0-9, `_`
 * and `-`, no Windows device name). Null otherwise, or when the variable is set twice.
 */
export function claudeProjectDirName(entries: readonly string[]): string | null {
  const value = (name: string) => entries.filter((entry) => entry.startsWith(`${name}=`)).map((entry) => entry.slice(name.length + 1));
  const configs = value("CLAUDE_CONFIG_DIR");
  const names = value("CLAUDE_CODE_PROJECT_DIR_NAME");
  if (configs.length !== 1 || configs[0] === "" || names.length !== 1) return null;
  const name = names[0]!;
  return PROJECT_DIR_NAME.test(name) && !WINDOWS_DEVICE.test(name) ? name : null;
}

export function defaultClaudeConfigDir(home: string): string {
  return process.env["CLAUDE_CONFIG_DIR"] || join(home, ".claude");
}

/**
 * What a Claude process says of the store it writes: an exported CLAUDE_CONFIG_DIR (`dir` "" when
 * it was exported empty, which Claude reads as its default, told apart from none exported), none
 * exported (only a complete read of its environment proves that), an environment that could not be
 * read in full, or several Windows stores holding its PID record. An override's `project` is the
 * folder under `projects/` its CLAUDE_CODE_PROJECT_DIR_NAME names (claudeProjectDirName). Windows lets no one read another
 * process's environment: its PID record proves the store, not how it was chosen, so ~/.claude found
 * that way is `store` (an override may or may not have named it), and another store is an override.
 */
export type ClaudeSource =
  | { state: "override"; dir: string; project?: string }
  | { state: "absent" }
  | { state: "store"; dir: string }
  | { state: "unreadable" }
  | { state: "ambiguous" };

/** What readClaudeSource found, by pid and argv, and when: a process's environment does not change. */
export const processDirs = new Map<string, { read: SourceRead; at: number }>();
const PROCESS_DIR_TTL_MS = 30_000;
/** A read that told no store is kept only this long: a store folder made a moment later answers on the next try. */
const PROCESS_MISS_TTL_MS = 2_000;
const missed = (read: SourceRead) => read.source.state === "unreadable" || read.source.state === "ambiguous";

/**
 * The CLAUDE_CONFIG_DIR in one `ps -E -o command=` line: the last assignment, to the next `NAME=`.
 * As with CODEX_HOME, ps cannot distinguish an argument or a value containing ` NAME=` from an
 * assignment. A process that overwrites its argument/environment memory may expose no value.
 */
export function configDirInPsLine(text: string): string | null {
  return [...text.matchAll(/(?:^|\s)CLAUDE_CONFIG_DIR=(.*?)(?=\s+[A-Za-z_][A-Za-z0-9_]*=|\s*$)/g)].at(-1)?.[1] || null;
}

/**
 * What one store is known by, so that a directory reached two ways (another letter case, the
 * `\\?\` prefix, a junction) is one store, not two that both claim the process (#586): its volume
 * and file id where it has one, else its spelling without the prefix and with the drive letter in
 * one case. Past the drive letter case is kept: a case-sensitive directory's `.claude-Work` is
 * another store than `.claude-work`, and both go to the ambiguity check.
 */
export function claudeStoreKey(store: string, id: { dev: bigint; ino: bigint } | null, paths: PlatformPath = nodePath): string {
  return id !== null && id.ino !== 0n ? `${id.dev}:${id.ino}` : directoryKey(paths.resolve(withoutVerbatimPrefix(store)));
}

export async function knownClaudeStores(home: string): Promise<string[]> {
  let siblings: string[] = [];
  try {
    siblings = (await readdir(home, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name.toLowerCase().startsWith(".claude-"))
      .map((entry) => join(home, entry.name))
      .sort();
  } catch {}
  const stores = new Map<string, string>();
  for (const store of [defaultClaudeConfigDir(home), join(home, ".claude"), ...siblings]) {
    let id: { dev: bigint; ino: bigint } | null = null;
    try { id = await stat(store, { bigint: true }); } catch {}
    const key = claudeStoreKey(store, id);
    if (!stores.has(key)) stores.set(key, store);
  }
  return [...stores.values()];
}

export class AmbiguousClaudeStore extends Error {
  constructor(pid: number) {
    super(`more than one Claude store holds process ${pid}`);
    this.name = "AmbiguousClaudeStore";
  }
}

/**
 * Windows lets no other process read Claude's environment, so the store is the one holding the
 * process's live PID record (claudeProcessSession checks its start); null when none does, and
 * AmbiguousClaudeStore when several do (a store copied while Claude ran) or a record is there but
 * cannot be read (it may be the live one), never the default store.
 */
async function windowsProcessStore(home: string, pid: number, table: () => Promise<ProcessRow[]>): Promise<string | null> {
  const stores = await knownClaudeStores(home);
  const states = await Promise.all(stores.map((store) => recordState(home, pid, store, "win32", table)));
  const owners = stores.filter((_, index) => states[index] === "holds");
  if (owners.length > 1 || states.includes("unknown")) throw new AmbiguousClaudeStore(pid);
  return owners[0] ?? null;
}

/**
 * What one store says of a live PID record of `pid`: it holds it, it holds none (no file, or one a
 * finished process left), or unknown: a record file is there but cannot be read, which may be the
 * live one, so it is never taken for none.
 */
export async function recordState(home: string, pid: number, store: string, platform: string, table: () => Promise<ProcessRow[]>): Promise<"holds" | "absent" | "unknown"> {
  try {
    return await claudeProcessSession(home, pid, store, platform, table, "throw") === null ? "absent" : "holds";
  } catch { return "unknown"; }
}

class UnreadableClaudeRecord extends Error {
  constructor(path: string, options: { cause: unknown }) {
    super(`cannot read Claude's PID record ${path}`, options);
    this.name = "UnreadableClaudeRecord";
  }
}

async function namedDirectory(dir: string | null): Promise<string | null> {
  if (dir === null || !isAbsolute(dir)) return null;
  try { return (await stat(dir)).isDirectory() ? dir : null; } catch { return null; }
}

export interface SourceRead { source: ClaudeSource; legacy: string | null; home?: string | undefined }

export async function overrideSource(value: string): Promise<ClaudeSource> {
  if (value === "") return { state: "override", dir: "" };
  const dir = await namedDirectory(value);
  return dir === null ? { state: "unreadable" } : { state: "override", dir };
}

/**
 * A Linux process's environment as /proc/<pid>/environ holds it, read in full, as a source. A relative CLAUDE_CONFIG_DIR
 * is the folder Claude reaches from its working folder (`cwd`, Claude's own): without one it names no store.
 */
export async function environSource(environ: string, cwd: string | null = null): Promise<SourceRead> {
  const entries = environ.split("\0").filter((entry) => entry !== "");
  // an environment read empty is a process gone or not ours to read, not one without the variable
  if (entries.length === 0) return { source: { state: "unreadable" }, legacy: null };
  const named = entries.filter((entry) => entry.startsWith("CLAUDE_CONFIG_DIR=")).map((entry) => entry.slice(18))
    .map((dir) => dir === "" || isAbsolute(dir) || cwd === null ? dir : join(cwd, dir));
  const legacy = await namedDirectory(named[0] || null);
  if (named.length > 1) return { source: { state: "unreadable" }, legacy };
  const override = named[0];
  if (override !== undefined && override !== "") {
    const source = await overrideSource(override);
    const project = claudeProjectDirName(entries);
    return { source: source.state === "override" && project !== null ? { ...source, project } : source, legacy };
  }
  const homes = entries.flatMap((entry) => entry.startsWith("HOME=") ? [entry.slice(5)] : []);
  const home = homes.length === 1 && isAbsolute(homes[0]!) ? homes[0] : undefined;
  return { source: override === "" ? { state: "override", dir: "" } : { state: "absent" }, legacy, home };
}

async function readClaudeSource(pid: number, home: string, platform: string, table: () => Promise<ProcessRow[]>): Promise<SourceRead> {
  const unreadable: SourceRead = { source: { state: "unreadable" }, legacy: null };
  try {
    if (platform === "win32") {
      const owner = await windowsProcessStore(home, pid, table);
      if (owner === null) return unreadable;
      const implicit = claudeStoreKey(owner, null) === claudeStoreKey(join(home, ".claude"), null);
      return { source: implicit ? { state: "store", dir: owner } : { state: "override", dir: owner }, legacy: await namedDirectory(owner) };
    }
    if (platform === "linux") return await environSource(await readFile(`/proc/${pid}/environ`, "utf8"), await readlink(`/proc/${pid}/cwd`).catch(() => null));
    if (platform === "darwin") {
      const environ = darwinProcess.environment(pid);
      const read = environ === null ? unreadable : await environSource(environ);
      const text = (await psEnvironmentLine(pid)) ?? "";
      return { ...read, legacy: await namedDirectory(configDirInPsLine(text)) };
    }
    return unreadable;
  } catch (error) {
    if (error instanceof AmbiguousClaudeStore) return { source: { state: "ambiguous" }, legacy: null };
    return unreadable;
  }
}

/**
 * The source of a Claude process's store (ClaudeSource), kept for PROCESS_DIR_TTL_MS under the
 * process's pid and argv: /proc on Linux, sysctl KERN_PROCARGS2 (same user only) on macOS, the
 * store holding its PID record on Windows, where a process with no record yet is asked again on the
 * next read.
 */
export async function processRead(pid: number, argv: readonly string[], home: string, platform: string, table: () => Promise<ProcessRow[]>): Promise<SourceRead> {
  const key = `${pid}\0${argv.join("\0")}`;
  const known = processDirs.get(key);
  if (known && Date.now() - known.at < (missed(known.read) ? PROCESS_MISS_TTL_MS : PROCESS_DIR_TTL_MS)) return known.read;
  const read = await readClaudeSource(pid, home, platform, table);
  processDirs.delete(key);
  // Claude writes its PID record as it starts: on Windows a miss is asked again on the next read,
  // and two stores holding it are remembered no more than a miss
  if (platform === "win32" && missed(read)) return read;
  processDirs.set(key, { read, at: Date.now() });
  if (processDirs.size > 256) processDirs.delete(processDirs.keys().next().value!);
  return read;
}

/**
 * The config dir a Claude process's transcripts are looked for in, null for the default one. `onProven`: the one its
 * environment or PID record proves, which names its account. The two can differ on macOS, where the lookup reads the
 * flattened `ps` line (configDirInPsLine). Not called where the server's own dir stands in, nor where two are exported.
 */
export async function processClaudeConfigDir(
  pid: number,
  argv: readonly string[] = [],
  home = userHome(),
  platform: string = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
  onProven?: (dir: string) => void,
): Promise<string | null> {
  const read = await processRead(pid, argv, home, platform, table);
  if (read.source.state === "ambiguous") throw new AmbiguousClaudeStore(pid);
  // A complete read without an override is proof of Claude's own default, not the server's.
  if (read.source.state === "absent") {
    const paneHome = normalize(read.home ?? home);
    const store = join(paneHome, ".claude");
    try {
      if (await trustedClaudeHomeAncestors(paneHome) && await ownedClaudeDirectory(paneHome) && await ownedClaudeStore(store)) {
        onProven?.(store);
        return store;
      }
    } catch { /* an unverified pane store falls back to the server's configured store */ }
    return defaultClaudeConfigDir(home);
  }
  if ((read.source.state === "override" || read.source.state === "store") && read.source.dir !== "") onProven?.(read.source.dir);
  return read.legacy;
}

/** Only an absent path is a miss: an unreadable store is an error to report, not an empty one. */
export function absent(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export const ownUid = (uid: number | bigint): boolean => {
  const own = process.getuid?.();
  return own === undefined || (typeof uid === "bigint" ? BigInt(own) === uid : own === uid);
};

async function ownedClaudeDirectory(path: string): Promise<boolean> {
  const info = await lstat(path);
  return info.isDirectory() && ownUid(info.uid);
}

/**
 * The store root may be the user's own link to their own directory, kept in dotfiles (#4866), and the directory
 * may be root's: a volume mounted at ~/.claude in a container keeps root as its owner. Root is trusted, as in
 * trustedClaudeHomeAncestors; everything beneath the root must still be the user's own.
 */
async function ownedClaudeStore(path: string): Promise<boolean> {
  const info = await lstat(path);
  if (info.isSymbolicLink() && !ownUid(info.uid)) return false;
  const root = info.isSymbolicLink() ? await lstat(await realpath(path)) : info;
  return root.isDirectory() && (root.uid === 0 || ownUid(root.uid));
}

/**
 * `projects` right beneath the store's root may be the user's own link too: transcripts kept on another disk. Unlike
 * the root's, its directory must be the user's own, and no link further down is taken.
 */
async function ownedClaudeProjects(path: string): Promise<boolean> {
  const info = await lstat(path);
  if (!info.isSymbolicLink()) return info.isDirectory() && ownUid(info.uid);
  return ownUid(info.uid) && await ownedClaudeDirectory(await realpath(path));
}

async function trustedClaudeHomeAncestors(home: string): Promise<boolean> {
  const ancestors: string[] = [];
  for (let dir = dirname(home); ; dir = dirname(dir)) {
    ancestors.push(dir);
    if (dir === dirname(dir)) break;
  }
  for (const dir of ancestors.reverse()) {
    const info = await lstat(dir);
    if (info.isSymbolicLink() && info.uid !== 0 && !ownUid(info.uid)) return false;
  }
  return true;
}

export async function ownedClaudeFile(path: string): Promise<boolean> {
  // Inspect the implicit store and each directory beneath it without following links below the root's `projects`.
  const parents: string[] = [];
  for (let parent = dirname(path); dirname(parent) !== parent; parent = dirname(parent)) {
    parents.push(parent);
    if (basename(parent) !== ".claude") continue;
    const projects = join(parent, "projects");
    for (const dir of parents.reverse()) {
      if (!await (dir === parent ? ownedClaudeStore : dir === projects ? ownedClaudeProjects : ownedClaudeDirectory)(dir)) return false;
    }
    break;
  }
  const info = await lstat(path);
  return info.isFile() && ownUid(info.uid);
}

/**
 * Whether the entry `path` names, reached from its store's root through directories each held open (held-open.ts)
 * and checked as ownedClaudeFile checks them, is the file `identity`. True with no `.claude` above it, and on
 * Windows, where no owner is checked either.
 */
async function heldInStore(path: string, identity: string): Promise<boolean> {
  if (process.platform !== "linux" && process.platform !== "darwin") return true;
  const folders: string[] = [];
  let root = dirname(path);
  for (; basename(root) !== ".claude"; root = dirname(root)) {
    if (dirname(root) === root) return true;
    folders.unshift(basename(root));
  }
  const held: Held[] = [];
  try {
    // walked as the open by path walked it, a folder it may search but not list (a volume's 0711 root) passed. Only
    // the user's links are resolved, as ownedClaudeStore and ownedClaudeProjects resolve them: Bun's realpath asks more
    // than the walk (Linux's /proc/self/fd, and on macOS a folder it may read)
    let named = (await lstat(root)).isSymbolicLink() ? await realpath(root) : root;
    // a linked `projects` is where the walk begins, and its directory must be the user's own
    const link = join(named, "projects");
    const projects = folders[0] === "projects" ? await lstat(link, { bigint: true }) : null;
    const linked = projects?.isSymbolicLink() === true;
    if (linked) {
      if (!ownUid(projects.uid)) return false;
      // Resolve the observed target independently of the link. A rename and restore can
      // happen within a single filesystem timestamp tick.
      const target = await readlink(link);
      named = await realpath(nodePath.resolve(dirname(link), target));
      if (await realpath(link) !== named || await readlink(link) !== target) return false;
      const now = await lstat(link, { bigint: true });
      if (now.dev !== projects.dev || now.ino !== projects.ino || now.ctimeNs !== projects.ctimeNs) return false;
      folders.shift();
    }
    let at = openHeldDirectory(named, true);
    held.push(at);
    const owner = at.stat().uid!;
    if (!ownUid(owner) && (linked || owner !== 0n)) return false;
    // where nothing can be walked (Linux with no procfs) the file stands as its checks by path found it, as before
    // the walk, rather than no lookup ever ending
    if (!heldWalkable(at)) return true;
    for (const folder of folders) {
      held.push(at = at.open(folder, "directory"));
      if (!ownUid(at.stat().uid!)) return false;
    }
    held.push(at = at.open(basename(path), "file"));
    return at.stat().identity === identity;
  } catch {
    return false; // a folder replaced or gone since its check
  } finally { for (const one of held) one.close(); }
}

const OPEN_TRIES = 3;

/**
 * A file ownedClaudeFile accepts, opened; null for any other. Non-blocking and no symlinks: a FIFO or a link in
 * its place must not hang the read. Another user who can write to the store's root could swap a folder for a link
 * between the check and the open, so the file opened must be the one held directories lead to. Claude replacing
 * the file just then looks the same, so it is looked at again.
 */
export async function openClaudeFile(path: string): Promise<FileHandle | null> {
  for (let tries = 0; tries < OPEN_TRIES; tries++) {
    if (!await ownedClaudeFile(path)) return null;
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    let kept = false;
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || !ownUid(info.uid)) return null;
      kept = await heldInStore(path, `${info.dev}:${info.ino}`);
      if (kept) return file;
    } finally { if (!kept) await file.close(); }
  }
  return null;
}

/**
 * macOS has no /proc: Claude records the process's start as `ps -o lstart` text in UTC, which a reused PID cannot repeat.
 * It records the C locale's order ("Fri Oct  9"); an en_GB server's ps would print "Fri  9 Oct" and match no record.
 */
async function darwinProcessStart(pid: number): Promise<string | null> {
  const child = Bun.spawn(["/bin/ps", "-o", "lstart=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  const timer = setTimeout(() => child.kill(), 3000);
  try {
    const text = (await new Response(child.stdout).text()).replace(/\s+/g, " ").trim();
    await child.exited;
    return text || null;
  } finally { clearTimeout(timer); }
}

/** Windows: Claude records the start as FILETIME (100 ns since 1601), the process table in ms since 1970. */
function fileTimeMs(text: string): number | null {
  return /^\d+$/.test(text) ? Number(BigInt(text) / 10_000n - 11_644_473_600_000n) : null;
}

/**
 * Claude's native PID record names the current session even without Herdr's hook.
 * The process's exact start (ticks on Linux, `ps` lstart text on macOS, the process table's
 * start to the millisecond on Windows) rejects leftovers after a PID is reused. Read again on
 * every request: /clear and resume can change sessions in the same process. Other platforms and
 * older records without procStart keep the hook-only path.
 */
export async function claudeProcessSession(
  home: string,
  pid: number,
  configDir = join(home, ".claude"),
  platform: string = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
  unreadable: "none" | "throw" = "none",
): Promise<string | null> {
  return (await claudeProcessRecord(home, pid, configDir, platform, table, unreadable))?.sessionId ?? null;
}

/**
 * Whether the process a record names, by its exact start, still runs. Rejects where the system says no process has that pid.
 */
async function sameStart(pid: number, procStart: string, platform: string, table: () => Promise<ProcessRow[]>): Promise<boolean> {
  if (platform === "linux") {
    if (!/^\d+$/.test(procStart)) return false;
    return statWords(await readFile(`/proc/${pid}/stat`, "utf8"))?.[19] === procStart;
  }
  if (platform === "win32") {
    const started = fileTimeMs(procStart);
    return started !== null && (await table()).find((row) => row.pid === pid)?.started === started;
  }
  return await darwinProcessStart(pid) === procStart.replace(/\s+/g, " ").trim();
}

interface ProcessRecord {
  sessionId: string;
  /** the folder Claude keeps this session under */
  cwd: string | null;
  waitingFor: string | null;
  jobId: string | null;
  /** the background job this Claude's conversation moved to, which it says until it takes up another session (claudeMovedSession) */
  parkedJobId: string | null;
}

/** The fields of a PID record of `pid`, null for any other text; whether that process still runs is sameStart's to say. */
function processRecord(text: string, pid: number, kind: "interactive" | "bg"): ProcessRecord & { procStart: string; startedAt: number | null; unwatched: boolean } | null {
  const record: unknown = JSON.parse(text);
  if (record === null || typeof record !== "object" ||
    !("pid" in record) || record.pid !== pid ||
    !("kind" in record) || record.kind !== kind ||
    !("sessionId" in record) || typeof record.sessionId !== "string" || !SESSION_ID.test(record.sessionId) ||
    !("procStart" in record) || typeof record.procStart !== "string") return null;
  return {
    sessionId: record.sessionId,
    cwd: "cwd" in record && typeof record.cwd === "string" ? record.cwd : null,
    waitingFor: "status" in record && record.status === "waiting" && "waitingFor" in record && typeof record.waitingFor === "string" ? record.waitingFor : null,
    jobId: "jobId" in record && typeof record.jobId === "string" ? record.jobId : null,
    parkedJobId: "parkedJobId" in record && typeof record.parkedJobId === "string" ? record.parkedJobId : null,
    procStart: record.procStart,
    startedAt: "startedAt" in record && typeof record.startedAt === "number" ? record.startedAt : null,
    unwatched: "unwatched" in record && record.unwatched === true,
  };
}

/**
 * What a Claude process's PID record says of it (claudeProcessSession): its session, and what it waits on, where it
 * says so. Claude Code 2.1.330 writes `status` (idle, busy or waiting) and, while waiting, `waitingFor`: `permission
 * prompt` for an approval, `input needed` for a question, `dialog open` for any other dialog (its rewind list, `/model`,
 * `/add-dir`'s confirmation), the same as `claude agents --json` reads from it (measured in an isolated config).
 */
export async function claudeProcessRecord(
  home: string,
  pid: number,
  configDir = join(home, ".claude"),
  platform: string = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
  unreadable: "none" | "throw" = "none",
  kind: "interactive" | "bg" = "interactive",
  capture?: RecordGuard,
): Promise<ProcessRecord | null> {
  if ((platform !== "linux" && platform !== "darwin" && platform !== "win32") || !Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const path = join(configDir, "sessions", `${pid}.json`);
    let text: string | null;
    try {
      text = await readPidRecord(path, capture);
    } catch (error) {
      if (unreadable === "throw" && !absent(error)) throw new UnreadableClaudeRecord(path, { cause: error });
      throw error;
    }
    if (text === null) return null;
    const record = processRecord(text, pid, kind);
    if (record === null || !await sameStart(pid, record.procStart, platform, table)) return null;
    const { sessionId, cwd, waitingFor, jobId, parkedJobId } = record;
    return { sessionId, cwd, waitingFor, jobId, parkedJobId };
  } catch (error) {
    if (error instanceof UnreadableClaudeRecord) throw error;
    // A closed process, absent/older native store or a torn write gives no identity.
    if (error instanceof SyntaxError || absent(error) ||
      (error !== null && typeof error === "object" && "code" in error && ["EACCES", "EPERM", "ESRCH", "ELOOP", "ENXIO"].includes(String(error.code)))) return null;
    throw error;
  }
}

/** `writtenAt`: when the file last changed, by the file system's clock, in ms. */
export type RecordGuard = (unchanged: () => boolean, writtenAt: number) => void;

/**
 * A small file Claude Code keeps (a PID record, a job's state), or null when it is no regular file or
 * holds more than `max` bytes (openClaudeFile). The cap holds on the read itself, which a file growing
 * after its stat cannot pass.
 */
export async function readSmallFile(path: string, max: number, capture?: RecordGuard): Promise<string | null> {
  const file = await openClaudeFile(path);
  if (file === null) throw Object.assign(new Error("Unverified Claude record"), { code: "EACCES" });
  try {
    const info = await file.stat({ bigint: true });
    if (capture) capture(() => {
      try {
        const now = lstatSync(path, { bigint: true });
        return now.dev === info.dev && now.ino === info.ino && now.size === info.size
          && now.ctimeNs === info.ctimeNs && now.mtimeNs === info.mtimeNs;
      } catch { return false; }
    }, Number(info.ctimeNs > info.mtimeNs ? info.ctimeNs : info.mtimeNs) / 1e6);
    const bytes = Buffer.alloc(max + 1);
    let length = 0;
    // One read may return less than the file holds; only a read of nothing is its end.
    for (;;) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length === bytes.length) return null;
    }
    return bytes.subarray(0, length).toString("utf8");
  } finally { await file.close(); }
}

const wholeJson = (text: string): boolean => { try { JSON.parse(text); return true; } catch { return false; } };

/**
 * A PID record's text (readSmallFile). Claude writes it in place, several times a turn, so a read can find it empty or cut
 * off, or open it empty and read it whole: in 130 writes of a real Claude for 0.1 ms, once for 1.2 ms. A record that is no
 * whole JSON, or was written since it was opened and so is not what `capture`'s guard stands for, is read again, twice at
 * most. Each read gives `capture` its own guard in the place of the one before.
 */
async function readPidRecord(path: string, capture?: RecordGuard): Promise<string | null> {
  let unchanged = () => true;
  const read = () => readSmallFile(path, 16 * 1024, capture && ((same, writtenAt) => { unchanged = same; capture(same, writtenAt); }));
  let text = await read();
  for (let again = 1; again <= 2 && text !== null && !(wholeJson(text) && unchanged()); again++) {
    await Bun.sleep(3);
    text = await read();
  }
  return text;
}

/** Text Claude takes for the start of an id, never for part of a name. */
const JOB_ID_START = /^[a-f0-9]{1,8}$/;

export const MAX_JOB_STATE_BYTES = 256 * 1024;

function unreadableJobState(error: unknown): boolean {
  return error instanceof SyntaxError || absent(error) ||
    (error !== null && typeof error === "object" && "code" in error && ["EACCES", "EIO", "EPERM", "ELOOP", "ENXIO", "EISDIR", "EMFILE", "ENFILE"].includes(String(error.code)));
}

function nameRank(state: Record<string, unknown>, text: string): number {
  const name = typeof state["name"] === "string" ? state["name"].toLowerCase() : "";
  if (name === text) return 3;
  if (name.includes(text)) return 2;
  return [state["displayIntent"], state["intent"]].some((task) => typeof task === "string" && task.toLowerCase().includes(text)) ? 1 : 0;
}

/** A job over for good: done, failed or stopped and not active, unless it is done but wakes again (a routine, a self-wake, a cron, a /loop). */
function jobOver(state: Record<string, unknown>): boolean {
  const end = state["state"];
  if ((end !== "done" && end !== "failed" && end !== "stopped") || state["tempo"] === "active") return false;
  if (end !== "done") return true;
  const inFlight = state["inFlight"];
  const kinds = inFlight !== null && typeof inFlight === "object" ? (inFlight as { kinds?: unknown }).kinds : undefined;
  const loop = (text: unknown) => typeof text === "string" && text.trim().toLowerCase().startsWith("/loop");
  return !(state["routine"] !== undefined || state["selfWake"] === true || (Array.isArray(kinds) && kinds.includes("session_cron")) ||
    loop(state["intent"]) || loop(state["initialPrompt"]));
}

type JobState = Record<string, unknown> | "invalid" | "unreadable" | "absent";

async function readJobState(jobs: string, id: string): Promise<JobState> {
  try {
    const raw = await readSmallFile(join(jobs, id, "state.json"), MAX_JOB_STATE_BYTES);
    if (raw === null) return "unreadable";
    const state: unknown = JSON.parse(raw);
    return state !== null && typeof state === "object" && !Array.isArray(state) ? state as Record<string, unknown> : "invalid";
  } catch (error) {
    if (absent(error)) return "absent";
    if (unreadableJobState(error)) return "unreadable";
    throw error;
  }
}

const JOB_STATE_READS = 8;

async function readJobStates(jobs: string, ids: readonly string[]): Promise<{ id: string; state: JobState }[]> {
  const states: { id: string; state: JobState }[] = [];
  for (let at = 0; at < ids.length; at += JOB_STATE_READS) {
    states.push(...await Promise.all(ids.slice(at, at + JOB_STATE_READS).map(async (id) => ({ id, state: await readJobState(jobs, id) }))));
  }
  return states;
}

/**
 * Whether Claude loads this state as a job, by its schema: the fields it requires are strings, and those
 * this lookup reads have the types it requires when there. Claude rejects a state for other fields too:
 * such a job, matching while the one a client opened matches too, keeps the pane on its terminal, and is
 * taken only once that job is renamed away and the lookup runs afresh (#1876).
 */
function loadsAsJob(state: Record<string, unknown>): boolean {
  const optional = (value: unknown, type: string) => value === undefined || typeof value === type;
  const inFlight = state["inFlight"];
  if (inFlight !== undefined) {
    if (inFlight === null || typeof inFlight !== "object") return false;
    const { tasks, queued, kinds } = inFlight as { tasks?: unknown; queued?: unknown; kinds?: unknown };
    if (typeof tasks !== "number" || typeof queued !== "number" || !Array.isArray(kinds) || !kinds.every((kind) => typeof kind === "string")) return false;
  }
  return ["state", "detail", "template", "intent", "sessionId", "cwd", "createdAt", "updatedAt"].every((field) => typeof state[field] === "string") &&
    ["name", "displayIntent", "initialPrompt", "routine"].every((field) => optional(state[field], "string"));
}

function madeAfter(state: JobState, started: number): boolean {
  return typeof state === "object" && typeof state["createdAt"] === "string" && Date.parse(state["createdAt"]) > started;
}

/**
 * The job a `claude attach` argument opens, found as Claude finds it: the one job whose id starts with
 * it; else, when it may be a name and is not the start of an id, the one job whose name holds it, any
 * other job whose task text holds it counting against that unless that job is over. Claude found it as
 * the client started, at `started` or before: a job made since is left out. Null where Claude would
 * find none or several, and when a job's state cannot be read to tell. Found after the client started
 * (the server came later), it may still be wrong once the job the client opened was renamed away while
 * an older one matches: renamed to match, or one Claude does not load (loadsAsJob, #1876).
 */
async function findAttachedJob(configDir: string, { ref, byName }: ClaudeAttach, started: number): Promise<string | null> {
  const jobs = join(configDir, "jobs");
  let entries: Dirent[];
  try { entries = await readdir(jobs, { withFileTypes: true }); } catch (error) { if (unreadableJobState(error)) return null; throw error; }
  const prefixed = entries.filter((entry) => JOB_ID.test(entry.name) && entry.name.startsWith(ref)).map((entry) => entry.name);
  if (prefixed.length > 0) {
    const older = (await readJobStates(jobs, prefixed)).filter((job) => !madeAfter(job.state, started));
    return older.length === 1 ? older[0]!.id : null;
  }
  const text = ref.trim().toLowerCase();
  if (!byName || text === "" || JOB_ID_START.test(text)) return null;
  const states = await readJobStates(jobs, entries.filter((entry) => entry.isDirectory() && JOB_ID.test(entry.name)).map((entry) => entry.name));
  if (states.some((job) => job.state === "unreadable")) return null;
  const matches = states.flatMap(({ id, state }) => typeof state === "object" && loadsAsJob(state) && !madeAfter(state, started)
    ? [{ id, rank: nameRank(state, text), over: jobOver(state) }] : []).filter((job) => job.rank > 0);
  const open = matches.filter((job) => job.rank !== 1 || !job.over);
  return open.length === 1 && open[0]!.rank >= 2 ? open[0]!.id : null;
}

/**
 * The job each attach client found, by store, pid and argument, and when that process started. Claude
 * finds it once, as the client starts, so a job renamed or made later never moves the pane to another,
 * and another process given the same pid finds its own. A client is forgotten only once it is gone, and
 * one this cannot remember keeps its terminal. A miss is looked up again after a while.
 */
export const attachedJobs = new Map<string, { pid: number; started: number; job: string | null; at: number }>();
const MAX_ATTACHED_JOBS = 256;
/** Two reads of one process's start: Linux's differ by a tick or two; macOS's are the kernel's own, kept to the margin they had when `ps` counted whole seconds. */
const SAME_START_MS = 2000;
const ATTACH_MISS_MS = 10_000;

export async function claudeAttachedJob(
  configDir: string,
  pid: number,
  attach: ClaudeAttach,
  startedBefore: (pid: number) => Promise<number | null> = processStartUpperBoundAsync,
  alive: (pid: number) => boolean = processAlive,
): Promise<string | null> {
  if (JOB_ID.test(attach.ref)) return attach.ref;
  const started = await startedBefore(pid);
  if (started === null) return null;
  const key = `${configDir}\0${pid}\0${attach.byName}\0${attach.ref}`;
  const known = attachedJobs.get(key);
  if (known !== undefined && Math.abs(known.started - started) <= SAME_START_MS &&
    (known.job !== null || Date.now() - known.at < ATTACH_MISS_MS)) return known.job;
  if (known === undefined && attachedJobs.size >= MAX_ATTACHED_JOBS) {
    // a client is gone once no signal reaches its pid, or its pid starts another process (a signal
    // cannot tell a reused pid); a start that cannot be read now tells neither, and keeps it
    for (const [other, entry] of [...attachedJobs]) {
      let gone = !alive(entry.pid);
      if (!gone) {
        const now = await startedBefore(entry.pid);
        gone = now !== null && Math.abs(now - entry.started) > SAME_START_MS;
      }
      if (gone && attachedJobs.get(other) === entry) attachedJobs.delete(other);
    }
    if (attachedJobs.size >= MAX_ATTACHED_JOBS) return null;
  }
  const job = await findAttachedJob(configDir, attach, started);
  attachedJobs.set(key, { pid, started, job, at: Date.now() });
  return job;
}

/**
 * Claude Code keeps a job's state in `<config dir>/jobs/<job>/state.json`: `resumeSessionId`, which
 * /clear and a respawn move on, else the `sessionId` it started with.
 */
export async function claudeJobSession(configDir: string, job: string, capture?: RecordGuard): Promise<string | null> {
  try {
    const text = await readSmallFile(join(configDir, "jobs", job, "state.json"), MAX_JOB_STATE_BYTES, capture);
    if (text === null) return null;
    const state: unknown = JSON.parse(text);
    if (state === null || typeof state !== "object") return null;
    const { resumeSessionId, sessionId } = state as { resumeSessionId?: unknown; sessionId?: unknown };
    const session = resumeSessionId ?? sessionId;
    return typeof session === "string" && SESSION_ID.test(session) ? session : null;
  } catch (error) {
    if (unreadableJobState(error)) return null;
    throw error;
  }
}

/**
 * Whether a process runs in a background session's environment (CLAUDE_CODE_SESSION_KIND=bg), where
 * Claude reads no subcommand behind root options and runs an interactive Claude; null when its
 * environment cannot be read (Windows, a process gone or not ours) or names the kind twice.
 */
async function inBackgroundSession(pid: number, platform: string): Promise<boolean | null> {
  let environ: string | null = null;
  try {
    if (platform === "linux") environ = await readFile(`/proc/${pid}/environ`, "utf8");
    else if (platform === "darwin") environ = darwinProcess.environment(pid);
  } catch { /* gone, or not ours to read */ }
  const entries = environ?.split("\0").filter((entry) => entry !== "") ?? [];
  // an environment read empty is a process gone or not ours to read, not one without the variable
  if (entries.length === 0) return null;
  const kinds = entries.filter((entry) => entry.startsWith("CLAUDE_CODE_SESSION_KIND="));
  return kinds.length > 1 ? null : kinds[0] === "CLAUDE_CODE_SESSION_KIND=bg";
}

export async function claudeAttachSession(
  configDir: string, pid: number, argv: readonly string[] | null | undefined, platform: string = process.platform,
): Promise<{ session: string | null } | null> {
  const attach = await attachClientJob(configDir, pid, argv, platform);
  return attach === null ? null : { session: attach.job === null ? null : await claudeJobSession(configDir, attach.job) };
}

/** The job a `claude attach` client opened (claudeAttachedJob), null when none can be told; null for any other Claude. */
export async function attachClientJob(
  configDir: string, pid: number, argv: readonly string[] | null | undefined, platform: string = process.platform,
): Promise<{ job: string | null } | null> {
  const attach = claudeAttachArgs(argv);
  if (attach === null) return null;
  if (attach.behindOptions) {
    const background = await inBackgroundSession(pid, platform);
    if (background === true) return null;
    // maybe an attach client: neither its job nor a session an earlier Claude in the pane reported
    if (background === null) return { job: null };
  }
  return { job: await claudeAttachedJob(configDir, pid, attach) };
}

/** Files of `folder` named `<...>.json`, none where there is no such folder. */
async function jsonFiles(folder: string): Promise<string[]> {
  try { return (await readdir(folder)).filter((name) => name.endsWith(".json")); } catch (error) { if (absent(error)) return []; throw error; }
}

/** A small file's text with the check that it is still the file read; null for one gone since its folder was listed. */
async function guardedFile(path: string, read = (at: string, capture: RecordGuard) => readSmallFile(at, 16 * 1024, capture)): Promise<{ text: string | null; unchanged: () => boolean } | null> {
  let unchanged = () => false;
  try { return { text: await read(path, (check) => { unchanged = check; }), unchanged: () => unchanged() }; } catch (error) { if (absent(error)) return null; throw error; }
}

/**
 * The very process a journal or a worker's record names, by its exact start: a look at whether it still runs that waits
 * for nothing, for the write itself. Null once it is gone, or its pid is another's. Rejects where that cannot be told.
 */
export async function runningProcess(
  pid: number, procStart: string, platform: string = process.platform, windowsStarted: (pid: number) => number | undefined = windowsProcessStarted,
): Promise<(() => boolean) | null> {
  if (!processAlive(pid)) return null;
  if (platform === "win32") {
    // read now, as the table is a few seconds old; and processAlive too, as Windows still tells the start of a process that ended
    const started = fileTimeMs(procStart), now = windowsStarted(pid);
    if (started === null || now === undefined) throw new Error("Windows does not tell which process has this pid");
    return now === started ? () => processAlive(pid) && windowsStarted(pid) === started : null;
  }
  const started = processStartIdentity(pid);
  const same = await sameStart(pid, procStart, platform, recentProcessTable).catch((error) => {
    if (absent(error) || (error as { code?: unknown }).code === "ESRCH") return false;
    throw error;
  });
  if (!same) return null;
  if (started === null) throw new Error("the system does not tell when this process started");
  const runs = () => processStartIdentity(pid) === started && !exitedUnreaped(pid);
  return runs() ? runs : null;
}

const wallClock = new WallClock();

/**
 * The terminals attached to a job now, by the journal each keeps: one that comes or leaves changes the folder's own time,
 * and Claude writes a journal two or three times within 10 ms of the terminal's coming, never after (measured on 2.1.345
 * and 2.1.355). Rejects on a journal that cannot be read, which may be another terminal's, and where there is no such folder.
 */
async function attachedTerminals(configDir: string, pid: number): Promise<AttachedTerminals> {
  const folder = join(configDir, "daemon", "attach-journal");
  const read: (() => boolean)[] = [];
  const journals = await Promise.all((await jsonFiles(folder)).map(async (name): Promise<number | null> => {
    const file = await guardedFile(join(folder, name));
    if (file === null) return null;
    read.push(file.unchanged);
    const journal = JSON.parse(file.text ?? "") as { pid?: unknown; procStart?: unknown } | null;
    if (typeof journal?.pid !== "number" || typeof journal.procStart !== "string") throw new Error("an attach journal names no process");
    return await runningProcess(journal.pid, journal.procStart) === null ? null : journal.pid;
  }));
  // after the journals: a terminal that left while they were listed has then changed it just now
  const { mtimeNs, mtimeMs } = await lstat(folder, { bigint: true });
  return {
    own: journals.includes(pid),
    others: journals.filter((one) => one !== null && one !== pid).length,
    quietFor: wallClock.since(Number(mtimeMs)),
    unchanged: () => { try { return lstatSync(folder, { bigint: true }).mtimeNs === mtimeNs && read.every((same) => same()); } catch { return false; } },
  };
}

/**
 * The live background workers that run `job` or are watched. Rejects on a live process's record that cannot be read: it may be
 * such a one. The records are read side by side, so those that Claude is just writing (readPidRecord) cost the list two pauses
 * of 3 ms in all, however many they are.
 */
async function jobWorkers(configDir: string, job: string): Promise<JobWorker[]> {
  const folder = join(configDir, "sessions");
  const workers = await Promise.all((await jsonFiles(folder)).map(async (name): Promise<JobWorker | null> => {
    const pid = Number(name.slice(0, -5));
    if (!Number.isSafeInteger(pid) || pid <= 0 || !processAlive(pid)) return null;
    try {
      const file = await guardedFile(join(folder, name), readPidRecord);
      if (file === null) return null;
      const record = processRecord(file.text ?? "", pid, "bg");
      if (record === null || (record.unwatched && record.jobId !== job)) return null;
      const runs = await runningProcess(pid, record.procStart);
      if (runs === null) return null;
      const { jobId, sessionId, waitingFor, unwatched, startedAt } = record;
      return { job: jobId, sessionId, waitingFor, unwatched, age: startedAt === null ? 0 : wallClock.since(startedAt), unchanged: file.unchanged, runs };
    } catch (error) {
      if (!processAlive(pid)) return null;
      throw error;
    }
  }));
  return workers.filter((one) => one !== null);
}

/**
 * What a transcript was found to say of its moving to a job: the session that job began with, for good, as Claude never
 * takes such a record back; or nothing, in that file up to `searched`.
 */
const moves = new Map<string, { first: string } | { file: string; searched: number }>();

/** How much of an old transcript's end is searched for its move, after which a Claude that resumed it may have written on. */
const MOVED_SEARCH_BYTES = 4 * 1024 * 1024;
/** How far a later look goes back into what was searched: that may have ended in the middle of the record. */
const MOVED_OVERLAP_BYTES = 64 * 1024;

/** The session job `job` began with, by the last record in this transcript that says `session` continues in that job. */
async function moveIn(path: string, session: string, job: string): Promise<string | null> {
  const key = `${path}\0${job}`;
  const known = moves.get(key);
  if (known !== undefined && "first" in known) return known.first;
  const file = await openClaudeFile(path);
  if (file === null) return null;
  try {
    const info = await file.stat({ bigint: true });
    const id = `${info.dev}:${info.ino}`, size = Number(info.size);
    const searched = known?.file === id && known.searched <= size ? known.searched : 0;
    if (known !== undefined && searched === size) return null;
    const start = Math.max(0, size - MOVED_SEARCH_BYTES, searched - MOVED_OVERLAP_BYTES);
    const bytes = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
    const end = bytes.subarray(0, bytesRead);
    if (moves.size >= 256) moves.clear();
    // no message holds these bytes: its text has every quote escaped
    const named = `"continuedInSessionId":"${job}-`;
    for (let at = end.lastIndexOf(named); at >= 0; at = at === 0 ? -1 : end.lastIndexOf(named, at - 1)) {
      const next = continuedIn(end.subarray(end.lastIndexOf(10, at) + 1, end.indexOf(10, at) + 1 || end.length).toString("utf8"), session);
      if (next === null) continue;
      moves.set(key, { first: next });
      return next;
    }
    if (bytesRead === bytes.length) moves.set(key, { file: id, searched: size });
    return null;
  } finally { await file.close(); }
}

/** The session a transcript's line says `session` continues in, null for any other line. */
function continuedIn(line: string, session: string): string | null {
  try {
    const entry = JSON.parse(line) as { type?: unknown; sessionId?: unknown; continuedInSessionId?: unknown } | null;
    return entry?.type === "continued-in" && entry.sessionId === session && typeof entry.continuedInSessionId === "string" && SESSION_ID.test(entry.continuedInSessionId)
      ? entry.continuedInSessionId : null;
  } catch { return null; }
}

/**
 * The session `job` began with, where a transcript of `session` says it continues in that job (MoveFiles.link). Not only
 * as its last word: another terminal, or the job itself, can resume the old conversation, and go on in it or move it to
 * another job, while this Claude stays with its own.
 */
async function continuedInJob(configDir: string, session: string, job: string): Promise<{ first: string } | "empty" | "other"> {
  const projects = join(configDir, "projects");
  const folders = await readdir(projects).catch((error) => { if (absent(error)) return []; throw error; });
  const paths = (await Promise.all(folders.map(async (folder) => {
    const path = join(projects, folder, `${session}.jsonl`);
    try { await lstat(path); return path; } catch (error) { if (absent(error)) return null; throw error; }
  }))).filter((path) => path !== null);
  for (const path of paths) {
    const first = await moveIn(path, session, job);
    if (first !== null) return { first };
  }
  return paths.length === 0 ? "empty" : "other";
}

/**
 * Where the conversation of a Claude goes on whose PID record says it moved to a background job (`parkedJobId`, #6943).
 * `←` does that, not compaction: the process stays in the pane and its record stays on `session`, while the job writes a
 * transcript of its own. Proven by the record of the very process and by the old transcript, which says that it continues
 * in that job; null where it does not say so (movedConversation). However often the person leaves the job and opens it
 * again, /clear or /branch in it included, it stays that job (2.1.345 to 2.1.355). The job's live worker names the session
 * it is in, else the job's state does. Whether the pane shows the job is another matter (shownJob).
 */
export async function claudeMovedSession(configDir: string, pid: number, record: { sessionId: string; parkedJobId: string | null }): Promise<ClaudeMoved | null> {
  const job = record.parkedJobId;
  if (job === null || !JOB_ID.test(job)) return null;
  return await movedConversation(job, {
    link: () => continuedInJob(configDir, record.sessionId, job).catch(() => "other" as const),
    terminals: () => attachedTerminals(configDir, pid).catch(() => null),
    workers: () => jobWorkers(configDir, job).catch(() => null),
    state: () => claudeJobSession(configDir, job),
  });
}

/**
 * The jobs of which the terminal of this Claude shows one now, once its conversation moved to `job`: all that are watched,
 * as nothing says which of several terminals shows which. Null where it shows none, but its list of agents; undefined
 * where no file tells, as of a Claude Code that keeps none of who looks at a job.
 */
export async function claudeShownJobs(configDir: string, pid: number, job: string): Promise<readonly JobWorker[] | null | undefined> {
  const terminals = await attachedTerminals(configDir, pid).catch(() => undefined);
  if (!terminals?.own) return terminals && null;
  return (await jobWorkers(configDir, job).catch(() => undefined))?.filter(({ unwatched }) => !unwatched);
}

/**
 * The session a pane's one Claude process names in its own PID record, which Claude rewrites when
 * /clear or /resume switches it to another session in the same process, or, for a `claude attach`
 * client, the session of the job it opened (claudeAttachSession), or, for one whose conversation moved to a
 * background job, that job's while the pane is proven to show it (claudeMovedSession); null when the pane has no
 * single Claude process or none can be trusted (claudeProcessSession). With `strict`, a record that cannot be
 * opened, two stores that claim the process, an attach client and a moved conversation throw instead. A strict null still does not
 * prove there is no record: a torn or oversized one, a store that is not there yet or not known (on Windows only
 * the record names it), or a failed Windows process table read returns null too.
 */
export async function claudeForegroundSession(
  processes: readonly { pid: number; name?: string | null; argv0?: string | null; argv?: readonly string[] | null }[],
  home = userHome(),
  capture?: RecordGuard,
  strict = false,
): Promise<string | null> {
  const claude = processes.filter((entry) => isClaudeProcess({ name: entry.name ?? undefined, argv0: entry.argv0 ?? undefined, argv: entry.argv ?? undefined }));
  if (claude.length !== 1) return null;
  const only = claude[0]!;
  try {
    const dir = await processClaudeConfigDir(only.pid, only.argv ?? [only.argv0 ?? only.name ?? ""], home) || defaultClaudeConfigDir(home);
    // a `claude attach` client keeps no PID record: its job's state names the session it shows (#1876)
    const attach = await attachClientJob(dir, only.pid, only.argv);
    if (attach !== null && strict) throw new Error("a claude attach client's session is its job's");
    // the state's own time says nothing of the client, which can open another job
    if (attach !== null) return attach.job === null ? null : await claudeJobSession(dir, attach.job, capture && ((unchanged) => capture(unchanged, Infinity)));
    let own = () => true;
    const record = await claudeProcessRecord(home, only.pid, dir, process.platform, recentProcessTable, strict ? "throw" : "none", "interactive",
      (unchanged, at) => { own = unchanged; capture?.(unchanged, at); });
    if (record === null || record.parkedJobId === null) return record?.sessionId ?? null;
    if (strict) throw new Error("a conversation that moved to a background job is that job's");
    const moved = await claudeMovedSession(dir, only.pid, record);
    if (moved?.shown.shows !== "job") return null;
    const { unchanged } = moved.shown;
    // nor does any file's time say when the pane opened this job
    capture?.(() => own() && unchanged(), Infinity);
    return moved.session;
  } catch (error) {
    if (strict) throw error;
    // two stores claim the process, or one cannot be read: no session to pin
    return null;
  }
}
