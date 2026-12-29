import { constants, createZstdCompress } from "node:zlib";

/** What node:zlib keeps for itself. By its own calls a stream ends with every part, or a part is ready only after the word that follows it. */
interface Engine {
  _handle: { writeSync(flush: number, from: Uint8Array, at: number, bytes: number, into: Uint8Array, start: number, room: number): void };
  _writeState: Uint32Array;
  close(): void;
}

/** 128 KiB: what a terminal prints gets no smaller with more, and fzstd moves so much with every part. */
const WINDOW = 17;
const ROOM = 64 * 1024;
/** fzstd reads nothing before it has the 18 bytes that a stream's head may take, and the first part may be one letter: blocks with nothing in them. */
const FILL = Buffer.alloc(18);

/** What a terminal prints as one zstd stream: a part is whole when it is there, and says what came before it only by where that was. */
export class Packer {
  readonly #engine = createZstdCompress({ params: { [constants.ZSTD_c_windowLog]: WINDOW } }) as unknown as Engine;
  readonly #room = Buffer.allocUnsafe(ROOM);
  #begun = false;

  pack(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    if (bytes.length === 0) return new Uint8Array(0);
    const { _handle: handle, _writeState: left } = this.#engine, parts: Uint8Array<ArrayBuffer>[] = [];
    for (let at = 0, full = false; full || at < bytes.length;) {
      handle.writeSync(constants.ZSTD_e_flush, bytes, at, bytes.length - at, this.#room, 0, ROOM);
      const [room, more] = left as unknown as [number, number];
      parts.push(Uint8Array.from(this.#room.subarray(0, ROOM - room)));
      at = bytes.length - more;
      full = room === 0;
    }
    if (!this.#begun) parts.push(FILL);
    this.#begun = true;
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  }

  close(): void { this.#engine.close(); }
}
