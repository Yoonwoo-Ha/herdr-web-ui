import { expect, it } from "bun:test";
import { readBoundedBytes } from "./bounded-bytes.ts";

it("returns empty bytes without a body and joins chunks up to the exact limit", async () => {
  expect(await readBoundedBytes(null, 3)).toEqual(new Uint8Array());
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1]));
      controller.enqueue(new Uint8Array([2, 3]));
      controller.close();
    },
  });
  expect(await readBoundedBytes(body, 3)).toEqual(new Uint8Array([1, 2, 3]));
  expect(body.locked).toBe(false);
});

it("cancels and returns null as soon as a chunk crosses the limit", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
    },
    cancel() { cancelled = true; },
  });
  expect(await readBoundedBytes(body, 1)).toBeNull();
  expect(cancelled).toBe(true);
  expect(body.locked).toBe(false);
});

it("propagates cancellation failures by default and lets callers handle them", async () => {
  const failure = new Error("cancel failed");
  const body = () => new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array([1, 2])); },
    cancel() { throw failure; },
  });
  const defaultBody = body();
  await expect(readBoundedBytes(defaultBody, 1)).rejects.toBe(failure);
  expect(defaultBody.locked).toBe(false);
  let received: unknown;
  const handledBody = body();
  expect(await readBoundedBytes(handledBody, 1, (error) => { received = error; })).toBeNull();
  expect(received).toBe(failure);
  expect(handledBody.locked).toBe(false);
});

it("propagates stream read failures", async () => {
  const failure = new Error("read failed");
  const body = new ReadableStream<Uint8Array>({ pull() { throw failure; } });
  await expect(readBoundedBytes(body, 1)).rejects.toBe(failure);
  expect(body.locked).toBe(false);
});
