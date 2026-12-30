import { expect, test } from "bun:test";
import { isLocalPage, pageTyped, reached, searchTyped, siteTyped } from "./pages.ts";

const at = (origin: string) => { const { protocol, hostname } = new URL(origin); return { protocol, hostname, origin }; };

test("a page of the PC is reached under the name this device knows the PC by, and Ovis never shows itself", () => {
  expect(reached("http://localhost:5173/a?b#c", at("http://home:7317"))).toEqual({ url: "http://home:5173/a?b#c", framed: true });
  expect(reached("http://127.0.0.1:5173/", at("https://home.example:17421"))).toEqual({ url: "http://home.example:5173/", framed: false });
  expect(reached("http://localhost:7317/next/", at("http://localhost:7317"))).toBeNull();
  for (const other of ["https://example.com/", "http://localhost.example.com:80/", "javascript:alert(1)", "file:///etc/passwd", "http://user@evil:1/"]) {
    expect(isLocalPage(other)).toBe(false);
    expect(reached(other, at("http://home:7317"))).toBeNull();
  }
});

test("a port is enough to name a page", () => {
  expect(["5173", ":5173/app", "localhost:5173", "http://127.0.0.1:80/x"].map(pageTyped)).toEqual(["http://localhost:5173/", "http://localhost:5173/app", "http://localhost:5173/", "http://127.0.0.1/x"]);
  expect(["", "hello", "example.com:80", "99999"].map(pageTyped)).toEqual([null, null, null, null]);
});

test("a site goes by its name, and what is no address of a web page by nothing", () => {
  expect([" example.com ", "example.com/a?b#c", "http://example.com", "HTTPS://Example.com/x", "한빛.example/채용"].map(siteTyped)).toEqual(["https://example.com/", "https://example.com/a?b#c", "http://example.com/", "https://example.com/x", new URL("https://한빛.example/채용").href]);
  // what this PC serves, and what stands beside it at home: hardly any has a certificate
  expect(["5173", "localhost:5173/app", "192.168.0.10", "192.168.0.10:8080", "nas:5000", "example.com:8443", "https://nas:5001"].map(siteTyped)).toEqual(["http://localhost:5173/", "http://localhost:5173/app", "http://192.168.0.10/", "http://192.168.0.10:8080/", "http://nas:5000/", "http://example.com:8443/", "https://nas:5001/"]);
  expect(["", "what now", "hello", ".", "a.", "javascript:alert(1)", "file:///etc/passwd", "chrome://settings", "me@example.com", "https://me:pw@example.com/", `example.com/${"a".repeat(2_048)}`, `example.com/${"한".repeat(230)}`, `localhost:5173/${"한".repeat(230)}`].map(siteTyped)).toEqual(Array(13).fill(null));
});

test("what is no address is looked for, in their own Chrome as they have it there, and nothing that a browser alone opens", () => {
  expect(["from:@aside", "me@example.com"].map((typed) => searchTyped(typed, true))).not.toContain(null);
  expect(["aside", " what now? ", "한빛 채용", "site:example.com a&b"].map((typed) => searchTyped(typed, true))).toEqual(["aside", "what+now%3F", "%ED%95%9C%EB%B9%9B+%EC%B1%84%EC%9A%A9", "site%3Aexample.com+a%26b"].map((q) => `https://www.google.com/search?q=${q}`));
  expect(searchTyped("aside", false)).toBe("https://duckduckgo.com/?q=aside");
  expect(["", "  ", "javascript:alert(1)", "file:///etc/passwd", "chrome://settings", "https://me:pw@example.com/", "me:pw@example.com", "me:p/w@example.com/a", "go to me:pw@example.com", "한".repeat(230)].map((typed) => searchTyped(typed, true))).toEqual(Array(10).fill(null));
});
