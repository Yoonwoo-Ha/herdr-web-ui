import { type BigIntStats, closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync, realpathSync } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PIECE } from "../../platform/pieces.ts";
import type { DetailRefusal } from "../common/subagent-detail.ts";

/**
 * Bounded reads of a Claude Code session's transcript files, as the subagent scanner (claude-subagents.ts) and the
 * detail read (claude-subagent-detail.ts) make them: only plain files, never followed through a link, and checked to be
 * the file that was looked at. Only the folder helpers (openFolder, sessionFolder, heldFolder, openIn, intact) keep a
 * read inside the session's own subagents folder; openPlain, readLines and readBytes check the file alone, so a caller
 * that needs that confinement goes through the folder helpers. Every open goes through `detailIo.openSync` and `readAt`
 * reads through `detailIo.readSync`; readLines and readBytes call node's readSync directly.
 */
export const READ_BUDGET = 8 * 1024 * 1024;

/** `had`: what an earlier, shorter try read from the same place, which is not read again; this try leaves there what it read. */
export function readLines(path: string, from: number, file: { size: number; exact: string }, limit: number, each: (line: string, end: number) => void, skipping: boolean, had?: { bytes?: Buffer }): { offset: number; skipping: boolean; more: boolean; failed?: true } {
  const size = file.size;
  const fd = openPlain(path, file.exact)?.fd;
  if (fd === undefined) return { offset: from, skipping, more: true, failed: true };
  try {
    const length = Math.min(size - from, limit);
    const buffer = Buffer.alloc(length);
    let got = had?.bytes?.copy(buffer, 0, 0, length) ?? 0;
    while (got < length) {
      const n = readSync(fd, buffer, got, length - got, from + got);
      if (n === 0) break;
      got += n;
    }
    if (had) had.bytes = buffer.subarray(0, got);
    const more = from + got < size;
    let start = 0;
    if (skipping) {
      const newline = buffer.subarray(0, got).indexOf(0x0a);
      if (newline === -1) return { offset: from + got, skipping: true, more };
      start = newline + 1;
    }
    const end = buffer.subarray(0, got).lastIndexOf(0x0a) + 1;
    if (end <= start) {
      if (skipping) return { offset: from + start, skipping: false, more };
      return more && limit >= READ_BUDGET ? { offset: from + got, skipping: true, more } : { offset: from + start, skipping: false, more };
    }
    let offset = from + start;
    for (const line of buffer.subarray(start, end).toString("utf8").split("\n")) {
      offset += Buffer.byteLength(line) + 1;
      if (line.length > 0) each(line, offset);
    }
    return { offset: from + end, skipping: false, more };
  } catch { return { offset: from, skipping, more: true, failed: true }; } finally { closeSync(fd); }
}

/**
 * The same for PIECE bytes of it, or where the line that begins there ends later for as many as that takes, up to `limit`: it finds
 * what a read of `limit` finds, in more reads, each of which goes on behind the one before.
 */
export function readPiece(path: string, from: number, file: { size: number; exact: string }, limit: number, each: (line: string, end: number) => void, skipping: boolean): ReturnType<typeof readLines> {
  const had: { bytes?: Buffer } = {};
  for (let most = PIECE; ; most *= 2) {
    const read = readLines(path, from, file, Math.min(limit, most), each, skipping, had);
    if ((read.offset > from && !read.skipping) || !read.more || read.failed || most >= limit) return read;
  }
}

export type PlainStat = { size: number; mtimeMs: number; id: string; exact: string };

function toPlainStat(stat: BigIntStats, max: number): PlainStat | null {
  const size = Number(stat.size);
  if (!stat.isFile() || size > max) return null;
  // as a number Stats gives it: seconds in milliseconds, then the nanoseconds
  const mtimeMs = Number(stat.mtimeNs / 1_000_000_000n) * 1000 + Number(stat.mtimeNs % 1_000_000_000n) / 1e6;
  return { size, mtimeMs, id: `${Number(stat.dev)}:${Number(stat.ino)}`, exact: identity(stat) };
}

/**
 * A plain file at `path` as one look sees it: `id`, `size` and `mtimeMs` in the number form the versions share
 * (historyVersion), and `exact`, its identity as BigInt, which a read's open must find (openPlain): two NTFS file IDs
 * can round to one number.
 */
export function plain(path: string, max = Infinity): PlainStat | null {
  try {
    return toPlainStat(lstatSync(path, { bigint: true }), max);
  } catch { return null; }
}

/** Off-event-loop equivalent of `plain`, using `fs.promises.lstat` so slow metadata calls do not block the event loop (#5891). */
export async function plainAsync(path: string, max = Infinity): Promise<PlainStat | null> {
  try {
    return toPlainStat(await lstat(path, { bigint: true }), max);
  } catch { return null; }
}

/**
 * `path` opened as the plain file whose identity `plain` looked at (`exact`), of at most `max` bytes: its descriptor
 * and size, or null. Not waited on, not followed: a FIFO or a link put in the file's place after the look neither hangs
 * the read nor leads elsewhere, and another file put there is not the one looked at.
 */
export function openPlain(path: string, exact: string, max = Infinity): { fd: number; size: number } | null {
  let fd: number;
  try { fd = detailIo.openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)); } catch { return null; }
  try {
    const opened = fstatSync(fd, { bigint: true });
    const size = Number(opened.size);
    if (opened.isFile() && size <= max && identity(opened) === exact) return { fd, size };
  } catch {}
  closeSync(fd);
  return null;
}

export function readBytes(path: string, exact: string, from: number, length: number): Buffer | null {
  const fd = openPlain(path, exact)?.fd;
  if (fd === undefined) return null;
  try {
    const buffer = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buffer, got, length - got, from + got);
      if (n === 0) break;
      got += n;
    }
    return buffer.subarray(0, got);
  } catch { return null; } finally { closeSync(fd); }
}

/** where the kernel names each open descriptor's file; absent off Linux */
export const FD_DIR = "/proc/self/fd";
const fdPaths = ((): boolean => { try { return process.platform === "linux" && lstatSync(FD_DIR).isDirectory(); } catch { return false; } })();

export const detailIo = { openSync, readSync };

/**
 * A file's identity as the swap checks compare it, read as BigInt: an NTFS file ID can pass Number.MAX_SAFE_INTEGER, and
 * as a plain number two files made close together in one folder could read as the same file.
 */
const identity = (stat: { dev: bigint; ino: bigint }): string => `${stat.dev}:${stat.ino}`;

/** A folder's identity: a folder that is no link, or null (a link, a file, nothing). */
export function folderId(path: string): string | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    return stat.isDirectory() && !stat.isSymbolicLink() ? identity(stat) : null;
  } catch { return null; }
}

/** Off-event-loop equivalent of `folderId`, using `fs.promises.lstat` (#5891). */
export async function folderIdAsync(path: string): Promise<string | null> {
  try {
    const stat = await lstat(path, { bigint: true });
    return stat.isDirectory() && !stat.isSymbolicLink() ? identity(stat) : null;
  } catch { return null; }
}

/** What tells whether anything came to a folder or went. */
export function folderVersion(dir: string): { sig: string; latestMs: number } {
  try {
    const stat = lstatSync(dir);
    // a link leads to another session's folder, whose agents are none of this one's
    if (!stat.isDirectory()) return { sig: "-", latestMs: 0 };
    return { sig: `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}`, latestMs: Math.max(stat.mtimeMs, stat.ctimeMs) };
  } catch { return { sig: "-", latestMs: 0 }; }
}

export async function folderVersionAsync(dir: string): Promise<{ sig: string; latestMs: number }> {
  try {
    const stat = await lstat(dir);
    if (!stat.isDirectory()) return { sig: "-", latestMs: 0 };
    return { sig: `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}`, latestMs: Math.max(stat.mtimeMs, stat.ctimeMs) };
  } catch { return { sig: "-", latestMs: 0 }; }
}

/** Whether an error says only that nothing is there (a missing entry, or a missing folder on its way), not that it cannot be read. */
const absent = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** What is at `path`, not followed: a plain folder or file with its identity, nothing, something else, or an error that is no answer. */
function look(path: string): { kind: "folder" | "file"; id: string; size: number } | "missing" | "other" | "error" {
  try {
    const stat = lstatSync(path, { bigint: true });
    if (stat.isSymbolicLink()) return "other";
    if (stat.isDirectory()) return { kind: "folder", id: identity(stat), size: Number(stat.size) };
    return stat.isFile() ? { kind: "file", id: identity(stat), size: Number(stat.size) } : "other";
  } catch (error) { return absent(error) ? "missing" : "error"; }
}

function fdPath(fd: number): string | null {
  try { return readlinkSync(`${FD_DIR}/${fd}`); } catch { return null; }
}

async function fdPathAsync(fd: number): Promise<string | null> {
  try { return await readlink(`${FD_DIR}/${fd}`); } catch { return null; }
}

/** The subagents folder of a session, as looked at: each folder on the way and its identity; open where descriptors name their files. */
export interface Folder { path: string; fd: number | null; chain: Array<{ path: string; id: string }> }

function openFolder(store: string, sessionId: string): Folder | DetailRefusal {
  const path = join(store, sessionId, "subagents");
  const chain: Folder["chain"] = [];
  for (const step of [store, join(store, sessionId), path]) {
    const seen = look(step);
    // a folder that is not there has no agent; one that is a link or no folder leads out of the store, and one that
    // cannot be looked at (no permission, an I/O error) is a store not readable now, never an agent gone
    if (seen === "missing") return "not_found";
    if (typeof seen === "string" || seen.kind !== "folder") return "unavailable";
    chain.push({ path: step, id: seen.id });
  }
  if (!fdPaths) return { path, fd: null, chain };
  let fd: number;
  try { fd = detailIo.openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch { return "unavailable"; }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (opened.isDirectory() && identity(opened) === chain.at(-1)!.id && fdPath(fd) === path) return { path, fd, chain };
  } catch {}
  closeSync(fd);
  return "unavailable";
}

export function sessionFolder(parentPath: string): Folder | DetailRefusal {
  let store: string;
  try { store = realpathSync(dirname(parentPath)); } catch { return "unavailable"; }
  return openFolder(store, basename(parentPath, ".jsonl"));
}

export function heldFolder(parentPath: string): { folder: Folder | null; [Symbol.dispose](): void } {
  const opened = sessionFolder(parentPath);
  const folder = typeof opened === "string" ? null : opened;
  return { folder, [Symbol.dispose]: () => { if (folder !== null && folder.fd !== null) closeSync(folder.fd); } };
}

/** Whether the folder is still the one looked at: every folder on the way the same, and the open one where it was. */
export function intact(folder: Folder): boolean {
  return folder.chain.every((step) => folderId(step.path) === step.id) && (folder.fd === null || fdPath(folder.fd) === folder.path);
}

/** Off-event-loop equivalent of `intact`, verifying every folder on the way and the open fd asynchronously (#5891). */
export async function intactAsync(folder: Folder): Promise<boolean> {
  const [chainOk, fdOk] = await Promise.all([
    Promise.all(folder.chain.map(async (step) => await folderIdAsync(step.path) === step.id)).then((hits) => hits.every(Boolean)),
    folder.fd === null ? Promise.resolve(true) : fdPathAsync(folder.fd).then((target) => target === folder.path),
  ]);
  return chainOk && fdOk;
}

/**
 * `name` in `folder`, opened as the plain file it was looked at as: no link, not replaced since the look, at most `max` bytes.
 * `not_found` when there is no such plain file; `unavailable` when one is there but cannot be opened as looked at (no
 * permission, or replaced meanwhile), so a read that fails is never taken for an agent gone from the session.
 */
export function openIn(folder: Folder, name: string, max = Infinity): Opened | DetailRefusal {
  const path = join(folder.path, name);
  // inside the open folder itself where the kernel allows: a folder put in its place leads nowhere else
  const where = folder.fd === null ? path : `${FD_DIR}/${folder.fd}/${name}`;
  const looked = look(where);
  if (looked === "missing") return "not_found";
  // a link, no plain file, or one over its size is none of this agent's; one that cannot be looked at is a store not readable now
  if (looked === "error") return "unavailable";
  if (looked === "other" || looked.kind !== "file" || looked.size > max) return "not_found";
  let fd: number;
  // O_NOFOLLOW: a link put in the file's place after the look is refused by the open itself where the platform has it;
  // O_NONBLOCK: a FIFO put there is opened without waiting for a writer, and refused as no plain file
  try { fd = detailIo.openSync(where, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return "unavailable"; }
  try {
    const opened = fstatSync(fd, { bigint: true });
    const size = Number(opened.size);
    if (opened.isFile() && identity(opened) === looked.id && size <= max && (folder.fd === null || fdPath(fd) === path)) return { fd, size, id: looked.id, path, where };
  } catch {}
  closeSync(fd);
  return "unavailable";
}

interface Opened { fd: number; size: number; id: string; path: string; where: string }

/**
 * Whether an opened file is still the one looked at, where it was looked at, after its read: the same identity at its
 * path, and its descriptor still there (where the kernel names a descriptor's file). A file moved out of the session
 * or its path replaced while it was read may have been read as another file.
 */
export function stillThere(file: Opened): boolean {
  const seen = look(file.where);
  if (typeof seen === "string" || seen.kind !== "file" || seen.id !== file.id) return false;
  try { if (identity(fstatSync(file.fd, { bigint: true })) !== file.id) return false; } catch { return false; }
  return !fdPaths || fdPath(file.fd) === file.path;
}

export function readAt(fd: number, from: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = detailIo.readSync(fd, buffer, got, length - got, from + got);
    if (n === 0) break;
    got += n;
  }
  return buffer.subarray(0, got);
}
