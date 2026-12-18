import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { withBrowserPage } from "./browser-page.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { machineEventTold } from "./machine-event-wait.ts";
import { openSettingsPage } from "./settings-page.ts";

const serverHolds = (origin: string, value: boolean, timeoutMs: number): Promise<void> => machineEventTold(origin,
  (event) => event.type === "preferences" && event.preferences.settings.showUsage === value, "the server held the value", timeoutMs);

export async function checkSettingSurvivesReload(browser: Browser, origin: string): Promise<void> {
  await withBrowserPage(browser, {
    viewport: { width: 1280, height: 800 },
    language: "en",
    preserveSettings: true,
    url: origin,
    waitForLive: true,
    checkErrors: true,
  }, async ({ page }) => {
    const served = async (): Promise<unknown> => ((await (await fetch(`${origin}/api/preferences`)).json()) as { settings: { showUsage?: unknown } }).settings.showUsage;
    const shown = (target: Page) => target.evaluate(() => (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { showUsage?: boolean }).showUsage);
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "Usage");
    const limits = page.locator('.segmented[aria-label="Plan limits"]');
    const choose = (on: boolean) => limits.getByRole("button", { name: on ? "Used" : "Off", exact: true }).click();

    const first = await limits.getByRole("button", { name: "Off", exact: true }).getAttribute("aria-pressed") === "true";
    const onSaved = page.waitForResponse((response) => response.request().method() === "PUT" && new URL(response.url()).pathname === "/api/preferences"
      && response.ok() && response.request().postDataJSON()?.settings?.showUsage === first);
    await choose(first);
    await onSaved;
    assert.equal(await served(), first, "the server holds the first value");

    await choose(!first);
    await page.waitForFunction((last) => (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { showUsage?: boolean }).showUsage === last, !first);
    await page.reload();
    await page.locator(".conn-live").waitFor();
    await serverHolds(origin, !first, 5_000);
    await page.waitForFunction((last) => (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { showUsage?: boolean }).showUsage === last, !first, { timeout: 5_000 });
    assert.equal(await served(), !first, "the server took the last value");
    assert.equal(await shown(page), !first, "the reloaded page keeps the last value");
    console.log("PASS a setting changed just before a reload is kept");
  });
}

// Also runnable on its own through `bun run check run --build bun scripts/settings-unload-regression.ts`.
if (import.meta.main) {
  await withLiveBrowser({ tempPrefix: "ovis-settings-unload-", args: ["--no-sandbox", "--accept-lang=en-US"] }, ({ browser, origin }) => checkSettingSurvivesReload(browser, origin));
}
