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

/** The column each line's last character ends at, in the cells the page gives it. */
const endsAt = (pre: Element): number[] => {
  const ends: number[] = [];
  let col = 0;
  const walk = (node: Node): void => {
    if (node instanceof page.window.HTMLElement && node.classList.contains("diagram-cells")) col += Number.parseInt(node.style.width, 10);
    else if (node.nodeType === 3) {
      for (const char of node.textContent ?? "") {
        if (char === "\n") { ends.push(col); col = 0; } else col++;
      }
    } else node.childNodes.forEach((child) => walk(child));
  };
  walk(pre.querySelector("code") as unknown as Node);
  return [...ends, col];
};

test("a box whose Korean rows the agent padded wrong closes in one line, its text as written", async () => {
  const picture = [
    "┌────────────────────┐",
    "│ Chat               │",
    "│ 최근 대화를 엽니다      │",
    "│ 저장 안 됨        │",
    "└────────────────────┘",
  ].join("\n");
  await render(`\`\`\`text\n${picture}\n\`\`\``);
  const pre = page.one("pre.markdown-diagram");
  expect(endsAt(pre)).toEqual([22, 22, 22, 22, 22]);
  expect(pre.textContent).toBe(picture);
});

test("a box divided into columns has every divider under its own corner", async () => {
  await render("```\n┌──────────┬────────┐\n│ 단위 검사   │ 성공    │\n└──────────┴────────┘\n```");
  const row = page.one("pre.markdown-diagram").textContent!.split("\n")[1]!;
  expect(row).toBe("│ 단위 검사   │ 성공    │");
  const cells = [...page.container.querySelectorAll<HTMLElement>(".diagram-cells")].map((cell) => [cell.textContent, cell.style.width]);
  // 10 cells to the divider: a space, 단위 검사 in 9, none left for a gap, so the row stays as written
  expect(cells).toEqual([["단위 검사", "9ch"], ["성공", "4ch"]]);
  await render("```\n┌────────────┬────────┐\n│ 단위 검사     │ 성공    │\n└────────────┴────────┘\n```");
  expect(endsAt(page.one("pre.markdown-diagram"))).toEqual([23, 23, 23]);
  expect([...page.container.querySelectorAll<HTMLElement>(".diagram-cells")].map((cell) => [cell.textContent, cell.style.width]))
    .toEqual([["단위 검사", "9ch"], ["     ", "2ch"], ["성공", "4ch"], ["    ", "3ch"]]);
});

test("a box joined to others by its edges, and one with new columns under a rule, close in one line too", async () => {
  await render("```\n┌────┴────┐\n│ 서버     │\n└────┬────┘\n     ▼\n┌────▼────┐\n│ 화면      │\n└─────────┘\n```");
  expect(endsAt(page.one("pre.markdown-diagram"))).toEqual([11, 11, 11, 6, 11, 11, 11]);
  await render("```\n┌───────────────┐\n│ 한 눈에 보기    │\n├───────┬───────┤\n│ 성공    │ 실패   │\n└───────┴───────┘\n```");
  expect(endsAt(page.one("pre.markdown-diagram"))).toEqual([17, 17, 17, 17, 17]);
});

test("a box in a box moves only the outer edge, whose column is known", async () => {
  await render("```\n┌──────────────┐\n│ ┌─────┐ 설명   │\n│ │ ok  │       │\n│ └─────┘      │\n└──────────────┘\n```");
  expect(endsAt(page.one("pre.markdown-diagram"))).toEqual([16, 16, 16, 16, 16]);
});

test("a line beside a box, a row with no room and an open box stay as the agent drew them", async () => {
  for (const picture of [
    "┌────┐\n│ a  │     │\n└────┘     │",
    "┌────┐\n│ a  │     │\n└────┘",
    "┌────┐\n│ 긴이름 │\n└────┘",
    "┌────┐\n│ 가  │",
    "┌────┐\n│ 가  │\n└──────┘",
  ]) {
    await render(`\`\`\`\n${picture}\n\`\`\``);
    const pre = page.one("pre.markdown-diagram");
    expect(pre.textContent).toBe(picture);
    expect([...pre.querySelectorAll(".diagram-cells")].filter((cell) => cell.textContent!.trim() === "")).toHaveLength(0);
  }
});

test("a tall picture of boxes is shown whole, and long output still folds", async () => {
  const boxes = Array.from({ length: 11 }, (_, index) => `┌──────┐\n│ ${String(index).padStart(2)}   │\n└──────┘\n   ▼`).join("\n");
  await render(`\`\`\`\n${boxes}\n\`\`\``);
  expect(page.one("pre.markdown-diagram").textContent).toBe(boxes);
  expect(page.container.textContent).not.toContain("Show all");
  await render(`\`\`\`\n${boxes}\n${boxes}\n\`\`\``);
  expect(page.container.textContent).toContain("Show all 88 lines");
  await render(`\`\`\`\n${"── step\nok\n".repeat(20)}\`\`\``);
  expect(page.container.textContent).toContain("Show all 40 lines");
});
