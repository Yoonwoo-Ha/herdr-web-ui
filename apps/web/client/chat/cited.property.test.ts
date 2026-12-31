import { afterAll, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { createElement } from "react";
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
const { createRoot } = await import("react-dom/client"), { flushSync } = await import("react-dom"), { placed } = await import("../box/files.ts"), { Markdown } = await import("./markdown.tsx"), { Reaches } = await import("./reaches.tsx");

/** What a chat shows of an answer, and where each link in it leads: the words of it, and the file that its box opens, or the address elsewhere. */
function drawn(text: string): { text: string; links: { words: string; to: string }[] } {
  const box = page.document.createElement("div"), root = createRoot(box as unknown as Element);
  try {
    flushSync(() => { root.render(createElement(Reaches, { pc: { address: "", watch: false, connection: "live" } as unknown as PcView, pane: { id: "p" } as Pane, children: createElement(Markdown, { text }) })); });
    return { text: box.textContent, links: [...box.querySelectorAll("a")].map((link) => {
      const [, file] = /\/file\/([^;]*)/.exec(link.getAttribute("href")!) ?? [];
      return { words: (link.querySelector(".name") ?? link).textContent, to: file === undefined ? link.getAttribute("href")! : placed(decodeURIComponent(file)).path };
    }) };
  } finally { flushSync(() => { root.unmount(); }); }
}

/** Names as people and programs give them: with blanks, signs that Markdown, HTML or an address reads, and such as a line of JSON writes otherwise. At its end may stand what is a line of a file elsewhere. */
const name = fc.tuple(fc.array(fc.constantFrom("report", "My", " ", "보고서", ".pdf", "'", "\"", "}", "{", "%20", "%", "#2", "&", "&amp;", "&lt;b", "&#38;", "(1)", "[x]", "[Image #1]", "_", "__", "*", "~", "$", "`", "<b>", ":", "😀", "é"), { minLength: 1, maxLength: 5 }), fc.constantFrom("x", "x", "x.pdf", "x:12", "x:3-9", "x#L12", "&amp;", "@a.ts"))
  .map(([parts, end]) => `${parts.join("")}${end}`);
const path = fc.tuple(fc.constantFrom("/", "/tmp/", "/Users/u/My Documents/", "C:\\Users\\u\\", "D:/work/"), fc.array(name, { maxLength: 2 }), name).map(([root, folders, last]) => ({ path: `${root}${folders.map((one) => one + (root.includes("\\") ? "\\" : "/")).join("")}${last}`, name: last }));
/** JSON has more than one way to write a sign. */
const written = (text: string, plain: boolean): string => plain ? JSON.stringify(text) : `"${Array.from(text, (sign) => sign === "/" ? "\\/" : /^[a-z ]$/.test(sign) ? sign : sign.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")).join("")}"`;
const more = fc.array(fc.constantFrom('page_number="4"', 'line_range_start="12"', 'note=""'), { maxLength: 2 }).map((all) => [...new Set(all)]);
const cite = (parts: readonly string[], blank = " ", end = ""): string => `:codex-file-citation{${parts.join(blank)}${end}}`;
/** Where in an answer it may stand. In a table a `|` parts what stands there. */
const PLACES = ["X", "The report is ready: X", "See X.", "보고서는 X에 있습니다", "- one\n- X, and more", "> X", "# X", "| a | b |\n| - | - |\n| X | c |", "First X\nand then", "1. **Done**: X"] as const, place = fc.constantFrom(...PLACES);

it("a file of this PC that Codex cites is a link to it by its name, wherever that stands, however it is written and whatever its name has the look of (#2612, #8892)", () => {
  fc.assert(fc.property(path, fc.constantFrom("source", "output"), more, fc.boolean(), fc.boolean(), fc.constantFrom(" ", "  ", "\t"), fc.constantFrom("", " "), place, ({ path, name }, purpose, others, last, plain, blank, end, at) => {
    const parts = [`path=${written(path, plain)}`, ...others, `purpose="${purpose}"`], text = at.replace("X", () => cite(last ? parts.toReversed() : parts, blank, end));
    // one that lies in no folder has the slash before its name, as any other
    expect(drawn(text).links).toEqual([{ words: path === `/${name}` ? path : name, to: path }]);
  }), { examples: [
    [{ path: "/tmp/My report.pdf", name: "My report.pdf" }, "output", [], false, true, " ", "", "The report is ready: X"], [{ path: "C:\\Users\\u\\My Docs\\report.docx", name: "report.docx" }, "source", ['page_number="4"'], true, true, " ", "", "See X."],
    [{ path: "/tmp/a}b%20#2.pdf", name: "a}b%20#2.pdf" }, "output", [], false, true, " ", "", "X"],
    [{ path: "/tmp/receipt:12", name: "receipt:12" }, "output", [], false, true, " ", "", "X"], [{ path: "/tmp/a&amp; b.md", name: "a&amp; b.md" }, "output", [], false, true, " ", "", "X"],
  ] });
});

it("two files of one name that Codex cites are told apart by their folders, and one is its name alone in the words of another link (#8892)", () => {
  const files = ["/srv/shop/report.md", "/srv/till/report.md"], one = (path: string): string => cite([`path="${path}"`, 'purpose="output"']);
  expect(drawn(files.map(one).join(" and ")).links).toEqual([{ words: "shop/report.md", to: files[0]! }, { words: "till/report.md", to: files[1]! }]);
  expect(drawn(`[Read ${one("/tmp/a&amp; b.md")}](https://example.com/)`).links).toEqual([{ words: "Read a&amp; b.md", to: "https://example.com/" }]);
});

it("what names no file of this PC so, is not whole or stands in code stays as it was written (#2612)", () => {
  const file = 'path="/tmp/report.pdf"', out = 'purpose="output"', all = cite([file, out]), bare = (text: string): string => text.replace(/[\\`]/g, "");
  const none = [
    all.slice(0, -1), `:codex-file-citation{${file}`, ":codex-file-citation{}", cite([file]), cite([out]), cite([file, file, out]), cite([file, out, 'mode="live"']), cite([file, 'purpose="other"']), cite([file, out, "broken"]),
    ...['"report.pdf"', '"~/report.pdf"', '"/tmp/out/"', '""', '"/tmp/\\q.pdf"'].map((path) => cite([`path=${path}`, out])),
    // to look at a path of a network, however it is written, a PC with Windows would call that network
    ...["//server/share/a.txt", "\\\\server\\share\\a.txt", "/\\server/a.txt", "/tmp/a\u007fb", "/tmp/a\nb"].flatMap((path) => [true, false].map((plain) => cite([`path=${written(path, plain)}`, out]))),
    ...["`X`", "``X``"].map((code) => code.replace("X", () => all)),
  ];
  const places = [...PLACES.map((at) => none.map((one) => [at, one] as const)).flat(), ...["```text\nX\n```", "~~~\nX\n~~~", "> ```\n> X\n> ```", "- a\n\n  ```\n  X\n  ```", "    X"].map((code) => [code, all] as const)];
  // Markdown's own signs aside, all of it is there to read
  for (const [at, one] of places) expect([at, one, bare(drawn(at.replace("X", () => one)).text).includes(bare(one))]).toEqual([at, one, true]);
  // but an address in one is what it is anywhere
  expect(drawn(cite(['path="https://example.com/x.pdf"', out])).links.map(({ to }) => to)).toEqual([expect.stringMatching(/^https:\/\/example\.com\/x\.pdf/)]);
});
