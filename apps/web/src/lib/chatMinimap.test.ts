import { describe, expect, test } from "bun:test";

import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { MINIMAP_TICK_MIN_PX, minimapCurrent, minimapFits, minimapSlots, minimapSlotTarget, minimapSlotTurn, minimapStep, minimapTop, minimapPreview, minimapTurnRows, minimapTurnSlot } from "./chatMinimap.ts";

const user = (text: string): ConversationTurn => ({ role: "user", ts: null, parts: [{ kind: "text", text }] });
const agent: ConversationTurn = { role: "assistant", ts: null, parts: [{ kind: "text", text: "ok" }] };

describe("chatMinimap", () => {
  test("one tick per message the user sent", () => {
    const notice: ConversationTurn = { role: "user", ts: null, parts: [{ kind: "notice", text: "result" }] };
    const compact: ConversationTurn = { role: "user", ts: null, parts: [{ kind: "compact", text: "summary" }] };
    const rows = [user("a"), agent, notice, compact, null, user("c"), agent].map((turn) => ({ turn }));
    expect(minimapTurnRows(rows)).toEqual([0, 5]);
  });

  test("preview text collapses whitespace and truncates after 119 characters", () => {
    expect(minimapPreview(user(" a\n\n b "))).toBe("a b");
    expect(minimapPreview(user("x".repeat(200)))).toBe(`${"x".repeat(119)}…`);
  });

  test("a short rail gives one tick to each run of turns", () => {
    expect(minimapSlots(10, 72)).toBe(10);
    expect(minimapSlots(2000, 600)).toBe(151);
    expect(minimapSlots(10, 0)).toBe(10);
    expect(minimapSlots(10, 4)).toBe(2);
    expect(minimapSlots(3, 4)).toBe(2);
    for (const edge of [1, 2, 5, 10]) {
      for (const offset of [-0.125, 0, 0.125]) {
        const rail = edge * MINIMAP_TICK_MIN_PX + offset;
        const slots = minimapSlots(200, rail);
        expect(slots).toBe(offset < 0 ? edge : edge + 1);
        expect(minimapSlots(1, rail)).toBe(1);
        if (slots > 1) expect(rail * (minimapTop(1, slots) - minimapTop(0, slots)) / 100).toBeGreaterThanOrEqual(MINIMAP_TICK_MIN_PX - 1e-9);
      }
    }
    for (const [count, slots] of [[10, 3], [2000, 151], [151, 150], [7, 7]] as const) {
      expect(minimapSlotTurn(0, slots, count)).toBe(0);
      // The first and last turn of each group must both map back to that tick.
      for (let slot = 0; slot < slots; slot++) {
        const first = minimapSlotTurn(slot, slots, count);
        const next = slot + 1 < slots ? minimapSlotTurn(slot + 1, slots, count) : count;
        expect(minimapTurnSlot(first, slots, count)).toBe(slot);
        expect(minimapTurnSlot(next - 1, slots, count)).toBe(slot);
      }
    }
    for (const [count, slots] of [[2000, 151], [200, 50], [80, 20], [7, 7]] as const) {
      expect(minimapSlotTarget(slots - 1, slots, count)).toBe(count - 1);
      expect(minimapSlotTarget(0, slots, count)).toBe(0);
    }
  });

  test("ticks spread from top to bottom", () => {
    expect(minimapTop(0, 5)).toBe(0);
    expect(minimapTop(2, 5)).toBe(50);
    expect(minimapTop(4, 5)).toBe(100);
    expect(minimapTop(0, 1)).toBe(0);
  });

  test("the turn in view, else the one that began above", () => {
    const rows = [0, 4, 8, 12];
    expect(minimapCurrent(rows, 3, 6)).toBe(1);
    expect(minimapCurrent(rows, 5, 7)).toBe(1);
    expect(minimapCurrent(rows, 13, 15)).toBe(3);
    expect(minimapCurrent([5, 9], 0, 3)).toBeNull();
  });

  test("the rail needs a margin beside the column", () => {
    expect(minimapFits(1200, 760)).toBe(true);
    expect(minimapFits(800, 760)).toBe(false);
    expect(minimapFits(700, 760)).toBe(false);
  });

  test("list keys move the focus within the rail", () => {
    expect(minimapStep(0, 5, "ArrowUp")).toBe(0);
    expect(minimapStep(0, 5, "ArrowDown")).toBe(1);
    expect(minimapStep(4, 5, "ArrowDown")).toBe(4);
    expect(minimapStep(2, 5, "Home")).toBe(0);
    expect(minimapStep(2, 5, "End")).toBe(4);
    expect(minimapStep(2, 5, "a")).toBeNull();
  });
});
