import assert from "node:assert/strict";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";
import { openSettingsPage, pressInSettings, sheetRisen } from "./settings-page.ts";

async function popoverMeterLayout(row: Locator): Promise<boolean> {
  return row.evaluate((node) => {
    const label = node.querySelector(".usage-row-label")?.getBoundingClientRect();
    const reset = node.querySelector(".usage-row-reset")?.getBoundingClientRect();
    const value = node.querySelector(".usage-row-value")?.getBoundingClientRect();
    const bar = node.querySelector(".usage-bar")?.getBoundingClientRect();
    return Boolean(label && reset && value && bar
      && reset.left >= label.right - 0.5
      && value.left >= reset.right - 0.5
      && bar.top >= Math.max(label.bottom, reset.bottom, value.bottom) - 0.5);
  });
}

// Measure the rendered text, not the grid tracks: a label can occupy a two-line box and
// its caption must still sit below the bar, not steal room from that label.
async function meterLayout(row: Locator): Promise<boolean> {
  return row.evaluate((node) => {
    const label = node.querySelector(".usage-row-label")?.getBoundingClientRect();
    const value = node.querySelector(".usage-row-value")?.getBoundingClientRect();
    const bar = node.querySelector(".usage-bar")?.getBoundingClientRect();
    const reset = node.querySelector(".usage-row-reset")?.getBoundingClientRect();
    return Boolean(label && value && bar && reset
      && value.left >= label.right && bar.top >= Math.max(value.bottom, label.bottom)
      && reset.top >= bar.bottom && Math.abs(reset.left - bar.left) < 0.5);
  });
}

await withDemoBrowser({ tempPrefix: "ovis-alignment-", prefix: "/" }, async ({ baseUrl, evidence, newContext }) => {
  const failures: string[] = [];
  const repetitions = Number(process.env.UI_ALIGNMENT_REPEAT ?? 1);
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.5;
  for (let run = 1; run <= repetitions; run++) {
    for (const width of [390, 1440]) for (const theme of ["dark", "light"] as const) {
      const phone = width === 390;
      const label = `${width}-${theme}`;
      const check = (ok: boolean, name: string): void => {
        if (!ok) failures.push(`${label}: ${name}`);
      };
      const context = await newContext({
        viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
        deviceScaleFactor: phone ? 3 : 2, colorScheme: theme, reducedMotion: "reduce",
      });
      try {
        await context.addInitScript((theme) => {
          localStorage.setItem("ovis:file-open", JSON.stringify("popup"));
          localStorage.setItem("ovis:settings", JSON.stringify({
            language: "en", theme, showUsage: true, usageCount: "left", sidebarRows: "two", statusIndicators: "dots",
          }));
        }, theme);
        const page = await context.newPage();
        const shot = async (name: string): Promise<void> => {
          if (evidence && run === 1) await page.screenshot({ path: join(evidence, `${name}-${label}.png`), animations: "disabled" });
        };
        await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.api)}`);
        if (phone) {
          await page.getByRole("button", { name: "Open workspace list", exact: true }).click();
          await sheetRisen(page, "#workspace-drawer.is-open");
        }
        const agentToggle = page.locator(".agent-section-toggle");
        if (await agentToggle.getAttribute("aria-expanded") !== "true") await agentToggle.click();
        const rail = page.locator(".workspace-select > .sidebar-pane-meta, .agent-row > .agent-row-state");
        await rail.first().waitFor();
        const rails = await rail.evaluateAll((nodes) => nodes.map((node) => {
          const box = node.getBoundingClientRect();
          const status = node.querySelector(".sidebar-status")?.getBoundingClientRect();
          return { width: box.width, status: status?.width ?? 0, target: parseFloat(getComputedStyle(node).getPropertyValue("--space-6")) };
        }));
        check(rails.length > 1 && rails.every((cell) => near(cell.width, cell.target) && (!cell.status || near(cell.width, cell.status))),
          `workspace and agent two-line rows share the same filled status rail: ${JSON.stringify(rails)}`);
        await shot("sidebar");

        await page.locator(".usage-strip").click();
        const popover = page.getByRole("dialog", { name: "Subscription usage", exact: true });
        const meters = popover.locator(".usage-row").filter({ has: page.locator(".usage-row-reset") });
        await meters.first().waitFor();
        check(await popoverMeterLayout(meters.first()), "popover keeps label, compact reset, and value on one row above the full-width bar");
        const icon = popover.locator(".usage-group-head .agent-mark, .usage-provider-head .agent-mark").first();
        const centers = await icon.evaluate((mark) => {
          const holder = mark.getBoundingClientRect();
          const svg = mark.querySelector("svg")?.getBoundingClientRect();
          const head = mark.parentElement?.getBoundingClientRect();
          return svg && head ? [holder.height, svg.height, svg.top + svg.height / 2, head.top + head.height / 2] : null;
        });
        check(centers !== null && near(centers[0] ?? NaN, centers[1] ?? NaN) && near(centers[2] ?? NaN, centers[3] ?? NaN),
          `provider SVG fits its mark without an extra baseline gap and centers in the header: ${centers}`);
        await shot("usage-popover");
        await page.keyboard.press("Escape");
        await popover.waitFor({ state: "hidden" });
        await page.locator(".sidebar-footer-settings").click();
        await openSettingsPage(page, "Usage");
        const settingsMeter = page.locator(".usage-settings-account .usage-row").filter({ has: page.locator(".usage-row-reset") }).first();
        await settingsMeter.waitFor();
        if (phone) check(await meterLayout(settingsMeter), "phone Settings reset caption sits below the full-width bar");
        else {
          const [occupied, spare] = await settingsMeter.locator("..").locator(".usage-row-value").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
          check(occupied !== undefined && spare !== undefined && near(occupied, spare), "desktop Settings values reserve a common column width");
        }
        await shot("usage-settings");
        await openSettingsPage(page, "Appearance");
        const sample = page.getByTestId("markdown-style-sample");
        await sample.locator("h3").waitFor();
        const sampleEdges = await sample.evaluate((node) => ["h3", "p"].map((tag) => {
          const element = node.querySelector(tag);
          if (!element) throw new Error(`No ${tag} in Markdown sample`);
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect().left;
        }));
        check(near(sampleEdges[0] ?? NaN, sampleEdges[1] ?? NaN), `sample heading and prose start at the same edge: ${sampleEdges}`);
        await sample.scrollIntoViewIfNeeded();
        await shot("markdown-sample");
        // Close with the dialog's own button, as the other Settings scripts do: Escape has skip conditions
        // (a key another handler used, focus in another modal), and once on CI one press left Settings open.
        const settings = page.locator(".settings-dialog");
        await pressInSettings(settings.getByRole("button", { name: "Close settings", exact: true }));
        await settings.waitFor({ state: "hidden" });
        if (phone) {
          await page.locator(".header-more-button").click();
          await page.getByRole("button", { name: "Browse files", exact: true }).click();
        } else await page.locator(".header-files-button").click();
        await page.getByRole("button", { name: "Changes", exact: true }).click();
        const changes = page.locator(".repo-changes-list");
        await changes.locator(".repo-change-folder-count").first().waitFor();
        const plain = await changes.evaluate((list) => {
          const folder = list.querySelector(".repo-change-folder-count");
          const file = list.querySelector(".repo-change-counts");
          if (!folder || !file) throw new Error("Changes fixture needs both counts");
          return [folder.getBoundingClientRect().right, file.getBoundingClientRect().right];
        });
        check(near(plain[0] ?? NaN, plain[1] ?? NaN), "folder and file counts align without a Viewed column");
        await shot("changes");

        // The Viewed column, when the list shows one: measure the real column; without it, stage just
        // its occupied space to exercise the optional column in the production stylesheet.
        const viewed = await changes.evaluate((list) => {
          const folder = list.querySelector(".repo-change-folder-count");
          const file = list.querySelector(".repo-change-counts");
          const row = file?.closest<HTMLButtonElement>(".repo-change");
          const item = row?.parentElement;
          if (!folder || !file || !row || !item) throw new Error("Changes fixture needs both counts");
          if (item.querySelector(".repo-change-viewed")) return [folder.getBoundingClientRect().right, file.getBoundingClientRect().right];
          const slot = document.createElement("span");
          slot.className = "repo-change-viewed";
          slot.style.flex = matchMedia("(pointer: coarse)").matches ? "0 0 var(--touch-target)" : "0 0 var(--control-h)";
          item.style.display = "flex";
          row.style.cssText += ";flex:1;min-width:0;width:auto;padding-right:var(--space-2)";
          item.append(slot);
          const edges = [folder.getBoundingClientRect().right, file.getBoundingClientRect().right];
          item.style.removeProperty("display");
          row.style.removeProperty("flex");
          row.style.removeProperty("min-width");
          row.style.removeProperty("width");
          row.style.removeProperty("padding-right");
          slot.remove();
          return edges;
        });
        check(near(viewed[0] ?? NaN, viewed[1] ?? NaN), `folder and file counts align before an optional Viewed column: ${viewed}`);
      } finally {
        await context.close();
      }
    }
    console.log(`Alignment matrix ${run}/${repetitions}: ${failures.length} layout failures so far`);
    assert.deepEqual(failures, []);
  }
});
