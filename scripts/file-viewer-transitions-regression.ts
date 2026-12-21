/**
 * The last part of scripts/file-viewer-regression.ts: the report links, a refused file, Close and Back, and the
 * history transitions of each way to open and leave a file. `a` and `b` are what the reader and panel parts left.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Request } from "playwright-core";
import { pageFileHooks, pageMediaResponse, PAGE_MEDIA_LIFETIME_MS, forgetPageMedia } from "../apps/host/services/files/file-page.ts";
import { sheetRisen } from "./settings-page.ts";
import { drawsNoDroplet } from "./draws-no-droplet.ts";
import { sheetsSettled } from "./sheets-settled.ts";
import type { Machine } from "../packages/protocol/protocol.ts";
import { routeDrained } from "./drained-route.ts";
import { machineEventTold } from "./machine-event-wait.ts";
import { recordHistory, tracedWait } from "./history-trace.ts";
import type { FileViewerShared } from "./file-viewer-regression.ts";
import type { FileViewerReader } from "./file-viewer-reader-regression.ts";
import type { FileViewerPanel } from "./file-viewer-panel-regression.ts";

export async function fileViewerTransitions(m: FileViewerShared, a: FileViewerReader, b: FileViewerPanel) {
  const { withoutWorker, root, longPreviewHeadings, markdownPath, openSettingsByKeys, reportUrl, activateInTranscript,
    openFiles, reportArrivals } = m;
  const { origin, context, pane, page, frozen, contentsLink, errors, browser } = a;
  const { virtualRows } = b;
  let checkedUntil = 0;
  const noLongTask = async (name: string): Promise<void> => {
    const readAt = await page.evaluate(() => new Promise<number>((resolve) => {
      requestAnimationFrame(() => setTimeout(() => resolve(performance.now()), 0));
    }));
    const longTasks = await frozen(checkedUntil);
    checkedUntil = readAt;
    assert.deepEqual(longTasks, [], `${name}: no task held the page for two seconds`);
  };
  if (m.units.standalone) for (const width of [1280, 601, 600, 390]) {
    const readerContext = await withoutWorker(await browser.newContext({ viewport: { width, height: 800 } }));
    await drawsNoDroplet(readerContext);
    try {
      const readerPage = await readerContext.newPage();
      await readerPage.goto(`${origin}/?read=${encodeURIComponent(join(root, "long.md"))}`);
      const readerBody = readerPage.locator(".file-reader-body");
      await readerBody.locator(".file-viewer-markdown p").first().waitFor();
      const readerPreview = readerBody.locator('.file-viewer-markdown[data-drawn="complete"]');
      // A loaded runner can take longer to draw this large file; the signal ends the wait early (#4185).
      await readerPreview.waitFor({ timeout: 30_000 });
      assert.equal(await readerPreview.locator(".markdown-h1").count(), longPreviewHeadings);
      const geometry = await readerBody.evaluate((element) => ({ height: element.clientHeight, scrollHeight: element.scrollHeight, viewport: innerHeight }));
      assert.ok(geometry.height < geometry.viewport, `${width}px: standalone reader body is bounded by the viewport`);
      assert.ok(geometry.scrollHeight > geometry.height, `${width}px: long document has an internal scroll range`);
      assert.equal(await readerBody.evaluate((element) => element === document.activeElement), true, `${width}px: the opened document holds the focus`);
      // One scroll of the body at a time, each awaited to its end. Page Down scrolls smoothly, and a
      // reset or a wheel sent while that animation still runs on the compositor races it, so the
      // first scroll frame is not the end. The listener is armed before the key, reset or wheel.
      const nextScrollEnd = async () => {
        const ended = await readerBody.evaluateHandle((element) => {
          const state: { top: number | null } = { top: null };
          element.addEventListener("scrollend", () => { state.top = element.scrollTop; }, { once: true });
          return state;
        });
        return async () => {
          await readerPage.waitForFunction((state) => state.top !== null, ended);
          return ended.evaluate((state) => state.top ?? 0);
        };
      };
      const pagedDown = await nextScrollEnd();
      await readerPage.keyboard.press("PageDown");
      assert.ok(await pagedDown() > 0, `${width}px: Page Down scrolls the document body`);
      assert.equal(await readerPage.evaluate(() => window.scrollY), 0, `${width}px: Page Down scrolls the document body, not the page`);
      const reset = await nextScrollEnd();
      await readerBody.evaluate((element) => { element.scrollTop = 0; });
      await reset();
      if (width === 1280) {
        const pdf = (await readerPage.pdf({ format: "A4" })).toString("latin1");
        const printed = pdf.match(/\/Type\s*\/Page(?!s)\b/g)?.length ?? 0;
        assert.ok(printed > 10, `the printed document runs over its pages, not one screen cut off (${printed} pages)`);
      }
      await readerPage.mouse.move(width / 2, 400);
      const wheeled = await nextScrollEnd();
      await readerPage.mouse.wheel(0, 600);
      assert.ok(await wheeled() > 0, `${width}px: the wheel scrolls the document body`);
      assert.equal(await readerPage.evaluate(() => window.scrollY), 0, `${width}px: wheel scroll belongs to the document body, not the page`);
      console.log(`PASS standalone Markdown reader scroll ownership and keys${width === 1280 ? ", print" : ""}: ${width}px`);
    } finally {
      await readerContext.close();
    }
  }
  // A part that starts with these units has read nothing of the server yet, which may still be on its first read of
  // herdr: the roster names this PC before it holds its session. Its machine events say when it does.
  await machineEventTold(origin, (event) => event.type === "machines" && Boolean(event.machines.find((machine) => machine.id === "local")?.snapshot),
    "the server held this PC's session", 15_000);
  const roster: { machines: Machine[] } = await (await context.request.get(`${origin}/api/machines`)).json();
  const local = roster.machines.find((machine) => machine.id === "local");
  assert.ok(local?.snapshot);
  const remote: Machine = { ...local, id: "remote-fixture", name: "Remote fixture", snapshot: { ...local.snapshot, panes: [], workspaces: [], tabs: [], layouts: [], agents: [] } };
  if (m.units.standalone) for (const target of ["remote-fixture", "local", "missing-fixture"]) {
    const ownerContext = await withoutWorker(await browser.newContext());
    await drawsNoDroplet(ownerContext);
    const fileRequests: string[] = [];
    await ownerContext.addInitScript(({ stored, pane }) => {
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
      sessionStorage.setItem("ovis:selection", JSON.stringify({ machine_id: stored, pane_id: pane }));
    }, { stored: target === "local" ? "remote-fixture" : "local", pane });
    const unrouteOwner = await routeDrained(ownerContext, "**/api/**", async (route) => {
      const request = new URL(route.request().url());
      if (request.pathname === "/api/machines/events") { await route.abort(); return; }
      if (request.pathname === "/api/machines") { await route.fulfill({ json: { machines: [...roster.machines, remote] } }); return; }
      if (request.pathname === "/api/machines/remote-fixture/session") { await route.fulfill({ json: { snapshot: remote.snapshot } }); return; }
      if (request.pathname.includes("/fs/")) {
        if (!request.pathname.endsWith("/fs/favicon")) fileRequests.push(request.pathname);
        if (request.pathname.startsWith("/api/machines/remote-fixture/")) {
          request.pathname = request.pathname.replace("/api/machines/remote-fixture/", "/api/");
          await route.fulfill({ response: await route.fetch({ url: request.href }) });
          return;
        }
      }
      await route.continue();
    });
    const ownerPage = await ownerContext.newPage();
    ownerPage.setDefaultTimeout(10_000);
    await ownerPage.goto(`${origin}/?machine=${target}&file=${encodeURIComponent(markdownPath)}`);
    if (target === "missing-fixture") {
      await ownerPage.getByText("That link's PC is not set up here", { exact: true }).waitFor();
      assert.equal(await ownerPage.locator(".file-viewer").count(), 0);
      assert.equal(fileRequests.length, 0, "an unknown PC never reads the local file");
      const readerPage = await ownerContext.newPage();
      await readerPage.goto(`${origin}/?read=${encodeURIComponent(markdownPath)}&machine=${target}`);
      await readerPage.locator(".file-reader .file-viewer-note[role=alert]").waitFor();
      assert.deepEqual(await readerPage.locator(".file-reader .file-viewer-note").allTextContents(), ["That PC is not reachable right now."]);
      assert.equal(fileRequests.some((path) => path.startsWith("/api/fs/")), false, "the reader never reads the local file for another PC");
      const rawLink = await readerPage.getByRole("link", { name: "Open raw file", exact: true }).getAttribute("href");
      assert.ok(rawLink, "the offline reader keeps its raw-file recovery route");
      const rawUrl = new URL(rawLink, origin);
      assert.equal(rawUrl.pathname, "/api/machines/missing-fixture/fs/file", "recovery stays on the file's PC");
      assert.equal(rawUrl.searchParams.get("path"), markdownPath, "recovery keeps the requested file");
      await readerPage.close();
    } else {
      await ownerPage.locator(".file-viewer-markdown").getByRole("heading", { name: "Markdown preview", exact: true }).waitFor();
      const prefix = target === "local" ? "/api/fs/" : "/api/machines/remote-fixture/fs/";
      assert.ok(fileRequests.length >= 2 && fileRequests.every((path) => path.startsWith(prefix)), fileRequests.join(", "));
      await ownerPage.waitForFunction((path) => new URLSearchParams(location.search).get("file") === path, markdownPath);
      const link = await ownerPage.getByRole("link", { name: "Open in a new tab", exact: true, includeHidden: true }).getAttribute("href");
      assert.ok(link);
      assert.equal(new URL(link, origin).searchParams.get("machine") ?? "local", target);
      fileRequests.length = 0;
      const readerPage = await ownerContext.newPage();
      await readerPage.goto(new URL(link, origin).href);
      await readerPage.locator(".file-reader .file-viewer-markdown").getByRole("heading", { name: "Markdown preview", exact: true }).waitFor();
      assert.ok(fileRequests.length >= 2 && fileRequests.every((path) => path.startsWith(prefix)), fileRequests.join(", "));
      await readerPage.close();
      await ownerPage.reload();
      await ownerPage.locator(".file-viewer-markdown").getByRole("heading", { name: "Markdown preview", exact: true }).waitFor();
    }
    // Images and project icons can still be fetching after the document's text is ready.
    // Finish their fetch/fulfill handlers before closing the context disposes its responses.
    await unrouteOwner();
    await ownerContext.close();
    console.log(`PASS file-only link PC ownership, stored selection and pane independence: ${target}`);
  }
  const reportErrors: string[] = [];
  if (m.units.secondVisit) {
    await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}&view=chat`);
    await page.locator(".markdown-code").first().waitFor();

    await page.locator(".markdown-code .hl-note", { hasText: "Too long to highlight" }).waitFor();
    assert.equal(await page.locator(".markdown-code").nth(1).locator("code span:not(.hl-line)").count(), 0, "the slow block is plain");
    await page.locator(".markdown-code").first().locator(".hl-keyword", { hasText: "const" }).waitFor();
    await noLongTask("initial chat load");
    console.log("PASS A chat code block too slow to highlight stays plain, the others are colored");
    const many = page.locator(".markdown-code").nth(2);
    await many.getByRole("button", { name: "Show all 30000 lines", exact: true }).click();
    await many.getByRole("button", { name: "Show less", exact: true }).waitFor();
    assert.equal(await many.locator(".hl-line").count(), 0, "no element per line");
    assert.equal((await many.locator(".hl-code").innerText()).split("\n").length, 30_000);
    await noLongTask("30,000-line code block");
    console.log("PASS A chat code block of 30 000 lines opens as one text, and the page never freezes");

    await page.getByRole("button", { name: "slow preview", exact: true }).click();
    const slow = page.getByRole("dialog", { name: "slow.md", exact: true });
    await slow.locator(".file-viewer-markdown p").first().waitFor({ timeout: 15_000 });
    await slow.getByRole("button", { name: "Show source", exact: true }).click();
    const slowNote = slow.locator(".file-viewer-meta .file-viewer-notice");
    await page.waitForFunction(() => document.querySelector(".file-viewer-notice")?.getAttribute("title") === "Too long to highlight", undefined, { timeout: 15_000 });
    assert.equal(await slowNote.locator(".visually-hidden").innerText(), "Too long to highlight", "a screen reader still hears it");
    assert.equal(await slow.locator(".hl-note").count(), 0, "the note is not repeated under the code");
    await slow.locator(".file-viewer-text .hl-line").first().waitFor();
    assert.equal(await slow.locator(".file-viewer-text code span:not(.hl-line)").count(), 0, "the source is plain");
    await noLongTask("slow Markdown preview");
    console.log("PASS A Markdown file the highlighter is slow on previews, its source stays plain, and the page never freezes");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "long notes", exact: true }).click();
    const long = page.getByRole("dialog", { name: "long.md", exact: true });
    await long.locator(".file-viewer-markdown .markdown-h1").first().waitFor();
    assert.match(await long.locator(".file-viewer-meta .file-viewer-notice").getAttribute("title") ?? "", /^Showing the first 256 KB of /);
    const longPreview = long.locator('.file-viewer-markdown[data-drawn="complete"]');
    // A loaded runner can take longer to draw this large file; the signal ends the wait early (#4185).
    await longPreview.waitFor({ timeout: 30_000 });
    assert.equal(await longPreview.locator(".markdown-h1").count(), longPreviewHeadings);
    // The preview can contain thousands of file-link buttons. Query its toolbar, not every
    // accessible name in the document: the check itself must not monopolize the page.
    const longHeader = long.locator(".file-viewer-header");
    await longHeader.getByRole("button", { name: "Show source", exact: true }).waitFor();
    await noLongTask("long Markdown preview");
    console.log("PASS A Markdown file past the load limit previews its first 256 KB and says it is cut");
    await longHeader.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "many lines", exact: true }).click();
    const manyLines = page.getByRole("dialog", { name: "lines.txt", exact: true });
    await page.waitForFunction(() => document.querySelector(".file-viewer-notice")?.getAttribute("title") === "Showing the first 200,000 lines of this file. Download it to read the rest.");
    await page.waitForFunction(() => (document.querySelector("diffs-container")?.shadowRoot?.querySelectorAll("[data-line]").length ?? 0) > 0);
    assert.equal(await manyLines.locator(".file-viewer-text").count(), 0, "no element per line");
    assert.ok((await virtualRows()) < 500, "a bounded window of rows");
    await noLongTask("200,000-line source");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "long list", exact: true }).click();
    const longList = page.getByRole("dialog", { name: "list.md", exact: true });
    await page.waitForFunction(() => (document.querySelector(".file-viewer-notice")?.getAttribute("title") ?? "").includes("Too long to preview"), undefined, { timeout: 15_000 });
    await page.waitForFunction(() => (document.querySelector("diffs-container")?.shadowRoot?.querySelectorAll("[data-line]").length ?? 0) > 0);
    assert.equal(await longList.locator(".file-viewer-markdown").count(), 0, "the Preview is not drawn");
    await noLongTask("long Markdown list");
    console.log("PASS A file of too many lines shows its first 200 000 as rows, a Markdown file of too many elements as its source, and the page never freezes");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    const shotPath = join(root, "shots", "t00000.png");
    await page.locator(".work-block-head").last().click();
    await page.locator(".work-row-head", { hasText: "shoot.py" }).click();
    const output = page.locator(".chat-tool-output pre").last();
    assert.equal(await output.innerText(), `${shotPath} (1600, 1000) -> (1255, 960)\nsaved shots/report.html\ndisplay image 1: [image/png]`, "the output reads as it was written");
    assert.equal(await output.getByRole("button", { name: "image/png" }).count(), 0, "a MIME type is not a file");
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "tool-output-links.png") });
    await output.getByRole("button", { name: shotPath, exact: true }).tap();
    const shot = page.getByRole("dialog", { name: "t00000.png", exact: true });
    await shot.locator("img.file-viewer-media").waitFor();
    assert.equal(await shot.locator("img.file-viewer-media").evaluate((image: HTMLImageElement) => image.naturalWidth), 1);
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "tool-output-image-open.png") });
    await shot.getByRole("button", { name: "Close file", exact: true }).click();
    await shot.waitFor({ state: "hidden" });
    console.log("PASS A file path in a tool's output opens the picture through touch");
    await page.locator(".work-row-detail .chat-cmd-line").getByRole("button", { name: "shots/report.html", exact: true }).first().tap();
    const report = page.getByRole("dialog", { name: "report.html", exact: true });
    const frame = page.frameLocator(".file-viewer-page");
    // the page is drawn without its scripts first: the frame allows none, and the line above it offers them
    await report.locator(".file-viewer-page").waitFor();
    assert.equal(await report.locator(".file-viewer-page").getAttribute("sandbox"), "", "a page's scripts do not run by themselves");
    assert.equal(await report.locator(".file-viewer-scripts").innerText().then((text) => text.replace(/\s+/g, " ").trim()), "Scripts in this page are off. Run scripts");
    await report.getByRole("button", { name: "Run scripts", exact: true }).click();
    await frame.getByText("script ran", { exact: true }).waitFor();
    await frame.getByText("network blocked", { exact: true }).waitFor();
    await frame.getByText("no storage", { exact: true }).waitFor();
    // a picture beside the page is put into it, so it draws though the page may ask this server for nothing
    await frame.getByText("picture drawn", { exact: true }).waitFor();
    assert.equal(await report.locator(".file-viewer-page").getAttribute("sandbox"), "allow-scripts");
    assert.equal(await report.getByRole("button", { name: "Show source", exact: true }).count(), 0, "HTML uses only Page | Source");
    assert.equal(await report.getByRole("button", { name: "Page", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await report.getByRole("link", { name: "Open in a new tab", includeHidden: true }).getAttribute("href").then((href) => href?.includes("render=1")), true, "the page opens as the page");
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "tool-output-html-page.png") });
    await report.getByRole("button", { name: "Source", exact: true }).click();
    await report.locator(".file-viewer-text[data-line-numbers] .hl-line").first().waitFor();
    await report.locator(".file-viewer-text .hl-string").first().waitFor();
    assert.equal(await report.locator(".file-viewer-text button").count(), 0, "file source paths remain text");
    await report.getByRole("button", { name: "Copy file", exact: true }).waitFor();
    assert.equal(await report.getByRole("link", { name: "Download", exact: true, includeHidden: true }).getAttribute("download"), "report.html");
    assert.match(await report.locator(".file-viewer-text").innerText(), /<h1 id="ran">static<\/h1>/);
    assert.equal(await report.getByRole("link", { name: "Open in a new tab", includeHidden: true }).getAttribute("href").then((href) => href?.includes("render=1")), false, "the source opens as the source");
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "tool-output-html-source.png") });
    await report.getByRole("button", { name: "Page", exact: true }).click();
    await frame.getByText("script ran", { exact: true }).waitFor();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("no clipboard")) }, configurable: true });
      document.execCommand = () => false;
    });
    await report.getByRole("button", { name: "Copy file", exact: true }).click();
    await report.locator(".file-viewer-text[data-line-numbers]").waitFor();
    assert.equal(await report.getByRole("button", { name: "Source", exact: true }).getAttribute("aria-pressed"), "true");
    assert.match(await page.evaluate(() => window.getSelection()?.toString() ?? ""), /<h1 id="ran">static<\/h1>/);
    await report.getByRole("button", { name: "Close file", exact: true }).click();
    await report.waitFor({ state: "hidden" });
    console.log("PASS An HTML file a command names opens as its page, sandboxed with no network or storage, and as its source");
    const contents = page.getByRole("dialog", { name: "toc.html", exact: true });
    for (const close of ["Close file", "scrim"]) {
      await contentsLink.tap();
      // a press on the sheet while it still rises can come up beside the button it went down on, which clicks nothing
      await sheetsSettled(page);
      await contents.getByRole("button", { name: "Run scripts", exact: true }).click();
      await frame.getByText("contents ran", { exact: true }).waitFor();
      // the sheet is still rising when the page shows: a click aimed into the frame meanwhile lands beside the anchor
      await sheetsSettled(page);
      const opened = await page.evaluate(() => history.length);
      await frame.locator("#toc").click();
      await page.waitForFunction((length) => history.length === length + 1, opened);
      if (close === "scrim") await page.locator(".file-viewer-scrim").evaluate((scrim) => scrim.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
      else await contents.getByRole("button", { name: "Close file", exact: true }).click();
      await contents.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, `${close} consumes the preview entry under a page the reader navigated inside its frame`);
    }
    console.log("PASS A page the reader navigated inside its frame still closes on Close file and the scrim, consuming the preview's entry");
    const log = page.locator(".markdown-code").last();
    await log.getByRole("button", { name: shotPath, exact: true }).tap();
    await shot.locator("img.file-viewer-media").waitFor();
    await shot.getByRole("button", { name: "Close file", exact: true }).click();
    await shot.waitFor({ state: "hidden" });
    assert.equal(await log.locator(".hl-code").innerText(), `${shotPath} (1600, 1000) -> (1255, 960)`, "a copy of the block is still its text");
    assert.deepEqual(errors, []);
    console.log("PASS A file path in a plain code block opens the file, and the block's text is unchanged");

    await page.route("**/api/fs/file?**", (route) => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: { code: "machine_unavailable", message: "The PC connection was interrupted" } }) }), { times: 1 });
    await page.getByRole("button", { name: "notes", exact: true }).click();
    const refused = page.getByRole("dialog", { name: "notes.txt", exact: true });
    await refused.getByRole("alert").waitFor();
    assert.equal(await refused.getByRole("alert").innerText(), "That PC is not reachable right now.");
    assert.equal(await refused.getByText("machine_unavailable").count(), 0);
    assert.equal(await refused.locator(".file-viewer-text").count(), 0);
    console.log("PASS A file whose body is refused shows an error, not the error's JSON");
    assert.deepEqual(errors, []);

    // a rendered page's recording too large to put into it plays and seeks from the address its render
    // gave out, each request opening the file again and checking it is still the one that render saw; a
    // lapsed or revoked address plays no more, and closing the viewer lets go of every descriptor, each
    // once (apps/host/services/files/file-page.ts)
    const live = new Set<number>();
    let closedTwice = 0;
    let allClosed: (() => void) | null = null;
    pageFileHooks.opened = (fd) => { live.add(fd); };
    pageFileHooks.closed = (fd) => {
      if (!live.delete(fd)) closedTwice += 1;
      if (live.size === 0) allClosed?.();
    };
    try {
      await refused.getByRole("button", { name: "Close file", exact: true }).click();
      await refused.waitFor({ state: "hidden" });
      const mediaLink = page.getByRole("button", { name: "page media", exact: true });
      const mediaPage = page.getByRole("dialog", { name: "page-media.html", exact: true });
      const recording = mediaPage.frameLocator(".file-viewer-page").locator("#take");
      // Each wait on the recording's events is bounded and says where the recording stood: two CI runs waited out the
      // lane's bound (which is not run again) for a play and a refused address that never answered.
      const answered = async <T>(what: string, answer: Promise<T>): Promise<T> => {
        let timer: Timer | undefined;
        // the page's state is read with a bound of its own: a page that answers nothing still lets the failure through
        const stood = async (): Promise<string> => {
          const read = recording.evaluate((element: HTMLAudioElement) => ({ networkState: element.networkState, readyState: element.readyState,
            error: element.error?.code ?? null, paused: element.paused, currentTime: element.currentTime, src: element.currentSrc }))
            .then((state) => JSON.stringify(state), (reason: unknown) => `unreadable (${String(reason)})`);
          return await Promise.race([read, Bun.sleep(5_000).then(() => "unread: the page did not answer within 5 s")]);
        };
        const unanswered = new Promise<never>((_, fail) => {
          timer = setTimeout(() => void stood().then((state) => fail(new Error(`${what}: no answer in 20 s; the recording: ${state}; page media descriptors open: ${live.size}`))), 20_000);
        });
        try { return await Promise.race([answer, unanswered]); } finally { clearTimeout(timer); }
      };
      const loads = (query: string | null = null) => answered(`the recording's ${query ?? "first"} load`, recording.evaluate((element: HTMLAudioElement, query) => new Promise<string>((done) => {
        if (query === null && element.readyState >= 1) return done("loaded");
        if (query === null && element.error !== null) return done("error");
        const settle = (outcome: string) => () => {
          element.removeEventListener("loadedmetadata", loaded);
          element.removeEventListener("error", failed);
          done(outcome);
        };
        const loaded = settle("loaded");
        const failed = settle("error");
        element.addEventListener("loadedmetadata", loaded);
        element.addEventListener("error", failed);
        if (query !== null) {
          const address = new URL(element.src);
          address.search = `?${query}`;
          element.src = address.href;
        }
      }), query));
      const openPage = async () => {
        await mediaLink.tap();
        await mediaPage.getByRole("button", { name: "Run scripts", exact: true }).click();
        const address = await recording.getAttribute("src") ?? "";
        assert.match(address, new RegExp(`^${origin}/api/fs/page-media/[A-Za-z0-9_-]{32}$`), "the recording plays from its address");
        assert.equal(await loads(), "loaded");
        return address;
      };
      const closePage = async () => {
        await mediaPage.getByRole("button", { name: "Close file", exact: true }).click();
        await mediaPage.waitFor({ state: "hidden" });
      };
      const first = await openPage();
      const played = await answered("the recording's play", recording.evaluate((element: HTMLAudioElement) => new Promise<number>((done, fail) => {
        const start = element.currentTime;
        const moved = () => {
          if (element.currentTime <= start) return;
          element.removeEventListener("timeupdate", moved);
          element.pause();
          done(element.currentTime - start);
        };
        element.addEventListener("timeupdate", moved);
        element.play().catch(fail);
      })));
      assert.ok(played > 0, "the recording plays");
      const seeked = await answered("the recording's seek", recording.evaluate((element: HTMLAudioElement) => new Promise<number>((done, fail) => {
        element.addEventListener("seeked", () => done(element.currentTime), { once: true });
        element.addEventListener("error", () => fail(new Error(`media error ${element.error?.code}`)), { once: true });
        element.currentTime = 900;
      })));
      assert.equal(Math.round(seeked), 900, "the recording seeks");
      assert.equal(await loads("again"), "loaded", "its address answers again");
      // lapsed: past its lifetime the address is dropped, and the page's next ask is refused
      assert.equal(pageMediaResponse(first.slice(first.lastIndexOf("/") + 1), null, null, Date.now() + PAGE_MEDIA_LIFETIME_MS + 1), null);
      assert.equal(await loads("lapsed"), "error", "a lapsed address is refused");
      await closePage();
      // revoked: a new render gives a new address, which plays until its client signs out
      const second = await openPage();
      assert.notEqual(second, first, "a new render gives a new address");
      forgetPageMedia({ client: "127.0.0.1" });
      assert.equal(await loads("revoked"), "error", "a revoked address is refused");
      await closePage();
      if (live.size > 0) await new Promise<void>((done, fail) => {
        allClosed = done;
        AbortSignal.timeout(15_000).addEventListener("abort", () => fail(new Error(`${live.size} page media descriptors still open after the viewer closed`)));
      });
      assert.equal(closedTwice, 0, "no page media descriptor closed twice");
      assert.deepEqual(errors, []);
      console.log("PASS A rendered page's recording plays and seeks from its checked descriptor, a lapsed or revoked address is refused, and every descriptor closes once");
    } finally {
      delete pageFileHooks.opened;
      delete pageFileHooks.closed;
    }
    await noLongTask("closing");
    const imagePage = await context.newPage();
    imagePage.setDefaultTimeout(10_000);
    const imageErrors: string[] = [];
    imagePage.on("pageerror", (error) => imageErrors.push(error.message));
    await imagePage.addInitScript(() => {
      new MutationObserver(() => {
        for (const image of document.querySelectorAll<HTMLImageElement>("img.markdown-image")) image.loading = "eager";
      }).observe(document, { childList: true, subtree: true });
    });
    const brokenImage = imagePage.getByRole("button", { name: "Chat broken inline", exact: true }).and(imagePage.locator(".markdown-file"));
    const brokenFallback = brokenImage.waitFor({ state: "attached", timeout: 10_000 });
    await imagePage.goto(`${origin}/?pane=${encodeURIComponent(pane)}&view=chat`);
    await brokenFallback;
    // Every picture of the chat drawn before a press on it or beside it: a picture whose size is not yet known holds a
    // slot of its own shape, and drawn under a press it moves what lies under the pointer between the press's down and
    // its up, so the click lands on neither
    await imagePage.waitForFunction(() => document.querySelector(".chat-transcript .image-slot.is-loading") === null
      && [...document.querySelectorAll<HTMLImageElement>(".chat-transcript img.markdown-image")].every((image) => image.complete));
    await brokenImage.click({ trial: true });
    assert.equal(await imagePage.locator(".markdown-image-open button, .markdown-image-open a").count(), 0);
    assert.equal(await imagePage.getByRole("button", { name: "Chat broken inline", exact: true }).count(), 1);
    await brokenImage.click();
    const brokenFile = imagePage.getByRole("dialog", { name: "broken.png", exact: true });
    await brokenFile.waitFor();
    assert.equal(await imagePage.getByRole("dialog", { name: "Image viewer", exact: true }).count(), 0);
    await sheetsSettled(imagePage);
    await brokenFile.getByRole("button", { name: "Close file", exact: true }).click();
    await brokenFile.waitFor({ state: "detached" });
    console.log("PASS a failed inline Markdown image has one file action and never opens the image viewer");
    const markdownThumb = imagePage.getByRole("button", { name: "Chat relative", exact: true });
    await markdownThumb.click();
    const markdownGallery = imagePage.getByRole("dialog", { name: "Image viewer" });
    await markdownGallery.waitFor();
    await imagePage.waitForFunction(() => {
      const image = document.querySelector<HTMLImageElement>(".image-lightbox img");
      return image?.complete && image.naturalWidth === 240;
    }, undefined, { timeout: 10_000 });
    assert.equal(await markdownGallery.getByRole("link", { name: "Download", exact: true }).getAttribute("download"), "preview.svg");
    await imagePage.goBack();
    await markdownGallery.waitFor({ state: "detached" });
    assert.equal(await markdownThumb.evaluate((node) => node === document.activeElement), true);
    await imagePage.keyboard.press("Enter");
    await markdownGallery.waitFor();
    await imagePage.keyboard.press("Escape");
    await markdownGallery.waitFor({ state: "detached" });
    assert.equal(await markdownThumb.evaluate((node) => node === document.activeElement), true);
    await imagePage.keyboard.press("Space");
    await markdownGallery.waitFor();
    await sheetsSettled(imagePage);
    await markdownGallery.getByRole("button", { name: "Close", exact: true }).click();
    await markdownGallery.waitFor({ state: "detached" });
    assert.equal(await markdownThumb.evaluate((node) => node === document.activeElement), true);
    assert.deepEqual(imageErrors, []);
    await imagePage.close();
    console.log("PASS Chat Markdown image opens by touch, Enter and Space with its filename; Back, Close and Escape restore the thumbnail");

    const reportPage = await context.newPage();
    reportPage.setDefaultTimeout(10_000);
    reportPage.on("pageerror", (error) => reportErrors.push(error.message));
    // The report page's history and navigations, for a history wait that times out to say what it saw (two did
    // under load on the pen-cc VMs, 2 of 42, at the Report details link or Settings over the report)
    const reportStarted = Date.now();
    const reportNavigations: string[] = [];
    reportPage.on("framenavigated", (frame) => reportNavigations.push(`${Date.now() - reportStarted} ${frame === reportPage.mainFrame() ? "page" : "frame"} ${frame.url()}`));
    reportPage.on("requestfailed", (request) => reportNavigations.push(`${Date.now() - reportStarted} failed ${request.url()} ${request.failure()?.errorText}`));
    // as pageStateOn: a page that no longer answers still lets the original failure through
    const reportHistoryWait = async (what: string, wait: Promise<unknown>): Promise<void> => {
      await wait.catch(async (error: unknown) => {
        const snapshot = reportPage.evaluate(() => ({ length: history.length, state: history.state, url: location.href, popups: document.querySelectorAll(".web-panel-popup").length,
          dialogs: [...document.querySelectorAll("[role=dialog]")].map((dialog) => dialog.getAttribute("aria-label")), active: document.activeElement?.outerHTML.slice(0, 160) ?? null }))
          .catch((reason: unknown) => `no snapshot: ${String(reason)}`);
        const state = await Promise.race([snapshot, Bun.sleep(5_000).then(() => "the page did not answer within 5 s")]);
        throw new Error(`${what}: ${error instanceof Error ? error.message : String(error)}; report page: ${JSON.stringify({ state, frames: reportPage.frames().map((frame) => frame.url()), navigations: reportNavigations.slice(-30) })}`, { cause: error });
      });
    };
    await reportPage.goto(`${origin}/?pane=${encodeURIComponent(pane)}&view=chat`);
    await reportPage.locator(".conn-live").waitFor();
    const webReportLink = reportPage.getByRole("link", { name: "web report", exact: true });
    const conversationUrl = reportPage.url();
    for (const close of ["button", "back"] as const) {
      await webReportLink.tap();
      const popup = reportPage.locator(".web-panel-popup");
      await popup.waitFor();
      const reportFrame = reportPage.frameLocator(".web-panel-popup iframe");
      await reportFrame.getByRole("heading", { name: "Same-host report" }).waitFor();
      assert.equal(await reportPage.locator(".chat-transcript").count(), 1, "the conversation remains mounted under the report");
      if (close === "button") {
        const opened = await sheetRisen(reportPage, ".web-panel-popup").then(() => reportPage.evaluate(() => history.length)); // a rising sheet moves the link
        await reportFrame.getByRole("link", { name: "Report details" }).tap();
        await reportHistoryWait("the report's own link adds one entry", reportPage.waitForFunction((length) => history.length === length + 1, opened));
        await popup.getByRole("button", { name: "Close page", exact: true }).tap();
      } else await reportPage.goBack();
      await popup.waitFor({ state: "detached" });
      assert.equal(reportPage.url(), conversationUrl, `${close} closes the report without leaving the conversation`);
      assert.equal(await reportPage.evaluate(() => history.state?.["ovis:web-panel"]), undefined, `${close} consumes the report history entry`);
    }
    for (const close of ["Escape", "Back"] as const) {
      await webReportLink.tap();
      const popup = reportPage.locator(".web-panel-popup");
      await popup.waitFor();
      await openSettingsByKeys(reportPage);
      const settings = reportPage.getByRole("dialog", { name: "Settings", exact: true });
      await settings.waitFor();
      await reportHistoryWait(`Settings over the report (${close})`, reportPage.waitForFunction(() => history.state?.["ovis:settings"] !== undefined));
      await sheetsSettled(reportPage);
      assert.equal(await reportPage.evaluate(() => !!document.activeElement?.closest(".settings-dialog")), true, "opening Settings immediately keeps focus in Settings before Tab");
      const settingsClose = settings.getByRole("button", { name: "Close settings", exact: true });
      const settingsHit = await settingsClose.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return { correct: Boolean(hit?.closest(".settings-dialog")), hit: hit?.outerHTML.slice(0, 300), scrim: button.closest(".modal-scrim")?.outerHTML.slice(0, 100), rect: rect.toJSON() };
      });
      assert.equal(settingsHit.correct, true, `Settings is above the web report: ${JSON.stringify(settingsHit)}`);
      const focused: string[] = [];
      for (let press = 0; press < 3; press++) {
        await reportPage.keyboard.press("Tab");
        focused.push(await reportPage.evaluate(() => document.activeElement?.closest(".settings-dialog") ? document.activeElement.outerHTML : "outside"));
      }
      assert.ok(focused.every((entry) => entry !== "outside") && new Set(focused).size >= 2, "Tab moves within Settings, not the web report");
      if (close === "Escape") await reportPage.keyboard.press("Escape");
      else await reportPage.goBack();
      await settings.waitFor({ state: "detached" });
      await popup.waitFor();
      assert.equal(await reportPage.evaluate(() => !!document.activeElement?.closest(".web-panel-popup")), true, `${close} restores focus to the report`);
      assert.ok(await reportPage.evaluate(() => history.state?.["ovis:web-panel"]), `${close} preserves the report history entry`);
      await popup.getByRole("button", { name: "Close page", exact: true }).click();
      await popup.waitFor({ state: "detached" });
    }
    await reportPage.setViewportSize({ width: 1280, height: 800 });
    await webReportLink.click();
    await reportPage.locator(".web-panel").waitFor();
    await openSettingsByKeys(reportPage);
    const settingsOverDocked = reportPage.getByRole("dialog", { name: "Settings", exact: true });
    await settingsOverDocked.waitFor();
    await reportPage.setViewportSize({ width: 900, height: 800 });
    await reportPage.locator(".web-panel-popup").waitFor();
    assert.equal(await reportPage.evaluate(() => !!document.activeElement?.closest(".settings-dialog")), true, "shrinking under Settings keeps focus in Settings");
    await reportPage.keyboard.press("Escape");
    await settingsOverDocked.waitFor({ state: "detached" });
    assert.equal(await reportPage.locator(".web-panel-popup").count(), 1, "Escape closes Settings only after shrinking");
    assert.equal(await reportPage.evaluate(() => !!document.activeElement?.closest(".web-panel-popup")), true, "focus returns to the report");
    await reportPage.getByRole("button", { name: "Close page", exact: true }).click();
    await reportPage.locator(".web-panel-popup").waitFor({ state: "detached" });
    await reportPage.setViewportSize({ width: 1280, height: 800 });
    await webReportLink.click();
    await reportPage.locator(".web-panel").waitFor();
    await reportPage.keyboard.press("ControlOrMeta+Shift+K");
    const reportPalette = reportPage.getByRole("dialog", { name: "Command palette", exact: true });
    const reportPaletteSearch = reportPalette.getByRole("searchbox", { name: "Search panes and actions", exact: true });
    await reportPaletteSearch.waitFor();
    await reportPage.setViewportSize({ width: 900, height: 800 });
    await reportPage.locator(".web-panel-popup").waitFor();
    assert.equal(await reportPaletteSearch.evaluate((input) => input === document.activeElement), true, "shrinking under the palette keeps its focus");
    await reportPage.keyboard.press("Tab");
    assert.equal(await reportPage.evaluate(() => !!document.activeElement?.closest(".command-palette")), true, "Tab stays in the palette");
    await reportPage.keyboard.press("Escape");
    await reportPalette.waitFor({ state: "hidden" });
    assert.equal(await reportPage.locator(".web-panel-popup").count(), 1, "Escape closes only the palette after shrinking");
    await reportPage.waitForFunction(() => !!document.activeElement?.closest(".web-panel-popup"));
    await reportPage.getByRole("button", { name: "Close page", exact: true }).click();
    await reportPage.locator(".web-panel-popup").waitFor({ state: "detached" });
    await reportPage.close();
  }
  type Screen = "none" | "web" | "file" | "file popup" | "web+file" | "previous";
  type Moves = { open: Screen; forward?: Screen; backs: Screen[]; forwards?: Screen[] };
  const transitions: Array<Moves & { name: string; fileOpen?: "popup"; steps: Array<"web" | "file" | "dock" | "diff" | "narrow" | "wide">; base: Moves | null; why?: string }> = [
    { name: "web → file", steps: ["web", "file"], open: "file", backs: ["none", "previous"], base: { open: "file", backs: ["none", "previous"] } },
    { name: "file → web", steps: ["file", "web"], open: "web", backs: ["none", "previous"], base: { open: "web", backs: ["previous"] }, why: "the report takes over the file's entry instead of waiting on a Back that dropped it" },
    { name: "file → web → file", steps: ["file", "web", "file"], open: "file", backs: ["none", "previous"], base: { open: "file", backs: ["none", "previous"] } },
    { name: "docked web (from the narrow popup) → file", steps: ["narrow", "web", "wide", "file"], open: "file", backs: ["none", "previous"], base: null, why: "narrow windows had no report before" },
    { name: "web → narrow → wide → file", steps: ["web", "narrow", "wide", "file"], open: "file", backs: ["none", "previous"], base: { open: "file", backs: ["none", "previous"] } },
    { name: "file popup → dock", fileOpen: "popup", steps: ["file", "dock"], open: "file", backs: ["none", "previous"], base: { open: "file", backs: ["none", "previous"] } },
    { name: "file popup → dock → web → file popup → dock", fileOpen: "popup", steps: ["file", "dock", "web", "file", "dock"], open: "file", backs: ["none", "previous"], base: { open: "file", backs: ["none", "previous"] } },
    { name: "file popup → dock → web → file popup → narrow → wide → dock", fileOpen: "popup", steps: ["file", "dock", "web", "file", "narrow", "wide", "dock"], open: "file", backs: ["none", "previous"], base: { open: "file", backs: ["none", "previous"] } },
    { name: "file popup → dock → web → file popup → dock, Forward", fileOpen: "popup", steps: ["file", "dock", "web", "file", "dock"], open: "file", forward: "file", backs: ["none", "previous"], base: { open: "file", forward: "file", backs: ["none", "previous"] } },
    { name: "file popup → dock → web → file popup → dock, Back → Forward", fileOpen: "popup", steps: ["file", "dock", "web", "file", "dock"], open: "file", backs: ["none"], forwards: ["file"], base: { open: "file", backs: ["none"], forwards: ["file"] } },
    { name: "file → web → Browse files → Changes → diff → Open file", steps: ["file", "web", "diff"], open: "file", backs: ["none", "previous"], base: { open: "file", backs: ["none", "previous"] } },
    { name: "docked web (from the narrow popup) → file popup", fileOpen: "popup", steps: ["narrow", "web", "wide", "file"], open: "web+file", backs: ["web", "none", "previous"], base: null, why: "narrow windows had no report before" },
    { name: "docked web (from the narrow popup) → file popup → dock", fileOpen: "popup", steps: ["narrow", "web", "wide", "file", "dock"], open: "file", backs: ["none", "previous"], base: null, why: "narrow windows had no report before" },
  ];
  if (m.units.transitions) for (const row of transitions) {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => reportErrors.push(error.message));
    // The page's own navigations, for a Back that times out to say where it went (one did in CI, run
    // 47707272237: the app page hid and the report's load never came).
    const started = Date.now();
    const navigations: string[] = [];
    const noteNavigation = (what: string) => navigations.push(`${Date.now() - started} ${what}`);
    let lastRequest: Request | undefined;
    page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) { lastRequest = request; noteNavigation(`request ${request.url()}`); } });
    page.on("requestfailed", (request) => { if (request.isNavigationRequest()) noteNavigation(`${request.frame() === page.mainFrame() ? "failed" : "frame failed"} ${request.url()} ${request.failure()?.errorText}`); });
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) noteNavigation(`at ${frame.url()}`); });
    page.on("load", () => noteNavigation("load"));
    // a step's wait that times out says what the page held then and how it got there (two did once each in CI, #6075)
    await page.addInitScript(recordHistory);
    const stepWait = tracedWait(page);
    await page.addInitScript((fileOpen) => {
      if (window.top !== window) return;
      const settings = JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as Record<string, unknown>;
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", chatFontSize: 17, chatFontFamily: "Georgia", webLinks: "panel", ...settings, fileOpen }));
    }, row.fileOpen ?? "panel");
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(reportUrl);
      await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}&view=chat`);
      await page.locator(".conn-live").waitFor();
      const screen = async (): Promise<Screen> => {
        if (page.url().startsWith(reportUrl)) return "previous";
        const web = await page.locator(".web-panel, .web-panel-popup").count() > 0;
        const docked = await page.locator("aside.file-panel").count() > 0;
        const popup = await page.locator(".modal.file-viewer").count() > 0;
        return web && (docked || popup) ? "web+file" : web ? "web" : docked ? "file" : popup ? "file popup" : "none";
      };
      const reaches = async (expected: Screen, label: string): Promise<void> => {
        const until = Date.now() + 5_000;
        while (await screen() !== expected && Date.now() < until) await page.waitForTimeout(50);
        // fixed wait: no stray Back may close the reached panel in this time
        await page.waitForTimeout(400);
        assert.equal(await screen(), expected, `${row.name}: ${label}`);
      };
      for (const step of row.steps) {
        // each step's trace starts before its action: a panel that comes and goes at once is still in it
        const panelText = (panel: string) => () => page.locator(panel).getByText("File preview history regression", { exact: true }).waitFor();
        if (step === "narrow" || step === "wide") {
          await stepWait(`${row.name}: ${step}`, () => page.setViewportSize({ width: step === "narrow" ? 900 : 1280, height: 800 }),
            async () => { if (await screen() === "web") await page.locator(step === "narrow" ? ".web-panel-popup" : ".web-panel").waitFor(); });
        } else if (step === "web") {
          await stepWait(`${row.name}: ${step}`, () => activateInTranscript(page, page.getByRole("link", { name: "web report", exact: true })),
            () => page.locator(".web-panel, .web-panel-popup").first().waitFor());
        } else if (step === "diff") {
          await stepWait(`${row.name}: ${step}`, async () => {
            await openFiles(page);
            const files = page.locator(".files-dialog");
            await files.getByRole("button", { name: "Changes", exact: true }).click();
            await files.locator(".repo-change").filter({ hasText: "notes.txt" }).click();
            await page.locator(".repo-diff-viewer").getByRole("button", { name: "Open file", exact: true }).click();
          }, panelText("aside.file-panel"));
        } else if (step === "dock") {
          await stepWait(`${row.name}: ${step}`,
            () => page.getByRole("dialog", { name: "notes.txt", exact: true }).getByRole("button", { name: "Show beside the pane", exact: true }).click(), panelText("aside.file-panel"));
        } else {
          await stepWait(`${row.name}: ${step}`, () => activateInTranscript(page, page.getByRole("button", { name: "notes", exact: true })),
            panelText(row.fileOpen === "popup" ? ".modal.file-viewer" : "aside.file-panel"));
        }
      }
      await reaches(row.open, "open panel");
      assert.equal(await page.evaluate(() => {
        const state = history.state ?? {};
        return Object.hasOwn(state, "ovis:file-preview") && (Object.hasOwn(state, "ovis:web-panel") || Object.hasOwn(state, "ovis:web-panel-docked"));
      }), false, `${row.name}: one panel owns the entry`);
      if (row.forward !== undefined) {
        await page.goForward();
        await reaches(row.forward, "Forward");
      }
      for (const [back, expected] of row.backs.entries()) {
        noteNavigation(`Back ${back + 1}`);
        await page.goBack().catch((cause: unknown) => {
          // whether the report server saw the request, and whether its response reached the browser (timing: all -1 until one does)
          const arrived = reportArrivals.filter(({ at }) => at >= started).map(({ at, what }) => `${at - started} ${what}`);
          throw new Error(`${row.name}: Back ${back + 1} did not load; navigations: ${JSON.stringify(navigations)}; the report server saw: ${JSON.stringify(arrived)}; the last request's timing: ${JSON.stringify(lastRequest?.timing())}`, { cause });
        });
        await reaches(expected, `Back ${back + 1}`);
      }
      for (const [forward, expected] of (row.forwards ?? []).entries()) {
        await page.goForward();
        await reaches(expected, `Forward ${forward + 1} after the Backs`);
      }
      const moves = ({ open, forward, backs, forwards }: Moves): string =>
        `open ${open}${forward === undefined ? "" : `, Forward ${forward}`}, Back ${backs.join(" → ")}${forwards === undefined ? "" : `, Forward ${forwards.join(" → ")}`}`;
      if (row.base !== null && row.why === undefined) assert.deepEqual(moves(row), moves(row.base), `${row.name} matches 6c78047f`);
      console.log(`PASS transition ${row.name}: ${moves(row)}${row.base === null ? "" : `; 6c78047f: ${moves(row.base)}`}${row.why === undefined ? "" : ` (${row.why})`}`);
    } finally { await page.close(); }
  }
  assert.deepEqual(reportErrors, []);
  if (m.units.secondVisit) console.log("PASS App mobile chat report link opens in-app; Close skips frame history and Back returns to the conversation");
}
