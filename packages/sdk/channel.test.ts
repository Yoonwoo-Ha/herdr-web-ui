import { describe, expect, it } from "bun:test";
import { OvisChannel } from "./channel.ts";
import type { OvisWebSocketLike } from "./transport.ts";

class Socket implements OvisWebSocketLike {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState: number = this.CONNECTING;
  bufferedAmount = 0;
  onopen: OvisWebSocketLike["onopen"] = null;
  onmessage: OvisWebSocketLike["onmessage"] = null;
  onclose: OvisWebSocketLike["onclose"] = null;
  onerror: OvisWebSocketLike["onerror"] = null;
  readonly sent: unknown[] = [];
  readonly closes: unknown[] = [];

  open() { this.readyState = this.OPEN; this.onopen?.({}); }
  receive(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  send(data: string) {
    const frame = JSON.parse(data);
    this.sent.push(frame);
    if (frame.type === "ping") this.receive({ type: "pong", id: frame.id });
  }
  close(code?: number, reason?: string) {
    this.closes.push([code, reason]);
    this.readyState = this.CLOSING;
  }
}

describe("native socket channel", () => {
  it("clears handler properties on transports without removable listeners", () => {
    const socket = Object.assign(new Socket(), { addEventListener() { throw new Error("Cannot remove this listener"); } });
    const channel = new OvisChannel({ openSocket: () => socket }, "/ws");
    const seen: string[] = [];
    channel.subscribe({ frame: frame => seen.push(frame.type) });
    socket.open();
    socket.receive({ type: "session-changed" });
    expect(seen).toEqual(["session-changed"]);
    channel.dispose();
    expect([socket.onopen, socket.onmessage, socket.onclose, socket.onerror]).toEqual([null, null, null, null]);
  });

  it("shares one connection and delivers even synchronous replies to subscribers in wire order", () => {
    const socket = new Socket();
    const paths: string[] = [];
    const channel = new OvisChannel({ openSocket(path) { paths.push(path); return socket; } }, "/ws?machine_id=east");
    const seen: string[] = [];
    const off = channel.subscribe({
      opened: () => channel.setRole("observe"),
      frame: frame => {
        seen.push("first " + frame.type);
        if (frame.type === "session-changed") channel.send({ type: "ping", id: 7 });
      },
    });
    channel.subscribe({
      opened: () => channel.send({ type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true }),
      frame: frame => seen.push("second " + frame.type),
    });
    expect(channel.send({ type: "input", pane_id: "p", text: "lost" })).toBe(false);
    socket.open();
    socket.receive({ type: "session-changed" });
    off();
    socket.receive({ type: "newer-frame" });
    expect(paths).toEqual(["/ws?machine_id=east"]);
    expect(socket.sent).toEqual([
      { type: "role", mode: "observe" },
      { type: "attach", pane_id: "p", cols: 80, rows: 24, keep_size: true },
      { type: "ping", id: 7 },
    ]);
    expect(seen).toEqual(["first session-changed", "second session-changed", "first pong", "second pong", "second newer-frame"]);
    channel.dispose();
  });

  it("drains synchronous replies and close before rethrowing a subscriber error", () => {
    const socket = new Socket();
    const channel = new OvisChannel({ openSocket: () => socket }, "/ws");
    const seen: string[] = [];
    channel.subscribe({
      frame: frame => {
        if (frame.type !== "session-changed") return;
        channel.send({ type: "ping", id: 8 });
        socket.onclose?.({ code: 1000 });
        throw new Error("observer failed");
      },
      closed: () => { throw new Error("second error"); },
    });
    channel.subscribe({ frame: frame => seen.push(frame.type), closed: code => seen.push(String(code)) });
    socket.open();
    expect(() => socket.receive({ type: "session-changed" })).toThrow("observer failed");
    expect(seen).toEqual(["session-changed", "pong", "1000"]);
    expect(socket.onmessage).toBeNull();
    expect(channel.send({ type: "ping", id: 9 })).toBe(false);
  });

  it("does not replay a frame to a subscriber registered by another listener", () => {
    const socket = new Socket();
    const channel = new OvisChannel({ openSocket: () => socket }, "/ws");
    const seen: string[] = [];
    const off = channel.subscribe({ frame: () => {
      off();
      channel.subscribe({ frame: frame => seen.push(frame.type) });
    } });
    socket.open();
    socket.receive({ type: "session-changed" });
    socket.receive({ type: "pong", id: 1 });
    expect(seen).toEqual(["pong"]);
    channel.dispose();
  });

  it("offers machine subscriptions before announcing the frame and forgets them on retirement", () => {
    const socket = new Socket();
    const channel = new OvisChannel({ openSocket: () => socket }, "/ws");
    socket.open();
    const offers: (boolean | null)[] = [];
    channel.subscribe({ frame: () => {
      offers.push(channel.machineEventsAvailable);
      channel.setMachineEvents(true, true);
    } });
    expect(channel.machineEventsAvailable).toBeNull();
    expect(channel.setMachineEvents(true)).toBe(false);
    socket.receive({ type: "features", features: ["machine-events", "machine-events-notify"] });
    socket.receive({ type: "snapshot", features: ["machine-events"] });
    socket.receive({ type: "snapshot", features: [] });
    expect(offers).toEqual([true, true, false]);
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[0]).toMatchObject({ type: "machine-events", enabled: true, compact_agents: true, notify: true });
    expect(socket.sent[1]).not.toHaveProperty("notify");
    channel.retire();
    expect(channel.machineEventsAvailable).toBeNull();
    channel.dispose();
  });

  it("counts malformed traffic for liveness, skips it and lets a subscriber failure escape", () => {
    const socket = new Socket();
    socket.open();
    const channel = new OvisChannel({ openSocket: () => socket }, "/ws");
    let activity = 0;
    channel.subscribe({
      opened: () => channel.setRole("observe"),
      activity: () => activity++,
      frame: () => { throw new Error("consumer failed"); },
    });
    socket.open();
    socket.onmessage?.({ data: "{" });
    socket.receive(null);
    socket.receive({ type: 7 });
    expect(() => socket.receive({ type: "session-changed" })).toThrow("consumer failed");
    expect(activity).toBe(4);
    expect(socket.sent).toEqual([{ type: "role", mode: "observe" }]);
    channel.dispose(1000, "Done");
    channel.dispose();
    expect(socket.closes).toEqual([[1000, "Done"]]);
    expect([socket.onopen, socket.onmessage, socket.onclose, socket.onerror]).toEqual([null, null, null, null]);
  });

  it("reads final receipts while closing and retains only the close notice after replacement", () => {
    const socket = new Socket();
    const channel = new OvisChannel({ openSocket: () => socket }, "/ws");
    const seen: unknown[] = [];
    channel.subscribe({ frame: frame => seen.push(frame.type), closed: (code, reason) => seen.push([code, reason]) });
    socket.open();
    socket.bufferedAmount = 123;
    expect(channel.bufferedAmount).toBe(123);
    channel.close();
    expect(channel.readyState).toBe(socket.CLOSING);
    expect(channel.send({ type: "ping", id: 3 })).toBe(false);
    socket.receive({ type: "submit-result", id: 1, ok: true, pane_id: "p" });
    channel.retire();
    let reads = 0;
    socket.onmessage?.({ get data() { reads++; return "{}"; } });
    socket.onclose?.({ code: 4008, reason: "output stalled" });
    expect(reads).toBe(0);
    expect(seen).toEqual(["submit-result", [4008, "output stalled"]]);
    expect(socket.onclose).toBeNull();
  });
});
