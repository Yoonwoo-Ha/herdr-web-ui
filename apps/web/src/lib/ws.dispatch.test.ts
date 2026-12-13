import { SocketListeners } from "./socketListeners.fixture.ts";
import { afterAll, afterEach, beforeAll, expect, it, mock, spyOn } from "bun:test";
import { HerdrSocket, type SubmitResult } from "./ws.ts";
import type { ServerMessage } from "../../../../packages/protocol/protocol.ts";

// What HerdrSocket does with each frame it reads, in the order it does it: the state a frame changes, what its
// listeners hear and when. ws.test.ts pins most frame types' own effects; this file pins the dispatch around them.

class FakeSocket extends SocketListeners<any> {
  static last: FakeSocket;
  readyState = 0;
  readonly sent: { type: string; [key: string]: unknown }[] = [];
  constructor(readonly url: string) { super(); FakeSocket.last = this; }
  send(data: string): void { const frame = JSON.parse(data); this.sent.push(frame); this.emit("sent", frame); }
  next(type: string): Promise<{ id: number; [key: string]: unknown }> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`no ${type} frame`)), 1_000);
      this.addEventListener("sent", (frame) => { if (frame.type === type) { clearTimeout(timeout); resolve(frame); } });
    });
  }
  close(): void { this.readyState = 3; }
  disconnect(): void { this.readyState = 3; this.emit("close", { code: 1006 }); }
  open(): void { this.readyState = 1; this.emit("open", {}); }
  receive(message: unknown): void { this.emit("message", { data: JSON.stringify(message) }); }
  receiveRaw(data: string): void { this.emit("message", { data }); }
  receiveEvent(event: unknown): void { this.emit("message", event); }
  private emit(type: string, event: unknown): void { for (const listener of this.listeners.get(type) ?? []) listener(event); }
}

const globals = globalThis as unknown as { WebSocket?: unknown; window?: unknown };
const before = { WebSocket: globals.WebSocket, window: globals.window };
beforeAll(() => { globals.WebSocket = FakeSocket; globals.window = globalThis; });
afterAll(() => { globals.WebSocket = before.WebSocket; globals.window = before.window; });
afterEach(() => { mock.restore(); });

const snapshot = (features: string[]) => ({ type: "snapshot", snapshot: { workspaces: [], panes: [], agents: [], layouts: [] }, features });
const label = (message: ServerMessage): string => message.type === "watch-end" ? `watch-end:${message.pane_id}` : message.type;

function opened(): { client: HerdrSocket; socket: FakeSocket; heard: string[] } {
  const client = new HerdrSocket("ws://test/ws");
  const heard: string[] = [];
  client.on((message) => heard.push(label(message)));
  client.connect();
  const socket = FakeSocket.last;
  socket.open();
  return { client, socket, heard };
}

it("hands every frame it reads to its listeners once, in arrival order, unmatched receipts and unknown types included", () => {
  const { client, socket, heard } = opened();
  client.attach("w1:p1", 80, 24);
  const frames = [
    { type: "features", features: ["submit", "watch", "ping", "input-ready"], connection: "c1" },
    snapshot(["submit", "watch", "ping", "input-ready"]),
    { type: "input-ready", pane_id: "w1:p1" },
    { type: "pane-geometry", pane_id: "w1:p1", cols: 80, rows: 24 },
    { type: "role-ack", mode: "interact" },
    { type: "pong", id: 999 },
    { type: "submit-result", id: 41, pane_id: "w1:p1", ok: true },
    { type: "pending-messages", pane_id: "w1:p1", messages: [] },
    { type: "pending-result", id: 42, pane_id: "w1:p1", pending_id: "x", ok: true },
    { type: "secret-result", id: 43, pane_id: "w1:p1", ok: true },
    { type: "input-result", id: 44, pane_id: "w1:p1", ok: true },
    { type: "insert-result", id: 45, pane_id: "w1:p1", ok: true },
    { type: "watch-end", pane_id: "w9:p9" },
    { type: "error", code: "attach_held", message: "held", pane_id: "w1:p1" },
    { type: "pty-data", pane_id: "w1:p1", data: "hi" },
    { type: "pty-exit", pane_id: "w1:p1", code: 0 },
    { type: "a-frame-from-a-newer-pc", anything: true },
  ];
  try {
    for (const frame of frames) socket.receive(frame);
    expect(heard).toEqual(frames.map((frame) => frame.type === "watch-end" ? "watch-end:w9:p9" : frame.type));
  } finally { client.close(); }
});

it("drops a frame that is not JSON and every frame of a socket it replaced, and reads the replacement's", () => {
  const { client, socket: old, heard } = opened();
  try {
    old.receive(snapshot([]));
    old.receiveRaw("{not json");
    old.disconnect();
    client.connect();
    const fresh = FakeSocket.last;
    expect(fresh).not.toBe(old);
    fresh.open();
    old.receive({ type: "a-frame-from-a-newer-pc" });
    old.receive(snapshot([]));
    expect(heard).toEqual(["snapshot"]);
    fresh.receive({ type: "a-frame-from-a-newer-pc" });
    expect(heard).toEqual(["snapshot", "a-frame-from-a-newer-pc"]);
  } finally { client.close(); }
});

it("uses an already open channel once, with the observer role ahead of attach and no duplicate replay", () => {
  class AlreadyOpen extends FakeSocket {
    override readyState = 1;
  }
  globals.WebSocket = AlreadyOpen;
  const client = new HerdrSocket("ws://test/ws?machine_id=east&surface=browser");
  try {
    client.setMode("observe");
    client.attach("p", 80, 24);
    client.connect();
    const socket = FakeSocket.last;
    client.connect();
    expect(FakeSocket.last).toBe(socket);
    socket.open();
    expect(socket.sent.map(frame => frame.type)).toEqual(["role", "attach"]);
    expect(socket.sent[0]).toEqual({ type: "role", mode: "observe" });
    const url = new URL(socket.url);
    expect(url.searchParams.get("machine_id")).toBe("east");
    expect(url.searchParams.get("surface")).toBe("browser");
    expect(socket.sent[1]?.["receipt_resume_id"]).toBe(url.searchParams.get("receipt_resume_id"));
    const heard: string[] = [];
    client.on(frame => heard.push(frame.type));
    socket.receive(null);
    socket.receive({ type: 5 });
    socket.receive(snapshot([]));
    expect(heard).toEqual(["snapshot"]);
  } finally {
    client.close();
    globals.WebSocket = FakeSocket;
  }
});

it("applies a capability list before its listeners hear it, and ends a watch the server cannot keep only after that", () => {
  const { client, socket, heard } = opened();
  const seen: { listed: boolean; canWatch: boolean }[] = [];
  try {
    expect(client.watch("w1:p1", 80, 24)).toBe(true);
    client.on((message) => { if (message.type === "snapshot") seen.push({ listed: client.featuresListed(), canWatch: client.canWatch() }); });
    socket.receive(snapshot([]));
    expect(heard).toEqual(["snapshot", "watch-end:w1:p1"]);
    expect(seen).toEqual([{ listed: true, canWatch: false }]);
  } finally { client.close(); }
});

it("applies the server's role before its listeners hear the acknowledgement", () => {
  const { client, socket } = opened();
  const canTakeOver: boolean[] = [];
  try {
    client.attach("w1:p1", 80, 24);
    socket.receive(snapshot(["take-over"]));
    expect(client.canTakeOver()).toBe(true);
    client.on((message) => { if (message.type === "role-ack") canTakeOver.push(client.canTakeOver()); });
    socket.receive({ type: "role-ack", mode: "observe" });
    socket.receive({ type: "role-ack", mode: "interact" });
    expect(canTakeOver).toEqual([false, true]);
  } finally { client.close(); }
});

it.each<{ name: string; offer: boolean; extra: boolean; confirm: boolean; heard: string[] }>([
  { name: "offered early and confirmed: held, then heard after the snapshot in arrival order", offer: true, extra: false, confirm: true,
    heard: ["features", "snapshot", "device-notice", "device-notice-replay", "device-notice"] },
  { name: "offered early, not confirmed: dropped", offer: true, extra: false, confirm: false, heard: ["features", "snapshot"] },
  { name: "never offered: dropped, not held for a snapshot that offers it", offer: false, extra: false, confirm: true, heard: ["features", "snapshot", "device-notice"] },
  { name: "offer withdrawn by a later list: those held are dropped", offer: true, extra: true, confirm: true, heard: ["features", "features", "snapshot", "device-notice"] },
])("device notices before the snapshot: $name", ({ offer, extra, confirm, heard: expected }) => {
  const { client, socket, heard } = opened();
  try {
    socket.receive({ type: "features", features: offer ? ["account-opens-all/1"] : [], connection: "c1" });
    socket.receive({ type: "device-notice", notice: { id: "n1" } });
    socket.receive({ type: "device-notice-replay", replay: { notices: [], cut: 0 } });
    if (extra) socket.receive({ type: "features", features: [], connection: "c1" });
    socket.receive(snapshot(confirm ? ["account-opens-all/1"] : []));
    socket.receive({ type: "device-notice", notice: { id: "n2" } });
    expect(heard).toEqual(expected);
  } finally { client.close(); }
});

it("tells a pane's input as ready or not from each frame that says so, and changes its lease with each", () => {
  const { client, socket } = opened();
  try {
    client.attach("w1:p1", 80, 24);
    socket.receive(snapshot(["input-ready"]));
    const steps: [unknown, boolean, boolean][] = [
      // frame, input ready after it, lease changed by it
      [{ type: "input-ready", pane_id: "w1:p1" }, true, true],
      [{ type: "input-ready", pane_id: "w1:p1" }, true, true],
      [{ type: "error", code: "input_not_ready", message: "not yet", pane_id: "w1:p1" }, false, true],
      [{ type: "input-ready", pane_id: "w1:p1" }, true, true],
      [{ type: "pty-exit", pane_id: "w1:p1", code: 0 }, false, true],
      [{ type: "input-ready", pane_id: "w1:p1" }, true, true],
      [{ type: "error", code: "attach_held", message: "held", pane_id: "w1:p1" }, false, true],
      [{ type: "input-ready", pane_id: "w1:p1" }, true, true],
      [{ type: "error", code: "invalid_geometry", message: "bad size", pane_id: "w1:p1" }, true, false],
      [{ type: "error", code: "input_not_ready", message: "no pane named" }, true, false],
      [{ type: "pty-data", pane_id: "w1:p1", data: "x" }, true, false],
      [{ type: "input-ready", pane_id: "w1:p1", ready: false }, false, true],
      [{ type: "input-ready", pane_id: "w2:p2" }, false, false],
    ];
    for (const [frame, ready, changed] of steps) {
      const lease = client.inputLease("w1:p1");
      socket.receive(frame);
      expect([JSON.stringify(frame), client.canInput("w1:p1"), client.inputLease("w1:p1") !== lease]).toEqual([JSON.stringify(frame), ready, changed]);
    }
    const other = client.inputLease("w2:p2");
    socket.receive({ type: "input-ready", pane_id: "w2:p2" });
    expect([client.canInput("w2:p2"), client.inputLease("w2:p2") !== other]).toEqual([false, true]);
  } finally { client.close(); }
});

it.each<{ result: Record<string, unknown>; settles: SubmitResult }>([
  { result: { ok: true }, settles: { ok: true } },
  { result: { ok: true, pending: { id: "p1", request_id: 1, text: "t", state: "queued", created_at: "2026-12-11T00:00:00Z" }, replayed: true, typed_now: true, sending_at: "2026-12-11T00:00:01Z" },
    settles: { ok: true, pending: { id: "p1", request_id: 1, text: "t", state: "queued", created_at: "2026-12-11T00:00:00Z" }, replayed: true, typedNow: true, sendingAt: "2026-12-11T00:00:01Z" } },
  { result: { ok: false }, settles: { ok: false, code: "submit_failed", message: "the pane did not take the message" } },
  { result: { ok: false, code: "input_draft", message: "a draft is in the way", draft: "half typed", box: "the box" },
    settles: { ok: false, code: "input_draft", message: "a draft is in the way", draft: "half typed" } },
  { result: { ok: false, code: "box_shown", message: "check the box", box: "the box", sending_at: "2026-12-11T00:00:01Z" },
    settles: { ok: false, code: "box_shown", message: "check the box", box: "the box" } },
])("settles a submit with what its submit-result says: $settles", async ({ result, settles }) => {
  const { client, socket } = opened();
  try {
    socket.receive(snapshot(["submit"]));
    const sent = socket.next("submit");
    const pending = client.submit("w1:p1", "text", "text")!;
    const frame = await sent;
    socket.receive({ type: "submit-result", id: frame.id, pane_id: "w1:p1", ...result });
    expect(await pending).toEqual(settles);
  } finally { client.close(); }
});

it("settles a pending action, an insert and a secret with what their results say, and the defaults where they say nothing", async () => {
  const { client, socket } = opened();
  try {
    client.attach("w1:p1", 80, 24);
    socket.receive(snapshot(["submit", "pending-input", "input-ready", "terminal-insert", "secret-input"]));
    socket.receive({ type: "input-ready", pane_id: "w1:p1" });
    const outcomes: SubmitResult[] = [];
    for (const [answer, ok] of [[{}, false], [{ code: "gone", message: "already sent" }, false], [{}, true]] as const) {
      const sent = socket.next("pending-action");
      const action = client.pendingAction("w1:p1", "p1", "steer")!;
      const frame = await sent;
      socket.receive({ type: "pending-result", id: frame.id, pane_id: "w1:p1", pending_id: "p1", ok, ...answer });
      outcomes.push(await action);
    }
    for (const [answer, ok] of [[{}, false], [{ code: "busy", message: "the pane is busy" }, false], [{}, true]] as const) {
      const sent = socket.next("insert");
      const insert = client.insert("w1:p1", "one line")!;
      const frame = await sent;
      socket.receive({ type: "insert-result", id: frame.id, pane_id: "w1:p1", ok, ...answer });
      outcomes.push(await insert);
    }
    for (const [answer, ok] of [[{}, false], [{ code: "prompt_gone" }, false], [{}, true]] as const) {
      const sent = socket.next("secret");
      const secret = client.sendSecret("w1:p1", "Password:", "hunter2", () => true)!;
      const frame = await sent;
      socket.receive({ type: "secret-result", id: frame.id, pane_id: "w1:p1", ok, ...answer });
      outcomes.push(await secret);
    }
    expect(outcomes).toEqual([
      { ok: false, code: "pending_failed", message: "the pending message was not changed" },
      { ok: false, code: "gone", message: "already sent" },
      { ok: true },
      { ok: false, code: "insert_failed", message: "the pane did not take the text" },
      { ok: false, code: "busy", message: "the pane is busy" },
      { ok: true },
      { ok: false, code: "secret_failed", message: "Secret was not sent. Check the prompt and enter it again." },
      { ok: false, code: "prompt_gone", message: "Secret was not sent. Check the prompt and enter it again." },
      { ok: true },
    ]);
  } finally { client.close(); }
});

it("hands frames of types no step names to its listeners, leaves the pane's input as it was, and keeps nothing for those types", () => {
  const { client, socket, heard } = opened();
  try {
    client.attach("w1:p1", 80, 24);
    socket.receive(snapshot(["input-ready"]));
    socket.receive({ type: "input-ready", pane_id: "w1:p1" });
    const lease = client.inputLease("w1:p1");
    const types = Array.from({ length: 50 }, (_, index) => `a-newer-pc-frame-${index}`);
    const set = spyOn(Map.prototype, "set");
    const add = spyOn(Set.prototype, "add");
    for (const type of types) socket.receive({ type, pane_id: "w1:p1" });
    const kept = [...set.mock.calls.map(([key]) => key), ...add.mock.calls.map(([value]) => value)].filter((key) => types.includes(key as string));
    expect(heard.slice(-types.length)).toEqual(types);
    expect([client.canInput("w1:p1"), client.inputLease("w1:p1") === lease]).toEqual([true, true]);
    expect(kept).toEqual([]);
  } finally { client.close(); }
});

it("asks a trustFeatures check on the socket itself, as a method of it", () => {
  const { client, socket } = opened();
  try {
    client.trustFeatures(function (this: HerdrSocket) { return this === client; });
    socket.receive({ type: "features", features: ["submit"], connection: "c1" });
    expect(client.featuresListed()).toBe(true);
  } finally { client.close(); }
});

it("reads a frame's data only for the socket it serves, and drops a frame whose data cannot be read", () => {
  const { client, socket: old, heard } = opened();
  const reads = { count: 0 };
  const unreadable = { get data(): string { reads.count += 1; throw new Error("no data"); } };
  try {
    expect(() => old.receiveEvent(unreadable)).not.toThrow();
    expect(reads.count).toBe(1);
    old.receive(snapshot([]));
    old.disconnect();
    client.connect();
    const fresh = FakeSocket.last;
    fresh.open();
    expect(() => old.receiveEvent(unreadable)).not.toThrow();
    expect(reads.count).toBe(1);
    fresh.receive({ type: "a-frame-from-a-newer-pc" });
    expect(heard).toEqual(["snapshot", "a-frame-from-a-newer-pc"]);
  } finally { client.close(); }
});

it.each<{ name: string; retyped: boolean; reattached: boolean }>([
  { name: "a fixed Windows geometry frame reclaims the fit after its listeners", retyped: false, reattached: true },
  { name: "a listener that changes the frame's type leaves the fit unclaimed", retyped: true, reattached: false },
])("reclaims Windows fit from what the frame is after its listeners: $name", ({ retyped, reattached }) => {
  const { client, socket } = opened();
  try {
    const pane = "w1:p1";
    client.attach(pane, 40, 15, true, true);
    client.resize(pane, 51, 18);
    if (retyped) client.on((message) => { if (message.type === "pane-geometry") (message as { type: string }).type = "pane-geometry-seen"; });
    const before = socket.sent.length;
    socket.receive({ type: "pane-geometry", pane_id: pane, cols: 120, rows: 40, fixed: true, windows_fit: true });
    expect(socket.sent.slice(before)).toEqual(reattached ? [expect.objectContaining({ type: "attach", pane_id: pane, cols: 51, rows: 18, windows_fit: true })] : []);
  } finally { client.close(); }
});
