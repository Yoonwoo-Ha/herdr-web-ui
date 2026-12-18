import { describe, expect, it } from "bun:test";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import {
  applyConversationDelta,
  mergeLiveStreamTail,
  needsLiveStreamSync,
  reconcileLiveStreamOverlay,
} from "./conversationStream.ts";

describe("conversationStream", () => {
  const prompt: ConversationTurn = { role: "user", ts: "1", parts: [{ kind: "text", text: "Explain" }] };
  const claude = { source: "claude-transcript" as const, history_id: "h1", transcript_bytes: 120, turns: [prompt] };
  const reading = { historyId: "h1", turnCount: 1, lastTurn: prompt, conversation: claude };
  const preview = (text: string) => ({
    type: "conversation-delta" as const, pane_id: "p1", claude_preview: { history_id: "h1", transcript_bytes: 120, text },
  });

  it("replaces Claude's rendered lines and hands them to the recorded markdown exactly once, even while working", () => {
    const first = applyConversationDelta(null, preview("First line"), reading);
    const next = applyConversationDelta(first, preview("First\nline and second"), reading);
    expect(mergeLiveStreamTail(prompt, next, null).turn?.parts).toEqual([{ kind: "text", text: "First\nline and second" }]);
    expect(applyConversationDelta(next, preview("First\nline and second"), reading)).toBe(next);
    const same = { historyId: "h1", turns: [prompt], liveStatus: true, conversation: claude };
    expect(reconcileLiveStreamOverlay(next, same)).toBe(next);
    const answer: ConversationTurn = { role: "assistant", ts: "2", parts: [{ kind: "text", text: "**First line** and second", phase: "final_answer" }] };
    const recorded = { ...claude, turns: [prompt, answer], transcript_bytes: 180 };
    const settled = reconcileLiveStreamOverlay(next, { ...same, conversation: recorded, turns: recorded.turns });
    expect(mergeLiveStreamTail(answer, settled, null)).toEqual({ turn: answer, syntheticAssistant: false });
    expect(applyConversationDelta(settled, preview("First line"), { ...reading, conversation: recorded, lastTurn: answer })).toBeNull();
    const answered = { ...claude, turns: recorded.turns };
    expect(reconcileLiveStreamOverlay(next, { ...same, conversation: answered, turns: answered.turns })).toBeNull();
    expect(applyConversationDelta(null, preview("Late"), { ...reading, conversation: answered, lastTurn: answer })).toBeNull();
  });

  it("discards Claude previews on changed history, transcript or agent and withdraws only a matching preview", () => {
    const active = applyConversationDelta(null, preview("Live"), reading);
    expect(active?.text).toBe("Live");
    for (const conversation of [null, { ...claude, source: "codex-transcript" as const }, { ...claude, history_id: "h2" }, { ...claude, transcript_bytes: 180 }]) {
      expect(applyConversationDelta(null, preview("Live"), { ...reading, conversation })).toBeNull();
      expect(reconcileLiveStreamOverlay(active, { historyId: "h1", turns: [prompt], liveStatus: true, conversation })).toBeNull();
    }
    expect(applyConversationDelta(active, preview(""), reading)).toBeNull();
    const withdrawn = preview("");
    withdrawn.claude_preview.transcript_bytes = 80;
    expect(applyConversationDelta(active, withdrawn, reading)).toBe(active);
    const other = applyConversationDelta(active, { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Another stream" }, reading);
    expect(other?.text).toBe("Another stream");
    expect(applyConversationDelta(other, preview(""), reading)).toBe(other);
  });

  it("shows identical text after a Claude tool without consuming the earlier text", () => {
    const text = { kind: "text", text: "Done." } as const;
    const tool: ConversationTurn = { role: "assistant", ts: "2", parts: [text, { kind: "tool", name: "bash", input: "ls", output: "", summary: "ls" }] };
    const conversation = { ...claude, turns: [prompt, tool] };
    const next = applyConversationDelta(null, preview(text.text), { ...reading, conversation, turnCount: 2, lastTurn: tool });
    expect(mergeLiveStreamTail(tool, next, null).turn?.parts).toEqual([...tool.parts, text]);
  });

  it("shows a Claude answer after a progress update without overwriting the commentary", () => {
    const update = { kind: "text", phase: "commentary", text: "Checking" } as const;
    const turn: ConversationTurn = { role: "assistant", ts: "2", parts: [update] };
    const context = { ...reading, lastTurn: turn, turnCount: 2, conversation: { ...claude, turns: [prompt, turn] } };
    const next = applyConversationDelta(null, preview("Checking complete"), context);
    expect(mergeLiveStreamTail(turn, next, null).turn?.parts).toEqual([update, { kind: "text", text: "Checking complete" }]);
    const recorded: ConversationTurn = { ...turn, parts: [...turn.parts, { kind: "text", text: "Checking complete" }] };
    expect(applyConversationDelta(null, preview("Late"), {
      ...context, lastTurn: recorded, conversation: { ...claude, turns: [prompt, recorded] },
    })).toBeNull();
  });

  const codex = { ...claude, source: "codex-transcript" as const };
  const readingCodex = { ...reading, conversation: codex };
  const codexPreview = (text: string) => ({
    type: "conversation-delta" as const, pane_id: "p1", codex_preview: { history_id: "h1", transcript_bytes: 120, text },
  });

  it("replaces a Codex screen preview with live Markdown and retires it when the answer lands", () => {
    const first = applyConversationDelta(null, codexPreview("First\nline"), readingCodex);
    expect(first?.text).toBe("First\nline");
    const next = applyConversationDelta(first, codexPreview("**First** line"), readingCodex);
    expect(mergeLiveStreamTail(prompt, next, null).turn?.parts).toEqual([{ kind: "text", text: "**First** line" }]);
    expect(applyConversationDelta(next, codexPreview("**First** line"), readingCodex)).toBe(next);
    const same = { historyId: "h1", turns: [prompt], liveStatus: true, conversation: codex };
    expect(reconcileLiveStreamOverlay(next, same)).toBe(next);
    const answer: ConversationTurn = { role: "assistant", ts: "2", parts: [{ kind: "text", phase: "final_answer", text: "**First** line." }] };
    for (const conversation of [{ ...codex, turns: [prompt, answer] }, { ...codex, transcript_bytes: 140 }, { ...codex, history_id: "h2" }, claude]) {
      const settled = reconcileLiveStreamOverlay(next, { ...same, conversation, turns: conversation.turns });
      expect(settled).toBeNull();
      expect(applyConversationDelta(null, codexPreview("Late"), { ...readingCodex, conversation })).toBeNull();
    }
    expect(applyConversationDelta(next, preview("Wrong agent"), readingCodex)).toBe(next);
    expect(applyConversationDelta(next, preview(""), readingCodex)).toBe(next);
    expect(applyConversationDelta(next, codexPreview(""), readingCodex)).toBeNull();
  });

  it("keeps private Codex deltas separate from replaceable previews", () => {
    const screen = applyConversationDelta(null, codexPreview("Screen"), readingCodex);
    const delta = { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Private", item_id: "item-1" } as const;
    const direct = applyConversationDelta(screen, delta, readingCodex);
    expect(direct?.text).toBe("Private");
    expect(applyConversationDelta(direct, codexPreview("Screen"), readingCodex)).toBe(direct);
    expect(applyConversationDelta(direct, codexPreview(""), readingCodex)).toBe(direct);
    expect(applyConversationDelta(direct, { ...delta, delta: " stream" }, readingCodex)?.text).toBe("Private stream");
    const dropped = applyConversationDelta(screen, { type: "conversation-delta", pane_id: "p1", reset: true, resync: true }, readingCodex);
    expect(applyConversationDelta(dropped, codexPreview("Whole reply"), readingCodex)?.text).toBe("Whole reply");
  });

  it.each(["text", "thinking"] as const)("ignores late %s from a superseded Codex item, even while settling", (kind) => {
    const frame = { type: "conversation-delta", pane_id: "p1", kind } as const;
    const first = { ...frame, item_id: "a", delta: "First" };
    const replacement = { ...frame, item_id: "b", delta: "Replacement" };
    const late = { ...first, delta: " late fragment" };
    let live = applyConversationDelta(null, first, readingCodex);
    live = applyConversationDelta(live, replacement, readingCodex);
    live = applyConversationDelta(live, late, readingCodex);
    live = applyConversationDelta(live, { ...replacement, delta: "!" }, readingCodex);
    expect(mergeLiveStreamTail(prompt, live, null).turn?.parts).toEqual([{ kind, text: "Replacement!" }]);
    live = applyConversationDelta(live, { type: "conversation-delta", pane_id: "p1", reset: true, final: true }, readingCodex);
    live = applyConversationDelta(live, late, readingCodex);
    expect(mergeLiveStreamTail(prompt, live, null).turn?.parts).toEqual([{ kind, text: "Replacement!" }]);
    expect(applyConversationDelta(live, first, { ...readingCodex, historyId: "h2" })?.[kind]).toBe("First");
  });

  it("tracks replacement items separately for text and thinking and forgets them when a new turn starts", () => {
    const frame = { type: "conversation-delta", pane_id: "p1" } as const;
    const first = { ...frame, kind: "text", item_id: "a", delta: "First" } as const;
    let live = applyConversationDelta(null, first, readingCodex);
    live = applyConversationDelta(live, { ...first, item_id: "b", delta: "Second" }, readingCodex);
    live = applyConversationDelta(live, { ...first, kind: "thinking", delta: "Reason" }, readingCodex);
    expect(mergeLiveStreamTail(prompt, live, null).turn?.parts).toEqual([
      { kind: "thinking", text: "Reason" }, { kind: "text", text: "Second" },
    ]);
    const cleared = applyConversationDelta(live, { ...frame, reset: true, kind: "text" }, readingCodex);
    expect(applyConversationDelta(cleared, first, readingCodex)?.text).toBe("First");
    live = applyConversationDelta(live, { ...frame, reset: true }, readingCodex);
    expect(applyConversationDelta(live, first, readingCodex)?.text).toBe("First");
  });

  it("keeps late fragments out of the replacement while recovering its prefix after a dropped delta", () => {
    const frame = { type: "conversation-delta", pane_id: "p1" } as const;
    const first = { ...frame, kind: "text", item_id: "a", delta: "First" } as const;
    let live = applyConversationDelta(null, first, readingCodex);
    live = applyConversationDelta(live, { ...first, item_id: "b", delta: "New" }, readingCodex);
    live = applyConversationDelta(live, { ...frame, reset: true, resync: true }, readingCodex);
    live = applyConversationDelta(live, { ...first, item_id: "b", delta: " reply" }, readingCodex);
    live = applyConversationDelta(live, first, readingCodex);
    const answer: ConversationTurn = { role: "assistant", ts: "2", parts: [{ kind: "text", text: "New long reply" }] };
    live = reconcileLiveStreamOverlay(live, { historyId: "h1", turns: [prompt, answer], liveStatus: true });
    live = applyConversationDelta(live, { ...first, item_id: "b", delta: "!" }, { historyId: "h1", turnCount: 2, lastTurn: answer });
    expect(mergeLiveStreamTail(answer, live, null).turn?.parts).toEqual([{ kind: "text", text: "New long reply!" }]);
  });

  it("shows Codex previews after work without mistaking them for a partial recorded message", () => {
    const work: ConversationTurn["parts"] = [
      { kind: "text", text: "Checking", phase: "commentary" },
      { kind: "thinking", text: "Looking" },
      { kind: "tool", name: "exec", summary: "ls", input: "ls", output: "file" },
    ];
    for (const part of work) {
      const turn: ConversationTurn = { role: "assistant", ts: "2", parts: [part] };
      const conversation = { ...codex, turns: [prompt, turn] };
      const next = applyConversationDelta(null, codexPreview("Answer"), { ...readingCodex, conversation, turnCount: 2, lastTurn: turn });
      expect(mergeLiveStreamTail(turn, next, null).turn?.parts).toEqual([part, { kind: "text", text: "Answer" }]);
      expect(needsLiveStreamSync(conversation.turns, next)).toBe(false);
    }
  });

  it("hands identical replies on either side of a tool to their own recorded step", () => {
    const user: ConversationTurn = { role: "user", ts: "1", parts: [{ kind: "text", text: "Check" }] };
    const done = { kind: "text", text: "Done." } as const;
    const stepOne: ConversationTurn = { role: "assistant", ts: "2", parts: [
      done, { kind: "tool", name: "bash", input: "ls", output: "", summary: "ls" },
    ] };
    const before = { historyId: "h1", turnCount: 1, lastTurn: user };
    const snapshot = { historyId: "h1", turns: [user, stepOne], liveStatus: true };
    const frame = { type: "conversation-delta", pane_id: "p1" } as const;
    const delta = { ...frame, kind: "text", delta: "Done." } as const;
    const final = { ...frame, reset: true, final: true } as const;
    const first = applyConversationDelta(null, { ...delta, item_id: "m1:t" }, before);
    const firstEnd = applyConversationDelta(first, final, before);
    // Neither message knew the first assistant record when its initial delta arrived.
    const second = applyConversationDelta(firstEnd, { ...delta, item_id: "m2:t" }, before);
    const secondEnd = applyConversationDelta(second, final, before);
    const drawn = (overlay: typeof first) => mergeLiveStreamTail(stepOne, reconcileLiveStreamOverlay(overlay, snapshot), null).turn?.parts;
    expect([drawn(first), drawn(firstEnd), drawn(second), drawn(secondEnd)]).toEqual([
      stepOne.parts, stepOne.parts, [...stepOne.parts, done], [...stepOne.parts, done],
    ]);
    const recorded = { ...stepOne, parts: [...stepOne.parts, done] };
    expect(reconcileLiveStreamOverlay(secondEnd, { ...snapshot, turns: [user, recorded] })).toBeNull();
  });
  it.each(["text", "thinking"] as const)("does not repeat an item-ID %s suffix after a dropped delta", (kind) => {
    const partial: ConversationTurn = { role: "assistant", ts: null, parts: [{ kind, text: "First." }] };
    const ctx = { historyId: "h1", turnCount: 1, lastTurn: partial };
    const delta = { type: "conversation-delta", pane_id: "p1", kind, item_id: "item-1" } as const;
    const dropped = { type: "conversation-delta", pane_id: "p1", reset: true, resync: true } as const;
    let value = applyConversationDelta(null, { ...delta, delta: "First." }, ctx);
    value = applyConversationDelta(value, dropped, ctx);
    value = applyConversationDelta(value, { ...delta, delta: " Third." }, ctx);
    expect(mergeLiveStreamTail(partial, value, null).turn?.parts).toEqual(partial.parts);

    const refreshed: ConversationTurn = { ...partial, parts: [{ kind, text: "First. Second. Third." }] };
    const rebased = reconcileLiveStreamOverlay(value, { historyId: "h1", turns: [refreshed], liveStatus: true });
    value = applyConversationDelta(rebased, { ...delta, delta: " Fourth." }, { ...ctx, lastTurn: refreshed });
    expect(mergeLiveStreamTail(refreshed, value, null).turn?.parts).toEqual([{ kind, text: "First. Second. Third. Fourth." }]);
  });

  it("accumulates live text and thinking deltas and holds settling preview on final reset", () => {
    let overlay = applyConversationDelta(null, { type: "conversation-delta", pane_id: "p1", kind: "thinking", delta: "Inspecting " }, { historyId: "h1", turnCount: 1 });
    overlay = applyConversationDelta(overlay, { type: "conversation-delta", pane_id: "p1", kind: "thinking", delta: "diff..." }, { historyId: "h1", turnCount: 1 });
    overlay = applyConversationDelta(overlay, { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Hello " }, { historyId: "h1", turnCount: 1 });
    overlay = applyConversationDelta(overlay, { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "world!" }, { historyId: "h1", turnCount: 1 });

    expect(overlay).toEqual({
      historyId: "h1",
      baseTurnCount: 1,
      text: "Hello world!",
      thinking: "Inspecting diff...",
      textItemId: undefined,
      thinkingItemId: undefined,
      settling: false,
    });

    const settling = applyConversationDelta(overlay, { type: "conversation-delta", pane_id: "p1", reset: true, final: true }, { historyId: "h1", turnCount: 1 });
    expect(settling?.settling).toBe(true);
    expect(settling?.text).toBe("Hello world!");

    const cleared = applyConversationDelta(settling, { type: "conversation-delta", pane_id: "p1", reset: true }, { historyId: "h1", turnCount: 1 });
    expect(cleared).toBeNull();
  });

  it("appends a synthetic live assistant turn after a user turn or completed assistant turn, and extends an active assistant turn in place", () => {
    const userTurn: ConversationTurn = { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Hi" }] };
    const overlay = applyConversationDelta(null, { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Streaming reply" }, { historyId: "h1", turnCount: 1 });

    const afterUser = mergeLiveStreamTail(userTurn, overlay, null);
    expect(afterUser.syntheticAssistant).toBe(true);
    expect(afterUser.turn).toEqual({
      role: "assistant",
      ts: null,
      parts: [{ kind: "text", text: "Streaming reply" }],
    });

    const completedAssistant: ConversationTurn = {
      role: "assistant",
      ts: "2026-01-01T00:00:01Z",
      end_ts: "2026-01-01T00:00:02Z",
      parts: [{ kind: "text", phase: "final_answer", text: "Earlier answer." }],
    };
    const afterCompleted = mergeLiveStreamTail(completedAssistant, overlay, null);
    expect(afterCompleted.syntheticAssistant).toBe(true);
    expect(afterCompleted.turn).toEqual(afterUser.turn);

    const activeAssistant: ConversationTurn = {
      role: "assistant",
      ts: "2026-01-01T00:00:03Z",
      parts: [{ kind: "text", text: "Stream" }],
    };
    const extended = mergeLiveStreamTail(activeAssistant, overlay, null);
    expect(extended.syntheticAssistant).toBe(false);
    expect(extended.turn).toEqual({ ...activeAssistant, parts: [{ kind: "text", text: "Streaming reply" }] });
  });

  it("keeps settling overlay until the authoritative transcript catches up, then uses only the HTTP answer", () => {
    let overlay = applyConversationDelta(null, { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "All 12 tests pass." }, { historyId: "h1", turnCount: 1 });
    overlay = applyConversationDelta(overlay, { type: "conversation-delta", pane_id: "p1", reset: true, final: true }, { historyId: "h1", turnCount: 1 });

    const userOnly: ConversationTurn[] = [{ role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Run tests" }] }];
    const stillWaiting = reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: userOnly, liveStatus: true });
    expect(stillWaiting).toBe(overlay);

    const landed: ConversationTurn[] = [
      ...userOnly,
      { role: "assistant", ts: "2026-01-01T00:00:01Z", end_ts: "2026-01-01T00:00:02Z", parts: [{ kind: "text", phase: "final_answer", text: "All 12 tests pass." }] },
    ];
    const settled = reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: landed, liveStatus: false });
    expect(settled).toBeNull();
  });

  it("retires a non-settling stale overlay when the authoritative turn finishes with different text", () => {
    const userTurn: ConversationTurn = { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Check" }] };
    const overlay = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Checking" },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );

    const finishedTurns: ConversationTurn[] = [
      userTurn,
      {
        role: "assistant",
        ts: "2026-01-01T00:00:01Z",
        end_ts: "2026-01-01T00:00:02Z",
        parts: [{ kind: "text", phase: "final_answer", text: "Done." }],
      },
    ];
    const reconciled = reconcileLiveStreamOverlay(overlay, {
      historyId: "h1",
      turns: finishedTurns,
      liveStatus: false,
    });
    expect(reconciled).toBeNull();

    const merged = mergeLiveStreamTail(finishedTurns.at(-1), reconciled, null);
    expect(merged).toEqual({ turn: finishedTurns[1], syntheticAssistant: false });
  });

  it("preserves the visible prefix when joining an item-ID-less ACP stream mid-reply and rebases after refresh", () => {
    const userTurn: ConversationTurn = { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Explain" }] };
    const partialAssistant: ConversationTurn = {
      role: "assistant",
      ts: "2026-01-01T00:00:01Z",
      parts: [{ kind: "text", text: "First half." }],
    };
    const initialTurns = [userTurn, partialAssistant];

    let overlay = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: " Second half." },
      { historyId: "h1", turnCount: initialTurns.length, lastTurn: partialAssistant },
    );
    expect(needsLiveStreamSync(initialTurns, overlay)).toBe(true);

    const beforeRefresh = mergeLiveStreamTail(partialAssistant, overlay, null);
    expect(beforeRefresh.turn).toBe(partialAssistant);

    const refreshedAssistant: ConversationTurn = {
      role: "assistant",
      ts: "2026-01-01T00:00:01Z",
      parts: [{ kind: "text", text: "First half. Second half." }],
    };
    const refreshedTurns = [userTurn, refreshedAssistant];
    const rebased = reconcileLiveStreamOverlay(overlay, {
      historyId: "h1",
      turns: refreshedTurns,
      liveStatus: true,
    });
    expect(rebased?.text).toBe("First half. Second half.");
    overlay = applyConversationDelta(
      rebased,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: " Third part." },
      { historyId: "h1", turnCount: refreshedTurns.length, lastTurn: refreshedAssistant },
    );
    expect(needsLiveStreamSync(refreshedTurns, overlay)).toBe(false);
    const afterRebase = mergeLiveStreamTail(refreshedAssistant, overlay, null);
    expect(afterRebase.turn?.parts).toEqual([{ kind: "text", text: "First half. Second half. Third part." }]);
  });

  it("keeps a settling preview across an older partial HTTP snapshot until the full answer lands", () => {
    const userTurn: ConversationTurn = { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Write" }] };
    let overlay = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "First half. Second half." },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    overlay = applyConversationDelta(
      overlay,
      { type: "conversation-delta", pane_id: "p1", reset: true, final: true },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    expect(overlay?.settling).toBe(true);

    const stalePartialTurns: ConversationTurn[] = [
      userTurn,
      { role: "assistant", ts: "2026-01-01T00:00:01Z", end_ts: "2026-01-01T00:00:01Z", parts: [{ kind: "text", text: "First half." }] },
    ];
    const whilePartialLive = reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: stalePartialTurns, liveStatus: true });
    expect(whilePartialLive).toBe(overlay);

    const whilePartialDone = reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: stalePartialTurns, liveStatus: false });
    expect(whilePartialDone).toBe(overlay);

    const shownWhileSettling = mergeLiveStreamTail(stalePartialTurns.at(-1), whilePartialDone, null);
    expect(shownWhileSettling.turn?.parts).toEqual([{ kind: "text", text: "First half. Second half." }]);

    const fullTurns: ConversationTurn[] = [
      userTurn,
      { role: "assistant", ts: "2026-01-01T00:00:01Z", end_ts: "2026-01-01T00:00:02Z", parts: [{ kind: "text", text: "First half. Second half." }] },
    ];
    const settled = reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: fullTurns, liveStatus: false });
    expect(settled).toBeNull();
  });

  it("retires a pre-tool commentary overlay once the transcript commits text followed by a tool call, without duplicating it", () => {
    const userTurn: ConversationTurn = { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Check status" }] };
    let overlay = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "thinking", delta: "Inspecting git state", item_id: "m1:r0" },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    overlay = applyConversationDelta(
      overlay,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Let me check.", item_id: "m1:t1" },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    overlay = applyConversationDelta(
      overlay,
      { type: "conversation-delta", pane_id: "p1", reset: true, final: true },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    expect(overlay?.settling).toBe(true);

    const step1Committed: ConversationTurn[] = [
      userTurn,
      {
        role: "assistant",
        ts: "2026-01-01T00:00:01Z",
        parts: [
          { kind: "thinking", text: "Inspecting git state" },
          { kind: "text", text: "Let me check." },
          { kind: "tool", name: "bash", summary: "git status", input: "git status", output: "" },
        ],
      },
    ];
    const reconciled = reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: step1Committed, liveStatus: true });
    expect(reconciled).toBeNull();
    expect(mergeLiveStreamTail(step1Committed.at(-1), reconciled, null).turn?.parts).toEqual(step1Committed[1]!.parts);

    // A second step in the same turn with identical commentary text stays visible until step 2 lands after step 1's parts.
    let step2 = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Let me check.", item_id: "m2:t0" },
      { historyId: "h1", turnCount: step1Committed.length, lastTurn: step1Committed.at(-1) },
    );
    step2 = applyConversationDelta(
      step2,
      { type: "conversation-delta", pane_id: "p1", reset: true, final: true },
      { historyId: "h1", turnCount: step1Committed.length, lastTurn: step1Committed.at(-1) },
    );
    expect(reconcileLiveStreamOverlay(step2, { historyId: "h1", turns: step1Committed, liveStatus: true })).toBe(step2);

    const step2Committed: ConversationTurn[] = [
      userTurn,
      {
        role: "assistant",
        ts: "2026-01-01T00:00:01Z",
        parts: [
          ...step1Committed[1]!.parts,
          { kind: "text", text: "Let me check." },
          { kind: "tool", name: "read", summary: "README.md", input: "README.md", output: "" },
        ],
      },
    ];
    expect(reconcileLiveStreamOverlay(step2, { historyId: "h1", turns: step2Committed, liveStatus: true })).toBeNull();
  });

  it("does not prematurely retire an active non-settling stream via pre-tool prefix match, and retires cleanly once finalized", () => {
    const userTurn: ConversationTurn = { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Run tests" }] };
    // Scenario 1: Step 1 streamed partial text ("Let me ") while disk already flushed [text("Let me check."), tool("bash")].
    // Must keep the active overlay until final reset so chunk 2 ("check.") cannot strand past the tool.
    let overlay = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Let me ", item_id: "m1:t" },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    const committed: ConversationTurn[] = [
      userTurn,
      {
        role: "assistant",
        ts: "2026-01-01T00:00:01Z",
        parts: [
          { kind: "text", text: "Let me check." },
          { kind: "tool", name: "bash", summary: "bun test", input: "bun test", output: "" },
        ],
      },
    ];
    expect(reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: committed, liveStatus: true })).toBe(overlay);
    overlay = applyConversationDelta(overlay, { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "check.", item_id: "m1:t" }, { historyId: "h1", turnCount: 2, lastTurn: committed[1] });
    overlay = applyConversationDelta(overlay, { type: "conversation-delta", pane_id: "p1", reset: true, final: true }, { historyId: "h1", turnCount: 2, lastTurn: committed[1] });
    expect(reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: committed, liveStatus: true })).toBeNull();

    // Scenario 2: Step 2's 1-character first token ("L") must not be wiped when Step 1's [text("Let me check."), tool] lands.
    const step2 = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "L", item_id: "m2:t" },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    expect(reconcileLiveStreamOverlay(step2, { historyId: "h1", turns: committed, liveStatus: true })).toBe(step2);
  });

  it("preserves base metadata on resync so Step 2 recovery is not broken by Step 1 pre-tool text", () => {
    const userTurn: ConversationTurn = { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Go" }] };
    const step1: ConversationTurn = {
      role: "assistant",
      ts: "2026-01-01T00:00:01Z",
      parts: [
        { kind: "text", text: "Checking files." },
        { kind: "tool", name: "bash", summary: "ls", input: "ls", output: "ok" },
      ],
    };
    const ctx = { historyId: "h1", turnCount: 2, lastTurn: step1 };
    let overlay = applyConversationDelta(null, { type: "conversation-delta", pane_id: "p1", reset: true, resync: true }, ctx);
    expect(overlay?.baseAssistantPartCount).toBe(2);
    overlay = applyConversationDelta(overlay, { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "files.", item_id: "m2:t" }, ctx);
    const reconciled = reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: [userTurn, step1], liveStatus: true });
    expect(reconciled).toBe(overlay);
    expect(reconciled?.recoverText).toBe(true);
  });

  it("retires pre-tool commentary at the pagination boundary and when persisted thinking is omitted", () => {
    // At the 50-prompt page limit, turns.length stays constant while a new turn replaces the oldest prompt.
    const previousCompleted: ConversationTurn = {
      role: "assistant",
      ts: "2026-01-01T00:00:00Z",
      end_ts: "2026-01-01T00:00:01Z",
      parts: [
        { kind: "text", text: "old1" },
        { kind: "tool", name: "bash", summary: "1", input: "1", output: "" },
        { kind: "text", text: "old2" },
        { kind: "tool", name: "bash", summary: "2", input: "2", output: "" },
        { kind: "text", phase: "final_answer", text: "Old answer." },
      ],
    };
    let overlay = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "thinking", delta: "Redacted thought", item_id: "m1:r" },
      { historyId: "h1", turnCount: 50, lastTurn: previousCompleted },
    );
    overlay = applyConversationDelta(
      overlay,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Inspecting...", item_id: "m1:t" },
      { historyId: "h1", turnCount: 50, lastTurn: previousCompleted },
    );
    overlay = applyConversationDelta(
      overlay,
      { type: "conversation-delta", pane_id: "p1", reset: true, final: true },
      { historyId: "h1", turnCount: 50, lastTurn: previousCompleted },
    );

    // New turn lands at the same paginated length (<= 50) with only 2 parts and thinking omitted/redacted.
    const pagedNewTurn: ConversationTurn = {
      role: "assistant",
      ts: "2026-01-01T00:01:00Z",
      parts: [
        { kind: "text", text: "Inspecting..." },
        { kind: "tool", name: "bash", summary: "git status", input: "git status", output: "" },
      ],
    };
    expect(reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: [pagedNewTurn], liveStatus: true })).toBeNull();
  });

  it("retires multi-block pre-tool and final assistant overlays joined with blank lines", () => {
    const userTurn: ConversationTurn = { role: "user", ts: "2026-01-01T00:00:00Z", parts: [{ kind: "text", text: "Explain" }] };
    let overlay = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Block one.\n\nBlock two.", item_id: "m1:t" },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    overlay = applyConversationDelta(
      overlay,
      { type: "conversation-delta", pane_id: "p1", reset: true, final: true },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );

    const multiBlockPreTool: ConversationTurn[] = [
      userTurn,
      {
        role: "assistant",
        ts: "2026-01-01T00:00:01Z",
        parts: [
          { kind: "text", text: "Block one." },
          { kind: "text", text: "Block two." },
          { kind: "tool", name: "bash", summary: "ls", input: "ls", output: "" },
        ],
      },
    ];
    expect(reconcileLiveStreamOverlay(overlay, { historyId: "h1", turns: multiBlockPreTool, liveStatus: true })).toBeNull();

    // Multi-block final answer (even with identical repeated blocks) also reconciles cleanly.
    let repeated = applyConversationDelta(
      null,
      { type: "conversation-delta", pane_id: "p1", kind: "text", delta: "Ok.\n\nOk.", item_id: "m2:t" },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    repeated = applyConversationDelta(
      repeated,
      { type: "conversation-delta", pane_id: "p1", reset: true, final: true },
      { historyId: "h1", turnCount: 1, lastTurn: userTurn },
    );
    const repeatedFinal: ConversationTurn[] = [
      userTurn,
      {
        role: "assistant",
        ts: "2026-01-01T00:00:01Z",
        end_ts: "2026-01-01T00:00:02Z",
        parts: [
          { kind: "text", text: "Ok." },
          { kind: "text", phase: "final_answer", text: "Ok." },
        ],
      },
    ];
    expect(reconcileLiveStreamOverlay(repeated, { historyId: "h1", turns: repeatedFinal, liveStatus: false })).toBeNull();
  });
});
