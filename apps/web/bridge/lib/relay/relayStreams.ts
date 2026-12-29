/**
 * The relay transport's WebSocket and EventSource, each over one mux stream of the carrier up when it opened
 * (transport.ts): what HerdrSocket and the event readers use in place of the browser's own.
 */
import type { WsStream } from "../../../../../packages/mux/relay-mux-engine.ts";
import type { EventSourceLike, Transport, WebSocketLike } from "../transport.ts";

/** The mux queues at most 4 MiB of outgoing payload across streams: a socket holds no more than that waiting to reach it. */
const WS_SEND_QUEUE_LIMIT = 4 * 1024 * 1024;

const WS_SEND_QUEUE_MESSAGES = 16_384;

export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) { bytes += 4; index++; }
    else bytes += 3; // a lone surrogate encodes as U+FFFD
  }
  return bytes;
}

/** Property handlers occupy the listener position of their first non-null assignment. */
function eventProperties(target: EventTarget, names: readonly string[]): void {
  for (const name of names) {
    let handler: EventListener | null = null;
    const listener = (event: Event): void => { handler?.call(target, event); };
    Object.defineProperty(target, `on${name}`, {
      configurable: true, enumerable: true,
      get: () => handler,
      set: (value: EventListener | null) => {
        if (value === null) target.removeEventListener(name, listener);
        else if (handler === null) target.addEventListener(name, listener);
        handler = value;
      },
    });
  }
}

export class RelayWebSocket extends EventTarget implements WebSocketLike {
  override addEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    super.addEventListener(type, listener, options);
  }
  override removeEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void, options?: boolean | EventListenerOptions): void;
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void;
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
    super.removeEventListener(type, listener, options);
  }
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  private state: number = this.CONNECTING;
  /**
   * CLOSING as soon as the relay carrier is no longer open, before its close reaches this stream:
   * HerdrSocket reads it as disconnected, so typing stays a draft instead of going into a socket
   * that drops it.
   */
  get readyState(): number { return this.state === this.OPEN && !this.carrier() ? this.CLOSING : this.state; }
  binaryType: BinaryType = "blob";
  declare onopen: WebSocketLike["onopen"];
  declare onmessage: WebSocketLike["onmessage"];
  declare onclose: WebSocketLike["onclose"];
  declare onerror: WebSocketLike["onerror"];
  private stream: WsStream | undefined;
  private pendingBytes = 0;
  private waiting = 0;
  private outgoing = Promise.resolve();
  private events = Promise.resolve();
  get bufferedAmount(): number { return this.pendingBytes + (this.stream?.getBufferedAmount() ?? 0); }

  constructor(private readonly open: () => WsStream, private readonly carrier: () => boolean = () => true, private readonly sent: () => void = () => {}) {
    super();
    eventProperties(this, ["open", "message", "close", "error"]);
    // Browser socket events are asynchronous even when a test carrier answers synchronously.
    queueMicrotask(() => {
      if (this.state !== this.CONNECTING) return;
      try {
        const stream = this.open();
        this.stream = stream;
        stream.onAccept = () => { void this.enqueue(() => {
          if (this.state !== this.CONNECTING) return;
          this.state = this.OPEN;
          this.emit(new Event("open"));
        }); };
        stream.onMessage = (data) => this.enqueue(() => {
          if (this.state !== this.OPEN && this.state !== this.CLOSING) return;
          this.emit(new MessageEvent("message", { data: typeof data === "string" ? data
            : this.binaryType === "blob" ? new Blob([data.slice().buffer]) : data.slice().buffer }));
        });
        stream.onClose = (event) => {
          stream.rejection?.reset();
          void this.enqueue(() => this.finish(event.code, event.reason, event.clean));
        };
      } catch { void this.enqueue(() => this.finish(1006, "", false)); }
    });
  }

  private enqueue(action: () => void): Promise<void> {
    this.events = this.events.then(action);
    return this.events;
  }

  private emit(event: Event): void {
    this.dispatchEvent(event);
  }

  private finish(code: number, reason: string, clean: boolean): void {
    if (this.state === this.CLOSED) return;
    this.state = this.CLOSED;
    // Discarded sends still count after close, even though their payloads are never queued.
    if (code === 1006) this.emit(new Event("error"));
    this.emit(new CloseEvent("close", { code, reason, wasClean: clean }));
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.state === this.CONNECTING) throw new DOMException("Socket is connecting", "InvalidStateError");
    const size = typeof data === "string" ? utf8Length(data) : data instanceof Blob ? data.size : data.byteLength;
    this.sent();
    if (this.readyState !== this.OPEN) { this.pendingBytes += size; return; }
    const stream = this.stream;
    if (!stream) return;
    this.pendingBytes += size;
    if (this.pendingBytes > WS_SEND_QUEUE_LIMIT || this.waiting >= WS_SEND_QUEUE_MESSAGES) {
      // As a browser's socket whose send buffer is full: it fails, nothing still waiting is sent,
      // and what the mux had not sent yet stays counted once the reset discards it.
      this.state = this.CLOSING;
      this.pendingBytes += stream.getBufferedAmount();
      this.stream = undefined;
      stream.reset("resource_exhausted");
      void this.enqueue(() => this.finish(1006, "", false));
      return;
    }
    this.waiting++;
    // Capture the stream now. Neither Blob conversion nor backpressure can replay on a new mux.
    const message = typeof data === "string" || data instanceof Blob ? data : ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : new Uint8Array(data).slice();
    this.outgoing = this.outgoing.then(async () => {
      const bytes = message instanceof Blob ? new Uint8Array(await message.arrayBuffer()) : message;
      if (stream.live && this.state !== this.CLOSED) {
        this.pendingBytes -= size;
        stream.send(bytes);
      }
    }).catch(() => this.finish(1006, "", false)).finally(() => { this.waiting--; });
  }

  close(code?: number, reason = ""): void {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) throw new DOMException("Invalid close code", "InvalidAccessError");
    if (new TextEncoder().encode(reason).length > 123) throw new DOMException("Close reason is too long", "SyntaxError");
    if (this.state === this.CLOSED || this.state === this.CLOSING) return;
    const connecting = this.state === this.CONNECTING;
    this.state = this.CLOSING;
    if (connecting) {
      this.stream?.reset();
      void this.enqueue(() => this.finish(1006, "", false));
    } else {
      this.outgoing = this.outgoing.then(() => { this.stream?.close(code ?? null, reason); });
    }
  }
}

export const SSE_BUFFER_LIMIT = 1024 * 1024;

const eventStreams = new WeakSet<RequestInit>();

/** `init` as an event stream's request (isEventStream). */
export function asEventStream(init: RequestInit): RequestInit { eventStreams.add(init); return init; }

/** Whether `init` is an event stream's request: it never counts as a request under way. */
export function isEventStream(init: RequestInit | undefined): boolean { return init !== undefined && eventStreams.has(init); }

export class RelayEventSource extends EventTarget implements EventSourceLike {
  override addEventListener<K extends keyof EventSourceEventMap>(type: K, listener: (event: EventSourceEventMap[K]) => void, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    super.addEventListener(type, listener, options);
  }
  readyState = 0;
  declare onopen: EventSourceLike["onopen"];
  declare onmessage: EventSourceLike["onmessage"];
  declare onerror: EventSourceLike["onerror"];
  private readonly abort = new AbortController();

  constructor(transport: Transport, url: string) {
    super();
    eventProperties(this, ["open", "message", "error"]);
    void this.read(transport, url).catch(() => {
      if (this.readyState === 2) return;
      this.readyState = 2;
      this.abort.abort();
      this.emit(new Event("error"));
    });
  }

  private emit(event: Event): void {
    this.dispatchEvent(event);
  }

  private async read(transport: Transport, url: string): Promise<void> {
    const response = await transport.fetch(url, asEventStream({ signal: this.abort.signal, headers: { accept: "text/event-stream" } }));
    if (this.readyState === 2) { await response.body?.cancel(); return; }
    if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream" || !response.body) {
      await response.body?.cancel();
      throw new TypeError("Invalid relay event stream");
    }
    this.readyState = 1;
    this.emit(new Event("open"));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let line = "";
    let data = "";
    let type = "";
    let id = "";
    let skipLf = false;
    const consume = (): void => {
      if (!line) {
        if (data) this.emit(new MessageEvent(type || "message", { data: data.slice(0, -1), lastEventId: id, origin: new URL(url, "https://relay.ovis.invalid").origin }));
        data = ""; type = "";
      } else {
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "data") data += value + "\n";
        else if (field === "event") type = value;
        else if (field === "id" && !value.includes("\0")) id = value;
      }
      line = "";
    };
    try {
      while (this.readyState === 1) {
        const next = await reader.read();
        if (next.done) throw new TypeError("Relay event stream ended");
        for (const character of decoder.decode(next.value, { stream: true })) {
          if (this.readyState !== 1) return;
          if (skipLf) { skipLf = false; if (character === "\n") continue; }
          if (character === "\r" || character === "\n") { consume(); skipLf = character === "\r"; }
          else line += character;
          if (line.length + data.length + type.length + id.length > SSE_BUFFER_LIMIT) throw new TypeError("Relay event exceeds buffer limit");
        }
      }
    } finally { await reader.cancel(); reader.releaseLock(); }
  }

  close(): void { this.readyState = 2; this.abort.abort(); }
}
