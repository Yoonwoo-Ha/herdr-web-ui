import { describe, expect, it } from "bun:test";
import { parseMarkdown } from "../../shared/markdown.ts";
import { extractMarkdownAlert } from "./markdownAlerts.ts";

describe("extractMarkdownAlert", () => {
  it("extracts GFM alert kinds and strips the marker from standalone or inline first lines", () => {
    const blocks = parseMarkdown("> [!WARNING]\n> Dropping the key breaks retries.");
    expect(blocks[0]?.type).toBe("blockquote");
    const alert = blocks[0]?.type === "blockquote" ? extractMarkdownAlert(blocks[0].blocks) : null;
    expect(alert?.kind).toBe("warning");
    expect(alert?.blocks).toHaveLength(1);
    expect(alert?.blocks[0]).toEqual({
      type: "paragraph",
      lines: [[{ type: "text", value: "Dropping the key breaks retries." }]],
    });

    const inline = parseMarkdown("> [!TIP] Use a fake clock for deterministic retries.");
    const tip = inline[0]?.type === "blockquote" ? extractMarkdownAlert(inline[0].blocks) : null;
    expect(tip?.kind).toBe("tip");
    expect(tip?.blocks[0]).toEqual({
      type: "paragraph",
      lines: [[{ type: "text", value: "Use a fake clock for deterministic retries." }]],
    });
  });

  it("leaves plain blockquotes untouched", () => {
    const blocks = parseMarkdown("> Just a normal quote.");
    const alert = blocks[0]?.type === "blockquote" ? extractMarkdownAlert(blocks[0].blocks) : null;
    expect(alert).toBeNull();
  });
});
