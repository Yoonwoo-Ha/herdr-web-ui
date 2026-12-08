import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { WebSocketRoute } from "playwright-core";
import type { createServer } from "../server/index.ts";
import type { RelayService } from "../server/relay/service.ts";

export interface RelayServerTree { dir: string; createServer: typeof createServer; RelayService: typeof RelayService }

export async function relayServerTree(dir = process.env["RELAY_E2E_SERVER_DIR"] || join(import.meta.dir, "..")): Promise<RelayServerTree> {
  const tree = resolve(dir);
  if (!existsSync(join(tree, "server/relay/service.ts"))) throw new Error(`${tree} holds no server/relay/: not a relay-capable server tree`);
  const { createServer } = await import(join(tree, "server/index.ts")) as typeof import("../server/index.ts");
  const { RelayService } = await import(join(tree, "server/relay/service.ts")) as typeof import("../server/relay/service.ts");
  return { dir: tree, createServer, RelayService };
}

/** `frame` sees the upstream message without changing it; `sent` sees the browser's message size, `ended` either side closing. */
export function relayBrowserSocket(ws: WebSocketRoute, address: () => string, frame: (bytes: number, data: string | ArrayBuffer) => void = () => {}, release?: Promise<void>, sent: (bytes: number) => void = () => {}, ended: () => void = () => {}): void {
  const queue: (string | Uint8Array<ArrayBuffer>)[] = [];
  let upstream: WebSocket | null = null;
  let closed = false;
  ws.onMessage((received) => {
    const message = typeof received === "string" ? received : new Uint8Array(received);
    sent(typeof message === "string" ? Buffer.byteLength(message) : message.byteLength);
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(message); else queue.push(message);
  });
  ws.onClose(() => { closed = true; ended(); upstream?.close(); });
  const start = (): void => {
    if (closed) return;
    const socket = new WebSocket(address());
    socket.binaryType = "arraybuffer";
    upstream = socket;
    socket.onopen = () => { for (const message of queue.splice(0)) socket.send(message); };
    socket.onmessage = (event) => {
      frame(typeof event.data === "string" ? Buffer.byteLength(event.data) : (event.data as ArrayBuffer).byteLength, event.data);
      ws.send(typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer));
    };
    socket.onerror = () => { /* The close event carries the browser's network failure. */ };
    socket.onclose = (event) => {
      if (closed) return;
      ended();
      const code = [1005, 1006, 1015].includes(event.code) ? 1011 : event.code;
      ws.close({ code, reason: event.reason || "relay connection lost" });
    };
  };
  if (release) void release.then(start); else start();
}
