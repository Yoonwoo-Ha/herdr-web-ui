import { afterAll, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { createElement } from "react";
import type { Tokens } from "marked";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { PcView } from "../pc.ts";

// a page without a browser, for as long as this file runs
const page = new Window({ url: "http://pc/" }), stands: Record<string, unknown> = { window: page, document: page.document, localStorage: page.localStorage, matchMedia: page.matchMedia.bind(page), addEventListener: page.addEventListener.bind(page), innerWidth: page.innerWidth, history: page.history, location: page.location };
const had = Object.keys(stands).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
afterAll(async () => {
  // what the client does a moment after it has begun, and React, still need the page
  for (let turns = 0; turns < 10; turns++) await new Promise((done) => setImmediate(done));
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
});
const { createRoot } = await import("react-dom/client"), { flushSync } = await import("react-dom"), { placed } = await import("../box/files.ts"), { tokensOf } = await import("./lexer.ts"), { Markdown } = await import("./markdown.tsx"), { Reaches } = await import("./reaches.tsx");

/** What a chat shows of an answer, and where each link in it leads: to the file that its box opens and the line there, or to the address elsewhere. */
function drawn(text: string): { text: string; links: { words: string; to: string; line: number | null }[] } {
  const box = page.document.createElement("div"), root = createRoot(box as unknown as Element);
  try {
    flushSync(() => { root.render(createElement(Reaches, { pc: { address: "", watch: false, connection: "live" } as unknown as PcView, pane: { id: "p" } as Pane, children: createElement(Markdown, { text }) })); });
    return { text: box.textContent, links: [...box.querySelectorAll("a")].map((link) => {
      const [, file] = /\/file\/([^;]*)/.exec(link.getAttribute("href")!) ?? [], at = file === undefined ? { path: link.getAttribute("href")!, line: null } : placed(decodeURIComponent(file));
      return { words: (link.querySelector(".name") ?? link).textContent, to: at.path, line: at.line };
    }) };
  } finally { flushSync(() => { root.unmount(); }); }
}

const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é", "😀"), minLength: 1, maxLength: 12 }), line = fc.option(fc.integer({ min: 1, max: 999 }));

it("opens the file whose path stands between < and > in a link, with all the blanks and brackets in it, at its line (#5057)", () => {
  const part = fc.array(fc.constantFrom("My", "Report", "보고서", "é", "😀", " ", "  ", "(", ")", "(1)", "[x]", "'", "-"), { maxLength: 5 }).chain((some) => word.map((last) => `${some.join("")}${last}`));
  fc.assert(fc.property(word, fc.array(part, { minLength: 1, maxLength: 3 }), line, (words, parts, line) => {
    const path = `/${parts.join("/")}.md`;
    expect(drawn(`See [${words}](<${path}${line === null ? "" : `:${line}`}>).`).links).toEqual([{ words, to: path, line }]);
  }), { examples: [["it", ["abs", "path", "My Project", "My Report"], 3], ["a", ["b (c)", "c"], null]] });
});

it("keeps the title of a link apart from its address and its words, whichever signs it stands between (#3998)", () => {
  const signs = fc.constantFrom(['"', '"'] as const, ["'", "'"] as const, ["(", ")"] as const), blank = fc.constantFrom("\t", " ", "  ", "\n"), title = fc.tuple(word, fc.constantFrom("", " ] detail", " [", " | b", " *c*", " https://a.dev/b", " `d`")).map((parts) => `Part ${parts.join("")}`);
  const address = fc.oneof(fc.integer({ min: 1, max: 999 }).map((n) => `https://example.com/file-${n}`), word.map((name) => `/docs/${name}.md`), word.map((name) => `</my docs/${name}.md>`));
  fc.assert(fc.property(word, address, blank, signs, title, (words, address, blank, [open, close], title) => {
    const text = `[${words}](${address}${blank}${open}${title}${close})`, [token] = (tokensOf(text)[0] as Tokens.Paragraph).tokens as [Tokens.Link], to = address.replace(/^<|>$/g, "");
    expect({ href: token.href, title: token.title, text: token.text }).toEqual({ href: to, title, text: words });
    expect(drawn(text)).toEqual({ text: words, links: [{ words, to, line: null }] });
  }), { examples: [["a", "https://example.com/file-1", "\t", ['"', '"'], "Part a ] detail"]] });
});

it("reads the % signs in the path of a link once, and keeps its line (#2750)", () => {
  const name = fc.string({ unit: fc.constantFrom("A", "한", "字", "é", "👩‍💻", "#", "%", " "), minLength: 1, maxLength: 10 }), at = fc.constantFrom((n: number) => `#L${n}`, (n: number) => `:${n}`), before = fc.constantFrom("", "file://", "file://localhost");
  fc.assert(fc.property(before, name, name, fc.integer({ min: 1, max: 500 }), at, (before, folder, stem, line, at) => {
    const file = `${stem} %20.md`;
    expect(drawn(`[so](${before}/docs/${encodeURIComponent(folder)}/${encodeURIComponent(file)}${at(line)})`).links).toEqual([{ words: "so", to: `/docs/${folder}/${file}`, line }]);
  }), { examples: [["", "ovis test", "사진", 1, (n) => `#L${n}`]] });
  // a percent sign that stands for itself
  expect(drawn("[so](/tmp/100%.png)").links).toEqual([{ words: "so", to: "/tmp/100%.png", line: null }]);
});
