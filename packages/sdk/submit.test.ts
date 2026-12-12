import { describe, expect, it, jest } from "bun:test";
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
