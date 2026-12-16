import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { loadKatex, Markdown } from "./Markdown.tsx";
import { chatSelectionClipboardPayload, quoteMarkdown } from "../lib/markdownClipboard.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";

// local patch 24: a chat quote's Markdown copy, its own `>` left out
let page: Page | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});

async function render(source: string, copyQuotes = true): Promise<Page> {
  await loadKatex();
  page = openPage();
  await page.render(createElement(SettingsProvider, {
    children: createElement("div", { className: "chat-root" }, createElement(Markdown, { children: source, copyQuotes })),
  }));
  return page;
}

const quoted = (body: string): string => body.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
const copyOf = async (body: string): Promise<string> => quoteMarkdown((await render(quoted(body))).one("blockquote.is-copyable"));

describe("quoteMarkdown", () => {
  test("gives a quote's words as Markdown without its own `>`, keeping emphasis, links, lists and a `>` in text", async () => {
    const body = "**Approve** the *plan*, see [the docs](https://example.com/docs).\n\nThen run `make > out.txt` when a > b.\n\n- first\n- second **step**\n\n1. one\n2. two";
    expect(await copyOf(body)).toBe(body);
  });

  test("keeps a quote inside it as a quote", async () => {
    const body = "outer words\n\n> inner **said**\n> on two lines\n\nafter it";
    expect(await copyOf(body)).toBe(body);
  });

  test("keeps a lone code block fenced with its language, and `>` in code", async () => {
    const code = "```toml\nstatus_line = [\"model\", \"thread-id\"] # a > b\n> not a quote\n```";
    expect(await copyOf(code)).toBe(code);
    const mixed = "Run this:\n\n```sh\necho 'x' > out.txt\n```\n\nthen check it.";
    expect(await copyOf(mixed)).toBe(mixed);
  });

  test("copies a code block the chat folds whole, the whole code kept only inside a copyable quote", async () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1} > ${index}`);
    const fence = `\`\`\`text\n${lines.join("\n")}\n\`\`\``;
    expect(await copyOf(fence)).toBe(fence);
    await page!.close();
    const shown = await render(`${fence}\n\n${quoted(fence)}`);
    expect([...shown.container.querySelectorAll(".markdown-code")].map((code) => code.hasAttribute("data-full-code"))).toEqual([false, true]);
  });

  test("keeps a table and math as their source", async () => {
    const body = "| Item | Area |\n| --- | --- |\n| circle | $\\pi r^2$ |\n\nInline $a+b$ here.\n\n$$\\frac{1}{2}$$\n\n> a quote after it\n\nand words.";
    expect(await copyOf(body)).toBe(body);
  });

  test("gives a link shown as a short chip its whole URL, as a selection taking it whole does", async () => {
    const shown = await render(quoted("See https://github.com/ovis-sh/ovis/pull/6884, [https://github.com/ovis-sh/ovis/pull/6885](https://github.com/ovis-sh/ovis/pull/6885) and [docs](https://example.com/a)."));
    expect(shown.container.querySelectorAll("blockquote .is-chip")).toHaveLength(2);
    expect(quoteMarkdown(shown.one("blockquote.is-copyable"))).toBe("See https://github.com/ovis-sh/ovis/pull/6884, https://github.com/ovis-sh/ovis/pull/6885 and [docs](https://example.com/a).");
  });

  test("keeps a table cell's line break as `<br>`, a `<br>` read as written escaped, and code and math as they were", async () => {
    const body = "| Step | Note |\n| --- | --- |\n| X<br>Y | `a<br>b` |\n| \\<br> as text | $x<y$ |";
    expect(await copyOf(body)).toBe(body);
  });

  test("gives a long request as it was written", async () => {
    const body = [
      "검토 완료했습니다. 통합 후보 `99765763d` 운영 반영과 팀 Codex 상태줄 순서 B 적용을 승인합니다.",
      "",
      "**운영 반영**",
      "",
      "- 기존 local/patches와 설치본, dist, 설정 파일을 백업하고 롤백 리허설을 진행해 주세요.",
      "- 기존 패치 13·21·22는 upstream 반영으로 제거된 상태를 유지해 주세요.",
      "",
      "**팀 Codex 설정**",
      "",
      "- `~/.codex-team/config.toml`만 백업 후 아래 순서로 변경해 주세요.",
      "",
      "```",
      "status_line = [\"model-with-reasoning\", \"thread-id\", \"context-remaining\", \"current-dir\", \"weekly-limit\", \"five-hour-limit\"]",
      "```",
      "",
      "- 기존 Codex 프로세스를 강제로 종료하거나 재실행하지 마세요.",
    ].join("\n");
    expect(await copyOf(body)).toBe(body);
  });
});

describe("a chat quote's copy button", () => {
  test("stands on a chat's own quotes only: not without copyQuotes, on an alert, or on a quote inside a quote", async () => {
    expect((await render(quoted("words"), false)).container.querySelectorAll(".markdown-quote-copy")).toHaveLength(0);
    await page!.close();
    expect((await render("> [!NOTE]\n> a note")).container.querySelectorAll(".markdown-quote-copy")).toHaveLength(0);
    await page!.close();
    expect((await render(quoted("outer\n\n> inner"))).container.querySelectorAll(".markdown-quote-copy")).toHaveLength(1);
  });

  test("copies the quote as Markdown and says so, its label kept out of a selection's copy", async () => {
    const shown = await render(`Before.\n\n${quoted("**Do** it:\n\n```sh\nls > list.txt\n```")}\n\nAfter.`);
    const written: string[] = [];
    Object.defineProperty(shown.window.navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { written.push(text); } } });
    const button = shown.one<HTMLButtonElement>(".markdown-quote-copy");
    expect(button.getAttribute("aria-label")).toBe("Copy quote as Markdown");
    await act(async () => { button.click(); });
    expect(written).toEqual(["**Do** it:\n\n```sh\nls > list.txt\n```"]);
    expect(button.textContent).toContain("Copied");
    // a Markdown selection of the whole message (local patch 1) quotes the quote, the button's words left out
    const root = shown.one(".chat-root");
    const range = document.createRange();
    range.selectNodeContents(root);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatSelectionClipboardPayload(selection, root)?.text).toBe("Before.\n\n> **Do** it:\n>\n> ```sh\n> ls > list.txt\n> ```\n\nAfter.");
  });
});
