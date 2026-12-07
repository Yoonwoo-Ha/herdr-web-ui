import { expect, it } from "bun:test";
import { act } from "react";
import { fakeIndexedDB } from "../indexedDB.fake.ts";
import { openPage } from "../page.fixture.ts";
import { getTransport, setTransport, type WebSocketLike } from "../transport.ts";
import { indexedDeviceStore } from "./device.ts";
import { otherPcId } from "./otherPcs.ts";
import { shellOtherPcs } from "./otherPcsShell.ts";
import { RelayTransport } from "./transport.ts";

class FakeSocket extends EventTarget implements WebSocketLike {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly readyState = 1;
  readonly bufferedAmount = 0;
  binaryType: BinaryType = "arraybuffer";
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
  send() {}
  close() {}
  override addEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) { super.addEventListener(type, listener, options); }
  override removeEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void, options?: boolean | EventListenerOptions): void;
  override removeEventListener(type: string, listener: EventListener, options?: boolean | EventListenerOptions) { super.removeEventListener(type, listener, options); }
  tell(message: object) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
}

const serverId = "a".repeat(32);
const pane = { pane_id: "p1", agent_status: "working" };
const snapshot = { workspaces: [], tabs: [], panes: [pane], agents: [], focused_pane_id: null };
const desk = { id: "local", name: "Desk", kind: "local", enabled: true, state: "connected", error: null, snapshot };

it("does not roll back pane status when a sidebar row's full recovery answers after a newer event", async () => {
  const page = openPage();
  const previous = getTransport();
  const db = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory });
  const socket = new FakeSocket();
  const socketOpened = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  const full = Promise.withResolvers<Response>();
  setTransport({ ...previous, openSocket: () => { socketOpened.resolve(); return socket; } });
  const offer = { v: 1 as const, server_id: serverId, server_public_key: "fixture", relay: "wss://relay.example" };
  class Transport extends RelayTransport {
    override get route() { return "relay" as const; }
    override fetch(input: RequestInfo | URL) {
      if (String(input) === "/api/machines") { requested.resolve(); return full.promise; }
      return Promise.resolve(Response.json({}));
    }
  }
  const pcs = shellOtherPcs({ label: "Test", open: async () => new Transport(offer) });
  const status = () => pcs.rows()[0]?.snapshot?.panes[0]?.agent_status;
  try {
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    await indexedDeviceStore.update(serverId, () => ({
      ...offer, device_id: "fixture", private_key: key.privateKey, public_spki: "fixture", label: "Test",
    }));
    pcs.setCandidates([{ ...offer, name: "Desk" }]);
    pcs.setInUse(otherPcId(serverId));
    await socketOpened.promise;
    socket.tell({ type: "features", features: ["machine-events"] });
    const machines = (row: object) => socket.tell({ type: "machine-event", event: { type: "machines", machines: [row] } });
    machines(desk);
    const { agents: _agents, ...compact } = snapshot;
    machines({ ...desk, snapshot: { ...compact, agent_refs: [{ pane_id: "missing" }] } });
    await requested.promise;
    socket.tell({ type: "machine-event", event: { type: "machine-message", machine_id: "local",
      message: { type: "pane-status", pane_id: "p1", agent_status: "done" } } });
    expect(status()).toBe("done");
    await act(async () => { full.resolve(Response.json({ machines: [desk] })); await full.promise; });
    expect(status()).toBe("done");
  } finally {
    pcs.dispose();
    setTransport(previous);
    if (db) Object.defineProperty(globalThis, "indexedDB", db); else Reflect.deleteProperty(globalThis, "indexedDB");
    await page.close();
  }
});
