/**
 * A link pressed in a pane that is not the selected one, while a file stands beside the selected one: the press selects
 * the link's pane and its click still opens the link, as no pane moves for it. A file stands beside the pane its link was
 * pressed in, and the other pane keeps its own; a web link pressed with Ctrl opens its page. A press dragged off the
 * link before the release opens nothing. With a mouse and with a finger.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";
import { DEMO_PREFIX, serveDemo } from "./demo-server.ts";
import { closeDocuments } from "./doc-panel.ts";

const evidence = process.env.UI_EVIDENCE_DIR;

const FILES_SCRIPT = `<script>(${(() => {
  const demoFetch = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.pathname.endsWith("/workspace/directories") && (init?.method ?? "GET") === "GET") {
      const listing = await (await demoFetch(input, init)).json();
      return Response.json({ ...listing, files: [{ name: "README.md", size: 64 }] });
    }
    const path = url.searchParams.get("path") ?? "";
    const text = `# ${path}\n\nShown for ${path}.\n`;
    const name = path.split("/").pop() ?? path;
    if (url.pathname.endsWith("/fs/stat")) return Response.json({ path, name, kind: "text", mime: "text/markdown", size: text.length });
    if (url.pathname.endsWith("/fs/file")) return new Response(text, { headers: { "content-type": "text/markdown" } });
    return demoFetch(input, init);
  }) as typeof window.fetch;
}).toString()})();</script>`;

await withDemoBrowser({ tempPrefix: "ovis-file-link-other-pane-demo-", afterTransport: FILES_SCRIPT }, async ({ app, newContext, baseUrl }) => {
  // a second origin for the same files: the page a link leaves the app for
  const draftServer = serveDemo(app);
  try {
    const draftPath = "doc/draft-ietf-httpapi-idempotency-key-header.html";
    const draftUrl = new URL(`${DEMO_PREFIX}${draftPath}`, draftServer.url).href;
    mkdirSync(join(app, "doc"));
    writeFileSync(join(app, draftPath), "<title>draft</title><h1>Idempotency-Key draft</h1>");
    // The first navigation of a background tab must reach the fixture even before
    // Playwright can attach to the tab and intercept requests.
    const transport = join(app, "demo-transport.js");
    const demo = readFileSync(transport, "utf8");
    const ietf = "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/";
    assert.ok(demo.includes(ietf), "the conversation has the draft link");
    writeFileSync(transport, demo.replace(ietf, draftUrl));
    const chatPane = panes.api;
    const errors: string[] = [];

    const open = async (touch: boolean) => {
      // wide enough for two panes, each with a panel of its own
      const context = await newContext({ viewport: { width: 1920, height: 900 }, hasTouch: touch });
      await context.addInitScript(() => {
        if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(chatPane)}&view=chat`);
      const chatFrame = page.locator(`section.pane-frame[data-layout-pane=${JSON.stringify(chatPane)}]`);
      await chatFrame.locator("button.markdown-file", { hasText: "src/lib/idempotency.ts" }).waitFor();
      const shellPane = await page.evaluate(async (pane_id) => {
        const response = await window.fetch("/api/pane/split", { method: "POST", body: JSON.stringify({ pane_id, direction: "right" }) });
        return ((await response.json()) as { pane: { pane_id: string } }).pane.pane_id;
      }, chatPane);
      return { context, page, chatFrame, shellFrame: page.locator(`section.pane-frame[data-layout-pane=${JSON.stringify(shellPane)}]`), shellPane };
    };
    type Opened = Awaited<ReturnType<typeof open>>;
    const panelOf = (page: Opened["page"], pane: string) => page.locator(`.doc-panel[data-doc-panel=${JSON.stringify(pane)}]`);
    const selected = (page: Opened["page"], pane: string) => page.waitForFunction((id) => new URLSearchParams(location.search).get("pane") === id, pane);

    /** The shell pane selected, with README beside it, and nothing beside the chat's pane. */
    const besideShell = async ({ page, shellFrame, shellPane }: Opened, touch = false): Promise<void> => {
      const press = (target: Locator): Promise<void> => touch ? target.tap() : target.click();
      if (await panelOf(page, chatPane).count() > 0) await closeDocuments(panelOf(page, chatPane), press);
      await press(shellFrame.locator(".pane-frame-head"));
      await selected(page, shellPane);
      if (await panelOf(page, shellPane).count() > 0) return;
      await press(page.locator(".header-files-button"));
      await press(panelOf(page, shellPane).getByRole("treeitem", { name: "README.md", exact: true }));
      await panelOf(page, shellPane).getByText("Shown for", { exact: false }).waitFor();
    };

    // The chat follows its end, and a scroll no reader's input made is the layout's to it: it goes back to its end, and
    // the link with it. Jump to latest says the chat follows its end no more: from then on the link stays put.
    const inView = async ({ chatFrame }: Opened, link: Locator): Promise<void> => {
      const away = chatFrame.locator(".chat-virtual-jump");
      const deadline = Date.now() + 10_000;
      for (;;) {
        await link.scrollIntoViewIfNeeded();
        await away.waitFor({ timeout: 250 }).catch(() => {});
        const rests = (await away.isVisible()) && await link.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        });
        if (rests) return;
        if (Date.now() > deadline) throw new Error("the chat never left its end with the link in view");
      }
    };
    const opensBeside = async ({ page, shellPane }: Opened, what: string): Promise<void> => {
      await selected(page, chatPane);
      await panelOf(page, chatPane).getByText("Shown for src/lib/idempotency.ts", { exact: false }).waitFor();
      assert.deepEqual(await panelOf(page, chatPane).getByRole("tab").allTextContents(), ["idempotency.ts"], `${what}: the file stands beside the pane its link was pressed in`);
      assert.deepEqual(await panelOf(page, shellPane).getByRole("tab").allTextContents(), ["README.md"], `${what}: the other pane keeps its own`);
      assert.equal(await page.getByRole("dialog").count(), 0, `${what}: no popup opens`);
    };

    const desktop = await open(false);
    {
      const { page, chatFrame, shellFrame } = desktop;
      const link = chatFrame.locator("button.markdown-file", { hasText: "src/lib/idempotency.ts" });
      await besideShell(desktop);
      await inView(desktop, link);
      await link.click();
      await opensBeside(desktop, "a mouse press on a file link");
      if (evidence) await page.screenshot({ path: join(evidence, "file-link-other-pane-1920.png") });
      console.log("PASS a file link pressed in a pane that is not selected opens its file beside that pane, and the file beside the other pane stays");

      await besideShell(desktop);
      await inView(desktop, link);
      const box = await link.boundingBox();
      const shellBox = await shellFrame.boundingBox();
      assert.ok(box && shellBox, "the link and the shell pane are laid out");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await selected(page, chatPane);
      assert.deepEqual(await link.boundingBox(), box, "the pane the press selects moves nothing under the pointer");
      await page.mouse.move(shellBox.x + shellBox.width / 2, shellBox.y + shellBox.height / 2, { steps: 4 });
      await page.mouse.up();
      await panelOf(page, chatPane).waitFor({ state: "attached", timeout: 1_000 }).catch(() => {});
      assert.equal(await panelOf(page, chatPane).count(), 0, "a press dragged off the link opens nothing");
      console.log("PASS a press on that link dragged off it before the release opens nothing");

      await besideShell(desktop);
      const web = chatFrame.locator(`a[href=${JSON.stringify(draftUrl)}]`);
      await inView(desktop, web);
      const [opened] = await Promise.all([desktop.context.waitForEvent("page"), web.click({ modifiers: ["Control"] })]);
      await selected(page, chatPane);
      await opened.waitForURL(draftUrl, { waitUntil: "commit" });
      await opened.getByRole("heading", { name: "Idempotency-Key draft", exact: true }).waitFor({ timeout: 10_000 });
      console.log("PASS a web link pressed with Ctrl in a pane that is not selected opens its page");
      await desktop.context.close();
    }

    const touch = await open(true);
    {
      const link = touch.chatFrame.locator("button.markdown-file", { hasText: "src/lib/idempotency.ts" });
      await besideShell(touch, true);
      await inView(touch, link);
      await link.tap();
      await opensBeside(touch, "a tap on a file link");
      console.log("PASS a tap on a file link in a pane that is not selected opens its file beside that pane");
    }
    assert.deepEqual(errors, []);
  } finally { await draftServer.stop(true); }
});
