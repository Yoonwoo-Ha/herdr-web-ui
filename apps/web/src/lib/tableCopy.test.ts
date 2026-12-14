import { describe, expect, it } from "bun:test";
import { parseMarkdown, type InlineNode } from "../../../../packages/protocol/markdown.ts";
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
