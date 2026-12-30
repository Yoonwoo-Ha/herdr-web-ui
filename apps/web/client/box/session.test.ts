import { expect, it } from "bun:test";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { sessionAt } = await import("./session.ts"), { addressOf } = await import("./files.ts");
const at = (origin: string) => { const { port } = new URL(origin); return { origin, port }; }, tailnet = at("https://home.example:17421");

it("leads to a session in these screens, by a link of either client", () => {
  expect([
    "http://127.0.0.1:7317/?machine=local&pane=w1%3Ap2", "http://localhost:7317/?pane=w1:p2&view=terminal", "http://127.0.0.1:7317/?machine=hatch&ws=w1-shop&pane=w1%3Ap2",
    "http://127.0.0.1:7317/pane/w1%3Ap2", "http://127.0.0.1:7317/next/pc/hatch/pane/t3/terminal", "http://localhost:9000/?pane=vps%2Ft2",
    "https://home.example:17421/?pane=w1%3Ap2", "https://home.example:17421/pc/hatch/pane/t3",
  ].map((href) => sessionAt(href, "", tailnet))).toEqual([
    "/pane/w1%3Ap2", "/pane/w1%3Ap2/terminal", "/pc/hatch/pane/w1%3Ap2?ws=w1-shop",
    "/pane/w1%3Ap2", "/pc/hatch/pane/t3/terminal", "/pane/vps%2Ft2",
    "/pane/w1%3Ap2", "/pc/hatch/pane/t3",
  ]);
});

it("means by localhost the PC on which the link was written, and by its own name the one that hands out the page", () => {
  expect([
    "http://127.0.0.1:7317/?pane=t3", "http://127.0.0.1:7317/?machine=local&pane=t3", "http://127.0.0.1:7317/pane/t3", "http://127.0.0.1:7317/?machine=hatch&pane=t3", "https://home.example:17421/?machine=local&pane=t3",
  ].map((href) => sessionAt(href, "/pc/mini", tailnet)?.replace("?ws=", ""))).toEqual(["/pc/mini/pane/t3", "/pc/mini/pane/t3", "/pc/mini/pane/t3", "/pc/hatch/pane/t3", "/pane/t3"]);
});

it("leaves every other page what it is", () => {
  for (const href of [
    // a dev server, also with a pane of its own
    "http://localhost:5173/", "http://localhost:5173/?pane=left", "http://localhost:5173/pane/settings", "http://localhost:5173/?pane=t1&theme=dark", "http://localhost:5173/docs?pane=t1",
    // Ovis, and no session of it; what lets a device in; its files
    "http://127.0.0.1:7317/", "http://127.0.0.1:7317/?settings=alerts&pane=t1", "http://127.0.0.1:7317/?pane=t1&pair=secret", "http://127.0.0.1:7317/pane/t1?pair=secret", "http://127.0.0.1:7317/?pane=t1#token=secret", "http://127.0.0.1:7317/api/health?pane=t1", "http://127.0.0.1:7317/pane/%E0%A4%A",
    // another host, and what only looks like this one
    "https://example.com/?pane=t1", "https://home.example/?pane=t1", "https://me:pw@home.example:17421/?pane=t1", "javascript:alert(1)", "/?pane=t1", "",
  ]) expect([href, sessionAt(href, "", tailnet)]).toEqual([href, null]);
});

it("opens a page of the PC beside its pane, unless it is a session", () => {
  const pc = { address: "/pc/mini", entities: new Map() } as unknown as Parameters<typeof addressOf>[0];
  expect(addressOf(pc, "t1", "http://localhost:5173/")).toContain("/web/");
  expect(addressOf(pc, "t1", "http://localhost:7317/pane/t3")).toBe("/pc/mini/pane/t3");
});
