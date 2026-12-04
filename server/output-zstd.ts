import { constants, createZstdCompress, type ZstdCompress } from "node:zlib";

/** zstd's own level 3: seq 1 200000 went 21x smaller in 40 KiB frames, where level 1 managed 4.6x and deflate 3.6x */
const LEVEL = 3;
/** a 1 MiB window compressed as well as the default 2 MiB on terminal output, for half the memory per stream */
const WINDOW_LOG = 20;
const OUT_BYTES = 64 * 1024;

interface Engine {
  _handle: { writeSync(flush: number, input: Uint8Array, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): void };
  _writeState: Uint32Array;
}

/**
 * One attachment stream's zstd context (shared/terminal-zstd.ts has the app's end). Each frame is flushed, so it decodes
 * on arrival and later frames still refer back to it. node:zlib has no synchronous call that keeps a context between
 * frames (its sync path closes the engine after one chunk), and an asynchronous one would let a later frame (an exit, a
 * geometry) overtake the output it follows: the engine's own handle is written synchronously instead
 * (shared/terminal-zstd.test.ts fails if a Bun upgrade moves it).
 */
export class OutputZstd {
  private readonly engine: ZstdCompress;
  private readonly out = Buffer.allocUnsafe(OUT_BYTES);

  constructor() {
    this.engine = createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: LEVEL, [constants.ZSTD_c_windowLog]: WINDOW_LOG } });
  }

  compressBase64(text: string): string {
    const { _handle: handle, _writeState: state } = this.engine as unknown as Engine;
    const input = Buffer.from(text);
    const parts: Buffer[] = [];
    let offset = 0;
    let left = input.length;
    for (;;) {
      handle.writeSync(constants.ZSTD_e_flush, input, offset, left, this.out, 0, OUT_BYTES);
      const [outLeft, inLeft] = state;
      if (outLeft! < OUT_BYTES) parts.push(Buffer.from(this.out.subarray(0, OUT_BYTES - outLeft!)));
      offset += left - inLeft!;
      left = inLeft!;
      if (outLeft !== 0 && left === 0) break;
    }
    return (parts.length === 1 ? parts[0]! : Buffer.concat(parts)).toString("base64");
  }

  close(): void {
    this.engine.close();
  }
}
