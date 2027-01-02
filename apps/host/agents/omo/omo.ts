import { constants, existsSync, fstatSync, closeSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync } from "node:fs";
import { processEnviron } from "../../platform/process-env.ts";
import { directoryEntries } from "../../platform/directory-entries.ts";
import { uptime } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { PaneProcessInfo } from "../../../../packages/protocol/runtime-api.ts";
import { paneProcessInfo, snapshotProcessInfo } from "../../herdr/client.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { readConfigText } from "../../skills/walk.ts";
import { fileAt, whileItStands } from "../../platform/file-stands.ts";
import { processAlive, processStartedAt, processStartedAtAsync, processStartIdentity } from "../../platform/process-start.ts";
import { processParent } from "../../platform/process-parent.ts";
import { descendantProcesses, freshWindowsProcessTableEntry, tryWindowsProcessTable, windowsProcessStarted, windowsTableWatermark, type ProcessRow } from "../../platform/windows-processes.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";

const OMO_PROCESS = /(^|\/)omo(\.js)?$|\/omo-ai\//;
/** node and bun run a script: the program is then the script, the first word that is not a flag */
const JS_RUNTIME = /(^|\/)(node|nodejs|bun)$/;
const SENPI_ENTRY = /\/@code-yeongyu\/senpi\/dist\/(bundle\/)?cli\.js$/;
const OMO_EXTENSION = /\/omo-ai\/plugin\/?$/;
/**
 * Only the program counts: argv[0] (omo's native binary, its SDK's claude), or the script a
 * JS runtime runs (`bun …/omo-ai/…/cli.js`, `node …/bin/omo`). An omo-ai path handed to another
 * program (`grep -q …/omo-ai/x`, `cat …/bin/omo`) is that program's argument, not omo. The word
 * is one path: a PATH list that names omo-ai's bin directory (`printf %s\n $PATH` in an rc
 * file) made a fresh shell pass for omo for a moment.
 *
 * A global bun install hoists omo's engine next to omo-ai instead of inside it
 * (`bun …/node_modules/@code-yeongyu/senpi/dist/bundle/cli.js --extension …/node_modules/omo-ai/plugin`):
 * the script is then senpi's own entry, and omo-ai shows only as the extension it loads.
 * Words after a `--` are the prompt, not options: senpi loads no extension from them.
 */
export function isOmoProcess(argv: readonly string[]): boolean {
  const words = argv.map(windowsPath);
  const runtime = JS_RUNTIME.test(words[0] ?? "");
  const at = runtime ? words.slice(1).findIndex((word) => !word.startsWith("-")) + 1 : 0;
  const program = at > 0 || !runtime ? words[at] : undefined;
  if (program === undefined || isPathList(program)) return false;
  if (OMO_PROCESS.test(program)) return true;
  if (!runtime || !SENPI_ENTRY.test(program)) return false;
  const prompt = words.indexOf("--", at);
  const options = prompt === -1 ? words : words.slice(0, prompt);
  return options.some((word, index) => options[index - 1] === "--extension" && !isPathList(word) && OMO_EXTENSION.test(word));
}

/**
 * A Windows PC's process words read as the same paths: backslashes as slashes, and a program's
 * .exe/.cmd dropped (`C:\Users\me\.bun\bin\bun.exe` is bun, `omo.cmd` is omo).
 */
function windowsPath(word: string): string {
  if (!/\\|^[A-Za-z]:[\\/]|\.(exe|cmd|bat)$/i.test(word)) return word;
  return word.replace(/\\/g, "/").replace(/\.(exe|cmd|bat)$/i, "");
}

function isPathList(word: string): boolean {
  return word.replace(/^[A-Za-z]:\//, "").includes(":");
}

export interface OmoCandidate { path: string; id: string; createdAt: number | null; store?: string; identity?: string }
export interface OmoRuntime {
  paneId: string;
  startedAt: number | null;
  paths: string[];
  ids: string[];
  /**
   * The canonical sessions roots this pane's own processes write to. A path or id
   * evidence matches only inside them: the same session id in another pane's store is
   * another session.
   */
  stores?: string[];
  /**
   * The sessions the pane's processes hold now, each bound to the canonical store that
   * holds it (undefined: an unscoped caller claim matching by id alone; null: the store
   * could not be resolved, so the claim matches no file). A claim whose file is missing
   * or unreadable still binds, so it never resolves to another store's same-id session.
   */
  claims?: { id: string; store?: string | null | undefined }[];
  /** Recognized only by verified native holders: hints and cwd/time inference never apply. */
  custom?: boolean;
  ambiguous?: boolean;
  incompleteStore?: boolean;
}

/** The files that each runtime names itself, looked through once for it: of twenty panes in one folder each asks after all the others'. */
function directIn(candidates: readonly OmoCandidate[]): (runtime: OmoRuntime) => OmoCandidate[] {
  const found = new Map<OmoRuntime, OmoCandidate[]>();
  // A structured held claim matches only inside the store that holds it (an unresolved
  // store matches nothing); a legacy unscoped claim still matches by id alone.
  const held = (runtime: OmoRuntime, file: OmoCandidate): boolean => (runtime.claims ?? []).some((claim) =>
    claim.id === file.id && (claim.store === undefined || claim.store === file.store));
  return (runtime) => {
    let own = found.get(runtime);
    if (own === undefined) found.set(runtime, own = candidates.filter((file) =>
      (runtime.stores === undefined || (file.store !== undefined && runtime.stores.includes(file.store)))
      && (runtime.paths.includes(file.path) || runtime.ids.includes(file.id) || held(runtime, file))));
    return own;
  };
}

/** A session is never selected by mtime: tool activity is not evidence of pane ownership. */
export function selectOmoTranscript(paneId: string, candidates: OmoCandidate[], runtimes: OmoRuntime[], now = Date.now(), direct = directIn(candidates)): string | null {
  const target = runtimes.find((runtime) => runtime.paneId === paneId);
  if (!target || target.ambiguous) return null;
  const owned = (file: OmoCandidate) => target.stores === undefined || (file.store !== undefined && target.stores.includes(file.store));
  const exact = direct(target);
  const claimed = new Set(runtimes.filter((runtime) => runtime !== target).flatMap((runtime) => direct(runtime).map((file) => file.path)));
  if (target.incompleteStore && (exact.length !== 1 || !target.paths.includes(exact[0]!.path))) return null;
  if (target.paths.length > 0 || target.ids.length > 0) {
    if (exact.length !== 1 || claimed.has(exact[0]!.path)) return null;
    // A launch ID can outlive /new. Without a current descriptor, a later unclaimed
    // session makes that hint ambiguous rather than pinning the old conversation.
    if (!target.paths.includes(exact[0]!.path) && target.startedAt !== null && candidates.some((file) =>
      owned(file) && file.path !== exact[0]!.path && !claimed.has(file.path) && file.createdAt !== null && file.createdAt > target.startedAt! + 1000 && file.createdAt <= now + 1000)) return null;
    return exact[0]!.path;
  }
  // A held claim whose file is missing or unreadable still binds its id to its own
  // store: it names that session alone — never another store's same-id file, and no
  // cwd/time inference.
  if (target.claims !== undefined && target.claims.length > 0) return null;
  // A custom runtime is only ever its holders: no cwd/time inference, no launch hints.
  if (target.custom) return null;
  // A second process (or an unreadable peer) sharing cwd blocks inference entirely.
  if (runtimes.length !== 1 || target.startedAt === null) return null;
  const fresh = candidates.filter((file) => owned(file) && file.createdAt !== null && file.createdAt >= target.startedAt! - 1000 && file.createdAt <= now + 1000);
  return fresh.length === 1 ? fresh[0]!.path : null;
}

function inStore(path: string, root: string): boolean {
  const inside = relative(root, path);
  return !!inside && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}
function canonicalRoots(roots: readonly string[]): string[] {
  return roots.flatMap((root) => { try { return [realpathSync(root)]; } catch { return []; } });
}

function candidate(path: string, roots: readonly string[], cwd: string): OmoCandidate | null {
  const found = headerIn(path, roots);
  return found?.cwd === cwd ? found.file : null;
}
/** A folder of one project may have a thousand of them, all looked through for each pane there, and most of them never change again. */
const headers = whileItStands<{ cwd: unknown; file: OmoCandidate } | null>(20_000);
/** A session's file as its header tells it, whichever folder it is of. */
function headerIn(path: string, roots: readonly string[]): { cwd: unknown; file: OmoCandidate } | null {
  // where it lies is looked up each time: a folder on the way there may lead elsewhere by now, and the file is the same
  let canonical: string;
  try { canonical = realpathSync(path); } catch { return null; }
  return headers(canonical, () => readHeader(canonical, roots), roots.join("\0"));
}
function readHeader(canonical: string, roots: readonly string[]): { cwd: unknown; file: OmoCandidate } | null {
  let fd: number | undefined;
  try {
    const root = roots.find((root) => inStore(canonical, root));
    if (!canonical.endsWith(".jsonl") || root === undefined) return null;
    fd = openSync(canonical, constants.O_RDONLY | constants.O_NONBLOCK);
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile()) return null;
    const bytes = Buffer.alloc(4096);
    const length = readSync(fd, bytes, 0, bytes.length, 0);
    const header = JSON.parse(bytes.subarray(0, length).toString("utf8").split("\n")[0]!);
    if (header?.type !== "session" || typeof header.id !== "string") return null;
    const timestamp = typeof header.timestamp === "string" ? Date.parse(header.timestamp) : NaN;
    return { cwd: header.cwd, file: { path: canonical, id: header.id, createdAt: Number.isFinite(timestamp) ? timestamp : null, store: root, identity: `${opened.dev}:${opened.ino}` } };
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

/**
 * omo's engine (senpi) keeps its sessions under its agent directory, which the first of
 * these that is set moves, as pi's PI_CODING_AGENT_DIR moves pi's: a launcher that gives
 * each profile its own state (`OMO_CODING_AGENT_DIR=~/.local/state/<profile>/.omo/agent`)
 * writes no session under ~/.omo, so the chat found none there and showed nothing.
 */
const AGENT_DIR_ENV = ["OMO_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "PI_CODING_AGENT_DIR"];
export const defaultOmoAgentDir = (home: string) => join(home, ".omo", "agent");

export function omoAgentDir(environ: readonly string[] | null, home: string, cwd: string): string {
  for (const name of AGENT_DIR_ENV) {
    const entry = environ?.find((word) => word.startsWith(`${name}=`));
    if (entry === undefined) continue;
    // senpi takes the first one set; an empty one leaves its default
    const value = entry.slice(name.length + 1);
    if (!value) break;
    const expanded = value === "~" ? home : value.startsWith("~/") ? join(home, value.slice(2)) : value;
    return resolve(cwd, expanded);
  }
  return defaultOmoAgentDir(home);
}

/**
 * Where a process actually runs: the cwd herdr reports for the process itself, then
 * the OS's own answer (Linux), then the caller's (the pane's). "" when no source can
 * say — a custom identity cannot be verified without it. A pane cwd goes stale the
 * moment a process moves, so it must never override either process-specific source.
 */
function processCwd(process: { pid: number; cwd?: string | null | undefined }, cwd: string): string {
  if (typeof process.cwd === "string" && process.cwd) return process.cwd;
  try { return readlinkSync(`/proc/${process.pid}/cwd`); } catch { return cwd; }
}

/**
 * Is this process omo, and which store does its session live in? Two proofs:
 * - legacy: the program it runs is omo's (isOmoProcess). Its environment still moves
 *   the store the same way, and its holders still name the session it owns now;
 * - custom: the argv says nothing (a launcher's own name is not evidence either way),
 *   so only verified native session ownership counts: an OMO-specific store — an
 *   explicit `OMO_CODING_AGENT_DIR` entry (an empty one means the default) or the
 *   resolved store being the default `~/.omo/agent`; a store moved only by SENPI's or
 *   pi's variable is not an omo identity — plus a live OS start time and at least one
 *   holder record for this exact pid that names a matching start and the process's
 *   own cwd. An env marker alone, an argv mention, a stale or reused pid, a wrong cwd
 *   or an unreadable start never identify a custom omo, and nothing here depends on
 *   the model it runs.
 */
export function omoProcessIdentity(
  process: { pid: number; argv?: string[] | null | undefined; cwd?: string | null | undefined },
  cwd: string,
  home: string,
  environOf: (pid: number) => readonly string[] | null = processEnviron,
  startOf: (pid: number) => number | null = processStartedAt,
  glance = false,
): { agentDir: string; heldIds: string[]; custom: boolean; held: boolean } | null {
  const dir = processCwd(process, cwd);
  const environ = environOf(process.pid);
  const agentDir = omoAgentDir(environ, home, dir);
  const startedAt = startOf(process.pid);
  if (isOmoProcess(process.argv ?? [])) {
    const heldIds = heldSessionIds(sessionDir(dir, agentDir), process.pid, startedAt, undefined, undefined, undefined, glance);
    // a holder counts only while this pid's start is readable: without it (Windows) a crashed omo's
    // record could name a pid another process reuses
    return { agentDir, heldIds, custom: false, held: heldIds.length > 0 && startedAt !== null };
  }
  if (!dir || startedAt === null) return null;
  const omoStore = environ?.some((word) => word.startsWith("OMO_CODING_AGENT_DIR=")) === true || agentDir === defaultOmoAgentDir(home);
  if (!omoStore) return null;
  const heldIds = heldSessionIds(sessionDir(dir, agentDir), process.pid, startedAt, dir, undefined, undefined, glance);
  return heldIds.length === 0 ? null : { agentDir, heldIds, custom: true, held: true };
}

/**
 * omo's engine (senpi, core/session-manager.js) names a cwd's session folder exactly so: the
 * leading slash dropped, then every slash, backslash and colon a dash. A Windows cwd
 * (`C:\\Users\\me\\app`) is `--C--Users-me-app--`; the slash-only rule this used missed it.
 */
export function omoSessionFolder(cwd: string): string {
  return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}
const sessionDir = (cwd: string, agentDir: string) => join(agentDir, "sessions", omoSessionFolder(cwd));

// A holder's start is floored to the second (as `ps -o lstart`), ours is in clock ticks. omo
// derives it from its own clock (now minus its runtime's uptime), and a runtime that comes up
// late on a busy machine reads a start seconds after the kernel's (7 s seen, #2281). A reused
// pid's leftover always starts earlier, so a record may start up to a minute late, but only when
// it names this host's boot as its own (`bootAtMs`, which omo reads as we do here): a record from
// another host sharing the store, from before a clock step, or without a boot keeps the 3 s bound
// both ways.
const HOLDER_START_TOLERANCE_MS = 3000;
const HOLDER_START_LATE_MS = 60_000;
// "now minus uptime" drifts as the clock is corrected (3.7 s over five days on a Mac), so a record's
// boot and ours may part by up to 2 s a day since its process started, at most half a minute. A
// process that started just now gets the 3 s bound: a clock step or another host since then is not
// taken for drift.
const HOLDER_BOOT_DRIFT_PER_DAY_MS = 2000;
const HOLDER_BOOT_DRIFT_MAX_MS = 30_000;

/** This host's boot instant as omo records it: the wall clock minus uptime, in whole seconds. null if unreadable. */
export function hostBootAt(now = Date.now()): number | null {
  try {
    return Math.round((now - uptime() * 1000) / 1000) * 1000;
  } catch {
    return null;
  }
}

/**
 * omo keeps no descriptor on its session file, but every process with a session open
 * publishes <session dir>/session-holders/<encoded id>/<pid>.json and removes it on
 * release (/new, /resume, exit). A crashed process leaves its record behind, so one
 * counts only for the live pid it names and, where our start time is readable, only
 * if it started when that pid did: a reused pid starts later than the crashed holder,
 * so a record from before this pid's start is refused, and one up to a minute after it
 * is this process's own, read late, when it was written on this host since its boot.
 */
export function heldSessionIds(dir: string, pid: number, startedAt: number | null, cwd?: string, bootAt: number | null = hostBootAt(), now = Date.now(), glance = false): string[] {
  const holders = join(dir, "session-holders");
  /** The sessions whose folder had a record of this pid, and whether each of these is there still. */
  const among = (seen: ReadonlyMap<number, readonly string[]>): { ids: string[]; stand: boolean } => {
    let stand = true;
    const ids = (seen.get(pid) ?? []).flatMap((name) => {
      try { return holdsStill(join(holders, name, `${pid}.json`), pid, startedAt, cwd, bootAt, now) ? [decodeURIComponent(name)] : []; } catch { stand = false; return []; /* it let go of it meanwhile, or the record is unreadable */ }
    });
    return { ids, stand };
  };
  const { seen, isNew } = holderNames(holders, !glance), found = among(seen);
  // what a process holds is told by its own record, read anew. Where that is gone it went on to another session, and one of
  // OmO's own (`cwd` is asked of others) that holds nothing may have taken its first one since
  return isNew || (found.stand && (found.ids.length > 0 || cwd !== undefined)) ? found.ids : among(holderNames(holders, true).seen).ids;
}

/** So long the names of the records count for all who glance: which process has one in which session's folder. */
const NAMES_MS = 1_000;
const holderLists = new Map<string, { at: number; stands: string; seen: ReadonlyMap<number, readonly string[]> }>();
/**
 * By process, the sessions that it noted here. A project where OmO ran for weeks has a folder for each session, hundreds of
 * them, and every process of every pane there was looked for in each, several times a second. A new session makes a folder
 * here, and the list is made anew. Not seen for so long is only who takes up a session that has one, and has another still:
 * whoever is to write to it by this asks `anew`.
 */
function holderNames(holders: string, anew = false): { seen: ReadonlyMap<number, readonly string[]>; isNew: boolean } {
  const now = performance.now(), stands = fileAt(holders), known = holderLists.get(holders);
  if (known && !anew && known.stands === stands && now - known.at < NAMES_MS) return { seen: known.seen, isNew: false };
  const seen = new Map<number, string[]>();
  let names: string[] = [];
  try { names = readdirSync(holders); } catch { /* nobody noted anything here */ }
  for (const name of names) {
    let records: string[] = [];
    try { records = readdirSync(join(holders, name)); } catch { /* it is gone, or no folder */ }
    for (const record of records) {
      const pid = Number(/^(\d+)\.json$/.exec(record)?.[1]);
      if (pid > 0) { const own = seen.get(pid); if (own) own.push(name); else seen.set(pid, [name]); }
    }
  }
  if (stands === undefined) holderLists.delete(holders);
  else {
    if (holderLists.size > 1_000) holderLists.clear();
    holderLists.set(holders, { at: now, stands, seen });
  }
  return { seen, isNew: true };
}

/** Whether this holder record is the live process's own and not an earlier one's at the same pid (heldSessionIds); it throws where it cannot be read. */
function holdsStill(file: string, pid: number, startedAt: number | null, cwd?: string, bootAt: number | null = hostBootAt(), now = Date.now()): boolean {
  const record = JSON.parse(readFileSync(file, "utf8"));
  if (record?.pid !== pid || (cwd !== undefined && record.cwd !== cwd)) return false;
  // Linux btime follows wall-clock corrections. OmO's boot UUID and start ticks do not.
  if (process.platform === "linux" && record.exactStart !== undefined) {
    const ticks = processStartIdentity(pid);
    if (ticks === null) return false;
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return boot !== "" && record.exactStart === `linux:${boot}:${ticks}`;
  }
  if (startedAt === null) return true;
  if (typeof record.processStartedAtMs !== "number") return false;
  const drift = Math.min(HOLDER_BOOT_DRIFT_MAX_MS, HOLDER_START_TOLERANCE_MS + Math.max(0, now - startedAt) * HOLDER_BOOT_DRIFT_PER_DAY_MS / 86_400_000);
  const thisBoot = bootAt !== null && typeof record.bootAtMs === "number" && Math.abs(record.bootAtMs - bootAt) <= drift;
  const lag = record.processStartedAtMs - startedAt;
  return lag >= -HOLDER_START_TOLERANCE_MS && lag <= (thisBoot ? HOLDER_START_LATE_MS : HOLDER_START_TOLERANCE_MS);
}

/**
 * A runtime as the sessions its processes hold now (`held`, by id) tell it: the held one
 * outranks a launch --session-id and herdr's session path or id, which /new leaves behind.
 * omo writes a session's file with its first message, so one held with no file yet is a
 * conversation not begun (/new, nothing typed since): it names that id alone, never a file
 * from before.
 */
export function heldRuntime(runtime: OmoRuntime, held: readonly (string | { id: string; store: string | null })[], files: readonly OmoCandidate[]): OmoRuntime {
  if (held.length === 0) return runtime;
  const claims: { id: string; store?: string | null | undefined }[] = held.map((heldId) => typeof heldId === "string" ? { id: heldId, store: undefined } : heldId);
  const ambiguous = new Set(claims.map((claim) => JSON.stringify([claim.store, claim.id]))).size > 1 || runtime.ambiguous === true;
  // A held id counts only in the store that holds it: another store's file of the same
  // id is a different session that happens to share the name. The claims stay on the
  // runtime so a missing or unreadable header still binds; only an unscoped claim — a
  // caller that knows no store — joins the store-wide id evidence.
  const current = files.filter((file) => claims.some((claim) => claim.id === file.id && (claim.store === undefined || file.store === claim.store))).map((file) => file.path);
  const ids = current.length > 0 ? [] : [...new Set(claims.filter((claim) => claim.store === undefined).map((claim) => claim.id))];
  return { ...runtime, paths: current, ids, claims, ambiguous };
}

/** When the process that holds a session here started, by its own record: where the system does not tell (macOS). */
export function holderStartedAt(dir: string, pid: number): number | null {
  const holders = join(dir, "session-holders");
  let names: string[] = [];
  try { names = readdirSync(holders); } catch { return null; }
  for (const name of names.slice(0, 4096)) {
    try {
      const record = JSON.parse(readFileSync(join(holders, name, `${pid}.json`), "utf8"));
      if (record?.pid === pid && typeof record.processStartedAtMs === "number") return record.processStartedAtMs;
    } catch { /* this pid holds nothing here */ }
  }
  return null;
}

export function earliestStart(starts: readonly (number | null)[]): number | null {
  const known = starts.filter((start): start is number => start !== null);
  return known.length > 0 ? Math.min(...known) : null;
}

const SESSION_ENTRY_LIMIT = 8192;
const SESSION_TRANSCRIPT_LIMIT = 4096;

function sessionListing(dir: string): { transcripts: string[]; capped: boolean } | null {
  try {
    const transcripts: string[] = [];
    let count = 0;
    for (const name of directoryEntries(dir)) {
      if (++count >= SESSION_ENTRY_LIMIT) return { transcripts: [], capped: true };
      if (name.endsWith(".jsonl")) transcripts.push(name);
    }
    return { transcripts, capped: false };
  } catch { return null; }
}

export function omoCandidates(cwd: string, home: string, exactPaths: string[] = [], agentDirs: readonly string[] = [defaultOmoAgentDir(home)]): {
  files: OmoCandidate[]; capped: Set<string>; listings: ReadonlyMap<string, readonly string[]>;
} {
  const roots = canonicalRoots(agentDirs.map((agentDir) => join(agentDir, "sessions")));
  const paths = new Set(exactPaths);
  const capped = new Set<string>();
  const listings = new Map<string, readonly string[]>();
  const scanned = new Set<string>();
  for (const agentDir of new Set(agentDirs)) {
    let dir: string;
    try { dir = realpathSync(sessionDir(cwd, agentDir)); } catch { continue; }
    if (scanned.has(dir)) continue;
    scanned.add(dir);
    const listing = sessionListing(dir);
    if (listing === null) {
      for (const root of canonicalRoots([join(agentDir, "sessions")])) capped.add(root);
      continue;
    }
    const { transcripts } = listing;
    if (!listing.capped) listings.set(dir, transcripts);
    // Bound transcript reads without counting sidecars or guessing from a partial set.
    if (!listing.capped && transcripts.length <= SESSION_TRANSCRIPT_LIMIT) {
      for (const name of transcripts) paths.add(join(dir, name));
    } else {
      for (const root of canonicalRoots([join(agentDir, "sessions")])) capped.add(root);
    }
  }
  const found = new Map<string, OmoCandidate>();
  for (const path of paths) {
    const file = candidate(path, roots, cwd);
    if (file) found.set(file.path, file);
  }
  return { files: [...found.values()], capped, listings };
}

function resumedIds(argv: string[]): string[] {
  const result: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at]!;
    const id = word.startsWith("--session-id=") ? word.slice(13) : word === "--session-id" ? argv[at + 1] : undefined;
    if (id && /^[A-Za-z0-9_-]{8,128}$/.test(id)) result.push(id);
  }
  return result;
}

const LAUNCH_SHELL = /(^|\/)(cmd|pwsh|powershell)$/i;
const PACKAGE_RUNNER = /\/(npm|npx)-cli\.js$/i;
const CONSOLE_HOST = /(^|\/)(conhost|openconsole)(\.exe)?(\s|$)/i;
/** what herdr may name as a Windows pane's launcher in front of OmO (#886); never another agent */
const NAMED_LAUNCHER = /(^|\/)pi$/i;
/** a launcher herdr names for the pane (`named`, its foreground list), not one it found nowhere */
const namedLauncher = (named: ReadonlySet<number>, entry: { pid: number; argv: readonly string[] }): boolean =>
  named.has(entry.pid) && NAMED_LAUNCHER.test(windowsPath(entry.argv[0] ?? ""));

/** A shell or a JS package runner (`cmd /c omo.cmd`, `node …/npx-cli.js omo-ai`): it starts a program and is nothing itself. */
function isLaunchStep(argv: readonly string[]): boolean {
  const words = argv.map(windowsPath);
  if (LAUNCH_SHELL.test(words[0] ?? "")) return true;
  if (!JS_RUNTIME.test(words[0] ?? "")) return false;
  const script = words.slice(1).find((word) => !word.startsWith("-"));
  return script !== undefined && PACKAGE_RUNNER.test(script);
}

export type ProcessInfo = { process_info?: { shell_pid?: number | null; foreground_processes?: { pid: number; argv?: string[] | null | undefined; cwd?: string | null }[] } | undefined } | null;

/**
 * herdr on Windows names only the pane's launcher in foreground_processes, not what the launcher
 * starts (windows-processes.ts). Only processes below this pane's own shell
 * count, and one herdr already named is not added twice.
 */
export function withOmoDescendants(info: ProcessInfo, rows: readonly ProcessRow[], alive: (pid: number) => boolean = () => true): ProcessInfo {
  const shell = info?.process_info?.shell_pid;
  if (shell == null) return info;
  const foreground = info?.process_info?.foreground_processes ?? [];
  const named = new Set(foreground.map((entry) => entry.pid));
  const below = descendantProcesses(rows, shell);
  const byPid = new Map(below.map((entry) => [entry.pid, entry]));
  const parentOf = new Map(rows.map((row) => [row.pid, row.parent]));
  // A process started in a console of its own (`Start-Process omo`) has its own console host as a
  // child; one in the pane shares the pane's, which herdr hosts (live-verified, Windows 11).
  const rowOf = new Map(rows.map((row) => [row.pid, row]));
  const ownConsole = new Set(rows.filter((row) => {
    if (!CONSOLE_HOST.test(windowsPath(row.path ?? row.commandLine ?? ""))) return false;
    // a host older than the process now holding its parent's number was that number's earlier owner's
    const parentStarted = rowOf.get(row.parent)?.started;
    return row.started === undefined || parentStarted === undefined || row.started >= parentStarted;
  }).map((row) => row.parent));
  // An OmO that another program started (a Claude running `omo` as a tool) is that program's, not
  // the pane's: between the shell and the OmO only a shell, a package runner, a process herdr names
  // for this pane (a launcher such as pi.exe) or OmO itself may sit, and none in another console.
  const reached = (pid: number): boolean => {
    if (ownConsole.has(pid)) return false;
    for (let at = parentOf.get(pid), steps = 0; at !== shell; at = parentOf.get(at!), steps++) {
      const step = at === undefined ? undefined : byPid.get(at);
      if (step === undefined || steps > below.length || ownConsole.has(step.pid)) return false;
      const launcher = namedLauncher(named, step);
      if (!launcher && !isOmoProcess(step.argv) && !isLaunchStep(step.argv)) return false;
    }
    return true;
  };
  // the table is a few seconds old (recentProcessTable): an OmO that exited since is not added, nor is the process that
  // got its number. Only two starts read through a process's handle can tell that: any other says nothing against it
  const replaced = (pid: number): boolean => {
    const { started, startedFromCim } = rowOf.get(pid)!;
    if (started === undefined || startedFromCim) return false;
    try {
      const now = windowsProcessStarted(pid);
      return now !== undefined && now !== started;
    } catch { return false; } // Windows does not tell it
  };
  const omo = below.filter((entry) =>
    isOmoProcess(entry.argv) && !named.has(entry.pid) && reached(entry.pid) && alive(entry.pid) && !replaced(entry.pid));
  return omo.length === 0 ? info : { ...info, process_info: { ...info?.process_info, foreground_processes: [...foreground, ...omo] } };
}

export const processInfo = async (paneId: string, known?: PaneProcessInfo,
  table: () => Promise<ProcessRow[] | null> = recentProcessTable): Promise<ProcessInfo> => {
  const [info, rows] = await Promise.all([
    known !== undefined ? Promise.resolve({ process_info: known }) : paneProcessInfo(paneId).then((process_info) => ({ process_info }), () => null),
    process.platform === "win32" ? table() : Promise.resolve([]),
  ]);
  return withOmoDescendants(info, rows ?? [], processAlive);
};

/**
 * Whether one omo process in the pane holds `sessionId` now, found as discovery finds one (processInfo), but from a
 * process table read after this call rather than the one discovery shares for a few seconds: on Windows the tracker's
 * session is that cache's answer, and an OmO that left the pane since is not taken for it (#7039). There its holder
 * record counts only with the start that table reads for the pid (heldSessionIds), so the record of an earlier process
 * at a reused pid does not; and an agent program below the pane's shell outside that OmO's own tree (what it runs, and
 * an omo shim or the launcher herdr names that started it) may be the one reading the input, so it leaves the OmO
 * unproven. Elsewhere the foreground job says who may read it, and `otherReader` answers that for the OmO's PID.
 * `agentProgram` names another agent's program, as the caller knows them.
 */
export async function omoHoldsNow(pane: HerdrPane, sessionId: string, agentProgram: (argv: readonly string[]) => boolean,
  home = userHome(), otherReader: (holder: number, foreground: NonNullable<NonNullable<NonNullable<ProcessInfo>["process_info"]>["foreground_processes"]>) => boolean = () => false): Promise<boolean> {
  const windows = process.platform === "win32";
  const after = windowsTableWatermark();
  const table = windows ? freshWindowsProcessTableEntry(() => tryWindowsProcessTable(), after).rows.then((rows) => rows ?? []) : Promise.resolve([]);
  const [info, rows] = await Promise.all([processInfo(pane.pane_id, undefined, () => table), table]);
  const started = new Map(rows.map((row) => [row.pid, row.started ?? null]));
  const startOf = windows ? (pid: number) => started.get(pid) ?? null : processStartedAt;
  const holders = resolvePaneRuntime(pane, info, home, processEnviron, startOf).omos
    .filter(({ identity }) => identity.held && identity.heldIds.includes(sessionId));
  // one process, holding that session alone: two held ids are ambiguous, as omoForegroundSession reads them
  if (holders.length !== 1 || new Set(holders[0]!.identity.heldIds).size !== 1) return false;
  if (!windows) return !otherReader(holders[0]!.process.pid, info?.process_info?.foreground_processes ?? []);
  const shell = info?.process_info?.shell_pid;
  if (shell == null) return false;
  const holder = holders[0]!.process.pid;
  const own = new Set([holder, ...descendantProcesses(rows, holder).map((entry) => entry.pid)]);
  const named = new Set((info?.process_info?.foreground_processes ?? []).map((entry) => entry.pid));
  const parentOf = new Map(rows.map((row) => [row.pid, row.parent]));
  const launchers = new Set<number>();
  for (let at = parentOf.get(holder), steps = 0; at !== undefined && at !== shell && steps < rows.length; at = parentOf.get(at), steps++) launchers.add(at);
  return descendantProcesses(rows, shell).every((entry) => {
    if (own.has(entry.pid)) return true;
    // the OmO's own launch chain may hold an omo shim (Bun's omo.exe) or the launcher herdr names (withOmoDescendants);
    // any other agent program may read the input
    if (launchers.has(entry.pid) && (isOmoProcess(entry.argv) || namedLauncher(named, entry))) return true;
    // a process whose program could not be read at all (its handle would not open) may be any agent: as windowsShellIdle
    // takes it for a busy shell, it proves nothing
    if (!entry.argv[0]) return false;
    return !isOmoProcess(entry.argv) && !agentProgram(entry.argv);
  });
}

/**
 * When each foreground process of `infos` started, read before the checks that compare it, without holding the
 * event loop: on macOS each read is the kernel's process record (processStartedAtAsync), a few at a time. Every OmO status refresh, and
 * so every snapshot a pending message is checked against, reads these (#1545).
 */
async function processStarts(infos: Iterable<ProcessInfo>): Promise<(pid: number) => number | null> {
  const pids = [...new Set([...infos].flatMap((info) => (info?.process_info?.foreground_processes ?? []).map((entry) => entry.pid)))];
  const starts = new Map<number, number | null>();
  for (let at = 0; at < pids.length; at += 8) {
    await Promise.all(pids.slice(at, at + 8).map(async (pid) => { starts.set(pid, await processStartedAtAsync(pid)); }));
  }
  return (pid) => starts.get(pid) ?? null;
}

/**
 * An argv-silent custom OmO's bundled Claude SDK child, listed after it, looks like omo by its path
 * but comes and goes with each turn. herdr may list two holders in another order from one sample to
 * the next, so `prefer` (the process a send is already bound to) wins while it holds one (#2190).
 * A process herdr gives no cwd for is
 * placed in the pane's, as discovery places it (macOS has no /proc to ask). Starts are read without holding the event
 * loop; `started` is the start its holder record was checked against, so a pid reused after the check is not taken
 * for it.
 */
export type OmoForegroundSession =
  | { state: "held"; pid: number; started: number | null; sessionId: string; agentDir: string }
  | { state: "ambiguous"; pid: number; started: number | null }
  | { state: "none" };

/**
 * The OmO session owned right now by the live foreground process (preferring `prefer`, as
 * `heldOmoProcess` does). Uses the live foreground list from `pane.process_info` (`terminal.get`)
 * rather than the tracker's cached snapshot discovery, so a job switch or `/new`/`/resume` cannot
 * pass an older holder's session for the process currently in front.
 */
export async function omoForegroundSession(
  pane: HerdrPane,
  foreground: readonly { pid: number; argv?: readonly string[] | null; cwd?: string | null }[],
  home = userHome(),
  prefer: number | null = null,
): Promise<OmoForegroundSession> {
  const processes: OmoForeground[] = foreground.map(({ pid, argv, cwd }) => ({ pid, ...(argv ? { argv: [...argv] } : {}), ...(cwd ? { cwd } : {}) }));
  const startOf = await processStarts([{ process_info: { foreground_processes: processes } }]);
  const inspect = (entry: OmoForeground) => {
    const identity = omoProcessIdentity(entry, paneFallbackCwd(pane), home, processEnviron, startOf);
    return identity?.held === true ? { entry, identity } : null;
  };
  const preferred = processes.find((entry) => entry.pid === prefer);
  const matched = (preferred && inspect(preferred)) || processes.map(inspect).find((hit) => hit !== null) || null;
  if (matched === null) return { state: "none" };
  const ids = [...new Set(matched.identity.heldIds)];
  if (ids.length !== 1) return { state: "ambiguous", pid: matched.entry.pid, started: startOf(matched.entry.pid) };
  return { state: "held", pid: matched.entry.pid, started: startOf(matched.entry.pid), sessionId: ids[0]!, agentDir: matched.identity.agentDir };
}

export async function heldOmoProcess(
  pane: HerdrPane,
  foreground: readonly { pid: number; argv?: readonly string[] | null; cwd?: string | null }[],
  home = userHome(),
  prefer: number | null = null,
): Promise<{ pid: number; started: number | null } | null> {
  const processes: OmoForeground[] = foreground.map(({ pid, argv, cwd }) => ({ pid, ...(argv ? { argv: [...argv] } : {}), ...(cwd ? { cwd } : {}) }));
  const startOf = await processStarts([{ process_info: { foreground_processes: processes } }]);
  const holds = (entry: OmoForeground): boolean => omoProcessIdentity(entry, paneFallbackCwd(pane), home, processEnviron, startOf)?.held === true;
  const preferred = processes.find((entry) => entry.pid === prefer);
  const held = preferred && holds(preferred) ? preferred : processes.find(holds);
  return held ? { pid: held.pid, started: startOf(held.pid) } : null;
}

type OmoForeground = { pid: number; argv?: string[] | null | undefined; cwd?: string | null };

const paneFallbackCwd = (pane: HerdrPane): string =>
  (typeof pane.foreground_cwd === "string" && pane.foreground_cwd) || pane.cwd || "";

/**
 * One pane's recognized omo processes — each with the cwd it actually runs in — and the
 * one folder its runtime binds. The processes' own cwds decide, a pane directory being
 * able to go stale while a process runs elsewhere: the unique cwd among processes that
 * hold a session wins, else the unique cwd among the recognized ones, else the pane's
 * own. Two different holder-owning cwds is ambiguous and must not select a transcript.
 */
interface PaneResolution {
  pane: HerdrPane;
  informed: boolean;
  omos: { process: OmoForeground; identity: NonNullable<ReturnType<typeof omoProcessIdentity>>; cwd: string }[];
  cwd: string;
  ambiguous: boolean;
}

function resolvePaneRuntime(pane: HerdrPane, info: ProcessInfo, home: string, environOf: (pid: number) => readonly string[] | null, startOf: (pid: number) => number | null = processStartedAt, glance = false): PaneResolution {
  const fallback = paneFallbackCwd(pane);
  const omos = (info?.process_info?.foreground_processes ?? []).flatMap((process) => {
    const identity = omoProcessIdentity(process, fallback, home, environOf, startOf, glance);
    return identity === null ? [] : [{ process, identity, cwd: processCwd(process, fallback) }];
  });
  const holding = [...new Set(omos.filter((omo) => omo.identity.heldIds.length > 0).map((omo) => omo.cwd))];
  const running = [...new Set(omos.map((omo) => omo.cwd))];
  return {
    pane,
    informed: info?.process_info?.foreground_processes != null,
    omos,
    cwd: holding.length === 1 ? holding[0]! : running.length === 1 ? running[0]! : fallback,
    ambiguous: holding.length > 1,
  };
}

const inCwdGroup = (resolved: PaneResolution, cwd: string): boolean =>
  resolved.cwd === cwd || (resolved.ambiguous && resolved.omos.some((omo) => omo.cwd === cwd));

/**
 * Same-cwd peers are inspected even when herdr calls omo's SDK child `claude` and when a
 * custom launcher's argv says nothing (omoProcessIdentity). Every piece of evidence —
 * held ids, open descriptors, herdr's report, a launch hint — binds only inside the
 * canonical stores that pane's own processes resolved; another store's file of the same
 * id is a different session, and a pending holder never borrows it.
 */
function omoTranscriptsResolved(cwd: string, panes: readonly PaneResolution[], home: string, startOf: (pid: number) => number | null = processStartedAt, heldOnly = false): Map<string, { path: string | null; pending: string | null; startedAt: number | null; identity?: string }> {
  const runtimes: OmoRuntime[] = [];
  const agentDirs = new Set([defaultOmoAgentDir(home)]);
  const held = new Map<string, { id: string; dir: string; store: string | null }[]>();
  const since = new Map<string, number | null>();
  for (const resolved of panes.filter((entry) => inCwdGroup(entry, cwd))) {
    const { pane } = resolved;
    if (!resolved.informed) { runtimes.push({ paneId: pane.pane_id, startedAt: null, paths: [], ids: [] }); continue; }
    const omos = resolved.ambiguous ? resolved.omos.filter((omo) => omo.cwd === cwd) : resolved.omos;
    if (omos.length === 0) continue;
    const custom = omos.every(({ identity }) => identity.custom);
    const starts = omos.map(({ process }) => startOf(process.pid));
    const owned = omos.map(({ identity }) => identity.agentDir);
    for (const agentDir of owned) agentDirs.add(agentDir);
    const dirs = omos.map((omo, index) => sessionDir(omo.cwd, owned[index]!));
    const stores = owned.map((agentDir) => { try { return realpathSync(join(agentDir, "sessions")); } catch { return null; } });
    const paths: string[] = [];
    const ids: string[] = [];
    const told = omos.map(({ process }, index) => starts[index] ?? holderStartedAt(dirs[index]!, process.pid));
    since.set(pane.pane_id, earliestStart(told));
    held.set(pane.pane_id, omos.flatMap(({ identity }, index) => identity.heldIds.map((id) => ({ id, dir: dirs[index]!, store: stores[index] ?? null }))));
    for (const [index, { process, identity }] of omos.entries()) {
      if (!identity.custom) ids.push(...resumedIds(process.argv ?? []));
      // Only an open file in the session store is evidence: omo also holds its background
      // tasks' logs (<cwd>/.omo/senpi-task/logs/*.jsonl) open, and one of those pinned the
      // pane to a path no candidate matches, so the chat lost the transcript mid-session.
      let store = join(owned[index]!, "sessions");
      try { store = realpathSync(store); } catch { /* no store yet: no descriptor can be in it */ }
      let descriptors: string[] = [];
      try { descriptors = readdirSync(`/proc/${process.pid}/fd`).slice(0, 1024); } catch { /* unavailable on macOS */ }
      for (const descriptor of descriptors) {
        try {
          const path = readlinkSync(`/proc/${process.pid}/fd/${descriptor}`);
          if (path.endsWith(".jsonl") && path.startsWith(store + sep)) paths.push(path);
        } catch { /* descriptor closed */ }
      }
    }
    const session = pane.agent_session;
    if (!custom && session?.agent === "omo" && session.value) {
      if (session.kind === "path") paths.push(session.value);
      if (session.kind === "id") ids.push(session.value);
    }
    runtimes.push({ paneId: pane.pane_id, startedAt: starts.every((start) => start !== null) ? Math.min(...(starts as number[])) : null, paths, ids, stores: stores.filter((store): store is string => store !== null), custom, ambiguous: resolved.ambiguous });
  }
  const { files, capped, listings } = omoCandidates(cwd, home, runtimes.flatMap((runtime) => runtime.paths), [...agentDirs]);
  // Match canonical candidates even when /proc names a symlink into the store, and drop a
  // path that no store of this pane contains: it is another pane's or a stale report.
  for (const runtime of runtimes) {
    runtime.paths = runtime.paths.flatMap((path) => { try { return [realpathSync(path)]; } catch { return []; } });
    if (runtime.stores !== undefined) runtime.paths = runtime.paths.filter((path) => runtime.stores!.some((root) => inStore(path, root)));
  }
  const current = runtimes.map((runtime) => {
    const claims = held.get(runtime.paneId) ?? [];
    const resolved = heldRuntime(runtime, claims, files);
    // A scoped holder names its own store. Launch IDs and time inference have no such proof.
    const stores = claims.length === 0 ? runtime.stores ?? [] : claims.flatMap(({ store }) => store === null ? [] : [store]);
    const incompleteStore = stores.some((store) => capped.has(store));
    return incompleteStore ? { ...resolved, paths: resolved.paths.filter((path) => runtime.paths.includes(path)), incompleteStore } : resolved;
  });
  // That held session's file comes with its first message: until then the pane is a conversation
  // with nothing in it, not an unreadable one.
  const unwritten = (paneId: string): string | null => {
    const entries = held.get(paneId) ?? [];
    if (new Set(entries.map((entry) => entry.id)).size !== 1) return null;
    const id = entries[0]!.id;
    if (files.some((file) => file.id === id && entries.some((entry) => entry.store !== null && entry.store === file.store))) return null;
    for (const dir of new Set(entries.map((entry) => entry.dir))) {
      let names: readonly string[] | undefined;
      try { names = listings.get(realpathSync(dir)); } catch { return null; }
      if (names === undefined || names.some((name) => name === `${id}.jsonl` || name.endsWith(`_${id}.jsonl`))) return null;
    }
    return id;
  };
  const direct = directIn(files);
  return new Map(current.map((runtime) => {
    const pending = runtime.ambiguous ? null : unwritten(runtime.paneId);
    const selected = pending === null ? selectOmoTranscript(runtime.paneId, files, current, undefined, direct) : null;
    // A guessed transcript may be useful for chat but never grants ownership of a stored session.
    const path = selected !== null && (!heldOnly || runtime.paths.includes(selected)) ? selected : null;
    const identity = path === null ? undefined : files.find((file) => file.path === path)?.identity;
    return [runtime.paneId, { path, pending, startedAt: runtime.startedAt ?? since.get(runtime.paneId) ?? null, ...(identity === undefined ? {} : { identity }) }];
  }));
}

export function omoTranscriptsOfCwd(cwd: string, panes: HerdrPane[], infos: ReadonlyMap<string, ProcessInfo>, home: string, environOf: (pid: number) => readonly string[] | null = processEnviron): Map<string, { path: string | null; pending: string | null; startedAt: number | null }> {
  return omoTranscriptsResolved(cwd, panes.map((pane) => resolvePaneRuntime(pane, infos.get(pane.pane_id) ?? null, home, environOf)), home);
}

export async function omoSessionForPane(paneId: string, cwd: string, panes: HerdrPane[], home = userHome(), heldOnly = false): Promise<{ path: string | null; pending: string | null; identity?: string }> {
  // A child model can change herdr's agent label: inspect each pane's processes once.
  const candidates = panes;
  const infos = new Map(await Promise.all(candidates.map(async (pane) => [pane.pane_id, await processInfo(pane.pane_id)] as const)));
  const startOf = await processStarts(infos.values());
  const resolved = candidates.map((pane) => resolvePaneRuntime(pane, infos.get(pane.pane_id) ?? null, home, processEnviron, startOf));
  const target = resolved.find((entry) => entry.pane.pane_id === paneId);
  // two holder-owning cwds fail closed: the pane cannot be bound to either
  if (target?.ambiguous) return { path: null, pending: null };
  const session = omoTranscriptsResolved(target?.cwd ?? cwd, resolved, home, startOf, heldOnly).get(paneId);
  return { path: session?.path ?? null, pending: session?.pending ?? null, ...(session?.identity === undefined ? {} : { identity: session.identity }) };
}

/**
 * The record that the one OmO among a pane's foreground processes is proven to hold now, for the new screens: its file,
 * `begun`, for a conversation whose file comes with its first message, where that is to be but for the time in its name;
 * `as`, that place too, for a file whose name says another session than its header: the conversation is the store and the
 * session, however the file is called. undefined where anything is open. The proof is the
 * process, its start, its folder, its store and the session id in the file's own header; nothing is inferred from a
 * launch argument or a file's age. Asked every second for each pane, so it opens the headers only where a name fits.
 */
export function omoHeldRecord(folder: string, processes: readonly { pid: number; argv: readonly string[] }[], home = userHome(), glance = false): string | { path: string; as: string } | { begun: string } | undefined {
  const held = processes.flatMap(({ pid, argv }) => {
    const cwd = processCwd({ pid }, folder), identity = omoProcessIdentity({ pid, argv: [...argv], cwd }, cwd, home, undefined, undefined, glance);
    return identity?.held ? [{ pid, cwd, identity }] : [];
  });
  if (held.length !== 1) return undefined;
  const { pid, cwd, identity: { agentDir, heldIds } } = held[0]!, dir = sessionDir(cwd, agentDir), id = heldIds[0]!;
  // read anew: it may have gone to another conversation meanwhile, and then holds neither for a moment
  if (heldIds.length !== 1 || holdersOf(dir, id).join() !== String(pid)) return undefined;
  let names: string[];
  try { names = readdirSync(dir).filter((name) => name.endsWith(".jsonl")); } catch { return undefined; }
  // OmO names a file by its session, but the header counts: a copy, or a name of a person's own, may say another one
  const isNamed = (name: string): boolean => name === `${id}.jsonl` || name.endsWith(`_${id}.jsonl`), named = names.some(isNamed), roots = canonicalRoots([join(agentDir, "sessions")]);
  const files = names.filter((name) => (isNamed(name) || headerId(join(dir, name), roots, cwd) === id) && candidate(join(dir, name), roots, cwd)?.id === id);
  // to look through a large folder takes long enough for it to go on to another one
  if (holdersOf(dir, id).join() !== String(pid)) return undefined;
  // the path that packages/agents/pi/records.ts finds it by too: a folder may be a link to another
  const real = realpathSync(dir), own = join(real, `0000-00-00T00-00-00-000Z_${id}.jsonl`);
  if (files.length === 1) return files[0]!.replace(/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_/, "\0") === `\0${id}.jsonl` ? join(real, files[0]!) : { path: join(real, files[0]!), as: own };
  return files.length === 0 && !named ? { begun: own } : undefined;
}

/** The session and the folder that the header of each file names: a file keeps them once it is written, and a folder may have thousands, also of another project whose path makes the same name. Such a one is known by the file as well: another may come in its place. */
const headerIds = new Map<string, { id: string; cwd: unknown; file?: string | undefined }>();
function headerId(path: string, roots: readonly string[], cwd: string): string | undefined {
  let known = headerIds.get(path);
  if (known === undefined || (known.cwd !== cwd && (known.file === undefined || known.file !== fileAt(path)))) {
    const file = fileAt(path);
    const found = headerIn(path, roots);
    if (!found) return undefined;
    if (headerIds.size > 100_000) headerIds.clear();
    headerIds.set(path, known = { id: found.file.id, cwd: found.cwd, ...found.cwd !== cwd && { file } });
  }
  return known.cwd === cwd ? known.id : undefined;
}

/** The live processes that have this session open. Where two do, both write into its file, and nobody can tell whose words are its last. */
function holdersOf(dir: string, id: string): number[] {
  const folder = join(dir, "session-holders", encodeURIComponent(id));
  let names: string[];
  try { names = readdirSync(folder); } catch { return []; }
  return names.flatMap((name) => {
    const pid = Number(/^(\d+)\.json$/.exec(name)?.[1]);
    try { return pid > 0 && processAlive(pid) && holdsStill(join(folder, name), pid, processStartedAt(pid)) ? [pid] : []; } catch { return []; }
  });
}

/** Whether the settings of an OmO, its own or those of its folder, name another place for its sessions. */
const namesStore = (agentDir: string, cwd: string): boolean => [agentDir, ...[".omo", ".senpi", ".pi"].map((name) => join(cwd, name))].some((dir) => ["settings.json", "settings.jsonc"].some((name) => {
  try { return /"sessionDir"\s*:/.test(readConfigText(join(dir, name))); } catch { return false; }
}));

/**
 * Whether words on its screen cannot tell which conversation this pane's OmO is in. Asked only where omoHeldRecord proves
 * nothing. More than one session is open in its folder, or one of a process that is not in the pane: they quote each
 * other. Or it is an OmO that notes what it holds, and holds one whose file is not certain, none for a moment, or one in a
 * folder that its settings or its command name: the words are looked for in the usual store, where only another one is found.
 */
export function omoCrowded(folder: string, processes: readonly { pid: number; argv: readonly string[] }[], home = userHome()): boolean {
  if (processes.some(({ pid, argv }) => argv.some((word) => /^--session-dir(?:=|$)/.test(word)) || processEnviron(pid)?.some((entry) => /^(?:OMO|SENPI|PI)_CODING_AGENT_SESSION_DIR=./.test(entry)))) return true;
  const usual = defaultOmoAgentDir(home), own = processes.map(({ pid, argv }) => { const cwd = processCwd({ pid }, folder), agentDir = omoAgentDir(processEnviron(pid), home, cwd); return { pid, argv, cwd, agentDir, dir: sessionDir(cwd, agentDir) }; });
  if (own.some(({ pid, argv, cwd, agentDir, dir }) => { const startedAt = processStartedAt(pid); return agentDir !== usual || namesStore(agentDir, cwd) || (startedAt !== null && isOmoProcess(argv) && existsSync(join(dir, "session-holders"))); })) return true;
  const places = own.length > 0 ? own.map(({ dir }) => dir) : [sessionDir(folder, usual)];
  return [...new Set(places)].some((dir) => {
    let ids: string[];
    try { ids = readdirSync(join(dir, "session-holders")); } catch { return false; }
    const open = ids.map((id) => holdersOf(dir, decodeURIComponent(id))).filter((pids) => pids.length > 0);
    return open.length > 1 || open.some((pids) => pids.some((pid) => isElsewhere(pid, processes)));
  });
}

/** Whether a process is neither one of these nor started by one, as by a launcher in front; false where the system does not tell (Windows). */
function isElsewhere(pid: number, processes: readonly { pid: number }[]): boolean {
  for (let at: number | null = pid, steps = 0; at !== null && steps < 64; at = processParent(at), steps++) {
    if (processes.some((own) => own.pid === at)) return false;
    if (at <= 1) return true;
  }
  return false;
}

export async function omoTranscriptForPane(paneId: string, cwd: string, panes: HerdrPane[], home = userHome()): Promise<string | null> {
  return (await omoSessionForPane(paneId, cwd, panes, home)).path;
}

export async function omoPanes(panes: HerdrPane[], home = userHome()): Promise<Map<string, { path: string | null; startedAt: number | null }>> {
  const candidates = panes;
  const infos = new Map(await Promise.all(candidates.map(async (pane) => [pane.pane_id, await processInfo(pane.pane_id, snapshotProcessInfo(pane))] as const)));
  const startOf = await processStarts(infos.values());
  const resolved = candidates.map((pane) => resolvePaneRuntime(pane, infos.get(pane.pane_id) ?? null, home, processEnviron, startOf, true));
  const found = new Map<string, { path: string | null; startedAt: number | null }>();
  const cwds = new Set(resolved.flatMap((entry) => entry.omos.length === 0 ? [] : entry.ambiguous ? entry.omos.map((omo) => omo.cwd) : [entry.cwd]));
  for (const cwd of cwds) {
    const transcripts = cwd ? omoTranscriptsResolved(cwd, resolved, home, startOf) : new Map<string, { path: string | null; pending: string | null; startedAt: number | null }>();
    for (const entry of resolved) if (entry.omos.length > 0 && inCwdGroup(entry, cwd)) found.set(entry.pane.pane_id, transcripts.get(entry.pane.pane_id) ?? { path: null, startedAt: null });
  }
  return found;
}
