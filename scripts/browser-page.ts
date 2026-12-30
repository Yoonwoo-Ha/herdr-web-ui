import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page, type PageScreenshotOptions } from "playwright-core";
import { appContext } from "./app-context.ts";
import { chromePath } from "./chrome-path.ts";

export interface BrowserPageOptions {
  readonly viewport?: { width: number; height: number } | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  /**
   * A touch phone: `isMobile` and `hasTouch` at the default scale of 1, and 390x844 unless sized otherwise. Never
   * inferred from the width; a script that wants a device scale passes `deviceScaleFactor` in `contextOptions`.
   */
  readonly phone?: boolean | undefined;
  readonly theme?: "light" | "dark" | undefined;
  readonly language?: string | undefined;
  readonly settings?: Record<string, unknown> | false | undefined;
  readonly preserveSettings?: boolean | undefined;
  readonly storage?: Record<string, string> | undefined;
  readonly contextOptions?: BrowserContextOptions | undefined;
  readonly timeoutMs?: number | undefined;
  readonly consoleErrors?: boolean | undefined;
  readonly url?: string | undefined;
  readonly waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit" | undefined;
  readonly checkErrors?: boolean | string | undefined;
  readonly beforeGoto?: ((page: Page, context: BrowserContext) => Promise<void>) | undefined;
}

export interface BrowserPageSession {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly errors: string[];
}

export function ensureEvidenceDir(): string | null {
  const dir = process.env["UI_EVIDENCE_DIR"] || null;
  if (dir !== null) mkdirSync(dir, { recursive: true });
  return dir;
}

export async function saveEvidence(
  target: Page | Locator,
  evidence: string | null,
  filename: string,
  options?: Omit<PageScreenshotOptions, "path">,
): Promise<void> {
  if (!evidence) return;
  await target.screenshot({ ...options, path: join(evidence, filename) });
}

export async function waitUntil(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `Timed out: ${label}`);
    await Bun.sleep(25);
  }
}

export async function launchBrowser(args: string[] = ["--no-sandbox"], ignoreDefaultArgs?: string[]): Promise<Browser> {
  // Playwright reads an undefined option as absent; its LaunchOptions do not say so under exactOptionalPropertyTypes
  return chromium.launch({ executablePath: chromePath(), headless: process.env["HEADED"] !== "1", args, ignoreDefaultArgs: ignoreDefaultArgs as string[] });
}

export async function withBrowser<T>(args: string[] | undefined, run: (browser: Browser) => Promise<T>, ignoreDefaultArgs?: string[]): Promise<T> {
  const browser = await launchBrowser(args, ignoreDefaultArgs);
  try {
    return await run(browser);
  } finally {
    await browser.close();
  }
}

export async function withBrowserPage<T>(
  browser: Browser,
  options: BrowserPageOptions,
  run: (session: BrowserPageSession) => Promise<T>,
): Promise<T> {
  const phone = options.phone ?? false;
  const width = options.width ?? (phone ? 390 : undefined);
  const viewport = options.viewport !== undefined
    ? options.viewport
    : width !== undefined
      ? { width, height: options.height ?? (phone ? 844 : 900) }
      : { width: 1280, height: options.height ?? 900 };
  const locale = options.contextOptions?.locale ?? (options.language === "ko" ? "ko-KR" : "en-US");
  const contextOptions: BrowserContextOptions = {
    viewport,
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
    locale,
    ...(options.theme ? { colorScheme: options.theme } : {}),
    ...options.contextOptions,
  };
  const context = await appContext(browser, contextOptions);
  try {
    const mergedSettings = options.settings === false
      ? null
      : (options.settings !== undefined || options.theme !== undefined || options.language !== undefined)
        ? {
            ...(options.language !== undefined ? { language: options.language } : {}),
            ...(options.theme !== undefined ? { theme: options.theme } : {}),
            ...(options.settings ?? {}),
          }
        : null;
    if (mergedSettings !== null || options.storage) {
      await context.addInitScript(({ settings, preserve, storage }) => {
        if (settings !== null && (!preserve || localStorage.getItem("ovis:settings") === null)) {
          localStorage.setItem("ovis:settings", JSON.stringify(settings));
        }
        if (storage) {
          for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
        }
      }, {
        settings: mergedSettings,
        preserve: options.preserveSettings ?? false,
        storage: options.storage ?? null,
      });
    }
    const page = await context.newPage();
    if (options.timeoutMs !== undefined) page.setDefaultTimeout(options.timeoutMs);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    if (options.consoleErrors) {
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`console: ${message.text()}`);
      });
    }
    if (options.beforeGoto) await options.beforeGoto(page, context);
    if (options.url !== undefined) await page.goto(options.url, options.waitUntil ? { waitUntil: options.waitUntil } : undefined);
    const result = await run({ context, page, errors });
    if (options.checkErrors) {
      const label = typeof options.checkErrors === "string" ? `${options.checkErrors}: no page errors` : "no page errors";
      assert.deepEqual(errors, [], label);
    }
    return result;
  } finally {
    await context.close();
  }
}
