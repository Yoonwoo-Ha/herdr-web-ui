import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { DELEGATE_PATH, DELEGATION_CANCEL_PATH, DELEGATIONS_PATH, SDK_CLIENT_HEADER } from "../../../packages/protocol/delegation.ts";
import { withEnv, withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { createHttpTransport, createNativeClient, type OvisTransport } from "../../../packages/sdk/core.ts";
import { DELEGATION_REQUESTS, DelegationBook, type SendResult } from "../core/delegations.ts";
import * as collector from "../herdr-host/collector.ts";
import * as herdr from "../herdr/client.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { forwardMachineRequest } from "../services/machines/machine-proxy.ts";
import { forwardKind, machineRoute } from "../services/machines/machine-routing.ts";
import { delegationRoutes } from "./delegation-routes.ts";
import { handleRequest } from "./dispatch.ts";
import { NO_ROUTE } from "./route-request.ts";

afterEach(() => mock.restore());

type Pane = { pane_id: string; workspace_id: string; tab_id: string; terminal_id: string; agent: string | null; agent_status: string; agent_session: unknown };

/** A host's routes over a stub core: a roster it reads, and a book whose sends are recorded. */
function host() {
  const state = { thread: "first", drives: true, throughPc: false };
  const sends: { id: string; paneId: string; binding: string; grant: unknown; end: (result: SendResult) => void }[] = [];
  let arrived = Promise.withResolvers<void>();
  /** settles once the book handed its port a send */
  const sendArrived = () => arrived.promise;
  const codexPane = (pane_id: string, terminal = `term-${pane_id}`): Pane => ({ pane_id, workspace_id: "w", tab_id: "t", terminal_id: terminal, agent: "codex", agent_status: "idle",
    agent_session: { agent: "codex", kind: "id", value: state.thread, selection: state.thread, source: "ovis:codex" } });
  const panes = new Map<string, Pane>([
    ["A", { ...codexPane("A"), agent: "claude", agent_session: null }],
    ["B", codexPane("B")],
    ["G", { pane_id: "G", workspace_id: "w", tab_id: "t", terminal_id: "term-G", agent: "agy", agent_status: "idle", agent_session: { agent: "agy", kind: "id", source: "herdr:agy", value: "s1" } }],
    ["O", { pane_id: "O", workspace_id: "w", tab_id: "t", terminal_id: "term-O", agent: "opencode", agent_status: "idle", agent_session: { agent: "opencode", kind: "id", source: "herdr:opencode", value: "ses_A" } }],
    ["S", { pane_id: "S", workspace_id: "w", tab_id: "t", terminal_id: "term-S", agent: null, agent_status: "idle", agent_session: null }],
  ]);
  const snapshot = () => ({ herdr_lifetime: "runtime", workspaces: [{ workspace_id: "w" }], tabs: [{ tab_id: "t", workspace_id: "w" }], agents: [],
    panes: [...panes.values()].map((pane) => pane.agent === "codex" ? { ...pane, agent_session: { ...(pane.agent_session as object), value: state.thread, selection: state.thread } } : pane) });
  spyOn(herdr, "paneProcessInfo").mockImplementation(async (id) => ({ pane_id: id, shell_pid: 41000,
    foreground_processes: [{ pid: 41001, name: panes.get(id)?.agent ?? "bash", argv: [panes.get(id)?.agent ?? "bash"] }] }) as never);
  const book = new DelegationBook({
    waiting: () => false,
    send: (order) => {
      const done = Promise.withResolvers<SendResult>();
      sends.push({ id: order.id, paneId: order.paneId, binding: order.binding, grant: order.grant, end: done.resolve });
      arrived.resolve();
      arrived = Promise.withResolvers<void>();
      return { abort: () => done.resolve({ refused: { code: "read_only", message: "aborted" } }), done: done.promise, scope: order.id };
    },
    publish: () => {}, now: () => Date.now(), newId: () => crypto.randomUUID(), running: () => undefined, successor: async () => undefined, schedule: () => () => {},
  });
  const core = { delegations: book, passiveSnapshot: async () => snapshot() };
  const devices = { canDrive: () => state.drives, gated: false };
  /** `body`: JSON, or a stream the test ends itself (a body still on its way) */
  const ask = async (path: string, body?: unknown, who: "sdk" | "page" = "sdk", signal?: AbortSignal) => {
    const url = new URL(`http://host${path}`);
    const headers: Record<string, string> = { "content-type": "application/json", ...(who === "page" ? { origin: "http://host" } : { [SDK_CLIENT_HEADER]: who }) };
    const payload = body instanceof ReadableStream ? body : JSON.stringify(body);
    const request = new Request(url, body === undefined ? { headers, ...(signal ? { signal } : {}) } : { method: "POST", headers, body: payload, ...(signal ? { signal } : {}) });
    const answer = await delegationRoutes({ url, pathname: url.pathname, request, bridgeAuthorized: state.throughPc,
      permissions: { terminalGrant: () => ({ deviceId: "phone", readOnly: false }) },
      ctx: { services: { core, devices }, peer: { kind: "direct" }, timeout() {} } } as never);
    if (answer === NO_ROUTE) return { status: 0, code: "no_route", json: null as Record<string, unknown> | null };
    const response = answer as Response;
    const json = await response.json() as Record<string, unknown>;
    return { status: response.status, code: (json["error"] as { code?: string } | undefined)?.code, json };
  };
  const binding = (paneId: string) => sessionBinding(snapshot().panes.find((pane) => pane.pane_id === paneId) as never, "runtime")!;
  return { state, sends, book, core, ask, binding, panes, sendArrived };
}

const idOf = (answer: { json: Record<string, unknown> | null }) => (answer.json!["delegation"] as { id: string }).id;

describe("delegation routes", () => {
  it("pins the target on the host, sends once, and answers a retry under the key with that task even after the conversation changed", async () => {
    const { ask, sends, state, binding, sendArrived } = host();
    const pinned = binding("B");
    const sending = sendArrived();
    const first = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    await sending;
    // the first answer is lost; the conversation switches; the delegator asks again under the same key
    state.thread = "second";
    const retry = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    sends[0]!.end({ sent: true });
    const [made, again] = await Promise.all([first, retry]);
    expect(made.status).toBe(201);
    expect(again).toMatchObject({ status: 200, json: { replayed: true } });
    expect(idOf(again)).toBe(idOf(made));
    expect(sends.map((send) => send.binding)).toEqual([pinned]);
  });

  it("answers a delegator herdr moved, retrying from its new pane ID, with the task its terminal made", async () => {
    const { ask, sends, book, panes, sendArrived } = host();
    const sending = sendArrived();
    const first = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    await sending;
    sends[0]!.end({ sent: true });
    const made = await first;
    panes.set("A2", { ...panes.get("A")!, pane_id: "A2" });
    panes.delete("A");
    book.observe({ type: "pane-moved", from: "A", to: "A2" });
    const again = await ask(DELEGATE_PATH, { from: "A2", to: "B", message: "review", key: "k1" });
    expect(again).toMatchObject({ status: 200, json: { replayed: true } });
    expect(idOf(again)).toBe(idOf(made));
    expect(sends).toHaveLength(1);
  });

  it("refuses the same key for the same task with another chosen conversation", async () => {
    const { ask, sends, state, binding, sendArrived } = host();
    const first = binding("B");
    const sending = sendArrived();
    const made = ask(DELEGATE_PATH, { from: "A", to: "B", target: first, message: "review", key: "k1" });
    await sending;
    sends[0]!.end({ sent: true });
    await made;
    state.thread = "second";
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", target: binding("B"), message: "review", key: "k1" })).toMatchObject({ status: 409, code: "delegation_key_reused" });
    expect(sends).toHaveLength(1);
  });

  it("answers an identical retry with its task after the target moved, sending nothing, and sends with the asker's grant", async () => {
    const { ask, sends, book, panes, sendArrived } = host();
    const sending = sendArrived();
    const first = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    await sending;
    expect(sends[0]!.grant).toEqual({ deviceId: "phone", readOnly: false });
    sends[0]!.end({ sent: true });
    const made = await first;
    panes.set("B2", { ...panes.get("B")!, pane_id: "B2" });
    panes.delete("B");
    book.observe({ type: "pane-moved", from: "B", to: "B2" });
    const again = await ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    expect(again).toMatchObject({ status: 200, json: { replayed: true, delegation: { to: "B2" } } });
    expect(idOf(again)).toBe(idOf(made));
    expect(sends).toHaveLength(1);
  });

  it("refuses requests past the cap before reading any pane, and lets a replay whose caller left go at once", async () => {
    const { ask, book, core, sends, sendArrived } = host();
    let reads = 0;
    const read = core.passiveSnapshot;
    core.passiveSnapshot = async () => { reads++; return read(); };
    const leaves = Array.from({ length: DELEGATION_REQUESTS }, () => book.admit());
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" })).toMatchObject({ status: 429, code: "delegation_limit" });
    expect(reads).toBe(0);
    for (const leave of leaves) leave();
    const sending = sendArrived();
    const first = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    await sending;
    const gone = new AbortController();
    const retry = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" }, "sdk", gone.signal);
    gone.abort();
    // the retry is answered (or its request ends) without waiting for the send, which goes on
    await retry.catch(() => undefined);
    expect(sends).toHaveLength(1);
    sends[0]!.end({ sent: true });
    expect((await first).status).toBe(201);
  });

  it("refuses a caller's stale selection and a pane whose plain text binds to no conversation (unconfirmed agy, OpenCode, a shell)", async () => {
    const { ask, sends, book, binding, state } = host();
    const chosen = binding("B");
    state.thread = "second";
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", target: chosen, message: "review", key: "k1" })).toMatchObject({ status: 409, code: "pending_target_changed" });
    for (const [to, key] of [["G", "k2"], ["O", "k3"], ["S", "k4"]] as const) {
      expect(await ask(DELEGATE_PATH, { from: "A", to, message: "review", key })).toMatchObject({ status: 409, code: "delegation_target_required" });
    }
    expect(await ask(DELEGATE_PATH, { from: "A", to: "Z", message: "review", key: "k5" })).toMatchObject({ status: 404, code: "pane_not_found" });
    expect(sends).toEqual([]);
    expect(book.list()).toEqual([]);
  });

  it("makes nothing for a caller whose access ended while its target was verified", async () => {
    const { ask, sends, book, core, state } = host();
    const read = core.passiveSnapshot;
    core.passiveSnapshot = async () => { const snapshot = await read(); state.drives = false; return snapshot; };
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" })).toMatchObject({ status: 403, code: "delegation_access" });
    expect(sends).toEqual([]);
    expect(book.list()).toEqual([]);
  });

  it("cancels nothing for a caller whose access ended while its request body was on its way", async () => {
    const { ask, book, state } = host();
    const { delegation } = book.delegate({ pane: "A", terminal: "term-A" }, "B", "review", "k1", null, { from: "claude", to: "codex" }, { binding: "x", terminal: "term-B", agent: "codex", pid: null, start: null });
    const body = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const stream = new ReadableStream<Uint8Array>({ start: (controller) => body.resolve(controller) });
    const pending = ask(DELEGATION_CANCEL_PATH, stream, "sdk");
    const controller = await body.promise;
    // the device is revoked after the request was admitted, before its body arrived
    state.drives = false;
    controller.enqueue(new TextEncoder().encode(JSON.stringify({ id: delegation.id, by: "A" })));
    controller.close();
    expect(await pending).toMatchObject({ status: 403, code: "delegation_access" });
    expect(book.get(delegation.id)?.state).toBe("sent");
  });

  it("refuses a task whose delegating pane closed while its target was verified, and records a moved one by its new ID", async () => {
    const { ask, sends, panes, core, sendArrived } = host();
    const read = core.passiveSnapshot;
    let reads = 0;
    core.passiveSnapshot = async () => { const snapshot = await read(); if (++reads === 1) panes.delete("A"); return snapshot; };
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" })).toMatchObject({ status: 409, code: "delegation_closed" });
    expect(sends).toEqual([]);
    panes.set("A", { pane_id: "A", workspace_id: "w", tab_id: "t", terminal_id: "term-A", agent: "claude", agent_status: "idle", agent_session: null });
    reads = 0;
    core.passiveSnapshot = async () => {
      const snapshot = await read();
      if (++reads === 1) { panes.set("A2", { ...panes.get("A")!, pane_id: "A2" }); panes.delete("A"); }
      return snapshot;
    };
    const sending = sendArrived();
    const made = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k2" });
    await sending;
    sends[0]!.end({ sent: true });
    expect(await made).toMatchObject({ status: 201, json: { delegation: { from: "A2" } } });
  });

  it("holds cancels to the request cap, and answers a cancel whose caller left at once", async () => {
    const { ask, book, sends, sendArrived } = host();
    const sending = sendArrived();
    const first = ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" });
    await sending;
    const id = book.list()[0]!.id;
    const leaves = Array.from({ length: DELEGATION_REQUESTS - 1 }, () => book.admit());
    expect(await ask(DELEGATION_CANCEL_PATH, { id, by: "A" })).toMatchObject({ status: 429, code: "delegation_limit" });
    for (const leave of leaves) leave();
    const gone = new AbortController();
    const cancel = ask(DELEGATION_CANCEL_PATH, { id, by: "A" }, "sdk", gone.signal);
    gone.abort();
    // answered while the send it stops is still deciding
    await cancel.catch(() => undefined);
    sends[0]!.end({ refused: { code: "read_only", message: "aborted" } });
    expect((await first).json).toMatchObject({ delegation: { state: "cancelled" } });
  });

  it("lets the delegator or a person cancel a task, and no other pane", async () => {
    const { ask, book } = host();
    const { delegation } = book.delegate({ pane: "A", terminal: "term-A" }, "B", "review", "k1", null, { from: "claude", to: "codex" }, { binding: "x", terminal: "term-B", agent: "codex", pid: null, start: null });
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id })).toMatchObject({ status: 403, code: "delegation_not_delegator" });
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id, by: "S" })).toMatchObject({ status: 403, code: "delegation_not_delegator" });
    expect(book.get(delegation.id)?.state).toBe("sent");
    // a page names no pane: a person may cancel any task; the send on its way stops there
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id }, "page")).toMatchObject({ status: 200, json: { delegation: { state: "cancelled" } } });
  });
});

describe("delegations on another PC", () => {
  it("reads another PC's tasks through it, and refuses to make or cancel one there before sending anything", async () => {
    const paths: string[] = [];
    const transport: OvisTransport = {
      async fetch(path) { paths.push(path); return Response.json({ delegations: [] }); },
      openSocket() { throw new Error("no socket"); },
    };
    const worker = createNativeClient({ transport }, "worker");
    await worker.sessions.delegations({ paneId: "B" });
    await expect(worker.sessions.delegate({ from: "A", to: "B", message: "review", key: "k1" })).rejects.toMatchObject({ code: "delegation_remote_unsupported" });
    await expect(worker.sessions.cancelDelegation("d", { by: "A" })).rejects.toMatchObject({ code: "delegation_remote_unsupported" });
    expect(paths).toEqual(["/api/machines/worker/delegations?pane_id=B"]);
    expect(forwardKind(machineRoute("/api/machines/worker/delegations"), "GET", false)).not.toBeNull();
    for (const path of ["delegations/create", "delegations/cancel"]) {
      expect(forwardKind(machineRoute(`/api/machines/worker/${path}`), "POST", false)).toBeNull();
    }
  });

  it("refuses to make or cancel a task another PC passed on with this PC's credential, and still answers its reads", async () => {
    const { ask, book, state, sends } = host();
    const { delegation } = book.delegate({ pane: "A", terminal: "term-A" }, "B", "review", "k0", null, { from: "claude", to: "codex" }, { binding: "x", terminal: "term-B", agent: "codex", pid: null, start: null });
    state.throughPc = true;
    expect(await ask(DELEGATE_PATH, { from: "A", to: "B", message: "review", key: "k1" })).toMatchObject({ status: 409, code: "delegation_remote_unsupported" });
    expect(await ask(DELEGATION_CANCEL_PATH, { id: delegation.id, by: "A" })).toMatchObject({ status: 409, code: "delegation_remote_unsupported" });
    expect(await ask(DELEGATIONS_PATH)).toMatchObject({ status: 200 });
    expect(sends).toHaveLength(1);
    expect(book.get(delegation.id)?.state).toBe("sent");
  });

  it("keeps an SDK caller's name through another PC's proxy, so the receiving PC tells it from a person's page", async () => {
    const forwarded: (string | null)[] = [];
    const machine = { endpoint: () => ({ url: "https://worker.invalid", token: "fake" }), trackTerminal: () => () => {} };
    spyOn(globalThis, "fetch").mockImplementation((async (_url: RequestInfo | URL, init?: RequestInit) => {
      forwarded.push(new Headers(init?.headers).get(SDK_CLIENT_HEADER));
      return Response.json({});
    }) as typeof fetch);
    const transport = createHttpTransport({ url: "https://worker.invalid", fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return forwardMachineRequest(machine as never, { request, url: new URL(request.url), path: "pane/keys", kind: "api", id: "worker", readOnly: false, owner: true, herdrSidebar: undefined });
    }) as typeof fetch });
    await transport.fetch("/api/machines/worker/pane/keys", { method: "POST", body: JSON.stringify({ pane_id: "B", keys: ["enter"] }) });
    expect(forwarded).toEqual(["sdk"]);
  });
});

const quietCollector = () => spyOn(collector, "startStatusCollector").mockImplementation(() =>
  ({ ready: Promise.resolve(), structureReady: Promise.resolve(), focusReady: Promise.resolve(), refresh() {}, trackPane() {}, stop() {} }) as never);

describe("delegations through the real host", () => {
  it("serves a forwarding PC's bridge the delegation reads, and refuses it making or cancelling a task", () => {
    quietCollector();
    return withTempDir("delegation-bridge-", (dir) => withEnv({ HOME: dir, HERDR_SOCKET: `${dir}/missing.sock` }, async () => {
      const bridgeToken = crypto.randomUUID();
      await withTestServer({ token: crypto.randomUUID(), bridgeToken, machines: false, tailscaleOwner: null, sidecar: false, registerBridge: false }, async (server) => {
        const ctx = { ...server.context, peer: { kind: "channel" }, timeout() {} };
        const statuses: (number | undefined)[] = [];
        for (const path of [DELEGATIONS_PATH, DELEGATE_PATH, DELEGATION_CANCEL_PATH]) {
          const post = path !== DELEGATIONS_PATH;
          const request = new Request(`http://127.0.0.1${path}`, { headers: { host: "127.0.0.1", authorization: `Bearer ${bridgeToken}`, [SDK_CLIENT_HEADER]: "sdk", "content-type": "application/json" },
            ...(post ? { method: "POST", body: "{}" } : {}) });
          statuses.push((await handleRequest(request, ctx as never))?.status);
        }
        // the reads are served; making or cancelling a task through another PC is refused, plainly
        expect(statuses).toEqual([200, 409, 409]);
      });
    }));
  });

});
