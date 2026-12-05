import { expect, test } from "bun:test";
import type { ConversationTurn } from "../../shared/protocol.ts";
import { fc } from "../../shared/property.test-helpers.ts";
import { createChatRowSlots, growChatRowSlots } from "./chatRows.ts";

test("interleaving notices preserves every already-visible turn's row identity (#2545)", () => {
  const gaps = fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 20 });
  fc.assert(fc.property(gaps, fc.nat(3), fc.nat(3), (before, prefixSize, appended) => {
    const turn = (role: ConversationTurn["role"], ts: string): ConversationTurn => ({
      role, ts, parts: [{ kind: "text", text: `${role}-${ts}` }],
    });
    const shown = before.map((_, index) => turn("assistant", `turn-${index}`));
    const slots = createChatRowSlots({ machineId: "local", paneId: "p1", historyId: "fixture", incarnation: 0 }, prefixSize + shown.length);
    const withNotices = shown.flatMap((item, index) => [
      ...Array.from({ length: before[index] ?? 0 }, (_, at) => turn("user", `notice-${index}-${at}`)), item,
    ]);
    const tail = Array.from({ length: appended }, (_, index) => turn("assistant", `tail-${index}`));
    const grown = growChatRowSlots(slots, prefixSize, shown, withNotices, tail);
    expect(grown.rows.slice(0, prefixSize)).toEqual(slots.rows.slice(0, prefixSize));
    expect(withNotices.flatMap((item, index) => shown.includes(item) ? [grown.rows[prefixSize + index]] : []))
      .toEqual(slots.rows.slice(prefixSize));
    expect(new Set(grown.rows.map((row) => row.key)).size).toBe(prefixSize + withNotices.length + tail.length);
  }));
});
