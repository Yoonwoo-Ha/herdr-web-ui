import { afterEach, expect, it } from "bun:test";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/"), innerWidth: 1280 });
const { later } = await import("./later.ts"), { bring } = await import("./bring.ts");
const had = { document: globalThis.document, fetch: globalThis.fetch, CSSStyleSheet: globalThis.CSSStyleSheet };
afterEach(() => { Object.assign(globalThis, had); });

it("asks for a part and its style at once, and runs it only when that is here, also where it did not come at first", async () => {
  let answers = false, asked = 0, run = 0, made = 0;
  const sheets: string[] = [], page = { querySelector: (link: string) => ({ getAttribute: () => link.includes("rest") ? "/rest.css" : "/start.css" }), adoptedStyleSheets: [] as unknown[] };
  Object.assign(globalThis, {
    document: page, CSSStyleSheet: class { replaceSync(css: string): void { sheets.push(css); } },
    fetch: async (file: string) => answers ? new Response(file === "/rest.css" ? "/*[0,2,4]*/.b{}" : ".a{}", { headers: { "content-type": "text/css" } }) : new Response(null, { status: 404 }),
  });
  // as the build has an import (vite.config.ts), and what is made of it
  const part = later(async () => {
    asked += 1;
    const sheetsThen = await bring(async () => { run += 1; return page.adoptedStyleSheets.length; }, []);
    made += 1;
    return sheetsThen;
  });
  expect(await part.get().catch(() => "not here")).toBe("not here");
  expect(await part.get().catch(() => "not here")).toBe("not here");
  expect([asked, run, made]).toEqual([2, 0, 0]);
  answers = true;
  expect(await part.get()).toBe(1);
  expect([await part.get(), asked, run, made, sheets.length]).toEqual([1, 3, 1, 1, 1]);
});
