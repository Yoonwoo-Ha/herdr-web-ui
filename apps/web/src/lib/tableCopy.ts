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

function collapseAsciiWhitespace(cell: string): string {
  return cell.replace(/[ \t\r\n\f]+/g, " ").replace(/^ | $/g, "");
}

function escapeMarkdownCell(cell: string, preserveBreaks: boolean): string {
  // a line break in a chat cell (the <br> it was written with, tableCellBreaks) goes back as <br>, one that starts or ends
  // the cell included: each line is trimmed and escaped, the cell as a whole is not trimmed past its breaks.
  // Preview tables do not render raw newlines as line breaks, so collapse ASCII whitespace to spaces when preserveBreaks is false.
  if (!preserveBreaks) return collapseAsciiWhitespace(cell).replace(/[\\|`*_[\]~<>]/g, "\\$&");
  return cell.split(/\r\n?|\n/).map((line) => line.trim().replace(/[\\|`*_[\]~<>]/g, "\\$&")).join("<br>");
}

export function tableToMarkdown(header: readonly (readonly InlineNode[])[], rows: readonly (readonly (readonly InlineNode[])[])[], preserveBreaks = true): string {
  const head = header.map((cell) => escapeMarkdownCell(inlinePlain(cell), preserveBreaks));
  const sep = head.map(() => "---");
  const body = rows.map((row) => header.map((_, index) => escapeMarkdownCell(inlinePlain(row[index] ?? []), preserveBreaks)));
  return [
    `| ${head.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...body.map((cells) => `| ${cells.join(" | ")} |`),
  ].join("\n");
}

function escapeCsvCell(cell: string, preserveBreaks: boolean): string {
  // a chat cell's line breaks stay, inside its quotes, one that starts or ends it included: a spreadsheet takes them as
  // lines of one cell. Each line is trimmed, as a cell with no break was.
  const cleaned = preserveBreaks
    ? cell.split(/\r\n?|\n/).map((line) => line.trim()).join("\n")
    : collapseAsciiWhitespace(cell);
  if (/[",\r\n]/.test(cleaned)) return `"${cleaned.replace(/"/g, '""')}"`;
  return cleaned;
}

export function tableToCsv(header: readonly (readonly InlineNode[])[], rows: readonly (readonly (readonly InlineNode[])[])[], preserveBreaks = true): string {
  const head = header.map((cell) => escapeCsvCell(inlinePlain(cell), preserveBreaks)).join(",");
  const body = rows.map((row) => header.map((_, index) => escapeCsvCell(inlinePlain(row[index] ?? []), preserveBreaks)).join(","));
  return [head, ...body].join("\n");
}
