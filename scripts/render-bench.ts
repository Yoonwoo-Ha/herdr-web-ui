import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import panes from "../site/demo/fixtures/panes.json";
import { demoIndexWithTransport, withDemoBrowser } from "./demo-browser.ts";
import { DEMO_PREFIX, serveDemo } from "./demo-server.ts";
import { installRenderFixture, measureRender, type RenderSample } from "./render-bench-page.ts";
import { compareRender, ROUNDS } from "./render-bench-report.ts";

const SCENES = [
  { name: "Terminal desktop", kind: "terminal", phone: false, pane: panes.shell, selector: ".pane-frame.is-current .ghostty-row" },
  { name: "Terminal phone", kind: "terminal", phone: true, pane: panes.shell, selector: ".pane-frame.is-current .ghostty-row" },
] as const;

const [baselineDir, baselineTag] = process.argv.slice(2);
assert.ok(baselineDir && /^v\d+\.\d+\.\d+$/.test(baselineTag ?? ""), "Usage: bun scripts/render-bench.ts <baseline-demo-dir> <vX.Y.Z>");
assert.notEqual(process.env["HEADED"], "1", "The release benchmark requires headless Chromium");
assert.ok(await Bun.file(join(baselineDir, "demo-transport.js")).exists(), "Build the baseline with its scripts/demo-build.ts");

const injection = {
  beforeTransport: "<script>window.__ovisDemoHoldTurn = true;</script>",
  afterTransport: `<script>
    (${installRenderFixture.toString()})({
      pane: new URLSearchParams(location.search).get("pane"),
    });
  </script>`,
};
const baselineHtml = demoIndexWithTransport(readFileSync(join(baselineDir, "index.html"), "utf8"), injection);
console.log(`Render benchmark: baseline ${baselineTag}; demo server PID ${process.pid}`);
const scenes = SCENES.map(({ name }) => ({
  name, baseline: [] as RenderSample[], candidate: [] as RenderSample[],
}));

await withDemoBrowser({ tempPrefix: "ovis-render-bench-", ...injection }, async ({ openPage, baseUrl }) => {
  const baseline = serveDemo(baselineDir, {
    handle: (_request, url) => url.pathname === DEMO_PREFIX ? new Response(baselineHtml, { headers: { "content-type": "text/html" } }) : null,
  });
  const unavailable = new Set<string>();
  try {
    for (let round = 1; round <= ROUNDS; round++) {
      for (const [index, scene] of SCENES.entries()) {
        if (unavailable.has(scene.name)) continue;
        const samples = scenes[index];
        assert.ok(samples);
        for (const side of ["baseline", "candidate"] as const) {
          const base = side === "candidate" ? baseUrl : `http://127.0.0.1:${baseline.port}${DEMO_PREFIX}`;
          const url = `${base}?pane=${encodeURIComponent(scene.pane)}&view=${scene.kind}&server=core`;
          try {
            const sample = await openPage({
              url, phone: scene.phone, height: scene.phone ? 844 : 800, timeoutMs: 12_000,
              settings: { language: "en", defaultView: scene.kind, alertsOn: false }, checkErrors: true,
            }, async ({ page }) => {
              await page.waitForFunction(() => window.renderBenchFixture?.ready(), undefined, { timeout: 12_000 });
              await page.locator(scene.selector).first().waitFor();
              return page.evaluate(measureRender, { selector: scene.selector });
            });
            samples[side].push(sample);
          } catch (error) { // no-excuse-ok: catch — an unsupported scene is not evidence of a slowdown
            console.warn(`Render sample unavailable: ${scene.name}, ${side}, round ${round}:`, error);
            // No median can reach five pairs after a missing sample.
            unavailable.add(scene.name);
            break;
          }
        }
      }
    }
  } finally {
    baseline.stop(true);
  }
});

const { table, regressions, incomplete } = compareRender(scenes);
const report = [
  `## Demo rendering vs ${baselineTag}`, "", table, "",
  ...(incomplete.length ? [`Inconclusive (missing samples): ${incomplete.join(", ")}.`, ""] : []),
  ...(regressions.length ? [`Clear regression: ${regressions.join(", ")}.`, ""] : []),
].join("\n");
console.log(report);
const summary = process.env["GITHUB_STEP_SUMMARY"];
if (summary) appendFileSync(summary, report);
// Reserved for a measured regression. Setup errors must not be mistaken for one.
if (regressions.length) process.exitCode = 3;
