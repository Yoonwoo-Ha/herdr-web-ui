import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentsApi, createOvisLink } from "../../../packages/sdk/fap.ts";
import { createServer, type ServerInstance } from "../index.ts";
import * as fapBridge from "../services/fap/bridge.ts";
import { MAX_SESSIONS } from "./fap-routes.ts";
import { FAP_TERMINAL_PATH } from "../../../packages/protocol/fap-terminal.ts";

const fake = fileURLToPath(new URL("../services/fap/link-serve.fake.ts", import.meta.url));
const stateDir = mkdtempSync(join(tmpdir(), "ovis-fap-route-"));
let app: ServerInstance;
let watch = { id: "", token: "" };
let drive = { id: "", token: "" };

const TEST_OPS = ["thread_create", "thread_list", "thread_read", "thread_send", "harnesses", "models", "sessions", "thread_config_get"];

type Caller = "signed out" | "watch" | "drive" | "owner";
const CALLERS: readonly Caller[] = ["signed out", "watch", "drive", "owner"];
const authorization = (caller: Caller): Record<string, string> =>
  caller === "signed out" ? {} : { authorization: caller === "owner" ? "Bearer owner-token" : `Device ${caller === "watch" ? watch.token : drive.token}` };

beforeAll(() => {
  process.env["OVIS_FAP_LINK_COMMAND"] = JSON.stringify([process.execPath, fake]);
  process.env["FAKE_OPS"] = JSON.stringify(TEST_OPS);
  // the fake counts its starts here, so "the same child" in a test below is a fact and not a default
  process.env["FAKE_STATE"] = join(stateDir, "fake-starts");
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "owner-token", tailscaleOwner: null, machines: false, sidecar: false });
  const store = app.context.services.devices;
  // a first pairing is confirmed by its first use; one left unconfirmed is dropped by the next pairing
  const watching = store.pair(store.startPairing().code, "Watch", "watch");
  if (watching === null) throw new Error("the watch device did not pair");
  store.match(watching.token);
  watch = { id: watching.device.id, token: watching.token };
  const driving = store.pair(store.startPairing().code, "Drive", "drive");
  if (driving === null) throw new Error("the drive device did not pair");
  store.match(driving.token);
  drive = { id: driving.device.id, token: driving.token };
});
afterAll(async () => {
  await fapBridge.hostBridge().close();
  await app?.stop();
  delete process.env["OVIS_FAP_LINK_COMMAND"];
  delete process.env["FAKE_OPS"];
  delete process.env["FAKE_STATE"];
  rmSync(stateDir, { recursive: true, force: true });
});

/** The answer to a websocket upgrade request read as plain HTTP: what a refused upgrade gets. */
async function upgradeAnswer(path: string, caller: Caller, extra: Record<string, string> = {}): Promise<{ status: number; code?: string }> {
  const response = await fetch(`http://127.0.0.1:${app.port}${path}`, { headers: {
    ...authorization(caller), upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...extra,
  } });
  const text = await response.text();
  let code: string | undefined;
  try { code = (JSON.parse(text) as { error?: { code?: string } }).error?.code; } catch { code = undefined; }
  return code === undefined ? { status: response.status } : { status: response.status, code };
}

/** A websocket that opened, or null when the upgrade was refused; bounded at 5 s. */
async function connect(path: string, caller: Caller, extra: Record<string, string> = {}): Promise<WebSocket | null> {
  const Socket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket;
  const ws = new Socket(`ws://127.0.0.1:${app.port}${path}`, { headers: { ...authorization(caller), ...extra } });
  return await new Promise<WebSocket | null>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error("upgrade did not settle within 5 seconds")), 5_000);
    ws.addEventListener("open", () => { clearTimeout(deadline); resolve(ws); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(deadline); resolve(null); }, { once: true });
  });
}

/** Sends one frame and waits for the next message, bounded at 10 s. */
async function ask(ws: WebSocket, frame: unknown): Promise<Record<string, unknown>> {
  const answer = new Promise<Record<string, unknown>>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error("no answer within 10 seconds")), 10_000);
    ws.addEventListener("message", (event) => { clearTimeout(deadline); resolve(JSON.parse(String(event.data)) as Record<string, unknown>); }, { once: true });
  });
  ws.send(JSON.stringify(frame));
  return answer;
}

describe("the /ws routes keep today's answers", () => {
  it("/ws: signed out 401; watch, drive and owner open the socket", async () => {
    const opened: Record<string, unknown> = {};
    for (const caller of CALLERS) {
      if (caller === "signed out") { opened[caller] = (await upgradeAnswer("/ws", caller)).status; continue; }
      const ws = await connect("/ws", caller);
      opened[caller] = ws !== null;
      ws?.close();
    }
    expect(opened).toEqual({ "signed out": 401, watch: true, drive: true, owner: true });
  });

  it("/ws?machine_id=<another PC>: signed out 401; the others hear that PC is offline (503)", async () => {
    const answered: Record<string, unknown> = {};
    for (const caller of CALLERS) answered[caller] = await upgradeAnswer("/ws?machine_id=other-pc", caller);
    expect(answered).toEqual({
      "signed out": { status: 401 },
      watch: { status: 503, code: "machine_offline" }, drive: { status: 503, code: "machine_offline" }, owner: { status: 503, code: "machine_offline" },
    });
  });

  it("/ws/<anything else>: the public app shell (200) for everyone, and no socket", async () => {
    for (const caller of CALLERS) {
      expect(await upgradeAnswer("/ws/other", caller)).toEqual({ status: 200 });
      expect((await fetch(`http://127.0.0.1:${app.port}/ws/other`, { headers: authorization(caller) })).status).toBe(200);
    }
  });
});

describe("/ws/fap", () => {
  it("rejects a watcher or a caller-supplied terminal address before looking up a worker", async () => {
    const post = (caller: Caller) => fetch(`http://127.0.0.1:${app.port}${FAP_TERMINAL_PATH}`, {
      method: "POST", headers: { ...authorization(caller), "content-type": "application/json" },
      body: JSON.stringify({ thread: crypto.randomUUID(), hostId: "host", bootId: "server", to: "t42" }),
    });
    expect((await post("watch")).status).toBe(403);
    expect((await post("owner")).status).toBe(400);
  });

  it("lets an SDK orchestrator inspect panes and real FAP threads through one read link", async () => {
    const link = createOvisLink({ url: `http://127.0.0.1:${app.port}`, token: "owner-token" });
    try {
      expect(await link.hello()).toMatchObject({ access: "read" });
      expect(await createAgentsApi(() => link).list()).toMatchObject({ kind: "ok", threads: [{ name: "codex-c1" }] });
      expect(await link.call("ovis_session_list", {})).toMatchObject({ kind: "ok", value: expect.any(Array) });
      expect(await link.call("ovis_session_send", { paneId: "p", message: "hi" }))
        .toMatchObject({ kind: "error", error: { code: "scope_denied" } });
    } finally {
      await link.close();
    }
  });

  it("refuses signed out 401; drive and owner get operate; watch gets server-enforced read mode even with ?mode=operate", async () => {
    expect(await upgradeAnswer("/ws/fap", "signed out")).toEqual({ status: 401, code: "unauthorized" });
    for (const caller of ["drive", "owner"] as const) {
      const ws = await connect("/ws/fap", caller);
      expect(ws).not.toBeNull();
      if (ws === null) continue;
      expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "operate", ops: TEST_OPS } });
      expect(await ask(ws, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } }))
        .toMatchObject({ id: 2, result: { kind: "ok", threads: [{ name: "codex-c1" }] } });
      ws.close();
    }

    // owner may opt into read mode
    const ownerRead = await connect("/ws/fap?mode=read", "owner");
    expect(ownerRead).not.toBeNull();
    if (ownerRead !== null) {
      expect(await ask(ownerRead, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "read", ops: ["thread_list", "thread_read", "harnesses"] } });
      ownerRead.close();
    }

    // watch device is forced to read mode even when requesting ?mode=operate
    const watchWs = await connect("/ws/fap?mode=operate", "watch");
    expect(watchWs).not.toBeNull();
    if (watchWs !== null) {
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
        .toMatchObject({ jsonrpc: "2.0", id: 1, result: { link: 1, wire: 1, access: "read", ops: ["thread_list", "thread_read", "harnesses"] } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } }))
        .toMatchObject({ id: 2, result: { kind: "ok", threads: [{ name: "codex-c1" }] } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_read", params: { thread: "00000000-0000-7000-8000-0000000000c1" } } }))
        .toMatchObject({ id: 3, result: { kind: "ok", thread: { name: "codex-c1" } } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 4, method: "call", params: { op: "harnesses", params: {} } }))
        .toMatchObject({ id: 4, result: { kind: "ok", harnesses: [{ id: "codex" }] } });
      expect(await ask(watchWs, { jsonrpc: "2.0", id: 5, method: "subscribe", params: { thread: "00000000-0000-7000-8000-0000000000c1" } }))
        .toEqual({ jsonrpc: "2.0", id: 5, result: { sub: 5 } });
      watchWs.send(JSON.stringify({ jsonrpc: "2.0", method: "cancel", params: { id: 5 } }));

      let id = 6;
      for (const op of ["thread_create", "thread_send", "models", "sessions", "thread_config_get"]) {
        expect(await ask(watchWs, { jsonrpc: "2.0", id, method: "call", params: { op, params: {} } }))
          .toMatchObject({ id, error: { code: 102, data: { op } } });
        id += 1;
      }
      expect(await ask(watchWs, { jsonrpc: "2.0", id, method: "call", params: { op: "thread_list", params: { all_scope: true } } }))
        .toMatchObject({ id, error: { code: 102, data: { field: "all_scope" } } });
      id += 1;
      expect(await ask(watchWs, { jsonrpc: "2.0", id, method: "call", params: { op: "thread_read", params: { thread: "00000000-0000-7000-8000-0000000000c1", all_scope: true } } }))
        .toMatchObject({ id, error: { code: 102, data: { field: "all_scope" } } });
      watchWs.close();
    }
  });

  it("refuses another origin 403 and another PC 400, before any socket", async () => {
    expect(await upgradeAnswer("/ws/fap", "owner", { origin: "https://elsewhere.example" })).toEqual({ status: 403 });
    expect(await upgradeAnswer("/ws/fap?machine_id=other-pc", "owner")).toEqual({ status: 400, code: "unsupported" });
  });

  it("upgrades behind a proxy that forwards wss, as /ws does", async () => {
    const ws = await connect("/ws/fap", "owner", { host: "proxy.example.test", origin: "https://proxy.example.test", "x-forwarded-proto": "wss", "sec-fetch-site": "same-origin" });
    expect(ws).not.toBeNull();
    ws?.close();
  });

  it("keeps the same child serving another socket after one sent a line out of grammar", async () => {
    const bad = await connect("/ws/fap", "owner");
    const good = await connect("/ws/fap", "drive");
    if (bad === null || good === null) throw new Error("a socket did not open");
    for (const ws of [bad, good]) expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } })).toMatchObject({ id: 1, result: { wire: 1 } });
    const before = await ask(good, { jsonrpc: "2.0", id: 2, method: "call", params: { op: "thread_list", params: {} } }) as { result: { start: number } };
    const closed = new Promise<number>((resolve) => bad.addEventListener("close", (event) => resolve(event.code), { once: true }));
    bad.send("{not json");
    expect(await closed).toBe(1002);
    const after = await ask(good, { jsonrpc: "2.0", id: 3, method: "call", params: { op: "thread_list", params: {} } }) as { result: { kind: string; start: number } };
    expect(after.result.kind).toBe("ok");
    expect(after.result.start).toBe(before.result.start);
    good.close();
  });

  it("answers 503 busy past MAX_SESSIONS sockets", async () => {
    const open: WebSocket[] = [];
    try {
      for (let i = 0; i < MAX_SESSIONS; i += 1) {
        const ws = await connect("/ws/fap", "owner");
        if (ws === null) throw new Error(`socket ${i} did not open`);
        open.push(ws);
      }
      expect(await upgradeAnswer("/ws/fap", "owner")).toEqual({ status: 503, code: "busy" });
    } finally {
      const closing = open.map((ws) => new Promise<void>((resolve) => { ws.addEventListener("close", () => resolve(), { once: true }); ws.close(); }));
      await Promise.all(closing);
    }
  });

  it("closes a device's link socket, hello done, when the device is changed to watch", async () => {
    const ws = await connect("/ws/fap", "drive");
    if (ws === null) throw new Error("the drive device's socket did not open");
    expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } })).toMatchObject({ id: 1, result: { wire: 1 } });
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (event) => resolve(event.code), { once: true }));
    app.context.services.devices.update(drive.id, { role: "watch" });
    expect(await closed).toBe(1008);
    app.context.services.devices.update(drive.id, { role: "drive" });
  });

  it("closes a connected watch device's /ws/fap socket on revocation", async () => {
    const store = app.context.services.devices;
    const ephemeral = store.pair(store.startPairing().code, "Watch Revoke", "watch");
    if (ephemeral === null) throw new Error("ephemeral watch device did not pair");
    store.match(ephemeral.token);
    const ws = await connect("/ws/fap", "signed out", { authorization: `Device ${ephemeral.token}` });
    if (ws === null) throw new Error("the watch device's socket did not open");
    expect(await ask(ws, { jsonrpc: "2.0", id: 1, method: "hello", params: { versions: [1] } }))
      .toMatchObject({ id: 1, result: { wire: 1, access: "read" } });
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (event) => resolve(event.code), { once: true }));
    store.revoke(ephemeral.device.id);
    expect(await closed).toBe(1008);
  });

  it("refuses /ws/fap with 400 unsupported on a fapDisabled server without touching hostBridge", async () => {
    const disabledStateDir = mkdtempSync(join(tmpdir(), "ovis-fap-disabled-"));
    const bridgeSpy = spyOn(fapBridge, "hostBridge");
    const disabledApp = createServer({
      port: 0,
      hostname: "127.0.0.1",
      stateDir: disabledStateDir,
      token: "disabled-token",
      tailscaleOwner: null,
      machines: false,
      sidecar: false,
      fapDisabled: true,
    });
    try {
      const response = await fetch(`http://127.0.0.1:${disabledApp.port}/ws/fap`, {
        headers: {
          authorization: "Bearer disabled-token",
          upgrade: "websocket",
          connection: "Upgrade",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "unsupported" } });
      expect(bridgeSpy).not.toHaveBeenCalled();
    } finally {
      bridgeSpy.mockRestore();
      await disabledApp.stop();
      rmSync(disabledStateDir, { recursive: true, force: true });
    }
  });
});
