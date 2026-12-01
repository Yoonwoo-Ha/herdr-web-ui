/** Bounded, read-only Restart Manager queries shared by the Windows transcript resolvers. */
import { join } from "node:path";
import { dlopen, FFIType, ptr } from "bun:ffi";

const RM_PROCESS_INFO_SIZE = 668; // RM_UNIQUE_PROCESS(12) + 256 WCHAR + 64 WCHAR + 4 x 4-byte fields
const MAX_WINDOWS_CANDIDATES = 4096;
const MAX_WINDOWS_HOLDERS = 4096;

const openRestartManager = () => dlopen(join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32", "rstrtmgr.dll"), {
  RmStartSession: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.u32 },
  RmRegisterResources: { args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.u32 },
  RmGetList: { args: [FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
  RmEndSession: { args: [FFIType.u32], returns: FFIType.u32 },
});

let native: ReturnType<typeof openRestartManager> | undefined;

export type RestartManagerApi = {
  symbols: {
    RmStartSession: (pSessionHandle: Buffer, dwSessionFlags: number, strSessionKey: Buffer) => number;
    RmRegisterResources: (dwSessionHandle: number, nFiles: number, rgsFilenames: Buffer, nApplications: number, rgApplications: unknown, nServices: number, rgsServiceNames: unknown) => number;
    RmGetList: (dwSessionHandle: number, pnProcInfoNeeded: Buffer, pnProcInfo: Buffer, rgAffectedApps: Buffer | null, lpdwRebootReasons: Buffer) => number;
    RmEndSession: (dwSessionHandle: number) => number;
  };
};

/**
 * Every process the Restart Manager names for this file; empty when the file is not held, null when
 * the query failed (a failed query proves nothing about who holds the file).
 */
export function windowsHolders(path: string, api?: RestartManagerApi): number[] | null {
  return windowsFileUsers([path], api)?.map(({ pid }) => pid) ?? null;
}

/** RM reports the union of the holders, each with its kernel creation FILETIME, not a file-to-pid map. */
export function windowsFileUsers(paths: readonly string[], api?: RestartManagerApi): { pid: number; started: bigint }[] | null {
  if (!paths.length) return [];
  if (paths.length > MAX_WINDOWS_CANDIDATES) return null;
  const restartManager = api ?? (native ??= openRestartManager());
  const session = Buffer.alloc(4);
  // CCH_RM_SESSION_KEY (32) + NUL, in WCHARs = 66 bytes.
  if (restartManager.symbols.RmStartSession(session, 0, Buffer.alloc(68)) !== 0) return null;
  const handle = session.readUInt32LE(0);
  try {
    // Keep the UTF-16 names alive in the same allocation as their pointer array (Windows x64).
    let at = 8 * paths.length;
    const files = Buffer.alloc(at + paths.reduce((bytes, path) => bytes + 2 * (path.length + 1), 0));
    for (const [index, path] of paths.entries()) {
      files.writeBigUInt64LE(BigInt(ptr(files.subarray(at))), 8 * index);
      at += files.write(`${path}\0`, at, "utf16le");
    }
    if (restartManager.symbols.RmRegisterResources(handle, paths.length, files, 0, null, 0, null) !== 0) return null;
    const needed = Buffer.alloc(4), count = Buffer.alloc(4), reasons = Buffer.alloc(4);
    let status = restartManager.symbols.RmGetList(handle, needed, count, null, reasons);
    let list: Buffer | null = null;
    let allocatedSlots = 0;
    for (let retry = 0; retry < 4 && status === 234; retry += 1) {
      const total = needed.readUInt32LE(0);
      if (total === 0 || total > MAX_WINDOWS_HOLDERS) return null;
      list = Buffer.alloc(RM_PROCESS_INFO_SIZE * total);
      allocatedSlots = total;
      count.writeUInt32LE(total, 0);
      status = restartManager.symbols.RmGetList(handle, needed, count, list, reasons);
    }
    if (status !== 0) return null;
    // a complete answer to the first call: nothing holds the file
    if (!list) return [];
    const returnedCount = count.readUInt32LE(0);
    if (returnedCount > allocatedSlots) return null;
    const owners = [];
    for (let index = 0; index < returnedCount; index += 1) {
      const offset = RM_PROCESS_INFO_SIZE * index;
      owners.push({ pid: list.readUInt32LE(offset), started: list.readBigUInt64LE(offset + 4) });
    }
    return owners;
  } finally { restartManager.symbols.RmEndSession(handle); }
}
