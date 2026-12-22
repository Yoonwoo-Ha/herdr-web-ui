import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { connectionData, type Client } from "./connections.ts";
import { createPendingDelivery } from "./pending.ts";

/** A single pane's write queue. A completed dispatch may start the next one in its finally block. */
export function serialLane() {
  let tail: Promise<unknown> = Promise.resolve();
  function serialize<T>(_pane: string, task: () => T | Promise<T>) {
    const run = tail.catch(() => {}).then(task);
    tail = run;
    return run;
  }
  async function settled() {
    // A marker runs behind the current write, including its rejection handler.
    // If that write queued a follow-up, the marker is no longer last.
    let marker;
    do {
      marker = serialize("", () => {});
      await marker;
    } while (tail !== marker);
  }
  return { serialize, settled, current: () => tail };
}

/** A fresh sighting for a pane that still has its original terminal and browser attachment. */
export function attachedFacts(cols = 120) {
  return {
    attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true,
    claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols,
  };
}

type Delivery = Parameters<typeof createPendingDelivery>[0];
type AttachedOptions = Partial<Pick<Delivery, "options" | "attachments" | "authorizeSocket" | "queueHeld" | "cardWaiting" | "submitText" | "omo" | "clientSnapshot" | "laneBusy">> & {
  paneId?: string;
  deadline?: number;
  facts?: ReturnType<typeof attachedFacts>;
};

/** One attached page. Read the pane again at every snapshot so the test can change its owner or session mid-write. */
export function attachedQueue(
  read: () => Pick<HerdrPane, "pane_id" | "terminal_id" | "agent" | "agent_status">,
  receive: (frame: ServerMessage) => void,
  { paneId = "p", deadline = 1_000, facts = attachedFacts(), ...hooks }: AttachedOptions = {},
) {
  const clients = new Set<Client>();
  const connect = (deviceId?: string, receiptResumeId?: string): Client => {
    const client: Client = {
      data: connectionData({ deviceId, readOnly: false }), readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0, close() {},
      send(raw) { receive(JSON.parse(raw) as ServerMessage); return 1; },
    };
    client.data.attached.set(paneId, { keepSize: false, ...(receiptResumeId !== undefined ? { receiptResumeId } : {}) });
    clients.add(client);
    return client;
  };
  const owner = connect();
  const { serialize, settled } = serialLane();
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients, attachments: new Map(), serialize,
    sight: () => ({ origin: null, pty: null, claim: null, facts: () => facts, write() {} }),
    lastTyped: new Map(), submitText: async () => {}, authorizeSocket() {},
    clientSnapshot: async () => ({ panes: [read()] }) as SessionSnapshot,
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: deadline, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    ...hooks,
  });
  const disconnect = (client: Client) => { clients.delete(client); delivery.closeConnection(client); };
  return { owner, delivery, settled, serialize, connect, disconnect };
}
