import { afterEach, beforeEach, expect, test } from "bun:test";
import { createElement } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { Markdown } from "./Markdown.tsx";

let page: Page;

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
});

afterEach(async () => {
  await page.close();
});

const render = (source: string, open: ((path: string) => void) | null = null) =>
  page.render(createElement(SettingsProvider, { children: createElement(OpenFileContext.Provider, { value: open, children: createElement(Markdown, { children: source }) }) }));

test("a plain block of box drawing is drawn on the grid, its text the agent's own", async () => {
  const picture = "┌────────┐\n│ 브라우저 │\n└────────┘";
  await render(`\`\`\`\n${picture}\n\`\`\``);
  const pre = page.container.querySelector("pre.markdown-diagram");
  expect(pre).not.toBeNull();
  expect(pre!.textContent).toBe(picture);
  const cells = [...pre!.querySelectorAll<HTMLElement>(".diagram-cells")];
  expect(cells.map((cell) => [cell.textContent, cell.style.width])).toEqual([["브라우저", "8ch"]]);
  expect(page.container.querySelector(".markdown-code")!.className).toContain("leading-[1.32]");
});

test("a last empty line stays in the block, as in a highlighted one", async () => {
  await render("```\n┌─┐\n└─┘\n\n```");
  expect(page.container.querySelector("pre.markdown-diagram")!.textContent).toBe("┌─┐\n└─┘\n");
});

test("a bar chart's bars are drawn as bars and still read as the characters written", async () => {
  await render("```text\nbuild ████▌ 42s\nlint  █░░░ 6s\n```");
  const bars = [...page.container.querySelectorAll<HTMLElement>(".diagram-bar")];
  expect(bars.map((bar) => [bar.textContent, bar.style.width])).toEqual([["████▌", "5ch"], ["█░░░", "4ch"]]);
  expect([...page.container.querySelectorAll<HTMLElement>(".diagram-bar-fill")].map((fill) => fill.style.width)).toEqual(["4.5ch", "1ch"]);
  expect(page.container.querySelector("pre")!.textContent).toBe("build ████▌ 42s\nlint  █░░░ 6s");
});

test("a tree's file paths still open, Hangul in them on the grid too", async () => {
  const opened: string[] = [];
  await render("```\ndocs/\n├── guide.md\n└── 설계/plan.md\n```", (path) => opened.push(path));
  const links = [...page.container.querySelectorAll<HTMLButtonElement>("pre.markdown-diagram .markdown-file")];
  expect(links.map((link) => link.textContent)).toEqual(["설계/plan.md"]);
  expect(links[0]!.querySelector(".diagram-cells")?.textContent).toBe("설계");
  links[0]!.click();
  expect(opened).toEqual(["설계/plan.md"]);
});

test("a highlighted language and a block without drawing stay as they were", async () => {
  await render("```ts\nconst line = \"──\";\n```\n\n```\nplain output\n```");
  expect(page.container.querySelector(".markdown-diagram")).toBeNull();
  expect(page.container.querySelectorAll("pre.hl-code")).toHaveLength(2);
});
