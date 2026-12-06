import { expect, test } from "bun:test";
import { createElement } from "react";
import { parseMarkdown } from "../../shared/markdown.ts";
import { openPage } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { loadKatex } from "./Markdown.tsx";
import { TextFileView } from "./TextFileView.tsx";

test("copy in a Markdown file preview retains the TeX source of selected formulas", async () => {
  await loadKatex();
  const page = openPage();
  try {
    const blocks = parseMarkdown("# Guide\n\nSolve $x^2 + 1$ now.\n\n$$\n\\frac{a}{b}\n$$");
    await page.render(createElement(SettingsProvider, { children: createElement(TextFileView, {
      path: "/w/guide.md", blocks, lines: [], virtual: null, selectable: false,
      onOpen() {}, sourceRef: { current: null }, markedLine: null,
    }) }));
    const preview = page.one(".file-viewer-markdown");
    expect(preview.querySelectorAll(".katex-html")).toHaveLength(2);
    const copy = (start: Element, end: Element) => {
      const range = document.createRange();
      range.setStartBefore(start);
      range.setEndAfter(end);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const data = new page.window.DataTransfer();
      const event = new page.window.ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data });
      page.window.document.body.dispatchEvent(event);
      selection.removeAllRanges();
      return { handled: event.defaultPrevented, text: data.getData("text/plain"), html: data.getData("text/html") };
    };
    const inline = preview.querySelector("p")!;
    const display = preview.querySelector(".markdown-math-display")!;
    const heading = preview.querySelector(".markdown-h1")!;
    expect(copy(inline, display)).toEqual({ handled: true, text: "Solve $x^2 + 1$ now.\n\n$$\\frac{a}{b}$$", html: '<p>Solve <span style="white-space:pre-wrap">$x^2 + 1$</span> now.</p><p style="white-space:pre-wrap">$$\\frac{a}{b}$$</p>' });
    expect(copy(heading, heading).handled).toBe(false);
  } finally {
    await page.close();
  }
});

test("copy in a Markdown file preview restores full URLs of compact GitHub link chips even without math", async () => {
  const page = openPage();
  try {
    const url = "https://github.com/devswha/ovis/pull/36";
    const blocks = parseMarkdown(`# Guide\n\nSee ${url} now.`);
    await page.render(createElement(SettingsProvider, { children: createElement(TextFileView, {
      path: "/w/guide.md", blocks, lines: [], virtual: null, selectable: false,
      onOpen() {}, sourceRef: { current: null }, markedLine: null,
    }) }));
    const preview = page.one(".file-viewer-markdown");
    const paragraph = preview.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new page.window.DataTransfer();
    const event = new page.window.ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data });
    page.window.document.body.dispatchEvent(event);
    selection.removeAllRanges();
    expect(event.defaultPrevented).toBe(true);
    expect(data.getData("text/plain")).toBe(`See ${url} now.`);
    expect(data.getData("text/html")).toBe(`<p>See <a href="${url}">${url}</a> now.</p>`);
  } finally {
    await page.close();
  }
});
