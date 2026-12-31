import { randomBytes } from "node:crypto";
import { type BigIntStats, closeSync, constants, fstatSync, lstatSync, openSync, read, readlinkSync, readSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";

import type { Film } from "../../../../packages/api/page.ts";
import type { PageMedia, PageMediaEntry, PageMediaGrant, PageMediaOwner, UntilEnds } from "./file-view.ts";

const EMBED_FILE_BYTES = 8 * 1024 * 1024;
const EMBED_TOTAL_BYTES = 32 * 1024 * 1024;
export const EMBED_PAGE_BYTES = 8 * 1024 * 1024;
/** Distinct URLs a page may name; past this many the rest are left as they are (each is a filesystem lookup). */
const EMBED_REFS = 1_000;

/**
 * How long an address plays after its render, never extended. A player asks by Range for as long
 * as it plays and seeks, not only to start, so this covers a sitting with the page; past it a
 * reload gives a new address. It is also how long an address a page passed on keeps working.
 */
export const PAGE_MEDIA_LIFETIME_MS = 30 * 60 * 1000;
const PAGE_MEDIA_ADDRESSES = 4_096;
/** Files one render may play from here; past this many a page's media is left as it is, so one page cannot push out every other page's addresses. */
export const PAGE_MEDIA_PER_RENDER = 50;
/** `of`: what was kept in one go with it (`keepPageMedia`), by the name of that, and how many they were. */
const pageMediaFiles = new Map<string, PageMediaEntry & { readonly until?: UntilEnds; readonly of: { readonly name: string; readonly count: number } }>();

/** A new address for a file opened and authorized for this render (`openAuthorized`), for this render only. */
function grantPageMedia(file: Authorized, owner: PageMediaOwner, now = Date.now()): PageMediaGrant {
  return [randomBytes(24).toString("base64url"), { requested: file.requested, roots: file.roots, mime: file.mime, expires: now + PAGE_MEDIA_LIFETIME_MS, dev: file.dev, ino: file.ino, size: file.size, mtimeNs: file.mtimeNs, client: owner.client, device: owner.device }];
}

type MediaOwnerKey = { device: string } | { client: string | null };
const ownedBy = (entry: PageMediaOwner, owner: MediaOwnerKey): boolean => "device" in owner ? entry.device === owner.device : entry.client === owner.client;

/**
 * Every `forgetPageMedia` so far, numbered, kept for as long as a request that began before it may
 * still keep page media (`watchPageMedia`): one no such request is left for can concern none.
 */
let forgets = 0;
const forgotten: { at: number; owner: MediaOwnerKey }[] = [];
const watching = new Map<number, number>();

function pruneForgotten(): void {
  const oldest = watching.size === 0 ? forgets : Math.min(...watching.keys());
  while (forgotten.length > 0 && forgotten[0]!.at <= oldest) forgotten.shift();
}

/**
 * Where the forgetting stands, noted by a request that may render a page before anything else it
 * awaits (finding the file, rendering it on a file thread), for `keepPageMedia`; `done` ends it.
 */
export function watchPageMedia(): { since: number; done: () => void } {
  const since = forgets;
  watching.set(since, (watching.get(since) ?? 0) + 1);
  let ended = false;
  return {
    since,
    done: () => {
      if (ended) return;
      ended = true;
      const left = watching.get(since)! - 1;
      if (left === 0) watching.delete(since);
      else watching.set(since, left);
      pruneForgotten();
    },
  };
}

/**
 * The addresses a render gave out, kept where `pageMediaResponse` answers them: on the server's
 * thread, whichever thread rendered the page. One for a device or client address forgotten since
 * its request began (`since`, from `watchPageMedia`: it was revoked or signed out while the file
 * was found or the page drawn on a file thread) is not kept. `until` ends them, and what plays from them,
 * with the right of who had the page drawn, also where `forgetPageMedia` is told nothing: a device is
 * removed through its account, a Tailscale node is blocked, or a PC that was open to all is locked.
 * Answers a name for all of them together (`pageMediaPlays`).
 */
export function keepPageMedia(grants: readonly PageMediaGrant[], now = Date.now(), since = forgets, until?: UntilEnds): string {
  const of = { name: randomBytes(12).toString("base64url"), count: grants.length };
  for (const [token, entry] of grants) {
    if (forgotten.some((forget) => forget.at > since && ownedBy(entry, forget.owner))) continue;
    for (const [old, kept] of pageMediaFiles) {
      if (kept.expires > now && pageMediaFiles.size < PAGE_MEDIA_ADDRESSES) break;
      pageMediaFiles.delete(old);
    }
    pageMediaFiles.set(token, { ...entry, of, ...until && { until } });
  }
  if (until && grants.length > 0) setTimeout(until(() => { for (const [token] of grants) pageMediaFiles.delete(token); }), PAGE_MEDIA_LIFETIME_MS).unref();
  return of.name;
}

/** Whether each address that `keepPageMedia` gave this name still plays for `client`: none lapsed, was pushed out by newer ones, or went with a right or an earlier run of this server. */
export function pageMediaPlays(name: string, client: string | null, now = Date.now()): boolean {
  const kept = [...pageMediaFiles.values()].filter((entry) => entry.of.name === name && entry.expires > now && entry.client === client);
  return kept.length > 0 && kept.length === kept[0]!.of.count;
}

/** Drop the addresses a device was given (it was revoked or signed out), or those a client address was given. */
export function forgetPageMedia(owner: MediaOwnerKey): void {
  forgets += 1;
  forgotten.push({ at: forgets, owner });
  pruneForgotten();
  for (const [token, entry] of pageMediaFiles) {
    if (ownedBy(entry, owner)) pageMediaFiles.delete(token);
  }
}

/**
 * The file behind a page's media address, or null when this server never gave it out, it lapsed,
 * another client asks for it, or the file is not the one its render checked. Each request opens
 * the path its render asked for again, authorizes what it opened as the render did
 * (`openAuthorized`), and plays it only while it is still the file, size and modification time
 * the render saw: a folder on the way swapped for a symlink since, the file replaced or written
 * over in place would otherwise serve another one under the address (a new render gives a new
 * address). It is sent from that descriptor (`descriptorBody`), with `request`'s Range.
 */
export function pageMediaResponse(token: string, client: string | null, request: Request | null = null, now = Date.now()): Response | null {
  const entry = pageMediaFiles.get(token);
  if (entry === undefined) return null;
  if (entry.expires <= now) {
    pageMediaFiles.delete(token);
    return null;
  }
  // an address the page passed on plays nowhere else, answered like an address that never existed
  if (entry.client !== client) return null;
  const file = openAuthorized(entry.requested, entry.roots);
  if (file === null) return null;
  if (file.dev !== entry.dev || file.ino !== entry.ino || file.size !== entry.size || file.mtimeNs !== entry.mtimeNs) {
    release(file.fd);
    return null;
  }
  // no CORS and no Cross-Origin-Resource-Policy: the page that plays it has no origin, and its script cannot read it
  const headers = new Headers({
    "content-type": entry.mime,
    "accept-ranges": "bytes",
    "content-disposition": "inline",
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
    "content-security-policy": "sandbox; default-src 'none'",
  });
  // RFC 9110 defines a range for GET alone: a HEAD describes the whole file
  const range = request?.method === "GET" ? byteRange(request.headers.get("range"), request.headers.has("if-range"), file.size) : null;
  if (range === "unsatisfiable") {
    release(file.fd);
    headers.set("content-range", `bytes */${file.size}`);
    return new Response(null, { status: 416, headers });
  }
  const [start, end] = range ?? [0, file.size - 1];
  headers.set("content-length", String(end - start + 1));
  if (range !== null) headers.set("content-range", `bytes ${start}-${end}/${file.size}`);
  const status = range === null ? 200 : 206;
  if (request?.method === "HEAD") {
    release(file.fd);
    return new Response(null, { status, headers });
  }
  return new Response(descriptorBody(file.fd, start, end - start + 1, file, entry.until), { status, headers });
}

/**
 * The one range a `Range` header asks for, inclusive, within `size` bytes (RFC 9110 section 14):
 * null for the whole file, which is the answer to no header, to one that comes with `If-Range`
 * (this answer names no validator it could match), and to one this server does not serve (another
 * unit, several ranges, one it cannot read); "unsatisfiable" for a range that starts past the end.
 * An end past the last byte means the last byte.
 */
export function byteRange(header: string | null, ifRange: boolean, size: number): [number, number] | "unsatisfiable" | null {
  // an empty file has no byte to send a range of: the whole of it is the answer
  if (header === null || ifRange || size === 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (match === null) return null;
  const [first, last] = [match[1]!, match[2]!];
  if (first === "" && last === "") return null;
  if (first === "") {
    const suffix = Number(last);
    return suffix === 0 ? "unsatisfiable" : [Math.max(0, size - suffix), size - 1];
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) return null;
  if (start >= size) return "unsatisfiable";
  return [start, last === "" ? size - 1 : Math.min(Number(last), size - 1)];
}

export const STREAM_CHUNK_BYTES = 256 * 1024;

/**
 * `length` bytes of an open file from `start`, read from its descriptor a chunk at a time as the
 * client takes them, never the whole file in memory, and never on the server's thread: each read
 * is asynchronous. With `unchanged` (an authorized file, `openAuthorized`), each chunk is followed
 * by a look at the descriptor: a file written over in place since it was authorized (another size
 * or modification time) ends the stream with an error. That cannot see a write that keeps both, nor
 * take back bytes already sent. Any file that ends before `length` ends the stream with an error.
 * The descriptor is closed once: at the end, on an error, or when the client goes away or loses the
 * right to the file, `until` that ends (after a read under way returns, so the number is never reused under it).
 */
export function descriptorBody(fd: number, start: number, length: number, unchanged: { size: number; mtimeNs: bigint } | null, until?: UntilEnds): ReadableStream<Uint8Array> {
  let position = start;
  let left = length;
  let reading = false;
  let cancelled = false;
  let closed = false;
  let released = (): void => {};
  const finish = () => {
    if (closed) return;
    closed = true;
    released();
    release(fd);
  };
  const leave = () => {
    cancelled = true;
    if (!reading) finish();
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      released = until?.(() => {
        if (closed || cancelled) return;
        leave();
        controller.error(new Error("the right to this file ended"));
      }) ?? released;
      // it had ended before it was heard of
      if (closed) released();
    },
    async pull(controller) {
      if (left === 0) {
        finish();
        controller.close();
        return;
      }
      const buffer = Buffer.allocUnsafe(Math.min(STREAM_CHUNK_BYTES, left));
      reading = true;
      let read: number;
      try {
        read = await (pageFileHooks.read ?? readAt)(fd, buffer, position);
        if (read === 0) throw new Error("the file ended before it was read");
        if (unchanged !== null) {
          const now = (pageFileHooks.fstat ?? fstatBig)(fd);
          if (now.size !== BigInt(unchanged.size) || now.mtimeNs !== unchanged.mtimeNs) throw new Error("the file changed while it was read");
        }
      } catch (error) {
        reading = false;
        finish();
        if (!cancelled) controller.error(error);
        return;
      }
      reading = false;
      if (cancelled) {
        finish();
        return;
      }
      position += read;
      left -= read;
      controller.enqueue(buffer.subarray(0, read));
      if (left === 0) {
        finish();
        controller.close();
      }
    },
    cancel: leave,
  }, { highWaterMark: 0 });
}

const readAt = (fd: number, buffer: Buffer, position: number): Promise<number> => new Promise((done, fail) => {
  read(fd, buffer, 0, buffer.length, position, (error, bytes) => { if (error) fail(error); else done(bytes); });
});

/** A page's relative URL as a path, decoded; null for a URL with a scheme, a host or a rooted path. */
function pageRelative(ref: string): string | null {
  const value = ref.trim();
  if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("/") || value.startsWith("\\") || value.startsWith("#")) return null;
  let relative: string;
  try { relative = decodeURIComponent(value.split(/[?#]/)[0]!); } catch { return null; }
  // decoded, it may name a root, a drive or a share (`%5C%5Chost%5Cshare`): on Windows, resolving
  // that would reach out to the share before any check, so it never gets that far
  if (!relative || isAbsolute(relative) || /^[\\/]/.test(relative) || /^[a-z]:/i.test(relative)) return null;
  return relative;
}

/**
 * Where a relative URL of a page leads, in the page's folder or below before symlinks are
 * resolved; null for a URL with a scheme, a host or a rooted path, or anything outside.
 */
function pageTarget(ref: string, folder: string): string | null {
  const relative = pageRelative(ref);
  if (relative === null) return null;
  const target = resolve(folder, relative);
  return target.startsWith(folder + sep) ? target : null;
}

const hiddenBelow = (folder: string, path: string): boolean => path.slice(folder.length + 1).split(sep).some((part) => part.startsWith("."));

/**
 * The first of `roots` (resolved folders) that `file` (a resolved path) lies in, when it has no
 * hidden name below that folder (`.ssh/`, `.env`).
 */
function rootOf(file: string, roots: readonly string[], hidden = false): string | undefined {
  const root = roots.find((candidate) => file.startsWith(candidate.endsWith(sep) ? candidate : candidate + sep));
  if (root === undefined || (!hidden && hiddenBelow(root.endsWith(sep) ? root.slice(0, -1) : root, file))) return undefined;
  return root;
}

/**
 * Test seams for the steps of `openAuthorized` and the descriptors it hands out, and for the page's
 * own folder (`pageWithLocalFiles`); never set outside tests.
 */
export const pageFileHooks: {
  platform?: NodeJS.Platform;
  uid?: () => number | undefined;
  pageFolder?: (folder: string) => void;
  pageOpened?: (fd: number) => void;
  afterResolve?: (file: string) => void;
  afterOpen?: (file: string) => void;
  beforeIdentity?: (file: string) => void;
  afterAuthorize?: (requested: string) => void;
  fstat?: (fd: number) => BigIntStats;
  readlink?: (path: string) => string;
  read?: (fd: number, buffer: Buffer, position: number) => Promise<number>;
  readSync?: (fd: number, buffer: Uint8Array, offset: number, length: number, position: number) => number;
  fastDiskMs?: number;
  openFiles?: number | null;
  opened?: (fd: number) => void;
  closed?: (fd: number) => void;
} = {};

const fstatBig = (fd: number): BigIntStats => fstatSync(fd, { bigint: true });
/** O_NONBLOCK, so a FIFO put where a file was is not waited on; O_NOFOLLOW, so a link put there since the check is not followed. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

export function release(fd: number): void {
  closeSync(fd);
  pageFileHooks.closed?.(fd);
}

/** A file a page may read, open: its descriptor, what it was asked as and allowed under, and the file's type, identity, size and modification time. */
export interface Authorized { fd: number; requested: string; file: string; roots: readonly string[]; mime: string; dev: bigint; ino: bigint; size: number; mtimeNs: bigint }

/**
 * `requested` opened for a page to read, when what was opened is a file in one of `roots` with no
 * hidden name below it; null for anything else. The checks of the path before it is opened only
 * refuse early: a folder on the way can be swapped between any check of a path and the next, so
 * what decides is the opened file. The path is resolved and checked again once it is open, and it
 * must still name the opened file (the same device and inode), but these are samples of a path
 * too, which a swap timed around each of them passes. So each platform proves it as it can:
 * - Linux: the kernel's own path of the opened file (`/proc/self/fd`) must lie in `roots`, with no
 *   hidden name; a descriptor whose path cannot be read, or whose file was deleted, is refused.
 * - macOS: every folder from the root the file lies in down to its own folder must be a folder,
 *   not a link, owned by this server's user and writable by no group or other user, so only this
 *   user's own processes can swap them, and those can already read what a swap would expose. It
 *   is not a proof against this user's own processes.
 * - Windows: the second resolution and identity check only, and no look at the folders' access
 *   lists: anyone allowed to write to a folder on the way can race them. That is outside the one
 *   user this server serves.
 * - Anywhere else, nothing is authorized.
 * `hidden` lets a file with a hidden name below its root through too. `cell`: where a file thread
 * names the descriptor the moment it is open (`file-pool.ts`), so a thread ended mid-check leaves
 * none open; a refused one is taken back from it before it is closed. The caller reads only from
 * the descriptor and closes it (`release`).
 */
export function openAuthorized(requested: string, roots: readonly string[], hidden = false, cell?: Int32Array<SharedArrayBuffer>): Authorized | null {
  const hooks = pageFileHooks;
  let file: string;
  try {
    file = realpathSync(requested);
    if (rootOf(file, roots, hidden) === undefined || !statSync(file).isFile()) return null;
  } catch { return null; }
  hooks.afterResolve?.(file);
  let fd: number;
  try { fd = openSync(file, OPEN_FLAGS); } catch { return null; }
  if (cell !== undefined) Atomics.store(cell, 0, fd);
  hooks.opened?.(fd);
  let kept = false;
  try {
    const opened = (hooks.fstat ?? fstatBig)(fd);
    if (!opened.isFile() || opened.ino === 0n) return null;
    hooks.afterOpen?.(file);
    const again = realpathSync(requested);
    const root = rootOf(again, roots, hidden);
    if (root === undefined) return null;
    hooks.beforeIdentity?.(again);
    const named = statSync(again, { bigint: true });
    if (named.dev !== opened.dev || named.ino !== opened.ino) return null;
    if (!openedWithin(fd, again, root, roots, hidden)) return null;
    hooks.afterAuthorize?.(requested);
    // what is handed out (an address's size, a HEAD's length) is the file as it is once authorized:
    // one written over in place since it was first looked at is refused, not described by that look
    const settled = (hooks.fstat ?? fstatBig)(fd);
    if (settled.dev !== opened.dev || settled.ino !== opened.ino || settled.size !== opened.size || settled.mtimeNs !== opened.mtimeNs) return null;
    kept = true;
    return { fd, requested, file: again, roots, mime: mimeOf(again), dev: opened.dev, ino: opened.ino, size: Number(opened.size), mtimeNs: opened.mtimeNs };
  } catch {
    return null;
  } finally {
    if (!kept && (cell === undefined || Atomics.compareExchange(cell, 0, fd, -1) === fd)) release(fd);
  }
}

/**
 * The last check `openAuthorized` makes of the file open at `fd` (found at `file`, under `root`):
 * the descriptor's own path on Linux, the folders on the way on macOS (`ownedFolders`). Windows
 * checks nothing here and passes on `openAuthorized`'s path samples alone; any other platform fails.
 */
function openedWithin(fd: number, file: string, root: string, roots: readonly string[], hidden = false): boolean {
  const platform = pageFileHooks.platform ?? process.platform;
  if (platform === "linux") {
    let opened: string;
    try { opened = (pageFileHooks.readlink ?? readlinkSync)(`/proc/self/fd/${fd}`); } catch { return false; }
    return !opened.endsWith(" (deleted)") && rootOf(opened, roots, hidden) !== undefined;
  }
  if (platform === "darwin") return ownedFolders(root, file, pageFileHooks.uid ? pageFileHooks.uid() : process.getuid?.());
  return platform === "win32";
}

/**
 * Whether the page open at `fd` (whose identity is `opened`) is `file`, its path resolved once before
 * it was opened: on Linux the kernel's path of the descriptor is that path (one that cannot be read, or
 * was deleted, is not); elsewhere that path is a file, not a link, with the descriptor's device and
 * inode, and still resolves to itself (no folder on the way became a link): samples, like the other
 * platforms' checks (`openAuthorized`).
 */
function pageOpenedAs(fd: number, file: string, opened: BigIntStats): boolean {
  if ((pageFileHooks.platform ?? process.platform) === "linux") {
    let path: string;
    try { path = (pageFileHooks.readlink ?? readlinkSync)(`/proc/self/fd/${fd}`); } catch { return false; }
    return path === file;
  }
  const named = lstatSync(file, { bigint: true });
  return named.isFile() && named.dev === opened.dev && named.ino === opened.ino && realpathSync(file) === file;
}

/** Every folder from `root` to `file`'s own is a folder (not a link), owned by `uid`, and writable by no group or other user. */
export function ownedFolders(root: string, file: string, uid: number | undefined): boolean {
  if (uid === undefined) return false;
  const base = root.endsWith(sep) ? root.slice(0, -1) : root;
  const below = dirname(file).slice(base.length).split(sep).filter(Boolean);
  let folder = base === "" ? sep : base;
  for (let index = 0; ; index += 1) {
    let stat;
    try { stat = lstatSync(folder); } catch { return false; }
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o022) !== 0) return false;
    if (index === below.length) return true;
    folder = join(folder, below[index]!);
  }
}

/**
 * The folders besides a page's own that a video it plays may lie in (a network share where
 * recordings are kept), from OVIS_MEDIA_ROOTS: absolute paths joined by the path delimiter.
 * None by default: a page that came with its own symlinks (an unpacked archive, a cloned
 * repository) could otherwise name any of this PC's videos, and whether one plays would tell it
 * that the file exists; in a folder named here, any page may learn that. Read on every render, so
 * a share mounted later counts. On macOS a share owned by another user, or one its group or anyone
 * else may write to, plays nothing (`openAuthorized`).
 */
function mediaRoots(): string[] {
  const roots: string[] = [];
  for (const entry of (process.env["OVIS_MEDIA_ROOTS"] ?? "").split(delimiter)) {
    const path = entry.trim();
    if (!path || !isAbsolute(path)) continue;
    try { roots.push(realpathSync(path)); } catch { }
  }
  return roots;
}

/**
 * Where a video or sound a page names by a relative URL may be looked for: a URL with no hidden
 * name in it, in the page's folder, or with `roots` anywhere (`openAuthorized` then decides by
 * where the file lies, whether a symlink beside the page leads there or the URL climbs out of its
 * folder, `../clips/take.mp4`). Without `roots` the URL stays in its folder. Null for anything else.
 */
function pageStreamTarget(ref: string, folder: string, roots: readonly string[]): string | null {
  const relative = pageRelative(ref);
  if (relative === null || relative.split(/[\\/]/).some((part) => part.startsWith(".") && part !== "." && part !== "..")) return null;
  const target = resolve(folder, relative);
  return target.startsWith(folder + sep) || roots.length > 0 ? target : null;
}

/** The page's script can read what is put into it, so each element takes only its own kind of
 * file: never a key or a .env named as a picture's source. */
/** A file's type by its name alone, so another machine's path is typed as this PC's are. */
export const mimeOf = (file: string): string => Bun.file(file).type.split(";")[0] || "application/octet-stream";
const MEDIA = (mime: string) => /^(?:image|video|audio)\//.test(mime);
const PLAYS = (mime: string) => /^(?:video|audio)\//.test(mime);
const SCRIPT = (mime: string) => mime === "text/javascript" || mime === "application/javascript";
const STYLE = (mime: string) => mime === "text/css";
/** a script element that runs (no type, a JavaScript type, or a module); a data block (`type="text/plain"`) takes no file */
const RUNS = (type: string | null) => type === null || /^\s*(?:module|(?:text|application)\/(?:x-)?(?:java|ecma)script)?\s*$/i.test(type);

/** All of an open file's bytes as its descriptor read them, or null when it is not the size and modification time it was authorized at, before or after. */
function readWhole(fd: number, size: number, mtimeNs: bigint): Buffer | null {
  const buffer = Buffer.alloc(size);
  for (let at = 0; at < size;) {
    const read = readSync(fd, buffer, at, size - at, at);
    if (read === 0) return null;
    at += read;
  }
  const after = (pageFileHooks.fstat ?? fstatBig)(fd);
  return after.size === BigInt(size) && after.mtimeNs === mtimeNs ? buffer : null;
}

interface PageAsset { target: string; mime: string; size: number; data: string | null }

/**
 * The page at `path` (any file this server's user can read, as every file the viewer opens), read
 * from one descriptor, with the pictures, media, stylesheets and scripts it takes from its own
 * folder put into it as data: URLs, so the element keeps its attributes (`defer`, `type="module"`,
 * a stylesheet's `media`): the sandbox may ask this server for nothing, and on a paired phone it
 * could not anyway (the device cookie is SameSite=Strict, and a sandboxed page has no origin).
 * Nothing outside the page's folder is read, and each file only from a descriptor
 * `openAuthorized` let through; a URL is resolved once however often it is named. With `media`,
 * a video or sound that does not fit is given an address to play from instead
 * (`PAGE_MEDIA_PATH`, up to `PAGE_MEDIA_PER_RENDER` files), the one thing this server answers the
 * page; each address is handed to `grant` (by default kept at once, `keepPageMedia`). Null when
 * the page is not a file of at most `EMBED_PAGE_BYTES`, or changed while it was read, or, with
 * `within` (a page found as one that stays in that folder, `locateFileInFolder`), when the page
 * opened is not shown to lie in it as `openAuthorized` shows it.
 */
export function pageWithLocalFiles(path: string, media: PageMedia | null = null, grant: (given: PageMediaGrant) => void = (given) => keepPageMedia([given]), within: string | null = null): string | null {
  // the page's path is resolved once, before the page is opened (a page that is a link, to the file it
  // leads to), and the page read must be that file, proven from its descriptor (`pageOpenedAs`), never by
  // looking a path up again; its files come from that file's folder: a folder swapped for a link between
  // two lookups would otherwise serve another folder's page, or make it the folder the page's files come from
  let file: string;
  try { file = realpathSync(path); } catch { return null; }
  if (within !== null && rootOf(file, [within], true) === undefined) return null;
  const folder = dirname(file);
  pageFileHooks.pageFolder?.(folder);
  let html: string;
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)); } catch { return null; }
  pageFileHooks.pageOpened?.(fd);
  try {
    const page = fstatBig(fd);
    if (!page.isFile() || page.size > BigInt(EMBED_PAGE_BYTES) || !pageOpenedAs(fd, file, page)) return null;
    if (within !== null && !openedWithin(fd, file, within, [within], true)) return null;
    // and the asked path still leads there: a folder that was a link only while it was looked up, put
    // back since, made that lookup another folder's page
    if (realpathSync(path) !== file) return null;
    const bytes = readWhole(fd, Number(page.size), page.mtimeNs);
    if (bytes === null) return null;
    html = bytes.toString("utf8");
  } catch {
    return null;
  } finally { closeSync(fd); }
  return renderHtmlWithLocalFiles(html, file, media, grant);
}

/**
 * An address each for the films and sounds that the page at `page`, which packages/api draws, names so and that do not fit
 * into it, as `renderHtmlWithLocalFiles` gives one, null for one that the page may not play, and what they serve. `tag` says
 * which file it is, in which state. From the page's own folder only the very `file` plays that packages/api would open for a
 * person: it refuses more than `openAuthorized`, such as one with a second name on the disk, or among the records of Ovis. All
 * else plays only from the folders of `mediaRoots`.
 */
export function pageFilms(page: string, named: readonly Film[], media: PageMedia): { films: ({ address: string; tag: string } | null)[]; grants: PageMediaGrant[] } {
  const folder = dirname(page), roots = mediaRoots(), grants: PageMediaGrant[] = [];
  return { grants, films: named.slice(0, EMBED_REFS).map(({ name, file }) => {
    const target = grants.length < PAGE_MEDIA_PER_RENDER ? pageStreamTarget(name, folder, roots) : null, opened = target === null ? null : openAuthorized(target, file === null ? roots : [folder, ...roots]);
    if (opened === null) return null;
    release(opened.fd);
    if (!PLAYS(opened.mime) || (file !== null && file !== `${opened.dev}:${opened.ino}`)) return null;
    const given = grantPageMedia(opened, media);
    grants.push(given);
    return { address: media.source + given[0], tag: `${opened.dev}:${opened.ino}:${opened.size}:${opened.mtimeNs}` };
  }) };
}

/**
 * Renders an HTML document whose bytes were already read from a verified handle at `file`, embedding
 * local assets and minting page-media grants scoped to `dirname(file)` (and `OVIS_MEDIA_ROOTS`).
 */
export function renderHtmlWithLocalFiles(
  html: string,
  file: string,
  media: PageMedia | null = null,
  grant: (given: PageMediaGrant) => void = (given) => keepPageMedia([given]),
): string {
  const folder = dirname(file);
  let left = EMBED_TOTAL_BYTES;
  const resolved = new Map<string, PageAsset | null>();
  const streamed = new Map<string, string | null>();
  const roots = media !== null ? mediaRoots() : [];
  const addresses = new Map<string, string | null>();
  let granted = 0;
  const lookups = () => resolved.size + streamed.size;
  const asset = (target: string, accepts: (mime: string) => boolean): PageAsset | null => {
    const opened = openAuthorized(target, [folder]);
    if (opened === null) return null;
    try {
      const found: PageAsset = { target, mime: opened.mime, size: opened.size, data: null };
      if (!accepts(opened.mime) || opened.size > EMBED_FILE_BYTES || opened.size > left) return found;
      // written over since it was authorized: left as the page names it
      const bytes = readWhole(opened.fd, opened.size, opened.mtimeNs);
      if (bytes === null) return null;
      found.data = bytes.toString("base64");
      return found;
    } finally { release(opened.fd); }
  };
  const take = (ref: string | null, accepts: (mime: string) => boolean): PageAsset | null => {
    if (ref === null) return null;
    if (!resolved.has(ref)) {
      const target = lookups() < EMBED_REFS ? pageTarget(ref, folder) : null;
      resolved.set(ref, target === null ? null : asset(target, accepts));
    }
    let found = resolved.get(ref) ?? null;
    if (found === null || !accepts(found.mime) || found.size > EMBED_FILE_BYTES || found.size > left) return null;
    if (found.data === null) {
      found = asset(found.target, accepts);
      resolved.set(ref, found);
      if (found?.data == null) return null;
    }
    left -= found.size;
    return found;
  };
  const play = (ref: string, owner: PageMedia): string | null => {
    if (!streamed.has(ref)) {
      const target = lookups() < EMBED_REFS ? pageStreamTarget(ref, folder, roots) : null;
      const opened = target === null ? null : openAuthorized(target, [folder, ...roots]);
      let address: string | null = null;
      if (opened !== null) {
        try {
          if (PLAYS(opened.mime)) {
            const key = `${opened.dev}:${opened.ino}`;
            if (!addresses.has(key)) {
              let token: string | null = null;
              if (granted < PAGE_MEDIA_PER_RENDER) {
                const given = grantPageMedia(opened, owner);
                grant(given);
                token = given[0];
                granted += 1;
              }
              addresses.set(key, token === null ? null : owner.source + token);
            }
            address = addresses.get(key) ?? null;
          }
        } finally { release(opened.fd); }
      }
      streamed.set(ref, address);
    }
    return streamed.get(ref) ?? null;
  };
  const embed = (attribute: string, accepts: (mime: string) => boolean, when: (element: HTMLRewriterTypes.Element) => boolean = () => true, streams = false) => ({
    element(element: HTMLRewriterTypes.Element) {
      if (!when(element)) return;
      const ref = element.getAttribute(attribute);
      const found = take(ref, accepts);
      if (found !== null) element.setAttribute(attribute, `data:${found.mime};base64,${found.data}`);
      else if (media !== null && streams && ref !== null) {
        const address = play(ref, media);
        if (address !== null) element.setAttribute(attribute, address);
      }
    },
  });
  return new HTMLRewriter()
    .on("img[src]", embed("src", MEDIA))
    .on("source[src]", embed("src", MEDIA, undefined, true))
    .on("video[src]", embed("src", MEDIA, undefined, true))
    .on("video[poster]", embed("poster", MEDIA))
    .on("audio[src]", embed("src", MEDIA, undefined, true))
    .on("script[src]", embed("src", SCRIPT, (element) => RUNS(element.getAttribute("type"))))
    .on('link[rel~="stylesheet" i][href]', embed("href", STYLE))
    .transform(html);
}
