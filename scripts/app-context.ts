import assert from "node:assert/strict";
import type { Browser, BrowserContext, BrowserContextOptions, Page } from "playwright-core";
import { closeSaid } from "./slow-step.ts";

/**
 * What every browser script's context starts from, so two scripts differ only where one says so:
 * - no service worker. The app's worker answers every /assets/ file of a page it controls, and on a loaded runner a
 *   page whose module preload it was answering stayed on the boot screen (#4777). A script about the worker allows it.
 * - English. Headless Chromium takes its language from the machine (LANGUAGE), and the scripts assert the English copy.
 *
 * No time zone is set: a script that formats a time on its own side compares it with the page's, and both follow the
 * machine. A script that needs one names it (`timezoneId`), as it names any other option.
 */
export const APP_CONTEXT = { serviceWorkers: "block", locale: "en-US" } as const satisfies BrowserContextOptions;

/**
 * Budget for a page's first navigation and readiness wait (`.conn-live` or first rendered view),
 * where parallel CI workers on 4-core runners compile and boot the app. Only that first load gets
 * this budget; every later wait and measured limit keeps the page's own shorter default timeout.
 */
export const FIRST_LOAD_TIMEOUT_MS = 45_000;

/** Pages of an appContext context that have not been sent anywhere yet: no goto, no setContent. */
const fresh = new WeakSet<Page>();
/** Pages whose first navigation (or setContent) has already started: never given the first-load budget twice. */
const loaded = new WeakSet<Page>();

/** Whether `page` has not started its first navigation yet. */
export const isBeforeFirstLoad = (page: Page): boolean => !loaded.has(page) && page.url() === "about:blank";

/** Marks `page` as having started its first load so later calls keep the page's own default timeout. */
export const markFirstLoad = (page: Page): void => { loaded.add(page); };

/**
 * The terminal renderer a run asks every page for, as Settings > Terminal stores it: `OVIS_TEST_RENDERER=webgl2|dom` runs
 * the browser scripts in that mode, unset leaves Auto (which picks DOM on a runner's software GPU).
 */
const TEST_RENDERER = process.env["OVIS_TEST_RENDERER"];

/**
 * A context that starts from APP_CONTEXT. `overrides` are the script's own choices and win, key by key. A script that
 * picks the renderer itself (Auto included) passes `{ testRenderer: false }`, so OVIS_TEST_RENDERER leaves it alone.
 */
export async function appContext(browser: Browser, overrides: BrowserContextOptions = {}, { testRenderer = true } = {}): Promise<BrowserContext> {
  const context = await browser.newContext({ ...APP_CONTEXT, ...overrides });
  const close = context.close.bind(context);
  context.close = (options) => closeSaid(context, () => close(options));
  if (testRenderer && (TEST_RENDERER === "webgl2" || TEST_RENDERER === "dom")) {
    await context.addInitScript((choice) => {
      localStorage.setItem("ovis:renderer", JSON.stringify(choice));
      if (choice !== "webgl2") return;
      // the choice is a request: a pane that draws with DOM without naming why (data-renderer-fallback, set with the kind)
      // fails the run as a page error, so a run asked for WebGL2 never passes having drawn with DOM
      new MutationObserver((changes) => {
        for (const { target } of changes) {
          const pane = target as Element;
          if (pane.getAttribute("data-renderer-kind") !== "dom" || pane.hasAttribute("data-renderer-fallback")) continue;
          queueMicrotask(() => { throw new Error("OVIS_TEST_RENDERER=webgl2: a pane draws with DOM and names no reason"); });
        }
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-renderer-kind"] });
    }, TEST_RENDERER);
  }
  context.on("page", (page) => {
    fresh.add(page);
    const goto = page.goto.bind(page);
    page.goto = (url, options) => {
      const first = fresh.delete(page);
      markFirstLoad(page);
      return goto(url, first && options?.timeout === undefined ? { ...options, timeout: FIRST_LOAD_TIMEOUT_MS } : options);
    };
    const setContent = page.setContent.bind(page);
    page.setContent = (html, options) => { fresh.delete(page); markFirstLoad(page); return setContent(html, options); };
  });
  return context;
}

/**
 * Starts Playwright's clock on a page that has loaded nothing yet: one an appContext context made, before its first
 * goto or setContent (setContent loads a document, and its scripts may leave no node behind, while the address stays
 * about:blank). A clock that starts or moves under a loaded page lets that page's timers take the new time before the
 * next navigation unloads it (#4795), so it is refused there.
 */
export async function installClock(page: Page, options?: Parameters<Page["clock"]["install"]>[0]): Promise<void> {
  assert.ok(fresh.has(page) && page.url() === "about:blank", "installClock: start the clock before the page loads anything (a goto, a setContent), on a page of an appContext context");
  await page.clock.install(options);
}
