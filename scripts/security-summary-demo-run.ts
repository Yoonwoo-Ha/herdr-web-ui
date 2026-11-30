import assert from "node:assert/strict";
import { devices, type Browser, type BrowserContext, type Page } from "playwright-core";
import { appContext } from "./app-context.ts";
import { withDemoBrowser } from "./demo-browser.ts";
import { openSettingsFolds } from "./settings-page.ts";
import { DEMO_FILE_PREVIEW_SCRIPT } from "./demo-file-preview.ts";

/**
 * Settings → PCs & devices over the demo's fictional security answers (site/demo/transport.ts, `?demo_security=`): the
 * page draws no access facts (the Access group is gone), and the open-LAN warning stays exactly as before, only where the
 * server sends it. No herdr session is opened; the app is served on loopback from a temporary directory.
 */
const PAGE = ".settings-body:not([hidden])";
const LAN = '[data-testid="lan-exposure-notice"]';
const LAN_TEXT = "Anyone who can reach 0.0.0.0 on your network can type into every pane: no access token is set and no device is paired yet.Connect devices";
const VARIANTS = ["known", "watch", "unknown", "proxy", "gated", "funnel", "tailnet", "unavailable", "older", "error", "loading"];

async function holdOpeningTurn(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const later = window.setTimeout.bind(window);
    const held = window as unknown as { heldOpeningTurn: boolean };
    held.heldOpeningTurn = false;
    window.setTimeout = ((callback: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 4500 && !held.heldOpeningTurn) { held.heldOpeningTurn = true; return 0; }
      return later(callback, ms, ...args);
    }) as typeof window.setTimeout;
  });
}

async function open(context: BrowserContext, variant: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(`${variant}: ${error.message}`));
  await page.goto(`${url}?demo_security=${variant}&settings=devices`);
  await page.locator(".conn-live").waitFor({ state: "attached" });
  assert.equal(await page.evaluate(() => (window as unknown as { heldOpeningTurn: boolean }).heldOpeningTurn), true, `${variant}: the demo's opening turn is held`);
  await page.locator(PAGE).waitFor();
  await openSettingsFolds(page);
  await page.locator(`${PAGE} .devices-panel`).getByText("No devices paired yet.").waitFor();
  return page;
}

const pageErrors: string[] = [];

async function check(browser: Browser, width: 390 | 1440): Promise<void> {
  const context = await appContext(browser, width === 390 ? { ...devices["iPhone 14"] } : { viewport: { width: 1440, height: 900 } });
  try {
    await holdOpeningTurn(context);
    await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme: "dark" })));
    for (const variant of VARIANTS) {
      const page = await open(context, variant);
      assert.equal(await page.locator(`${PAGE} [data-section="access"]`).count(), 0, `${variant} @${width}: PCs & devices draws no access facts`);
      const overflow = await page.locator(PAGE).evaluate((body) => [
        ...(body.scrollWidth > body.clientWidth ? [`settings body scrolls sideways (${body.scrollWidth} > ${body.clientWidth})`] : []),
        ...(document.documentElement.scrollWidth > document.documentElement.clientWidth ? ["the page scrolls sideways"] : []),
      ]);
      assert.deepEqual(overflow, [], `${variant} @${width}: nothing scrolling sideways`);
      // the open-LAN warning is unchanged and only where the server sends it
      const lan = page.locator(LAN);
      if (variant === "unknown") assert.equal((await lan.textContent())?.trim(), LAN_TEXT);
      else assert.equal(await lan.count(), 0, `${variant}: no LAN warning`);
      await page.close();
    }
    assert.deepEqual(pageErrors, [], "no page raised an error");
    console.log(`PASS @${width}: current, unknown, proxy, gated, funnel, unavailable, watch, older-server, loading and error states draw no access facts on PCs & devices; LAN warning unchanged`);
  } finally {
    await context.close();
  }
}

let url = "";
export async function runSecuritySummary(): Promise<void> {
  await withDemoBrowser({ tempPrefix: "herdr-security-summary-demo-", afterTransport: DEMO_FILE_PREVIEW_SCRIPT }, async ({ browser, baseUrl }) => {
    url = baseUrl;
    await check(browser, 1440);
    await check(browser, 390);
  });
}
