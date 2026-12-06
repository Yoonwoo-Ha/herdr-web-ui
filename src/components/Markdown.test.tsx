import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act, createElement } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";

import { parseMarkdown } from "../../shared/markdown.ts";
import { SettingsProvider, useSettings } from "../lib/settings.ts";
import * as svgFigure from "../lib/svgFigure.ts";
import { PREVIEW_CHUNK_ELEMENTS } from "../lib/textPreview.ts";
import { loadKatex, Markdown, ProgressiveMarkdown } from "./Markdown.tsx";

let page: Page;

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
  jest.useFakeTimers();
});

afterEach(async () => {
  jest.useRealTimers();
  await page.close();
});

test("remounting math reuses markup without mixing inline and display modes", async () => {
  const katex = await loadKatex();
  const typeset = spyOn(katex, "renderToString");
  const doc = "Inline $u^4 + 7$.\n\n$$\nu^4 + 7\n$$";
  const render = () => page.render(createElement(SettingsProvider, { children: createElement(Markdown, { children: doc }) }));
  try {
    await render();
    expect(typeset).toHaveBeenCalledTimes(2);
    await page.render(null);
    await render();
    expect(page.container.querySelector(".markdown-math .katex")).not.toBeNull();
    expect(page.container.querySelector(".markdown-math-display .katex-display")).not.toBeNull();
    expect(typeset).toHaveBeenCalledTimes(2);
  } finally {
    typeset.mockRestore();
  }
});

test("an oversized rendered equation remains visible without occupying the math cache", async () => {
  const katex = await loadKatex();
  const oversized = `<span class="katex">${"w".repeat(2_000_001)}</span>`;
  const typeset = spyOn(katex, "renderToString").mockReturnValue(oversized);
  const render = () => page.render(createElement(SettingsProvider, { children: createElement(Markdown, { children: "Inline $z^8 + 23$." }) }));
  try {
    await render();
    await page.render(null);
    await render();
    expect(page.container.querySelector(".markdown-math .katex")?.textContent?.length).toBe(2_000_001);
    expect(typeset).toHaveBeenCalledTimes(2);
  } finally {
    typeset.mockRestore();
  }
});

test("a long Markdown preview is partial until its last chunk commits with all headings", async () => {
  const headingCount = PREVIEW_CHUNK_ELEMENTS + 1;
  const blocks = parseMarkdown(Array.from({ length: headingCount }, (_, index) => `# Section ${index + 1}`).join("\n\n"));
  await page.render(createElement(SettingsProvider, { children: createElement(ProgressiveMarkdown, { blocks }) }));
  const preview = page.one("div");
  expect(preview.getAttribute("data-drawn")).toBe("partial");

  for (let step = 0; step < 10 && preview.getAttribute("data-drawn") === "partial"; step++) {
    await act(async () => { jest.runOnlyPendingTimers(); });
  }
  expect(preview.getAttribute("data-drawn")).toBe("complete");
  expect(preview.querySelectorAll('[class="markdown-h1"]')).toHaveLength(headingCount);
});

test("SvgFigure ignores unrelated root style updates like --app-height and rebuilds on real palette changes", async () => {
  jest.useRealTimers();
  const prevMo = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: page.window.MutationObserver });
  const urlSpy = spyOn(svgFigure, "svgFigureUrl");
  try {
    const waitStyleMutation = (mutate: () => void): Promise<void> =>
      new Promise((resolve) => {
        const mo = new MutationObserver(() => {
          mo.disconnect();
          resolve();
        });
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
        mutate();
      });

    const svg = "```svg\n<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"10\" height=\"10\"><rect width=\"10\" height=\"10\"/></svg>\n```";
    document.documentElement.style.setProperty("--text", "#111111");
    await page.render(createElement(SettingsProvider, { children: createElement(Markdown, { children: svg }) }));
    await act(async () => {
      await waitStyleMutation(() => document.documentElement.style.setProperty("--test-ready", "1"));
    });
    const initialCalls = urlSpy.mock.calls.length;
    expect(initialCalls).toBeGreaterThanOrEqual(1);

    // Unrelated root inline style change (--app-height) must not rebuild the SVG data URL.
    await act(async () => {
      await waitStyleMutation(() => document.documentElement.style.setProperty("--app-height", "720px"));
    });
    expect(urlSpy.mock.calls.length).toBe(initialCalls);

    // Changing an actual palette variable must rebuild the SVG data URL.
    await act(async () => {
      await waitStyleMutation(() => document.documentElement.style.setProperty("--text", "#222222"));
    });
    expect(urlSpy.mock.calls.length).toBe(initialCalls + 1);
  } finally {
    urlSpy.mockRestore();
    if (prevMo) Object.defineProperty(globalThis, "MutationObserver", prevMo);
    else Reflect.deleteProperty(globalThis, "MutationObserver");
  }
});

test("plain Markdown links work across SettingsProvider updates without throwing outside a provider", async () => {
  jest.useRealTimers();
  let toggleReuse: (() => void) | null = null;
  function Harness() {
    const { update } = useSettings();
    toggleReuse = () => update((s) => ({ reuseExternalLinkTab: !s.reuseExternalLinkTab }));
    return createElement(Markdown, { children: "Visit [example](https://example.com) now." });
  }
  await page.render(createElement(SettingsProvider, { children: createElement(Harness) }));
  expect(page.one("a").getAttribute("href")).toBe("https://example.com");
  await act(async () => { toggleReuse?.(); });
  expect(page.one("a").textContent).toBe("example");
});

test("code block headers show fence titles alongside the language token", async () => {
  jest.useRealTimers();
  const md = [
    '```ts title="src/app.ts"',
    "const x = 1;",
    "```",
    "",
    '```ts title="my file.ts" showLineNumbers',
    "const y = 2;",
    "```",
    "",
    '```title="notes.txt"',
    "plain note",
    "```",
    "",
    '```ts title=""',
    "const z = 3;",
    "```",
  ].join("\n");
  await page.render(createElement(SettingsProvider, { children: createElement(Markdown, { children: md }) }));
  const headers = [...page.container.querySelectorAll(".markdown-code-meta")].map((el) => ({
    primary: el.children[0]?.textContent,
    lang: el.querySelector(".markdown-code-lang")?.textContent ?? null,
  }));
  expect(headers).toEqual([
    { primary: "src/app.ts", lang: "ts" },
    { primary: "my file.ts", lang: "ts" },
    { primary: "notes.txt", lang: null },
    { primary: "ts", lang: null },
  ]);
});
