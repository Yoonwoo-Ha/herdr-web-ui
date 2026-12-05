import { describe, expect, it } from "bun:test";
import { parseMarkdown } from "../../shared/markdown.ts";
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

  it("serializes table blocks cleanly to RFC-4180 CSV", () => {
    expect(tableToCsv(block.header, block.rows)).toBe(
      'Name,Note\napi,"handles A, B"\nweb,"says ""hi"""',
    );
  });
});
