import { expect, test } from "bun:test";
import { fc } from "./property.test-helpers.ts";
import {
  decodeFrame, encodeFrame, FrameType, HTTP_END_FLAGS, LIMITS_V1, MuxProtocolError,
  STREAM_ERRORS, WS_DATA_FLAGS, WS_START_CAPACITY,
} from "./relay-mux.ts";
import type { MuxFrame } from "./relay-mux.ts";

const streamId = fc.integer({ min: 0, max: 0x3fffffff }).map((n) => 2 * n + 1);
const nonemptyBytes = fc.uint8Array({ minLength: 1, maxLength: 96 });
const v1MessageBytes = LIMITS_V1.max_ws_message_bytes;
const spki = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZP40Li_hf5uO5-sEeRjSU-y7ZAaDe_UezLtkBoN79R9Q";

function roundtrip(frame: MuxFrame, offset: number): void {
  const encoded = encodeFrame(frame);
  const buffer = new Uint8Array(offset + encoded.length + 1);
  buffer.set(encoded, offset);
  expect(decodeFrame(buffer.subarray(offset, offset + encoded.length))).toEqual(frame);
}

test("round-trips every mux frame type, including from offset byte views", () => {
  const hex = fc.bigInt({ min: 0n, max: 0xffffffffffffffffn });
  const keyDigit = fc.constantFrom("A", "Z", "f", "0", "-", "_");
  const input = fc.record({
    stream_id: streamId,
    offset: fc.integer({ min: 0, max: 16 }),
    data: nonemptyBytes,
    u64: hex,
    message: fc.string({ unit: fc.constantFrom("x", "é", "한", "😀", "\"", "\\", "\u001b", "\n", "\ud800"), maxLength: 24 }),
    feature: fc.integer({ min: 1, max: 65535 }),
    code: fc.integer({ min: 0, max: 999999 }),
    status: fc.integer({ min: 102, max: 599 }),
    drain_ms: fc.integer({ min: 0, max: 5000 }),
    closeCode: fc.integer({ min: 3000, max: 4999 }),
    alternate: fc.boolean(),
    last: fc.boolean(),
    text: fc.boolean(),
    streamError: fc.constantFrom(...STREAM_ERRORS),
    keyDigit,
  });
  fc.assert(fc.property(input, (value) => {
    const { data, message, alternate, last, keyDigit } = value;
    const device_id = value.u64.toString(16).padStart(16, "0");
    const nonce = keyDigit.repeat(42) + "A";
    const signature = keyDigit.repeat(85) + "A";
    const protocol = "ovis-mux";
    const features = [`feature-${value.feature}`] as const;
    const session = { flags: 0, stream_id: 0 } as const;
    const stream = { flags: 0, stream_id: value.stream_id } as const;
    const target = `/api/pane/read?pane=${device_id}`;
    const headers = alternate ? [["etag", device_id]] as const : [];
    const startFlags = WS_DATA_FLAGS.START | (value.text ? WS_DATA_FLAGS.TEXT : 0);
    const frames: readonly MuxFrame[] = [
      { ...session, type: FrameType.HELLO, payload: { protocol, versions: [value.feature], features, required_features: alternate ? features : [] } },
      { ...session, type: FrameType.WELCOME, payload: { protocol, version: 1, features, limits: LIMITS_V1, nonce, server_version: message, min_supported_client: "0.4.21", relay_protocol: value.feature } },
      { ...session, type: FrameType.AUTH, payload: { scheme: "device-key", device_id, signature } },
      { ...session, type: FrameType.AUTH_OK, payload: { session_id: device_id.repeat(2), device_id, role: alternate ? "watch" : "drive", ...(last ? { relays: ["wss://relay.example"], direct: ["ws://10.0.0.1:1234"] } : {}) } },
      { ...session, type: FrameType.SESSION_ERROR, payload: { code: alternate ? "timeout" : "protocol_error", message } },
      { ...session, type: FrameType.GOAWAY, payload: { code: alternate ? "id_exhausted" : "shutdown", last_open_id: last ? stream.stream_id : 0, drain_ms: value.drain_ms } },
      { ...session, type: FrameType.PING, payload: value.u64 },
      { ...session, type: FrameType.PONG, payload: value.u64 },
      { ...session, type: FrameType.RECEIVED, payload: value.u64 },
      { ...session, type: FrameType.PAIR, payload: { code: String(value.code).padStart(6, "0"), label: message, public_key: spki } },
      { ...session, type: FrameType.PAIR_REQUEST, payload: { label: message, public_key: spki, commitment: nonce } },
      { ...session, type: FrameType.PAIR_CHALLENGE, payload: { nonce } },
      { ...session, type: FrameType.PAIR_REVEAL, payload: { nonce } },
      { ...session, type: FrameType.PAIR_CONFIRM, payload: { confirmed: true } },
      { ...session, type: FrameType.KEY_CHALLENGE, payload: { challenge: nonce } },
      { ...session, type: FrameType.KEY_PROVE, payload: { signature } },
      { ...session, type: FrameType.KEY_PENDING, payload: {} },
      { ...stream, type: FrameType.HTTP_OPEN, payload: { device_id, method: alternate ? "POST" : "GET", target, headers: [["x-request-id", device_id]], body: alternate ? "stream" : "none" } },
      { ...stream, type: FrameType.HTTP_ACCEPT, payload: null },
      { ...stream, type: FrameType.HTTP_HEADERS, payload: { status: value.status, headers } },
      { ...stream, type: FrameType.HTTP_DATA, payload: data },
      { ...stream, type: FrameType.HTTP_END, flags: alternate ? 0 : HTTP_END_FLAGS.STOPPED, payload: { trailers: headers } },
      { ...stream, type: FrameType.HTTP_STOP_REQUEST, payload: null },
      { ...stream, type: FrameType.WS_OPEN, payload: { device_id, target, headers: [], protocols: alternate ? features : [] } },
      { ...stream, type: FrameType.WS_ACCEPT, payload: { protocol: alternate ? features[0] : null, headers } },
      { ...stream, type: FrameType.WS_DATA, flags: startFlags, payload: { data, total_message_bytes: data.length + value.feature } },
      { ...stream, type: FrameType.WS_DATA, flags: startFlags | WS_DATA_FLAGS.END, payload: alternate ? { data, total_message_bytes: data.length } : { data: new Uint8Array(), total_message_bytes: 0 } },
      { ...stream, type: FrameType.WS_DATA, flags: last ? WS_DATA_FLAGS.END : 0, payload: { data } },
      { ...stream, type: FrameType.WS_CLOSE, payload: { code: alternate ? value.closeCode : null, reason: alternate ? message : "", abort: last } },
      { ...stream, type: FrameType.CREDIT, payload: value.u64 },
      { ...stream, type: FrameType.RESET, payload: { code: value.streamError, message } },
    ];
    expect(new Set(frames.map((frame) => frame.type))).toEqual(new Set(Object.values(FrameType)));
    for (const frame of frames) roundtrip(frame, value.offset);
  }));
});

test("round-trips the starting fragment and full length of a large WS message (#2897)", () => {
  fc.assert(fc.property(
    fc.integer({ min: v1MessageBytes + 1, max: 3 * 1024 * 1024 }),
    fc.uint8Array({ minLength: 1, maxLength: WS_START_CAPACITY }),
    streamId,
    (total_message_bytes, data, stream_id) => {
      roundtrip({ type: FrameType.WS_DATA, flags: WS_DATA_FLAGS.START, stream_id, payload: { data, total_message_bytes } }, 3);
    },
  ));
});

test("decodes arbitrary bytes or rejects them with the mux protocol error type", () => {
  const check = (bytes: Uint8Array): void => {
    try {
      decodeFrame(bytes);
    } catch (error) {
      if (!(error instanceof MuxProtocolError)) throw error;
    }
  };
  fc.assert(fc.property(
    fc.uint8Array({ maxLength: 17 * 1024 }),
    fc.constantFrom(...Object.values(FrameType)),
    fc.uint8Array({ maxLength: 256 }),
    (unframed, type, payload) => {
      check(unframed);
      // Also reach payload parsing rather than stopping at the version or stream ID gate.
      const frame = new Uint8Array(8 + payload.length);
      frame.set([1, type, 0, 0, 0, 0, 0, type < FrameType.HTTP_OPEN || type >= FrameType.KEY_CHALLENGE ? 0 : 1]);
      frame.set(payload, 8);
      check(frame);
    },
  ));
});
