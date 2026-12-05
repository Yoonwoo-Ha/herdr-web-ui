import { Decompress } from "fzstd";

/**
 * Terminal output compressed on its way to the app (docs/terminal-flow-control.md). An app offers it on each `attach`
 * as `compress: "zstd"`; a server that knows the offer keeps one zstd stream per attachment stream (`flow.stream_id`)
 * and sends a frame of at least TERMINAL_ZSTD_MIN_BYTES as `zstd`, its bytes as base64 with an empty `data`, flushed so
 * it decodes on its own arrival. An older server ignores the offer and an older app never makes it: both keep `data`.
 */
export const TERMINAL_ZSTD = "zstd";

/**
 * Output shorter than this goes as plain text: typing echo stays the frame it always was, with nothing to compress or
 * decode on its way, and keystroke-sized frames never get a compressed size of their own.
 */
export const TERMINAL_ZSTD_MIN_BYTES = 256;

export function offersZstd(compress: unknown): boolean {
  return compress === TERMINAL_ZSTD;
}

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Whether a frame's `zstd` starts a stream (a zstd frame header): the first compressed frame of every stream does. */
export function opensZstdStream(base64: string): boolean {
  const bytes = bytesOf(base64.slice(0, 8));
  return bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;
}

/**
 * The app's end of one attachment stream: each call takes the next frame's `zstd` in the order the frames came, with
 * the payload bytes its `flow.offset` advanced by, and returns its text whole, synchronously, so the frames after it
 * (an exit, a geometry) keep their order. Throws when the frame does not decode to exactly that many bytes. zstd cannot
 * tell another stream's bytes from its own, so a new `stream_id` needs a new call.
 */
export function zstdStream(): (base64: string, bytes: number) => string {
  // a U+FEFF that starts a frame is the terminal's own character, not a byte order mark
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let parts: Uint8Array[] = [];
  const stream = new Decompress((chunk) => { parts.push(chunk); });
  return (base64, bytes) => {
    parts = [];
    stream.push(bytesOf(base64));
    const size = parts.reduce((total, part) => total + part.length, 0);
    if (size !== bytes) throw new Error(`zstd frame decoded to ${size} bytes, not ${bytes}`);
    if (parts.length === 1) return decoder.decode(parts[0]);
    const whole = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { whole.set(part, at); at += part.length; }
    return decoder.decode(whole);
  };
}
