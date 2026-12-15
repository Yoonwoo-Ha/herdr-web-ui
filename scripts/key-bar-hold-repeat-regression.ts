import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { CDPSession, Locator, Page } from "playwright-core";
import type { KeyBarItem } from "../apps/web/src/lib/keyBar.ts";
import { KEY_REPEAT_DELAY_MS, KEY_REPEAT_INTERVAL_MS } from "../apps/web/src/lib/keyRepeat.ts";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { installClock } from "./app-context.ts";
import { withDemoBrowser } from "./demo-browser.ts";

// The disposable app only listens on loopback; no herdr session, user terminal or real input
// transport is opened.
const evidence = process.env.UI_EVIDENCE_DIR;
const REPEAT_COUNT = 5;
const NO_SEND_WAIT_MS = 4 * KEY_REPEAT_INTERVAL_MS;
const keyBarItems: KeyBarItem[] = [
  { type: "key", key: "Escape" },
  { type: "modifier", modifier: "ctrl" },
  { type: "key", key: "ArrowLeft" },
  ...["ArrowUp", "ArrowDown", "ArrowRight", "Tab", "Enter", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown", "F1", "F2", "F3", "F4"].map((key): KeyBarItem => ({ type: "key", key })),
  { type: "key", key: "ArrowRight", modifiers: { ctrl: false, alt: true, shift: false } },
  { type: "panel", panel: "arrows" },
];

type InputFrame =
  | { type: "keys"; pane_id: string; keys: string[] }
  | { type: "input"; pane_id: string; text: string };
interface Recorder {
  keyBarFrames: InputFrame[];
  keyBarReleaseFrameCount: number | null;
}
interface Point { x: number; y: number }

const framesOf = (page: Page): Promise<InputFrame[]> => page.evaluate(() => (window as unknown as Recorder).keyBarFrames);
const framesSince = async (page: Page, before: number): Promise<InputFrame[]> => (await framesOf(page)).slice(before).filter((frame) => frame.pane_id === panes.api);
const sentKeys = (frames: InputFrame[]): string[] => frames.flatMap((frame) => frame.type === "keys" ? frame.keys : []);
const leftKeys = (frames: InputFrame[]): string[] => sentKeys(frames).filter((key) => key === "left" || key.endsWith("+left"));
const settled = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", point?: Point): Promise<unknown> =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [] });

async function centerOf(key: Locator): Promise<Point> {
  await key.scrollIntoViewIfNeeded();
  const box = await key.boundingBox();
  assert.ok(box, "the key is visible for the touch gesture");
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

async function hold(page: Page, cdp: CDPSession, key: Locator, whilePressed: () => Promise<void>): Promise<number> {
  const point = await centerOf(key);
  await page.evaluate(() => { (window as unknown as Recorder).keyBarReleaseFrameCount = null; });
  await touch(cdp, "touchStart", point);
  await whilePressed();
  await touch(cdp, "touchEnd");
  const boundary = await page.evaluate(() => (window as unknown as Recorder).keyBarReleaseFrameCount);
  assert.ok(boundary !== null, "a stationary held finger ends with pointerup");
  return boundary;
}

async function waitForRepeats(page: Page, { before, key }: { before: number; key: string }): Promise<void> {
  await page.waitForFunction(({ before, key, pane, count }) =>
    (window as unknown as Recorder).keyBarFrames.slice(before).filter((frame) =>
      frame.pane_id === pane && (frame.type === "input" ? frame.text === key : frame.keys.length === 1 && frame.keys[0] === key),
    ).length >= count, { before, key, pane: panes.api, count: REPEAT_COUNT }, { timeout: 5_000 }).catch(async (error: unknown) => {
    const sent = (await framesSince(page, before)).length;
    throw new Error(`a held ${JSON.stringify(key)} repeats before release (got ${sent} sends, want ${REPEAT_COUNT})`, { cause: error });
  });
}

async function holdToRepeats(page: Page, cdp: CDPSession, key: Locator, expected: { before: number; key: string }): Promise<InputFrame[]> {
  const boundary = await hold(page, cdp, key, () => waitForRepeats(page, expected));
  // Run past any pending repeat ticks, without depending on how fast the runner delivers timers.
  await page.clock.runFor(NO_SEND_WAIT_MS);
  assert.equal((await framesOf(page)).length, boundary, `${expected.key} stops on release without an extra click`);
  return framesSince(page, expected.before);
}

// The demo replaces WebSocket itself. Install this synchronous send recorder after the
// transport and before the app, so release checks cannot race delayed WS frame reporting.
const record = `<script>(() => {
  const Demo = window.WebSocket;
  window.keyBarFrames = [];
  window.keyBarReleaseFrameCount = null;
  document.addEventListener("pointerup", (event) => {
    if (event.pointerType === "touch") window.keyBarReleaseFrameCount = window.keyBarFrames.length;
  }, true);
  window.WebSocket = function (url, protocols) {
    const socket = new Demo(url, protocols);
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      const frame = JSON.parse(String(raw));
      if (frame.type === "input" || frame.type === "keys") window.keyBarFrames.push(frame);
      send(raw);
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) Object.defineProperty(window.WebSocket, name, { value: Demo[name] });
})();</script>`;

await withDemoBrowser({ tempPrefix: "herdr-key-bar-hold-repeat-", afterTransport: `\n    ${record}` }, async ({ newContext, baseUrl }) => {
  const context = await newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  try {
    await context.addInitScript(({ pane, items }) => {
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", terminalInputMode: "direct", keyBarItems: items }));
      localStorage.setItem(`ovis:view:${pane}`, "terminal");
    }, { pane: panes.api, items: keyBarItems });
    const page = await context.newPage();
    await installClock(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.api)}`);
    await page.locator(".conn-live").waitFor({ state: "attached" });
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('.key-bar .key[data-key="ArrowLeft"]')?.disabled === false, undefined, { timeout: 5_000 });
    await page.locator(".xterm-helper-textarea").focus();
    const bar = page.locator(".key-bar-row");
    const left = bar.locator('.key[data-key="ArrowLeft"]');
    const escape = bar.locator('.key[data-key="Escape"]');
    const ctrl = bar.locator('.key[data-key="Control"]');
    const cdp = await context.newCDPSession(page);

    // 1. Playwright's touch tap drives pointerdown, pointerup and the normal click path.
    let before = (await framesOf(page)).length;
    await left.tap();
    await page.clock.runFor(KEY_REPEAT_DELAY_MS + NO_SEND_WAIT_MS);
    assert.deepEqual(sentKeys(await framesSince(page, before)), ["left"], "a touch tap sends one Left, never two");
    console.log("PASS touch tap Left sends exactly one key");

    before = (await framesOf(page)).length;
    const repeats = sentKeys(await holdToRepeats(page, cdp, left, { before, key: "left" }));
    assert.ok(repeats.every((key) => key === "left"), "unmodified Left repeats stay unmodified");
    console.log(`PASS holding Left repeats (${repeats.length} keys) and release sends no extra click or later key`);

    before = (await framesOf(page)).length;
    // Keep the press short even if the test driver is descheduled between touch events.
    const shortHold = await centerOf(left);
    await page.evaluate(() => { (window as unknown as Recorder).keyBarReleaseFrameCount = null; });
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1_000);
    try {
      await touch(cdp, "touchStart", shortHold);
      await page.clock.runFor(KEY_REPEAT_DELAY_MS - 1);
      assert.deepEqual(await framesSince(page, before), [], "a short hold sends no key while the finger is down");
      await touch(cdp, "touchEnd");
      assert.ok(await page.evaluate(() => (window as unknown as Recorder).keyBarReleaseFrameCount) !== null, "a short held finger ends with pointerup");
      await page.clock.runFor(NO_SEND_WAIT_MS);
    } finally {
      await page.clock.resume();
    }
    assert.deepEqual(sentKeys(await framesSince(page, before)), ["left"], "a short hold remains exactly one click");
    console.log("PASS a hold shorter than the repeat delay sends exactly one key on release");

    // 4. The seeded layout really overflows. Keep native CDP panning enabled: synthetically
    // dispatching pointermove would test cancellation but could not prove the row scrolls.
    await bar.evaluate((row) => { row.scrollLeft = 0; });
    await settled(page);
    const scroll = await bar.evaluate((row) => ({ left: row.scrollLeft, width: row.clientWidth, content: row.scrollWidth }));
    assert.ok(scroll.content > scroll.width, "the swipe fixture has a horizontally scrollable key row");
    const start = await centerOf(left);
    const distance = Math.min(120, start.x - 12);
    assert.ok(distance >= 80, "the arrow leaves room for an 80px horizontal swipe");
    before = (await framesOf(page)).length;
    await touch(cdp, "touchStart", start);
    for (let step = 1; step <= 8; step += 1) {
      await touch(cdp, "touchMove", { x: Math.round(start.x - distance * step / 8), y: start.y });
    }
    await touch(cdp, "touchEnd");
    await page.waitForFunction((initial) => (document.querySelector(".key-bar-row")?.scrollLeft ?? initial) > initial, scroll.left, { timeout: 2_000 });
    await page.clock.runFor(KEY_REPEAT_DELAY_MS + NO_SEND_WAIT_MS);
    assert.equal(leftKeys(await framesSince(page, before)).length, 0, "a swipe sends no arrow");
    assert.deepEqual(await framesSince(page, before), [], "a swipe sends no other input either");
    assert.ok(await bar.evaluate((row) => row.scrollLeft) > scroll.left, "the native swipe scrolls the overflowing row");
    console.log("PASS horizontal swipe from Left scrolls the overflowing row and sends zero keys");

    await bar.evaluate((row) => { row.scrollLeft = 0; });
    before = (await framesOf(page)).length;
    await hold(page, cdp, escape, async () => {
      await page.clock.runFor(KEY_REPEAT_DELAY_MS + 10 * KEY_REPEAT_INTERVAL_MS);
      assert.deepEqual(await framesSince(page, before), [], "Escape does not send or repeat while held");
    });
    await page.clock.runFor(NO_SEND_WAIT_MS);
    // Chrome's touch long-press can suppress the release click, so zero keys is also valid.
    const escapeKeys = sentKeys(await framesSince(page, before));
    assert.ok(escapeKeys.length <= 1 && escapeKeys.every((key) => key === "esc"), `held Escape does not repeat: ${JSON.stringify(escapeKeys)}`);
    console.log("PASS held Escape does not repeat");

    const backspace = bar.locator('.key[data-key="Backspace"]');
    before = (await framesOf(page)).length;
    const backspaceFrames = await holdToRepeats(page, cdp, backspace, { before, key: "\x7f" });
    const backspaceKeys = backspaceFrames.flatMap((frame) => frame.type === "input" ? [...frame.text] : frame.keys);
    assert.ok(backspaceKeys.every((key) => key === "\x7f"), `Backspace repeats stay Backspace: ${JSON.stringify(backspaceKeys)}`);
    console.log(`PASS holding Backspace repeats (${backspaceKeys.length} keys) and stops on release`);
    await bar.evaluate((row) => { row.scrollLeft = 0; });

    await ctrl.tap();
    assert.equal(await ctrl.getAttribute("aria-pressed"), "true", "Ctrl is armed");
    assert.equal(await ctrl.getAttribute("data-latch"), "once", "one tap holds Ctrl for one key");
    before = (await framesOf(page)).length;
    const modifiedFrames = await holdToRepeats(page, cdp, left, { before, key: "ctrl+left" });
    const modifiedKeys = sentKeys(modifiedFrames);
    assert.ok(modifiedFrames.every((frame) => frame.type === "keys"), "every repeat stays on the logical keys path");
    assert.ok(modifiedKeys.every((key) => key === "ctrl+left"), `every repeat carries Ctrl: ${JSON.stringify(modifiedKeys)}`);
    assert.equal(await ctrl.getAttribute("aria-pressed"), "false", "lifting the finger lets go of Ctrl held for one key");
    console.log(`PASS sticky Ctrl applies to every held Left repeat (${modifiedKeys.length} Ctrl+Left keys), then lets go`);

    await ctrl.tap();
    await ctrl.tap();
    assert.equal(await ctrl.getAttribute("data-latch"), "locked", "a second tap locks Ctrl");
    assert.equal(await ctrl.getAttribute("aria-label"), "Control, locked");
    before = (await framesOf(page)).length;
    await left.tap();
    await left.tap();
    await page.waitForFunction((count) => (window as unknown as Recorder).keyBarFrames.length >= count + 2, before, { timeout: 5_000 });
    assert.deepEqual(sentKeys(await framesSince(page, before)), ["ctrl+left", "ctrl+left"], "a locked Ctrl carries every key");
    assert.equal(await ctrl.getAttribute("data-latch"), "locked", "keys leave a locked Ctrl locked");
    await ctrl.tap();
    assert.equal(await ctrl.getAttribute("aria-pressed"), "false", "a third tap lets Ctrl go");
    console.log("PASS two taps lock Ctrl for every key and a third lets it go");

    await ctrl.tap();
    await page.locator(".xterm-helper-textarea").focus();
    before = (await framesOf(page)).length;
    await page.keyboard.down("ArrowLeft");
    await page.keyboard.down("ArrowLeft");
    await page.keyboard.down("ArrowLeft");
    await page.waitForFunction((count) => (window as unknown as Recorder).keyBarFrames.length >= count + 3, before, { timeout: 5_000 });
    assert.equal(await ctrl.getAttribute("aria-pressed"), "true", "Ctrl stays held while the hardware key repeats");
    await page.keyboard.up("ArrowLeft");
    assert.deepEqual(leftKeys(await framesSince(page, before)), ["ctrl+left", "ctrl+left", "ctrl+left"], "every auto-repeat carries Ctrl");
    assert.equal(await ctrl.getAttribute("aria-pressed"), "false", "letting the hardware key up lets Ctrl go");
    console.log("PASS a hardware key's auto-repeat keeps Ctrl held for one key until the key is let up");

    await ctrl.tap();
    const altRight = bar.getByRole("button", { name: "Press Alt+Right", exact: true });
    before = (await framesOf(page)).length;
    const comboKeys = sentKeys(await holdToRepeats(page, cdp, altRight, { before, key: "alt+right" }));
    assert.ok(comboKeys.every((key) => key === "alt+right"), `the saved Alt+Right repeats as itself: ${JSON.stringify(comboKeys)}`);
    assert.equal(await ctrl.getAttribute("data-latch"), "once", "releasing a held saved combination leaves Ctrl held for one key");
    await ctrl.tap();
    await ctrl.tap();
    assert.equal(await ctrl.getAttribute("aria-pressed"), "false");
    await bar.evaluate((row) => { row.scrollLeft = 0; });
    console.log(`PASS a held saved combination repeats its own chord (${comboKeys.length} keys) and leaves a once-held Ctrl alone`);

    before = (await framesOf(page)).length;
    await hold(page, cdp, left, async () => {
      await waitForRepeats(page, { before, key: "left" });
      const prevented = await left.evaluate((key) => {
        const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        const allowed = key.dispatchEvent(event);
        return { defaultPrevented: event.defaultPrevented, allowed };
      });
      assert.deepEqual(prevented, { defaultPrevented: true, allowed: false }, "held keys prevent the contextmenu default");
    });
    console.log("PASS a held arrow prevents the contextmenu default");

    // 8. Outside iOS the terminal's helper textarea keeps xterm's own empty, unwrapped field.
    const helper = page.locator(".xterm-helper-textarea");
    assert.deepEqual(await helper.evaluate((field: HTMLTextAreaElement) => ({ value: field.value, wrap: getComputedStyle(field).whiteSpace })),
      { value: "", wrap: "nowrap" }, "a non-iOS phone keeps xterm's helper textarea as it was");
    console.log("PASS outside iOS the helper textarea stays empty and unwrapped");

    const padKey = bar.locator('.key[data-key="panel:arrows"]');
    await helper.focus();
    assert.equal(await padKey.getAttribute("aria-expanded"), "false");
    await padKey.tap();
    const pad = page.locator(".key-panel-arrows");
    await pad.waitFor();
    assert.equal(await padKey.getAttribute("aria-expanded"), "true");
    assert.equal(await helper.evaluate((node) => document.activeElement === node), true, "the Arrow pad keeps the typing focus");
    const padBoxes: Record<string, { x: number; y: number; left: number; right: number }> = await pad.locator(".key").evaluateAll((nodes) => Object.fromEntries(nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return [node.getAttribute("data-key"), { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), left: box.left, right: box.right }];
    })));
    assert.deepEqual(Object.keys(padBoxes).sort(), ["ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp", "Backspace", "Enter", "clear-line", "ctrl-c", "reading"].sort());
    const padBox = (key: string) => {
      const box = padBoxes[key];
      assert.ok(box, `the pad has ${key}`);
      return box;
    };
    const enter = padBox("Enter");
    assert.equal(padBox("ArrowUp").x, enter.x, "Up stands over Enter");
    assert.equal(padBox("ArrowDown").x, enter.x, "Down stands under Enter");
    assert.ok(padBox("ArrowLeft").y === enter.y && padBox("ArrowRight").y === enter.y, "Left and Right flank Enter");
    assert.ok(Object.values(padBoxes).every((box) => box.left >= 0 && box.right <= 393), "the pad fits the screen");
    const padUp = pad.locator('.key[data-key="ArrowUp"]');
    before = (await framesOf(page)).length;
    const upKeys = sentKeys(await holdToRepeats(page, cdp, padUp, { before, key: "up" }));
    assert.ok(upKeys.every((key) => key === "up"), `the pad's Up repeats while held: ${JSON.stringify(upKeys)}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "the open pad adds no sideways page scroll");
    await page.locator(".pane-terminal").tap({ position: { x: 20, y: 20 } });
    await pad.waitFor({ state: "detached" });
    // Escape closes the pad and is the pad's alone: the terminal gets no Escape from it
    await padKey.tap();
    await pad.waitFor();
    before = (await framesOf(page)).length;
    await page.keyboard.press("Escape");
    await pad.waitFor({ state: "detached" });
    // a key sent after it marks the end: anything the Escape sent would arrive ahead of it
    await bar.locator('.key[data-key="Tab"]').tap();
    await page.waitForFunction((from) => (window as unknown as Recorder).keyBarFrames.length > from, before);
    const afterEscape = (await framesSince(page, before)).map((frame) => frame.type === "input" ? frame.text : frame.keys.join(" "));
    assert.deepEqual(afterEscape, ["\t"], `the Escape that closes the pad reaches no pane (${JSON.stringify(afterEscape)})`);
    console.log(`PASS the Arrow pad opens over the bar (Up repeated ${upKeys.length} keys) without taking the focus, and a tap outside closes it`);

    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: join(evidence, "key-bar-hold-repeat-phone.png") });
    }
    assert.deepEqual(errors, [], "the phone demo has no page errors");
  } finally { await context.close(); }

  // 9. iOS repeats its keyboard's held ⌫ only while the focused field has text and wraps
  // (#862): the helper textarea keeps one space and pre-wrap, and the space never reaches the pane.
  const iphone = await newContext({
    viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1",
  });
  try {
    await iphone.addInitScript(({ pane }) => {
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", terminalInputMode: "direct" }));
      localStorage.setItem(`ovis:view:${pane}`, "terminal");
    }, { pane: panes.api });
    const page = await iphone.newPage();
    await installClock(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.api)}`);
    await page.locator(".conn-live").waitFor({ state: "attached" });
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('.key-bar .key[data-key="Escape"]')?.disabled === false, undefined, { timeout: 5_000 });
    const helper = page.locator(".pane-frame.is-current .xterm-helper-textarea");
    await helper.focus();
    const field = () => helper.evaluate((element: HTMLTextAreaElement) => ({ value: element.value, caret: element.selectionStart, wrap: getComputedStyle(element).whiteSpace }));
    assert.deepEqual(await field(), { value: " ", caret: 1, wrap: "pre-wrap" }, "focus leaves one space before the caret in a wrapping field");
    const before = (await framesOf(page)).length;
    for (let press = 0; press < 3; press += 1) {
      await page.keyboard.press("Backspace");
      assert.deepEqual(await field(), { value: " ", caret: 1, wrap: "pre-wrap" }, "the field still holds its space after each Backspace");
    }
    await page.keyboard.type("ab");
    await page.keyboard.press("Enter");
    assert.equal((await field()).value, " ", "Enter empties the field back to its one space");
    await page.clock.runFor(NO_SEND_WAIT_MS);
    const sent = (await framesSince(page, before)).flatMap((frame) => frame.type === "input" ? [...frame.text] : frame.keys);
    assert.deepEqual(sent, ["\x7f", "\x7f", "\x7f", "a", "b", "\r"], `only the typed keys reach the pane: ${JSON.stringify(sent)}`);
    assert.deepEqual(errors, [], "the iPhone demo has no page errors");
    console.log("PASS on iOS the helper textarea keeps one space and wraps, and only typed keys reach the pane");
  } finally { await iphone.close(); }
});
