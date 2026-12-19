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
 * fzstd 0.1.1 buffers the opening push of a stream until it receives at least 18 bytes (the maximum zstd frame header
 * size). Bun 1.5's Zig zstd can emit a 17-byte opening frame for a single-byte run (e.g. "=".repeat(256)), which would
 * decode to 0 bytes on arrival and disconnect existing clients. Keep an opening frame shorter than this plain and reset
 * the compressor so the next qualifying frame still opens a valid stream.
 */
const FZSTD_MIN_FIRST_BYTES = 18;

/**
 * One attachment stream's zstd context (packages/protocol/terminal-zstd.ts has the app's end). Each frame is flushed, so it decodes
 * on arrival and later frames still refer back to it. node:zlib has no synchronous call that keeps a context between
 * frames (its sync path closes the engine after one chunk), and an asynchronous one would let a later frame (an exit, a
 * geometry) overtake the output it follows: the engine's own handle is written synchronously instead
 * (packages/protocol/terminal-zstd.test.ts fails if a Bun upgrade moves it).
 */
export class OutputZstd {
  private engine: ZstdCompress;
  private started = false;
  private readonly out = Buffer.allocUnsafe(OUT_BYTES);

  constructor() {
    this.engine = this.openEngine();
  }

  private openEngine(): ZstdCompress {
    return createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: LEVEL, [constants.ZSTD_c_windowLog]: WINDOW_LOG } });
  }

  compressBase64(text: string): string | undefined {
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
    const wire = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
    if (!this.started && wire.length < FZSTD_MIN_FIRST_BYTES) {
      this.engine.close();
      this.engine = this.openEngine();
      return undefined;
    }
    this.started = true;
    return wire.toString("base64");
  }

  close(): void {
    this.engine.close();
  }
}
