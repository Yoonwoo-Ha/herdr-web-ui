/**
 * How fast the terminal of the new screens (apps/web/client) shows a burst of output, on a desktop and a phone, against the
 * scripted PCs of apps/web/ways: this build held to a limit of its own, and beside the last published release where that has
 * these screens. Both sides are served and driven by this revision's scripts, by turns.
 *
 *   bun scripts/render-bench.ts <dist> [<baseline dist> <vX.Y.Z>]
 */
import assert from "node:assert/strict";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { serve } from "../apps/web/ways/server.ts";
import { shop } from "../apps/web/ways/shop.ts";
import { withBrowser, withBrowserPage } from "./browser-page.ts";
import { markerShown, type RenderSample } from "./render-bench-page.ts";
import { compareRender, LIMIT_MS, ROUNDS } from "./render-bench-report.ts";

const SCENES = [{ name: "Terminal desktop", phone: false }, { name: "Terminal phone", phone: true }] as const;
const TIMEOUT_MS = 15_000;
const CHUNK = "bench 0123456789 output\r\n".repeat(2_000), CHUNKS = 48, EVERY_MS = 4;

const [dist, baselineDist, baselineTag] = process.argv.slice(2);
const isBuilt = (folder: string | undefined): folder is string => folder !== undefined && existsSync(join(folder, "next", "index.html"));
assert.ok(isBuilt(dist) && (baselineDist === undefined || (isBuilt(baselineDist) && /^v\d+\.\d+\.\d+$/.test(baselineTag ?? ""))), "Usage: bun scripts/render-bench.ts <dist> [<baseline dist> <vX.Y.Z>], each built with its next/ in it");
assert.notEqual(process.env["HEADED"], "1", "The release benchmark requires headless Chromium");

/** A terminal that was there and never draws the end is as slow as was waited for it. `isBaseline`: that would make this build look fast, so it is no sample there. */
async function sample(browser: Browser, folder: string, phone: boolean, isBaseline: boolean): Promise<RenderSample> {
  const pcs = shop(), terminal = pcs.get("")!.terminal("pay"), server = serve(() => pcs, folder);
  try {
    return await withBrowserPage(browser, { url: `${server.url.origin}/pane/pay/terminal`, phone, height: phone ? 844 : 800, timeoutMs: TIMEOUT_MS, checkErrors: true }, async ({ page }) => {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      terminal.print("\x1b[2J\x1b[HBENCH-READY\r\n");
      assert.ok((await page.evaluate(markerShown, { marker: "BENCH-READY", timeoutMs: TIMEOUT_MS })).shown, "The terminal did not come");
      const end = page.evaluate(markerShown, { marker: "BENCH-RENDER-END", timeoutMs: TIMEOUT_MS });
      // the page looks for the end from before its beginning
      await page.evaluate(() => undefined);
      const began = performance.timeOrigin + performance.now();
      for (let i = 0; i < CHUNKS; i++) {
        terminal.print(CHUNK + (i === CHUNKS - 1 ? "BENCH-RENDER-END\r\n" : ""));
        await Bun.sleep(EVERY_MS);
      }
      const { shown, at, longTasks } = await end;
      assert.ok(shown || !isBaseline, "The last release did not draw the end");
      return { paintMs: at - began, longTaskMs: longTasks.reduce((sum, { start, end }) => sum + Math.max(0, Math.min(at, end) - Math.max(began, start)), 0) };
    });
  } finally {
    await server.stop(true);
  }
}

const scenes = SCENES.map((scene) => ({ ...scene, limitMs: LIMIT_MS, baseline: baselineDist === undefined ? null : [] as RenderSample[], candidate: [] as RenderSample[] }));
await withBrowser(undefined, async (browser) => {
  for (let round = 1; round <= ROUNDS; round++) {
    for (const { name, phone, baseline, candidate } of scenes) {
      for (const [folder, samples] of [[baselineDist, baseline], [dist, candidate]] as const) {
        if (folder === undefined || samples === null) continue;
        try {
          samples.push(await sample(browser, folder, phone, samples === baseline));
        } catch (error) { // no-excuse-ok: catch — a scene that did not run is no evidence of a slowdown
          console.warn(`Render sample unavailable: ${name}, ${samples === candidate ? "candidate" : "baseline"}, round ${round}:`, error);
        }
      }
    }
  }
});

const { table, regressions, incomplete } = compareRender(scenes);
const report = [
  `## Terminal rendering${baselineTag === undefined ? "" : ` vs ${baselineTag}`}`, "", table, "",
  ...(incomplete.length ? [`Inconclusive (missing samples): ${incomplete.join(", ")}.`, ""] : []),
  ...(regressions.length ? [`Clear regression: ${regressions.join(", ")}.`, ""] : []),
].join("\n");
console.log(report);
const summary = process.env["GITHUB_STEP_SUMMARY"];
if (summary) appendFileSync(summary, report);
// Reserved for a measured regression. Setup errors must not be mistaken for one.
if (regressions.length) process.exitCode = 3;
else if (incomplete.length) process.exitCode = 1;
