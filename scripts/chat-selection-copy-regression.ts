import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit, type Locator, type Page } from "playwright-core";
import { FOLD_CODE_AFTER_LINES, FOLDED_CODE_LINES } from "../shared/markdown.ts";
import { checkChromeTmpdir } from "./chrome-path.ts";

const root = mkdtempSync(join(tmpdir(), "herdr-chat-selection-copy-"));
const longCode = Array.from({ length: FOLD_CODE_AFTER_LINES + 1 }, (_, index) => `line ${index + 1}`).join("\n");
const shownCode = longCode.split("\n").slice(0, FOLDED_CODE_LINES).join("\n");
const reply = "Outside **selection** and [docs](https://example.com).\n\n- First item\n- Second item\n- Third item\n\nKeep `src/main.ts` and `worker` here.\n\nNext paragraph.\n\n```sh\n  first\n\n  second  \n```\n\n| Name | Value |\n| --- | --- |\n| alpha | 1 |\n| beta | 2 |\n\n```\n" + longCode + "\n```\n\nOutside end.";
const mathReply = "Before $\\frac{a}{b}$ tail and $\\verb|x  y|$.\n\n$$\n  u = 1\n  v = 2\n$$\n\nEnd.";
const snapshot = "❯ Thought TPS Todo are my words\n\nThought: 1s\n\nTPS 12\n\nTodo\n[ ] task\nContext 20%\n──────\n  spaces preserved  \n" + "long-path-".repeat(100) + "\n";
const safari = process.env.COPY_WEBKIT === "1";
let mathMode = false;
let snapshotMode = false;
let snapshotReads = 0;
let growing = false;

async function readClipboard(page: Page): Promise<string> {
  const copied = safari ? null : await page.evaluate(() => navigator.clipboard.readText());
  // Read through native textarea paste too: WebKit has no clipboard-read permission.
  await page.evaluate(() => {
    const input = document.createElement("textarea");
    input.id = "clipboard-reader";
    document.body.append(input);
    input.focus();
  });
  await page.keyboard.press("ControlOrMeta+v");
  const value = await page.locator("#clipboard-reader").inputValue();
  await page.locator("#clipboard-reader").evaluate((node) => node.remove());
  if (copied !== null) assert.equal(value, copied, "native paste preserves copied text/plain");
  return value;
}

// A copy button writes the clipboard asynchronously: each write is counted once it is done, so a read waits for it
// (the button that was pressed can be redrawn meanwhile, so its own Copied mark is no signal). A refused write is not
// counted: the previous copy's text left on the clipboard must not pass for this one.
const countCopies = (): void => {
  const clipboard = navigator.clipboard;
  const write = clipboard.writeText.bind(clipboard);
  const counted = window as unknown as { copiesDone: number };
  counted.copiesDone = 0;
  clipboard.writeText = (text) => write(text).then(() => { counted.copiesDone++; });
};
const copiesDone = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { copiesDone: number }).copiesDone);
// A desktop's copy row takes pointer events only while its message is hovered: the pointer goes there first, and the
// click, not forced, waits until the button takes it (a forced click before the hover applies lands on the message).
async function copyWith(page: Page, button: Locator): Promise<void> {
  const before = await copiesDone(page);
  await button.hover({ force: true });
  await button.click();
  await page.waitForFunction((count) => (window as unknown as { copiesDone: number }).copiesDone > count, before);
}
try {
  const build = await Bun.build({ entrypoints: ["scripts/chat-virtual-fixture.tsx"], outdir: root, target: "browser", define: { "process.env.NODE_ENV": '"development"' } });
  assert.ok(build.success, String(build.logs));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/favicon.ico") return new Response(null, { status: 204 });
    if (path.endsWith("/pane/commands")) return Response.json({ commands: [] });
    if (path.endsWith("/pane/conversation")) return Response.json(snapshotMode
      ? { source: "scrollback", turns: [] }
      : { source: "claude-transcript", history_id: mathMode ? "math-fixture" : "copy-fixture", cursor: null, turns: [{ role: "assistant", ts: null, parts: [{ kind: "text", text: mathMode ? mathReply : reply }] }] });
    if (path.endsWith("/pane/read")) {
      snapshotReads++;
      const progress = Array.from({ length: snapshotReads * 30 }, (_, line) => `progress ${Math.floor(line / 30) + 1}.${line % 30 + 1}\n`).join("");
      return Response.json({ read: { text: growing ? snapshot + progress : snapshot, truncated: false } });
    }
    if (path === "/") return new Response('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/chat-virtual-fixture.css"></head><body><p id="outside">Before the chat</p><div id="root"></div><script type="module" src="/chat-virtual-fixture.js"></script></body></html>', { headers: { "content-type": "text/html" } });
    return new Response(Bun.file(join(root, path.slice(1))));
  } });
  try {
    if (!safari) checkChromeTmpdir();
    const browser = await (safari ? webkit : chromium).launch({ executablePath: safari ? undefined : process.env.CHROME_PATH, headless: true });
    try {
      for (const width of [1440, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "en-US", hasTouch: width === 390, isMobile: width === 390, permissions: safari ? [] : ["clipboard-read", "clipboard-write"] });
        await context.addInitScript(countCopies);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.getByText("Outside end.", { exact: true }).waitFor();
        await page.locator(".markdown").evaluate((node) => {
          const range = document.createRange();
          range.setStart(node.querySelector("li span")!.firstChild!, 0);
          range.setEndAfter(node.querySelector(".markdown-code")!);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        assert.equal(await readClipboard(page), "First item\nSecond item\nThird item\nKeep src/main.ts and worker here.\n\nNext paragraph.\n\n  first\n\n  second  \n", "a drag from a list through a code block copies the text as shown, without the block's language label");
        assert.deepEqual(await page.locator(".markdown").evaluate((node) => ({
          item: getComputedStyle(node.querySelector("li")!).display,
          paragraph: getComputedStyle(node.querySelector("p")!).display,
          file: getComputedStyle(node.querySelector(".markdown-file")!).getPropertyValue("-webkit-user-select"),
          label: getComputedStyle(node.querySelector(".markdown-code-header span")!).getPropertyValue("-webkit-user-select"),
          toggle: getComputedStyle(node.querySelector(".markdown-code-more")!).getPropertyValue("-webkit-user-select"),
        })), { item: "list-item", paragraph: "block", file: "text", label: "none", toggle: "none" }, "touch/WebKit CSS keeps semantic blocks and selectable file code, and no selectable code-block chrome");
        await page.locator(".markdown").evaluate((node) => {
          const items = node.querySelectorAll("li span");
          const range = document.createRange();
          range.setStart(items[0]!.firstChild!, 2);
          range.setEnd(items[2]!.firstChild!, 3);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        assert.equal(await readClipboard(page), "rst item\nSecond item\nThi", "a partial list keeps the browser's rows and endpoints without synthesized markers");
        await page.locator(".markdown-file code").evaluate((node) => {
          const range = document.createRange();
          range.setStart(node.firstChild!, 4);
          range.setEnd(node.firstChild!, 8);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        assert.equal(await readClipboard(page), "main", "a selection inside a file-code button keeps only selected text");
        await page.locator(".markdown p code").filter({ hasText: "worker" }).evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        assert.equal(await readClipboard(page), "worker", "inline command code is copied without Markdown backticks");
        for (const [selector, expectedText] of [["strong", "selection"], ["a", "docs"]] as const) {
          await page.locator(`.markdown p ${selector}`).first().evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            getSelection()!.removeAllRanges();
            getSelection()!.addRange(range);
          });
          await page.keyboard.press("ControlOrMeta+c");
          if (!safari) {
            const html = await page.evaluate(async () => {
              const items = await navigator.clipboard.read();
              return (await items[0]!.getType("text/html")).text();
            });
            assert.ok(html.includes(selector === "strong" ? "<strong>selection</strong>" : '<a href="https://example.com/">docs</a>'), `rich paste retains safe formatting: ${html}`);
          }
          assert.equal(await readClipboard(page), expectedText, "formatting and link destinations do not leak into plain text");
        }
        await page.locator(".markdown").evaluate((node) => {
          const paragraphs = node.querySelectorAll("p");
          const start = document.createTreeWalker(paragraphs[1]!, NodeFilter.SHOW_TEXT);
          let last = start.nextNode()!;
          while (start.nextNode()) last = start.currentNode;
          const end = document.createTreeWalker(paragraphs[2]!, NodeFilter.SHOW_TEXT).nextNode()!;
          const range = document.createRange();
          range.setStart(last, 1);
          range.setEnd(end, 4);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        assert.equal(await readClipboard(page), "here.\n\nNext", "prose-only partial endpoints retain the paragraph break");
        await page.locator(".markdown pre").first().evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        assert.equal(await readClipboard(page), "  first\n\n  second  ", "code-only selection keeps spaces and empty lines without fences");
        await page.locator(".markdown table").evaluate((node) => {
          const cells = node.querySelectorAll("th, td");
          const first = document.createTreeWalker(cells[0]!, NodeFilter.SHOW_TEXT).nextNode()!;
          const last = document.createTreeWalker(cells[cells.length - 1]!, NodeFilter.SHOW_TEXT).nextNode()!;
          const range = document.createRange();
          range.setStart(first, 0);
          range.setEnd(last, last.textContent!.length);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        if (!safari) {
          const html = await page.evaluate(async () => (await (await navigator.clipboard.read())[0]!.getType("text/html")).text());
          assert.ok(html.includes("<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>alpha</td><td>1</td></tr><tr><td>beta</td><td>2</td></tr></tbody></table>"), `rich paste keeps the table's rows and cells: ${html}`);
        }
        assert.equal(await readClipboard(page), "Name\tValue\nalpha\t1\nbeta\t2", "a table copies as the browser's tab-separated rows, without Markdown delimiters");
        await page.locator(".markdown").evaluate((node) => {
          const folded = node.querySelectorAll(".markdown-code")[1]!;
          const paragraphs = node.querySelectorAll("p");
          const range = document.createRange();
          range.setStart(document.createTreeWalker(folded.querySelector("pre")!, NodeFilter.SHOW_TEXT).nextNode()!, 0);
          range.setEnd(document.createTreeWalker(paragraphs[paragraphs.length - 1]!, NodeFilter.SHOW_TEXT).nextNode()!, 7);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        assert.equal(await readClipboard(page), `${shownCode}\nOutside`, "a drag out of a folded code block copies its shown lines, not its \"Show all\" toggle");
        await page.locator(".markdown").evaluate((node) => {
          const range = document.createRange();
          range.setStart(document.querySelector("#outside")!.firstChild!, 0);
          range.setEnd(document.createTreeWalker(node.querySelector("p")!, NodeFilter.SHOW_TEXT).nextNode()!, 7);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        if (!safari) {
          const html = await page.evaluate(async () => (await (await navigator.clipboard.read())[0]!.getType("text/html")).text());
          assert.ok(html.includes('id="outside"'), `a selection that starts outside the chat is left to the browser's own copy: ${html}`);
        }
        assert.equal(await readClipboard(page), "Before the chat\n\nOutside", "a selection that starts outside the chat copies the browser's own text");
        for (const alt of ["diagram", ""]) {
          const imageCopy = await page.locator(".markdown").evaluate((node, alt) => {
            const image = document.createElement("img");
            image.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
            image.alt = alt;
            node.append(image);
            const range = document.createRange();
            range.selectNode(image);
            getSelection()!.removeAllRanges();
            getSelection()!.addRange(range);
            const nativeText = getSelection()!.toString();
            const data = new DataTransfer();
            const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data });
            image.dispatchEvent(event);
            const result = { nativeText, handled: event.defaultPrevented, text: data.getData("text/plain"), html: data.getData("text/html") };
            getSelection()!.removeAllRanges();
            image.remove();
            return result;
          }, alt);
          assert.deepEqual(imageCopy, { nativeText: "", handled: true, text: "", html: alt }, "image-only selection cannot fall through to resource-bearing native HTML, even with no alt text");
        }
        await page.evaluate(() => getSelection()!.removeAllRanges());
        // on touch the copy row waits for a tap on the message's words
        if (width === 390) {
          await page.getByText("Outside end.", { exact: true }).tap();
          assert.notEqual(await page.locator(".chat-turn-agent").first().getAttribute("data-meta-open"), null, "a tap on the reply's words opens its copy row");
        }
        await copyWith(page, page.getByRole("button", { name: "Copy as markdown", exact: true }));
        assert.equal(await readClipboard(page), reply, "per-message Markdown Copy is unchanged");
        await copyWith(page, page.getByRole("button", { name: "Copy as plain text", exact: true }));
        assert.equal(await readClipboard(page), "Outside selection and docs.\n\n- First item\n- Second item\n- Third item\n\nKeep src/main.ts and worker here.\n\nNext paragraph.\n\n  first\n\n  second  \n\n\n| Name | Value |\n| --- | --- |\n| alpha | 1 |\n| beta | 2 |\n\n" + longCode + "\n\n\nOutside end.", "per-message Plain text Copy keeps text and line breaks");
        if (width === 1440) {
          mathMode = true;
          try {
            await page.evaluate(() => { window.chatQa.interactive(true); window.chatQa.refresh(); });
            await page.locator(".markdown-math-display .katex-html").waitFor();
            // Whole math turn
            await page.locator(".markdown").evaluate((node) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              getSelection()!.removeAllRanges();
              getSelection()!.addRange(range);
            });
            await page.keyboard.press("ControlOrMeta+c");
            assert.equal(await readClipboard(page), "Before $\\frac{a}{b}$ tail and $\\verb|x  y|$.\n\n$$\n  u = 1\n  v = 2\n$$\n\nEnd.", "rendered KaTeX copies cleanly with paragraph spacing and multiline indentation");
            if (!safari) {
              const html = await page.evaluate(async () => (await (await navigator.clipboard.read())[0]!.getType("text/html")).text());
              assert.ok(html.includes('white-space:pre-wrap') && html.includes("$$<br>  u = 1<br>  v = 2<br>$$"), `rich math HTML preserves indentation and breaks: ${html}`);
            }
            // Backward partial selection inside a rendered formula must settle with zero extra selectionchange events
            const settled = await page.locator(".markdown-math").first().evaluate(async (math) => {
              const visual = math.querySelector<HTMLElement>(".katex-html")!;
              const walker = document.createTreeWalker(visual, NodeFilter.SHOW_TEXT);
              const texts: Text[] = [];
              for (let current = walker.nextNode(); current; current = walker.nextNode()) texts.push(current as Text);
              const start = texts[0]!;
              const end = texts[texts.length - 1]!;
              const selection = getSelection()!;
              selection.setBaseAndExtent(end, end.length, start, 0);
              await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
              let extra = 0;
              const count = () => { extra++; };
              document.addEventListener("selectionchange", count);
              await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
              document.removeEventListener("selectionchange", count);
              return { extra, anchorSame: selection.anchorNode === end, focusSame: selection.focusNode === start, offerVisible: document.querySelector(".selection-offer") !== null };
            });
            assert.deepEqual(settled, { extra: 0, anchorSame: true, focusSame: true, offerVisible: true }, "partial backward selection inside KaTeX settles without selectionchange loops and keeps backward endpoints");
            await page.keyboard.press("ControlOrMeta+c");
            assert.equal(await readClipboard(page), "$\\frac{a}{b}$", "partial backward drag inside a formula copies the complete TeX");
            // Boundary drag starting after fraction numerator `a` across KaTeX's trailing U+200B spacer must not include the fraction
            await page.locator(".markdown").evaluate((node) => {
              const math = node.querySelector<HTMLElement>(".markdown-math")!;
              const visual = math.querySelector<HTMLElement>(".katex-html")!;
              const walker = document.createTreeWalker(visual, NodeFilter.SHOW_TEXT);
              let numerator: Text | null = null;
              for (let current = walker.nextNode(); current; current = walker.nextNode()) {
                if ((current as Text).data === "a") numerator = current as Text;
              }
              const tail = document.createTreeWalker(math.nextSibling!, NodeFilter.SHOW_TEXT).nextNode()! as Text;
              const range = document.createRange();
              range.setStart(numerator!, numerator!.length);
              range.setEnd(tail, " tail".length);
              getSelection()!.removeAllRanges();
              getSelection()!.addRange(range);
            });
            await page.keyboard.press("ControlOrMeta+c");
            assert.equal(await readClipboard(page), " tail", "dragging from the end of a fraction numerator across KaTeX's U+200B spacer does not copy the fraction");
          } finally {
            mathMode = false;
          }
        }
        await context.close();
        console.log(`PASS ${width}: selections copy as shown with safe rich HTML; explicit MD/TXT copy is unchanged`);
      }
      snapshotMode = true;
      for (const width of [360, 393, 430]) {
        const context = await browser.newContext({ viewport: { width, height: 800 }, locale: "en-US", hasTouch: true, isMobile: true, permissions: safari ? [] : ["clipboard-read", "clipboard-write"] });
        await context.addInitScript(countCopies);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.goto(`http://127.0.0.1:${server.port}/`);
        const terminal = page.locator(".chat-terminal-snapshot");
        await terminal.waitFor();
        assert.equal(await terminal.locator("pre").textContent(), snapshot, "the terminal read is not split or filtered");
        assert.equal(await page.locator(".chat-turn-agent, .chat-agent-meta").count(), 0, "terminal output is not presented as assistant turns");
        assert.equal(await terminal.getByRole("button", { name: "Copy as plain text" }).count(), 1);
        await copyWith(page, terminal.getByRole("button", { name: "Copy as plain text" }));
        assert.equal(await readClipboard(page), snapshot, "the single copy action preserves the snapshot");
        const layout = await page.evaluate(() => {
          const stack = document.querySelector<HTMLElement>(".terminal-stack")!;
          const view = document.querySelector<HTMLElement>(".chat-view")!;
          stack.style.setProperty("--composer-over", "150px");
          view.scrollTop = view.scrollHeight;
          return { bodyWidth: document.documentElement.scrollWidth, viewport: window.innerWidth,
            preWidth: document.querySelector<HTMLElement>(".chat-terminal-snapshot pre")!.scrollWidth,
            preClient: document.querySelector<HTMLElement>(".chat-terminal-snapshot pre")!.clientWidth,
            padding: parseFloat(getComputedStyle(view).paddingBottom) };
        });
        assert.ok(layout.bodyWidth <= layout.viewport && layout.preWidth <= layout.preClient, `snapshot overflows at ${width}: ${JSON.stringify(layout)}`);
        assert.ok(layout.padding >= 150, `composer clearance is missing at ${width}: ${JSON.stringify(layout)}`);
        growing = true;
        try {
          const pre = terminal.locator("pre");
          const view = page.locator(".chat-view");
          await view.evaluate((node) => { node.scrollTop = node.scrollHeight; });
          const before = (await pre.textContent())!;
          await page.evaluate(() => window.chatQa.refresh());
          await page.waitForFunction((previous) => {
            const node = document.querySelector<HTMLElement>(".chat-view")!;
            const text = document.querySelector(".chat-terminal-snapshot pre")!.textContent!;
            return text !== previous && text.length > previous.length && node.scrollHeight - node.scrollTop - node.clientHeight <= 2;
          }, before);
          const selected = await pre.evaluate((node) => new Promise<string>((resolve) => {
            const text = node.firstChild!;
            const at = text.textContent!.indexOf("spaces preserved");
            const range = document.createRange();
            range.setStart(text, at);
            range.setEnd(text, at + "spaces preserved".length);
            document.addEventListener("selectionchange", () => resolve(getSelection()!.toString()), { once: true });
            getSelection()!.removeAllRanges();
            getSelection()!.addRange(range);
          }));
          const pinned = (await pre.textContent())!;
          await view.evaluate((node) => { node.scrollTop = node.scrollHeight; });
          await page.evaluate(() => window.chatQa.refresh());
          await page.locator(".chat-terminal-snapshot[data-newer-read]").waitFor();
          assert.equal(await page.evaluate(() => getSelection()!.toString()), selected, "a newer read keeps the selection");
          assert.equal(await pre.textContent(), pinned, "the newer read waits while the snapshot is selected");
          await page.evaluate(() => getSelection()!.removeAllRanges());
          // measured in the frame the newer read is drawn: a later poll's own follow must not hide a missed one
          const released = await (await page.waitForFunction(() => {
            const snapshot = document.querySelector(".chat-terminal-snapshot");
            if (snapshot === null || snapshot.hasAttribute("data-newer-read")) return null;
            const node = document.querySelector<HTMLElement>(".chat-view")!;
            return { length: snapshot.querySelector("pre")!.textContent!.length, gap: node.scrollHeight - node.scrollTop - node.clientHeight };
          }, undefined, { polling: "raf" })).jsonValue() as { length: number; gap: number };
          assert.ok(released.length > pinned.length, "the newer read shows once the selection lets go");
          assert.ok(released.gap <= 2, `the chat at its end follows the read drawn when the selection lets go: ${JSON.stringify(released)}`);
        } finally { growing = false; }
        await context.close();
        console.log(`PASS ${width}: terminal snapshot wraps, copies verbatim and keeps composer clearance`);
      }
    } finally { await browser.close(); }
  } finally { await server.stop(true); }
} finally { rmSync(root, { recursive: true, force: true }); }
