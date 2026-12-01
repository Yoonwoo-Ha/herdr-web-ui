import assert from "node:assert/strict";
import type { BrowserContext, CDPSession, Locator, Page } from "playwright-core";
import { KEY_BAR_FULL_ITEMS, KEY_BAR_LEAN_ITEMS, type KeyBarItem } from "../src/lib/keyBar.ts";
import panes from "../site/demo/fixtures/panes.json";
import terminalFixture from "../site/demo/fixtures/terminal.json";
import { withDemoBrowser } from "./demo-browser.ts";
import { shownRows } from "./shown-rows.ts";

// The phone key bar's pinned mic and keyboard control beside the row that scrolls, the History key and
// a text key of the person's own, on the disposable demo (loopback only, no herdr, no real terminal).
const evidence = process.env.UI_EVIDENCE_DIR || null;

interface Frame { type: string; pane_id?: string; text?: string; keys?: string[] }
interface Point { x: number; y: number }

const record = `<script>(() => {
  const Demo = window.WebSocket;
  window.keyBarFrames = [];
  window.WebSocket = function (url, protocols) {
    const socket = new Demo(url, protocols);
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      const frame = JSON.parse(String(raw));
      if (["input", "keys", "submit", "insert"].includes(frame.type)) window.keyBarFrames.push(frame);
      send(raw);
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) Object.defineProperty(window.WebSocket, name, { value: Demo[name] });
})();</script>`;

const framesOf = (page: Page): Promise<Frame[]> => page.evaluate(() => (window as unknown as { keyBarFrames: Frame[] }).keyBarFrames);
const settled = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", point?: Point): Promise<unknown> =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [] });
const plain = (items: readonly KeyBarItem[]): KeyBarItem[] => items.filter((item) => (item.type === "key" && item.label === undefined) || item.type === "modifier");

async function centerOf(key: Locator): Promise<Point> {
  const box = await key.boundingBox();
  assert.ok(box, "the key is on screen");
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

// The demo's shell replays a recording on attach, frame by frame at fixed rows (site/demo/transport.ts): a line
// typed before its last frame is drawn over by the rest of it, so typing waits until that frame was written
const lastFrame = terminalFixture.frames.at(-1)!.data.slice(-512);
const replayed = (page: Page): Promise<unknown> => page.waitForFunction((tail) => {
  const probe = (document.querySelector(".pane-frame.is-current .pane-terminal") as unknown as { outputProbe?: () => { inFlight: number; queued: number; written: string } } | null)?.outputProbe?.();
  return probe !== undefined && probe.written.endsWith(tail) && probe.inFlight === 0 && probe.queued === 0;
}, lastFrame, { timeout: 10_000 });

const pageErrors = new WeakMap<Page, string[]>();
const noPageErrors = (page: Page): void => assert.deepEqual(pageErrors.get(page), [], "no page errors");

async function openPane(context: BrowserContext, baseUrl: string, items: readonly KeyBarItem[], pane: string = panes.api, bar = true): Promise<Page> {
  await context.addInitScript(({ pane, items, main }) => {
    if (sessionStorage.getItem("seeded") !== null) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", terminalInputMode: "direct", keyBarItems: main }));
    localStorage.setItem("ovis:key-bar", JSON.stringify({ items, custom: null, history: true }));
    localStorage.setItem(`ovis:view:${pane}`, "terminal");
  }, { pane, items, main: plain(items) });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  pageErrors.set(page, errors);
  await page.goto(`${baseUrl}?pane=${encodeURIComponent(pane)}`);
  await page.locator(".conn-live").waitFor({ state: "attached" });
  if (bar) await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('.key-bar .key[data-key="Escape"]')?.disabled === false, undefined, { timeout: 5_000 });
  return page;
}

await withDemoBrowser({ tempPrefix: "herdr-key-bar-pinned-history-", afterTransport: `\n    ${record}` }, async ({ newContext, baseUrl }) => {
  const phone = { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true };

  // 1. Lean at 360px: more keys than the row holds; the mic and keyboard control stay pinned
  const lean = await newContext(phone);
  try {
    const page = await openPane(lean, baseUrl, KEY_BAR_LEAN_ITEMS);
    const bar = page.locator(".key-bar.is-floating");
    const row = bar.locator(".key-bar-row");
    const keyboard = bar.locator('.key[data-key="keyboard"]');
    await keyboard.waitFor();
    assert.equal(await bar.locator('.key-bar-pinned .key[data-key="keyboard"]').count(), 1, "the keyboard control is pinned");
    assert.equal(await row.locator('[data-key="keyboard"], .key-bar-mic').count(), 0, "neither the keyboard control nor the mic scrolls with the row");
    assert.equal(await bar.locator('[data-key="direct"]').count(), 0, "Lean has no Input line switch while typing goes straight to the terminal");
    const sizes = await row.evaluate((node) => ({ content: node.scrollWidth, width: node.clientWidth }));
    assert.ok(sizes.content > sizes.width, `Lean at 360px overflows its row (${sizes.content} > ${sizes.width})`);
    assert.equal(await row.getAttribute("data-overflow-end"), "", "the row's far end fades while keys are hidden there");
    const barRight = await bar.evaluate((node) => node.getBoundingClientRect().right);
    const pinnedBefore = await keyboard.boundingBox();
    assert.ok(pinnedBefore && pinnedBefore.x + pinnedBefore.width <= barRight && barRight - (pinnedBefore.x + pinnedBefore.width) < 12, "the keyboard control sits at the bar's right end");
    console.log("PASS Lean pins the keyboard control at the right end and its row overflows at 360px");

    // a horizontal swipe that starts on a key scrolls the row and types nothing
    const cdp = await lean.newCDPSession(page);
    await page.locator(".xterm-helper-textarea").focus();
    const start = await centerOf(row.locator('.key[data-key="Tab"]'));
    const before = (await framesOf(page)).length;
    await touch(cdp, "touchStart", start);
    for (let step = 1; step <= 8; step += 1) {
      await touch(cdp, "touchMove", { x: Math.round(start.x - 100 * step / 8), y: start.y });
    }
    await touch(cdp, "touchEnd");
    await page.waitForFunction(() => (document.querySelector(".key-bar-row")?.scrollLeft ?? 0) > 0, undefined, { timeout: 2_000 });
    // a tap after the swipe is the marker: the only frame since the swipe began must be its Escape
    const escape = row.locator('.key[data-key="Escape"]');
    await escape.scrollIntoViewIfNeeded();
    await escape.tap();
    await page.waitForFunction((count) => (window as unknown as { keyBarFrames: Frame[] }).keyBarFrames.length > count, before, { timeout: 5_000 });
    const afterSwipe = (await framesOf(page)).slice(before);
    assert.ok(afterSwipe.length === 1 && (afterSwipe[0]!.text === "\x1b" || afterSwipe[0]!.keys?.join() === "esc"), `a swipe across the keys sends nothing: ${JSON.stringify(afterSwipe)}`);
    await row.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
    await settled(page);
    const pinnedAfter = await keyboard.boundingBox();
    assert.deepEqual(pinnedAfter, pinnedBefore, "the keyboard control does not move with the row");
    assert.equal(await row.getAttribute("data-overflow-start"), "", "the row's near end fades once scrolled");
    if (evidence) await page.screenshot({ path: `${evidence}/key-bar-lean-scrolled-360.png` });
    console.log("PASS a swipe scrolls the row, sends no key, and leaves the pinned control in place");

    noPageErrors(page);
  } finally {
    await lean.close();
  }

  // 2. History, on the demo's shell (it echoes what is typed): a line typed straight in and sent
  // comes back into the input line, unsent
  const shell = await newContext(phone);
  try {
    const page = await openPane(shell, baseUrl, KEY_BAR_LEAN_ITEMS, panes.shell);
    const row = page.locator(".key-bar.is-floating .key-bar-row");
    await replayed(page);
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("echo round2");
    // History keeps a typed line only once the terminal shows it: Enter waits for the echo
    await page.locator(shownRows(), { hasText: "echo round2" }).waitFor({ timeout: 5_000 });
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => localStorage.getItem("ovis:sent-history")?.includes("echo round2") === true, undefined, { timeout: 5_000 });
    const history = row.locator('.key[data-key="panel:history"]');
    await history.tap();
    const panel = page.locator(".key-panel-history");
    await panel.waitFor();
    const line = panel.getByRole("button", { name: "Put echo round2 in the input line", exact: true });
    await line.waitFor();
    if (evidence) await page.screenshot({ path: `${evidence}/key-bar-history-panel-360.png` });
    const beforeRecall = (await framesOf(page)).length;
    await line.tap();
    const field = page.locator(".terminal-input-text");
    await field.waitFor();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".terminal-input-text")?.value === "echo round2", undefined, { timeout: 5_000 });
    await settled(page);
    assert.deepEqual((await framesOf(page)).slice(beforeRecall), [], "a recalled line is put in the input line, never sent");
    console.log("PASS History lists a line typed and sent, and puts it back into the input line unsent");
    // Lean holds no Input line switch: the line History opened is for that one use, and typing goes straight to the
    // terminal again once it is sent
    await page.getByRole("button", { name: "Send to the terminal", exact: true }).tap();
    await field.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings")!).terminalInputMode), "direct", "the line a bar without the switch opened goes once it is sent");
    console.log("PASS a line Lean's History opened goes away once it is sent, back to Direct typing");

    await page.locator(".key-bar").getByRole("button", { name: "History", exact: true }).tap();
    await panel.getByRole("button", { name: "Clear history", exact: true }).tap();
    await page.locator(".key-bar").getByRole("button", { name: "History", exact: true }).tap();
    await panel.locator(".key-panel-empty").waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("ovis:sent-history")), "[]", "Clear history leaves nothing stored");
    console.log("PASS Clear history empties the list and its storage");
    noPageErrors(page);
  } finally {
    await shell.close();
  }

  // Basic: no Input line switch while typing goes straight to the terminal, the keyboard control pinned
  const full = await newContext(phone);
  try {
    const page = await openPane(full, baseUrl, KEY_BAR_FULL_ITEMS);
    const bar = page.locator(".key-bar:not(.is-floating)");
    await bar.locator('.key-bar-pinned .key[data-key="keyboard"]').waitFor();
    assert.equal(await bar.locator('[data-key="direct"]').count(), 0, "Basic has no Input line switch while typing goes straight to the terminal");
    assert.equal(await bar.locator('.key-bar-row [data-key="paste"]').count(), 1, "Basic keeps Paste");
    console.log("PASS Basic drops the Input line switch, keeps Paste, and pins the keyboard control");
    noPageErrors(page);
  } finally {
    await full.close();
  }

  // A wide desktop window draws no key bar, so no History either: a line typed and run there is not kept
  const desk = await newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await openPane(desk, baseUrl, KEY_BAR_FULL_ITEMS, panes.shell, false);
    await replayed(page);
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("echo desk_only");
    await page.locator(shownRows(), { hasText: "echo desk_only" }).waitFor({ timeout: 5_000 });
    await page.keyboard.press("Enter");
    // the shell's answer to the line marks that its Enter was handled
    await page.locator(shownRows(), { hasText: "bash: echo: command not found" }).or(page.locator(shownRows(), { hasText: /^desk_only/ })).first().waitFor({ timeout: 5_000 });
    assert.equal(await page.evaluate(() => localStorage.getItem("ovis:sent-history")), null, "a wide desktop window keeps no History");
    noPageErrors(page);
    console.log("PASS a wide desktop window, with no key bar, keeps no History");
  } finally {
    await desk.close();
  }

  // 3. A text key of the person's own types its text into the terminal
  const custom = await newContext(phone);
  try {
    const items: KeyBarItem[] = [{ type: "key", key: "Escape" }, { type: "text", text: "git status", enter: false, label: "gs" }];
    const page = await openPane(custom, baseUrl, items);
    const key = page.locator(".key-bar-row").getByRole("button", { name: "gs, Type git status", exact: true });
    assert.equal((await key.textContent())?.trim(), "gs", "the key shows its own name");
    const before = (await framesOf(page)).length;
    await key.tap();
    await page.waitForFunction((count) => (window as unknown as { keyBarFrames: Frame[] }).keyBarFrames.length > count, before, { timeout: 5_000 });
    const sent = (await framesOf(page)).slice(before);
    assert.deepEqual(sent.map((frame) => [frame.type, frame.text]), [["insert", "git status"]], "the text key types its text, without Enter");
    assert.equal(await page.locator(".key-bar-pinned .key[data-key=\"keyboard\"]").count(), 1, "a custom bar pins the keyboard control too");
    assert.equal(await page.locator('.key-bar-row [data-key="direct"]').count(), 1, "a custom bar keeps its Input line switch");
    console.log("PASS a text key types its text, and a custom bar pins the keyboard control");
    noPageErrors(page);
  } finally {
    await custom.close();
  }

  // 4. A short screen (a cover screen with its keyboard up) shrinks the arrow pad into the room above
  // the bar: never over the bar and the key that closes it
  const short = await newContext({ ...phone, viewport: { width: 360, height: 220 } });
  try {
    const page = await openPane(short, baseUrl, KEY_BAR_LEAN_ITEMS);
    await page.locator('.key-bar .key[data-key="panel:arrows"]').tap();
    const pad = page.locator(".key-panel-arrows");
    await page.waitForFunction(() => document.querySelector<HTMLElement>(".key-panel-arrows")?.style.visibility !== "hidden", undefined, { timeout: 5_000 });
    await settled(page);
    const padBox = await pad.boundingBox();
    const barBox = await page.locator(".key-bar").boundingBox();
    assert.ok(padBox && barBox && padBox.y >= 0 && padBox.y + padBox.height <= barBox.y, `the pad fits above the bar (${JSON.stringify(padBox)}, bar ${JSON.stringify(barBox)})`);
    if (evidence) await page.screenshot({ path: `${evidence}/key-bar-arrow-pad-short-360.png` });
    console.log("PASS the arrow pad fits above the bar on a short screen");
    noPageErrors(page);
  } finally {
    await short.close();
  }
});
