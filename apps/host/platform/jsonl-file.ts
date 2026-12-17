/**
 * An append-only JSONL file of the state folder, the owner's alone: the folder is made 0700 when it is missing, the file
 * is opened 0600 with O_NOFOLLOW (a symlink or a non-file there is refused), and once a line would take it past
 * `fileBytes` it is rotated to `<path>.1` and on, `files` files kept in all. The request log
 * (apps/host/routes/request-log.ts) and the remote action log (apps/host/services/access/audit-log.ts) write through it;
 * each call throws what failed, and each log decides what a failure means.
 */
import { closeSync, constants, existsSync, fchmodSync, fstatSync, ftruncateSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export class JsonlFile {
  private fd: number | undefined;

  constructor(readonly path: string, private readonly limits: { readonly fileBytes: number; readonly files: number }) {}

  /** Opens the file now, where it is not open yet: a log that wants to know at once whether it can write. */
  open(): void {
    this.fd ??= openPrivate(this.path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
  }

  /** Appends `line` whole or not at all: a write the disk took only part of is cut back off before the error is thrown. */
  append(line: Buffer): void {
    this.open();
    if (fstatSync(this.fd!).size + line.length > this.limits.fileBytes) this.rotate();
    const fd = this.fd!;
    const start = fstatSync(fd).size;
    let written = 0;
    try {
      while (written < line.length) written += writeSync(fd, line, written);
    } catch (error) {
      if (written > 0) try { ftruncateSync(fd, start); } catch { /* the error that stopped the write is the one to tell */ }
      throw error;
    }
  }

  close(): void {
    const fd = this.fd;
    this.fd = undefined;
    if (fd !== undefined) try { closeSync(fd); } catch { /* already gone */ }
  }

  private rotate(): void {
    this.close();
    const oldest = `${this.path}.${this.limits.files - 1}`;
    if (existsSync(oldest)) rmSync(oldest, { force: true });
    for (let index = this.limits.files - 2; index >= 0; index--) {
      const from = index === 0 ? this.path : `${this.path}.${index}`;
      if (existsSync(from)) renameSync(from, `${this.path}.${index + 1}`);
    }
    this.open();
  }
}

/** Replaces `path`'s contents with `text`, as the owner's file, never through a symlink. */
export function writePrivateFile(path: string, text: string): void {
  const fd = openPrivate(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
  try {
    const bytes = Buffer.from(text);
    let written = 0;
    while (written < bytes.length) written += writeSync(fd, bytes, written);
  } finally {
    closeSync(fd);
  }
}

/** A failure's code as a log may name it: an errno-like word, never the message (which may hold a path or a value). */
export const errorCode = (error: unknown): string => typeof error === "object" && error !== null && "code" in error
  && typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : "UNKNOWN";

function openPrivate(path: string, flags: number): number {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(path, flags | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    if (!fstatSync(fd).isFile()) throw Object.assign(new Error("not a regular file"), { code: "NOT_REGULAR_FILE" });
    fchmodSync(fd, 0o600);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return fd;
}
