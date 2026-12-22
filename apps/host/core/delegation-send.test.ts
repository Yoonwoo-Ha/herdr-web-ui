import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import * as codex from "../approvals/codex.ts";
import * as herdr from "../herdr/client.ts";
import * as processStart from "../platform/process-start.ts";
import { createSubmitText } from "./composer.ts";
import { hostConnection } from "./connection-kinds.ts";
import { connectionData, createConnections, type Client } from "./connections.ts";
import { sendDelegatedTask, type ConnectionHooks } from "./delegation-send.ts";
import { DelegationBook } from "./delegations.ts";
import { createPendingDelivery } from "./pending.ts";

afterEach(() => mock.restore());

/** Socket handlers that answer by script: what the connection was sent is recorded. */
function scripted(answer: (frame: Record<string, unknown>, tell: (message: unknown) => void) => void) {
  const frames: Record<string, unknown>[] = [];
  let client: Client | undefined;
  const tell = (message: unknown) => { client?.send(JSON.stringify(message)); };
  const hooks: ConnectionHooks = {
    open: (opened) => { client = opened; tell({ type: "features", features: ["submit", "input-ready", "agent-only", "session-target", "task-receipts"] }); },
    message: (_client, raw) => { const frame = JSON.parse(raw) as Record<string, unknown>; frames.push(frame); answer(frame, tell); },
    close: () => { frames.push({ type: "closed" }); },
    scopeOf: (_client, paneId, requestId) => `scope:${paneId}:${requestId}`,
  };
  return { hooks, frames, tell, connection: () => client! };
}

const order = { id: "00000000-0000-4000-8000-000000000001", paneId: "B", text: "review\r\n", binding: "binding-B", grant: undefined };
const ready = (frame: Record<string, unknown>, tell: (message: unknown) => void) => {
  if (frame["type"] === "attach") tell({ type: "input-ready", pane_id: "B" });
};
const queued = (frame: Record<string, unknown>, tell: (message: unknown) => void) => {
  if (frame["type"] === "submit") tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: true, pending: { id: "row-1", state: "queued" } });
};
const row = (state: string) => ({ type: "pending-messages", pane_id: "B", messages: [{ id: "row-1", request_id: 1, text: "review", state, created_at: "" }] });

describe("a delegated task's send", () => {
  it("is one immediate agent-only submit to the pinned conversation, under the task id, on the host's own connection", async () => {
    const { hooks, frames, connection } = scripted((frame, tell) => {
      ready(frame, tell);
      if (frame["type"] === "submit") tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: true, typed_now: true });
    });
    const sending = sendDelegatedTask(hooks, order);
    expect(sending.scope).toBe(`scope:B:${order.id}`);
    expect(await sending.done).toEqual({ sent: true });
    expect(frames.map((frame) => frame["type"])).toEqual(["attach", "submit", "closed"]);
    expect(frames[1]).toMatchObject({ pane_id: "B", text: "review", agent_only: true, delivery: "immediate", expected_target: "binding-B", command_key: order.id });
    expect(connection().data).toMatchObject({ managedReceipts: true, readOnly: false, deviceId: undefined });
    // a receipt ID of its own, never the task's visible id: no other client can send under its receipt scope
    expect(connection().data.commandBrowser).not.toBe(order.id);
    expect(hostConnection(connection().data)).toBe(true);
  });

  it("follows a submit the agent queued behind its turn until that row went", async () => {
    const { hooks, tell } = scripted((frame, tellNow) => {
      ready(frame, tellNow);
      queued(frame, tellNow);
      if (frame["type"] === "submit") queueMicrotask(() => tell({ type: "pending-messages", pane_id: "B", messages: [], removed: [{ id: "row-1", outcome: "sent" }] }));
    });
    expect(await sendDelegatedTask(hooks, order).done).toEqual({ sent: true });
  });

  it("answers a refusal before anything was typed as refused, and an unconfirmed write as unknown", async () => {
    const refusing = scripted((frame, tell) => {
      ready(frame, tell);
      if (frame["type"] === "submit") tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: false, code: "pending_target_changed", message: "changed" });
    });
    expect(await sendDelegatedTask(refusing.hooks, order).done).toEqual({ refused: { code: "pending_target_changed", message: "changed" } });
    const lost = scripted((frame, tell) => {
      ready(frame, tell);
      if (frame["type"] === "submit") tell({ type: "submit-result", id: frame["id"], pane_id: "B", ok: false, code: "submit_partial", message: "pasted" });
    });
    expect(await sendDelegatedTask(lost.hooks, order).done).toEqual({ unknown: true });
  });

  it("sends nothing once aborted before its submit", async () => {
    const early = scripted(() => {});
    const before = sendDelegatedTask(early.hooks, order);
    before.abort();
    expect(await before.done).toMatchObject({ refused: { code: "cancelled" } });
    expect(early.frames.filter((frame) => frame["type"] === "submit")).toEqual([]);
  });

  it("says typing started for a queued row the host was already typing when the cancel came", async () => {
    const { hooks, tell, frames } = scripted((frame, tellNow) => { ready(frame, tellNow); queued(frame, tellNow); });
    const sending = sendDelegatedTask(hooks, order);
    while (!frames.some((frame) => frame["type"] === "submit")) await Promise.resolve();
    tell(row("sending"));
    await Promise.resolve(); await Promise.resolve();
    sending.abort();
    expect(await sending.done).toEqual({ sent: true });
  });

  it("asks the host to hold a row a cancel caught queued, and calls it not typed only once the host says it held it", async () => {
    const { hooks, tell, frames } = scripted((frame, tellNow) => { ready(frame, tellNow); queued(frame, tellNow); });
    const sending = sendDelegatedTask(hooks, order);
    while (!frames.some((frame) => frame["type"] === "submit")) await Promise.resolve();
    await Promise.resolve(); await Promise.resolve();
    sending.abort();
    expect(frames.at(-1)).toEqual({ type: "role", mode: "observe" });
    let ended = false;
    void sending.done.then(() => { ended = true; });
    await Promise.resolve();
    expect(ended).toBe(false);
    tell(row("held"));
    expect(await sending.done).toMatchObject({ refused: { code: "cancelled" } });
    // held while it was being typed: it may have been typed, so it runs
    const second = scripted((frame, tellNow) => { ready(frame, tellNow); queued(frame, tellNow); });
    const typing = sendDelegatedTask(second.hooks, order);
    while (!second.frames.some((frame) => frame["type"] === "submit")) await Promise.resolve();
    await Promise.resolve(); await Promise.resolve();
    typing.abort();
    second.tell(row("uncertain"));
    expect(await typing.done).toEqual({ sent: true });
  });
});

/**
 * The real pending path (pending.ts, pending-frames.ts, composer.ts) and the real connection rules (connections.ts), as
 * the host's socket handlers drive them; only the panes, the agent's process and Codex's own server are stand-ins.
 */
function realHost(options: { holdTurns?: boolean } = {}) {
  const turns: string[] = [];
  const revoked = new Map<string, () => void>();
  const devices = {
    onRevoke: (id: string, end: () => void) => { revoked.set(id, end); return () => { revoked.delete(id); }; },
    canDrive: () => true, endWithGate: () => () => {},
  };
  const gate = { held: undefined as PromiseWithResolvers<void> | undefined, reached: Promise.withResolvers<void>() };
  const pane = { pane_id: "B", workspace_id: "w", tab_id: "t", terminal_id: "terminal-B", agent: "codex", agent_status: "idle",
    agent_session: { agent: "codex", kind: "id", value: "thread-1", selection: "thread-1", source: "ovis:codex" } };
  const roster = () => ({ herdr_lifetime: "runtime", workspaces: [{ workspace_id: "w" }], tabs: [{ tab_id: "t", workspace_id: "w" }], agents: [], panes: [pane] });
  spyOn(herdr, "paneGet").mockImplementation(async () => pane as never);
  spyOn(herdr, "paneProcessInfo").mockImplementation(async () => {
    gate.reached.resolve();
    await gate.held?.promise;
    return { pane_id: "B", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv: ["codex"] }] } as never;
  });
  spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
  spyOn(herdr, "agentGet").mockResolvedValue(null as never);
  spyOn(herdr, "paneRead").mockResolvedValue({ text: readFileSync(new URL("../../web/src/lib/fixtures-input-rows/codex-0.167.0/composer-ultra-empty-100.ansi", import.meta.url), "utf8") } as never);
  spyOn(codex, "servedStatus").mockImplementation(() => ({ threadId: "thread-1", model: null, context: null }));
  spyOn(codex, "servedSelection").mockImplementation(() => ({ threadId: "thread-1", selection: "thread-1" }));
  spyOn(codex, "servedConnection").mockImplementation(() => ({ selection: () => ({ threadId: "thread-1", selection: "thread-1" }), confirmsSelection: async (s: string) => s === "thread-1" }) as never);
  const turn = spyOn(codex, "servedTurn").mockImplementation(async (id, thread, text, _payload, mayWrite, confirm) => {
    if ((confirm && !await confirm()) || !mayWrite()) return "unsent";
    turns.push(`${id}/${thread}/${text}`);
    const outcome = options.holdTurns ? new Promise<"finished">(() => {}) : Promise.resolve("finished" as const);
    return { turn: "started", over: options.holdTurns ? new Promise<boolean>(() => {}) : Promise.resolve(true), task: { id: crypto.randomUUID(), outcome } } as never;
  });
  const clients = new Set<Client>();
  const connections = createConnections({ clients, present: new Set(), pending: { close() {} }, devices, detachClaimed() {}, dropClaims() {} } as never);
  const base = { options: { submitDelayMs: 0, currentLifetime: () => "runtime" }, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => false,
    SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0 };
  const { pendingFrames, holdPending } = createPendingDelivery({
    ...base, clients, serialize: async (_pane: string, run: () => Promise<void>) => run(), submitText: createSubmitText({ ...base, currentLifetime: () => "runtime" } as never),
    sight: () => ({ facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80 }), write: () => {} }),
    authorizeSocket: connections.authorizeSocket, clientSnapshot: async () => roster(), omo: { sessionOf: () => null },
  } as never);
  // the socket handlers' own routing for the frames a delegated send makes (socket.ts: open's admission, attach, submit, role)
  const hooks: ConnectionHooks = {
    open: (client) => { if (!connections.admit(client)) return; clients.add(client); client.send(JSON.stringify({ type: "features", features: [] })); },
    message: async (client, raw) => {
      const frame = JSON.parse(raw) as Record<string, unknown>;
      if (frame["type"] === "attach") { client.data.attached.set("B", { keepSize: true }); client.send(JSON.stringify({ type: "input-ready", pane_id: "B" })); }
      if (frame["type"] === "submit") await pendingFrames.submit(client, frame as never);
      if (frame["type"] === "role" && frame["mode"] === "observe") { holdPending(client); connections.setRole(client, "observe"); }
    },
    close: (client) => { clients.delete(client); },
    scopeOf: (client, paneId, requestId) => pendingFrames.tasks.keyOf(client, paneId, requestId),
  };
  const book = new DelegationBook({ waiting: () => false, send: (task) => sendDelegatedTask(hooks, task), publish: () => {}, now: () => Date.now(),
    newId: () => crypto.randomUUID(), running: () => undefined, successor: async () => undefined, schedule: () => () => {} });
  pendingFrames.tasks.watch((receipt, key) => book.receipt(receipt, key));
  const pin = { binding: sessionBinding(pane as never, "runtime")!, terminal: "terminal-B", agent: "codex", pid: 41001, start: null };
  const delegate = (grant?: unknown, text = "review") => book.delegate({ pane: "A", terminal: "terminal-A", grant }, "B", text, crypto.randomUUID(), null, { from: "claude", to: "codex" }, pin);
  /** another driving device's page, attached to the target, sending as pages do */
  const page = (deviceId: string) => {
    const client = { data: connectionData({ deviceId, readOnly: false, commandBrowser: crypto.randomUUID() }), readyState: 1,
      send: () => 1, getBufferedAmount: () => 0, close() {} } as unknown as Client;
    clients.add(client);
    client.data.attached.set("B", { keepSize: true });
    return { submit: (frame: Record<string, unknown>) => pendingFrames.submit(client, { type: "submit", id: 1, pane_id: "B", payload: frame["text"], ...frame } as never) };
  };
  return { book, turns, turn, gate, delegate, revoked, page, pin };
}

describe("a delegated task through the real send path", () => {
  it.each([
    "Read /home/me/work/brief.md and report back.",
    "/home/me/brief.md contains the task",
    "Check /status and !pwd in the guide. Compare @file, $HOME and screenshot.png with @example",
    "/plan is the command to document",
    "!pwd is the shell example to explain",
    "$review is the skill to document",
    "/plan",
    "/resume",
    "Review /tmp/draft.png",
  ])("delivers the task as text to the pinned thread once: %s", async text => {
    const { book, turns, delegate } = realHost({ holdTurns: true });
    const made = delegate(undefined, text);
    await made.sent;
    expect(book.get(made.delegation.id)?.refused).toBeUndefined();
    expect(turns).toEqual([`B/thread-1/${text}`]);
    expect(book.get(made.delegation.id)?.state).toBe("working");
  });

  it("does not let a page label a Chat command as a delegated prompt", async () => {
    const { page, turn, pin } = realHost();
    await page("phone").submit({ text: "/compact", delivery: "immediate", agent_only: true, expected_target: pin.binding, delegated: true });
    expect(turn).not.toHaveBeenCalled();
  });

  it("does not paste a prompt after a pinned turn is declined or its reply is lost", async () => {
    const { book, turns, turn, delegate } = realHost();
    turn.mockResolvedValueOnce("unsent").mockResolvedValueOnce("unknown");
    const declined = delegate(undefined, "Read /repo/task.md");
    await declined.sent;
    expect(book.get(declined.delegation.id)?.refused).toMatchObject({
      code: "session_target_unsupported", message: expect.stringContaining("Codex's server"),
    });
    const lost = delegate(undefined, "Read /repo/next.md");
    await lost.sent;
    expect(book.get(lost.delegation.id)?.state).toBe("unknown");
    expect(turn).toHaveBeenCalledTimes(2);
    expect(turns).toEqual([]);
  });

  it("reaches the pinned Codex conversation once, as a page's send would", async () => {
    const { book, turns, delegate } = realHost();
    const made = delegate();
    await made.sent;
    expect(turns).toEqual(["B/thread-1/review"]);
    expect(book.get(made.delegation.id)?.state).not.toBe("failed");
  });

  it("is refused at its last check once a cancel made its connection watch only, typing nothing", async () => {
    const { book, turns, gate, delegate } = realHost();
    gate.held = Promise.withResolvers<void>();
    const made = delegate();
    // the submit is on its way, deciding its target, when the delegator cancels
    await gate.reached.promise;
    const cancel = book.cancel(made.delegation.id, "A", false);
    gate.held.resolve();
    expect(await cancel).toMatchObject({ state: "cancelled" });
    expect(turns).toEqual([]);
  });

  it("types nothing for a device revoked after it asked, before the paste: the send carries its grant", async () => {
    const { book, turns, gate, delegate, revoked } = realHost();
    gate.held = Promise.withResolvers<void>();
    const made = delegate({ deviceId: "phone", readOnly: false });
    await gate.reached.promise;
    // the person revokes the phone while its delegated send decides its target
    revoked.get("phone")!();
    gate.held.resolve();
    await made.sent;
    expect(turns).toEqual([]);
    expect(book.get(made.delegation.id)?.state).not.toBe("done");
  });

  it("ignores another device's receipt under the task's visible id: its refused draft does not end the task", async () => {
    const { book, turns, delegate, page } = realHost({ holdTurns: true });
    const made = delegate();
    await made.sent;
    expect(book.get(made.delegation.id)?.state).toBe("working");
    // another paired device reuses the task id as its command key, with a stale target: Chat refuses it
    await page("other-phone").submit({ text: "unrelated", delivery: "immediate", agent_only: true, expected_target: "stale", command_key: made.delegation.id });
    expect(book.get(made.delegation.id)?.state).toBe("working");
    expect(turns).toEqual(["B/thread-1/review"]);
  });
});
