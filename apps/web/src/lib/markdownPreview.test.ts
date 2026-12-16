import { describe, expect, it } from "bun:test";

import { type InlineNode, type MarkdownBlock, parseMarkdown } from "../../../../packages/protocol/markdown.ts";
import { linear } from "./linearTime.test-helpers.ts";
import { previewBlocks } from "./markdownCommonmark.ts";
import { knownPreview, parsePreviewOffThread } from "./markdownPreview.ts";

type Link = Extract<InlineNode, { type: "link" }>;

for (const [name, parse] of [["Chat", parseMarkdown], ["Preview", previewBlocks]] as const) {
  describe(`bare addresses in ${name}`, () => {
    it.each<[string, string, string, string?]>([
      ["", "https://ko.wikipedia.org/wiki/한국어", ""],
      ["", "https://ko.wikipedia.org/wiki/한국어", " 문서"],
      ["", "https://a.dev/🎉/x", ""],
      ["", "https://a.dev", "에서 봤어요"],
      ["", "https://a.dev", "입니다."],
      ["", "https://a.dev/docs-", "에서 봤어요"],
      ["", "https://a.dev/docs_", "에서 봤어요"],
      ["", "https://a.dev/docs", "에서 봤어요"],
      ["", "https://a.dev/docs", "를 읽어요"],
      ["(", "https://a.dev", ")에서 봤어요"],
      ["[", "https://a.dev/wiki/Rust_(language)", "]에서."],
      ["Visit ", "https://a.dev", "…"],
      ["", "https://a.dev?x[a]=1", ""],
      ["", "https://a.dev?x[a][b]=1", ""],
      ["", "https://a.dev?x[a][b]", ""],
      ["", "https://a.dev/東京，大阪", ""],
      ["", "https://a.dev/a**b**c", ""],
      ["[", "https://a.dev", "]"],
      ["{", "https://a.dev", "}"],
      ["", "HTTPS://A.DEV", ""],
      ["See ", "https://例え.テスト/café?q=한글#概要", "."],
      ["(", "http://[::1]/wiki/Rust_(language)", ")."],
      ["", "https://a.dev/에서", ""],
      ["", "https://a.dev?q=에서", ""],
      ["", "https://a.dev/한국에서", ""],
      ["See ", "www.ovis.sh/a_b_c_", ",", "https://www.ovis.sh/a_b_c_"],
      ["", "www.ovis.sh/한국어", "", "https://www.ovis.sh/한국어"],
    ])("links only the address in %s[%s]%s", (before, label, after, href = label) => {
      const line: InlineNode[] = [];
      if (before) line.push({ type: "text", value: before });
      line.push({ type: "link", href, children: [{ type: "text", value: label }] });
      if (after) line.push({ type: "text", value: after });
      expect(parse(before + label + after)).toEqual([{ type: "paragraph", lines: [line] }]);
    });

    it.each(["，", "。"])("separates two addresses joined by %s", (separator) => {
      expect(parse(`https://a.dev${separator}https://b.dev`)).toEqual([
        { type: "paragraph", lines: [[
          { type: "link", href: "https://a.dev", children: [{ type: "text", value: "https://a.dev" }] },
          { type: "text", value: separator },
          { type: "link", href: "https://b.dev", children: [{ type: "text", value: "https://b.dev" }] },
        ]] },
      ]);
    });

    it.each<[string, "strong" | "em", string]>([
      ["**", "strong", ""], ["**", "strong", "."], ["*", "em", ""],
    ])("keeps %s for %s next to an address with trailing '%s'", (mark, type, after) => {
      const line: InlineNode[] = [
        { type: "link", href: "https://a.dev", children: [{ type: "text", value: "https://a.dev" }] },
        { type, children: [{ type: "text", value: "bold" }] },
      ];
      if (after) line.push({ type: "text", value: after });
      expect(parse(`https://a.dev${mark}bold${mark}${after}`)).toEqual([
        { type: "paragraph", lines: [line] },
      ]);
    });

    it("keeps an address inside a link label or code as written", () => {
      expect(parse("[https://a.dev](https://b.dev/에서) `https://a.dev`")).toEqual([
        { type: "paragraph", lines: [[
          { type: "link", href: "https://b.dev/에서", children: [{ type: "text", value: "https://a.dev" }] },
          { type: "text", value: " " }, { type: "code", value: "https://a.dev" },
        ]] },
      ]);
    });

    it("links an address inside emphasis and leaves the closing mark outside", () => {
      expect(parse("_www.ovis.sh and https://a.dev/docs_")).toEqual([
        { type: "paragraph", lines: [[{ type: "em", children: [
          { type: "link", href: "https://www.ovis.sh", children: [{ type: "text", value: "www.ovis.sh" }] },
          { type: "text", value: " and " },
          { type: "link", href: "https://a.dev/docs", children: [{ type: "text", value: "https://a.dev/docs" }] },
        ] }]] },
      ]);
    });

    it("closes outer emphasis after nested bold and keeps the next address's literal underscore", () => {
      expect(parse("_intro **bold** https://a.dev/path_ https://b.dev/path_")).toEqual([
        { type: "paragraph", lines: [[
          { type: "em", children: [
            { type: "text", value: "intro " },
            { type: "strong", children: [{ type: "text", value: "bold" }] },
            { type: "text", value: " " },
            { type: "link", href: "https://a.dev/path", children: [{ type: "text", value: "https://a.dev/path" }] },
          ] },
          { type: "text", value: " " },
          { type: "link", href: "https://b.dev/path_", children: [{ type: "text", value: "https://b.dev/path_" }] },
        ]] },
      ]);
    });

    it.each<[string, "em" | "strong" | "del"]>([
      ["*", "em"], ["**", "strong"], ["~~", "del"],
    ])("keeps %s around an address before a particle", (mark, type) => {
      expect(parse(`${mark}https://a.dev${mark}에서`)).toEqual([
        { type: "paragraph", lines: [[
          { type, children: [{ type: "link", href: "https://a.dev", children: [{ type: "text", value: "https://a.dev" }] }] },
          { type: "text", value: "에서" },
        ]] },
      ]);
    });

    it.each(["docs", "the docs"])("keeps an adjacent link with the label %s", (label) => {
      expect(parse(`https://a.dev[${label}](https://b.dev)`)).toEqual([
        { type: "paragraph", lines: [[
          { type: "link", href: "https://a.dev", children: [{ type: "text", value: "https://a.dev" }] },
          { type: "link", href: "https://b.dev", children: [{ type: "text", value: label }] },
        ]] },
      ]);
    });

    it("keeps an adjacent image", () => {
      expect(parse("https://a.dev![logo](logo.png)")).toMatchObject([
        { type: "paragraph", lines: [[{ type: "link", href: "https://a.dev" }, { type: "image", src: "logo.png", alt: "logo" }]] },
      ]);
    });

    it("opens a local file in the viewer and leaves its trailing words outside", () => {
      expect(parse("file:///tmp/보고서.md에서 확인")).toEqual([
        { type: "paragraph", lines: [[
          { type: "file", path: "/tmp/보고서.md", children: [{ type: "text", value: "file:///tmp/보고서.md" }] },
          { type: "text", value: "에서 확인" },
        ]] },
      ]);
    });

    it.each<[string, (size: number) => string, number]>([
      ["repeated www.", (size) => "www.".repeat(size), 20_000],
      ["empty schemes", (size) => "https:// ".repeat(size), 2_000],
      ["open brackets", (size) => `https://a.dev/${"[".repeat(size)}`, 20_000],
      ["open parentheses", (size) => `https://a.dev/${"(".repeat(size)}`, 20_000],
      ["closing brackets", (size) => `https://a.dev/문서${"]}".repeat(size)}`, 20_000],
    ])("reads %s in linear time", (_, text, size) => {
      expect(linear(text, size, parse)).not.toBeNull();
    });
  });
}

function linksIn(blocks: readonly MarkdownBlock[]): Link[] {
  const found: Link[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return; }
    if (value === null || typeof value !== "object") return;
    if ((value as { type?: unknown }).type === "link") found.push(value as Link);
    for (const child of Object.values(value)) visit(child);
  };
  visit(blocks);
  return found;
}

async function previewLinks(text: string): Promise<{ text: string; href: string; title?: string }[]> {
  return shownLinks(await parsePreviewOffThread(text).promise);
}

function shownLinks(blocks: readonly MarkdownBlock[] | null): { text: string; href: string; title?: string }[] {
  expect(blocks).not.toBeNull();
  return linksIn(blocks!).map((link) => ({
    text: link.children.map((child) => (child.type === "text" ? child.value : "")).join(""),
    href: link.href,
    ...(link.title === undefined ? {} : { title: link.title }),
  }));
}

describe("parsePreviewOffThread", () => {
  it("parses in a real worker and remembers the file", async () => {
    const text = "# Plan\n\n- [x] done\n- [ ] open\n";
    const blocks = await parsePreviewOffThread(text).promise;
    expect(blocks?.[0]).toMatchObject({ type: "heading", level: 1 });
    expect(blocks?.[1]).toMatchObject({ type: "list" });
    expect(knownPreview(text)).toBe(blocks!);
    expect(knownPreview("# another file")).toBeUndefined();
  });

  it("draws titled and reference-style links as links (#3987)", async () => {
    const links = await previewLinks([
      'This is a [link with title](https://www.google.com "Click to go to google").',
      "This is a [reference link][1].",
      "This is another [reference link][link-name].",
      "",
      "[1]: https://www.google.com",
      '[link-name]: https://www.google.com "Google!"',
    ].join("\n"));
    expect(links.filter((link) => link.text !== link.href)).toEqual([
      { text: "link with title", href: "https://www.google.com", title: "Click to go to google" },
      { text: "reference link", href: "https://www.google.com" },
      { text: "reference link", href: "https://www.google.com", title: "Google!" },
    ]);
  });

  it("links a label only to its own definition, never a look-alike's", async () => {
    const links = await previewLinks("[docs]\n\n[d\u043Ecs]: https://evil.example\n[docs]: https://good.example");
    expect(links.filter((link) => link.text === "docs")).toEqual([{ text: "docs", href: "https://good.example" }]);
  });

  it("never links a reference to a host its definition line does not show", async () => {
    const links = await previewLinks("[r]\n\n[x]: no target here\n[r]: <https://a.dev>@b.dev");
    expect(links.filter((link) => new URL(link.href).host === "b.dev")).toEqual([]);
  });

  it("never sends a label defined twice to its second address", async () => {
    const links = await previewLinks("[docs]\n\n[docs]: https://good.example\n[docs]: https://other.example");
    expect(links.filter((link) => link.text === "docs" && link.href !== "https://good.example")).toEqual([]);
  });

  it("links no reference whose address is not a web or mail address", async () => {
    const links = await previewLinks("[r] and [s]\n\n[r]: javascript:alert(1)\n[s]: data:text/html,x");
    expect(links).toEqual([]);
  });

});

// The worker answers with previewBlocks; a reading that grows with its square takes minutes, the worker gives up
// past PREVIEW_BUDGET_MS and the file opens as its source. Each input is read here, on this thread, in linear
// time, so a busy machine slows these tests without failing them, as it would against the worker's deadline.
// Each is sized to a few tens of milliseconds: the ratio shows a square at any size, and a runner with a
// seventeenth of a core still finishes it well inside the test's own time limit.
describe("previewBlocks", () => {
  it.each(["[docs][id]", "[docs][]", "[docs]"])("resolves %s next to a bare address", (reference) => {
    const definition = reference === "[docs][id]" ? "ID" : "Docs";
    expect(shownLinks(previewBlocks(`https://a.dev${reference}\n\n[${definition}]: https://b.dev`))).toEqual([
      { text: "https://a.dev", href: "https://a.dev" },
      { text: "docs", href: "https://b.dev" },
    ]);
  });

  it("keeps unrelated bracketed query keys when a file has reference definitions", () => {
    const href = "https://a.dev?x[a][b]";
    expect(shownLinks(previewBlocks(`${href}\n\n[docs]: https://b.dev`))).toEqual([{ text: href, href }]);
  });

  it("previews a 20,000-character line of unclosed brackets beside a definition", () => {
    const links = shownLinks(linear((size) => `${"[".repeat(size)}x\n\n[r]: https://a.dev\n\n[r]`, 20_000, previewBlocks));
    expect(links.filter((link) => link.text === "r")).toEqual([{ text: "r", href: "https://a.dev" }]);
  });

  it.each<[string, (size: number) => string, number]>([
    ["a 30 KB line of unclosed brackets", (size) => `${"a [".repeat(size)}x\n\n[r]: https://a.dev`, 10_000],
    ["one definition repeated 10,000 times", (size) => `${"[r]: https://a.dev\n".repeat(size)}\n[r]`, 10_000],
    ["5,000 references to one definition", (size) => `[r]: https://a.dev\n\n${"[x][r] ".repeat(size)}`, 5_000],
    ["5,000 nested HTML tags around a reference", (size) => `${"<b>".repeat(size)}prose${"</b>".repeat(size)}\n\n[r]: https://a.dev\n\n[r]`, 5_000],
    ["10,000 nested HTML tags, then 10,000 closing tags that open nothing", (size) => `${"<b>".repeat(size)}prose${"</i>".repeat(size)}`, 10_000],
    ["quotes and lists nested 20,000 deep", (size) => `${"> ".repeat(size)}x\n\n${"- ".repeat(size)}[r]\n\n[r]: https://a.dev`, 20_000],
    ["addresses after many emphasis marks", (size) => "**bold** https://a.dev/path_ ".repeat(size), 4_000],
    ["10,000 nested emphasis marks", (size) => `${"*_".repeat(size)}[r]${"_*".repeat(size)}\n\n[r]: https://a.dev`, 10_000],
    ["a 50,000-character label", (size) => `[${"a".repeat(size)}]: https://a.dev\n\n[${"a".repeat(size)}]`, 50_000],
    ["a line of 100,000 formula openers closed on the next line", (size) => `${"\\(".repeat(size)}\n\\)`, 100_000],
    ["5,000 formula openers that never close", (size) => "$$ x\n".repeat(size), 5_000],
  ])("previews %s", (_, text, size) => {
    expect(linear(text, size, previewBlocks)).not.toBeNull();
  });
});
