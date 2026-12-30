import { BinaryReader, WireType } from "@bufbuild/protobuf/wire";

type Field = { readonly number: number; readonly integer?: number; readonly bytes: Uint8Array | null };

/** A protobuf message's fields, the length-delimited ones with their bytes; null for bytes that are no message. */
export function fields(bytes: Uint8Array): Field[] | null {
  const found: Field[] = [];
  try {
    const reader = new BinaryReader(bytes);
    while (reader.pos < reader.len) {
      if (found.length >= 100_000) return null;
      const [number, wire] = reader.tag();
      if (wire === WireType.Varint) {
        const start = reader.pos;
        const integer = Number(reader.uint64());
        if (reader.pos - start === 10 && bytes[reader.pos - 1]! > 1) return null;
        // Unknown uint64 fields may exceed the range of a JS number. Never expose a rounded timestamp or enum.
        found.push(Number.isSafeInteger(integer) ? { number, bytes: null, integer } : { number, bytes: null });
      } else if (wire === WireType.LengthDelimited) {
        const start = reader.pos;
        const data = reader.bytes();
        // bytes() reads its length as uint32, which can truncate a wider varint.
        const width = reader.pos - data.length - start;
        if (width > 5 || (width === 5 && bytes[start + 4]! > 15)) return null;
        found.push({ number, bytes: data });
      } else if (wire === WireType.Bit64 || wire === WireType.Bit32) {
        reader.skip(wire);
        found.push({ number, bytes: null });
      } else return null;
    }
  } catch {
    return null;
  }
  return found;
}

export const text = (bytes: Uint8Array | null | undefined): string | null => bytes ? new TextDecoder("utf-8", { fatal: true }).decode(bytes) : null;

export function first(bytes: Uint8Array | null | undefined, ...path: number[]): Uint8Array | null {
  let at = bytes ?? null;
  for (const number of path) at = (at && fields(at)?.find((field) => field.number === number)?.bytes) ?? null;
  return at;
}
