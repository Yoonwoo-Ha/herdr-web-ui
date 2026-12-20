import { describe, expect, it } from "bun:test";
import { wsEventsPath as webSocketPath } from "../protocol/machines.ts";
import { createNativeClient } from "./core.ts";
import { createOvisClient, machinePath, openOvisEvents, wsEventsPath, type OvisTransport, type OvisWebSocketLike } from "./index.ts";

class Socket implements OvisWebSocketLike {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState: number = this.OPEN;
  onopen: OvisWebSocketLike["onopen"] = null;
  onmessage: OvisWebSocketLike["onmessage"] = null;
  onclose: OvisWebSocketLike["onclose"] = null;
  onerror: OvisWebSocketLike["onerror"] = null;
  readonly sent: unknown[] = [];
  constructor(readonly path: string) {}
  send(data: string) { this.sent.push(JSON.parse(data)); }
  receive(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  close() { this.readyState = this.CLOSED; }
}

function host() {
  const sockets: Socket[] = [];
  const requested = new EventTarget();
  const requests: { path: string; signal: AbortSignal | null | undefined; reply: (response: Response) => void }[] = [];
  const transport: OvisTransport = {
    openSocket(path) {
      const socket = new Socket(path);
      sockets.push(socket);
      return socket;
    },
    fetch(path, init) {
      return new Promise(resolve => {
        requests.push({ path, signal: init?.signal, reply: resolve });
        requested.dispatchEvent(new Event("fetch"));
      });
    },
  };
  return { transport, sockets, requests, requested };
}

const snapshot = (label: string) => ({
  type: "snapshot",
  snapshot: { panes: [{ pane_id: "other", label: "private" }, { pane_id: "p", label }], agents: [{ pane_id: "other" }] },
});
const delta = (text: string) => ({ type: "conversation-delta", pane_id: "p", delta: text });

describe("machine routing", () => {
  it("expands a compact roster and retries bad references once unless verifying a boot", async () => {
    const compact = { id: "pc", snapshot: { panes: [], agent_refs: [] } };
    const broken = { id: "pc", snapshot: { panes: [], agent_refs: [{ pane_id: "unknown" }] } };
    const full = { id: "pc", snapshot: { panes: [], agents: [] } };
    const replies = [compact, broken, full, broken];
    const paths: string[] = [];
    await using client = createOvisClient({ transport: {
      async fetch(path) { paths.push(path); return Response.json({ machines: [replies.shift()] }); },
      openSocket(path) { throw new Error(`Unexpected socket ${path}`); },
    } });
    expect(await client.machines.list({ compact: true })).toMatchObject({ machines: [full] });
    expect(await client.machines.list({ compact: true })).toMatchObject({ machines: [full] });
    await expect(client.machines.list({ compact: true, verifySourceBoot: "pc" })).rejects.toThrow();
    expect(paths).toEqual([
      "/api/machines?compact_agents=1", "/api/machines?compact_agents=1", "/api/machines",
      "/api/machines?verify_source_boot=pc&compact_agents=1",
    ]);
  });

  it("keeps queries, scopes a path once and leaves the machine manager alone", () => {
    const path = "/api/machines/pc/session/passive?arg=%2F&more=a+b";
    expect(machinePath("pc", "/api/session/passive?arg=%2F&more=a+b")).toBe(path);
    expect(machinePath("pc", "session/passive?arg=%2F&more=a+b")).toBe(path);
    for (const scoped of [path, "/api/machines", "/api/machines?compact=1", "/ws", "/assets/x"]) {
      expect(machinePath("pc", scoped)).toBe(scoped);
    }
    for (const suffix of ["machines/relay/account/check", "machines/relay/account/check?account=a+b", "machines/other/action"]) {
      expect(machinePath("pc", suffix)).toBe(`/api/machines/pc/${suffix}`);
      expect(machinePath("local", suffix)).toBe(`/api/${suffix}`);
    }
    expect(machinePath("local", "pane/read")).toBe("/api/pane/read");
    expect(machinePath("my pc/a+b", "pane/read")).toBe("/api/machines/my%20pc%2Fa%2Bb/pane/read");
    expect(webSocketPath("my pc/a+b", "mac-app")).toBe("/ws?machine_id=my%20pc%2Fa%2Bb&surface=mac-app");
    expect(webSocketPath("local", "browser")).toBe("/ws?machine_id=local&surface=browser");
    expect(wsEventsPath("local")).toBe("/ws");
    expect(wsEventsPath("pc")).toBe("/ws?machine_id=pc");
    expect(() => openOvisEvents(host().transport, "my pc/a+b")).toThrow();
  });
});

describe("pane events", () => {
  it("discards frames buffered across a Codex reselection of the same remote thread", async () => {
    const { transport, sockets, requests } = host();
    await using events = createNativeClient({ transport }, "west").sessions.get("p").events();
    const iter = events[Symbol.asyncIterator]();
    const socket = sockets[0]!;
    const selected = (selection: string) => ({
      pane_id: "p", agent: "codex", terminal_id: "term",
      agent_session: { agent: "codex", kind: "id", source: "ovis:codex", value: "thread", selection },
    });
    socket.receive({ type: "snapshot", snapshot: { panes: [selected("one")] } });
    expect((await iter.next()).value).toEqual({ kind: "snapshot", pane: selected("one") });
    socket.receive({ type: "session-changed" });
    socket.receive(delta("old"));
    requests[0]!.reply(Response.json({ snapshot: { panes: [selected("two")] } }));
    expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 1 });
    expect((await iter.next()).value).toEqual({ kind: "snapshot", pane: selected("two") });
    socket.receive({ type: "session-changed" });
    socket.receive(delta("current"));
    requests[1]!.reply(Response.json({ snapshot: { panes: [selected("two")] } }));
    expect((await iter.next()).value).toEqual({ kind: "snapshot", pane: selected("two") });
    expect((await iter.next()).value).toEqual({ kind: "frame", frame: delta("current") });
  });

  it("cleans up when opening the transport synchronously aborts the stream", async () => {
    const { transport, sockets } = host();
    const control = new AbortController();
    const open = transport.openSocket.bind(transport);
    transport.openSocket = path => {
      control.abort();
      return open(path);
    };
    await using events = openOvisEvents(transport, undefined, { signal: control.signal });
    expect((await events[Symbol.asyncIterator]().next()).done).toBe(true);
    expect(sockets[0]!.sent).toEqual([]);
    expect(sockets[0]!.readyState).toBe(sockets[0]!.CLOSED);
    expect(sockets[0]!.onmessage).toBeNull();
  });

  it("distinguishes a remote close before the first snapshot from cancellation", async () => {
    for (const remote of [true, false]) {
      const { transport, sockets } = host();
      await using events = createNativeClient({ transport }).sessions.get("p").events();
      const iter = events[Symbol.asyncIterator]();
      sockets[0]!.receive(delta("opening"));
      if (remote) {
        sockets[0]!.onclose?.({ code: 1000 });
        await expect(iter.next()).rejects.toMatchObject({ code: "snapshot_failed" });
      } else await events.close();
      expect((await iter.next()).done).toBe(true);
    }
  });

  it("ends a lost prompt watch during refresh even when the next runtime reuses the pane id", async () => {
    const { transport, sockets, requests } = host();
    await using events = createNativeClient({ transport }).sessions.get("p").events();
    const iter = events[Symbol.asyncIterator]();
    const socket = sockets[0]!;
    socket.receive({ ...snapshot("first"), features: ["prompt-watch"] });
    expect((await iter.next()).value).toMatchObject({ pane: { label: "first" } });
    socket.receive({ type: "error", code: "prompt_watch_ended", pane_id: "other" });
    socket.receive({ type: "session-changed" });
    socket.receive({ type: "error", code: "prompt_watch_ended", pane_id: "p" });
    expect(requests[0]!.signal?.aborted).toBe(true);
    requests[0]!.reply(Response.json(snapshot("replacement")));
    await expect(iter.next()).rejects.toMatchObject({ kind: "conflict", code: "prompt_watch_ended" });
    expect((await iter.next()).done).toBe(true);
    expect(socket.readyState).toBe(socket.CLOSED);
  });

  it("filters malformed and superseded live status frames without dropping work after a finish", async () => {
    const { transport, sockets } = host();
    await using events = createNativeClient({ transport }).sessions.get("p").events();
    const iter = events[Symbol.asyncIterator]();
    const socket = sockets[0]!;
    socket.receive({ type: "snapshot", snapshot: { panes: [{ pane_id: "p", finish_id: 1 }], finish_epoch: "a" } });
    expect((await iter.next()).value.kind).toBe("snapshot");
    const frame = { type: "pane-status", pane_id: "p", agent_status: "done", finish_epoch: "a", finish_id: 2 };
    socket.receive({ ...frame, finish_id: 0 });
    socket.receive({ ...frame, background_wait: "yes" });
    socket.receive(frame);
    socket.receive({ ...frame, agent_status: "blocked", finish_id: 1 });
    socket.receive({ ...frame, agent_status: "working" });
    socket.receive({ ...frame, finish_epoch: "b", finish_id: 1 });
    expect((await iter.next()).value).toEqual({ kind: "frame", frame });
    expect((await iter.next()).value).toMatchObject({ frame: { agent_status: "working", finish_id: 2 } });
    expect((await iter.next()).value).toMatchObject({ frame: { finish_epoch: "b", finish_id: 1 } });
  });

  it("orders deferred statuses against the refreshed snapshot and reports missing or tied timestamps", async () => {
    const { transport, sockets, requests } = host();
    await using events = createNativeClient({ transport }).sessions.get("p").events();
    const iter = events[Symbol.asyncIterator]();
    const socket = sockets[0]!;
    socket.receive(snapshot("first"));
    expect((await iter.next()).value).toMatchObject({ pane: { label: "first" } });
    socket.receive({ type: "session-changed" });
    const working = { type: "pane-status", pane_id: "p", agent_status: "working" };
    socket.receive({ ...working, changed_at: 10 });
    socket.receive(working);
    socket.receive({ ...working, changed_at: 20 });
    socket.receive(delta("preserved"));
    const newer = { ...working, changed_at: 30 };
    socket.receive(newer);
    const pane = { pane_id: "p", agent_status: "blocked", changed_at: 20 };
    requests[0]!.reply(Response.json({ snapshot: { panes: [pane] } }));
    expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 2 });
    expect((await iter.next()).value).toEqual({ kind: "snapshot", pane });
    expect((await iter.next()).value).toEqual({ kind: "frame", frame: delta("preserved") });
    expect((await iter.next()).value).toEqual({ kind: "frame", frame: newer });
    expect(requests).toHaveLength(1);
  });

  it("isolates the same pane id on different machines and scopes disposal to its owner", async () => {
    const { transport, sockets, requests } = host();
    await using root = createOvisClient({ transport });
    const remote = root.machine("east");
    const local = root.sessions.get("p").events({ maxQueue: 2 })[Symbol.asyncIterator]();
    const east = remote.sessions.get("p").events({ maxQueue: 2 })[Symbol.asyncIterator]();
    const sibling = root.machine("east").events()[Symbol.asyncIterator]();
    const localWs = sockets[0]!, eastWs = sockets[1]!;
    expect(sockets.map(ws => ws.path)).toEqual(["/ws", "/ws?machine_id=east", "/ws?machine_id=east"]);
    eastWs.receive({ type: "features", features: ["conversation-watch-detached", "prompt-watch"], connection: "east-1" });
    for (let i = 0; i < 5; i++) eastWs.receive({ type: "pending-messages", pane_id: "other", messages: [{ text: "private" }] });
    eastWs.receive(delta("before"));
    eastWs.receive(snapshot("east"));
    localWs.receive({ ...snapshot("local"), features: ["conversation-watch"] });
    expect((await east.next()).value).toEqual({
      kind: "snapshot", pane: { pane_id: "p", label: "east" },
      features: ["conversation-watch-detached", "prompt-watch"], connection: "east-1",
    });
    expect((await local.next()).value).toEqual({ kind: "snapshot", pane: { pane_id: "p", label: "local" }, features: ["conversation-watch"] });
    expect((await east.next()).value).toEqual({ kind: "frame", frame: delta("before") });
    expect(eastWs.sent).toEqual([
      { type: "role", mode: "observe" },
      { type: "conversation-watch", enabled: true, detached: true, pane_id: "p" },
      { type: "prompt-watch", enabled: true, pane_id: "p" },
    ]);
    expect(localWs.sent).toEqual([{ type: "role", mode: "observe" }]);
    eastWs.receive({ type: "role-ack", mode: "observe" });
    eastWs.receive({ type: "machine-message", machine_id: "west", message: delta("foreign") });
    eastWs.receive({ type: "conversation-changed", pane_id: "other", signature: "private" });
    eastWs.receive(delta("east"));
    localWs.receive(delta("local"));
    expect((await east.next()).value).toEqual({ kind: "frame", frame: delta("east") });
    expect((await local.next()).value).toEqual({ kind: "frame", frame: delta("local") });
    expect(requests).toHaveLength(0);
    const waiting = east.next();
    await remote.close();
    expect((await waiting).done).toBe(true);
    expect(sockets.map(ws => ws.readyState)).toEqual([1, 3, 1]);
    await root.close();
    expect((await sibling.next()).done).toBe(true);
    expect((await local.next()).done).toBe(true);
    expect(sockets.map(ws => ws.readyState)).toEqual([3, 3, 3]);
  });

  it("preserves the opening snapshot through an early burst and waits for the scoped passive resync before later frames", async () => {
    const { transport, sockets, requests } = host();
    const pc = createNativeClient({ transport }, "west");
    await using events = pc.sessions.get("p").events({ maxQueue: 2 });
    const iter = events[Symbol.asyncIterator]();
    const socket = sockets[0]!;
    for (let i = 0; i < 4; i++) socket.receive(delta("lost"));
    socket.receive(snapshot("opening"));
    expect((await iter.next()).value).toEqual({ kind: "snapshot", pane: { pane_id: "p", label: "opening" } });
    expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 4 });
    const waiting = iter.next();
    socket.receive(delta("after"));
    expect(requests.map(r => r.path)).toEqual(["/api/machines/west/session/passive"]);
    requests[0]!.reply(Response.json({ snapshot: { panes: [{ pane_id: "other" }] } }));
    expect((await waiting).value).toEqual({ kind: "snapshot", pane: null });
    expect((await iter.next()).value).toEqual({ kind: "frame", frame: delta("after") });
    await iter.return?.();
    expect(socket.readyState).toBe(socket.CLOSED);
  });

  it("refreshes the selected pane after moves, runtime loss and changes to the remote roster", async () => {
    const { transport, requests, sockets, requested } = host();
    const live = createNativeClient({ transport }, "west").sessions.get("p");
    await using events = live.events();
    const iter = events[Symbol.asyncIterator]();
    const socket = sockets[0]!;
    socket.receive(snapshot("before"));
    expect((await iter.next()).value).toMatchObject({ pane: { label: "before" } });
    socket.receive({ type: "pane-moved", from: "x", to: "y" });
    expect(requests).toHaveLength(0);
    for (const change of [
      { type: "pane-moved", from: "p", to: "moved" },
      { type: "terminals-lost" },
      { type: "session-changed" },
    ]) {
      socket.receive(change);
      const request = requests.shift()!;
      expect(request.path).toBe("/api/machines/west/session/passive");
      request.reply(Response.json({ snapshot: { panes: [{ pane_id: "moved" }] } }));
      expect((await iter.next()).value).toEqual({ kind: "snapshot", pane: null });
    }
    socket.receive({ type: "pane-moved", from: "other", to: "p" });
    const stale = requests.shift()!;
    socket.receive(delta("old agent"));
    socket.receive({ type: "terminals-lost" });
    socket.receive({ type: "session-changed" });
    expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 1 });
    expect(requests).toHaveLength(0);
    const nextRead = new Promise<void>(resolve => requested.addEventListener("fetch", () => resolve(), { once: true }));
    stale.reply(Response.json(snapshot("stale")));
    await nextRead;
    expect(requests).toHaveLength(1);
    requests[0]!.reply(Response.json(snapshot("new")));
    expect((await iter.next()).value).toMatchObject({ pane: { label: "new" } });
    socket.receive(delta("new agent"));
    expect((await iter.next()).value).toEqual({ kind: "frame", frame: delta("new agent") });
  });

  it("reports lost recovery on remote close and discards deferred frames silently on cancellation", async () => {
    for (const remoteClose of [true, false]) {
      const { transport, sockets, requests } = host();
      await using events = openOvisEvents(transport, "west", { maxQueue: 2 });
      const iter = events[Symbol.asyncIterator]();
      const socket = sockets[0]!;
      socket.receive(snapshot("opening"));
      expect((await iter.next()).value).toMatchObject({ kind: "snapshot" });
      for (let i = 0; i < 3; i++) socket.receive(delta("overflow"));
      expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 3 });
      socket.receive({ type: "pane-status", pane_id: "p", status: "idle" });
      if (remoteClose) {
        socket.onclose?.({ code: 1000 });
        await expect(iter.next()).rejects.toMatchObject({ kind: "unreachable", code: "resync_failed" });
      } else {
        await events.close();
      }
      expect(requests[0]!.signal?.aborted).toBe(true);
      requests[0]!.reply(Response.json(snapshot("late")));
      expect((await iter.next()).done).toBe(true);
    }
  });

  it("cancels a stale resync when a socket snapshot wins, then ignores late replies and callbacks on abort", async () => {
    const { transport, sockets, requests } = host();
    const control = new AbortController();
    await using events = openOvisEvents(transport, "west", { maxQueue: 2, signal: control.signal });
    const iter = events[Symbol.asyncIterator]();
    const socket = sockets[0]!;
    const lateMessage = socket.onmessage!;
    socket.receive(snapshot("opening"));
    for (let i = 0; i < 3; i++) socket.receive(delta("lost"));
    expect((await iter.next()).value).toMatchObject({ kind: "snapshot", snapshot: snapshot("opening").snapshot });
    expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 3 });
    socket.receive(snapshot("newer"));
    expect(requests[0]!.signal?.aborted).toBe(true);
    requests[0]!.reply(Response.json(snapshot("stale")));
    expect((await iter.next()).value).toMatchObject({ kind: "snapshot", snapshot: snapshot("newer").snapshot });
    for (let i = 0; i < 3; i++) socket.receive(delta("lost"));
    expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 3 });
    const waiting = iter.next();
    control.abort();
    expect(requests[1]!.signal?.aborted).toBe(true);
    requests[1]!.reply(Response.json(snapshot("late")));
    lateMessage({ data: JSON.stringify(snapshot("late")) });
    expect((await waiting).done).toBe(true);
    expect((await iter.next()).done).toBe(true);
    expect(socket.readyState).toBe(socket.CLOSED);
  });
});

it.each(["runtime", "terminal", "conversation"])("does not replay an unbound old pane frame across a %s change", async kind => {
  const { transport, sockets, requests } = host();
  await using events = createNativeClient({ transport }).sessions.get("p").events();
  const iter = events[Symbol.asyncIterator]();
  const socket = sockets[0]!;
  const reading = (visit: string) => ({
    type: "snapshot",
    snapshot: { herdr_lifetime: kind === "runtime" ? visit : "runtime", panes: [{
      pane_id: "p", terminal_id: kind === "terminal" ? visit : "t", agent: "codex",
      agent_session: { agent: "codex", source: "herdr:codex", kind: "id", value: kind === "conversation" ? visit : "id" },
    }] },
  });
  socket.receive(reading("before"));
  expect((await iter.next()).value).toMatchObject({ kind: "snapshot" });
  socket.receive({ type: "session-changed" });
  socket.receive(delta("previous selection"));
  requests[0]!.reply(Response.json(reading("after")));
  expect((await iter.next()).value).toEqual({ kind: "missed", dropped: 1 });
  expect((await iter.next()).value).toEqual({ kind: "snapshot", pane: reading("after").snapshot.panes[0] });
});
