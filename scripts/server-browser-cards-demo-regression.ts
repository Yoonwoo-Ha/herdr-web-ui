/**
 * The right panel's cards of the browser a PC's server runs for its agents (server/browser-host/host.ts), in the demo:
 * shown only where the PC's server says it runs one (`server-browser`) and answers with its tabs, each card with a still
 * picture of the tab from that PC and no control, without the desktop app. A phone, which has no right panel, reaches
 * them from More: a sheet of the cards, and a card's tab over the whole screen with Take control. Each agent's card tells
 * in one line what it does now, from the steps the PC tells, its earlier steps folded behind it. And the person's own
 * browser as the one agents use (server/browser-host/own.ts): chosen in Settings → Browser among those the PC found,
 * its one-time step while it needs one, and its cards naming it, with Show in <browser>. The server's answers are
 * stood in by the page, the picture a real JPEG of a page. UI_EVIDENCE_DIR keeps captures.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { openSettingsPage } from "./settings-page.ts";
import { serverBrowserFeature, withDemoBrowser, type DemoBrowserSession } from "./demo-browser.ts";

const SHOP = `<!doctype html><title>Ovis test shop</title><body style="font:16px system-ui;margin:32px"><h1>Ovis test shop</h1><p>Today's code word is <b>HERON-77</b>.</p><form><input aria-label="Search" value="hello-ovis"> <button>Send</button></form></body>`;

/**
 * the PC's server answering for its browser's tabs, their pictures and its agents' steps, where the page asked for it;
 * and for the browsers of the person's it found (`ovis:test-own-browsers`, their list), the one the page's settings
 * chose being the browser its agents' tabs are in
 */
function serverBrowserTabs(): void {
  const picture = localStorage.getItem("ovis:test-server-browser-picture");
  if (picture === null) return;
  const own = JSON.parse(localStorage.getItem("ovis:test-own-browsers") ?? "[]") as { id: string; name: string }[];
  // the shared setting as the PC's server reads it: the chosen one's name, null for the Ovis browser
  const chosen = () => own.find((browser) => browser.id === (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { agentBrowser?: string }).agentBrowser) ?? null;
  // the agents' windows the page asked to see in front, by their tab
  const fronted: string[] = [];
  (window as unknown as { ovisTestFronted: string[] }).ovisTestFronted = fronted;
  const fetched = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input), location.href).pathname;
    if (own.length > 0 && /^\/api(?:\/machines\/local)?\/browser\/own$/.test(path)) return Response.json({ chosen: chosen()?.id ?? "ovis", browsers: own });
    const front = /^\/api(?:\/machines\/local)?\/browser\/tabs\/(T\d)\/front$/.exec(path)?.[1];
    if (front !== undefined && init?.method === "POST") {
      fronted.push(front);
      return new Response(null, { status: 204 });
    }
    if (/^\/api(?:\/machines\/local)?\/browser\/tabs$/.test(path)) {
      return Response.json({ tabs: [
        { id: "T1", title: "Ovis test shop", address: "http://shop.localhost:47812/", owner: "w1:p1", agent: "claude" },
        { id: "T2", title: "", address: "https://github.com/devswha/ovis/pulls", owner: "w1:p2", agent: "codex" },
      ], browser: chosen()?.name ?? null });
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

// what the PC's server found of the person's own browsers: ego lite open to agents and held, Chrome with its step still to do
const OWN_BROWSERS = JSON.stringify([{ id: "ego", name: "ego lite", state: "connected" }, { id: "chrome", name: "Chrome", state: "needs_step" }]);
const OWN_CARDS = ["ego lite · shop.localhost:47812", "ego lite · github.com"];
/** the agents' windows the page asked its PC to bring to the front (serverBrowserTabs) */
const fronted = (page: Page) => page.evaluate(() => (window as unknown as { ovisTestFronted: string[] }).ovisTestFronted);

/**
 * Settings → Browser on the PC itself: the browser agents use is the Ovis one until a browser of the person's is
 * chosen. Chrome still needs its one-time step; ego lite is connected, and then the right panel's cards are its windows.
 */
async function ownBrowser({ newContext, baseUrl, evidence }: DemoBrowserSession, picture: string): Promise<void> {
  const context = await newContext({ viewport: { width: 1280, height: 900 }, locale: "ko-KR", colorScheme: "light" });
  await context.addInitScript(({ jpeg, browsers }) => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko", theme: "light" }));
    localStorage.setItem("ovis:test-server-browser", "1");
    localStorage.setItem("ovis:test-server-browser-picture", jpeg);
    localStorage.setItem("ovis:test-own-browsers", browsers);
  }, { jpeg: picture, browsers: OWN_BROWSERS });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => { if (evidence !== null) await page.screenshot({ path: join(evidence, name) }); };
  // the PC's own window
  await page.goto(`${baseUrl}?demo_via=local`);
  await page.locator(".conn-live").waitFor();
  await page.keyboard.press("ControlOrMeta+Shift+Comma");
  await openSettingsPage(page, "브라우저", "설정으로 돌아가기");
  const dialog = page.locator(".settings-dialog");
  const group = dialog.locator('[data-section="agent-browser"]');
  const mine = group.getByRole("radio", { name: "내 브라우저", exact: true });
  const ovis = group.getByRole("radio", { name: "PC 서버 브라우저", exact: true });
  await mine.waitFor();
  assert.equal(await group.locator("h3").textContent(), "에이전트가 쓰는 브라우저", "on the PC itself the group needs no PC's name");
  assert.deepEqual(await group.locator(".settings-chip").allTextContents(), ["ego lite", "Chrome"], "each browser the PC found is a chip");
  assert.deepEqual([await mine.isChecked(), await ovis.isChecked()], [false, true], "agents use the Ovis browser until another is chosen");
  assert.ok(await group.getByText("위에서 내장 브라우저를 켜세요", { exact: true }).isVisible(), "the Ovis browser's row says its switch is off");
  assert.equal(await group.getByRole("textbox", { name: "차단한 사이트", exact: true }).count(), 0, "no blocked sites while no browser is on for agents");
  await shot("own-browser-settings-ovis-1280-light.png");
  // Chrome is not open to agents yet: its one-time step shows under it
  await group.getByRole("button", { name: "Chrome", exact: true }).click();
  await group.locator(".settings-steps").waitFor();
  assert.equal(await group.locator(".settings-steps li").count(), 2, "the one-time step is two steps");
  assert.ok((await group.locator(".settings-steps").textContent() ?? "").includes("chrome://inspect/#remote-debugging"), "the step names the page to open");
  assert.deepEqual([await mine.isChecked(), await ovis.isChecked()], [true, false]);
  assert.ok(await group.getByRole("textbox", { name: "차단한 사이트", exact: true }).isVisible(), "the blocked sites hold for the person's browser too");
  await shot("own-browser-settings-step-1280-light.png");
  // ego lite is: no step, and its connection is said
  await group.getByRole("button", { name: "ego lite", exact: true }).click();
  await group.locator(".settings-state .status-dot").waitFor();
  assert.equal(await group.locator(".settings-state").textContent(), "연결됨");
  assert.equal(await group.locator(".settings-steps").count(), 0, "a browser already open to agents shows no step");
  assert.equal(await page.evaluate(() => (JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as { agentBrowser?: string }).agentBrowser), "ego", "the choice is the shared agentBrowser setting");
  const tool = dialog.getByRole("combobox", { name: "Claude Code", exact: true });
  assert.equal(await tool.locator('option[value="ovis"]:not([disabled])').count(), 1, "an agent can be given the Ovis browser tool, which drives the chosen browser");
  await shot("own-browser-settings-1280-light.png");
  await dialog.getByRole("button", { name: "설정 닫기", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  // the right panel's cards are that browser's windows now
  const aside = page.locator(".browser-side-panel");
  await aside.locator(".browser-side-card-address", { hasText: OWN_CARDS[0] }).waitFor();
  assert.deepEqual(await aside.locator(".browser-side-card-address").allTextContents(), OWN_CARDS, "each card's picture names the browser and where the agent's window is");
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".browser-side-card img")].every((img) => img.complete && img.naturalWidth > 0));
  await shot("own-browser-cards-1280-light.png");
  await aside.getByRole("button", { name: "ego lite에서 보기", exact: true }).first().click();
  await page.waitForFunction(() => (window as unknown as { ovisTestFronted: string[] }).ovisTestFronted.length > 0);
  assert.deepEqual(await fronted(page), ["T1"], "Show in ego lite asks the PC to bring that window to the front");
  assert.equal(await aside.getByRole("alert").count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
}

/** a phone looking at that PC: the same choice under the PC's name, within the phone's width, and Show in <browser> on the sheet's cards */
async function ownBrowserPhone({ newContext, baseUrl, evidence }: DemoBrowserSession, picture: string): Promise<void> {
  const context = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "ko-KR", colorScheme: "light" });
  await context.addInitScript(({ jpeg, browsers }) => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko", theme: "light", agentBrowser: "ego" }));
    localStorage.setItem("ovis:test-server-browser", "control");
    localStorage.setItem("ovis:test-server-browser-picture", jpeg);
    localStorage.setItem("ovis:test-own-browsers", browsers);
  }, { jpeg: picture, browsers: OWN_BROWSERS });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const settled = () => page.evaluate(() => Promise.all(document.getAnimations()
    .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
    .map((animation) => animation.finished.catch(() => {}))));
  const shot = async (name: string) => {
    if (evidence === null) return;
    await settled();
    await page.screenshot({ path: join(evidence, name) });
  };
  try {
    // another device of that PC's
    await page.goto(`${baseUrl}?demo_via=device`);
    await page.locator(".conn-live").waitFor();
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "브라우저", "설정으로 돌아가기");
    const group = page.locator('.settings-dialog [data-section="agent-browser"]');
    await group.locator(".settings-state .status-dot").waitFor();
    assert.equal(await group.locator("h3").textContent(), "에이전트가 쓰는 브라우저 · workstation", "another device says whose browsers these are");
    assert.deepEqual(await group.locator(".settings-chip").allTextContents(), ["ego lite", "Chrome"], "the phone lists the PC's browsers, never its own");
    await group.scrollIntoViewIfNeeded();
    const fits = await group.evaluate((element) => {
      const body = element.closest(".settings-body")!;
      const box = element.getBoundingClientRect();
      return { scrolls: body.scrollWidth > body.clientWidth, inside: [...element.querySelectorAll(".settings-chip, .settings-state, .settings-radio")].every((each) => { const own = each.getBoundingClientRect(); return own.left >= box.left && own.right <= box.right; }) };
    });
    assert.deepEqual(fits, { scrolls: false, inside: true }, "the group fits a phone's width: nothing scrolls sideways or leaves its card");
    const targets = await group.locator(".settings-radio, .settings-chip").evaluateAll((all) => all.map((each) => Math.round(Math.min(each.getBoundingClientRect().width, each.getBoundingClientRect().height))));
    assert.ok(targets.every((size) => size >= 44), `each choice takes a finger: ${targets.join(", ")}`);
    await shot("own-browser-settings-390-light.png");
    // a finger anywhere in a radio's box chooses it; on the row's name beside it, it still asks about the row
    const ovis = group.getByRole("radio", { name: "PC 서버 브라우저", exact: true });
    const box = (await group.locator(".settings-radio").nth(1).boundingBox())!;
    await page.touchscreen.tap(box.x + 6, box.y + box.height / 2);
    await group.locator("#settings-agent-browser-ovis:checked").waitFor();
    assert.equal(await group.locator(".settings-row-sentence").count(), 0, "a tap in the radio's box is a choice, not a question about its row");
    await group.getByText("내 브라우저", { exact: true }).tap();
    await group.locator(".settings-row-sentence").waitFor();
    assert.ok(await ovis.isChecked(), "a tap on a row's name opens its sentence and chooses nothing");
    await group.getByRole("button", { name: "ego lite", exact: true }).tap();
    await group.locator(".settings-state .status-dot").waitFor();
    await page.locator(".settings-dialog").getByRole("button", { name: "설정 닫기", exact: true }).tap();
    await page.locator(".settings-dialog").waitFor({ state: "detached" });
    await page.getByRole("button", { name: /^더 보기/ }).first().tap();
    await page.getByRole("dialog", { name: "더 보기", exact: true }).getByRole("button", { name: "브라우저", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "브라우저", exact: true });
    await sheet.locator(".browser-side-card-address", { hasText: OWN_CARDS[0] }).waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".browser-side-card img")].every((img) => img.complete && img.naturalWidth > 0));
    await shot("own-browser-cards-390-light.png");
    await sheet.getByRole("button", { name: "ego lite에서 보기", exact: true }).first().tap();
    await page.waitForFunction(() => (window as unknown as { ovisTestFronted: string[] }).ovisTestFronted.length > 0);
    assert.deepEqual(await fronted(page), ["T1"], "the sheet's card brings that window to the front on the PC too");
    assert.deepEqual(errors, []);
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
  await ownBrowser(session, picture);
  await ownBrowserPhone(session, picture);
});
console.log("server browser cards demo regression passed");
