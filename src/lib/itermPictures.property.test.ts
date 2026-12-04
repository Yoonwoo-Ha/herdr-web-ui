import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { itermPictures } from "./itermPictures.ts";

const bytes = fc.uint8Array({ minLength: 1, maxLength: 30 }).map((tail) =>
  Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), tail]));
const limits = () => ({ sizeLimit: 4096, pixelLimit: 64 });

test("multipart picture framing delivers exactly one payload with the original declared size and bytes (#3150)", () => {
  fc.assert(fc.property(bytes, fc.integer({ min: 1, max: 8 }), (binary, groups) => {
    const fed: string[] = [];
    const { handle } = itermPictures((payload) => { fed.push(payload); return true; }, limits);
    const encoded = binary.toString("base64");
    const args = `inline=1;size=${binary.length}`;
    handle(`MultipartFile=${args}`);
    for (let at = 0; at < encoded.length; at += groups * 4) handle(`FilePart=${encoded.slice(at, at + groups * 4)}`);
    expect(fed).toEqual([]);
    handle("FileEnd");
    handle("FileEnd");
    expect(fed).toEqual([`File=${args}:${encoded}`]);
  }));
});

test("a size-less iTerm picture is assembled across OSC chunks even beyond the terminal string cap (#3170)", async () => {
  const fed: string[] = [];
  const { stream: { start, put, end } } = itermPictures((payload) => { fed.push(payload); return true; },
    () => ({ sizeLimit: 9_000_000, pixelLimit: 64 }));
  const body = new Uint32Array(65_536).fill(65);
  const pngPrefix = "iVBORw0KGgoA";
  const header = Uint32Array.from(`File=inline=1:${pngPrefix}`, (char) => char.charCodeAt(0));
  const chunks = fc.integer({ min: 16_384, max: body.length });
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2_500_001, max: 2_504_096 }), chunks, async (groups, size) => {
    fed.length = 0;
    const extra = groups * 4 - pngPrefix.length;
    start();
    put(header, 0, 4);
    put(header, 4, header.length);
    for (let at = 0; at < extra; at += size) put(body, 0, Math.min(size, extra - at));
    await end(true);
    expect(fed).toEqual([`File=inline=1;size=${groups * 3}:${pngPrefix}${"A".repeat(extra)}`]);
  }), { numRuns: 4 });
});
