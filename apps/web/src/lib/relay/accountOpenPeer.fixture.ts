import type { RelaySocket } from "../../../../../packages/mux/relay-channel.ts";
import type { HoldState } from "../../../../../packages/protocol/account-devices-api.ts";
import { generateKeyPair, openDaemonSecureChannel, type Transport } from "../../../../../packages/mux/relay-e2ee.ts";
import { decodeFrame, encodeFrame, FrameType, LIMITS_V1, MuxProtocolError, RELAY_PROTOCOL, type MuxFrame } from "../../../../../packages/mux/relay-mux.ts";

export function accountOpenRefusalFrame(code: "held" | "not_listed" | "admission" | "auth_revoked" | "account_unreachable" | "account_readd_required", message: string, hold?: HoldState): Uint8Array {
  const payload = { code, message, ...(hold === undefined ? {} : { hold }) };
  const frame = { type: FrameType.SESSION_ERROR, stream_id: 0, flags: 0, payload: { code: "auth_revoked" as const, message } } as const;
  try {
    return encodeFrame({ ...frame, payload: Object.assign({ ...frame.payload }, payload) });
  } catch (error) {
    if (!(error instanceof MuxProtocolError) || error.code !== "protocol_error" || code === "auth_revoked") throw error;
    // Before S2-25 the encoder also rejects these codes. Keep its envelope so the newer peer's reply reaches the client.
    const body = new TextEncoder().encode(JSON.stringify(payload));
    const envelope = encodeFrame(frame).subarray(0, 8);
    const bytes = new Uint8Array(envelope.length + body.length);
    bytes.set(envelope);
    bytes.set(body, envelope.length);
    return bytes;
  }
}

export function accountOpenPeer(identity: ReturnType<typeof generateKeyPair>, peer: {
  readonly features: readonly string[];
  readonly auth: (frame: Extract<MuxFrame, { type: typeof FrameType.AUTH }>) => Uint8Array;
  readonly hello?: (frame: Extract<MuxFrame, { type: typeof FrameType.HELLO }>) => void;
  readonly pair?: (frame: Extract<MuxFrame, { type: typeof FrameType.PAIR }>) => Uint8Array | Promise<Uint8Array>;
  /** the Ovis this PC says it runs */
  readonly version?: string;
  /** says who it is before HELLO, as a PC from 0.5.0 to 0.5.17 does unless its QR code is open */
  readonly provisional?: boolean;
}): RelaySocket & { sendFrame(frame: MuxFrame): Promise<void> } {
  const nonce = Buffer.alloc(32, 7).toString("base64url");
  const welcome = (features: readonly string[], provisional = false) => encodeFrame({
    type: FrameType.WELCOME, stream_id: 0, flags: 0, payload: {
      protocol: "ovis-mux", version: 1, limits: LIMITS_V1, nonce, features,
      server_version: peer.version ?? "1.0.0", relay_protocol: RELAY_PROTOCOL, min_supported_client: "0.0.0",
      ...(provisional ? { provisional: true as const } : {}),
    },
  });
  let closed = false;
  const deliver = (data: string | ArrayBuffer): void => {
    if (!closed) socket.onmessage?.(new MessageEvent("message", { data }));
  };
  const daemon: Transport = {
    onmessage: null, onclose: null, onerror: null,
    send: deliver, close: (code, reason) => socket.close(code, reason),
  };
  const socket: RelaySocket & { sendFrame(frame: MuxFrame): Promise<void> } = {
    binaryType: "arraybuffer", get readyState() { return closed ? 3 : 1; },
    onmessage: null, onclose: null, onerror: null,
    send(data) { if (!closed) daemon.onmessage?.({ data, isBinary: typeof data !== "string" }); },
    async sendFrame(frame) { await (await opening).send(encodeFrame(frame).slice().buffer); },
    close(code = 1000, reason = "") {
      if (closed) return;
      closed = true;
      daemon.onclose?.(code, reason);
      socket.onclose?.(new CloseEvent("close", { code, reason }));
    },
  };
  const opening = openDaemonSecureChannel(daemon, {
    daemonKeyPair: identity,
    events: { onmessage: (data) => {
      if (!(data instanceof ArrayBuffer)) throw new TypeError("Expected mux bytes");
      const frame = decodeFrame(new Uint8Array(data));
      let reply: Uint8Array | Promise<Uint8Array> | undefined;
      switch (frame.type) {
        case FrameType.HELLO:
          peer.hello?.(frame);
          if (frame.payload.required_features.some((feature) => !peer.features.includes(feature))) {
            reply = encodeFrame({ type: FrameType.SESSION_ERROR, stream_id: 0, flags: 0, payload: { code: "unsupported_extension", message: "" } });
          } else {
            reply = welcome(peer.features);
          }
          break;
        case FrameType.AUTH: reply = peer.auth(frame); break;
        case FrameType.PAIR: reply = peer.pair?.(frame); break;
        case FrameType.WELCOME:
        case FrameType.AUTH_OK:
        case FrameType.KEY_CHALLENGE:
        case FrameType.KEY_PROVE:
        case FrameType.KEY_PENDING:
        case FrameType.SESSION_ERROR:
        case FrameType.GOAWAY:
        case FrameType.PING:
        case FrameType.PONG:
        case FrameType.RECEIVED:
        case FrameType.HTTP_OPEN:
        case FrameType.HTTP_ACCEPT:
        case FrameType.HTTP_HEADERS:
        case FrameType.HTTP_DATA:
        case FrameType.HTTP_END:
        case FrameType.HTTP_STOP_REQUEST:
        case FrameType.WS_OPEN:
        case FrameType.WS_ACCEPT:
        case FrameType.WS_DATA:
        case FrameType.WS_CLOSE:
        case FrameType.CREDIT:
        case FrameType.RESET:
        default: return;
      }
      if (reply !== undefined) void Promise.all([opening, reply]).then(([secure, bytes]) => secure.send(bytes.slice().buffer)).catch(() => socket.close());
    } },
  });
  if (peer.provisional) void opening.then((secure) => secure.send(welcome([], true).slice().buffer)).catch(() => socket.close());
  queueMicrotask(() => deliver(JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) })));
  return socket;
}
