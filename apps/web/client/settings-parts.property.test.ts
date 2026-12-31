import { afterAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { settingsPage } from "./settings.fixture.ts";

const page = settingsPage(), drawn = new Window().document.createElement("div"), { Stepper } = await import("./settings-parts.tsx");
afterAll(() => { page.restore(); });

/** The classes that say how large words are. */
const SIZES = [...(await Bun.file(join(import.meta.dirname, "style.css")).text()).matchAll(/--(text-\w+):/g)].map(([, name]) => name!);
/** How large the number in it is drawn while `now` holds, as with a finger or while it has the keyboard: as the nearest one says that says it. */
function sizeOf(html: string, now: readonly string[]): string | undefined {
  drawn.innerHTML = html;
  for (let at = drawn.querySelector("input, output"); at && at !== drawn; at = at.parentElement) {
    const said = [...at.classList].map((one) => one.split(":")).filter((one) => SIZES.includes(one.at(-1)!) && one.slice(0, -1).every((when) => now.includes(when)));
    // what asks for more stands later in the sheet
    if (said.length > 0) return said.reduce((one, other) => other.length > one.length ? other : one).at(-1);
  }
  return undefined;
}

const words = fc.string({ unit: "grapheme", maxLength: 12 }), when = fc.subarray(["touch", "sheet", "wide", "max-wide", "active", "hover"]);
test("a number of the settings that can be written stands as large as those beside it, whatever it is of, and only while somebody writes in it with a finger as large as an iPhone needs so as not to zoom the page (#5344)", () => {
  expect(SIZES).toContain("text-field");
  fc.assert(fc.property(words, words, fc.integer({ min: 9, max: 24 }), when, (label, why, value, now) => {
    const stepper = (typed?: string): string => renderToStaticMarkup(createElement(Stepper, { label, text: `${value}px`, value, min: 9, max: 24, dec: "-", inc: "+", typed, onChange() {} }));
    const read = stepper(), written = stepper(why || "9 to 24");
    expect([read.includes("<output"), written.includes("<input")]).toEqual([true, true]);
    expect(sizeOf(read, now)).toBeDefined();
    expect(sizeOf(written, now)).toBe(sizeOf(read, now));
    expect(sizeOf(written, [...now, "touch", "focus"])).toBe("text-field");
  }), { numRuns: 60, examples: [["Terminal font size", "9 to 24", 13, ["touch", "sheet"]]] });
});
