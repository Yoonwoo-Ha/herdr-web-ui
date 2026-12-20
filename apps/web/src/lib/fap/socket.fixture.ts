import type { WebSocketLike } from "../transport.ts";
import { linkSupport, type LinkSupportHandle } from "./support.ts";

type Frame = Record<string, unknown>;

/** The real client talks to an in-memory socket. Tests choose when to accept, refuse or reply. */
export function fakeSocket() {
  const sent: Frame[] = [];
  const waiters: ((frame: Frame) => void)[] = [];
  let closedCount = 0;
  const socket = {
    CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3,
    readyState: 0, bufferedAmount: 0, binaryType: "blob" as BinaryType,
    onopen: null as ((event: Event) => void) | null,
    onmessage: null as ((event: MessageEvent) => void) | null,
    onclose: null as ((event: CloseEvent) => void) | null,
    onerror: null as ((event: Event) => void) | null,
    send(data: string) {
      const frame = JSON.parse(data) as Frame;
      const waiter = waiters.shift();
      if (waiter) waiter(frame);
      else sent.push(frame);
    },
    close() {
      closedCount++;
      socket.readyState = 3;
      socket.onclose?.({ code: 1000 } as CloseEvent);
    },
    addEventListener() {}, removeEventListener() {},
  };
  function answer(frame: object) {
    socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
  }
  return {
    socket: socket as unknown as WebSocketLike,
    get closedCount() { return closedCount; },
    open() {
      socket.readyState = 1;
      socket.onopen?.({} as Event);
    },
    refuse() {
      socket.readyState = 3;
      socket.onerror?.({} as Event);
      socket.onclose?.({ code: 1006 } as CloseEvent);
    },
    answer,
    reply(id: unknown, result: unknown) { answer({ jsonrpc: "2.0", id, result }); },
    event(sub: unknown, event: object) { answer({ jsonrpc: "2.0", method: "event", params: { sub, event } }); },
    next: () => sent.length ? Promise.resolve(sent.shift()!) : new Promise<Frame>((resolve) => waiters.push(resolve)),
    unread: () => sent.length,
  };
}

export function socketSupport(fake: ReturnType<typeof fakeSocket>, probe = async () => 426) {
  return linkSupport(() => {
    queueMicrotask(() => fake.open());
    return fake.socket;
  }, probe, () => true);
}

/** Refuse the first connection, then open a fresh socket on each manual retry. */
export function retrySupport() {
  let attempts = 0;
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const support: LinkSupportHandle = {
    async connect(bootId) {
      if (++attempts === 1) throw new Error("network unreachable");
      const fake = fakeSocket();
      sockets.push(fake);
      return socketSupport(fake).connect(bootId);
    },
    reset() {},
  };
  return { support, sockets };
}
