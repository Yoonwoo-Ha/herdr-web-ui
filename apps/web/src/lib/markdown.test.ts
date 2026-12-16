import { describe, expect, it, spyOn } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadKatex, Markdown, ParsedMarkdown } from "../components/Markdown.tsx";
import { FILE_LINK_COUNT, FILE_LINK_LIMIT, linkFilePaths } from "../components/FilePathLink.tsx";
import { HighlightedCode } from "../components/HighlightedCode.tsx";
import { linear } from "./linearTime.test-helpers.ts";
import { OpenFileContext } from "./filePaths.ts";
import { parsePreviewMarkdown } from "./markdownCommonmark.ts";
import { SettingsProvider } from "./settings.ts";
import { tableCellBreaks, FOLD_CODE_AFTER_LINES, FOLD_OUTPUT_CHARS, FOLDED_CODE_LINES, foldCode, foldToolOutput, healStreamingMarkdown, inlineMarks, isTableSeparator, mathNestsTooDeep, parseInline, parseMarkdown, shownText, trimUrl, type InlineNode, type ListBlock, type MarkdownBlock } from "../../../../packages/protocol/markdown.ts";
import { markdownFileTarget, safeMarkdownHref } from "../../../../packages/protocol/markdownLinks.ts";

describe("parseMarkdown", () => {
  it("reads ATX heading markers in chat without showing closing hashes", () => {
    const blocks = parseMarkdown("Intro\n  ## Release ###  \n### C#\n#\n#### ####\n#word");
    expect(blocks).toEqual([
      { type: "paragraph", lines: [[{ type: "text", value: "Intro" }]] },
      { type: "heading", level: 2, content: [{ type: "text", value: "Release" }] },
      { type: "heading", level: 3, content: [{ type: "text", value: "C#" }] },
      { type: "heading", level: 1, content: [] },
      { type: "heading", level: 4, content: [] },
      { type: "paragraph", lines: [[{ type: "text", value: "#word" }]] },
    ]);
  });

  it("renders inline and display math while leaving fenced code untouched", async () => {
    await loadKatex();
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    try {
      const html = renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(Markdown, { children: "\\(x_i\\)\n\n\\[\\mathrm{ECA@}k=\\frac{1}{N}\\sum_i\\mathbf{1}[\\text{예측}_i=\\text{정답}_i]\\]" }) }));
      expect(html).toContain("katex-display");
      expect(html).toContain("katex-html");
      expect(html).not.toContain("katex-error");
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });
  it("draws Korean, Japanese or Chinese text written straight into an expression", async () => {
    await loadKatex();
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    try {
      const html = renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(Markdown, { children: "\\(가 + 1\\) and \\(日本 = x\\)" }) }));
      expect(html.match(/class="katex"/g)?.length).toBe(2);
      expect(html).not.toContain("\\(가");
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });
  it("parses level one through three headings", () => {
    expect(parseMarkdown("# One\n## Two\n### Three").map((block) => block.type === "heading" ? block.level : null)).toEqual([1, 2, 3]);
  });

  it("keeps a heading after a nested list inside the same ordered item", () => {
    expect(parseMarkdown("1. first\n   - sub\n   ## Nested\n1. second")).toEqual([{
      type: "list", ordered: true, items: [
        { content: [{ type: "text", value: "first" }], blocks: [
          { type: "list", ordered: false, items: [{ content: [{ type: "text", value: "sub" }] }] },
          { type: "heading", level: 2, content: [{ type: "text", value: "Nested" }] },
        ] },
        { content: [{ type: "text", value: "second" }] },
      ],
    }]);
  });

  it("reads heading indentation relative to the current item's marker", () => {
    const blocks = parseMarkdown("9. first\n10. second\n    ### Inner ###\n   ## Outside");
    expect(blocks).toMatchObject([
      { type: "list", items: [{}, { blocks: [{ type: "heading", level: 3, content: [{ value: "Inner" }] }] }] },
      { type: "heading", level: 2, content: [{ value: "Outside" }] },
    ]);
  });

  it("parses unordered, ordered, and one-level nested lists", () => {
    const blocks = parseMarkdown("- first\n  - nested\n- second\n\n1. one\n2. two");
    expect(blocks[0]).toMatchObject({
      type: "list",
      ordered: false,
      items: [{ blocks: [{ type: "list", ordered: false, items: [{ content: [{ type: "text", value: "nested" }] }] }] }, {}],
    });
    expect(blocks[1]).toMatchObject({ type: "list", ordered: true, items: [{}, {}] });
  });

  it("keeps fenced code and its language", () => {
    expect(parseMarkdown("```ts\nconst x = 1;\n```")).toEqual([{ type: "code", language: "ts", value: "const x = 1;" }]);
    expect(parseMarkdown('```ts title="x.ts"\nconst x = 1;\n```')).toEqual([{ type: "code", language: 'ts title="x.ts"', value: "const x = 1;" }]);
    const nested = parseMarkdown('- item\n    ```ts title="x.ts"\n    const x = 1;\n    ```');
    expect(nested[0]).toMatchObject({ type: "list", items: [{ blocks: [{ type: "code", language: 'ts title="x.ts"', value: "const x = 1;" }] }] });
  });

  it("recognizes display math without parsing its contents as markdown", () => {
    const formula = "\\[\n\\mathrm{ECA@}k = \\frac{1}{N}\\sum_i \\mathbf{1}[\\text{예측}_i=\\text{정답}_i]\\,\\prod_j\\mathbf{1}[|F_i\\cap I_{ij}|\\ge k]\n\\]";
    expect(parseMarkdown(formula)).toEqual([{ type: "math", value: formula.slice(3, -3) }]);
    expect(parseMarkdown("before\n\\[x^2\\]\nafter").map((block) => block.type)).toEqual(["paragraph", "math", "paragraph"]);
    expect(parseMarkdown("```tex\n\\[x\\]\n```")).toEqual([{ type: "code", language: "tex", value: "\\[x\\]" }]);
    expect(parseMarkdown("\\[unfinished")).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "\\[unfinished" }]] }]);
  });

  it("recognizes $$ display math and a math fence", () => {
    expect(parseMarkdown("$$\n\\int_0^1 x\\,dx\n$$")).toEqual([{ type: "math", value: "\\int_0^1 x\\,dx", dollar: true }]);
    expect(parseMarkdown("before\n$$x^2$$\nafter").map((block) => block.type)).toEqual(["paragraph", "math", "paragraph"]);
    expect(parseMarkdown("$$unfinished\n\n# Still a heading").map((block) => block.type)).toEqual(["paragraph", "heading"]);
    expect(parseMarkdown("$$ a\n$$ b\n```\ncode\n```\n$$ c $$").map((block) => block.type)).toEqual(["paragraph", "paragraph", "code", "math"]);
    expect(parseMarkdown("$$oops\n\n# Heading\n\n$$x^2$$").map((block) => block.type)).toEqual(["paragraph", "heading", "math"]);
    expect(parseMarkdown("\\[oops\n\n# Heading\n\n\\[x^2\\]").map((block) => block.type)).toEqual(["paragraph", "heading", "math"]);
    expect(parseMarkdown("$$ is the shell PID.\n\nLater:\n\n$$\na^2+b^2\n$$").map((block) => block.type)).toEqual(["paragraph", "paragraph", "math"]);
    expect(parseMarkdown("\\[oops\n\n# Heading\n\n\\[\nx\n\\]").map((block) => block.type)).toEqual(["paragraph", "heading", "math"]);
    expect(parseMarkdown("$$oops\n\\[\nx\n\\]\n$$").map((block) => block.type)).toEqual(["paragraph", "math", "paragraph"]);
    expect(parseMarkdown("\\[oops\n$$\nx\n$$\n\\]").map((block) => block.type)).toEqual(["paragraph", "math", "paragraph"]);
    expect(parseMarkdown("$$E=mc^2$$ where E is energy\n\n## Units\n\n- joules\n\n$$\nE\n$$").map((block) => block.type)).toEqual(["paragraph", "heading", "list", "math"]);
    expect(parseMarkdown("```math\nx^2\n```")).toEqual([{ type: "code", language: "math", value: "x^2" }]);
  });

  it("draws $…$, $$…$$ and a math fence with KaTeX, and leaves prices as text", async () => {
    await loadKatex();
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    try {
      const draw = (source: string): string => renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(Markdown, { children: source }) }));
      expect(draw("$x^2$ costs $5 and $10")).toMatch(/^(?:(?!katex).)*class="katex"(?:(?!class="katex").)*\$5 and \$10/s);
      expect(draw("$$\na \\unknowncommand\nb\n$$")).toMatch(/<span class="markdown-math-source(?:\s[^"]*)?">\$\$\na \\unknowncommand\nb\n\$\$<\/span>/);
      expect(draw("$$\\unknowncommand$$")).toMatch(/<span class="markdown-math-source(?:\s[^"]*)?">\$\$\\unknowncommand\$\$<\/span>/);
      expect(draw("$$\n\\unknowncommand\n$$")).toMatch(/<span class="markdown-math-source(?:\s[^"]*)?">\$\$\n\\unknowncommand\n\$\$<\/span>/);
      expect(draw("```math\n\\unknowncommand\n```")).toContain("<pre");
      for (const source of ["$$\nx^2\n$$", "```math\nx^2\n```"]) {
        const html = draw(source);
        expect(html).toContain("katex-display");
        expect(html).not.toContain("<pre");
      }
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });

  it("keeps later markdown and code intact after an unclosed display formula", () => {
    for (const code of ["raw code", "\\]"]) {
      expect(parseMarkdown(`\\[unfinished\n\n# Still a heading\n\n\`\`\`tex\n${code}\n\`\`\`\n\n- still a list`).map((block) => block.type)).toEqual([
        "paragraph", "heading", "code", "list",
      ]);
    }
  });

  it("parses a GFM table", () => {
    const [table] = parseMarkdown("| Name | Value |\n| --- | --- |\n| a | b |");
    expect(table).toMatchObject({ type: "table", header: [[{ value: "Name" }], [{ value: "Value" }]], rows: [[[{ value: "a" }], [{ value: "b" }]]] });
  });

  it("splits on a pipe after an even run of backslashes", () => {
    for (const count of [1, 2, 3, 4]) {
      const slashes = "\\".repeat(count);
      const [table] = parseMarkdown(`| left | right |\n| --- | --- |\n| path${slashes}| next |`);
      const expected = count % 2 === 0 ? [`path${slashes}`, "next"] : [`path${slashes.slice(1)}| next`];
      expect(table).toMatchObject({ rows: [expected.map((value) => [{ type: "text", value }])] });
    }
  });

  it("keeps escaped pipes in table cells, including the last cell without an outer pipe", () => {
    const [table] = parseMarkdown([
      "| Pattern \\| alias | Result |",
      "| --- | --- |",
      "| `cat \\| sort` | sorted |",
      "edge | ends with \\|",
      "| | |",
    ].join("\n"));
    expect(table).toEqual({
      type: "table",
      header: [[{ type: "text", value: "Pattern | alias" }], [{ type: "text", value: "Result" }]],
      rows: [
        [[{ type: "code", value: "cat | sort" }], [{ type: "text", value: "sorted" }]],
        [[{ type: "text", value: "edge" }], [{ type: "text", value: "ends with |" }]],
        [[], []],
      ],
    });
  });
});

describe("inline markdown", () => {
  it("turns Codex local file citations into file links, including source metadata and Unicode paths", () => {
    const path = "/Users/u/My Documents/보고서.pdf";
    const output = `:codex-file-citation{path=${JSON.stringify(path)} purpose="output"}`;
    const source = `:codex-file-citation{purpose="source" page_number="4" path=${JSON.stringify(path)}}`;
    const file: InlineNode = { type: "file", path, children: [{ type: "text", value: "보고서.pdf" }] };
    expect(parseInline(output)).toEqual([file]);
    expect(parseInline(`See ${source}.`)).toEqual([{ type: "text", value: "See " }, file, { type: "text", value: "." }]);
    const windows = "C:\\Users\\u\\My Docs\\report.docx";
    expect(parseInline(`:codex-file-citation{path=${JSON.stringify(windows)} purpose="output"}`)).toMatchObject([{ type: "file", path: windows }]);
    expect(parseInline(output, false)).toEqual([{ type: "text", value: output }]);
  });

  it("leaves incomplete, invalid and non-local Codex citations as written", () => {
    for (const citation of [
      ':codex-file-citation{path="/tmp/report.pdf" purpose="output"',
      ':codex-file-citation{path="https://example.com/x" purpose="output"}',
      ':codex-file-citation{path="/tmp/x" purpose="output" path="/tmp/y"}',
      ':codex-file-citation{path="/tmp/x" purpose="output" mode="live"}',
      ':codex-file-citation{path="/tmp/x" purpose="unknown"}',
      ':codex-file-citation{path="/tmp/x" purpose="output" broken}',
    ]) expect(parseInline(citation).some((node) => node.type === "file")).toBe(false);
    const citation = ':codex-file-citation{path="/tmp/report.pdf" purpose="output"}';
    expect(parseInline(`\`${citation}\``)).toEqual([{ type: "code", value: citation }]);
    expect(parseMarkdown(`\`\`\`text\n${citation}\n\`\`\``)).toEqual([{ type: "code", language: "text", value: citation }]);
  });

  it("opens a Codex citation only where a file:/// link could: no network share, no control character", () => {
    for (const path of ["//server/share/a.txt", "\\\\server\\share\\a.txt", "/tmp/a\u007fb"]) {
      expect(parseInline(`:codex-file-citation{path=${JSON.stringify(path)} purpose="output"}`).some((node) => node.type === "file")).toBe(false);
    }
    expect(parseInline(':codex-file-citation{path="\\u002f\\u002fserver/share/a.txt" purpose="output"}').some((node) => node.type === "file")).toBe(false);
  });

  it("keeps a Markdown link to a path that begins with two separators a file link: the server says whether it opens", () => {
    // on a Windows PC such a path is a network share. Whether it is another host's is the server's to say, which knows
    // its system and the folders its panes work in (apps/host/platform/windows-share.ts): a pane on `//nas/work` links its own
    // files this way, and on Linux and macOS the path is the local one
    for (const [target, path] of [
      ["//nas/work/report.md", "//nas/work/report.md"], ["//nas/work/report.md:12", "//nas/work/report.md:12"], ["//nas/work/a%20b.md#L3", "//nas/work/a b.md#L3"],
      ["%5C%5Cnas%5Cwork%5Creport.md", "\\\\nas\\work\\report.md"], ["~///nas/work/report.md", "~///nas/work/report.md"],
      ["//wsl$/Ubuntu/home/u/a.md", "//wsl$/Ubuntu/home/u/a.md"], ["//home/u/a.md", "//home/u/a.md"],
    ] as const) {
      expect(markdownFileTarget(target), target).toBe(path);
      expect(parseInline(`[report](${target})`).find((node) => node.type === "file"), target).toMatchObject({ path });
    }
    expect(markdownFileTarget("\\\\nas\\work\\report.md")).toBe("\\\\nas\\work\\report.md");
    expect(markdownFileTarget("file:////nas/work/report.md")).toBeNull();
  });

  it("leaves the markdown after an unfinished Codex citation as markdown, and reads a brace inside a quoted path", () => {
    const nodes = parseInline(':codex-file-citation{unfinished **urgent** and `code` } then :codex-file-citation{path="/tmp/a.pdf" purpose="output"}');
    expect(nodes.map((node) => node.type)).toEqual(["text", "strong", "text", "code", "text", "file"]);
    expect(parseInline(':codex-file-citation{path="/tmp/a}b.pdf" purpose="output"}')).toEqual([{ type: "file", path: "/tmp/a}b.pdf", children: [{ type: "text", value: "a}b.pdf" }] }]);
    expect(parseInline(':codex-file-citation{path="/tmp/a.pdf" purpose="output" }')).toMatchObject([{ type: "file", path: "/tmp/a.pdf" }]);
    expect(parseInline(':codex-file-citation{path="/tmp/\\q **urgent**" purpose="output"}').some((node) => node.type === "strong")).toBe(true);
  });

  it("renders a Codex citation through the existing file opener", () => {
    const citation = ':codex-file-citation{path="/tmp/My report.pdf" purpose="output"}';
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    try {
      const html = renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(OpenFileContext.Provider, {
        value: () => {}, children: createElement(Markdown, { children: citation }),
      }) }));
      expect(html).toMatch(/<button type="button" class="markdown-file(?:\s[^"]*)?" title="Open \/tmp\/My report\.pdf"><span>My report\.pdf<\/span><\/button>/);
      expect(html).not.toContain("codex-file-citation");
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });

  it("parses links and rejects unsafe protocols", () => {
    expect(safeMarkdownHref("https://example.com")).toBe("https://example.com");
    expect(safeMarkdownHref("mailto:a@example.com")).toBe("mailto:a@example.com");
    expect(safeMarkdownHref("javascript:alert(1)")).toBeNull();
    expect(parseInline("[safe](https://example.com) [unsafe](javascript:bad)" )).toMatchObject([
      { type: "link", href: "https://example.com" },
      { type: "text", value: " " },
      { type: "text", value: "unsafe" },
    ]);
  });

  it("keeps a link to a local file as that file, not only its label", () => {
    expect(parseInline("근거: [실험 결과](/home/u/repo/output/REPORT.md)")).toEqual([
      { type: "text", value: "근거: " },
      { type: "file", path: "/home/u/repo/output/REPORT.md", children: [{ type: "text", value: "실험 결과" }] },
    ]);
    expect(parseInline("[x](apps/web/src/x.ts#L12) [y](~/y.md:3:1)")).toMatchObject([
      { type: "file", path: "apps/web/src/x.ts#L12" },
      { type: "text", value: " " },
      { type: "file", path: "~/y.md:3:1" },
    ]);
    expect(parseInline("[range](apps/web/src/x.ts#L12-L18) [section](docs/a.md#usage)")).toMatchObject([
      { type: "file", path: "apps/web/src/x.ts#L12-L18" },
      { type: "text", value: " " },
      { type: "file", path: "docs/a.md" },
    ]);
    for (const target of ["javascript:bad", "data:text/html,x", "#section"]) {
      expect(parseInline(`[label](${target})`)).toEqual([{ type: "text", value: "label" }]);
    }
  });

  it("decodes a percent-encoded file link once, as a file URI is", () => {
    expect(parseInline("[photo](/tmp/ovis%20test/%EC%82%AC%EC%A7%84.png)")).toMatchObject([{ type: "file", path: "/tmp/ovis test/사진.png" }]);
    expect(parseInline("[x](apps/web/src/a%20b.ts#L12) [y](a%2520b.md:3)")).toMatchObject([
      { type: "file", path: "apps/web/src/a b.ts#L12" },
      { type: "text", value: " " },
      { type: "file", path: "a%20b.md:3" },
    ]);
    expect(parseInline("[x](/tmp/100%.png) [y](/tmp/a%0Ab.md) [z](/tmp/a%23L12)")).toMatchObject([
      { type: "file", path: "/tmp/100%.png" },
      { type: "text", value: " " },
      { type: "file", path: "/tmp/a%0Ab.md" },
      { type: "text", value: " " },
      { type: "file", path: "/tmp/a%23L12" },
    ]);
    expect(shownText(parseInline("Open [the guide](/tmp/a%20b.md)?"), true)).toBe("Open the guide (/tmp/a%20b.md)?");
  });

  it("links an address written without its scheme, and leaves files and non-addresses alone", () => {
    expect(parseInline("[docs](www.example.com/x)")).toEqual([{ type: "link", href: "https://www.example.com/x", children: [{ type: "text", value: "docs" }] }]);
    expect(parseInline("[guide](docs.example.com/guide)")).toMatchObject([{ type: "link", href: "https://docs.example.com/guide" }]);
    expect(parseInline("[here](localhost:7317)")).toMatchObject([{ type: "link", href: "http://localhost:7317" }]);
    expect(parseInline("[api](api.example.com:8443/v1)")).toMatchObject([{ type: "link", href: "https://api.example.com:8443/v1" }]);
    expect(parseInline("[readme](README.md)")).toMatchObject([{ type: "file", path: "README.md" }]);
    expect(parseInline("[x](apps/web/src/x.ts)")).toMatchObject([{ type: "file", path: "apps/web/src/x.ts" }]);
    expect(parseInline("see www.example.com/a/b.")).toEqual([
      { type: "text", value: "see " },
      { type: "link", href: "https://www.example.com/a/b", children: [{ type: "text", value: "www.example.com/a/b" }] },
      { type: "text", value: "." },
    ]);
    expect(parseInline("[main.ts](main.ts:42)")).toMatchObject([{ type: "file", path: "main.ts:42" }]);
    expect(parseInline("[README.md](README.md:3:1)")).toMatchObject([{ type: "file", path: "README.md:3:1" }]);
    expect(parseInline("[notes](notes.v2/todo.md)")).toMatchObject([{ type: "file", path: "notes.v2/todo.md" }]);
    expect(parseInline("[call](tel:123)")).toEqual([{ type: "text", value: "call" }]);
    expect(parseInline("[server](127.0.0.1:8080)")).toMatchObject([{ type: "link", href: "http://127.0.0.1:8080" }]);
    expect(parseInline("[dev](192.168.0.10:5173/app)")).toMatchObject([{ type: "link", href: "http://192.168.0.10:5173/app" }]);
    expect(parseInline("[v](1.2.3.4)")).toMatchObject([{ type: "file", path: "1.2.3.4" }]);
    expect(parseInline("example.com is fine")).toEqual([{ type: "text", value: "example.com is fine" }]);
    expect(parseInline("`https://example.com/x`")).toEqual([{ type: "code", value: "https://example.com/x" }]);
  });

  it("reads a link's title, in quotes or parentheses, after its address (#3987)", () => {
    expect(parseInline('This is a [link with title](https://www.google.com "Click to go to google").')).toEqual([
      { type: "text", value: "This is a " },
      { type: "link", href: "https://www.google.com", title: "Click to go to google", children: [{ type: "text", value: "link with title" }] },
      { type: "text", value: "." },
    ]);
    expect(parseInline("[a](https://a.dev 'single') [b](https://b.dev \t(parens))")).toEqual([
      { type: "link", href: "https://a.dev", title: "single", children: [{ type: "text", value: "a" }] },
      { type: "text", value: " " },
      { type: "link", href: "https://b.dev", title: "parens", children: [{ type: "text", value: "b" }] },
    ]);
    expect(parseInline('[a](https://a.dev "see [b](https://b.dev)")')).toEqual([
      { type: "link", href: "https://a.dev", title: "see [b](https://b.dev)", children: [{ type: "text", value: "a" }] },
    ]);
    expect(parseInline('[a](https://a.dev "")')).toEqual([{ type: "link", href: "https://a.dev", children: [{ type: "text", value: "a" }] }]);
    expect(parseInline('[report](out/REPORT.md "the report")')).toEqual([{ type: "file", path: "out/REPORT.md", children: [{ type: "text", value: "report" }] }]);
    expect(parseInline('![chart](img/a.png "Q3")')[0]).toMatchObject({ type: "image", alt: "chart", src: "img/a.png" });
    for (const line of ['[a](https://a.dev "open)', '[a](https://a.dev "t" x)', "[a](https://a.dev (t)x)", '[a](https://a.dev\n"t")', '[a](https://a.dev "t\nu")', "[a](https://a.dev (t\n))"]) {
      expect(parseInline(line).filter((node) => node.type === "link"), line).toEqual([{ type: "link", href: "https://a.dev", children: [{ type: "text", value: "https://a.dev" }] }]);
    }
  });

  it("reads a destination in <angle brackets> whole, spaces and parentheses included, as CommonMark does", () => {
    const file = (path: string, label: string): InlineNode => ({ type: "file", path, children: [{ type: "text", value: label }] });
    // as Codex writes a local file whose path holds a space
    expect(parseInline("See [report.md](</home/u/My Project/report.md:3>).")).toEqual([
      { type: "text", value: "See " }, file("/home/u/My Project/report.md:3", "report.md"), { type: "text", value: "." },
    ]);
    expect(parseInline("[보고서](</tmp/여행 자료/결과(v2).html>) 참고")).toEqual([file("/tmp/여행 자료/결과(v2).html", "보고서"), { type: "text", value: " 참고" }]);
    // the spec's examples of the form, and `\<` `\>` inside it
    expect(parseInline("[link](</my uri>)")).toEqual([file("/my uri", "link")]);
    expect(parseInline("[a](<b)c>)")).toEqual([file("b)c", "a")]);
    expect(parseInline("[link](<foo(and(bar)>)")).toEqual([file("foo(and(bar)", "link")]);
    expect(parseInline("[a](<b\\>c>) [d](<e\\<f>)")).toEqual([file("b>c", "a"), { type: "text", value: " " }, file("e<f", "d")]);
    for (const text of ["[link](<foo\nbar>)", "[link](<foo\\>)", "[a](<b)c", "[a](<b)c>", "[a](<b>c)", "[r](<a <b.md>)", "[r](<a.md)"]) {
      expect(parseInline(text), text).toEqual([{ type: "text", value: text }]);
    }
    // any other backslash stays, as in a destination without brackets: a Windows path keeps its separators
    expect(parseInline("[notes](<docs\\_build\\.cache\\my notes.md>)")).toEqual([file("docs\\_build\\.cache\\my notes.md", "notes")]);
    // a Windows PC's absolute path, either separator, with its line: a file, not a scheme named `c`
    expect(parseInline("[report.md](<C:\\My Project\\report.md:3>)")).toEqual([file("C:\\My Project\\report.md:3", "report.md")]);
    expect(parseInline("[report.md](<C:/My Project/report.md:3>)")).toEqual([file("C:/My Project/report.md:3", "report.md")]);
    expect(parseInline("[report.md](D:\\work\\report.md)")).toEqual([file("D:\\work\\report.md", "report.md")]);
    expect(parseInline("[x](c:x)")).toEqual([{ type: "text", value: "x" }]);
    // with a title, to a web address, as an image, and beside a destination without brackets
    expect(parseInline('[w](<https://x.dev/a> "t") [y](c.md)')).toEqual([
      { type: "link", href: "https://x.dev/a", title: "t", children: [{ type: "text", value: "w" }] }, { type: "text", value: " " }, file("c.md", "y"),
    ]);
    expect(parseInline("![i](<a b.png>)")).toMatchObject([{ type: "image", alt: "i", src: "a b.png" }]);
    // a link inside one whose brackets close but whose title does not is still read, title and all
    expect(parseInline('[a](<x [b](c "t") y> z)')).toEqual([{ type: "text", value: "[a](<x " }, file("c", "b"), { type: "text", value: " y> z)" }]);
  });

  it("checks an address in <angle brackets> as any other, and links no script or data", () => {
    for (const target of ["javascript:alert(1)", "data:text/html,x", "vbscript:x"]) {
      expect(parseInline(`[x](<${target}>)`)).toEqual([{ type: "text", value: "x" }]);
      expect(parseInline(`[x](<${target}> "t")`)).toEqual([{ type: "text", value: "x" }]);
      expect(parseInline(`![x](<${target}>)`)).toMatchObject([{ type: "image", fallback: [{ type: "text", value: "!" }, { type: "text", value: "x" }] }]);
    }
  });

  it("shows a link's title when the pointer rests on it", () => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    try {
      const html = renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(Markdown, { children: '[docs](https://docs.dev "Read the docs") [plain](https://plain.dev)' }) }));
      expect(html).toContain('<a href="https://docs.dev" target="_blank" rel="noopener noreferrer" class="markdown-ext-link is-web" title="Read the docs">');
      expect(html).toContain('<a href="https://plain.dev" target="_blank" rel="noopener noreferrer" class="markdown-ext-link is-web">');
      expect(html).not.toMatch(/href="https:\/\/plain\.dev"[^>]*title=/);
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });

  it("parses inline code, bold, italic, and strikethrough", () => {
    expect(parseInline("`code` **bold** *italic* ~~gone~~").map((node) => node.type)).toEqual([
      "code", "text", "strong", "text", "em", "text", "del",
    ]);
  });

  it("renders inline math in prose but not in code spans", () => {
    expect(parseInline("Result \\(x_i + \\frac{1}{N}\\) and `\\(raw\\)`")).toEqual([
      { type: "text", value: "Result " },
      { type: "math", value: "x_i + \\frac{1}{N}" },
      { type: "text", value: " and " },
      { type: "code", value: "\\(raw\\)" },
    ]);
    expect(parseInline("\\(unfinished")).toEqual([{ type: "text", value: "\\(unfinished" }]);
  });

  it("reads $…$ as math only where a price cannot be", () => {
    const text = (value: string): InlineNode[] => [{ type: "text", value }];
    for (const prose of [
      "costs $5 and $10 today", "$5 or $10", "from $5 to $10.", "I paid $5 for X$ and", "$20, $30 and $40",
      "a$b$c", "$x$5", "$ x$", "$x $", "\\$x$", "$$x$$ inline", "echo $HOME and $PATH", "Run $HOME/${PATH} now", "cd $HOME/$(whoami)", "echo $A$#", "$5 or six$", "${HOME} and ${PATH}", "$x$y",
    ]) expect(parseInline(prose)).toEqual(text(prose));
    expect(parseInline("$x^2$ and $\\alpha$.")).toEqual([
      { type: "math", value: "x^2", dollar: true }, { type: "text", value: " and " }, { type: "math", value: "\\alpha", dollar: true }, { type: "text", value: "." },
    ]);
    expect(parseInline("solve $2x+1 = 0$")).toEqual([{ type: "text", value: "solve " }, { type: "math", value: "2x+1 = 0", dollar: true }]);
    expect(parseInline("($E=mc^2$)")).toEqual([{ type: "text", value: "(" }, { type: "math", value: "E=mc^2", dollar: true }, { type: "text", value: ")" }]);
    expect(parseInline("$2 + 2 = 4$")).toEqual([{ type: "math", value: "2 + 2 = 4", dollar: true }]);
    expect(parseInline("$x$는 실수이다")).toEqual([{ type: "math", value: "x", dollar: true }, { type: "text", value: "는 실수이다" }]);
    expect(parseInline("함수 $f(x)$를 보자").map((node) => node.type)).toEqual(["text", "math", "text"]);
    expect(parseInline("값은$x$이다").map((node) => node.type)).toEqual(["text", "math", "text"]);
    for (const end of ["?", "!", ".", ","]) expect(parseInline(`What is $x$${end}`).map((node) => node.type)).toEqual(["text", "math", "text"]);
    expect(parseInline("$3$ apples")).toEqual([{ type: "math", value: "3", dollar: true }, { type: "text", value: " apples" }]);
    expect(parseInline("`$x$`")).toEqual([{ type: "code", value: "$x$" }]);
    expect(parseInline("$x `y$` z")).toEqual([{ type: "text", value: "$x " }, { type: "code", value: "y$" }, { type: "text", value: " z" }]);
    expect(parseInline("Set $FOO `bar$`")).toEqual([{ type: "text", value: "Set $FOO " }, { type: "code", value: "bar$" }]);
    expect(parseInline("$a`$ b")).toEqual([{ type: "text", value: "$a`$ b" }]);
  });

  it("preserves underscores in identifiers while retaining standalone emphasis", () => {
    for (const value of ["MAC_QA_CHAT_OK", "api_key_name", "foo__bar__baz", "한글_세션_이름"]) {
      expect(parseInline(value)).toEqual([{ type: "text", value }]);
    }
    expect(parseInline("_italic_ (__bold__) `api_key_name`").map((node) => node.type)).toEqual([
      "em", "text", "strong", "text", "code",
    ]);
    expect(parseInline("__MAC_QA_CHAT_OK__")).toEqual([
      { type: "strong", children: [{ type: "text", value: "MAC_QA_CHAT_OK" }] },
    ]);
  });
});

describe("autolinks", () => {
  const link = (href: string): InlineNode => ({ type: "link", href, children: [{ type: "text", value: href }] });

  it("links a bare http(s) URL and keeps the text around it", () => {
    expect(parseInline("https://github.com/ovis-sh/ovis/pull/36 이런거")).toEqual([
      link("https://github.com/ovis-sh/ovis/pull/36"),
      { type: "text", value: " 이런거" },
    ]);
    expect(parseInline("see https://example.com/a에서 확인")).toEqual([
      { type: "text", value: "see " }, link("https://example.com/a"), { type: "text", value: "에서 확인" },
    ]);
  });

  it("leaves the sentence's punctuation out, and keeps parentheses the URL opened", () => {
    expect(parseInline("(see https://example.com/a).")).toEqual([
      { type: "text", value: "(see " }, link("https://example.com/a"), { type: "text", value: ")." },
    ]);
    expect(parseInline("https://en.wikipedia.org/wiki/Rust_(language), then")).toEqual([
      link("https://en.wikipedia.org/wiki/Rust_(language)"), { type: "text", value: ", then" },
    ]);
    expect(parseInline("done: https://example.com/x?y=1&z=2!")).toEqual([
      { type: "text", value: "done: " }, link("https://example.com/x?y=1&z=2"), { type: "text", value: "!" },
    ]);
  });

  it("links an <angle> URL, and nothing inside code, a markdown link, or another scheme", () => {
    expect(parseInline("<https://example.com/a>")).toEqual([link("https://example.com/a")]);
    expect(parseInline("`https://example.com`")).toEqual([{ type: "code", value: "https://example.com" }]);
    expect(parseInline("[https://example.com](https://example.com/b)")).toEqual([
      { type: "link", href: "https://example.com/b", children: [{ type: "text", value: "https://example.com" }] },
    ]);
    for (const value of ["javascript:alert(1)", "ftp://example.com", "file:///etc/passwd", "http:/x"]) {
      expect(parseInline(value).some((node) => node.type === "link")).toBe(false);
    }
  });

  it("links inside emphasis", () => {
    expect(parseInline("**https://example.com**")).toEqual([{ type: "strong", children: [link("https://example.com")] }]);
  });
  it("opens a labeled local file URI through the file viewer", () => {
    expect(parseInline("file:///tmp/README.md")).toEqual([
      { type: "file", path: "/tmp/README.md", children: [{ type: "text", value: "file:///tmp/README.md" }] },
    ]);
    expect(parseInline("file:///tmp/a.md에서 확인")).toEqual([
      { type: "file", path: "/tmp/a.md", children: [{ type: "text", value: "file:///tmp/a.md" }] },
      { type: "text", value: "에서 확인" },
    ]);
    expect(parseInline("file:///tmp/Bob's-notes.md")).toEqual([
      { type: "file", path: "/tmp/Bob's-notes.md", children: [{ type: "text", value: "file:///tmp/Bob's-notes.md" }] },
    ]);
    expect(parseInline("[README](file:///tmp/README.md)")).toEqual([
      { type: "file", path: "/tmp/README.md", children: [{ type: "text", value: "README" }] },
    ]);
  });
});

describe("foldCode", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

  it("shows blocks up to the limit whole", () => {
    expect(foldCode(lines(12))).toBeNull();
    expect(foldCode(lines(FOLD_CODE_AFTER_LINES))).toBeNull();
  });

  it("folds a longer block to its first lines and counts all of them", () => {
    const fold = foldCode(lines(382));
    expect(fold?.lines).toBe(382);
    expect(fold?.head.split("\n")).toHaveLength(FOLDED_CODE_LINES);
    expect(fold?.head.startsWith("line 1\n")).toBe(true);
    expect(fold?.head.endsWith(`line ${FOLDED_CODE_LINES}`)).toBe(true);
  });
});

describe("foldToolOutput", () => {
  it("folds one very long line by its length, never between the halves of an emoji", () => {
    const output = `${"a".repeat(FOLD_OUTPUT_CHARS - 1)}😀${"b".repeat(5000)}`;
    const fold = foldToolOutput(output);
    expect(fold).toEqual({ head: "a".repeat(FOLD_OUTPUT_CHARS - 1), lines: null });
    expect(output.startsWith(fold?.head ?? "")).toBe(true);
  });
});

describe("text no one wrote by hand", () => {
  // what an agent prints, or a changelog holds, is not always prose: the page parses it while it
  // draws, so a line that takes seconds freezes the tab, and one that nests without end crashes it
  const everyLine = (parts: string[], length: number): string[] => {
    let lines = [""];
    const all = [""];
    for (let step = 0; step < length; step += 1) {
      lines = lines.flatMap((line) => parts.map((part) => line + part));
      all.push(...lines);
    }
    return all;
  };

  it("cuts a URL's closing parentheses as it did, counting them once", () => {
    const asBefore = (url: string): string => {
      let end = url.length;
      for (;;) {
        const last = url[end - 1];
        if (last !== undefined && ".,:;!?'\"*_~".includes(last)) { end -= 1; continue; }
        if (last === ")") {
          const text = url.slice(0, end);
          if (text.split(")").length > text.split("(").length) { end -= 1; continue; }
        }
        break;
      }
      return url.slice(0, end);
    };
    const urls = everyLine(["a", "(", ")", ".", "_"], 6).map((tail) => `https://x.dev/${tail}`);
    expect(urls.length).toBeGreaterThan(19_000);
    for (const url of urls) expect(trimUrl(url)).toBe(asBefore(url));
    const closing = (count: number): string => `https://x.dev/${")".repeat(count)}`;
    expect(linear(closing, 48_000, trimUrl)).toBe("https://x.dev/");
    linear(closing, 48_000, (text) => parseMarkdown(text));
  });

  it("knows a table's separator line as it did, cell by cell", () => {
    const asBefore = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
    const lines = everyLine([" ", "|", "---", "--", ":", "x"], 6);
    expect(lines.length).toBeGreaterThan(55_000);
    let separators = 0;
    for (const line of lines) {
      expect(`${line}: ${isTableSeparator(line)}`).toBe(`${line}: ${asBefore.test(line)}`);
      if (isTableSeparator(line)) separators += 1;
    }
    expect(separators).toBeGreaterThan(100);
    for (const line of ["|---|---|", "---|---", " | :--- | ---: | :---: | ", "\t|---\t|\t---|\t", "|--|--|", "|---|:-:|-|"]) expect(isTableSeparator(line)).toBe(true);
    for (const line of ["", "---", "|---|", "||---|---", "|---|---||", "|---|:|", "|---|-x-|"]) expect(isTableSeparator(line)).toBe(false);
    linear((spaces) => `a|b\n${" ".repeat(spaces)}x`, 96_000, (text) => parseMarkdown(text));
    linear((spaces) => `a|b\n---|---${" ".repeat(spaces)}x`, 96_000, (text) => parseMarkdown(text));
  });

  it("looks once for the end of a formula that never closes", () => {
    const indexOf = String.prototype.indexOf;
    // characters the closer searches read, not how many there are: one search per opener over the
    // rest of the text is as many calls as one per line, but reads the text over and over
    let scanned = 0;
    let expectedMaximum = 0;
    const closer = spyOn(String.prototype, "indexOf").mockImplementation(function (this: string, search, position) {
      const found = indexOf.call(this, search, position);
      if (search === "\\]") {
        const from = Math.max(0, Math.min(this.length, Number(position ?? 0)));
        scanned += (found === -1 ? this.length : found + search.length) - from;
        expect(scanned).toBeLessThanOrEqual(expectedMaximum);
      }
      return found;
    });
    let blocks: ReturnType<typeof parseMarkdown> = [];
    try {
      for (const lines of [3_200, 32_000]) {
        const text = "\\[\n".repeat(lines);
        scanned = 0;
        expectedMaximum = text.length + 4 * (lines + 1);
        blocks = parseMarkdown(text);
        expect(scanned).toBeGreaterThan(0);
        expect(scanned).toBeLessThanOrEqual(expectedMaximum);
      }
    } finally {
      closer.mockRestore();
    }
    expect(blocks).toHaveLength(32_000);
    expect(blocks.every((block) => block.type === "paragraph")).toBe(true);
    expect(parseMarkdown("\\[ a\n\\[ b\n```\ncode\n```\n\\[ c \\]\n\\[ d").map((block) => block.type))
      .toEqual(["paragraph", "paragraph", "code", "math", "paragraph"]);
  });

  it("looks once for what closes a bracket, an inline formula or an underscore", () => {
    const exec = RegExp.prototype.exec;
    // These searches have no variable-length backtracking inside one attempt. The token pattern
    // is deliberately absent: a single global exec of it can search quadratically before failing.
    const searches = new Set([
      /[`[<*_~$]|:codex-file-citation\{|\\\(|file:\/\/\/|https?:\/\/|www\./gi,
      /\n/g, /}/g, /[\n\r\u2028\u2029]/g, /\\\)/g, /\$/g, /[\]\n]/g, /[\s)]/g,
      /[^ \t]/g, /["\n]/g, /['\n]/g, /[()\n]/g,
      /_(?![\p{L}\p{N}\p{M}_])/gu,
      /__(?![\p{L}\p{N}\p{M}_])/gu,
      // Only the single-underscore token can succeed in the last fixture; trying the bold
      // alternative first would rescan the whole suffix at every `__`.
      /_(?=\S)[^\n]*?\S_(?![\p{L}\p{N}\p{M}_])/yu,
      /\*\*[^*\n]+\*\*/y,
    ].map((pattern) => pattern.toString()));
    const counted = (text: string): InlineNode[] => {
      let scanned = 0;
      let unbounded = 0;
      const closer = spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, input) {
        if (input !== text) return exec.call(this, input);
        if (!searches.has(this.toString())) {
          unbounded += 1;
          expect(unbounded).toBe(0);
        }
        const start = this.lastIndex;
        const match = exec.call(this, input);
        // Count the span searched, not calls: failed searches consume the remaining suffix.
        scanned += Math.max(0, (match === null ? input.length : match.index + match[0].length) - start);
        return match;
      });
      let nodes: InlineNode[];
      try {
        nodes = parseInline(text);
      } finally {
        closer.mockRestore();
      }
      expect(scanned).toBeGreaterThan(0);
      expect(scanned).toBeLessThanOrEqual(10 * text.length);
      return nodes;
    };
    // a megabyte of each took from one minute to four: every one was searched from to the line's end
    for (const part of ["[a", "\\(", "_a ", "__a ", "a$", ":codex-file-citation{"]) {
      const line = (length: number): string => part.repeat(Math.ceil(length / part.length));
      for (const length of [20_000, 200_000]) {
        expect(counted(line(length))).toEqual([{ type: "text", value: line(length) }]);
      }
    }
    for (const count of [4_000, 40_000]) expect(counted("[a](b".repeat(count))).toHaveLength(1);
    for (const count of [3_000, 30_000]) expect(counted("__a b_ ".repeat(count))).toHaveLength(count * 2);
    for (const part of ['[a](b "', "[a](b '", "[a](b (", '[a](b  "c"', "[a](b (c)"]) {
      for (const count of [1_000, 10_000]) expect(counted(part.repeat(count))).toEqual([{ type: "text", value: part.repeat(count) }]);
    }
    const asBefore = /(`[^`\n]+`|\\\(.+?\\\)|\[[^\]\n]+\]\([^\s)]+(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\)|<https?:\/\/[^\s<>]+>|file:\/\/\/[!#-;=?-_a-~]+|https?:\/\/[!-;=?-~]+|(?<![\w.@/-])www\.[!-;=?-~]+|\*\*[^*\n]+\*\*|(?<![\p{L}\p{N}\p{M}_])__(?=\S)[^\n]*?\S__(?![\p{L}\p{N}\p{M}_])|~~[^~\n]+~~|(?<!\*)\*[^*\n]+\*(?!\*)|(?<![\p{L}\p{N}\p{M}_])_(?=\S)[^\n]*?\S_(?![\p{L}\p{N}\p{M}_]))/gu;
    const found = (marks: Iterable<RegExpMatchArray>): string => [...marks].map((mark) => `${mark.index}:${mark[0]}`).join("\n");
    const lines = everyLine(["_", "a", " ", "[", "](", ")", "\\(", "\\)", "\n"], 5);
    expect(lines.length).toBeGreaterThan(66_000);
    let marked = 0;
    for (const line of lines) {
      const marks = found(inlineMarks(line));
      expect(`${line}: ${marks}`).toBe(`${line}: ${found(line.matchAll(asBefore))}`);
      if (marks !== "") marked += 1;
    }
    expect(marked).toBeGreaterThan(1000);
    let titled = 0;
    const titles = everyLine(["[a](b", " ", '"', "'", "(", ")"], 6);
    expect(titles.length).toBeGreaterThan(55_000);
    for (const line of titles) {
      const marks = found(inlineMarks(line));
      expect(`${line}: ${marks}`).toBe(`${line}: ${found(line.matchAll(asBefore))}`);
      if (/^\d+:\[a\]\(b .*\)$/m.test(marks)) titled += 1;
    }
    expect(titled).toBeGreaterThan(40);
    const withAngles = /\[[^\]\n]+\]\((?:<(?:[^<>\n\\]|\\[^\n])+>|[^\s)<][^\s)]*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\)/gu;
    let angled = 0;
    const angles = everyLine(["[a](", "[a](<", "<", ">", "\\", " ", '"', ")", "b"], 5);
    expect(angles.length).toBeGreaterThan(66_000);
    for (const line of angles) {
      const marks = found(inlineMarks(line));
      expect(`${line}: ${marks}`).toBe(`${line}: ${found(line.matchAll(withAngles))}`);
      if (/^\d+:\[a\]\(</m.test(marks)) angled += 1;
    }
    expect(angled).toBeGreaterThan(100);
    // it counts searches, not time: with titles it runs past bun's 5 s on a loaded host
  }, 20_000);

  it("reads a line of angle destinations that never close in linear time", () => {
    for (const part of ["[a](<", "[a](<b\\>", '[a](<b> "', "[a](<b> (", "[a](<\\"]) {
      expect(linear((size) => part.repeat(size / part.length), 200_000, (line) => parseInline(line))).toHaveLength(1);
    }
  });

  it("reads a line of dollars that never closes in linear time", () => {
    for (const part of ["$a ", "$5 ", "$a\\$", " $a$b"]) linear((size) => part.repeat(size / part.length), 200_000, (line) => parseInline(line));
  });

  it("adds an item's lines to it without copying the item at every line", () => {
    const [list] = linear((lines) => `- a\n${"  x\n".repeat(lines)}`, 48_000, (text) => parseMarkdown(text)) as [ListBlock];
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.content).toHaveLength(96_001);
  });

  it("stops nesting emphasis after a few levels, and keeps what is inside as text", () => {
    const depth = (nodes: InlineNode[]): number => {
      let levels = 0;
      for (let level = nodes; level.length > 0; levels += 1) {
        level = level.flatMap((node) => "children" in node ? node.children : []);
      }
      return levels;
    };
    const nodes = linear((count) => `${"_".repeat(count)} x`, 48_000, (text) => parseInline(text));
    expect(depth(nodes)).toBeLessThan(20);
    expect(JSON.stringify(nodes)).toContain("_".repeat(40_000));
    expect(parseInline("**a _b ~~c~~_**")).toEqual([{ type: "strong", children: [{ type: "text", value: "a " },
      { type: "em", children: [{ type: "text", value: "b " }, { type: "del", children: [{ type: "text", value: "c" }] }] }] }]);
    expect(depth(parseInline(`${"__".repeat(8)}a${"__".repeat(8)}`))).toBe(9);
    const sixteen = `${"__".repeat(16)}a\`x\`b${"__".repeat(16)}`;
    expect(JSON.stringify(parseInline(sixteen))).toContain('{"type":"code","value":"x"}');
    expect(JSON.stringify(parseInline(`[${sixteen}](https://x.dev)`))).toContain('{"type":"code","value":"x"}');
  });

  it("reads a heading or an item whose text holds a line separator, without trying every split of its spaces", () => {
    // U+2028 is not a line here (only \n is), and `.` stops at it unless told otherwise
    const [heading] = linear((spaces) => `# ${" ".repeat(spaces)}a\u2028b`, 48_000, (text) => parseMarkdown(text));
    expect(heading).toEqual({ type: "heading", level: 1, content: [{ type: "text", value: "a\u2028b" }] });
    const [list] = linear((spaces) => `- ${" ".repeat(spaces)}a\u2028b`, 48_000, (text) => parseMarkdown(text)) as [ListBlock];
    expect(list.items).toEqual([{ content: [{ type: "text", value: "a\u2028b" }] }]);
    linear((spaces) => `1. ${" ".repeat(spaces)}\u2029`, 48_000, (text) => parseMarkdown(text));
  });

  it("shows a formula nested beyond reason as its source, without asking KaTeX", async () => {
    for (const formula of ["x", "\\frac{1}{2}", "{".repeat(100) + "}".repeat(100), "\\{".repeat(500), "{}".repeat(5000)]) expect(mathNestsTooDeep(formula)).toBe(false);
    expect(mathNestsTooDeep("{".repeat(101))).toBe(true);
    const fractions = `${"\\frac{1}{".repeat(4000)}x${"}".repeat(4000)}`;
    expect(mathNestsTooDeep(fractions)).toBe(true);
    const katex = await loadKatex();
    const asked = spyOn(katex, "renderToString");
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    try {
      const html = renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(Markdown, { children: `\\[${fractions}\\]\n\n\\(\\frac{1}{2}\\)` }) }));
      expect(html).toContain("\\frac{1}{\\frac{1}{");
      expect(html).toContain("katex-html");
      expect(asked.mock.calls.map(([formula]) => formula)).toEqual(["\\frac{1}{2}"]);
    } finally {
      asked.mockRestore();
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });
  it("heals a streaming line of thousands of brackets or marks in linear time", () => {
    linear((size) => "[".repeat(size) + "]".repeat(size), 100_000, healStreamingMarkdown);
    linear((size) => "[a](".repeat(size), 100_000, healStreamingMarkdown);
    linear((size) => "**a ~~b `c ".repeat(size), 20_000, healStreamingMarkdown);
  });
});

describe("numbered lists as agents write them", () => {
  const render = (source: string): string => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    try {
      return renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(Markdown, { children: source }) }));
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  };
  const lists = (source: string) => parseMarkdown(source).map((block) => block.type === "list" ? { start: block.start ?? 1, items: block.items.length } : block.type);

  it("shows an ordered list's numbers as written when they skip, and counts up a list written all one number", () => {
    const numbers = (source: string) => {
      const block = parseMarkdown(source)[0];
      return block?.type === "list" ? block.items.map((item) => item.number ?? null) : null;
    };
    expect(numbers("1. Let's try moge3\n4. Sam would be nice")).toEqual([1, 4]);
    expect(numbers("2. b\n1. a")).toEqual([2, 1]);
    expect(numbers("1. a\n2. b\n5. e")).toEqual([1, 2, 5]);
    expect(numbers("1. a\n2. b\n3. c")).toEqual([null, null, null]);
    expect(numbers("3. c\n4. d")).toEqual([null, null]);
    expect(numbers("1. a\n1. b\n1. c")).toEqual([null, null, null]);
    expect(numbers("1. a\n1. b\n1. c\n2. d")).toEqual([null, null, null, null]);
    expect(numbers("1. a\n2. b\n3. c")).toEqual([null, null, null]);
    expect(numbers("1. a\n2. b\n3. c\n5. e")).toEqual([1, 2, 3, 5]);
    expect(numbers("- a\n- b")).toEqual([null, null]);
    const parent = parseMarkdown("1. a\n   3. x\n   7. y\n2. b")[0];
    expect(parent?.type === "list" && parent.items.map((item) => item.number ?? null)).toEqual([null, null]);
    const nested = parent?.type === "list" ? parent.items[0]?.blocks?.[0] : undefined;
    expect(nested?.type === "list" && nested.items.map((item) => item.number)).toEqual([3, 7]);
    const html = render("1. a\n12. b");
    expect(html).toContain('<li value="1"><span>a</span></li><li value="12"><span>b</span></li>');
    expect(html).toMatch(/--markdown-list-digits:2/);
    expect(render("1. a\n2. b")).not.toContain("value=");
    // past a 32-bit integer the browser ignores `start` and `value`: such a list counts up from 1, as before
    expect(numbers("3000000000. a\n1. b")).toEqual([null, null]);
    expect(render("1. a\n100000000000000000000. b")).not.toContain("value=");
  });

  it("tells the list how many digits its widest number has, as the browser numbers it (#1993)", () => {
    const digits = (source: string) => render(source).match(/--markdown-list-digits:(\d+)/)?.[1] ?? null;
    expect(digits("1. a\n2. b")).toBeNull();
    expect(digits("9. a\n10. b")).toBe("2");
    expect(digits("99. a\n100. b")).toBe("3");
    expect(digits("0. a")).toBeNull();
    expect(digits("- a\n- b")).toBeNull();
    expect(render("100. a\n    1. b")).toMatch(/--markdown-list-digits:3[^>]*><li><span>a<\/span><ol class="markdown-list"><li>/);
    // past a 32-bit integer the browser counts from 1, so that start sets no wider indent
    expect(digits("2147483647. a")).toBe("10");
    expect(digits("100000000000000000000. a")).toBeNull();
  });

  it("reads a task list item's box as checked or open, and keeps the rest as its text", () => {
    const [block] = parseMarkdown("- [x] done\n- [ ] open\n- [X] also done\n- [ ]\n- [y] not a box\n- plain");
    expect((block as ListBlock).items.map((item) => [item.checked, item.content])).toEqual([
      [true, [{ type: "text", value: "done" }]],
      [false, [{ type: "text", value: "open" }]],
      [true, [{ type: "text", value: "also done" }]],
      [false, []],
      [undefined, [{ type: "text", value: "[y] not a box" }]],
      [undefined, [{ type: "text", value: "plain" }]],
    ]);
    const html = render("1. step\n   - [x] done\n   - [ ] open");
    const done = /<li class="markdown-task(?:\s[^"]*)?"><span class="markdown-task-box(?:\s[^"]*)?" role="checkbox" aria-checked="true" aria-disabled="true" aria-labelledby="([^"]+)"><svg[^]*?<\/svg><\/span><span id="([^"]+)"><span>done<\/span><\/span><\/li>/.exec(html);
    expect(done?.[1]).toBe(done?.[2]!);
    const open = /<li class="markdown-task(?:\s[^"]*)?"><span class="markdown-task-box(?:\s[^"]*)?" role="checkbox" aria-checked="false" aria-disabled="true" aria-labelledby="([^"]+)"><\/span><span id="([^"]+)"><span>open<\/span><\/span><\/li>/.exec(html);
    expect(open?.[1]).toBe(open?.[2]!);
    expect(done).not.toBeNull();
    expect(open).not.toBeNull();
    expect(open?.[1]).not.toBe(done?.[1]);
    expect(render("- [ ]")).toMatch(/<span class="markdown-task-box(?:\s[^"]*)?" role="checkbox" aria-checked="false" aria-disabled="true" aria-label="Empty task"><\/span>/);
  });

  it("keeps one list across blank lines between its items", () => {
    expect(lists("1. a\n\n2. b\n\n3. c")).toEqual([{ start: 1, items: 3 }]);
  });

  it("goes on from its own number after a code block or other break, and starts where it says", () => {
    expect(lists("1. first\n```\ncode\n```\n2. second\n3. third")).toEqual([{ start: 1, items: 1 }, "code", { start: 2, items: 2 }]);
    expect(lists("3. three\n4. four")).toEqual([{ start: 3, items: 2 }]);
  });

  it("reads an item's indented lines as its own text, and an indented fence as code", () => {
    const blocks = parseMarkdown("1. first\n   more about it\n2. second");
    expect(lists("1. first\n   more about it\n2. second")).toEqual([{ start: 1, items: 2 }]);
    const first = (blocks[0] as Extract<ReturnType<typeof parseMarkdown>[number], { type: "list" }>).items[0]!;
    expect(first.content.map((node) => node.type === "text" ? node.value : "").join("")).toBe("first more about it");
    const fenced = parseMarkdown("1. run it\n   ```sh\n   bun test\n   ```\n2. then this");
    expect(fenced.map((block) => block.type)).toEqual(["list", "code", "list"]);
    expect(fenced[1]).toEqual({ type: "code", language: "sh", value: "bun test" });
  });

  it("reads a fence indented under a nested item as that item's code, not as text", () => {
    const source = "   - Two ways:\n     - **A**: run this:\n       ```bash\n       echo one\n       echo two\n       ```\n       (then reply)\n     - **B**: other";
    const blocks = parseMarkdown(source);
    expect(blocks.map((block) => block.type)).toEqual(["list"]);
    const nested = (blocks[0] as ListBlock).items[0]!.blocks?.[0] as ListBlock;
    expect(nested.items).toHaveLength(2);
    expect(nested.items[0]?.blocks?.[0]).toEqual({ type: "code", language: "bash", value: "echo one\necho two" });
    const html = render(source);
    expect(html).not.toContain("```");
    expect(html.indexOf("<pre")).toBeGreaterThan(html.indexOf("<li"));
  });

  it("closes a code fence with a run at least as long as its opener, at top level and under a nested item", () => {
    expect(parseMarkdown("```ts\ncode\n````\nafter")).toEqual([
      { type: "code", language: "ts", value: "code" },
      { type: "paragraph", lines: [[{ type: "text", value: "after" }]] },
    ]);
    expect(parseMarkdown("```ts\n~~~~\n```\nafter")).toEqual([
      { type: "code", language: "ts", value: "~~~~" },
      { type: "paragraph", lines: [[{ type: "text", value: "after" }]] },
    ]);
    expect(parseMarkdown("````md\n```ts\nconst x = 1;\n```\n~~~~\n````ts\n`````\nafter")).toEqual([
      { type: "code", language: "md", value: "```ts\nconst x = 1;\n```\n~~~~\n````ts" },
      { type: "paragraph", lines: [[{ type: "text", value: "after" }]] },
    ]);

    const nestedLonger = parseMarkdown("   - Two ways:\n     - **A**: run this:\n       ```bash\n       echo one\n       ````\n       (then reply)\n     - **B**: other");
    expect(nestedLonger.map((block) => block.type)).toEqual(["list"]);
    const nestedA = (nestedLonger[0] as ListBlock).items[0]!.blocks?.[0] as ListBlock;
    expect(nestedA.items).toHaveLength(2);
    expect(nestedA.items[0]?.blocks).toEqual([
      { type: "code", language: "bash", value: "echo one" },
      { type: "paragraph", lines: [[{ type: "text", value: "(then reply)" }]] },
    ]);

    const nestedFour = parseMarkdown("   - Two ways:\n     - **A**: example:\n       ````md\n       ```sh\n       echo one\n       ```\n       ~~~~\n       ````sh\n       `````\n       (then reply)\n     - **B**: other");
    expect(nestedFour.map((block) => block.type)).toEqual(["list"]);
    const nestedB = (nestedFour[0] as ListBlock).items[0]!.blocks?.[0] as ListBlock;
    expect(nestedB.items).toHaveLength(2);
    expect(nestedB.items[0]?.blocks).toEqual([
      { type: "code", language: "md", value: "```sh\necho one\n```\n~~~~\n````sh" },
      { type: "paragraph", lines: [[{ type: "text", value: "(then reply)" }]] },
    ]);

    const nestedTilde = parseMarkdown("- item\n    ```sh\n    ~~~~\n    ```\n    after");
    expect(nestedTilde).toEqual([
      { type: "list", ordered: false, items: [{
        content: [{ type: "text", value: "item" }],
        blocks: [
          { type: "code", language: "sh", value: "~~~~" },
          { type: "paragraph", lines: [[{ type: "text", value: "after" }]] },
        ],
      }] },
    ]);
  });

  it("shows a table indented under an item as a table in that item, not as the item's text", () => {
    const blocks = parseMarkdown("1. **Two ways**\n   - Example:\n\n     | Way | Box |\n     |---|---|\n     | a | `[0,1]` |\n     | b | `[2,3]` |\n\n   - after it\n\n2. second");
    expect(lists("1. **Two ways**\n   - Example:\n\n     | Way | Box |\n     |---|---|\n     | a | `[0,1]` |\n\n   - after it\n\n2. second")).toEqual([{ start: 1, items: 2 }]);
    const item = (blocks[0] as ListBlock).items[0]!;
    const nested = item.blocks?.[0] as ListBlock;
    expect(nested.items.map((entry) => entry.content)).toEqual([[{ type: "text", value: "Example:" }], [{ type: "text", value: "after it" }]]);
    expect(nested.items[0]?.blocks?.[0]).toMatchObject({ type: "table", header: [[{ value: "Way" }], [{ value: "Box" }]], rows: [[[{ value: "a" }], [{ type: "code", value: "[0,1]" }]], [[{ value: "b" }], [{ type: "code", value: "[2,3]" }]]] });
  });

  it("goes on counting after a table in an item, the way agents number every item 1.", () => {
    const source = "1. first\n\n   | a | b |\n   |---|---|\n   | 1 | 2 |\n\n1. second\n1. third";
    expect(lists(source)).toEqual([{ start: 1, items: 3 }]);
    const html = render(source);
    expect(html).toMatch(/<ol class="markdown-list"><li><span>first<\/span><div class="markdown-table-card(?:\s[^"]*)?"><div class="markdown-table-wrap(?:\s[^"]*)?"><table>/);
    expect(html.match(/<ol/g)).toHaveLength(1);
  });

  it("keeps a table and a nested list under one item in the order they were written", () => {
    const [list] = parseMarkdown("- item\n  - sub\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n\n  - more\n- next");
    expect((list as ListBlock).items[0]?.blocks?.map((block) => block.type)).toEqual(["list", "table", "list"]);
    expect((list as ListBlock).items).toHaveLength(2);
  });

  it("keeps an item's text after its table below the table", () => {
    const source = "1. Before\n\n   | A | B |\n   |---|---|\n   | x | y |\n\n   After the table.\n   And more.\n\n   Another paragraph.\n\n1. Next";
    const [list] = parseMarkdown(source);
    expect(lists(source)).toEqual([{ start: 1, items: 2 }]);
    const item = (list as ListBlock).items[0]!;
    expect(item.content).toEqual([{ type: "text", value: "Before" }]);
    expect(item.blocks).toMatchObject([
      { type: "table" },
      { type: "paragraph", lines: [[{ value: "After the table." }], [{ value: "And more." }]] },
      { type: "paragraph", lines: [[{ value: "Another paragraph." }]] },
    ]);
    expect(render(source)).toMatch(/<\/table><\/div><div class="markdown-table-bar(?:\s[^"]*)?">.*<\/div><\/div><p>/);
  });

  it("ends the list at a quote after an item's table, as before tables nested", () => {
    const blocks = parseMarkdown("1. Before\n\n   | A | B |\n   |---|---|\n   | x | y |\n\n   > Note\n\n1. Next");
    expect(blocks.map((block) => block.type)).toEqual(["list", "blockquote", "list"]);
  });

  it("ends an item's table at the next item or a line outside the item", () => {
    const [list] = parseMarkdown("- item\n  | A | B |\n  |---|---|\n  | x | y |\n- next | value");
    expect((list as ListBlock).items.map((item) => item.content)).toEqual([[{ type: "text", value: "item" }], [{ type: "text", value: "next | value" }]]);
    expect((list as ListBlock).items[0]?.blocks?.[0]).toMatchObject({ type: "table", rows: [[[{ value: "x" }], [{ value: "y" }]]] });
    const blocks = parseMarkdown("- item\n  | A | B |\n  |---|---|\n  | x | y |\nnot | in it");
    expect(blocks.map((block) => block.type)).toEqual(["list", "paragraph"]);
  });

  it("keeps both of two nested lists under one item", () => {
    const [list] = parseMarkdown("- item\n  - bullet\n  1. step");
    expect((list as ListBlock).items[0]?.blocks?.map((block) => block.type === "list" && block.ordered)).toEqual([false, true]);
  });

  it("escapes markup in a table cell inside a list item", () => {
    const html = render("- item\n\n  | <b>x</b> | y |\n  |---|---|\n  | <script>alert(1)</script> | <img src=x onerror=alert(1)> |");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
  });
});

describe("quotes nested beyond reason", () => {
  it("parses a line of thousands of quote marks without overflowing the stack", () => {
    const blocks = parseMarkdown(`${">".repeat(30_000)} deep\n\nafter`);
    expect(blocks.map((block) => block.type)).toEqual(["blockquote", "paragraph"]);
    let depth = 0;
    for (let block = blocks[0]; block?.type === "blockquote"; block = block.blocks[0]) depth += 1;
    expect(depth).toBe(33);
  });

  it("still nests the quotes people write", () => {
    const [outer] = parseMarkdown("> one\n> > two");
    expect(outer?.type === "blockquote" && outer.blocks.map((block) => block.type)).toEqual(["paragraph", "blockquote"]);
  });

  it("reads ![alt](src) as an image whose fallback is the `!` and the link it was", () => {
    expect(parseInline("see ![a pic](img/a.png) now")).toEqual([
      { type: "text", value: "see " },
      { type: "image", alt: "a pic", src: "img/a.png", fallback: [{ type: "text", value: "!" }, { type: "file", path: "img/a.png", children: [{ type: "text", value: "a pic" }] }] },
      { type: "text", value: " now" },
    ]);
    expect(parseInline("![x](https://a.dev/x.png)")[0]).toMatchObject({ type: "image", fallback: [{ type: "text", value: "!" }, { type: "link", href: "https://a.dev/x.png" }] });
  });
});

describe("file paths in output", () => {
  const LOG = "/tmp/editor-shot/t00000.png (1600, 1000) -> (1255, 960)\ndisplay image 1: [image/png]";
  const render = (element: ReturnType<typeof createElement>, open: ((path: string) => void) | null): string => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    const error = console.error;
    console.error = (...args: unknown[]) => { if (!String(args[0]).includes("useLayoutEffect")) error(...args); };
    try {
      return renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(OpenFileContext.Provider, { value: open, children: element }) }));
    } finally {
      console.error = error;
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  };
  const opener = (): void => {};

  it("opens the files a log in a plain code block names, and leaves code in a language alone", () => {
    const plain = render(createElement(Markdown, { children: `\`\`\`\n${LOG}\n\`\`\`` }), opener);
    expect(plain).toMatch(/<button type="button" class="markdown-file(?:\s[^"]*)?" title="Open \/tmp\/editor-shot\/t00000\.png">\/tmp\/editor-shot\/t00000\.png<\/button> \(1600, 1000\)/);
    expect(plain).not.toContain("Open image/png");
    const code = render(createElement(Markdown, { children: "```ts\nimport { a } from \"./lib/a.ts\";\n```" }), opener);
    expect(code).not.toContain("markdown-file");
    expect(render(createElement(Markdown, { children: "```rust\ninclude_str!(\"./private/key.pem\");\n```" }), opener)).not.toContain("markdown-file");
    expect(render(createElement(Markdown, { children: `\`\`\`log\n${LOG}\n\`\`\`` }), opener)).toContain("markdown-file");
    expect(render(createElement(Markdown, { children: `\`\`\`\n${LOG}\n\`\`\`` }), null)).not.toContain("markdown-file");
  });

  it("links a tool output's paths, keeping its text, and leaves a huge output plain", () => {
    const html = render(createElement("pre", null, linkFilePaths(LOG, opener)), opener);
    expect(html).toMatch(/^<pre><button type="button" class="markdown-file(?:\s[^"]*)?" title="Open \/tmp\/editor-shot\/t00000\.png">\/tmp\/editor-shot\/t00000\.png<\/button> \(1600, 1000\) -&gt; \(1255, 960\)\ndisplay image 1: \[image\/png\]<\/pre>$/);
    expect(linkFilePaths("no paths here", opener)).toBe("no paths here");
    const huge = `${"x".repeat(FILE_LINK_LIMIT)} /tmp/a/b.png`;
    expect(linkFilePaths(huge, opener)).toBe(huge);
    expect(linkFilePaths(LOG, null)).toBe(LOG);
    const listing = Array.from({ length: FILE_LINK_COUNT + 1 }, (_, i) => `/tmp/a/${i}.png`).join(" ");
    expect(linkFilePaths(listing, opener)).toBe(listing);
  });

  it("measures a code block's links by the whole block, not line by line", () => {
    const dense = Array.from({ length: 20 }, () => "/tmp/a.png ".repeat(1_500).trim()).join("\n");
    expect(dense.length).toBeGreaterThan(FILE_LINK_LIMIT);
    const html = render(createElement(HighlightedCode, { code: dense, language: null, open: opener }), opener);
    expect(html).not.toContain("markdown-file");
    const few = render(createElement(HighlightedCode, { code: "/tmp/a.png\n/tmp/b.png", language: null, open: opener }), opener);
    expect(few.match(/markdown-file/g)).toHaveLength(2);
  });
});

describe("a reply still streaming", () => {
  const heal = (source: string): MarkdownBlock[] => parseMarkdown(healStreamingMarkdown(source));
  /** Every word drawn as text, never as code: what a reader would see as raw marks. */
  const plainWords = (blocks: MarkdownBlock[]): string[] => {
    const words: string[] = [];
    const inline = (nodes: InlineNode[]): void => {
      for (const node of nodes) {
        if (node.type === "text") words.push(node.value);
        else if (node.type === "strong" || node.type === "em" || node.type === "del" || node.type === "link" || node.type === "file") inline(node.children);
      }
    };
    for (const block of blocks) {
      if (block.type === "paragraph") block.lines.forEach(inline);
      else if (block.type === "heading") inline(block.content);
      else if (block.type === "list") for (const item of block.items) inline(item.content);
      else if (block.type === "blockquote") words.push(...plainWords(block.blocks));
    }
    return words;
  };

  it("closes a mark still waiting for its closer on the last line", () => {
    expect(heal("hello **bold text still coming")).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "hello " }, { type: "strong", children: [{ type: "text", value: "bold text still coming" }] }]] }]);
    expect(heal("use `run tes")).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "use " }, { type: "code", value: "run tes" }]] }]);
    expect(heal("- ~~old")).toMatchObject([{ type: "list", items: [{ content: [{ type: "del", children: [{ type: "text", value: "old" }] }] }] }]);
    expect(heal("**bold `code")).toEqual([{ type: "paragraph", lines: [[{ type: "strong", children: [{ type: "text", value: "bold " }, { type: "code", value: "code" }] }]] }]);
  });

  it("shows a link's words while its address arrives, and holds back an image until it is whole", () => {
    expect(heal("see [the docs](https://example.com/pa")).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "see the docs" }]] }]);
    expect(heal("see ![a chart](charts/a.pn")).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "see " }]] }]);
  });

  it("holds back a mark nothing follows yet", () => {
    for (const tail of ["**", "*", "_", "~", "`"]) expect(healStreamingMarkdown(`hello ${tail}`)).toBe("hello ");
    expect(healStreamingMarkdown("para\n``")).toBe("para\n");
  });

  it("leaves code, formulas and marks that open nothing as written", () => {
    for (const source of ["```py\nx = **a", "> ```\n> x = **a", "$$\nx **y", "2 * 3", "snake_case_na", "array[i", "x [a] y", "\\*not", "see https://example.com/_drafts/*",
      "the price is $a*b$ and then", "\\(a*b\\) and then", "**https://example.com** and more", "apps/web/src/*.ts and more", "*.test.ts files", "a*b and c", "call arr[0](args with more", "done **bold** and `c` and [l](https://a.b)."]) {
      expect(healStreamingMarkdown(source)).toBe(source);
    }
    expect(healStreamingMarkdown("```\ncode\n```\n**after")).toBe("```\ncode\n```\n**after**");
    // a fence or formula as parseMarkdown reads it: a no-break space after `>`, `\r` line ends, a quote that ended, a formula's own closer
    for (const source of [">\u00a0```js\n> // **bold", "Intro\r```js\rconst x = `1", "$$\na \\]\ny = **z", "Product: \\(a *", "See <https://example.com/a*"]) {
      expect(healStreamingMarkdown(source)).toBe(source.replace(/\r/g, "\n"));
    }
    expect(healStreamingMarkdown("> ```js\n> a\n**result")).toBe("> ```js\n> a\n**result**");
    expect(healStreamingMarkdown("$$\nx^2\n$$\n**result")).toBe("$$\nx^2\n$$\n**result**");
  });

  it("heals bold after a letter or onto a quote, and a link whose words would read as more than words as a link to nowhere", () => {
    expect(healStreamingMarkdown("이것은**중요")).toBe("이것은**중요**");
    expect(healStreamingMarkdown('**"quoted')).toBe('**"quoted**');
    expect(healStreamingMarkdown("2**10 and")).toBe("2**10 and");
    expect(heal("[# Heading](https://exa")).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "# Heading" }]] }]);
    expect(heal("[Site: <https://a.example>](https://b.example/")).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "Site: <https://a.example>" }]] }]);
    expect(heal("See ![diagram")).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "See " }]] }]);
  });

  it("never shows a mark as text at any point of a reply, and draws the whole reply as it is", () => {
    const reply = "Run **bun test** first, then read [the guide](https://example.com/guide) and `apps/web/src/app.ts`.\n\n- **Fast** path uses ~~old~~ new code\n- see _notes_ here";
    for (let end = 1; end <= reply.length; end += 1) {
      const shown = plainWords(heal(reply.slice(0, end))).join("");
      for (const mark of ["**", "~", "`", "](", "_"]) expect({ end, shown, has: shown.includes(mark) }).toEqual({ end, shown, has: false });
    }
    expect(healStreamingMarkdown(reply)).toBe(reply);
  });

  it("leaves a streaming nested-item code fence untouched, and resumes healing once a matching closer ends it", () => {
    const beforeFence = "   - Two ways:\n     - **A**: run this:\n";
    const head = `${beforeFence}       \`\`\`bash\n`;
    expect(healStreamingMarkdown(`${head}       echo "**`)).toBe(`${head}       echo "**`);
    expect(healStreamingMarkdown(`${head}       echo \`date`)).toBe(`${head}       echo \`date`);
    const boldBlock = ((heal(`${head}       echo "**`)[0] as ListBlock).items[0]!.blocks?.[0] as ListBlock).items[0]!.blocks?.[0];
    expect(boldBlock).toEqual({ type: "code", language: "bash", value: 'echo "**' });
    const tickBlock = ((heal(`${head}       echo \`date`)[0] as ListBlock).items[0]!.blocks?.[0] as ListBlock).items[0]!.blocks?.[0];
    expect(tickBlock).toEqual({ type: "code", language: "bash", value: "echo `date" });

    // Opening and closing fence lines inside a nested list item, and a 4-space fence under a first-level item
    expect(healStreamingMarkdown(`${beforeFence}       \`\``)).toBe(beforeFence);
    expect(healStreamingMarkdown(`${beforeFence}       \`\`\`bash`)).toBe(`${beforeFence}       \`\`\`bash`);
    expect(healStreamingMarkdown(`${head}       echo hi\n       \`\`\``)).toBe(`${head}       echo hi\n       \`\`\``);
    expect(healStreamingMarkdown('- item\n    ```sh\n    echo "**')).toBe('- item\n    ```sh\n    echo "**');

    // Longer closing fences end the block for streaming heal; shorter closers do not
    expect(healStreamingMarkdown(`${head}       echo hi\n       \`\`\`\`\n       **after`)).toBe(`${head}       echo hi\n       \`\`\`\`\n       **after**`);
    expect(healStreamingMarkdown("```ts\necho hi\n````\n**after")).toBe("```ts\necho hi\n````\n**after**");
    expect(healStreamingMarkdown('````md\n```\necho "**')).toBe('````md\n```\necho "**');
    expect(healStreamingMarkdown("````md\n```\n````\n**after")).toBe("````md\n```\n````\n**after**");
    expect(healStreamingMarkdown(`${beforeFence}       \`\`\`\`md\n       \`\`\`\n       echo "**`)).toBe(`${beforeFence}       \`\`\`\`md\n       \`\`\`\n       echo "**`);
    expect(healStreamingMarkdown(`${beforeFence}       \`\`\`\`md\n       \`\`\`\n       \`\`\`\`\`\n       **after`)).toBe(`${beforeFence}       \`\`\`\`md\n       \`\`\`\n       \`\`\`\`\`\n       **after**`);

    // Nested-item fence inside a blockquote, and a 4-space backtick line outside any list
    expect(healStreamingMarkdown('> - Two ways:\n>   - A:\n>     ```bash\n>     echo "**')).toBe('> - Two ways:\n>   - A:\n>     ```bash\n>     echo "**');
    expect(healStreamingMarkdown("> - Two ways:\n>   - A:\n>     ```bash\n>     echo hi\n**outside")).toBe("> - Two ways:\n>   - A:\n>     ```bash\n>     echo hi\n**outside**");
    expect(healStreamingMarkdown("Intro\n\n    ```not-a-fence\n\n**after")).toBe("Intro\n\n    ```not-a-fence\n\n**after**");
  });

});

describe("a table cell's <br>", () => {
  const cell = (source: string) => {
    const [table] = parseMarkdown(`| h | i |\n| --- | --- |\n| ${source} | x |`);
    if (table?.type !== "table") throw new Error("no table");
    return tableCellBreaks(table.rows[0]![0]!);
  };

  it("breaks the line in the cell's text, and keeps the bold, emphasis, strikethrough and link around it", () => {
    expect(cell("A<br>B")).toEqual([{ type: "text", value: "A\nB" }]);
    expect(cell("**A<br>B**")).toEqual([{ type: "strong", children: [{ type: "text", value: "A\nB" }] }]);
    expect(cell("*A<br>B*")).toEqual([{ type: "em", children: [{ type: "text", value: "A\nB" }] }]);
    expect(cell("~~A<br>B~~")).toEqual([{ type: "del", children: [{ type: "text", value: "A\nB" }] }]);
    expect(cell("[A<br>B](https://example.com)")).toEqual([{ type: "link", href: "https://example.com", children: [{ type: "text", value: "A\nB" }] }]);
    expect(cell("**A**<br>[L](https://e.x)")).toEqual([{ type: "strong", children: [{ type: "text", value: "A" }] }, { type: "text", value: "\n" },
      { type: "link", href: "https://e.x", children: [{ type: "text", value: "L" }] }]);
  });

  it("reads <br/>, <br /> and any case, with the spaces around them", () => {
    expect(cell("A <br/> B<BR />C<Br>D")).toEqual([{ type: "text", value: "A\nB\nC\nD" }]);
  });

  it("leaves a code span, math and an escaped <br> as written", () => {
    expect(cell("`a<br>b`")).toEqual([{ type: "code", value: "a<br>b" }]);
    expect(cell("$a<br>b$")).toEqual([{ type: "math", value: "a<br>b", dollar: true }]);
    expect(cell("\\(a<br>b\\)")).toEqual([{ type: "math", value: "a<br>b" }]);
    expect(cell("\\<br>x")).toEqual([{ type: "text", value: "\\<br>x" }]);
    expect(cell("a<br>b")).toEqual([{ type: "text", value: "a\nb" }]);
    expect(cell("a\\<br>b")).toEqual([{ type: "text", value: "a\\<br>b" }]);
    expect(cell("a\\\\<br>b")).toEqual([{ type: "text", value: "a\\\\\nb" }]);
    expect(cell("a\\\\\\<br>b")).toEqual([{ type: "text", value: "a\\\\\\<br>b" }]);
  });

  it("changes neither the parse nor a cell with no <br>, an escaped pipe's cell included", () => {
    const source = "| a \\| b | **c** |\n| --- | --- |\n| x<br>y | 2 |";
    const [table] = parseMarkdown(source);
    if (table?.type !== "table") throw new Error("no table");
    // the parse keeps the cell as written: readers matching it against a screen see what the agent wrote
    expect(table.rows[0]![0]).toEqual([{ type: "text", value: "x<br>y" }]);
    // a cell without one comes back as it was (the escaped pipe stays in its header cell)
    for (const header of table.header) expect(tableCellBreaks(header)).toEqual(header);
    expect(table.header.length).toBe(2);
  });

  it("leaves a file Preview's cells as CommonMark reads them: an escaped \\<br> and &lt;br&gt; stay text there", () => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    let html: string;
    try {
      const blocks = parsePreviewMarkdown("| a | b |\n| --- | --- |\n| A\\<br>B | A&lt;br&gt;B |");
      html = renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(ParsedMarkdown, { blocks }) }));
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
    const cells = [...html.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((cell) => cell[1]!.replace(/<[^>]+>/g, ""));
    expect(cells).toEqual(["A&lt;br&gt;B", "A&lt;br&gt;B"]);
  });

  it("draws the break inside the cell's own markup", () => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    let html: string;
    try {
      html = renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(Markdown, { children: "| h | i |\n| --- | --- |\n| **A<br>B** [L<br>M](https://example.com) `c<br>d` | x |" }) }));
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
    expect(html).toContain("<strong><span>A\nB</span></strong>");
    const link = /<a [^>]*href="https:\/\/example\.com"[\s\S]*?<\/a>/.exec(html)?.[0] ?? "";
    expect(link.replace(/<[^>]+>/g, "")).toBe("L\nM");
    expect(html).toContain("c&lt;br&gt;d");
  });

  it("normalizes image alt text alongside fallback while leaving code spans, math and escaped breaks as written", () => {
    expect(cell("![A<br>B](missing.png)")).toMatchObject([{ type: "image", alt: "A\nB" }]);
    expect(cell("![`a<br>b` $c<br>d$ e\\<br>f g<br>h](missing.png)")).toMatchObject([{ type: "image", alt: "`a<br>b` $c<br>d$ e\\<br>f g\nh" }]);
    expect(cell("![**`a<br>b`** *$c<br>d$* ~~x<br>y `e<br>f`~~](missing.png)")).toMatchObject([
      { type: "image", alt: "**`a<br>b`** *$c<br>d$* ~~x\ny `e<br>f`~~" },
    ]);
    expect(tableCellBreaks([{ type: "image", alt: "[a<br>b `c<br>d`](https://example.com)", src: "missing.png", fallback: [] }])).toMatchObject([
      { type: "image", alt: "[a\nb `c<br>d`](https://example.com)" },
    ]);
  });

  it("scopes cell line-break styling to chat tables and keeps leading breaks outside nowrap link leads", () => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    let chatHtml: string;
    let previewHtml: string;
    try {
      chatHtml = renderToStaticMarkup(createElement(SettingsProvider, {
        children: createElement(Markdown, { children: "| h | i |\n| --- | --- |\n| [<br>Title](https://example.com) | x |" }),
      }));
      const blocks = parsePreviewMarkdown("| h | i |\n| --- | --- |\n| A&#10;B | x |");
      previewHtml = renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(ParsedMarkdown, { blocks }) }));
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
    expect(chatHtml).toContain('data-cell-breaks=""');
    expect(previewHtml).not.toContain("data-cell-breaks");
    expect(chatHtml).not.toMatch(/<span class="markdown-link-lead(?:\s[^"]*)?"><span class="markdown-link-icon is-web(?:\s[^"]*)?" aria-hidden="true">/);
    expect(chatHtml).toContain("<span>\nTitle</span>");
  });

  it("handles backslash parity consistently across escaped pipes, <br>, and inline formatting", () => {
    const cases: [string, string][] = [
      ["a<br>b", "a\nb"],
      ["a\\<br>b", "a\\<br>b"],
      ["a\\\\<br>b", "a\\\\\nb"],
      ["a\\\\\\<br>b", "a\\\\\\<br>b"],
      ["**a\\\\<br>b**", "a\\\\\nb"],
    ];
    for (const [input, expected] of cases) {
      const nodes = cell(input);
      const text = nodes[0]?.type === "strong" ? (nodes[0].children[0] as { value: string }).value : (nodes[0] as { value: string }).value;
      expect(text).toBe(expected);
    }
  });

  it("keeps ordered list numbering across a heading followed by an indented quote, and ignores non-ATX indented headings", () => {
    const withQuote = parseMarkdown("1. first\n   ## Title ##\n   > quote\n1. second");
    expect(withQuote).toHaveLength(1);
    const list = withQuote[0] as ListBlock;
    expect(list.type).toBe("list");
    expect(list.items).toHaveLength(2);
    expect(list.items[0]!.blocks).toMatchObject([
      { type: "heading", level: 2, content: [{ type: "text", value: "Title" }] },
      { type: "blockquote", blocks: [{ type: "paragraph", lines: [[{ type: "text", value: "quote" }]] }] },
    ]);

    const withOutdentedQuote = parseMarkdown("1. first\n   ## Title\n   > inside\n  > outside\n1. second");
    expect(withOutdentedQuote).toHaveLength(3);
    expect(withOutdentedQuote[0]).toMatchObject({
      type: "list",
      items: [{ blocks: [{ type: "heading", level: 2 }, { type: "blockquote", blocks: [{ type: "paragraph", lines: [[{ type: "text", value: "inside" }]] }] }] }],
    });
    expect(withOutdentedQuote[1]).toMatchObject({
      type: "blockquote",
      blocks: [{ type: "paragraph", lines: [[{ type: "text", value: "outside" }]] }],
    });

    // 4 spaces (after a 5-col marker) and tab+space are rejected by top-level ATX_HEADING, so they do not split the list
    const fourSpaces = parseMarkdown("100. first\n    ## Not Top Heading\n101. second");
    expect(fourSpaces).toHaveLength(1);
    expect((fourSpaces[0] as ListBlock).items).toHaveLength(2);
    const tabIndent = parseMarkdown("1. first\n \t## Not Top Heading\n2. second");
    expect(tabIndent).toHaveLength(1);
    expect((tabIndent[0] as ListBlock).items).toHaveLength(2);
  });

  it("scans long runs of spaces in linear time", () => {
    const nodes = linear((size) => `${" ".repeat(size)}<foo>`, 40_000, (value) => tableCellBreaks([{ type: "text", value }]));
    expect(nodes).toEqual([{ type: "text", value: `${" ".repeat(40_000)}<foo>` }]);
  });
});
