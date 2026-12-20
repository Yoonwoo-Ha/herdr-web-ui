import type { OvisWebSocketLike } from "./transport.ts";

/** JSON transport with browser close-code checks and a separate peer close. */
export class FakeSocket implements OvisWebSocketLike {
  readonly CONNECTING = 0 as const;
  readonly OPEN = 1 as const;
  readonly CLOSING = 2 as const;
  readonly CLOSED = 3 as const;
  readyState: number = this.CONNECTING;
  onopen: OvisWebSocketLike["onopen"] = null;
  onmessage: OvisWebSocketLike["onmessage"] = null;
  onclose: OvisWebSocketLike["onclose"] = null;
  onerror: OvisWebSocketLike["onerror"] = null;
  readonly sent: Record<string, unknown>[] = [];
  closedWith: { code?: number; reason?: string } | undefined;

  constructor(private readonly onSend?: (frame: Record<string, unknown>, socket: FakeSocket) => void) {}

  open(): void {
    this.readyState = this.OPEN;
    this.onopen?.({});
  }

  openSoon(): this {
    queueMicrotask(() => this.open());
    return this;
  }

  receive(frame: unknown): void {
    this.receiveRaw(JSON.stringify(frame));
  }

  receiveRaw(data: string): void {
    this.onmessage?.({ data });
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    const raw = typeof data === "string" ? data : new TextDecoder().decode(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    this.sent.push(parsed);
    this.onSend?.(parsed, this);
  }

  /** As a browser WebSocket does: script may close only with 1000 or 3000-4999. */
  close(code?: number, reason?: string): void {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
      throw new Error(`InvalidAccessError: close code ${code} is not allowed from script`);
    }
    this.serverClose(code, reason);
  }

  /** The peer (or network) ends the socket, with any code. */
  serverClose(code?: number, reason?: string): void {
    if (this.readyState === this.CLOSED) return;
    this.readyState = this.CLOSED;
    this.closedWith = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
    this.onclose?.(this.closedWith);
  }
}

// The full handshake used by the domain and surface fixtures. The expected requests stay in each test.
export const operateOps = [
  "harnesses", "models", "thread_list", "thread_create", "thread_read", "thread_send",
  "thread_interrupt", "thread_retract", "thread_set_model", "thread_set_reasoning",
  "thread_config_get", "thread_config_set", "thread_rename", "thread_close",
  "request_answer", "entity_cancel", "sessions",
];
