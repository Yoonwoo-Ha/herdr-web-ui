import type { InlineNode, MarkdownBlock } from "../../shared/markdown.ts";

export type MarkdownAlertKind = "note" | "tip" | "important" | "warning" | "caution";

export interface MarkdownAlert {
  readonly kind: MarkdownAlertKind;
  readonly blocks: MarkdownBlock[];
}

const ALERT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+|$)/i;

/**
 * Recognizes a GitHub-flavored alert blockquote (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`,
 * `> [!WARNING]`, `> [!CAUTION]`) and returns the alert kind with the marker stripped from the body.
 */
export function extractMarkdownAlert(blocks: readonly MarkdownBlock[]): MarkdownAlert | null {
  const first = blocks[0];
  if (first === undefined || first.type !== "paragraph" || first.lines.length === 0) return null;
  const firstLine = first.lines[0]!;
  const head = firstLine[0];
  if (head === undefined || head.type !== "text") return null;
  const match = ALERT_MARKER.exec(head.value);
  if (match === null) return null;
  const kind = match[1]!.toLowerCase() as MarkdownAlertKind;
  const restText = head.value.slice(match[0].length);
  const nextFirstLine: InlineNode[] = restText.length > 0
    ? [{ type: "text", value: restText }, ...firstLine.slice(1)]
    : firstLine.slice(1);
  const nextLines = nextFirstLine.length > 0
    ? [nextFirstLine, ...first.lines.slice(1)]
    : first.lines.slice(1);
  const nextBlocks: MarkdownBlock[] = nextLines.length > 0
    ? [{ ...first, lines: nextLines }, ...blocks.slice(1)]
    : blocks.slice(1);
  return { kind, blocks: nextBlocks };
}
