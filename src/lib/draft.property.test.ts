import { describe, expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { applyToDraft, EMPTY_DRAFT } from "./draft.ts";

type Key = { kind: "text"; text: string } | { kind: "erase" } | { kind: "word" };

// printable pieces only, short enough that a run never reaches the draft's limit
const piece = fc.string({ unit: fc.constantFrom("a", "Z", "7", " ", "한", "글", "é", "😀", "👩‍💻", "\u3000"), minLength: 1, maxLength: 4 });
const typed = piece.map((text): Key => ({ kind: "text", text }));
const erase = fc.constant<Key>({ kind: "erase" });
const word = fc.constant<Key>({ kind: "word" });

function model(keys: readonly Key[]): string {
  const points: string[] = [];
  for (const key of keys) {
    if (key.kind === "text") points.push(...Array.from(key.text));
    else if (key.kind === "erase") points.pop();
    else {
      const blank = () => /\s/u.test(points.at(-1) ?? "");
      while (points.length > 0 && blank()) points.pop();
      while (points.length > 0 && !blank()) points.pop();
    }
  }
  return points.join("");
}

function typeInto(keys: readonly Key[]): string {
  const bytes = (key: Key) => key.kind === "text" ? key.text : key.kind === "erase" ? "\x7f" : "\x17";
  return keys.reduce((draft, key) => applyToDraft(draft, bytes(key)), EMPTY_DRAFT).text;
}

describe("held input draft", () => {
  test("holds what was typed, each Backspace taking back one code point (#956)", () => {
    fc.assert(fc.property(fc.array(fc.oneof(typed, erase), { maxLength: 40 }), (keys) => {
      expect(typeInto(keys)).toBe(model(keys));
    }));
  });

  test("Ctrl+Backspace's Ctrl+W takes back the blanks and the word before the cursor (#3686)", () => {
    fc.assert(fc.property(fc.array(fc.oneof(typed, erase, word), { maxLength: 40 }), (keys) => {
      expect(typeInto(keys)).toBe(model(keys));
    }));
  });
});
