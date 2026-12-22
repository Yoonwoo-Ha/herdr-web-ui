import assert from "node:assert/strict";
import { join } from "node:path";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { searchPattern, searchTurns } from "../packages/protocol/conversation-search.ts";
import type { ConversationTurn } from "../packages/protocol/protocol.ts";
import { appFaces } from "./app-faces.ts";
import { withDemoBrowser, type DemoBrowserSession } from "./demo-browser.ts";
import { openMoreGroup } from "./header-more.ts";

// All files and HTTP traffic stay in this disposable, loopback-only app and no herdr session is opened.
const evidence = process.env["UI_EVIDENCE_DIR"] || null;

const PANE = panes.omp;
const ERRORS = [
  "503 {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}",
  "Connection error.",
  "Anthropic stream ended before message_stop",
];
const TURNS = [
  { role: "user", ts: "2026-11-06T01:00:00.000Z", parts: [{ kind: "text", text: "Find why the checkout test is flaky" }] },
  { role: "user", ts: "2026-11-06T01:20:00.000Z", parts: [{ kind: "compact", text: "## Goal\nFind why the checkout test is flaky.", tokens_before: 761969, tokens_saved: 493241 }] },
  { role: "user", ts: "2026-11-06T01:21:00.000Z", parts: [{ kind: "text", text: "Go on" }] },
  { role: "assistant", ts: "2026-11-06T01:21:01.000Z", end_ts: "2026-11-06T01:21:40.000Z", parts: [
    ...ERRORS.map((error) => ({ kind: "text", text: `Error: ${error}`, failed: true })),
    { kind: "text", text: "The test waits on a fixed sleep; the fix awaits the payment event instead.", phase: "final_answer" },
  ] },
] satisfies ConversationTurn[];
const QUERY = "connection error";
const SEARCH = { history_id: "request-details", cursor: null, matches: searchTurns(TURNS, searchPattern(QUERY)!) };

const override = `<script>(() => {
  const demo = window.fetch;
  const turns = ${JSON.stringify(TURNS)};
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.pathname === "/api/pane/conversation/search" && url.searchParams.get("pane_id") === ${JSON.stringify(PANE)}) {
      return Promise.resolve(new Response(${JSON.stringify(JSON.stringify(SEARCH))}, { headers: { "content-type": "application/json" } }));
    }
    if (url.pathname === "/api/pane/conversation" && url.searchParams.get("pane_id") === ${JSON.stringify(PANE)}) {
      const body = { source: "omp-transcript", history_id: "request-details", cursor: null, turns: url.searchParams.has("before") ? [] : turns };
      return Promise.resolve(new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
    }
    return demo(input, init);
  };
})();</script>`;

async function check(demo: DemoBrowserSession, width: number, theme: "light" | "dark", storedOff: boolean): Promise<void> {
  const phone = width <= 480;
  const name = `${width}px ${theme}${storedOff ? " with the old switch stored off" : ""}`;
  // the demo's other agents finish turns now and then: their in-app alerts stay off over the transcript
  await demo.openPage({
    url: `${demo.baseUrl}?pane=${encodeURIComponent(PANE)}`,
    width,
    phone,
    theme,
    ...(phone ? { contextOptions: { deviceScaleFactor: 3 } } : {}),
    settings: { language: "en", alertsOn: false },
    storage: {
      "ovis:phone-tabs": JSON.stringify("header"),
      [`ovis:view:${PANE}`]: "chat",
      ...(storedOff ? { "ovis:chat-request-details": "false" } : {}),
    },
    waitForLive: true,
    waitForLiveState: "attached",
    checkErrors: true,
  }, async ({ page }) => {
    const scope = page.locator(`[data-layout-pane=${JSON.stringify(PANE)}].is-current`);
    await scope.locator(".terminal-stack.is-chat").waitFor();
    await scope.getByText("the fix awaits the payment event", { exact: false }).waitFor();
    await appFaces(page);

    const compact = (await scope.locator(".chat-compact > summary").first().innerText()).replace(/\s+/g, " ");
    const rows = scope.locator(".chat-failed-requests");
    {
      assert.equal(await rows.count(), 1, `${name}: the three failed requests are one row`);
      const row = rows.first();
      assert.equal((await row.locator(".chat-skill-name").innerText()).trim(), "3 requests failed, then tried again", `${name}: the row says how many failed and that another request followed`);
      assert.equal(await row.evaluate((element) => (element as HTMLDetailsElement).open), false, `${name}: the row starts folded`);
      assert.equal(await scope.getByText("Error: Connection error.", { exact: true }).count(), 0, `${name}: no error line outside the row`);
      await row.locator("summary").click();
      assert.deepEqual(await row.locator("li").allInnerTexts(), ERRORS, `${name}: opened, the row lists each error in order`);
      const fits = await row.evaluate((element) => {
        const turn = element.closest(".chat-turn")!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return box.left >= turn.left - 0.5 && box.right <= turn.right + 0.5 && element.scrollWidth <= element.clientWidth + 1;
      });
      assert.ok(fits, `${name}: the opened row fits the turn's width`);

      await row.locator("summary").click();
      await page.waitForFunction((element) => !(element as HTMLDetailsElement).open, await row.elementHandle());
      if (phone) { await page.locator(".header-more-button").click(); await page.locator(".row-sheet").waitFor(); await openMoreGroup(page, "find"); }
      else await scope.locator(".chat-view").click({ button: "right", position: { x: 300, y: 200 } });
      await page.getByText("Search conversation", { exact: true }).click();
      const search = page.getByRole("dialog", { name: "Search conversation" });
      await search.getByRole("searchbox").fill(QUERY);
      await search.getByText("Searched the whole conversation.").waitFor();
      assert.equal(await search.getByRole("option").count(), 1, `${name}: the one turn whose error holds the words is found`);
      await search.getByRole("option").first().click();
      await search.waitFor({ state: "detached", timeout: 5_000 });
      await page.waitForFunction((element) => (element as HTMLDetailsElement).open, await row.elementHandle(), { timeout: 5_000 });
      assert.ok(await row.getByText("Connection error.", { exact: true }).isVisible(), `${name}: the pick opens the folded row to the error it found`);
      if (evidence !== null) {
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        await page.screenshot({ path: join(evidence, `chat-request-details-search-${width}-${theme}.png`) });
      }
      assert.match(compact, /Conversation compacted · 762k tokens before · 493k tokens saved/, `${name}: the compaction card names its recorded counts`);
    }
    assert.ok(await scope.getByText("the fix awaits the payment event", { exact: false }).isVisible(), `${name}: the answer stays drawn`);
    if (evidence !== null) {
      await scope.locator(".chat-compact").first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(evidence, `chat-request-details-${storedOff ? "stored-off" : "on"}-${width}-${theme}.png`) });
    }
  });
  console.log(`PASS ${name}`);
}

await withDemoBrowser({ tempPrefix: "herdr-chat-request-details-demo-", afterTransport: `\n    ${override}` }, async (demo) => {
  for (const width of [390, 1280]) {
    for (const theme of ["light", "dark"] as const) {
      for (const storedOff of [false, true]) await check(demo, width, theme, storedOff);
    }
  }
});
