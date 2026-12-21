import { describe, expect, it, jest } from "bun:test";
import { createOvisClient, createSurface, isOvisError, toSafeErrorPayload } from "./index.ts";
import { createTerminalsApi, submitAgentMessageNow } from "./terminals.ts";
import type { OvisTransport, OvisWebSocketLike } from "./transport.ts";

const pane = "w1:p1";
const features = ["submit", "input-ready", "agent-only"];
const ready = { type: "input-ready", pane_id: pane };
const receipt = { type: "submit-result", pane_id: pane, id: 1, ok: true };

function fixture() {
  const paths: string[] = [];
  const sent: unknown[] = [];
  const ws: OvisWebSocketLike & { readyState: number } = {
    CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, readyState: 1,
    onopen: null, onmessage: null, onclose: null, onerror: null,
    send(raw) { if (typeof raw !== "string") throw new Error("Expected a JSON frame"); sent.push(JSON.parse(raw)); },
    close() { ws.readyState = ws.CLOSED; ws.onclose?.({}); },
  };
  const transport: OvisTransport = {
    fetch(path) { paths.push(path); throw new Error("Unexpected HTTP request"); },
    openSocket(path) { paths.push(path); return ws; },
  };
  const receive = (frame: unknown) => ws.onmessage?.({ data: JSON.stringify(frame) });
  return { transport, paths, ws, sent, receive };
}

describe("agent-only chat submit", () => {
  it("does not attach when opening the socket aborts the send", async () => {
    const { transport, ws, sent } = fixture();
    const control = new AbortController();
    transport.openSocket = () => { control.abort(); return ws; };
    await expect(submitAgentMessageNow(transport, undefined, pane, "hi", { signal: control.signal }))
      .rejects.toMatchObject({ code: "aborted" });
    expect(ws.readyState).toBe(ws.CLOSED);
    expect(sent).toEqual([]);
  });

  it("pins an optional target to a machine and pane, or stops before submission", async () => {
    const { transport, receive, sent, paths } = fixture();
    const target = { machineId: "east", paneId: pane, binding: "seen-session" };
    for (const other of [{ ...target, machineId: "west" }, { ...target, paneId: "other" }]) {
      await expect(submitAgentMessageNow(transport, "east", pane, "hi", { target: other }))
        .rejects.toMatchObject({ code: "pending_target_changed", retryable: false });
    }
    expect(paths).toEqual([]);
    const result = submitAgentMessageNow(transport, "east", pane, "hi", { target });
    target.binding = "changed";
    receive({ type: "features", features: [...features, "session-target"] });
    receive(ready);
    expect(sent[1]).toMatchObject({ expected_target: "seen-session", agent_only: true, delivery: "immediate" });
    receive({ ...receipt, ok: false, code: "pending_target_changed" });
    await expect(result).rejects.toMatchObject({ kind: "conflict", retryable: false });
    expect(paths).toEqual(["/ws?machine_id=east"]);
  });

  it("launches remotely without a prompt on HTTP and submits through a bound socket on the same PC", async () => {
    const { transport, sent, receive, paths } = fixture();
    const attached = Promise.withResolvers<void>();
    const open = transport.openSocket.bind(transport);
    transport.openSocket = path => { const ws = open(path); attached.resolve(); return ws; };
    transport.fetch = async (path, init) => {
      expect(path).toBe("/api/machines/east/commands/worker");
      expect(JSON.parse(typeof init?.body === "string" ? init.body : "")).toEqual({ workspaceId: "w", agent: "claude" });
      return Response.json({ workspaceId: "w", agent: "claude", paneId: pane, terminalId: "t3", binding: "original" });
    };
    await using client = createOvisClient({ transport });
    const answer = createSurface(client).call("sessions.spawn", {
      machineId: "east", workspaceId: "w", agent: "claude", prompt: "Review the change",
    });
    await attached.promise;
    receive({ type: "features", features: [...features, "session-target"] });
    receive(ready);
    expect(paths).toEqual(["/ws?machine_id=east"]);
    expect(sent[1]).toMatchObject({ expected_target: "original", agent_only: true, pane_id: pane, text: "Review the change" });
    receive(receipt);
    expect(await answer).toMatchObject({ machineId: "east", terminalId: "t3", receipt: { ok: true } });
  });

  it("holds remote input when the launch produced no confirmed target or the wrong workspace", async () => {
    const { transport, paths, sent } = fixture();
    const opened = { paneId: pane, workspaceId: "w", agent: "agy", terminalId: "t3", binding: null };
    transport.fetch = async () => Response.json(opened);
    await using client = createOvisClient({ transport });
    const sessions = client.machine("east").sessions;
    const request = { workspaceId: "w", agent: "agy", prompt: "Review" } as const;
    expect(await sessions.spawn(request)).toMatchObject({ target: null, reason: "task_target_unconfirmed" });
    opened.workspaceId = "other";
    await expect(sessions.spawn(request)).rejects.toMatchObject({ kind: "outcome_unknown" });
    expect(paths).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("forwards the selected session binding from the shared tool surface", async () => {
    const { transport, paths, sent, receive } = fixture();
    await using client = createOvisClient({ transport });
    const target = { machineId: "east", paneId: pane, binding: "selected" };
    const result = createSurface(client).call("sessions.send", {
      machineId: "east", paneId: pane, message: "review", target,
    });
    receive({ type: "features", features: [...features, "session-target"] });
    receive(ready);
    expect(paths).toEqual(["/ws?machine_id=east"]);
    expect(sent[1]).toMatchObject({ expected_target: "selected", agent_only: true, pane_id: pane, text: "review" });
    receive(receipt);
    await expect(result).resolves.toEqual({ ok: true });
  });

  it("settles the receipt before a synchronous transport close in the same send", async () => {
    const { transport, ws, receive, sent } = fixture();
    const write = ws.send.bind(ws);
    ws.send = raw => {
      write(raw);
      if (sent.length === 1) receive(ready);
      else {
        receive(receipt);
        ws.close();
      }
    };
    const result = submitAgentMessageNow(transport, undefined, pane, "hi");
    receive({ type: "features", features });
    await expect(result).resolves.toEqual({ ok: true });
    expect(sent).toHaveLength(2);
    expect(ws.onmessage).toBeNull();
  });

  it("never downgrades a targeted send when the remote bridge has only agent-only support", async () => {
    const { transport, receive, sent } = fixture();
    const result = submitAgentMessageNow(transport, undefined, pane, "hi", {
      target: { machineId: "local", paneId: pane, binding: "first" },
    });
    receive({ type: "features", features });
    receive(ready);
    await expect(result).rejects.toMatchObject({ kind: "unsupported", code: "session_target_unsupported", retryable: false });
    expect(sent).toEqual([]);
  });

  it("reports an unsupported session target without retrying against the current occupant", async () => {
    for (const refusal of [{ ...receipt, ok: false }, { type: "error", pane_id: pane }]) {
      const { transport, receive, paths, sent } = fixture();
      const result = submitAgentMessageNow(transport, "east", pane, "hi", {
        target: { machineId: "east", paneId: pane, binding: "selected" },
      });
      receive({ type: "features", features: [...features, "session-target"] });
      receive(ready);
      receive({ ...refusal, code: "session_target_unsupported", message: "private" });
      const error: unknown = await result.catch((reason: unknown) => reason);
      if (!isOvisError(error)) throw new Error("Expected the host to refuse this target");
      expect(toSafeErrorPayload(error)).toMatchObject({ kind: "unsupported", code: "session_target_unsupported", retryable: false });
      expect(paths).toEqual(["/ws?machine_id=east"]);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toMatchObject({ expected_target: "selected" });
    }
  });

  it("attaches without resizing and submits once after the target is ready, even with reordered frames", async () => {
    const { transport, paths, ws, sent, receive } = fixture();
    const result = submitAgentMessageNow(transport, "other-pc", pane, "one\r\ntwo\rthree\n");
    receive(ready);
    receive(receipt);
    expect(paths).toEqual(["/ws?machine_id=other-pc"]);
    expect(sent).toEqual([]);
    receive({ type: "features", features });
    receive({ type: "snapshot", features });
    receive({ type: "error", code: "snapshot_failed", operation: "session.snapshot" });
    receive({ type: "error", code: "attach_failed", pane_id: "another" });
    receive({ ...ready, pane_id: "another" });
    receive({ ...ready, ready: false });
    receive(receipt);
    expect(sent).toEqual([{ type: "attach", pane_id: pane, cols: 80, rows: 24, keep_size: true }]);
    receive(ready);
    receive(ready);
    expect(sent.slice(1)).toEqual([{
      type: "submit", pane_id: pane, id: 1, delivery: "immediate", agent_only: true,
      text: "one\ntwo\nthree", payload: "one\rtwo\rthree",
    }]);
    receive({ ...receipt, id: 2, ok: false });
    receive({ ...receipt, pane_id: "another", ok: false });
    receive(receipt);
    await expect(result).resolves.toEqual({ ok: true });
    expect(ws.readyState).toBe(ws.CLOSED);
  });

  for (const missing of features) {
    it(`refuses a host missing ${missing} without attaching or falling back to raw input`, async () => {
      const { transport, paths, sent, receive } = fixture();
      const result = submitAgentMessageNow(transport, undefined, pane, "hello");
      receive({ type: "features", features: features.filter((feature) => feature !== missing) });
      receive(ready);
      await expect(result).rejects.toMatchObject({ kind: "unsupported", retryable: false });
      expect(sent).toEqual([]);
      expect(paths).toEqual(["/ws"]);
    });
  }

  it("rejects blank messages and unsupported input options before opening a socket", async () => {
    const { transport, paths } = fixture();
    await expect(submitAgentMessageNow(transport, undefined, pane, " \n")).rejects.toMatchObject({ kind: "usage" });
    for (const options of [{ delivery: "queue" }, { delivery: "hold" }, { key: "enter" }, { agent_only: false }]) {
      await expect(submitAgentMessageNow(transport, undefined, pane, "hi", options as never))
        .rejects.toMatchObject({ kind: "usage", code: "unknown_option" });
    }
    expect(paths).toEqual([]);
  });

  it("propagates attach failures and read-only roles before submitting", async () => {
    for (const [frame, code] of [
      [{ type: "error", code: "attach_held", pane_id: pane, message: "busy" }, "attach_held"],
      [{ type: "error", code: "read_only", message: "observe" }, "read_only"],
      [{ type: "role-ack", mode: "observe" }, "read_only"],
    ] as const) {
      const { transport, sent, receive } = fixture();
      const result = submitAgentMessageNow(transport, undefined, pane, "hi");
      receive({ type: "features", features });
      receive(frame);
      receive(ready);
      await expect(result).rejects.toMatchObject({ code, kind: code === "read_only" ? "forbidden" : "conflict" });
      expect(sent).toHaveLength(1);
    }
  });

  it("propagates a host refusal even when it advertised agent-only support", async () => {
    for (const code of ["read_only", "agent_not_ready"]) {
      const { transport, sent, receive, paths } = fixture();
      const result = submitAgentMessageNow(transport, undefined, pane, "hi");
      receive({ type: "snapshot", features });
      receive({ ...ready, ready: true });
      receive({ ...receipt, ok: false, code, message: "refused" });
      await expect(result).rejects.toMatchObject({
        code, kind: code === "read_only" ? "forbidden" : "conflict", upstream: true, retryable: false,
      });
      expect(paths).toEqual(["/ws"]);
      expect(sent).toHaveLength(2);
    }
  });

  it.each([
    ["agent_not_ready", "Codex is busy. Wait for the current turn to finish, then send again. Nothing was sent."],
    ["session_target_unsupported", "This file mention needs the Codex terminal, which cannot verify the selected conversation. Nothing was sent."],
  ] as const)("reports Codex's %s refusal to CLI callers without exposing arbitrary upstream text", async (code, known) => {
    for (const message of [known, known + " private"]) {
      const { transport, receive } = fixture();
      const result = submitAgentMessageNow(transport, undefined, pane, "hi", { target: { machineId: "local", paneId: pane, binding: "first" } });
      receive({ type: "features", features: [...features, "session-target"] });
      receive(ready);
      receive({ ...receipt, ok: false, code, message });
      const error: unknown = await result.catch((reason: unknown) => reason);
      if (!isOvisError(error)) throw new Error("Expected a refusal");
      if (message === known) expect(toSafeErrorPayload(error).message).toBe(known);
      else expect(toSafeErrorPayload(error).message).not.toContain(known);
    }
  });

  it("keeps the socket while the host queues an immediate send during startup", async () => {
    const { transport, receive, ws } = fixture();
    const result = submitAgentMessageNow(transport, undefined, pane, "hi");
    receive({ type: "features", features });
    receive(ready);
    receive({ ...receipt, pending: { id: "pending-1", state: "queued" } });
    receive({ type: "pending-messages", pane_id: pane, messages: [], removed: [{ id: "other", outcome: "sent" }] });
    expect(ws.readyState).toBe(ws.OPEN);
    receive({ type: "pending-messages", pane_id: pane, messages: [], removed: [{ id: "pending-1", outcome: "sent" }] });
    await expect(result).resolves.toEqual({ ok: true });
    expect(ws.readyState).toBe(ws.CLOSED);
  });

  it("never recommends retry after a paste, an uncertain reply, or a held pending message", async () => {
    for (const reply of [
      { ...receipt, ok: false, code: "submit_changed" },
      { ...receipt, ok: false, code: "pasted_not_sent" },
      { ...receipt, pending: { id: "p", state: "held" } },
    ]) {
      const { transport, receive } = fixture();
      const result = submitAgentMessageNow(transport, undefined, pane, "hi");
      receive({ type: "features", features });
      receive(ready);
      receive(reply);
      await expect(result).rejects.toMatchObject({ kind: "outcome_unknown", retryable: false });
    }
  });

  it("does not open a socket for an already cancelled request", async () => {
    const { transport, paths } = fixture();
    const result = submitAgentMessageNow(transport, undefined, pane, "hi", { signal: AbortSignal.abort() });
    await expect(result).rejects.toMatchObject({ code: "aborted" });
    expect(paths).toEqual([]);
  });

  for (const failure of ["aborted", "socket_closed", "socket_error", "timeout"] as const) {
    it(`classifies ${failure} before submission and after a lost receipt`, async () => {
      jest.useFakeTimers();
      try {
        for (const submitted of [false, true]) {
          const { transport, receive, sent, ws } = fixture();
          const controller = new AbortController();
          const result = submitAgentMessageNow(transport, undefined, pane, "hi", { signal: controller.signal });
          receive({ type: "features", features });
          if (submitted) receive(ready);
          if (failure === "aborted") controller.abort();
          if (failure === "socket_closed") ws.close();
          if (failure === "socket_error") ws.onerror?.({});
          if (failure === "timeout") jest.advanceTimersByTime(120_000);
          const before = failure === "aborted" || failure === "timeout" ? "timeout" : "unreachable";
          await expect(result).rejects.toMatchObject({
            kind: submitted ? "outcome_unknown" : before, code: failure, retryable: !submitted,
          });
          receive(ready);
          expect(sent).toHaveLength(submitted ? 2 : 1);
          expect(ws.readyState).toBe(ws.CLOSED);
        }
      } finally {
        jest.useRealTimers();
      }
    });
  }

  for (const code of ["aborted", "socket_error"]) {
    it(`reports an unknown outcome on ${code} after the socket takes the submit`, async () => {
      const { transport, receive, sent, ws } = fixture();
      const controller = new AbortController();
      const result = submitAgentMessageNow(transport, undefined, pane, "hi", { signal: controller.signal });
      receive({ type: "features", features });
      const write = ws.send.bind(ws);
      ws.send = raw => {
        write(raw);
        if (code === "aborted") controller.abort();
        else throw new Error("Lost confirmation");
      };
      receive(ready);
      expect(sent).toEqual([expect.objectContaining({ type: "attach" }), expect.objectContaining({ type: "submit" })]);
      await expect(result).rejects.toMatchObject({ kind: "outcome_unknown", code, retryable: false });
    });
  }

  it("reports a submit frame the closing socket never took as not sent", async () => {
    const { transport, receive, sent, ws } = fixture();
    const result = submitAgentMessageNow(transport, undefined, pane, "hi");
    receive({ type: "features", features });
    ws.readyState = ws.CLOSING;
    receive(ready);
    await expect(result).rejects.toMatchObject({ kind: "unreachable", code: "socket_closed", retryable: true });
    expect(sent).toHaveLength(1);
  });
});

it("preserves ordinary terminal queue and hold frames and receipts", async () => {
  for (const delivery of ["queue", "hold"] as const) {
    const { transport, sent, receive } = fixture();
    const result = createTerminalsApi(transport).get(pane).send("hi", { delivery });
    receive({ type: "features", features: ["submit", delivery === "queue" ? "pending-input" : "pending-hold"] });
    receive(ready);
    expect(sent[1]).toEqual({ type: "submit", pane_id: pane, id: 1, text: "hi", payload: "hi", delivery });
    const fields = delivery === "queue" ? { typed_now: true as const } : {
      pending: { id: "a", request_id: 1, text: "hi", state: "held" as const, created_at: "2026-01-01T00:00:00Z" },
    };
    receive({ ...receipt, ...fields });
    await expect(result).resolves.toEqual({ ok: true, ...fields });
  }
});

it("keeps immediate text and named keys as separate raw writes on the selected machine", async () => {
  const { transport, paths } = fixture();
  const writes: unknown[] = [];
  transport.fetch = async (path, init) => {
    writes.push([path, init?.method, JSON.parse(typeof init?.body === "string" ? init.body : "")]);
    return Response.json({ ok: true });
  };
  const terminal = createTerminalsApi(transport, "other-pc").get(pane);
  await terminal.send("one\r\ntwo\n", { delivery: "immediate", key: "Enter" });
  await terminal.send("", { key: "Left" });
  expect(writes).toEqual([
    ["/api/machines/other-pc/pane/input", "POST", { pane_id: pane, text: "one\r\ntwo\n" }],
    ["/api/machines/other-pc/pane/keys", "POST", { pane_id: pane, keys: ["Enter"] }],
    ["/api/machines/other-pc/pane/keys", "POST", { pane_id: pane, keys: ["Left"] }],
  ]);
  expect(paths).toEqual([]);
});

it("never advises retry of a lost raw write or of text already accepted before a failed key", async () => {
  for (const failure of ["text", "key", "refusal", "abort", "key-only"]) {
    const { transport, paths } = fixture();
    const controller = new AbortController();
    transport.fetch = async (path) => {
      paths.push(path);
      if (path.endsWith("/input") && failure !== "text") {
        if (failure === "abort") controller.abort();
        return Response.json({ ok: true });
      }
      if (failure === "refusal") return Response.json({ error: { code: "read_only", message: "observe" } }, { status: 403 });
      throw new Error("lost reply");
    };
    const terminal = createTerminalsApi(transport).get(pane);
    const result = terminal.send(failure === "key-only" ? "" : "hi", { key: "Enter", signal: controller.signal });
    await expect(result).rejects.toMatchObject({
      kind: "outcome_unknown", retryable: false,
      ...(failure === "key" || failure === "refusal" ? { code: "input_incomplete" } : {}),
    });
    expect(paths).toEqual(failure === "key-only" ? ["/api/pane/keys"]
      : failure === "text" || failure === "abort" ? ["/api/pane/input"] : ["/api/pane/input", "/api/pane/keys"]);
  }
});

for (const delivery of ["queue", "hold"] as const) {
  const feature = delivery === "queue" ? "pending-input" : "pending-hold";
  it(`refuses unsupported ${delivery} without changing delivery or typing fallback input`, async () => {
    for (const offered of [[feature], ["submit", delivery === "queue" ? "pending-hold" : "pending-input"]]) {
      const { transport, receive, sent, paths } = fixture();
      const result = createTerminalsApi(transport).get(pane).send("hi", { delivery });
      receive({ type: "features", features: offered });
      receive(ready);
      await expect(result).rejects.toMatchObject({ kind: "unsupported", retryable: false });
      expect(sent).toEqual([]);
      expect(paths).toEqual(["/ws"]);
    }
  });

  it(`waits for the final ${delivery} result even after a matching live row`, async () => {
    const { transport, receive, sent, paths, ws } = fixture();
    const result = createTerminalsApi(transport, "other-pc").get(pane).send("hi", { delivery });
    receive({ type: "features", features: ["submit", feature] });
    receive(ready);
    const pending = { id: "row", request_id: 1, text: "hi", state: delivery === "queue" ? "queued" as const : "held" as const, created_at: "2026-01-01T00:00:00Z" };
    const live = { type: "pending-messages", pane_id: pane, messages: [pending] };
    receive({ ...live, messages: [{ ...pending, state: "uncertain" }] });
    receive({ ...live, pane_id: "another" });
    receive({ ...live, messages: [{ ...pending, request_id: 2 }] });
    receive({ ...receipt, pending: { ...pending, request_id: 2 } });
    receive({ ...receipt, ok: "true" });
    expect(ws.readyState).toBe(ws.OPEN);
    receive(live);
    expect(ws.readyState).toBe(ws.OPEN);
    const held = { ...pending, state: "held" as const };
    receive({ ...live, messages: [held] });
    receive({ ...receipt, pending: held });
    await expect(result).resolves.toEqual({ ok: true, pending: held });
    expect(paths).toEqual(["/ws?machine_id=other-pc"]);
    expect(sent).toHaveLength(2);
  });

  it(`keeps a provisional ${delivery} row uncertain when the socket closes before the result`, async () => {
    const { transport, receive, ws } = fixture();
    const result = createTerminalsApi(transport).get(pane).send("hi", { delivery });
    receive({ type: "features", features: ["submit", feature] });
    receive(ready);
    receive({ type: "pending-messages", pane_id: pane, messages: [{ id: "row", request_id: 1, state: "queued" }] });
    ws.close();
    await expect(result).rejects.toMatchObject({ kind: "outcome_unknown", code: "socket_closed", retryable: false });
  });

  it(`keeps an unconfirmed ${delivery} uncertain after a late receipt`, async () => {
    const { transport, receive, sent, ws } = fixture();
    const result = createTerminalsApi(transport).get(pane).send("hi", { delivery });
    receive({ type: "features", features: ["submit", feature] });
    receive(ready);
    const late = ws.onmessage;
    receive({ ...receipt, ok: false, code: "submit_changed" });
    late?.({ data: JSON.stringify(receipt) });
    await expect(result).rejects.toMatchObject({ kind: "outcome_unknown", retryable: false });
    expect(sent).toHaveLength(2);
  });
}
