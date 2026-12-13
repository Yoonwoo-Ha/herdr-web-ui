import type { InlineNode } from "../../../../packages/protocol/markdown.ts";

function inlinePlain(nodes: readonly InlineNode[]): string {
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "code":
      case "math":
        out += node.value;
        break;
      case "image":
        out += node.alt;
        break;
      case "file":
        out += node.path;
        break;
      case "strong":
      case "em":
      case "del":
      case "link":
        out += inlinePlain(node.children);
        break;
    }
  }
  return out;
}

function escapeMarkdownCell(cell: string): string {
  // a line break in a cell (the <br> it was written with, tableCellBreaks) goes back as <br>, one that starts or ends
  // the cell included: each line is trimmed and escaped, the cell as a whole is not trimmed past its breaks
  return cell.split(/\r\n?|\n/).map((line) => line.trim().replace(/[\\|`*_[\]~<>]/g, "\\$&")).join("<br>");
}

export function tableToMarkdown(header: readonly (readonly InlineNode[])[], rows: readonly (readonly (readonly InlineNode[])[])[]): string {
  const head = header.map((cell) => escapeMarkdownCell(inlinePlain(cell)));
  const sep = head.map(() => "---");
  const body = rows.map((row) => header.map((_, index) => escapeMarkdownCell(inlinePlain(row[index] ?? []))));
  return [
    `| ${head.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...body.map((cells) => `| ${cells.join(" | ")} |`),
  ].join("\n");
}

function escapeCsvCell(cell: string): string {
  // a cell's line breaks stay, inside its quotes, one that starts or ends it included: a spreadsheet takes them as
  // lines of one cell. Each line is trimmed, as a cell with no break was.
  const cleaned = cell.split(/\r\n?|\n/).map((line) => line.trim()).join("\n");
  if (/[",\r\n]/.test(cleaned)) return `"${cleaned.replace(/"/g, '""')}"`;
  return cleaned;
}

export function tableToCsv(header: readonly (readonly InlineNode[])[], rows: readonly (readonly (readonly InlineNode[])[])[]): string {
  const head = header.map((cell) => escapeCsvCell(inlinePlain(cell))).join(",");
  const body = rows.map((row) => header.map((_, index) => escapeCsvCell(inlinePlain(row[index] ?? []))).join(","));
  return [head, ...body].join("\n");
}
