// Run through check run so the herdr socket belongs to this benchmark alone.
import assert from "node:assert/strict";
import { herdrRpc } from "../../apps/host/herdr/client.ts";
import { appContext } from "../app-context.ts";
import { withLiveBrowser } from "../live-browser-harness.ts";
import { repo } from "./machine.ts";
import { installSpeedProbe } from "./speed-probe.ts";
import { echoSampler, withScene, type Sampler } from "./speed-scene.ts";
import { summarize } from "./stats.ts";

const runs = 50;

async function measure(name: string, probe: Sampler) {
  const values: number[] = [];
  for (let round = 0; round < probe.rounds; round++) {
    const result = await probe.sample(round);
    if (round >= probe.warmup) values.push(result["typing_echo"]!);
  }
  await probe.finish();
  console.log(JSON.stringify({ runtime: name, echoMs: summarize(values) }));
}

if (import.meta.main) process.env["OVIS_NEW_FIRST"] = "0";
if (import.meta.main) await withLiveBrowser({ tempPrefix: "ovis-echo-", server: { registerBridge: false } }, async session => {
  const { browser, origin, root } = session;
  const { root_pane } = await session.createWorkspace({ cwd: root, label: "ovis-test-echo" });
  const pane = root_pane.pane_id;
  await herdrRpc("pane.send_input", {
    pane_id: pane, keys: ["enter"], text: "exec env PS1='TAB_A_READY> ' bash --noprofile --norc -i",
  });
  const context = await appContext(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, { testRenderer: false });
  try {
    await context.addInitScript(() => {
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "direct", alertsOn: false }));
      localStorage.setItem("ovis:renderer", JSON.stringify("dom"));
      localStorage.setItem("ovis:terminal-predictive-echo", JSON.stringify("off"));
    });
    await context.addInitScript(installSpeedProbe);
    const page = await context.newPage();
    await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}&view=terminal&renderer=dom`);
    await page.waitForFunction(() => window.__ovisBench.now().rows.some(row => row.trimEnd() === "TAB_A_READY>"));
    assert.equal(await page.evaluate(() => window.__ovisBench.now().renderer), "dom");
    await measure("herdr", await echoSampler(page, runs));
  } finally { await context.close(); }

  await withScene({ browser, tree: repo, label: "echo", renderer: "dom", runs }, async scene => {
    if ("reason" in scene) throw new Error(scene.reason);
    await measure("herdr-core", await echoSampler(scene.page, runs));
  });
});
