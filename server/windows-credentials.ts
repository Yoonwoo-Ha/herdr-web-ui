/**
 * A generic credential in the signed-in user's Windows Credential Manager, read with CredReadW
 * through bun:ffi. go-keyring (Antigravity's agy) names one `<service>:<account>` and stores the
 * secret's UTF-8 bytes as its blob.
 */
import { dlopen, FFIType, read, toArrayBuffer, type Pointer } from "bun:ffi";
import { join } from "node:path";

const CRED_TYPE_GENERIC = 1;
// CREDENTIALW on 64-bit Windows: Flags, Type, TargetName, Comment, LastWritten, then CredentialBlobSize
// at 32 and, after 4 bytes of padding, the CredentialBlob pointer at 40.
const BLOB_SIZE_OFFSET = 32;
const BLOB_OFFSET = 40;

const openAdvapi = () => dlopen(join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32", "advapi32.dll"), {
  CredReadW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
  CredFree: { args: [FFIType.ptr], returns: FFIType.void },
}).symbols;

let advapi: ReturnType<typeof openAdvapi> | undefined;

/** The credential's blob as UTF-8, or null when there is none (or it is larger than `maxBytes`). */
export function readWindowsCredential(target: string, maxBytes: number): string | null {
  const api = advapi ??= openAdvapi();
  const out = new BigUint64Array(1);
  if (!api.CredReadW(Buffer.from(`${target}\0`, "utf16le"), CRED_TYPE_GENERIC, 0, out)) return null;
  const credential = Number(out[0]) as Pointer;
  try {
    const size = read.u32(credential, BLOB_SIZE_OFFSET);
    if (size > maxBytes) return null;
    const blob = read.ptr(credential, BLOB_OFFSET) as Pointer;
    // decoded before CredFree releases the memory the view points at
    return size === 0 || !blob ? "" : Buffer.from(toArrayBuffer(blob, 0, size)).toString("utf8");
  } finally {
    api.CredFree(credential);
  }
}
