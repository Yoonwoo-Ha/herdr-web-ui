import { afterAll, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { createElement } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { PcView } from "../pc.ts";

// a page without a browser, for as long as this file runs
const page = new Window({ url: "http://pc/" }), stands: Record<string, unknown> = { window: page, document: page.document, localStorage: page.localStorage, matchMedia: page.matchMedia.bind(page), addEventListener: page.addEventListener.bind(page), innerWidth: page.innerWidth, history: page.history, DOMParser: page.DOMParser, Node: page.Node, Element: page.Element };
const had = Object.keys(stands).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
afterAll(async () => {
  // what the client does a moment after it has begun, and React, still need the page
  for (let turns = 0; turns < 10; turns++) await new Promise((done) => setImmediate(done));
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
});
const { createRoot } = await import("react-dom/client"), { flushSync } = await import("react-dom"), { Html, Markdown } = await import("../chat/markdown.tsx"), { Reaches } = await import("../chat/reaches.tsx"), { withHtml } = await import("./html.tsx");

/** Where the links of a document lead that is read as a page, as a README is. */
function leads(text: string): (string | null)[] {
  const box = page.document.createElement("div"), root = createRoot(box as unknown as Element);
  try {
    flushSync(() => { root.render(createElement(Reaches, { pc: { address: "", watch: false, connection: "live" } as unknown as PcView, pane: { id: "p" } as Pane, children: createElement(Html.Provider, { value: withHtml }, createElement(Markdown, { text })) })); });
    return [...box.querySelectorAll("a")].map((link) => link.getAttribute("href"));
  } finally { flushSync(() => { root.unmount(); }); }
}

it("leads from a tag of HTML in a document to where a link of Markdown with the same address leads, also from a page without https:// (commit e0217f06ca)", () => {
  const word = fc.stringMatching(/^[a-z][a-z\d]{0,6}$/), site = fc.tuple(word, fc.constantFrom("com", "dev", "io", "co.kr")).map((parts) => parts.join("."));
  const address = fc.oneof(site.map((name) => `www.${name}`), fc.tuple(site, word).map(([name, path]) => `${name}/${path}`), fc.tuple(site, word).map(([name, path]) => `https://${name}/${path}?a=1`), fc.tuple(fc.constantFrom("localhost:3000", "127.0.0.1:5173", "10.0.0.2:80"), fc.constantFrom("", "/docs", "/#so")).map((parts) => parts.join("")), fc.tuple(fc.constantFrom("", "docs/", "./", "/home/me/"), word).map(([folder, name]) => `${folder}${name}.md`));
  const tag = fc.constantFrom('<a href="X">there</a>', '<p align="center"><a href="X">there</a></p>', 'Go <a href="X">there</a> now', '<div>\n\n<a href="X"><b>there</b></a>\n\n</div>', '| a |\n|---|\n| <a href="X">there</a> |', '<video src="X"></video>');
  fc.assert(fc.property(address, tag, (address, tag) => {
    expect(leads(tag.replace("X", address))).toEqual(leads(`[there](${address})`));
  }), { numRuns: 100, examples: [["www.a.dev", '<p align="center"><a href="X">there</a></p>'], ["localhost:3000", '<p align="center"><a href="X">there</a></p>'], ["localhost:3000", 'Go <a href="X">there</a> now']] });
});
