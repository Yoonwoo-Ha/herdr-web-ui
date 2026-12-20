import { afterAll, beforeAll } from "bun:test";
import { SocketListeners } from "./socketListeners.fixture.ts";
import { stubGlobals } from "./test-helpers.ts";
import { HerdrSocket } from "./ws.ts";

export class FakeSocket extends SocketListeners<any> {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static last: FakeSocket;
  readyState = FakeSocket.CONNECTING;
  refuse = false;
  readonly sent: { type: string; [key: string]: unknown }[] = [];
  readonly events: string[] = [];
  constructor(readonly url: string) { super(); FakeSocket.last = this; }
  send(data: string): void {
    if (this.refuse) throw new Error("the socket refused the frame");
    const frame = JSON.parse(data);
    this.sent.push(frame);
    this.events.push(`sent:${frame.type}`);
    this.emit("sent", frame);
  }
  nextFrame(type: string): Promise<{ id: number; [key: string]: unknown }> {
    return new Promise((resolve, reject) => {
      const sent = (frame: { type: string; id: number }) => {
        if (frame.type !== type) return;
        this.removeEventListener("sent", sent);
        clearTimeout(timeout);
        resolve(frame);
      };
      const timeout = setTimeout(() => {
        this.removeEventListener("sent", sent);
        reject(new Error(`no ${type} frame`));
      }, 1_000);
      this.addEventListener("sent", sent);
    });
  }
  /** Some sends are synchronous on a known bridge, others wait for the snapshot. */
  firstFrame(type: string) {
    return this.sent.find((frame) => frame.type === type) ?? this.nextFrame(type);
  }
  disconnect(): void { this.closeEvent(1006); }
  closing(): void { this.readyState = 2; }
  closeEvent(code: number): void { this.readyState = 3; this.emit("close", { code }); }
  receiveRaw(data: string): void { this.emit("message", { data }); }
  receiveEvent(event: unknown): void { this.emit("message", event); }
  close(): void { this.readyState = 3; }
  open(): void { this.readyState = 1; this.emit("open", {}); }
  receive(message: unknown): void { this.emit("message", { data: JSON.stringify(message) }); }
  private emit(type: string, event: unknown): void { for (const listener of this.listeners.get(type) ?? []) listener(event); }
}

export function installFakeSockets() {
  let restore: () => void;
  beforeAll(() => { restore = stubGlobals({ WebSocket: FakeSocket, window: globalThis }); });
  afterAll(() => restore());
}

export const snapshot = (features: string[]) => ({ type: "snapshot", snapshot: { workspaces: [], panes: [], agents: [], layouts: [] }, features });

// An omitted snapshot leaves capabilities unknown. An empty list is a known legacy bridge.
export function openSocket(client: HerdrSocket, features?: string[]): FakeSocket {
  client.connect();
  const socket = FakeSocket.last;
  socket.open();
  if (features) socket.receive(snapshot(features));
  return socket;
}

export function testClient(url = "ws://test/ws") {
  const client = new HerdrSocket(url);
  return Object.assign(client, { [Symbol.dispose]: () => client.close() });
}

export function liveClient(features: string[], cols = 100, rows = 30) {
  const client = testClient();
  client.attach("w1:p1", cols, rows);
  const socket = openSocket(client, ["input-ready", ...features]);
  socket.receive({ type: "input-ready", pane_id: "w1:p1" });
  return { client, socket, [Symbol.dispose]: client[Symbol.dispose] };
}
