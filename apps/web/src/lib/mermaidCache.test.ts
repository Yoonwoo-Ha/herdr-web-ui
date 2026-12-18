import { expect, test } from "bun:test";
import { drawnMermaid, keepMermaid } from "./mermaidCache.ts";

test("diagram reads refresh recency and a replacement that exceeds the byte limit keeps the old drawing", () => {
  for (let i = 0; i < 64; i++) keepMermaid(String(i), "light", "<svg/>");
  expect(drawnMermaid("0", "light")).toBe("<svg/>");
  keepMermaid("new", "light", "<svg/>");
  expect(drawnMermaid("1", "light")).toBeNull();
  keepMermaid("0", "light", "x".repeat(2 * 1024 * 1024));
  expect(drawnMermaid("0", "light")).toBe("<svg/>");
  keepMermaid("big", "light", "a".repeat(1_100_000));
  keepMermaid("bigger", "light", "b".repeat(1_100_000));
  expect(drawnMermaid("big", "light")).toBeNull();
  expect(drawnMermaid("bigger", "light")?.length).toBe(1_100_000);
});

test("diagram copies have distinct IDs, keep their own theme and exclude Gantt charts", () => {
  keepMermaid("graph", "dark", '<svg><g id="node"/><use href="#node"/></svg>');
  const first = drawnMermaid("graph", "dark");
  expect(first).toMatch(/id="(node-\d+)"\/><use href="#\1"/);
  expect(drawnMermaid("graph", "dark")).not.toBe(first);
  expect(drawnMermaid("graph", "light")).toBeNull();
  keepMermaid("gantt\n  title Time", "dark", "<svg/>");
  expect(drawnMermaid("gantt\n  title Time", "dark")).toBeNull();
});
