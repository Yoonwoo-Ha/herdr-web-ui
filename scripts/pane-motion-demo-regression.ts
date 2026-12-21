/** Exercise the app's split shortcut and close button against the demo, including a split during a split. */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";
import { installGhosttyFixture } from "./ghostty-demo-fixture.ts";

const frames = ".pane-frame[data-layout-pane]:not(.is-hidden)";

// Sample the same point even on a busy software GPU. Resume the animation for the final layout.
async function pauseNext(page: Page): Promise<void> {
  await page.evaluate(() => {
    const root = document.querySelector(".pane-canvas")!;
    const observer = new MutationObserver(() => {
      if (!root.hasAttribute("data-pane-motion")) return;
      observer.disconnect();
      for (const item of root.getAnimations({ subtree: true })) {
        if (item.constructor !== Animation) continue;
        item.pause();
        item.currentTime = 40;
      }
    });
    observer.observe(root, { attributes: true, attributeFilter: ["data-pane-motion"] });
  });
}

async function resume(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const item of document.querySelector(".pane-canvas")!.getAnimations({ subtree: true })) {
      if (item.constructor === Animation && item.playState === "paused") item.play();
    }
  });
  await page.locator("[data-pane-motion]").waitFor({ state: "detached" });
}

await withDemoBrowser({
  tempPrefix: "ovis-pane-motion-", args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
  afterTransport: `<script>(${installGhosttyFixture.toString()})()</script>`,
}, async (demo) => {
  for (const renderer of ["dom", "webgl2"]) {
    await demo.openPage({
      url: `${demo.baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=core&renderer=${renderer}`,
      settings: { language: "en", defaultView: "terminal", alertsOn: false, shortcutOverrides: { "split-right": "ctrl+alt+l", "split-down": "ctrl+alt+j" } },
      width: 1440, height: 840, timeoutMs: 8000, checkErrors: renderer,
    }, async ({ page }) => {
      const tiles = page.locator(frames);
      const moving = page.locator("[data-pane-motion]");
      await page.locator(`.pane-terminal[data-renderer-kind="${renderer}"] .ghostty-row`, { hasText: "BEFORE-LOAD" }).first().waitFor();
      const grid = tiles.first().locator(".ghostty-layer");
      const start = (await tiles.first().boundingBox())!;
      const cols = (await grid.boundingBox())!.width;
      await page.evaluate(() => { window.ghosttyFixture.sizes.length = 0; });
      await pauseNext(page);
      await page.keyboard.press("Control+Alt+l");
      await moving.waitFor();
      const left = (await tiles.first().boundingBox())!, right = (await tiles.nth(1).boundingBox())!;
      assert.ok(left.width > start.width / 2 && left.width < start.width, `split in progress: ${JSON.stringify({ start, left, right })}`);
      assert.ok(Math.abs(left.x + left.width - right.x) <= 2, "the two edges travel together");
      assert.equal((await grid.boundingBox())!.width, cols, "the original grid keeps its cells");
      if (renderer === "webgl2") {
        // Move the new pane again without printing. Its blue cells on the shared backdrop must
        // travel to the same new origin as the DOM, even when its terminal box stayed the same size.
        const next = tiles.nth(1);
        await next.locator(".ghostty-row", { hasText: "BEFORE-LOAD" }).first().waitFor();
        await page.evaluate(() => window.ghosttyFixture.print("\x1b[H\x1b[48;2;0;0;255m   \x1b[0m BLUE"));
        await next.locator(".ghostty-row", { hasText: "BLUE" }).first().waitFor();
        const pixel = await next.evaluate(async (frame) => {
          for (const item of frame.closest(".pane-canvas")!.getAnimations({ subtree: true })) {
            if (item.constructor === Animation && item.playState === "paused") item.currentTime = 70;
          }
          await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          const canvas = document.querySelector<HTMLCanvasElement>("canvas.ghostty-backdrop")!;
          const gl = canvas.getContext("webgl2")!;
          const box = canvas.getBoundingClientRect();
          const grid = frame.querySelector(".ghostty-layer")!.getBoundingClientRect();
          const color = new Uint8Array(4);
          gl.readPixels(Math.round(grid.left - box.left + 10), Math.round(box.bottom - grid.top - 8), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, color);
          return [...color];
        });
        assert.deepEqual(pixel, [0, 0, 255, 255], "WebGL follows the pane while it is opening");
      }
      await pauseNext(page);
      await page.keyboard.press("Control+Alt+j");
      await tiles.nth(2).waitFor();
      const nested = (await tiles.first().boundingBox())!;
      assert.ok(nested.width < left.width && nested.width > start.width / 2, "the next split continues from the moving box");
      assert.ok(nested.height < left.height && nested.height > left.height / 2, "the second split opens below");
      const changes = () => page.evaluate((id) => window.ghosttyFixture.sizes.filter((frame) => frame.pane_id === id), panes.shell);
      assert.deepEqual(await changes(), [], "no intermediate grid reached the PTY");
      await resume(page);
      await page.waitForFunction((id) => window.ghosttyFixture.sizes.some((frame) => frame.pane_id === id), panes.shell);
      assert.deepEqual((await changes()).map((frame) => frame.type), ["resize"], "the surviving pane refits once");
      const top = (await grid.boundingBox())!.y;
      await pauseNext(page);
      await tiles.nth(2).locator(".pane-frame-close").click();
      await moving.waitFor();
      const growing = (await tiles.first().boundingBox())!;
      assert.ok(growing.height > start.height / 2 && growing.height < start.height, "the neighbor fills the closed pane");
      assert.ok(Math.abs((await grid.boundingBox())!.y - top) < 12, "the old grid stays at the top as its frame grows");
      await resume(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await tiles.last().locator(".pane-frame-close").click();
      await tiles.nth(1).waitFor({ state: "detached" });
      assert.equal(await moving.count(), 0);
      assert.deepEqual(await tiles.first().boundingBox(), start, "reduced motion lands immediately");
      console.log(`PASS ${renderer}: consecutive splits, one PTY resize, close and reduced motion`);
    });
  }
});
