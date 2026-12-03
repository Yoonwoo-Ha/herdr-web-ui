import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { transcriptPage } from "../server/conversation.ts";
import type { ConversationResponse } from "../shared/protocol.ts";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";

let conversation!: ConversationResponse;

// Exercise the production bundler too: Vite must load the stylesheet with its JS chunk.
await withViteFixtureBrowser({
  tempPrefix: "herdr-math-browser-",
  fixture: "scripts/chat-history-fixture.tsx",
  fetch(_request, { pathname }) {
    if (pathname.endsWith("/pane/commands")) return Response.json({ commands: [] });
    if (pathname.endsWith("/pane/conversation")) return Response.json(conversation);
    return null;
  },
}, async ({ root, openPage }) => {
  const write = (answer: string) => {
    const path = join(root, "session.jsonl");
    writeFileSync(path, [
      { type: "session", version: 3, id: "s", timestamp: "2026-09-30T00:00:00Z", cwd: root },
      { type: "model_change", id: "m1", parentId: null, timestamp: "2026-09-30T00:00:00Z", provider: "test", modelId: "qwen-test" },
      { type: "message", id: "u1", parentId: "m1", timestamp: "2026-09-30T00:00:01Z", message: { role: "user", content: "show me some math" } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-09-30T00:00:02Z", message: {
        role: "assistant", model: "qwen-test", provider: "test", stopReason: "stop", usage: { input: 10, output: 4 },
        content: [{ type: "text", text: answer }],
      } },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n");
    const { source, turns, metadata } = transcriptPage("pi-transcript", path);
    conversation = { source, history_id: "fixture", cursor: null, turns, metadata, version: 1 };
  };
  // The notice and button locators are English; do not inherit the host's system language.
  const open = (run: (page: Page) => Promise<void>, beforeGoto?: (page: Page) => Promise<void>) =>
    openPage({
      width: 1200, height: 800, checkErrors: true,
      beforeGoto: async (page) => {
        await page.route("**/api/pane/conversation?*", (route) => route.fulfill({ json: conversation }));
        if (beforeGoto) await beforeGoto(page);
      },
    }, ({ page }) => run(page));

  const scripts: string[] = [];
  const mathAssets: string[] = [];
  write("Prose only, nothing to typeset.");
  await open(async (page) => {
    await page.getByText("Prose only, nothing to typeset.").waitFor();
    const atStart = scripts.length;
    assert.deepEqual(mathAssets, [], "prose fetches neither KaTeX JavaScript nor its stylesheet");
    assert.equal(await page.locator(".katex").count(), 0);

    write("Euler: \\(e^{i\\pi}+1=0\\)\n\n\\[\\int_0^1 x\\,dx = \\tfrac{1}{2}\\]");
    await page.evaluate(() => window.qa.refresh());
    await page.locator(".markdown-math .katex").waitFor();
    await page.locator(".markdown-math-display .katex-display").waitFor();
    assert.ok(scripts.length > atStart, "the first expression fetches the KaTeX chunk");
    // Rollup may split KaTeX into several chunks; what matters is that it comes now, and each file once
    const mathScripts = mathAssets.filter((path) => path.endsWith(".js"));
    assert.ok(mathScripts.length > 0, "the first expression fetches KaTeX's JavaScript");
    assert.equal(new Set(mathScripts).size, mathScripts.length, "each KaTeX script is fetched once");
    assert.equal(mathAssets.filter((path) => path.endsWith(".css")).length, 1);
    const fetched = mathAssets.length;
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".katex")!).fontFamily.includes("KaTeX_Main"));
    assert.match(await page.locator(".markdown-math .katex-mathml annotation").textContent() ?? "", /e\^\{i\\pi\}\+1=0/);

    const loaded = scripts.length;
    write("Again: \\(a^2+b^2=c^2\\)");
    await page.evaluate(() => window.qa.refresh());
    await page.getByText("Again:").waitFor();
    await page.locator(".markdown-math .katex").waitFor();
    assert.equal(scripts.length, loaded, "KaTeX is fetched once");
    assert.equal(mathAssets.length, fetched, "later expressions fetch no more KaTeX");
    assert.equal(await page.getByText("\\(a^2+b^2=c^2\\)").count(), 0, "a later expression is typeset at once");
    assert.equal(await page.locator(".update-notice").count(), 0, "math that loads asks for no reload");
  }, async (page) => {
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.resourceType() === "script") scripts.push(path);
      if (/\/katex-[^/]+\.(?:js|css)$/.test(path)) mathAssets.push(path);
    });
  });

  write("Prose only, nothing to typeset.");
  await open(async (offline) => {
    await offline.getByText("Prose only, nothing to typeset.").waitFor();
    let aborted = 0;
    let reloads = 0;
    offline.on("framenavigated", (frame) => { if (frame === offline.mainFrame()) reloads++; });
    const failedChunk = offline.waitForEvent("requestfailed", { predicate: (request) => request.resourceType() === "script", timeout: 5_000 });
    await offline.route("**/*.js", (route) => { aborted++; return route.abort(); });
    write("First: \\(x^2\\)\n\nSecond: \\(y^2\\)");
    await offline.evaluate(() => window.qa.refresh());
    await offline.getByText("\\(y^2\\)").waitFor();
    await failedChunk;
    assert.equal(await offline.locator(".katex").count(), 0);
    assert.equal(await offline.getByText("\\(x^2\\)").count(), 1, "an expression KaTeX could not reach shows its source");
    // the first load may abort several chunks (Vite preloads KaTeX's with its loader); count them once
    const abortedFirst = aborted;
    write("Later: \\(z^2\\)");
    await offline.evaluate(() => window.qa.refresh());
    await offline.getByText("\\(z^2\\)").waitFor();
    // a later expression does not ask again: Chrome would answer from the failed import without a
    // fetch, so the recovery is the reload line (lib/lazyChunk.ts), not a retry
    assert.equal(aborted, abortedFirst, "later expressions reuse the failed load without retrying");
    assert.equal(await offline.locator(".katex").count(), 0);
    const notice = offline.locator(".update-notice.is-warning");
    await notice.getByText("Part of the app could not load.").waitFor({ timeout: 5_000 });
    assert.equal(reloads, 0, "the page is not reloaded until it is asked to be");
    await offline.unroute("**/*.js");
    await Promise.all([offline.waitForEvent("load"), notice.getByRole("button", { name: "Reload app" }).click()]);
    assert.equal(reloads, 1, "Reload app reloads the page");
  });

  // a diagram chunk Mermaid loads on its own: its entry and the flowchart chunk load, then the
  // sequence diagram's is gone (a tab older than the server's build). Mermaid makes that a failed
  // render, as a diagram that does not parse is; Vite's loader still tells of it (lib/lazyChunk.ts)
  write("```mermaid\ngraph LR\n  A[Start] --> B[End]\n```");
  await open(async (diagrams) => {
    await diagrams.locator(".markdown-mermaid svg").waitFor({ timeout: 15_000 });
    assert.equal(await diagrams.locator(".update-notice").count(), 0, "a diagram that loads asks for no reload");
    write("```mermaid\ngraph LR\n  A[Start --> \n```");
    await diagrams.evaluate(() => window.qa.refresh());
    await diagrams.locator(".markdown-code").first().waitFor();
    await diagrams.waitForTimeout(800); // fixed wait: no reload notice may appear for the syntax error
    assert.equal(await diagrams.locator(".update-notice").count(), 0, "a syntax error asks for no reload");
    const goneChunk = diagrams.waitForEvent("requestfailed", { predicate: (request) => /\/sequenceDiagram-[^/]+\.js$/.test(request.url()), timeout: 5_000 });
    await diagrams.route(/\/sequenceDiagram-[^/]+\.js$/, (route) => route.abort());
    write("```mermaid\nsequenceDiagram\n  Alice->>Bob: Hi\n```");
    await diagrams.evaluate(() => window.qa.refresh());
    await goneChunk;
    await diagrams.locator(".update-notice.is-warning").getByText("Part of the app could not load.").waitFor({ timeout: 5_000 });
    assert.equal(await diagrams.locator(".markdown-mermaid svg").count(), 0, "the diagram whose chunk is gone stays a code block");
  });

  // only the stylesheet fails: Vite's loader never asks for a stylesheet twice, so a second try
  // would import the script alone and draw math unstyled. Every expression keeps its source.
  write("Prose only, nothing to typeset.");
  await open(async (unstyled) => {
    await unstyled.getByText("Prose only, nothing to typeset.").waitFor();
    const failedStyle = unstyled.waitForEvent("requestfailed", { predicate: (request) => /\/katex-[^/]+\.css$/.test(request.url()), timeout: 5_000 });
    await unstyled.route(/\/katex-[^/]+\.css$/, (route) => route.abort());
    write("First: \\(x^2\\)");
    await unstyled.evaluate(() => window.qa.refresh());
    await failedStyle;
    await unstyled.getByText("\\(x^2\\)").waitFor();
    await unstyled.unroute(/\/katex-[^/]+\.css$/);
    const katexAfter: string[] = [];
    unstyled.on("request", (request) => { if (/\/katex-[^/]+\.(?:js|css)$/.test(new URL(request.url()).pathname)) katexAfter.push(new URL(request.url()).pathname); });
    write("Later: \\(z^2\\)\n\nAnd: \\(w^2\\)\n\nAgain: \\(v^2\\)");
    await unstyled.evaluate(() => window.qa.refresh());
    await unstyled.getByText("Again:").waitFor();
    await unstyled.evaluate(() => fetch("/index.html").then((response) => response.text()));
    assert.deepEqual(katexAfter, [], "a later expression does not load KaTeX without its stylesheet");
    assert.equal(await unstyled.locator(".katex").count(), 0, "math is not drawn without its stylesheet");
    assert.equal(await unstyled.getByText("\\(v^2\\)").count(), 1, "a later expression keeps its source");
  });
  console.log("math: browser OK (KaTeX fetched with the first expression, once; inline and display typeset; offline keeps the source and offers a reload; a missing diagram chunk offers it too; a failed stylesheet is not retried into unstyled math)");
});
