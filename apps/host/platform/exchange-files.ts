import { dlopen, FFIType } from "bun:ffi";

const { ptr, i32, u32 } = FFIType;

function loadExchange() {
  if (process.platform === "darwin") {
    const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
      renamex_np: { args: [ptr, ptr, u32], returns: i32 },
    });
    const RENAME_SWAP = 2;
    return (left: Buffer, right: Buffer) => symbols.renamex_np(left, right, RENAME_SWAP);
  }
  if (process.platform !== "linux") throw new Error("File exchange is unavailable");
  const open = (name: string) => dlopen(name, {
    renameat2: { args: [i32, ptr, i32, ptr, u32], returns: i32 },
  }).symbols;
  let symbols: ReturnType<typeof open>;
  try { symbols = open("libc.so.6"); }
  catch { symbols = open("libc.so"); } // musl
  const AT_FDCWD = -100, RENAME_EXCHANGE = 2;
  return (left: Buffer, right: Buffer) => symbols.renameat2(AT_FDCWD, left, AT_FDCWD, right, RENAME_EXCHANGE);
}

let exchange: ReturnType<typeof loadExchange> | undefined;

/** Atomically swap two directory entries, or throw without replacing either one. */
export function exchangeFiles(left: string, right: string): void {
  exchange ??= loadExchange();
  if (exchange(Buffer.from(left + "\0"), Buffer.from(right + "\0")) !== 0) throw new Error("Could not exchange files");
}
