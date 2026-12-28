import type { PageView } from "./controlled-page.ts";

/** How many dots a JPEG has across and down, as its header says. */
export function dotsOf(data: string): { readonly width: number; readonly height: number } | undefined {
  const header = Buffer.from(data.slice(0, 2_048), "base64");
  for (let at = 2; at + 9 <= header.length && header[at] === 0xff; at += 2 + header.readUInt16BE(at + 2)) {
    if (header[at + 1]! >= 0xc0 && header[at + 1]! <= 0xc2) return { width: header.readUInt16BE(at + 7), height: header.readUInt16BE(at + 5) };
  }
  return undefined;
}

/** Whether a JPEG is of that view, up to a dot. */
export function isOf(data: string, { width, height, sharpness }: PageView): boolean {
  const dots = dotsOf(data), is = (dots: number, pixels: number): boolean => Math.abs(dots - pixels * sharpness) < 2;
  return dots !== undefined && is(dots.width, width) && is(dots.height, height);
}
