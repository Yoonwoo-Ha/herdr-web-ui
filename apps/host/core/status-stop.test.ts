import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import { connectionData, type Client } from "./connections.ts";
import { createServer } from "../index.ts";
import { bounded, deferred } from "../../../packages/protocol/time.test-helpers.ts";
import { LOCAL_MACHINE, type Machine } from "../../../packages/protocol/machines.ts";

const result = { snapshot: { panes: [], agents: [], workspaces: [], tabs: [], layouts: [], protocol: 1, version: "fixture" } };

/** A herdr socket that answers each request through `handle`, which may hold the reply. */
function fixture(path: string, handle: (method: string, reply: () => void, refuse: () => void) => void, direct = false) {
  return Bun.listen<{ buffer: string }>({
    unix: path,
    socket: {
      open(socket) { socket.data = { buffer: "" }; },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString();
        const end = socket.data.buffer.indexOf("\n");
        if (end < 0) return;
        const request = JSON.parse(socket.data.buffer.slice(0, end)) as { id: string; method: string };
        socket.data.buffer = socket.data.buffer.slice(end + 1);
        handle(request.method, () => {
          if (request.method === "events.subscribe") return;
          const answer = request.method === "ping" ? { protocol: 1, version: "fixture", capabilities: { direct_terminal_attach: direct } } : result;
          socket.end(`${JSON.stringify({ id: request.id, result: answer })}\n`);
        }, () => socket.end(`${JSON.stringify({ id: request.id, error: { code: "busy", message: "busy" } })}\n`));
      },
    },
  });
}

// The machine list reads the local snapshot while the hub is still being built: that first read must succeed, not fail
// until the next poll (MachineManager polls every 5 s, so the bound below sees only the first read).
it("a host's first local machine refresh reads the snapshot", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-status-start-"));
  const original = process.env["HERDR_SOCKET"];
  const path = join(root, "herdr.sock");
  const herdr = fixture(path, (_method, reply) => reply());
  let app: ReturnType<typeof createServer> | undefined;
  let unsubscribe = () => {};
  try {
    process.env["HERDR_SOCKET"] = path;
    app = createServer({ port: 0, hostname: "127.0.0.1", token: "", machines: true, sidecar: false, registerBridge: false, tailscaleOwner: null, stateDir: join(root, "state") });
    const settled = deferred<Machine>();
    unsubscribe = app.context.services.core.machines!.subscribe((event) => {
      const local = event.type === "machines" ? event.machines.find((machine) => machine.id === LOCAL_MACHINE) : undefined;
      if (local !== undefined && local.state !== "connecting") settled.resolve(local);
    });
    const local = await bounded(settled.promise, 2_000, "the first local machine refresh");
    expect({ state: local.state, error: local.error }).toEqual({ state: "connected", error: null });
  } finally {
    unsubscribe();
    await app?.stop();
    herdr.stop(true);
    if (original === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = original;
    rmSync(root, { recursive: true, force: true });
  }
});

it("shares each burst of client and passive reads separately, never reusing a read already sent to herdr", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-snapshot-burst-"));
  const original = process.env["HERDR_SOCKET"];
  const path = join(root, "herdr.sock");
  const held = deferred<() => void>();
  let reads = 0, counting = false;
  const herdr = fixture(path, (method, reply, refuse) => {
    if (counting && method === "session.snapshot" && ++reads === 1) held.resolve(refuse);
    else reply();
  });
  let app: ReturnType<typeof createServer> | undefined;
  try {
    process.env["HERDR_SOCKET"] = path;
    app = createServer({ port: 0, hostname: "127.0.0.1", token: "", machines: false, sidecar: false, registerBridge: false, tailscaleOwner: null, stateDir: join(root, "state") });
    const { clientSnapshot, passiveSnapshot } = app.context.services.core;
    await bounded(clientSnapshot(), 1_000, "the first client snapshot");
    counting = true;
    const first = Promise.allSettled([clientSnapshot(), clientSnapshot()]);
    const refuse = await bounded(held.promise, 1_000, "the first burst reaching herdr");
    const fresh = await bounded(Promise.all([clientSnapshot(), passiveSnapshot(), clientSnapshot(), passiveSnapshot()]), 1_000, "newer reads while the first is pending");
    refuse();
    expect(await first).toMatchObject([
      { status: "rejected", reason: { code: "busy" } },
      { status: "rejected", reason: { code: "busy" } },
    ]);
    expect(fresh.map(snapshot => snapshot.version)).toEqual(["fixture", "fixture", "fixture", "fixture"]);
    expect(reads).toBe(3);
    expect((await clientSnapshot()).version).toBe("fixture");
    expect(reads).toBe(4);

    const queued = Promise.allSettled([clientSnapshot(), passiveSnapshot()]);
    await app.stop();
    app = undefined;
    expect((await queued).map(read => read.status)).toEqual(["rejected", "rejected"]);
    expect(reads).toBe(4);
  } finally {
    await app?.stop();
    herdr.stop(true);
    if (original === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = original;
    rmSync(root, { recursive: true, force: true });
  }
});

// A snapshot read still waiting on herdr when the host stops must not read again: the retry would go to whatever
// socket is configured by then (the next host's, or the next test's), not to the herdr the stopped host served.
for (const replaced of [false, true]) it(`a snapshot read under way when the host stops sends no snapshot afterwards (socket replaced: ${replaced})`, async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-status-stop-"));
  const original = process.env["HERDR_SOCKET"];
  const oldPath = join(root, "old.sock");
  const newPath = join(root, "new.sock");
  const held = deferred<() => void>();
  let hold = false;
  let stopped = false;
  const afterStop: string[] = [];
  const first = fixture(oldPath, (method, reply) => {
    if (stopped) afterStop.push(method);
    if (hold && method === "session.snapshot") {
      hold = false;
      held.resolve(reply);
    } else reply();
  });
  const requests: string[] = [];
  const second = fixture(newPath, (method, reply) => { requests.push(method); reply(); });
  let app: ReturnType<typeof createServer> | undefined;
  try {
    process.env["HERDR_SOCKET"] = oldPath;
    app = createServer({ port: 0, hostname: "127.0.0.1", token: "", machines: false, sidecar: false, registerBridge: false, tailscaleOwner: null, stateDir: join(root, "state") });
    const core = app.context.services.core;
    await bounded(core.clientSnapshot(), 1_000, "the first client snapshot");
    hold = true;
    const read = core.clientSnapshot().then(() => "returned", () => "rejected");
    const release = await bounded(held.promise, 1_000, "the old socket holding the client snapshot");
    await app.stop();
    app = undefined;
    stopped = true;
    if (replaced) process.env["HERDR_SOCKET"] = newPath;
    release();
    await bounded(read, 1_000, "the stopped host's snapshot read settling");
    expect({ original: afterStop.includes("session.snapshot"), replacement: requests.includes("session.snapshot") }).toEqual({ original: false, replacement: false });
  } finally {
    await app?.stop();
    first.stop(true);
    second.stop(true);
    if (original === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = original;
    rmSync(root, { recursive: true, force: true });
  }
});

const replacements = [
  { name: "an unattached pane accepts input after a mirror replaces a direct terminal", oldDirect: true, direct: false },
  { name: "an unattached pane refuses input after a direct terminal replaces a mirror", oldDirect: false, direct: true },
  { name: "a late mirror ping cannot send old input to a direct terminal or overwrite its capability", oldDirect: false, direct: true, late: true },
  { name: "a late mirror ping cannot replay old input against another mirror", oldDirect: false, direct: false, late: true },
  { name: "forced direct attachment survives replacement by a mirror", oldDirect: true, direct: false, override: true },
  { name: "forced mirroring survives replacement by a direct terminal", oldDirect: false, direct: true, override: false },
];
for (const { name, oldDirect, direct, late, override } of replacements) it(name, async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-attach-"));
  const original = process.env["HERDR_SOCKET"];
  const oldPath = join(root, "old.sock"), newPath = join(root, "new.sock");
  const held = deferred<() => void>();
  const first = fixture(oldPath, (method, reply) => {
    if (late && method === "ping") held.resolve(reply);
    else reply();
  }, oldDirect);
  let writes = 0, pings = 0;
  const second = fixture(newPath, (method, reply) => {
    if (method === "pane.send_text") writes++;
    if (method === "ping") pings++;
    reply();
  }, direct);
  let app: ReturnType<typeof createServer> | undefined;
  try {
    process.env["HERDR_SOCKET"] = oldPath;
    app = createServer({ port: 0, hostname: "127.0.0.1", token: "", machines: false, sidecar: true, registerBridge: false,
      tailscaleOwner: null, stateDir: join(root, "state"), ...(override === undefined ? {} : { terminalAttach: override }) });
    const socket = app.context.services.core.socketHandlers;
    const receipts = new Map<number, (ok: boolean) => void>();
    const client: Client = {
      data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, close() {},
      send(raw) {
        const frame = JSON.parse(String(raw)) as ServerMessage;
        if (frame.type === "input-result") receipts.get(frame.id)?.(frame.ok);
        return 1;
      },
    };
    await socket.open(client);
    const input = (id: number, pane = "w:p1") => {
      const receipt = deferred<boolean>();
      receipts.set(id, receipt.resolve);
      void socket.message(client, JSON.stringify({ type: "input", id, pane_id: pane, text: "x" }));
      return bounded(receipt.promise, 2_000, "input receipt");
    };
    const old = input(1);
    if (!late) expect(await old).toBe(!(override ?? oldDirect));
    const release = late ? await bounded(held.promise, 1_000, "old herdr's ping") : undefined;
    process.env["HERDR_SOCKET"] = newPath;
    const mirror = !(override ?? direct);
    expect(await input(2, "w:p2")).toBe(mirror);
    if (release) {
      release();
      expect(await old).toBe(false);
    }
    expect(await input(3)).toBe(mirror);
    expect(writes).toBe(mirror ? 2 : 0);
    expect(pings).toBe(override === undefined ? 1 : 0);
    socket.close(client, 1000, "");
  } finally {
    await app?.stop();
    first.stop(true);
    second.stop(true);
    if (original === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = original;
    rmSync(root, { recursive: true, force: true });
  }
});

it("input whose pane lookup outlives its herdr never reaches the replacement", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-attach-"));
  const original = process.env["HERDR_SOCKET"];
  const oldPath = join(root, "old.sock"), newPath = join(root, "new.sock");
  // the old herdr holds the pane lookup a multi-line mirror paste makes before it is written
  const held = deferred<() => void>();
  const first = fixture(oldPath, (method, reply) => {
    if (method === "pane.process_info") held.resolve(reply);
    else reply();
  });
  let writes = 0;
  const second = fixture(newPath, (method, reply) => {
    if (method === "pane.send_text") writes++;
    reply();
  });
  let app: ReturnType<typeof createServer> | undefined;
  try {
    process.env["HERDR_SOCKET"] = oldPath;
    app = createServer({ port: 0, hostname: "127.0.0.1", token: "", machines: false, sidecar: true, registerBridge: false,
      tailscaleOwner: null, stateDir: join(root, "state") });
    const socket = app.context.services.core.socketHandlers;
    const receipt = deferred<boolean>();
    const client: Client = {
      data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, close() {},
      send(raw) {
        const frame = JSON.parse(String(raw)) as ServerMessage;
        if (frame.type === "input-result" && frame.id === 1) receipt.resolve(frame.ok);
        return 1;
      },
    };
    await socket.open(client);
    void socket.message(client, JSON.stringify({ type: "input", id: 1, pane_id: "w:p1", text: "a\nb" }));
    const release = await bounded(held.promise, 2_000, "old herdr's pane lookup");
    process.env["HERDR_SOCKET"] = newPath;
    release();
    expect(await bounded(receipt.promise, 2_000, "input receipt")).toBe(false);
    expect(writes).toBe(0);
    socket.close(client, 1000, "");
  } finally {
    await app?.stop();
    first.stop(true);
    second.stop(true);
    if (original === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = original;
    rmSync(root, { recursive: true, force: true });
  }
});
