import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { createServer } from "../apps/host/index.ts";
import { FIRST_LOAD_TIMEOUT_MS, gotoFirstLoad, waitForFirstLoad, withBrowserPage } from "./browser-page.ts";
import { ensureBuiltClient, runClientDir } from "./built-client.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";

/**
 * The line that says this server can be reached from the network with no token and nothing
 * paired (#698). It is drawn from `lan_exposure` on `/api/health`, which the server sends only
 * to a request that got in — so the check drives the real server, with a real herdr behind it,
 * rather than a canned answer, and asks two questions:
 *
 *   1. does it appear, name the address, and carry the danger tint, on a server bound past
 *      this PC with no token and nothing paired?
 *   2. does it stay away on the same empty configuration bound to loopback, which is
 *      unreachable from the network however it is addressed?
 */
const NOTICE = '[data-testid="lan-exposure-notice"]';

type Found = {
  visible: boolean;
  text: string | null;
  tint: { actual: string; danger: string } | null;
  settings: string | null;
};

async function notice(page: Page): Promise<Found> {
  const locator = page.locator(NOTICE);
  await locator.waitFor({ state: "attached", timeout: 5000 }).catch(() => undefined);
  const visible = await locator.isVisible().catch(() => false);
  if (!visible) return { visible, text: null, tint: null, settings: null };
  const text = (await locator.innerText()).replace(/\s+/g, " ").trim();
  const tint = await locator.evaluate((node) => {
    const probe = document.createElement("div");
    probe.style.background = "var(--danger-tint)";
    document.body.append(probe);
    const danger = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { actual: getComputedStyle(node).backgroundColor, danger };
  });
  await locator.locator("button").click();
  const title = page.locator(".settings-dialog .modal-title");
  await title.waitFor({ timeout: 5000 });
  return { visible, text, tint, settings: (await title.innerText()).trim() };
}

async function read(browser: Browser, root: string, hostname: string): Promise<Found> {
  const stateDir = join(root, hostname === "0.0.0.0" ? "exposed" : "loopback");
  mkdirSync(stateDir, { recursive: true });
  // no token and nothing paired in both cases: the only difference is where it is reachable.
  // The token is pinned empty so a OVIS_TOKEN in the runner's environment cannot gate it.
  const server = createServer({ distDir: runClientDir(), port: 0, hostname, stateDir, token: "" });
  try {
    return await withBrowserPage(browser, {
      viewport: { width: 900, height: 700 },
      checkErrors: "the page raised no error",
    }, async ({ page }) => {
      // the absent case must not pass on a page that never asked: wait for the health answer the
      // notice is drawn from, and for the session to be live, before looking
      const health = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/health" && response.status() === 200, { timeout: FIRST_LOAD_TIMEOUT_MS });
      await gotoFirstLoad(page, `http://127.0.0.1:${server.port}`, { waitUntil: "load" });
      await health;
      await waitForFirstLoad(page);
      return notice(page);
    });
  } finally {
    await server.stop();
  }
}

await ensureBuiltClient("lan-exposure-notice-regression");

await withLiveBrowser({ tempPrefix: "herdr-lan-", server: false }, async ({ browser, root }) => {
  const exposed = await read(browser, root, "0.0.0.0");
  console.log(`exposed   : ${JSON.stringify(exposed)}`);
  assert.ok(exposed.visible, "the notice appears on a server reachable from the network");
  assert.ok(exposed.text?.includes("0.0.0.0"), "the notice names the address it is reachable at");
  assert.notEqual(exposed.tint?.actual, "rgba(0, 0, 0, 0)", "the notice carries a background of its own");
  assert.equal(exposed.tint?.actual, exposed.tint?.danger, "the notice's background is the danger tint");
  assert.equal(exposed.settings, "PCs & devices", "the notice's button opens Settings on the devices page");
  console.log("PASS the open-to-the-network notice appears, names the address and opens PCs & devices");

  const loopback = await read(browser, root, "127.0.0.1");
  console.log(`loopback  : ${JSON.stringify(loopback)}`);
  assert.ok(!loopback.visible, "the same empty configuration on a loopback bind shows no notice");
  console.log("PASS a loopback bind with no token and nothing paired shows no notice");
});
