import { expect, test } from "bun:test";
import { join } from "node:path";
import { readWindowsCredential } from "./windows-credentials.ts";

test.skipIf(process.platform !== "win32")("reads a generic credential as go-keyring writes it", async () => {
  const { dlopen, FFIType, ptr } = await import("bun:ffi");
  const { symbols } = dlopen(join(process.env["SystemRoot"] || "C:\\Windows", "System32", "advapi32.dll"), {
    CredWriteW: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    CredDeleteW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
  });
  const target = `ovis-test:${process.pid}-${Date.now()}`;
  const name = Buffer.from(`${target}\0`, "utf16le");
  const user = Buffer.from("antigravity\0", "utf16le");
  const secret = Buffer.from(JSON.stringify({ token: { access_token: "ya29-é" } }), "utf8");
  const credential = Buffer.alloc(80); // CREDENTIALW on 64-bit Windows
  credential.writeUInt32LE(1, 4); // CRED_TYPE_GENERIC
  credential.writeBigUInt64LE(BigInt(ptr(name)), 8);
  credential.writeUInt32LE(secret.length, 32);
  credential.writeBigUInt64LE(BigInt(ptr(secret)), 40);
  credential.writeUInt32LE(1, 48); // CRED_PERSIST_SESSION: gone at sign-out even if the delete below fails
  credential.writeBigUInt64LE(BigInt(ptr(user)), 72);
  expect(symbols.CredWriteW(credential, 0)).not.toBe(0);
  try {
    expect(readWindowsCredential(target, 1024)).toBe(secret.toString("utf8"));
    expect(readWindowsCredential(target, secret.length - 1)).toBeNull();
    expect(readWindowsCredential(`${target}-missing`, 1024)).toBeNull();
  } finally {
    symbols.CredDeleteW(name, 1, 0);
  }
});
