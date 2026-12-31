import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { landAt } from "./settings-landing.ts";

const page = new Window(), { document } = page, frames: (() => void)[] = [];
const stands: Record<string, unknown> = { window: page, document, MutationObserver: page.MutationObserver, CSS: { escape: (name: string) => name }, requestAnimationFrame: (draw: () => void) => frames.push(draw) };
let had: (readonly [string, PropertyDescriptor | undefined])[] = [];
beforeAll(() => {
  had = Object.keys(stands).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  page.HTMLElement.prototype.scrollIntoView = () => {};
});
afterAll(async () => {
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  await page.happyDOM.close();
});

/** Where somebody may go on in the settings: beside the page that they were led to, and in it. */
const PLACES = ["the search", "the list of pages", "the close button", "a switch of the page"] as const;
type Step = { comes: "the group" | "a group above it" } | { drawn: true } | { goes: typeof PLACES[number]; by: "a press" | "a key" };
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ comes: fc.constantFrom("the group" as const, "the group" as const, "a group above it" as const) }), fc.constant({ drawn: true } as const),
  fc.record({ goes: fc.constantFrom(...PLACES), by: fc.constantFrom("a press" as const, "a key" as const) }),
);

test("a group of the settings that comes late has the keyboard where whoever was led to it has done nothing since, and takes it from nobody who went on, wherever that is (#4999, #5421)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom("relay-usage", 1), fc.array(step, { maxLength: 8 }), async (at, steps) => {
    document.body.innerHTML = `<input name="the search"><a href="#" name="the list of pages">PCs</a><button name="the close button"></button><div><section tabindex="-1" data-group="first"><button name="a switch of the page"></button></section></div>`;
    const box = document.querySelector("div")!, active = (): string | undefined => document.activeElement?.getAttribute("name") ?? document.activeElement?.getAttribute("data-group") ?? undefined;
    frames.length = 0;
    /** Where the keyboard has to be; nothing says so of the link that led here, which is gone. */
    let has: string | undefined, isThere = false, isLed = true, isOver = false;
    const draw = (): void => { for (const next of frames.splice(0)) next(); }, end = landAt(box as unknown as HTMLElement, at, () => { isOver = true; });
    for (const one of steps) {
      if ("comes" in one) {
        if (one.comes === "the group" && !isThere) { isThere = true; box.insertAdjacentHTML("beforeend", '<section tabindex="-1" data-group="relay-usage"></section>'); } else if (at !== 1) box.insertAdjacentHTML("afterbegin", '<section tabindex="-1"></section>');
      } else if ("goes" in one) {
        const to = document.querySelector(`[name="${one.goes}"]`)! as unknown as HTMLElement;
        // a key is heard where the keyboard was, and leads from there
        (one.by === "a key" ? document.activeElement ?? document.body : to as never as typeof document.body).dispatchEvent(new page.Event(one.by === "a key" ? "keydown" : "pointerdown", { bubbles: true }));
        to.focus();
        [has, isLed] = [one.goes, false];
      }
      // what has changed is told in a turn of its own
      await page.happyDOM.waitUntilComplete();
      if ("drawn" in one) draw();
      if (isThere && isLed && "drawn" in one) [has, isLed] = ["relay-usage", false];
      expect(active()).toBe(has);
    }
    // whoever went on, or is there, is not led to it again as the page is shown anew
    expect(isOver).toBe(!isLed || isThere);
    end();
    draw();
    expect(active()).toBe(has);
  }), { examples: [["relay-usage", [{ goes: "the search", by: "a press" }, { comes: "the group" }, { drawn: true }]], ["relay-usage", [{ goes: "a switch of the page", by: "a key" }, { comes: "the group" }, { drawn: true }]]] });
});
