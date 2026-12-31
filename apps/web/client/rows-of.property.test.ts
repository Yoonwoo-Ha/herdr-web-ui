import { expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { Choice } from "./more.tsx";
import { stand, type Standing } from "./rows-of.ts";

/** Things a menu can offer: of some the words change, which have an id, and the others have their words alone. */
const THINGS = ["changes", "tab one", "tab two", "size", "Copy link", "New tab"] as const, OWN = 4, WORDS = ["Changed files", "Changed files 3", "Claude", "Copy link"] as const;
interface Row { thing: number; words: string; hint?: string | undefined }
const row = fc.record({ thing: fc.nat({ max: THINGS.length - 1 }), words: fc.constantFrom(...WORDS), hint: fc.option(fc.constant("3"), { nil: undefined }) });
/** What there is to choose at one moment, each thing once. */
const rows = fc.uniqueArray(row, { selector: ({ thing }) => thing, minLength: 1 });
const wordsOf = ({ thing, words }: Row): string => thing < OWN ? words : THINGS[thing]!, sameOf = (one: Row): string => THINGS[one.thing]!;
const choice = (one: Row): Choice => ({ ...one.thing < OWN && { id: sameOf(one) }, icon: () => null, uses: null, label: wordsOf(one), ...one.hint !== undefined && { hint: one.hint }, act: () => {} });

it("whatever words the rows of an open menu get, and whichever come and go, each stays the same row in its place, those that come stand below, and one that is gone does nothing (#8555, #8956)", () => {
  fc.assert(fc.property(rows, fc.array(rows, { maxLength: 6 }), (first, later) => {
    const standing: Standing = { rows: new Map(), late: new Set() };
    let before: string[] = [], there = new Set<string>();
    for (const now of [first, ...later]) {
      const shown = stand(standing, now.map(choice)), ids = shown.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      // where none is left that stood there, one of them has led to rows of its own
      if (now.some((one) => there.has(sameOf(one)))) expect(ids.slice(0, before.length)).toEqual(before); else { expect(ids).toHaveLength(now.length); there = new Set(); }
      for (const one of now) there.add(sameOf(one));
      for (const one of now) expect(shown.filter(({ id }) => id === sameOf(one)).map(({ label, hint, off }) => [label, hint, off])).toEqual([[wordsOf(one), one.hint, undefined]]);
      for (const gone of shown.filter(({ id }) => !now.some((one) => sameOf(one) === id))) expect([gone.off, gone.act, gone.href]).toEqual([true, undefined, undefined]);
      before = ids;
    }
  }), { examples: [[[{ thing: 0, words: "Changed files", hint: undefined }], [[{ thing: 0, words: "Changed files 3", hint: undefined }]]]] });
});

it("has both of two rows that nothing tells apart, each with an id of its own", () => {
  const same: Choice = { icon: () => null, uses: null, label: "Claude", act: () => {} };
  expect(stand({ rows: new Map(), late: new Set() }, [same, same]).map(({ id }) => id)).toEqual(["Claude", "Claude 2"]);
});
