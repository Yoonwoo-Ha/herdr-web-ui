/**
 * Lightweight, read-only `.git` metadata inspection for workspace-switch endpoints (diff, log, PR,
 * favicon). Reads `.git`, `HEAD`, `index`, and `refs/` directly from disk in ~0.1 ms with zero
 * subprocess spawns, falling back to `git` on anything non-standard (reftable, symlinks, custom
 * git binary, etc.).
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

import type { RepoDiffRepository } from "../../../../packages/protocol/protocol.ts";

const FAST_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_WALK_DEPTH = 64;
const MAX_PACKED_REFS_BYTES = 8 * 1024 * 1024;
const MAX_META_BYTES = 64 * 1024;
const MAX_REF_DIRS = 64;
const MAX_LOOSE_REFS = 128;
const COARSE_TICK_MS = 50;

export interface FastGitInfo {
  readonly repository: RepoDiffRepository;
  readonly gitDir: string;
  readonly commonDir: string;
}

function readTrimmed(path: string): string | null {
  try {
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.size > MAX_META_BYTES) return null;
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

function resolvePackedRef(commonDir: string, refName: string): { found: boolean; oid: string | null } | null {
  const packedPath = join(commonDir, "packed-refs");
  let stat;
  try {
    stat = statSync(packedPath, { throwIfNoEntry: false });
  } catch {
    return null;
  }
  if (stat === undefined) return { found: false, oid: null };
  if (!stat.isFile() || stat.size > MAX_PACKED_REFS_BYTES) return null;
  let content: string;
  try {
    content = readFileSync(packedPath, "utf8");
  } catch {
    return null;
  }
  const suffix = ` ${refName}`;
  for (const line of content.split("\n")) {
    if (line.length === 0 || line[0] === "#" || line[0] === "^") continue;
    const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (!clean.endsWith(suffix)) continue;
    const oid = clean.slice(0, clean.length - suffix.length);
    if (FAST_OID.test(oid)) return { found: true, oid };
  }
  return { found: false, oid: null };
}

/**
 * Inspect the git working tree containing `cwd` directly from `.git` files.
 * Returns null if `cwd` is not a standard git working tree or uses an unsupported layout,
 * so callers can fall back to `git rev-parse`.
 */
export function fastGitInfo(cwd: string): FastGitInfo | null {
  let real: string;
  try {
    real = realpathSync(cwd);
  } catch {
    return null;
  }
  try {
    if (!statSync(real).isDirectory()) return null;
  } catch {
    return null;
  }

  let dir = real;
  for (let depth = 0; depth < MAX_WALK_DEPTH; depth++) {
    const dotGit = join(dir, ".git");
    let dotStat;
    try {
      dotStat = lstatSync(dotGit, { throwIfNoEntry: false });
    } catch {
      return null;
    }
    if (dotStat !== undefined) {
      if (dotStat.isSymbolicLink()) return null;
      let gitDir: string;
      let commonDir: string;
      if (dotStat.isDirectory()) {
        if (!existsSync(join(dotGit, "HEAD"))) return null;
        gitDir = dotGit;
        commonDir = dotGit;
      } else if (dotStat.isFile()) {
        const pointer = readTrimmed(dotGit);
        const match = pointer?.match(/^gitdir:\s*(.+)$/);
        if (!match) return null;
        try {
          gitDir = realpathSync(resolve(dir, match[1]!));
        } catch {
          return null;
        }
        const commonRel = readTrimmed(join(gitDir, "commondir"));
        if (commonRel !== null && commonRel.length > 0) {
          try {
            commonDir = realpathSync(resolve(gitDir, commonRel));
          } catch {
            return null;
          }
        } else {
          commonDir = gitDir;
        }
      } else {
        return null;
      }

      // Inside .git/ (or its subdirectories) is not a working tree.
      if (real === gitDir || real.startsWith(gitDir + sep) || real === commonDir || real.startsWith(commonDir + sep)) {
        return null;
      }
      // Fall back to git for reftable backends.
      if (existsSync(join(commonDir, "reftable")) || existsSync(join(gitDir, "reftable"))) {
        return null;
      }

      const headRaw = readTrimmed(join(gitDir, "HEAD"));
      if (headRaw === null) return null;
      if (headRaw.startsWith("ref:")) {
        const refName = headRaw.slice(4).trim();
        if (refName === "" || refName.includes("..")) return null;
        if (refName === "refs/heads/.invalid") return null;
        const branch = refName.startsWith("refs/heads/") ? refName.slice("refs/heads/".length) : null;
        // Look up loose ref in gitDir (per-worktree) then commonDir, then packed-refs.
        let oid: string | null = null;
        let resolved = false;
        for (const base of gitDir === commonDir ? [gitDir] : [gitDir, commonDir]) {
          const refPath = join(base, refName);
          const refText = readTrimmed(refPath);
          if (refText !== null) {
            if (FAST_OID.test(refText)) {
              oid = refText;
              resolved = true;
              break;
            }
            // Symbolic ref chain or malformed loose ref: fall back to git.
            return null;
          }
        }
        if (!resolved) {
          const packed = resolvePackedRef(commonDir, refName);
          if (packed === null) return null;
          if (packed.found) oid = packed.oid;
        }
        return {
          repository: {
            root: dir,
            branch,
            head: oid,
            detached: branch === null && oid !== null,
            unborn: oid === null,
          },
          gitDir,
          commonDir,
        };
      }
      if (FAST_OID.test(headRaw)) {
        return {
          repository: {
            root: dir,
            branch: null,
            head: headRaw,
            detached: true,
            unborn: false,
          },
          gitDir,
          commonDir,
        };
      }
      return null;
    }

    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function gitCommonDirFor(cwd: string): string | null {
  return fastGitInfo(cwd)?.commonDir ?? null;
}

function statToken(path: string): { token: string; mtimeMs: number | null } {
  try {
    const s = statSync(path, { bigint: true });
    return {
      token: `${s.dev}:${s.ino}:${s.nlink}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`,
      mtimeMs: Number(s.mtimeNs / 1_000_000n),
    };
  } catch {
    return { token: "missing", mtimeMs: null };
  }
}

export function gitIndexStamp(gitDir: string): string {
  return statToken(join(gitDir, "index")).token;
}

/**
 * Lightweight fingerprint of a repository's refs (`HEAD`, `packed-refs`, `refs/`).
 * Returns null if refs cannot be cheaply fingerprinted (e.g. > 64 ref subdirectories or
 * a ref directory was modified within the last coarse filesystem tick without loose-ref inodes),
 * signalling callers to bypass the cache for safety.
 */
export function gitRefsStamp(gitDir: string, commonDir: string, now = Date.now()): string | null {
  const parts: string[] = [];
  const head = statToken(join(gitDir, "HEAD"));
  parts.push(`H:${head.token}`);
  const packed = statToken(join(commonDir, "packed-refs"));
  parts.push(`P:${packed.token}`);

  const refsRoot = join(commonDir, "refs");
  const queue = [refsRoot];
  let dirsSeen = 0;
  let looseSeen = 0;
  let looseOverflow = false;
  let recentDir = false;

  while (queue.length > 0) {
    const dir = queue.shift()!;
    dirsSeen += 1;
    if (dirsSeen > MAX_REF_DIRS) return null;
    const dirStat = statToken(dir);
    parts.push(`D:${dir}:${dirStat.token}`);
    if (dirStat.mtimeMs !== null && now - dirStat.mtimeMs >= 0 && now - dirStat.mtimeMs < COARSE_TICK_MS) {
      recentDir = true;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
      } else if (!looseOverflow) {
        looseSeen += 1;
        if (looseSeen > MAX_LOOSE_REFS) {
          looseOverflow = true;
        } else {
          // Loose ref files change inode on every atomic git update-ref rename,
          // so even same-tick updates produce a distinct stamp.
          parts.push(`R:${full}:${statToken(full).token}`);
        }
      }
    }
  }

  // If loose ref count exceeded our per-file cap and a ref dir was just modified, skip cache.
  if (looseOverflow && recentDir) return null;
  return parts.join("\0");
}

export function lruPut<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value!);
}
