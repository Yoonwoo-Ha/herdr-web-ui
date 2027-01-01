import { expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { Steps } from "./labels-edit.ts";
import { labelOf, NO_PICTURES } from "./labels.ts";

it("undo and redo keep a picture change separate from typing on both sides (#8997)", () => {
  const words = fc.string({ unit: fc.constantFrom("a", " ", "한", "🙂"), minLength: 1, maxLength: 12 });
  fc.assert(fc.property(words, words, fc.integer({ min: 1, max: 99 }), (before, after, n) => {
    const steps = new Steps(), file = new File(["picture"], "a.png"), pictures = new Map([[n, file]]);
    const type = (start: string, letters: string): void => {
      let text = start;
      for (const letter of letters) {
        const from = text.length;
        text += letter;
        steps.add(text, NO_PICTURES, "insertText", { from, to: from, end: text.length });
      }
    };
    steps.begin("", NO_PICTURES);
    type("", before);
    expect(steps.pictureStep(-1)).toBeUndefined();
    const labelled = before + labelOf(n);
    steps.add(labelled, pictures);
    steps.add(before, NO_PICTURES);
    steps.add(before, NO_PICTURES); // a second input event for the same deletion
    type(before, after);
    const turn = (by: -1 | 1, to: string): void => {
      expect(steps.pictureStep(by)?.text).toBe(to);
      expect(steps.now?.pictures).toEqual(to === labelled ? pictures : NO_PICTURES);
    };
    for (const text of [before, labelled, before, ""]) turn(-1, text);
    expect(steps.pictureStep(-1)).toBeNull();
    for (const text of [before, labelled, before, before + after]) turn(1, text);
    turn(-1, before);
    turn(-1, labelled);
    turn(-1, before);
    type(before, "new");
    expect(steps.pictureStep(1)).toBeNull();
    turn(-1, before);
    turn(1, before + "new");
    type(before + "new", "more");
    turn(-1, before + "new");
    steps.begin("", NO_PICTURES);
    expect(steps.pictureStep(-1)).toBeUndefined();
  }), { examples: [["Make like this ", "more", 1]] });
});

const label = "[Image #1] ", picture = new Map([[1, new File(["picture"], "a.png")]]);

it("undo stops at each completed composition, never at a partial syllable (#8997)", () => {
  fc.assert(fc.property(fc.string({ maxLength: 16 }), (lead) => {
    const steps = new Steps(), before = label + lead;
    steps.begin(before, picture);
    const compose = (start: string, parts: string[]): void => {
      const group = Symbol();
      for (const part of parts) steps.add(start + part, picture, "insertCompositionText", undefined, group);
    };
    compose(before, ["ㅎ", "하", "한"]);
    compose(before + "한", ["ㄱ", "그", "글"]);
    for (const target of [before + "한", before]) expect(steps.pictureStep(-1)?.text).toBe(target);
    for (const target of [before + "한", before + "한글"]) expect(steps.pictureStep(1)?.text).toBe(target);
  }));
});

it("trimming a long typing run leaves the preceding picture deletion separate (#8997)", () => {
  fc.assert(fc.property(fc.integer({ min: 198, max: 450 }), (length) => {
    const steps = new Steps();
    steps.begin(label, picture);
    steps.add("", NO_PICTURES);
    for (let i = 0; i < length; i++) steps.add("a".repeat(i + 1), NO_PICTURES, "insertText", { from: i, to: i, end: i + 1 });
    expect(steps.pictureStep(-1)?.text).toBe("");
    expect(steps.pictureStep(-1)?.pictures).toEqual(picture);
    expect(steps.pictureStep(1)?.text).toBe("");
    expect(steps.pictureStep(1)?.text).toBe("a".repeat(length));
  }), { examples: [[199]] });
});

it("equal intermediate text does not stop undo or redo inside a typing run (#8997)", () => {
  fc.assert(fc.property(fc.constantFrom("a", "한", "1"), (letter) => {
    const steps = new Steps(), text = (n: number) => label + letter.repeat(n), at = label.length;
    steps.begin(text(3), picture);
    steps.add(text(4), picture, "insertText", { from: at, to: at, end: at + 1 });
    steps.add(text(3), picture, "insertText", { from: at + 1, to: at + 3, end: at + 2 });
    steps.add(text(4), picture, "insertText", { from: at + 2, to: at + 2, end: at + 3 });
    expect(steps.pictureStep(-1)?.text).toBe(text(3));
    expect(steps.pictureStep(-1)).toBeNull();
    expect(steps.pictureStep(1)?.text).toBe(text(4));
    expect(steps.pictureStep(1)).toBeNull();
  }));
});
