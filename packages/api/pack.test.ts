import { expect, it } from "bun:test";
import { unpacker } from "../wire/unpack.ts";
import { Packer } from "./pack.ts";

const size = (parts: readonly Uint8Array[]): number => parts.reduce((sum, { length }) => sum + length, 0);

// it also fails where a Bun has moved what pack.ts takes from node:zlib
it("packs what a terminal prints so that each part is read when it comes: nothing, the first letter, a flood, and noise", () => {
  const packer = new Packer(), unpack = unpacker(), text = new TextEncoder().encode(Array.from({ length: 20_000 }, (_, i) => `${i} 가나다 🚀\r\n`).join(""));
  const parts = [new Uint8Array(0), text.subarray(0, 1), text, text.subarray(7, 8), new Uint8Array(0), crypto.getRandomValues(new Uint8Array(65_536)), new Uint8Array(200_000), text.subarray(0, 40_000)];
  const packed = parts.map((part) => packer.pack(part));
  packer.close();
  for (const [i, part] of packed.entries()) expect(Buffer.compare(unpack(part), parts[i]!)).toBe(0);
  // what was there before is not said again
  expect(packed[3]!.length).toBeLessThan(20);
  expect(size(packed.slice(0, 3)) * 5).toBeLessThan(size(parts.slice(0, 3)));
});
