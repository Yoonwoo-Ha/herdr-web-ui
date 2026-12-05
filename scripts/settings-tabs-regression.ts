import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { withBrowserPage } from "./browser-page.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { openSettingsPage } from "./settings-page.ts";

export async function checkSettingsAcrossTabs(browser: Browser, origin: string): Promise<void> {
  await withBrowserPage(browser, {
    viewport: { width: 1280, height: 800 },
    language: "en",
    preserveSettings: true,
    url: origin,
    waitForLive: true,
    checkErrors: true,
  }, async ({ context, page: tabA, errors }) => {
    const open = async (): Promise<Page> => {
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(origin);
      await page.locator(".conn-live").waitFor();
      return page;
    };
    const settingsOf = (page: Page) => page.evaluate(() => ({
      chatWidth: document.documentElement.dataset["chatWidth"],
      foldWork: localStorage.getItem("ovis:fold-work"),
      terminalFontSize: (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { terminalFontSize?: number }).terminalFontSize,
    }));
    const tabB = await open();

    await tabA.bringToFront();
    await tabA.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(tabA, "Chat");
    await tabA.getByRole("group", { name: "Chat width", exact: true }).getByRole("button", { name: "Wide", exact: true }).click();
    await tabA.getByRole("switch", { name: "Collapse work", exact: true }).click();
    await tabA.waitForFunction(() => document.documentElement.dataset["chatWidth"] === "wide" && localStorage.getItem("ovis:fold-work") === "false");
    const fontBefore = (await settingsOf(tabB)).terminalFontSize;
    assert.equal(typeof fontBefore, "number", "tab A's save stored a font size");

    await tabB.bringToFront();
    await tabB.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(tabB, "Appearance");
    await tabB.getByRole("button", { name: "Increase terminal font size", exact: true }).click();
    await tabB.waitForFunction((before) => {
      const size = (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { terminalFontSize?: number }).terminalFontSize;
      return size === before! + 1;
    }, fontBefore);
    const font = (await settingsOf(tabB)).terminalFontSize;

    await tabB.reload();
    await tabB.locator(".conn-live").waitFor();
    const fresh = await open();
    for (const [name, page] of [["reloaded tab B", tabB], ["a new tab", fresh]] as const) {
      assert.deepEqual(await settingsOf(page), { chatWidth: "wide", foldWork: "false", terminalFontSize: font }, `${name} keeps tab A's Chat width and Collapse work and tab B's font size`);
    }
    console.log("PASS a tab's settings save keeps another tab's change");
  });
}

// Also runnable on its own through `bun run check run --build bun scripts/settings-tabs-regression.ts`.
if (import.meta.main) {
  await withLiveBrowser({ tempPrefix: "ovis-settings-tabs-", args: ["--no-sandbox", "--accept-lang=en-US"] }, ({ browser, origin }) => checkSettingsAcrossTabs(browser, origin));
}
