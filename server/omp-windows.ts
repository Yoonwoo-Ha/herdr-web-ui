import { lstatSync, opendirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { windowsFileUsers } from "./windows-restart-manager.ts";
import type { OmpRoute } from "./omp.ts";

/**
 * Recency bounds where RM looks for the pane's file (the newest 1024); it never identifies a holder. The
 * rest are only checked to hold nothing of the pane's. Don't use a partial directory walk.
 */
function candidates({ sessions, depth }: OmpRoute["layout"]): { recent: string[]; rest: string[] } | null {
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

/**
 * RM reports a union, so split only positive batches until a single file names its holders.
 * Start with recent candidates; once a file is found one negative batch must exclude every other.
 * RM's start time is in 100ns ticks since 1601; a holder born since herdr was asked is a reused
 * PID, not the pane's process. Only an exclusive, unambiguous session can be returned.
 */
export async function windowsOmpHeld(route: OmpRoute, holders = windowsFileUsers): Promise<OmpRoute> {
  const unknown = { ...route, openFilesOf: () => null };
  if (route.askedAt === undefined) return unknown;
  const before = BigInt(route.askedAt + 11_644_473_600_000) * 10_000n;
  const births = new Map<number, bigint>();
  const found = new Map<string, { id: string; pids: number[] }>();
  const deadline = performance.now() + 3000;
  let queries = 0;
  function owners(paths: string[], exclusive = false) {
    if (++queries > 64 || performance.now() >= deadline) return null;
    const raw = holders(paths);
    if (!raw) return null;
    if (exclusive && raw.some(user => user.pid !== process.pid && !route.pids.includes(user.pid))) return [];
    const matched = raw.filter(user => route.pids.includes(user.pid));
    for (const { pid, started } of matched) {
      const sampled = births.get(pid);
      if (started <= 0n || started >= before || (sampled !== undefined && sampled !== started)) return null;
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
    const store = candidates(route.layout);
    if (!store) return unknown;
    const paths = store.recent;
    if (!await scan(paths.slice(0, 32))) return unknown;
    if (!found.size && !await scan(paths.slice(32))) return unknown;
    const match = found.entries().next().value;
    if (!match) return unknown;
    const [name, { id, pids }] = match;
    const confirmed = owners([name], true);
    if (!confirmed || !pids.every(pid => confirmed.some(user => user.pid === pid)) || fileId(name) !== id) return unknown;
    // Even a single remaining file is a union query here: any pane holder, shared or not, is ambiguous,
    // also of a file older than the newest 1024 (asked in batches of that size).
    const others = [...paths.filter(path => path !== name), ...store.rest];
    for (let at = 0; at < others.length; at += 1024) {
      if (owners(others.slice(at, at + 1024))?.length !== 0) return unknown;
    }
    return { ...route, openFilesOf: pid => pids.includes(pid) ? [name] : [], heldIdentityOf: path => path === name ? id : undefined };
  } catch { return unknown; } // Missing directory, vanished file, or unavailable Restart Manager.
}
