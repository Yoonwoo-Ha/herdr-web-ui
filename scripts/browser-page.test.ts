import { describe, expect, it } from "bun:test";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { appContext, FIRST_LOAD_TIMEOUT_MS, installClock } from "./app-context.ts";
import { gotoFirstLoad, waitForFirstLoad, withBrowserPage } from "./browser-page.ts";

interface RecordedCall {
  kind: "setDefaultTimeout" | "goto" | "waitFor";
  target?: string;
  options?: unknown;
}

function fakeBrowser(): { browser: Browser; calls: RecordedCall[]; clockInstalls: number[] } {
  const calls: RecordedCall[] = [];
  const clockInstalls: number[] = [];
  const makePage = () => {
    const handlers = new Map<string, ((...args: unknown[]) => void)[]>();
    const page = {
      url: () => "about:blank",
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
      on(event: string, fn: (...args: unknown[]) => void) {
        const list = handlers.get(event) ?? [];
        list.push(fn);
        handlers.set(event, list);
      },
      clock: {
        async install() {
          clockInstalls.push(1);
        },
      },
    } as unknown as Page;
    return page;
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
  return { browser, calls, clockInstalls };
}

describe("first-load wait budget", () => {
  it("uses 45 s for the first goto and waitForLive in withBrowserPage while keeping the short timeoutMs for later waits", async () => {
    const { browser, calls } = fakeBrowser();
    await withBrowserPage(browser, {
      url: "http://127.0.0.1:4123/",
      timeoutMs: 10_000,
      waitForLive: true,
      waitForLiveState: "attached",
    }, async ({ page }) => {
      await page.locator(".after-load").waitFor();
    });

    expect(FIRST_LOAD_TIMEOUT_MS).toBe(45_000);
    expect(calls).toEqual([
      { kind: "setDefaultTimeout", options: 10_000 },
      { kind: "goto", target: "http://127.0.0.1:4123/", options: { timeout: 45_000 } },
      { kind: "waitFor", target: ".conn-live", options: { state: "attached", timeout: 45_000 } },
      { kind: "waitFor", target: ".after-load", options: undefined },
    ]);
  });

  it("supports custom waitForLive selectors and explicit firstLoadTimeoutMs overrides", async () => {
    const { browser, calls } = fakeBrowser();
    await withBrowserPage(browser, {
      url: "http://127.0.0.1:4123/fixture",
      waitUntil: "domcontentloaded",
      timeoutMs: 12_000,
      waitForLive: ".fixture-ready",
      firstLoadTimeoutMs: 50_000,
    }, async () => {});

    expect(calls).toEqual([
      { kind: "setDefaultTimeout", options: 12_000 },
      { kind: "goto", target: "http://127.0.0.1:4123/fixture", options: { waitUntil: "domcontentloaded", timeout: 50_000 } },
      { kind: "waitFor", target: ".fixture-ready", options: { timeout: 50_000 } },
    ]);
  });

  it("gives only the first page.goto on an appContext page the 45 s budget and leaves later navigations and explicit timeouts untouched", async () => {
    const { browser, calls, clockInstalls } = fakeBrowser();
    const context = await appContext(browser);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await installClock(page);
    await page.goto("http://127.0.0.1:4123/first");
    await page.goto("http://127.0.0.1:4123/second");
    await expect(installClock(page)).rejects.toThrow("installClock");

    const explicit = await context.newPage();
    await explicit.goto("http://127.0.0.1:4123/explicit", { timeout: 3_000 });

    expect(clockInstalls).toEqual([1]);
    expect(calls).toEqual([
      { kind: "setDefaultTimeout", options: 10_000 },
      { kind: "goto", target: "http://127.0.0.1:4123/first", options: { timeout: 45_000 } },
      { kind: "goto", target: "http://127.0.0.1:4123/second", options: undefined },
      { kind: "goto", target: "http://127.0.0.1:4123/explicit", options: { timeout: 3_000 } },
    ]);
  });

  it("applies the first-load budget in gotoFirstLoad and waitForFirstLoad without changing the page default timeout", async () => {
    const { browser, calls } = fakeBrowser();
    const context = await appContext(browser);
    const page = await context.newPage();
    page.setDefaultTimeout(6_000);
    await gotoFirstLoad(page, "http://127.0.0.1:4123/app", { waitFor: ".conn-live", state: "attached" });
    await waitForFirstLoad(page, { selector: ".first-heading" });
    await waitForFirstLoad(page.locator(".first-card"), { state: "visible" });
    await page.locator(".later-check").waitFor();

    expect(calls).toEqual([
      { kind: "setDefaultTimeout", options: 6_000 },
      { kind: "goto", target: "http://127.0.0.1:4123/app", options: { timeout: 45_000 } },
      { kind: "waitFor", target: ".conn-live", options: { state: "attached", timeout: 45_000 } },
      { kind: "waitFor", target: ".first-heading", options: { timeout: 45_000 } },
      { kind: "waitFor", target: ".first-card", options: { state: "visible", timeout: 45_000 } },
      { kind: "waitFor", target: ".later-check", options: undefined },
    ]);
  });

  it("keeps the page default timeout on a second gotoFirstLoad call or after an earlier navigation", async () => {
    const { browser, calls } = fakeBrowser();
    const context = await appContext(browser);
    const reused = await context.newPage();
    reused.setDefaultTimeout(10_000);
    await gotoFirstLoad(reused, "http://127.0.0.1:4123/first", { waitFor: ".conn-live", state: "attached" });
    await gotoFirstLoad(reused, "http://127.0.0.1:4123/second", { waitUntil: "domcontentloaded", waitFor: ".conn-live", state: "attached" });

    const alreadyLoaded = await context.newPage();
    alreadyLoaded.setDefaultTimeout(10_000);
    await alreadyLoaded.goto("http://127.0.0.1:4123/initial");
    await gotoFirstLoad(alreadyLoaded, "http://127.0.0.1:4123/later", { waitFor: ".conn-live" });

    expect(calls).toEqual([
      { kind: "setDefaultTimeout", options: 10_000 },
      { kind: "goto", target: "http://127.0.0.1:4123/first", options: { timeout: 45_000 } },
      { kind: "waitFor", target: ".conn-live", options: { state: "attached", timeout: 45_000 } },
      { kind: "goto", target: "http://127.0.0.1:4123/second", options: { waitUntil: "domcontentloaded" } },
      { kind: "waitFor", target: ".conn-live", options: { state: "attached" } },
      { kind: "setDefaultTimeout", options: 10_000 },
      { kind: "goto", target: "http://127.0.0.1:4123/initial", options: { timeout: 45_000 } },
      { kind: "goto", target: "http://127.0.0.1:4123/later", options: undefined },
      { kind: "waitFor", target: ".conn-live", options: undefined },
    ]);
  });
});
