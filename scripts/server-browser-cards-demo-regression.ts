/**
 * The right panel's cards of the browser a PC's server runs for its agents (server/browser-host/host.ts), in the demo:
 * shown only where the PC's server says it runs one (`server-browser`) and answers with its tabs, each card with a still
 * picture of the tab from that PC and no control, without the desktop app. A phone, which has no right panel, reaches
 * them from More: a sheet of the cards, and a card's tab over the whole screen with Take control. Each agent's card tells
 * in one line what it does now, from the steps the PC tells, its earlier steps folded behind it. The server's answers
 * are stood in by the page, the picture a real JPEG of a page. UI_EVIDENCE_DIR keeps captures.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { serverBrowserFeature, withDemoBrowser, type DemoBrowserSession } from "./demo-browser.ts";

const SHOP = `<!doctype html><title>Ovis test shop</title><body style="font:16px system-ui;margin:32px"><h1>Ovis test shop</h1><p>Today's code word is <b>HERON-77</b>.</p><form><input aria-label="Search" value="hello-ovis"> <button>Send</button></form></body>`;

/** the PC's server answering for its browser's tabs, their pictures and its agents' steps, where the page asked for it */
function serverBrowserTabs(): void {
  const picture = localStorage.getItem("ovis:test-server-browser-picture");
  if (picture === null) return;
  const fetched = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input), location.href).pathname;
    if (/^\/api(?:\/machines\/local)?\/browser\/tabs$/.test(path)) {
      return Response.json({ tabs: [
        { id: "T1", title: "Ovis test shop", address: "http://shop.localhost:47812/", owner: "w1:p1", agent: "claude" },
        { id: "T2", title: "", address: "https://github.com/devswha/ovis/pulls", owner: "w1:p2", agent: "codex" },
      ] });
    }
    if (/^\/api(?:\/machines\/local)?\/browser\/steps$/.test(path)) {
      const now = Date.now(), shop = { title: "Ovis test shop", address: "http://shop.localhost:47812/" };
      return Response.json({ panes: [
        { pane: "w1:p1", agent: "claude", steps: [
          { at: now - 4_000, call: "click", target: "Send", ...shop },
          { at: now - 9_000, call: "type", target: "Search", ...shop },
          { at: now - 15_000, call: "open", target: null, ...shop },
        ] },
        { pane: "w1:p2", agent: "codex", steps: [{ at: now - 120_000, call: "snapshot", target: null, title: "Pull requests · devswha/ovis", address: "https://github.com/devswha/ovis/pulls" }] },
      ] });
    }
    if (/^\/api(?:\/machines\/local)?\/browser\/results$/.test(path)) {
      return Response.json({ results: [{ id: "G1", name: "pricing-2026.csv", at: Date.now() - 60_000, bytes: 18_432, done: true, owner: null, agent: "claude" }] });
    }
    const tab = /^\/api(?:\/machines\/local)?\/browser\/tabs\/(T\d)\/picture$/.exec(path)?.[1];
    if (tab !== undefined) {
      return new Response(Uint8Array.from(atob(picture), (char) => char.charCodeAt(0)), { headers: { "content-type": "image/jpeg" } });
    }
    return fetched(input, init);
  }) as typeof window.fetch;
  // the PC's live socket for a tab: its hello, then the same picture, as a PC sends them (server/browser-host/live.ts)
  const Demo = window.WebSocket;
  const Live = function (url: string | URL, protocols?: string | string[]) {
    if (!String(url).includes("/browser/live")) return new Demo(url, protocols);
    const socket = { readyState: 1, bufferedAmount: 0, binaryType: "blob", onopen: null, onmessage: null as ((event: MessageEvent) => void) | null, onclose: null, onerror: null,
      send() {}, close() { socket.readyState = 3; }, addEventListener() {}, removeEventListener() {} };
    setTimeout(() => {
      socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "hello", ack: true }) }));
      socket.onmessage?.(new MessageEvent("message", { data: Uint8Array.from(atob(picture), (char) => char.charCodeAt(0)).buffer }));
    }, 0);
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"] as const) Object.defineProperty(Live, name, { value: Demo[name] });
  window.WebSocket = Live as unknown as typeof WebSocket;
}

async function panel({ newContext, baseUrl, evidence }: DemoBrowserSession, server: boolean, picture: string, shot: string | null): Promise<{ shown: boolean; cards: string[]; pictures: number; live: boolean; results: string[]; lines: string[] }> {
  const context = await newContext({ viewport: { width: 1280, height: 800 }, locale: "ko-KR", colorScheme: "light" });
  await context.addInitScript(({ on, jpeg }) => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko", theme: "light" }));
    if (on) {
      localStorage.setItem("ovis:test-server-browser", "1");
      localStorage.setItem("ovis:test-server-browser-picture", jpeg);
    }
  }, { on: server, jpeg: picture });
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator(".conn-live").waitFor();
  const aside = page.locator(".browser-side-panel");
  // in the page once the PC answered with its picture
  if (server) await aside.locator(".browser-side-card img").first().waitFor({ state: "attached" });
  const shown = await aside.count() > 0;
  const cards = shown ? await aside.locator(".browser-side-card").evaluateAll((all) => all.map((card) => card.getAttribute("aria-label") ?? "")) : [];
  const pictures = shown ? await aside.locator(".browser-side-card img").count() : 0;
  const results = shown ? await aside.locator(".browser-side-result-name").allTextContents() : [];
  let lines: string[] = [];
  if (server) {
    // the line of what each agent does now, once the PC told its steps; the first one's earlier steps unfolded
    await aside.locator("button.browser-side-card-doing").first().click();
    await aside.locator(".browser-side-card-past").waitFor();
    lines = await aside.locator(".browser-side-card-line").allTextContents();
  }
  if (shot !== null && evidence !== null) await page.screenshot({ path: join(evidence, shot) });
  let live = false;
  if (server) {
    // a card opens its tab large, as it changes
    await aside.locator(".browser-side-card-open").first().click();
    await page.locator(".browser-panel .browser-panel-live").waitFor();
    live = true;
    if (shot !== null && evidence !== null) await page.screenshot({ path: join(evidence, shot.replace(".png", "-live.png")) });
  }
  await context.close();
  return { shown, cards, pictures, live, results, lines };
}

/** a phone's way to the same cards: More → Browser, a card, and back to the pane */
async function phone({ newContext, baseUrl, evidence }: DemoBrowserSession, picture: string): Promise<{ row: boolean; cards: string[]; live: boolean; take: boolean; closed: boolean }> {
  const context = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "ko-KR", colorScheme: "light" });
  await context.addInitScript((jpeg) => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko", theme: "light" }));
    localStorage.setItem("ovis:test-server-browser", "control");
    localStorage.setItem("ovis:test-server-browser-picture", jpeg);
  }, picture);
  const page = await context.newPage();
  // a sheet still sliding in (or one sliding out) is drawn where it ends up; a spinner never ends, a cancelled slide is done
  const settled = () => page.evaluate(() => Promise.all(document.getAnimations()
    .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
    .map((animation) => animation.finished.catch(() => {}))));
  const shot = async (name: string) => {
    if (evidence === null) return;
    await settled();
    await page.screenshot({ path: join(evidence, name) });
  };
  try {
    await page.goto(baseUrl);
    await page.locator(".conn-live").waitFor();
    await page.getByRole("button", { name: /^더 보기/ }).first().tap();
    const more = page.getByRole("dialog", { name: "더 보기", exact: true });
    await more.waitFor();
    const row = more.getByRole("button", { name: "브라우저", exact: true });
    if (await row.count() === 0) {
      await shot("server-browser-phone-more-390-light.png");
      return { row: false, cards: [], live: false, take: false, closed: false };
    }
    await row.scrollIntoViewIfNeeded();
    await shot("server-browser-phone-more-390-light.png");
    await row.tap();
    const sheet = page.getByRole("dialog", { name: "브라우저", exact: true });
    await sheet.locator(".browser-side-card img").first().waitFor({ state: "attached" });
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".browser-side-card img")].every((img) => img.complete && img.naturalWidth > 0));
    const cards = await sheet.locator(".browser-side-card").evaluateAll((all) => all.map((card) => card.getAttribute("aria-label") ?? ""));
    await shot("server-browser-phone-cards-390-light.png");
    await sheet.locator(".browser-side-card-open").first().tap();
    const tab = page.getByRole("dialog", { name: "Ovis test shop", exact: true });
    await tab.locator(".browser-panel-live").waitFor();
    const take = await tab.getByRole("button", { name: "제어 가져오기", exact: true }).isVisible();
    await shot("server-browser-phone-live-390-light.png");
    await tab.getByRole("button", { name: "닫기", exact: true }).tap();
    await page.locator(".browser-panel-live").waitFor({ state: "detached" });
    return { row: true, cards, live: true, take, closed: await page.getByRole("dialog").count() === 0 };
  } finally {
    await context.close();
  }
}

/** a PC that has a browser for its agents but lists no tabs (its setting off): the sheet still opens, says what to do, and closes */
async function phoneUnlisted({ newContext, baseUrl }: DemoBrowserSession): Promise<{ said: string; closed: boolean }> {
  const context = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ko-KR", colorScheme: "light" });
  await context.addInitScript(() => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko", theme: "light" }));
    localStorage.setItem("ovis:test-server-browser", "1");
  });
  const page = await context.newPage();
  try {
    await page.goto(baseUrl);
    await page.locator(".conn-live").waitFor();
    await page.getByRole("button", { name: /^더 보기/ }).first().tap();
    await page.getByRole("dialog", { name: "더 보기", exact: true }).getByRole("button", { name: "브라우저", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "브라우저", exact: true });
    const said = await sheet.locator("#browser-side-tabs ~ .browser-side-empty").textContent() ?? "";
    await sheet.getByRole("button", { name: "닫기", exact: true }).tap();
    await sheet.waitFor({ state: "detached" });
    return { said, closed: await page.getByRole("dialog").count() === 0 };
  } finally {
    await context.close();
  }
}

await withDemoBrowser({ tempPrefix: "ovis-server-browser-cards-demo-", prefix: "/", afterTransport: `\n<script>(${serverBrowserFeature.toString()})();(${serverBrowserTabs.toString()})()</script>` }, async (session) => {
  // a real JPEG of a page, as the server's browser takes them (server/browser-host/host.ts picture)
  const { newContext } = session;
  const maker = await newContext({ viewport: { width: 480, height: 300 } });
  const shopPage = await maker.newPage();
  await shopPage.setContent(SHOP);
  const picture = (await shopPage.screenshot({ type: "jpeg", quality: 50 })).toString("base64");
  await maker.close();

  const without = await panel(session, false, picture, "server-browser-cards-before-1280-light.png");
  assert.equal(without.shown, false, "a PC whose server runs no browser shows no browser panel outside the desktop app");
  const withCards = await panel(session, true, picture, "server-browser-cards-1280-light.png");
  assert.ok(withCards.shown, "a PC whose server runs a browser shows its panel");
  assert.deepEqual(withCards.cards, ["Claude Code", "Codex"], "each agent is a card");
  assert.equal(withCards.pictures, 2, "each card has the picture the PC took of it");
  assert.deepEqual(withCards.lines, [
    "Ovis test shop에서 “Send” 누르는 중", "Ovis test shop에서 “Search”에 입력하는 중", "Ovis test shop 여는 중",
    "Pull requests · devswha/ovis 읽는 중",
  ], "each card tells what its agent does now in one line, the first one's earlier steps unfolded under it");
  assert.deepEqual(withCards.results, ["pricing-2026.csv"], "what the agents' tabs downloaded is listed under Results");
  assert.ok(withCards.live, "a card opens its tab large, drawn from the PC's live pictures");
  const onPhone = await phone(session, picture);
  assert.ok(onPhone.row, "a phone, which has no right panel, offers the PC's browser in More");
  assert.deepEqual(onPhone.cards, ["Claude Code", "Codex"], "More → Browser shows each agent as a card");
  assert.ok(onPhone.live, "a card opens its tab over the whole screen, drawn from the PC's live pictures");
  assert.ok(onPhone.take, "a phone can take control of the tab");
  assert.ok(onPhone.closed, "closing the tab goes back to the pane, no sheet left over");
  const unlisted = await phoneUnlisted(session);
  assert.match(unlisted.said, /설정/, "a PC that lists no tabs still opens the sheet, which says where to turn its browser on");
  assert.ok(unlisted.closed, "that sheet closes like any other");
});
console.log("server browser cards demo regression passed");
