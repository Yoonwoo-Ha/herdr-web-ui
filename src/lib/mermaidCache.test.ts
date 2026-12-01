import { expect, it } from "bun:test";
import { drawnMermaid, keepMermaid } from "./mermaidCache.ts";

it("keeps a diagram by theme and lets the one shown longest ago go past 64", () => {
  keepMermaid("graph A", true, "<svg>dark A</svg>");
  keepMermaid("graph A", false, "<svg>light A</svg>");
  for (let index = 0; index < 62; index += 1) keepMermaid(`graph ${index}`, true, "<svg/>");
  expect(drawnMermaid("graph A", true)).toBe("<svg>dark A</svg>");
  keepMermaid("graph 62", true, "<svg/>");
  expect(drawnMermaid("graph A", false)).toBeNull();
  expect(drawnMermaid("graph A", true)).toBe("<svg>dark A</svg>");
  expect(drawnMermaid("graph 0", true)).toBe("<svg/>");
});

it("gives every copy ids of its own and keeps the labels' text", () => {
  const label = "<text>m-3 fills from linearGradient-3</text>";
  keepMermaid("graph ids", true, [
    '<svg id="m-3" aria-labelledby="chart-title-m-3"><title id="chart-title-m-3">flow</title>',
    "<style>#m-3 .edge{stroke:red}</style>",
    '<defs><marker id="m-3_pointEnd"/><linearGradient id="linearGradient-3"/></defs>',
    `<path marker-end="url(#m-3_pointEnd)" stroke="url(#linearGradient-3)"/>${label}</svg>`,
  ].join(""));
  const defined = (copy: string) => [...copy.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!);
  const referred = (copy: string) => [...copy.matchAll(/url\(#([^)]+)\)|aria-labelledby="([^"]+)"|#([\w-]+) \.edge/g)].map((match) => match[1] ?? match[2] ?? match[3]!);
  const first = drawnMermaid("graph ids", true)!;
  const second = drawnMermaid("graph ids", true)!;
  for (const copy of [first, second]) {
    expect(referred(copy)).toHaveLength(4);
    for (const id of referred(copy)) expect(defined(copy)).toContain(id);
    expect(copy).toContain(label);
  }
  expect(defined(first).filter((id) => defined(second).includes(id))).toEqual([]);
});

it("keeps 4 MiB of markup at most, as the page holds it", () => {
  const big = "界".repeat(1.25 * 1024 * 1024);
  keepMermaid("too big", true, "界".repeat(2 * 1024 * 1024));
  expect(drawnMermaid("too big", true)).toBeNull();
  keepMermaid("first", true, big);
  keepMermaid("second", true, big);
  expect(drawnMermaid("first", true)).toBeNull();
  expect(drawnMermaid("second", true)).toBe(big);
});

it("draws a Gantt chart anew every time: its today line moves", () => {
  keepMermaid("---\ntitle: plan\n---\ngantt\n  section A\n  task :a1, 2026-12-01, 3d", true, "<svg/>");
  expect(drawnMermaid("---\ntitle: plan\n---\ngantt\n  section A\n  task :a1, 2026-12-01, 3d", true)).toBeNull();
});
