import { afterEach, expect, it } from "bun:test";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/"), innerWidth: 1280 });
const { later } = await import("./later.ts");
const had = { document: globalThis.document, fetch: globalThis.fetch, CSSStyleSheet: globalThis.CSSStyleSheet };
afterEach(() => { Object.assign(globalThis, had); });

it("makes a part once its style is here, and only then, also where that did not come at first", async () => {
  let answers = false, made = 0;
  const sheets: string[] = [], page = { querySelector: (link: string) => ({ getAttribute: () => link.includes("rest") ? "/rest.css" : "/start.css" }), adoptedStyleSheets: [] as unknown[] };
  Object.assign(globalThis, {
    document: page, CSSStyleSheet: class { replaceSync(css: string): void { sheets.push(css); } },
    fetch: async (file: string) => answers ? new Response(file === "/rest.css" ? "/*[0,2,4]*/.b{}" : ".a{}", { headers: { "content-type": "text/css" } }) : new Response(null, { status: 404 }),
  });
  const part = later(async () => { made += 1; return page.adoptedStyleSheets.length; });
  expect(await part.get().catch(() => "not here")).toBe("not here");
  expect(await part.get().catch(() => "not here")).toBe("not here");
  expect(made).toBe(0);
  answers = true;
  expect(await part.get()).toBe(1);
  expect([await part.get(), made, sheets.length]).toEqual([1, 1, 1]);
});
