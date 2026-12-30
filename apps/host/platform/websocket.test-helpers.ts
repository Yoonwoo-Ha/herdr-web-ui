/** Bun takes handshake headers; lib.dom's browser constructor does not list them. */
export const withHeaders = (headers: Record<string, string>) => (url: string) =>
  new (WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket)(url, { headers });

/** Collects frames from a test host until the requested reply arrives. */
export class TestSocket {
  readonly seen: any[] = [];
  protected readonly ws: WebSocket;
  private readonly subscribers = new Set<(message: Record<string, unknown>) => void>();
  protected constructor(port: number) {
    this.ws = new WebSocket(`ws://localhost:${port}/ws`);
    this.ws.addEventListener("message", (event) => {
      const message: Record<string, unknown> = JSON.parse(String((event as MessageEvent).data));
      this.seen.push(message);
      for (const subscriber of this.subscribers) subscriber(message);
    });
  }
  protected async ready(): Promise<this> {
    await new Promise<void>((resolve) => this.ws.addEventListener("open", () => resolve(), { once: true }));
    await this.waitFor((message) => message.type === "snapshot");
    return this;
  }
  async waitFor(predicate: (message: any) => boolean, ms = 15_000): Promise<any> {
    const found = this.seen.find(predicate);
    if (found) return found;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.subscribers.delete(subscriber);
        reject(new Error(`frame not received within ${ms}ms`));
      }, ms);
      const subscriber = (message: Record<string, unknown>) => {
        if (!predicate(message)) return;
        clearTimeout(timeout);
        this.subscribers.delete(subscriber);
        resolve(message);
      };
      this.subscribers.add(subscriber);
    });
  }
  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }
  close(code?: number): void {
    this.ws.close(code);
  }
}
