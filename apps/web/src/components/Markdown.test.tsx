import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act, createElement } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";

import { parseMarkdown } from "../../../../packages/protocol/markdown.ts";
import * as markdown from "../../../../packages/protocol/markdown.ts";
import * as markdownCache from "../lib/markdownCache.ts";
import * as mermaid from "../lib/mermaid.ts";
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

test("streaming Markdown splits settled prefix blocks, preserves DOM nodes, and only heals the trailing block", async () => {
  const first = "First settled paragraph.";
  const secondInitial = "Second **active";
  const secondNext = "Second **active** line.";
  using parseSpy = spyOn(markdown, "parseMarkdown");
  using cacheSpy = spyOn(markdownCache, "parseCachedMarkdown");
  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: first, streaming: true }),
  }));
  const firstParagraphNode = page.container.querySelectorAll("p")[0];
  expect(firstParagraphNode?.textContent).toBe(first);

  // Block 1 arrives: block 0 promotes from active -> settled in-place without remounting its <p>.
  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: `${first}\n\n${secondInitial}`, streaming: true }),
  }));

  const paragraphsAfterSplit = page.container.querySelectorAll("p");
  expect(paragraphsAfterSplit).toHaveLength(2);
  expect(paragraphsAfterSplit[0]).toBe(firstParagraphNode);
  expect(paragraphsAfterSplit[1]?.querySelector("strong")?.textContent).toBe("active");

  parseSpy.mockClear();
  cacheSpy.mockClear();

  // Updating the trailing block skips settled prefix blocks completely (memoized).
  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: `${first}\n\n${secondNext}`, streaming: true }),
  }));

  expect(page.container.querySelectorAll("p")[0]).toBe(firstParagraphNode);
  expect(cacheSpy).not.toHaveBeenCalled();
  expect(parseSpy).toHaveBeenCalledTimes(1);
  expect(parseSpy.mock.calls[0]?.[0]).toBe(secondNext);
});

test("streaming Markdown keeps the settled prefix node when the reply finishes", async () => {
  const text = "Settled prefix.\n\nActive tail.";
  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: text, streaming: true }),
  }));
  const prefix = page.one(".markdown p:first-child");
  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: text, streaming: false }),
  }));
  expect(page.one(".markdown p:first-child")).toBe(prefix);
  expect([...page.container.querySelectorAll(".markdown p")].map((node) => node.textContent)).toEqual(["Settled prefix.", "Active tail."]);
});

test("streaming Markdown falls back to single-pass parse when reference links or footnotes appear", async () => {
  const doc = "Read [the docs][d].\n\n[d]: https://example.com";
  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: doc, streaming: true }),
  }));
  expect(page.one(".markdown").textContent).toContain("Read [the docs][d].");
});

test("streamed, settled, and remounted code blocks render identical contents with a four-backtick line", async () => {
  const doc = "```markdown\nexample\n````\n\nFollowing paragraph.";
  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: doc, streaming: true }),
  }));
  const streamedCode = page.container.querySelector("pre code")?.textContent;
  const streamedParas = [...page.container.querySelectorAll("p")].map((node) => node.textContent);

  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: doc, streaming: false }),
  }));
  const settledCode = page.container.querySelector("pre code")?.textContent;
  const settledParas = [...page.container.querySelectorAll("p")].map((node) => node.textContent);

  await page.render(null);
  await page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: doc, streaming: false }),
  }));
  const remountedCode = page.container.querySelector("pre code")?.textContent;
  const remountedParas = [...page.container.querySelectorAll("p")].map((node) => node.textContent);

  expect(streamedCode).toBe(remountedCode);
  expect(settledCode).toBe(remountedCode);
  expect(streamedParas).toEqual(remountedParas);
  expect(settledParas).toEqual(remountedParas);
  expect(remountedCode?.trim()).toBe("example");
  expect(remountedParas).toContain("Following paragraph.");
});

test("a live snapshot paints its entire new paragraph in the same commit", async () => {
  const first = "A completed paragraph.";
  const second = "The newest paragraph arrives as one snapshot and is immediately visible.";
  const render = (text: string, streaming: boolean) => page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: text, streaming }),
  }));
  await render(first, true);
  const firstNode = page.container.querySelector("p");
  await render(`${first}\n\n${second}`, true);
  expect([...page.container.querySelectorAll("p")].map((node) => node.textContent)).toEqual([first, second]);
  expect(page.container.querySelector("p")).toBe(firstNode);
  await render(`${first}\n\n${second}`, false);
  expect(page.container.querySelector("p")).toBe(firstNode);
});

test("remounting math reuses markup without mixing inline and display modes", async () => {
  const katex = await loadKatex();
  using typeset = spyOn(katex, "renderToString");
  const doc = "Inline $u^4 + 7$.\n\n$$\nu^4 + 7\n$$";
  const render = () => page.render(createElement(SettingsProvider, { children: createElement(Markdown, { children: doc }) }));
  await render();
  expect(typeset).toHaveBeenCalledTimes(2);
  await page.render(null);
  await render();
  expect(page.container.querySelector(".markdown-math .katex")).not.toBeNull();
  expect(page.container.querySelector(".markdown-math-display .katex-display")).not.toBeNull();
  expect(typeset).toHaveBeenCalledTimes(2);
});

test("an oversized rendered equation remains visible without occupying the math cache", async () => {
  const katex = await loadKatex();
  const oversized = `<span class="katex">${"w".repeat(2_000_001)}</span>`;
  using typeset = spyOn(katex, "renderToString").mockReturnValue(oversized);
  const render = () => page.render(createElement(SettingsProvider, { children: createElement(Markdown, { children: "Inline $z^8 + 23$." }) }));
  await render();
  await page.render(null);
  await render();
  expect(page.container.querySelector(".markdown-math .katex")?.textContent?.length).toBe(2_000_001);
  expect(typeset).toHaveBeenCalledTimes(2);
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
    '```ts title="apps/web/src/app.ts"',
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
    { primary: "apps/web/src/app.ts", lang: "ts" },
    { primary: "my file.ts", lang: "ts" },
    { primary: "notes.txt", lang: null },
    { primary: "ts", lang: null },
  ]);
});

test("streaming Markdown marks its blocks to fade in as they are drawn, except the ones a reader has already seen", async () => {
  const render = (text: string, seen: boolean) => page.render(createElement(SettingsProvider, {
    children: createElement(Markdown, { children: text, streaming: true, seen }),
  }));
  await render("A reply that just began.", false);
  expect(page.one(".markdown").getAttribute("data-streaming")).toBe("true");
  await page.render(null);

  // a chat opened mid-reply, or a row the list draws again: what it mounts with stays still
  await render("Read before.", true);
  expect(page.one(".markdown").getAttribute("data-streaming")).toBeNull();
  const first = page.container.querySelector("p");
  await render("Read before.\n\nNew since.", true);
  expect(page.one(".markdown").getAttribute("data-streaming")).toBe("true");
  expect(page.container.querySelector("p")).toBe(first);
});

test("a Mermaid block that does not draw says so above its source, but never while its fence is still open", async () => {
  page.setGlobals({ MutationObserver: page.window.MutationObserver });
  using render = spyOn(mermaid, "renderMermaid").mockRejectedValue(new Error("Parse error"));
  const sentence = "This diagram could not be drawn, so its source is shown.";
  const show = async (source: string, streaming: boolean, key = "reply") => {
    render.mockClear();
    await page.render(createElement(SettingsProvider, { children: createElement(Markdown, { key, children: source, streaming }) }));
    // the wait before a render, then the chunk and the render itself
    await act(async () => { jest.advanceTimersByTime(300); });
    for (let turn = 0; turn < 20 && page.container.querySelector('[data-state="failed"]') === null; turn++) await act(async () => { await Promise.resolve(); });
    expect(page.one(".markdown-code").getAttribute("data-state"), key).toBe("failed");
  };
  const source = "```mermaid\nflowchart TD\n  A[host (one)] --> B\n```";
  await show(source, true);
  expect(render).toHaveBeenCalled();
  expect(page.container.textContent).not.toContain(sentence);
  await show(source, false);
  expect(page.one(".markdown-code-failed").textContent).toBe(sentence);
  expect(page.one("pre").textContent).toContain("A[host (one)] --> B");

  // half a chart, a blank line in it: no failure yet, however the reply around it is split into blocks
  const chart = "flowchart TD\n  A[one] --> B\n\n  B --> C[tw";
  const under = (by: string) => chart.split("\n").map((line) => line && by + line).join("\n");
  const open = {
    "a fence": `Here it is.\n\n\`\`\`mermaid\n${chart}`,
    "a fence that ends in blank lines": `\`\`\`mermaid\n${chart}\n\n`,
    "a longer fence": `\`\`\`\`mermaid\n${chart}`,
    "a fence in a list": `1. First\n\n   \`\`\`mermaid\n${under("   ")}`,
    "a fence in a nested list": `- First\n  - Second\n\n    \`\`\`mermaid\n${under("    ")}`,
    "a fence in a quote": `> \`\`\`mermaid\n${chart.replace(/^/gm, "> ")}`,
    "a fence below a link's address": `See [the notes][1].\n\n[1]: https://example.com\n\n\`\`\`mermaid\n${chart}`,
  };
  const said: string[] = [];
  for (const [name, reply] of Object.entries(open)) {
    await show(reply, true, name);
    expect(render.mock.calls.map(([drawn]) => drawn.trimEnd()), name).toEqual([chart]);
    if (page.container.querySelector(".markdown-code-failed") !== null) said.push(name);
  }
  expect(said).toEqual([]);
});
