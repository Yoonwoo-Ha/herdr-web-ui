type Field = { readonly number: number; readonly integer?: number; readonly bytes: Uint8Array | null };

function varint(bytes: Uint8Array, at: number): { value: number; next: number } | null {
  let value = 0;
  for (let shift = 0, index = at; index < bytes.length && shift < 64; shift += 7, index += 1) {
    const byte = bytes[index]!;
    if (shift < 53) value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: index + 1 };
  }
  return null;
}

/** A protobuf message's fields, the length-delimited ones with their bytes; null for bytes that are no message. */
export function fields(bytes: Uint8Array): Field[] | null {
  const found: Field[] = [];
  for (let at = 0; at < bytes.length;) {
    const tag = varint(bytes, at);
    if (found.length >= 100_000 || tag === null || tag.value < 8 || tag.value > 0xffffffff) return null;
    const [number, wire] = [Math.floor(tag.value / 8), tag.value % 8];
    at = tag.next;
    if (wire === 0) {
      const value = varint(bytes, at);
      if (value === null) return null;
      at = value.next;
      found.push({ number, bytes: null, integer: value.value });
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4;
      if (at > bytes.length) return null;
      found.push({ number, bytes: null });
    } else if (wire === 2) {
      const length = varint(bytes, at);
      if (length === null || length.next + length.value > bytes.length) return null;
      found.push({ number, bytes: bytes.subarray(length.next, length.next + length.value) });
      at = length.next + length.value;
    } else return null;
  }
  return found;
}

export const text = (bytes: Uint8Array | null | undefined): string | null => bytes ? new TextDecoder("utf-8", { fatal: true }).decode(bytes) : null;

export function first(bytes: Uint8Array | null | undefined, ...path: number[]): Uint8Array | null {
  let at = bytes ?? null;
  for (const number of path) at = (at && fields(at)?.find((field) => field.number === number)?.bytes) ?? null;
  return at;
}
