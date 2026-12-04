import { expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { itermPictureWriter } from "./ghostty/itermPictureWriter.ts";
import { decodeTiff } from "./itermPictures.ts";

const LIMITS = { sizeLimit: 20_000_000, pixelLimit: 4096 * 4096 };

/** an uncompressed RGBA TIFF laid out as chafa writes it for `chafa -f iterm`: pixels first, then the directory */
function chafaTiff(width: number, height: number, rgba: Uint8Array, { compression = 1, orientation = 1, samples = 4 } = {}): Uint8Array {
  const tags: Array<[number, number, number, number]> = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, samples, samples === 1 ? 8 : 8 + rgba.length + 2 + 12 * 12 + 4], [259, 3, 1, compression],
    [262, 3, 1, samples === 1 ? 1 : 2], [273, 4, 1, 8], [274, 3, 1, orientation], [277, 3, 1, samples], [278, 4, 1, height],
    [279, 4, 1, rgba.length], [284, 3, 1, 1], [338, 3, 1, samples === 4 ? 2 : 0],
  ];
  const out = new Uint8Array(8 + rgba.length + 2 + tags.length * 12 + 4 + 8);
  const view = new DataView(out.buffer);
  out.set([0x49, 0x49, 0x2a, 0]);
  view.setUint32(4, 8 + rgba.length, true);
  out.set(rgba, 8);
  let at = 8 + rgba.length;
  view.setUint16(at, tags.length, true);
  at += 2;
  for (const [tag, type, count, value] of tags) {
    view.setUint16(at, tag, true);
    view.setUint16(at + 2, type, true);
    view.setUint32(at + 4, count, true);
    if (type === 3 && count === 1) view.setUint16(at + 8, value, true);
    else view.setUint32(at + 8, value, true);
    at += 12;
  }
  at += 4;
  for (let i = 0; i < 4; i++) view.setUint16(at + 2 * i, 8, true);
  return out;
}

function readPng(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const idatLength = view.getUint32(33);
  const raw = inflateSync(png.subarray(41, 41 + idatLength));
  expect(raw.length).toBe((width * 4 + 1) * height);
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (width * 4 + 1)]).toBe(0);
    rgba.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  }
  return { width, height, rgba };
}

const PIXELS = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 10, 20, 30, 0, 1, 2, 3, 4, 200, 100, 50, 255]);

test("streams an inline picture past ten million base64 characters without losing following text", async () => {
  const writer = itermPictureWriter(() => LIMITS, () => ({ cols: 80, rows: 24, cellW: 8, cellH: 16 }));
  const pixels = Uint8Array.from({ length: 2048 * 1280 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i >> 13) % 256));
  const base64 = Buffer.from(chafaTiff(2048, 1280, pixels)).toString("base64");
  expect(base64.length).toBeGreaterThan(10_000_000);
  const writes: string[] = [];
  const emit = (data: string | Uint8Array) => { writes.push(String(data)); };
  writer.write("\x1b]1337;File=inline=1:", emit);
  for (let at = 0; at < base64.length; at += 65_536) writer.write(base64.slice(at, at + 65_536), emit);
  await new Promise<void>((done) => writer.write("\x07after", emit, done));
  const converted = [...writes.join("").matchAll(/\x1b_G[^;]+;([^\x1b]+)\x1b\\/g)].map((match) => match[1]).join("");
  const png = readPng(Buffer.from(converted, "base64"));
  expect([png.width, png.height]).toEqual([2048, 1280]);
  expect(png.rgba).toEqual(pixels);
  expect(writes.at(-1)).toBe("after");
});

test("does not decode a TIFF larger than the pixel cap", () => {
  const tiff = chafaTiff(3, 2, PIXELS);
  expect(decodeTiff(tiff, 6)).toEqual({ width: 3, height: 2, rgba: null });
  expect(decodeTiff(tiff, 7)?.rgba).toEqual(PIXELS);
});
