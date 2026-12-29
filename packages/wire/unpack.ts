import { Decompress } from "fzstd";

/** All of it in one. */
export function joined(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

/** What a PC packed as one stream (packages/api/pack.ts), part by part as each comes. */
export function unpacker(): (part: Uint8Array) => Uint8Array {
  let blocks: Uint8Array[] = [];
  const stream = new Decompress((block) => { blocks.push(block); });
  return (part) => {
    blocks = [];
    // fzstd holds on to all it was given until something is left over from the part before
    for (const bytes of [part.subarray(0, 1), part.subarray(1)]) stream.push(bytes);
    return joined(blocks);
  };
}
