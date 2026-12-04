import { expect, it } from "bun:test";
import { OutputZstd } from "../server/output-zstd.ts";
import { offersZstd, opensZstdStream, TERMINAL_ZSTD, zstdStream } from "./terminal-zstd.ts";

it("takes only the app's own offer: an older app's missing field and any other codec keep plain frames", () => {
  expect(offersZstd(TERMINAL_ZSTD)).toBe(true);
  for (const other of [undefined, null, "", "gzip", "ZSTD", ["zstd"], { codec: "zstd" }, 1]) expect(offersZstd(other)).toBe(false);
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
      const wire = server.compressBase64(frame);
      sent += wire.length;
      expect(opensZstdStream(wire)).toBe(index === 0);
      expect(app(wire, Buffer.byteLength(frame))).toBe(frame);
    }
  } finally {
    server.close();
  }
  expect(sent * 8).toBeLessThan(frames.join("").length);
});

it("refuses a frame that does not decode to the bytes its offset moved by, or that is not zstd, so the app attaches again rather than draw it", () => {
  const server = new OutputZstd();
  try {
    const text = "hello world\r\n".repeat(100);
    const whole = Buffer.from(server.compressBase64(text), "base64");
    expect(() => zstdStream()(whole.subarray(0, -1).toString("base64"), text.length)).toThrow();
    expect(() => zstdStream()(whole.toString("base64"), text.length + 1)).toThrow();
    expect(zstdStream()(whole.toString("base64"), text.length)).toBe(text);
  } finally {
    server.close();
  }
  expect(() => zstdStream()(Buffer.from("plain terminal text").toString("base64"), 19)).toThrow();
});
