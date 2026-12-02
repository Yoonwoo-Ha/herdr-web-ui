import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { unitHerdrOnly } from "../../scripts/test-herdr.ts";
import { BROWSER_TOKENS_DIR } from "../../shared/browser-tools.ts";
import { relayConnection, relayDevice, relayFixture } from "../relay/test-helpers.ts";
import { chromeProgram } from "./chrome.ts";
import { RELAY } from "./live.ts";

/**
 * What watching a tab of the server's own browser costs the relay. The relay's Durable Object wakes once for each
 * message it carries, either way (relay/worker.ts `webSocketMessage`), so the messages of both directions over the
 * encrypted session are its wakes: a minute of watching through the relay stays within the cost the design allows
 * (about 3 s of Durable Object time at some 10 ms a wake), with every picture within RELAY's size.
 */
afterAll(unitHerdrOnly());
const program = chromeProgram(process.platform, process.env);
/**
 * wakes a minute of watching may cost: 2 pictures a second, each with the transport's own receipts and credit both
 * ways (about 4.5 wakes a picture, some 5 s of Durable Object time a minute; a viewer's ack per picture made it 7.7)
 */
const WAKES_A_MINUTE = 700;

describe.skipIf(program === null)("watching a server browser's tab through the relay", () => {
  it("wakes the relay's Durable Object at most a few hundred times a minute, with each picture under the relay's size", async () => {
    const f = relayFixture();
    // a page full of text, headings and color, as an agent reads: at 960 px it is over the relay's size at any quality
    const words = "The quick brown fox jumps over the lazy dog while the agent reads a long article about browsers, relays and pictures. ".repeat(60);
    const article = Array.from({ length: 12 }, (_, i) => `<h2>Section ${i}</h2><p>${words.slice(i * 50, i * 50 + 900)}</p><div style="height:40px;background:hsl(${i * 30},70%,60%)"></div>`).join("");
    const site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(`<!doctype html><title>Live</title><body style="font:15px system-ui;margin:24px"><p id="n"></p>${article}`, { headers: { "content-type": "text/html" } }) });
    const { preferences, serverBrowser } = f.app.context.services;
    let agent: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
    try {
      preferences.set({ settings: { ...preferences.get().settings, builtInBrowser: true } });
      // the endpoint opens once the setting is heard (server/index.ts followBrowserSetting)
      const deadline = Date.now() + 10_000;
      while (serverBrowser?.door.address == null && Date.now() < deadline) await Bun.sleep(20);
      const key = `claude-${"d".repeat(32)}`, token = "D".repeat(43);
      mkdirSync(join(f.stateDir, BROWSER_TOKENS_DIR), { recursive: true, mode: 0o700 });
      writeFileSync(join(f.stateDir, BROWSER_TOKENS_DIR, `${key}.token`), token, { mode: 0o600 });
      writeFileSync(join(f.stateDir, BROWSER_TOKENS_DIR, `${key}.pane`), "p1", { mode: 0o600 });
      agent = await chromium.connectOverCDP(`http://127.0.0.1:${serverBrowser!.door.address}/${token}`, { timeout: 30_000 });
      const page = await agent.contexts()[0]!.newPage();
      await page.goto(`http://a.localhost:${site.port}/`);
      // a page that keeps changing as fast as a busy one would, so the browser always has a picture to send
      await page.evaluate(() => { let n = 0; setInterval(() => { document.getElementById("n")!.textContent = String(n++); }, 30); });
      const id = (await serverBrowser!.tabs())[0]!.id;

      const device = await relayDevice(f, "watch");
      const link = await relayConnection(f, { websocket: f.app.context.services.core.socketHandlers });
      let up = 0;
      link.transformClientFrame = (bytes) => { up += 1; return bytes; };
      await link.auth(device);
      await link.flush();
      const downBefore = link.frames.length, upBefore = up;

      const sizes: number[] = [];
      const enough = Promise.withResolvers<void>();
      const stream = link.mux.openWs({ target: `/api/browser/live?tab=${id}`, headers: [], protocols: [] });
      stream.onMessage = (message) => {
        // the watch ending (e.g. "large": no picture fits the relay's size) fails at once, not after the wait below
        if (typeof message === "string") {
          const said = JSON.parse(message) as { type: string; reason?: string };
          if (said.type === "ended") enough.reject(new Error(`the watch ended: ${said.reason}`));
          return;
        }
        sizes.push(message.byteLength);
        if (sizes.length === 10) enough.resolve();
      };
      const started = performance.now();
      const timer = setTimeout(() => enough.reject(new Error(`${sizes.length} pictures in time`)), 60_000);
      try {
        await enough.promise;
      } finally {
        clearTimeout(timer);
      }
      const seconds = (performance.now() - started) / 1000;
      const wakes = link.frames.length - downBefore + up - upBefore;
      const perMinute = wakes / seconds * 60;
      console.log(`relay live watch: ${sizes.length} pictures in ${seconds.toFixed(1)} s, ${wakes} Durable Object wakes (${perMinute.toFixed(0)} a minute), pictures ${Math.min(...sizes)}-${Math.max(...sizes)} bytes`);
      // ten pictures at two a second take at least four and a half seconds
      expect(seconds).toBeGreaterThanOrEqual((sizes.length - 1) / RELAY.fps - 0.1);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(RELAY.maxFrameBytes);
      expect(perMinute).toBeLessThanOrEqual(WAKES_A_MINUTE);
      stream.close(1000, "done");
    } finally {
      await agent?.close();
      serverBrowser?.stop(false);
      site.stop(true);
      f.close();
      rmSync(f.stateDir, { recursive: true, force: true });
    }
  }, 90_000);
});
