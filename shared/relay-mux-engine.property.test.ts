import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { fc } from "./property.test-helpers.ts";
import { MuxEngine } from "./relay-mux-engine.ts";
import type { HttpStream, MuxOptions } from "./relay-mux-engine.ts";
import { decodeFrame, FrameType, MAX_FRAME_BYTES } from "./relay-mux.ts";

test("streams every byte of a single large upload chunk in bounded wire frames (#4479)", async () => {
  const firstLargeChunk = 3 * 1024 * 1024 + 1;
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: firstLargeChunk, max: firstLargeChunk + 99_999 }),
    fc.uint8Array({ minLength: 3, maxLength: 31 }),
    async (length, pattern) => {
      const input = Buffer.alloc(length, Buffer.from(pattern));
      const accepted = Promise.withResolvers<HttpStream>();
      let now = 0;
      let maxDataFrameBytes = 0;
      const options = {
        clock: { now: () => now, setTimeout: () => () => undefined },
        close: () => undefined,
        outboundWireByteLength: (frame) => frame.length,
        routingOverhead: 0,
        maxWireMessageBytes: 32 * 1024,
        requestTimeoutMs: () => 0,
      } satisfies Omit<MuxOptions, "role" | "send">;
      const client: MuxEngine = new MuxEngine({
        ...options,
        role: "client",
        send: async (bytes) => {
          now++;
          if (decodeFrame(bytes).type === FrameType.HTTP_DATA) maxDataFrameBytes = Math.max(maxDataFrameBytes, bytes.length);
          server.receive(bytes);
        },
      });
      const server = new MuxEngine({
        ...options,
        role: "server",
        send: async (bytes) => { now++; client.receive(bytes); },
        onHttp: (stream) => { stream.accept(); accepted.resolve(stream); },
      });
      try {
        const deviceId = "0123456789abcdef";
        client.authenticate(deviceId);
        server.authenticate(deviceId);
        const upload = client.openHttp({ method: "POST", target: "/upload", headers: [], body: "stream" });
        const peer = await accepted.promise;
        const body = new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(input); controller.close(); },
        });

        const [received] = await Promise.all([new Response(peer.body).arrayBuffer(), upload.sendBody(body)]);
        expect(received.byteLength).toBe(input.length);
        expect(createHash("sha256").update(new Uint8Array(received)).digest("hex"))
          .toBe(createHash("sha256").update(input).digest("hex"));
        expect(maxDataFrameBytes).toBeLessThanOrEqual(MAX_FRAME_BYTES);
      } finally {
        client.carrierLost();
        server.carrierLost();
      }
    },
  ), { numRuns: 50 }); // Each case sends and hashes a multi-megabyte body.
});
