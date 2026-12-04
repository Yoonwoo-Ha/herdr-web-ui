import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import panes from "../site/demo/fixtures/panes.json";
import { appContext } from "./app-context.ts";
import { withDemoBrowser } from "./demo-browser.ts";

// A tap on the dimmed page around a phone's sheet closes the sheet and goes nowhere else: the whole tap (its touch,
// pointer and mouse events and the click the browser sends after the touch ends) lands on the scrim, not on the row
// or the pane behind it. Real touch input in an Android WebView's shape (Playwright's touchscreen, a mobile context):
// a click dispatched on the scrim would not show it, since the leak was the rest of the tap hit-testing through a
// sheet that had already closed on its pointerdown. On the unmodified app over the demo's fixture transport.
const PHONE = { width: 390, height: 844 };
const ANDROID_WEBVIEW = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36";
const errors: string[] = [];
const failures: string[] = [];

interface Seen { type: string; target: string; onScrim: boolean }
interface Point { x: number; y: number }

declare global {
  interface Window { tapSeen: Seen[] }
}

function recordTaps(): void {
  window.tapSeen = [];
  const describe = (node: Element): string => `${node.tagName.toLowerCase()}${typeof node.className === "string" && node.className ? `.${node.className.trim().split(/\s+/).join(".")}` : ""}`;
  for (const type of ["touchstart", "pointerdown", "touchend", "pointerup", "mousedown", "mouseup", "click"]) {
    document.addEventListener(type, (event) => {
      const target = event.target instanceof Element ? event.target : document.documentElement;
      window.tapSeen.push({ type, target: describe(target), onScrim: target.closest(".modal-scrim") !== null });
    }, true);
  }
}

const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const topOf = (page: Page, selector: string): Promise<number> => page.locator(selector).first().evaluate((node) => node.getBoundingClientRect().top);
const rowSheetAtRest = (page: Page) => page.waitForFunction(() => {
  const sheet = document.querySelector(".row-sheet");
  return sheet !== null && sheet.contains(document.activeElement)
    && sheet.getAnimations().length === 0 && sheet.parentElement?.getAnimations().length === 0;
});

type Pointer = "touch" | "mouse";

/**
 * One real tap (or mouse click) at `point`, and what it reached: every event of it. A touch's click comes last, after
 * the touch has ended and the mouse events the browser makes of it, so it is waited for. A mouse click is done when
 * its button is up: a press and a release on different elements (a sheet gone from under it) make no click at all.
 */
async function tap(page: Page, point: Point, pointer: Pointer = "touch"): Promise<Seen[]> {
  await page.evaluate(() => { window.tapSeen.length = 0; });
  if (pointer === "touch") {
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForFunction(() => window.tapSeen.some((seen) => seen.type === "click"), undefined, { timeout: 5_000 });
  } else await page.mouse.click(point.x, point.y);
  await frames(page);
  return page.evaluate(() => window.tapSeen);
}
const behind = (seen: Seen[]): string[] => seen.filter((event) => !event.onScrim).map((event) => `${event.type} on ${event.target}`);

async function withPhone(browser: Browser, base: string, path: string, what: string, run: (page: Page) => Promise<void>, pointer: Pointer = "touch"): Promise<void> {
  const touch = pointer === "touch";
  const context = await appContext(browser, touch ? { viewport: PHONE, isMobile: true, hasTouch: true, userAgent: ANDROID_WEBVIEW } : { viewport: PHONE });
  try {
    await context.addInitScript(() => {
      if (location.protocol === "about:") return;
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme: "light" }));
    });
    await context.addInitScript(recordTaps);
    // the Claude pane's turn stays at work: on a slow runner the end the demo times 4.5s in raises its finish droplet
    // over the top of the screen, where the taps outside a sheet land, before they come
    await context.addInitScript(() => Reflect.set(window, "__ovisDemoHoldTurn", true));
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`${what}: ${error.message}`));
    try {
      await page.goto(base + path);
      await run(page);
      console.log(`PASS ${what}`);
    } catch (error) {
      failures.push(what);
      console.log(`FAIL ${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } finally {
    await context.close();
  }
}

await withDemoBrowser({ tempPrefix: "ovis-sheet-outside-tap-", prefix: "/" }, async ({ browser, origin: base }) => {
  const moreSheetOverPane = (pointer: Pointer = "touch") => async (page: Page) => {
    await page.locator(".pane-frame.is-current").waitFor({ timeout: 20_000 });
    if (pointer === "touch") await page.locator(".header-more-button").tap();
    else await page.locator(".header-more-button").click();
    // Measure the gap above the sheet at its final height.
    await rowSheetAtRest(page);
    const top = await topOf(page, ".row-sheet");
    const point = { x: PHONE.width / 2, y: Math.round(top / 2) };
    const hit = await page.evaluate(({ x, y }) => {
      const node = document.elementFromPoint(x, y);
      return { scrim: node !== null && node === document.querySelector(".row-sheet")?.parentElement, target: node?.outerHTML.slice(0, 150) };
    }, point);
    assert.ok(hit.scrim, `the point above the More sheet hits its scrim: ${JSON.stringify(hit.target)}`);
    const seen = await tap(page, point, pointer);
    await page.locator(".row-sheet").waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual(behind(seen), [], "every event of the tap outside the sheet lands on its scrim, none on the pane behind");
  };

  await withPhone(browser, base, `/?pane=${encodeURIComponent(panes.omp)}&view=chat`, "(a) the More sheet over a pane: a tap above it lands on its scrim alone", moreSheetOverPane("touch"));
  await withPhone(browser, base, `/?pane=${encodeURIComponent(panes.omp)}&view=chat`, "(b) the More sheet over a pane under a mouse on a narrow window: a click above it lands on its scrim alone", moreSheetOverPane("mouse"), "mouse");

  assert.deepEqual(errors, [], "no page errors");
});
assert.deepEqual(failures, [], "every step passes");
