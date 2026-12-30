import type { Browser, BrowserContext, BrowserContextOptions } from "playwright-core";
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
 * Only the first navigation gets a longer timeout while CI workers compile and boot the app.
 */
export const FIRST_LOAD_TIMEOUT_MS = 45_000;

export async function appContext(browser: Browser, overrides: BrowserContextOptions = {}): Promise<BrowserContext> {
  const context = await browser.newContext({ ...APP_CONTEXT, ...overrides });
  const close = context.close.bind(context);
  context.close = (options) => closeSaid(context, () => close(options));
  context.on("page", (page) => {
    let fresh = true;
    const goto = page.goto.bind(page);
    page.goto = (url, options) => {
      const first = fresh;
      fresh = false;
      return goto(url, first && options?.timeout === undefined ? { ...options, timeout: FIRST_LOAD_TIMEOUT_MS } : options);
    };
    const setContent = page.setContent.bind(page);
    page.setContent = (html, options) => { fresh = false; return setContent(html, options); };
  });
  return context;
}
