import { describe, expect, it } from "bun:test";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { appContext, FIRST_LOAD_TIMEOUT_MS } from "./app-context.ts";
import { withBrowserPage } from "./browser-page.ts";

interface RecordedCall {
  kind: "setDefaultTimeout" | "goto" | "waitFor";
  target?: string;
  options?: unknown;
}

function fakeBrowser(): { browser: Browser; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const makePage = () => {
    return {
      setDefaultTimeout(ms: number) {
        calls.push({ kind: "setDefaultTimeout", options: ms });
      },
      async goto(url: string, options?: unknown) {
        calls.push({ kind: "goto", target: url, options });
        return null;
      },
      async setContent(_html: string, _options?: unknown) {},
      locator(selector: string) {
        return {
          async waitFor(options?: unknown) {
            calls.push({ kind: "waitFor", target: selector, options });
          },
        } as unknown as Locator;
      },
      on() {},
    } as unknown as Page;
  };
  const browser = {
    async newContext() {
      const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
      const context = {
        on(event: string, fn: (...args: unknown[]) => void) {
          const list = listeners.get(event) ?? [];
          list.push(fn);
          listeners.set(event, list);
        },
        async addInitScript() {},
        async newPage() {
          const page = makePage();
          for (const fn of listeners.get("page") ?? []) fn(page);
          return page;
        },
        pages: () => [],
        async close() {},
      } as unknown as BrowserContext;
      return context;
    },
  } as unknown as Browser;
  return { browser, calls };
}

describe("first-load wait budget", () => {
  it("uses 45 s for the first navigation and the default timeout for later waits", async () => {
    const { browser, calls } = fakeBrowser();
    await withBrowserPage(browser, {
      url: "http://127.0.0.1:4123/",
      timeoutMs: 10_000,
    }, async ({ page }) => {
      await page.locator(".after-load").waitFor();
    });

    expect(FIRST_LOAD_TIMEOUT_MS).toBe(45_000);
    expect(calls).toEqual([
      { kind: "setDefaultTimeout", options: 10_000 },
      { kind: "goto", target: "http://127.0.0.1:4123/", options: { timeout: 45_000 } },
      { kind: "waitFor", target: ".after-load", options: undefined },
    ]);
  });

  it("gives only the first page.goto on an appContext page the 45 s budget and leaves later navigations and explicit timeouts untouched", async () => {
    const { browser, calls } = fakeBrowser();
    const context = await appContext(browser);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto("http://127.0.0.1:4123/first");
    await page.goto("http://127.0.0.1:4123/second");

    const explicit = await context.newPage();
    await explicit.goto("http://127.0.0.1:4123/explicit", { timeout: 3_000 });

    const loaded = await context.newPage();
    await loaded.setContent("<main></main>");
    await loaded.goto("http://127.0.0.1:4123/after-content");
    expect(calls).toEqual([
      { kind: "setDefaultTimeout", options: 10_000 },
      { kind: "goto", target: "http://127.0.0.1:4123/first", options: { timeout: 45_000 } },
      { kind: "goto", target: "http://127.0.0.1:4123/second", options: undefined },
      { kind: "goto", target: "http://127.0.0.1:4123/explicit", options: { timeout: 3_000 } },
      { kind: "goto", target: "http://127.0.0.1:4123/after-content", options: undefined },
    ]);
  });
});
