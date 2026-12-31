import type { PageView } from "./controlled-page.ts";
import type { ControlFrame } from "../../../../packages/protocol/browser-control.ts";

export type FrameMime = "image/jpeg" | "image/webp";

interface StoredFrame {
  readonly bytes: Uint8Array;
  readonly mime: FrameMime;
}

const stored = new WeakMap<ControlFrame, StoredFrame>();

function mimeOfData(data: string): FrameMime {
  const comma = data.indexOf(",");
  const mime = comma > 5 && data.startsWith("data:") ? data.slice(5, comma).toLowerCase() : "";
  return mime === "image/webp" ? "image/webp" : "image/jpeg";
}

function bytesOfData(data: string): Uint8Array {
  const comma = data.indexOf(",");
  return Buffer.from(data.slice(comma < 0 ? 0 : comma + 1), "base64");
}

/** Makes a frame whose image bytes stay binary until somebody asks for the data URL. */
export function frameOf(bytes: Uint8Array, mime: FrameMime, width: number, height: number): ControlFrame {
  const frame = { width, height } as ControlFrame;
  stored.set(frame, { bytes, mime });
  Object.defineProperty(frame, "data", {
    enumerable: true,
    get: () => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
  });
  return frame;
}

/** Returns a frame's bytes without materialising a data URL for frames made by `frameOf`. */
export function bytesOf(frame: ControlFrame): Uint8Array {
  const known = stored.get(frame);
  if (known) return known.bytes;
  const data = frame.data, bytes = bytesOfData(data);
  stored.set(frame, { bytes, mime: mimeOfData(data) });
  return bytes;
}

export function mimeOf(frame: ControlFrame): FrameMime {
  return stored.get(frame)?.mime ?? mimeOfData(frame.data);
}

function pictureBytes(data: string | Uint8Array): Uint8Array {
  if (typeof data !== "string") return data;
  const comma = data.indexOf(",");
  return Buffer.from(data.slice(comma < 0 ? 0 : comma + 1), "base64");
}

function little24(data: Uint8Array, at: number): number {
  return data[at]! | data[at + 1]! << 8 | data[at + 2]! << 16;
}

function big16(data: Uint8Array, at: number): number {
  return data[at]! << 8 | data[at + 1]!;
}

function webpDots(data: Uint8Array): { readonly width: number; readonly height: number } | undefined {
  if (data.length < 16 || data[0] !== 0x52 || data[1] !== 0x49 || data[2] !== 0x46 || data[3] !== 0x46
    || data[8] !== 0x57 || data[9] !== 0x45 || data[10] !== 0x42 || data[11] !== 0x50) return undefined;
  for (let at = 12; at + 8 <= data.length;) {
    const size = data[at + 4]! | data[at + 5]! << 8 | data[at + 6]! << 16 | data[at + 7]! << 24;
    const body = at + 8, end = Math.min(data.length, body + size);
    if (data[at] === 0x56 && data[at + 1] === 0x50 && data[at + 2] === 0x38 && data[at + 3] === 0x58 && body + 10 <= end) {
      return { width: 1 + little24(data, body + 4), height: 1 + little24(data, body + 7) };
    }
    if (data[at] === 0x56 && data[at + 1] === 0x50 && data[at + 2] === 0x38 && data[at + 3] === 0x4c && body + 4 <= end && data[body] === 0x2f) {
      const width = 1 + (data[body + 1]! | (data[body + 2]! & 0x3f) << 8);
      const height = 1 + ((data[body + 2]! >> 6) | data[body + 3]! << 2 | (data[body + 4]! & 0x0f) << 10);
      return { width, height };
    }
    if (data[at] === 0x56 && data[at + 1] === 0x50 && data[at + 2] === 0x38 && data[at + 3] === 0x20 && body + 10 <= end
      && data[body + 3] === 0x9d && data[body + 4] === 0x01 && data[body + 5] === 0x2a) {
      return { width: data[body + 6]! | data[body + 7]! << 8, height: data[body + 8]! | data[body + 9]! << 8 };
    }
    at = body + size + (size & 1);
  }
  return undefined;
}

/** How many dots a JPEG or WebP has across and down, as its header says. */
export function dotsOf(data: string | Uint8Array): { readonly width: number; readonly height: number } | undefined {
  const header = pictureBytes(data).subarray(0, 2_048);
  const webp = webpDots(header);
  if (webp) return webp;
  for (let at = 2; at + 9 <= header.length && header[at] === 0xff; at += 2 + big16(header, at + 2)) {
    if (header[at + 1]! >= 0xc0 && header[at + 1]! <= 0xc2) return { width: big16(header, at + 7), height: big16(header, at + 5) };
  }
  return undefined;
}

/** Whether an image is of that view, up to a dot. */
export function isOf(data: string | Uint8Array, { width, height, sharpness }: PageView): boolean {
  const dots = dotsOf(data), is = (dots: number, pixels: number): boolean => Math.abs(dots - pixels * sharpness) < 2;
  return dots !== undefined && is(dots.width, width) && is(dots.height, height);
}

export const FRAME = { format: "jpeg", quality: 60 };
export const CLEAR = { format: "jpeg", quality: 65 }, BUSY = { format: "jpeg", quality: 40 };
/** What frames are asked for as. Those of a `window` come in the size that whoever looks has for them, as its screen has always the same dots. */
export const castOf = (how: { readonly format: string; readonly quality: number }, window?: PageView | false): { format: string; quality: number; maxWidth?: number; maxHeight?: number } =>
  ({ ...how, ...window && { maxWidth: Math.round(window.width * window.sharpness), maxHeight: Math.round(window.height * window.sharpness) } });
