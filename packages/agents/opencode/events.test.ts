import { expect, test } from "bun:test";
import { openCodeEvents } from "./events.ts";

test("reads split CRLF, comments and multiline data, dropping broken JSON and a torn last event", () => {
  const read: unknown[] = [];
  const feed = openCodeEvents(1024, (value) => read.push(value), () => { throw new Error("unexpected overflow"); });
  for (const part of ['\uFEFFdata:{"a":1}\r', '\n\r', '\n: pulse\nunknown: field\ndata:{"b":\r\n', 'data: "집"}\r\n\r\n', 'data: {\n\ndata: 3\n\ndata: 4\n']) feed(part);
  expect(read).toEqual([{ a: 1 }, { b: "집" }, 3]);
});

test("stops once on oversized complete and partial events and drops subsequent input", () => {
  for (const chunks of [['data: "1234567890"\n\ndata: 1\n\n'], ["data: 1", "23456789"], ["data: 12345\n", "data: 67890\n"]]) {
    const read: unknown[] = [];
    let over = 0;
    const feed = openCodeEvents(10, (value) => read.push(value), () => { over++; });
    for (const chunk of chunks) feed(chunk);
    feed("\n\ndata: 2\n\n");
    expect([over, read]).toEqual([1, []]);
  }
});
