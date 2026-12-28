import type { ScriptedTerminal } from "../ways/terminal.ts";

/** The two ends of one terminal connection. Queue both directions so the listener is installed before a reply. */
export function socket(terminal: ScriptedTerminal, query: URLSearchParams): WebSocket {
  query.delete("packed");
  const client = {
    readyState: 1,
    onmessage: null as ((event: MessageEvent) => void) | null,
    send(message: string | Uint8Array) {
      queueMicrotask(() => { if (client.readyState === 1) terminal.message(wire, message); });
    },
    close: () => { client.readyState = 3; terminal.close(wire); },
  };
  const wire = {
    data: { terminal, query }, close: client.close, terminate: client.close,
    send(message: string | Uint8Array<ArrayBuffer>) {
      const data = typeof message === "string" ? message : message.slice().buffer;
      queueMicrotask(() => { if (client.readyState === 1) client.onmessage?.(new MessageEvent("message", { data })); });
    },
  };
  queueMicrotask(() => { if (client.readyState === 1) terminal.open(wire); });
  return client as unknown as WebSocket;
}
