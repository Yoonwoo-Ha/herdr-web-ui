import { fstatSync, readSync } from "node:fs";

import { agyCatalogRows, agyPendingSteps, type AgyCatalogOperation, type AgyPendingOperation } from "../../agents/agy/agy.ts";
import { grokUnifiedHistory, type GrokHistoryOperation } from "../../agents/grok/grok-unified.ts";
import { hermesPendingMessages, type HermesPendingOperation } from "../../agents/hermes/hermes.ts";
import { recordTail } from "../../platform/record-tail.ts";
import { wholeClaudeSubagents } from "../../agents/claude/claude-subagents.ts";
import type { ClaudeTasksOperation } from "../../agents/claude/claude-task-scan.ts";
// The compiled worker scans commands without initializing live drivers or their socket clients.
import { paneCommands } from "../../panes/command-catalog.ts";
import type { CommandsOperation } from "../../panes/commands.ts";
import type { RecordTailOperation } from "../../panes/record-cards.ts";
import type { FileOpName } from "../../platform/file-pool.ts";
import { readWindowsRawHandle, type Held } from "../../platform/held-open.ts";
import { windowsLockedFiles, type WindowsLockedFilesOperation } from "../../platform/windows-locked-files.ts";
import { windowsFileUsers, type WindowsFileUsersOperation } from "../../platform/windows-restart-manager.ts";
import {
  describeWithin,
  fileInfo,
  fileInfoFromHeld,
  isHtmlPage,
  pathsByName,
  scopeToPolicy,
  statVerified,
  type DescribeOperation,
  type FilmsOperation,
  type FileSafetyScope,
  type InfoOperation,
  type NamedOperation,
  type OpenedFile,
  type OpenOperation,
  type PageMedia,
  type PageMediaGrant,
  type ReadWinHandleOperation,
  type RenderedPage,
  type RenderOperation,
  type VerifiedOpenOperation,
  type VerifiedOpenTaskResult,
  type VerifiedStatOperation,
  type WithinOperation,
} from "./file-view.ts";
import { byteRange, EMBED_PAGE_BYTES, openAuthorized, pageFileHooks, pageFilms, pageWithLocalFiles, release, renderHtmlWithLocalFiles, STREAM_CHUNK_BYTES } from "./file-page.ts";
import { readMarkdownDocuments, walkFiles, type DocumentsOperation, type WalkOperation } from "./files.ts";
import { readEditableText, TextEditRefused, type TextReadOperation, type TextTaskResult } from "./file-edit.ts";
import { FileSafetyError, openVerifiedAbsolute, openVerifiedPath, serializeRefusal } from "./fs-safety.ts";
import type { EditableText } from "../../../../packages/protocol/files.ts";

const CLAUDE_TASKS_READ_MS = 10_000;

type Operations =
  | InfoOperation | NamedOperation | WithinOperation | DescribeOperation | WalkOperation | DocumentsOperation
  | AgyCatalogOperation | GrokHistoryOperation | RecordTailOperation | AgyPendingOperation | HermesPendingOperation
  | ClaudeTasksOperation | CommandsOperation | RenderOperation | FilmsOperation | OpenOperation | TextReadOperation
  | VerifiedStatOperation | VerifiedOpenOperation | ReadWinHandleOperation | WindowsFileUsersOperation
  | WindowsLockedFilesOperation;

type OperationsByName = { [Operation in Operations as Operation["request"]["op"]]: Operation };
type RequestByName = { [Name in keyof OperationsByName]: OperationsByName[Name]["request"] };
type ResultByName = { [Name in keyof OperationsByName]: OperationsByName[Name]["result"] };

type NoExtraNames<Names extends never> = Names;
export type FileOpNamesMatch = NoExtraNames<Exclude<FileOpName, keyof OperationsByName> | Exclude<keyof OperationsByName, FileOpName>>;

export type FileTask<Name extends FileOpName = FileOpName> = { [Op in Name]: RequestByName[Op] & { readonly op: Op } }[Name];
export type FileTaskResult = ResultByName[FileOpName];
export type FileTaskHandlers = { [Name in FileOpName]: (task: FileTask<Name>) => ResultByName[Name] };

function textTask(run: () => EditableText): TextTaskResult {
  try { return { done: run() }; } catch (error) {
    if (!(error instanceof TextEditRefused)) throw error;
    return { refused: { status: error.status, code: error.code, message: error.message, ...(error.revision ? { revision: error.revision } : {}) } };
  }
}

export const FAST_DISK_MS = 50;
const PROBE_BYTES = 64 * 1024;

const handlers: FileTaskHandlers = {
  "info": (task) => fileInfo(task.path, scopeToPolicy(task)),
  "named": (task) => pathsByName(task.path).map((candidate) => fileInfo(candidate, scopeToPolicy(task))).filter((info) => info !== null),
  "within": (task) => within(task.paths, task.folder, task),
  "describe": (task) => describeWithin(task.path, task.folder, task.opened, scopeToPolicy(task)),
  "walk": (task) => walkFiles(task.cwd),
  "documents": (task) => readMarkdownDocuments(task.cwd, task.paths, task.budgetMs),
  "grok-history": (task) => grokUnifiedHistory(task.path, task.page, task.historyId),
  "agy-catalog": (task) => agyCatalogRows(task.path),
  "record-tail": (task) => recordTail(task.path),
  "agy-pending": (task) => agyPendingSteps(task.path),
  "hermes-pending": (task) => hermesPendingMessages(task.path, task.session),
  "claude-tasks": (task) => wholeClaudeSubagents(task.path, task.live, Date.now(), task.since, Date.now() + CLAUDE_TASKS_READ_MS, Date.now, task.history ?? null),
  "commands": (task) => paneCommands(task.agent, task.cwd, task.home, task.roots, task.version, task.serverEnv),
  "render": (task) => render(task.path, task.media, task.within ?? null, task),
  "films": (task) => pageFilms(task.page, task.named, task.media),
  "open": (task) => open(task.path, task.get, task.opened, task.openedWin, task.fastDiskMs ?? FAST_DISK_MS, task.within ?? null, task),
  "text-read": (task) => textTask(() => readEditableText(task.path, task.cwd, scopeToPolicy(task))),
  "stat-verified": (task) => statVerified(task.path, task.root, scopeToPolicy(task)),
  "open-verified": (task) => openVerified(task.path, task.root, task.get, task.render, task.download, task.media, task.opened, task.openedWin, task.fastDiskMs ?? FAST_DISK_MS, task),
  "read-win-handle": (task) => readWinHandle(task.handle, task.position, task.length),
  "windows-file-users": (task) => windowsFileUsers(task.paths),
  "windows-locked-files": (task) => windowsLockedFiles(task.path),
};

export function runFileTask<Name extends FileOpName>(task: FileTask<Name>): ResultByName[Name] {
  const op: Name = task.op;
  return handlers[op](task);
}

export function transferablesOf(result: FileTaskResult): ArrayBuffer[] {
  if (result instanceof Uint8Array) return [result.buffer as ArrayBuffer];
  if (result !== null && typeof result === "object") {
    if ("html" in result && result.html !== null) return [result.html.buffer];
    if ("bytes" in result && result.bytes !== null) return [result.bytes.buffer];
    if ("ok" in result && result.ok !== null && typeof result.ok === "object") {
      if (result.ok.rendered?.html != null) return [result.ok.rendered.html.buffer];
      if (result.ok.bytes !== null) return [result.ok.bytes.buffer];
    }
  }
  return [];
}

/** Every path opens cleanly under `folder` without escaping via links or mounts. */
function within(paths: string[], folder: string, scope: FileSafetyScope): boolean {
  const policy = scopeToPolicy(scope);
  for (const candidate of paths) {
    try {
      const opened = openVerifiedPath(candidate, folder, "file", policy);
      if (opened === null) return false;
      opened.handle.close();
    } catch {
      return false;
    }
  }
  return true;
}

function render(path: string, media: PageMedia | null, withinDir: string | null, scope: FileSafetyScope): RenderedPage {
  const grants: PageMediaGrant[] = [];
  // When no test hook overrides page-file behavior, enforce fs-safety upfront too.
  if (pageFileHooks.pageFolder === undefined && pageFileHooks.pageOpened === undefined && pageFileHooks.platform === undefined) {
    try {
      const verified = openVerifiedPath(path, withinDir, "file", scopeToPolicy(scope));
      if (verified === null) return { html: null, grants };
      try {
        if (verified.stat.size > EMBED_PAGE_BYTES) return { html: null, grants };
        const bytes = readHeldExact(verified.handle, verified.stat.size, 0);
        if (bytes === null) return { html: null, grants };
        const after = verified.handle.stat();
        if (after.size !== verified.stat.size || after.mtimeNs !== verified.stat.mtimeNs) return { html: null, grants };
        const html = renderHtmlWithLocalFiles(Buffer.from(bytes).toString("utf8"), verified.path, media, (grant) => grants.push(grant));
        return { html: new TextEncoder().encode(html), grants };
      } finally {
        verified.handle.close();
      }
    } catch {
      return { html: null, grants };
    }
  }
  const html = pageWithLocalFiles(path, media, (grant) => grants.push(grant), withinDir);
  return { html: html === null ? null : new TextEncoder().encode(html), grants };
}

function readHeldExact(handle: Held, length: number, start: number): Uint8Array<ArrayBuffer> | null {
  const buffer = Buffer.alloc(length);
  let got = 0;
  try {
    while (got < length) {
      const read = handle.read(buffer, got, length - got, start + got);
      if (read === 0) return null;
      got += read;
    }
  } catch {
    return null;
  }
  const out = new Uint8Array(new ArrayBuffer(length));
  out.set(buffer.subarray(0, length));
  return out;
}

function readWinHandle(handle: bigint, position: number, length: number): Uint8Array<ArrayBuffer> | null {
  if (length <= 0) return new Uint8Array(new ArrayBuffer(0));
  const buffer = Buffer.allocUnsafe(length);
  try {
    const got = readWindowsRawHandle(handle, buffer, 0, length, position);
    if (got <= 0) return null;
    const out = new Uint8Array(new ArrayBuffer(got));
    out.set(buffer.subarray(0, got));
    return out;
  } catch {
    return null;
  }
}

/**
 * Single-open verified file read / range / render directly from the handle that passed every safety check.
 */
function openVerified(
  path: string,
  root: string | null,
  get: { range: string | null; ifRange: boolean } | null,
  renderPage: boolean,
  download: boolean,
  media: PageMedia | null,
  openedCell: Int32Array<SharedArrayBuffer> | undefined,
  openedWinCell: BigInt64Array<SharedArrayBuffer> | undefined,
  fastDiskMs: number,
  scope: FileSafetyScope,
): VerifiedOpenTaskResult {
  const began = performance.now();
  let verified;
  try {
    verified = openVerifiedPath(path, root, "file", scopeToPolicy(scope));
  } catch (error) {
    if (error instanceof FileSafetyError) return { refused: serializeRefusal(error) };
    throw error;
  }
  if (verified === null) return null;

  const { handle, stat, path: canonicalPath } = verified;
  let detached = false;
  try {
    const info = fileInfoFromHeld(handle, stat, canonicalPath);
    if (renderPage && !download && isHtmlPage(info) && info.size <= EMBED_PAGE_BYTES) {
      const bytes = readHeldExact(handle, info.size, 0);
      if (bytes === null) return { failed: true };
      const after = handle.stat();
      if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs) return { failed: true };
      const grants: PageMediaGrant[] = [];
      const html = renderHtmlWithLocalFiles(Buffer.from(bytes).toString("utf8"), canonicalPath, media, (grant) => grants.push(grant));
      return {
        ok: {
          info,
          size: info.size,
          range: null,
          bytes: null,
          fd: null,
          winHandle: null,
          fast: false,
          rendered: { html: new TextEncoder().encode(html), grants },
        },
      };
    }

    const size = stat.size;
    const range = get === null ? null : byteRange(get.range, get.ifRange, size);
    if (get === null || range === "unsatisfiable") {
      return { ok: { info, size, range, bytes: null, fd: null, winHandle: null, fast: false, rendered: null } };
    }
    const [start, end] = range ?? [0, size - 1];
    const length = end - start + 1;
    if (length <= STREAM_CHUNK_BYTES) {
      const bytes = readHeldExact(handle, length, start);
      if (bytes === null) return { failed: true };
      return { ok: { info, size, range, bytes, fd: null, winHandle: null, fast: false, rendered: null } };
    }

    // Large file: probe first chunk directly from the verified handle, then detach that exact handle
    // for streaming (or `/proc/self/fd` on Linux fast disks) — NEVER re-open by raw pathname.
    const probe = Buffer.allocUnsafe(Math.min(PROBE_BYTES, length));
    const probed = handle.read(probe, 0, probe.byteLength, start);
    if (probed === 0 && length > 0) return { failed: true };
    const isFast = performance.now() - began < fastDiskMs;
    const raw = handle.detachHandle();
    detached = true;
    if (raw.kind === "fd") {
      if (openedCell !== undefined) Atomics.store(openedCell, 0, raw.fd);
      pageFileHooks.opened?.(raw.fd);
      return {
        ok: {
          info,
          size,
          range,
          bytes: null,
          fd: raw.fd,
          winHandle: null,
          fast: isFast && process.platform === "linux",
          rendered: null,
        },
      };
    }
    if (openedWinCell !== undefined) Atomics.store(openedWinCell, 0, raw.handle);
    return {
      ok: {
        info,
        size,
        range,
        bytes: null,
        fd: null,
        winHandle: raw.handle,
        fast: false,
        rendered: null,
      },
    };
  } catch {
    return { failed: true };
  } finally {
    if (!detached) {
      try { handle.close(); } catch { }
    }
  }
}

/**
 * Legacy `op: "open"` handler used by direct `fileResponse` calls and tests: always opens through
 * verified handles (never raw `openSync` or closing `fd` to re-open `info.path`).
 */
function open(path: string, get: { range: string | null; ifRange: boolean } | null, opened: Int32Array<SharedArrayBuffer> | undefined, openedWin: BigInt64Array<SharedArrayBuffer> | undefined, fastDiskMs: number, withinDir: string | null, scope: FileSafetyScope): OpenedFile | null {
  const began = performance.now();
  const policy = scopeToPolicy(scope);
  if (withinDir !== null) {
    const authorized = openAuthorized(path, [withinDir], true, opened);
    if (authorized === null) return null;
    const fd = authorized.fd;
    const close = () => { if (opened === undefined || Atomics.compareExchange(opened, 0, fd, -1) === fd) release(fd); };
    let size: number;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink > 1) { close(); return null; }
      size = stat.size;
    } catch { close(); return null; }
    const range = get === null ? null : byteRange(get.range, get.ifRange, size);
    if (get === null || range === "unsatisfiable") { close(); return { size, range, bytes: null, fd: null, fast: false }; }
    const [start, end] = range ?? [0, size - 1];
    const length = end - start + 1;
    if (length > STREAM_CHUNK_BYTES) {
      try { (pageFileHooks.readSync ?? readSync)(fd, new Uint8Array(PROBE_BYTES), 0, PROBE_BYTES, start); } catch { close(); return null; }
      if (performance.now() - began >= fastDiskMs) return { size, range, bytes: null, fd, fast: false };
      return { size, range, bytes: null, fd, fast: process.platform === "linux" };
    }
    const bytes = new Uint8Array(length);
    let got = 0;
    try {
      while (got < length) {
        const read = (pageFileHooks.readSync ?? readSync)(fd, bytes, got, length - got, start + got);
        if (read === 0) break;
        got += read;
      }
    } catch { got = -1; }
    close();
    return got === length ? { size, range, bytes, fd: null, fast: false } : null;
  }

  let verified;
  try {
    verified = openVerifiedAbsolute(path, "file", policy);
  } catch {
    return null;
  }
  if (verified === null) return null;
  const { handle, stat } = verified;
  const size = stat.size;
  const range = get === null ? null : byteRange(get.range, get.ifRange, size);
  if (get === null || range === "unsatisfiable") {
    handle.close();
    return { size, range, bytes: null, fd: null, fast: false };
  }
  const [start, end] = range ?? [0, size - 1];
  const length = end - start + 1;
  if (length <= STREAM_CHUNK_BYTES) {
    if (pageFileHooks.readSync !== undefined) {
      const raw = handle.detachHandle();
      if (raw.kind === "fd") {
        const fd = raw.fd;
        if (opened !== undefined) Atomics.store(opened, 0, fd);
        pageFileHooks.opened?.(fd);
        const close = () => { if (opened === undefined || Atomics.compareExchange(opened, 0, fd, -1) === fd) release(fd); };
        const bytes = new Uint8Array(length);
        let got = 0;
        try {
          while (got < length) {
            const read = pageFileHooks.readSync(fd, bytes, got, length - got, start + got);
            if (read === 0) break;
            got += read;
          }
        } catch { got = -1; }
        close();
        return got === length ? { size, range, bytes, fd: null, fast: false } : null;
      }
      handle.close();
      return null;
    }
    const bytes = readHeldExact(handle, length, start);
    handle.close();
    return bytes === null ? null : { size, range, bytes, fd: null, fast: false };
  }

  let detached = false;
  try {
    const probe = Buffer.allocUnsafe(Math.min(PROBE_BYTES, length));
    handle.read(probe, 0, probe.byteLength, start);
    const isFast = performance.now() - began < fastDiskMs;
    const raw = handle.detachHandle();
    detached = true;
    if (raw.kind === "fd") {
      if (opened !== undefined) Atomics.store(opened, 0, raw.fd);
      pageFileHooks.opened?.(raw.fd);
      return { size, range, bytes: null, fd: raw.fd, fast: isFast && process.platform === "linux" };
    }
    if (openedWin !== undefined) Atomics.store(openedWin, 0, raw.handle);
    return { size, range, bytes: null, fd: null, winHandle: raw.handle, fast: false };
  } catch {
    return null;
  } finally {
    if (!detached) handle.close();
  }
}
