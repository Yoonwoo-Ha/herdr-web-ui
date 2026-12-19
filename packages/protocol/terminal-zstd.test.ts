import { expect, it, spyOn } from "bun:test";
import { OutputZstd } from "../../apps/host/terminal/output-zstd.ts";
import { offersZstd, opensZstdStream, TERMINAL_ZSTD, zstdBytes, zstdStream } from "./terminal-zstd.ts";

it("takes only the app's own offer: an older app's missing field and any other codec keep plain frames", () => {
  expect(offersZstd(TERMINAL_ZSTD)).toBe(true);
  for (const other of [undefined, null, "", "gzip", "ZSTD", ["zstd"], { codec: "zstd" }, 1]) expect(offersZstd(other)).toBe(false);
});

it.skipIf(!("fromBase64" in Uint8Array))("reads compressed bytes without a binary string when the browser has native base64", () => {
  const server = new OutputZstd();
  const atob = spyOn(globalThis, "atob");
  try {
    const text = "plain output".repeat(100);
    const wire = server.compressBase64(text)!;
    expect(wire).toBeDefined();
    expect(opensZstdStream(wire)).toBe(true);
    expect(zstdStream()(wire, text.length)).toBe(text);
    expect(atob).not.toHaveBeenCalled();
  } finally {
    atob.mockRestore();
    server.close();
  }
});

it("decodes each frame the server compresses whole on its arrival, byte for byte, in a stream that refers back across frames", () => {
  const server = new OutputZstd();
  const app = zstdStream();
  let seq = "";
  for (let n = 1; n <= 20_000; n++) seq += `${n}\r\n`;
  const frames = [
    "\x1b[?1049h\x1b[2J\x1b[1;1H",
    seq.slice(0, 40 * 1024),
    "한글 출력 🚀🎉 가나다라 ".repeat(2_000),
    `\uFEFF${"x".repeat(253)}`,
    seq.slice(40 * 1024),
    "x",
    "\x1b[31mred\x1b[0m\r\n".repeat(50),
  ];
  let sent = 0;
  try {
    for (const [index, frame] of frames.entries()) {
      const wire = server.compressBase64(frame)!;
      expect(wire).toBeDefined();
      sent += wire.length;
      expect(opensZstdStream(wire)).toBe(index === 0);
      expect(app(wire, Buffer.byteLength(frame))).toBe(frame);
    }
  } finally {
    server.close();
  }
  // Bun 1.5's Zig zstd achieves ~7.9x on this stream (libzstd was ~8.0x), still well below 1/7th of raw length.
  expect(sent * 7).toBeLessThan(frames.join("").length);
});

it("keeps repetitive opening frames compatible with fzstd 0.1.1 and still opens a valid stream on the next frame", () => {
  for (const repetitive of ["=".repeat(256), " ".repeat(1024), ".".repeat(4096)]) {
    const server = new OutputZstd();
    const app = zstdStream();
    try {
      const first = server.compressBase64(repetitive);
      if (first !== undefined) {
        expect(opensZstdStream(first)).toBe(true);
        expect(app(first, Buffer.byteLength(repetitive))).toBe(repetitive);
      }
      const normal = "terminal output after repetitive opening ".repeat(10);
      const next = server.compressBase64(normal)!;
      expect(next).toBeDefined();
      expect(opensZstdStream(next)).toBe(first === undefined);
      expect(app(next, Buffer.byteLength(normal))).toBe(normal);
      const later = server.compressBase64(repetitive)!;
      expect(later).toBeDefined();
      expect(opensZstdStream(later)).toBe(false);
      expect(app(later, Buffer.byteLength(repetitive))).toBe(repetitive);
    } finally {
      server.close();
    }
  }
});

it("keeps queued output intact across later frames and joins a frame spanning multiple zstd blocks", () => {
  const server = new OutputZstd();
  const next = zstdBytes();
  const frames = ["\uFEFFline\r\n".repeat(100), "한글 🚀\r\n".repeat(16_000), "last\r\n".repeat(100)];
  try {
    const queued = frames.map((text) => next(server.compressBase64(text)!, Buffer.byteLength(text)));
    expect(queued).toEqual(frames.map((text) => new TextEncoder().encode(text)));
  } finally {
    server.close();
  }
});

it("refuses a frame that does not decode to the bytes its offset moved by, or that is not zstd, so the app attaches again rather than draw it", () => {
  const server = new OutputZstd();
  try {
    const text = "hello world\r\n".repeat(100);
    const whole = Buffer.from(server.compressBase64(text)!, "base64");
    expect(() => zstdStream()(whole.subarray(0, -1).toString("base64"), text.length)).toThrow();
    expect(() => zstdStream()(whole.toString("base64"), text.length + 1)).toThrow();
    expect(zstdStream()(whole.toString("base64"), text.length)).toBe(text);
  } finally {
    server.close();
  }
  expect(() => zstdStream()(Buffer.from("plain terminal text").toString("base64"), 19)).toThrow();
});
