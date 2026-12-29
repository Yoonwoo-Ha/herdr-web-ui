import { expect, it } from "bun:test";
import { join } from "node:path";
import { lacksAway } from "./ahead.ts";

const worker = await Bun.file(join(import.meta.dirname, "../client/sw.js")).text();
const built = (files: Record<string, string>) => ({ html: '<script src="/next/assets/index-AAAAAAAA.js"></script>', worker, files: new Map(Object.entries(files)) });
const FACE = "face-BBBBBBBB.js", entry = (...names: string[]): Record<string, string> => ({ "index-AAAAAAAA.js": names.map((name) => `import("./${name}")`).join() });

it("finds a part that the worker takes for a large one by its name, and each that needs it", () => {
  const name = "picture-name-6R8U9-Sq.js";
  expect(lacksAway(built({ ...entry(FACE, name), [FACE]: `import{t}from"./${name}"`, [name]: "" }))).toEqual([
    `${FACE} is kept, and needs ${name}, which is not`, `${name} is taken for a large part by its name, and not kept: call its file something else`]);
});

it("finds what a kept part needs through another one, and what no file of the page names", () => {
  const between = "times-CCCCCCCC.js", lost = "lost-DDDDDDDD.js";
  expect(lacksAway(built({ ...entry(FACE, between), [FACE]: `import"./${between}"`, [between]: `import*as t from"./${lost}"`, [lost]: "" }))).toEqual([
    `${FACE} is kept, and needs ${lost}, which is not`, `${between} is kept, and needs ${lost}, which is not`]);
});

it("takes the large ones as they are: they come once somebody asks for them", () => {
  const picture = "picture-EEEEEEEE.js", diagram = "diagram-WERXNKYE-BFHvw_Fb.js", shots = "shots-FFFFFFFF.js";
  expect(lacksAway(built({ ...entry(FACE, shots, picture, diagram), [FACE]: `import("./${diagram}")`, [shots]: `import{p}from"./${picture}"`, [picture]: "", [diagram]: "" }))).toEqual([]);
  expect(lacksAway(built({ ...entry(FACE, picture), [FACE]: `import{p}from"./${picture}"`, [picture]: "" }))).toEqual([`${FACE} is kept, and needs ${picture}, which is not`]);
});

it("takes no offence at a name of the page's own files, which are kept whatever they are called", () => {
  const own = "picture-name-6R8U9-Sq.js", { html, ...rest } = built({ ...entry(FACE), [FACE]: `import{t}from"./${own}"`, [own]: "" });
  expect(lacksAway({ ...rest, html: `${html}<link rel="modulepreload" href="/next/assets/${own}">` })).toEqual([]);
});

it("says so where the worker is written otherwise", () => {
  expect(() => lacksAway({ ...built(entry()), worker: "" })).toThrow("does not say any more");
});
