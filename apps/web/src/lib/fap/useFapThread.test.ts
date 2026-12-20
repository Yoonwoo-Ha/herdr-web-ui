import { hookPage, replyNext, THREAD_HELLO } from "./thread.fixture.ts";
import { fakeSocket, retrySupport, socketSupport } from "./socket.fixture.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import type { Delivered } from "../../../../../packages/fap-link/link.ts";
import type { Transport } from "../transport.ts";
import { createWebOvisClient } from "./link.ts";
import { linkSupport, type LinkSupportHandle } from "./support.ts";
import {
  createInitialFapThreadState,
  reduceFapEvent,
  useFapThread,
} from "./useFapThread.ts";

describe("reduceFapEvent", () => {
  it("keeps the labels and levels the thread reports, dropping a previous model's unsupported levels", () => {
    const state = createInitialFapThreadState({ availableReasoning: ["low", "high", "max"] });
    const next = reduceFapEvent(state, { kind: "config", v: 2, seq: 1, turn_id: "t1", at: "2026-12-11T00:00:01Z", options: [
      { id: "model", currentValue: "agent/small", options: [{ value: "agent/small", label: "Small" }, "other"] },
      { id: "thinking_level", currentValue: "low", options: ["off", "low"] },
    ] });
    expect(next.config.modelLabels.get("agent/small")).toBe("Small");
    expect(next.config.availableReasoning).toEqual(["low", "off"]);
    expect(next.config.availableModels).toEqual(["agent/small", "other"]);
  });

  it("reduces V2 messages, streaming chunks, tool calls, plans, subagents, usage, config, requests, notices, and turns", () => {
    let state = createInitialFapThreadState({ model: "claude-sonnet-4-5" });

    const events: Delivered[] = [
      { kind: "cursor", seq: 0 },
      { kind: "info", v: 2, seq: 1, turn_id: "t1", at: "2026-12-11T00:00:00Z", title: "Refactor SDK" },
      {
        kind: "config",
        v: 2,
        seq: 2,
        turn_id: "t1",
        at: "2026-12-11T00:00:01Z",
        options: [
          { id: "model", currentValue: "claude-opus-4-6", options: ["claude-sonnet-4-5", "claude-opus-4-6"] },
          { id: "reasoning", currentValue: "high", options: ["low", "medium", "high"] },
        ],
      },
      { kind: "turn_started", seq: 3, turn_id: "t1", at: "2026-12-11T00:00:02Z", model: "claude-opus-4-6" },
      {
        kind: "message_chunk",
        v: 2,
        seq: 4,
        turn_id: "t1",
        at: "2026-12-11T00:00:03Z",
        message_id: "m1",
        role: "assistant",
        content: { type: "text", text: "Hello " },
      },
      {
        kind: "message_chunk",
        v: 2,
        seq: 5,
        turn_id: "t1",
        at: "2026-12-11T00:00:04Z",
        message_id: "m1",
        role: "assistant",
        content: { type: "text", text: "world" },
      },
      {
        kind: "tool_call",
        v: 2,
        seq: 6,
        turn_id: "t1",
        at: "2026-12-11T00:00:05Z",
        tool_call_id: "tc1",
        name: "bash",
        title: "Run tests",
        status: "in_progress",
      },
      {
        kind: "tool_call_chunk",
        v: 2,
        seq: 7,
        turn_id: "t1",
        at: "2026-12-11T00:00:06Z",
        tool_call_id: "tc1",
        content: { type: "text", text: "PASS 12 tests" },
      },
      {
        kind: "plan",
        v: 2,
        seq: 8,
        turn_id: "t1",
        at: "2026-12-11T00:00:07Z",
        plan_id: "p1",
        entries: [
          { id: "s1", text: "Wire SDK", status: "completed" },
          { id: "s2", text: "Build UI", status: "in_progress" },
        ],
      },
      {
        kind: "subagent",
        v: 2,
        seq: 9,
        turn_id: "t1",
        at: "2026-12-11T00:00:08Z",
        thread: "sub-1",
        title: "Verify build",
        agent_type: "verifier",
        state: "running",
      },
      {
        kind: "request",
        v: 2,
        seq: 10,
        turn_id: "t1",
        at: "2026-12-11T00:00:09Z",
        request_id: "req-1",
        request_kind: "approval",
        approval_kind: "command",
        title: "Allow git push?",
        description: "Push branch to origin",
        options: [
          { option_id: "allow", label: "Allow once", value: "allow" },
          { option_id: "deny", label: "Deny", value: "deny" },
        ],
        blocking: true,
      },
      {
        kind: "usage",
        v: 2,
        seq: 11,
        turn_id: "t1",
        at: "2026-12-11T00:00:10Z",
        input_tokens: 1200,
        output_tokens: 300,
        total_tokens: 1500,
        context_used: 45000,
        context_size: 200000,
        cost: { usd: 0.042, currency: "USD" },
      },
      {
        kind: "notice",
        v: 2,
        seq: 12,
        turn_id: "t1",
        at: "2026-12-11T00:00:11Z",
        severity: "warning",
        title: "Context approaching 25%",
      },
    ];

    for (const event of events) state = reduceFapEvent(state, event);

    expect(state.title).toBe("Refactor SDK");
    expect(state.turnStatus).toBe("running");
    expect(state.config.model).toBe("claude-opus-4-6");
    expect(state.config.reasoning).toBe("high");
    expect(state.config.availableModels).toEqual(["claude-opus-4-6", "claude-sonnet-4-5"]);
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({ id: "m1", role: "assistant", text: "Hello world", streaming: true });
    expect(state.toolCalls).toHaveLength(1);
    expect(state.toolCalls[0]).toMatchObject({ id: "tc1", name: "bash", outputText: "PASS 12 tests", status: "in_progress" });
    expect(state.plans).toHaveLength(1);
    expect(state.plans[0]?.entries).toHaveLength(2);
    expect(state.subagents).toHaveLength(1);
    expect(state.subagents[0]).toMatchObject({ id: "sub-1", title: "Verify build", state: "running", cancellable: true });
    expect(state.pendingRequests).toHaveLength(1);
    expect(state.pendingRequests[0]?.options.map((opt) => opt.label)).toEqual(["Allow once", "Deny"]);
    expect(state.usage).toMatchObject({ contextUsed: 45000, contextSize: 200000, totalTokens: 1500, costUsd: 0.042 });
    expect(state.notices).toHaveLength(1);

    // Resolve request, remove plan, finalize message, end turn
    state = reduceFapEvent(state, {
      kind: "request_resolved",
      v: 2,
      seq: 13,
      turn_id: "t1",
      at: "2026-12-11T00:00:12Z",
      request_id: "req-1",
      outcome: "answered",
      answer: "allow",
    });
    state = reduceFapEvent(state, {
      kind: "plan_removed",
      v: 2,
      seq: 14,
      turn_id: "t1",
      at: "2026-12-11T00:00:13Z",
      plan_id: "p1",
    });
    state = reduceFapEvent(state, {
      kind: "message",
      v: 2,
      seq: 15,
      turn_id: "t1",
      at: "2026-12-11T00:00:14Z",
      message_id: "m1",
      role: "assistant",
      content: [{ type: "text", text: "Hello world!" }],
    });
    state = reduceFapEvent(state, {
      kind: "turn_ended",
      seq: 16,
      turn_id: "t1",
      at: "2026-12-11T00:00:15Z",
      status: "success",
      response: "Hello world!",
    });

    expect(state.pendingRequests).toHaveLength(0);
    expect(state.plans).toHaveLength(0);
    expect(state.messages[0]).toMatchObject({ id: "m1", text: "Hello world!", streaming: false });
    expect(state.turnStatus).toBe("idle");
    expect(state.interrupting).toBe(false);
    expect(state.lastTurnStatus).toBe("success");
  });
});

describe("useFapThread hook", () => {
  const { mountHook, closePage } = hookPage(useFapThread);
  afterEach(closePage);

  it("reports unavailable gracefully when FAP is not offered on the host", async () => {
    const support = linkSupport(
      () => {
        const fake = fakeSocket();
        queueMicrotask(() => fake.refuse());
        return fake.socket;
      },
      async () => 200,
      () => true,
    );

    const { latest, waitForState } = await mountHook({ threadId: "thr-1", bootId: "boot-old", support });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable state");

    expect(latest().connectionStatus).toBe("unavailable");
    expect(latest().unavailable).toEqual({ reason: "not_offered" });
  });

  it("sets optimistic interrupting state immediately on interrupt() and clears on turn_ended", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);

    const { latest } = await mountHook({ threadId: "thr-int", bootId: "boot-1", support });

    const helloFrame = await fake.next();
    expect(helloFrame["method"]).toBe("hello");
    await act(async () => fake.reply(helloFrame["id"], THREAD_HELLO));

    const subFrame = await fake.next();
    expect(subFrame).toMatchObject({ method: "subscribe", params: { thread: "thr-int", replay: true, vocabulary: 2 } });
    const subId = subFrame["id"] as number;
    await fake.next(); // initial credit frame
    await act(async () => {
      fake.reply(subId, { sub: subId });
      fake.event(subId, { kind: "cursor", seq: 0 });
      fake.event(subId, { kind: "turn_started", seq: 1, turn_id: "t1", at: "2026-12-11T00:00:00Z", model: "claude-opus-4-6" });
    });

    expect(latest().state.turnStatus).toBe("running");
    expect(latest().state.interrupting).toBe(false);

    // Click interrupt: UI enters optimistic interrupting state BEFORE RPC reply arrives.
    let interruptPromise!: Promise<void>;
    await act(async () => {
      interruptPromise = latest().interrupt();
    });
    expect(latest().state.interrupting).toBe(true);

    const interruptFrame = await fake.next();
    expect(interruptFrame).toMatchObject({ method: "call", params: { op: "thread_interrupt", params: { thread: "thr-int" } } });

    // RPC resolves, but claude-sdk teardown hasn't emitted turn_ended yet -> still interrupting.
    await act(async () => {
      fake.reply(interruptFrame["id"], { kind: "ok" });
      await interruptPromise;
    });
    expect(latest().state.interrupting).toBe(true);

    // Once turn_ended arrives, interrupting clears.
    await act(async () => fake.event(subId, { kind: "turn_ended", seq: 2, turn_id: "t1", at: "2026-12-11T00:00:01Z", status: "interrupted", response: "" }));
    expect(latest().state.interrupting).toBe(false);
    expect(latest().state.turnStatus).toBe("idle");
  });

  it("surfaces actionError and returns false when thread_send fails, and detects read-only access", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);

    const { latest } = await mountHook({ threadId: "thr-rw", bootId: "boot-1", support });
    await replyNext(fake, THREAD_HELLO);
    const subFrame = await fake.next();
    await fake.next();
    await act(async () => fake.reply(subFrame["id"], { sub: subFrame["id"] }));

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest().send("hello");
    });
    const callFrame = await fake.next();
    expect(callFrame).toMatchObject({ method: "call", params: { op: "thread_send" } });
    let sendResult: boolean | undefined;
    await act(async () => {
      fake.reply(callFrame["id"], {
        kind: "error",
        error: {
          code: "device_unavailable",
          message: "Busy",
          details: { reason: "busy" },
        },
      });
      sendResult = await sendPromise;
    });

    expect(sendResult).toBe(false);
    expect(latest().actionError).toBe("Ovis host is busy; retry shortly.");

    await closePage();

    const roFake = fakeSocket();
    const roSupport = socketSupport(roFake);
    const roHook = await mountHook({ threadId: "thr-ro", bootId: "boot-ro", support: roSupport });
    await replyNext(roFake, { ...THREAD_HELLO, access: "read" });
    const roSub = await roFake.next();
    await roFake.next();
    await act(async () => roFake.reply(roSub["id"], { sub: roSub["id"] }));
    expect(roHook.latest().readOnly).toBe(true);
  });

  it("prefetches agents.models() even when an explicit client prop is supplied", async () => {
    const fake = fakeSocket();
    const customTransport: Transport = {
      kind: "native",
      fetch: async () => Response.json({ ok: true }),
      openSocket: () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };
    const client = createWebOvisClient(customTransport);

    try {
      const { latest, waitForState } = await mountHook({
        threadId: "thr-models",
        bootId: "boot-1",
        harness: "codex",
        client,
      });

      const helloFrame = await fake.next();
      expect(helloFrame["method"]).toBe("hello");
      await act(async () => fake.reply(helloFrame["id"], { ...THREAD_HELLO, ops: [...THREAD_HELLO.ops, "harnesses", "models"] }));

      // The host's harness list comes first (with the subscribe and its credit); models is asked once the host
      // confirms the harness.
      const seenFrames = [await fake.next(), await fake.next(), await fake.next()];
      const harnessFrame = seenFrames.find(
        (frame) => frame["method"] === "call" && (frame["params"] as { op?: string } | undefined)?.op === "harnesses",
      );
      const subFrame = seenFrames.find((frame) => frame["method"] === "subscribe");
      expect(harnessFrame).toBeDefined();
      expect(subFrame).toBeDefined();
      await act(async () => {
        fake.reply(subFrame!["id"], { sub: subFrame!["id"] });
        fake.reply(harnessFrame!["id"], { kind: "ok", harnesses: ["codex"] });
      });
      const modelsFrame = await fake.next();
      expect(modelsFrame).toMatchObject({
        method: "call",
        params: { op: "models", params: { harness: "codex" } },
      });

      await act(async () => fake.reply(modelsFrame!["id"], { kind: "ok", models: ["gpt-5.4", { id: "gpt-5.4-mini", name: "GPT-5.4 Mini" }] }));

      await waitForState(
        (state) => state.state.config.availableModels.length === 2,
        "prefetched model list",
      );
      expect(latest().state.config.availableModels).toEqual(["gpt-5.4", "gpt-5.4-mini"]);
      expect(latest().state.config.modelLabels.get("gpt-5.4-mini")).toBe("GPT-5.4 Mini");
      expect(latest().state.config.model).toBeUndefined();

      let pending!: Promise<void>;
      await act(async () => { pending = latest().setModel("gpt-5.4-mini"); });
      const change = await fake.next();
      expect(change["params"]).toMatchObject({ op: "thread_set_model", params: { model: "gpt-5.4-mini" } });
      expect(latest().pendingConfig).toEqual({ field: "model", value: "gpt-5.4-mini" });
      await act(async () => { await latest().setReasoning("high"); });
      expect(fake.unread()).toBe(0);
      await act(async () => {
        fake.reply(change["id"], { kind: "error", error: { code: "model_not_found", message: "No longer listed" } });
        await pending;
      });
      expect(latest().pendingConfig).toBeNull();
      expect(latest().state.config.model).toBeUndefined();
      expect(latest().actionError).toBeDefined();
    } finally {
      await act(async () => {
        await client.close();
      });
    }
  });

  it("rolls back optimistic cancelling state and surfaces error when cancelEntity fails", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);

    const { latest } = await mountHook({ threadId: "thr-cancel", bootId: "boot-1", support });
    await replyNext(fake, THREAD_HELLO);
    const subFrame = await fake.next();
    const subId = subFrame["id"] as number;
    await fake.next(); // credit
    await act(async () => {
      fake.reply(subId, { sub: subId });
      fake.event(subId, {
        kind: "subagent",
        v: 2,
        seq: 1,
        turn_id: "t1",
        at: "2026-12-11T00:00:00Z",
        thread: "sub-1",
        title: "Worker",
        state: "running",
      });
    });

    expect(latest().state.subagents[0]).toMatchObject({ id: "sub-1", state: "running", cancellable: true });

    let cancelPromise!: Promise<void>;
    await act(async () => {
      cancelPromise = latest().cancelEntity("sub-1", "subagent");
    });
    expect(latest().state.subagents[0]).toMatchObject({ id: "sub-1", state: "cancelling", cancellable: false });

    const cancelFrame = await fake.next();
    expect(cancelFrame).toMatchObject({
      method: "call",
      params: { op: "entity_cancel", params: { thread: "thr-cancel", entity: "subagent", entity_id: "sub-1" } },
    });

    await act(async () => {
      fake.reply(cancelFrame["id"], {
        kind: "error",
        error: { code: "device_unavailable", message: "Cancel rejected by host" },
      });
      await cancelPromise;
    });

    expect(latest().state.subagents[0]).toMatchObject({ id: "sub-1", state: "running", cancellable: true });
    expect(latest().actionError).toBe("Failed to reach the Ovis host.");
  });

  it("does not send model or reasoning changes when the link omits their operations", async () => {
    const fake = fakeSocket();
    const { latest } = await mountHook({ threadId: "thr-fixed", bootId: "boot-1", support: socketSupport(fake), availableModels: ["one", "two"] });
    await replyNext(fake, { ...THREAD_HELLO, ops: ["thread_send"] });
    const subscribe = await fake.next();
    await fake.next(); // credit
    await act(async () => fake.reply(subscribe["id"], { sub: subscribe["id"] }));
    expect(latest().canSetModel).toBe(false);
    expect(latest().canSetReasoning).toBe(false);
    await act(async () => {
      await latest().setModel("two");
      await latest().setReasoning("high");
    });
    expect(fake.unread()).toBe(0);
  });

  it.each(["model", "reasoning"] as const)("keeps a newer %s that changed back before the local reply", async (field) => {
    const fake = fakeSocket();
    const { latest, waitForState } = await mountHook({
      threadId: "thr-choices", bootId: "boot-1", support: socketSupport(fake), model: "one", reasoning: "low",
      availableModels: ["one", "two"], availableReasoning: ["low", "high"],
    });
    await replyNext(fake, THREAD_HELLO);
    const sub = (await fake.next())["id"];
    await fake.next(); // credit
    await act(async () => fake.reply(sub, { sub }));
    const [original, wanted] = field === "model" ? ["one", "two"] as const : ["low", "high"] as const;
    let pending!: Promise<void>;
    await act(async () => { pending = field === "model" ? latest().setModel(wanted) : latest().setReasoning(wanted); });
    const change = await fake.next();
    const config = (seq: number, currentValue: string) => fake.event(sub, {
      kind: "config", v: 2, seq, turn_id: "t1", at: "2026-12-11T00:00:01Z", options: [{ id: field, currentValue }],
    });
    await act(async () => { config(1, wanted); config(2, original); });
    await waitForState((value) => value.state.lastSeq === 2, "latest config");
    await act(async () => {
      config(1, wanted);
      fake.reply(change["id"], { kind: "ok" });
      await pending;
    });
    expect(latest().state.config[field]).toBe(original);
    expect(latest().pendingConfig).toBeNull();
  });

  it("skips models prefetch when harness is omitted and sends level on setReasoning", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);

    const { latest } = await mountHook({ threadId: "thr-rsn", bootId: "boot-1", support });
    await replyNext(fake, { ...THREAD_HELLO, ops: [...THREAD_HELLO.ops, "models"] });

    // Without a harness, subscribe is sent immediately without calling models().
    const subFrame = await fake.next();
    expect(subFrame["method"]).toBe("subscribe");
    const subId = subFrame["id"] as number;
    await fake.next(); // credit
    await act(async () => fake.reply(subId, { sub: subId }));

    let reasoningPromise!: Promise<void>;
    await act(async () => {
      reasoningPromise = latest().setReasoning("high");
    });
    const rsnFrame = await fake.next();
    expect(rsnFrame).toMatchObject({
      method: "call",
      params: { op: "thread_set_reasoning", params: { thread: "thr-rsn", level: "high" } },
    });
    await act(async () => {
      fake.reply(rsnFrame["id"], { kind: "ok" });
      await reasoningPromise;
    });
    expect(latest().state.config.reasoning).toBe("high");
  });

  it("keeps cold replay of historical failures silent and delivers subsequent live failures cleanly", async () => {
    const fake = fakeSocket();
    const liveEvents: Delivered[] = [];
    const fetchCalls: string[] = [];

    const customTransport: Transport = {
      kind: "native",
      async fetch(input) {
        fetchCalls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        return Response.json({ ok: true });
      },
      openSocket: () => fake.socket,
      openEventSource: () => ({ readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener() {}, close() {} }),
      resourceUrl: (path) => path,
    };

    const support = socketSupport(fake);

    const { latest } = await mountHook({
      threadId: "thr-replay-fail",
      bootId: "boot-replay",
      support,
      transport: customTransport,
      onLiveEvent: (event) => liveEvents.push(event),
    });

    await replyNext(fake, THREAD_HELLO);
    const subFrame = await fake.next();
    await fake.next(); // credit
    const subId = subFrame["id"] as number;
    await act(async () => fake.reply(subId, { sub: subId }));

    // Cold replay: historical failed turn, error notice, and state: "failed" before replay_complete.
    await act(async () => {
      fake.event(subId, {
        v: 2,
        kind: "notice",
        seq: 1,
        at: "2026-12-11T00:00:01Z",
        severity: "error",
        title: "Historical failure",
        description: "Old turn failed before reconnect.",
      });
      fake.event(subId, {
        kind: "turn_ended",
        seq: 2,
        turn_id: "turn-old",
        at: "2026-12-11T00:00:02Z",
        status: "failed",
        response: "",
        error: "Previous command exited 1",
      });
      fake.event(subId, { v: 2, kind: "state", seq: 3, at: "2026-12-11T00:00:03Z", state: "failed" });
      fake.event(subId, { v: 2, kind: "replay_complete", seq: 4, at: "2026-12-11T00:00:04Z" });
    });

    expect(latest().state.replayComplete).toBe(true);
    expect(latest().state.notices).toHaveLength(1);
    expect(latest().state.notices[0]?.title).toBe("Historical failure");
    expect(latest().state.lastTurnStatus).toBe("failed");
    expect(latest().state.lastTurnError).toBe("Previous command exited 1");
    expect(latest().state.turnStatus).toBe("idle");
    expect(latest().actionError).toBeUndefined();
    expect(liveEvents).toEqual([]);
    expect(fetchCalls).toEqual([]);

    // Subsequent live failure after replay_complete updates cleanly and notifies live listeners.
    await act(async () => {
      fake.event(subId, {
        kind: "turn_started",
        seq: 5,
        turn_id: "turn-live",
        at: "2026-12-11T00:00:05Z",
        model: "claude-opus-4-6",
      });
      fake.event(subId, {
        kind: "turn_ended",
        seq: 6,
        turn_id: "turn-live",
        at: "2026-12-11T00:00:06Z",
        status: "failed",
        response: "",
        error: "Live turn failed",
      });
    });

    expect(latest().state.lastTurnStatus).toBe("failed");
    expect(latest().state.lastTurnError).toBe("Live turn failed");
    expect(latest().state.turnStatus).toBe("idle");
    expect(latest().actionError).toBeUndefined();
    expect(liveEvents).toHaveLength(2);
    expect(liveEvents[1]).toMatchObject({ kind: "turn_ended", turn_id: "turn-live", status: "failed" });
    expect(fetchCalls).toEqual([]);
  });

  it("preserves subject, digest, and unshowable on requests, sends option_id + digest, and refuses unshowable approvals", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);

    // resolves once the hook has taken in the live event with this seq, which may be before it renders
    const intake = new Map<number, () => void>();
    const received = (seq: number) => new Promise<void>((resolve) => intake.set(seq, resolve));
    const { latest, waitForState } = await mountHook({
      threadId: "thr-req",
      bootId: "boot-req",
      support,
      onLiveEvent: (event) => intake.get((event as { readonly seq: number }).seq)?.(),
    });
    await replyNext(fake, THREAD_HELLO);
    const subFrame = await fake.next();
    await fake.next(); // credit
    const subId = subFrame["id"] as number;
    await act(async () => {
      fake.reply(subId, { sub: subId });
      fake.event(subId, {
        kind: "request",
        v: 2,
        seq: 1,
        turn_id: "t1",
        at: "2026-12-11T00:00:00Z",
        request_id: "req-showable",
        request_kind: "approval",
        approval_kind: "command",
        title: "Run command?",
        subject: { command: "git status" },
        digest: "sha256:112233",
        options: [
          { option_id: "allow_once", label: "Allow", value: "WRONG_VALUE_DO_NOT_SEND", kind: "allow_once" },
          { option_id: "reject_once", label: "Deny", value: "DENY_VALUE", kind: "reject_once" },
        ],
        blocking: true,
      });
      fake.event(subId, {
        kind: "request",
        v: 2,
        seq: 2,
        turn_id: "t1",
        at: "2026-12-11T00:00:01Z",
        request_id: "req-unshowable",
        request_kind: "approval",
        approval_kind: "file_change",
        title: "Apply hidden patch?",
        digest: "sha256:445566",
        unshowable: { reason: "binary_patch" },
        options: [
          { option_id: "allow_once", label: "Allow", value: "allow", kind: "allow_once" },
          { option_id: "reject_once", label: "Deny", value: "deny", kind: "reject_once" },
        ],
        blocking: true,
      });
    });

    expect(latest().state.pendingRequests).toHaveLength(2);
    expect(latest().state.pendingRequests[0]).toMatchObject({
      requestId: "req-showable",
      subject: { command: "git status" },
      digest: "sha256:112233",
    });
    expect(latest().state.pendingRequests[1]).toMatchObject({
      requestId: "req-unshowable",
      digest: "sha256:445566",
      unshowable: { reason: "binary_patch" },
    });

    // Attempting to approve the unshowable request is refused client-side without sending any RPC.
    await act(async () => {
      await latest().answerRequest(latest().state.pendingRequests.find((r) => r.requestId === "req-unshowable")!, "allow_once");
    });
    expect(latest().actionError).toContain("Cannot approve");
    expect(latest().state.pendingRequests.some((r) => r.requestId === "req-unshowable")).toBe(true);

    // Answering the showable request sends option_id + digest (never option.value).
    let answerPromise!: Promise<void>;
    await act(async () => {
      answerPromise = latest().answerRequest(latest().state.pendingRequests.find((r) => r.requestId === "req-showable")!, "allow_once");
    });
    const answerFrame = await fake.next();
    expect(answerFrame).toEqual({
      jsonrpc: "2.0",
      id: answerFrame["id"],
      method: "call",
      params: {
        op: "request_answer",
        params: {
          thread: "thr-req",
          request_id: "req-showable",
          option_id: "allow_once",
          digest: "sha256:112233",
        },
      },
    });
    await act(async () => {
      fake.reply(answerFrame["id"], { kind: "ok" });
      await answerPromise;
    });
    expect(latest().state.pendingRequests.some((r) => r.requestId === "req-showable")).toBe(false);

    // A request replaced under the same id and title: the decision made on the old card sends nothing, and never
    // the new request's digest; the new card answers with its own.
    const swapEvent = (seq: number, subject: object, digest: string) => ({
      jsonrpc: "2.0",
      method: "event",
      params: {
        sub: subId,
        event: {
          kind: "request", v: 2, seq, turn_id: "t1", at: "2026-12-11T00:00:02Z", request_id: "req-swap",
          request_kind: "approval", approval_kind: "command", title: "Run command?", subject, digest,
          options: [{ option_id: "allow_once", label: "Allow", kind: "allow_once" }], blocking: true,
        },
      },
    });
    const shownWith = (digest: string) => (r: { readonly requestId: string; readonly digest?: string | undefined }) =>
      r.requestId === "req-swap" && r.digest === digest;
    await act(async () => {
      fake.event(subId, { v: 2, kind: "replay_complete", seq: 3, at: "2026-12-11T00:00:02Z" });
      fake.answer(swapEvent(4, { command: "ls" }, "sha256:aaaa"));
    });
    await waitForState((s) => s.state.pendingRequests.some(shownWith("sha256:aaaa")), "the first request shown");
    const oldCard = latest().state.pendingRequests.find(shownWith("sha256:aaaa"))!;
    await act(async () => {
      const replacementIn = received(5);
      fake.answer(swapEvent(5, { command: "rm -rf build" }, "sha256:bbbb"));
      await replacementIn;
      // the hook has the replacement, the render still shows the old card: answering it now must send nothing
      expect(latest().state.pendingRequests.find((r) => r.requestId === "req-swap")?.digest).toBe("sha256:aaaa");
      await latest().answerRequest(oldCard, "allow_once");
    });
    expect(latest().actionError).toContain("changed");
    expect(fake.unread()).toBe(0);
    await waitForState((s) => s.state.pendingRequests.some(shownWith("sha256:bbbb")), "the replacement shown");
    const newCard = latest().state.pendingRequests.find((r) => r.requestId === "req-swap")!;
    let swapAnswer!: Promise<void>;
    await act(async () => {
      swapAnswer = latest().answerRequest(newCard, "allow_once");
    });
    const swapFrame = await fake.next();
    expect((swapFrame["params"] as { params: { digest?: string } }).params.digest).toBe("sha256:bbbb");
    await act(async () => {
      const replacementIn = received(6);
      fake.answer(swapEvent(6, { command: "pwd" }, "sha256:cccc"));
      await replacementIn;
    });
    await act(async () => {
      fake.reply(swapFrame["id"], { kind: "ok" });
      await swapAnswer;
    });
    expect(latest().state.pendingRequests.some(shownWith("sha256:cccc"))).toBe(true);
    const closing = latest().state.pendingRequests.find(shownWith("sha256:cccc"))!;
    await act(async () => {
      const endReceived = received(7);
      fake.event(subId, { kind: "turn_ended", seq: 7, turn_id: "t1", status: "interrupted", response: "", at: "2026-12-11T00:00:03Z" });
      await endReceived;
      await latest().answerRequest(closing, "allow_once");
    });
    expect(fake.unread()).toBe(0);
    expect(latest().state.pendingRequests.some(shownWith("sha256:cccc"))).toBe(false);
  });

  it("moves to unavailable on connect() rejection and post-hello link loss, and reconnects on manual retry()", async () => {
    const { support, sockets } = retrySupport();
    const { latest, waitForState } = await mountHook({ threadId: "thr-retry", bootId: "boot-thr-retry", support });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable on connect rejection");
    expect(latest().unavailable).toEqual({ reason: "lost" });

    // Manual retry connects cleanly.
    await act(async () => {
      latest().retry();
    });
    const s1 = sockets[0]!;
    await replyNext(s1, THREAD_HELLO);
    const sub1 = await s1.next();
    await s1.next(); // credit
    await act(async () => s1.reply(sub1["id"], { sub: sub1["id"] }));
    await waitForState((state) => state.connectionStatus === "connected", "connected after retry");

    // Post-hello socket drop moves to unavailable (not writable UI).
    await act(async () => {
      s1.socket.close();
    });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after post-hello drop");

    // Second manual retry reconnects on a new socket.
    await act(async () => {
      latest().retry();
    });
    const s2 = sockets[1]!;
    await replyNext(s2, THREAD_HELLO);
    await waitForState((state) => state.connectionStatus === "connected", "reconnected after second retry");
    const sub2 = await s2.next();
    await s2.next(); // credit
    await act(async () => s2.reply(sub2["id"], { sub: sub2["id"] }));

    // The host ends the thread's stream while the socket stays open: nothing live is left to write to.
    await act(async () => {
      s2.answer({ jsonrpc: "2.0", method: "end", params: { sub: sub2["id"] } });
    });
    await waitForState((state) => state.connectionStatus === "unavailable", "unavailable after the stream ended");
    expect(s2.socket.readyState).toBe(1);
    expect(await latest().send("after the stream ended")).toBe(false);
  });

  it("fails closed as read-only when hello.access is missing or unknown and blocks mutations", async () => {
    for (const accessValue of [undefined, "unknown"]) {
      let sendCalls = 0;
      const fakeLink = {
        mode: "operate" as const,
        ended: new Promise<never>(() => {}),
        opened: () => true,
        async hello() {
          return {
            link: 1 as const,
            wire: 1,
            ops: THREAD_HELLO.ops,
            preset_ceiling: "auto" as const,
            ...(accessValue !== undefined ? { access: accessValue } : {}),
          } as unknown as Awaited<ReturnType<import("./link.ts").FapLink["hello"]>>;
        },
        async call(op: string) {
          if (op === "thread_send") sendCalls += 1;
          return { kind: "ok" as const };
        },
        // a live stream: open until the view stops it
        subscribe(params: Parameters<import("./link.ts").FapLink["subscribe"]>[0]) {
          return {
            [Symbol.asyncIterator]: () => ({
              next: () =>
                new Promise<IteratorResult<never>>((resolve) =>
                  params.signal?.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true }),
                ),
            }),
          };
        },
        async close() {},
        cancel() {},
        async [Symbol.asyncDispose]() {},
      };
      const support: LinkSupportHandle = {
        async connect() {
          return { link: fakeLink };
        },
        reset() {},
      };

      const { latest, waitForState, unmount } = await mountHook({
        threadId: "thr-ro-failclosed",
        bootId: `boot-${String(accessValue)}`,
        support,
      });
      await waitForState((state) => state.connectionStatus === "connected", "connected fail-closed");
      expect(latest().readOnly).toBe(true);
      expect(await latest().send("blocked message")).toBe(false);
      expect(sendCalls).toBe(0);
      await unmount();
      await closePage();
    }
  });

  it("does not query models for an unoffered URL harness when the host offers harnesses", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);

    const { latest } = await mountHook({
      threadId: "thr-unoffered",
      bootId: "boot-unoffered",
      harness: "unoffered-harness",
      support,
    });
    await replyNext(fake, { ...THREAD_HELLO, ops: [...THREAD_HELLO.ops, "harnesses", "models"] });

    const frames = [await fake.next(), await fake.next(), await fake.next()];
    const harnessFrame = frames.find(
      (f) => f["method"] === "call" && (f["params"] as { op?: string })?.op === "harnesses",
    );
    const modelsFrame = frames.find(
      (f) => f["method"] === "call" && (f["params"] as { op?: string })?.op === "models",
    );
    const subFrame = frames.find((f) => f["method"] === "subscribe")!;
    expect(harnessFrame).toBeDefined();
    expect(modelsFrame).toBeUndefined();

    await act(async () => {
      fake.reply(harnessFrame!["id"], { kind: "ok", harnesses: ["claude", "codex"] });
      fake.reply(subFrame["id"], { sub: subFrame["id"] });
    });

    // Trigger setReasoning -> next RPC frame MUST be thread_set_reasoning, proving no models call was sent.
    let rsnPromise!: Promise<void>;
    await act(async () => {
      rsnPromise = latest().setReasoning("high");
    });
    const nextCall = await fake.next();
    expect(nextCall).toMatchObject({
      method: "call",
      params: { op: "thread_set_reasoning", params: { thread: "thr-unoffered", level: "high" } },
    });
    await act(async () => {
      fake.reply(nextCall["id"], { kind: "ok" });
      await rsnPromise;
    });
  });

  it("asks nothing for a URL harness a host without a harness list cannot confirm", async () => {
    const fake = fakeSocket();
    const support = socketSupport(fake);
    const { latest } = await mountHook({ threadId: "thr-noharnesses", bootId: "boot-noharnesses", harness: "claude", support });
    const helloFrame = await fake.next();
    await act(async () => {
      // models is offered, harnesses is not
      fake.reply(helloFrame["id"], { ...THREAD_HELLO, ops: [...THREAD_HELLO.ops, "models"] });
    });
    const subFrame = await fake.next();
    expect(subFrame["method"]).toBe("subscribe");
    await fake.next(); // credit
    await act(async () => fake.reply(subFrame["id"], { sub: subFrame["id"] }));
    // the next call is the one asked for, so no models call went out before it
    let rsnPromise!: Promise<void>;
    await act(async () => {
      rsnPromise = latest().setReasoning("low");
    });
    const nextCall = await fake.next();
    expect((nextCall["params"] as { op?: string }).op).toBe("thread_set_reasoning");
    await act(async () => {
      fake.reply(nextCall["id"], { kind: "ok" });
      await rsnPromise;
    });
  });
});

describe("FAP turn identity", () => {
  const at = "2026-12-11T00:00:00Z";
  const running = () => reduceFapEvent(createInitialFapThreadState(), { kind: "turn_started", seq: 10, at, turn_id: "current", model: "model" });

  it("retires only the ended turn's unanswered cards and keeps the active request", () => {
    const request = {
      kind: "request", v: 2, seq: 11, at, turn_id: "old", request_id: "first", request_kind: "approval", title: "First", blocking: true,
    } as const;
    const older = reduceFapEvent(running(), request);
    const both = reduceFapEvent(older, { ...request, seq: 12, request_id: "second", turn_id: "current" });
    const end = { kind: "turn_ended", seq: 13, at, turn_id: "old", status: "lost", response: "" } as const;
    const remaining = reduceFapEvent(both, end);
    expect(remaining.pendingRequests.map(row => row.requestId)).toEqual(["second"]);
    expect(remaining.activeTurnId).toBe("current");
    expect(reduceFapEvent(remaining, { ...end, seq: 14, turn_id: "current" }).pendingRequests).toEqual([]);
  });

  it("keeps the current blocking request through an old cursor, replay and unrelated resolution", () => {
    const request = {
      kind: "request", v: 2, seq: 11, at, turn_id: "current", request_id: "ask", request_kind: "approval", title: "Current", blocking: true,
    } as const;
    const current = reduceFapEvent(running(), request);
    const resolved = { kind: "request_resolved", v: 2, seq: 12, at, turn_id: "old", request_id: "ask", outcome: "answered" } as const;
    expect(reduceFapEvent(current, { kind: "cursor", seq: 0 })).toBe(current);
    expect(reduceFapEvent(current, { ...request, seq: 9, title: "Earlier" })).toBe(current);
    expect(reduceFapEvent(current, { ...resolved, seq: 9, turn_id: "current" })).toBe(current);
    const kept = reduceFapEvent(current, resolved);
    expect(kept.pendingRequests).toMatchObject([{ turnId: "current", title: "Current", blocking: true }]);
    expect(reduceFapEvent(kept, { ...resolved, seq: 13, turn_id: "current" }).pendingRequests).toHaveLength(0);
  });

  it("does not carry a previous error into a different turn's summary", () => {
    const failed = reduceFapEvent(running(), { kind: "turn_ended", seq: 11, at, turn_id: "current", status: "error", response: "", error: "Earlier" });
    const line = { kind: "state", v: 2, seq: 12, at, turn_id: "current", state: "error" } as const;
    expect(reduceFapEvent(failed, line).lastTurnError).toBe("Earlier");
    expect(reduceFapEvent(failed, { ...line, state: "failed" }).lastTurnError).toBe("Earlier");
    expect(reduceFapEvent(failed, { ...line, turn_id: "next" }).lastTurnError).toBeUndefined();
    const next = reduceFapEvent(failed, { ...line, turn_id: "next", state: "running" });
    expect(reduceFapEvent(next, { kind: "idle" })).toMatchObject({ lastTurnStatus: "idle", lastTurnId: "next" });
    expect(reduceFapEvent(next, { ...line, seq: 13, turn_id: "next", state: "idle" }).lastTurnError).toBeUndefined();
  });

  it("keeps a later turn and its streamed text live when the previous turn ends late", () => {
    const view = reduceFapEvent(running(), {
      kind: "message_chunk", v: 2, seq: 11, at, turn_id: "current", message_id: "reply",
      role: "assistant", content: { type: "text", text: "In progress" },
    });
    const ended = reduceFapEvent(view, {
      kind: "turn_ended", seq: 12, at, turn_id: "old", status: "success", response: "Previous answer",
    });
    expect(ended).toMatchObject({ activeTurnId: "current", turnStatus: "running", lastSeq: 12 });
    expect(ended.messages[0]).toMatchObject({ streaming: true, text: "In progress" });
    expect(ended.messages[1]).toMatchObject({ streaming: false, text: "Previous answer" });
    expect(reduceFapEvent(ended, { kind: "state", v: 2, seq: 13, at, turn_id: "old", state: "idle" }).turnStatus).toBe("running");
  });

  it("ignores replayed lifecycle events and accepts either spelling of cancellation", () => {
    const current = running();
    expect(reduceFapEvent(current, { kind: "turn_ended", seq: 9, at, turn_id: "current", status: "error", response: "" })).toBe(current);
    for (const state of ["canceled", "cancelled", "success", "completed", "lost"]) {
      const end = reduceFapEvent(current, { kind: "state", v: 2, seq: 11, turn_id: "current", at, state });
      expect(end.turnStatus).toBe("idle");
      expect(end.activeTurnId).toBeUndefined();
      expect(reduceFapEvent(end, { kind: "turn_started", seq: 10, turn_id: "current", at, model: "" })).toBe(end);
    }
  });
});
