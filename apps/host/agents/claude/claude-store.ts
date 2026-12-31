/**
 * Where Claude Code keeps a session's transcript: `<config dir>/projects/<project>/<session>.jsonl`,
 * the config dir being the process's `CLAUDE_CONFIG_DIR`, else `~/.claude`.
 *
 * <project> is Claude's own encoding of the directory it started in (read from Claude Code
 * 2.1.284): every character that is not an ASCII letter or digit becomes `-`, and a name longer
 * than 200 characters keeps its first 200 plus `-` and a base-36 hash of the whole path. So
 * `my_project`, `example.com`, `.dotfiles`, `My Project` and a Korean folder all differ from a
 * plain `/` → `-` swap. A Claude whose environment sets CLAUDE_CODE_PROJECT_DIR_NAME beside its
 * own CLAUDE_CONFIG_DIR uses that name instead (claudeProjectDirName, read from Claude Code 2.1.336).
 *
 * The directory is only the fast path. The pane's cwd need not be the one Claude started in, and
 * Claude may change its encoding again, so a miss looks the session id up in every project: the
 * id is a UUID herdr reports, so at most one file answers to it.
 */

import { createHash } from "node:crypto";
import { lstat, readFile, readdir, readlink, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { darwinProcess } from "../../platform/darwin-process.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { processAlive } from "../../platform/process-start.ts";
import { jobProcessesBelow, type JobProcess } from "../../platform/foreground-job.ts";
import { descendantProcesses, type ProcessRow } from "../../platform/windows-processes.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { claudeAttachArgs, isClaudeCliScript, isNodeExecutable } from "./claude-argv.ts";
import { transcriptContinuation } from "./claude-transcript-owner.ts";
import { ConversationReadPending, ConversationUnavailable } from "../common/conversation-shared.ts";
import { absent, AmbiguousClaudeStore, attachClientJob, attachedJobs, claudeMovedSession, claudeProcessRecord, claudesAtTerminal, claudeStoreKey, defaultClaudeConfigDir, environSource, isClaudeExecutable, isClaudeProcess, knownClaudeStores, MAX_JOB_STATE_BYTES, openClaudeFile, overrideSource, ownedClaudeFile, processClaudeConfigDir, processDirs, processRead, readSmallFile, recordState, SESSION_ID, type ClaudeSource, type SourceRead } from "./claude-sessions.ts";

const MAX_PROJECT_NAME = 200;

/**
 * The Claude processes under a Windows pane's shell, from the process table: herdr and herdr-core
 * name only the shell in front there (windows-processes.ts). The nearest one, and any other not
 * started by it (two of them: which one a session belongs to cannot be told). The native claude.exe
 * the shell started can run the session in a child claude.exe, and only that child writes the PID
 * record: a Claude with no record file in any store hands over to the nearest Claudes below it that
 * have one (windowsLaunchedClaude). Null when the table says nothing, which is no proof that no
 * Claude runs there.
 */
export async function windowsShellClaude(shellPid: number, table: () => Promise<ProcessRow[]> = recentProcessTable, home = userHome()): Promise<{ pid: number; argv: string[] }[] | null> {
  const rows = await table();
  if (rows.length === 0) return null;
  const claude = nearestOf(rows, descendantProcesses(rows, shellPid).filter(isClaudeProcess));
  return (await Promise.all(claude.map((entry) => windowsLaunchedClaude(entry, rows, home)))).flat();
}

function nearestOf<T extends { pid: number }>(rows: readonly ProcessRow[], claude: T[]): T[] {
  const first = claude[0];
  if (first === undefined) return [];
  const below = new Set(descendantProcesses(rows, first.pid).map((entry) => entry.pid));
  return claude.filter((entry) => entry === first || !below.has(entry.pid));
}

/**
 * The Claude that runs the session `entry` started: `entry` itself, unless it has no PID record file
 * in any store and a Claude below it has one: then the nearest such Claude and any other that one
 * did not start, whatever their records say (the callers check them, and refuse a store that cannot
 * be told). Only a file's presence counts: a torn or leftover record still marks the Claude that
 * runs the session, so a Claude that one started (`claude -p`) never takes its place, and a Claude
 * beside it with no record is still told apart from none. A `claude attach` client writes no record
 * and names its session by its job: it counts as one that has a record, so it never hands over and
 * is never passed over.
 */
async function windowsLaunchedClaude(entry: { pid: number; argv: string[] }, rows: readonly ProcessRow[], home: string): Promise<{ pid: number; argv: string[] }[]> {
  const inner = descendantProcesses(rows, entry.pid).filter(isClaudeProcess);
  const named = async (claude: { pid: number; argv: string[] }) => claudeAttachArgs(claude.argv) !== null || hasRecordFile(home, claude.pid);
  if (inner.length === 0 || await named(entry)) return [entry];
  const recorded = await Promise.all(inner.map(named));
  const holders = inner.filter((_, index) => recorded[index]);
  return holders.length > 0 ? nearestOf(rows, holders) : [entry];
}

/** Whether any store Claude may use has a PID record file of `pid`, readable or not; one that cannot be looked at counts as there. */
async function hasRecordFile(home: string, pid: number): Promise<boolean> {
  const found = await Promise.all((await knownClaudeStores(home)).map((store) => lstat(join(store, "sessions", `${pid}.json`)).then(() => true, (error: unknown) => !absent(error))));
  return found.includes(true);
}

/**
 * The Claude below a herdr-core terminal's foreground process, in its job (foreground-job.ts): a
 * launcher or script that runs Claude as its child (#3009). Only one Claude there is taken: with two,
 * which one the terminal shows cannot be told, and none is. Null when the job cannot be read.
 */
export async function jobClaude(pid: number): Promise<JobProcess[] | null> {
  const job = await jobProcessesBelow(pid);
  if (job === null) return null;
  const claude = claudesAtTerminal(job.filter((entry) => isClaudeProcess({ name: entry.name, argv: entry.argv, ...(entry.argv[0] === undefined ? {} : { argv0: entry.argv[0] }) })));
  return claude.length === 1 ? claude : [];
}

/** Java's String.hashCode, which Claude Code uses for the suffix of a long name. */
function stringHash(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash << 5) - hash + text.charCodeAt(i) | 0;
  return hash;
}

export function claudeProjectDir(cwd: string): string {
  const folder = cwd.normalize("NFC");
  const name = folder.replace(/[^a-zA-Z0-9]/g, "-");
  if (name.length <= MAX_PROJECT_NAME) return name;
  return `${name.slice(0, MAX_PROJECT_NAME)}-${Math.abs(stringHash(folder)).toString(36)}`;
}

async function folderIdentity(path: string): Promise<string> {
  try { return claudeStoreKey(path, await stat(path, { bigint: true })); } catch { return claudeStoreKey(path, null); }
}

/**
 * Whether `dir` is the only store holding a live PID record of `pid` among `dir` and the stores
 * Claude may use (knownClaudeStores). A record names the process, not the store it writes: a store
 * copied while Claude ran (`cp -r ~/.claude ~/.claude-work`) holds the same live record, so two
 * holders prove neither. A record that is there but cannot be read leaves the answer unknown: false.
 */
export async function claudeRecordOnlyIn(
  home: string,
  pid: number,
  dir: string,
  platform: string = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
): Promise<boolean> {
  const wanted = await folderIdentity(dir);
  const stores = new Map<string, string>([[wanted, dir]]);
  for (const store of await knownClaudeStores(home)) {
    const key = await folderIdentity(store);
    if (!stores.has(key)) stores.set(key, store);
  }
  const states = await Promise.all([...stores.values()].map((store) => recordState(home, pid, store, platform, table)));
  if (states.includes("unknown")) return false;
  const holders = [...stores.keys()].filter((_, index) => states[index] === "holds");
  return holders.length === 1 && holders[0] === wanted;
}

export async function processClaudeSource(
  pid: number,
  argv: readonly string[] = [],
  home = userHome(),
  platform: string = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
): Promise<ClaudeSource> {
  return (await processRead(pid, argv, home, platform, table)).source;
}

/**
 * The store source a terminal herdr-core starts inherits: the environment of its core process
 * (`server.status`'s pid), which hc hands every shell it starts (a terminal's own env aside): read
 * from /proc on Linux and with sysctl on macOS (same user only). Windows lets no one read it, so the
 * bridge server's own (`env`) stands in, as for herdr.
 */
export async function processLaunchSource(pid: number, platform: string = process.platform, proc = "/proc", env: Record<string, string | undefined> = process.env): Promise<ClaudeSource> {
  if (platform !== "linux" && platform !== "darwin") return env["CLAUDE_CONFIG_DIR"] === undefined ? { state: "absent" } : overrideSource(env["CLAUDE_CONFIG_DIR"]);
  let environ: string | null = null;
  try { environ = platform === "linux" ? await readFile(join(proc, String(pid), "environ"), "utf8") : darwinProcess.environment(pid); } catch { /* gone, or not ours */ }
  // read empty: a process gone or not ours, not one without the variable
  if (!environ) return { state: "unreadable" };
  return (await environSource(environ)).source;
}

const launchSources = new Map<string, { inodes: string; source: ClaudeSource }>();

/**
 * The store source a new herdr tab inherits: the environment of the herdr server listening on
 * `socket`, which every shell it starts is handed (a tab's own env aside). A pane's shell does not
 * say it: it may have dropped or changed the variable herdr handed down. On Linux, the processes
 * holding that listening socket, each read in full from /proc, all the same source (unreadable when
 * none is found or they differ), kept while the socket's inode stays the same: a process's
 * environment does not change, and a restarted herdr listens on a new socket. macOS and Windows let
 * no one find herdr's environment, so the bridge server's own (`env`) stands in: both are
 * usually started from the same login. The resume route checks the store the new Claude came up
 * on either way, which also catches a shell startup file that exports the variable.
 */
export async function herdrLaunchSource(socket: string, platform: string = process.platform, proc = "/proc", env: Record<string, string | undefined> = process.env): Promise<ClaudeSource> {
  const unreadable: ClaudeSource = { state: "unreadable" };
  if (platform !== "linux") return env["CLAUDE_CONFIG_DIR"] === undefined ? { state: "absent" } : overrideSource(env["CLAUDE_CONFIG_DIR"]);
  try {
    // Num RefCount Protocol Flags Type St Inode Path; the listening one has __SO_ACCEPTCON
    const inodes = new Set((await readFile(join(proc, "net", "unix"), "utf8")).split("\n").slice(1)
      .map((line) => line.trim().split(/\s+/))
      .filter((fields) => fields.length >= 8 && fields[3] === "00010000" && fields.slice(7).join(" ") === socket)
      .map((fields) => `socket:[${fields[6]}]`));
    if (inodes.size === 0) return unreadable;
    const cacheKey = `${proc}\0${socket}`;
    const inodeKey = [...inodes].sort().join(",");
    const known = launchSources.get(cacheKey);
    if (known?.inodes === inodeKey) return known.source;
    const sources: ClaudeSource[] = [];
    for (const entry of await readdir(proc)) {
      if (!/^\d+$/.test(entry)) continue;
      let fds: string[];
      try { fds = await readdir(join(proc, entry, "fd")); } catch { continue; /* gone, or not ours */ }
      for (const fd of fds) {
        let target: string;
        try { target = await readlink(join(proc, entry, "fd", fd)); } catch { continue; }
        if (!inodes.has(target)) continue;
        let environ = "";
        try { environ = await readFile(join(proc, entry, "environ"), "utf8"); } catch { /* read as empty: unreadable */ }
        sources.push((await environSource(environ)).source);
        break;
      }
    }
    const first = sources[0];
    if (first === undefined || sources.some((source) => JSON.stringify(source) !== JSON.stringify(first))) return unreadable;
    if (first.state !== "unreadable") launchSources.set(cacheKey, { inodes: inodeKey, source: first });
    return first;
  } catch {
    return unreadable;
  }
}

export type PaneProcess = { pid: number; name?: string | null; argv0?: string | null; argv?: readonly string[] | null };

export async function paneClaudeSource(
  processes: readonly PaneProcess[],
  home = userHome(),
  platform: string = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
): Promise<ClaudeSource | null> {
  const claude = processes.filter((entry) => isClaudeProcess({ name: entry.name ?? undefined, argv0: entry.argv0 ?? undefined, argv: entry.argv ?? undefined }));
  if (claude.length === 0) return null;
  if (claude.length > 1) return { state: "ambiguous" };
  const only = claude[0]!;
  return processClaudeSource(only.pid, only.argv ?? [only.argv0 ?? only.name ?? ""], home, platform, table);
}

/**
 * The store a source lists and resumes in: its directory, how a resumed Claude is told it (`env`:
 * the variable to export; null: none, as the source had none), its key, a hash of the store's
 * identity (claudeStoreKey) and of that choice, its place, a hash of the identity alone (neither
 * says anything of the path), and whether the choice is known (`chosen`). An implicit ~/.claude
 * and one exported by name are two keys, one place: Claude reads its settings and sign-in by the
 * choice, and writes its transcripts to the place. A
 * Windows ~/.claude found by its PID record (`store`: how it was chosen cannot be told there) is
 * resumed with none exported, which reaches ~/.claude again. `project` is the folder under `projects/`
 * the source's CLAUDE_CODE_PROJECT_DIR_NAME names, null for the cwd's. A pane with no Claude (`null`) has the
 * server's default store. Null when the source cannot be told: never the default store in its place.
 */
export async function claudeStoreOf(
  source: ClaudeSource | null,
  home = userHome(),
  env: Record<string, string | undefined> = process.env,
): Promise<{ dir: string; env: { CLAUDE_CONFIG_DIR: string } | null; key: string; place: string; chosen: boolean; project: string | null } | null> {
  const chosen = source ?? (env["CLAUDE_CONFIG_DIR"] === undefined ? { state: "absent" as const } : { state: "override" as const, dir: env["CLAUDE_CONFIG_DIR"] });
  let dir: string;
  let launch: { CLAUDE_CONFIG_DIR: string } | null;
  let how: string;
  switch (chosen.state) {
    case "override": dir = chosen.dir || join(home, ".claude"); launch = { CLAUDE_CONFIG_DIR: chosen.dir }; how = chosen.dir === "" ? "empty" : "explicit"; break;
    case "absent": dir = join(home, ".claude"); launch = null; how = "implicit"; break;
    case "store": dir = chosen.dir; launch = null; how = "unknown"; break;
    case "ambiguous": case "unreadable":
    default: return null;
  }
  let id: { dev: bigint; ino: bigint } | null = null;
  try { id = await stat(dir, { bigint: true }); } catch {}
  const identity = claudeStoreKey(dir, id);
  const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 24);
  const project = chosen.state === "override" ? chosen.project ?? null : null;
  return { dir, env: launch, key: hash(`${how}\0${identity}`), place: hash(`place\0${identity}`), chosen: how !== "unknown", project };
}

/** The project folder a Claude process's environment names (ClaudeSource `project`), or null for its cwd's. */
export async function processClaudeProjectName(
  pid: number,
  argv: readonly string[] = [],
  home = userHome(),
  platform: string = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
): Promise<string | null> {
  const { source } = await processRead(pid, argv, home, platform, table);
  return source.state === "override" ? source.project ?? null : null;
}

/**
 * Whether `/proc/<pid>/status` shows that `pid` runs solely as this user (all four Uid fields
 * match, ruling out setuid and other users' processes) and was started directly by a hinted
 * process whose environment was read (#5103: non-dumpable sandbox supervisors such as `nono`).
 */
async function sameUidHintedChild(proc: string, pid: number, hintedPids: ReadonlySet<number>): Promise<boolean> {
  const uid = process.getuid?.();
  if (uid === undefined || hintedPids.size === 0) return false;
  let status: string;
  try { status = await readFile(join(proc, String(pid), "status"), "utf8"); } catch { return false; }
  const ppid = /^PPid:[ \t]+(\d+)[ \t]*$/m.exec(status);
  const uids = /^Uid:[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]*$/m.exec(status);
  if (ppid === null || uids === null) return false;
  const own = String(uid);
  return hintedPids.has(Number(ppid[1])) && uids.slice(1, 5).every((field) => field === own);
}

/**
 * The store of a Claude the pane's processes cannot show (#3931): a sandbox wrapper such as
 * `bwrap --new-session` runs it in a session of its own, outside the pane's job. herdr's agent hint,
 * HERDR_AGENT=claude, marks the foreground processes the wrapper put in front of it, and their
 * CLAUDE_CONFIG_DIR is the store they hand Claude, read as a Claude process's own (Linux only).
 * Check the kernel's executable path before discounting a hint: `exec -a claude` changes argv[0],
 * not the executable or the script it runs. For Node, also check its script. Only the whole
 * foreground job counts, not herdr-core's leader alone.
 * An unreadable live process may carry the hint and another store. Refuse to guess if we found
 * any hinted wrapper, or if the caller already expected a wrapper in the job — except a
 * non-dumpable child whose `/proc/<pid>/status` shows all four UIDs are ours and whose `PPid` is
 * a hinted process that was read (#5103).
 */
export async function hintedClaudeSource(processes: readonly { pid?: number | null }[], { proc = "/proc", requireReadable = true } = {}): Promise<(SourceRead & { pids: readonly number[] }) | null> {
  if (process.platform !== "linux") return null;
  const reads: { pid: number; read: SourceRead }[] = [];
  const unread: number[] = [];
  for (const { pid } of processes) {
    if (typeof pid !== "number") continue;
    const processDir = join(proc, String(pid));
    let environ = "";
    try { environ = await readFile(join(processDir, "environ"), "utf8"); } catch { /* read as empty */ }
    // read empty: gone, or not ours to read, which may hide the hint and another store
    if (environ === "") {
      if (processAlive(pid)) unread.push(pid);
      continue;
    }
    if (!environ.split("\0").includes("HERDR_AGENT=claude")) continue;
    const executable = (await readlink(join(processDir, "exe")).catch(() => "")).replace(/ \(deleted\)$/, "");
    if (isClaudeExecutable(executable) || /\/claude\/versions\/\d+\.\d+\.\d+$/.test(executable)) continue;
    if (isNodeExecutable(executable)) {
      const [, script] = (await readFile(join(processDir, "cmdline"), "utf8").catch(() => "")).split("\0");
      if (isClaudeCliScript(script)) continue;
    }
    reads.push({ pid, read: await environSource(environ) });
  }
  if (unread.length > 0 && (requireReadable || reads.length > 0)) {
    const hintedPids = new Set(reads.map(({ pid }) => pid));
    for (const pid of unread) {
      if (!await sameUidHintedChild(proc, pid, hintedPids)) throw new AmbiguousClaudeStore(pid);
    }
  }
  const first = reads[0];
  if (first === undefined) return null;
  const differs = reads.find(({ read }) => read.source.state === "unreadable" || JSON.stringify(read) !== JSON.stringify(first.read));
  if (differs !== undefined) throw new AmbiguousClaudeStore(differs.pid);
  return { ...first.read, pids: reads.map(({ pid }) => pid) };
}

async function isFile(path: string): Promise<boolean> {
  try { return await ownedClaudeFile(path); } catch (error) { if (absent(error)) return false; throw error; }
}

const found = new Map<string, string>();

/** How much of a transcript's end is read for a `continued-in` record: only metadata follows one. */
const CONTINUED_TAIL_BYTES = 64 * 1024;

async function transcriptTail(path: string): Promise<{ text: string; identity: string } | null> {
  try {
    const file = await openClaudeFile(path);
    // the lookup had just accepted it: without a proof its reader would open whatever the path names by then
    if (file === null) throw new ConversationReadPending();
    try {
      const info = await file.stat({ bigint: true });
      const size = Number(info.size);
      const start = Math.max(0, size - CONTINUED_TAIL_BYTES);
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
      const text = buffer.subarray(0, bytesRead).toString("utf8");
      return { text: start > 0 ? text.slice(text.indexOf("\n") + 1) : text, identity: `${info.dev}:${info.ino}` };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof ConversationReadPending) throw error;
    return null;
  }
}

/**
 * The session Claude continued in, when this transcript ends in a `continued-in` record with no
 * user or assistant turn after it. Only the file's tail is read, since this runs on every lookup.
 * A file that cannot be read names no continuation: its own reader reports the failure.
 */
async function continuedInSession(path: string): Promise<{ next: string | null; identity: string | null }> {
  const tail = await transcriptTail(path);
  if (tail === null) return { next: null, identity: null };
  return { next: transcriptContinuation(tail.text, basename(path, ".jsonl")), identity: tail.identity };
}

/**
 * `/resume` of a session running in the background parks the pane on a continuation that never
 * gets a transcript; the conversation lives in the job's own `<8 hex>-*.jsonl` of the same project,
 * whose id the command prints as `running in the background (<8 hex>)`. Only an unambiguous
 * single match is taken, and the job's state.json, when it names a transcript, must agree.
 */
async function backgroundJobTranscript(path: string, configDir: string): Promise<string | null> {
  const text = (await transcriptTail(path))?.text ?? null;
  if (text === null) return null;
  let pending: string | undefined;
  let id: string | undefined;
  for (const line of text.split("\n")) {
    let type: unknown;
    try { type = (JSON.parse(line) as { type?: unknown }).type; } catch {}
    if (type === "continued-in") {
      id = pending;
      pending = undefined;
    } else {
      pending = [...line.matchAll(/running in the background \(([0-9a-f]{8})\)/g)].at(-1)?.[1] ?? pending;
    }
  }
  if (id === undefined) return null;
  let matches: string[];
  try {
    matches = (await readdir(dirname(path))).filter((name) => name.startsWith(`${id}-`) && name.endsWith(".jsonl"));
  } catch { return null; }
  if (matches.length !== 1) return null;
  const job = join(dirname(path), matches[0]!);
  try {
    // bounded, and no FIFO or link in its place: a state that cannot be read so cannot agree (#1876)
    const raw = await readSmallFile(join(configDir, "jobs", id, "state.json"), MAX_JOB_STATE_BYTES);
    if (raw === null) return null;
    const state = JSON.parse(raw) as { linkScanPath?: unknown };
    if (typeof state.linkScanPath === "string" && state.linkScanPath !== job) return null;
  } catch (error) {
    if (!(error instanceof SyntaxError || absent(error))) return null;
  }
  return await isFile(job) ? job : null;
}

/** How much of a transcript's start is read for the session it was branched from: a branch's first record carries it after the message. */
const BRANCH_HEAD_BYTES = 1024 * 1024;
const MAX_BRANCH_DEPTH = 8;
const MAX_BRANCH_PARENTS = 256;
const branchParents = new Map<string, { dev: number; ino: number; length: number; digest: string; parent: string | null }>();
const headDigest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/**
 * The session `/branch` copied this transcript from: Claude Code (2.1.311) writes the conversation so far into a
 * new transcript in the same project, each copied record carrying `forkedFrom.sessionId`, and goes on in it. Only
 * the first conversation record (user or assistant) decides, and only when it is the file's own session's: Null when
 * it names no such session, belongs to another, or is not within BRANCH_HEAD_BYTES (no guess on a cut record).
 * Non-blocking and no symlinks, as readSmallFile.
 */
async function branchedFrom(path: string): Promise<string | null> {
  let file;
  try {
    file = await openClaudeFile(path);
  } catch { return null; }
  if (file === null) return null;
  try {
    const info = await file.stat();
    const known = branchParents.get(path);
    if (known && known.dev === info.dev && known.ino === info.ino && info.size >= known.length) {
      const head = Buffer.alloc(known.length);
      const { bytesRead } = await file.read(head, 0, head.length, 0);
      if (bytesRead === head.length && headDigest(head) === known.digest) return known.parent;
    }
    const bytes = Buffer.alloc(Math.min(info.size, BRANCH_HEAD_BYTES));
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const own = basename(path, ".jsonl");
    let end = 0;
    for (let next = bytes.indexOf(10, 0); next !== -1 && next < length; end = next + 1, next = bytes.indexOf(10, end)) {
      const line = bytes.subarray(end, next).toString("utf8");
      // every record is read as JSON reads it: a key written with escapes (`"\u0074ype"`) is the same key (#2130)
      if (line.trim() === "") continue;
      let entry: { type?: unknown; sessionId?: unknown; forkedFrom?: { sessionId?: unknown } | null };
      try { entry = JSON.parse(line); } catch { return null; }
      if (entry.type !== "user" && entry.type !== "assistant") continue;
      const parent = entry.forkedFrom?.sessionId;
      const answer = entry.sessionId === own && typeof parent === "string" && SESSION_ID.test(parent) ? parent : null;
      if (branchParents.size >= MAX_BRANCH_PARENTS) branchParents.delete(branchParents.keys().next().value!);
      branchParents.set(path, { dev: info.dev, ino: info.ino, length: next + 1, digest: headDigest(bytes.subarray(0, next + 1)), parent: answer });
      return answer;
    }
    return null;
  } catch {
    return null;
  } finally { await file.close(); }
}

export function forgetClaudeSessions(): void {
  found.clear();
  branchParents.clear();
  attachedJobs.clear();
  processDirs.clear();
  launchSources.clear();
}

export function forgetClaudeSessionFile(path: string): void {
  branchParents.delete(path);
  for (const [key, value] of found) if (value === path) found.delete(key);
}

/** The last `max` bytes of a Claude record, read as readSmallFile reads one. */
async function readClaudeFileTail(path: string, max: number): Promise<string> {
  const file = await openClaudeFile(path);
  if (file === null) throw Object.assign(new Error("Unverified Claude record"), { code: "EACCES" });
  try {
    const info = await file.stat();
    const start = Math.max(0, info.size - max);
    const bytes = Buffer.alloc(info.size - start);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, start + length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    // from the file's start, its first line is whole: a blank line ahead keeps it a line the caller reads
    return `${start === 0 ? "\n" : ""}${bytes.subarray(0, length).toString("utf8")}`;
  } finally { await file.close(); }
}

const HISTORY_TAIL_BYTES = 256 * 1024;
const PASTE_CACHE_MAX_BYTES = 4 * 1024 * 1024;
const TRANSCRIPT_TAIL_BYTES = 1024 * 1024;

/**
 * Whether Claude Code's input box, holding only `box`, one folded paste (`[Pasted text #2 +12 lines]`), is `sent`,
 * the chat's own message, put back by Claude after the turn it began was stopped (#3563). The words of the box are
 * no proof: anyone's paste of as many lines reads the same. Claude's own records are: the last prompt the pane's
 * session wrote to `history.jsonl` is that one paste holding exactly `sent` (inline, or in `paste-cache/<hash>.txt`
 * when long), and Claude puts a stopped prompt's paste back under the next number with the same line count, while
 * any paste after it takes a later one (both measured on 2.1.330). A turn that went on is no stop: the paste a person
 * makes after its answer takes that same next number, so the session's transcript must hold no reply after its last
 * prompt, as when Claude dropped the turn before answering. Anything else, or a record that cannot be read: false.
 */
export async function claudeRestoredPaste(
  processes: readonly { pid: number; name?: string | null; argv0?: string | null; argv?: readonly string[] | null; cwd?: string | null }[],
  box: string, sent: string, home = userHome(),
): Promise<boolean> {
  const shown = /^\[Pastedtext#(\d+)((?:\+\d+lines?)?)\]$/.exec(box.replace(/^❯/, "").replace(/\s+/g, ""));
  const claude = processes.filter((entry) => isClaudeProcess({ name: entry.name ?? undefined, argv0: entry.argv0 ?? undefined, argv: entry.argv ?? undefined }));
  if (shown === null || claude.length !== 1) return false;
  const number = Number(shown[1]) - 1;
  const only = claude[0]!;
  try {
    const dir = await processClaudeConfigDir(only.pid, only.argv ?? [only.argv0 ?? only.name ?? ""], home) || defaultClaudeConfigDir(home);
    const record = await claudeProcessRecord(home, only.pid, dir);
    // a conversation that moved to a background job has its input box drawn by that job, whose pastes this record does not tell
    if (record === null || record.parkedJobId !== null) return false;
    const session = record.sessionId;
    const lines = (await readClaudeFileTail(join(dir, "history.jsonl"), HISTORY_TAIL_BYTES)).split("\n");
    let last: Record<string, unknown> | undefined;
    // the first line of the tail may be cut: it is never read as a prompt
    for (let index = lines.length - 1; index > 0 && last === undefined; index--) {
      try {
        const entry: unknown = JSON.parse(lines[index]!);
        if (entry !== null && typeof entry === "object" && "sessionId" in entry && entry.sessionId === session) last = entry as Record<string, unknown>;
      } catch { /* a line being written, or no prompt */ }
    }
    if (typeof last?.display !== "string" || last.display.replace(/\s+/g, "") !== `[Pastedtext#${number}${shown[2]}]`) return false;
    const pastes = last.pastedContents !== null && typeof last.pastedContents === "object" ? Object.values(last.pastedContents) : [];
    const paste: unknown = pastes.length === 1 ? pastes[0] : null;
    if (paste === null || typeof paste !== "object" || !("id" in paste) || paste.id !== number || !("type" in paste) || paste.type !== "text") return false;
    const content = "content" in paste && typeof paste.content === "string" ? paste.content
      : "contentHash" in paste && typeof paste.contentHash === "string" && /^[0-9a-f]{8,128}$/.test(paste.contentHash)
        ? await readSmallFile(join(dir, "paste-cache", `${paste.contentHash}.txt`), PASTE_CACHE_MAX_BYTES) : null;
    const lf = (text: string): string => text.replace(/\r\n?/g, "\n");
    // Claude keeps a paste with each tab as four spaces
    if (content === null || lf(content) !== lf(sent).replace(/\t/g, "    ")) return false;
    const project = await processClaudeProjectName(only.pid, only.argv ?? [only.argv0 ?? only.name ?? ""], home);
    const transcript = await claudeTranscriptFile(home, session, [only.cwd], dir, null, undefined, project);
    if (transcript === null) return false;
    const records = (await readClaudeFileTail(transcript, TRANSCRIPT_TAIL_BYTES)).split("\n");
    for (let index = records.length - 1; index > 0; index--) {
      let entry: unknown;
      // a record being written may be the reply: only a blank line is passed over
      try { entry = JSON.parse(records[index]!); } catch { if (records[index]!.trim() === "") continue; return false; }
      if (entry === null || typeof entry !== "object" || !("type" in entry)) continue;
      if (entry.type === "assistant") return false;
      if (entry.type === "user" && "origin" in entry && entry.origin !== null && typeof entry.origin === "object" && "kind" in entry.origin && entry.origin.kind === "human") return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * What the pane's one Claude process says in its PID record it waits on in its terminal (claudeProcessRecord), or null:
 * none said, no single Claude process, or a record that cannot be trusted. A `claude attach` client keeps no record: the
 * background worker that runs its job does, with `kind: "bg"` and that job's `jobId` (Claude Code 2.1.330 writes them, and
 * matches a job's worker by them); only one live worker of the job counts. So does the worker of a job the conversation
 * moved to, while the pane is proven to show it (claudeMovedSession).
 */
export async function claudeForegroundWaiting(
  processes: readonly { pid: number; name?: string | null; argv0?: string | null; argv?: readonly string[] | null }[],
  home = userHome(),
): Promise<string | null> {
  const claude = processes.filter((entry) => isClaudeProcess({ name: entry.name ?? undefined, argv0: entry.argv0 ?? undefined, argv: entry.argv ?? undefined }));
  if (claude.length !== 1) return null;
  const only = claude[0]!;
  try {
    const dir = await processClaudeConfigDir(only.pid, only.argv ?? [only.argv0 ?? only.name ?? ""], home) || defaultClaudeConfigDir(home);
    // as claudeForegroundSession tells them: `attach` behind options in a background session's own Claude is no client
    const attach = await attachClientJob(dir, only.pid, only.argv);
    if (attach === null) {
      const record = await claudeProcessRecord(home, only.pid, dir);
      if (record === null || record.parkedJobId === null) return record?.waitingFor ?? null;
      const shown = (await claudeMovedSession(dir, only.pid, record))?.shown;
      return shown?.shows === "job" ? shown.worker.waitingFor : null;
    }
    if (attach.job === null) return null;
    const pids = (await readdir(join(dir, "sessions"))).flatMap((name) => /^[1-9]\d*\.json$/.test(name) ? [Number(name.slice(0, -5))] : []);
    const records = await Promise.all(pids.map((pid) => claudeProcessRecord(home, pid, dir, process.platform, recentProcessTable, "none", "bg")));
    const workers = records.filter((record) => record?.jobId === attach.job);
    return workers.length === 1 ? workers[0]!.waitingFor : null;
  } catch {
    return null;
  }
}

/**
 * A verified foreground selection wins over a hook even before its first message. A bare session
 * hint alone can only replace a missing, print-mode or branch origin transcript. `/branch` moves the
 * process to a copy of the conversation, and Herdr's report can stay on the session it was copied
 * from (#2020): the live session's transcript is taken when its records say they were branched
 * from this one (or from a branch of it) in the same project. A live session that is no branch of
 * it, as after a `/resume` back, changes nothing.
 */
export async function claudeTranscriptFile(
  home: string, session: string, cwds: readonly (string | null | undefined)[], configDir = join(home, ".claude"),
  evidence: string | { readonly selected: string | null } | null = null,
  proofs?: Map<string, string>, projectName: string | null = null,
): Promise<string | null> {
  const projects = join(configDir, "projects");
  // the folder the process's CLAUDE_CODE_PROJECT_DIR_NAME names (claudeProjectDirName) is where it writes, before any cwd's
  const ownFolders = [...projectName === null ? [] : [projectName], ...cwds.flatMap((cwd) => cwd ? [claudeProjectDir(cwd)] : [])]
    .map((folder) => join(projects, folder));
  const locate = async (id: string): Promise<string | null> => {
    const file = `${id}.jsonl`;
    for (const folder of ownFolders) {
      const path = join(folder, file);
      if (await isFile(path)) return path;
    }
    const key = `${projects}\0${id}`;
    const known = found.get(key);
    if (known !== undefined && await isFile(known)) return known;
    found.delete(key);
    let entries: string[];
    try { entries = await readdir(projects); } catch (error) { if (absent(error)) return null; throw error; }
    const checks = await Promise.allSettled(entries.map(async (entry) => {
      const path = join(projects, entry, file);
      return await isFile(path) ? path : null;
    }));
    for (const check of checks) {
      if (check.status === "fulfilled" && check.value !== null) { found.set(key, check.value); return check.value; }
    }
    const failed = checks.find((check) => check.status === "rejected");
    if (failed) throw failed.reason;
    return null;
  };

  const follow = async (start: string, seen: Set<string>, from?: string, prove = true): Promise<string | null> => {
    // this walk's own reads: the path it returns carries this walk's proof, or none, never another walk's
    const walk = new Map<string, string>();
    const settle = (found: string): string => {
      proofs?.delete(found);
      const identity = walk.get(found);
      if (prove && identity !== undefined) proofs?.set(found, identity);
      return found;
    };
    seen.add(start);
    let path = from ?? await locate(start);
    while (path !== null) {
      const { next, identity } = await continuedInSession(path);
      if (identity !== null) walk.set(path, identity);
      if (next === null || seen.has(next) || basename(path, ".jsonl") === selected) return settle(path);
      seen.add(next);
      // a branch's continuation goes on beside it: the same id in a project an earlier cwd names is another
      // conversation (#2130). One whose file is not there keeps the transcript that named it, unless a
      // /resume of a background session names that job's own transcript
      const beside = join(dirname(path), `${next}.jsonl`);
      const nextPath = (from !== undefined && await isFile(beside) ? beside : await locate(next)) ?? await backgroundJobTranscript(path, configDir);
      if (nextPath === null) return settle(path);
      path = nextPath;
    }
    return null;
  };

  const seen = new Set<string>();
  const selected = typeof evidence === "string" ? undefined : evidence?.selected;
  const live = typeof evidence === "string" ? evidence : selected ?? null;
  if (selected && selected !== session) {
    if (!SESSION_ID.test(selected)) throw new ConversationUnavailable("no_session_id");
    const file = await ownTranscript(ownFolders, selected);
    if (!file) return null;
    // A /resume can select a branch of a third session. Its parent need not be the stale hook's session.
    const entrypoint = await lastEntrypoint(file);
    if (entrypoint?.startsWith("sdk")) throw new ConversationUnavailable("no_session_id");
    return follow(selected, seen, file);
  }
  const path = await follow(session, seen);
  if (selected === null && path && await printModeTranscript(path)) throw new ConversationUnavailable("no_session_id");
  // a Claude started inside the pane inherits HERDR_PANE_ID and can take Herdr's report of the pane: a session
  // with no transcript, or one print mode wrote, is no conversation of the pane's own Claude (#3260)
  // the live session is looked for only where the pane's conversation can be: beside the report, or with no
  // report in the folder its environment names and those of the pane's own cwds, never in another project
  const folders = path !== null ? [dirname(path)] : ownFolders;
  const own = await ownSessionInstead(path, live, seen, folders, follow);
  if (own !== null) return own;
  if (path === null || live === null || !SESSION_ID.test(live) || seen.has(live)) return path;
  // a branch stays in its project: only that folder is looked in, and what cannot be read there is no evidence of one
  const inProject = async (id: string): Promise<string | null> => {
    const candidate = join(dirname(path), `${id}.jsonl`);
    try { return await isFile(candidate) ? candidate : null; } catch { return null; }
  };
  const livePath = await inProject(live);
  let branch = livePath;
  for (let depth = 0; branch !== null && depth < MAX_BRANCH_DEPTH; depth++) {
    const parent = await branchedFrom(branch);
    if (parent === null) return path;
    if (seen.has(parent)) {
      // from the very file found to be the branch: the same id may name another file elsewhere
      // the branch was told by branchedFrom's own read, not this tail's: the path it gives carries no proof (#3402)
      try { return await follow(live, seen, livePath!, false) ?? path; } catch { return path; }
    }
    branch = await inProject(parent);
  }
  return path;
}

const ENTRYPOINT_TAIL_BYTES = 256 * 1024;

/**
 * The `entrypoint` the newest record within a transcript's last ENTRYPOINT_TAIL_BYTES names ("cli", "sdk-cli"),
 * or null when none does or the file cannot be read. Whole records only, read as JSON reads them (#2130).
 * Non-blocking and no symlinks, as branchedFrom.
 */
async function lastEntrypoint(path: string): Promise<string | null> {
  let file;
  try {
    file = await openClaudeFile(path);
  } catch { return null; }
  if (file === null) return null;
  try {
    const info = await file.stat();
    const length = Math.min(info.size, ENTRYPOINT_TAIL_BYTES);
    const bytes = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await file.read(bytes, read, length - read, info.size - length + read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    const lines = bytes.subarray(0, read).toString("utf8").split("\n");
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index]!.trim();
      if (line === "") continue;
      let entry: { entrypoint?: unknown };
      try { entry = JSON.parse(line); } catch { continue; }
      if (typeof entry?.entrypoint === "string") return entry.entrypoint;
    }
    return null;
  } catch {
    return null;
  } finally { await file.close(); }
}

/** Print mode and the SDK (`claude -p`) write an `sdk-…` entrypoint. */
async function printModeTranscript(path: string): Promise<boolean> {
  return (await lastEntrypoint(path))?.startsWith("sdk") === true;
}

/**
 * The transcript of the session the pane's Claude process names in its PID record (`live`), in place of the one
 * Herdr reports, when that report cannot be the pane's conversation: no project holds its transcript, or print
 * mode or the SDK wrote its newest records. A Claude started inside the pane (`claude -p` from a hook, a script or
 * the agent itself) inherits HERDR_PANE_ID, and its SessionStart can take the pane's report (#3260). Null keeps
 * the answer as it was: no PID record, a live session the report's chain already holds, a live session with no
 * transcript either or, beside a print-mode report, one print mode wrote too; an interactive report always stands,
 * as after a /resume back (#2020).
 */
async function ownSessionInstead(
  reported: string | null, live: string | null, seen: ReadonlySet<string>, folders: readonly string[],
  follow: (start: string, seen: Set<string>, from?: string) => Promise<string | null>,
): Promise<string | null> {
  if (live === null || !SESSION_ID.test(live) || seen.has(live)) return null;
  if (reported !== null && !await printModeTranscript(reported)) return null;
  const found = await ownTranscript(folders, live);
  if (found === null) return null;
  const path = await follow(live, new Set<string>(), found);
  if (path === null || reported === null) return path;
  return await printModeTranscript(path) ? null : path;
}

async function ownTranscript(folders: readonly string[], live: string): Promise<string | null> {
  for (const folder of folders) {
    const candidate = join(folder, `${live}.jsonl`);
    // a regular file of its own, not a link to something else, in folders the store's checks take (ownedClaudeFile):
    // its reads (transcriptTail) answer a file they refuse as pending, and that one would be refused on every read
    if (await isFile(candidate)) return candidate;
  }
  return null;
}

const claudeTempRoots = (): string[] => [...new Set([tmpdir(), "/tmp"])];

/** The `claude-<uid>` folders every session's temp folder (`claudeSessionTempDir`) lies in; none on Windows, which has no uid. */
export function claudeTempBases(uid: number | undefined = process.getuid?.()): string[] {
  return uid === undefined ? [] : claudeTempRoots().map((root) => join(root, `claude-${uid}`));
}

/**
 * The folder Claude Code keeps for a session's own files outside the project, such as the
 * `scratchpad/` it names in prose by a relative path: `<tmp>/claude-<uid>/<project>/<session>/`,
 * <project> and <session> being the transcript's folder and name. Only a `claude-<uid>` folder
 * this user owns is read (another user could make it first in a shared /tmp). Null when there is
 * none, and on Windows, which has no uid.
 */
export async function claudeSessionTempDir(
  transcript: string,
  roots: readonly string[] = claudeTempRoots(),
  uid: number | undefined = process.getuid?.(),
): Promise<string | null> {
  if (uid === undefined || !transcript.endsWith(".jsonl")) return null;
  const session = basename(transcript, ".jsonl");
  if (!SESSION_ID.test(session)) return null;
  const project = basename(dirname(transcript));
  for (const root of roots) {
    const base = join(root, `claude-${uid}`);
    try {
      if ((await stat(base)).uid !== uid) continue;
      const dir = join(base, project, session);
      if ((await stat(dir)).isDirectory()) return dir;
    } catch {}
  }
  return null;
}
