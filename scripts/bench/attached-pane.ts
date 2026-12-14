import type { ClientMessage, ServerMessage } from "../../packages/protocol/protocol.ts";
import { submitFrame } from "../../packages/protocol/submit.ts";
import type { OvisTransport } from "../../packages/sdk/core.ts";

/**
 * A connection that keeps a pane attached, as a browser with the pane open does. The host types a queued message only
 * through a connection that still has the pane attached, so a sender that queued and left would measure its own
 * leaving, not the queue.
 */
export interface AttachedPane {
  /** Queues `text` behind the agent's turn: "ok" once the host holds it, else the code it refused with. */
  queue(text: string): Promise<string>;
  close(): void;
}

export function attachPane(transport: OvisTransport, paneId: string, timeoutMs = 15_000): Promise<AttachedPane> {
  return new Promise<AttachedPane>((resolve, reject) => {
    const socket = transport.openSocket("/ws");
    const receipts = new Map<number, (receipt: string) => void>();
    const send = (frame: ClientMessage): void => socket.send(JSON.stringify(frame));
    let requests = 0;
    let asked = false;
    const limit = setTimeout(() => {
      socket.close();
      reject(new Error(`pane ${paneId} was not ready for input within ${timeoutMs} ms`));
    }, timeoutMs);
    socket.onmessage = (event: { data: unknown }) => {
      const frame = JSON.parse(String(event.data)) as ServerMessage;
      if ((frame.type === "snapshot" || frame.type === "features") && !asked) {
        asked = true;
        send({ type: "attach", pane_id: paneId, cols: 80, rows: 24, keep_size: true });
      } else if (frame.type === "input-ready" && frame.pane_id === paneId && frame.ready !== false) {
        clearTimeout(limit);
        resolve({
          queue: (text) => new Promise<string>((answered) => {
            const id = ++requests;
            const late = setTimeout(() => answered("no_receipt"), timeoutMs);
            receipts.set(id, (receipt) => { clearTimeout(late); answered(receipt); });
            send(submitFrame(id, paneId, text, { delivery: "queue" }));
          }),
          close: () => socket.close(),
        });
      } else if (frame.type === "submit-result") {
        receipts.get(frame.id)?.(frame.ok ? "ok" : String(frame.code ?? "refused"));
      }
    };
  });
}
