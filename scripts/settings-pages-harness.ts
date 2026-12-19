import type { Page } from "playwright-core";
import { pressInSettings, sheetRisen } from "./settings-page.ts";

const PAGES = ["Appearance", "Chat", "Terminal", "Alerts", "Shortcuts", "Agents", "Permissions", "Models", "Usage", "Runtime", "PCs & devices", "GitHub", "Experimental", "About"];
const SETTINGS = { language: "en", showUsage: true, voiceInput: true, showQuickReplies: true, fileOpen: "panel" };

const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Settings", exact: true });
const openSettings = async (page: Page): Promise<void> => {
  // the page's own platform picks Mod (isMacPlatform in apps/web/src/lib/shortcutBindings.ts), so a page told it is an iPhone takes Meta
  const mac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent));
  await page.keyboard.press(`${mac ? "Meta" : "Control"}+Shift+Comma`);
  await page.locator(".settings-dialog").waitFor();
  await sheetRisen(page);
};
const closeSettings = async (page: Page): Promise<void> => {
  await sheetRisen(page);
  await pressInSettings(page.getByRole("button", { name: "Close settings", exact: true }));
  await page.locator(".settings-dialog").waitFor({ state: "detached" });
  await page.waitForFunction(() => (history.state as Record<string, unknown> | null)?.["ovis:settings"] === undefined);
};
const historyHolds = async (page: Page, step: string, holds: () => boolean): Promise<void> => {
  try { await page.waitForFunction(holds); }
  catch (error) {
    const seen = await page.evaluate(() => ({ state: history.state as unknown, address: location.search, dialogs: document.querySelectorAll(".settings-dialog").length, trace: (window as unknown as { historyTrace?: string[] }).historyTrace?.slice(-40) }));
    throw new Error(`${step}: the history never held it. ${JSON.stringify(seen, null, 1)}`, { cause: error });
  }
};
const openPalette = async (page: Page, query: string): Promise<void> => {
  await page.keyboard.press("ControlOrMeta+Shift+K");
  const input = page.locator(".command-palette input[type='search']");
  await input.waitFor();
  await input.fill(query);
  await page.waitForFunction((query) => document.querySelector<HTMLInputElement>(".command-palette input[type='search']")?.value === query, query);
  await sheetRisen(page, ".command-palette");
};

export { PAGES, SETTINGS, closeSettings, dialogOf, historyHolds, openPalette, openSettings };
