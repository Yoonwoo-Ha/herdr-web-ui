import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { loadKatex, Markdown } from "../components/Markdown.tsx";
import { replySelectionText } from "../components/ReplyComments.tsx";
import { parseMarkdown } from "../../../../packages/protocol/markdown.ts";
import { chatSelectionClipboardPayload, formatCopiedMath, renderedClipboardPayload, type ClipboardNode } from "./markdownClipboard.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { SettingsProvider } from "./settings.ts";

const text = (value: string): ClipboardNode => ({ tag: "", text: value });
const element = (tag: string, content: readonly ClipboardNode[], attrs?: Record<string, string>): ClipboardNode => ({ tag, children: content, ...(attrs === undefined ? {} : { attrs }) });
const html = (nodes: readonly ClipboardNode[]): string => renderedClipboardPayload(nodes, "").html;

describe("renderedClipboardPayload", () => {
  test("rebuilds headings, lists, emphasis and safe links as rich HTML", () => {
    expect(html([
      element("H3", [text("Plan")], { class: "markdown-h1" }),
      element("UL", [
        element("LI", [element("STRONG", [text("First")])]),
        element("LI", [element("A", [text("Docs")], { href: "https://example.com" })]),
      ]),
    ])).toBe('<h3>Plan</h3><ul><li><strong>First</strong></li><li><a href="https://example.com">Docs</a></li></ul>');
  });

  test("retains nested ordered lists and their start number", () => {
    expect(html([element("OL", [
      element("LI", [text("Done"), element("UL", [element("LI", [text("Child")])])]),
    ], { start: "3" })])).toBe('<ol start="3"><li>Done<ul><li>Child</li></ul></li></ol>');
  });

  test("keeps an item's own number, and nothing else an item says", () => {
    expect(html([element("OL", [
      element("LI", [text("one")], { value: "1" }),
      element("LI", [text("four")], { value: "4", onclick: "x" }),
      element("LI", [text("odd")], { value: "4x" }),
    ])])).toBe('<ol><li value="1">one</li><li value="4">four</li><li>odd</li></ol>');
  });

  test("keeps code whitespace and leaves out a code block's label, controls and notes", () => {
    const code = "  one\n\n\n  two  ";
    expect(html([element("P", [text("Run this")]), element("DIV", [
      element("DIV", [element("SPAN", [text("ts")]), element("BUTTON", [text("Copy")], { class: "icon-button markdown-code-copy" })], { class: "markdown-code-header" }),
      element("P", [text("Couldn't copy. Select the text and copy it manually.")], { class: "markdown-code-error", role: "alert" }),
      element("PRE", [element("CODE", [text(code)])]),
      element("P", [text("Too long to highlight")], { class: "hl-note" }),
      element("BUTTON", [text("Show all 40 lines")], { class: "markdown-code-more" }),
    ], { class: "markdown-code" })])).toBe(`<p>Run this</p><pre><code>${code}</code></pre>`);
  });

  test("leaves out a folded code block's hidden tail, which the browser keeps in the page for Find", () => {
    expect(html([
      element("PRE", [element("CODE", [text("HEAD")])]),
      element("DIV", [text("TAIL")], { class: "markdown-code-tail", hidden: "until-found" }),
      element("P", [text("Outside")]),
    ])).toBe("<pre><code>HEAD</code></pre><p>Outside</p>");
  });

  test("keeps a hidden break that is there for a copy alone", () => {
    expect(html([element("P", [text("Chart"), element("BR", [], { hidden: "" }), text("Title")])])).toBe("<p>Chart<br>Title</p>");
  });

  test("keeps selected file and tool-path buttons' text and an image's fallback label", () => {
    expect(html([element("P", [
      element("BUTTON", [element("CODE", [text("main.ts")])], { class: "markdown-file" }),
      element("BUTTON", [text("/work/app/src/a.ts")], { "data-raw-path": "/work/app/src/a.ts", onclick: "openFile()" }),
      element("SPAN", [text("diagram")]),
    ])])).toBe("<p><code>main.ts</code>/work/app/src/a.tsdiagram</p>");
  });

  test("exports rich HTML without executable attributes, embedded resources, or unsafe links", () => {
    expect(html([
      element("P", [text('<hello & "world">')], { onclick: "alert(1)", style: "background:url(https://example.com)" }),
      element("SCRIPT", [text("alert(1)")]),
      element("IFRAME", [], { src: "https://example.com" }),
      element("IMG", [], { alt: "picture", src: "https://example.com/p.png", onerror: "alert(1)" }),
      element("A", [text("unsafe")], { href: "javascript:alert(1)" }),
      element("STRONG", [text("safe")]),
      element("SPAN", [text("hidden")], { "aria-hidden": "true" }),
    ])).toBe('<p>&lt;hello &amp; &quot;world&quot;&gt;</p>picture<a>unsafe</a><strong>safe</strong>');
  });

  test("retains quotes and tables as rich HTML", () => {
    expect(html([
      element("BLOCKQUOTE", [element("P", [text("Quote")])]),
      element("TABLE", [
        element("THEAD", [element("TR", [element("TH", [text("Name")])])]),
        element("TBODY", [element("TR", [element("TD", [text("a|b")])])]),
      ]),
    ])).toBe("<blockquote><p>Quote</p></blockquote><table><thead><tr><th>Name</th></tr></thead><tbody><tr><td>a|b</td></tr></tbody></table>");
  });

  test("preserves whitespace in preformatted math clipboard leaves", () => {
    const inlineMath: ClipboardNode = { tag: "", text: "$\\verb|a  b| < c$", math: "inline" };
    const blockMath: ClipboardNode = { tag: "", text: "$$\n  x = 1\n  y = 2\n$$", math: "block" };
    expect(html([element("P", [text("Given "), inlineMath, text(".")]), blockMath]))
      .toBe('<p>Given <span style="white-space:pre-wrap">$\\verb|a  b| &lt; c$</span>.</p><p style="white-space:pre-wrap">$$<br>  x = 1<br>  y = 2<br>$$</p>');
  });
});

describe("formatCopiedMath", () => {
  test("wraps inline formulas in $ and display formulas in $$ without stripping valid TeX whitespace", () => {
    expect(formatCopiedMath("x^2", false)).toBe("$x^2$");

    for (const tex of ["x\\ ", " x ", "\\$5", "a\\\\"]) {
      expect(parseMarkdown(`Cost ${formatCopiedMath(tex, false)} now.`)).toEqual([{ type: "paragraph", lines: [[{ type: "text", value: "Cost " }, { type: "math", value: tex }, { type: "text", value: " now." }]] }]);
    }
    expect(formatCopiedMath("\\verb|a  b|", false)).toBe("$\\verb|a  b|$");

    expect(formatCopiedMath("\\frac{a}{b}", true)).toBe("$$\\frac{a}{b}$$");

    expect(formatCopiedMath("  a = 1\n  b = 2", true)).toBe("$$\n  a = 1\n  b = 2\n$$");
    expect(formatCopiedMath("x\\ ", true)).toBe("$$\nx\\ \n$$");
    expect(parseMarkdown(formatCopiedMath("x\\ ", true))).toEqual([{ type: "math", value: "x\\ ", dollar: true }]);

    expect(formatCopiedMath("   ", false)).toBe("");
  });
});

describe("rendered KaTeX clipboard extraction", () => {
  let page: Page | null = null;
  afterEach(async () => {
    await page?.close();
    page = null;
  });

  async function renderMarkdown(source: string) {
    await loadKatex();
    page = openPage();
    await page.render(createElement(SettingsProvider, {
      children: createElement("div", { className: "chat-root" },
        createElement(Markdown, { children: source }),
      ),
    }));
    const root = page.one<HTMLDivElement>(".chat-root");
    return { page, root, selection: window.getSelection()! };
  }

  function selectRange(selection: Selection, startNode: Node, startOffset: number, endNode: Node, endOffset: number) {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function firstTextNode(node: Node): Text {
    const walker = document.createTreeWalker(node, 4);
    const first = walker.nextNode();
    if (!first) throw new Error("Expected a text node");
    return first as Text;
  }

  function lastTextNode(node: Node): Text {
    const walker = document.createTreeWalker(node, 4);
    let last: Node | null = null;
    for (let current = walker.nextNode(); current; current = walker.nextNode()) last = current;
    if (!last) throw new Error("Expected a text node");
    return last as Text;
  }

  test("copies rendered inline and display KaTeX with paragraph spacing without mutating DOM or Selection", async () => {
    const { root, selection } = await renderMarkdown("Solve $x^2 + 1$ now.\n\n$$\n\\frac{a}{b}\n$$\n\nDone.");
    const originalHtml = root.innerHTML;
    expect(root.querySelectorAll(".katex-mathml")).toHaveLength(2);
    expect(root.querySelectorAll(".katex-html")).toHaveLength(2);

    const range = document.createRange();
    range.selectNodeContents(root);
    selection.removeAllRanges();
    selection.addRange(range);
    let selectionChanges = 0;
    document.addEventListener("selectionchange", () => { selectionChanges++; });

    const standard = chatSelectionClipboardPayload(selection, root);
    expect(standard?.text).toBe("Solve $x^2 + 1$ now.\n\n$$\\frac{a}{b}$$\n\nDone.");
    expect(standard?.html).toBe('<p>Solve <span style="white-space:pre-wrap">$x^2 + 1$</span> now.</p><p style="white-space:pre-wrap">$$\\frac{a}{b}$$</p><p>Done.</p>');

    expect(root.innerHTML).toBe(originalHtml);
    expect(selectionChanges).toBe(0);
  });

  test("extracts a partial drag inside one formula without mutating Selection, DOM, or external live ranges", async () => {
    const { root, selection } = await renderMarkdown("Energy is $E = mc^2$.");
    const math = root.querySelector<HTMLElement>(".markdown-math")!;
    const visual = math.querySelector<HTMLElement>(".katex-html")!;
    const start = firstTextNode(visual);
    const end = lastTextNode(visual);
    const originalHtml = math.innerHTML;
    selectRange(selection, start, 0, end, end.length);

    const mark = document.createRange();
    mark.setStart(start, 0);
    mark.collapse(true);
    let selectionChanges = 0;
    const onSelectionChange = () => { selectionChanges++; };
    document.addEventListener("selectionchange", onSelectionChange);
    try {
      expect(chatSelectionClipboardPayload(selection, root)).toEqual({
        text: "$E = mc^2$",
        html: '<p><span style="white-space:pre-wrap">$E = mc^2$</span></p>',
      });
    } finally {
      document.removeEventListener("selectionchange", onSelectionChange);
    }

    expect(selectionChanges).toBe(0);
    expect(math.innerHTML).toBe(originalHtml);
    expect(mark.startContainer).toBe(start);
    expect(mark.startOffset).toBe(0);
    expect(selection.rangeCount).toBe(1);
    expect(selection.getRangeAt(0).startContainer).toBe(start);
    expect(selection.getRangeAt(0).endContainer).toBe(end);
  });

  test("ignores boundary touches, grazed hidden MathML, and KaTeX U+200B fraction spacers", async () => {
    const { root, selection } = await renderMarkdown("Before $\\frac{a}{b}$ after");
    const math = root.querySelector<HTMLElement>(".markdown-math")!;
    const beforeText = firstTextNode(math.previousSibling!);
    const leadingMathText = firstTextNode(math);
    selectRange(selection, beforeText, 0, leadingMathText, 0);
    expect(chatSelectionClipboardPayload(selection, root)).toEqual({ text: "Before ", html: "<p>Before </p>" });

    const visual = math.querySelector<HTMLElement>(".katex-html")!;
    const visualStart = firstTextNode(visual);
    selectRange(selection, beforeText, 0, visualStart, 0);
    expect(chatSelectionClipboardPayload(selection, root)).toEqual({ text: "Before ", html: "<p>Before </p>" });

    // Start at the end of numerator `a`, crossing only the trailing `.vlist-s` U+200B spacer into prose.
    const walker = document.createTreeWalker(visual, 4);
    let numeratorText: Text | null = null;
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      if ((current as Text).data === "a") numeratorText = current as Text;
    }
    expect(numeratorText).not.toBeNull();
    const afterText = lastTextNode(math.nextSibling!);
    selectRange(selection, numeratorText!, numeratorText!.length, afterText, afterText.length);
    expect(chatSelectionClipboardPayload(selection, root)).toEqual({ text: " after", html: "<p> after</p>" });
  });

  test("includes the complete formatted formula when a drag starts in prose and ends partway inside the formula", async () => {
    const { root, selection } = await renderMarkdown("Value $a + b$ tail");
    const math = root.querySelector<HTMLElement>(".markdown-math")!;
    const beforeText = firstTextNode(math.previousSibling!);
    const visualStart = firstTextNode(math.querySelector<HTMLElement>(".katex-html")!);
    selectRange(selection, beforeText, 0, visualStart, visualStart.length);

    expect(chatSelectionClipboardPayload(selection, root)).toEqual({
      text: "Value $a + b$",
      html: '<p>Value <span style="white-space:pre-wrap">$a + b$</span></p>',
    });
    expect(selection.getRangeAt(0).startContainer).toBe(beforeText);
    expect(selection.getRangeAt(0).endContainer).toBe(visualStart);
  });

  test("preserves TeX control spaces, literal spaces, and multiline display indentation in plain text and rich HTML", async () => {
    const { root, selection } = await renderMarkdown("Space \\(x\\ \\)  \n\nNext and $\\verb|a  b|$.\n\n$$\n  u = 1\n  v = 2\n$$");
    const range = document.createRange();
    range.selectNodeContents(root);
    selection.removeAllRanges();
    selection.addRange(range);

    expect(chatSelectionClipboardPayload(selection, root)).toEqual({
      text: "Space \\(x\\ \\)\n\nNext and $\\verb|a  b|$.\n\n$$\n  u = 1\n  v = 2\n$$",
      html: '<p>Space <span style="white-space:pre-wrap">\\(x\\ \\)</span>  </p><p>Next and <span style="white-space:pre-wrap">$\\verb|a  b|$</span>.</p><p style="white-space:pre-wrap">$$<br>  u = 1<br>  v = 2<br>$$</p>',
    });
  });

  test("excludes hidden math under display:none and closed details from both plain text and rich HTML, and never hijacks cross-root copy for them", async () => {
    await loadKatex();
    page = openPage();
    await page.render(createElement(SettingsProvider, {
      children: createElement("div", null,
        createElement("p", { className: "outside" }, "Outside"),
        createElement("div", { className: "chat-root" },
          createElement("p", { className: "lead" }, "Visible"),
          createElement("div", { className: "hidden-box", style: { display: "none" } },
            createElement(Markdown, { children: "Hidden $h_1$" }),
          ),
          createElement("details", { className: "closed-details" },
            createElement("summary", null, "Summary"),
            createElement("div", null, createElement(Markdown, { children: "Folded $h_2$" })),
          ),
          createElement(Markdown, { children: "Shown $y = 2x$." }),
        ),
      ),
    }));
    const root = page.one<HTMLDivElement>(".chat-root");
    const outside = page.one<HTMLParagraphElement>(".outside");
    const details = page.one<HTMLDetailsElement>(".closed-details");
    const selection = window.getSelection()!;

    // In-chat selection covering hidden display:none + closed details + visible math omits both hidden formulas from text and HTML.
    const inChat = document.createRange();
    inChat.selectNodeContents(root);
    selection.removeAllRanges();
    selection.addRange(inChat);
    expect(chatSelectionClipboardPayload(selection, root)).toEqual({
      text: "Visible\n\nSummary\n\nShown $y = 2x$.",
      html: '<p>Visible</p>Summary<p>Shown <span style="white-space:pre-wrap">$y = 2x$</span>.</p>',
    });

    // Cross-root selection crossing only the closed details (not the visible formula) does not claim the copy.
    selectRange(selection, outside.firstChild!, 0, details, details.childNodes.length);
    expect(chatSelectionClipboardPayload(selection, root)).toBeNull();

    // Cross-root selection reaching only offset 0 of a formula's first visual glyph does not claim the copy.
    const visibleVisual = root.querySelectorAll<HTMLElement>(".markdown-math .katex-html")[2]!;
    selectRange(selection, outside.firstChild!, 0, firstTextNode(visibleVisual), 0);
    expect(chatSelectionClipboardPayload(selection, root)).toBeNull();

    // Cross-root selection reaching the visible formula claims clean plain text only (html: null).
    selectRange(selection, outside.firstChild!, 0, lastTextNode(root), lastTextNode(root).length);
    expect(chatSelectionClipboardPayload(selection, root)).toEqual({
      text: "Outside\n\nVisible\n\nSummary\n\nShown $y = 2x$.",
      html: null,
    });
  });

  test("preserves list, empty table cells, tool-file links, and pre-wrap siblings alongside formulas", async () => {
    await loadKatex();
    page = openPage();
    await page.render(createElement(SettingsProvider, {
      children: createElement("div", { className: "chat-root" },
        createElement("p", { className: "chat-tool-file" },
          createElement("button", { type: "button", className: "chat-tool-file-link", "data-raw-path": "/work/app/src/a.ts" }, "apps/web/src/a.ts"),
        ),
        createElement("div", { className: "chat-thinking-body", style: { whiteSpace: "pre-wrap" } }, "one\n  two"),
        createElement(Markdown, { children: "- First $a$\n- Second $b$\n\n| Col1 | Col2 | Col3 |\n| --- | --- | --- |\n| A |  | $\\pi r^2$ |" }),
      ),
    }));
    const root = page.one<HTMLDivElement>(".chat-root");
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(root);
    selection.removeAllRanges();
    selection.addRange(range);

    const payload = chatSelectionClipboardPayload(selection, root);
    expect(payload?.text).toBe("/work/app/src/a.ts\n\none\n  two\nFirst $a$\nSecond $b$\nCol1\tCol2\tCol3\nA\t\t$\\pi r^2$");
    expect(payload?.html).toContain("/work/app/src/a.ts");
    expect(payload?.html).toContain('<span style="white-space:pre-wrap">one<br>  two</span>');
    expect(payload?.html).toContain('<tr><td>A</td><td></td><td><span style="white-space:pre-wrap">$\\pi r^2$</span></td></tr>');
  });

  test("restores the full URL of compact GitHub link chips on both math and non-math paths while keeping partial selections intact", async () => {
    const url = "https://github.com/devswha/ovis/pull/36";
    // Non-math path (whole paragraph, chip-only drag, and partial drag inside chip)
    const plain = await renderMarkdown(`See ${url} now.`);
    const chipLabel = plain.root.querySelector<HTMLElement>(".markdown-ext-label")!;
    expect(chipLabel.textContent).toBe("devswha/ovis#36");
    const whole = document.createRange();
    whole.selectNodeContents(plain.root);
    plain.selection.removeAllRanges();
    plain.selection.addRange(whole);
    expect(chatSelectionClipboardPayload(plain.selection, plain.root)).toEqual({
      text: `See ${url} now.`,
      html: `<p>See <a href="${url}">${url}</a> now.</p>`,
    });
    expect(chipLabel.textContent).toBe("devswha/ovis#36");

    const chipText = firstTextNode(chipLabel);
    selectRange(plain.selection, chipText, 0, chipText, chipText.length);
    expect(chatSelectionClipboardPayload(plain.selection, plain.root)).toEqual({
      text: url,
      html: `<p><a href="${url}">${url}</a></p>`,
    });
    expect(chipLabel.textContent).toBe("devswha/ovis#36");
    expect(plain.selection.toString()).toBe("devswha/ovis#36");

    selectRange(plain.selection, chipText, "devswha/".length, chipText, chipText.length);
    expect(chatSelectionClipboardPayload(plain.selection, plain.root)?.text).toBe("ovis#36");

    await page?.close();
    page = null;

    // Math path (extractNode)
    const withMath = await renderMarkdown(`See ${url} and $x$ now.`);
    const mathRange = document.createRange();
    mathRange.selectNodeContents(withMath.root);
    withMath.selection.removeAllRanges();
    withMath.selection.addRange(mathRange);
    expect(chatSelectionClipboardPayload(withMath.selection, withMath.root)).toEqual({
      text: `See ${url} and $x$ now.`,
      html: `<p>See <a href="${url}">${url}</a> and <span style="white-space:pre-wrap">$x$</span> now.</p>`,
    });
  });

  test("preserves turn file summary buttons in both math and non-math selection copies", async () => {
    await loadKatex();
    page = openPage();
    await page.render(createElement(SettingsProvider, {
      children: createElement("div", { className: "chat-root" },
        createElement(Markdown, { children: "Formula $x$." }),
        createElement("ul", { className: "chat-turn-files-list" },
          createElement("li", { className: "chat-turn-file is-edit" },
            createElement("button", { type: "button", className: "chat-turn-file-btn" },
              createElement("span", { className: "chat-turn-file-status is-edit", "aria-hidden": "true" }, "M"),
              createElement("span", { className: "chat-turn-file-path", "data-raw-path": "/work/app/src/app.ts" }, "apps/web/src/app.ts"),
              createElement("span", { className: "work-row-diffstat", "aria-hidden": "true" }, "+2"),
            ),
          ),
        ),
      ),
    }));
    const root = page.one<HTMLDivElement>(".chat-root");
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(root);
    selection.removeAllRanges();
    selection.addRange(range);

    const mathPayload = chatSelectionClipboardPayload(selection, root);
    expect(mathPayload?.text).toBe("Formula $x$.\n\n/work/app/src/app.ts");
    expect(mathPayload?.html).toContain("<li>/work/app/src/app.ts</li>");

    // Non-math path selecting only the file summary list also keeps the file path in rich HTML.
    const list = root.querySelector(".chat-turn-files-list")!;
    const listRange = document.createRange();
    listRange.selectNodeContents(list);
    selection.removeAllRanges();
    selection.addRange(listRange);
    const plainPayload = chatSelectionClipboardPayload(selection, root);
    expect(plainPayload?.text).toContain("/work/app/src/app.ts");
    expect(plainPayload?.html).toContain("<li>/work/app/src/app.ts</li>");
  });

  test("quotes TeX ending in a control space or text matching the timestamp across reply metadata and reads each KaTeX annotation once", async () => {
    await loadKatex();
    page = openPage();
    await page.render(createElement(SettingsProvider, {
      children: createElement("div", { className: "chat-root" },
        createElement("div", { className: "chat-turn-agent", id: "t1" },
          createElement(Markdown, { children: "\\(x\\ \\)" }),
          createElement("div", { className: "chat-turn-meta", style: { visibility: "visible" } }, "2m ago"),
        ),
        createElement("div", { className: "chat-turn-agent", id: "t2" },
          createElement(Markdown, { children: "$x$ until 14:30" }),
          createElement("div", { className: "chat-turn-meta", style: { visibility: "visible" } },
            createElement("time", { style: { visibility: "visible" } }, "14:30"),
          ),
        ),
      ),
    }));
    const root = page.one<HTMLDivElement>(".chat-root");
    const turn1 = root.querySelector<HTMLElement>("#t1")!;
    const turn2 = root.querySelector<HTMLElement>("#t2")!;
    const math1 = turn1.querySelector<HTMLElement>(".markdown-math")!;
    const math2 = turn2.querySelector<HTMLElement>(".markdown-math")!;
    for (const node of root.querySelectorAll(".chat-turn-meta, time")) {
      Object.defineProperty(node, "getClientRects", { configurable: true, value: () => [new page!.window.DOMRect(0, 0, 40, 12)] });
    }
    const originalQuery = math1.querySelector.bind(math1);
    let annotationReads = 0;
    math1.querySelector = ((selector: string) => {
      if (selector.includes("annotation")) annotationReads++;
      return originalQuery(selector);
    }) as typeof math1.querySelector;
    const selection = window.getSelection()!;
    const saved = [
      ["Element", Object.getOwnPropertyDescriptor(globalThis, "Element"), page.window.Element],
      ["NodeFilter", Object.getOwnPropertyDescriptor(globalThis, "NodeFilter"), page.window.NodeFilter],
    ] as const;
    for (const [key, , value] of saved) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    try {
      selectRange(selection, firstTextNode(math1), 0, turn1, turn1.childNodes.length);
      expect(replySelectionText(selection, root)).toBe("\\(x\\ \\)");
      expect(annotationReads).toBe(1);

      selectRange(selection, firstTextNode(math2), 0, turn2, turn2.childNodes.length);
      expect(replySelectionText(selection, root)).toBe("$x$ until 14:30");
    } finally {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });
});
