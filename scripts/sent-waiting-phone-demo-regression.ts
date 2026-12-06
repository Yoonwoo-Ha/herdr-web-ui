import assert from "node:assert/strict";
import { join } from "node:path";
import type { Browser, Locator } from "playwright-core";
import panes from "../site/demo/fixtures/panes.json";
import { appContext } from "./app-context.ts";
import { withDemoBrowser } from "./demo-browser.ts";

// A message sent from Chat shows as a dim waiting copy until the agent's transcript records it. Past
// WAITING_HINT_MS (5 s, src/lib/sentWaiting.ts) the copy gains its clock; on a touch screen that clock
// took a row of its own under the bubble, so the copy grew 24px and the chat jumped, then dropped again
// when the real message (whose time-and-copy row waits for a tap there) took its place (#5526).
// The transcript here never records the send, so the copy stays and its clock comes; it must change no
// height, stay in sight, and match the recorded message of the same words.
// All files and HTTP traffic stay in this disposable, loopback-only app and no herdr session is opened.
const evidence = process.env["UI_EVIDENCE_DIR"] || null;

const PANE = panes.omp;
const RECORDED = "Run the tests again";
const SENT = "Run the tests once more";
// a bubble at its widest, over several lines: the clock beside it must not narrow it into more lines
const LONG = "Run the whole test suite once more, then tell me which files changed since the last run and why each one did";
const TURNS = [
  { role: "user", ts: "2026-12-07T10:00:00.000Z", parts: [{ kind: "text", text: RECORDED }] },
  { role: "assistant", ts: "2026-12-07T10:00:05.000Z", parts: [{ kind: "text", text: "Done." }] },
];

const override = `<script>(() => {
  const demo = window.fetch;
  const turns = ${JSON.stringify(TURNS)};
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.pathname === "/api/pane/conversation" && url.searchParams.get("pane_id") === ${JSON.stringify(PANE)}) {
      const body = { source: "claude-transcript", history_id: "sent-waiting", cursor: null, turns: url.searchParams.has("before") ? [] : turns };
      return Promise.resolve(new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
    }
    return demo(input, init);
  };
})();</script>`;

async function check(browser: Browser, origin: string, width: number): Promise<void> {
  const phone = width <= 480;
  const context = await appContext(browser, phone
    ? { viewport: { width, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
    : { viewport: { width, height: 900 } });
  try {
    await context.addInitScript(([settings, pane]) => {
      localStorage.setItem("ovis:settings", settings!);
      localStorage.setItem(`ovis:view:${pane}`, "chat");
    }, [JSON.stringify({ language: "en", alertsOn: false }), PANE]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/herdr-web-ui/demo/app/?pane=${encodeURIComponent(PANE)}`);
    await page.locator(".conn-live").waitFor({ state: "attached" });
    const scope = page.locator(`[data-layout-pane=${JSON.stringify(PANE)}].is-current`);
    await scope.locator(".terminal-stack.is-chat").waitFor();
    const recorded = scope.locator(".chat-turn-user:not(.chat-turn-waiting)", { hasText: RECORDED });
    await recorded.waitFor();

    const box = scope.getByRole("textbox", { name: "Message", exact: true });
    const send = async (text: string) => {
      await box.fill(text);
      await scope.getByRole("button", { name: "Send message", exact: true }).click();
      const waiting = scope.locator(".chat-turn-waiting", { hasText: text });
      await waiting.waitFor().catch(async (error: unknown) => {
        throw new Error(`${width}px: no waiting copy; the transcript shows ${JSON.stringify(await scope.locator("[role=log]").innerText().catch(() => ""))}`, { cause: error });
      });
      return { waiting, fresh: await height(waiting) };
    };
    const height = (row: Locator) => row.evaluate((node) => node.getBoundingClientRect().height);
    const short = await send(SENT);
    const long = await send(LONG);
    const real = await height(recorded);
    for (const [name, { waiting, fresh }] of [["short", short], ["long", long]] as const) {
      const clock = waiting.locator(".chat-sent-late");
      // the clock comes when the copy is WAITING_HINT_MS old: waited for as it appears, within a bound
      await clock.waitFor({ state: "attached", timeout: 15_000 });
      const late = await height(waiting);
      const shown = await clock.evaluate((node) => {
        const at = node.getBoundingClientRect();
        const row = node.closest(".chat-turn-waiting")!.getBoundingClientRect();
        const bubble = node.closest(".chat-user-row")!.querySelector(".chat-bubble")!.getBoundingClientRect();
        const inside = at.left >= row.left - 0.5 && at.right <= row.right + 0.5 && at.top >= row.top - 0.5 && at.bottom <= row.bottom + 0.5;
        const apart = at.right <= bubble.left + 0.5 || at.top >= bubble.bottom - 0.5;
        return at.width > 0 && at.height > 0 && inside && apart;
      });
      assert.ok(Math.abs(late - fresh) < 0.5, `${width}px ${name}: the waiting copy keeps its height when its clock comes (${fresh} -> ${late})`);
      assert.ok(shown, `${width}px ${name}: the clock is drawn inside the waiting copy's row, clear of its bubble`);
      if (phone && name === "short") assert.ok(Math.abs(late - real) < 0.5, `${width}px: the waiting copy is as tall as the recorded message it becomes (${late} vs ${real})`);
      console.log(`PASS ${width}px ${name}: waiting copy ${fresh.toFixed(1)} -> ${late.toFixed(1)}px with its clock; recorded message ${real.toFixed(1)}px`);
    }
    if (evidence !== null) await page.screenshot({ path: join(evidence, `sent-waiting-${width}.png`) });
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

await withDemoBrowser({ tempPrefix: "herdr-sent-waiting-demo-", afterTransport: `\n    ${override}` }, async ({ browser, origin }) => {
  for (const width of [320, 390, 1440]) await check(browser, origin, width);
});
