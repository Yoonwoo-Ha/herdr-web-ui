import { expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { named } from "./own-named.ts";

/** What Chrome's store has on its button, in each language of Ovis: any browser puts its own name there. */
const BUTTONS = ["Add to Chrome", "Chrome에 추가", "Chrome に追加", "添加至 Chrome"] as const;
const words = fc.string({ maxLength: 20 }).filter((text) => !/Chrome|Aside|\uE000/.test(text));

it("the button of Chrome's store is called by the browser it is seen in, whatever stands around it, and a name of theirs stays (#8913)", () => {
  fc.assert(fc.property(words, fc.constantFrom(...BUTTONS), words, words, (before, button, after, name) => {
    const says = (keep: (name: string) => string): string => `${before} “${button}” ${after} ${keep(`${name}Chrome`)}`;
    expect(named("Aside", says)).toBe(`${before} “${button.replace("Chrome", "Aside")}” ${after} ${name}Chrome`);
    expect(named(undefined, says)).toBe(`${before} “${button}” ${after} ${name}Chrome`);
  }), { examples: [["Press", "Add to Chrome", ", then “Add extension”.", ""], ["", "Chrome에 추가", "", ""]] });
});
