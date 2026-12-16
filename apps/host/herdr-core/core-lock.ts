import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readlinkSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { HcConnection, HcError } from "../../../packages/hc/connection.ts";
import { isRecord } from "../../../packages/hc/record.ts";
import { connectCoreSocket } from "../../../packages/hc/socket-transport.ts";
import { pipeName } from "../../../packages/hc/test-session.ts";
import { aclReader, type AclReader, lockFolderRefusal } from "./discovery.ts";
import { holdForLife, OwnerGuardBusy } from "../platform/owner-guard.ts";
import { abstractSocketLock, KernelLockFailed, namedMutexLock } from "../platform/kernel-lock.ts";

/**
 * One Ovis server serves a herdr-core. Two on one core (each on a state folder of its own, which state-folder.ts keeps
 * apart) would both serve it: an agent's approval cards reach only the server that started it, a device subscribed to
 * both is told each finish twice, and both write resume reports into the same terminals.
 *
 * The core is named once, as its endpoint (coreEndpoint): the socket path every spelling of it resolves to, or the
 * pipe's name. The server holds a lock named after that endpoint for its whole life, taken before it reaches the core,
 * and its line to the core is pinned to the same endpoint (runtime.ts), so what it locked is what it serves. The kernel
 * lets go of the lock when the server ends, however it ends: no clock and no heartbeat are read. Where the OS has a
 * namespace for such a name, the lock lives there and nothing on disk can be replaced under it:
 * - Linux: a unix socket bound in the abstract namespace, its name the user's uid and a hash of the endpoint.
 * - Windows: a mutex in the machine's `Global\` namespace under a hash of the pipe's name, as a pipe is reached from
 *   every session of the machine; Windows abandons it when its holder ends.
 * - macOS (no abstract sockets) and any other: an flock (owner-guard.ts) on a file in the app's support folder in the
 *   user's own home, refused when another account can change any part of the path, including through a macOS ACL.
 *
 * The core's `ovis-server` document only says which Ovis holds the lock and where to open it, for the message a second
 * server shows. It decides nothing: a record a killed server left behind only names that server until the next holder
 * writes its own.
 */
export const SERVER_DOC = "ovis-server";
/** how long a read or write of the document may take: it never holds up a start or a stop for longer */
const DOC_MS = 2_000;

/** The Ovis that serves a core, as its `ovis-server` document names it. */
export interface CoreServer {
  pid: number;
  /** the state folder it serves from, resolved */
  state: string;
  /** the desktop app's own server */
  desktop: boolean;
  /** where to open it, once it listens */
  url: string | null;
}

/** The one name of a core: `path`, what the server's line connects to, and `key`, what its lock is named after. */
export interface CoreEndpoint {
  path: string;
  key: string;
}

/** This server may not serve the core: it does not start (no failure to reach herdr-core, so no fallback to herdr either). */
export class CoreLockRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoreLockRefusal";
  }
}

const reason = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : String(error));

/** as many links to the socket as are followed before it is refused (Linux's MAXSYMLINKS) */
const LINKS_FOLLOWED = 40;

/** A socket name in one case: ASCII letters lower-cased (asciiName lets no other letter through). */
const asciiLower = (name: string): string => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * A socket name the lock can key without guessing a volume's fold: printable ASCII only. ext4's casefold, APFS, HFS+ and
 * NTFS all fold ASCII the same way; another character could be taken as a different spelling (ß and ss, a soft hyphen,
 * combining marks), so it is refused.
 */
function asciiName(name: string, at: string): void {
  if (!/^[\x20-\x7e]+$/.test(name)) throw new Error(`"${name}" in ${at} is not plain ASCII, so Ovis cannot tell which other spellings a case-folding volume takes for it; name the socket in ASCII`);
}

/** a path's last name, as a socket's must be: not empty (a trailing slash), not "." or ".." */
const namesAFile = (path: string): boolean => !/(?:^|\/)(?:\.\.?)?$/.test(path);

const notAFile = (path: string): Error => Object.assign(new Error(`${path} names a folder (it ends with "/", "." or ".."), not a socket`), { code: "ENOTDIR" });

function makeDirectory(path: string): void {
  try { mkdirSync(path, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
}

/**
 * The folder at `path`, made where it is missing as hc makes its socket's folder, readable by the user alone: one name
 * at a time, so a link or a `..` on the way is followed by the filesystem as a lookup follows it. Throws where a
 * name cannot be made (no permission, a file in the way).
 */
function makeFolder(path: string): void {
  const names = path.split("/");
  for (let end = 1; end <= names.length; end++) {
    const prefix = names.slice(0, end).join("/");
    if (prefix !== "") makeDirectory(prefix);
  }
}

/**
 * `socket` as one endpoint whatever it is spelled: its folder is made if missing (makeFolder), then opened, and the key
 * is that folder's identity (device and inode) with the socket's name in ASCII lower case. Folder names, links, case
 * and Unicode on the way do not change the key, and a link that is the socket itself is followed first. On a
 * case-sensitive volume two sockets that differ only in case share it too: a second server there is refused, never let
 * in. A socket named as a folder (a trailing `/`, `.` or `..`, given or as a link's target), or not in printable
 * ASCII, is refused.
 */
function lookUpSocket(socket: string, links = 0): CoreEndpoint {
  if (!namesAFile(socket)) throw notAFile(socket);
  const cut = socket.lastIndexOf("/");
  const parent = cut < 0 ? "." : cut === 0 ? "/" : socket.slice(0, cut);
  const name = socket.slice(cut + 1);
  makeFolder(parent);
  if (lstatSync(socket, { throwIfNoEntry: false })?.isSymbolicLink()) {
    if (links >= LINKS_FOLLOWED) throw new Error(`more than ${LINKS_FOLLOWED} links`);
    const target = readlinkSync(socket);
    if (!namesAFile(target)) throw notAFile(`${socket} -> ${target}`);
    return lookUpSocket(target.startsWith("/") ? target : `${parent}/${target}`, links + 1);
  }
  asciiName(name, parent);
  const folder = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    const { dev, ino } = fstatSync(folder, { bigint: true });
    return { path: join(realpathSync.native(parent), name), key: `${dev}:${ino}/${asciiLower(name)}` };
  } finally { closeSync(folder); }
}

/**
 * The core at `socket` (as hc names it: HC_SOCKET, its settings, or its session's default) as one endpoint, keyed by
 * its folder's identity on POSIX (lookUpSocket, which makes that folder). A Windows pipe is its name as Windows opens
 * it, compared in one case.
 */
export function coreEndpoint(socket: string, platform: NodeJS.Platform = process.platform): CoreEndpoint {
  if (platform === "win32") {
    const name = pipeName(socket);
    return { path: `\\\\.\\pipe\\${name}`, key: name.toLowerCase() };
  }
  try { return lookUpSocket(socket); }
  catch (error) { throw new CoreLockRefusal(`the herdr-core socket ${socket} could not be resolved (${reason(error)})`); }
}

/** a lock's name for an endpoint: the same for every process of the user, and none other's */
const lockName = (key: string): string => `ovis-core-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;

/**
 * The name of the core's lock where this OS keeps it: Linux's abstract socket names (the uid in it), Windows' `Global\`
 * kernel namespace (a pipe is reached from every session of the machine, so its lock is seen from all of them), a file
 * name elsewhere.
 */
export function coreLockName(endpoint: CoreEndpoint, platform: NodeJS.Platform = process.platform): string {
  switch (platform) {
    case "linux":
    case "android":
      return `${lockName(endpoint.key)}-${process.getuid!()}`;
    case "win32":
      return `Global\\${lockName(endpoint.key)}`;
    case "darwin":
    case "aix":
    case "cygwin":
    case "freebsd":
    case "haiku":
    case "netbsd":
    case "openbsd":
    case "sunos":
      return `${lockName(endpoint.key)}.lock`;
  }
}

/**
 * Holds the core's lock for the rest of this process: its release, or null where another process holds it. A lock
 * that cannot be taken at all is a refusal too: Ovis does not serve a core it cannot hold alone.
 */
export function takeCoreLock(endpoint: CoreEndpoint, platform: NodeJS.Platform = process.platform): (() => void) | null {
  const name = coreLockName(endpoint, platform);
  switch (platform) {
    case "linux":
    case "android":
      return kernelLock(name, abstractSocketLock);
    case "win32":
      return kernelLock(name, namedMutexLock);
    case "darwin":
    case "aix":
    case "cygwin":
    case "freebsd":
    case "haiku":
    case "netbsd":
    case "openbsd":
    case "sunos":
      // the app's own support folder, which nothing clears as it clears caches
      return userFileLock(`${userInfo().homedir}/Library/Application Support/Ovis/core-locks`, name);
  }
}

/** The kernel's lock at `name` (platform/kernel-lock.ts), refused when it fails for another reason than a holder. */
function kernelLock(name: string, take: (name: string) => (() => void) | null): (() => void) | null {
  try { return take(name); }
  catch (error) {
    if (error instanceof KernelLockFailed) throw new CoreLockRefusal(`the herdr-core lock ${error.message}, and Ovis serves no herdr-core it cannot hold alone`);
    throw error;
  }
}

/** Check the whole lookup before taking the lock. A link under a writable ancestor could
 * otherwise point two servers at different, individually private lock folders. */
export function userFileLock(folder: string, file: string, acl: AclReader = aclReader()): (() => void) | null {
  const refused = lockFolderRefusal(folder, acl, makeDirectory);
  if (refused !== null) throw new CoreLockRefusal(`the herdr-core lock's folder ${folder} is not safe: ${refused}`);
  let real: string;
  try { real = realpathSync.native(folder); }
  catch (error) { throw new CoreLockRefusal(`the herdr-core lock's folder ${folder} could not be resolved (${reason(error)})`); }
  try { return holdForLife(join(real, file), "exclusive"); }
  catch (error) {
    if (error instanceof OwnerGuardBusy) return null;
    throw new CoreLockRefusal(`the herdr-core lock in ${real} could not be taken (${reason(error)}), and Ovis serves no herdr-core it cannot hold alone`);
  }
}

/** The record a server wrote, or null for anything else (none, a cleared one, one no Ovis writes). */
export function parseServer(value: unknown): CoreServer | null {
  if (!isRecord(value)) return null;
  const { pid, state, desktop, url } = value;
  if (typeof pid !== "number" || typeof state !== "string") return null;
  return { pid, state, desktop: desktop === true, url: typeof url === "string" ? url : null };
}

/** What a server that may not serve the core says: which Ovis holds it and where to open it, as far as its record says. */
export function refusalText(holder: CoreServer | null, socket: string): string {
  if (holder === null) return `Another Ovis already serves this herdr-core (${socket}): close it to serve the core from this one, or open that one`;
  const who = `${holder.desktop ? "the Ovis app" : "an Ovis server"} (pid ${holder.pid}, state folder ${holder.state})`;
  return `Another Ovis already serves this herdr-core (${socket}): ${who}${holder.url ? `, open at ${holder.url}` : ""}. Close it to serve the core from this one, or open that one`;
}

/** Where a server listening on `hostname` opens in a browser: a wildcard address as loopback, an IPv6 one in brackets. */
export function serverUrl(hostname: string, port: number): string {
  const host = hostname === "0.0.0.0" || hostname === "::" ? "127.0.0.1" : hostname;
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/**
 * The server the core's document names, read straight over the core's socket (socket-transport.ts), which starts no
 * core: null where none answers there, the document names none, or it cannot be read in time.
 */
export async function readServer(socket: string): Promise<CoreServer | null> {
  let hc: HcConnection | null = null;
  try {
    const transport = await connectCoreSocket(socket);
    hc = new HcConnection(() => transport);
    return parseServer((await hc.call("doc.get", { name: SERVER_DOC }, DOC_MS)).value);
  } catch {
    return null;
  } finally {
    hc?.close();
  }
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

/**
 * This server's record in the core's document, written by the holder of the core's lock only: published as it starts
 * and again with its URL once it listens, cleared as it stops. A write never fails the server (a failure is logged)
 * and each one waits for the one before.
 */
export class ServerRecord {
  /** the version of this server's last write, null until it wrote one */
  private version: number | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** its server began to clear it (a start refused, or stopping): nothing is written again, and nothing said of it */
  private clearing = false;

  constructor(private readonly hc: Pick<HcConnection, "call">, private readonly me: Omit<CoreServer, "url">) {}

  publish(url: string | null): Promise<void> {
    if (this.clearing) return this.writing;
    return this.queue(async () => {
      if (this.clearing) return;
      const value: CoreServer = { ...this.me, url };
      for (let attempt = 0; ; attempt++) {
        // a record another writer left (a killed server, an Ovis without this lock) is replaced at the version read
        const at = this.version ?? (await this.hc.call("doc.get", { name: SERVER_DOC }, DOC_MS)).version;
        try {
          this.version = (await this.hc.call("doc.set", { name: SERVER_DOC, value, version: at }, DOC_MS)).version;
          return;
        } catch (error) {
          if (!(error instanceof HcError && error.kind === "conflict") || attempt > 0) throw error;
          this.version = null;
        }
      }
    }, "could not say on the core which Ovis serves it");
  }

  /** Clears the record this server wrote, after every write before it; one a later writer left since stays. */
  clear(): Promise<void> {
    this.clearing = true;
    return this.queue(async () => {
      if (this.version === null) return;
      try { await this.hc.call("doc.set", { name: SERVER_DOC, value: null, version: this.version }, DOC_MS); }
      catch (error) { if (!(error instanceof HcError && error.kind === "conflict")) throw error; }
      this.version = null;
    }, "could not clear its record on the core");
  }

  private queue(write: () => Promise<void>, failed: string): Promise<void> {
    this.writing = this.writing.then(write).catch((error: unknown) => console.warn(`[herdr-core] this server ${failed}: ${message(error)}`));
    return this.writing;
  }
}
