/**
 * Settings > Chat > Open files > Beside the pane: a picture, a PDF, a sound and an HTML page join as tabs beside the
 * terminal as text does (apps/web/src/lib/filePresentation.ts), and none of them takes the keyboard from it. A PDF is
 * where it was when its tab comes back, and a sound stops when its tab goes behind another. An HTML page runs its scripts once
 * Run scripts was pressed for that file, after a reload too, until Stop scripts; one that takes the focus by itself
 * loses them, and every key typed meanwhile reaches the terminal.
 * Run under `bun run check run --build bun scripts/doc-panel-media-regression.ts`.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { herdrRpc } from "../apps/host/herdr/client.ts";
import { waitUntil } from "./browser-page.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";

process.env["OVIS_MACHINE_EVENTS_WS"] = "0";

const SECONDS = 30;
/** Silence, long enough to be playing still when its tab goes behind another. */
function wav(): Buffer {
  const rate = 8_000, bytes = Buffer.alloc(44 + rate * SECONDS, 128);
  bytes.write("RIFF", 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate, 28); bytes.writeUInt16LE(1, 32); bytes.writeUInt16LE(8, 34); bytes.write("data", 36); bytes.writeUInt32LE(rate * SECONDS, 40);
  return bytes;
}
const html = (title: string, script: string): string => `<!doctype html><title>${title}</title><body><h1>${title}</h1><input id="own"><p id="out">not run</p><script>out.textContent = "ran";${script}</script></body>`;

const panel = (page: Page): Locator => page.locator(".doc-panel:not(.is-hidden)");
const list = (page: Page): Locator => panel(page).locator(".doc-panel-list-column:not([hidden])");
const tabs = (page: Page): Promise<string[]> => panel(page).getByRole("tab").allTextContents();
const tab = (page: Page, name: string): Locator => panel(page).getByRole("tab", { name, exact: true });
const view = (page: Page): Locator => panel(page).locator(".doc-panel-view:not([hidden])");
const button = (page: Page, name: string): Locator => view(page).getByRole("button", { name, exact: true });
const ranText = (page: Page): Locator => view(page).frameLocator("iframe.file-viewer-page").locator("#out");

const kept = (page: Page): Promise<string | null> => page.evaluate(() => localStorage.getItem("ovis:page-scripts"));
/** What Chrome's own PDF viewer says of itself. */
interface PdfViewer { loadState_: string; viewport: { getMostVisiblePage(): number; goToPage(page: number): void } }

async function reloaded(page: Page): Promise<void> {
  await page.reload();
  await page.locator(".conn-live").waitFor();
}

/** A file pressed in the pane's own list, which the folder button opens where it is shut. */
async function press(page: Page, name: string): Promise<void> {
  if (await list(page).count() === 0) await page.locator(".header-files-button").click();
  await list(page).getByRole("treeitem", { name, exact: true }).click();
  await panel(page).locator('[role="tab"][aria-selected="true"]', { hasText: name }).waitFor();
}

await withLiveBrowser({ tempPrefix: "ovis-panel-media-" }, async (live) => {
  const { root, origin } = live;
  const work = join(root, "work");
  mkdirSync(work);
  writeFileSync(join(work, "sound.wav"), wav());
  writeFileSync(join(work, "report.html"), html("Report", ""));
  writeFileSync(join(work, "grabby.html"), html("Grabby", "let tries = 0; setInterval(() => { own.focus(); out.dataset.tries = ++tries; }, 50);"));
  await live.openPage({ width: 640, height: 400, url: "about:blank" }, async ({ page }) => {
    await page.setContent('<body style="margin:0;height:100vh;display:grid;place-items:center;background:linear-gradient(135deg,#2b5876,#4e4376);color:#fff;font:600 40px sans-serif">shot.png</body>');
    writeFileSync(join(work, "shot.png"), await page.screenshot());
    await page.setContent(Array.from({ length: 6 }, (_, at) => `<h1 style="break-after:page">Page ${at + 1}</h1>`).join(""));
    writeFileSync(join(work, "paper.pdf"), await page.pdf({ format: "A5" }));
  });
  const created = await live.createWorkspace({ cwd: work, label: "ovis-test-panel-media" });
  const pane = created.root_pane.pane_id;
  await herdrRpc("pane.send_text", { pane_id: pane, text: "cat\n" });
  const screen = async (): Promise<string> => JSON.stringify(await herdrRpc("pane.read", { pane_id: pane, source: "recent", lines: 40 }));
  const input = (page: Page): Locator => page.locator(`.pane-frame[data-layout-pane="${pane}"] .xterm-helper-textarea`);
  const typed = async (page: Page, words: string): Promise<void> => {
    await page.keyboard.type(words, { delay: 15 });
    await page.keyboard.press("Enter");
    await waitUntil(async () => (await screen()).includes(words), `the terminal got every key of ${words}`);
  };
  const url = `${origin}/?pane=${encodeURIComponent(pane)}`;
  const settings = { language: "en", defaultView: "terminal" };

  await live.openPage({ width: 1440, height: 900, settings, url, waitForLive: true, timeoutMs: 15_000 }, async ({ page, errors }) => {
    await press(page, "shot.png");
    await view(page).locator("img.file-viewer-media").evaluate(async (image: HTMLImageElement) => { await image.decode(); });
    await live.shot(page, "panel-media-picture.png");
    let pdfLoads = 0;
    page.on("framenavigated", (frame) => { if (frame.url().startsWith("chrome-extension://")) pdfLoads++; });
    const drawn = page.waitForEvent("framenavigated", { predicate: (frame) => frame.url().startsWith("chrome-extension://") });
    await press(page, "paper.pdf");
    await input(page).focus();
    await typed(page, "while-it-loads");
    const pdf = await drawn;
    await pdf.waitForFunction(() => (document.querySelector("pdf-viewer") as unknown as PdfViewer | null)?.loadState_ === "success");
    await pdf.evaluate(() => { (document.querySelector("pdf-viewer") as unknown as PdfViewer).viewport.goToPage(3); });
    const pdfPage = (): Promise<number> => pdf.evaluate(() => (document.querySelector("pdf-viewer") as unknown as PdfViewer).viewport.getMostVisiblePage());
    // two pages can show about as much of themselves, so the viewer may name the one after
    const sentTo = async (): Promise<boolean> => [3, 4].includes(await pdfPage());
    await waitUntil(sentTo, "the PDF is at the page it was sent to");
    await live.shot(page, "panel-media-pdf.png");
    await typed(page, "after-the-pdf");
    await tab(page, "shot.png").click();
    await tab(page, "paper.pdf").click();
    assert.deepEqual([await sentTo(), pdfLoads], [true, 1], "a PDF is where it was when its tab comes back, and is not read again");
    console.log("PASS a picture and a PDF stand in tabs beside the terminal, which keeps the keyboard while they load");

    const edge = page.locator(".doc-panel-divider");
    const box = (await edge.boundingBox())!, before = (await panel(page).boundingBox())!.width;
    const grip = { x: box.x + box.width / 2, y: box.y + 200 };
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(grip.x + 120, grip.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction((was) => Math.abs(was - document.querySelector(".doc-panel:not(.is-hidden)")!.getBoundingClientRect().width - 120) <= 12, before);
    console.log("PASS the panel's edge is dragged over a PDF");

    await press(page, "sound.wav");
    const audio = panel(page).locator("audio");
    await audio.evaluate(async (element: HTMLAudioElement) => { await element.play(); });
    await press(page, "report.html");
    await waitUntil(() => audio.evaluate((element: HTMLAudioElement) => element.paused), "a sound stops when its tab goes behind another");
    assert.deepEqual(await tabs(page), ["shot.png", "paper.pdf", "sound.wav", "report.html"]);
    assert.equal(await page.getByRole("dialog").count(), 0, "no popup opens on the way");
    console.log("PASS a sound stops when its tab goes behind another");

    await ranText(page).getByText("not run", { exact: true }).waitFor();
    await button(page, "Run scripts").click();
    await ranText(page).getByText("ran", { exact: true }).waitFor();
    await live.shot(page, "panel-media-page.png");
    await reloaded(page);
    await ranText(page).getByText("ran", { exact: true }).waitFor();
    assert.equal(await button(page, "Run scripts").count(), 0);
    await button(page, "Stop scripts").click();
    await ranText(page).getByText("not run", { exact: true }).waitFor();
    await reloaded(page);
    await button(page, "Run scripts").waitFor();
    await ranText(page).getByText("not run", { exact: true }).waitFor();
    console.log("PASS a page runs its scripts once they were asked for, after a reload too, until Stop scripts");

    const taken = view(page).getByText("This page took the keyboard, so its scripts are off again.");
    await press(page, "grabby.html");
    await button(page, "Run scripts").click();
    await ranText(page).getByText("ran", { exact: true }).waitFor();
    await input(page).click({ force: true });
    await taken.waitFor();
    await typed(page, "given-back");
    assert.equal(await kept(page), "[]", "it is no longer remembered");
    // remembered all the same: it asks for the focus again and again while the terminal has it
    await page.evaluate((path) => localStorage.setItem("ovis:page-scripts", JSON.stringify([`local\n${path}`])), join(work, "grabby.html"));
    await reloaded(page);
    await page.waitForFunction(() => document.activeElement?.matches(".xterm-helper-textarea"));
    // Chromium refuses it the focus, and where a browser gives it, its scripts are taken away
    await Promise.any([taken.waitFor(), view(page).frameLocator("iframe.file-viewer-page").locator('#out[data-tries$="0"]').waitFor()]);
    await typed(page, "still-the-terminals");
    console.log("PASS a page that asks for the focus by itself does not keep the terminal's keys, remembered or not");
    // the harness writes its settings into every frame, and a sandboxed page has no storage to take them
    assert.deepEqual(errors.filter((error) => !error.includes("Failed to read the 'localStorage' property")), []);
  });
});
