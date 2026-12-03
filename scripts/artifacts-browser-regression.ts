/** Isolated real-component geometry regression: no herdr or user state. */
import assert from "node:assert/strict";
import { withBunFixtureBrowser } from "./fixture-browser-harness.ts";

await withBunFixtureBrowser({
  tempPrefix: "ovis-artifacts-",
  entry: "scripts/artifacts-fixture.tsx",
  html: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/artifacts-fixture.css"></head><body><div id="root"></div><script type="module" src="/artifacts-fixture.js"></script></body></html>',
  fetch(_request, { pathname }) {
    if (pathname !== "/api/pane/artifacts") return null;
    return Response.json({ artifacts: Array.from({ length: 40 }, (_, index) => ({
      url: `https://claude.ai/artifact/fixture-${index}`, title: `Published page ${index + 1}`, at: null,
    })) });
  },
}, async ({ openPage, shot }) => {
  for (const width of [390, 1440]) for (const theme of ["light", "dark"] as const) {
    await openPage({
      width, height: 500, phone: width === 390, theme, language: "en",
      storage: { "ovis:composer-artifacts": "true" },
      contextOptions: { reducedMotion: "reduce" },
      timeoutMs: 10_000,
    }, async ({ page }) => {
      await page.locator(".bg-tasks-toggle").click();
      const menu = page.locator(".bg-tasks-menu");
      await menu.waitFor({ state: "visible" });
      const bounds = await menu.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const frame = document.querySelector("main")?.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, frameTop: frame?.top ?? 0, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, viewportWidth: innerWidth, viewportHeight: innerHeight };
      });
      console.log(`${width} ${theme}: ${JSON.stringify(bounds)}`);
      await shot(page, `artifacts-${width}-${theme}.png`);
      assert.ok(bounds.top >= bounds.frameTop && bounds.bottom <= bounds.viewportHeight && bounds.left >= 0 && bounds.right <= bounds.viewportWidth, `menu outside pane: ${JSON.stringify(bounds)}`);
      assert.ok(bounds.scrollHeight > bounds.clientHeight, "long list scrolls inside the menu");
      await menu.evaluate((node) => { node.scrollTop = node.scrollHeight; });
      assert.ok(await menu.locator("a").last().isVisible());
      await shot(page, `artifacts-${width}-${theme}-end.png`);
      await page.keyboard.press("Escape");
      assert.equal(await menu.count(), 0);
    });
  }
  console.log("PASS artifacts menu: phone/desktop, light/dark, scrolling and Escape");
});
