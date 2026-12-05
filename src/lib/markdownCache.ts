import { parseMarkdown, type InlineNode, type MarkdownBlock } from "../../shared/markdown.ts";

const MAX_ENTRIES = 128;
const MAX_ENTRY_CHARS = 64_000;
const MAX_TOTAL_CHARS = 256_000;
const MAX_TOTAL_NODES = 40_000;

interface CacheEntry {
  readonly blocks: MarkdownBlock[];
  readonly chars: number;
  readonly nodes: number;
}

const cache = new Map<string, CacheEntry>();
let totalChars = 0;
let totalNodes = 0;

function freezeInline(nodes: readonly InlineNode[]): number {
  let count = 1;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    count += 1;
    switch (node.type) {
      case "strong":
      case "em":
      case "del":
      case "link":
      case "file":
        count += freezeInline(node.children);
        break;
      case "image":
        count += freezeInline(node.fallback);
        break;
    }
    Object.freeze(node);
  }
  Object.freeze(nodes);
  return count;
}

function freezeBlocks(blocks: readonly MarkdownBlock[]): number {
  let count = 1;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    count += 1;
    switch (block.type) {
      case "heading":
        count += freezeInline(block.content);
        break;
      case "paragraph":
        for (let j = 0; j < block.lines.length; j++) count += freezeInline(block.lines[j]!);
        Object.freeze(block.lines);
        break;
      case "list":
        for (let j = 0; j < block.items.length; j++) {
          const item = block.items[j]!;
          count += 1 + freezeInline(item.content);
          if (item.blocks !== undefined) count += freezeBlocks(item.blocks);
          Object.freeze(item);
        }
        Object.freeze(block.items);
        break;
      case "blockquote":
        count += freezeBlocks(block.blocks);
        break;
      case "table":
        for (let j = 0; j < block.header.length; j++) count += freezeInline(block.header[j]!);
        Object.freeze(block.header);
        for (let j = 0; j < block.rows.length; j++) {
          const row = block.rows[j]!;
          for (let k = 0; k < row.length; k++) count += freezeInline(row[k]!);
          Object.freeze(row);
        }
        Object.freeze(block.rows);
        break;
    }
    Object.freeze(block);
  }
  Object.freeze(blocks);
  return count;
}

/**
 * Bounded, deeply-frozen client LRU cache over `parseMarkdown` for completed (non-streaming)
 * messages. Enforces one aggregate entry, source-character, and AST-node budget across modes so
 * scrolling back through chat turns avoids re-parsing without retaining unbounded history.
 */
export function parseCachedMarkdown(source: string, html = false, visualizations = false): MarkdownBlock[] {
  if (source.length > MAX_ENTRY_CHARS) return parseMarkdown(source, 0, html, visualizations);
  const key = `${html ? 1 : 0}${visualizations ? 1 : 0}:${source}`;
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.blocks;
  }
  const blocks = parseMarkdown(source, 0, html, visualizations);
  const nodes = freezeBlocks(blocks);
  const chars = source.length;
  if (nodes > MAX_TOTAL_NODES || chars > MAX_TOTAL_CHARS) return blocks;
  while (cache.size >= MAX_ENTRIES || totalChars + chars > MAX_TOTAL_CHARS || totalNodes + nodes > MAX_TOTAL_NODES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey)!;
    cache.delete(oldestKey);
    totalChars -= oldest.chars;
    totalNodes -= oldest.nodes;
  }
  cache.set(key, { blocks, chars, nodes });
  totalChars += chars;
  totalNodes += nodes;
  return blocks;
}

export function clearMarkdownCache(): void {
  cache.clear();
  totalChars = 0;
  totalNodes = 0;
}

export function markdownCacheStats(): { readonly entries: number; readonly chars: number; readonly nodes: number } {
  return { entries: cache.size, chars: totalChars, nodes: totalNodes };
}
