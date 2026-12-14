import { describe, expect, it } from "bun:test";
import { parseMarkdown, tableCellBreaks, type InlineNode } from "../../../../packages/protocol/markdown.ts";
import { parsePreviewMarkdown } from "./markdownCommonmark.ts";
import { tableToCsv, tableToMarkdown } from "./tableCopy.ts";

describe("tableCopy", () => {
  const md = "| Name | Note |\n| --- | --- |\n| `api` | handles A, B |\n| web | says \"hi\" |";
  const block = parseMarkdown(md).find((b) => b.type === "table")!;
  if (block.type !== "table") throw new Error("expected table");

  it("serializes table blocks cleanly to Markdown", () => {
    expect(tableToMarkdown(block.header, block.rows)).toBe(
      "| Name | Note |\n| --- | --- |\n| api | handles A, B |\n| web | says \"hi\" |",
    );
  });

  it("escapes backslashes, pipes, and markdown-active characters so cells round-trip cleanly", () => {
    const header: InlineNode[][] = [[{ type: "text", value: "A" }], [{ type: "text", value: "B" }]];
    const rows: InlineNode[][][] = [
      [[{ type: "text", value: "a\\|b" }], [{ type: "text", value: "*em* _u_ `code` [x](y) ~z~ <tag>" }]],
      [[{ type: "text", value: "trail\\" }], [{ type: "text", value: "x|y" }]],
    ];
    const serialized = tableToMarkdown(header, rows);
    expect(serialized).toBe(
      "| A | B |\n| --- | --- |\n| a\\\\\\|b | \\*em\\* \\_u\\_ \\`code\\` \\[x\\](y) \\~z\\~ \\<tag\\> |\n| trail\\\\ | x\\|y |",
    );
    const reparsed = parsePreviewMarkdown(serialized).find((b) => b.type === "table");
    expect(reparsed?.type).toBe("table");
    if (reparsed?.type !== "table") throw new Error("expected table");
    expect(reparsed.rows).toHaveLength(2);
    expect(reparsed.rows[0]).toEqual([
      [{ type: "text", value: "a\\|b" }],
      [{ type: "text", value: "*em* _u_ `code` [x](y) ~z~ <tag>" }],
    ]);
    expect(reparsed.rows[1]).toEqual([
      [{ type: "text", value: "trail\\" }],
      [{ type: "text", value: "x|y" }],
    ]);
  });

  it("copies the displayed label of file links in chat and preview tables", () => {
    const source = "| Item | Qty |\n| --- | --- |\n| [**Budget**](./docs/budget.csv) | 2 |";
    for (const parse of [parseMarkdown, parsePreviewMarkdown]) {
      const table = parse(source).find((b) => b.type === "table");
      if (table?.type !== "table") throw new Error("expected table");
      expect(tableToCsv(table.header, table.rows)).toBe("Item,Qty\nBudget,2");
      expect(tableToMarkdown(table.header, table.rows)).toBe("| Item | Qty |\n| --- | --- |\n| Budget | 2 |");
    }
  });

  it("serializes table blocks cleanly to RFC-4180 CSV", () => {
    expect(tableToCsv(block.header, block.rows)).toBe(
      'Name,Note\napi,"handles A, B"\nweb,"says ""hi"""',
    );
  });
});

describe("tableCopy, a cell's line break", () => {
  it("copies back as <br> in Markdown, each line escaped, and stays a line inside the CSV cell's quotes", () => {
    const header: InlineNode[][] = [[{ type: "text", value: "a\nb" }]];
    const rows: InlineNode[][][] = [[[{ type: "strong", children: [{ type: "text", value: "1*\n2" }] }]]];
    expect(tableToMarkdown(header, rows)).toBe("| a<br>b |\n| --- |\n| 1\\*<br>2 |");
    expect(tableToCsv(header, rows)).toBe('"a\nb"\n"1*\n2"');
  });

  it("keeps a break that starts or ends a cell, and trims each line as a cell with no break was", () => {
    const header: InlineNode[][] = [[{ type: "text", value: "\nleading" }], [{ type: "text", value: "trailing \n" }], [{ type: "text", value: "  plain  " }]];
    const rows: InlineNode[][][] = [[[{ type: "text", value: " a \n b " }], [{ type: "text", value: "\n" }], [{ type: "text", value: "x" }]]];
    expect(tableToMarkdown(header, rows)).toBe("| <br>leading | trailing<br> | plain |\n| --- | --- | --- |\n| a<br>b | <br> | x |");
    expect(tableToCsv(header, rows)).toBe('"\nleading","trailing\n",plain\n"a\nb","\n",x');
  });

  it("preserves image alt line breaks when copying a broken-cell table", () => {
    const [table] = parseMarkdown("| Shot | Note |\n| --- | --- |\n| ![A<br>B](missing.png) | ok |");
    if (table?.type !== "table") throw new Error("no table");
    const rows = table.rows.map((row) => row.map(tableCellBreaks));
    expect(tableToMarkdown(table.header, rows)).toBe("| Shot | Note |\n| --- | --- |\n| A<br>B | ok |");
    expect(tableToCsv(table.header, rows)).toBe('Shot,Note\n"A\nB",ok');
  });

  it("collapses raw newlines in Preview tables when preserveBreaks is false while preserving nonbreaking spaces", () => {
    const header: InlineNode[][] = [[{ type: "text", value: "Col" }]];
    const rows: InlineNode[][][] = [
      [[{ type: "text", value: "A\nB" }]],
      [[{ type: "text", value: "  A\u00A0\u00A0B\nC  " }]],
    ];
    expect(tableToMarkdown(header, rows, false)).toBe("| Col |\n| --- |\n| A B |\n| A\u00A0\u00A0B C |");
    expect(tableToCsv(header, rows, false)).toBe("Col\nA B\nA\u00A0\u00A0B C");
  });
});
