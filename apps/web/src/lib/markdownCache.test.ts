import { beforeEach, describe, expect, it } from "bun:test";
import { parseMarkdown } from "../../../../packages/protocol/markdown.ts";
import { clearMarkdownCache, markdownCacheStats, parseCachedMarkdown } from "./markdownCache.ts";

describe("markdownCache", () => {
  beforeEach(() => {
    clearMarkdownCache();
  });

  it("keeps shared parseMarkdown uncached and mutable while cached client parses are reused and deeply frozen", () => {
    const first = parseMarkdown("**original**");
    const para = first[0]!;
    if (para.type !== "paragraph") throw new Error("expected paragraph");
    const strong = para.lines[0]![0]!;
    if (strong.type !== "strong") throw new Error("expected strong");
    const leaf = strong.children[0]!;
    if (leaf.type !== "text") throw new Error("expected text");
    leaf.value = "mutated";

    const second = parseMarkdown("**original**");
    expect(second).toEqual([{ type: "paragraph", lines: [[{ type: "strong", children: [{ type: "text", value: "original" }] }]] }]);

    const cachedA = parseCachedMarkdown("**cached**");
    const cachedB = parseCachedMarkdown("**cached**");
    expect(cachedB).toBe(cachedA);
    expect(() => { (cachedA as unknown[]).push({ type: "hr" }); }).toThrow(TypeError);
    const cachedPara = cachedA[0]!;
    if (cachedPara.type !== "paragraph") throw new Error("expected paragraph");
    expect(() => { (cachedPara.lines[0]![0]! as { type: string }).type = "text"; }).toThrow(TypeError);
  });

  it("enforces aggregate source and node budgets across modes and skips oversized entries", () => {
    const dense = Array.from({ length: 15_000 }, (_, i) => `- item ${i}`).join("\n");
    expect(dense.length).toBeGreaterThan(64_000);
    const oversized = parseCachedMarkdown(dense);
    expect(oversized.length).toBeGreaterThan(0);
    expect(markdownCacheStats().entries).toBe(0);

    // Fill with node-dense medium entries across both html=false and html=true modes.
    for (let i = 0; i < 40; i++) {
      const list = Array.from({ length: 600 }, (_, j) => `- a${i}_${j}`).join("\n");
      parseCachedMarkdown(list, i % 2 === 1, i % 3 === 0);
    }
    const stats = markdownCacheStats();
    expect(stats.entries).toBeLessThanOrEqual(128);
    expect(stats.chars).toBeLessThanOrEqual(256_000);
    expect(stats.nodes).toBeLessThanOrEqual(40_000);
  });

  it("separates html and visualization modes for identical source text", () => {
    const src = "<p>hello</p>";
    const plain = parseCachedMarkdown(src, false, false);
    const html = parseCachedMarkdown(src, true, false);
    expect(plain).not.toBe(html);
  });

  it("evicts by recency across modes and releases both budgets on clear", () => {
    const entry = (i: number) => parseCachedMarkdown(String(i).padEnd(64_000, "x"), i % 2 === 0);
    const first = entry(0), second = entry(1);
    entry(2);
    entry(3);
    expect(entry(0)).toBe(first);
    entry(4);
    expect(markdownCacheStats()).toMatchObject({ entries: 4, chars: 256_000 });
    expect(entry(0)).toBe(first);
    expect(entry(1)).not.toBe(second);
    clearMarkdownCache();
    expect(markdownCacheStats()).toEqual({ entries: 0, chars: 0, nodes: 0 });
  });
});
