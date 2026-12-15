/**
 * Handle-based Windows owner and DACL verification for private loopback discovery files
 * (such as pi's `<agentDir>/herdr-web-ui-ask/<pid>.sock`). Mirrors the trust rule in
 * `apps/host/services/machines/remote-host.ts`: both the directory and the file must be
 * real non-reparse entries owned by the current user, SYSTEM (`S-1-5-18`), or
 * Administrators (`S-1-5-32-544`), with no allow ACE granting access to any other SID.
 */
import { CString, dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { openUnderWindowsDirectory } from "./held-open.ts";

const SYSTEM_SID = "S-1-5-18";
const ADMINISTRATORS_SID = "S-1-5-32-544";

const FILE_LIST_DIRECTORY = 0x1;
const FILE_READ_DATA = 0x1;
const FILE_TRAVERSE = 0x20;
const FILE_READ_ATTRIBUTES = 0x80;
const READ_CONTROL = 0x0002_0000;
const SYNCHRONIZE = 0x0010_0000;
const FILE_SHARE_ALL = 0x7;
const OPEN_EXISTING = 3;
const FILE_FLAG_BACKUP_SEMANTICS = 0x0200_0000;
const FILE_FLAG_OPEN_REPARSE_POINT = 0x0020_0000;
const FILE_ATTRIBUTE_DIRECTORY = 0x10;
const FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
const FILE_TYPE_DISK = 1;
const INVALID_HANDLE_VALUE = -1n;

const TOKEN_QUERY = 0x0008;
const TOKEN_USER = 1;
const SE_FILE_OBJECT = 1;
const OWNER_AND_DACL = 0x1 | 0x4;
const ACCESS_ALLOWED_ACE_TYPE = 0;
const ACCESS_DENIED_ACE_TYPE = 1;

const system32 = (): string => join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32");

const openKernel = () => dlopen(join(system32(), "kernel32.dll"), {
  GetCurrentProcess: { args: [], returns: FFIType.i64 },
  CreateFileW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.i64 },
  GetFileInformationByHandle: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
  GetFileType: { args: [FFIType.i64], returns: FFIType.u32 },
  ReadFile: { args: [FFIType.i64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
  LocalFree: { args: [FFIType.ptr], returns: FFIType.ptr },
}).symbols;

const openAdvapi = () => dlopen(join(system32(), "advapi32.dll"), {
  OpenProcessToken: { args: [FFIType.i64, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
  GetTokenInformation: { args: [FFIType.i64, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
  GetSecurityInfo: { args: [FFIType.i64, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
  ConvertSidToStringSidA: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  GetAce: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
}).symbols;

let api: { kernel: ReturnType<typeof openKernel>; advapi: ReturnType<typeof openAdvapi> } | undefined;
const winApi = () => api ??= { kernel: openKernel(), advapi: openAdvapi() };

let cachedUserSid: string | undefined;

/** Holds a Buffer reference live past an FFI call that reads its raw pointer. */
const keepAlive = (_buffer: Uint8Array): void => {};

function sidToString(psid: number): string | null {
  if (psid === 0) return null;
  const out = new BigUint64Array(1);
  if (winApi().advapi.ConvertSidToStringSidA(psid as Pointer, ptr(out)) === 0) return null;
  const strPtr = Number(out[0]);
  if (strPtr === 0) return null;
  try {
    return new CString(strPtr as Pointer).toString();
  } finally {
    winApi().kernel.LocalFree(strPtr as Pointer);
  }
}

function currentWindowsUserSid(): string | null {
  if (cachedUserSid !== undefined) return cachedUserSid;
  if (process.platform !== "win32") return null;
  const { kernel, advapi } = winApi();
  const tokenBuf = new BigInt64Array(1);
  if (advapi.OpenProcessToken(kernel.GetCurrentProcess(), TOKEN_QUERY, ptr(tokenBuf)) === 0) {
    return null;
  }
  const token = tokenBuf[0]!;
  try {
    const retLen = new Uint32Array(1);
    const info = Buffer.alloc(256);
    if (advapi.GetTokenInformation(token, TOKEN_USER, ptr(info), info.byteLength, ptr(retLen)) === 0) {
      return null;
    }
    const sid = sidToString(Number(info.readBigUInt64LE(0)));
    keepAlive(info);
    if (sid !== null) cachedUserSid = sid;
    return sid;
  } finally {
    kernel.CloseHandle(token);
  }
}

function allowedWindowsSids(): ReadonlySet<string> | null {
  const userSid = currentWindowsUserSid();
  return userSid === null ? null : new Set([userSid, SYSTEM_SID, ADMINISTRATORS_SID]);
}

function handleHasOwnerOnlyAcl(handle: bigint, allowed: ReadonlySet<string>): boolean {
  const { kernel, advapi } = winApi();
  const pOwner = new BigUint64Array(1);
  const pDacl = new BigUint64Array(1);
  const pSd = new BigUint64Array(1);
  const rc = advapi.GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_AND_DACL, ptr(pOwner), null, ptr(pDacl), null, ptr(pSd));
  const sdPtr = Number(pSd[0]);
  try {
    if (rc !== 0 || sdPtr === 0) return false;
    const ownerSid = sidToString(Number(pOwner[0]));
    if (ownerSid === null || !allowed.has(ownerSid)) return false;
    const daclPtr = Number(pDacl[0]);
    if (daclPtr === 0) return false; // NULL DACL grants access to everyone
    const aclHeader = new DataView(toArrayBuffer(daclPtr as Pointer, 0, 8));
    const aceCount = aclHeader.getUint16(4, true);
    if (aceCount === 0) return false;
    const pAceBuf = new BigUint64Array(1);
    for (let i = 0; i < aceCount; i++) {
      if (advapi.GetAce(daclPtr as Pointer, i, ptr(pAceBuf)) === 0) return false;
      const acePtr = Number(pAceBuf[0]);
      if (acePtr === 0) return false;
      const aceHeader = new DataView(toArrayBuffer(acePtr as Pointer, 0, 8));
      const aceType = aceHeader.getUint8(0);
      const mask = aceHeader.getUint32(4, true);
      if (aceType === ACCESS_DENIED_ACE_TYPE) continue;
      if (aceType !== ACCESS_ALLOWED_ACE_TYPE) return false;
      if (mask === 0) continue;
      const aceSid = sidToString(acePtr + 8);
      if (aceSid === null || !allowed.has(aceSid)) return false;
    }
    return true;
  } finally {
    if (sdPtr !== 0) kernel.LocalFree(sdPtr as Pointer);
  }
}

function handleAttributesAndSize(handle: bigint): { attributes: number; size: number } | null {
  const info = Buffer.alloc(52);
  if (winApi().kernel.GetFileInformationByHandle(handle, ptr(info)) === 0) return null;
  const size = (info.readUInt32LE(32) * 2 ** 32) + info.readUInt32LE(36);
  return { attributes: info.readUInt32LE(0), size };
}

/**
 * Opens `dirname(filePath)` and `basename(filePath)` relative to that directory handle without
 * following reparse points, verifies both carry an owner-only Windows DACL (current user,
 * SYSTEM, or Administrators), and returns the file bytes (up to `maxBytes`), or null.
 */
export function readWindowsOwnerOnlyFile(filePath: string, maxBytes: number): Buffer | null {
  if (process.platform !== "win32") return null;
  const allowed = allowedWindowsSids();
  if (allowed === null) return null;
  const { kernel } = winApi();
  const dirPathUtf16 = Buffer.from(`${dirname(filePath)}\0`, "utf16le");
  const dirHandle = kernel.CreateFileW(
    ptr(dirPathUtf16),
    FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | READ_CONTROL | SYNCHRONIZE,
    FILE_SHARE_ALL,
    null,
    OPEN_EXISTING,
    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
    null,
  );
  keepAlive(dirPathUtf16);
  if (dirHandle === INVALID_HANDLE_VALUE || dirHandle === 0n) return null;
  let fileHandle = 0n;
  try {
    const dirInfo = handleAttributesAndSize(dirHandle);
    if (dirInfo === null || (dirInfo.attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) !== FILE_ATTRIBUTE_DIRECTORY) {
      return null;
    }
    if (!handleHasOwnerOnlyAcl(dirHandle, allowed)) return null;
    try {
      fileHandle = openUnderWindowsDirectory(dirHandle, basename(filePath), {
        access: FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL | SYNCHRONIZE,
        share: FILE_SHARE_ALL,
        as: "file",
        create: false,
      });
    } catch {
      return null;
    }
    const fileInfo = handleAttributesAndSize(fileHandle);
    if (
      fileInfo === null
      || (fileInfo.attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) !== 0
      || kernel.GetFileType(fileHandle) !== FILE_TYPE_DISK
      || fileInfo.size <= 0
      || fileInfo.size > maxBytes
    ) {
      return null;
    }
    if (!handleHasOwnerOnlyAcl(fileHandle, allowed)) return null;
    const buffer = Buffer.alloc(fileInfo.size);
    let offset = 0;
    const got = Buffer.alloc(4);
    const overlapped = Buffer.alloc(32);
    while (offset < buffer.length) {
      overlapped.fill(0);
      overlapped.writeUInt32LE(offset % 2 ** 32, 16);
      overlapped.writeUInt32LE(Math.floor(offset / 2 ** 32), 20);
      const view = buffer.subarray(offset);
      const ok = kernel.ReadFile(fileHandle, ptr(view), view.length, ptr(got), ptr(overlapped));
      keepAlive(view);
      if (ok === 0) {
        return null;
      }
      const bytesRead = got.readUInt32LE(0);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return offset === fileInfo.size ? buffer : null;
  } finally {
    if (fileHandle !== 0n && fileHandle !== INVALID_HANDLE_VALUE) kernel.CloseHandle(fileHandle);
    kernel.CloseHandle(dirHandle);
  }
}

/** Sets a protected owner-only DACL (current user, SYSTEM, Administrators) on a Windows path. */
export function lockWindowsOwnerOnlyAcl(targetPath: string, as: "directory" | "file"): boolean {
  if (process.platform !== "win32") return true;
  const userSid = currentWindowsUserSid();
  if (userSid === null) return false;
  const perm = as === "directory" ? "(OI)(CI)F" : "F";
  const result = spawnSync(
    join(system32(), "icacls.exe"),
    [targetPath, "/inheritance:r", "/grant:r", `*${userSid}:${perm}`, `*${SYSTEM_SID}:${perm}`, `*${ADMINISTRATORS_SID}:${perm}`],
    { windowsHide: true, timeout: 5_000, stdio: "ignore" },
  );
  return result.status === 0;
}
