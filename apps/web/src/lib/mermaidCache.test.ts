import { expect, test } from "bun:test";
import { drawnMermaid, keepMermaid } from "./mermaidCache.ts";

test("diagram reads refresh recency and a replacement that exceeds the byte limit keeps the old drawing", () => {
  for (let i = 0; i < 64; i++) keepMermaid(String(i), false, "<svg/>");
  expect(drawnMermaid("0", false)).toBe("<svg/>");
  keepMermaid("new", false, "<svg/>");
  expect(drawnMermaid("1", false)).toBeNull();
  keepMermaid("0", false, "x".repeat(2 * 1024 * 1024));
  expect(drawnMermaid("0", false)).toBe("<svg/>");
  keepMermaid("big", false, "a".repeat(1_100_000));
  keepMermaid("bigger", false, "b".repeat(1_100_000));
  expect(drawnMermaid("big", false)).toBeNull();
  expect(drawnMermaid("bigger", false)?.length).toBe(1_100_000);
});

test("diagram copies have distinct IDs, keep their own theme and exclude Gantt charts", () => {
  keepMermaid("graph", true, '<svg><g id="node"/><use href="#node"/></svg>');
  const first = drawnMermaid("graph", true);
  expect(first).toMatch(/id="(node-\d+)"\/><use href="#\1"/);
  expect(drawnMermaid("graph", true)).not.toBe(first);
  expect(drawnMermaid("graph", false)).toBeNull();
  keepMermaid("gantt\n  title Time", true, "<svg/>");
  expect(drawnMermaid("gantt\n  title Time", true)).toBeNull();
});
