import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import {
  CONVERSATION_DELTA_COALESCE_MS,
  ConversationDeltaCoalescer,
  type ConversationDeltaMessage,
  onConversationDelta,
  publishConversationDelta,
  resetConversationDeltasForTest,
} from "./conversation-delta.ts";

describe("ConversationDeltaCoalescer", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    resetConversationDeltasForTest();
  });

  it("coalesces rapid same-kind deltas into one frame after the coalesce window", () => {
    const frames: ConversationDeltaMessage[] = [];
    const coalescer = new ConversationDeltaCoalescer((frame) => frames.push(frame));

    coalescer.push("p1", { kind: "text", delta: "Hello" });
    coalescer.push("p1", { kind: "text", delta: ", " });
    coalescer.push("p1", { kind: "text", delta: "world!" });
    expect(frames).toHaveLength(0);

    jest.advanceTimersByTime(CONVERSATION_DELTA_COALESCE_MS);
    expect(frames).toEqual([
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Hello, world!" },
    ]);
  });

  it("preserves order by flushing immediately when kind or itemId changes", () => {
    const frames: ConversationDeltaMessage[] = [];
    const coalescer = new ConversationDeltaCoalescer((frame) => frames.push(frame));

    coalescer.push("p1", { kind: "thinking", delta: "Checking files...", itemId: "r1" });
    coalescer.push("p1", { kind: "text", delta: "Done.", itemId: "m1" });
    expect(frames).toEqual([
      { type: "conversation-delta", pane_id: "p1", kind: "thinking", delta: "Checking files...", item_id: "r1" },
    ]);

    coalescer.push("p1", { kind: "text", delta: " Second block.", itemId: "m2" });
    expect(frames).toEqual([
      { type: "conversation-delta", pane_id: "p1", kind: "thinking", delta: "Checking files...", item_id: "r1" },
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Done.", item_id: "m1" },
    ]);

    jest.advanceTimersByTime(CONVERSATION_DELTA_COALESCE_MS);
    expect(frames[2]).toEqual({
      type: "conversation-delta",
      pane_id: "p1",
      kind: "text",
      delta: " Second block.",
      item_id: "m2",
    });
  });

  it("flushes trailing buffered tokens before a final reset, but drops stale tokens on a non-final reset", () => {
    const frames: ConversationDeltaMessage[] = [];
    const coalescer = new ConversationDeltaCoalescer((frame) => frames.push(frame));

    coalescer.push("p1", { kind: "text", delta: "Final words." });
    coalescer.push("p1", { reset: true, final: true });
    expect(frames).toEqual([
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Final words." },
      { type: "conversation-delta", pane_id: "p1", reset: true, final: true },
    ]);

    frames.length = 0;
    coalescer.push("p1", { kind: "text", delta: "Stale words from cancelled turn" });
    coalescer.push("p1", { reset: true });
    jest.advanceTimersByTime(CONVERSATION_DELTA_COALESCE_MS * 2);
    expect(frames).toEqual([
      { type: "conversation-delta", pane_id: "p1", reset: true },
    ]);
  });

  it("flushes immediately when a burst hits maxBytes and drops pending timers on stop()", () => {
    const frames: ConversationDeltaMessage[] = [];
    const coalescer = new ConversationDeltaCoalescer((frame) => frames.push(frame), 40, 16);

    coalescer.push("p1", { kind: "text", delta: "0123456789" });
    expect(frames).toHaveLength(0);
    coalescer.push("p1", { kind: "text", delta: "abcdef" });
    expect(frames).toEqual([
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "0123456789abcdef" },
    ]);

    coalescer.push("p1", { kind: "text", delta: "later" });
    coalescer.stop();
    jest.advanceTimersByTime(100);
    expect(frames).toHaveLength(1);
  });

  it("broadcasts through module pub/sub only while listeners are registered", () => {
    const received: ConversationDeltaMessage[] = [];
    publishConversationDelta("p1", { kind: "text", delta: "ignored-without-listeners" });
    const off = onConversationDelta((frame) => received.push(frame));

    publishConversationDelta("p1", { kind: "text", delta: "live " });
    publishConversationDelta("p1", { kind: "text", delta: "chunk" });
    jest.advanceTimersByTime(CONVERSATION_DELTA_COALESCE_MS);
    expect(received).toEqual([
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "live chunk" },
    ]);

    off();
    publishConversationDelta("p1", { kind: "text", delta: "after-unsubscribe" });
    jest.advanceTimersByTime(CONVERSATION_DELTA_COALESCE_MS);
    expect(received).toHaveLength(1);
  });
});
