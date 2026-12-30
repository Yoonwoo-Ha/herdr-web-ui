/** Agy owns one presence lock for the conversation currently displayed in this process. */
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { verifiedAgyResume } from "./agy-resume-stream.ts";
import { heldPaths, LOCK, processIdentity } from "./agy-presence.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { paneProcessInfo } from "../../herdr/client.ts";
import { argvOf } from "../../platform/linux-process.ts";
import { probeProcess } from "../../platform/process-owner.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { descendantProcesses, type ProcessRow } from "../../platform/windows-processes.ts";
import { isCustomAgyStatusRow } from "../../dialogs/agy.ts";
import { agyStartScreenUnused } from "../common/start-screen.ts";

export interface AgyStore {
  root: string; session: string; path: string; pid: number; started: string; ledgerIdentity?: string | null | undefined;
  /** set only on what Windows allows to be read (AgyReading), so that never passes for a store input is bound to */
  readOnly?: never;
  /** Foreground stream visit when a stopped sibling owns the lock. */
  resume?: string;
}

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
const visits = new Map<string, { store: AgyStore | null; id: string; emptyVisit?: string; first?: boolean }>();

export function agyVisit(paneId: string): string | undefined {
  return visits.get(paneId)?.id;
}

/** The store this visit was made for, as it was last read. */
export function agyVisitStore(paneId: string): AgyStore | null {
  return visits.get(paneId)?.store ?? null;
}

/** Only for knowing a new Agy's first conversation as its own. Never use an old visit to send input. */
export function agyOpeningVisit(paneId: string): string | undefined {
  return visits.get(paneId)?.emptyVisit;
}

/** Whether the pane's visit is the first one made there and found an Agy that holds no conversation. */
export function agyFirstVisitEmpty(paneId: string): boolean {
  const entry = visits.get(paneId);
  return entry?.first === true && entry.store === null;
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

/** `unheld` is given the process in front (as agyUnusedProcess names it) when it holds no one conversation. */
export async function resolveAgyStore(pane: Pick<HerdrPane, "agent" | "pane_id">, unheld?: (process: string) => void): Promise<AgyStore | null> {
  const id = pane.pane_id;
  const before = visits.get(id);
  const store = await readAgyStore(pane, undefined, unheld, true);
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
  visits.set(id, { store, id: crypto.randomUUID(), ...(store && current?.store === null && { emptyVisit: current.id }), first: !current });
  if (visits.size > 4096) visits.delete(visits.keys().next().value!);
  return store;
}

/** The store the pane's Agy holds locked now, read without counting as a visit (agyVisit): for a reader outside Chat. */
export async function readAgyStore(pane: Pick<HerdrPane, "agent" | "pane_id">, socket?: string, unheld?: (process: string) => void, chat = false): Promise<AgyStore | null> {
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
    if (!store) {
      if (chat && paths?.length === 0) {
        const resumed = await verifiedAgyResume(pid, async old => agyStoreFromLocks(await heldPaths(old) ?? []));
        if (resumed && resumed.started === before.started && (await readOwner())?.pid === pid) return resumed;
      }
      unheld?.(unwrittenAgy(pane.pane_id, pid, before.started));
      return null;
    }
    const after = processIdentity(pid);
    return before.started === after?.started ? { ...store, pid, started: before.started } : null;
  } catch { return null; }
}

const unwrittenAgy = (paneId: string, pid: number, started: string): string => `unwritten:agy:${paneId}:${pid}:${started}`;

const AGY_SESSION_FLAGS = new Set(["-c", "--continue", "-r", "--resume", "--conversation", "--remote-agent", "-p", "--print", "--prompt", "-i", "--prompt-interactive"]);

function agyProcessArgv(owner: { pid: number; argv?: string[] | null }): string[] | null {
  if (Array.isArray(owner.argv) && owner.argv.length > 0) return owner.argv;
  const argv = argvOf(owner.pid)?.filter(Boolean);
  return argv?.length ? argv : null;
}

function agyStartedOnNoSession(owner: { pid: number; argv?: string[] | null }): boolean {
  const argv = agyProcessArgv(owner);
  return argv !== null && !argv.slice(1).some((arg) => AGY_SESSION_FLAGS.has(arg) || /^(?:-r|--(?:resume|conversation|remote-agent|prompt|prompt-interactive))=/.test(arg));
}

/**
 * Agy 1.6.1 folds a paste above half the terminal height (at most 15 lines), or with a
 * line longer than 1000 code points. It labels the whole paste, including the first line.
 * Only the first fold after our guarded paste into an empty editor can stand for that draft.
 * Keep the same banner, rules, footer and whole-box checks as for visible text.
 */
function agyFirstScreen(screen: string, pasted?: string): boolean {
  const unused = (draft?: string) => agyStartScreenUnused(screen, draft, isCustomAgyStatusRow);
  if (unused(pasted)) return true;
  if (!pasted || !screen.includes("[Pasted text #1 ")) return false;
  const lines = pasted.split("\n");
  if (lines.length > 1 && unused(`[Pasted text #1 +${lines.length} lines]`)) return true;
  return lines.length <= 15 && lines.some(line => Array.from(line).length > 1000)
    && unused(`[Pasted text #1 ${Array.from(pasted).length} chars]`);
}

export async function agyFreshSession(pane: Pick<HerdrPane, "agent" | "pane_id">, screen: string, pasted?: string): Promise<string | null> {
  return agyFirstScreen(screen, pasted) ? await agyUnusedProcess(pane) : null;
}

/** The Agy in front of the pane that has begun no conversation, by its process alone: agyFreshSession asks for its screen too. */
export async function agyUnusedProcess(pane: Pick<HerdrPane, "agent" | "pane_id">): Promise<string | null> {
  // Windows names held locks from a shared, cached scan: an empty answer there proves no absence
  if (process.platform === "win32" || pane.agent !== "agy") return null;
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
    return before.started === after?.started ? unwrittenAgy(pane.pane_id, owner.pid, before.started) : null;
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

export function sameAgyStore(a: Omit<AgyStore, "readOnly">, b: Omit<AgyStore, "readOnly"> | null): boolean {
  return b !== null && a.pid === b.pid && a.started === b.started && a.path === b.path
    && a.ledgerIdentity === b.ledgerIdentity && a.resume === b.resume;
}
