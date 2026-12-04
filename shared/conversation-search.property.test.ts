import { expect, test } from "bun:test";
import { pickedTurn, searchTurns } from "./conversation-search.ts";
import { fc } from "./property.test-helpers.ts";
import type { ConversationTurn } from "./protocol.ts";

const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é"), minLength: 1, maxLength: 12 });
const time = "2026-01-01T00:00:00.000Z";
const answer = (text: string, ts: string | null = time): ConversationTurn =>
  ({ role: "assistant", ts, parts: [{ kind: "text", text }] });
const match = (turn: ConversationTurn) => {
  const [found] = searchTurns([turn], /needle/i);
  if (found === undefined) throw new Error("Missing generated search result");
  return found;
};

test("A search result still opens its answer after the first part grows (#2988)", () => {
  fc.assert(fc.property(word, word, word, fc.integer({ min: 0, max: 5 }), (before, after, extension, offset) => {
    const text = `${before} needle ${after}`;
    const earlier = Array.from({ length: offset }, () => null);
    expect(pickedTurn([...earlier, answer(`${text} ${extension}`)], match(answer(text)))).toBe(offset);
  }));
});

test("Same-name answers do not steal a result from the only one containing the match (#3001)", () => {
  fc.assert(fc.property(word, word, (wordAtStart, suffix) => {
    const head = `${wordAtStart.repeat(82)} `;
    const target = answer(`${head}needle ${suffix}`);
    const other = answer(`${head}unrelated ${suffix}`);
    expect(pickedTurn([other, target], match(target))).toBe(1);
    expect(pickedTurn([target, other], match(target))).toBe(0);
  }));
});

test("A pick without a timestamp distinguishes same-name, same-snippet turns by their full text (#3013)", () => {
  fc.assert(fc.property(word, word, (shared, extra) => {
    const head = `${shared.repeat(82)} needle ${shared.repeat(82)} `;
    const target = answer(`${head}x${extra}`, null);
    const other = answer(`${head}yy${extra}`, null);
    expect(pickedTurn([other, target], match(target))).toBe(1);
    expect(pickedTurn([target, other], match(target))).toBe(0);
  }));
});

test("Pairing a Codex image with its file does not change which prompt opens (#3030)", () => {
  fc.assert(fc.property(word, word, (body, imageId) => {
    const prompt = (ref: string): ConversationTurn => ({
      role: "user", ts: time,
      parts: [{ kind: "image", media_type: "image/png", ref }, { kind: "text", text: `needle ${body}` }],
    });
    expect(pickedTurn([null, prompt(`codex-file-${imageId}`)], match(prompt(`codex-inline-${imageId}`)))).toBe(1);
  }));
});

test("A timed pick distinguishes answers that share both a name and the matched words (#3033)", () => {
  fc.assert(fc.property(word, word, (shared, tail) => {
    const head = `${shared.repeat(82)} needle `;
    const target = answer(`${head}a${tail}`);
    const other = answer(`${head}b${tail}`);
    expect(pickedTurn([other, target], match(target))).toBe(1);
    expect(pickedTurn([target, other], match(target))).toBe(0);
  }));
});

test("A search pick follows its Hermes text row through a page split (#3033)", () => {
  fc.assert(fc.property(word, word, fc.integer({ min: 1, max: 100_000 }), (head, tail, row) => {
    const first = answer(`intro ${head}`);
    const second = answer(`needle ${tail}`);
    const unsplit = { ...first, parts: [...first.parts, ...second.parts], text_rows: [row, row + 1] };
    const loaded = [{ ...first, text_rows: [row] }, { ...second, text_rows: [row + 1] }];
    expect(pickedTurn(loaded, match(unsplit))).toBe(1);
  }));
});
