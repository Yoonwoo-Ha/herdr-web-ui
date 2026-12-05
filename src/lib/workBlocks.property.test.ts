import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import type { ConversationPart, ConversationTurn } from "../../shared/protocol.ts";
import { isLiveWorkTurn, splitTurn } from "./workBlocks.ts";

const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é"), minLength: 1, maxLength: 12 });

test("Adding later tools does not hide any earlier unphased answers (#1780)", () => {
  fc.assert(fc.property(fc.array(word, { minLength: 1, maxLength: 12 }), (answers) => {
    const prose = answers.map((text) => ({ kind: "text", text }) as const);
    const parts = prose.flatMap((part, index): ConversationPart[] => [
      part,
      { kind: "tool", name: "Read", summary: `file-${index}`, input: "", output: "done" },
    ]);
    expect(splitTurn(parts).answer).toEqual(prose);
  }));
});

test("A sent-over answer stays finished while status reports work on the next request (#132)", () => {
  fc.assert(fc.property(word, fc.constantFrom(null, "2026-01-01T00:00:00.000Z"), (text, ts) => {
    const finished: ConversationTurn = { role: "assistant", ts, parts: [{ kind: "text", text }] };
    const newTurn = { ...finished };
    expect(isLiveWorkTurn(finished, true, "working", finished)).toBe(false);
    expect(isLiveWorkTurn(newTurn, true, "working", finished)).toBe(true);
  }));
});
