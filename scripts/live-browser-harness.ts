import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Locator, Page, PageScreenshotOptions } from "playwright-core";
import { createServer } from "../server/index.ts";
import { workspaceClose, workspaceCreate } from "../server/herdr/client.ts";
import { UsageService } from "../server/usage.ts";
import { ensureEvidenceDir, launchBrowser, saveEvidence, withBrowserPage, type BrowserPageOptions, type BrowserPageSession } from "./browser-page.ts";

export type LiveServerOptions = Omit<NonNullable<Parameters<typeof createServer>[0]>, "port"> & { stateDir?: string };

export interface LiveBrowserOptions {
  readonly tempPrefix: string;
  /** Verify isolated herdr test socket via scripts/test-herdr.ts before starting (default: true). */
  readonly isolatedHerdr?: boolean;
  /** Server options override, factory receiving `root`, or `false` to skip starting a default server. */
  readonly server?: false | LiveServerOptions | ((root: string) => LiveServerOptions);
  readonly args?: string[];
  readonly cleanupLabel?: string;
}

export interface LiveBrowserSession {
  readonly root: string;
  readonly browser: Browser;
  readonly server: ReturnType<typeof createServer> | undefined;
  readonly origin: string;
  readonly evidence: string | null;
  createWorkspace(options: Parameters<typeof workspaceCreate>[0]): ReturnType<typeof workspaceCreate>;
  openPage<T>(options: BrowserPageOptions, run: (session: BrowserPageSession) => Promise<T>): Promise<T>;
  shot(target: Page | Locator, filename: string, options?: Omit<PageScreenshotOptions, "path">): Promise<void>;
}

/**
 * Starts an isolated Ovis server + Chromium session backed by the isolated test herdr session,
 * tracks workspaces created via `createWorkspace`, and tears down browser,
 * server, workspaces, and temp directory in `finally`.
 */
export async function withLiveBrowser<T>(
  options: LiveBrowserOptions,
  run: (session: LiveBrowserSession) => Promise<T>,
): Promise<T> {
  const { tempPrefix, isolatedHerdr = true, args = ["--no-sandbox"], cleanupLabel } = options;
  if (isolatedHerdr) {
    assert.notEqual(process.env["HERDR_TEST_LIVE"], "1", "Live-session mode is forbidden");
    assert.notEqual(process.env["HERDR_TEST_MODE"], "unit", "This regression requires isolated herdr");
    process.env["HERDR_TEST_SESSION"] ||= "ovis-test";
    const { testSocketPath } = await import("./test-herdr.ts");
    assert.equal(process.env["HERDR_SOCKET"], testSocketPath(), "test-herdr must select its isolated socket");
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), tempPrefix)));
  const ownedWorkspaces: string[] = [];
  let server: ReturnType<typeof createServer> | undefined;
  let browser: Browser | undefined;
  const createWorkspace: LiveBrowserSession["createWorkspace"] = async (opts) => {
    const created = await workspaceCreate(opts);
    ownedWorkspaces.push(created.workspace.workspace_id);
    return created;
  };
  let failed = false;
  try {
    const evidence = ensureEvidenceDir();
    if (options.server !== false) {
      const extra = typeof options.server === "function" ? options.server(root) : (options.server ?? {});
      server = createServer({
        hostname: "127.0.0.1",
        token: "",
        tailscaleOwner: null,
        usage: new UsageService(undefined, []),
        ...extra,
        port: 0,
        stateDir: extra.stateDir ?? join(root, "state"),
      });
    }
    const openedBrowser = browser = await launchBrowser(args);
    const origin = server ? `http://127.0.0.1:${server.port}` : "";
    const openPage: LiveBrowserSession["openPage"] = (pageOptions, fn) =>
      withBrowserPage(openedBrowser, { ...(origin ? { url: origin } : {}), ...pageOptions }, fn);
    const shot: LiveBrowserSession["shot"] = (target, filename, shotOptions) =>
      saveEvidence(target, evidence, filename, shotOptions);
    return await run({ root, browser: openedBrowser, server, origin, evidence, createWorkspace, openPage, shot });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    try { await browser?.close(); } catch (error) { cleanupErrors.push(error); }
    try { await server?.stop(); } catch (error) { cleanupErrors.push(error); }
    for (const workspaceId of ownedWorkspaces.splice(0).reverse()) {
      try { await workspaceClose(workspaceId); } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== "workspace_not_found") cleanupErrors.push(error);
      }
    }
    try { rmSync(root, { recursive: true, force: true }); } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length > 0) {
      const aggregate = new AggregateError(cleanupErrors, `${cleanupLabel ?? tempPrefix} cleanup failed`);
      if (failed) console.error(aggregate);
      else throw aggregate;
    }
  }
}
