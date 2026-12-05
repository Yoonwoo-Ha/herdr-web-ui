import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, BrowserContextOptions } from "playwright-core";
import { appContext } from "./app-context.ts";
import { ensureEvidenceDir, withBrowser, withBrowserPage, type BrowserPageOptions, type BrowserPageSession } from "./browser-page.ts";
import { buildDemoApp } from "./demo-build.ts";
import { DEMO_PREFIX, serveDemo } from "./demo-server.ts";

export interface DemoBrowserOptions {
  /** Temporary directory prefix under `os.tmpdir()`. */
  readonly tempPrefix: string;
  /** URL path prefix served by `serveDemo` (default: `DEMO_PREFIX`). */
  readonly prefix?: string;
  /**
   * The script's own server of the built app in `app`, for what `serveDemo` does not do (a header, a path beside the
   * app, an API stand-in). It serves the app under `prefix`, which then only names where `baseUrl` points.
   */
  readonly serve?: (app: string) => ReturnType<typeof Bun.serve>;
  /** Optional HTML/script snippet injected directly before `./demo-transport.js`. */
  readonly beforeTransport?: string;
  /** Optional HTML/script snippet injected directly after `./demo-transport.js`, before the app's own module. */
  readonly afterTransport?: string;
  /** Chromium launch args (default: `["--no-sandbox"]`). */
  readonly args?: string[];
  /** Playwright's own launch args to leave out, such as `--hide-scrollbars` (default: none). */
  readonly ignoreDefaultArgs?: string[];
}

export interface DemoBrowserSession {
  readonly app: string;
  readonly browser: Browser;
  /** A context from the shared factory (`appContext` in scripts/app-context.ts): no service worker, English; `overrides` win. */
  readonly newContext: (overrides?: BrowserContextOptions) => Promise<BrowserContext>;
  readonly origin: string;
  readonly baseUrl: string;
  readonly port: number;
  readonly evidence: string | null;
  openPage<T>(options: BrowserPageOptions, run: (session: BrowserPageSession) => Promise<T>): Promise<T>;
}

export function demoIndexWithTransport(html: string, { beforeTransport = "", afterTransport = "" }: Pick<DemoBrowserOptions, "beforeTransport" | "afterTransport">): string {
  assert.match(html, /<script type="module"/);
  return html.replace(/<script type="module"/, () => `${beforeTransport}<script src="./demo-transport.js"></script>${afterTransport}\n    <script type="module"`);
}

/**
 * Builds the disposable demo app, injects `./demo-transport.js`, serves it over loopback via
 * `serveDemo` (or the script's own `serve`), launches headless Chromium with `chromePath()`, and tears everything down in
 * `finally` (browser, server, temp dir). Creates `UI_EVIDENCE_DIR` when non-empty. A script opens its
 * contexts with the session's `newContext`, so every demo script starts from the same one.
 */
export async function withDemoBrowser<T>(
  options: DemoBrowserOptions,
  run: (session: DemoBrowserSession) => Promise<T>,
): Promise<T> {
  const { tempPrefix, prefix = DEMO_PREFIX, beforeTransport = "", afterTransport = "", args, ignoreDefaultArgs, serve = (dir: string) => serveDemo(dir, { prefix }) } = options;
  const app = mkdtempSync(join(tmpdir(), tempPrefix));
  try {
    await buildDemoApp(app);
    const index = join(app, "index.html");
    writeFileSync(index, demoIndexWithTransport(readFileSync(index, "utf8"), { beforeTransport, afterTransport }));
    const server = serve(app);
    try {
      const evidence = ensureEvidenceDir();
      const port = server.port;
      assert.ok(port, "the demo must listen on a TCP port");
      return await withBrowser(args, (browser) => {
        const origin = `http://127.0.0.1:${port}`;
        const baseUrl = `${origin}${prefix}`;
        return run({
          app, browser, newContext: (overrides) => appContext(browser, overrides), origin, baseUrl, port, evidence,
          openPage: (pageOptions, fn) => withBrowserPage(browser, { url: baseUrl, ...pageOptions }, fn),
        });
      }, ignoreDefaultArgs);
    } finally {
      server.stop(true);
    }
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

/**
 * the demo's server telling this page it runs a browser of its own (server/core/socket.ts), where the page asked for it;
 * "control" also lets this connection take its agents' tabs
 */
export function serverBrowserFeature(): void {
  const said = localStorage.getItem("ovis:test-server-browser");
  if (said !== "1" && said !== "download" && said !== "control") return;
  let features = said === "download" ? ["server-browser-download"] : said === "control" ? ["server-browser", "browser-control"] : ["server-browser"];
  const Demo = window.WebSocket;
  const Told = function (url: string | URL, protocols?: string | string[]) {
    const socket = new Demo(url, protocols) as WebSocket & { push(frame: Record<string, unknown>): void };
    const push = socket.push.bind(socket);
    let listed: { features: string[]; lifetime: unknown } | null = null;
    socket.push = (frame) => {
      if ((frame.type !== "features" && frame.type !== "snapshot") || !Array.isArray(frame.features)) return push(frame);
      listed = { features: frame.features as string[], lifetime: frame.type === "snapshot" ? (frame.snapshot as { herdr_lifetime?: unknown }).herdr_lifetime : frame.herdr_lifetime };
      push({ ...frame, features: [...listed.features, ...features] });
    };
    // the PC lists its features anew, as a server does once Chrome for Testing is in (server/core/socket.ts featuresChanged)
    (window as unknown as { ovisTestServerBrowser: (next: string) => void }).ovisTestServerBrowser = (next) => {
      features = [next];
      if (listed !== null) push({ type: "features", features: [...listed.features, ...features], herdr_lifetime: listed.lifetime, server_time: Date.now() });
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"] as const) Object.defineProperty(Told, name, { value: Demo[name] });
  window.WebSocket = Told as unknown as typeof WebSocket;
}
