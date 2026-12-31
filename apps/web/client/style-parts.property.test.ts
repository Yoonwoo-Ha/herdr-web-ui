import { expect, test } from "bun:test";
import { join } from "node:path";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { styleParts } from "./style-parts.ts";

const read = (name: string): Promise<string> => Bun.file(join(import.meta.dirname, name)).text(), style = await read("style.css");
/** What stands in each page until its script has drawn: the phone apps look for `.boot` right in the root. */
const PAGES = { "index.html": await read("index.html"), "first.html": await read("first.html") }, until = (page: string): string => /<div id="root"><div class="boot">(.*)<\/div><\/div>/.exec(page)?.[1] ?? "";
const classesIn = (html: string): string[] => [...html.matchAll(/\bclass="([^"]*)"/g)].flatMap(([, all]) => all!.split(" "));
const rule = (name: string): string => `.${name.replace(/[^\w-]/g, "\\$&")}{x:y}`;

test("a page shows by itself that something comes, for as long as its script takes, in a style that is there from the start whatever that script names (#2367)", () => {
  const others = fc.uniqueArray(fc.constantFrom("p-8", "size-2.75", "touch:size-11", "max-w-[80vw]", "grid", "turns-round", "size-7-more", "in-fixed"));
  fc.assert(fc.property(fc.constantFrom(...Object.keys(PAGES) as (keyof typeof PAGES)[]), others, others, (name, sheet, code) => {
    const page = PAGES[name], own = classesIn(until(page));
    // one of them paints something, which a page in no colours of its own would not
    expect([name, own.some((one) => new RegExp(`^\\.${one} \\{ background: `, "m").test(style))]).toEqual([name, true]);
    const all = [...sheet, ...own].sort(), { first } = styleParts(all.map(rule).join(""), code.map((one) => `"${one}"`).join(), page);
    expect(own.filter((one) => !first.includes(rule(one)))).toEqual([]);
    // and nothing comes with it that is in neither
    expect(sheet.filter((one) => !code.includes(one) && !own.includes(one) && first.includes(rule(one)))).toEqual([]);
  }));
});
