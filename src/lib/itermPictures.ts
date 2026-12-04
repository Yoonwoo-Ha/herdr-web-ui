/**
 * The picture codecs the iTerm2 picture path uses (src/lib/ghostty/itermKitty.ts, itermPictureWriter.ts): a TIFF
 * (`chafa -f iterm` sends uncompressed RGBA TIFF, which a browser cannot decode) is read into pixels, and pixels are
 * written as a PNG.
 */

export type { PictureLimits } from "./itermPicturePayload.ts";

export const isTiff = (head: Uint8Array): boolean =>
  head.length >= 4 && ((head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0)
    || (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0 && head[3] === 0x2a));

const READ_TAGS = new Set([256, 257, 258, 259, 262, 274, 277, 278, 284, 338]);
const STRIP_TAGS = new Set([273, 279]);
const MAX_STRIPS = 65536;

export interface DecodedTiff { width: number; height: number; rgba: Uint8Array | null }

/**
 * Decodes a baseline TIFF's first image when it is uncompressed, 8 bits a sample, chunky, grey (with
 * or without alpha) or RGB (with or without alpha): what chafa writes.
 */
export function decodeTiff(bytes: Uint8Array, pixelLimit: number): DecodedTiff | null {
  if (!isTiff(bytes) || bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[0] === 0x49;
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  const ifd = u32(4);
  if (ifd + 2 > bytes.length) return null;
  const count = u16(ifd);
  if (ifd + 2 + count * 12 > bytes.length) return null;
  const tags = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    const tag = u16(entry);
    const type = u16(entry + 2);
    const n = u32(entry + 4);
    // only the tags read below, each read once: a directory of many tags pointing at the same bytes reads nothing more
    const most = STRIP_TAGS.has(tag) ? MAX_STRIPS : READ_TAGS.has(tag) && !tags.has(tag) ? 4 : 0;
    // BYTE, SHORT and LONG are all a baseline image needs; other types are skipped
    const width = type === 1 ? 1 : type === 3 ? 2 : type === 4 ? 4 : 0;
    if (width === 0 || n > most || tags.has(tag)) continue;
    const at = width * n <= 4 ? entry + 8 : u32(entry + 8);
    if (at + width * n > bytes.length) return null;
    tags.set(tag, Array.from({ length: n }, (_, k) => (width === 1 ? bytes[at + k]! : width === 2 ? u16(at + 2 * k) : u32(at + 4 * k))));
  }
  const one = (tag: number, fallback: number) => tags.get(tag)?.[0] ?? fallback;
  const width = one(256, 0);
  const height = one(257, 0);
  if (width === 0 || height === 0) return null;
  const decoded = { width, height, rgba: null };
  const samples = one(277, 1);
  const photometric = one(262, -1);
  const bits = tags.get(258) ?? [1];
  const offsets = tags.get(273) ?? [];
  const counts = tags.get(279) ?? [];
  const grey = photometric === 0 || photometric === 1;
  if (one(259, 1) !== 1 || one(284, 1) !== 1 || one(274, 1) !== 1 || bits.some((b) => b !== 8) || offsets.length === 0
    || offsets.length !== counts.length || !(grey ? samples === 1 || samples === 2 : photometric === 2 && (samples === 3 || samples === 4))
    || width * height >= pixelLimit) return decoded;
  const total = width * height * samples;
  const pixels = new Uint8Array(total);
  let filled = 0;
  for (let i = 0; i < offsets.length && filled < total; i++) {
    const take = Math.min(counts[i]!, total - filled);
    if (offsets[i]! + take > bytes.length) return decoded;
    pixels.set(bytes.subarray(offsets[i]!, offsets[i]! + take), filled);
    filled += take;
  }
  if (filled < total) return decoded;
  const premultiplied = one(338, 0) === 1;
  const rgba = new Uint8Array(width * height * 4);
  for (let p = 0, s = 0; p < rgba.length; p += 4, s += samples) {
    if (grey) {
      const v = photometric === 0 ? 255 - pixels[s]! : pixels[s]!;
      rgba[p] = rgba[p + 1] = rgba[p + 2] = v;
    } else {
      rgba[p] = pixels[s]!;
      rgba[p + 1] = pixels[s + 1]!;
      rgba[p + 2] = pixels[s + 2]!;
    }
    const alpha = samples === 2 || samples === 4 ? pixels[s + samples - 1]! : 255;
    rgba[p + 3] = alpha;
    if (premultiplied && alpha < 255) {
      for (let c = 0; c < 3; c++) rgba[p + c] = alpha === 0 ? 0 : Math.min(255, Math.round((rgba[p + c]! * 255) / alpha));
    }
  }
  return { width, height, rgba };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export async function encodePng(width: number, height: number, rgba: Uint8Array): Promise<Uint8Array> {
  const row = width * 4;
  const raw = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);
  const zlib = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  let at = 0;
  const ihdr = new Uint8Array(13);
  const h = new DataView(ihdr.buffer);
  h.setUint32(0, width);
  h.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const chunks = [["IHDR", ihdr], ["IDAT", zlib], ["IEND", new Uint8Array()]] as const;
  const png = new Uint8Array(8 + chunks.reduce((sum, [, data]) => sum + 12 + data.length, 0));
  const out = new DataView(png.buffer);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  at = 8;
  for (const [type, data] of chunks) {
    out.setUint32(at, data.length);
    const body = new Uint8Array(4 + data.length);
    for (let i = 0; i < 4; i++) body[i] = type.charCodeAt(i);
    body.set(data, 4);
    png.set(body, at + 4);
    out.setUint32(at + 4 + body.length, crc32(body));
    at += 12 + data.length;
  }
  return png;
}
