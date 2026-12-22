import { expect, it, spyOn } from "bun:test";
import { resolve } from "node:path";
import type { Ask } from "../../../packages/protocol/ask.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { OUTPUT_HARD_BYTES } from "../terminal/output-window.ts";
import { MachineRelay } from "../services/machines/machine-relay.ts";
import type { MachineManager } from "../services/machines/machines.ts";
import type { Machine, MachineEvent } from "../../../packages/protocol/machines.ts";
import { type Client, connectionData } from "./connections.ts";
import { createSocket } from "./socket.ts";

function socket(stopped: boolean, accountEnabled = false) {
  const ended: string[] = [];
  const handler = createSocket({
    clients: new Set(), present: new Set(), stopped: () => stopped, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
    accountEnabled, end: (_client, reason) => { ended.push(reason); }, holdPending() {}, attachments: new Map(),
    clientSnapshot: async () => ({}) as SessionSnapshot, herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
  });
  const client: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, send: () => 1, close: () => {} };
  return { handler, client, ended };
}



it("sends a roster notice the socket refused once the socket drains", async () => {
  const handler = createSocket({
    clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
    end() {}, holdPending() {}, attachments: new Map(), rosterNotify: () => true,
    clientSnapshot: async () => ({}) as SessionSnapshot, herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
  });
  let roster: ((rows: Machine[]) => void) | undefined;
  let full = true;
  const sent: unknown[] = [];
  const machineEvents = { manager: { subscribe: (listener: (event: MachineEvent) => void) => { roster = (machines) => listener({ type: "machines", machines }); return () => {}; }, list: () => [] } };
  const client: Client = {
    data: connectionData({ deviceId: undefined, readOnly: false, machineEvents }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0,
    send: (raw: string) => { if (full) return 0; sent.push(JSON.parse(raw)); return raw.length; }, close: () => {},
  };
  await handler.message(client, JSON.stringify({ type: "machine-events", enabled: true, compact_agents: true, notify: true }));
  roster!([{ id: "local", name: "PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: null }]);
  expect(sent).toEqual([]);
  full = false;
  handler.drain!(client);
  expect(sent).toEqual([{ type: "machines-changed", revision: 1 }]);
});

it("answers a frame that is JSON but no object as it answers one of no known type: nothing sent, nothing thrown", async () => {
  const { handler, client } = socket(false);
  const sent = spyOn(client, "send");
  for (const frame of ["null", "[]", "1", "\"x\"", "true", "{}"]) await handler.message(client, frame);
  expect(sent).not.toHaveBeenCalled();
});

it("closes only that socket with 1011 when a frame fails outside the frame handlers' own catch", async () => {
  const { handler, client } = socket(false);
  const closed: number[] = [];
  client.close = (code?: number) => { closed.push(code ?? 0); };
  client.data.relay = { message() { throw new TypeError("relay frame failed"); } } as unknown as NonNullable<typeof client.data.relay>;
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    await handler.message(client, "{\"type\":\"ping\"}");
    expect(closed).toEqual([1011]);
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
});

it("flag off: a socket ignores It's me as before, without answering", async () => {
  const { handler, client } = socket(false);
  const sent = spyOn(client, "send");
  client.data.deviceId = "member";
  await handler.message(client, JSON.stringify({ type: "notice-answer", id: "admission", answer: "its_me" }));
  expect(sent).not.toHaveBeenCalled();
});

it("tells a new connection its features before its snapshot, which waits on herdr, and even when that read fails", async () => {
  for (const outcome of ["read", "failed"] as const) {
    let settle: (snapshot: SessionSnapshot) => void = () => {};
    let fail: (error: Error) => void = () => {};
    const held = new Promise<SessionSnapshot>((resolve, reject) => { settle = resolve; fail = reject; });
    const handler = createSocket({
      clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
      end() {}, holdPending() {}, attachments: new Map(),
      clientSnapshot: () => held, herdrLifetime: () => outcome === "read" ? "herdr-a" : undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
    });
    const frames: { type: string; features?: string[]; code?: string; connection?: string; herdr_lifetime?: string }[] = [];
    const client: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; }, close: () => {} };
    const opened = handler.open!(client);
    expect(frames.map((frame) => frame.type)).toEqual(["features"]);
    expect(frames[0]!.features).toEqual(expect.arrayContaining(["submit", "pending-input", "terminal-insert", "watch", "codex-text-paths"]));
    expect(frames[0]!.features).not.toContain("terminal-history");
    // herdr's attach never says how the program reads an arrow: the browser names it for herdr to encode
    expect(frames[0]!.features).not.toContain("terminal-modes");
    expect(frames[0]!.connection).toBe(client.data.connectionId);
    expect(frames[0]!.herdr_lifetime).toBe(outcome === "read" ? "herdr-a" : undefined);
    if (outcome === "read") settle({ workspaces: [], panes: [], agents: [], layouts: [] } as unknown as SessionSnapshot);
    else fail(new Error("herdr session.snapshot timed out after 10000ms"));
    await opened;
    expect(frames.map((frame) => frame.type)).toEqual(outcome === "read" ? ["features", "snapshot"] : ["features", "error"]);
    if (outcome === "read") expect(frames[1]!.features).toEqual(frames[0]!.features);
  }
});

it("names the folder OVIS_PASTE_DIR sends uploads to in the features frame, and none for each pane's .ovis (#2771)", async () => {
  const previous = process.env["OVIS_PASTE_DIR"];
  try {
    for (const [override, readOnly, told] of [[" /tmp/shots.png backup ", false, resolve("/tmp/shots.png backup")], [" /tmp/shots.png backup ", true, undefined], [undefined, false, undefined]] as const) {
      if (override === undefined) delete process.env["OVIS_PASTE_DIR"]; else process.env["OVIS_PASTE_DIR"] = override;
      const handler = createSocket({
        clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
        end() {}, holdPending() {}, attachments: new Map(),
        clientSnapshot: async () => ({ workspaces: [], panes: [], agents: [], layouts: [] }) as unknown as SessionSnapshot, herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
      });
      const frames: { type: string; paste_dir?: string }[] = [];
      const client: Client = { data: connectionData({ deviceId: undefined, readOnly }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; }, close: () => {} };
      await handler.open!(client);
      expect(frames[0]).toMatchObject({ type: "features" });
      expect(frames[0]!.paste_dir).toBe(told);
    }
  } finally {
    if (previous === undefined) delete process.env["OVIS_PASTE_DIR"]; else process.env["OVIS_PASTE_DIR"] = previous;
  }
});

it("lists account-opens-all/1 by default but not with OVIS_ACCOUNT_OPENS_ALL=0", async () => {
  const previous = process.env["OVIS_ACCOUNT_OPENS_ALL"];
  try {
    for (const [flag, listed] of [[undefined, true], ["0", false], ["1", true]] as const) {
      if (flag === undefined) delete process.env["OVIS_ACCOUNT_OPENS_ALL"]; else process.env["OVIS_ACCOUNT_OPENS_ALL"] = flag;
      const handler = createSocket({
        clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
        end() {}, holdPending() {}, attachments: new Map(),
        clientSnapshot: async () => ({ workspaces: [], panes: [], agents: [], layouts: [] }) as unknown as SessionSnapshot, herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
      });
      const frames: { type: string; features?: string[] }[] = [];
      const client: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; }, close: () => {} };
      await handler.open!(client);
      expect({ flag, listed: frames[0]!.features!.includes("account-opens-all/1") }).toEqual({ flag, listed });
    }
  } finally {
    if (previous === undefined) delete process.env["OVIS_ACCOUNT_OPENS_ALL"]; else process.env["OVIS_ACCOUNT_OPENS_ALL"] = previous;
  }
});

it("offers no watch where none can be drawn (herdr-core), and ends a watch sent anyway without starting one", async () => {
  const watched: string[] = [];
  const handler = createSocket({
    clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => false, terminalHistory: () => true, terminalModes: () => true,
    watchPane: (_client, paneId) => { watched.push(paneId); }, unwatchPane() {},
    end() {}, holdPending() {}, attachments: new Map(),
    clientSnapshot: async () => ({ workspaces: [], panes: [], agents: [], layouts: [] }) as unknown as SessionSnapshot, herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
  });
  const frames: { type: string; features?: string[]; pane_id?: string; code?: string }[] = [];
  const client: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; }, close: () => {} };
  await handler.open!(client);
  expect(frames.map((frame) => frame.type)).toEqual(["features", "snapshot"]);
  for (const frame of frames) {
    expect(frame.features).not.toContain("watch");
    // herdr-core keeps no viewport to scroll: its attaches replay history for the browser to keep
    expect(frame.features).toContain("terminal-history");
    // hc's attach carries the program's modes: the browser types a plain arrow as xterm encodes it
    expect(frame.features).toContain("terminal-modes");
    expect(frame.features).toEqual(expect.arrayContaining(["submit", "pending-input", "conversation-watch", "terminal-insert"]));
  }
  frames.length = 0;
  await handler.message!(client, JSON.stringify({ type: "watch", pane_id: "t1", cols: 80, rows: 24 }));
  expect(frames).toEqual([{ type: "watch-end", pane_id: "t1" }]);
  expect(watched).toEqual([]);
  frames.length = 0;
  await handler.message!(client, JSON.stringify({ type: "watch", pane_id: "t1", cols: 0, rows: 24 }));
  expect(frames.map((frame) => frame.code)).toEqual(["invalid_geometry"]);
});

it("refuses a watch whose pane id is no nonempty string before anything is started for it", async () => {
  const watched: unknown[] = [];
  const unwatched: unknown[] = [];
  const handler = createSocket({
    clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false,
    watchPane: (_client, paneId) => { watched.push(paneId); }, unwatchPane: (_client, paneId) => { unwatched.push(paneId); },
    end() {}, holdPending() {}, attachments: new Map(),
    clientSnapshot: async () => ({ workspaces: [], panes: [], agents: [], layouts: [] }) as unknown as SessionSnapshot, herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
  });
  const frames: { type: string; code?: string }[] = [];
  const client: Client = { data: connectionData({ deviceId: undefined, readOnly: true }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; }, close() {} };
  await handler.open!(client);
  frames.length = 0;
  // an array is another Map key every time: each such frame would start one more observe process, which no unwatch could name
  // and an id shaped as an option would be read as one by herdr's own command line, which is handed the id as it came
  // and one no pane has: megabytes of it would be logged and sent back for each frame
  for (const paneId of [["w1:p1"], 7, null, undefined, "", "   ", { id: "w1:p1" }, "--help", "-V", "--socket=/tmp/x", " --help", "p".repeat(257), "w1:p1\u0000", "w1\np1"]) {
    await handler.message!(client, JSON.stringify({ type: "watch", pane_id: paneId, cols: 80, rows: 24 }));
    await handler.message!(client, JSON.stringify({ type: "unwatch", pane_id: paneId }));
  }
  expect([watched, unwatched]).toEqual([[], []]);
  expect(frames.map((frame) => frame.code)).toEqual(Array.from({ length: 28 }, () => "invalid_watch"));
  for (const paneId of ["w1:p1", "p".repeat(256)]) await handler.message!(client, JSON.stringify({ type: "watch", pane_id: paneId, cols: 80, rows: 24 }));
  expect(watched).toEqual(["w1:p1", "p".repeat(256)]);
});

it("delivers a session snapshot larger than the transport budget to a socket with nothing queued (#2566)", async () => {
  const snapshot = { workspaces: [], panes: Array.from({ length: 600 }, (_, i) => ({ pane_id: `p${i}`, cwd: `/w/${"x".repeat(2000)}` })), agents: [], layouts: [] } as unknown as SessionSnapshot;
  expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeGreaterThan(OUTPUT_HARD_BYTES);
  const handler = createSocket({
    clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
    end() {}, holdPending() {}, attachments: new Map(),
    clientSnapshot: async () => snapshot, herdrLifetime: () => undefined, browserSnapshot: (read) => read, countVisit() {}, drainOutput() {}, frames: {} as never,
  });
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: (request, bun) => bun.upgrade(request, { data: connectionData({ deviceId: undefined, readOnly: false }) }) ? undefined : new Response(null, { status: 400 }),
    websocket: handler,
  });
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
  try {
    const types: string[] = [];
    const outcome = Promise.withResolvers<string>();
    ws.onmessage = (event) => {
      const frame = JSON.parse(String(event.data)) as { type: string; snapshot?: SessionSnapshot };
      types.push(frame.type);
      if (frame.type === "snapshot") outcome.resolve(`snapshot with ${frame.snapshot!.panes.length} panes`);
    };
    ws.onclose = (event) => outcome.resolve(`closed ${event.code} ${event.reason}`);
    const timer = setTimeout(() => outcome.resolve("timed out"), 5_000);
    try {
      expect(await outcome.promise).toBe("snapshot with 600 panes");
    } finally {
      clearTimeout(timer);
    }
    expect(types).toEqual(["features", "snapshot"]);
  } finally {
    ws.close();
    await server.stop(true);
  }
});

for (const arrives of ["before the browser's socket opens", "after the browser's socket opened"] as const) {
  it(`relays a remote PC's session snapshot larger than the transport budget that arrives ${arrives} (#2573)`, async () => {
    const snapshot = { workspaces: [], panes: Array.from({ length: 600 }, (_, i) => ({ pane_id: `p${i}`, cwd: `/w/${"x".repeat(2000)}` })), agents: [], layouts: [] } as unknown as SessionSnapshot;
    const frames = [JSON.stringify({ type: "features", features: [] }), JSON.stringify({ type: "snapshot", snapshot }), JSON.stringify({ type: "pty-data", pane_id: "p0", data: "after" })];
    expect(Buffer.byteLength(frames[1]!)).toBeGreaterThan(OUTPUT_HARD_BYTES);
    const early = arrives === "before the browser's socket opens";
    const pc = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch: (request, bun) => bun.upgrade(request) ? undefined : new Response(null, { status: 400 }),
      websocket: {
        open(socket) { if (early) for (const frame of frames) socket.send(frame); },
        message(socket) { if (!early) for (const frame of frames) socket.send(frame); },
      },
    });
    const manager = { endpoint: () => ({ url: `http://127.0.0.1:${pc.port}`, token: "test" }), trackTerminal: () => () => {} } as unknown as MachineManager;
    const handler = createSocket({
      clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
      end() {}, holdPending() {}, attachments: new Map(),
      clientSnapshot: async () => snapshot, herdrLifetime: () => undefined, browserSnapshot: (read) => read, countVisit() {}, drainOutput() {}, frames: {} as never,
    });
    const relays: MachineRelay[] = [];
    const server = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      async fetch(request, bun) {
        const relay = new MachineRelay(manager, "pc", false, (read) => read);
        relays.push(relay);
        if (early) {
          const held = Promise.withResolvers<void>();
          let count = 0;
          const upstream = (relay as unknown as { upstream: WebSocket }).upstream;
          upstream.addEventListener("message", () => { if (++count === frames.length) held.resolve(); });
          upstream.addEventListener("close", () => held.resolve());
          await relay.ready;
          await held.promise;
        } else await relay.ready;
        return bun.upgrade(request, { data: connectionData({ relay, deviceId: undefined, readOnly: false }) }) ? undefined : new Response(null, { status: 400 });
      },
      websocket: handler,
    });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    try {
      const told: string[] = [];
      const outcome = Promise.withResolvers<string>();
      ws.onopen = () => { if (!early) ws.send(JSON.stringify({ type: "presence", active: true })); };
      ws.onmessage = (event) => { told.push(String(event.data)); if (told.length === frames.length) outcome.resolve("all frames"); };
      ws.onclose = (event) => outcome.resolve(`closed ${event.code} ${event.reason}`);
      const timer = setTimeout(() => outcome.resolve("timed out"), 5_000);
      try {
        expect(await outcome.promise).toBe("all frames");
      } finally {
        clearTimeout(timer);
      }
      expect(told).toEqual(frames);
    } finally {
      ws.close();
      for (const relay of relays) relay.close();
      await server.stop(true);
      await pc.stop(true);
    }
  });
}

it("records an abnormal close while running and stays quiet once the server is stopping", () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const running = socket(false);
    running.handler.close!(running.client, 4001, "");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({ event: "websocket.failed", close_code: 4001 });
    const stopping = socket(true);
    stopping.handler.close!(stopping.client, 1006, "");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(stopping.ended).toEqual(["closed"]);
  } finally {
    warn.mockRestore();
  }
});

it("words an error frame's message by the server's view of failed herdr calls, keeping the frame's own code, and keeps its own without a view", async () => {
  const view = () => ({ code: "worded", message: "the view's words" });
  const told: Record<string, { code?: string | undefined; message?: string | undefined }[]> = {};
  for (const [name, herdrFailure] of [["view", view], ["none", undefined]] as const) {
    const handler = createSocket({
      clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
      end() {}, holdPending() {}, attachments: new Map(), herdrFailure,
      clientSnapshot: async () => { throw new TypeError("a fault of the bridge's own"); }, herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {},
      frames: { resize: () => { throw new TypeError("a fault of the bridge's own"); } } as never,
    });
    const frames: { type: string; code?: string; message?: string }[] = [];
    const client: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; }, close: () => {} };
    await handler.open!(client);
    await handler.message!(client, JSON.stringify({ type: "resize", pane_id: "w1:p1", cols: 80, rows: 24 }));
    told[name] = frames.filter((frame) => frame.type === "error").map(({ code, message }) => ({ code, message }));
    expect(frames.filter(frame => frame.type === "error").map(frame => "operation" in frame ? frame.operation : null))
      .toEqual(["session.snapshot", null]);
  }
  expect(told).toEqual({
    view: [{ code: "snapshot_failed", message: view().message }, { code: "command_failed", message: view().message }],
    none: [{ code: "snapshot_failed", message: "a fault of the bridge's own" }, { code: "command_failed", message: "a fault of the bridge's own" }],
  });
});

it("tells a device that may answer a whole question, any other its words and state, and nobody anything while there is none", async () => {
  const ask: Ask = { id: "a1", rev: 2, from: "p1", agent: "claude", state: "delivered", question: "Merge it?", why: "Customer X waits for it.",
    choices: [{ label: "Merge it" }, { label: "Not yet" }], choice: 0, answeredBy: "Phone", createdAt: 1, updatedAt: 2 };
  const told = async (access: { readOnly?: boolean; bridge?: boolean; managedReceipts?: boolean }, asks: () => readonly Ask[]) => {
    const handler = createSocket({
      clients: new Set(), present: new Set(), stopped: () => false, admit: () => true, setRole() {}, watchable: () => true, terminalHistory: () => false, terminalModes: () => false, watchPane() {}, unwatchPane() {},
      end() {}, holdPending() {}, attachments: new Map(), asks,
      clientSnapshot: async () => ({}) as SessionSnapshot, herdrLifetime: () => undefined, browserSnapshot: (snapshot) => snapshot, countVisit() {}, drainOutput() {}, frames: {} as never,
    });
    const sent: { type: string; asks?: unknown[] }[] = [];
    await handler.open!({ data: connectionData({ deviceId: "d", readOnly: false, ...access }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0,
      send: (raw: string) => { sent.push(JSON.parse(raw)); return raw.length; }, close: () => {} } as Client);
    return sent.find(({ type }) => type === "asks")?.asks;
  };
  expect(await told({}, () => [ask])).toEqual([ask]);
  const { id, rev, from, agent, state, question, createdAt, updatedAt } = ask;
  const watched = [{ id, rev, from, agent, state, question, choices: [], createdAt, updatedAt }];
  for (const access of [{ readOnly: true }, { bridge: true }, { managedReceipts: true }]) expect(await told(access, () => [ask])).toEqual(watched);
  expect(await told({}, () => [])).toBeUndefined();
});
