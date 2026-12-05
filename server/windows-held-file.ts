import { lstatSync, opendirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { windowsFileUsers } from "./windows-restart-manager.ts";

/**
 * The one transcript a pane's agent holds open on Windows, proved through the Restart Manager: Windows has no /proc to
 * list a process's open files. Used for omp (omp.ts) and Codex (codex.ts), whose stores keep one `.jsonl` per session
 * `depth` folders below `sessions`.
 */
export type HeldLayout = { readonly sessions: string; readonly depth: number };
export type HeldFile = { readonly name: string; readonly id: string; readonly pids: readonly number[] };

/**
 * Recency bounds where RM looks for the pane's file (the newest 1024); it never identifies a holder. The
 * rest are only checked to hold nothing of the pane's. Don't use a partial directory walk.
 */
function candidates({ sessions, depth }: HeldLayout): { recent: string[]; rest: string[] } | null {
  const files: { path: string; mtime: number }[] = [];
  let entries = 0;
  function walk(path: string, levels: number): boolean {
    const dir = opendirSync(path);
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        if (++entries > 8192) return false;
        if (levels > 1 && entry.isDirectory() && !walk(join(path, entry.name), levels - 1)) return false;
        if (levels === 1 && entry.isFile() && entry.name.endsWith(".jsonl")) {
          const file = join(path, entry.name);
          const stat = lstatSync(file);
          if (stat.isFile()) files.push({ path: file, mtime: stat.mtimeMs });
        }
      }
      return true;
    } finally { dir.closeSync(); }
  }
  if (!walk(realpathSync(sessions), depth)) return null;
  const sorted = files.sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? -1 : 1)).map(file => file.path);
  return { recent: sorted.slice(0, 1024), rest: sorted.slice(1024) };
}

function fileId(path: string): string | null {
  const stat = lstatSync(path, { bigint: true });
  return stat.isFile() ? `${stat.dev}:${stat.ino}` : null;
}

type Holder = NonNullable<ReturnType<typeof windowsFileUsers>>[number];
type Proof = { readonly name: string; readonly id: string; readonly users: readonly Holder[] };
function sameHolders(expected: readonly Holder[], current: readonly Holder[] | null): boolean {
  return current !== null && current.length === expected.length && expected.every(user =>
    current.some(other => user.pid === other.pid && user.started === other.started));
}

// Per-pane search hints, never authorization. Replacing a slot also prevents an older scan from
// putting its hint back after a newer refresh or after the pane is forgotten.
const proofHints = new Map<string, { proof?: Proof }>();
const MAX_PROOF_HINTS = 128;

export function forgetWindowsHeldFile(key?: string): void {
  if (key === undefined) proofHints.clear();
  else proofHints.delete(key);
}

/**
 * RM reports a union, so split only positive batches until a single file names its holders.
 * Start with recent candidates; once a file is found one negative batch must exclude every other.
 * RM's start time is in 100ns ticks since 1601; a holder born since herdr was asked is a reused
 * PID, not the pane's process. Only an exclusive, unambiguous session can be returned.
 */
export async function windowsHeldFile(layout: HeldLayout, pids: readonly number[], askedAt: number | undefined, key: string | undefined,
  holders = windowsFileUsers, expectedStarts?: ReadonlyMap<number, number>): Promise<HeldFile | null> {
  const hint = key === undefined ? undefined : proofHints.get(key)?.proof;
  const slot: { proof?: Proof } = {};
  if (key !== undefined) {
    proofHints.delete(key);
    proofHints.set(key, slot);
    for (const oldest of proofHints.keys()) {
      if (proofHints.size <= MAX_PROOF_HINTS) break;
      proofHints.delete(oldest);
    }
  }
  if (askedAt === undefined) return null;
  const before = BigInt(askedAt + 11_644_473_600_000) * 10_000n;
  const births = new Map<number, bigint>();
  const found = new Map<string, { id: string; pids: number[] }>();
  const deadline = performance.now() + 3000;
  let queries = 0;
  function owners(paths: string[], exclusive = false) {
    if (++queries > 64 || performance.now() >= deadline) return null;
    const raw = holders(paths);
    if (!raw) return null;
    if (exclusive && raw.some(user => user.pid !== process.pid && !pids.includes(user.pid))) return [];
    const matched = raw.filter(user => pids.includes(user.pid));
    for (const { pid, started } of matched) {
      const sampled = births.get(pid);
      if (started <= 0n || started >= before || (sampled !== undefined && sampled !== started)) return null;
      const expected = expectedStarts?.get(pid);
      if (expected !== undefined && Number(started / 10_000n - 11_644_473_600_000n) !== expected) return null;
      births.set(pid, started);
    }
    return matched;
  }
  async function scan(paths: string[]): Promise<boolean> {
    if (!paths.length) return true;
    await setImmediate();
    const one = paths.length === 1 ? paths[0] : undefined;
    const id = one === undefined ? null : fileId(one);
    const held = owners(paths, one !== undefined);
    if (held === null) return false;
    if (!held.length) return true;
    if (one !== undefined) {
      if (id === null || fileId(one) !== id) return false;
      found.set(one, { id, pids: held.map(user => user.pid) });
      return found.size === 1;
    }
    const half = Math.ceil(paths.length / 2);
    return await scan(paths.slice(0, half)) && await scan(paths.slice(half));
  }
  try {
    const store = candidates(layout);
    if (!store) return null;
    const paths = store.recent;
    let proof: Proof | undefined;
    // Recompute the candidate universe and newest-1024 membership: opening an existing
    // transcript need not change any directory mtime, and a file write can change the ranking.
    if (hint && paths.includes(hint.name) && hint.users.every(user => pids.includes(user.pid)) && fileId(hint.name) === hint.id) {
      const confirmed = owners([hint.name], true);
      // A failed hint lookup is not a failed proof: the full scan may find a different file.
      if (confirmed !== null && fileId(hint.name) !== hint.id) return null;
      if (sameHolders(hint.users, confirmed)) proof = hint;
    }
    if (!proof) {
      if (!await scan(paths.slice(0, 32))) return null;
      if (!found.size && !await scan(paths.slice(32))) return null;
      const match = found.entries().next().value;
      if (!match) return null;
      const [name, { id, pids: heldBy }] = match;
      const confirmed = owners([name], true);
      if (!confirmed || !heldBy.every(pid => confirmed.some(user => user.pid === pid)) || fileId(name) !== id) return null;
      proof = { name, id, users: confirmed.filter(user => heldBy.includes(user.pid)) };
    }
    const { name, id, users } = proof;
    // Even a single remaining file is a union query here: any pane holder, shared or not, is ambiguous,
    // also of a file older than the newest 1024 (asked in batches of that size).
    const others = [...paths.filter(path => path !== name), ...store.rest];
    for (let at = 0; at < others.length; at += 1024) {
      if (owners(others.slice(at, at + 1024))?.length !== 0) return null;
    }
    // The positive probe, warm or cold, preceded exclusion; the file may no longer have its exclusive holder (a /new or
    // a resume let go of it meanwhile).
    if (!sameHolders(users, owners([name], true))) return null;
    if (fileId(name) !== id) return null;
    if (key !== undefined && proofHints.get(key) === slot) slot.proof = proof;
    return { name, id, pids: users.map(user => user.pid) };
  } catch { return null; } // Missing directory, vanished file, or unavailable Restart Manager.
}
