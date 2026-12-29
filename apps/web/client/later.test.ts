import { afterEach, expect, it } from "bun:test";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/"), innerWidth: 1280 });
const { firstThat, later } = await import("./later.ts"), { bring } = await import("./bring.ts");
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

it("lets what is first come first, and all others once one of those did not come", async () => {
  Object.assign(globalThis, { document: { querySelector: () => null } });
  const asked: string[] = [], { promise, resolve } = Promise.withResolvers<void>();
  const under = later(async () => { asked.push("under"); resolve(); }), pressed = later(async () => { asked.push("pressed"); }), lost = later(async () => { asked.push("lost"); throw new Error("not here"); }, "first");
  const { came: over } = firstThat(60_000);
  under.want();
  // what somebody asks for themselves waits for nothing
  await pressed.get();
  expect(asked).toEqual(["pressed"]);
  await lost.get().catch(() => {});
  await Promise.all([over, promise]);
  expect(asked).toEqual(["pressed", "lost", "under"]);
});

it("brings the screen that lies under it before all else that has waited, and those one after the other", async () => {
  Object.assign(globalThis, { document: { querySelector: () => null } });
  const asked: string[] = [], begun = Promise.withResolvers<void>(), comes = Promise.withResolvers<void>();
  const menu = later(async () => { asked.push("menu"); }), screen = later(() => { asked.push("screen"); begun.resolve(); return comes.promise; }, "next"), opened = later(async () => { asked.push("opened"); });
  const { came } = firstThat(0);
  menu.want(); screen.want();
  expect(asked).toEqual([]);
  await begun.promise;
  // what somebody opens meanwhile has room between them
  await opened.get();
  expect(asked).toEqual(["screen", "opened"]);
  comes.resolve();
  await came;
  expect(asked).toEqual(["screen", "opened", "menu"]);
});
