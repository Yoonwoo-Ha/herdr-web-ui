import { bytesOf } from "./whole.ts";

/** Which way up it is, as this part of a JPEG may say in the manner of EXIF. */
function turnIn({ buffer, byteOffset, byteLength }: Uint8Array): number | undefined {
  try {
    const all = new DataView(buffer, byteOffset, byteLength);
    if (all.getUint32(0) !== 0x45786966) return undefined;
    const tiff = 6, little = all.getUint16(tiff) === 0x4949, first = tiff + all.getUint32(tiff + 4, little);
    for (let i = 0; i < all.getUint16(first, little); i++) if (all.getUint16(first + 2 + i * 12, little) === 0x112) return all.getUint16(first + 10 + i * 12, little);
  } catch { /* it ends before that */ }
  return undefined;
}

/**
 * A JPEG without what its camera wrote beside the picture, as the place it was taken at and what comes after its end; which
 * way up it is stays, and so do its colours. Any other file as it is.
 */
export async function bare(file: File): Promise<File> {
  const bytes = new Uint8Array(await bytesOf(file)), all = new DataView(bytes.buffer), kept: Uint8Array<ArrayBuffer>[] = [];
  if (bytes.length < 4 || all.getUint16(0) !== 0xffd8) return file;
  let turn = 1;
  const says = (at: number, name: string): boolean => String.fromCharCode(...bytes.subarray(at, at + name.length)) === name;
  for (let at = 2, end: number; at + 4 <= bytes.length && !(bytes[at] === 0xff && bytes[at + 1] === 0xd9); at = end) {
    const sign = bytes[at + 1]!;
    // between two parts anything may stand, also signs that have no part, which whoever draws it passes over
    if (bytes[at] !== 0xff || [0, 1, 0xff].includes(sign) || (sign & 0xf8) === 0xd0) { end = at + 1; continue; }
    end = at + 2 + all.getUint16(at + 2);
    // behind this one the picture itself goes on until the next sign that is none of its own
    if (sign === 0xda) while (end < bytes.length && !(bytes[end] === 0xff && ![0, 0xff].includes(bytes[end + 1]!) && (bytes[end + 1]! & 0xf8) !== 0xd0)) end++;
    if (sign === 0xe1) turn = turnIn(bytes.subarray(at + 4, end)) ?? turn;
    // of what programs add, a picture is drawn by its colours alone, and by how Adobe wrote them
    if (sign < 0xe0 || (sign === 0xe0 && says(at + 4, "JFIF")) || (sign === 0xe2 && says(at + 4, "ICC_PROFILE")) || (sign === 0xee && says(at + 4, "Adobe"))) kept.push(bytes.subarray(at, end));
  }
  const upright = turn === 1 ? [] : [Uint8Array.of(0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0)];
  return new File([bytes.subarray(0, 2), ...upright, ...kept, Uint8Array.of(0xff, 0xd9)], file.name, { type: "image/jpeg" });
}
