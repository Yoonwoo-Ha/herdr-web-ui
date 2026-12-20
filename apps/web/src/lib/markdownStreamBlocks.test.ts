import { describe, expect, it } from "bun:test";

import { parseMarkdown } from "../../../../packages/protocol/markdown.ts";
import { splitStreamingMarkdownBlocks } from "./markdownStreamBlocks.ts";

describe("splitStreamingMarkdownBlocks", () => {
  it("handles empty, whitespace-only, and single-block sources", () => {
    expect(splitStreamingMarkdownBlocks("")).toEqual([]);
    expect(splitStreamingMarkdownBlocks("   \n\n\t\n")).toEqual([]);
    expect(splitStreamingMarkdownBlocks("Hello world")).toEqual(["Hello world"]);
    expect(splitStreamingMarkdownBlocks("\n\nHello world\n\n")).toEqual(["Hello world"]);
  });

  it("splits top-level paragraphs across LF and CRLF blank lines", () => {
    expect(splitStreamingMarkdownBlocks("First para\n\nSecond para\n\n\nThird para")).toEqual([
      "First para",
      "Second para",
      "Third para",
    ]);
    expect(splitStreamingMarkdownBlocks("First\r\n\r\nSecond\r\n\r\nThird")).toEqual([
      "First",
      "Second",
      "Third",
    ]);
  });

  it("keeps blank lines inside 3-backtick fences without splitting, and falls back to whole-document parse on tilde or 4+-backtick fences", () => {
    const backtick = [
      "Intro paragraph.",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "Outro paragraph.",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(backtick)).toEqual([
      "Intro paragraph.",
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
      "Outro paragraph.",
    ]);

    const tilde = [
      "Before",
      "",
      "~~~python",
      "def f():",
      "",
      "    return 1",
      "~~~",
      "",
      "After",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(tilde)).toBeNull();
  });

  it("matches parseMarkdown strictly for four-backtick lines so streamed and remounted ASTs never diverge", () => {
    const fourTickOpener = [
      "````markdown",
      "Example:",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "````",
      "",
      "Done.",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(fourTickOpener)).toBeNull();

    const fourTickInsideThree = [
      "```markdown",
      "example",
      "````",
      "",
      "Following paragraph.",
    ].join("\n");
    const blocks = splitStreamingMarkdownBlocks(fourTickInsideThree);
    expect(blocks).not.toBeNull();
    expect(blocks!.flatMap((chunk) => parseMarkdown(chunk))).toEqual(parseMarkdown(fourTickInsideThree));
  });

  it("keeps an unclosed streaming fence intact while splitting settled prefix blocks", () => {
    const streamingFence = [
      "First settled paragraph.",
      "",
      "```ts",
      "function run() {",
      "",
      "  return true;",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(streamingFence)).toEqual([
      "First settled paragraph.",
      "```ts\nfunction run() {\n\n  return true;",
    ]);
  });

  it("does not treat inline triple-backtick code spans as opening a code fence", () => {
    const inlineTicks = "Use ```code``` inline.\n\nNext paragraph.";
    expect(splitStreamingMarkdownBlocks(inlineTicks)).toEqual([
      "Use ```code``` inline.",
      "Next paragraph.",
    ]);
  });

  it("keeps multi-paragraph list items, loose lists, and indented code inside list items together", () => {
    const multiParaList = [
      "Intro",
      "",
      "- First item",
      "",
      "  Second paragraph of first item",
      "",
      "    ```ts",
      "    const x = 1;",
      "",
      "    const y = 2;",
      "    ```",
      "",
      "- Second item",
      "",
      "Outro",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(multiParaList)).toEqual([
      "Intro",
      "- First item\n\n  Second paragraph of first item\n\n    ```ts\n    const x = 1;\n\n    const y = 2;\n    ```\n\n- Second item",
      "Outro",
    ]);

    const tabContinuation = "1. Step one\n\n\tMore detail for step one\n\n2. Step two\n\nSummary";
    expect(splitStreamingMarkdownBlocks(tabContinuation)).toEqual([
      "1. Step one\n\n\tMore detail for step one\n\n2. Step two",
      "Summary",
    ]);
  });

  it("keeps siblings together across a tab and a single space", () => {
    const source = "\t1. one\n\n 1. two";
    expect(splitStreamingMarkdownBlocks(source)).toEqual([source]);
    expect(parseMarkdown(source)).toHaveLength(1);
  });

  it("tracks a new list one column deeper before a blank line", () => {
    const source = " 1. outer\n  1. one\n\n  1. two";
    const blocks = splitStreamingMarkdownBlocks(source);
    expect(blocks).toEqual([source]);
    expect(blocks!.flatMap((block) => parseMarkdown(block))).toEqual(parseMarkdown(source));
  });

  it("uses the parser's list-marker indentation when a tab-indented list continues into a spaced nested item", () => {
    const nested = "\t1. one\n  \n   1. two\n\nAfter";
    const blocks = splitStreamingMarkdownBlocks(nested);
    expect(blocks).toEqual(["\t1. one\n  \n   1. two", "After"]);
    expect(blocks!.flatMap((chunk) => parseMarkdown(chunk))).toEqual(parseMarkdown(nested));

    const notNested = "\t1. one\n\n  1. two";
    const separateBlocks = splitStreamingMarkdownBlocks(notNested);
    expect(separateBlocks).toEqual(["\t1. one", "  1. two"]);
    expect(separateBlocks!.flatMap((chunk) => parseMarkdown(chunk))).toEqual(parseMarkdown(notNested));
  });

  it("keeps continuing blockquotes together while splitting a paragraph before a blockquote", () => {
    expect(splitStreamingMarkdownBlocks("> Quote one\n\n> Quote two\n\nAfter")).toEqual([
      "> Quote one\n\n> Quote two",
      "After",
    ]);
    expect(splitStreamingMarkdownBlocks("Intro paragraph\n\n> Quoted line\n\nOutro")).toEqual([
      "Intro paragraph",
      "> Quoted line",
      "Outro",
    ]);
  });

  it("bails out (returns null) on reference link definitions, footnotes, and spanning HTML comments", () => {
    expect(splitStreamingMarkdownBlocks("See [guide][g].\n\n[g]: https://example.com")).toBeNull();
    expect(splitStreamingMarkdownBlocks("See [guide][g].\n\n  [g]: https://example.com")).toBeNull();
    expect(splitStreamingMarkdownBlocks("See [guide][g].\n\n[g]:\n  https://example.com")).toBeNull();
    expect(splitStreamingMarkdownBlocks("Claim[^1].\n\n[^1]: Footnote body")).toBeNull();
    expect(splitStreamingMarkdownBlocks("Claim[^note].\n\n[^note]:compact")).toBeNull();
    expect(splitStreamingMarkdownBlocks("Before\n\n<!-- start\n\nend -->\n\nAfter")).toBeNull();
    expect(splitStreamingMarkdownBlocks("Before\n\n<!-- unclosed\n\nstill streaming")).toBeNull();
  });

  it("does not falsely bail out on definitions inside code fences or non-spanning HTML comments", () => {
    const refInFence = [
      "Intro",
      "",
      "```md",
      "[docs]: https://example.com",
      "[^1]: footnote",
      "<!-- comment",
      "",
      "still in fence -->",
      "```",
      "",
      "After",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(refInFence)).toEqual([
      "Intro",
      "```md\n[docs]: https://example.com\n[^1]: footnote\n<!-- comment\n\nstill in fence -->\n```",
      "After",
    ]);

    const inlineComment = "Before\n\n<!-- single line -->\n\nAfter";
    expect(splitStreamingMarkdownBlocks(inlineComment)).toEqual([
      "Before",
      "<!-- single line -->",
      "After",
    ]);

    const multiLineNoBlank = "Before\n\n<!--\nline 1\nline 2\n-->\n\nAfter";
    expect(splitStreamingMarkdownBlocks(multiLineNoBlank)).toEqual([
      "Before",
      "<!--\nline 1\nline 2\n-->",
      "After",
    ]);

    const inlineCodeComment = "Mention `<!--` in inline code.\n\nNext paragraph.";
    expect(splitStreamingMarkdownBlocks(inlineCodeComment)).toEqual([
      "Mention `<!--` in inline code.",
      "Next paragraph.",
    ]);
  });

  it("preserves exact parseMarkdown AST parity across complex multi-block documents", () => {
    const doc = [
      "# Heading",
      "",
      "First paragraph with **bold** and `inline`.",
      "",
      "1. Ordered one",
      "",
      "   Continuation paragraph",
      "",
      "2. Ordered two",
      "",
      "> Blockquote first",
      "",
      "> Blockquote second",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "---",
      "",
      "Final paragraph.",
    ].join("\n");

    const blocks = splitStreamingMarkdownBlocks(doc);
    expect(blocks).not.toBeNull();
    expect(blocks!.length).toBeGreaterThanOrEqual(6);
    expect(blocks!.flatMap((chunk) => parseMarkdown(chunk))).toEqual(parseMarkdown(doc));
  });
});
