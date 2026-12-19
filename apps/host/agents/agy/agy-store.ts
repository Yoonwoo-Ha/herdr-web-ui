/** Agy owns one presence lock for the conversation currently displayed in this process. */
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { heldPaths, LOCK, processIdentity } from "./agy-presence.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { paneProcessInfo } from "../../herdr/client.ts";
import { probeProcess } from "../../platform/process-owner.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { descendantProcesses, forgetWindowsProcessTable, type ProcessRow } from "../../platform/windows-processes.ts";
import { windowsHolders } from "../../platform/windows-restart-manager.ts";
export { windowsHolders, type RestartManagerApi } from "../../platform/windows-restart-manager.ts";
import { agyStartScreenUnused } from "../common/start-screen.ts";

export interface AgyStore { root: string; session: string; path: string; pid: number; started: string; ledgerIdentity?: string | null | undefined }

/** Only paths held by the selected process are candidates; directory contents aren't evidence. */
export function agyStoreFromLocks(paths: readonly string[]): Pick<AgyStore, "root" | "session" | "path" | "ledgerIdentity"> | null {
  const locks = new Set<string>();
  for (const path of paths) {
    if (basename(dirname(path)) !== "presence" || !LOCK.test(basename(path))) continue;
    try {
      const canonical = realpathSync(path);
      if (basename(dirname(canonical)) !== "presence" || basename(canonical) !== basename(path) || !statSync(canonical).isFile()) return null;
      locks.add(canonical);
    } catch { return null; }
  }
  if (locks.size !== 1) return null;
  const lock = locks.values().next().value;
  if (!lock) return null;
  try {
    const root = dirname(dirname(lock));
    const session = basename(lock, ".lock");
    const path = join(root, "brain", session, ".system_generated", "logs", "transcript_full.jsonl");
    // An unwritten ledger needs the catalog check in transcript-paths. A redirected ledger
    // must not reach either the task poller or a control lookup, even before Chat reads it.
    const ledger = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    if (ledger && (!ledger.isFile() || ledger.nlink !== 1n || realpathSync(path) !== path)) return null;
    const ledgerIdentity = ledger ? `${ledger.dev}:${ledger.ino}` : null;
    return { root, session, path, ledgerIdentity };
  } catch { return null; }
}

/**
 * Restart Manager discovers open files, not ownership of a byte-range lock. Keep discovery
 * separate from the proof: even a singleton from this cache cannot authorize Chat on Windows.
 */
const MAX_WINDOWS_CANDIDATES = 4096;
const WINDOWS_SCAN_TTL_MS = 5_000;

/** Agy keeps one lock per conversation under its data dir; presence mirrors the agent's own store. */
export function windowsLockCandidates(env: Record<string, string | undefined> = process.env, home = homedir()): string[] {
  const presence = join(env["ANTIGRAVITY_APP_DATA_DIR"] || join(home, ".gemini", "antigravity-cli"), "presence");
  let names: string[];
  try { names = readdirSync(presence); } catch { return []; }
  const candidates = names.filter((name) => LOCK.test(name)).map((name) => join(presence, name));
  return candidates.length > MAX_WINDOWS_CANDIDATES ? [] : candidates;
}

/** `complete` is false when a holder query failed: such a pass names no pid's only lock. */
interface WindowsScan { at: number; candidates: string; owners: Map<number, string[]>; complete: boolean }
type WindowsHolders = (path: string) => number[] | null;
const holds = (getHolders: WindowsHolders, path: string, pid: number): boolean => getHolders(path)?.includes(pid) ?? false;
let windowsScan: WindowsScan | null = null;
let windowsScanning: Promise<WindowsScan> | null = null;
let windowsScanId = 0;

function invalidateWindowsScan(): void {
  windowsScan = null;
  windowsScanning = null;
  windowsScanId += 1;
}

export function resetWindowsScanCacheForTest(): void {
  invalidateWindowsScan();
  windowsNegative.clear();
  windowsHeld.clear();
  forgetWindowsProcessTable();
}

/**
 * One pass over the candidates, shared by every caller and every pane. Each `RmGetList` call blocks,
 * so the pass yields between them: a scan takes a few seconds without stalling the server.
 */
function windowsScanAll(
  getHolders: WindowsHolders = windowsHolders,
  getCandidates: () => string[] = windowsLockCandidates,
): Promise<WindowsScan> {
  const known = windowsScan;
  if (known && Date.now() - known.at < WINDOWS_SCAN_TTL_MS) return Promise.resolve(known);
  if (!windowsScanning) {
    const id = ++windowsScanId;
    windowsScanning = (async () => {
      const owners = new Map<number, string[]>();
      const candidates = getCandidates();
      let complete = true;
      for (const path of candidates) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (windowsScanId !== id) break;
        const holders = getHolders(path);
        if (holders === null) complete = false;
        for (const pid of holders ?? []) owners.set(pid, [...(owners.get(pid) ?? []), path]);
      }
      const scan = { at: Date.now(), candidates: JSON.stringify([...candidates].sort()), owners, complete };
      if (windowsScanId !== id) return windowsScanAll(getHolders, getCandidates);
      windowsScan = scan;
      return scan;
    })().finally(() => { windowsScanning = null; });
  }
  return windowsScanning;
}

const windowsNegative = new Map<number, { listing: string; scanAt: number; delay: number; next: number }>();

const windowsHeld = new Map<number, { path: string; proven: number }>();
const WINDOWS_HELD_MAX_AGE_MS = 60_000;
function rememberHeld(pid: number, path: string, proven: number): void {
  windowsNegative.delete(pid);
  windowsHeld.set(pid, { path, proven });
  if (windowsHeld.size > 64) windowsHeld.delete(windowsHeld.keys().next().value!);
}

export async function windowsHeldPaths(
  pid: number,
  getHolders: WindowsHolders = windowsHolders,
  getCandidates: () => string[] = windowsLockCandidates,
): Promise<string[]> {
  const known = windowsHeld.get(pid);
  if (known !== undefined) {
    const newer = windowsScan !== null && windowsScan.at > known.proven ? windowsScan.owners.get(pid) ?? [] : null;
    const stillOnly = newer === null || (newer.length === 1 && newer[0] === known.path);
    if (stillOnly && Date.now() - known.proven < WINDOWS_HELD_MAX_AGE_MS && holds(getHolders, known.path, pid)) return [known.path];
    windowsHeld.delete(pid);
    if (stillOnly) invalidateWindowsScan();
  }
  if (!windowsScanning && (!windowsScan || Date.now() - windowsScan.at >= WINDOWS_SCAN_TTL_MS)) {
    const candidates = getCandidates();
    const listing = JSON.stringify([...candidates].sort());
    if (windowsScan && windowsScan.candidates !== listing) {
      invalidateWindowsScan();
      windowsNegative.clear();
    }
    const negative = windowsNegative.get(pid);
    if (negative && negative.listing === listing && Date.now() < negative.next) return [];
    getCandidates = () => candidates;
  }
  // Only a fresh, complete scan establishes singleton evidence; confirm it on every refresh.
  const seen = windowsScan?.owners.get(pid);
  if (windowsScan?.complete && Date.now() - windowsScan.at < WINDOWS_SCAN_TTL_MS && seen?.length === 1) {
    if (holds(getHolders, seen[0]!, pid)) { rememberHeld(pid, seen[0]!, windowsScan.at); return seen; }
    invalidateWindowsScan();
  }
  const scan = await windowsScanAll(getHolders, getCandidates);
  const scanned = scan.owners.get(pid) ?? [];
  const held = scanned.filter((path) => holds(getHolders, path, pid));
  // ownership moved during the pass: a lock it never saw may be held too, so nothing is proven,
  // and the pid backs off like any unresolved one instead of rescanning on every refresh
  const moved = held.length !== scanned.length;
  if (moved) invalidateWindowsScan();
  else if (held.length === 1 && scan.complete) {
    rememberHeld(pid, held[0]!, scan.at);
    return held;
  }
  const previous = windowsNegative.get(pid);
  if (previous?.scanAt !== scan.at) {
    const base = previous?.listing === scan.candidates ? previous.delay : WINDOWS_SCAN_TTL_MS / 2;
    const delay = Math.min(base * 2, 60_000);
    windowsNegative.set(pid, { listing: scan.candidates, scanAt: scan.at, delay, next: scan.at + delay });
    if (windowsNegative.size > 64) windowsNegative.delete(windowsNegative.keys().next().value!);
  }
  return scan.complete && !moved ? held : [];
}

/**
 * The foreground name can differ from the pane's already-normalized agent name: the Antigravity CLI's package (Homebrew's
 * cask on macOS and on Linux) puts `agy` on PATH as a wrapper that starts a binary named `antigravity`, which is what runs in front.
 */
export function isAgyProcessName(name: unknown, platform = process.platform): boolean {
  if (typeof name !== "string") return false;
  if (platform === "win32") return /(?:^|[\\/])agy(?:\.exe)?$/i.test(name);
  return name === "agy" || name === "antigravity";
}

/**
 * On Windows, herdr names only the shell (`pwsh.exe`) in `foreground_processes`, so an Agy
 * started inside a shell is resolved from that shell's descendants in the process table.
 */
export async function windowsShellAgy(
  shellPid: number,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
): Promise<{ pid: number; argv: string[] }[] | null> {
  const rows = await table();
  if (rows.length === 0) return null;
  return descendantProcesses(rows, shellPid).filter(
    (entry) => Number.isSafeInteger(entry.pid) && entry.pid > 1 && isAgyProcessName(entry.argv[0], "win32"),
  );
}

export async function agyPaneProcess(
  paneId: string,
  platform = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
  socket?: string,
): Promise<{ pid: number; argv?: string[] | null } | null> {
  const info = await paneProcessInfo(paneId, socket);
  if (info?.pane_id !== paneId) return null;
  const owners = (info?.foreground_processes ?? []).filter((p) => isAgyProcessName(p.name, platform) && Number.isSafeInteger(p.pid) && p.pid > 1);
  if (owners.length > 0) return owners.length === 1 ? owners[0]! : null;
  if (platform !== "win32") return null;
  const shell = info?.shell_pid;
  if (typeof shell !== "number" || !Number.isSafeInteger(shell) || shell <= 1) return null;
  const descendants = await windowsShellAgy(shell, table);
  return descendants?.length === 1 ? descendants[0]! : null;
}

// A read through Chat also counts as a visit. Returning to the same PID and file must not revive
// a previous answer or pending send. Eviction forgets the visit, never reuses its identity.
const visits = new Map<string, { store: AgyStore | null; id: string; emptyVisit?: string }>();

export function agyVisit(paneId: string): string | undefined {
  return visits.get(paneId)?.id;
}

/** Only for checking the first task's report. Never use an old visit to send input. */
export function agyOpeningVisit(paneId: string): string | undefined {
  return visits.get(paneId)?.emptyVisit;
}

/** Keep the visit until the owner exits or the PID belongs to another process. */
export function agyOwnsPane(paneId: string): boolean {
  const entry = visits.get(paneId);
  if (!entry?.store) return false;
  const { pid, started } = entry.store;
  try {
    const live = processIdentity(pid);
    if (live?.started === started) return true;
    // A failed macOS sysctl and an exited process both have no start time.
    if (live === null && probeProcess(pid) !== "absent") throw new Error("Could not verify the Agy process");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ENOENT" && code !== "ESRCH") throw error;
  }
  releaseAgyPane(paneId, entry.id);
  return false;
}

/** A delayed foreground check can release only the visit it observed. */
export function releaseAgyPane(paneId: string, visit: string | undefined): void {
  const entry = visits.get(paneId);
  if (!entry?.store || entry.id !== visit) return;
  visits.set(paneId, { store: null, id: crypto.randomUUID() });
}

export async function resolveAgyStore(pane: Pick<HerdrPane, "agent" | "pane_id">): Promise<AgyStore | null> {
  const id = pane.pane_id;
  const before = visits.get(id);
  const store = await readAgyStore(pane);
  const current = visits.get(id);
  if (current) {
    if (store ? sameAgyStore(store, current.store) : !current.store) return store;
    // Allow an unwritten brand-new session to create its initial transcript file without minting a
    // spurious visit change, while recording its concrete inode so any subsequent replacement (A -> B -> A)
    // mints fresh monotonic visit IDs and prevents transcript ABA (#6651).
    if (store && current.store && current.store.ledgerIdentity === null && store.ledgerIdentity != null
      && store.pid === current.store.pid && store.started === current.store.started && store.path === current.store.path) {
      if (before !== current) return null;
      current.store = store;
      return store;
    }
  }
  // An older lookup cannot replace a newer observation.
  if (before !== current) return null;
  visits.set(id, { store, id: crypto.randomUUID(), ...(store && current?.store === null && { emptyVisit: current.id }) });
  if (visits.size > 4096) visits.delete(visits.keys().next().value!);
  return store;
}

/** The store the pane's Agy holds locked now, read without counting as a visit (agyVisit): for a reader outside Chat. */
export async function readAgyStore(pane: Pick<HerdrPane, "agent" | "pane_id">, socket?: string): Promise<AgyStore | null> {
  if (pane.agent !== "agy" || (process.platform !== "linux" && process.platform !== "darwin")) return null;
  try {
    const readOwner = () => agyPaneProcess(pane.pane_id, undefined, undefined, socket);
    const owner = await readOwner();
    if (!owner) return null;
    const { pid } = owner;
    const before = processIdentity(pid);
    if (!before) return null;
    // herdr's first list may predate the process the locks are read from, when the Agy it named exited
    // and its pid was reused. Ask again before reading them: the locks are then the last evidence
    // gathered, and that answer and they both lie between two reads of one birth identity.
    const current = await readOwner();
    if (current?.pid !== pid) return null;
    const paths = await heldPaths(pid);
    const store = paths ? agyStoreFromLocks(paths) : null;
    if (!store) return null;
    const after = processIdentity(pid);
    return before.started === after?.started ? { ...store, pid, started: before.started } : null;
  } catch { return null; }
}

const AGY_SESSION_FLAGS = new Set(["-c", "--continue", "--conversation", "--remote-agent", "-p", "--print", "--prompt", "-i", "--prompt-interactive"]);

function agyProcessArgv(owner: { pid: number; argv?: string[] | null }): string[] | null {
  if (Array.isArray(owner.argv) && owner.argv.length > 0) return owner.argv;
  if (process.platform !== "linux") return null;
  try {
    const argv = readFileSync(`/proc/${owner.pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    return argv.length > 0 ? argv : null;
  } catch { return null; }
}

function agyStartedOnNoSession(owner: { pid: number; argv?: string[] | null }): boolean {
  const argv = agyProcessArgv(owner);
  return argv !== null && !argv.slice(1).some((arg) => AGY_SESSION_FLAGS.has(arg) || /^--(?:conversation|remote-agent|prompt|prompt-interactive)=/.test(arg));
}

export async function agyFreshSession(pane: Pick<HerdrPane, "agent" | "pane_id">, screen: string, pasted?: string): Promise<string | null> {
  // Windows names held locks from a shared, cached scan: an empty answer there proves no absence
  if (process.platform === "win32" || pane.agent !== "agy" || !agyStartScreenUnused(screen, pasted)) return null;
  try {
    const owner = await agyPaneProcess(pane.pane_id);
    if (!owner || !agyStartedOnNoSession(owner)) return null;
    const before = processIdentity(owner.pid);
    if (!before) return null;
    // As in resolveAgyStore: the pane must still name this process, asked before its locks are read,
    // and its arguments are read again here, inside the same birth identity as the locks.
    const current = await agyPaneProcess(pane.pane_id);
    if (current?.pid !== owner.pid || !agyStartedOnNoSession(current)) return null;
    const paths = await heldPaths(owner.pid);
    if (paths?.length !== 0) return null;
    const after = processIdentity(owner.pid);
    return before.started === after?.started ? `unwritten:agy:${pane.pane_id}:${owner.pid}:${before.started}` : null;
  } catch { return null; }
}

/**
 * The Agy in front of the pane and the conversation it shows, for a control bound to both (pane-control.ts): the
 * session of the one lock its process holds, or null where it provably holds none (it has shown no conversation yet).
 * Undefined where that cannot be told: no single Agy in front, more than one lock, a lock that cannot be read, a
 * process replaced during the read, or a platform whose locks are not read this way.
 */
export async function agyShown(pane: Pick<HerdrPane, "agent" | "pane_id">): Promise<{ pid: number; started: string; session: string | null } | undefined> {
  if (pane.agent !== "agy" || (process.platform !== "linux" && process.platform !== "darwin")) return undefined;
  try {
    const owner = await agyPaneProcess(pane.pane_id);
    if (!owner) return undefined;
    const before = processIdentity(owner.pid);
    if (!before) return undefined;
    // As in readAgyStore: the pane must still name this process, asked before its locks are read.
    const current = await agyPaneProcess(pane.pane_id);
    if (current?.pid !== owner.pid) return undefined;
    const paths = await heldPaths(owner.pid);
    if (paths === null) return undefined;
    const store = paths.length === 0 ? null : agyStoreFromLocks(paths);
    if (paths.length > 0 && store === null) return undefined;
    const after = processIdentity(owner.pid);
    return before.started === after?.started ? { pid: owner.pid, started: before.started, session: store?.session ?? null } : undefined;
  } catch { return undefined; }
}

export function sameAgyStore(a: AgyStore, b: AgyStore | null): boolean {
  return b !== null && a.pid === b.pid && a.started === b.started && a.path === b.path
    && a.ledgerIdentity === b.ledgerIdentity;
}
