/**
 * A page of the new screens open through the regional relay when that relay goes away: the PC moves to the global one, and the terminal comes
 * back there by itself, with no reload. The hosted shell, built here, and this checkout's PC meet through two Bun relays on
 * this machine that stand in for Ovis's two: the page's sockets reach them through Playwright's WebSocket routing, the PC's
 * through RelayService's `connect` seam. Everything runs on real clocks, since the wait is what it checks.
 *
 *   bun scripts/relay-two-relays-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps the screenshots there.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { startBunRelay, type BunRelay } from "../apps/relay/bun.ts";
import { paneRead, paneSendKeys, paneSendText } from "../apps/host/herdr/client.ts";
import { createServer } from "../apps/host/index.ts";
import { RelayService } from "../apps/host/relay/service.ts";
import { decodeOffer, encodeOffer } from "../packages/mux/relay-offer.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../packages/protocol/relay-regions.ts";
import { waitUntil, withBrowserPage } from "./browser-page.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { servePagesSite } from "./pages-static.ts";
import { relayBrowserSocket } from "./relay-browser-bridge.ts";

/** How long the terminal may take once its PC is online on the other relay. A reload takes about a second. */
const BACK_MS = 10_000;

await withLiveBrowser({ tempPrefix: "ovis-two-relays-", server: false }, async (live) => {
  const { root, browser } = live;
  // the hosted shell that a lane built for this run; run by itself the script builds its own
  const repo = join(import.meta.dir, ".."), laneShell = process.env["SHELL_DIR"], shellDir = laneShell || join(root, "shell");
  if (!laneShell) {
    const built = Bun.spawnSync([process.execPath, "--bun", join(repo, "node_modules/.bin/vite"), "build", "apps/web/client", "--config", "apps/web/bridge/shell.vite.config.ts", "--outDir", shellDir, "--emptyOutDir", "--bypass-lock", "--logLevel", "warn"], { cwd: repo, stdout: "inherit", stderr: "inherit" });
    if (built.exitCode !== 0) throw new Error(`the shell did not build (exit ${built.exitCode})`);
  }
  const limits = { perAddressPerMinute: 10_000, globalPerMinute: 10_000 };
  const relays = new Map<string, BunRelay>([[GLOBAL_RELAY, startBunRelay({ port: 0, limits })], [SEOUL_RELAY, startBunRelay({ port: 0, limits })]]);
  // port 1: refused at once, as a relay that is gone
  const local = (url: string): string => { const target = new URL(url); return `ws://127.0.0.1:${relays.get(target.origin)?.port ?? 1}${target.pathname}${target.search}`; };
  const site = servePagesSite(shellDir, 0);
  const origin = `http://127.0.0.1:${site.port}`;
  const stateDir = mkdtempSync(join(root, "state-"));
  const service = new RelayService({
    stateDir, relay: GLOBAL_RELAY, regionalRelays: [SEOUL_RELAY], probe: async (relay) => relay === SEOUL_RELAY ? 20 : 150,
    connect: (url) => new WebSocket(local(url)),
  });
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, relay: service, accountOpensAll: false });
  const base = `http://127.0.0.1:${app.port}`;
  const post = (path: string) => fetch(`${base}/api/relay${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
  const onlineOn = (relay: string): boolean => service.status().phase === "online" && service.status().relay === relay;
  try {
    assert.equal((await post("/start")).status, 200, "the PC's relay started");
    await waitUntil(() => onlineOn(SEOUL_RELAY), "the PC on the regional relay", 30_000);
    const offer = decodeOffer((await (await post("/offer")).json() as { url: string }).url);
    assert.ok(offer, "the PC gave an offer");
    assert.equal(offer.relay, SEOUL_RELAY);
    const workspace = await live.createWorkspace({ cwd: mkdtempSync(join(root, "files-")), label: "two-relays" });
    const pane = workspace.root_pane.pane_id;
    /** The relays that the page has a line to now. */
    const lines: string[] = [];
    /** Until then the page reaches the regional one alone: where that is slow to answer it asks the other one as well, which may have the PC too. */
    let isMoved = false;

    await withBrowserPage(browser, {
      viewport: { width: 1440, height: 900 },
      contextOptions: { deviceScaleFactor: 1 },
      timeoutMs: 30_000,
      url: encodeOffer({ ...offer, name: "Two relays PC" }, origin),
      beforeGoto: async (page, context) => {
        await context.routeWebSocket((url) => relays.has(url.origin) || url.origin === SEOUL_RELAY, (ws) => {
          const { origin } = new URL(ws.url());
          lines.push(origin);
          relayBrowserSocket(ws, () => origin === SEOUL_RELAY || isMoved ? local(ws.url()) : "ws://127.0.0.1:1/", undefined, undefined, undefined, () => { const at = lines.indexOf(origin); if (at >= 0) lines.splice(at, 1); });
        });
        await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" })));
        page.on("pageerror", (error) => console.error("page error", error.stack));
      },
    }, async ({ page }) => {
      try {
        await page.getByRole("heading", { name: "Connect this device to “Two relays PC”?" }).waitFor();
        // a press counts only once the question could be read
        await page.waitForFunction((from) => performance.now() - from > 900, await page.evaluate(() => performance.now()));
        await page.getByRole("button", { name: "Connect", exact: true }).click();
        await page.waitForURL((url) => url.pathname === `/s/${offer.server_id}/next/`);
        const terminal = page.locator("section.terminal .pane-canvas").first(), at = `${origin}/s/${offer.server_id}/next/#/pc/${offer.server_id}/pane/${encodeURIComponent(pane)}/terminal`;
        await page.goto(at);
        // the next open signs in: its session is one the PC holds for a resume, as almost every open page's is
        await page.reload();
        await terminal.waitFor();
        const text = async (): Promise<string> => (await terminal.textContent() ?? "").replaceAll("\u00a0", " ");
        const shows = (line: string) => async (): Promise<boolean> => (await text()).includes(`${line}-23`);
        // only what a shell has made of it has the sum
        const type = async (line: string): Promise<void> => {
          await terminal.click();
          await page.keyboard.type(`echo ${line}-$((20+3))`);
          await page.keyboard.press("Enter");
        };
        await waitUntil(async () => (await text()).trim() !== "", "the terminal's prompt", 30_000);
        await type("through-the-regional-relay");
        await waitUntil(shows("through-the-regional-relay"), "what was typed through the regional relay", 30_000);
        await waitUntil(() => String(lines) === SEOUL_RELAY, "the page has a line to the regional relay and no other", 10_000);
        await page.evaluate(() => { document.documentElement.dataset["samePage"] = "yes"; });

        const regional = relays.get(SEOUL_RELAY)!;
        relays.delete(SEOUL_RELAY);
        isMoved = true;
        await regional.stop();
        await waitUntil(() => onlineOn(GLOBAL_RELAY), "the PC on the global relay", 30_000);
        const pcBack = performance.now();
        // the PC prints something: it reaches the page once its terminal is live again
        await paneSendText(pane, "echo from-the-pc-$((20+3))");
        await paneSendKeys(pane, ["Enter"]);
        await waitUntil(shows("from-the-pc"), `the terminal back within ${BACK_MS / 1000} s of its PC`, BACK_MS);
        console.log(`the terminal was back ${Math.round(performance.now() - pcBack)} ms after its PC was online on the global relay`);
        await type("through-the-global-relay");
        await waitUntil(shows("through-the-global-relay"), "what was typed through the global relay", 30_000);
        assert.match((await paneRead({ paneId: pane })).text, /^through-the-global-relay-23\s*$/m, "herdr's own pane printed it");
        assert.equal(await page.evaluate(() => document.documentElement.dataset["samePage"]), "yes", "the page never reloaded");
        await live.shot(page, "two-relays-back.png");
      } catch (error) {
        await live.shot(page, "two-relays-failure.png").catch(() => undefined);
        throw error;
      }
    });
  } finally {
    await site.stop(true);
    await service.shutdown();
    await app.stop();
    await Promise.all([...relays.values()].map((relay) => relay.stop()));
  }
});
console.log("PASS relay two relays");
