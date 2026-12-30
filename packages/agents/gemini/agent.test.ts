import { expect, it } from "bun:test";
import { says } from "./agent.ts";
import { runs } from "./program.ts";

it("knows by the title of its terminal what it does", () => {
  // as 0.74.1 writes them, each as wide as the longest
  const padded = (title: string): string => title.padEnd(80);
  expect([padded("◇  Ready (shop)"), padded("✋  Action Required (shop)"), padded("✦  Working… (shop)"), padded("⏲  Working… (shop)")].map(says)).toEqual(["idle", "blocked", "working", "working"]);
  expect(says(padded("✦  Weighing the parcels (shop)"))).toBe("working");
  expect(says("✦  Weighing the parcels that go by sea and then on foot over the hill and throu…")).toBe("working");
  expect(says(`◇  Ready (${"long".repeat(20)}…)`)).toBe("idle");
  expect(says(padded("Gemini CLI (shop)"))).toBe("unknown");
  for (const title of ["", "shop", "◇ shop", "✳ Claude Code", "✦", "gemini", "~/shop: vim", "◇  Ready"]) expect([title, says(title)]).toEqual([title, undefined]);
});

it("knows its program, also below node, and no other one of it", () => {
  for (const argv of [["gemini"], ["/usr/local/bin/gemini", "--yolo"], ["node", "/home/sam/.nvm/bin/gemini"], ["/usr/bin/node", "--max-old-space-size=4096", "/home/sam/bin/gemini", "-r"], ["node", "/usr/lib/node_modules/@google/gemini-cli/bundle/gemini.js"], ["C:\\nvm\\node.exe", "C:\\npm\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js"]]) expect([argv, runs(argv)]).toEqual([argv, true]);
  for (const argv of [[], ["bash"], ["node"], ["node", "server.js", "gemini"], ["vim", "gemini"], ["gemini-watch"], ["node", "/home/sam/gemini/index.js"]]) expect([argv, runs(argv)]).toEqual([argv, false]);
});
