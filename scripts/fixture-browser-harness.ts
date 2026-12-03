import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Browser, Locator, Page, PageScreenshotOptions } from "playwright-core";
import { build as viteBuild } from "vite";
import { ensureEvidenceDir, launchBrowser, saveEvidence, withBrowserPage, type BrowserPageOptions, type BrowserPageSession } from "./browser-page.ts";

const REPO = join(import.meta.dir, "..");

export interface FixtureBrowserSession {
  readonly root: string;
  readonly browser: Browser;
  readonly origin: string;
  readonly evidence: string | null;
  openPage<T>(options: BrowserPageOptions, run: (session: BrowserPageSession) => Promise<T>): Promise<T>;
  shot(target: Page | Locator, filename: string, options?: Omit<PageScreenshotOptions, "path">): Promise<void>;
}

export interface BunFixtureBrowserOptions {
  readonly tempPrefix: string;
  readonly entry: string;
  readonly define?: Record<string, string>;
  /** The page at `/`; by default the entry's bundle and stylesheet in a page with no doctype (quirks mode). */
  readonly html?: string;
  readonly fetch?: (request: Request, url: URL, root: string) => Response | null | undefined | Promise<Response | null | undefined>;
  readonly headers?: Record<string, string>;
  readonly args?: string[];
  /** The browser to run in, in place of Chromium from `launchBrowser(args)`. */
  readonly launch?: () => Promise<Browser>;
  beforeServe?(root: string): void | Promise<void>;
}

export async function withBunFixtureBrowser<T>(
  options: BunFixtureBrowserOptions,
  run: (session: FixtureBrowserSession) => Promise<T>,
): Promise<T> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), options.tempPrefix)));
  const stem = basename(options.entry).replace(/\.[cm]?[jt]sx?$/, "");
  const html = options.html ?? `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${stem}.css"></head><body><div id="root"></div><script type="module" src="/${stem}.js"></script></body></html>`;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let browser: Browser | undefined;
  try {
    const evidence = ensureEvidenceDir();
    const build = await Bun.build({
      entrypoints: [options.entry],
      outdir: root,
      target: "browser",
      define: options.define ?? { "process.env.NODE_ENV": '"development"' },
    });
    assert.ok(build.success, String(build.logs));
    await options.beforeServe?.(root);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (options.fetch) {
          const handled = await options.fetch(request, url, root);
          if (handled) return handled;
        }
        if (url.pathname === "/") {
          return new Response(html, { headers: { "content-type": "text/html", ...options.headers } });
        }
        if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
        const file = Bun.file(join(root, url.pathname.slice(1)));
        if (!(await file.exists())) return new Response(null, { status: 404 });
        return options.headers ? new Response(file, { headers: options.headers }) : new Response(file);
      },
    });
    const openedBrowser = browser = await (options.launch ?? (() => launchBrowser(options.args)))();
    const { port } = server;
    assert.ok(port, "the Bun fixture must listen on a TCP port");
    const origin = `http://127.0.0.1:${port}`;
    const openPage: FixtureBrowserSession["openPage"] = (pageOptions, fn) =>
      withBrowserPage(openedBrowser, { url: `${origin}/`, ...pageOptions }, fn);
    const shot: FixtureBrowserSession["shot"] = (target, filename, shotOptions) =>
      saveEvidence(target, evidence, filename, shotOptions);
    return await run({ root, browser: openedBrowser, origin, evidence, openPage, shot });
  } finally {
    try { await browser?.close(); }
    finally {
      server?.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }
}

export interface ViteFixtureBrowserOptions {
  readonly tempPrefix: string;
  readonly fixture: string;
  readonly html?: string;
  readonly headers?: Record<string, string>;
  readonly fetch?: (request: Request, url: URL, output: string) => Response | null | undefined | Promise<Response | null | undefined>;
  readonly args?: string[];
}

export async function withViteFixtureBrowser<T>(
  options: ViteFixtureBrowserOptions,
  run: (session: FixtureBrowserSession) => Promise<T>,
): Promise<T> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), options.tempPrefix)));
  const output = join(root, "dist");
  let server: ReturnType<typeof Bun.serve> | undefined;
  let browser: Browser | undefined;
  try {
    const evidence = ensureEvidenceDir();
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "dir");
    symlinkSync(join(REPO, options.fixture), join(root, "fixture.tsx"));
    writeFileSync(
      join(root, "index.html"),
      options.html ?? '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/fixture.tsx"></script></body></html>',
    );
    await viteBuild({
      configFile: join(REPO, "vite.config.ts"),
      root,
      publicDir: false,
      logLevel: "warn",
      build: { outDir: output, emptyOutDir: true },
    });
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (options.fetch) {
          const handled = await options.fetch(request, url, output);
          if (handled) return handled;
        }
        if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
        const file = Bun.file(join(output, url.pathname === "/" ? "index.html" : url.pathname.slice(1)));
        if (!(await file.exists())) return new Response(null, { status: 404 });
        return options.headers ? new Response(file, { headers: options.headers }) : new Response(file);
      },
    });
    const openedBrowser = browser = await launchBrowser(options.args);
    const { port } = server;
    assert.ok(port, "the Vite fixture must listen on a TCP port");
    const origin = `http://127.0.0.1:${port}`;
    const openPage: FixtureBrowserSession["openPage"] = (pageOptions, fn) =>
      withBrowserPage(openedBrowser, { url: origin, ...pageOptions }, fn);
    const shot: FixtureBrowserSession["shot"] = (target, filename, shotOptions) =>
      saveEvidence(target, evidence, filename, shotOptions);
    return await run({ root, browser: openedBrowser, origin, evidence, openPage, shot });
  } finally {
    try { await browser?.close(); }
    finally {
      server?.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }
}
