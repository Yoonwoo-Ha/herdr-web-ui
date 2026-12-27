import type { PageView } from "./controlled-page.ts";

/** Whether a JPEG is of that view, up to a dot, as its header says. */
export function isOf(data: string, { width, height, sharpness }: PageView): boolean {
  const header = Buffer.from(data.slice(0, 2_048), "base64"), is = (dots: number, pixels: number): boolean => Math.abs(dots - pixels * sharpness) < 2;
  for (let at = 2; at + 9 <= header.length && header[at] === 0xff; at += 2 + header.readUInt16BE(at + 2)) {
    if (header[at + 1]! >= 0xc0 && header[at + 1]! <= 0xc2) return is(header.readUInt16BE(at + 7), width) && is(header.readUInt16BE(at + 5), height);
  }
  return false;
}
