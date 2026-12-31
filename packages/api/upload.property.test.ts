import { afterAll, beforeAll, expect, it } from "bun:test";
import { isUtf8 } from "node:buffer";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Next } from "./index.ts";
import { played } from "./played.fixture.ts";

const root = mkdtempSync(join(tmpdir(), "upload-")), own = process.env["OVIS_PASTE_DIR"];
beforeAll(() => { process.env["OVIS_PASTE_DIR"] = join(root, "kept"); });
afterAll(() => { if (own === undefined) delete process.env["OVIS_PASTE_DIR"]; else process.env["OVIS_PASTE_DIR"] = own; rmSync(root, { recursive: true, force: true }); });

/** The kinds of pictures: how the bytes of each begin, and the endings of a name that say it. That of `heif` may be either of two. */
const KINDS: Record<string, { begins: string[]; endings: string[] }> = {
  png: { begins: ["\x89PNG\r\n\x1a\n\0\0\0\rIHDR"], endings: ["png"] },
  jpeg: { begins: ["\xff\xd8\xff\xe0\0\x10JFIF\0", "\xff\xd8\xff\xe1\x1c\x45Exif\0\0", "\xff\xd8\xff\xdb"], endings: ["jpg", "jpeg", "jfif"] },
  gif: { begins: ["GIF87a", "GIF89a"], endings: ["gif"] },
  webp: { begins: ["RIFF\x24\0\0\0WEBPVP8 ", "RIFF\n\n\0\0WEBPVP8L"], endings: ["webp"] },
  heic: { begins: ["\0\0\0\x18ftypheic", "\0\0\0\x18ftypheix"], endings: ["heic", "heif"] },
  heif: { begins: ["\0\0\0\x24ftypmif1"], endings: ["heic", "heif", "avif"] },
  avif: { begins: ["\0\0\0\x20ftypavif", "\0\0\0\x2cftypavis"], endings: ["avif"] },
  bmp: { begins: ["BM\x36\x04\x01\0\0\0\0\0\x36"], endings: ["bmp"] },
  tiff: { begins: ["II*\0\x08\0\0\0", "MM\0*\0\0\0\x08"], endings: ["tif", "tiff"] },
};
/** Each of these begins in one way alone, so that no other file is one. */
const PLAIN = ["png", "jpeg", "gif", "webp"];
/** Whether the end of a name says one of these kinds. */
const says = (ending: string, kinds: readonly string[] = Object.keys(KINDS)): boolean => kinds.some((kind) => KINDS[kind]!.endings.includes(ending.toLowerCase()));
/** A name, and what stands behind its last dot. */
const split = (name: string): [stem: string, ending: string] => { const [, stem = name, ending = ""] = /^(.*)\.([^.]*)$/.exec(name) ?? []; return [stem, ending]; };

/** So much of a file says what it is. */
const START = 4_096;
/** A file as its sender has it: one of KINDS, a text, one that is cut, or anything else. */
interface Sent { kind: string; bytes: Buffer<ArrayBuffer> }
const long = fc.oneof(fc.nat(40), fc.nat(20_000)), latin = (text: string): Buffer<ArrayBuffer> => Buffer.from(text, "latin1");
const file: fc.Arbitrary<Sent> = fc.oneof(
  { weight: 3, arbitrary: fc.tuple(fc.constantFrom(...Object.entries(KINDS).flatMap(([kind, { begins }]) => begins.map((begin) => [kind, begin] as const))), long).map(([[kind, begin], more]) => ({ kind, bytes: Buffer.concat([latin(begin), Buffer.alloc(more, 7)]) })) },
  fc.tuple(fc.constantFrom("plain text", "BMW and more", "RIFF", "GIFT", '<svg xmlns="http://www.w3.org/2000/svg"/>', "그림이 아닌 글"), long).map(([text, more]) => ({ kind: "text", bytes: Buffer.from(text.repeat(more / text.length)) })),
  // the last letter is cut in the middle: a text only as far as somebody looks who does not come to its end
  fc.tuple(fc.nat(2), fc.oneof(fc.nat(12), fc.integer({ min: 4_088, max: 4_104 }), fc.nat(20_000))).map(([before, size]) => ({ kind: "cut", bytes: Buffer.concat([Buffer.alloc(before, 97), Buffer.from("그".repeat(size))]).subarray(0, size) })).filter(({ bytes }) => !isUtf8(bytes)),
  fc.tuple(fc.constantFrom("%PDF-1.7\n\0", "\0\x01\x02\xff"), long).map(([begin, more]) => ({ kind: "other", bytes: Buffer.concat([latin(begin), Buffer.alloc(more, 7)]) })),
);
const ending = fc.constantFrom(...Object.values(KINDS).flatMap(({ endings }) => endings.flatMap((one) => [one, one.toUpperCase()])), "", "svg", "ico", "txt", "pdf", "psd", "gz");
/** It comes at once, in parts that end at these places, or as the pieces that a page makes of it. */
const comes = fc.oneof(fc.constant("in pieces" as const), fc.array(fc.nat(20_000), { maxLength: 5 }), fc.constant([1, 2, 3, 9, 4_095, 4_096]));

/** Gives a file to the agent of a pane, and answers where it is then. */
async function gives(next: Next, name: string, { bytes }: Sent, comes: "in pieces" | readonly number[]): Promise<string> {
  const given = new URLSearchParams({ name }), inPieces = comes === "in pieces";
  if (inPieces) for (const [key, value] of Object.entries({ of: crypto.randomUUID(), by: "window", sum: "", at: 0, size: bytes.length })) given.set(key, String(value));
  const ends = inPieces ? [] : [...comes, bytes.length].sort((a, b) => a - b), body = inPieces ? bytes : new ReadableStream<Uint8Array>({ start(stream) { let from = 0; for (const to of ends) { if (to > from) stream.enqueue(bytes.subarray(from, to)); from = Math.max(from, to); } stream.close(); } });
  const answer = (await next.fetch(new Request(`http://pc/v1/panes/p/${inPieces ? "pieces" : "files"}?${given}`, { method: "POST", body })))!;
  return (await answer.json() as { path: string }).path;
}

it("calls a picture what its bytes are, whatever its name said, and everything else what it was called (#1599)", async () => {
  const next = played(join(root, "ovis"), { status: "idle", since: 1, asks: null, opens: null });
  await fc.assert(fc.asyncProperty(file, fc.constantFrom("shot", "사진", "a.png", "2026-12-31_a.b", "notes"), ending, comes, async (file, before, ending, comes) => {
    const name = ending ? `${before}.${ending}` : before, path = await gives(next, name, file, comes);
    expect(readFileSync(path).equals(file.bytes)).toBe(true);
    const called = basename(path).replace(/^[\da-f]{8}-/, ""), [stem, said] = split(name), [, now] = split(called), isPicture = file.kind in KINDS;
    if (!says(said) || (isPicture ? says(said, [file.kind]) : !says(said, PLAIN))) expect(called).toBe(name);
    else if (isPicture) expect([called.startsWith(`${stem}.`), now, says(now, [file.kind])]).toEqual([true, now, true]);
    else expect(called).toBe(`${name}.${file.kind === "text" || (file.kind === "cut" && file.bytes.length > START) ? "txt" : "bin"}`);
  }), {
    examples: [
      [{ kind: "jpeg", bytes: latin("\xff\xd8\xff\xe0\0\x10JFIF\0") }, "shot", "png", []],
      [{ kind: "text", bytes: Buffer.from("plain text") }, "notes", "png", []],
      [{ kind: "text", bytes: Buffer.alloc(0) }, "notes", "png", []],
      [{ kind: "cut", bytes: Buffer.from([0xc3]) }, "notes", "png", []],
      [{ kind: "cut", bytes: Buffer.from("그".repeat(1_366)).subarray(0, START) }, "notes", "png", [START]],
      // the last letter of what is looked at is cut
      [{ kind: "text", bytes: Buffer.from("그".repeat(2_000)) }, "notes", "png", [5_000]],
      [{ kind: "png", bytes: Buffer.concat([latin(KINDS["png"]!.begins[0]!), Buffer.alloc(9_000, 7)]) }, "shot", "jpg", "in pieces"],
    ],
  });
});
