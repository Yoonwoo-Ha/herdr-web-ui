/**
 * The system's C library through bun:ffi, for the terminal calls Bun has no API for.
 */
import { dlopen, FFIType, type FFIFunction, type Library } from "bun:ffi";

/** The C library's file names, in the order tried: glibc then musl on Linux, libSystem on macOS; none elsewhere. */
function libcNames(platform: NodeJS.Platform, arch: string): readonly string[] {
  if (platform === "linux") return ["libc.so.6", `libc.musl-${arch === "arm64" ? "aarch64" : "x86_64"}.so.1`];
  return platform === "darwin" ? ["libSystem.B.dylib"] : [];
}

/** `symbols` from the first C library of this system that opens, or null where none does (Windows, an unknown system). */
function openLibc<Fns extends Record<string, FFIFunction>>(symbols: Fns): Library<Fns> | null {
  for (const library of libcNames(process.platform, process.arch)) {
    try {
      return dlopen(library, symbols);
    } catch { /* not this system's C library: the next one */ }
  }
  return null;
}

let flush: (() => boolean) | null = null;

/**
 * Discards what the terminal on stdin holds unread, with the system's own tcflush: a line typed and not sent sits in
 * the terminal, not in this process, so nothing here can see or drop it otherwise. False where that cannot be done
 * (Windows, a system whose C library is not found, an input that is no terminal).
 */
export function discardTyped(): boolean {
  try {
    if (flush === null) {
      // TCIFLUSH, the input queue: 0 on Linux, 1 on macOS
      const queue = process.platform === "darwin" ? 1 : 0;
      const libc = openLibc({ tcflush: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
      flush = libc === null ? () => false : () => libc.symbols.tcflush(0, queue) === 0;
    }
    return flush();
  } catch { return false; }
}
