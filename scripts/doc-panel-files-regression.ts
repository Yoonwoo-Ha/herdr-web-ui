/**
 * On a wide window the header's Files button opens the pane's files as a list in the pane's own
 * document panel (apps/web/src/components/PanelListView.tsx), and each file pressed in it joins as a tab. The terminal
 * changes width once for a press at most, the keyboard goes back to it when the list goes, and Hangul being composed
 * in it survives a tab that opens. A tab of several terminals cuts only the pane the list belongs to; a zoomed tab, a
 * narrow window and the other choices of Open files keep Files as it was.
 * Run under `bun run check run --build bun scripts/doc-panel-files-regression.ts`.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { herdrRpc, paneSplit, paneZoom } from "../apps/host/herdr/client.ts";
import { waitUntil } from "./browser-page.ts";
import { runMoreItem } from "./header-more.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";

process.env["OVIS_MACHINE_EVENTS_WS"] = "0";

const MANY = 1200;
const folderButton = (page: Page): Locator => page.locator(".header-files-button");
const panel = (page: Page): Locator => page.locator(".doc-panel:not(.is-hidden)");
const tree = (page: Page): Locator => panel(page).getByRole("tree");
const row = (page: Page, name: string): Locator => panel(page).getByRole("treeitem", { name, exact: true });
const tabs = (page: Page): Promise<string[]> => panel(page).getByRole("tab").allTextContents();
const list = (page: Page): Locator => page.locator(".doc-panel:not(.is-hidden) .doc-panel-list-column:not([hidden])");
/** The list's own menu, and what is pressed in it. */
async function choose(page: Page, name: string): Promise<void> {
  await list(page).getByRole("button", { name: "List options", exact: true }).click();
  await page.locator('[role^="menuitem"]').filter({ hasText: name }).click();
  await page.getByRole("menu").waitFor({ state: "detached" });
}
const terminalFocused = (page: Page, pane: string): Promise<unknown> => page.waitForFunction((id) => document.activeElement?.matches(`.pane-frame[data-layout-pane="${id}"] .xterm-helper-textarea`), pane);
const widthOf = async (page: Page, pane: string): Promise<number> => (await page.locator(`.pane-frame[data-layout-pane="${pane}"]`).boundingBox())!.width;

/** Every width the pane was drawn at while `act` ran and until it had kept one for 24 frames after it, in order. */
async function widthsOver(page: Page, pane: string, act: () => Promise<void>): Promise<number[]> {
  await page.evaluate((id) => {
    const frame = document.querySelector(`.pane-frame[data-layout-pane="${id}"]`)!;
    const seen: number[] = [];
    const watch = { on: true, seen, still: 0 };
    (window as unknown as { widths: typeof watch }).widths = watch;
    const look = (): void => {
      const width = Math.round(frame.getBoundingClientRect().width);
      if (seen.at(-1) === width) watch.still++;
      else { seen.push(width); watch.still = 0; }
      if (watch.on) requestAnimationFrame(look);
    };
    look();
  }, pane);
  await act();
  await page.evaluate(() => { (window as unknown as { widths: { still: number } }).widths.still = 0; });
  await page.waitForFunction(() => (window as unknown as { widths: { still: number } }).widths.still >= 24);
  return page.evaluate(() => { const { widths } = window as unknown as { widths: { on: boolean; seen: number[] } }; widths.on = false; return widths.seen; });
}

await withLiveBrowser({ tempPrefix: "ovis-panel-files-" }, async (live) => {
  const { root, origin } = live;
  const work = join(root, "work");
  for (const folder of ["docs/guide", "src/lib", "many", ".notes"]) mkdirSync(join(work, folder), { recursive: true });
  writeFileSync(join(work, "docs", "guide", "start.md"), "# Start here\n");
  writeFileSync(join(work, "src", "app.ts"), "export const step = 1;\n");
  writeFileSync(join(work, "src", "lib", "deep.ts"), "export const deep = true;\n");
  writeFileSync(join(work, "README.md"), "# Read me first\n");
  writeFileSync(join(work, "LICENSE"), "Free to use.\n");
  writeFileSync(join(work, ".notes", "hidden.md"), "# Hidden\n");
  for (let index = 0; index < MANY; index++) writeFileSync(join(work, "many", `file-${String(index).padStart(4, "0")}.txt`), `${index}\n`);
  const created = await live.createWorkspace({ cwd: work, label: "ovis-test-panel-files" });
  const pane = created.root_pane.pane_id;
  await herdrRpc("pane.send_text", { pane_id: pane, text: "cat\n" });
  const url = `${origin}/?pane=${encodeURIComponent(pane)}`;
  const split = { language: "en", defaultView: "terminal" };
  const screen = async (): Promise<string> => JSON.stringify(await herdrRpc("pane.read", { pane_id: pane, source: "recent", lines: 40 }));

  await live.openPage({ width: 1280, height: 800, settings: split, url, waitForLive: true, timeoutMs: 15_000, checkErrors: "the list at 1280" }, async ({ page, context }) => {
    const whole = await widthOf(page, pane);
    assert.equal(await folderButton(page).getAttribute("aria-pressed"), "false");
    const opening = await widthsOver(page, pane, async () => { await folderButton(page).click(); await row(page, "README.md").waitFor(); });
    assert.equal(opening.length, 2, `the terminal gives the list its room at once: ${JSON.stringify(opening)}`);
    assert.equal(await folderButton(page).getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByRole("dialog").count(), 0, "no dialog opens");
    const alone = (await panel(page).boundingBox())!;
    assert.ok(Math.abs(alone.width - 318) <= 4, `a list alone is as wide as a list: ${alone.width}`);
    assert.ok(alone.width - (await list(page).boundingBox())!.width <= 4, "a list alone fills its panel");
    await page.waitForFunction(() => document.activeElement?.matches('.panel-files input[type="search"]'));
    await live.shot(page, "panel-files-alone.png");
    console.log("PASS the Files button opens the pane's files beside its terminal, which changes width once");

    await row(page, "src").click();
    await row(page, "app.ts").waitFor();
    const first = await widthsOver(page, pane, async () => { await row(page, "app.ts").click(); await panel(page).getByText("export const step = 1;").first().waitFor(); });
    assert.equal(first.length, 2, `the first file takes its room at once: ${JSON.stringify(first)}`);
    assert.deepEqual(await tabs(page), ["app.ts"]);
    assert.equal(await list(page).count(), 0, "the list goes once it gave a file");
    await terminalFocused(page, pane);
    const shared = await widthOf(page, pane);
    const again = await widthsOver(page, pane, async () => {
      await folderButton(page).click();
      await row(page, "app.ts").waitFor();
      await live.shot(page, "panel-files-over.png");
      await row(page, "LICENSE").click();
      await panel(page).getByText("Free to use.").first().waitFor();
      await folderButton(page).click();
      await row(page, "README.md").click();
      await panel(page).getByRole("heading", { name: "Read me first" }).waitFor();
    });
    assert.deepEqual(again, [Math.round(shared)], "with a file open the list comes and goes and tabs join without a change of the terminal's width");
    assert.deepEqual(await tabs(page), ["app.ts", "LICENSE", "README.md"], "every file pressed joins as a tab");
    assert.equal(await page.getByRole("dialog").count(), 0, "a file without an extension opens no popup on its way");
    await terminalFocused(page, pane);
    console.log("PASS every press adds a tab, the terminal changes width once for the first and never after, and the keyboard is the terminal's again");

    await folderButton(page).click();
    await list(page).waitFor();
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    await terminalFocused(page, pane);
    await folderButton(page).click();
    await list(page).waitFor();
    await folderButton(page).click();
    await list(page).waitFor({ state: "detached" });
    await terminalFocused(page, pane);
    console.log("PASS Escape and the folder button close the list and give the terminal the keyboard back");

    await folderButton(page).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.matches('.panel-files input[type="search"]'));
    await page.keyboard.type("deep");
    await row(page, "deep.ts").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await live.shot(page, "panel-files-keyboard.png");
    await page.keyboard.press("Enter");
    await panel(page).getByText("export const deep = true;").first().waitFor();
    await page.waitForFunction(() => document.activeElement?.matches('.doc-panel-item.is-active [role="tab"]'));
    assert.deepEqual(await tabs(page), ["app.ts", "LICENSE", "README.md", "deep.ts"]);
    console.log("PASS the keyboard alone opens the list, finds a file in a folder never opened, and ends on its tab");

    await folderButton(page).click();
    await choose(page, "Documents only");
    await page.locator('.panel-files input[type="search"]').fill("");
    await row(page, "start.md").waitFor();
    assert.equal(await row(page, "LICENSE").count(), 0);
    assert.equal(await row(page, "hidden.md").count(), 0);
    await choose(page, "Show hidden");
    await row(page, "hidden.md").waitFor();
    await list(page).getByRole("button", { name: "Documents only", exact: true }).click();
    await row(page, ".notes").waitFor();
    await row(page, "src").click();
    await choose(page, "New folder");
    await page.getByRole("textbox", { name: "New folder name", exact: true }).fill("새 폴더");
    await page.keyboard.press("Enter");
    await row(page, "새 폴더").waitFor();
    console.log("PASS documents only, hidden files and a new folder work in the list");

    await row(page, "many").click();
    await row(page, "file-0000.txt").waitFor();
    const drawn = await tree(page).evaluate((element) => ({ rows: element.querySelectorAll(".file-tree-row").length, height: element.scrollHeight }));
    assert.ok(drawn.rows < 100 && drawn.height > 500 * 20, `a long folder draws only what is in view: ${JSON.stringify(drawn)}`);
    await tree(page).focus();
    await page.keyboard.press("End");
    await page.keyboard.press("Home");
    await page.keyboard.press("PageDown");
    assert.ok(await tree(page).evaluate((element) => {
      const active = document.getElementById(element.getAttribute("aria-activedescendant") ?? "")!.getBoundingClientRect(), box = element.getBoundingClientRect();
      return active.top >= box.top - 1 && active.bottom <= box.bottom + 1;
    }), "the row the keys are on stays in view");
    await page.keyboard.press("Home");
    await row(page, "many").click();
    await row(page, "README.md").waitFor();
    await page.keyboard.press("Escape");
    console.log("PASS a folder of a thousand files opens in the list, drawn a screen at a time");

    // Hangul half composed in the terminal while a tab opens beside it and takes some of its width
    await panel(page).getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Close all", exact: true }).click();
    await panel(page).waitFor({ state: "detached" });
    assert.ok(Math.abs(await widthOf(page, pane) - whole) <= 1, "the terminal has its whole width back");
    await terminalFocused(page, pane);
    await folderButton(page).click();
    await row(page, "README.md").waitFor();
    await page.locator(`.pane-frame[data-layout-pane="${pane}"] .xterm-helper-textarea`).focus();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "하", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
    await page.evaluate(() => { [...document.querySelectorAll<HTMLElement>('.doc-panel:not(.is-hidden) [role="treeitem"]')].find((item) => item.textContent === "README.md")!.click(); });
    await panel(page).getByRole("heading", { name: "Read me first" }).waitFor();
    await terminalFocused(page, pane);
    await cdp.send("Input.insertText", { text: "한" });
    await cdp.send("Input.imeSetComposition", { text: "글", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.insertText", { text: "글" });
    await page.keyboard.press("Enter");
    await waitUntil(async () => (await screen()).includes("한글"), "the terminal got the word");
    assert.ok(!/한한|글글|하한/.test(await screen()), "each syllable once");
    console.log("PASS Hangul composed in the terminal while a tab opens reaches it whole, once");
  });

  await live.openPage({ width: 1920, height: 1000, settings: split, url, waitForLive: true, timeoutMs: 15_000, checkErrors: "the list at 1920" }, async ({ page }) => {
    await folderButton(page).click();
    await row(page, "README.md").waitFor();
    const widths = await widthsOver(page, pane, async () => {
      await row(page, "README.md").click();
      await panel(page).getByRole("heading", { name: "Read me first" }).waitFor();
      await folderButton(page).click();
      await row(page, "LICENSE").click();
      await panel(page).getByText("Free to use.").first().waitFor();
    });
    assert.equal(widths.length, 2, `two presses, one change of width: ${JSON.stringify(widths)}`);
    await folderButton(page).click();
    await row(page, "LICENSE").waitFor();
    const at = (await list(page).boundingBox())!, whole = (await panel(page).boundingBox())!, bar = (await panel(page).locator(".file-viewer-toolbar:visible").boundingBox())!;
    assert.ok(at.y >= bar.y + bar.height && at.x > whole.x + whole.width / 2 && at.x + at.width < whole.x + whole.width && at.y + at.height < whole.y + whole.height, `the list hangs at the panel's right, clear of the tabs and the file's bar: ${JSON.stringify({ at, whole, bar })}`);
    assert.equal(await row(page, "LICENSE").getAttribute("aria-selected"), "true");
    await live.shot(page, "panel-files-hanging.png");
    await panel(page).getByText("Free to use.").first().click();
    await list(page).waitFor({ state: "detached" });
    await folderButton(page).click();
    await list(page).waitFor();
    await folderButton(page).click();
    await list(page).waitFor({ state: "detached" });
    console.log("PASS over a file the list hangs under its bar, and a press on the file or on the button shuts it");

    await runMoreItem(page, "Changes");
    await list(page).locator(".repo-changes").waitFor();
    await page.waitForFunction(() => document.activeElement?.matches('.doc-panel-lists button[aria-pressed="true"]'));
    await live.shot(page, "panel-changes-hanging.png");
    await list(page).getByRole("button", { name: "Files", exact: true }).click();
    await row(page, "README.md").waitFor();
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    console.log("PASS the header's menu opens the list on the changes, one switch away from the files, and Escape shuts it");

    const second = (await paneSplit(pane, "right", false)).pane_id;
    await page.locator(`.pane-frame[data-layout-pane="${second}"]`).waitFor();
    const before = { first: await widthOf(page, pane), second: await widthOf(page, second) };
    await page.locator(`.pane-frame[data-layout-pane="${second}"] .xterm-helper-textarea`).focus();
    await page.waitForFunction(() => document.querySelector(".header-files-button")?.getAttribute("aria-pressed") === "false");
    await folderButton(page).click();
    await page.locator(`.doc-panel[data-doc-panel="${second}"]`).getByRole("treeitem", { name: "README.md", exact: true }).waitFor();
    assert.ok(Math.abs(await widthOf(page, pane) - before.first) <= 1, "the other terminal keeps its width");
    assert.ok(await widthOf(page, second) < before.second - 200, "the list takes its room from its own terminal");
    await live.shot(page, "panel-files-two-terminals.png");
    await folderButton(page).click();
    console.log("PASS in a tab of two terminals the list belongs to the one in use and cuts only that one");

    await paneZoom(second, "on");
    await page.locator(`.pane-frame[data-layout-pane="${pane}"].is-hidden`).waitFor({ state: "attached" });
    await folderButton(page).click();
    const files = page.getByRole("dialog", { name: "Files", exact: true });
    await files.getByRole("button", { name: "README.md", exact: false }).click();
    await page.locator(".modal.file-viewer").getByRole("heading", { name: "Read me first" }).waitFor();
    console.log("PASS a zoomed tab, which draws no panel, opens Files and a popup instead of nothing");
    await paneZoom(second, "off");
    await herdrRpc("pane.close", { pane_id: second });
  });

  for (const language of ["en", "ko", "ja", "zh"]) {
    await live.openPage({ width: 1280, height: 800, settings: { ...split, language }, language, theme: language === "ko" || language === "zh" ? "light" : "dark", url, waitForLive: true, timeoutMs: 15_000, checkErrors: `the list in ${language}` }, async ({ page }) => {
      await folderButton(page).click();
      await row(page, "README.md").waitFor();
      const cut = await list(page).evaluate((element) => [...element.querySelectorAll<HTMLElement>("button, input")].filter((item) => item.scrollWidth > item.clientWidth + 1 || item.getBoundingClientRect().right > element.getBoundingClientRect().right + 1).map((item) => item.textContent || item.getAttribute("aria-label")));
      assert.deepEqual(cut, [], `nothing of the list's head is cut in ${language}`);
      assert.ok(await panel(page).locator('.panel-files input[type="search"]').evaluate((input: HTMLInputElement) => {
        const pen = document.createElement("canvas").getContext("2d")!, style = getComputedStyle(input);
        pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        return pen.measureText(input.placeholder).width <= input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      }), `the filter shows what it is for whole in ${language}`);
      await live.shot(panel(page), `panel-files-${language}.png`);
    });
  }
  console.log("PASS the list fits its words in the four languages, in dark and in light");

  for (const [what, options] of [["a popup", { width: 1440, settings: split, storage: { "ovis:file-open": JSON.stringify("popup") } }], ["a window too narrow for a panel", { width: 900, settings: split }]] as const) {
    await live.openPage({ height: 800, ...options, url, waitForLive: true, timeoutMs: 15_000, checkErrors: what }, async ({ page }) => {
      await runMoreItem(page, "Changes");
      await page.getByRole("dialog", { name: "Files", exact: true }).locator(".repo-changes").waitFor();
      await page.getByRole("button", { name: "Close files", exact: true }).click();
      await folderButton(page).click();
      await page.getByRole("dialog", { name: "Files", exact: true }).getByRole("button", { name: "README.md", exact: false }).waitFor();
      assert.equal(await page.locator(".doc-panel").count(), 0);
    });
  }
  console.log("PASS with Open files at In a popup, and in a narrow window, the folder button opens Files as before");
});
