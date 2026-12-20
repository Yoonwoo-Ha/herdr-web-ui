import { expect, it } from "bun:test";
import { act } from "react";
import { fakeIndexedDB } from "../indexedDB.fake.ts";
import { openPage } from "../page.fixture.ts";
import { getTransport, setTransport, type WebSocketLike } from "../transport.ts";
import { indexedDeviceStore } from "./device.ts";
import { otherPcId } from "./otherPcs.ts";
import { shellOtherPcs } from "./otherPcsShell.ts";
import { RelayTransport } from "./transport.ts";
import { displayFinding, keepFinding } from "./keptPcFacts.ts";
import { pcRow } from "./pcRow.ts";
import { pcSession } from "./pcSession.ts";
import { within } from "../../../../../packages/mux/relay-carrier.test-helpers.ts";
import { MACHINE_ACTIONS_QUERY } from "../../../../../packages/protocol/machines.ts";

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

async function withTree(run: (tree: { socket: FakeSocket; pcs: ReturnType<typeof shellOtherPcs>; requested: Promise<void>; full: ReturnType<typeof Promise.withResolvers<Response>>; assigned: (online: boolean) => void }) => Promise<void>, route: "relay" | "direct" = "relay") {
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
    override get route() { return route; }
    override fetch(input: RequestInfo | URL) {
      if (String(input) === `/api/machines?${MACHINE_ACTIONS_QUERY}`) { requested.resolve(); return full.promise; }
      return Promise.resolve(Response.json({}));
    }
  }
  let assigned: ((online?: boolean) => void) | undefined;
  const pcs = shellOtherPcs({ label: "Test", open: async (_offer, options) => { assigned = options?.onAssigned; return new Transport(offer); } });
  try {
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    await indexedDeviceStore.update(serverId, () => ({
      ...offer, device_id: "fixture", private_key: key.privateKey, public_spki: "fixture", label: "Test",
    }));
    pcs.setCandidates([{ ...offer, name: "Desk" }]);
    pcs.setInUse(otherPcId(serverId));
    await within(socketOpened.promise, "the socket to open");
    socket.tell({ type: "features", features: ["machine-events"] });
    socket.tell({ type: "machine-event", event: { type: "machines", machines: [desk] } });
    await run({ socket, pcs, requested: requested.promise, full, assigned: online => assigned?.(online) });
  } finally {
    pcs.dispose();
    setTransport(previous);
    if (db) Object.defineProperty(globalThis, "indexedDB", db); else Reflect.deleteProperty(globalThis, "indexedDB");
    await page.close();
  }
}

it("does not roll back pane status when a sidebar row's full recovery answers after a newer event", () => withTree(async ({ socket, pcs, requested, full }) => {
  const status = () => pcs.rows()[0]?.snapshot?.panes[0]?.agent_status;
  const { agents: _agents, ...compact } = snapshot;
  socket.tell({ type: "machine-event", event: { type: "machines", machines: [{ ...desk, snapshot: { ...compact, agent_refs: [{ pane_id: "missing" }] } }] } });
  await within(requested, "the roster request");
  socket.tell({ type: "machine-event", event: { type: "machine-message", machine_id: "local",
    message: { type: "pane-status", pane_id: "p1", agent_status: "done" } } });
  expect(status()).toBe("done");
  await act(async () => { full.resolve(Response.json({ machines: [desk] })); await full.promise; });
  expect(status()).toBe("done");
}));

it("a live web tree reads Off when its reconnecting relay reports that the PC is absent", () => withTree(async ({ socket, pcs, assigned }) => {
  expect(pcs.rows()[0]?.snapshot?.panes[0]?.pane_id).toBe("p1");
  socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
  assigned(false);
  const probe = displayFinding(serverId, { relay: "wss://relay.example", server_public_key: "fixture" }, { kind: "answered", route: "relay", rttMs: 2 });
  expect(pcRow({ session: pcSession(pcs.rows()[0]!), probe, canRecheck: true })).toMatchObject({ word: "off", actions: { recheck: true } });
}));

it("a fresh roster over a direct carrier clears a kept absence for the Connect list", () => withTree(async ({ socket }) => {
  keepFinding(serverId, { kind: "offline", reason: "pc", at: Date.now() }, null);
  const answered = { kind: "answered", route: "lan", rttMs: 2 } as const;
  socket.tell({ type: "machine-event", event: { type: "machines", machines: [desk] } });
  expect(pcRow({ probe: displayFinding(serverId, null, answered) }).word).toBe("on");
}, "direct"));
