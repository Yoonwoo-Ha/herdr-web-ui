import assert from "node:assert/strict";
import { join } from "node:path";
import { withDemoBrowser } from "./demo-browser.ts";

const failures: string[] = [];
await withDemoBrowser({ tempPrefix: "ovis-diff-review-" }, async ({ baseUrl, newContext, evidence }) => {
  for (const width of [390, 1440]) for (const colorScheme of ["light", "dark"] as const) {
    const phone = width === 390;
    const scene = `${width}-${colorScheme}`;
    const context = await newContext({
      viewport: { width, height: phone ? 844 : 900 },
      deviceScaleFactor: phone ? 3 : 2,
      colorScheme,
      isMobile: phone,
      hasTouch: phone,
      reducedMotion: "reduce",
    });
    try {
      await context.addInitScript(() => localStorage.setItem("ovis:file-open", JSON.stringify("popup")));
      const page = await context.newPage();
      await page.goto(`${baseUrl}?pane=w1H%3Ap1&view=chat`);
      if (phone) {
        await page.locator(".header-more-button").tap();
        await page.getByRole("dialog", { name: "More", exact: true }).getByRole("button", { name: "Browse files", exact: true }).tap();
      } else await page.locator(".header-files-button").click();
      await page.getByRole("button", { name: "Changes", exact: true }).click();
      const row = page.getByRole("button").filter({ hasText: "src/money.ts" });
      const checkbox = page.getByRole("checkbox", { name: "Mark money.ts viewed", exact: true });
      await checkbox.click();
      await page.getByRole("checkbox", { name: "Mark money.ts unviewed", exact: true }).waitFor();
      await page.getByRole("button", { name: "Hide test files", exact: true }).click();
      const show = page.getByRole("button", { name: "Show", exact: true });
      await show.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const hidden = await page.locator(".repo-changes-hidden-tests > span").textContent();
      const hit = await show.boundingBox();
      const contrast = await row.evaluate((button) => {
        const rgb = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
        const lum = (channels: number[]) => channels.slice(0, 3)
          .map((byte) => byte / 255)
          .map((ch) => ch <= 0.04045 ? ch / 12.92 : ((ch + 0.055) / 1.055) ** 2.4)
          .reduce((total, ch, i) => total + ch * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);
        let back = [255, 255, 255];
        for (let node: Element | null = button; node !== null; node = node.parentElement) {
          const bg = rgb(getComputedStyle(node).backgroundColor);
          if (bg.length >= 3 && (bg[3] ?? 1) === 1) { back = bg; break; }
        }
        return [...button.querySelectorAll(".repo-change-path, .repo-change-added, .repo-change-deleted")].map((el) => {
          const ink = rgb(getComputedStyle(el).color);
          let alpha = ink[3] ?? 1;
          for (let node: Element | null = el; node !== null; node = node.parentElement) alpha *= Number(getComputedStyle(node).opacity);
          const a = lum(back.map((channel, i) => channel + ((ink[i] ?? channel) - channel) * alpha));
          const b = lum(back);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
      });
      if (evidence !== null) await page.screenshot({ path: join(evidence, `changes-${scene}.png`) });
      if (hidden !== "1 test file hidden") failures.push(`${scene}: singular count is ${JSON.stringify(hidden)}`);
      if (phone && (hit === null || hit.height < 44 || hit.width < 44)) failures.push(`${scene}: Show is ${hit?.width}×${hit?.height}, expected at least 44×44`);
      if (contrast.length !== 3 || contrast.some((ratio) => ratio < 4.5)) failures.push(`${scene}: viewed path/change-count contrast ${contrast.map((n) => n.toFixed(2)).join(", ")} < 4.5`);

      await (phone ? show.tap() : show.click());
      await page.getByRole("button").filter({ hasText: "src/money.test.ts" }).waitFor();
      await row.click();
      const diff = page.getByRole("dialog", { name: "Changes to money.ts", exact: true });
      const viewed = diff.getByRole("checkbox", { name: "Mark money.ts unviewed", exact: true });
      await viewed.waitFor();
      const actions = await diff.locator(".repo-diff-actions").evaluate((bar) => bar.scrollWidth - bar.clientWidth);
      const copy = await diff.getByRole("button", { name: "Copy patch", exact: true }).boundingBox();
      if (actions > 1 || !copy || copy.x + copy.width > width) failures.push(`${scene}: ${actions}px of horizontal action overflow; Copy patch ends at ${copy ? copy.x + copy.width : "missing"}`);
      if (evidence !== null) await page.screenshot({ path: join(evidence, `diff-${scene}.png`) });
      await viewed.click();
      await diff.getByRole("checkbox", { name: "Mark money.ts viewed", exact: true }).waitFor();
      await diff.getByRole("button", { name: "Close diff", exact: true }).click();
      await checkbox.waitFor();
      console.log(`${scene}: hidden=${hidden}; Show ${hit?.width}×${hit?.height}; contrasts ${contrast.map((n) => n.toFixed(2)).join("/")}; toolbar overflow=${actions}px`);
    } finally {
      await context.close();
    }
  }
});
assert.deepEqual(failures, [], "diff review stays legible and all actions remain accessible");
