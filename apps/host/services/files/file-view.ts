import { defaultStateDir } from "../../platform/update-state.ts";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, type PlatformPath, relative as relativePath, resolve, sep } from "node:path";

import type { FileInfo, FileKind } from "../../../../packages/protocol/protocol.ts";
import { pagePolicy } from "../../../../packages/protocol/web-policy.ts";
import { fileTask, type FileOperation } from "../../platform/file-pool.ts";
import { closeWindowsHandle, type Held, type HeldStat } from "../../platform/held-open.ts";
import { filesNamed } from "./files.ts";
import { jsonResponse } from "../../platform/http.ts";
import { otherHostsShare } from "../../platform/windows-share.ts";
import { descriptorBody, EMBED_PAGE_BYTES, keepPageMedia, mimeOf, pageFileHooks, type pageFilms, release, STREAM_CHUNK_BYTES, watchPageMedia } from "./file-page.ts";
import { FileSafetyError, type FileSafetyPolicy, openVerifiedAbsolute, openVerifiedPath, sameOrInside, type SerializedFileSafetyRefusal, serializeRefusal, validateRelativeSegments } from "./fs-safety.ts";

export { pagePolicy };

/**
 * A file is served with Range answered (`byteRange`) and its content-length: a body of at most
 * one read (`STREAM_CHUNK_BYTES`) is read whole before its headers are sent; a larger one is sent
 * directly from its verified handle (on Linux via `/proc/self/fd`, elsewhere streamed from the
 * handle), never re-opened by raw path after checking. Past `UNSTOPPED_BYTES` it is streamed on
 * Linux too for whoever's right to it can end.
 */

export interface FileSafetyScope {
  readonly stateDir?: string | undefined;
  readonly extraStateDirs?: readonly string[] | undefined;
}

/** The scope this server's routes read files in: its own state folder, and a sibling server's, are never read. */
export function serverFileScope(options: { readonly stateDir?: string | undefined; readonly siblingStateDir?: string | null | undefined }): FileSafetyScope {
  return {
    stateDir: options.stateDir ?? defaultStateDir(),
    ...(options.siblingStateDir ? { extraStateDirs: [options.siblingStateDir] } : {}),
  };
}

export function scopeToPolicy(scope?: FileSafetyScope): FileSafetyPolicy {
  if (scope === undefined) return {};
  return {
    ...(scope.stateDir !== undefined ? { stateDir: scope.stateDir } : {}),
    ...(scope.extraStateDirs !== undefined ? { extraStateDirs: scope.extraStateDirs } : {}),
  };
}

/**
 * A path as agents and people write it: absolute, `~/…`, or relative to the pane's folder. Every path the page
 * asks for comes through here, whoever wrote it (a Markdown link, a tool call's row, the address's `?file=`, the
 * reader's `?read=`), so this is where a network share is refused on a Windows PC (windows-share.ts): never one
 * of another host, however it is written. `rules` and `home`: this system's; a test passes Windows' own.
 */
export function resolveFilePath(input: string, cwd: string | null, rules: Pick<PlatformPath, "resolve" | "isAbsolute" | "sep"> = { resolve, isAbsolute, sep }, home = homedir()): string | null {
  const path = input.trim();
  if (path === "") return null;
  const resolved = path === "~" ? home : path.startsWith("~/") ? rules.resolve(home, path.slice(2)) : rules.isAbsolute(path) ? rules.resolve(path) : cwd === null ? null : rules.resolve(cwd, path);
  if (resolved === null) return null;
  // read after it is resolved, as Windows will read it: `~///host/share` and `/\\host/share` are shares only then
  return rules.sep === "\\" && otherHostsShare(resolved, [cwd === null ? null : rules.resolve(cwd), rules.resolve(home), rules.resolve(".")]) ? null : resolved;
}

const TEXT_TYPES = /^(?:text\/|application\/(?:json|javascript|typescript|xml|x-sh|toml|yaml|x-yaml|sql)|image\/svg\+xml)/;
const SNIFF_BYTES = 8192;

/** The kind its type names; an untyped file is text unless its first `SNIFF_BYTES` (`head`, null when unread) hold a NUL. */
export function kindFrom(mime: string, head: () => Uint8Array | null): FileKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  if (TEXT_TYPES.test(mime)) return "text";
  const bytes = head();
  return bytes === null || bytes.includes(0) ? "binary" : "text";
}

/** Describes an already-opened, verified file handle without re-opening or re-statting by path. */
export function fileInfoFromHeld(handle: Held, stat: HeldStat, displayPath: string): FileInfo {
  const mime = mimeOf(displayPath);
  const kind = kindFrom(mime, () => {
    try {
      const buffer = Buffer.alloc(SNIFF_BYTES);
      const got = handle.read(buffer, 0, SNIFF_BYTES, 0);
      return buffer.subarray(0, got);
    } catch {
      return null;
    }
  });
  return {
    path: displayPath,
    name: basename(displayPath),
    size: stat.size,
    modified: new Date(stat.mtimeMs).toISOString(),
    mime,
    kind,
  };
}

const MAX_NAME_MATCHES = 10;

/** The same visible name may be stored composed or decomposed, one folder at a time. */
export function pathsByName(path: string): string[] {
  if (!/[^\x00-\x7f]/.test(path)) return [];
  const root = parse(path).root;
  let paths = [root];
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    const next: string[] = [];
    for (const dir of paths) {
      const exact = join(dir, part);
      if (existsSync(exact)) {
        next.push(exact);
        continue;
      }
      if (!/[^\x00-\x7f]/.test(part)) continue;
      try {
        for (const name of readdirSync(dir)) {
          if (name.normalize("NFC") === part.normalize("NFC")) next.push(join(dir, name));
        }
      } catch { }
    }
    paths = next.sort().slice(0, MAX_NAME_MATCHES);
    if (paths.length === 0) return [];
  }
  return paths;
}

export async function locateFile(input: string, cwd: string | null, anyForm = false, scope?: FileSafetyScope): Promise<{ info: FileInfo } | { candidates: string[] } | null> {
  const path = resolveFilePath(input, cwd);
  const info = anyForm || path === null ? null : await fileTask({ op: "info", path, ...scope });
  if (info !== null) return { info };
  if (anyForm && path !== null) {
    const matches = await fileTask({ op: "named", path, ...scope });
    if (matches.length === 1) return { info: matches[0]! };
    if (matches.length > 1) return { candidates: matches.map((match) => match.path) };
  }
  const relative = input.trim();
  if (cwd === null || relative === "" || isAbsolute(relative) || relative.startsWith("~") || relative.startsWith("../")) return null;
  if (anyForm && !/[^\x00-\x7f]/.test(relative)) return null;
  const found = (await filesNamed(cwd, relative, 10, anyForm)).map((match) => resolve(cwd, match));
  if (found.length === 1) {
    const only = await fileTask({ op: "info", path: found[0]!, ...scope });
    return only === null ? null : { info: only };
  }
  return found.length > 1 ? { candidates: found } : null;
}

/** A file found, with the folder it must be served from when it was found as one that stays in it (`locateFileInFolder`); or the candidates; or nothing. */
export type LocatedFile = { info: FileInfo; within?: string } | { candidates: string[] } | null;

/**
 * A relative fallback stays in its own folder, including after following symlinks. Checking a
 * path and then following it again could meet a link put there in between, so the file is
 * described from a descriptor shown to lie in the folder (`describeWithin`, on a file thread), and
 * comes back with that folder (`within`), in which `fileResponse` opens it again the same way.
 * Candidates are only names to choose from. Without `walk`, only the place `input` names is
 * looked at (in another form of the name too, with `anyForm`), never a file deeper in the folder
 * whose path ends in it: a path given in full that is not there is not found, as anywhere else.
 */
export async function locateFileInFolder(input: string, folder: string, anyForm = false, walk = true, scope?: FileSafetyScope): Promise<LocatedFile> {
  const relative = input.trim();
  if (isAbsolute(relative) || relative.startsWith("~") || !resolve(folder, relative).startsWith(resolve(folder) + sep)) return null;
  const found = walk ? await locateFile(relative, folder, anyForm, scope) : await locateFile(resolve(folder, relative), null, anyForm, scope);
  if (found === null) return null;
  if ("candidates" in found) return await fileTask({ op: "within", paths: found.candidates, folder, ...scope }) ? found : null;
  return await fileTask({ op: "describe", path: found.info.path, folder, ...scope });
}

/**
 * The file at `path` described directly from the verified handle shown to lie in `folder`, with
 * the folder as it resolves; null for anything else. Never re-opens by raw pathname after checking.
 */
export function describeWithin(path: string, folder: string, cell?: Int32Array<SharedArrayBuffer>, policy?: FileSafetyPolicy): { info: FileInfo; within: string } | null {
  let within: string;
  try { within = realpathSync(folder); } catch { return null; }
  const effectivePolicy: FileSafetyPolicy = pageFileHooks.afterResolve === undefined
    ? (policy ?? {})
    : {
      ...policy,
      beforeSegmentOpen: (seg, isLeaf) => {
        policy?.beforeSegmentOpen?.(seg, isLeaf);
        if (isLeaf) pageFileHooks.afterResolve?.(path);
      },
    };
  let verified;
  try {
    verified = openVerifiedPath(path, within, "file", effectivePolicy);
  } catch {
    return null;
  }
  if (verified === null) return null;

  let detachedFd: number | null = null;
  let detachedWin: bigint | null = null;
  let detached = false;
  try {
    if (!sameOrInside(verified.path, within, process.platform)) return null;
    const info = fileInfoFromHeld(verified.handle, verified.stat, verified.path);
    if (cell !== undefined || pageFileHooks.afterAuthorize !== undefined) {
      const raw = verified.handle.detachHandle();
      detached = true;
      if (raw.kind === "fd") {
        detachedFd = raw.fd;
        if (cell !== undefined) Atomics.store(cell, 0, raw.fd);
        pageFileHooks.opened?.(raw.fd);
      } else {
        detachedWin = raw.handle;
      }
      pageFileHooks.afterAuthorize?.(path);
    }
    return { info, within };
  } catch {
    return null;
  } finally {
    if (detachedFd !== null) {
      if (cell === undefined || Atomics.compareExchange(cell, 0, detachedFd, -1) === detachedFd) release(detachedFd);
    } else if (detachedWin !== null) {
      try { closeWindowsHandle(detachedWin); } catch { }
    } else if (!detached) {
      verified.handle.close();
    }
  }
}

export type VerifiedStatResult = { info: FileInfo } | { refused: SerializedFileSafetyRefusal } | null;

export interface OpenedVerifiedFile {
  info: FileInfo;
  size: number;
  range: [number, number] | "unsatisfiable" | null;
  bytes: Uint8Array<ArrayBuffer> | null;
  fd: number | null;
  winHandle: bigint | null;
  fast: boolean;
  rendered: RenderedPage | null;
}

export type VerifiedOpenTaskResult = { ok: OpenedVerifiedFile } | { refused: SerializedFileSafetyRefusal } | { failed: true } | null;

export type ReadWinHandleOperation = FileOperation<"read-win-handle", { readonly handle: bigint; readonly position: number; readonly length: number }, Uint8Array<ArrayBuffer> | null>;

export type InfoOperation = FileOperation<"info", { readonly path: string; readonly stateDir?: string | undefined; readonly extraStateDirs?: readonly string[] | undefined }, FileInfo | null>;
export type NamedOperation = FileOperation<"named", { readonly path: string; readonly stateDir?: string | undefined; readonly extraStateDirs?: readonly string[] | undefined }, FileInfo[]>;
export type WithinOperation = FileOperation<"within", { readonly paths: string[]; readonly folder: string; readonly stateDir?: string | undefined; readonly extraStateDirs?: readonly string[] | undefined }, boolean>;
/** a file the scratch fallback found, described from what was opened in `folder` (`describeWithin`); `opened` as for `open` */
export type DescribeOperation = FileOperation<"describe", { readonly path: string; readonly folder: string; readonly opened?: Int32Array<SharedArrayBuffer>; readonly stateDir?: string | undefined; readonly extraStateDirs?: readonly string[] | undefined }, { info: FileInfo; within: string } | null>;
export type VerifiedStatOperation = FileOperation<"stat-verified", { readonly path: string; readonly root: string | null; readonly stateDir?: string | undefined; readonly extraStateDirs?: readonly string[] | undefined }, VerifiedStatResult>;
export type VerifiedOpenOperation = FileOperation<"open-verified", {
  readonly path: string;
  readonly root: string | null;
  readonly get: { range: string | null; ifRange: boolean } | null;
  readonly render: boolean;
  readonly download: boolean;
  readonly media: PageMedia | null;
  readonly opened?: Int32Array<SharedArrayBuffer>;
  readonly openedWin?: BigInt64Array<SharedArrayBuffer>;
  readonly fastDiskMs?: number | undefined;
  readonly stateDir?: string | undefined;
  readonly extraStateDirs?: readonly string[] | undefined;
}, VerifiedOpenTaskResult>;

/**
 * Try every exact place before opening a name stored in another form. A file named by a path in
 * the scratch folder (the viewer opens what it found there by the path it was given, and a choice
 * among candidates by its own) is still that folder's: found only there, in any form, as
 * `locateFileInFolder` finds it, and never by a lookup that is not held to the folder.
 * `mayBeScratch` tells, without asking for the folder, whether a path can lie in one.
 */
export async function findFile(input: string, cwd: string | null, scratchFolder: () => Promise<string | null>, mayBeScratch: (path: string) => boolean = () => false, scope?: FileSafetyScope): Promise<LocatedFile> {
  let asked: Promise<string | null> | undefined;
  const scratchOnce = () => asked ??= scratchFolder();
  const inScratch = async (path: string | null): Promise<{ folder: string; relative: string } | null> => {
    if (path === null || !mayBeScratch(path)) return null;
    const folder = await scratchOnce();
    return folder !== null && path.startsWith(resolve(folder) + sep) ? { folder, relative: relativePath(resolve(folder), path) } : null;
  };
  const named = await inScratch(resolveFilePath(input, cwd));
  if (named !== null) {
    const walk = !isAbsolute(input.trim()) && !input.trim().startsWith("~");
    return await locateFileInFolder(named.relative, named.folder, false, walk, scope) ?? locateFileInFolder(named.relative, named.folder, true, walk, scope);
  }
  const exact = await locateFile(input, cwd, false, scope);
  const walked = exact !== null && "info" in exact ? await inScratch(exact.info.path) : null;
  if (walked !== null) return locateFileInFolder(walked.relative, walked.folder, false, true, scope);
  if (exact !== null) return exact;
  let folder: string | null = null;
  if (cwd !== null && !isAbsolute(input.trim()) && !input.trim().startsWith("~")) {
    folder = await scratchOnce();
    if (folder !== null) {
      const scratch = await locateFileInFolder(input, folder, false, true, scope);
      if (scratch !== null) return scratch;
    }
  }
  const found = await locateFile(input, cwd, true, scope);
  if (found !== null) return found;
  return folder === null ? null : locateFileInFolder(input, folder, true, true, scope);
}

/**
 * Opens `path` once through the verified handle-based opener (`openVerifiedAbsolute`), verifies
 * all safety invariants on the opened handle, and derives `FileInfo` directly from that handle.
 * Returns `null` when missing, a directory, or refused by safety rules.
 */
export function fileInfo(path: string, policy?: FileSafetyPolicy): FileInfo | null {
  let opened;
  try {
    opened = openVerifiedAbsolute(path, "file", policy);
  } catch {
    return null;
  }
  if (opened === null) return null;
  try {
    return fileInfoFromHeld(opened.handle, opened.stat, opened.path);
  } finally {
    opened.handle.close();
  }
}

/**
 * Opens `path` once under `root` (or as an unscoped absolute path when `root` is null), enforces
 * all safety invariants directly on the opened handle, and returns either `{ info }`, `{ refused }`,
 * or `null` when genuinely absent (or a directory).
 */
export function statVerified(path: string, root: string | null, policy?: FileSafetyPolicy): VerifiedStatResult {
  let opened;
  try {
    opened = openVerifiedPath(path, root, "file", policy);
  } catch (error) {
    if (error instanceof FileSafetyError) return { refused: serializeRefusal(error) };
    throw error;
  }
  if (opened === null) return null;
  try {
    return { info: fileInfoFromHeld(opened.handle, opened.stat, opened.path) };
  } finally {
    opened.handle.close();
  }
}

/**
 * Where a rendered page plays a video or sound too large to put into it: a random address per
 * file and render, handed out only by `pageWithLocalFiles` for a file that page names.
 */
export const PAGE_MEDIA_PATH = "/api/fs/page-media/";
/** A page media address and nothing else: the one shape `requiresAuth` lets through without a cookie. */
export const PAGE_MEDIA_ROUTE = /^\/api\/fs\/page-media\/[A-Za-z0-9_-]{32}$/;
/** Who rendered a page: the client address its media must come from, and the paired device (if any) whose revocation ends it. */
export interface PageMediaOwner { client: string | null; device: string | null }
/** Takes what ends with the right of who asked for a file or had a page drawn, at once where that is over; answers how to stop waiting for it. */
export type UntilEnds = (end: () => void) => () => void;
/** What a page may play from here: the policy's media source and who rendered it. */
export interface PageMedia extends PageMediaOwner { source: string }
/** What an address serves: the path its render asked for, under the folders it was allowed then, which file that led to and in what state, and for whom. */
export interface PageMediaEntry extends PageMediaOwner { requested: string; roots: readonly string[]; mime: string; expires: number; dev: bigint; ino: bigint; size: number; mtimeNs: bigint }

export type PageMediaGrant = [token: string, entry: PageMediaEntry];

export function pageMediaSource(host: string | null, secure: boolean, forwardedHost: string | null = null): string | null {
  const asked = forwardedHost?.split(",")[0]?.trim() || host;
  if (asked === null || !/^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(asked)) return null;
  return `${secure ? "https" : "http"}://${asked}${PAGE_MEDIA_PATH}`;
}

export function crossSiteFileRead(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site === null || site === "same-origin" || site === "none") return false;
  return request.headers.get("sec-fetch-mode") !== "navigate";
}

export function isHtmlPage(info: FileInfo): boolean {
  return info.kind === "text" && info.mime === "text/html";
}

const bodyDescriptors = new FinalizationRegistry<{ fd: number; left: number }>((held) => {
  held.left -= 1;
  if (held.left > 0) return;
  bodiesHeld -= 1;
  try { release(held.fd); } catch { }
});

let bodiesHeld = 0;
let bodyCap: { most: number; collectPast: number } | null = null;
const bodyLimits = (): { most: number; collectPast: number } => {
  if (bodyCap !== null && pageFileHooks.openFiles === undefined) return bodyCap;
  const open = pageFileHooks.openFiles ?? openFileLimit();
  const most = open === null ? 256 : Math.min(32_768, Math.floor(open / 4));
  const cap = { most, collectPast: Math.min(256, Math.floor(most / 4)) };
  if (pageFileHooks.openFiles === undefined) bodyCap = cap;
  return cap;
};

const openFileLimit = (): number | null => {
  try {
    const line = readFileSync("/proc/self/limits", "utf8").split("\n").find((entry) => entry.startsWith("Max open files"));
    const soft = line?.trim().split(/\s+/)[3];
    if (soft === "unlimited") return Infinity;
    const limit = Number(soft);
    return Number.isFinite(limit) && limit > 0 ? limit : null;
  } catch { return null; }
};

const COLLECTION_MS = 250;
let collectionAsked = -Infinity;
const askCollection = () => {
  const now = performance.now();
  if (now - collectionAsked < COLLECTION_MS) return;
  collectionAsked = now;
  Bun.gc(false);
};

/**
 * Streams `length` bytes from `start` off a verified Windows `HANDLE`, `until` the right to the file
 * ends, on the file worker pool so `ReadFile` never blocks the server thread; defers closing the
 * handle if cancelled mid-read.
 */
function windowsHandleBody(handle: bigint, start: number, length: number, until?: UntilEnds): ReadableStream<Uint8Array> {
  let position = start;
  let left = length;
  let closed = false;
  let reading = false;
  let closePending = false;
  let released = (): void => {};
  const finish = () => {
    if (closed) return;
    if (reading) {
      closePending = true;
      return;
    }
    closed = true;
    released();
    try { closeWindowsHandle(handle); } catch { }
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      released = until?.(() => {
        if (closed || closePending) return;
        finish();
        controller.error(new Error("the right to this file ended"));
      }) ?? released;
      // it had ended before it was heard of
      if (closed) released();
    },
    async pull(controller) {
      if (closed || closePending) {
        finish();
        return;
      }
      if (left === 0) {
        finish();
        controller.close();
        return;
      }
      const chunkLen = Math.min(STREAM_CHUNK_BYTES, left);
      reading = true;
      let chunk: Uint8Array<ArrayBuffer> | null;
      try {
        chunk = await fileTask({ op: "read-win-handle", handle, position, length: chunkLen });
      } catch (error) {
        reading = false;
        finish();
        if (!closePending) controller.error(error);
        return;
      }
      reading = false;
      if (closePending) {
        finish();
        return;
      }
      if (chunk === null || chunk.byteLength === 0) {
        finish();
        controller.error(new Error("the file ended before it was read"));
        return;
      }
      position += chunk.byteLength;
      left -= chunk.byteLength;
      controller.enqueue(chunk);
      if (left === 0) {
        finish();
        controller.close();
      }
    },
    cancel() {
      finish();
    },
  }, { highWaterMark: 0 });
}

/** A file that is not a page or a PDF: a document with no origin, no script and nothing from elsewhere. */
export const FILE_POLICY = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";

export function fileHeaders(info: FileInfo, download: boolean, pageCsp: string | null = null): { headers: Headers; type: string } {
  const name = encodeURIComponent(info.name);
  const headers = new Headers({
    "content-disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${name}`,
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  });
  // a PDF is drawn by the browser's own viewer, which refuses a sandboxed document; its
  // scripts stay inside that viewer, never on this origin
  if (pageCsp !== null) headers.set("content-security-policy", pageCsp);
  else if (info.kind !== "pdf") headers.set("content-security-policy", FILE_POLICY);
  // text shows as text, whatever its extension says it runs as
  const type = pageCsp !== null ? "text/html; charset=utf-8" : info.kind === "text" && info.mime !== "image/svg+xml" ? "text/plain; charset=utf-8" : info.mime;
  return { headers, type };
}

export interface RenderedPage { html: Uint8Array<ArrayBuffer> | null; grants: PageMediaGrant[] }
export interface OpenedFile { size: number; range: [number, number] | "unsatisfiable" | null; bytes: Uint8Array<ArrayBuffer> | null; fd: number | null; winHandle?: bigint | null | undefined; fast: boolean }

export type RenderOperation = FileOperation<"render", { readonly path: string; readonly media: PageMedia | null; readonly within?: string | null; readonly stateDir?: string | undefined; readonly extraStateDirs?: readonly string[] | undefined }, RenderedPage>;
export type FilmsOperation = FileOperation<"films", { readonly page: string; readonly named: Parameters<typeof pageFilms>[1]; readonly media: PageMedia }, ReturnType<typeof pageFilms>>;
export type OpenOperation = FileOperation<"open", { readonly path: string; readonly get: { range: string | null; ifRange: boolean } | null; readonly opened?: Int32Array<SharedArrayBuffer>; readonly openedWin?: BigInt64Array<SharedArrayBuffer>; readonly fastDiskMs?: number | undefined; readonly within?: string | null | undefined; readonly stateDir?: string | undefined; readonly extraStateDirs?: readonly string[] | undefined }, OpenedFile | null>;

/**
 * The most that is sent as a file, not as a stream, to whoever can lose the right to it. Bun tells how long a file is, so
 * a download shows how far it is, but nothing stops one before its end. `/v1/files` keeps to the same (packages/api/files.ts).
 */
const UNSTOPPED_BYTES = 4 * 1024 * 1024;

function responseFromOpened(
  info: FileInfo,
  opened: OpenedFile,
  download: boolean,
  head: boolean,
  until?: UntilEnds,
): Response {
  const { headers, type } = fileHeaders(info, download, null);
  headers.set("content-type", type);
  headers.set("accept-ranges", "bytes");
  if (opened.range === "unsatisfiable") {
    headers.set("content-range", `bytes */${opened.size}`);
    return new Response(null, { status: 416, headers });
  }
  const [start, end] = opened.range ?? [0, opened.size - 1];
  const length = end - start + 1;
  headers.set("content-length", String(length));
  if (opened.range !== null) headers.set("content-range", `bytes ${start}-${end}/${opened.size}`);
  const status = opened.range === null ? 200 : 206;
  if (head) return new Response(null, { status, headers });
  if (opened.bytes !== null) return new Response(opened.bytes, { status, headers });
  if (opened.winHandle != null) {
    return new Response(windowsHandleBody(opened.winHandle, start, length, until), { status, headers });
  }
  // Never re-open `info.path` by raw pathname: every body comes directly from the verified descriptor.
  if (opened.fast && opened.fd !== null && process.platform === "linux" && (until === undefined || length <= UNSTOPPED_BYTES)) {
    headers.delete("content-length");
    const limits = bodyLimits();
    if (bodiesHeld >= limits.collectPast) askCollection();
    if (bodiesHeld >= limits.most) {
      headers.set("content-length", String(length));
      return new Response(descriptorBody(opened.fd, start, length, null, until), { status, headers });
    }
    const body = Bun.file(`/proc/self/fd/${opened.fd}`, { type }).slice(start, end + 1, type);
    const response = new Response(body, { status, headers });
    const held = { fd: opened.fd, left: 2 };
    bodiesHeld += 1;
    bodyDescriptors.register(body, held);
    bodyDescriptors.register(response, held);
    return response;
  }
  return new Response(descriptorBody(opened.fd!, start, length, null, until), { status, headers });
}

export async function fileResponse(info: FileInfo, download: boolean, render = false, media: PageMedia | null = null, request: Request | null = null, watched?: ReturnType<typeof watchPageMedia>, within: string | null = null, stream = false, scope?: FileSafetyScope, until?: UntilEnds): Promise<Response> {
  const page = render && !download && isHtmlPage(info);
  const { headers, type } = fileHeaders(info, download, page ? pagePolicy(media?.source ?? null) : null);
  const gone = () => jsonResponse({ error: { code: "not_found", message: "no readable file at that path" } }, 404);
  if (page && info.size <= EMBED_PAGE_BYTES) {
    const watch = media === null ? null : (watched ?? watchPageMedia());
    let rendered: RenderedPage;
    try {
      rendered = await fileTask({ op: "render", path: info.path, media, within, ...scope }, request?.signal);
      if (rendered.html === null) return gone();
      if (watch !== null) keepPageMedia(rendered.grants, Date.now(), watch.since);
    } finally {
      if (watched === undefined) watch?.done();
    }
    headers.set("content-type", type);
    return new Response(rendered.html, { headers });
  }
  const head = request?.method === "HEAD";
  const get = head ? null : { range: request?.method === "GET" ? request.headers.get("range") : null, ifRange: request?.headers.has("if-range") ?? false };
  const opened = await fileTask({ op: "open", path: info.path, get, within, fastDiskMs: stream ? 0 : pageFileHooks.fastDiskMs, ...scope }, request?.signal);
  if (opened === null) return gone();
  return responseFromOpened(info, opened, download, head, until);
}

function refusalResponse(refused: SerializedFileSafetyRefusal): Response {
  return jsonResponse({ error: { code: refused.code, message: refused.message } }, refused.status, { "cache-control": "no-store" });
}

/**
 * Single-open, handle-verified handler for `GET/HEAD /api/fs/stat` and `/api/fs/file`.
 * Resolves the target once, opens and verifies the OS handle on the file pool thread, and
 * answers stat metadata or file bytes/stream/rendered page directly from that verified handle.
 */
export async function serveVerifiedRoute(options: {
  readonly mode: "stat" | "file";
  readonly input: string;
  readonly cwd: string | null;
  readonly paneUnread: boolean;
  readonly scratchFolder: () => Promise<string | null>;
  readonly mayBeScratch?: ((path: string) => boolean) | undefined;
  readonly download: boolean;
  readonly render: boolean;
  readonly media: PageMedia | null;
  readonly request: Request;
  readonly watch: ReturnType<typeof watchPageMedia>;
  readonly stream: boolean;
  readonly scope: FileSafetyScope;
  readonly until?: UntilEnds | undefined;
}): Promise<Response> {
  const { mode, input, cwd, paneUnread, scratchFolder, mayBeScratch, download, render, media, request, watch, stream, scope, until } = options;
  const trimmed = input.trim();
  const gone = () => jsonResponse({ error: { code: "not_found", message: "no readable file at that path" } }, 404);
  if (trimmed === "") return gone();

  const isRel = !isAbsolute(trimmed) && !trimmed.startsWith("~");
  if (isRel && cwd === null) {
    return paneUnread
      ? jsonResponse({ error: { code: "pane_unknown", message: "the pane a relative path belongs to could not be read" } }, 404)
      : gone();
  }

  let directPath: string | null = null;
  let directRoot: string | null = null;
  if (isRel) {
    try {
      validateRelativeSegments(trimmed);
    } catch (error) {
      if (error instanceof FileSafetyError) return refusalResponse(serializeRefusal(error));
      throw error;
    }
    directPath = trimmed;
    directRoot = cwd;
  } else {
    const resolved = resolveFilePath(trimmed, cwd);
    if (resolved === null) return gone();
    if (mayBeScratch?.(resolved)) {
      const scratch = await scratchFolder();
      if (scratch !== null && resolved.startsWith(resolve(scratch) + sep)) {
        directPath = relativePath(resolve(scratch), resolved);
        directRoot = scratch;
      }
    }
    if (directPath === null) {
      if (cwd !== null && sameOrInside(resolved, resolve(cwd), process.platform)) {
        directPath = resolved;
        directRoot = cwd;
      } else {
        directPath = resolved;
        directRoot = null;
      }
    }
  }

  const head = request.method === "HEAD";
  const get = head ? null : { range: request.method === "GET" ? request.headers.get("range") : null, ifRange: request.headers.has("if-range") };

  const serveTarget = async (targetPath: string, targetRoot: string | null): Promise<Response | null> => {
    if (mode === "stat") {
      const stat = await fileTask({ op: "stat-verified", path: targetPath, root: targetRoot, ...scope }, request.signal);
      if (stat === null) return null;
      if ("refused" in stat) return refusalResponse(stat.refused);
      return jsonResponse(stat.info);
    }
    const opened = await fileTask({
      op: "open-verified",
      path: targetPath,
      root: targetRoot,
      get,
      render,
      download,
      media,
      fastDiskMs: stream ? 0 : pageFileHooks.fastDiskMs,
      ...scope,
    }, request.signal);
    if (opened === null) return null;
    if ("refused" in opened) return refusalResponse(opened.refused);
    if ("failed" in opened) return gone();
    const { ok } = opened;
    if (ok.rendered !== null) {
      if (ok.rendered.html === null) return gone();
      if (media !== null) keepPageMedia(ok.rendered.grants, Date.now(), watch.since, until);
      const { headers, type } = fileHeaders(ok.info, download, pagePolicy(media?.source ?? null));
      headers.set("content-type", type);
      return new Response(ok.rendered.html, { headers });
    }
    return responseFromOpened(ok.info, ok, download, head, until);
  };

  // First try the direct path once (single handle open-check-serve). Never fall back on a security refusal!
  const direct = await serveTarget(directPath, directRoot);
  if (direct !== null) return direct;

  // Genuine miss (ENOENT): run existing fallback discovery (bare-name search, NFC/NFD form variants, Claude scratch).
  const found = await findFile(trimmed, cwd, scratchFolder, mayBeScratch, scope);
  if (found === null) return gone();
  if ("candidates" in found) {
    return jsonResponse({ error: { code: "ambiguous_path", message: "several files have that name", candidates: found.candidates } }, 409);
  }
  const fallbackRoot = found.within ?? (cwd !== null && sameOrInside(found.info.path, resolve(cwd), process.platform) ? cwd : null);
  const served = await serveTarget(found.info.path, fallbackRoot);
  return served ?? gone();
}

declare module "../../platform/file-pool.ts" {
  interface FileOperations {
    "info": InfoOperation;
    "named": NamedOperation;
    "within": WithinOperation;
    "describe": DescribeOperation;
    "render": RenderOperation;
    "films": FilmsOperation;
    "open": OpenOperation;
    "stat-verified": VerifiedStatOperation;
    "open-verified": VerifiedOpenOperation;
    "read-win-handle": ReadWinHandleOperation;
  }
}
