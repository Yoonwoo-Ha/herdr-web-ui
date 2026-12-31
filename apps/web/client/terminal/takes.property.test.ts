import { afterAll, beforeAll, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { takesFrom } from "./takes.ts";

const page = new Window(), document = page.document as unknown as Document, before = globalThis.document;
beforeAll(() => {
  Object.assign(globalThis, { document });
  document.body.innerHTML = `<a href="#" id="a link"></a><button id="a button"></button><input id="an address"><textarea id="a message"></textarea><div contenteditable id="a file"></div>
    <div role="menu"><button id="in a menu"></button></div><div role="dialog"><input id="in a window"></div><button id="a menu's button" aria-haspopup="menu" aria-expanded="true"></button>`;
});
afterAll(async () => { Object.assign(globalThis, { document: before }); await page.happyDOM.close(); });

const PLACES = ["nobody", "a link", "a button", "an address", "a message", "a file", "in a menu", "in a window", "a menu's button"] as const, WRITES = ["an address", "a message", "a file"], OPEN = ["in a menu", "in a window", "a menu's button"];
type Place = typeof PLACES[number];
const at = (place: Place): Element => document.getElementById(place) ?? document.body;

it("a terminal that comes takes the keyboard from nobody who writes elsewhere or has opened something since they asked for its pane, and from everybody else, whatever came first (#8956)", () => {
  // where they were as they asked for it, where they went until the part that draws a terminal was here, and where they went from then on until there was one
  const goes = fc.array(fc.constantFrom(...PLACES), { maxLength: 3 });
  fc.assert(fc.property(fc.constantFrom(...PLACES), goes, goes, (asked, first, then) => {
    const had = first.at(-1) ?? asked, has = then.at(-1) ?? had, went = has !== asked;
    const takes = takesFrom(at(has), at(asked), at(had));
    if (OPEN.includes(has) || (went && WRITES.includes(has))) expect(takes).toBe(false);
    // who has gone nowhere wants to type in it, and so does who is nowhere
    if (has === "nobody" || (!went && !OPEN.includes(has))) expect(takes).toBe(true);
  }), { examples: [["a link", ["an address"], []], ["nobody", ["an address"], []], ["a link", [], ["a file"]], ["an address", [], []]] });
});
