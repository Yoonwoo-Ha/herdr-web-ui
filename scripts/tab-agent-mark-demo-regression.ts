import assert from "node:assert/strict";
import { join } from "node:path";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { appFaces } from "./app-faces.ts";
import { withDemoBrowser, type DemoBrowserSession } from "./demo-browser.ts";

// On the
// unmodified app over the demo's fixture transport, at a desktop's width and a touch tablet's
// (the header row starts at 769px), every tab's mark is centred on its tab, and an agent's mark
// box is as tall as its logo. All files and HTTP traffic stay in this disposable, loopback-only
// app and no herdr session is opened. Screenshots go to UI_EVIDENCE_DIR when it is set.
const PANE = panes.api;
const CASES = [
  { name: "desktop", width: 1280, touch: false, shell: true },
  { name: "tablet", width: 800, touch: true, shell: false },
] as const;

interface TabMark { name: string; agent: boolean; markOffset: number; boxHeight: number; logoHeight: number }

async function check(demo: DemoBrowserSession, testCase: (typeof CASES)[number]): Promise<void> {
  const count = await demo.openPage({
    url: `${demo.baseUrl}?pane=${encodeURIComponent(PANE)}`,
    width: testCase.width,
    height: 900,
    contextOptions: { hasTouch: testCase.touch },
    settings: { language: "en", alertsOn: false },
    waitForLive: true,
    waitForLiveState: "attached",
    checkErrors: true,
  }, async ({ page }) => {
    await page.locator(".header-tabs .tab-strip-agent .agent-mark svg").first().waitFor();
    if (testCase.shell) await page.locator(".header-tabs .tab-strip-agent.is-shell svg").first().waitFor();
    await appFaces(page);

    const marks = await page.locator(".header-tabs .tab-strip-tab").evaluateAll((tabs): TabMark[] => tabs.flatMap((tab) => {
      const logo = tab.querySelector(".tab-strip-agent svg");
      if (!logo) return [];
      const box = tab.querySelector(".tab-strip-agent .agent-mark") ?? logo;
      const middle = (rect: DOMRect) => rect.top + rect.height / 2;
      const drawn = logo.getBoundingClientRect();
      return [{
        name: tab.querySelector(".tab-strip-label")?.textContent ?? "",
        agent: tab.querySelector(".agent-mark") !== null,
        markOffset: Math.round((middle(drawn) - middle(tab.getBoundingClientRect())) * 10) / 10,
        boxHeight: box.getBoundingClientRect().height,
        logoHeight: drawn.height,
      }];
    }));
    assert.ok(marks.some((mark) => mark.agent), `${testCase.name}: an agent's tab is drawn`);
    if (testCase.shell) assert.ok(marks.some((mark) => !mark.agent), `${testCase.name}: a shell's tab is drawn`);
    const offCentre = marks.filter((mark) => Math.abs(mark.markOffset) > 0.5);
    assert.deepEqual(offCentre, [], `${testCase.name} ${testCase.width}px: every tab's mark is centred on its tab`);
    const tallBoxes = marks.filter((mark) => mark.agent && Math.abs(mark.boxHeight - mark.logoHeight) > 0.5);
    assert.deepEqual(tallBoxes, [], `${testCase.name} ${testCase.width}px: an agent's mark box is as tall as its logo, no line box around it`);
    if (demo.evidence !== null) {
      const row = (await page.locator(".header-tabs").boundingBox())!;
      await page.screenshot({ path: join(demo.evidence, `tab-agent-mark-${testCase.name}.png`), clip: { x: row.x, y: row.y, width: Math.min(row.width, 600), height: row.height } });
    }
    return marks.length;
  });
  console.log(`PASS ${testCase.width}px ${testCase.name}: ${count} tab marks centred on their tabs`);
}

await withDemoBrowser({ tempPrefix: "herdr-tab-agent-mark-demo-" }, async (demo) => {
  for (const testCase of CASES) await check(demo, testCase);
});
