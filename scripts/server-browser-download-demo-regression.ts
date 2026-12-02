/**
 * Settings → Browser on a PC whose server would run its agents' browser but has no Chrome or Edge
 * (server/browser-host/download.ts), in the demo: the row offering Chrome for Testing, its progress once pressed, and
 * the built-in browser's own rows once the PC lists its browser. The server's answers are stood in by the page.
 * UI_EVIDENCE_DIR keeps captures (before: a PC without a browser shows no row).
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { openSettingsPage } from "./settings-page.ts";
import { serverBrowserFeature, withDemoBrowser, type DemoBrowserSession } from "./demo-browser.ts";

/** the PC's server answering for the download: idle, then going once it was asked for */
function chromeDownloadAnswers(): void {
  let asked = false;
  const fetched = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input), location.href).pathname;
    if (path !== "/api/browser/chrome") return fetched(input, init);
    if (init?.method === "POST") asked = true;
    return Response.json(asked ? { state: "downloading", received: 92_000_000, total: 200_337_306 } : { state: "idle" }, { status: init?.method === "POST" ? 202 : 200 });
  }) as typeof window.fetch;
}

// Korean, as the owner reads it
const ROW = "Chrome for Testing을 한 번 내려받을 수 있습니다";

async function settings({ newContext, baseUrl, evidence }: DemoBrowserSession, phone: boolean, offer: boolean): Promise<void> {
  const width = phone ? 390 : 1280;
  const context = await newContext({ viewport: { width, height: phone ? 844 : 900 }, locale: "ko-KR", colorScheme: "light", ...(phone ? { deviceScaleFactor: 3, isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript((on) => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko", theme: "light" }));
    if (on) localStorage.setItem("ovis:test-server-browser", "download");
  }, offer);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(baseUrl);
  await page.locator(".conn-live").waitFor();
  await page.keyboard.press("ControlOrMeta+Shift+Comma");
  await openSettingsPage(page, "브라우저", "설정으로 돌아가기");
  const shot = async (name: string) => { if (evidence !== null) await page.screenshot({ path: join(evidence, `server-browser-download-${name}-${width}-light.png`) }); };
  const row = page.locator(".settings-dialog").getByText(ROW, { exact: false });
  if (!offer) {
    assert.equal(await row.count(), 0, "a PC without a browser to run or download offers no row");
    await shot("before");
  } else {
    await row.waitFor();
    await row.scrollIntoViewIfNeeded();
    await shot("offer");
    const download = page.getByRole("button", { name: "Chrome 내려받기", exact: true });
    await download.click();
    const going = page.getByRole("button", { name: "내려받는 중 45%", exact: true });
    await going.waitFor();
    assert.equal(await going.isDisabled(), true, "the button waits while the download goes");
    await shot("downloading");
    await page.evaluate(() => (window as unknown as { ovisTestServerBrowser: (next: string) => void }).ovisTestServerBrowser("server-browser"));
    await page.locator(".settings-dialog").getByText("창 없는 브라우저를 돌립니다", { exact: false }).waitFor();
    assert.equal(await row.count(), 0, "the offer goes once the PC lists its browser");
    await shot("done");
  }
  assert.deepEqual(errors, []);
  await context.close();
}

await withDemoBrowser({ tempPrefix: "ovis-server-browser-download-demo-", prefix: "/", afterTransport: `\n<script>(${serverBrowserFeature.toString()})();(${chromeDownloadAnswers.toString()})()</script>` }, async (session) => {
  for (const phone of [false, true]) {
    await settings(session, phone, false);
    await settings(session, phone, true);
  }
});
console.log("server browser download demo regression passed");
