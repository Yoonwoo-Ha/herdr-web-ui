/**
 * A CDP client of the Ovis browser's endpoint (shared/browser-cdp-door.ts), as an agent's own browser tool connects to
 * it: 127.0.0.1, the grant's token as a Bearer header (never in the address), flat sessions. The browser calls
 * (browser-calls.ts) drive the page through it, so every rule of the endpoint and its back holds for them as for any
 * other client: its own tabs only, a tab a person holds makes commands wait, the block list, the tab cap.
 */

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

export class CdpRefused extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
  }
}

export class CdpClosed extends Error {}

export class CdpTimeout extends Error {}

export class CdpClient {
  private next = 1;
  private pending = new Map<number, { done: (result: Record<string, unknown>) => void; failed: (error: Error) => void }>();
  private listeners = new Set<(event: CdpEvent) => void>();
  private closedWith: Error | null = null;
  private onClose = new Set<() => void>();

  private constructor(private socket: WebSocket) {
    socket.addEventListener("message", (message) => this.receive(String(message.data)));
    socket.addEventListener("close", () => this.end(new CdpClosed("The Ovis browser closed the connection.")));
    socket.addEventListener("error", () => this.end(new CdpClosed("The Ovis browser's connection failed.")));
  }

  /** opens the browser-level connection at `url` (`http://127.0.0.1:<port>`), or throws */
  static async connect(url: string, token: string, ms = 5000): Promise<CdpClient> {
    const socket = new WebSocket(`${url.replace(/^http:/, "ws:")}/devtools/browser`, { headers: { Authorization: `Bearer ${token}` } } as unknown as string[]);
    await new Promise<void>((opened, failed) => {
      const timer = setTimeout(() => { socket.close(); failed(new CdpClosed("The Ovis browser did not answer.")); }, ms);
      socket.addEventListener("open", () => { clearTimeout(timer); opened(); }, { once: true });
      socket.addEventListener("close", () => { clearTimeout(timer); failed(new CdpClosed("The Ovis browser refused the connection.")); }, { once: true });
    });
    return new CdpClient(socket);
  }

  get closed(): boolean {
    return this.closedWith !== null;
  }

  whenClosed(listener: () => void): void {
    if (this.closedWith) listener();
    else this.onClose.add(listener);
  }

  /** one command; its result, or a throw: CdpRefused for the browser's error, CdpClosed when the connection ended, a timeout */
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, ms = 30_000): Promise<Record<string, unknown>> {
    if (this.closedWith) return Promise.reject(this.closedWith);
    const id = this.next++;
    return new Promise((done, failed) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        failed(new CdpTimeout(`${method} got no answer in ${Math.round(ms / 1000)} s.`));
      }, ms);
      this.pending.set(id, { done: (result) => { clearTimeout(timer); done(result); }, failed: (error) => { clearTimeout(timer); failed(error); } });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  listen(listener: (event: CdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.socket.close();
    this.end(new CdpClosed("The connection was closed."));
  }

  private receive(text: string): void {
    let message: { id?: unknown; result?: unknown; error?: { message?: unknown; code?: unknown }; method?: unknown; params?: unknown; sessionId?: unknown };
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof message.id === "number") {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      if (message.error) waiting.failed(new CdpRefused(String(message.error.message ?? "Refused."), typeof message.error.code === "number" ? message.error.code : -32000));
      else waiting.done(typeof message.result === "object" && message.result !== null ? message.result as Record<string, unknown> : {});
      return;
    }
    if (typeof message.method !== "string") return;
    const event: CdpEvent = { method: message.method, params: typeof message.params === "object" && message.params !== null ? message.params as Record<string, unknown> : {}, ...(typeof message.sessionId === "string" ? { sessionId: message.sessionId } : {}) };
    for (const listener of this.listeners) listener(event);
  }

  private end(error: Error): void {
    if (this.closedWith) return;
    this.closedWith = error;
    for (const { failed } of this.pending.values()) failed(error);
    this.pending.clear();
    for (const listener of this.onClose) listener();
    this.onClose.clear();
  }
}
