/**
 * A directory opened without following a link and held, and the entries inside it opened through the
 * very directory held, never by walking a path again: what the held object is (its identity, device,
 * mount, link count, type, size, mtime) and where it is now (its path) are asked of the open object
 * itself. Shared file routes, directory listing, and omp/Claude/Agy readers stand on it, so nothing
 * swapped in a directory's place, or above it, a link or another directory, can stand in for the one held.
 *
 * Linux reaches an entry through the held descriptor's /proc/self/fd link, names the descriptor by
 * reading that link, and reads its per-mount `mnt_id` from `/proc/self/fdinfo/<fd>` (needs /proc).
 * macOS calls libSystem's openat(2), fgetattrlist(2) (ATTR_CMN_FULLPATH), fstatfs(2), and fdopendir(3).
 * Windows calls NtCreateFile with the held handle as its root directory, NtQueryDirectoryFile,
 * GetFileInformationByHandle, GetFinalPathNameByHandleW, and GetVolumePathNameW, all through bun:ffi.
 * fcntl(F_GETPATH) is variadic, which arm64 passes on the stack where a fixed FFI signature does not
 * put it, so it is not used.
 */
import { type BigIntStats, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, readSync } from "node:fs";
import { join } from "node:path";
import { CString, dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

/**
 * Metadata read directly from an open OS handle (`stat()`) or metadata-only lookup (`statEntry()`).
 *
 * `mountId` distinguishes mount boundaries even when two mounts share the same underlying device
 * (such as Linux subtree bind mounts):
 * - Linux: `mnt_id` from `/proc/self/fdinfo/<fd>` (unique per mount table entry, including bind mounts).
 * - macOS: `<f_fsid[0]>:<f_fsid[1]>:<f_mntonname>` from `fstatfs` (`fstatfs$INODE64` on x86_64).
 * - Windows: `<volumeSerial>:<lowercased volume mount path>` via `GetVolumePathNameW` on the handle's
 *   canonical `GetFinalPathNameByHandleW` path.
 * - `statEntry()` is metadata-only (no-follow) and returns `mountId: null`.
 * Callers enforcing no-cross-mount invariants MUST fail closed whenever `mountId === null`.
 */
export interface HeldStat {
  identity: string;
  device: string;
  mountId: string | null;
  links: number;
  file: boolean;
  directory: boolean;
  size: number;
  mtimeMs: number;
  mtimeNs: bigint;
  /** Its owner, where the platform has one (not Windows). */
  uid?: bigint;
}

export type DetachedHandle = { kind: "fd"; fd: number } | { kind: "windows"; handle: bigint };

export interface Held {
  stat(): HeldStat;
  /**
   * Metadata-only stat of entry `name` inside this held directory without following a link or
   * reparse point and without requesting data read access. Returns `null` when the entry does not exist.
   */
  statEntry(name: string): HeldStat | null;
  /** Lists direct entry names (excluding `.` and `..`) directly from this held directory handle. */
  listEntries(): string[];
  path(): string | null;
  /**
   * Whether the held object is the one `path` names now: no link or other directory stands between.
   * Windows names one path several ways (a short 8.3 name, another letter case), each the same entries.
   */
  isAt(path: string): boolean;
  /** The entry `name` of this held directory, opened through it, a link there not followed but refused. */
  open(name: string, as: "directory" | "file", walkDir?: boolean): Held;
  read(buffer: Buffer, offset: number, length: number, position: number): number;
  /** Transfers ownership of the underlying OS handle out of this `Held` wrapper; subsequent `close()` is a no-op. */
  detachHandle(): DetachedHandle;
  close(): void;
}

export function heldOpenPlatform(platform: NodeJS.Platform): boolean {
  return platform === "linux" || platform === "darwin" || platform === "win32";
}

/** The kernel the calls go to, as it is at load: a test that names another platform still runs on this one. */
const KERNEL = process.platform;

/**
 * The directory `path`, opened as a directory and not through a link at its last component, and held. `walk`: held
 * only to reach entries through it, as an open by path passes it, so it and the directories opened through it need
 * search permission alone, as a path's open does: on Linux by O_PATH, on macOS by O_SEARCH where reading is refused.
 * Windows opens them as any other.
 */
export function openHeldDirectory(path: string, walk = false): Held {
  if (KERNEL === "win32") return WindowsHeld.directory(path);
  if (KERNEL === "darwin") {
    try { return new DarwinHeld(openSync(path, DIRECTORY_FLAGS), walk); } catch (error) {
      if (!walk) throw error;
      return new DarwinHeld(openSync(path, DIRECTORY_FLAGS | DARWIN_O_EXEC), true);
    }
  }
  return new LinuxHeld(openSync(path, walk ? WALK_FLAGS : DIRECTORY_FLAGS), walk);
}

/** Whether entries can be opened through `held`: Linux opens them through its /proc/self/fd link, which needs procfs. */
export function heldWalkable(held: Held): boolean {
  return KERNEL !== "linux" || held.path() !== null;
}

/** One entry's own name: never a path or a parent, and on Windows no stream of a file (`:`) either. */
function entryName(name: string): string {
  const separators = process.platform === "win32" ? /[/\\:\0]/ : /[/\0]/;
  if (name === "" || name === "." || name === ".." || separators.test(name)) throw new Error(`not an entry name: ${JSON.stringify(name)}`);
  return name;
}

/** O_NONBLOCK, so a FIFO put where a file was is not waited on; O_NOFOLLOW, so a link there is refused. */
const FILE_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const DIRECTORY_FLAGS = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
/** Linux's O_PATH (state-folder.ts): a handle that names a directory, to look up its entries, without reading it. */
const O_PATH = 0o10000000;
const WALK_FLAGS = O_PATH | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);

function posixStatToHeld(stat: BigIntStats, mountId: string | null): HeldStat {
  return {
    identity: `${stat.dev}:${stat.ino}`,
    device: String(stat.dev),
    mountId,
    links: Number(stat.nlink),
    file: stat.isFile(),
    directory: stat.isDirectory(),
    size: Number(stat.size),
    mtimeMs: Number(stat.mtimeMs),
    mtimeNs: stat.mtimeNs,
    uid: stat.uid,
  };
}

abstract class DescriptorHeld implements Held {
  private closed = false;
  constructor(protected readonly fd: number) {}
  abstract path(): string | null;
  abstract open(name: string, as: "directory" | "file", walkDir?: boolean): Held;
  abstract statEntry(name: string): HeldStat | null;
  abstract listEntries(): string[];
  isAt(path: string): boolean { return this.path() === path; }
  stat(): HeldStat {
    return posixStatToHeld(fstatSync(this.fd, { bigint: true }), null);
  }
  read(buffer: Buffer, offset: number, length: number, position: number): number {
    return readSync(this.fd, buffer, offset, length, position);
  }
  detachHandle(): DetachedHandle {
    if (this.closed) throw new Error("descriptor already closed or detached");
    this.closed = true;
    return { kind: "fd", fd: this.fd };
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    closeSync(this.fd);
  }
}

/** Reads Linux's per-mount identifier (`mnt_id`) directly from `/proc/self/fdinfo/<fd>`. */
export function parseLinuxFdinfoMountId(fdinfoText: string): string | null {
  const match = /^mnt_id:\s+(\d+)/m.exec(fdinfoText);
  return match ? match[1]! : null;
}

function linuxMountId(fd: number): string | null {
  try {
    return parseLinuxFdinfoMountId(readFileSync(`/proc/self/fdinfo/${fd}`, "utf8"));
  } catch {
    return null;
  }
}

/** Linux: the held descriptor's /proc/self/fd link names it and leads into it. */
class LinuxHeld extends DescriptorHeld {
  constructor(fd: number, private readonly walk = false) { super(fd); }
  override stat(): HeldStat {
    return posixStatToHeld(fstatSync(this.fd, { bigint: true }), linuxMountId(this.fd));
  }
  path(): string | null {
    try { return readlinkSync(`/proc/self/fd/${this.fd}`); } catch { return null; }
  }
  open(name: string, as: "directory" | "file", walkDir = this.walk): Held {
    const directory = as === "directory";
    const flags = !directory ? FILE_FLAGS : walkDir ? WALK_FLAGS : DIRECTORY_FLAGS;
    return new LinuxHeld(openSync(`/proc/self/fd/${this.fd}/${entryName(name)}`, flags), directory && walkDir);
  }
  override statEntry(name: string): HeldStat | null {
    const stat = lstatSync(`/proc/self/fd/${this.fd}/${entryName(name)}`, { bigint: true, throwIfNoEntry: false });
    return stat === undefined ? null : posixStatToHeld(stat, null);
  }
  override listEntries(): string[] {
    return readdirSync(`/proc/self/fd/${this.fd}`);
  }
}

/** macOS's O_CLOEXEC (sys/fcntl.h), which node:fs does not export there: a descriptor opened by openat is not handed to a child. */
const DARWIN_O_CLOEXEC = 0x0100_0000;
/**
 * macOS's O_EXEC (sys/fcntl.h), with O_DIRECTORY its O_SEARCH: a directory held to look entries up in, not to read. Asked
 * only after a read open is refused, so a kernel that knows no such flag walks as before; a link there is still refused.
 */
const DARWIN_O_EXEC = 0x4000_0000;
/** macOS O_EVTONLY + O_SYMLINK: open any entry (even symlink/FIFO/unreadable) relative to a held dir fd for fstat without following links or blocking. */
const DARWIN_O_EVTONLY = 0x0000_8000;
const DARWIN_O_SYMLINK = 0x0020_0000;
const DARWIN_ENOENT = 2;
const DARWIN_ENOTDIR = 20;
/** getattrlist(2)'s ATTR_BIT_MAP_COUNT and ATTR_CMN_FULLPATH. */
const ATTR_BIT_MAP_COUNT = 5;
const ATTR_CMN_FULLPATH = 0x0800_0000;
/** Room for MAXPATHLEN (1024) bytes of path after the answer's length and its attrreference_t. */
const FULLPATH_ANSWER = 4 + 8 + 1024;
/** Darwin `struct statfs` (64-bit inode layout, arm64 `fstatfs` and x86_64 `fstatfs$INODE64`). */
const DARWIN_STATFS_SIZE = 2168;
const DARWIN_STATFS_FSID_OFFSET = 48;
const DARWIN_STATFS_MNTONNAME_OFFSET = 88;
const DARWIN_STATFS_MNTONNAME_LEN = 1024;
/** `d_name` offset in Darwin `struct dirent` (64-bit inode layout). */
const DARWIN_DIRENT_NAME_OFFSET = 21;

/** Parses `f_fsid` (offset 48, two int32s) and NUL-terminated `f_mntonname` (offset 88, 1024 bytes) from Darwin `struct statfs`. */
export function parseDarwinStatfs(buf: Buffer): string | null {
  if (buf.byteLength < DARWIN_STATFS_MNTONNAME_OFFSET + DARWIN_STATFS_MNTONNAME_LEN) return null;
  const fsid0 = buf.readInt32LE(DARWIN_STATFS_FSID_OFFSET);
  const fsid1 = buf.readInt32LE(DARWIN_STATFS_FSID_OFFSET + 4);
  const nul = buf.indexOf(0, DARWIN_STATFS_MNTONNAME_OFFSET);
  const end = nul >= DARWIN_STATFS_MNTONNAME_OFFSET && nul < DARWIN_STATFS_MNTONNAME_OFFSET + DARWIN_STATFS_MNTONNAME_LEN
    ? nul
    : DARWIN_STATFS_MNTONNAME_OFFSET + DARWIN_STATFS_MNTONNAME_LEN;
  const mntonname = buf.toString("utf8", DARWIN_STATFS_MNTONNAME_OFFSET, end);
  if (mntonname.length === 0) return null;
  return `${fsid0}:${fsid1}:${mntonname}`;
}

let libSystem: ReturnType<typeof openLibSystem> | undefined;

function openLibSystem() {
  // openat's mode is variadic and read only with O_CREAT, which is never passed: the fixed arguments
  // go in registers on arm64 and x86_64 alike. fstatfs and readdir use the 64-bit structs directly on
  // arm64 and the $INODE64 symbols on x86_64.
  const fstatfsName = process.arch === "arm64" ? "fstatfs" : "fstatfs$INODE64";
  const readdirName = process.arch === "arm64" ? "readdir" : "readdir$INODE64";
  const symbols = dlopen("/usr/lib/libSystem.B.dylib", {
    openat: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    fgetattrlist: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.u64], returns: FFIType.i32 },
    [fstatfsName]: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    dup: { args: [FFIType.i32], returns: FFIType.i32 },
    fdopendir: { args: [FFIType.i32], returns: FFIType.ptr },
    [readdirName]: { args: [FFIType.ptr], returns: FFIType.ptr },
    closedir: { args: [FFIType.ptr], returns: FFIType.i32 },
    __error: { args: [], returns: FFIType.ptr },
  }).symbols;
  return {
    openat: symbols.openat,
    fgetattrlist: symbols.fgetattrlist,
    fstatfs: symbols[fstatfsName]!,
    dup: symbols.dup,
    fdopendir: symbols.fdopendir,
    readdir: symbols[readdirName]!,
    closedir: symbols.closedir,
    errno: symbols.__error,
  };
}

function darwinErrno(symbols: ReturnType<typeof openLibSystem>): number {
  const ptrErr = symbols.errno();
  if (ptrErr === null) return 0;
  return new Int32Array(toArrayBuffer(ptrErr, 0, 4))[0] ?? 0;
}

/** macOS: openat(2) opens through the held descriptor, fgetattrlist(2) names it, fstatfs(2) identifies its mount. */
class DarwinHeld extends DescriptorHeld {
  constructor(fd: number, private readonly walk = false) { super(fd); }
  override stat(): HeldStat {
    const symbols = libSystem ??= openLibSystem();
    const buf = Buffer.alloc(DARWIN_STATFS_SIZE);
    const mountId = symbols.fstatfs(this.fd, buf) === 0 ? parseDarwinStatfs(buf) : null;
    return posixStatToHeld(fstatSync(this.fd, { bigint: true }), mountId);
  }
  path(): string | null {
    const symbols = libSystem ??= openLibSystem();
    const request = Buffer.alloc(24);
    request.writeUInt16LE(ATTR_BIT_MAP_COUNT, 0);
    request.writeUInt32LE(ATTR_CMN_FULLPATH, 4);
    const answer = Buffer.alloc(FULLPATH_ANSWER);
    if (symbols.fgetattrlist(this.fd, request, answer, answer.byteLength, 0) !== 0) return null;
    // u32 length, then the attrreference_t: the path's offset from the reference, its length with the NUL
    const offset = 4 + answer.readInt32LE(4);
    const length = answer.readUInt32LE(8);
    if (length < 1 || offset < 12 || offset + length > answer.byteLength) return null;
    return answer.toString("utf8", offset, offset + length - 1);
  }
  open(name: string, as: "directory" | "file", walkDir = this.walk): Held {
    const symbols = libSystem ??= openLibSystem();
    const entry = Buffer.from(`${entryName(name)}\0`);
    const directory = as === "directory";
    let fd = symbols.openat(this.fd, entry, (directory ? DIRECTORY_FLAGS : FILE_FLAGS) | DARWIN_O_CLOEXEC);
    if (fd < 0 && directory && walkDir) fd = symbols.openat(this.fd, entry, DIRECTORY_FLAGS | DARWIN_O_EXEC | DARWIN_O_CLOEXEC);
    if (fd < 0) {
      const code = darwinErrno(symbols);
      const err = new Error(`openat refused ${name}`) as NodeJS.ErrnoException;
      if (code === DARWIN_ENOENT) err.code = "ENOENT";
      else if (code === DARWIN_ENOTDIR) err.code = "ENOTDIR";
      else if (code === 62) err.code = "ELOOP";
      else if (code === 21) err.code = "EISDIR";
      throw err;
    }
    return new DarwinHeld(fd, directory && walkDir);
  }
  override statEntry(name: string): HeldStat | null {
    const symbols = libSystem ??= openLibSystem();
    const entry = Buffer.from(`${entryName(name)}\0`);
    const childFd = symbols.openat(this.fd, entry, DARWIN_O_SYMLINK | DARWIN_O_EVTONLY | DARWIN_O_CLOEXEC);
    if (childFd < 0) {
      const code = darwinErrno(symbols);
      if (code === DARWIN_ENOENT || code === DARWIN_ENOTDIR) return null;
      throw new Error(`openat statEntry refused ${name}`);
    }
    try {
      return posixStatToHeld(fstatSync(childFd, { bigint: true }), null);
    } finally {
      closeSync(childFd);
    }
  }
  override listEntries(): string[] {
    const symbols = libSystem ??= openLibSystem();
    const duped = symbols.dup(this.fd);
    if (duped < 0) throw new Error("dup failed");
    const dir = symbols.fdopendir(duped);
    if (dir === null) {
      closeSync(duped);
      throw new Error("fdopendir failed");
    }
    const errnoPtr = symbols.errno();
    const errnoCell = errnoPtr === null ? null : new Int32Array(toArrayBuffer(errnoPtr, 0, 4));
    const names: string[] = [];
    try {
      for (;;) {
        if (errnoCell !== null) errnoCell[0] = 0;
        const entry = symbols.readdir(dir);
        if (entry === null) {
          if (errnoCell !== null && errnoCell[0] !== 0) throw new Error("readdir failed");
          return names;
        }
        const name = new CString(entry, DARWIN_DIRENT_NAME_OFFSET).toString();
        if (name !== "." && name !== "..") names.push(name);
      }
    } finally {
      symbols.closedir(dir);
    }
  }
}

/** Win32 and NT values for the handles opened (winnt.h, winternl.h). */
const FILE_LIST_DIRECTORY = 0x1, FILE_READ_DATA = 0x1, FILE_TRAVERSE = 0x20, FILE_READ_ATTRIBUTES = 0x80, SYNCHRONIZE = 0x10_0000;
const FILE_SHARE_ALL = 0x7; // read, write, delete: omp goes on writing and removing its blobs while one is read
const OPEN_EXISTING = 3, FILE_FLAG_BACKUP_SEMANTICS = 0x0200_0000, FILE_FLAG_OPEN_REPARSE_POINT = 0x0020_0000;
const FILE_OPEN = 1, FILE_DIRECTORY_FILE = 0x1, FILE_SYNCHRONOUS_IO_NONALERT = 0x20, FILE_NON_DIRECTORY_FILE = 0x40, FILE_OPEN_REPARSE_POINT = 0x20_0000;
const OBJ_CASE_INSENSITIVE = 0x40;
/** x64 sizes of OBJECT_ATTRIBUTES and UNICODE_STRING. */
const OBJECT_ATTRIBUTES_SIZE = 48, UNICODE_STRING_SIZE = 16;
const FILE_ATTRIBUTE_DIRECTORY = 0x10, FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
const FILE_TYPE_DISK = 1;
const INVALID_HANDLE_VALUE = -1n;
const ERROR_HANDLE_EOF = 38;
const STATUS_NO_MORE_FILES = 0x8000_0006;
const STATUS_BUFFER_OVERFLOW = 0x8000_0005;
const STATUS_NO_SUCH_FILE = 0xc000_000f;
const STATUS_OBJECT_NAME_NOT_FOUND = 0xc000_0034;
const STATUS_OBJECT_PATH_NOT_FOUND = 0xc000_003a;
const STATUS_DELETE_PENDING = 0xc000_0056;
const FILE_NAMES_INFORMATION_CLASS = 12;
const WINDOWS_EPOCH_TICKS = 116_444_736_000_000_000n;
/** GetFinalPathNameByHandleW's room, in UTF-16 units: the longest path Windows has. */
const FINAL_PATH_UNITS = 32_768;

const system32 = () => join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32");
const openKernel = () => dlopen(join(system32(), "kernel32.dll"), {
  CreateFileW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.i64 },
  GetFileInformationByHandle: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
  GetFileInformationByHandleEx: { args: [FFIType.i64, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  GetFileType: { args: [FFIType.i64], returns: FFIType.u32 },
  GetFinalPathNameByHandleW: { args: [FFIType.i64, FFIType.ptr, FFIType.u32, FFIType.u32], returns: FFIType.u32 },
  GetVolumePathNameW: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  GetLastError: { args: [], returns: FFIType.u32 },
  ReadFile: { args: [FFIType.i64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
}).symbols;
const openNtdll = () => dlopen(join(system32(), "ntdll.dll"), {
  NtCreateFile: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  NtQueryDirectoryFile: { args: [FFIType.i64, FFIType.i64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u8, FFIType.ptr, FFIType.u8], returns: FFIType.i32 },
}).symbols;
let windows: { kernel: ReturnType<typeof openKernel>; ntdll: ReturnType<typeof openNtdll> } | undefined;
const windowsApi = () => windows ??= { kernel: openKernel(), ntdll: openNtdll() };

const FILE_OPEN_IF = 3;

function openUnderWindowsDirectoryRaw(
  root: bigint,
  name: string,
  { access, share, as, create }: { access: number; share: number; as: "directory" | "file" | "any"; create: boolean },
): { status: number; handle: bigint } {
  const units = Buffer.from(entryName(name), "utf16le");
  // one allocation, passed to the call itself, holds the structures and the name they point into:
  // a pointer written into a buffer keeps nothing alive, so a separate name could be collected first
  const attributes = Buffer.alloc(OBJECT_ATTRIBUTES_SIZE + UNICODE_STRING_SIZE + units.byteLength);
  const base = BigInt(ptr(attributes));
  units.copy(attributes, OBJECT_ATTRIBUTES_SIZE + UNICODE_STRING_SIZE);
  // OBJECT_ATTRIBUTES { ULONG Length, HANDLE RootDirectory, PUNICODE_STRING ObjectName, ULONG Attributes, ... }
  attributes.writeUInt32LE(OBJECT_ATTRIBUTES_SIZE, 0);
  attributes.writeBigInt64LE(root, 8);
  attributes.writeBigUInt64LE(base + BigInt(OBJECT_ATTRIBUTES_SIZE), 16);
  attributes.writeUInt32LE(OBJ_CASE_INSENSITIVE, 24);
  // then UNICODE_STRING { USHORT Length, USHORT MaximumLength, PWSTR Buffer }
  attributes.writeUInt16LE(units.byteLength, OBJECT_ATTRIBUTES_SIZE);
  attributes.writeUInt16LE(units.byteLength, OBJECT_ATTRIBUTES_SIZE + 2);
  attributes.writeBigUInt64LE(base + BigInt(OBJECT_ATTRIBUTES_SIZE + UNICODE_STRING_SIZE), OBJECT_ATTRIBUTES_SIZE + 8);
  const opened = Buffer.alloc(8), status = Buffer.alloc(16);
  const typeOption = as === "directory" ? FILE_DIRECTORY_FILE : as === "file" ? FILE_NON_DIRECTORY_FILE : 0;
  const result = windowsApi().ntdll.NtCreateFile(opened, access, attributes, status, null, 0, share, create ? FILE_OPEN_IF : FILE_OPEN,
    typeOption | FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT, null, 0);
  return { status: result, handle: opened.readBigInt64LE(0) };
}

/** Maps Windows NTSTATUS codes from `NtCreateFile` to standard POSIX errno names when known. */
export function ntStatusToErrnoCode(status: number): string | undefined {
  switch (status >>> 0) {
    case 0xc00000ba: // STATUS_FILE_IS_A_DIRECTORY
      return "EISDIR";
    case 0xc0000034: // STATUS_OBJECT_NAME_NOT_FOUND
    case 0xc000003a: // STATUS_OBJECT_PATH_NOT_FOUND
      return "ENOENT";
    case 0xc0000103: // STATUS_NOT_A_DIRECTORY
      return "ENOTDIR";
    case 0x8000002d: // STATUS_STOPPED_ON_SYMLINK
    case 0xc0000275: // STATUS_REPARSE_POINT_ENCOUNTERED
      return "ELOOP";
    case 0xc0000022: // STATUS_ACCESS_DENIED
      return "EACCES";
    default:
      return undefined;
  }
}

/**
 * Opens the entry `name` of the directory `root` is a handle on, by NtCreateFile relative to that handle, so no path is
 * looked up again and nothing put in the directory's place since reaches it; never through a reparse point (the entry
 * itself is opened, which a caller checks), a file made where there is none when `create` says so. Returns the handle.
 */
export function openUnderWindowsDirectory(
  root: bigint,
  name: string,
  options: { access: number; share: number; as: "directory" | "file" | "any"; create: boolean },
): bigint {
  const { status, handle } = openUnderWindowsDirectoryRaw(root, name, options);
  if (status !== 0) {
    if (handle !== 0n && handle !== INVALID_HANDLE_VALUE) windowsApi().kernel.CloseHandle(handle);
    const err = new Error(`NtCreateFile refused ${name}: 0x${(status >>> 0).toString(16)}`) as NodeJS.ErrnoException;
    const code = ntStatusToErrnoCode(status);
    if (code !== undefined) err.code = code;
    throw err;
  }
  return handle;
}

/**
 * An absolute Windows path as its root (`C:\`, or a share's `\\server\share\`) and the names below it,
 * a `\\?\` prefix taken off; null for any other form: a relative path, a device path (`\\.\`), or one
 * with a `/` anywhere, which Windows reads as a separator, so a root could hide names below it.
 */
function windowsPathParts(path: string): { root: string; names: string[] } | null {
  if (/[/\0]/.test(path)) return null;
  const plain = path.startsWith("\\\\?\\UNC\\") ? `\\\\${path.slice(8)}` : path.startsWith("\\\\?\\") ? path.slice(4) : path;
  const drive = /^([A-Za-z]:)\\(.*)$/s.exec(plain);
  // a server and a share are names, never `.` or `?` (the device and the long-path namespaces)
  const share = drive === null ? /^\\\\([^\\:*?"<>|.][^\\:*?"<>|]*)\\([^\\:*?"<>|]+)(?:\\(.*))?$/s.exec(plain) : null;
  const [root, rest] = drive !== null ? [`${drive[1]}\\`, drive[2]!] : share !== null ? [`\\\\${share[1]}\\${share[2]}\\`, share[3] ?? ""] : [null, ""];
  return root === null ? null : { root, names: rest.split("\\").filter((name) => name !== "") };
}

/** A 64-bit file index that names no one file: 0 (none kept) and all ones (none unique), MS-FSCC 2.1.9. */
const NO_FILE_INDEX = new Set([0n, 0xffff_ffff_ffff_ffffn]);

/** BY_HANDLE_FILE_INFORMATION: attributes, volume serial, link count, size, mtime, and file index of the handle itself. */
function handleInformation(handle: bigint): { attributes: number; device: string; links: number; identity: string | null; size: number; mtimeMs: number; mtimeNs: bigint } {
  const info = Buffer.alloc(52);
  if (windowsApi().kernel.GetFileInformationByHandle(handle, info) === 0) throw new Error("GetFileInformationByHandle failed");
  const filetime = info.readBigUInt64LE(20);
  const unixTicks = filetime > WINDOWS_EPOCH_TICKS ? filetime - WINDOWS_EPOCH_TICKS : 0n;
  const volumeSerial = info.readUInt32LE(28);
  const links = info.readUInt32LE(40);
  const index = (BigInt(info.readUInt32LE(44)) << 32n) | BigInt(info.readUInt32LE(48));
  const size = (info.readUInt32LE(32) * 2 ** 32) + info.readUInt32LE(36);
  // the volume's serial and the file index, as a bigint stat gives them (st_dev, st_ino); none when
  // the file system gives no index of its own
  return {
    attributes: info.readUInt32LE(0),
    device: String(volumeSerial),
    links,
    identity: NO_FILE_INDEX.has(index) ? null : `${volumeSerial}:${index}`,
    size,
    mtimeMs: Number(unixTicks / 10_000n),
    mtimeNs: unixTicks * 100n,
  };
}

/** FileIdInfo, the class GetFileInformationByHandleEx answers FILE_ID_INFO for. */
const FILE_ID_INFO_CLASS = 0x12;

/**
 * The handle's full identity (FILE_ID_INFO: the volume's 64-bit serial and the 128-bit file id, which
 * ReFS keeps where the 64-bit index cannot say), or null when the file system names the file by none.
 * A file system that answers no FileIdInfo at all (FAT32) is named by its 64-bit index instead, an
 * index that names no one file refused (handleInformation); a full id it marks unavailable is not.
 */
function fullIdentity(handle: bigint): string | null {
  const info = Buffer.alloc(24);
  if (windowsApi().kernel.GetFileInformationByHandleEx(handle, FILE_ID_INFO_CLASS, info, info.byteLength) === 0) {
    const legacy = handleInformation(handle).identity;
    return legacy === null ? null : `index:${legacy}`;
  }
  const id = info.subarray(8);
  if (id.every((byte) => byte === 0) || id.every((byte) => byte === 0xff)) return null;
  return `${info.readBigUInt64LE(0)}:${id.toString("hex")}`;
}

/**
 * Reads up to `length` bytes at `position` from a synchronous Windows file handle using OVERLAPPED.
 * Reading at or past EOF returns `0` (matching POSIX `pread` / `readSync`) when `ReadFile` fails
 * with `ERROR_HANDLE_EOF` (38); all other `ReadFile` failures still throw.
 */
export function readWindowsHandle(
  kernel: {
    ReadFile: (handle: bigint, buffer: Uint8Array, length: number, got: Uint8Array, overlapped: Uint8Array) => number;
    GetLastError: () => number;
  },
  handle: bigint,
  buffer: Buffer,
  offset: number,
  length: number,
  position: number,
): number {
  // OVERLAPPED { Internal, InternalHigh, Offset, OffsetHigh, hEvent }: a synchronous handle reads there and returns when done
  const overlapped = Buffer.alloc(32);
  overlapped.writeUInt32LE(position % 2 ** 32, 16);
  overlapped.writeUInt32LE(Math.floor(position / 2 ** 32), 20);
  const got = Buffer.alloc(4);
  if (kernel.ReadFile(handle, buffer.subarray(offset, offset + length), length, got, overlapped) === 0) {
    if (kernel.GetLastError() === ERROR_HANDLE_EOF) return 0;
    throw new Error("ReadFile failed");
  }
  return got.readUInt32LE(0);
}

/** Reads bytes from a raw detached Windows handle using kernel32 ReadFile. */
export function readWindowsRawHandle(handle: bigint, buffer: Buffer, offset: number, length: number, position: number): number {
  return readWindowsHandle(windowsApi().kernel, handle, buffer, offset, length, position);
}

/** Closes a raw detached Windows handle. */
export function closeWindowsHandle(handle: bigint): void {
  windowsApi().kernel.CloseHandle(handle);
}

/** Parses a buffer of packed Windows `FILE_NAMES_INFORMATION` records, skipping `.` and `..`. */
export function parseWindowsFileNamesInfo(buf: Buffer, byteLength: number): string[] {
  const names: string[] = [];
  let offset = 0;
  while (offset + 12 <= byteLength) {
    const nextOffset = buf.readUInt32LE(offset);
    const nameBytes = buf.readUInt32LE(offset + 8);
    if (nameBytes > 0 && offset + 12 + nameBytes <= byteLength) {
      const name = buf.toString("utf16le", offset + 12, offset + 12 + nameBytes);
      if (name !== "." && name !== "..") names.push(name);
    }
    if (nextOffset === 0 || offset + nextOffset > byteLength) break;
    offset += nextOffset;
  }
  return names;
}

export interface WindowsStatEntryCalls {
  openEntry(
    root: bigint,
    name: string,
    options: { access: number; share: number; as: "directory" | "file" | "any"; create: boolean },
  ): { status: number; handle: bigint };
  readInfo(handle: bigint): { attributes: number; device: string; links: number; identity: string | null; size: number; mtimeMs?: number; mtimeNs?: bigint };
  fileType(handle: bigint): number;
  close(handle: bigint): void;
}

/**
 * Metadata-only stat of `name` under a held Windows directory handle (`FILE_READ_ATTRIBUTES | SYNCHRONIZE`,
 * never `FILE_READ_DATA`, with `FILE_OPEN_REPARSE_POINT` and no directory/non-directory filter). Because no
 * data or delete access is requested, Windows does not check sharing modes, so exclusively locked files (such
 * as Ovis's state-folder lock files) can be inspected without `STATUS_SHARING_VIOLATION` (`0xc0000043`).
 * Returns `null` when the entry does not exist or is delete-pending; reparse points, directories, and
 * non-disk handles return `file: false`.
 */
export function statWindowsEntry(calls: WindowsStatEntryCalls, root: bigint, name: string): HeldStat | null {
  const checkedName = entryName(name);
  const { status, handle } = calls.openEntry(root, checkedName, {
    access: FILE_READ_ATTRIBUTES | SYNCHRONIZE,
    share: FILE_SHARE_ALL,
    as: "any",
    create: false,
  });
  if (status !== 0) {
    if (handle !== 0n && handle !== INVALID_HANDLE_VALUE) calls.close(handle);
    const ntstatus = status >>> 0;
    if (
      ntstatus === STATUS_OBJECT_NAME_NOT_FOUND ||
      ntstatus === STATUS_OBJECT_PATH_NOT_FOUND ||
      ntstatus === STATUS_DELETE_PENDING
    ) {
      return null;
    }
    throw new Error(`NtCreateFile refused ${checkedName}: 0x${ntstatus.toString(16)}`);
  }
  try {
    const { attributes, device, links, identity, size, mtimeMs = 0, mtimeNs = 0n } = calls.readInfo(handle);
    const isReparse = (attributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0;
    const isDir = (attributes & FILE_ATTRIBUTE_DIRECTORY) !== 0;
    const isDisk = calls.fileType(handle) === FILE_TYPE_DISK;
    const file = !isDir && !isReparse && isDisk;
    const directory = isDir && !isReparse;
    if (identity === null) {
      if (isReparse || (!isDir && !isDisk)) {
        return { identity: "", device, mountId: null, links, file: false, directory: false, size, mtimeMs, mtimeNs };
      }
      throw new Error("no file index");
    }
    return { identity, device, mountId: null, links, file, directory, size, mtimeMs, mtimeNs };
  } finally {
    calls.close(handle);
  }
}

/**
 * Resolves the Windows volume mount point for `finalPath` via `GetVolumePathNameW` and combines it
 * with the handle's volume serial (`device`) into a normalized lowercase `mountId`. Returns `null`
 * if `finalPath` is unavailable or `GetVolumePathNameW` fails (callers fail closed).
 */
export function windowsMountIdForPath(
  kernel: { GetVolumePathNameW: (fileName: Uint8Array, volumePathName: Uint8Array, bufferLength: number) => number },
  device: string,
  finalPath: string | null,
): string | null {
  if (finalPath === null || finalPath.length === 0) return null;
  const queryPath = finalPath.length >= 248 && !finalPath.startsWith("\\\\?\\")
    ? (finalPath.startsWith("\\\\") ? `\\\\?\\UNC\\${finalPath.slice(2)}` : `\\\\?\\${finalPath}`)
    : finalPath;
  const input = Buffer.from(`${queryPath}\0`, "utf16le");
  const out = Buffer.alloc(FINAL_PATH_UNITS * 2);
  if (kernel.GetVolumePathNameW(input, out, FINAL_PATH_UNITS) === 0) return null;
  let units = 0;
  while (units < FINAL_PATH_UNITS && out.readUInt16LE(units * 2) !== 0) {
    units += 1;
  }
  if (units === 0) return null;
  const raw = out.toString("utf16le", 0, units * 2);
  const normalized = raw.startsWith("\\\\?\\UNC\\")
    ? `\\\\${raw.slice(8)}`
    : raw.startsWith("\\\\?\\")
      ? raw.slice(4)
      : raw;
  if (normalized.length === 0) return null;
  return `${device}:${normalized.toLowerCase()}`;
}

/**
 * Windows: a handle opened on the link itself (FILE_FLAG_OPEN_REPARSE_POINT, FILE_OPEN_REPARSE_POINT),
 * refused when it is one (a junction, a symbolic link, any reparse point); an entry is opened by
 * NtCreateFile relative to the held directory's handle, and the handle is named by GetFinalPathNameByHandleW.
 */
class WindowsHeld implements Held {
  private closed = false;
  private constructor(private readonly handle: bigint) {}

  /** `handle`, held only when it is what was asked for and no reparse point; closed otherwise. */
  private static checked(handle: bigint, as: "directory" | "file"): WindowsHeld {
    const held = new WindowsHeld(handle);
    try {
      const { attributes } = handleInformation(handle);
      if ((attributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0) {
        throw Object.assign(new Error("not a plain entry"), { code: "ELOOP" });
      }
      const directory = (attributes & FILE_ATTRIBUTE_DIRECTORY) !== 0;
      if (directory !== (as === "directory")) {
        throw Object.assign(new Error("not a plain entry"), { code: directory ? "EISDIR" : "ENOTDIR" });
      }
      return held;
    } catch (error) { held.close(); throw error; }
  }

  static directory(path: string): WindowsHeld {
    const handle = windowsApi().kernel.CreateFileW(Buffer.from(`${path}\0`, "utf16le"), FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
      FILE_SHARE_ALL, null, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, null);
    if (handle === INVALID_HANDLE_VALUE || handle === 0n) throw new Error(`CreateFileW refused ${path}`);
    return WindowsHeld.checked(handle, "directory");
  }

  stat(): HeldStat {
    const { attributes, device, links, identity, size, mtimeMs, mtimeNs } = handleInformation(this.handle);
    // an index that names no one file proves no identity: refused, as every caller compares it
    if (identity === null) throw new Error("no file index");
    const isReparse = (attributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0;
    const isDir = (attributes & FILE_ATTRIBUTE_DIRECTORY) !== 0;
    const file = !isDir && !isReparse && windowsApi().kernel.GetFileType(this.handle) === FILE_TYPE_DISK;
    const directory = isDir && !isReparse;
    const mountId = windowsMountIdForPath(windowsApi().kernel, device, this.path());
    return { identity, device, mountId, links, file, directory, size, mtimeMs, mtimeNs };
  }

  statEntry(name: string): HeldStat | null {
    return statWindowsEntry(
      {
        openEntry: openUnderWindowsDirectoryRaw,
        readInfo: handleInformation,
        fileType: (handle) => windowsApi().kernel.GetFileType(handle),
        close: (handle) => { windowsApi().kernel.CloseHandle(handle); },
      },
      this.handle,
      name,
    );
  }

  listEntries(): string[] {
    const names: string[] = [];
    const ioStatus = Buffer.alloc(16);
    const buffer = Buffer.alloc(64 * 1024);
    let restart = 1;
    for (;;) {
      const result = windowsApi().ntdll.NtQueryDirectoryFile(
        this.handle, 0n, null, null, ioStatus, buffer, buffer.byteLength,
        FILE_NAMES_INFORMATION_CLASS, 0, null, restart,
      );
      restart = 0;
      const ntstatus = result >>> 0;
      if (ntstatus === STATUS_NO_MORE_FILES || ntstatus === STATUS_NO_SUCH_FILE) break;
      if (ntstatus !== 0 && ntstatus !== STATUS_BUFFER_OVERFLOW) {
        throw new Error(`NtQueryDirectoryFile failed: 0x${ntstatus.toString(16)}`);
      }
      const bytesWritten = Number(ioStatus.readBigUInt64LE(8));
      if (bytesWritten === 0) break;
      names.push(...parseWindowsFileNamesInfo(buffer, Math.min(bytesWritten, buffer.byteLength)));
    }
    return names;
  }

  path(): string | null {
    const answer = Buffer.alloc(FINAL_PATH_UNITS * 2);
    // FILE_NAME_NORMALIZED | VOLUME_NAME_DOS: \\?\C:\... or \\?\UNC\server\share\...
    const units = windowsApi().kernel.GetFinalPathNameByHandleW(this.handle, answer, FINAL_PATH_UNITS, 0);
    if (units === 0 || units >= FINAL_PATH_UNITS) return null;
    const named = answer.toString("utf16le", 0, units * 2);
    if (named.startsWith("\\\\?\\UNC\\")) return `\\\\${named.slice(8)}`;
    return named.startsWith("\\\\?\\") ? named.slice(4) : named;
  }

  /**
   * Windows names one directory several ways (a short 8.3 name, another letter case), so the path is
   * walked rather than compared: from its root, each name opened through the directory before it and
   * refused as a reparse point (a junction, a symbolic link, a mount point), down to the very object
   * held (its full identity, fullIdentity). The system resolves each name as any open would, in that
   * directory's own case rules, and no spelling can stand in for another directory. The root itself
   * must be one: a drive that names a folder elsewhere (subst, a mapped share) is refused.
   */
  isAt(path: string): boolean {
    const parts = windowsPathParts(path);
    if (parts === null) return false;
    const walked: WindowsHeld[] = [];
    try {
      let at = WindowsHeld.directory(parts.root);
      walked.push(at);
      // drive letters, servers and shares are named regardless of case
      if (at.path()?.toUpperCase() !== parts.root.toUpperCase()) return false;
      for (const name of parts.names) { at = at.open(name, "directory"); walked.push(at); }
      const [reached, held] = [fullIdentity(at.handle), fullIdentity(this.handle)];
      return reached !== null && reached === held;
    } catch { return false; } finally { for (const entry of walked) entry.close(); }
  }

  open(name: string, as: "directory" | "file", _walkDir?: boolean): WindowsHeld {
    const directory = as === "directory";
    const handle = openUnderWindowsDirectory(this.handle, name, {
      access: (directory ? FILE_LIST_DIRECTORY | FILE_TRAVERSE : FILE_READ_DATA) | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
      share: FILE_SHARE_ALL, as, create: false,
    });
    return WindowsHeld.checked(handle, as);
  }

  read(buffer: Buffer, offset: number, length: number, position: number): number {
    return readWindowsHandle(windowsApi().kernel, this.handle, buffer, offset, length, position);
  }

  detachHandle(): DetachedHandle {
    if (this.closed) throw new Error("handle already closed or detached");
    this.closed = true;
    return { kind: "windows", handle: this.handle };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    windowsApi().kernel.CloseHandle(this.handle);
  }
}
