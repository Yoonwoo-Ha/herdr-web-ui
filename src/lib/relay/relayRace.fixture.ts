import type { RelaySocket } from "../../../shared/relay-channel.ts";

export const PING = '{"type":"ping"}';
export const PONG = '{"type":"pong"}';

/**
 * One relay of a race, as a client socket sees it: it assigns the socket (unless `assign` is false; an object is added
 * to its `assigned` frame, as `{ pc_online: false }`), answers the
 * relay's ping only when the test calls `pong()`, and keeps everything it was sent, so a test can tell that nothing but
 * the ping reached it.
 */
export class RelayStub implements RelaySocket {
  binaryType: BinaryType = "arraybuffer";
  onmessage: RelaySocket["onmessage"] = null;
  onclose: RelaySocket["onclose"] = null;
  onerror: RelaySocket["onerror"] = null;
  readonly sent: (string | ArrayBuffer)[] = [];
  closed: number | null = null;
  readonly pinged = Promise.withResolvers<void>();
  readonly shut = Promise.withResolvers<number>();

  constructor(readonly url: string, readonly log: string[] = [], assign: boolean | Record<string, unknown> = true) {
    if (assign) queueMicrotask(() => this.deliver(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16), ...(assign === true ? {} : assign) })));
  }

  get origin(): string { return new URL(this.url).origin; }
  get readyState(): number { return this.closed === null ? 1 : 3; }

  send(data: string | ArrayBuffer): void {
    if (this.closed !== null) throw new Error("Socket closed");
    this.sent.push(data);
    this.log.push(`${this.origin} ${data === PING ? "ping" : "frame"}`);
    if (data === PING) this.pinged.resolve();
  }

  pong(): void { this.deliver(PONG); }

  deliver(data: string | ArrayBuffer): void {
    if (this.closed === null) this.onmessage?.(new MessageEvent("message", { data }));
  }

  /** the relay ends the socket: `code` as its close says */
  end(code: number): void {
    if (this.closed !== null) return;
    this.closed = code;
    this.shut.resolve(code);
    this.onclose?.(new CloseEvent("close", { code }));
  }

  close(code = 1000): void {
    if (this.closed !== null) return;
    this.closed = code;
    this.shut.resolve(code);
    this.log.push(`${this.origin} closed`);
  }
}

export function relayStubs(log: string[] = [], assign: (origin: string) => boolean | Record<string, unknown> = () => true) {
  const made = new Map<string, RelayStub>();
  const created = new Map<string, ReturnType<typeof Promise.withResolvers<RelayStub>>>();
  const awaited = (origin: string) => created.get(origin) ?? created.set(origin, Promise.withResolvers<RelayStub>()).get(origin)!;
  const socket = (url: string): RelayStub => {
    const stub = new RelayStub(url, log, assign(new URL(url).origin));
    made.set(stub.origin, stub);
    awaited(stub.origin).resolve(stub);
    return stub;
  };
  /** resolves once a socket to `origin` is opened */
  const opened = (origin: string): Promise<RelayStub> => awaited(origin).promise;
  return { socket, made, log, opened, at: (origin: string): RelayStub => {
    const stub = made.get(origin);
    if (!stub) throw new Error(`No socket to ${origin}`);
    return stub;
  } };
}
