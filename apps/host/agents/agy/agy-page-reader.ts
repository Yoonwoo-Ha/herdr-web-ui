/** Private SQLite pager. Neither SQLite nor its WAL recovery ever gets a writable agent file. */
import { accessSync, closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync, type BigIntStats } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import type { SnapshotCache } from "../../platform/sqlite-snapshot.ts";
import { SnapshotUnavailable } from "../../platform/sqlite-snapshot.ts";

interface PackedReader extends Blob { readonly name: string }

function findReader(): string | PackedReader | undefined {
  if (process.platform !== "linux" || process.arch !== "x64") return undefined;
  const packed = (Bun.embeddedFiles as readonly PackedReader[]).find(({ name }) => name.startsWith("ovis-agy-reader-") && name.endsWith(".gz"));
  if (packed) return packed;
  // Source builds may opt in with the server's own configuration. Never use a pane's PATH.
  const path = process.env.OVIS_AGY_READER;
  if (!path || !isAbsolute(path)) return undefined;
  try { accessSync(path, constants.X_OK); return path; } catch { return undefined; }
}

export const AGY_READER = findReader();
export class AgyReaderUnavailable extends Error {}

function runReader(reader: NonNullable<typeof AGY_READER>, op: "catalog" | "pending", db: number, wal?: number) {
  let dir: string | undefined;
  try {
    let exe: string;
    if (typeof reader === "string") exe = reader;
    else {
      dir = mkdtempSync(join(tmpdir(), "ovis-agy-reader-"));
      exe = join(dir, "ovis-agy-reader");
      writeFileSync(exe, Bun.gunzipSync(readFileSync(new URL(reader.name, import.meta.url))), { flag: "wx", mode: 0o700 });
    }
    const result = Bun.spawnSync([exe, op, wal === undefined ? "main" : "wal"], {
      stdio: wal === undefined ? ["ignore", "pipe", "pipe", db] : ["ignore", "pipe", "pipe", db, wal],
      env: { LC_ALL: "C" }, timeout: 8000, maxBuffer: 20 * 1024 * 1024,
    });
    // The ELF loader and a failed SQLite query can both exit 1. The reader writes
    // no diagnostics on a query failure, which must never trigger a snapshot retry.
    if (result.exitCode === 126 || result.exitCode === 127 || (result.exitCode === 1
      && /: (?:error while loading shared libraries:|version .+ not found \(required by )/.test(result.stderr.toString()))) {
      throw new AgyReaderUnavailable();
    }
    return result;
  } catch (error) {
    if (error instanceof AgyReaderUnavailable) throw error;
    // A loader or a noexec temporary directory can prevent an otherwise valid install from using the helper.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOEXEC" || code === "EACCES" || code === "EPERM") throw new AgyReaderUnavailable();
    throw error;
  } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
}
const stamp = (s: BigIntStats) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
const inspect = (p: string) => lstatSync(p, { bigint: true, throwIfNoEntry: false });

export function readAgyPages<T>(reader: NonNullable<typeof AGY_READER>, path: string, cache: SnapshotCache<T> | null,
  beforeOpen?: () => void, op: "catalog" | "pending" = "catalog"): T {
  if (realpathSync(path) !== path) throw new SnapshotUnavailable();
  const pinned: { path: string; fd: number; stat: BigIntStats }[] = [];
  const missing: string[] = [];
  const began = Date.now();
  const pin = (p: string, optional = false) => {
    if (optional && !inspect(p)) { missing.push(p); return undefined; }
    const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile()) throw new SnapshotUnavailable();
      pinned.push({ path: p, fd, stat });
      return fd;
    } catch (e) { closeSync(fd); throw e; }
  };
  try {
    const db = pin(path)!;
    const header = Buffer.alloc(20);
    const headerBytes = readSync(db, header, 0, 20, 0);
    const wal = pin(path + "-wal", true);
    const shm = pin(path + "-shm", true);
    if (inspect(path + "-journal")) throw new SnapshotUnavailable();
    missing.push(path + "-journal");
    const useWal = wal !== undefined && (op === "pending" || (shm !== undefined && header[18] === 2 && header[19] === 2));
    beforeOpen?.();
    if (headerBytes !== 20) throw new SnapshotUnavailable();
    const key = "paged:" + pinned.map(p => p.path.slice(path.length) + ":" + stamp(p.stat)).join("|");
    const cached = cache?.get(key);
    let value = cached;
    if (value === undefined) {
      const result = runReader(reader, op, db, useWal ? wal : undefined);
      if (result.exitCode !== 0) throw new SnapshotUnavailable();
      value = JSON.parse(result.stdout.toString(), op === "pending"
        ? (k: string, v: unknown) => k === "payload" && typeof v === "string" ? Buffer.from(v, "hex") : v
        : undefined) as T;
    }
    // The VFS uses a private index and takes no locks on the live DB. A race invalidates even a cache hit.
    for (const p of pinned) {
      const current = inspect(p.path);
      if (!current || stamp(current) !== stamp(p.stat) || stamp(fstatSync(p.fd, { bigint: true })) !== stamp(p.stat)
        || realpathSync(p.path) !== p.path) throw new SnapshotUnavailable();
    }
    if (missing.some(p => inspect(p) !== undefined)) throw new SnapshotUnavailable();
    if (cached === undefined && pinned.every(p => began - Number(p.stat.mtimeNs / 1000000n) >= 2000
      && began - Number(p.stat.ctimeNs / 1000000n) >= 2000)) cache?.set(key, value);
    return value;
  } finally { for (const p of pinned) closeSync(p.fd); }
}
