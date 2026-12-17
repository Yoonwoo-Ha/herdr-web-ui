import { MACHINE_ACTIONS } from "../protocol/machines.ts";
import type { ClientMessage, ClientRole, ServerMessage } from "../protocol/socket-frames.ts";
import type { OvisSocketCloseEvent, OvisSocketMessageEvent, OvisTransport, OvisWebSocketLike } from "./transport.ts";

export type OvisFrameHandler = (frame: ServerMessage) => void;

export interface OvisChannelHandlers {
  /** Also called on subscription when the transport returned an already open socket. */
  opened?(): void;
  /** Traffic counts for idle detection even when a frame cannot be decoded. */
  activity?(): void;
  frame?: OvisFrameHandler;
  error?(): void;
  closed?(code: number, reason: string): void;
}

interface SocketEvents {
  open: unknown;
  message: OvisSocketMessageEvent;
  error: unknown;
  close: OvisSocketCloseEvent;
}

type Socket = OvisWebSocketLike & {
  addEventListener?<K extends keyof SocketEvents>(type: K, handle: (event: SocketEvents[K]) => void): void;
  removeEventListener?<K extends keyof SocketEvents>(type: K, handle: (event: SocketEvents[K]) => void): void;
};

type Handlers = { [K in keyof SocketEvents]: (event: SocketEvents[K]) => void };

// A subscriber can fail after its send has synchronously queued replies and a close.
// Deliver the complete batch to peers and retire the channel before reporting the first error.
function deliver<T>(batch: readonly T[], visit: (item: T) => void): void {
  let failure: { error: unknown } | undefined;
  for (const item of batch) {
    try { visit(item); }
    catch (error) { failure ??= { error }; }
  }
  if (failure) throw failure.error;
}

function inOrder(handlers: Handlers): Handlers {
  const queue: (() => void)[] = [];
  const ordered = <E>(handle: (event: E) => void) => (event: E) => {
    queue.push(() => handle(event));
    if (queue.length > 1) return;
    try { deliver(queue, task => task()); }
    finally { queue.length = 0; }
  };
  return {
    open: ordered(handlers.open),
    message: ordered(handlers.message),
    error: ordered(handlers.error),
    close: ordered(handlers.close),
  };
}

// The browser, the relay and the demo offer listeners. A custom SDK transport may only
// implement the four handler properties. Bind exactly one way, including on sockets offering both.
function listen(socket: Socket, callbacks: Handlers): () => void {
  const handlers = inOrder(callbacks);
  if (socket.addEventListener && socket.removeEventListener) {
    socket.addEventListener("open", handlers.open);
    socket.addEventListener("message", handlers.message);
    socket.addEventListener("error", handlers.error);
    socket.addEventListener("close", handlers.close);
    return () => {
      socket.removeEventListener?.("open", handlers.open);
      socket.removeEventListener?.("message", handlers.message);
      socket.removeEventListener?.("error", handlers.error);
      socket.removeEventListener?.("close", handlers.close);
    };
  }
  socket.onopen = handlers.open;
  socket.onmessage = handlers.message;
  socket.onerror = handlers.error;
  socket.onclose = handlers.close;
  return () => {
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
  };
}

function decodeFrame(event: OvisSocketMessageEvent): ServerMessage | null {
  try {
    const frame = JSON.parse(String(event.data)) as ServerMessage;
    return frame && typeof frame === "object" && typeof frame.type === "string" ? frame : null;
  } catch {
    return null;
  }
}

const OPEN = 1;

/**
 * One native /ws connection. All subscribers share its frame order, role and lifetime.
 * A reconnect owns a fresh channel. No outbound frame is held for a future connection.
 */
export class OvisChannel {
  private readonly socket: OvisWebSocketLike;
  private readonly unlisten: () => void;
  private readonly subscribers = new Set<OvisChannelHandlers>();
  private opened: boolean;
  private retired = false;
  private ended = false;
  private machineEvents: boolean | null = null;
  private notify = false;

  constructor(transport: Pick<OvisTransport, "openSocket">, path: string) {
    this.socket = transport.openSocket(path);
    this.opened = this.socket.readyState === OPEN;
    this.unlisten = listen(this.socket, {
      open: () => {
        if (this.retired || this.opened) return;
        this.opened = true;
        deliver([...this.subscribers], sub => sub.opened?.());
      },
      message: event => this.receive(event),
      error: () => {
        if (!this.retired) deliver([...this.subscribers], sub => sub.error?.());
      },
      close: event => {
        if (this.ended) return;
        const subscribers = [...this.subscribers];
        this.finish();
        deliver(subscribers, sub => sub.closed?.(event.code ?? 1006, event.reason ?? ""));
      },
    });
  }

  get readyState(): number { return this.socket.readyState; }
  get bufferedAmount(): number { return this.socket.bufferedAmount ?? 0; }

  subscribe(handlers: OvisChannelHandlers): () => void {
    if (this.ended) return () => {};
    this.subscribers.add(handlers);
    if (!this.retired && this.opened && this.readyState === OPEN) {
      try { handlers.opened?.(); }
      catch (error) { this.subscribers.delete(handlers); throw error; }
    }
    return () => { this.subscribers.delete(handlers); };
  }

  private receive(event: OvisSocketMessageEvent): void {
    if (this.retired) return;
    const subscribers = [...this.subscribers];
    const frame = decodeFrame(event);
    // Roster subscriptions depend only on the transport's offer. They never confer
    // input authority or prove which runtime owns a pane.
    if (frame?.type === "features" || frame?.type === "snapshot") {
      const offered = Array.isArray(frame.features) ? frame.features : [];
      this.machineEvents = offered.includes("machine-events");
      this.notify = offered.includes("machine-events-notify");
    }
    deliver(subscribers, sub => {
      sub.activity?.();
      if (frame) sub.frame?.(frame);
    });
  }

  /** False when disconnected. A transport write failure is reported to the caller. */
  send(frame: ClientMessage): boolean {
    if (this.retired || this.readyState !== OPEN) return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  setRole(mode: ClientRole): boolean {
    return this.send({ type: "role", mode });
  }

  /** Null until this connection advertises its capabilities. */
  get machineEventsAvailable(): boolean | null { return this.retired ? null : this.machineEvents; }
  get machineEventsNotify(): boolean { return !this.retired && this.notify; }

  /** Subscribe on this same socket. A host offering notices can send revisions instead of full rosters. */
  setMachineEvents(enabled: boolean, notify = false): boolean {
    if (!this.machineEventsAvailable) return false;
    return this.send({
      type: "machine-events", enabled, compact_agents: true, actions: MACHINE_ACTIONS, browser_panels: true,
      ...(notify && this.machineEventsNotify ? { notify: true } : {}),
    });
  }

  /** Stop reading a replaced connection while retaining its eventual close code. */
  retire(): void { this.retired = true; }

  /** Request a graceful close. In-flight replies can still arrive before the close event. */
  close(code?: number, reason?: string): void {
    this.socket.close(code, reason);
  }

  private finish(): void {
    this.ended = this.retired = true;
    this.unlisten();
    this.subscribers.clear();
  }

  /** Drop all listeners immediately when an owner is done, even if close never fires. */
  dispose(code?: number, reason?: string): void {
    if (this.ended) return;
    this.finish();
    try { this.close(code, reason); } catch { /* Already detached. */ }
  }
}
