/**
 * Splits streaming Markdown at safe top-level block boundaries so settled prefix blocks can be
 * memoized with `parseCachedMarkdown` while only the trailing active block re-parses via
 * `healStreamingMarkdown`.
 *
 * Returns `null` when splitting could change document semantics (reference link definitions,
 * footnote definitions, or raw HTML comments spanning blank lines), signaling callers to fall back
 * to a single-document parse.
 */

import { continuesMarkdownList, markdownListItemMatch } from "../../../../packages/protocol/markdown.ts";

const RE_REF_DEF = /^\s*\[[^\]]+\]:(?:\s|$)/;
const RE_FOOTNOTE_DEF = /^\s*\[\^[^\]]+\]:/;
const RE_AMBIGUOUS_FENCE = /^\s*(?:`{4,}|~{3,})/;
const RE_TOP_FENCE_OPEN = /^( {0,3})```(.*)$/;
const RE_INDENTED_FENCE_OPEN = /^(\s*)```(.*)$/;
const RE_TOP_FENCE_CLOSE = /^\s{0,3}```\s*$/;
const RE_INDENTED_FENCE_CLOSE = /^\s*```\s*$/;
const RE_INDENTED_CONTINUATION = /^(?:  |\t)/;
const RE_QUOTE_LINE = /^\s*>/;

interface OpenFence {
  readonly indented: boolean;
}

interface ListState {
  readonly indent: number;
  readonly ordered: boolean;
}

// A tab can continue a paragraph even though a list marker uses source offsets.
function continuationIndent(line: string): number {
  let columns = 0;
  for (const ch of line) {
    if (ch === " ") columns++;
    else if (ch === "\t") columns += 4;
    else break;
  }
  return columns;
}

/**
 * Matches `packages/protocol/markdown.ts`'s `parseMarkdown` code-fence openers strictly (3-backtick fences only):
 * - Top-level: 0-3 spaces before ``` (closes only on `^\s{0,3}```\s*$`).
 * - List-item: indented past 3 spaces and at least `listState.indent + 2` (closes on `^\s*```\s*$`).
 * Returns `"ambiguous"` for 4+-backtick fences, tilde fences, or backtick-containing info strings so
 * callers fall back to whole-document `parseMarkdown` and never diverge across stream/settle/remount.
 */
function tryOpenFence(line: string, listState: ListState | null): OpenFence | "ambiguous" | null {
  if (RE_AMBIGUOUS_FENCE.test(line)) return "ambiguous";
  const top = RE_TOP_FENCE_OPEN.exec(line);
  if (top !== null) {
    const rest = top[2]!;
    if (rest.includes("`")) return "ambiguous";
    return { indented: false };
  }
  if (listState !== null) {
    const indented = RE_INDENTED_FENCE_OPEN.exec(line);
    if (indented !== null) {
      const indentLen = indented[1]!.length;
      const rest = indented[2]!;
      if (indentLen > 3 && indentLen >= listState.indent + 2) {
        if (rest.includes("`")) return "ambiguous";
        return { indented: true };
      }
    }
  }
  return null;
}

function isClosingFence(line: string, fence: OpenFence): boolean {
  return fence.indented ? RE_INDENTED_FENCE_CLOSE.test(line) : RE_TOP_FENCE_CLOSE.test(line);
}

function updateHtmlCommentState(line: string, inComment: boolean): boolean {
  let pos = 0;
  let open = inComment;
  while (pos < line.length) {
    if (open) {
      const closeAt = line.indexOf("-->", pos);
      if (closeAt === -1) return true;
      open = false;
      pos = closeAt + 3;
    } else {
      const ch = line[pos];
      if (ch === "`") {
        let ticks = 1;
        while (line[pos + ticks] === "`") ticks += 1;
        const closer = "`".repeat(ticks);
        const end = line.indexOf(closer, pos + ticks);
        pos = end !== -1 ? end + ticks : pos + ticks;
        continue;
      }
      if (ch === "<" && line.startsWith("<!--", pos)) {
        open = true;
        pos += 4;
        continue;
      }
      pos += 1;
    }
  }
  return open;
}

function shouldContinueAcrossBlankLine(
  nextLine: string,
  lastNonBlankLine: string,
  listState: ListState | null,
): boolean {
  if (listState !== null) {
    const nextList = markdownListItemMatch(nextLine);
    if (nextList !== null) return continuesMarkdownList(nextList, listState.indent, listState.ordered);
  }
  if (RE_INDENTED_CONTINUATION.test(nextLine)) return true;
  if (RE_QUOTE_LINE.test(lastNonBlankLine) && RE_QUOTE_LINE.test(nextLine)) return true;
  return false;
}

export function splitStreamingMarkdownBlocks(source: string): string[] | null {
  if (source === "") return [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let currentLines: string[] = [];
  let lastNonBlankLine = "";
  let fence: OpenFence | null = null;
  let inHtmlComment = false;
  let listState: ListState | null = null;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    if (fence !== null) {
      currentLines.push(line);
      if (line.trim() !== "") lastNonBlankLine = line;
      if (isClosingFence(line, fence)) fence = null;
      i += 1;
      continue;
    }

    if (line.trim() === "") {
      if (inHtmlComment) return null;
      if (currentLines.length === 0) {
        i += 1;
        continue;
      }
      let next = i + 1;
      while (next < lines.length && lines[next]!.trim() === "") next += 1;
      if (next >= lines.length) break;
      const nextLine = lines[next]!;
      if (shouldContinueAcrossBlankLine(nextLine, lastNonBlankLine, listState)) {
        for (let k = i; k < next; k += 1) currentLines.push(lines[k]!);
        i = next;
        continue;
      }
      blocks.push(currentLines.join("\n"));
      currentLines = [];
      lastNonBlankLine = "";
      listState = null;
      i = next;
      continue;
    }

    if (RE_FOOTNOTE_DEF.test(line) || RE_REF_DEF.test(line)) return null;

    const openedFence = tryOpenFence(line, listState);
    if (openedFence === "ambiguous") return null;
    if (openedFence !== null) {
      fence = openedFence;
      currentLines.push(line);
      lastNonBlankLine = line;
      if (!openedFence.indented) listState = null;
      i += 1;
      continue;
    }

    inHtmlComment = updateHtmlCommentState(line, inHtmlComment);

    const listMatch = markdownListItemMatch(line);
    if (listMatch !== null) {
      const indent = listMatch[1]!.length;
      const ordered = /\d/.test(listMatch[2]!);
      // A one-column indent starts another list, not a child of the previous one.
      if (listState === null || !continuesMarkdownList(listMatch, listState.indent, listState.ordered)) {
        listState = { indent, ordered };
      }
    } else if (listState !== null) {
      if (continuationIndent(line) < listState.indent + 2) listState = null;
    }

    currentLines.push(line);
    lastNonBlankLine = line;
    i += 1;
  }

  if (currentLines.length > 0) blocks.push(currentLines.join("\n"));
  return blocks;
}
