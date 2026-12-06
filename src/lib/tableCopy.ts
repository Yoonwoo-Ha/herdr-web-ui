import type { InlineNode } from "../../shared/markdown.ts";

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
  return cell.replace(/\r\n?|\n/g, " ").trim().replace(/[\\|`*_[\]~<>]/g, "\\$&");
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
  const cleaned = cell.replace(/\r?\n/g, " ").trim();
  if (/[",\r\n]/.test(cleaned)) return `"${cleaned.replace(/"/g, '""')}"`;
  return cleaned;
}

export function tableToCsv(header: readonly (readonly InlineNode[])[], rows: readonly (readonly (readonly InlineNode[])[])[]): string {
  const head = header.map((cell) => escapeCsvCell(inlinePlain(cell))).join(",");
  const body = rows.map((row) => header.map((_, index) => escapeCsvCell(inlinePlain(row[index] ?? []))).join(","));
  return [head, ...body].join("\n");
}
